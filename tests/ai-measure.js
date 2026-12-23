// Мера нейросетевого разбора: node tests/ai-measure.js <папка треков> [модели] [nobeats] — партитуры в <папка>/ai, таблицы — как measure.js
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process'), T = require('./tracks.js'), M = require('./measure.js');
const ort = require(path.resolve(process.env.ORT || path.join(__dirname, '../windows/node_modules/onnxruntime-node'))), { createAi } = require('../windows/ai-core.js');
(async () => {
  const dir = process.argv[2], models = process.argv[3] || path.join(__dirname, '../windows/models'), out = path.join(dir, 'ai'); fs.mkdirSync(out, { recursive: true });
  for (const suf of ['', '_gm']) {
    if (!fs.existsSync(path.join(dir, 'house' + suf + '.wav'))) continue; const ai = createAi({ ort, dir: models, threads: +process.env.THREADS || 0 }); let sec = 0, len = 0;
    for (const n of T.STYLES) { const a = M.readWav(path.join(dir, n + suf + '.wav')), t = Date.now(), s = await ai.analyze(Object.assign({ name: n, key: n }, a), {}); sec += (Date.now() - t) / 1000; len += s.len / 1000; fs.writeFileSync(path.join(out, n + suf + '.score.json'), JSON.stringify(s)); }
    console.log('\nНейросеть' + (suf ? ', настоящие тембры + mp3' : ', простой синтез') + ': ' + Math.round(sec) + ' с на ' + Math.round(len) + ' с музыки'); console.log(execFileSync(process.execPath, [path.join(__dirname, 'measure.js'), out], { env: Object.assign({}, process.env, { SUF: suf, SVET_TRACKS: dir }) }).toString());
    await ai.dispose();
  }
})().catch((e) => { console.error(e); process.exit(1); });
