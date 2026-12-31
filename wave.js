/*
 * wave.js — звук речи → громкость и слоги для света (voicelight.js). Без DOM и других модулей: нужен и программе (windows/main.js), когда ответ звучит с ноутбука, а светом управляет телефон.
 * envelope(pcm 16 бит, sr, loud — громкость громких мест у прежних кусков той же фразы) → {hz: 100, lv: громкость 0…1 каждые 10 мс, hits: [{t, v}] — слоги, ms, top}; pack(env) ↔ unpack(строка) — знак на 10 мс
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), HZ = 100;
  function envelope(pcm, sr, loud) {
    const hop = sr / HZ, n = Math.max(1, Math.ceil(pcm.length / hop)), raw = new Float32Array(n), lv = new Float32Array(n);
    for (let i = 0; i < n; i++) { const a = Math.max(0, Math.round((i - 0.5) * hop)), b = Math.min(pcm.length, Math.round((i + 1.5) * hop)); let s = 0; for (let k = a; k < b; k++) s += pcm[k] * pcm[k]; raw[i] = Math.sqrt(s / Math.max(1, b - a)) / 32768; }
    const top = Math.max(loud || 0, Float32Array.from(raw).sort()[Math.floor(n * 0.95)]); if (top < 1e-3) return { hz: HZ, lv, hits: [], top, ms: pcm.length / sr * 1000 };
    // на слух: 30 дБ ниже громких мест — уже тишина
    for (let i = 0; i < n; i++) lv[i] = clamp(1 + 20 * Math.log10(raw[i] / top + 1e-6) / 30, 0, 1);
    return { hz: HZ, lv, hits: hits0(lv), top, ms: pcm.length / sr * 1000 };
  }
  // слог — заметный подъём громкости за 60 мс; ближе 110 мс друг к другу не бывают
  const hits0 = (lv) => { const hits = []; let last = -1e9; for (let i = 1; i < lv.length; i++) { const up = lv[i] - Math.min(...lv.subarray(Math.max(0, i - 6), i)); if (up > 0.16 && lv[i] > 0.35 && (i + 1 >= lv.length || lv[i + 1] <= lv[i] + 0.02) && i - last >= 11) { hits.push({ t: i * 10, v: clamp(0.4 + up, 0, 1) * (0.5 + 0.5 * lv[i]) }); last = i; } } return hits; };
  // 10 мс — один знак: 64 ступени громкости
  const pack = (e) => Array.from(e.lv, (v) => String.fromCharCode(48 + Math.round(v * 63))).join(''), unpack = (s) => { const lv = Float32Array.from(String(s || ''), (c) => clamp((c.charCodeAt(0) - 48) / 63, 0, 1)); return { hz: HZ, lv, hits: hits0(lv), ms: lv.length * 10 }; };
  const Wave = { HZ, envelope, pack, unpack, hits: hits0 };
  if (typeof module !== 'undefined' && module.exports) module.exports = Wave;
  else root.Wave = Wave;
})(typeof globalThis !== 'undefined' ? globalThis : this);
