// Кнопка «Проверить видеокарту» без программы: node tests/gpu/check.js <папка onnxruntime-node> <папка моделей> [имя карты]
'use strict';
const path = require('path'), { createAi } = require('../../windows/ai-core.js'), [, , ortDir, dir, name] = process.argv;
(async () => {
  let was = ''; const ai = createAi({ ort: require(path.resolve(ortDir)), dir, fine: dir, gpu: { cards: [{ id: 0, name: name || 'карта 0', vendor: 0x10de }], note: (s) => { if (s) console.log('·', JSON.stringify(s)); } } });
  const r = await ai.gpuCheck(async (p, w) => { if (w && w !== was) { was = w; console.log(Math.round(p * 100) + ' %', w); } }); console.log(JSON.stringify(r, null, 1)); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
