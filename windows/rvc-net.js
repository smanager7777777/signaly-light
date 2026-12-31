/*
 * rvc-net.js — голос RVC (.pth) → сеть ONNX для onnxruntime: программа не везёт с собой ни Python, ни PyTorch.
 * Строение сети — RVC v1 и v2 (VITS: текстовый кодер → поток → HiFi-GAN с высотой тона), размеры — из самого файла: любая частота (32, 40, 48 кГц).
 * build(p) → {front, voice: Buffer (ONNX), up: отсчётов звука на кадр, reach: сколько кадров по сторонам слышит voice, dim: черт на кадр, inter, f0, sr}; p — из rvc-files.js.
 * Сетей две. front (кодер и поток, считается быстро) — сразу вся фраза: phone [1, T, dim] — черты речи (100 кадров в секунду), pitch [1, T] — высота ступенями 1…255, noise [1, inter, T] — случайность,
 *   остальные входы — размеры: shapes(T, головы); выход z [1, inter, T]. voice (сам звук, почти всё время счёта) — z и har [1, 1, T·up] — основной тон (синус); выход wav [1, 1, T·up]. Партия — одна фраза, маска не нужна; голос в файле один — его вектор вписан в сеть.
 * voice — одни свёртки: кадр звука зависит только от reach соседей с каждой стороны. Поэтому фразу можно считать кусками с таким запасом по краям и получить тот же звук, что и целиком (Свет-20).
 */
'use strict';
const bad = (t) => Object.assign(new Error(t), { say: true }), prod = (l) => l.reduce((a, b) => a * b, 1), WIN = 10;
// ---------- запись protobuf ----------
const vint = (x) => { const o = []; if (x < 0) { let v = BigInt.asUintN(64, BigInt(x)); while (v > 127n) { o.push(Number(v & 127n) | 128); v >>= 7n; } o.push(Number(v)); return Buffer.from(o); } while (x > 127) { o.push((x % 128) | 128); x = Math.floor(x / 128); } o.push(x); return Buffer.from(o); };
const num = (n, v) => Buffer.concat([vint(n * 8), vint(v)]), len = (n, v) => [vint(n * 8 + 2), vint(v.length), v], str = (n, s) => Buffer.concat(len(n, Buffer.from(s, 'utf8'))), msg = (n, ...l) => Buffer.concat(len(n, Buffer.concat(l)));
const flt = (n, v) => { const b = Buffer.alloc(5); b[0] = n * 8 + 5; b.writeFloatLE(v, 1); return b; };
function attr(k, v) { const a = [str(1, k)]; if (Array.isArray(v)) a.push(...v.map((x) => num(8, x)), num(20, 7)); else if (typeof v === 'object') a.push(flt(2, v.f), num(20, 1)); else a.push(num(3, v), num(20, 2)); return msg(5, ...a); }
const F = (f) => ({ f }); // дробное свойство
const io = (n, name, type, dims) => msg(n, str(1, name), msg(2, msg(1, num(1, type), msg(2, ...dims.map((d) => msg(1, typeof d === 'number' ? num(1, d) : str(2, d)))))));

