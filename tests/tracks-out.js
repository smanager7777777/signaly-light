// Записать выдуманные треки: node tests/tracks-out.js <папка> → *.wav и *.json (что в них сыграно)
'use strict';
const fs = require('fs'), path = require('path'), T = require('./tracks.js'), d = process.argv[2]; fs.mkdirSync(d, { recursive: true });
for (const n of T.STYLES) { const c = T.compose(n); fs.writeFileSync(path.join(d, n + '.json'), JSON.stringify(c)); fs.writeFileSync(path.join(d, n + '.wav'), T.wav(T.render(c))); }
