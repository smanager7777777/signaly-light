/*
 * overlay.js — общий слой поверх нынешнего света: любой слой рисует светодиоды с прозрачностью, под ним остаётся то, что горело. Без DOM.
 * Подключение: после wled.js, stream.js, ledbar.js; window.Overlay / require('./overlay.js').
 *
 * createLayers() → {add({id, order, on(), lit(), draw(t, n, px)}), remove(id), active(), lit(), mix(t, n)}
 *   px — 4·n чисел: R, G, B (линейный свет 0…1, уже умноженный на прозрачность) и сама прозрачность; draw возвращает false, если показывать нечего.
 *   mix(t, n, x) — все слои вместе (больший order — выше) или null; x — для какого контроллера; over(куда, i, mix, j) — светодиод j слоя поверх светодиода i картинки.
 *   own: true — слой рисует прямо по светодиодам контроллера, а не по общей картине: draw(t, n, px, x), x — контроллер из плана показа (musicplay.js); at(x) — есть ли ему что показать на этом контроллере.
 *   lit() — слой просит показать себя и на погашенной ленте.
 * createOver({fleet, udp, show, layers, now, calm(), peer(ip) — клиент соседнего экрана: на телефоне сценарий играет пульт, его команды видны сразу}) — вывод слоёв на ленту, когда «Музыка» на неё ничего не посылает:
 *   под слоем — цвет, эффект или сценарий контроллера, посчитанные из его состояния; слой погас — контроллер продолжает сам. Состояние контроллера не меняется.
 *   prepare() — узнать состояние заранее; tick() — кадр; kill() — убрать сразу (аварийная кнопка), mark() — запомнить её свет; why() — почему не показывает; shown() — последний кадр {n, rgb}.
 *   Играет «Музыка» — слои кладёт она сама (musicplay.js), а этот вывод уступает ей ленту.
 *   Аварийный свет главнее: горит он (или «Погасить всё») — слоя нет; нажали его посреди показа — контроллер перестаёт слушать поток сам, без нас.
 *   calm() — погасили голосом, а не аварийной кнопкой: тогда слою загораться можно.
 *   steady() — есть слой, который горит долго (parts.js): лента была занята, погашена или не ответила — пробовать снова каждые 4 секунды;
 *   bar() — почему лентой сейчас нельзя управлять отсюда ('' — можно); again() — через сколько мс пробовать снова;
 *   halt(why) — такой слой пора остановить: сработал аварийный свет или ленту погасили на пульте.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Strips = root.Strips || (req ? req('./strips.js') : null), Stream = root.Stream || (req ? req('./stream.js') : null), LedBar = root.LedBar || (req ? req('./ledbar.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  function over(to, i, m, j) { const a = 1 - m[j + 3]; to[i] = to[i] * a + m[j]; to[i + 1] = to[i + 1] * a + m[j + 1]; to[i + 2] = to[i + 2] * a + m[j + 2]; }

  function createLayers() {
    let list = [], bufs = {};
    const live = () => list.filter((l) => l.on());
    return {
      add(l) { list = list.filter((x) => x.id !== l.id).concat(l).sort((a, b) => (a.order || 0) - (b.order || 0)); },
      remove(id) { list = list.filter((x) => x.id !== id); },
      active: (x) => list.some((l) => l.on() && (!x || !l.own || !l.at || l.at(x))), lit: () => list.some((l) => l.on() && l.lit && l.lit()),
      mix(t, n, x) {
        const l = live(); if (!l.length || !(n > 0)) return null; if (!x || !l.some((q) => q.own)) x = null; const key = n + (x ? '|' + x.d.ip : ''), b = bufs[key] || (bufs[key] = { at: null, out: new Float32Array(n * 4), one: new Float32Array(n * 4), any: false }); if (b.at === t) return b.any ? b.out : null;
        b.at = t; b.any = false; b.out.fill(0);
        l.forEach((q) => {
          b.one.fill(0);
          if (x && q.own) { if (!b.dev || b.dev.length !== x.n * 4) b.dev = new Float32Array(x.n * 4); b.dev.fill(0); if (q.draw(t, x.n, b.dev, x) === false) return; for (let i = 0; i < x.len; i++) { const f = (x.a + i) * 4, to = (x.off + (x.rev ? x.len - 1 - i : i)) * 4; for (let j = 0; j < 4; j++) b.one[to + j] = b.dev[f + j]; } } else if (q.draw(t, n, b.one) === false) return;
          b.any = true; for (let i = 0; i < b.out.length; i += 4) { const a = 1 - b.one[i + 3]; for (let j = 0; j < 4; j++) b.out[i + j] = b.out[i + j] * a + b.one[i + j]; } });
        return b.any ? b.out : null;
      },
    };
  }

  // аварийный свет узнаётся по "lor" (его ставят только аварийные кнопки) и по виду: вся лента одним цветом. Свет потом поменяли — это уже не он
  function createAlarm(calm) {
    const marks = {};
    return {
      reset() { Object.keys(marks).forEach((k) => delete marks[k]); },
      look(ip, st, n) {
        // "lor" живёт, только пока идёт чужой поток: кончился — WLED его снимает, а аварийный свет горит. Поэтому запомненный вид — он же и без "lor", пока свет не сменят
        if (!st) return ''; const off = st.on === false; if (!st.lor && (!marks[ip] || off !== (marks[ip] === 'dark'))) { delete marks[ip]; return ''; }
        if (off) { marks[ip] = 'dark'; return calm && calm() ? '' : 'dark'; } if (marks[ip] === 'dark') delete marks[ip];
        const l = (st.seg || []).filter((s) => s && s.stop > s.start && s.on !== false), s = l[0]; if (l.length !== 1 || s.fx || s.frz || s.start > 0 || s.stop < n) { if (!st.lor) delete marks[ip]; return ''; }
        const sg = JSON.stringify([s.col && s.col[0], st.bri]); if (!marks[ip]) marks[ip] = sg; if (marks[ip] === sg) return 'light'; if (!st.lor) delete marks[ip]; return '';
      },
    };
  }

  function createOver(o) {
    const fleet = o.fleet, show = o.show, layers = o.layers, now = o.now || (() => Date.now()), alarm = createAlarm(o.calm), outs = {}, seen = {}, refused = {}, halt = o.halt || (() => {}), steady = o.steady || (() => false), bar = o.bar || (() => ''), again = o.again || (() => 4000); let dead = false, lastAt = -1e9, frame = null, busy = null;
    const client = (d) => d && d.client, taken = () => show.wanted;
    fleet.on((type, d) => { if (type !== 'change') return; (d ? [d] : fleet.selOnline()).forEach((x) => { const c = client(x); if (!c || !c.state) return; const a = alarm.look(x.ip, c.state, c.count), q = outs[x.ip]; if (a && q && now() - q.t0 > 300) { drop(x.ip, q); halt(a === 'light' ? 'горит аварийный свет' : 'всё погашено аварийной кнопкой'); } }); });
    // что узнать заранее: состояние, гамма контроллера и, если картинку не посчитать, — один кадр того, что горит
    async function look(d) {
      const c = client(d), s = seen[d.ip] || (seen[d.ip] = { at: -1e9 }); if (now() - s.at < 1500 || (outs[d.ip] && outs[d.ip].s)) return s;
      const j = await c.getSi(1500), n = c.count, st = c.state; if (s.gamma == null) { s.gamma = 2.8; try { s.cfg = await c.liveCfg(1500); s.gamma = c.gamma; } catch (e) { /* не ответил — обычная гамма WLED */ } }
      s.live = !!(j && j.info && j.info.live); s.at = now(); s.snap = null; if (!c.names) c.names = c.effectNames;
      const p = st && n && LedBar.picture({ state: st, n, t: 0, names: c.names || [], pixels: c.pixels, gamma: s.gamma });
      if (p && p.unsure && c.peek && !s.live && !st.lor) { const r = await c.peek(400).catch(() => null); if (r && r.n) s.snap = r; c.peekEnd(); }
      return s;
    }
    const prepare = () => (!o.udp || taken() ? Promise.resolve() : (busy = busy || Promise.all(fleet.selOnline().filter(client).map((d) => look(d).catch(() => null))).then(() => { busy = null; })));
    function no(ip, why) { refused[ip] = { why, at: now() }; }
    // погасить свой вывод: ровный кадр без слоя, потом «выйти из потока»; hand — ленту сразу забирает «Музыка»
    function drop(ip, q, x) { delete outs[ip]; q.gone = true; if (!q.s) return; if (x && x.hand) { q.s.stop({ hand: true }); return; } if (x && x.last && q.base) q.s.push(q.base, true); q.s.stop({ quiet: true }); if (seen[ip]) { seen[ip].at = -1e9; seen[ip].mine = now(); } }
    async function start(x) {
      const ip = x.d.ip, c = client(x.d), q = outs[ip] = { n: x.n, buf: new Float32Array(x.n * 3), t0: now(), ok: false, polled: now() }; let s = null; try { s = await look2(x.d); } catch (e) { no(ip, 'контроллер не ответил'); }
      if (q.gone || outs[ip] !== q) return; if (!s) { delete outs[ip]; return; }
      const st = c.state, a = alarm.look(ip, st, x.n), off = !st || st.on === false || !st.bri, bad = a === 'light' ? 'горит аварийный свет' : a === 'dark' ? 'всё погашено аварийной кнопкой' : off && !layers.lit() ? 'лента погашена' : s.live && !(s.mine && now() - s.mine < 3500) ? 'лентой управляет другое устройство' : '';
      if (bad) { delete outs[ip]; s.at = -1e9; no(ip, bad); if (a) halt(bad); return; }
      q.lit = !off; q.gamma = s.gamma; q.snap = s.snap; q.sig = ''; q.s = Stream.createStream({ udp: o.udp, client: c, ip, count: x.n, long: Strips.longest(c), fps: 60, now, wait: o.wait, soft: true, cfg: s.cfg }); q.t0 = now(); delete refused[ip];
      const r = await q.s.start().catch((e) => ({ ok: false, why: e.message })); if (q.gone) return; if (!r.ok) { drop(ip, q); no(ip, r.why || 'контроллер не принял поток'); return; } q.ok = true;
    }
    async function look2(d) { if (busy) await busy; return look(d); }
    // свет под слоем: из состояния контроллера; поменялся — плавно, за столько же, сколько на ленте
    function base(x, q, t) {
      const own = client(x.d), pr = o.peer && o.peer(x.d.ip), c = pr && pr.shown && pr.stateAt > own.stateAt ? pr : own, st = c.shown, p = LedBar.picture({ state: st, n: x.n, t, names: own.names || [], pixels: c.pixels, gamma: q.gamma });
      if (q.st !== st) { q.st = st; const g = JSON.stringify([st.on, (st.seg || []).map((s) => [s.id, s.start, s.stop, s.on, s.bri, s.fx, s.sx, s.ix, s.pal, s.col, s.frz, s.rev, s.mi])]); if (g !== q.sig) { if (q.sig && q.base) { q.from = q.base.slice(); q.at = t; q.ms = clamp(c.shiftMs || 0, 0, 10000); q.snap = null; } q.sig = g; } }
      let rgb = p.rgb; if (p.unsure && q.snap) { rgb = new Float32Array(x.n * 3); for (let i = 0; i < x.n; i++) { const j = Math.min(q.snap.n - 1, Math.floor(i * q.snap.n / x.n)) * 3; for (let k = 0; k < 3; k++) rgb[i * 3 + k] = q.snap.px[j + k] / 255; } }
      if (q.from && t - q.at < q.ms) { const k = (t - q.at) / q.ms; for (let i = 0; i < rgb.length; i++) rgb[i] = q.from[i] + (rgb[i] - q.from[i]) * k; } else q.from = null;
      return (q.base = rgb);
    }
    return {
      prepare, alarm,
      begin() { dead = false; Object.keys(refused).forEach((k) => delete refused[k]); },
      kill() { dead = true; Object.keys(outs).forEach((ip) => { drop(ip, outs[ip]); }); frame = null; },
      // нажали аварийную кнопку: запомнить, какой свет она зажгла, — тогда видно, что его потом сменили
      mark() { return Promise.all(fleet.selOnline().filter(client).map((d) => client(d).getState().then((st) => { alarm.look(d.ip, Object.assign({}, st, { lor: 1 }), client(d).count); }, () => {}))); },
      get on() { return Object.keys(outs).length > 0; },
      why() { const l = Object.values(refused), x = bar(); return x ? x : !o.udp ? 'здесь нет прямого потока на ленту (браузер)' : l.length ? l[0].why : !fleet.selOnline().length ? 'контроллер не найден' : ''; },
      shown: () => (frame && now() - frame.at < 400 && Object.keys(outs).length ? frame : null),
      tick() {
        const want = !dead && !!o.udp && layers.active() && !bar(), t = now(), ips = Object.keys(outs); if (!want && !ips.length) return;
        if (taken()) { ips.forEach((ip) => { drop(ip, outs[ip], { hand: true }); }); return; }
        if (!want) { ips.forEach((ip) => { drop(ip, outs[ip], { last: true }); }); return; }
        if (t - lastAt < 13) return; lastAt = t; const P = show.plan(), full = P.list; P.list = full.filter((x) => layers.active(x)); /* на этом контроллере показывать нечего — он светит сам */ const have = new Set(P.list.map((x) => x.d.ip)), all = new Set(full.map((x) => x.d.ip)); ips.forEach((ip) => { if (!have.has(ip)) drop(ip, outs[ip], all.has(ip) ? { last: true } : null); });
        P.list.forEach((x, k) => {
          const ip = x.d.ip, q = outs[ip]; if (!q) { if (!refused[ip] || (steady() && t - refused[ip].at > again())) start(x); return; } if (!q.s || !q.s.on || !client(x.d).shown) return; if (q.n !== x.n) { drop(ip, q); return; }
          const st = client(x.d).shown, off = st.on === false || !st.bri; if (off && q.lit) halt('ленту погасили'); q.lit = !off;
          const b = base(x, q, t), m = layers.mix(t, P.total || x.len, x), to = q.buf; to.set(b); if (m) for (let i = 0; i < x.len; i++) over(to, (x.a + i) * 3, m, (x.off + (x.rev ? x.len - 1 - i : i)) * 4);
          if (q.s.push(to) && !k) frame = { n: x.n, rgb: to, at: t };
          if (t - q.polled > 500) { q.polled = t; client(x.d).getState().then((st) => { if (st && st.lor && outs[ip] === q) { alarm.look(ip, st, q.n); drop(ip, q); no(ip, 'нажата аварийная кнопка'); halt('нажата аварийная кнопка'); } }, () => {}); } // свет под слоем могли поменять с другого экрана
        });
      },
    };
  }

  const Overlay = { createLayers, createOver, createAlarm, over };
  if (typeof module !== 'undefined' && module.exports) module.exports = Overlay;
  else root.Overlay = Overlay;
})(typeof globalThis !== 'undefined' ? globalThis : this);
