// Эталоны для проверок видеокарты: node tests/gpu/ref.js <папка onnxruntime-node> <папка моделей muzyka> <куда>
// Пробный кусок музыки → ответ каждой части разделения на процессоре (*.bin) и правленые модели (fix/*.onnx).
'use strict';
const fs = require('fs'), path = require('path'), core = require('../../windows/ai-core.js'), { fix } = require('../../windows/onnx-fix.js');
const [, , ortDir, dir, out] = process.argv, ort = require(path.resolve(ortDir)); fs.mkdirSync(path.join(out, 'fix'), { recursive: true });
(async () => {
  const spec = core.probe(ort.Tensor), save = (k, t) => fs.writeFileSync(path.join(out, k + '.bin'), Buffer.from(t.data.buffer, t.data.byteOffset, t.data.byteLength)); save('spec', spec); let x, sk;
  for (const [i, f] of core.SEP.entries()) {
    const file = path.join(dir, f), s = await ort.InferenceSession.create(file, { executionProviders: ['cpu'], enableCpuMemArena: false, enableMemPattern: false }), t0 = Date.now(), r = await s.run(i === 0 ? { spec } : i === 5 ? Object.assign({ x }, sk) : { x });
    if (i === 0) { x = r.x; sk = { s0: r.s0, s1: r.s1, s2: r.s2 }; for (const k in sk) save(k, sk[k]); save('x0', x); } else if (i === 5) save('stems', r.stems); else { x = r.y; save('x' + i, x); }
    await s.release(); const q = fix(fs.readFileSync(file)); fs.writeFileSync(path.join(out, 'fix', f), q.data); console.log(f, 'процессор', Date.now() - t0, 'мс; норм заменено', q.norms);
  }
  { // вторая сеть частей: 30 секунд выдуманных признаков
    let z = 7; const n = 750, h = new Float32Array(n * 1024), rnd = () => { z = (z * 16807) % 2147483647; return z / 2147483647; }; for (let i = 0; i < h.length; i++) h[i] = 0.5 * Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
    const s = await ort.InferenceSession.create(path.join(dir, 'muq_b.onnx'), { executionProviders: ['cpu'], enableCpuMemArena: false, enableMemPattern: false }), t = new ort.Tensor('float32', h, [1, n, 1024]), t0 = Date.now(); save('h', t); save('emb', (await s.run({ h: t })).emb); console.log('muq_b процессор', Date.now() - t0, 'мс'); await s.release();
  }
})().catch((e) => { console.error(e); process.exit(1); });
