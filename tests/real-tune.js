// Подбор и проверка сетки и частей на записанных ответах сетей (без звука): node tests/real-tune.js <папка dump> <папка inner> <куда> [{"grid":{…},"nn":{…}}]
// Берёт из DUMP ответы сетей, считает доли, такты и части нынешним кодом и пишет их ключами new, newfold; числа — tests/real-score.py
'use strict';
const fs = require('fs'), path = require('path'), A = require('../analyze.js'), G = require('../grid.js'), S = require('../score.js');
const un = (b, k) => Float32Array.from(new Int8Array(Uint8Array.from(Buffer.from(b, 'base64')).buffer), (v) => v / k);
function rebuild(d, inn, o) {
  o = o || {}; const ev = d.sp.tracks, cut = (a) => (o.beats === 'final' || !d.fold || !d.fold.beat ? d.act : d.fold)[a], g = G.decode(un(cut('beat'), 10), un(cut('down'), 10), { fps: 50, k: o.grid }), r = { beats: g.beats, bars: g.bars, meter: g.meter, sure: g.sure, tracks: {} };
  if (!inn || o.noparts) return r;
  const c = {}; Object.keys(d.sp.curves).forEach((k) => { c[k] = Float32Array.from(S.dec(d.sp.curves[k]), (v) => v / 255); });
  const ch = un(inn.ch, 120), n = ch.length / 12, CH = new Float32Array(n * 5 * 12); for (let f = 0; f < n * 5; f++) for (let k = 0; k < 12; k++) CH[f * 12 + k] = ch[Math.floor(f / 5) * 12 + k];
  const p = d['parts_' + (o.stems || 'sp')], nn = o.nonet || !p ? null : { fps: 20, fnFps: 2, section: un(p.sec, 10), fn: p.fn.map((x) => un(x, 10)), names: ['start', 'end', 'intro', 'outro', 'break', 'bridge', 'inst', 'solo', 'verse', 'chorus'] };
  const x = A.structure({ beats: r.beats, bars: r.bars, meter: r.meter, len: d.len, cv: { out: c, raw: { loud: un(inn.loud, 1) }, dens: un(inn.dens, 120), topL: inn.top }, CH, ev, nn, w: o.nn }); r.parts = x.parts; r.moments = x.moments; r.phrases = x.phrases; return r;
}
module.exports = { rebuild, un };
if (require.main === module) {
  const [, , a, b, to, o] = process.argv, opt = o ? JSON.parse(o) : {}; fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(a).filter((x) => x.endsWith('.json'))) { const d = JSON.parse(fs.readFileSync(path.join(a, f), 'utf8')), q = path.join(b, f), inn = fs.existsSync(q) ? JSON.parse(fs.readFileSync(q, 'utf8')).inner : null; const x = { id: d.id, genre: d.genre, len: d.len, dsp: d.dsp, old: d.old, sp: d.sp, sc: d.sc, new: rebuild(d, inn, opt) }; fs.writeFileSync(path.join(to, f), JSON.stringify(x)); }
}
