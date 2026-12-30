/*
 * say-proc.js — отдельный процесс голоса помощника (utilityProcess): текст → речь (silero.js) → голос автора (rvc.js). Окна, музыка и показ света не замирают, при сбое падает только он.
 * Сообщения {id, cmd, …} → {id, ok} или {id, err, say} (say — текст понятен человеку):
 *   look {pth, index} — что в файлах автора (только чтение, без моделей); open {dir, pth, index} — приготовить; say {text, set, look} → {pcm: Int16Array, sr, sec, ms, f0: {in, want, out}, id};
 *   mine {x: 16 кГц} → {f0, voiced, id} — запись автора: высота и отпечаток голоса (CAM++, 192 числа), по нему меряется сходство.
 */
'use strict';
const os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto'), port = process.parentPort || { on: (e, f) => process.on('message', (m) => f({ data: m })), postMessage: (x) => process.send(x) };
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* не везде можно */ }
const Files = require('./rvc-files.js'), Net = require('./rvc-net.js'), Silero = require('./silero.js'), Rvc = require('./rvc.js'), Text = require('./say-text.js');
const threads = +process.env.SVET_SAY_THREADS || Math.max(1, Math.min(8, Math.round(os.cpus().length * 0.5))), oops = (t) => Object.assign(new Error(t), { say: true }); let ort = null, tts = null, rvc = null, who = null, dir = '', mine = '';
const sha = (p) => new Promise((res, rej) => { const h = crypto.createHash('sha1'); fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex').slice(0, 20))).on('error', rej); });
async function look(m) {
  const r = {}; if (m.pth) { const v = Files.pth(m.pth), n = Net.build(v); r.pth = { sr: v.sr, version: v.version, epoch: v.epoch, embedder: v.embedder, voice: v.name, dim: n.dim, mb: +(v.size / 1e6).toFixed(1), sha: await sha(m.pth) }; }
  if (m.index) { const x = Files.index(m.index); if (!x.n) throw oops('В этом файле .index нет черт голоса — нужен «added_….index», а не «trained_….index»'); r.index = { n: x.n, d: x.d, sha: await sha(m.index) }; } return r;
}
async function open(m) {
  if (!ort) ort = require('onnxruntime-node'); if (m.dir !== dir) { if (tts) await tts.dispose(); if (rvc) await rvc.dispose(); tts = rvc = who = null; dir = m.dir; mine = ''; }
  if (!tts) { tts = Silero.create({ ort, dir, threads }); rvc = Rvc.create({ ort, dir, threads }); } const key = m.pth ? JSON.stringify([m.pth, m.index || '', m.stamp || '']) : ''; if (key !== mine) { mine = ''; await rvc.close(); if (m.pth) await rvc.open({ pth: m.pth, index: m.index }); mine = key; } return { mine: rvc.info || null, threads };
}
// отпечаток голоса: на кого похоже (длина 1); модели нет — сходство просто не показывается
function print1(x, sr) {
  const f = path.join(dir, 'who.onnx'); if (!who) { if (!fs.existsSync(f)) return null; const S = require('sherpa-onnx-node'); who = new S.SpeakerEmbeddingExtractor({ model: f, numThreads: 2, debug: 0 }); }
  const s = who.createStream(); s.acceptWaveform({ sampleRate: 16000, samples: Rvc.resample(x, sr, 16000) }); s.inputFinished(); if (!who.isReady(s)) return null; const e = who.compute(s, false); let q = 0; for (const v of e) q += v * v; q = Math.sqrt(q) || 1; return Array.from(e, (v) => +(v / q).toFixed(4));
}
// предложения — по одному: так ровнее звучит и меньше памяти; длинное — по запятой
function split(s) {
  const out = []; for (const x of s.match(/[^.!?…]+[.!?…]*\s*/g) || []) { let q = x.trim(); while (q.length > 180) { let k = Math.max(q.lastIndexOf(', ', 170), q.lastIndexOf(' – ', 170)); if (k < 40) k = q.lastIndexOf(' ', 170); if (k < 40) k = 170; out.push(q.slice(0, k + 1).trim()); q = q.slice(k + 1).trim(); } if (/[а-яё]/i.test(q)) out.push(q); } return out;
}
async function say(m) {
  const s = m.set, l = split(Text.clean(m.text)), t0 = Date.now(), ms = {}, parts = [], f = { in: [], want: [] }; if (!l.length) throw oops('Нечего произносить'); let sr = 48000, words = '';
  for (const p of l) {
    let t = Date.now(); const a = await tts.say(p, { voice: s.name, rate: s.rate }); ms.speech = (ms.speech || 0) + Date.now() - t; words += a.text + ' '; if (!s.rvc || !rvc.info) { parts.push(a.pcm); if (m.look) f.in.push(Rvc.median(await rvc.f0(a.pcm, a.sr, 'simple'))); continue; }
    const r = await rvc.convert(a.pcm, a.sr, s.rvc); for (const k in r.ms) ms[k] = (ms[k] || 0) + r.ms[k]; if (r.f0in) { f.in.push(r.f0in); f.want.push(r.f0out); } parts.push(r.pcm); sr = r.sr;
  }
  const out = join(parts, sr), avg = (q) => (q.length ? Math.round(q.reduce((a, b) => a + b, 0) / q.length) : 0), r = { sr, sec: out.length / sr, ms, text: words.trim(), f0: { in: avg(f.in), want: avg(f.want), out: 0 }, id: null };
  if (m.look) { const x = out.subarray(0, sr * 12); r.f0.out = Math.round(Rvc.median(await rvc.f0(x, sr, fs.existsSync(path.join(dir, 'rmvpe.onnx')) ? 'rmvpe' : 'simple'))); r.id = print1(x, sr); } ms.all = Date.now() - t0; r.pcm = level(out); return r;
}
// тишина по краям — убрать, между предложениями — короткая; края без щелчков
function join(parts, sr) {
  const w = Math.round(sr * 0.01), gap = Math.round(sr * 0.16), loud = (x, i) => { let q = 0; const z = Math.min(i + w, x.length); for (let j = i; j < z; j++) q += x[j] * x[j]; return q / w > 1e-5; };
  const cut = parts.map((x) => { let a = 0, z = x.length; while (a + w < z && !loud(x, a)) a += w; while (z - w > a && !loud(x, z - w)) z -= w; return x.subarray(Math.max(0, a - 3 * w), Math.min(x.length, z + 6 * w)); }), out = new Float32Array(cut.reduce((q, x) => q + x.length, 0) + gap * (cut.length - 1)); let at = 0;
  for (const x of cut) { const e = Math.max(1, Math.min(x.length >> 1, Math.round(sr * 0.012))); for (let i = 0; i < x.length; i++) out[at + i] = x[i] * Math.min(1, i / e, (x.length - 1 - i) / e); at += x.length + gap; } return out;
}
// громкость — одна у всех голосов (−17 дБ по звучащим местам), пики — мягко
function level(x) {
  let e = 0, c = 0; for (let i = 0; i < x.length; i += 480) { let q = 0; const z = Math.min(x.length, i + 480); for (let j = i; j < z; j++) q += x[j] * x[j]; q /= z - i; if (q > 1e-4) { e += q; c++; } }
  const k = c ? Math.min(12, 0.14 / Math.sqrt(e / c)) : 1, o = new Int16Array(x.length); for (let i = 0; i < x.length; i++) { let v = x[i] * k; const a = Math.abs(v); if (a > 0.7) v = Math.sign(v) * (0.7 + 0.29 * Math.tanh((a - 0.7) / 0.29)); o[i] = Math.round(v * 32767); } return o;
}
let turn = Promise.resolve();
port.on('message', (e) => {
  const m = e.data, send = (x) => port.postMessage(Object.assign({ id: m.id }, x)); turn = turn.then(async () => {
    try { if (m.cmd === 'look') send({ ok: await look(m) }); else if (m.cmd === 'open') send({ ok: await open(m) }); else if (m.cmd === 'say') send({ ok: await say(m) }); else if (m.cmd === 'mine') { const v = await rvc.f0(m.x, 16000, 'rmvpe'); send({ ok: { f0: Math.round(Rvc.median(v)), voiced: v.filter((q) => q > 0).length / (v.length || 1), id: print1(m.x, 16000) } }); } else throw new Error('?'); } catch (err) { send({ err: String(err.message || err), say: !!err.say }); }
  });
});
