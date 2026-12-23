// Мера разбора: таблица точности по трекам с известными нотами. node tests/measure.js [old|dsp|файлы партитур…]
// Треки — выдуманные (tests/tracks.js); каталог с готовыми wav — SVET_TRACKS=/путь (иначе считаются на месте).
'use strict';
const fs = require('fs'), path = require('path'), T = require('./tracks.js');
const Audio2 = require('../audio.js'), Analyze = require('../analyze.js');
function readWav(f) { const b = fs.readFileSync(f); const sr = b.readUInt32LE(24), ch = b.readUInt16LE(22); let p = 12; while (b.toString('latin1', p, p + 4) !== 'data') p += 8 + b.readUInt32LE(p + 4); const n = Math.min(b.readUInt32LE(p + 4), b.length - p - 8) / 2 / ch, L = new Float32Array(n), R = new Float32Array(n); p += 8; for (let i = 0; i < n; i++) { L[i] = b.readInt16LE(p + i * 2 * ch) / 32768; R[i] = ch > 1 ? b.readInt16LE(p + i * 2 * ch + 2) / 32768 : L[i]; } return { L, R, sr }; }
function truthOf(c) {
  const t = (k) => c.notes.filter((n) => n.tr === k).map((n) => n.t).sort((a, b) => a - b), n = (...k) => c.notes.filter((x) => k.includes(x.tr)).map((x) => [x.t, x.p]);
  return { kick: t('kick'), snare: t('snare'), hat: t('hat'), cym: t('cym'), bass: n('bass'), lead: n('lead'), vocal: n('vocal'), mel: n('lead', 'vocal') };
}
// → строка чисел F1 (0–100)
function rate(c, s) {
  const q = truthOf(c), ev = (k) => (s.tracks[k] || []).filter((e) => e[4] >= 35), ts = (k) => ev(k).map((e) => e[0]), o = {};
  ['kick', 'snare', 'hat', 'cym'].forEach((k) => { if (q[k].length) o[k] = T.match(q[k], ts(k), k === 'cym' ? 80 : 50); });
  if (q.bass.length) o.bass = T.matchNotes(q.bass, ev('bass').map((e) => [e[0], e[3]]), 80);
  const lead = ev('lead').map((e) => [e[0], e[3]]), voc = ev('vocal').map((e) => [e[0], e[3]]);
  if (q.mel.length) o.mel = T.matchNotes(q.mel, lead.concat(voc).sort((a, b) => a[0] - b[0]), 80);
  o.beat = T.match(c.beats, s.beats, 70); o.bar = T.match(c.bars.map((i) => c.beats[i]), s.bars.map((i) => s.beats[i]), 90);
  o.part = T.match(c.parts.slice(1).map((p) => p.t), s.parts.slice(1).map((p) => p.t), 1000);
  if (c.drops.length) o.drop = T.match(c.drops, s.moments.filter((m) => m.kind === 'drop').map((m) => m.t), 1000);
  return o;
}
module.exports = { readWav, rate, truthOf };
if (require.main === module) (async () => {
  const dir = process.env.SVET_TRACKS, mode = process.argv[2] || 'dsp', suf = process.env.SUF || '', only = process.argv.slice(3), sum = {};
  const cols = ['kick', 'snare', 'hat', 'cym', 'bass', 'mel', 'beat', 'bar', 'part', 'drop'];
  console.log('трек'.padEnd(8) + cols.map((k) => k.padStart(11)).join('') + '   (точность/полнота, ошибка мс)');
  for (const name of only.length ? only : T.STYLES) {
    const c = T.compose(name), a = dir ? readWav(path.join(dir, name + suf + '.wav')) : T.render(c), t0 = Date.now();
    let s;
    if (mode === 'dsp') s = await Analyze.analyze(Object.assign({ name }, a), {});
    else if (mode === 'old') { const x = Audio2.downsample(Audio2.mono([a.L, a.R]), a.sr, a.sr / 2), r = Audio2.analyze(x, a.sr / 2, {}); const ev = (l) => l.map((t) => [t, 0, 80, -1, 100]); s = { tracks: { kick: ev(r.kicks), snare: ev(r.onsets) }, beats: r.beats, bars: r.downbeats.map((t) => r.beats.indexOf(t)), parts: [], moments: [] }; }
    else s = JSON.parse(fs.readFileSync(path.join(mode, name + suf + '.score.json'), 'utf8'));
    const o = rate(c, s), sec = (Date.now() - t0) / 1000;
    if (process.env.OUT) fs.writeFileSync(path.join(process.env.OUT, name + suf + '.score.json'), JSON.stringify(s));
    cols.forEach((k) => { if (o[k]) (sum[k] = sum[k] || []).push(o[k].f); });
    console.log(name.padEnd(8) + cols.map((k) => (o[k] ? Math.round(o[k].p * 100) + '/' + Math.round(o[k].r * 100) + ' ' + Math.round(o[k].err) : '·').padStart(11)).join('') + '   ' + sec.toFixed(1) + ' с, ' + (s.bpm || 0) + ' уд/мин');
  }
  console.log('F1, %'.padEnd(8) + cols.map((k) => (sum[k] ? String(Math.round(100 * sum[k].reduce((x, y) => x + y, 0) / sum[k].length)) : '·').padStart(11)).join(''));
})();
