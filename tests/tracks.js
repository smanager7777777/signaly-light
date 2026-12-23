// Выдуманные треки с известными нотами, ударами, долями и частями — мерить разбор (tests/score.js). Свой синтез, чужой музыки нет.
// compose(имя) → {name, len, notes: [{tr, t, d, v, p}], beats[], bars[], parts[{t, end, kind, label}], drops[], bpm}
// render(комп., sr) → {L, R, sr}
'use strict';
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SCALE = { minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11] };
// стиль: tempo(номер такта) → уд/мин; form: [[вид, буква, тактов, что играет]]
const D = 'kick snare hat', STY = {
  house: { bpm: 126, mode: 'minor', root: 45, pat: 'four', prog: [0, 5, 2, 6], form: [['intro', 'A', 8, 'kick hat'], ['verse', 'B', 8, D + ' bass pad'], ['break', 'C', 8, 'pad lead'], ['build', 'D', 4, 'pad roll'], ['drop', 'E', 16, D + ' bass pad lead crash'], ['break', 'C', 8, 'pad lead'], ['build', 'D', 4, 'pad roll'], ['drop', 'E', 16, D + ' bass pad lead crash'], ['outro', 'A', 8, 'kick hat']] },
  pop: { bpm: 96, mode: 'major', root: 48, pat: 'back', prog: [0, 4, 5, 3], form: [['intro', 'A', 4, 'pad hat'], ['verse', 'B', 8, D + ' bass vocal pad'], ['chorus', 'C', 8, D + ' bass vocal pad lead crash loud'], ['verse', 'B', 8, D + ' bass vocal pad'], ['chorus', 'C', 8, D + ' bass vocal pad lead crash loud'], ['bridge', 'D', 4, 'pad vocal'], ['chorus', 'C', 8, D + ' bass vocal pad lead crash loud'], ['outro', 'A', 4, 'pad']] },
  rock: { bpm: 144, mode: 'minor', root: 40, pat: 'rock', prog: [0, 6, 5, 6], form: [['intro', 'A', 8, D + ' bass lead'], ['verse', 'B', 16, D + ' bass vocal'], ['chorus', 'C', 16, D + ' bass vocal pad crash loud'], ['verse', 'B', 16, D + ' bass vocal'], ['chorus', 'C', 16, D + ' bass vocal pad crash loud'], ['outro', 'A', 8, D + ' bass lead']] },
  ballad: { bpm: 68, mode: 'major', root: 48, pat: 'none', soft: 0.35, prog: [0, 5, 3, 4], form: [['intro', 'A', 4, 'pad'], ['verse', 'B', 8, 'pad lead bass'], ['chorus', 'C', 8, 'pad lead bass vocal'], ['verse', 'B', 8, 'pad lead bass'], ['outro', 'A', 4, 'pad']] },
  waltz: { bpm: 100, mode: 'major', root: 48, meter: 3, pat: 'waltz', prog: [0, 3, 4, 0], form: [['intro', 'A', 8, 'pad bass'], ['verse', 'B', 16, D + ' bass pad lead'], ['chorus', 'C', 16, D + ' bass pad lead loud crash'], ['verse', 'B', 16, D + ' bass pad lead'], ['outro', 'A', 8, 'pad bass']] },
  change: { bpm: 100, mode: 'minor', root: 45, pat: 'back', tempo: (b) => (b < 16 ? 100 : b < 32 ? 132 : 132 - (b - 32) * 1.6), prog: [0, 3, 5, 4], form: [['verse', 'B', 16, D + ' bass lead pad'], ['chorus', 'C', 16, D + ' bass lead pad crash loud'], ['verse', 'B', 16, D + ' bass lead pad']] },
  dnb: { bpm: 174, mode: 'minor', root: 41, pat: 'dnb', prog: [0, 5, 6, 4], form: [['intro', 'A', 16, 'pad hat'], ['drop', 'B', 32, D + ' bass pad crash'], ['break', 'C', 16, 'pad lead'], ['build', 'D', 8, 'pad roll'], ['drop', 'B', 32, D + ' bass pad crash'], ['outro', 'A', 16, 'pad hat']] },
};
const PAT = { // удары по шестнадцатым такта 4/4 (waltz — двенадцать шагов по 1/4 доли)
  four: { kick: [0, 4, 8, 12], snare: [4, 12], hat: [2, 6, 10, 14, 15] }, back: { kick: [0, 6, 8], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
  rock: { kick: [0, 2, 8, 10], snare: [4, 12], hat: [0, 4, 8, 12, 14] }, dnb: { kick: [0, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] }, waltz: { kick: [0], snare: [4, 8], hat: [0, 2, 4, 6, 8, 10] }, none: { kick: [], snare: [], hat: [] },
};
function compose(name, seed) {
  const S = STY[name], r = rng((seed || 1) * 7919 + name.length * 31 + name.charCodeAt(0)), meter = S.meter || 4, sc = SCALE[S.mode], P = PAT[S.pat];
  const notes = [], beats = [], bars = [], parts = [], drops = [];
  const deg = (d, oct) => S.root + 12 * (oct || 0) + 12 * Math.floor(d / 7) + sc[((d % 7) + 7) % 7];
  let t = 500, bar = 0;
  const motif = {}, soft = S.soft || 1;
  S.form.forEach(([kind, label, nb, what]) => {
    const has = (x) => what.split(' ').includes(x), t0 = t, vol = (has('loud') ? 1 : 0.8) * soft;
    if (!motif[label]) motif[label] = { lead: Array.from({ length: 2 }, () => line(r, 5, meter)), vocal: Array.from({ length: 2 }, () => line(r, 3, meter)), bass: [0, 6, 8, 14].filter((s) => s < meter * 4 && (s === 0 || r() < 0.75)) };
    if (kind === 'drop') drops.push(t);
    for (let b = 0; b < nb; b++, bar++) {
      const beat = 60000 / (S.tempo ? S.tempo(bar) : S.bpm), st = beat / 4, ch = S.prog[bar % S.prog.length], hum = () => (r() - 0.5) * 8;
      for (let q = 0; q < meter; q++) { if (!q) bars.push(beats.length); beats.push(t + q * beat); }
      const at = (s) => t + s * st;
      if (has('kick')) P.kick.forEach((s) => notes.push({ tr: 'kick', t: at(s) + hum(), d: 100, v: (s % 8 ? 0.8 : 1) * vol, p: 36 }));
      if (has('snare')) P.snare.forEach((s) => notes.push({ tr: 'snare', t: at(s) + hum(), d: 100, v: 0.9 * vol, p: 38 }));
      if (has('hat')) P.hat.forEach((s) => notes.push({ tr: 'hat', t: at(s) + hum(), d: 50, v: (s % 4 ? 0.55 : 0.8) * vol, p: 42 }));
      if (has('crash') && b === 0) notes.push({ tr: 'cym', t: t, d: 1500, v: vol, p: 49 });
      if (has('roll')) { const k = nb - b > 2 ? 2 : 1; for (let s = 0; s < 16; s += k) notes.push({ tr: 'snare', t: at(s), d: 60, v: (0.3 + 0.6 * (b * 16 + s) / (nb * 16)) * vol, p: 38 }); }
      if (has('bass')) motif[label].bass.forEach((s, i, a) => notes.push({ tr: 'bass', t: at(s), d: ((a[i + 1] || meter * 4) - s) * st * 0.9, v: 0.85 * vol, p: deg(ch, s === 14 ? 0 : -1) }));
      if (has('pad')) [0, 2, 4].forEach((k) => notes.push({ tr: 'chord', t: at(0), d: meter * beat * 0.97, v: 0.6 * vol, p: deg(ch + k, 1) }));
      ['lead', 'vocal'].forEach((tr) => { if (has(tr)) motif[label][tr][b % 2].forEach(([s, len, d]) => notes.push({ tr, t: at(s), d: len * st * 0.92, v: (0.7 + 0.3 * r()) * vol, p: deg(ch + d, tr === 'lead' ? 2 : 1) })); });
      t += meter * beat;
    }
    parts.push({ t: t0, end: t, kind, label });
  });
  notes.sort((a, b) => a.t - b.t);
  return { name, len: t + 1500, notes, beats, bars, parts, drops, bpm: S.bpm, meter, root: S.root % 12, mode: S.mode, seed: seed || 1 };
}
function line(r, dens, meter) { const out = []; let s = r() < 0.7 ? 0 : 2; while (s < meter * 4) { const len = [2, 2, 4, 4, 6][Math.floor(r() * dens)] || 4; if (r() < 0.85) out.push([s, Math.min(len, meter * 4 - s), Math.floor(r() * 7)]); s += len; } return out; }

function render(c, sr) {
  sr = sr || 44100;
  const N = Math.ceil(c.len / 1000 * sr), L = new Float32Array(N), R = new Float32Array(N), r = rng(c.seed * 13 + 5), noise = () => r() * 2 - 1;
  const add = (x, i, pan) => { L[i] += x * (1 - Math.max(0, pan)); R[i] += x * (1 + Math.min(0, pan)); };
  c.notes.forEach((n) => {
    const i0 = Math.round(n.t / 1000 * sr), f = 440 * Math.pow(2, (n.p - 69) / 12), d = n.d / 1000, v = n.v;
    const run = (dur, fn, pan) => { const M = Math.min(N - i0, Math.round(dur * sr)); for (let i = 0; i < M; i++) add(fn(i / sr, i), i0 + i, pan || 0); };
    if (n.tr === 'kick') { let ph = 0; run(0.35, (t) => { ph += (45 + 110 * Math.exp(-t * 35)) / sr; return v * 0.75 * Math.sin(2 * Math.PI * ph) * Math.exp(-t * 11) + v * 0.2 * noise() * Math.exp(-t * 300); }); }
    else if (n.tr === 'snare') { let p = 0; run(0.25, (t) => { const x = noise(), h = x - p; p = x; return v * (0.3 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 28) + 0.22 * (0.6 * x + 0.5 * h) * Math.exp(-t * 20)); }); }
    else if (n.tr === 'hat') { let a = 0, b = 0; run(0.08, (t) => { const x = noise(), h = x - 2 * a + b; b = a; a = x; return v * 0.07 * h * Math.exp(-t * 60); }, 0.25); }
    else if (n.tr === 'cym') { let a = 0; run(1.6, (t) => { const x = noise(), h = x - a; a = x; return v * 0.13 * h * Math.exp(-t * 2.6); }, -0.2); }
    else if (n.tr === 'bass') { let lp = 0; const k = Math.min(1, 2 * Math.PI * Math.min(900, f * 6) / sr); run(d + 0.04, (t) => { const s = 2 * ((f * t) % 1) - 1; lp += k * (s - lp); return v * 0.32 * lp * Math.min(1, t / 0.006) * (t > d ? Math.max(0, 1 - (t - d) / 0.04) : 1); }); }
    else if (n.tr === 'chord') { const det = [0.997, 1, 1.004]; run(d + 0.2, (t) => { let s = 0; for (let q = 0; q < 3; q++) for (let h = 1; h <= 5; h++) s += Math.sin(2 * Math.PI * f * det[q] * h * t + q) / (h * h); return v * 0.045 * s * Math.min(1, t / 0.05) * (t > d ? Math.max(0, 1 - (t - d) / 0.2) : 1); }, (n.p % 3 - 1) * 0.4); }
    else if (n.tr === 'lead') run(d + 0.08, (t) => { const vb = 1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * t) * Math.min(1, t * 4); let s = 0; for (let h = 1; h <= 7; h++) if (f * h < sr / 2) s += Math.sin(2 * Math.PI * f * vb * h * t) / Math.pow(h, 1.3); return v * 0.13 * s * Math.min(1, t / 0.01) * (0.6 + 0.4 * Math.exp(-t * 4)) * (t > d ? Math.max(0, 1 - (t - d) / 0.08) : 1); }, 0.15);
    else if (n.tr === 'vocal') run(d + 0.06, (t) => { const vb = 1 + 0.008 * Math.sin(2 * Math.PI * 5 * t) * Math.min(1, t * 3); let s = 0; for (let h = 1; h <= 14; h++) { const fh = f * vb * h, g = Math.exp(-Math.pow((fh - 700) / 350, 2)) + 0.7 * Math.exp(-Math.pow((fh - 1200) / 400, 2)) + 0.3 * Math.exp(-Math.pow((fh - 2700) / 600, 2)) + 0.25 / h; s += g * Math.sin(2 * Math.PI * f * h * t * 1 + 0.008 * h * f * Math.sin(2 * Math.PI * 5 * t) / 5); } return v * 0.13 * s * Math.min(1, t / 0.03) * (t > d ? Math.max(0, 1 - (t - d) / 0.06) : 1); });
  });
  let m = 0; for (let i = 0; i < N; i++) m = Math.max(m, Math.abs(L[i]), Math.abs(R[i]));
  const g = (c.name === 'ballad' ? 0.35 : 0.89) / (m || 1); for (let i = 0; i < N; i++) { L[i] *= g; R[i] *= g; }
  return { L, R, sr };
}
// WAV 16 бит
function wav(a) { const n = a.L.length, b = Buffer.alloc(44 + n * 4); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(a.sr, 24); b.writeUInt32LE(a.sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40); for (let i = 0; i < n; i++) { b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a.L[i] * 32767))), 44 + i * 4); b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a.R[i] * 32767))), 46 + i * 4); } return b; }

