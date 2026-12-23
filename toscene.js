/*
 * toscene.js — свет «Музыки» → обычный сценарий (scene.js) для редактора: зоны и точки. Без DOM.
 * Подключение: после scene.js, score.js, fx.js; window.ToScene / require('./toscene.js').
 * convert({scene (Fx.createScene), len, zones, name, audio, marks, leds, progress}) → {scenario, keys}
 * Лента делится на зоны; цвет зоны — средний, точки ставятся там, где прямая между ними уже не похожа на настоящий ход.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Scene = root.Scene || (req ? req('./scene.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), srgb = (v) => 255 * Math.pow(clamp(v, 0, 1), 1 / 2.2);
  async function convert(o) {
    const n = o.scene.n, Z = clamp(o.zones || 8, 1, 16), step = 40, F = Math.floor(o.len / step) + 1, buf = new Float32Array(n * 3), S = Array.from({ length: Z }, () => new Float32Array(F * 3));
    for (let f = 0; f < F; f++) {
      o.scene.render(f * step + 5, buf);
      for (let z = 0; z < Z; z++) { const a = Math.floor(n * z / Z), b = Math.max(a + 1, Math.floor(n * (z + 1) / Z)); for (let c = 0; c < 3; c++) { let s = 0; for (let i = a; i < b; i++) s += buf[i * 3 + c]; S[z][f * 3 + c] = srgb(s / (b - a)); } }
      if (!(f & 255)) { if (o.progress) o.progress(f / F); await new Promise((r) => setTimeout(r, 0)); }
    }
    // точки: самый длинный отрезок, в котором ошибка не больше tol; резкий рост — точка без перехода
    function keysOf(A, tol) {
      const out = [[0, 0]]; let a = 0; const at = (f, c) => A[f * 3 + c];
      while (a < F - 1) {
        const jump = Math.max(at(a + 1, 0) - at(a, 0), at(a + 1, 1) - at(a, 1), at(a + 1, 2) - at(a, 2));
        if (jump > 40) { out.push([a + 1, 0]); a++; continue; }
        let b = a + 1; for (let e = a + 2; e < F && e - a <= 100; e++) { let bad = false; if (Math.max(at(e, 0) - at(e - 1, 0), at(e, 1) - at(e - 1, 1), at(e, 2) - at(e - 1, 2)) > 40) break; for (let k = a + 1; k < e && !bad; k++) for (let c = 0; c < 3; c++) if (Math.abs(at(a, c) + (at(e, c) - at(a, c)) * (k - a) / (e - a) - at(k, c)) > tol) { bad = true; break; } if (bad) break; b = e; }
        out.push([b, 1, a]); a = b;
      }
      return out;
    }
    const maxKeys = Math.min(4800, Scene.LIMITS.keys - 100); let tol = 10, K = null, total = 0;
    for (let i = 0; i < 14; i++) { K = S.map((A) => keysOf(A, tol)); total = K.reduce((m, k) => m + k.length, 0); if (total <= maxKeys) break; tol *= 1.35; }
    const s = Scene.create({ name: (o.name || 'Музыка').slice(0, 70) }); s.len = clamp(Math.ceil(o.len / 100) * 100, Scene.LIMITS.len[0], Scene.LIMITS.len[1]); s.end = 'off';
    s.devices = [{ key: 'A', name: o.devName || '', ip: '', leds: o.leds || n }]; s.zones = []; s.tracks = {};
    const L = s.devices[0].leds;
    K.forEach((ks, z) => {
      const id = 'z' + (z + 1), A = S[z]; s.zones.push({ id, name: 'Музыка ' + (z + 1), dev: 'A', start: Math.floor(L * z / Z), stop: Math.max(Math.floor(L * z / Z) + 1, Math.floor(L * (z + 1) / Z)) });
      const look = (f) => { const c = [0, 1, 2].map((j) => A[f * 3 + j]), m = Math.max(...c); return m < 2 ? { fx: 'solid', c: ['#000000', '#000000'], bri: 0 } : { fx: 'solid', c: ['#' + c.map((v) => Math.round(v * 255 / m).toString(16).padStart(2, '0')).join('').toUpperCase(), '#000000'], bri: Math.round(m) }; };
      // переход в сценарии начинается в точке: точка ставится в начало отрезка, вид — конец отрезка
      const tr = []; ks.forEach(([f, lin, a]) => { const t = lin ? a * step : f * step, k = { t, fade: lin ? (f - a) * step : 0, look: look(f) }; if (tr.length && tr[tr.length - 1].t === t) { if (!lin || !tr[tr.length - 1].fade) { if (lin) { k.t = t + 1; tr.push(k); } else tr[tr.length - 1] = k; } } else tr.push(k); });
      s.tracks[id] = tr.filter((k) => k.t < s.len);
    });
    s.marks = (o.marks || []).filter((m) => m.t < s.len).map((m) => ({ t: Math.round(m.t), name: m.name, stop: false }));
    if (o.audio) s.audio = Object.assign({ offset: 0 }, o.audio);
    const r = Scene.validate(s);
    return { scenario: r.scenario, keys: Object.values(r.scenario.tracks).reduce((m, k) => m + k.length, 0), warnings: r.warnings };
  }
  const ToScene = { convert };
  if (typeof module !== 'undefined' && module.exports) module.exports = ToScene;
  else root.ToScene = ToScene;
})(typeof globalThis !== 'undefined' ? globalThis : this);
