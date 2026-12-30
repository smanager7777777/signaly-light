/*
 * onnx-fix.js — правка файла модели в памяти перед счётом на видеокарте (Свет-14). Файл на диске не меняется, процессор считает по исходному.
 * Что правится: InstanceNormalization по целому слою (17–19 миллионов чисел подряд). Видеокарта складывает их одной точностью float32:
 * после 2^24 слагаемых маленькие прибавки теряются, а некоторые драйверы такой размер считают и вовсе неверно.
 * Вместо неё — то же самое по определению: среднее и разброс по одной оси за раз, (x − среднее) / √(разброс + eps). Ответ тот же, точнее.
 * fix(Buffer) → {data: Buffer, norms: сколько заменено}; не нашлось чего править — исходный Buffer.
 */
'use strict';
// ---------- protobuf: поля сообщения как есть, без разбора содержимого ----------
function* fields(b) { // → {n: номер поля, w: вид, v: число или кусок, all: поле целиком}
  let p = 0; const num = () => { let r = 0, m = 1; for (;;) { const x = b[p++]; r += (x & 127) * m; if (x < 128) return r; m *= 128; } };
  while (p < b.length) { const s = p, t = num(), n = Math.floor(t / 8), w = t & 7; let v; if (w === 0) v = num(); else if (w === 1) { v = b.subarray(p, p + 8); p += 8; } else if (w === 5) { v = b.subarray(p, p + 4); p += 4; } else if (w === 2) { const l = num(); v = b.subarray(p, p + l); p += l; } else throw new Error('модель не читается'); if (p > b.length) throw new Error('модель не читается'); yield { n, w, v, all: b.subarray(s, p) }; }
}
const vint = (x) => { const o = []; while (x > 127) { o.push((x % 128) | 128); x = Math.floor(x / 128); } o.push(x); return Buffer.from(o); };
const put = (n, v) => (typeof v === 'number' ? Buffer.concat([vint(n * 8), vint(v)]) : Buffer.concat([vint(n * 8 + 2), vint(v.length), v]));
const str = (n, s) => put(n, Buffer.from(s, 'utf8')), text = (v) => v.toString('utf8');
const attr = (name, i, ints) => put(5, Buffer.concat([str(1, name), ...(ints ? ints.map((x) => put(8, x)) : [put(3, i)]), put(20, ints ? 7 : 2)])); // AttributeProto: INTS = 7, INT = 2
const node = (op, ins, out, ...at) => put(1, Buffer.concat([...ins.map((x) => str(1, x)), str(2, out), str(3, out + '_n'), str(4, op), ...at]));
const f32 = (name, v) => { const r = Buffer.alloc(4); r.writeFloatLE(v); return put(5, Buffer.concat([put(2, 1), str(8, name), put(9, r)])); }; // число без осей
function readNode(v) { const q = { ins: [], outs: [], op: '', at: {} }; for (const f of fields(v)) { if (f.n === 1) q.ins.push(text(f.v)); else if (f.n === 2) q.outs.push(text(f.v)); else if (f.n === 4) q.op = text(f.v); else if (f.n === 5) { let k = '', x = null; for (const a of fields(f.v)) { if (a.n === 1) k = text(a.v); else if (a.n === 2 && a.w === 5) x = a.v.readFloatLE(0); else if (a.n === 5) x = a.v; } q.at[k] = x; } } return q; }
function readTensor(v) { const t = { name: '', dims: [], type: 0, raw: null, fl: null }; for (const f of fields(v)) { if (f.n === 1) { if (f.w === 0) t.dims.push(f.v); } else if (f.n === 2) t.type = f.v; else if (f.n === 8) t.name = text(f.v); else if (f.n === 9) t.raw = f.v; else if (f.n === 4) t.fl = f.v; } return t; }
const one = (t) => { if (!t || t.type !== 1) return null; const b = t.raw || t.fl; return b && b.length === 4 ? b.readFloatLE(0) : null; };

function fix(file) {
  const top = [...fields(file)], gi = top.findIndex((f) => f.n === 7 && f.w === 2); if (gi < 0) return { data: file, norms: 0 };
  const g = [...fields(top[gi].v)], val = {}, made = {}, len = {}, next = {}; // числа-константы, кто что сделал, длина списков, кто берёт первым входом
  for (const f of g) { if (f.n === 5) { if (f.v.length < 400) { const t = readTensor(f.v); val[t.name] = one(t); len[t.name] = t.dims.length === 1 ? t.dims[0] : 0; } } else if (f.n === 1) { const q = f.q = readNode(f.v); q.outs.forEach((o) => { made[o] = q; }); if (q.ins[0]) next[q.ins[0]] = q; if (q.op === 'Constant' && q.at.value) val[q.outs[0]] = one(readTensor(q.at.value)); } }
  let norms = 0; const out = [], add = [];
  for (const f of g) {
    if (f.n === 13) continue; // прежние формы промежуточных слоёв: движок посчитает их сам
    const q = f.q, from = q && q.op === 'InstanceNormalization' && made[q.ins[0]];
    const back = from && next[q.outs[0]], rank = back && back.op === 'Reshape' ? len[back.ins[1]] : 0; // сразу после нормы — Reshape обратно: его длина — сколько осей у слоя
    if (!from || from.op !== 'Reshape' || !(rank > 2) || val[q.ins[1]] !== 1 || val[q.ins[2]] !== 0) { out.push(f.all); continue; } // только норма целого слоя: масштаб 1, сдвиг 0 (свои у сети — следом)
    const x = from.ins[0], o = q.outs[0], k = (s) => o + '_' + s, eps = k('eps'); norms++; add.push(f32(eps, q.at.epsilon || 1e-5));
    const axes = []; for (let a = rank - 1; a > 0; a--) axes.push(a); // первая ось — партия: у каждой записи своё среднее
    const mean = (a, b) => axes.map((ax, i) => node('ReduceMean', [i ? k(b + i) : a], i === axes.length - 1 ? k(b) : k(b + (i + 1)), attr('axes', 0, [ax]), attr('keepdims', 1)));
    // счёт — в форме слоя до первого Reshape: Reshape обратно, что стоит следом, её не меняет
    out.push(...mean(x, 'm'), node('Sub', [x, k('m')], k('d')), node('Mul', [k('d'), k('d')], k('q')), ...mean(k('q'), 'v'), node('Add', [k('v'), eps], k('w')), node('Sqrt', [k('w')], k('s')), node('Div', [k('d'), k('s')], o));
  }
  if (!norms) return { data: file, norms };
  const graph = Buffer.concat([...out, ...add]); return { data: Buffer.concat(top.map((f, i) => (i === gi ? put(7, graph) : f.all))), norms };
}
module.exports = { fix };
