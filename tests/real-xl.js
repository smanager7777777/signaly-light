// Прежний счёт нот и ударов на дорожках нового разделения + ответы новых моделей (tests/real-new.py) → строки DUMP. node tests/real-xl.js <папка> <модели v0.5.23>
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), [, , dir, models] = process.argv, M = require('./measure.js');
const ort = require(path.resolve(process.env.ORT || path.join(__dirname, '../windows/node_modules/onnxruntime-node'))), New = require('../windows/ai-core.js');
const pack = (o) => zlib.deflateSync(Buffer.from(JSON.stringify(o)), { level: 9 }).toString('base64'), q8 = (a, k) => Buffer.from(Int8Array.from(a, (v) => Math.max(-127, Math.min(127, Math.round(v * k)))).buffer).toString('base64');
const pool = (a, n, f) => { const o = []; for (let i = 0; i < a.length; i += n) { let m = f ? -99 : 0, c = 0; for (let j = i; j < i + n && j < a.length; j++) { if (f) m = Math.max(m, a[j]); else { m += a[j]; c++; } } o.push(f ? m : m / c); } return o; };
const loud = (x) => { const w = 882, n = Math.ceil(x.length / w), v = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let k = i * w; k < (i + 1) * w && k < x.length; k++) s += x[k] * x[k]; v[i] = Math.max(-60, 10 * Math.log10(s / w + 1e-12)); } return q8(v, 2); }; // дБ × 2, 50 точек/с
(async () => {
  for (const g of JSON.parse(fs.readFileSync(path.join(dir, 'songs.json'), 'utf8'))) {
    const f = (k) => path.join(dir, g.id + '.' + k); if (!fs.existsSync(f('json'))) continue; const nw = JSON.parse(fs.readFileSync(f('json'), 'utf8')), a = Object.assign({ name: g.id, key: g.id }, M.readWav(g.wav)), out = { id: g.id, genre: g.genre, fold: g.fold, len: a.L.length / 44.1, sec: nw.sec, nw };
    if (fs.existsSync(f('drums.f32'))) {
      let pk = 0; for (let i = 0; i < a.L.length; i += 3) pk = Math.max(pk, Math.abs(a.L[i]), Math.abs(a.R[i])); const given = {}; ['drums', 'bass', 'other', 'vocals'].forEach((k) => { const b = fs.readFileSync(f(k + '.f32')), x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); given[k] = x.map((v) => v * 0.9 / pk); });
      out.loud = Object.fromEntries(Object.entries(given).map(([k, x]) => [k, loud(x)])); const t = Date.now(), ai = New.createAi({ ort, dir: models });
      try { out.xl = await ai.analyze(a, { given, stems: (st, n, r) => { out.raw = Object.fromEntries(Object.entries(n).map(([k, l]) => [k, l.map((e) => [Math.round(e[0]), Math.round(e[1]), Math.round(e[2] * 100), e[3]])])); if (r.pt) out.parts_xl = { sec: q8(pool(r.pt.section, 5, true), 10), fn: r.pt.fn.map((v) => q8(pool(v, 50), 10)) }; } }); } catch (e) { console.log(g.id, 'ОШИБКА', e.stack); } await ai.dispose(); out.sec.js = Math.round((Date.now() - t) / 1000);
    }
    console.log('DUMP ' + g.id + ' ' + pack(out)); console.log(g.id, g.genre, Math.round(out.len / 1000) + ' с', JSON.stringify(out.sec)); ['drums', 'bass', 'other', 'vocals'].forEach((k) => fs.rmSync(f(k + '.f32'), { force: true })); fs.rmSync(g.wav, { force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
