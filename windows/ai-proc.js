/*
 * ai-proc.js — отдельный процесс нейросетевого разбора (utilityProcess): окна и показ не замирают, при сбое падает только он.
 * Сообщения: {id, cmd: 'info'|'run'|'stop', dir, web, a} → {id, p, w} (ход), {id, ok}|{id, err, cancelled}.
 * Счётчик моделей — onnxruntime-node; не запустился (нет системных библиотек, антивирус) или web — запасной onnxruntime-web (WebAssembly):
 * ему от Windows ничего не нужно, ответы те же, но считает раза в три дольше.
 */
'use strict';
const os = require('os'), fs = require('fs');
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* не везде можно */ }
let ai = null, stop = false, why = '';
const threads = Math.max(1, Math.min(8, Math.round(os.cpus().length * 0.6)));
function load(dir, web) {
  if (ai) return ai;
  let ort = null, engine = 'native';
  if (!web) { try { ort = require('onnxruntime-node'); } catch (e) { why = String(e.message || e).split('\n')[0]; } } else why = 'обычный остановился в прошлый раз';
  if (!ort) { const w = require('onnxruntime-web'); w.env.wasm.numThreads = threads; engine = 'wasm'; ort = { Tensor: w.Tensor, InferenceSession: { create: (f, o) => w.InferenceSession.create(fs.readFileSync(f), { executionProviders: ['wasm'], graphOptimizationLevel: o.graphOptimizationLevel }) } }; }
  ai = require('./ai-core.js').createAi({ ort, dir, threads }); ai.engine = engine;
  return ai;
}
process.parentPort.on('message', async (e) => {
  const m = e.data, send = (x) => process.parentPort.postMessage(Object.assign({ id: m.id }, x));
  if (m.cmd === 'stop') { stop = true; return; }
  try {
    const x = load(m.dir, m.web);
    if (m.cmd === 'info') { send({ ok: Object.assign(x.info(), { engine: x.engine, why, threads, cpu: (os.cpus()[0] || {}).model || '', mem: Math.round(os.totalmem() / 1073741824) }) }); return; }
    stop = false; let last = 0;
    const s = await x.analyze(m.a, { cancelled: () => stop, progress: (p, w) => { const n = Date.now(); if (n - last > 120 || p >= 1) { last = n; send({ p, w }); } } });
    send({ ok: s });
  } catch (err) { send({ err: String(err.message || err), cancelled: !!err.cancelled }); }
});
