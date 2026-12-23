/*
 * ai-proc.js — отдельный процесс нейросетевого разбора (utilityProcess): окна и показ не замирают, при сбое падает только он.
 * Сообщения: {id, cmd: 'info'|'run'|'stop', dir, a} → {id, p, w} (ход), {id, ok}|{id, err, cancelled}.
 */
'use strict';
const os = require('os');
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* не везде можно */ }
let ai = null, stop = false;
function load(dir) {
  if (ai) return ai;
  const ort = require('onnxruntime-node');
  ai = require('./ai-core.js').createAi({ ort, dir, threads: Math.max(1, Math.min(8, Math.round(os.cpus().length * 0.6))) });
  return ai;
}
process.parentPort.on('message', async (e) => {
  const m = e.data, send = (x) => process.parentPort.postMessage(Object.assign({ id: m.id }, x));
  if (m.cmd === 'stop') { stop = true; return; }
  try {
    if (m.cmd === 'info') { send({ ok: load(m.dir).info() }); return; }
    stop = false; let last = 0;
    const s = await load(m.dir).analyze(m.a, { cancelled: () => stop, progress: (p, w) => { const n = Date.now(); if (n - last > 120 || p >= 1) { last = n; send({ p, w }); } } });
    send({ ok: s });
  } catch (err) { send({ err: String(err.message || err), cancelled: !!err.cancelled }); }
});
