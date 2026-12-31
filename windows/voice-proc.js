/*
 * voice-proc.js — отдельный процесс распознавания речи (utilityProcess): sherpa-onnx, без интернета. Музыка и свет не замирают, при сбое падает только он.
 * Модели: GigaAM v4 (Сбер, MIT) — из файла «Модели голоса»; нет его — малая Zipformer (Alpha Cephei, Apache-2.0), она лежит в программе. Конец фразы слышит Silero VAD (MIT).
 *
 * Сообщения: {id, cmd: 'init', small, big} → {id, ok: {model}}; {cmd: 'begin', always}; {cmd: 'audio', x: Float32Array 16 кГц}; {cmd: 'end'} — договорили; {cmd: 'stop'} — бросить; {id, cmd: 'file', x} → {id, ok: {text, ms}}.
 * События: {ev: 'level', v 0–1}, {ev: 'speech', on}, {ev: 'text', text, ms, sec}, {ev: 'silence'} — за семь секунд ни слова.
 */
'use strict';
const os = require('os'), fs = require('fs'), path = require('path');
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* не везде можно */ }
const threads = Math.max(1, Math.min(4, Math.round(os.cpus().length * 0.5))), SR = 16000, WIN = 512;
let S = null, rec = null, vad = null, model = '', on = false, always = false, talk = false, heard = 0, quiet = 0, tail = new Float32Array(0), at = 0, last = 0, fed = 0;
const keep = new Float32Array(SR * 20); // последние 20 с: к куску речи добавляется треть секунды до него — первый звук слова не теряется
// полная тишина (выключенный микрофон, пока говорит сам помощник): слушать нечего — детектор речи отдыхает, а последние полсекунды тишины отдаются ему перед первым же звуком
const HUSH = 1e-4, REST = SR * 1.5 / WIN | 0, PRE = SR * 0.5 / WIN | 0; let mute = 0, wait = [];
const cut = (g) => { const n = keep.length, a = Math.max(0, fed - n, g.start - SR * 0.35 | 0), b = Math.min(fed, g.start + g.samples.length + SR * 0.1 | 0); if (b - a < g.samples.length) return g.samples; const y = new Float32Array(b - a); for (let i = 0; i < y.length; i++) y[i] = keep[(a + i) % n]; return y; };
const send = (x) => process.parentPort.postMessage(x);
function init(m) {
  if (!S) S = require('sherpa-onnx-node'); const big = m.big && fs.existsSync(path.join(m.big, 'encoder.int8.onnx')), d = big ? m.big : m.small, pick = (n) => ['.int8.onnx', '.onnx'].map((e) => path.join(d, n + e)).find((f) => fs.existsSync(f));
  if (model !== d) { rec = new S.OfflineRecognizer({ featConfig: { sampleRate: SR, featureDim: big ? 64 : 80 }, modelConfig: Object.assign({ transducer: { encoder: pick('encoder'), decoder: pick('decoder'), joiner: pick('joiner') }, tokens: path.join(d, 'tokens.txt'), numThreads: threads, provider: 'cpu', debug: 0 }, big ? { modelType: 'nemo_transducer' } : {}) }); model = d; }
  if (!vad) vad = new S.Vad({ sileroVad: { model: path.join(m.small, 'silero_vad.onnx'), threshold: 0.5, minSpeechDuration: 0.2, minSilenceDuration: 0.65, maxSpeechDuration: 12, windowSize: WIN }, sampleRate: SR, numThreads: 1, provider: 'cpu', debug: 0 }, 40);
  return { model: big ? 'big' : 'small' };
}
function decode(x) { const t = Date.now(), s = rec.createStream(); s.acceptWaveform({ sampleRate: SR, samples: x }); rec.decode(s); return { text: String(rec.getResult(s).text || '').trim(), ms: Date.now() - t }; }
function take() { // готовые куски речи → текст
  while (!vad.isEmpty()) { const g = vad.front(false); vad.pop(); if (g.samples.length < SR * 0.2) continue; const x = cut(g), r = decode(x); heard++; if (r.text || !always) send(Object.assign({ ev: 'text', sec: x.length / SR }, r)); if (!always) { on = false; talk = false; send({ ev: 'speech', on: false }); return; } }
}
function audio(x) {
  if (!on || !vad) return; let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; const now = Date.now(); if (now - last > 90) { last = now; send({ ev: 'level', v: Math.min(1, Math.sqrt(s / (x.length || 1)) * 8) }); }
  const y = new Float32Array(tail.length + x.length); y.set(tail); y.set(x, tail.length); let p = 0; const eat = (w) => { for (let i = 0; i < WIN; i++) keep[(fed + i) % keep.length] = w[i]; fed += WIN; vad.acceptWaveform(w); }; for (; p + WIN <= y.length; p += WIN) { const w = y.slice(p, p + WIN); let e = 0; for (let i = 0; i < WIN; i++) e = Math.max(e, Math.abs(w[i])); mute = e < HUSH && !talk ? mute + 1 : 0; if (mute > REST) { wait.push(w); if (wait.length > PRE) wait.shift(); continue; } wait.forEach(eat); wait = []; eat(w); } tail = y.slice(p); at += x.length;
  const d = vad.isDetected(); if (d !== talk) { talk = d; send({ ev: 'speech', on: d }); } if (d) quiet = at; take(); if (on && !always && !heard && !talk && at - quiet > SR * 7) { on = false; send({ ev: 'silence' }); }
}
process.parentPort.on('message', (e) => {
  const m = e.data;
  try {
    if (m.cmd === 'init') send({ id: m.id, ok: init(m) });
    else if (m.cmd === 'begin') { if (!vad || !rec) throw new Error('распознавание речи не загрузилось'); vad.reset(); on = true; always = !!m.always; talk = false; heard = 0; at = quiet = fed = mute = 0; wait = []; tail = new Float32Array(0); }
    else if (m.cmd === 'audio') audio(m.x);
    else if (m.cmd === 'end') { if (on && vad) { vad.flush(); take(); if (on && !always) { on = false; if (!heard) send({ ev: 'silence' }); } } }
    else if (m.cmd === 'stop') { on = false; if (vad) vad.reset(); }
    else if (m.cmd === 'file') send({ id: m.id, ok: decode(m.x) });
  } catch (err) { if (m.id) send({ id: m.id, err: String(err.message || err) }); else send({ ev: 'error', why: String(err.message || err) }); }
});
