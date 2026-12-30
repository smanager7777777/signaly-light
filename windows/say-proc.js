/*
 * say-proc.js — отдельный процесс голоса помощника (utilityProcess): текст → речь (silero.js) → голос автора (rvc.js). Окна, музыка и показ света не замирают, при сбое падает только он.
 * Сообщения: {id, cmd: 'open', dir, pth, index} → сведения о голосе; {id, cmd: 'say', text, set} → {pcm: Int16Array, sr, sec, ms: {…}, f0: {in, want, out}};
 *   {id, cmd: 'pitch', x: Float32Array 16 кГц} → {f0, voiced} — высота записи (мой голос); ответ {id, ok} или {id, err, say}: say — текст понятен человеку.
 */
'use strict';
const os = require('os');
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* не везде можно */ }
const Silero = require('./silero.js'), Rvc = require('./rvc.js'), Text = require('./say-text.js');
const threads = Math.max(1, Math.min(8, Math.round(os.cpus().length * 0.5))); let ort = null, tts = null, rvc = null, dir = '', mine = '';
async function open(m) {
  if (!ort) ort = require('onnxruntime-node'); if (m.dir !== dir) { if (tts) await tts.dispose(); if (rvc) await rvc.dispose(); tts = rvc = null; dir = m.dir; mine = ''; }
  if (!tts) { tts = Silero.create({ ort, dir, threads }); rvc = Rvc.create({ ort, dir, threads }); } const key = JSON.stringify([m.pth || '', m.index || '', m.stamp || '']); if (key !== mine) { mine = ''; await rvc.close(); if (m.pth) await rvc.open({ pth: m.pth, index: m.index }); mine = key; } return { voices: tts.voices, mine: rvc.info || null, threads };
}
// предложения — по одному: сеть голоса любит короткие фразы, а память растёт с длиной; между ними — короткая тишина
const split = (s) => { const l = [], out = []; s.replace(/[^.!?…]+[.!?…]*\s*/g, (x) => { l.push(x.trim()); return ''; }); for (const x of l) { if (!x) continue; if (x.length <= 180) { out.push(x); continue; } let q = x; while (q.length > 180) { let k = Math.max(q.lastIndexOf(', ', 170), q.lastIndexOf(' – ', 170)); if (k < 40) k = q.lastIndexOf(' ', 170); if (k < 40) k = 170; out.push(q.slice(0, k + 1).trim()); q = q.slice(k + 1).trim(); } if (q) out.push(q); } return out; };
async function say(m) {
  const s = m.set, text = Text.clean(m.text); if (!text) throw Object.assign(new Error('Нечего произносить'), { say: true }); const t0 = Date.now(), ms = {}, parts = [], f = { in: [], out: [] }; let sr = 48000, words = '';
  for (const p of split(text)) { if (!/[а-яё]/i.test(p)) continue; let t = Date.now(); const a = await tts.say(p, { voice: s.name, rate: s.rate }); ms.speech = (ms.speech || 0) + Date.now() - t; words += a.text + ' '; if (s.rvc && rvc.info) { const r = await rvc.convert(a.pcm, a.sr, s.rvc); for (const k in r.ms) ms[k] = (ms[k] || 0) + r.ms[k]; if (r.f0in) { f.in.push(r.f0in); f.out.push(r.f0out); } parts.push(r.pcm); sr = r.sr; } else { parts.push(a.pcm); sr = a.sr; } }
  if (!parts.length) throw Object.assign(new Error('Нечего произносить'), { say: true });
  // тишина по краям сети — убрать, громкость — одна и та же у всех голосов (−20 дБ по звучащим местам, без перегруза), края — без щелчков
  const gap = Math.round(sr * 0.16), cut = parts.map((x) => { const w = Math.round(sr * 0.01); let a = 0, z = x.length; const loud = (i) => { let q = 0; for (let j = i; j < Math.min(i + w, x.length); j++) q += x[j] * x[j]; return q / w > 1e-5; }; while (a + w < z && !loud(a)) a += w; while (z - w > a && !loud(z - w)) z -= w; return x.subarray(Math.max(0, a - 3 * w), Math.min(x.length, z + 6 * w)); }), n = cut.reduce((q, x) => q + x.length, 0) + gap * (cut.length - 1), out = new Float32Array(n); let at = 0; cut.forEach((x) => { const e = Math.min(x.length >> 1, Math.round(sr * 0.012)); for (let i = 0; i < x.length; i++) out[at + i] = x[i] * Math.min(1, i / e, (x.length - 1 - i) / e); at += x.length + gap; });
  let e = 0, c = 0, top = 0; for (let i = 0; i < n; i += 480) { let q = 0; for (let j = i; j < Math.min(n, i + 480); j++) { q += out[j] * out[j]; top = Math.max(top, Math.abs(out[j])); } q /= 480; if (q > 1e-4) { e += q; c++; } } const k = Math.min(0.97 / (top || 1), 0.11 / Math.sqrt(e / (c || 1) || 1)), pcm = new Int16Array(n); for (let i = 0; i < n; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, out[i] * k)) * 32767);
  let f0 = null; if (m.look) { const t = Date.now(), v = await rvc.f0(out, sr, 'rmvpe').catch(() => null); if (v) f0 = Rvc.median(v); void t; } const avg = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0); ms.all = Date.now() - t0; return { pcm, sr, sec: n / sr, ms, text: words.trim(), f0: { in: avg(f.in), want: avg(f.out), out: f0 } };
}
process.parentPort.on('message', async (e) => {
  const m = e.data, send = (x) => process.parentPort.postMessage(Object.assign({ id: m.id }, x));
  try { if (m.cmd === 'open') send({ ok: await open(m) }); else if (m.cmd === 'say') send({ ok: await say(m) }); else if (m.cmd === 'pitch') { const v = await rvc.f0(m.x, 16000, 'rmvpe'); send({ ok: { f0: Rvc.median(v), voiced: v.filter((q) => q > 0).length / (v.length || 1) } }); } else throw new Error('?'); } catch (err) { send({ err: String(err.message || err), say: !!err.say }); }
});
