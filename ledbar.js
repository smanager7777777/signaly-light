/*
 * ledbar.js — телефон: полоса ленты в самой шторке, под часами и значками Android, над всеми экранами приложения.
 * Живёт на главной странице (пульт): «Музыка» и редактор открыты поверх неё (iframe), полоса — поверх них.
 * Подключение: после wled.js, scene.js, render.js, stream.js; window.LedBar / require('./ledbar.js') — в Node только picture и caps.
 *
 * Что показывает — всегда настоящую ленту:
 *   идёт музыка света — тот же кадр, что ушёл на ленту (musicplay.js, shown);
 *   иначе — состояние контроллера: цвет, яркость, участки, отдельные светодиоды, эффекты (формулы — render.js), аварийный свет, «погашено».
 *   Состояние — из ответов на свои команды и обычного опроса: лишних запросов нет.
 *   Чего так не узнать (эффект без формулы, чужие светодиоды, лентой управляет другое устройство) — спрашивает у самого контроллера
 *   по одному кадру (wled.js, peek), не чаще LOOK мс, и молчит, пока идут команды. Не ответил — показывает, что знает.
 *   Контроллера нет — тёмная.
 * Часы и значки рисует Android поверх, они белые. Под ними цвет приглушён до яркости, на которой белое читается (CAP), нижний край — в полную силу.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Scene = root.Scene || (req ? req('./scene.js') : null), Render = root.Render || (req ? req('./render.js') : null), Stream = root.Stream || (req ? req('./stream.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const CAP = 0.16, LOOK = 330; // 0,16 — белое на таком фоне отличается в 5 раз (для мелких букв нужно 4,5)
  const LIN = Float32Array.from({ length: 256 }, (_, i) => Math.pow(i / 255, 2.2));
  const lum = (r, g, b) => 0.2126 * LIN[r] + 0.7152 * LIN[g] + 0.0722 * LIN[b];
  const BY = {}; Object.keys(Scene.EFFECTS).forEach((k) => { const e = Scene.EFFECTS[k]; if (e.wled) BY[e.wled] = k; });
  const hex = (c) => '#' + [0, 1, 2].map((i) => clamp(Math.round((c && c[i]) || 0), 0, 255).toString(16).padStart(2, '0')).join('');

  // состояние WLED → что горит: o = {state, n, t, names (названия эффектов по номерам), pixels(id)}
  // gamma задана (overlay.js) — вместо экранных цветов линейный свет 0…1 без общей яркости: её контроллер добавит и к потоку
  // → {rgb: 3·n байт sRGB с учётом яркости, moves — картинка движется сама, unsure — точно знает только контроллер}
  function picture(o) {
    const n = o.n, G = o.gamma, rgb = G ? new Float32Array(n * 3) : new Uint8ClampedArray(n * 3), st = o.state, r = { rgb, moves: false, unsure: false };
    if (!st || st.on === false || !st.bri) return r;
    (st.seg || []).filter((s) => s && s.stop > s.start).sort((a, b) => a.id - b.id).forEach((s) => {
      const a = Math.max(0, s.start), z = Math.min(n, s.stop), len = s.stop - s.start, own = s.frz && o.pixels ? o.pixels(s.id) : null; if (z <= a) return;
      const name = o.names && o.names[s.fx], fx = !s.fx ? 'solid' : BY[name] || 'wled', on = s.on !== false && s.bri !== 0;
      // яркость на глаз: светодиод линейный, экран — нет
      const k = !on ? 0 : G ? (s.bri == null ? 255 : s.bri) / 255 : Math.pow(((s.bri == null ? 255 : s.bri) / 255) * (st.bri / 255), 1 / 2.2);
      if (on && ((s.frz && (!own || own.length !== len)) || (!s.frz && fx !== 'solid' && (fx === 'wled' || s.pal)))) r.unsure = true;
      const v = s.mi ? Math.ceil(len / 2) : len, col = s.col || [];
      const c = !on ? null : own && own.length === len ? own : Render.fxColors({ fx: s.frz ? 'solid' : fx, c: [hex(col[0]), hex(col[1])], sx: s.sx == null ? 128 : s.sx, ix: s.ix == null ? 128 : s.ix }, v, o.t || 0, Render.seedOf(String(s.id)));
      if (on && !s.frz && fx !== 'solid') r.moves = true;
      for (let g = a; g < z; g++) { let i = g - s.start; if (!own) { if (s.mi && i >= v) i = len - 1 - i; if (s.rev) i = v - 1 - i; } const q = c && c[i]; for (let j = 0; j < 3; j++) rgb[g * 3 + j] = !q ? 0 : G ? Math.pow(q[j] / 255, G) * k : q[j] * k; }
    });
    return r;
  }

  // предел яркости по строкам полосы: H — высота часов и значков (отступ Android), S — высота полосы; всё в точках экрана
  function caps(H, S) { const y = H / 2 + 8, w = clamp((S - y) / 2, 2, 7); return Float32Array.from({ length: S }, (_, i) => (H ? clamp(CAP + (1 - CAP) * Math.pow(clamp((i + 0.5 - y) / w, 0, 1), 1.6), CAP, 1) : 1)); }
  // цвет светодиода в строке с пределом cap: оттенок прежний
  const under = (cap, L) => (L > cap ? Math.pow(cap / L, 1 / 2.2) : 1);

  // o = {fleet, music() → window.__music или null}
  function create(o) {
    const doc = root.document, cv = doc.createElement('canvas'), x = cv.getContext('2d'), off = doc.createElement('canvas'), ox = off.getContext('2d');
    cv.id = 'ledbar'; cv.setAttribute('aria-hidden', 'true'); doc.body.appendChild(cv);
    let img = null, H = 0, S = 0, L = 0, R = 0, W = 0, cap = null, sig = '', last = null, from = null, at = 0, ms = 0, seen = null, was = null, miss = 0, lookAt = -1e9, asking = false, calm = null, drawn = '', stat = { frames: 0, looks: 0, src: '', pause: false }; // для проверок
    const now = () => root.performance.now(), px = (n) => parseFloat(root.getComputedStyle(probe)[n]) || 0;
    const probe = doc.createElement('div'); probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;width:0;height:0;box-sizing:content-box;padding:var(--safe-area-inset-top,0px) var(--sar) 0 var(--sal)'; doc.body.appendChild(probe);
    function measure() {
      const d = root.devicePixelRatio || 1; H = Math.round(px('paddingTop')); L = px('paddingLeft'); R = px('paddingRight'); S = Math.round(cv.clientHeight); W = Math.round(cv.clientWidth);
      const w = Math.round(W * d), h = Math.round(S * d); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } cap = caps(H, Math.max(1, S)); img = null; drawn = '';
    }
    root.addEventListener('resize', () => { root.setTimeout(measure, 0); root.setTimeout(measure, 400); });
    new root.MutationObserver(measure).observe(doc.documentElement, { attributes: true, attributeFilter: ['style'] });
    measure();

    // что горит: {n, rgb, moves}; null — контроллера нет
    function get(t) {
      const M = o.music && o.music(), f = M && ((M.show && M.show.shown && M.show.shown()) || (M.over && M.over.shown()));
      if (f) { stat.src = M.over && M.over.on ? 'речь' : 'музыка'; sig = ''; last = calm = null; const rgb = new Uint8ClampedArray(f.n * 3); for (let i = 0; i < rgb.length; i++) rgb[i] = Stream.toSrgb(f.rgb[i]); return { n: f.n, rgb, moves: true }; }
      const d = o.fleet.selOnline()[0]; if (!d || !d.client) { stat.src = ''; sig = ''; last = calm = null; return null; }
      // «Музыка» шлёт свои команды сама (аварийный свет, «погаси» голосом): состояние — то, что новее
      const q = M && M.fleet && M.fleet.get(d.ip), c = q && q.client && q.client.stateAt > d.client.stateAt ? q.client : d.client, st = c.shown, n = Math.min(2000, c.count || d.client.count || 0); if (!st || !n) return null;
      if (st === last && calm && calm.n === n) return calm; // ничего не поменялось — не пересчитывать
      if (!c.names) c.names = c.effectNames; const names = c.names || [], p = picture({ state: st, n, t, names, pixels: c.pixels }), info = d.client.info, other = !!(info && info.live && !st.lor && st.on !== false);
      // свет поменялся — плавно, за столько же, сколько на ленте
      if (last !== st) { const s2 = JSON.stringify([st.on, st.bri, st.lor, (st.seg || []).map((s) => [s.id, s.start, s.stop, s.on, s.bri, s.fx, s.sx, s.ix, s.pal, s.col, s.frz, s.rev, s.mi])]); if (s2 !== sig) { if (sig && was && was.length === n * 3) { from = was; at = t; ms = clamp(c.shiftMs || 0, 0, 60000); } sig = s2; seen = null; } last = st; }
      let rgb = p.rgb, moves = p.moves;
      if (p.unsure || other) { ask(d.client, t); if (seen && t - seen.at < 6000) { rgb = blend(n, t, st.bri); moves = true; } } else if (asking) { asking = false; d.client.peekEnd(); }
      stat.src = seen && (p.unsure || other) ? 'контроллер' : 'состояние';
      if (from && t - at < ms && from.length === rgb.length) { const k = (t - at) / ms, m = new Uint8ClampedArray(rgb.length); for (let i = 0; i < m.length; i++) m[i] = from[i] + (rgb[i] - from[i]) * k; rgb = m; moves = true; } else from = null;
      const r = { n, rgb, moves }; calm = moves || p.unsure || other ? null : r; return r;
    }
    // кадр самого контроллера: раз в LOOK мс, пока не заняты команды; трижды не ответил — перерыв полминуты
    function ask(c, t) {
      asking = true; if (t < lookAt) return; lookAt = t + LOOK;
      c.peek(1200).then((r) => { if (!r) { if (r === null && ++miss >= 3) { miss = 0; lookAt = now() + 30000; } return; } miss = 0; stat.looks++; const top = r.px.reduce((a, b) => Math.max(a, b), 1); seen = { n: r.n, px: r.px, prev: seen && seen.n === r.n ? seen.px : r.px, at: now(), top: Math.max(top, seen ? seen.top * 0.9 : 0) }; });
    }
    // между кадрами контроллера — плавно. Одни версии WLED отдают цвет уже с яркостью, другие без неё: берём оттенок, яркость — своя
    function blend(n, t, bri) { const rgb = new Uint8ClampedArray(n * 3), p = clamp((t - seen.at) / LOOK, 0, 1), k = 255 / seen.top * Math.pow(bri / 255, 1 / 2.2); for (let i = 0; i < n; i++) { const j = Math.min(seen.n - 1, Math.floor(i * seen.n / n)) * 3; for (let c = 0; c < 3; c++) rgb[i * 3 + c] = (seen.prev[j + c] + (seen.px[j + c] - seen.prev[j + c]) * p) * k; } return rgb; }

    function paint(p) {
      const w = root.devicePixelRatio || 1, m = p ? Math.min(p.n, 400) : 0; x.setTransform(w, 0, 0, w, 0, 0); x.fillStyle = '#0b0c0e'; x.fillRect(0, 0, W, S); stat.frames++; if (!p || !m || !S) return;
      if (!img || img.width !== m || img.height !== S) { off.width = m; off.height = S; img = ox.createImageData(m, S); }
      const d = img.data;
      for (let i = 0; i < m; i++) {
        const a = Math.floor(i * p.n / m), b = Math.max(a + 1, Math.floor((i + 1) * p.n / m)); let r = 0, g = 0, bl = 0; for (let j = a; j < b; j++) { r += p.rgb[j * 3]; g += p.rgb[j * 3 + 1]; bl += p.rgb[j * 3 + 2]; } r = Math.round(r / (b - a)); g = Math.round(g / (b - a)); bl = Math.round(bl / (b - a));
        const li = lum(r, g, bl); for (let y = 0; y < S; y++) { const k = under(cap[y], li), q = (y * m + i) * 4; d[q] = r * k; d[q + 1] = g * k; d[q + 2] = bl * k; d[q + 3] = 255; }
      }
      ox.putImageData(img, 0, 0); x.imageSmoothingEnabled = true;
      // лента — между вырезами; под вырезом (камера сбоку, телефон лёжа) — продолжение крайнего светодиода
      const w0 = Math.max(1, W - L - R); if (L) x.drawImage(off, 0, 0, 1, S, 0, 0, L + 1, S); if (R) x.drawImage(off, m - 1, 0, 1, S, W - R - 1, 0, R + 1, S); x.drawImage(off, 0, 0, m, S, L, 0, w0, S);
    }
    let next = 0, shot = 0, lag = 16; // телефон не успевает — полоса рисуется вдвое реже: поток на ленту важнее
    function tick() {
      root.requestAnimationFrame(tick); const t = now(); if (shot) lag += (Math.min(120, t - shot) - lag) * 0.04; shot = t; if (t < next || !S || stat.pause) return;
      const p = get(t), key = p ? (p.moves ? '' : sig) : 'нет'; next = t + (p && p.moves ? (lag > 21 ? 66 : 32) : 90) - 4;
      if (p) was = p.rgb; else was = null;
      if (key && key === drawn) return; drawn = key; paint(p);
    }
    root.requestAnimationFrame(tick);
    return { cv, stat, measure, get rgb() { return was; }, get size() { return { H, S, W, L, R }; } };
  }

  const LedBar = { picture, caps, under, lum, create, CAP };
  if (typeof module !== 'undefined' && module.exports) module.exports = LedBar;
  else root.LedBar = LedBar;
})(typeof globalThis !== 'undefined' ? globalThis : this);
