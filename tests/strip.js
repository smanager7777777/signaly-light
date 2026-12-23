// Развёртка: лента по вертикали, время по горизонтали — посмотреть реакции глазами.
// node tests/strip.js <партитура.json> <набор> <куда.ppm> [с, до (с)] [светодиодов]
'use strict';
const fs = require('fs'), Score = require('../score.js'), Fx = require('../fx.js'), Presets = require('../presets.js'), Stream = require('../stream.js');
function strip(score, preset, t0, t1, W, n, row) {
  const sc = Score.open(score), S = Fx.createScene({ score: sc, preset, n }), out = new Float32Array(n * 3), H = n * row, img = Buffer.alloc(W * H * 3);
  for (let x = 0; x < W; x++) { S.render(t0 + (t1 - t0) * x / W, out); for (let i = 0; i < n; i++) for (let y = 0; y < row; y++) { const p = ((H - 1 - (i * row + y)) * W + x) * 3; for (let c = 0; c < 3; c++) img[p + c] = Stream.toSrgb(out[i * 3 + c]); } }
  return { img, W, H };
}
module.exports = { strip };
if (require.main === module) {
  const [, , f, id, to, a, b, leds] = process.argv, s = JSON.parse(fs.readFileSync(f, 'utf8')), n = +leds || 60, r = strip(s, /^auto/.test(id) ? require('../director.js').direct(s, { seed: +id.slice(4) || 0 }) : Presets.get(id) || JSON.parse(fs.readFileSync(id, 'utf8')), (+a || 0) * 1000, (+b || s.len / 1000) * 1000, 1500, n, Math.max(2, Math.round(180 / n)));
  fs.writeFileSync(to, Buffer.concat([Buffer.from('P6\n' + r.W + ' ' + r.H + '\n255\n'), r.img]));
}
