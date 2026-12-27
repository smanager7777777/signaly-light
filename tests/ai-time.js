// Сколько идёт нейросетевой разбор: node tests/ai-time.js <папка моделей> [секунд] [потоков] [запас памяти 0|1] — по шагам, на выдуманном треке
'use strict';
const path = require('path'), os = require('os'), T = require('./tracks.js'), ort = require(path.resolve(process.env.ORT || path.join(__dirname, '../windows/node_modules/onnxruntime-node'))), { createAi } = require('../windows/ai-core.js');
(async () => {
  const [, , dir, sec, th, ar] = process.argv, r = T.render(T.compose('pop')), n = Math.round((+sec || 240) * 44100), L = new Float32Array(n), R = new Float32Array(n), S = r.R || r.L; for (let i = 0; i < n; i++) { L[i] = r.L[i % r.L.length]; R[i] = S[i % S.length]; }
  const ai = createAi({ ort, dir, threads: +th || 0, arena: ar === undefined ? undefined : ar === '1' }), st = {}; let w = '', t = Date.now(), pk = 0; const T0 = t, m = setInterval(() => { pk = Math.max(pk, process.memoryUsage().rss); }, 100);
  await ai.analyze({ L, R, sr: 44100, key: 'x', name: 'x' }, { progress: (p, x) => { pk = Math.max(pk, process.memoryUsage().rss); if (x !== w) { if (w) st[w] = (st[w] || 0) + (Date.now() - t) / 1000; w = x; t = Date.now(); } } }); clearInterval(m); await ai.dispose();
  console.log('ВРЕМЯ ' + (sec || 240) + ' с музыки, потоков ' + (th || 'все') + ' из ' + os.cpus().length + ', запас ' + (ar === undefined ? 'как в программе' : ar) + ': ' + Math.round((Date.now() - T0) / 1000) + ' с, память ' + (pk / 1073741824).toFixed(1) + ' ГБ · ' + Object.keys(st).map((k) => k + ' ' + st[k].toFixed(0)).join(', ') + ' · ' + os.cpus()[0].model);
})().catch((e) => { console.error(e); process.exit(1); });