// ---------- мера: совпадения событий ----------
// truth, got — времена (мс) по возрастанию, tol — допуск; → {p, r, f, err (медиана |ошибки|), bias}
function match(truth, got, tol) {
  let i = 0, j = 0; const d = [];
  while (i < truth.length && j < got.length) { const x = got[j] - truth[i]; if (Math.abs(x) <= tol) { d.push(x); i++; j++; } else if (x < 0) j++; else i++; }
  const s = d.map(Math.abs).sort((a, b) => a - b), b = d.slice().sort((a, b2) => a - b2), p = got.length ? d.length / got.length : truth.length ? 0 : 1, r = truth.length ? d.length / truth.length : 1;
  return { p, r, f: p + r ? 2 * p * r / (p + r) : 0, err: s.length ? s[s.length >> 1] : 0, bias: b.length ? b[b.length >> 1] : 0, n: truth.length, m: got.length };
}
// ноты: время ±tol и высота ±полтона (октавные ошибки — отдельно, chroma)
function matchNotes(truth, got, tol, chroma) {
  const used = new Set(); let ok = 0; const d = [];
  truth.forEach(([t, p]) => { let bi = -1, bd = tol + 1; got.forEach((g, i) => { if (used.has(i)) return; const x = Math.abs(g[0] - t); if (x > tol || x >= bd) return; const dp = Math.abs(g[1] - p), dc = Math.min(((dp % 12) + 12) % 12, 12 - (((dp % 12) + 12) % 12)); if ((chroma ? dc : dp) <= 0.6) { bd = x; bi = i; } }); if (bi >= 0) { used.add(bi); ok++; d.push(bd); } });
  const p = got.length ? ok / got.length : 0, r = truth.length ? ok / truth.length : 1; d.sort((a, b) => a - b);
  return { p, r, f: p + r ? 2 * p * r / (p + r) : 0, err: d.length ? d[d.length >> 1] : 0, n: truth.length, m: got.length };
}
module.exports = { STYLES: Object.keys(STY), compose, render, wav, match, matchNotes, rng };
