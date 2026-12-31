/*
 * parts-ui.js — вкладка «Части» экрана «Музыка»: полоска ленты с частями, карточки частей и волн, приказы голосом (part-talk.js). Считает и рисует свет parts.js.
 * Подключение: после parts.js, part-talk.js, colorpick.js; window.PartsUi. create({store, show, over, layers, fleet, lib, colorSets, music() → {score, t, live} | null, time() — место трека для экрана, base() — чем светит остальная лента,
 *   goPlay(), dialog, tip, changed() — показ начался или кончился}) → {show(узел), lit() — свет на ленту включили, stop(почему, сразу), order(приказ) → {say | bad, back}, state() — для голоса, touch(), feed(), cfg, running}
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; }, num1 = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
  const FRAC = [['all', 'Вся лента', [[0, 1]]], ['start', 'Начало', [[0, 1 / 3]]], ['mid', 'Середина', [[1 / 3, 2 / 3]]], ['end', 'Конец', [[2 / 3, 1]]], ['left', 'Левая половина', [[0, 0.5]]], ['right', 'Правая половина', [[0.5, 1]]], ['edges', 'Края', [[0, 1 / 6], [5 / 6, 1]]]];
  const TINT = ['#FFB347', '#5CA8FF', '#4CD08A', '#FF6FB5', '#B48CFF', '#FFE066', '#4FD8D0', '#FF7A5C'];
  function create(o) {
    const P = root.Parts, { store, show, over, lib, colorSets, tip } = o; let box = null, openId = '', raf = 0, drag = null, putT = 0;
    const plan = () => show.plan(), N = () => { const p = plan(), n = p.total || (p.list[0] && p.list[0].len) || 0; if (n && n !== store.get('music.partsN', 0)) store.set('music.partsN', n); return n || store.get('music.partsN', 0) || 60; };
    const frac = (l, n) => P.tidy(l.map(([a, b]) => [Math.round(a * n), Math.round(b * n)]), n), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const own = (id) => lib.presets().find((p) => p.id === id);
    const parts = P.createParts({ cfg: store.get('music.parts', {}), music: o.music, preset: (p, sc) => (own(p.set) || P.basePreset(p, sc)), color: (p) => { const c = p.col; if (!c.palette) return null; const s = c.pid && colorSets.get(c.pid); return s ? { palette: 'custom', colors: s.c } : c; }, changed: () => { o.changed(); setTimeout(draw, 0); } });
    parts.layers.forEach((l) => o.layers.add(l));
    const cfg = () => parts.cfg, save = (x) => { parts.set(x); store.set('music.parts', parts.cfg); }, copy = () => JSON.parse(JSON.stringify(parts.cfg));
    // показать: аварийный свет главнее — тогда сказать, а не молчать
    const alarmed = () => (show.wanted ? '' : o.fleet.selOnline().map((d) => (d.client && d.client.state ? over.alarm.look(d.ip, d.client.state, d.client.count) : '')).find(Boolean) || '');
    function start() { if (!parts.cfg.on) save(Object.assign(copy(), { on: true })); if (!parts.any()) return ''; const a = alarmed(); if (a) return a === 'light' ? 'Горит аварийный свет. Сначала включите обычный — потом части.' : 'Всё погашено аварийной кнопкой. Сначала включите свет.'; if (!show.wanted) over.begin(); parts.run(true); return ''; }
    // правка: сразу на ленту; на ползунках — не чаще 20 раз в секунду
    function edit(kind, id, x, x2) { const c = copy(), l = kind === 'wave' ? c.waves : c.list, i = l.findIndex((q) => q.id === id); if (i < 0) return; Object.assign(l[i], x); const f = () => { save(c); if (x.leds) parts.mark(id, 1600); }; clearTimeout(putT); if (x2 && x2.live) putT = setTimeout(f, 50); else { f(); if (!(x2 && x2.quiet)) draw(); } }
    function drop(kind, id) { const was = copy(), c = copy(), q = (kind === 'wave' ? c.waves : c.list).find((x) => x.id === id); if (!q) return; c.list = c.list.filter((x) => x.id !== id); c.waves = c.waves.filter((x) => x.id !== id); save(c); if (openId === id) openId = ''; draw(); tip((kind === 'wave' ? 'Волна' : 'Часть') + ' «' + q.name + '» удалена', false, { text: 'Вернуть', fn: () => { save(was); draw(); } }); }
    function newName(l, base) { let n = base, k = 2; while (l.some((x) => x.name === n)) n = base + ' ' + k++; return n; }
    function addPart(x) { const c = copy(), n = N(); if (c.list.length >= P.LIMIT.parts) { tip('Больше ' + P.LIMIT.parts + ' частей не поместится — удалите лишнюю', true); return null; } const p = P.normPart(Object.assign({ n, name: newName(c.list, 'Часть ' + (c.list.length + 1)) }, x), c.list.length); c.on = true; c.list.push(p); save(c); return p; }
    function addWave(x) { const c = copy(); if (c.waves.length >= P.LIMIT.waves) { tip('Больше ' + P.LIMIT.waves + ' волн не поместится — удалите лишнюю', true); return null; } const w = P.normWave(Object.assign({ name: newName(c.waves, 'Волна ' + (c.waves.length + 1)) }, x), c.waves.length); c.on = true; c.waves.push(w); save(c); return w; }
    function split(k) { const n = N(), c = copy(); c.on = true; c.list = Array.from({ length: k }, (_, i) => P.normPart({ n, name: 'Часть ' + (i + 1), kind: 'same', leds: [[Math.round(i * n / k), Math.round((i + 1) * n / k)]] }, i)); save(c); return c; }

    // ---------- словами ----------
    const setName = (p) => { if (p.kind === 'music') return p.set === 'auto' ? 'Режиссёр' : (own(p.set) || root.Presets.get(p.set) || { name: 'Универсальный' }).name; return (own(p.set) || root.Ambient.get(p.set) || root.Ambient.get(root.Ambient.DEFAULT)).name; };
    const hearName = (p) => (p.hear.length ? 'слушает: ' + p.hear.map((k) => P.HEAR[k][0].toLowerCase()).join(', ') : 'под музыку');
    const about = (p) => { const t = p.kind === 'music' ? '«' + setName(p) + '», ' + hearName(p) : p.kind === 'amb' ? '«' + setName(p) + '», без музыки' : p.kind === 'color' ? 'цвет — ' + root.Talk.nameOf(p.c) : p.kind === 'same' ? 'как вся лента' : 'темно'; return t + (p.bri < 100 && p.kind !== 'dark' ? ', яркость ' + p.bri + ' %' : ''); };
    const every = (v) => (v >= 60 && v % 60 === 0 ? (v === 60 ? 'раз в минуту' : 'раз в ' + v / 60 + ' мин') : 'каждые ' + num1(v) + ' с');
    const aboutW = (w) => every(w.every) + ', за ' + num1(w.dur) + ' с, длина ' + w.len + ' %' + (w.where !== 'all' ? ', в части «' + (cfg().list.find((p) => p.id === w.where) || {}).name + '»' : '');
    const secs = (v) => { const k = Math.abs(Math.round(v)) % 100, d = k % 10; return num1(v) + ' ' + (v % 1 ? 'секунды' : k > 10 && k < 20 ? 'секунд' : d === 1 ? 'секунду' : d > 1 && d < 5 ? 'секунды' : 'секунд'); };
    const sayW = (w) => 'Волна ' + (w.every === 1 ? 'каждую секунду' : w.every >= 60 && w.every % 60 === 0 ? every(w.every).replace('мин', 'минуты') : w.every % 10 === 1 && w.every !== 11 ? 'раз в ' + secs(w.every) : 'каждые ' + secs(w.every)) + ', пробегает за ' + secs(w.dur) + ', длина — ' + ({ 25: 'четверть', 33: 'треть', 50: 'половина' }[w.len] ? { 25: 'четверть', 33: 'треть', 50: 'половина' }[w.len] + (w.where === 'all' ? ' ленты' : ' части') : w.len === 100 ? (w.where === 'all' ? 'вся лента' : 'вся часть') : w.len + ' %') + '.';
    const ledsOf = (p) => { const n = N(), l = P.fit(p.leds, p.n, n), k = P.count(l), t = P.tellLeds(l); return { l, n, k, t, short: t.length > 26 ? k + ' св. отдельно' : t }; };

    // ---------- полоска: свет сейчас, под ним — части ----------
    function paint() {
      raf = 0; const c = box && box.querySelector('#ptBar'); if (!c || !c.isConnected) return; const D = root.devicePixelRatio || 1, W = c.clientWidth, H = 74; if (W && document.visibilityState === 'visible') {
        if (c.width !== Math.round(W * D)) { c.width = Math.round(W * D); c.height = H * D; } const x = c.getContext('2d'); x.setTransform(D, 0, 0, D, 0, 0); x.fillStyle = '#0b0c0e'; x.fillRect(0, 0, W, H); const n = N(), w = W / n;
        let f = show.wanted || !over.on ? show.view(o.time()) : over.shown(), px = f && f.rgb, m = f && f.n; if (!f || (!show.wanted && !over.on && !show.score)) { const q = parts.running && o.layers.mix(Date.now(), n); if (q) { px = q; m = n; } } const st = px ? px.length / m : 3;
        if (px) for (let i = 0; i < n; i++) { const j = Math.min(m - 1, Math.floor(i * m / n)) * st; x.fillStyle = 'rgb(' + root.Stream.toSrgb(px[j]) + ',' + root.Stream.toSrgb(px[j + 1]) + ',' + root.Stream.toSrgb(px[j + 2]) + ')'; x.fillRect(i * w, 6, Math.max(w - (w > 4 ? 1 : 0), w > 4 ? 1 : w + 0.5), 26); }
        x.font = '600 12px system-ui, sans-serif'; x.textBaseline = 'middle';
        // у каждого светодиода — та часть, что лежит сверху; подпись — на самом длинном видном куске
        const own2 = new Int16Array(n).fill(-1), L = cfg().list; L.forEach((p, i) => { if (p.on || p.id === openId) P.fit(p.leds, p.n, n).forEach(([a, b]) => own2.fill(i, a, b)); }); const best = {};
        for (let a = 0; a < n;) { let b = a + 1; while (b < n && own2[b] === own2[a]) b++; const i = own2[a]; if (i >= 0) { const p = L[i], X = a * w, len = Math.max(1.5, (b - a) * w), on = p.id === openId; x.fillStyle = TINT[i % TINT.length]; x.globalAlpha = p.on ? 1 : 0.35; x.fillRect(X, 38, len, on ? 22 : 4); if (!on) { x.globalAlpha *= 0.28; x.fillRect(X, 42, len, 18); } x.globalAlpha = 1; if (!best[i] || best[i][1] < len) best[i] = [X, len]; } a = b; }
        Object.keys(best).forEach((i) => { const [X, len] = best[i], p = L[i]; if (len < 34) return; x.save(); x.beginPath(); x.rect(X, 38, len - 3, 22); x.clip(); x.fillStyle = p.id === openId ? '#15120a' : '#e9e9ec'; x.fillText(p.name, X + 6, 51); x.restore(); });
        const sel1 = L.find((p) => p.id === openId), sq = sel1 && P.fit(sel1.leds, sel1.n, n); if (sq && sq.length === 1) sq[0].forEach((e) => { x.fillStyle = '#fff'; x.fillRect(clamp(e * w - 2, 0, W - 4), 34, 4, 30); });
        x.fillStyle = '#9a9ca3'; x.font = '11px system-ui, sans-serif'; x.fillText('1', 1, 68); const t = String(n); x.fillText(t, W - x.measureText(t).width - 1, 68);
      }
      raf = root.requestAnimationFrame(paint);
    }
    function barEvents(c) {
      const at = (e) => { const r = c.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); }, hit = (u) => { const n = N(), i = Math.min(n - 1, Math.floor(u * n)), l = cfg().list; for (let k = l.length - 1; k >= 0; k--) if (P.fit(l[k].leds, l[k].n, n).some(([a, b]) => i >= a && i < b)) return l[k]; return null; };
      c.onpointerdown = (e) => {
        if (e.button) return; const u = at(e), n = N(), p = cfg().list.find((x) => x.id === openId), q = p && P.fit(p.leds, p.n, n), near = 22 / c.clientWidth;
        if (q && q.length === 1) { const a = Math.abs(u - q[0][0] / n), b = Math.abs(u - q[0][1] / n); if (Math.min(a, b) < near) { drag = { id: p.id, side: a < b ? 0 : 1, q: q[0].slice(), n, moved: false }; c.setPointerCapture(e.pointerId); e.preventDefault(); return; } }
        drag = { tap: hit(u), x: e.clientX, y: e.clientY };
      };
      c.onpointermove = (e) => {
        if (!drag || drag.tap !== undefined) return; const n = drag.n; let v = Math.round(at(e) * n); const w = c.clientWidth / n, stick = Math.max(1, 6 / w); let best = stick; cfg().list.forEach((p) => { if (p.id !== drag.id) P.fit(p.leds, p.n, n).forEach((r) => r.forEach((z) => { const d = Math.abs(z - v); if (d <= best) { best = d; drag.to = z; } })); }); if (drag.to != null) { v = drag.to; drag.to = null; } // край липнет к краю соседней части
        const q = drag.q; if (drag.side) q[1] = clamp(v, q[0] + 1, n); else q[0] = clamp(v, 0, q[1] - 1); drag.moved = true; const cc = copy(), p = cc.list.find((x) => x.id === drag.id); if (!p) return; p.leds = [q.slice()]; p.n = n; parts.set(cc); parts.mark(p.id, 700); const a = box.querySelector('#ptA'), b = box.querySelector('#ptB'); if (a) a.value = q[0] + 1; if (b) b.value = q[1]; const s = box.querySelector('#ptLeds'); if (s) s.value = P.tellLeds([q]);
      };
      const end = (e) => { const d = drag; drag = null; if (!d) return; if (d.tap !== undefined) { if (e.type === 'pointerup' && d.tap && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 12) { openId = d.tap.id; draw(); parts.mark(openId, 1200); } return; } if (d.moved) { store.set('music.parts', parts.cfg); draw(); } }; c.onpointerup = end; c.onpointercancel = end;
    }

    // ---------- карточки ----------
    const chips = (b, id, l, now, fn) => { const c = el('div', 'chips'); c.id = id; l.forEach(([k, t]) => { const on = Array.isArray(now) ? now.includes(k) : k === now, x = el('button', on ? 'on' : '', t); x.type = 'button'; x.dataset.k = k; x.setAttribute('aria-pressed', on); x.onclick = () => fn(k); c.appendChild(x); }); b.appendChild(c); return c; };
    const label = (b, t) => b.appendChild(el('div', 'ptL', t)), note = (b, t) => b.appendChild(el('div', 'dim', t)), btn = (b, id, t, fn, cls) => { const x = el('button', cls || '', t); x.type = 'button'; x.id = id; x.onclick = fn; b.appendChild(x); return x; };
    const slide = (b, id, title, [a, z, s], v, fmt, fn) => { const w = el('div'), h = el('div', 'row'), out = el('b', '', fmt(v)), i = el('input'); h.append(el('span', 'grow', title), out); i.type = 'range'; i.id = id; i.min = a; i.max = z; i.step = s; i.value = v; i.setAttribute('aria-label', title); i.oninput = () => { out.textContent = fmt(+i.value); fn(+i.value, { live: true }); }; i.onchange = () => fn(+i.value, null); w.append(h, i); b.appendChild(w); return i; };
    const tick = (b, id, on, t, fn) => { const l = el('label', 'row'), i = el('input'); i.type = 'checkbox'; i.id = id; i.checked = on; i.onchange = () => fn(i.checked); l.append(i, el('span', '', t)); b.appendChild(l); return i; };
    const swatch = (b, id, hex, title, fn) => { const x = el('button', 'ptSw'), i = el('i'); x.type = 'button'; x.id = id; i.style.background = hex; x.append(i, title); x.onclick = () => root.ColorPick.open({ value: hex, title, onInput: (v) => { i.style.background = v; fn(v, { live: true }); }, onDone: (v) => fn(v, null) }); b.appendChild(x); return x; };
    const sel = (b, id, title, l, now, fn) => { const s = el('select'); s.id = id; s.setAttribute('aria-label', title); s.style.width = '100%'; l.forEach(([k, t]) => { const q = el('option', '', t); q.value = k; s.appendChild(q); }); s.value = now; s.onchange = () => fn(s.value); b.appendChild(s); return s; };
    const step = (b, id, title, v, a, z, fn) => { const r = el('div', 'row ptStep'), m = btn(r, id + 'M', '−', () => fn(clamp(v - 1, a, z))), i = el('input'), p = el('button', '', '+'); m.setAttribute('aria-label', title + ' — на один меньше'); i.type = 'number'; i.id = id; i.min = a; i.max = z; i.value = v; i.setAttribute('aria-label', title); i.onchange = () => fn(clamp(Math.round(+i.value) || a, a, z)); p.type = 'button'; p.id = id + 'P'; p.setAttribute('aria-label', title + ' — на один больше'); p.onclick = () => fn(clamp(v + 1, a, z)); r.prepend(el('span', 'grow', title)); r.append(i, p); b.appendChild(r); };
    const colorBtn = (b, p) => { const c = p.col, s = c.pid && colorSets.get(c.pid), l = s ? s.c : c.palette === 'custom' ? c.colors : c.palette ? (colorSets.get(c.palette) || {}).c : null, x = btn(b, 'ptCol', '', () => o.dialog('Цвета части', (d) => { const w = el('div'); d.appendChild(w); let t = 0; root.ColorPick.panel(w, { auto: true, autoName: 'Как у режима', tip, value: () => { const q = cfg().list.find((y) => y.id === p.id) || p; return { id: q.col.pid || (q.col.palette === 'custom' ? '' : q.col.palette || 'auto'), c: q.col.colors }; }, pick: (id, cc, live) => { const col = id === 'auto' ? {} : root.Colors.READY[id] ? { palette: id } : { palette: 'custom', colors: cc, pid: id }; clearTimeout(t); if (live) t = setTimeout(() => { edit('part', p.id, { col }, { quiet: true }); }, 40); else edit('part', p.id, { col }); parts.touch(); } }); })), i = el('i'); x.className = 'ptSw'; i.style.background = l ? 'linear-gradient(90deg,' + l.slice(1).join() + ')' : 'conic-gradient(#f55,#fd5,#5f8,#5cf,#a5f,#f55)'; x.append(i, 'Цвета: ' + (s ? '«' + s.name + '»' : c.palette === 'custom' ? 'свои' : c.palette ? '«' + colorSets.get(c.palette).name + '»' : 'как у режима')); };
    const pc = (v) => v + ' %';
    function partForm(b, p) {
      const L = ledsOf(p), set = (x, x2) => edit('part', p.id, x, x2), place = (l) => set({ leds: l, n: L.n });
      label(b, 'Где'); chips(b, 'ptWhere', FRAC.map(([k, t]) => [k, t]), (FRAC.find(([, , f]) => same(frac(f, L.n), L.l)) || [''])[0], (k) => place(frac(FRAC.find((x) => x[0] === k)[2], L.n)));
      if (L.l.length === 1) { const [a, z] = L.l[0], g = el('div', 'ptTwo'); step(g, 'ptA', 'С какого', a + 1, 1, z, (v) => place([[v - 1, z]])); step(g, 'ptB', 'По какой', z, a + 1, L.n, (v) => place([[a, v]])); b.appendChild(g); }
      const lr = el('label', 'ptLeds'), li = el('input'); li.type = 'text'; li.id = 'ptLeds'; li.value = L.t; li.maxLength = 400; li.autocomplete = 'off'; li.setAttribute('aria-label', 'Светодиоды: номера'); li.onchange = () => { const q = P.parseLeds(li.value, L.n); if (!q) { tip('Не поняла номера. Напишите так: 1–74, 100 или 1–' + L.n + ' через 10. Всего светодиодов — ' + L.n + '.', true); li.value = L.t; return; } place(q); }; lr.append(el('span', '', 'Или по номерам, всего ' + L.k), li); b.appendChild(lr); note(b, 'Отдельные — через запятую: 5, 12, 100. Каждый десятый: 1–' + L.n + ' через 10.');
      if (parts.running) btn(b, 'ptMark', 'Мигнуть краями на ленте', () => { parts.mark(p.id, 2500); });
      label(b, 'Чем светит'); chips(b, 'ptKind', Object.entries(P.KINDS).map(([k, v]) => [k, v[0]]), p.kind, (k) => set({ kind: k, set: k === p.kind ? p.set : k === 'amb' ? 'a-fire' : 'auto' })); note(b, P.KINDS[p.kind][1].replace(/^./, (x) => x.toUpperCase()) + '.');
      if (p.kind === 'music') {
        sel(b, 'ptSet', 'Режим', [['auto', 'Режиссёр']].concat(lib.presets().filter((q) => !q.amb).map((q) => [q.id, q.name])), own(p.set) || root.Presets.get(p.set) ? p.set : 'auto', (v) => set({ set: v }));
        label(b, 'На что отзывается'); chips(b, 'ptHear', [['', 'На всё']].concat(Object.entries(P.HEAR).map(([k, v]) => [k, v[0]])), p.hear.length ? p.hear : [''], (k) => set({ hear: !k ? [] : p.hear.includes(k) ? p.hear.filter((x) => x !== k) : p.hear.concat(k) }));
      }
      if (p.kind === 'amb') sel(b, 'ptSet', 'Вид', root.Ambient.LIST.concat(lib.presets().filter((q) => q.amb)).map((q) => [q.id, q.name]), own(p.set) || root.Ambient.get(p.set) ? p.set : root.Ambient.DEFAULT, (v) => set({ set: v }));
      if (p.kind === 'music' || p.kind === 'amb') colorBtn(b, p); if (p.kind === 'color') swatch(b, 'ptC', p.c, 'Цвет части', (v, x2) => set({ c: v }, x2));
      if (p.kind === 'amb') slide(b, 'ptSpeed', 'Скорость', [0, 100, 5], p.speed == null ? 40 : p.speed, (v) => (v < 30 ? 'медленно' : v > 65 ? 'быстро' : 'средне'), (v, x2) => set({ speed: v }, x2));
      if (p.kind !== 'dark') slide(b, 'ptBri', 'Яркость не выше', [5, 100, 5], p.bri, pc, (v, x2) => set({ bri: v }, x2));
      if (p.kind === 'music' || p.kind === 'amb') { tick(b, 'ptSoft', p.soft, 'Без вспышек', (v) => set({ soft: v })); tick(b, 'ptRev', p.rev, 'Картинка с другого конца', (v) => set({ rev: v })); }
      const cross = cfg().list.some((q) => q.id !== p.id && q.on && P.fit(q.leds, q.n, L.n).some(([a, z]) => L.l.some(([c, d]) => a < d && z > c))); if (cross) { note(b, 'Задевает другую часть: видна та, что ниже в списке.'); if (cfg().list[cfg().list.length - 1].id !== p.id) btn(b, 'ptTop', 'Показывать поверх остальных', () => { const c = copy(), i = c.list.findIndex((x) => x.id === p.id); c.list.push(c.list.splice(i, 1)[0]); save(c); draw(); }); }
      tailForm(b, 'part', p);
    }
    function waveForm(b, w) {
      const set = (x, x2) => edit('wave', w.id, x, x2), n = N(), lens = cfg().list.length && w.where !== 'all' ? ledsOf(cfg().list.find((p) => p.id === w.where)).k : n;
      const cs = el('div', 'ptTwo'); swatch(cs, 'ptWc', w.c, 'Волна', (v, x2) => set({ c: v }, x2)); swatch(cs, 'ptWt', w.tail, 'Хвост', (v, x2) => set({ tail: v }, x2)); b.appendChild(cs);
      slide(b, 'ptEvery', 'Повторять', [0.5, Math.max(60, w.every), 0.5], w.every, every, (v, x2) => set({ every: v }, x2)); slide(b, 'ptDur', 'Пробегает за', [0.3, Math.max(15, w.dur), 0.1], w.dur, (v) => num1(v) + ' с', (v, x2) => set({ dur: v }, x2));
      slide(b, 'ptLen', 'Длина', [3, 100, 1], w.len, (v) => v + ' %, ' + Math.max(1, Math.round(v * lens / 100)) + ' св.', (v, x2) => set({ len: v }, x2)); slide(b, 'ptShare', 'Из них хвост', [0, 90, 5], w.share, (v) => (v ? v + ' %' : 'без хвоста'), (v, x2) => set({ share: v }, x2));
      label(b, 'Куда бежит'); chips(b, 'ptDir', Object.entries(P.DIRS), w.dir, (k) => set({ dir: k })); if (cfg().list.length) { label(b, 'Где'); sel(b, 'ptWw', 'Где бежит', [['all', 'По всей ленте']].concat(cfg().list.map((p) => [p.id, 'В части «' + p.name + '»'])), w.where, (v) => set({ where: v })); }
      slide(b, 'ptWBri', 'Яркость', [5, 100, 5], w.bri, pc, (v, x2) => set({ bri: v }, x2)); if (parts.running) btn(b, 'ptGo', 'Пустить сейчас', () => parts.restart(w.id)); tailForm(b, 'wave', w);
    }
    function tailForm(b, kind, q) { const r = el('div', 'row'), i = el('input', 'grow'); i.type = 'text'; i.id = 'ptName'; i.maxLength = 40; i.value = q.name; i.setAttribute('aria-label', 'Название'); i.onchange = () => { if (i.value.trim()) edit(kind, q.id, { name: i.value.trim() }); else i.value = q.name; }; i.onkeydown = (e) => { if (e.key === 'Enter') i.blur(); }; r.appendChild(i); btn(r, 'ptDel', 'Удалить', () => drop(kind, q.id)); b.appendChild(r); }
    function card(b, kind, q, i) {
      const r = el('div', 'box ptCard' + (q.on ? '' : ' off')), h = el('div', 'row'), k = el('input'), t = el('button', 'ptHead'), m = el('i'), s = el('span', 'grow'), op = openId === q.id; r.dataset.id = q.id; k.type = 'checkbox'; k.checked = q.on; k.setAttribute('aria-label', 'Показывать «' + q.name + '»'); k.onchange = () => edit(kind, q.id, { on: k.checked }); t.type = 'button'; t.setAttribute('aria-expanded', op); m.style.background = kind === 'wave' ? 'linear-gradient(90deg,' + q.tail + ',' + q.c + ')' : TINT[i % TINT.length];
      s.append(el('b', '', q.name), el('small', '', kind === 'wave' ? aboutW(q) : ledsOf(q).short + ' · ' + about(q))); t.append(m, s, el('em', '', op ? '▴' : '▾')); t.onclick = () => { openId = op ? '' : q.id; draw(); if (!op && kind === 'part') parts.mark(q.id, 1200); }; h.append(k, t); r.appendChild(h); if (op) { const f = el('div', 'ptForm'); r.appendChild(f); (kind === 'wave' ? waveForm : partForm)(f, q); } b.appendChild(r);
    }
    function draw() {
      if (!box || !box.isConnected || drag) return; const a = document.activeElement, keep = a && box.contains(a) ? a.id : '', c = cfg(), bar = box.querySelector('#ptBar'); box.textContent = ''; const any = c.list.length + c.waves.length;
      if (bar) box.appendChild(bar); else { const x = el('canvas'); x.id = 'ptBar'; x.setAttribute('aria-label', 'Лента и её части: нажмите на часть, чтобы открыть; края открытой части можно тянуть'); box.appendChild(x); barEvents(x); }
      if (any) { const r = parts.running, w = btn(box, 'ptOn', r ? 'Части и волны: показаны' : 'Показать части и волны', () => { if (r) { parts.run(false, ''); save(Object.assign(copy(), { on: false })); } else { const e = start(); if (e) tip(e, true); } draw(); }, r ? 'on' : ''); w.style.width = '100%'; if (!r && parts.why) note(box, 'Остановлено: ' + parts.why + '.'); const y = note(box, ''); y.id = 'ptWhy'; }
      else note(box, 'Здесь лента делится на части: одна отзывается на музыку, другая горит огнём, третья темнеет. Поверх можно пустить волны.');
      label(box, 'Части'); if (!c.list.length) { const r = el('div', 'row'); r.append(el('span', 'dim', 'Разделить поровну на')); [2, 3, 4].forEach((k) => btn(r, 'ptSplit' + k, String(k), () => { const q = split(k); openId = q.list[0].id; const e = start(); if (e) tip(e, true); draw(); })); box.appendChild(r); }
      c.list.forEach((p, i) => card(box, 'part', p, i)); const rs = el('div', 'row ptRest'); rs.append(el('span', 'grow dim', (c.list.length ? 'Остальная лента: ' : 'Вся лента: ') + o.base())); btn(rs, 'ptRest', 'Сменить', o.goPlay); box.appendChild(rs);
      btn(box, 'ptAdd', '+ Часть', () => { const n = N(), free = P.rest(c.list, n).sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0], p = addPart({ kind: 'amb', set: 'a-fire', leds: free && c.list.length && free[1] - free[0] >= n / 20 ? [free] : frac([[1 / 3, 2 / 3]], n) }); if (!p) return; openId = p.id; const e = start(); if (e) tip(e, true); draw(); scroll(p.id); }).style.width = '100%';
      label(box, 'Волны'); c.waves.forEach((w, i) => card(box, 'wave', w, i)); btn(box, 'ptWave', '+ Волна', () => { const w = addWave({}); if (!w) return; openId = w.id; const e = start(); if (e) tip(e, true); draw(); scroll(w.id); }).style.width = '100%';
      note(box, 'Голосом: «левую половину сделай огнём», «середина слушает только бас», «каждые пять секунд пробегает оранжевая волна с синим хвостом».');
      if (keep) { const q = document.getElementById(keep); if (q && box.contains(q)) q.focus({ preventScroll: true }); } if (!raf) raf = root.requestAnimationFrame(paint);
    }
    const scroll = (id) => setTimeout(() => { const n = box && box.querySelector('[data-id="' + id + '"]'); if (n) n.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 30);
    let since = 0; setInterval(() => { const y = box && box.isConnected && box.querySelector('#ptWhy'); if (!y) return; const dead = parts.running && !show.wanted && !over.on; since = dead ? since + 1 : 0; const t = since > 2 ? 'На ленте не видно: ' + (over.why() || 'подключаю') + '.' : ''; if (y.textContent !== t) y.textContent = t; }, 700);

    // ---------- голос ----------
    function ledsFor(pl, n) {
      if (pl.part) { const p = cfg().list.find((x) => x.id === pl.part); return p ? P.fit(p.leds, p.n, n) : null; } if (pl.rest) { const r = P.rest(cfg().list.filter((p) => p.on && p.name !== 'Остальная лента'), n); return r.length ? r : null; } if (pl.frac) return frac(pl.frac, n);
      if (pl.last) return [[Math.max(0, n - pl.last), n]]; if (pl.every) return P.parseLeds('1–' + n + ' через ' + Math.max(1, pl.every), n); const l = (pl.leds || []).filter(([a]) => a >= 1 && a <= n); return l.length ? P.tidy(l.map(([a, b]) => [Math.min(a, b) - 1, Math.max(a, b)]), n) : null;
    }
    const nameFor = (pl, l) => pl.name || (pl.rest ? 'Остальная лента' : pl.every ? 'Каждый ' + pl.every + '-й' : pl.last ? 'Последние ' + pl.last : (P.count(l) === 1 ? 'Светодиод ' : 'Светодиоды ') + P.tellLeds(l)).slice(0, 40);
    const find = (l, n) => cfg().list.map((p) => [P.alike(P.fit(p.leds, p.n, n), l, n), p]).filter((x) => x[0] > 0.9).sort((a, b) => b[0] - a[0]).map((x) => x[1])[0] || null;
    function lookTo(p, k) { // приказ «чем светит» → правка части; p — нынешняя или null
      const x = {}, five = k.colors ? root.Talk.roles(k.colors) : null, moving = p && (p.kind === 'music' || p.kind === 'amb'); if (k.off) return { kind: 'dark' };
      if (k.mode) { const q = own(k.mode); if (q) { x.kind = q.amb ? 'amb' : 'music'; x.set = q.id; x.col = {}; } else { x.kind = root.Ambient.get(k.mode) ? 'amb' : 'music'; x.set = k.mode; } }
      else if (k.kind === 'color' && moving) x.col = { palette: 'custom', colors: five }; else if (k.kind) { x.kind = k.kind; if (k.kind === 'color') x.c = root.Talk.hexOf(k.colors[0]); else { x.set = k.set || (p && p.kind === k.kind ? p.set : k.kind === 'amb' ? 'a-glow' : 'auto'); if (p && p.kind !== k.kind || k.set) x.col = {}; } }
      if (five && k.kind !== 'color') x.col = { palette: 'custom', colors: five }; if (k.pal) { const s = colorSets.get(k.pal); if (s) x.col = s.ready ? { palette: s.id } : { palette: 'custom', colors: s.c, pid: s.id }; if (!x.kind && !moving) { x.kind = 'amb'; x.set = 'a-glow'; } }
      if (k.hear) x.hear = k.hear; else if (k.kind === 'music') x.hear = []; if (k.soft) x.soft = true; const b0 = p ? p.bri : 100; if (k.bri != null) x.bri = k.bri; if (k.briBy) x.bri = clamp(k.briBy === -50 ? Math.round(b0 / 2) : b0 + k.briBy, 5, 100); if (k.speed != null) x.speed = k.speed; if (k.speedBy) x.speed = clamp((p && p.speed != null ? p.speed : 40) + k.speedBy, 0, 100);
      if (!p && !x.kind) x.kind = 'same'; if (p && p.kind === 'dark' && !x.kind) x.kind = 'same'; return x;
    }
    function order(q) {
      const was = copy(), run = parts.running, n = N(), back = () => { save(was); if (run) parts.run(true); else parts.run(false, ''); draw(); }, ok = (say, quiet) => { const e = quiet ? '' : start(); draw(); return e ? { bad: say + ' ' + e, back } : { say, back }; }, c = copy();
      if (q.do === 'part') {
        if (q.act === 'off') { if (!c.list.some((p) => p.on)) return { say: 'Частей на ленте и так нет.' }; c.list.forEach((p) => { p.on = false; }); save(c); return ok('Убрала части: вся лента светит одинаково.', !c.waves.some((w) => w.on)); }
        if (q.act === 'on') { if (!c.list.length) return { bad: 'Частей пока нет. Скажите, например: «Левую половину сделай огнём».' }; c.list.forEach((p) => { p.on = true; }); save(c); return ok('Вернула части.'); }
        if (q.act === 'clear') { if (!c.list.length) return { say: 'Частей и так нет.' }; c.list = []; save(c); return ok('Удалила все части.', !c.waves.some((w) => w.on)); }
        if (q.act === 'split') { const s = split(q.k); openId = s.list[0].id; return ok('Разделила ленту на ' + q.k + '. Теперь скажите, чем светить каждой: «первая часть — огонь».'); }
        if (q.act === 'del') { const l = ledsFor(q.place, n), p = q.place.part ? c.list.find((x) => x.id === q.place.part) : l && find(l, n); if (!p) return { bad: 'Такой части нет.' }; c.list = c.list.filter((x) => x.id !== p.id); save(c); return ok('Убрала часть «' + p.name + '».', !c.list.length && !c.waves.length); }
        const said = [], items = q.items.slice().sort((a, b) => !!a.place.rest - !!b.place.rest); for (const it of items) {
          if (it.look.keep) continue; const l = ledsFor(it.place, n); if (!l) { save(was); return { bad: it.place.rest ? 'Остальной ленты нет: части заняли её всю.' : 'На ленте ' + n + ' светодиодов — таких номеров нет.' }; }
          const p = it.place.part ? cfg().list.find((x) => x.id === it.place.part) : find(l, n), x = lookTo(p, it.look); let r = p; if (p) { edit('part', p.id, Object.assign({ on: true }, x), { quiet: true }); r = cfg().list.find((y) => y.id === p.id); } else r = addPart(Object.assign({ leds: l, name: newName(cfg().list, nameFor(it.place, l)) }, x)); if (!r) { save(was); return { bad: 'Частей уже слишком много.' }; } openId = r.id; said.push('«' + r.name + '» — ' + about(r).replace(/[«»]/g, ''));
        }
        return said.length ? ok(said.join('; ') + '.') : { say: 'Оставила как есть.' };
      }
      const w0 = c.waves[c.waves.length - 1];
      if (q.act === 'del') { if (!c.waves.length) return { say: 'Волн и так нет.' }; if (q.all || c.waves.length === 1) c.waves = []; else c.waves.pop(); save(c); return ok(q.all && was.waves.length > 1 ? 'Убрала все волны.' : 'Убрала волну.', !c.list.some((p) => p.on) && !c.waves.length); }
      if (q.act === 'off' || q.act === 'on') { if (!c.waves.length) return { bad: 'Волн пока нет. Скажите, например: «Каждые пять секунд пробегает оранжевая волна».' }; c.waves.forEach((w) => { w.on = q.act === 'on'; }); save(c); return ok(q.act === 'on' ? 'Вернула волны.' : 'Волны остановила.', q.act === 'off' && !c.list.some((p) => p.on)); }
      const x = {}, b = q.act === 'change' ? w0 : null; ['every', 'dur', 'len', 'c', 'tail', 'share', 'dir', 'bri'].forEach((k) => { if (q[k] != null) x[k] = k === 'c' || k === 'tail' ? root.Talk.hexOf(q[k]) : q[k]; }); if (q.leds) x.len = clamp(Math.round(q.leds * 100 / n), 3, 100); if (q.more && b) Object.keys(q.more).forEach((k) => { x[k] = b[k] * q.more[k]; }); if (q.briBy) x.bri = clamp((b ? b.bri : 100) + q.briBy, 5, 100);
      if (!b && x.c && !x.tail) x.tail = x.c; if (!b && x.every && !x.dur) x.dur = Math.min(2, x.every); if (q.place) { const l = ledsFor(q.place, n); if (!l) return { bad: 'На ленте ' + n + ' светодиодов — таких номеров нет.' }; const p = q.place.part ? c.list.find((y) => y.id === q.place.part) : find(l, n) || addPart({ leds: l, kind: 'same', name: newName(c.list, nameFor(q.place, l)) }); if (p) x.where = p.id; }
      let w = b; if (b) { edit('wave', b.id, Object.assign({ on: true }, x), { quiet: true }); w = cfg().waves.find((y) => y.id === b.id); } else w = addWave(x); if (!w) return { bad: 'Волн уже слишком много.' }; openId = w.id; return ok(sayW(w));
    }
    return {
      show(b) { box = b; draw(); }, draw, order, start, state: () => ({ parts: cfg().list.map((p) => ({ id: p.id, name: p.name })), waves: cfg().waves.length }), lit() { if (parts.any()) { parts.run(true); draw(); } }, stop(why, fast) { if (parts.running) parts.run(false, why, fast); }, touch: parts.touch, feed: parts.feed, addPart, addWave, save, set: (x) => { save(x); draw(); }, parts,
      brief() { const c = cfg(), a = c.list.filter((p) => p.on).length, b = c.waves.filter((w) => w.on).length; return parts.running && a + b ? ' · ' + [a ? 'частей ленты ' + a : '', b ? 'волн ' + b : ''].filter(Boolean).join(', ') : ''; }, get cfg() { return parts.cfg; }, get running() { return parts.running; }, get open() { return openId; },
    };
  }
  root.PartsUi = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
