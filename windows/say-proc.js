/*
 * say-proc.js — отдельный процесс голоса помощника (utilityProcess): текст → речь (silero.js) → голос автора (rvc.js). Окна, музыка и показ света не замирают, при сбое падает только он.
 * Сообщения {id, cmd, …} → {id, ok} или {id, err, say} (say — текст понятен человеку):
 *   look {pth, index} — что в файлах автора (только чтение, без моделей); open {dir, pth, index} — приготовить; say {text, set, look, parts, k} → {pcm: Int16Array, sr, sec, ms, f0: {in, want, out}, id, k};
 *     parts — звук по мере счёта: сначала {id, part: {pcm, sr, ms — что посчитано к этому куску}} по кускам, в ответе — остаток; k — во сколько раз усиливать (громкость у кусков одна, меряется по прежним фразам; 0 — ещё не известно); ms.first — когда готов первый кусок;
 *   stop {of: id} — этот звук больше не нужен: счёт бросается между кусками;
 *   ways {cards, skip} → {rows: [{way, card, name, threads, ms, off, err}], cpu, best} — какой способ считает сеть звука быстрее и верно (по ходу — {note: способ}: упадёт — программа знает, на чём); hold {way} и free — считать без остановки, пока меряется беседа;
 *   в open — way: {way, card} | {threads}; способ подвёл в работе — {lost: почему}, дальше считает процессор;
 *   mine {x: 16 кГц} → {f0, voiced, id} — запись автора: высота и отпечаток голоса (CAM++, 192 числа), по нему меряется сходство.
 */
