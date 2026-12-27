/* Выбор видеокарты в разборе (windows/ai-core.js) на выдуманном движке: берётся самая быстрая из верных; неверная, медленная, без памяти — процессор; отказ посреди трека — дальше процессор. */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert'), { createAi, SEP, HITS } = require('../windows/ai-core.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svetgpu-')); SEP.concat(HITS, 'spleeter4.onnx', 'basicpitch.onnx').forEach((f) => fs.writeFileSync(path.join(dir, f), 'x'));
class Tensor { constructor(t, d, s) { this.data = d; this.dims = s; } }
// «сеть»: четыре равные доли смеси; card — {id: {ms, err, bad, die}}; считаем, кто сколько кусков сделал
function fake(cards, cpuMs) {
  const did = { cpu: 0 }, open = new Set();
  return { did, open, ort: { Tensor, InferenceSession: { async create(f, o) {
    const ep = o.executionProviders[0], id = typeof ep === 'string' ? 'cpu' : ep.deviceId, c = id === 'cpu' ? { ms: cpuMs } : cards[id]; if (!c) throw new Error('нет видеокарты ' + id); if (c.mem && SEP.indexOf(path.basename(f)) >= c.mem) throw new Error('E_OUTOFMEMORY'); const s = {}; open.add(s); const n = path.basename(f);
    s.release = async () => { open.delete(s); };
    s.run = async (q) => { await new Promise((r) => setTimeout(r, c.ms / 6)); if (n === SEP[0]) { if (c.die && (did[id] || 0) >= c.die) throw new Error('device removed'); return { x: q.spec, s0: 0, s1: 0, s2: 0 }; } if (n !== SEP[5]) return { y: q.x }; did[id] = (did[id] || 0) + 1; const S = 2049 * 476, y = new Float32Array(8 * S), d = q.x.data; for (let k = 0; k < 4; k++) for (let i = 0; i < 2 * S; i++) y[k * 2 * S + i] = 0.25 * 0.5 * (d[i] + d[2 * S + i]) * (c.bad ? 1.5 : 1); return { stems: { data: y } }; }; return s; } } } };
}
const sr = 44100, L = new Float32Array(sr * 24); for (let i = 0; i < L.length; i++) L[i] = 0.4 * Math.sin(i / 20) * (0.5 + 0.5 * Math.sin(i / 9000));
(async () => {
  const run = async (name, cards, cpu, want) => { const f = fake(cards, cpu), ai = createAi({ ort: f.ort, dir, fine: '', gpu: { try: [0, 1, 2] } }), y = await ai.separateXl({ L, R: L }, async () => {}); let d = 0, m = 0; for (let i = 5000; i < L.length - 5000; i++) { d += Math.abs(y.bass[i] - 0.25 * L[i]); m += Math.abs(L[i]); } assert(d / m < 0.01, name + ': звук не сошёлся ' + d / m); await ai.dispose(); assert.strictEqual(f.open.size, 0, name + ': не всё закрыто'); want(ai.gpu, f.did); console.log('видеокарта:', name, '— OK', JSON.stringify(f.did), ai.gpu.why); return ai; };
  await run('две, вторая быстрее', { 0: { ms: 60 }, 1: { ms: 12 } }, 120, (g, d) => { assert(g.ok && g.id === 1); assert.strictEqual(d.cpu, 1); });
  await run('считает неверно', { 0: { ms: 6, bad: true } }, 60, (g, d) => { assert(!g.ok && /неверно/.test(g.why)); assert(d.cpu > 3); });
  await run('медленнее процессора', { 0: { ms: 240 } }, 30, (g) => { assert(!g.ok && /медленнее/.test(g.why)); });
  await run('не хватило памяти', { 0: { ms: 6, mem: 3 } }, 30, (g) => { assert(!g.ok && /MEMORY/.test(g.why)); });
  await run('нет ни одной', {}, 30, (g) => { assert(!g.ok && /нет видеокарты/.test(g.why)); });
  await run('отказала посреди трека', { 0: { ms: 6, die: 4 } }, 60, (g, d) => { assert(!g.ok && /остановилась/.test(g.why)); assert(d.cpu >= 2 && d[0] >= 4); });
  fs.rmSync(dir, { recursive: true, force: true }); console.log('видеокарта: OK');
})().catch((e) => { console.error(e); process.exit(1); });