function build(p) {
  const W = p.weight, c = p.config; if (!Array.isArray(c) || c.length < 18) throw bad('в файле .pth нет описания сети');
  if (!/^HiFi-?GAN$/i.test(p.vocoder)) throw bad('голос обучен с вокодером «' + p.vocoder + '» — программа понимает обычный HiFi-GAN (в Applio: Vocoder → HiFi-GAN)');
  const [, , inter, hid, , heads, layers, kern, , res, rk, rd, ur, uch, uk] = c, gin = c[16], f0 = p.f0, up = prod(ur), dimK = hid / heads; if (String(res) !== '1') throw bad('такое строение голоса (resblock ' + res + ') программа не понимает');
  let parts = [], inits = [], n = 0;
  const get = (k) => { const t = W[k]; if (!t) throw bad('в файле .pth не хватает «' + k + '» — голос неполный'); return { dims: t.dims, data: t.data }; };
  // weight_norm: вес = g · v / |v|, норма — по всему, кроме первой оси
  const weight = (k) => { let g = W[k + '.weight_g'], v = W[k + '.weight_v']; if (!g) { g = W[k + '.parametrizations.weight.original0']; v = W[k + '.parametrizations.weight.original1']; } if (!g) return get(k + '.weight'); const gd = g.data, vd = v.data, m = v.dims[0], q = vd.length / m, out = new Float32Array(vd.length); for (let i = 0; i < m; i++) { let s = 0; for (let j = 0; j < q; j++) s += vd[i * q + j] ** 2; const r = gd[i] / Math.sqrt(s || 1e-12); for (let j = 0; j < q; j++) out[i * q + j] = vd[i * q + j] * r; } return { dims: v.dims, data: out }; };
  const init = (name, dims, data) => { inits.push(...len(5, Buffer.concat([...dims.map((d) => num(1, d)), num(2, data instanceof Float32Array ? 1 : 7), str(8, name), ...len(9, Buffer.from(data.buffer, data.byteOffset, data.byteLength))]))); return name; };
  const cf = (dims, data) => init('c' + n++, dims, data), one = (v) => cf([], Float32Array.of(v)), ci = (l) => init('i' + n++, [l.length], BigInt64Array.from(l.map(BigInt)));
  const op = (type, ins, at) => { const o = 't' + n++; parts.push(...len(1, Buffer.concat([...ins.map((x) => str(1, x)), str(2, o), str(3, o + '_'), str(4, type), ...Object.entries(at || {}).map(([k, v]) => attr(k, v))]))); return o; };
  const conv = (x, k, at, type) => { const w = weight(k), ins = [x, cf(w.dims, w.data)]; if (W[k + '.bias']) { const b = get(k + '.bias'); ins.push(cf(b.dims, b.data)); } return op(type || 'Conv', ins, at); };
  const lrelu = (x, a) => op('LeakyRelu', [x], { alpha: F(a) }), T3 = (x) => op('Transpose', [x], { perm: [0, 2, 1] }), add = (a, b) => op('Add', [a, b]), mul = (a, b) => op('Mul', [a, b]);
  // вектор голоса: свёртки 1×1 над ним считаются здесь же и становятся числами
  const spk = get('emb_g.weight').data.subarray(0, gin), cond = (k) => { const w = weight(k), b = W[k + '.bias'] ? get(k + '.bias').data : null, m = w.dims[0], out = new Float32Array(m); for (let i = 0; i < m; i++) { let s = b ? b[i] : 0; for (let j = 0; j < gin; j++) s += w.data[i * gin + j] * spk[j]; out[i] = s; } return out; };

  // ---------- кодер ----------
  const eph = get('enc_p.emb_phone.weight'), dim = eph.dims[1], tr = (d, r, q) => { const o = new Float32Array(d.length); for (let i = 0; i < r; i++) for (let j = 0; j < q; j++) o[j * r + i] = d[i * q + j]; return o; };
  let x = add(op('MatMul', ['phone', cf([dim, hid], tr(eph.data, hid, dim))]), cf([hid], get('enc_p.emb_phone.bias').data)); if (f0) { const e = get('enc_p.emb_pitch.weight'); x = add(x, op('Gather', [cf(e.dims, e.data), 'pitch'], { axis: 0 })); }
  x = T3(lrelu(mul(x, one(Math.sqrt(hid))), 0.1));
  const split = ci([1, heads, dimK, -1]), join = ci([1, hid, -1]), last1 = ci([0, 0, 0, 0, 0, 0, 0, 1]), ax23 = ci([2, 3]), ax3 = ci([3]), from1 = ci([1]), far = ci([Number.MAX_SAFE_INTEGER]), swap = { perm: [0, 1, 3, 2] }, root = one(1 / Math.sqrt(dimK));
  const attn = (h, k) => {
    const E = 'enc_p.encoder.attn_layers.' + k + '.', part = (s) => op('Reshape', [conv(h, E + s), split]), q = mul(op('Transpose', [part('conv_q')], swap), root), v = op('Transpose', [part('conv_v')], swap), ek = get(E + 'emb_rel_k'), ev = get(E + 'emb_rel_v'), w = 2 * WIN + 1; if (ek.dims[1] !== w) throw bad('непонятное окно внимания в файле .pth');
    // близкие кадры знают расстояние друг до друга (−10…+10): то же, что в VITS, — сдвигами вместо цикла
    const rk2 = op('Pad', [cf([1, 1, dimK, w], tr(ek.data, w, dimK)), 'pe']); let r = op('Reshape', [op('Pad', [op('MatMul', [q, rk2]), last1]), 'r1']); r = op('Slice', [op('Reshape', [op('Pad', [r, 'p1']), 'r2']), 's1', 'e1', ax23]);
    const a = op('Softmax', [add(op('MatMul', [q, part('conv_k')]), r)], { axis: -1 }); let y = op('MatMul', [a, v]), z = op('Reshape', [op('Pad', [op('Reshape', [op('Pad', [a, 'p2']), 'r3']), 'p3']), 'r4']); z = op('Slice', [z, from1, far, ax3]); y = add(y, op('MatMul', [z, op('Pad', [cf([1, 1, w, dimK], ev.data), 'pv'])]));
    return conv(op('Reshape', [op('Transpose', [y], swap), join]), E + 'conv_o');
  };
  const norm = (h, k) => T3(op('LayerNormalization', [T3(h), cf([hid], get(k + '.gamma').data), cf([hid], get(k + '.beta').data)], { axis: -1, epsilon: F(1e-5) })), side = { pads: [(kern - 1) >> 1, kern >> 1] };
  for (let i = 0; i < layers; i++) { const E = 'enc_p.encoder.'; x = norm(add(x, attn(x, i)), E + 'norm_layers_1.' + i); x = norm(add(x, conv(op('Relu', [conv(x, E + 'ffn_layers.' + i + '.conv_1', side)]), E + 'ffn_layers.' + i + '.conv_2', side)), E + 'norm_layers_2.' + i); }
  const cut = (h, a, b) => op('Slice', [h, ci([a]), ci([b]), from1]), st = conv(x, 'enc_p.proj'); x = add(cut(st, 0, inter), mul(op('Exp', [cut(st, inter, 2 * inter)]), 'noise'));

  // ---------- поток, задом наперёд ----------
  const flip = ci(Array.from({ length: inter }, (_, i) => inter - 1 - i)), half = inter / 2;
  for (let f = 6; f >= 0; f -= 2) {
    const E = 'flow.flows.' + f + '.', g = cond(E + 'enc.cond_layer'), L = g.length / (2 * hid); x = op('Gather', [x, flip], { axis: 1 }); const x0 = cut(x, 0, half), x1 = cut(x, half, inter); let h = conv(x0, E + 'pre'), sum = null;
    for (let i = 0; i < L; i++) { const w = weight(E + 'enc.in_layers.' + i), pad = (w.dims[2] - 1) >> 1, a = add(conv(h, E + 'enc.in_layers.' + i, { pads: [pad, pad] }), cf([1, 2 * hid, 1], g.slice(i * 2 * hid, (i + 1) * 2 * hid))), y = conv(mul(op('Tanh', [cut(a, 0, hid)]), op('Sigmoid', [cut(a, hid, 2 * hid)])), E + 'enc.res_skip_layers.' + i); if (i < L - 1) { h = add(h, cut(y, 0, hid)); const s = cut(y, hid, 2 * hid); sum = sum ? add(sum, s) : s; } else sum = sum ? add(sum, y) : y; }
    x = op('Concat', [x0, op('Sub', [x1, conv(sum, E + 'post')])], { axis: 1 });
  }

  const I = 7, model = (out, dims, ins) => { const graph = Buffer.concat([...parts, ...len(1, Buffer.concat([str(1, x), str(2, out), str(3, 'end'), str(4, 'Identity')])), str(2, 'rvc'), ...inits, ...ins, io(12, out, 1, dims)]); parts = []; inits = []; return Buffer.concat([num(1, 8), str(2, 'svet'), ...len(7, graph), msg(8, str(1, ''), num(2, 17))]); };
  const front = model('z', [1, inter, 'T'], [io(11, 'phone', 1, [1, 'T', dim]), ...(f0 ? [io(11, 'pitch', I, [1, 'T'])] : []), io(11, 'noise', 1, [1, inter, 'T']), ...Object.entries(shapes(100, heads)).map(([k, v]) => io(11, k, I, [v.length]))]);

  // ---------- звук ----------
  x = 'z'; let reach = 3, rate = 1; // кадров с каждой стороны
  x = add(conv(x, 'dec.conv_pre', { pads: [3, 3] }), cf([1, uch, 1], cond('dec.cond'))); let har = null; if (f0) { const l = get('dec.m_source.l_linear.weight').data, b = get('dec.m_source.l_linear.bias').data; har = op('Tanh', [add(mul('har', one(l[0])), one(b[0]))]); }
  ur.forEach((u, i) => {
    const k = uk[i], pad = (k - u) >> 1; reach += Math.ceil(k / u) / rate; rate *= u; reach += Math.max(...rk.map((ks, j) => rd[j].reduce((q, d) => q + (((ks - 1) * d) >> 1) + ((ks - 1) >> 1), 0))) / rate; x = conv(lrelu(x, 0.1), 'dec.ups.' + i, { strides: [u], pads: [pad, pad] }, 'ConvTranspose'); if (f0) { const s = prod(ur.slice(i + 1)); x = add(x, conv(har, 'dec.noise_convs.' + i, i + 1 < ur.length ? { strides: [s], pads: [s >> 1, s >> 1] } : {})); }
    let sum = null; rk.forEach((ks, j) => { let y = x; rd[j].forEach((d, m) => { const E = 'dec.resblocks.' + (i * rk.length + j) + '.', a = ((ks - 1) * d) >> 1, b = (ks - 1) >> 1; y = add(conv(lrelu(conv(lrelu(y, 0.1), E + 'convs1.' + m, { dilations: [d], pads: [a, a] }), 0.1), E + 'convs2.' + m, { pads: [b, b] }), y); }); sum = sum ? add(sum, y) : y; }); x = mul(sum, one(1 / rk.length));
  });
  x = op('Tanh', [conv(lrelu(x, 0.01), 'dec.conv_post', { pads: [3, 3] })]); const voice = model('wav', [1, 1, 'M'], [io(11, 'z', 1, [1, inter, 'T']), ...(f0 ? [io(11, 'har', 1, [1, 1, 'N'])] : [])]);
  return { front, voice, up, reach: Math.ceil(reach) + 1, dim, inter, heads, f0, sr: p.sr };
}
// размеры для сдвигов внимания при T кадрах (T > 10)
function shapes(T, heads) { return { pe: [0, 0, 0, T - 1 - WIN, 0, 0, 0, T - 1 - WIN], pv: [0, 0, T - 1 - WIN, 0, 0, 0, T - 1 - WIN, 0], r1: [1, heads, 2 * T * T], p1: [0, 0, 0, 0, 0, T - 1], r2: [1, heads, T + 1, 2 * T - 1], s1: [0, T - 1], e1: [T, 2 * T - 1], p2: [0, 0, 0, 0, 0, 0, 0, T - 1], r3: [1, heads, T * (2 * T - 1)], p3: [0, 0, T, 0, 0, 0], r4: [1, heads, T, 2 * T] }; }
module.exports = { build, shapes };
