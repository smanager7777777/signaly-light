// Один слой LSTM из scnet_b0 на WebGPU против процессора: где расходится — по времени и по направлению. node tests/gpu/lstm.js <onnxruntime-node> <b0_08.onnx> <вход.bin> <ответ.bin>
'use strict';
const fs = require('fs'), path = require('path'), [, , ortDir, f, xb, yb] = process.argv, ort = require(path.resolve(ortDir)), ld = (p) => { const b = fs.readFileSync(p); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
(async () => {
  const s = await ort.InferenceSession.create(f, { executionProviders: ['webgpu'], enableMemPattern: false, enableCpuMemArena: false }), t0 = Date.now(), r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', ld(xb), [156, 476, 256]) }), y = r[s.outputNames[0]].data, w = ld(yb), one = 476 * 256; console.log('LSTM на WebGPU:', Date.now() - t0, 'мс');
  for (const d of [0, 1]) console.log('направление', d, Array.from({ length: 16 }, (_, k) => { const t = k === 15 ? 155 : k * 10; let e = 0, m = 0, z = 0; for (let i = (t * 2 + d) * one; i < (t * 2 + d + 1) * one; i++) { e += Math.abs(y[i] - w[i]); m += Math.abs(w[i]); if (!y[i]) z++; } return t + ': ' + (100 * e / m).toFixed(2) + (z > one / 2 ? ' (нули)' : ''); }).join(' · ')); process.exit(0);
})().catch((e) => { console.error(String(e.message || e).slice(0, 500)); process.exit(1); });
