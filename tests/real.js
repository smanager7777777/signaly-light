// Разбор настоящих записей (tests/real.py) всеми способами → строки DUMP в журнал сборки; числа считает tests/real-score.js.
// node tests/real.js <папка> <модели> <модели прежней версии> <прежняя версия программы> [папка моделей foldN]
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), [, , dir, models, oldModels, old, folds] = process.argv, M = require('./measure.js');
const ort = require(path.resolve(process.env.ORT || path.join(__dirname, '../windows/node_modules/onnxruntime-node'))), New = require('../windows/ai-core.js'), Old = require(path.resolve(old, 'windows/ai-core.js')), Dsp = require(path.resolve(old, 'analyze.js'));
const pack = (o) => zlib.deflateSync(Buffer.from(JSON.stringify(o)), { level: 9 }).toString('base64'), q8 = (a, k) => Buffer.from(Int8Array.from(a, (v) => Math.max(-127, Math.min(127, Math.round(v * k)))).buffer).toString('base64');
const pool = (a, n, f) => { const o = []; for (let i = 0; i < a.length; i += n) { let m = f ? -99 : 0, c = 0; for (let j = i; j < i + n && j < a.length; j++) { if (f) m = Math.max(m, a[j]); else { m += a[j]; c++; } } o.push(f ? m : m / c); } return o; };
(async () => {
  const songs = JSON.parse(fs.readFileSync(path.join(dir, 'songs.json'), 'utf8'));
  for (const g of songs) {
    const a = Object.assign({ name: g.id, key: g.id }, M.readWav(g.wav)), out = { id: g.id, genre: g.genre, fold: g.fold, len: a.L.length / 44.1, sec: {} };
    const run = async (k, f) => { const t = Date.now(); try { out[k] = await f(); } catch (e) { console.log(g.id, k, 'ОШИБКА', e.message); } out.sec[k] = Math.round((Date.now() - t) / 1000); };
    if (process.env.INNER) { // только внутренние признаки частей: созвучия, громкость, плотность
      const t = path.join(dir, 'm'); if (!fs.existsSync(t)) { fs.mkdirSync(t); ['spleeter4.onnx', 'basicpitch.onnx'].forEach((f) => fs.copyFileSync(path.join(models, f), path.join(t, f))); }
      await run('inner', async () => { const A = require('../analyze.js'), an = A.analyze; let I = null; const ai = New.createAi({ ort, dir: t }); A.analyze = (x, o) => an(x, Object.assign({}, o, { inner: (i) => { I = i; } })); await ai.analyze(a, {}); A.analyze = an; await ai.dispose();
        const F = I.CH.length / 12, n = Math.ceil(F / 5), c = new Float32Array(n * 12); let m = 1e-9; for (let f = 0; f < F; f++) for (let k = 0; k < 12; k++) c[Math.floor(f / 5) * 12 + k] += I.CH[f * 12 + k] / 5; c.forEach((v) => { m = Math.max(m, v); }); return { ch: q8(c, 120 / m), loud: q8(I.cv.raw.loud, 1), dens: q8(I.cv.dens, 120), top: I.cv.topL }; });
      console.log('DUMP ' + g.id + ' ' + pack(out)); console.log(g.id, JSON.stringify(out.sec)); fs.rmSync(g.wav); continue;
    }
    const raw = (x) => x.pt && { sec: q8(pool(x.pt.section, 5, true), 10), fn: x.pt.fn.map((v) => q8(pool(v, 50), 10)) };
    const ways = (process.env.WAYS || 'dsp,old,sp,sc').split(',');
    if (ways.includes('dsp')) await run('dsp', () => Dsp.analyze(a, {}));
    if (ways.includes('old')) await run('old', async () => { const ai = Old.createAi({ ort, dir: oldModels }); const s = await ai.analyze(a, {}); await ai.dispose(); return s; });
    for (const [k, sp] of [['sp', true], ['sc', false]].filter((x) => ways.includes(x[0]))) await run(k, async () => {
      const ai = New.createAi({ ort, dir: models }); let x = null; const s = await ai.analyze(a, { spleeter: sp, stems: (st, n, r) => { x = r; } }); await ai.dispose(); out['parts_' + k] = raw(x);
      if (sp && x.bt) out.act = { beat: q8(x.bt.raw.beat, 10), down: q8(x.bt.raw.down, 10) }; return s;
    });
    if (g.fold != null && folds) await run('fold', async () => { // сеть, которая этой песни не слышала
      const t = path.join(dir, 'f'); fs.rmSync(t, { recursive: true, force: true }); fs.mkdirSync(t); fs.copyFileSync(path.join(folds, 'fold' + g.fold + '.onnx'), path.join(t, 'beats0.onnx'));
      const ai = New.createAi({ ort, dir: t }), m = a.L.map((v, i) => 0.5 * (v + a.R[i])), r = await ai.beats(require('../analyze.js').resample(m, 44100, 22050), async () => {}); await ai.dispose(); return { beat: q8(r.raw.beat, 10), down: q8(r.raw.down, 10) };
    });
    console.log('DUMP ' + g.id + ' ' + pack(out)); console.log(g.id, g.genre, Math.round(out.len / 1000) + ' с', JSON.stringify(out.sec)); fs.rmSync(g.wav);
  }
})().catch((e) => { console.error(e); process.exit(1); });
