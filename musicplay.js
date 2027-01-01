/*
 * musicplay.js — показ «Музыки»: часы звука, картинка движка (fx.js) и поток на ленты (stream.js). Без DOM.
 * Подключение: после wled.js, fleet.js, stream.js, score.js, fx.js; window.MusicPlay / require('./musicplay.js').
 *
 * createClock({media, latency()}) — где трек СЛЫШЕН сейчас, мс: часы <audio> идут рывками, здесь — плавно; прыжок виден сразу.
 * createShow({fleet, udp, now}) — ленты и кадры:
 *   set({score, preset, solo, mute, fade}) — что показывать; fade, мс — прежняя картинка перетекает в новую (трек разобран точнее посреди игры); layout: strips [{ip, a, b, rev, loop}], mode 'same'|'chain';
 *   light(true|false) — вывод на ленты; frame(t) — посчитать и послать; view() — кадр для экрана {n, rgb}; shown() — что ушло на ленту.
 *   over(слои) — что показать поверх картинки (overlay.js: речь помощника); на ленте и на экране.
 *   Опрос контроллеров заметил "lor" (аварийная кнопка на другом устройстве) — вывод сам выключается: on('override').
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Stream = root.Stream || (req ? req('./stream.js') : null), Fx = root.Fx || (req ? req('./fx.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), Over = root.Overlay || (req ? req('./overlay.js') : null), Strips = root.Strips || (req ? req('./strips.js') : null);

  function createClock(o) {
    const m = o.media, now = o.now || (() => (root.performance ? root.performance.now() : Date.now())), lat = o.latency || (() => 0);
    let base = 0, at = 0, on = false;
    function pos() {
      const raw = m.currentTime * 1000, t = now(), play = !m.paused && !m.seeking && !m.ended;
      if (!play) { on = false; base = raw; at = t; return raw; }
      if (!on) { on = true; base = raw; at = t; return raw; }
      const est = base + (t - at) * (m.playbackRate || 1), err = raw - est;
      if (Math.abs(err) > 120) { base = raw; at = t; return raw; } // перемотка или задержка загрузки
      base = est + err * 0.06; at = t; // понемногу к настоящим часам
      return base;
    }
    return { raw: pos, heard: () => pos() - (m.paused ? 0 : lat()), reset() { on = false; } };
  }

  function createShow(o) {
    const fleet = o.fleet, now = o.now || (() => Date.now());
    const subs = [], emit = (t, d) => subs.slice().forEach((f) => { try { f(t, d); } catch (e) { /* чужая ошибка */ } });
    let score = null, preset = null, solo = null, mute = null, strips = [], mode = 'same', want = false, outs = {}, scenes = {}, gen = 0, viewN = 60, layers = null, viewB = null;
    const cut = (n, s) => { const a = Math.round(clamp(s.a || 0, 0, 1) * n), b = Math.max(a + 1, Math.round(clamp(s.b == null ? 1 : s.b, 0, 1) * n)); return [a, b]; };
    const sel = () => fleet.selOnline();
    const conf = (d) => strips.find((s) => (s.mac && s.mac === d.mac) || s.ip === d.ip) || {};
    // план: у каждого контроллера — сколько светодиодов картинки и какой кусок общей
    function plan() {
      const l = sel().map((d) => { const n = (d.client && d.client.count) || 0, c = conf(d), [a, b] = cut(n, c); return { d, n, a, b, len: b - a, rev: !!c.rev, loop: !!c.loop }; }).filter((x) => x.n > 0);
      let off = 0; l.forEach((x) => { x.off = mode === 'chain' ? off : 0; off += x.len; });
      return { list: l, total: mode === 'chain' ? off : 0 };
    }
    function scene(n, loop) {
      const k = n + (loop ? 'o' : '');
      if (!scenes[k]) { const S = o.scene ? o.scene({ n, loop, score, preset, solo, mute }) : Fx.createScene({ score, preset, n, loop, solo, mute }); scenes[k] = { S, buf: new Float32Array(n * 3), t: null }; }
      return scenes[k];
    }
    // прежняя картинка на время перехода: считается рядом с новой и подмешивается всё слабее
    let old = null;
    function was(n, loop, t) { const k = n + (loop ? 'o' : ''), q = old.scenes[k] || (old.scenes[k] = { S: o.scene ? o.scene(Object.assign({ n, loop }, old.x)) : Fx.createScene(Object.assign({ n, loop }, old.x)), buf: new Float32Array(n * 3), t: null }); if (q.t !== t) { q.S.render(t, q.buf); q.t = t; } return q.buf; }
    function pic(n, loop, t) {
      const s = scene(n, loop); if (s.t !== t) { s.S.render(t, s.buf); s.t = t; } if (!old) return s; const k = (now() - old.at) / old.ms; if (k >= 1) { old = null; return s; }
      const a = was(n, loop, t), m = s.mix && s.mix.length === s.buf.length ? s.mix : (s.mix = new Float32Array(s.buf.length)), g = k * k * (3 - 2 * k); for (let i = 0; i < m.length; i++) m[i] = a[i] * (1 - g) + s.buf[i] * g; return { S: s.S, buf: m };
    }
    async function start(x) {
      const ip = x.d.ip, g = gen;
      const s = Stream.createStream({ udp: o.udp, client: x.d.client, ip, count: x.n, long: Strips.longest(x.d.client), fps: o.fps || 60, now, wait: o.wait, onState: () => emit('state') });
      outs[ip] = { s, n: x.n, buf: new Float32Array(x.n * 3), since: now(), ok: false };
      const r = await s.start().catch((e) => ({ ok: false, why: e.message }));
      if (g !== gen || !outs[ip] || outs[ip].s !== s) { s.stop(); return; }
      outs[ip].ok = r.ok; emit('state');
    }
    function sync() { // контроллер появился, пропал, перезагрузился — подстроиться на ходу
      if (!want) return;
      const P = plan(), have = new Set(P.list.map((x) => x.d.ip));
      Object.keys(outs).forEach((ip) => { if (!have.has(ip)) { outs[ip].s.stop({ quiet: true }); delete outs[ip]; emit('state'); } });
      P.list.forEach((x) => { const q = outs[x.d.ip]; if (!q) start(x); else if (q.n !== x.n) { q.s.stop(); delete outs[x.d.ip]; start(x); } });
    }
    fleet.on((type, d) => {
      if (type === 'online' || type === 'offline' || type === 'moved') sync();
      if (type === 'reset' && d && outs[d.ip]) { outs[d.ip].s.stop({ quiet: true }); delete outs[d.ip]; sync(); }
      if (type === 'change' && want) { // опрос принёс состояние: не перебили ли поток
        Object.keys(outs).forEach((ip) => { const q = outs[ip], dv = fleet.get(ip); if (q.ok && now() - q.since > 1500 && dv && dv.client && q.s.overridden(dv.client.state)) { api.light(false, { quiet: true }); emit('override', dv); } });
      }
    });
    const api = {
      on(f) { subs.push(f); },
      set(x) { old = x.fade > 0 && score && x.score ? { x: { score, preset, solo, mute }, scenes: scenes, at: now(), ms: x.fade } : null; if ('score' in x) score = x.score; if ('preset' in x) preset = x.preset; if ('solo' in x) solo = x.solo; if ('mute' in x) mute = x.mute; scenes = {}; },
      layout(x) { if (x.strips) strips = x.strips; if (x.mode) mode = x.mode; scenes = {}; old = null; sync(); },
      over(l) { layers = l; }, get score() { return score; }, get wanted() { return want; },
      sync, plan,
      light(v, x) {
        want = !!v; gen++;
        if (want) { outs = {}; sync(); } else { const l = Object.values(outs); outs = {}; l.forEach((q) => q.s.stop(x)); }
        emit('state');
      },
      // кадр: t — место трека, которое должно быть видно; gain — плавный вход и выход (0…1)
      frame(t, gain) {
        const k = gain == null ? 1 : gain;
        const top = want && layers && layers.active(); if (!want || (!score && !top)) return; const tt = now();
        const P = plan(), long = !score ? null : mode === 'chain' && P.total ? pic(P.total, P.list.length === 1 && P.list[0].loop, t) : null;
        P.list.forEach((x) => {
          const q = outs[x.d.ip]; if (!q || !q.s.on) return;
          const src = !score ? null : long || pic(x.len, x.loop, t), b = q.buf, m = top ? layers.mix(tt, P.total || x.len, x) : null; b.fill(0);
          if (src) for (let i = 0; i < x.len; i++) { const f = (x.off + (x.rev ? x.len - 1 - i : i)) * 3, to = (x.a + i) * 3; b[to] = src.buf[f] * k; b[to + 1] = src.buf[f + 1] * k; b[to + 2] = src.buf[f + 2] * k; }
          if (m) for (let i = 0; i < x.len; i++) Over.over(b, (x.a + i) * 3, m, (x.off + (x.rev ? x.len - 1 - i : i)) * 4);
          q.s.push(b); q.at = now();
        });
      },
      // что горит на первой ленте сейчас — последний отправленный кадр {n, rgb}; null — на ленту ничего не идёт
      shown() { const x = want && (score || (layers && layers.active())) && plan().list[0], q = x && outs[x.d.ip]; return q && q.at && q.s.on ? { n: x.n, rgb: q.buf } : null; },
      // кадр для экрана: та же картинка, что на первой ленте (нет лент — 60 светодиодов)
      view(t) { if (!score) return null; const P = plan(), x = P.list[0], n = mode === 'chain' && P.total ? P.total : x ? x.len : viewN, s = pic(n, x ? x.loop : false, t), m = layers && layers.mix(now(), n); let rgb = s.buf; if (m) { if (!viewB || viewB.length !== rgb.length) viewB = new Float32Array(rgb.length); viewB.set(rgb); rgb = viewB; for (let i = 0; i < n; i++) Over.over(rgb, i * 3, m, i * 4); } return { n, rgb, scene: s.S }; },
      sceneFor(n) { return score ? scene(n, false).S : null; },
      stat() { return Object.keys(outs).map((ip) => Object.assign({ ip }, outs[ip].s.stat())); },
      // свет видно позже отправки: сеть, показ ленты, половина кадра
      lagMs() { const l = plan().list; if (!l.length) return 0; const n = Math.max(...l.map((x) => Strips.longest(x.d.client) || x.n)), ws = Object.values(outs).some((q) => q.s.via === 'ws'); return Math.round((ws ? 45 : 8) + n * 0.03 + 500 / (ws ? 30 : Stream.maxFps(n))); },
      dispose() { api.light(false, { quiet: true }); subs.length = 0; },
    };
    return api;
  }

  const MusicPlay = { createClock, createShow };
  if (typeof module !== 'undefined' && module.exports) module.exports = MusicPlay;
  else root.MusicPlay = MusicPlay;
})(typeof globalThis !== 'undefined' ? globalThis : this);
