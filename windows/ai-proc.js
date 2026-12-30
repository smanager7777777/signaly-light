/*
 * ai-proc.js — отдельный процесс нейросетевого разбора (utilityProcess): окна и показ не замирают, при сбое падает только он.
 * Сообщения: {id, cmd: 'info'|'run'|'gpu'|'stop', dir, fine, web, gpu, a} → {id, p, w} (ход), {id, ok}|{id, err, cancelled}.
 * Трек с телефона (jobs.js): звук приходит отдельным каналом (e.ports) прямо из невидимого окна decode.js — мимо главного процесса, показ не вздрагивает.
 * Счётчик моделей — onnxruntime-node; не запустился (нет системных библиотек, антивирус) или web — запасной onnxruntime-web (WebAssembly):
 * ему от Windows ничего не нужно, ответы те же, но считает раза в три дольше; точные модели на нём не запускаются (не хватит памяти).
 * gpu — {cards, saved, skip}: разделение точных моделей считает видеокарта (gpu.js), если она проверена и быстрее процессора. Без номера программе уходят
 *   {step: чем занята видеокарта | null} — если процесс упадёт, известно, на чём, и {gpu: итог проверки | null, skip} — сразу, не дожидаясь конца трека.
 */
'use strict';
const os = require('os'), fs = require('fs');
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* не везде можно */ }
let ai = null, key = '', stop = false, why = '';
const threads = Math.max(1, Math.min(8, Math.round(os.cpus().length * 0.6)));
async function load(m) {
  const k = JSON.stringify([m.dir, m.fine || '', !!m.web, m.gpu ? m.gpu.cards : null]); if (ai && k === key) return ai;
  if (ai) { const old = ai; ai = null; await old.dispose(); }
  let ort = null, engine = 'native'; why = '';
  if (!m.web) { try { ort = require('onnxruntime-node'); } catch (e) { why = String(e.message || e).split('\n')[0]; } } else why = 'обычный остановился в прошлый раз';
  if (!ort) { const w = require('onnxruntime-web'); w.env.wasm.numThreads = threads; engine = 'wasm'; ort = { Tensor: w.Tensor, InferenceSession: { create: (f, o) => w.InferenceSession.create(fs.readFileSync(f), { executionProviders: ['wasm'], graphOptimizationLevel: o.graphOptimizationLevel }) } }; }
  ai = require('./ai-core.js').createAi({ ort, dir: m.dir, fine: m.fine || '', threads, gpu: engine === 'native' && m.gpu ? Object.assign({ note: (step) => process.parentPort.postMessage({ step }), done: (gpu, skip) => process.parentPort.postMessage({ gpu, skip }) }, m.gpu) : null, lite: engine !== 'native', free: () => os.freemem() }); ai.engine = engine; key = k;
  return ai;
}
const sound = (port) => new Promise((res, rej) => { port.on('message', (e) => { if (e.data.err) rej(new Error(e.data.err)); else res(e.data); port.close(); }); port.on('close', () => rej(new Error('файл не прочитан'))); port.start(); setTimeout(() => rej(new Error('файл читается слишком долго')), 300000).unref(); });
process.parentPort.on('message', async (e) => {
  const m = e.data, pcm = e.ports && e.ports[0] ? sound(e.ports[0]) : null; if (pcm) pcm.catch(() => {}); const send = (x) => process.parentPort.postMessage(Object.assign({ id: m.id }, x));
  if (m.cmd === 'stop') { stop = true; return; }
  try {
    const x = await load(m), info = () => Object.assign(x.info(), { engine: x.engine, why, threads, cpu: (os.cpus()[0] || {}).model || '', mem: Math.round(os.totalmem() / 1073741824) });
    if (m.cmd === 'info') { send({ ok: info() }); return; }
    stop = false; let last = 0, card = ''; if (pcm) { Object.assign(m.a, await pcm); if (stop) throw Object.assign(new Error('отменено'), { cancelled: true }); }
    if (m.cmd === 'gpu') { if (os.freemem() < 2.6e9) throw new Error('мало свободной памяти — закройте лишние программы'); x.gpu.skip = Object.assign({}, m.gpu && m.gpu.skip); await x.gpuCheck(async (p, w) => { if (stop) throw Object.assign(new Error('отменено'), { cancelled: true }); send({ p, w }); await new Promise((r) => setImmediate(r)); }); send({ ok: info() }); return; }
    const s = await x.analyze(m.a, { cancelled: () => stop, progress: (p, w) => { const n = Date.now(), c = x.gpu.on ? 'gpu' : ''; if (n - last > 120 || p >= 1 || c !== card) { last = n; card = c; send({ p, w, gpu: !!c }); } } });
    send({ ok: { score: s, info: info() } });
  } catch (err) { send({ err: String(err.message || err), cancelled: !!err.cancelled }); }
});