'use strict';
const os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto'), port = process.parentPort || { on: (e, f) => process.on('message', (m) => f({ data: m })), postMessage: (x) => process.send(x) };
const calm = (v) => { try { os.setPriority(0, v ? os.constants.priority.PRIORITY_BELOW_NORMAL : 0); } catch (e) { /* не везде можно */ } }; calm(true);
const Files = require('./rvc-files.js'), Net = require('./rvc-net.js'), Silero = require('./silero.js'), Rvc = require('./rvc.js'), Text = require('./say-text.js');
let way = null; const half = +process.env.SVET_SAY_THREADS || Math.max(1, Math.min(8, Math.round(os.cpus().length * 0.5))), oops = (t) => Object.assign(new Error(t), { say: true }); let ort = null, tts = null, rvc = null, who = null, dir = '', mine = '';
const sha = (p) => new Promise((res, rej) => { const h = crypto.createHash('sha1'); fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex').slice(0, 20))).on('error', rej); });
async function look(m) {
  const r = {}; if (m.pth) { const v = Files.pth(m.pth), n = Net.build(v); r.pth = { sr: v.sr, version: v.version, epoch: v.epoch, embedder: v.embedder, voice: v.name, dim: n.dim, mb: +(v.size / 1e6).toFixed(1), sha: await sha(m.pth) }; }
  if (m.index) { const x = Files.index(m.index); if (!x.n) throw oops('В этом файле .index нет черт голоса — нужен «added_….index», а не «trained_….index»'); r.index = { n: x.n, d: x.d, sha: await sha(m.index) }; } return r;
}
let files = null, holding = 0;
// видеокарта подвела — дальше процессор, без ошибки для человека
async function lose(e) { const t = way && way.threads; way = t ? { threads: t, prio: way.prio } : null; port.postMessage({ lost: String((e && e.message) || e).split('\n')[0].slice(0, 160) }); await rvc.dispose(); rvc = Rvc.create({ ort, dir, threads: t || half }); if (files) await rvc.open(files); }
async function ways(m) {
  if (!rvc || !files) throw oops('Сначала подключите файл вашего голоса (.pth): меряется он.'); await rvc.close(); await rvc.open(Object.assign({ keep: true }, files)); const n = os.cpus().length, rows = [], note = (x) => port.postMessage({ note: x }); let cpu = null;
  for (const t of [...new Set([half, 4, 6, 8, 12])].filter((x) => x <= n || x === half)) { note(''); const r = await rvc.trial({ threads: t }); if (!cpu || r.ms < cpu.ms * 0.93) cpu = Object.assign({ threads: t }, r); rows.push({ threads: t, ms: r.ms, sec: r.sec }); }
  try { os.setPriority(0, 0); const r = await rvc.trial({ threads: cpu.threads }); rows.push({ threads: cpu.threads, prio: true, ms: r.ms, sec: r.sec }); if (r.ms < cpu.ms * 0.85) { cpu.ms = r.ms; cpu.prio = true; } } catch (e) { /* не везде можно */ } if (!cpu.prio) calm(true); // занятый ноутбук отдаёт фоновой работе медленные ядра
  for (const c of m.cards || []) for (const w of (c === m.cards[0] ? ['dml', 'web'] : ['dml'])) { const key = c.id + ':' + w, r = { way: w, card: c.id, name: c.name }; if ((m.skip || {})[key]) r.err = m.skip[key]; else { note(key); try { const q = await rvc.trial(r, cpu.y); r.ms = q.ms; r.off = q.off; } catch (e) { r.err = require('./gpu.js').word(e).replace(/^.*dml_provider_factory\S*.*$/, 'DirectML не нашёл этой карты'); } note(''); } rows.push(r); }
  const good = rows.filter((r) => r.way && !r.err && r.off < 0.02 && r.ms < cpu.ms * 0.8).sort((a, b) => a.ms - b.ms)[0] || null; return { rows, cpu: { threads: cpu.threads, prio: !!cpu.prio, ms: cpu.ms, half, was: rows[0].ms, sec: cpu.sec }, best: good };
}
async function open(m) {
  if (!ort) ort = require('onnxruntime-node'); if (m.dir !== dir) { if (tts) await tts.dispose(); if (rvc) await rvc.dispose(); tts = rvc = who = null; dir = m.dir; mine = ''; }
  const w = m.way || null; if (JSON.stringify(w) !== JSON.stringify(way)) { if (tts) await tts.dispose(); if (rvc) await rvc.dispose(); tts = rvc = null; mine = ''; way = w; calm(!(way && way.prio)); } const threads = +process.env.SVET_SAY_THREADS || (way && way.threads) || half;
  if (!tts) { tts = Silero.create({ ort, dir, threads }); rvc = Rvc.create({ ort, dir, threads, way: way && way.way ? way : null }); } const key = m.pth ? JSON.stringify([m.pth, m.index || '', m.stamp || '']) : ''; if (key !== mine) { mine = ''; await rvc.close(); files = m.pth ? { pth: m.pth, index: m.index } : null; if (files) try { await rvc.open(files); } catch (e) { if (!e.gpu) throw e; await lose(e); } mine = key; } return { mine: rvc.info || null, threads };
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
const GAP = 0.16, dead = new Set(), GONE = 'отменено'; let now = 0;
async function say(m, part) {
  const s = m.set, l = split(Text.clean(m.text)), t0 = Date.now(), ms = {}, out = [], f = { in: [], want: [] }, gone = () => dead.has(m.id), live = () => { if (gone()) throw new Error(GONE); }; if (!l.length) throw oops('Нечего произносить'); let sr = 48000, words = '', sent = 0, k = m.k || 0, e = [0, 0];
  // кусок готов: громкость — сразу; без parts — всё вместе в конце
  const give = (x, end, m2) => { power(x, e); if (!ms.first) ms.first = Date.now() - t0; if (!m.parts) return; if (!k) { if (x.length < sr * 0.4 && !end) return; k = gain(e); } if (end) return; for (; sent < out.length; sent++) part({ pcm: level(out[sent], k), sr, ms: Object.assign({}, ms, i0 ? null : m2) }); }; let i0 = 0;
  for (const [i, p] of l.entries()) {
    live(); i0 = i; let t = Date.now(); const a = await tts.say(p, { voice: s.name, rate: s.rate }); ms.speech = (ms.speech || 0) + Date.now() - t; words += a.text + ' '; const c = ends(a.pcm, a.sr), last = i === l.length - 1; if (i) out.push(new Float32Array(Math.round(sr * GAP)));
    if (!s.rvc || !rvc.info) { const x = a.pcm.slice(c[0], c[1]); fade(x, sr, true, true); out.push(x); give(x, last); if (m.look) f.in.push(Rvc.median(await rvc.f0(a.pcm, a.sr, 'simple'))); continue; }
    let first = true; const w = Date.now() - t0, conv = () => rvc.convert(a.pcm, a.sr, s.rvc, { from: c[0] / a.sr, to: c[1] / a.sr, dead: gone, piece(y, end, m2) { sr = rvc.info.sr; const x = Float32Array.from(y); fade(x, sr, first, end); first = false; out.push(x); give(x, end && last, m2); } }); let r; try { r = await conv(); } catch (er) { if (!er.gpu) throw er; await lose(er); if (!first) throw new Error('видеокарта остановилась'); r = await conv(); }
    if (!i) ms.first = w + (r.ms.first || 0); for (const q in r.ms) if (q !== 'first') ms[q] = (ms[q] || 0) + r.ms[q]; if (r.f0in) { f.in.push(r.f0in); f.want.push(r.f0out); }
  }
  const avg = (q) => (q.length ? Math.round(q.reduce((a, b) => a + b, 0) / q.length) : 0), len = out.reduce((q, x) => q + x.length, 0), r = { sr, sec: len / sr, ms, text: words.trim(), f0: { in: avg(f.in), want: avg(f.want), out: 0 }, id: null, k: gain(e) }; ms.all = Date.now() - t0;
  if (m.look) { const x = flat(out).subarray(0, sr * 12); r.f0.out = Math.round(Rvc.median(await rvc.f0(x, sr, fs.existsSync(path.join(dir, 'rmvpe.onnx')) ? 'rmvpe' : 'simple'))); r.id = print1(x, sr); }
  r.pcm = level(flat(out.slice(sent)), k || r.k); return r;
}
const flat = (l) => { if (l.length === 1) return l[0]; const o = new Float32Array(l.reduce((q, x) => q + x.length, 0)); let p = 0; for (const x of l) { o.set(x, p); p += x.length; } return o; };
// где речь начинается и кончается: тишину по краям не считать и не говорить → [с какого, до какого отсчёта]
function ends(x, sr) { const w = Math.round(sr * 0.01), loud = (i) => { let q = 0; const z = Math.min(i + w, x.length); for (let j = i; j < z; j++) q += x[j] * x[j]; return q / w > 1e-5; }; let a = 0, z = x.length; while (a + w < z && !loud(a)) a += w; while (z - w > a && !loud(z - w)) z -= w; return [Math.max(0, a - 3 * w), Math.min(x.length, z + 6 * w)]; }
// края предложения — без щелчков; внутри предложения куски стыкуются ровно
function fade(x, sr, head, tail) { const e = Math.max(1, Math.min(x.length >> 1, Math.round(sr * 0.012))); for (let i = 0; i < e; i++) { if (head) x[i] *= i / e; if (tail) x[x.length - 1 - i] *= i / e; } }
// громкость — одна у всех голосов (−17 дБ по звучащим местам), пики — мягко; e — [сумма, число] звучащих мест
function power(x, e) { for (let i = 0; i < x.length; i += 480) { let q = 0; const z = Math.min(x.length, i + 480); for (let j = i; j < z; j++) q += x[j] * x[j]; q /= z - i; if (q > 1e-4) { e[0] += q; e[1]++; } } }
const gain = (e) => (e[1] ? Math.min(12, 0.14 / Math.sqrt(e[0] / e[1])) : 1);
function level(x, k) { const o = new Int16Array(x.length); for (let i = 0; i < x.length; i++) { let v = x[i] * k; const a = Math.abs(v); if (a > 0.7) v = Math.sign(v) * (0.7 + 0.29 * Math.tanh((a - 0.7) / 0.29)); o[i] = Math.round(v * 32767); } return o; }
let turn = Promise.resolve();
port.on('message', (e) => {
  if (e.data.cmd === 'free') { holding = 0; return; }
  const m = e.data, send = (x) => port.postMessage(Object.assign({ id: m.id }, x)); if (m.cmd === 'stop') { if (m.of >= now) dead.add(m.of); return; } turn = turn.then(async () => {
    now = m.id;
    try { if (m.cmd === 'look') send({ ok: await look(m) }); else if (m.cmd === 'open') send({ ok: await open(m) }); else if (m.cmd === 'say') send({ ok: await say(m, (part) => send({ part })) }); else if (m.cmd === 'ways') send({ ok: await ways(m) }); else if (m.cmd === 'hold') { holding = Date.now() + 40000; const r = await rvc.trial(m.way, null, () => Date.now() < holding); send({ ok: { ms: r.ms, busy: r.busy } }); } else if (m.cmd === 'done') { mine = ''; await rvc.close(); send({ ok: {} }); } else if (m.cmd === 'mine') { const v = await rvc.f0(m.x, 16000, 'rmvpe'); send({ ok: { f0: Math.round(Rvc.median(v)), voiced: v.filter((q) => q > 0).length / (v.length || 1), id: print1(m.x, 16000) } }); } else throw new Error('?'); } catch (err) { send({ err: String(err.message || err), say: !!err.say }); } dead.delete(m.id);
  });
});
