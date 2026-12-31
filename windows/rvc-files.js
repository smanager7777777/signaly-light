/*
 * rvc-files.js — файлы голоса RVC (Applio и RVC-WebUI), без Python: модель .pth и черты .index. Файл читается как данные: программа из него не запускается.
 * pth(путь) → {weight: {имя: {type: 'f32'|'f16'|…, dims, data: Float32Array}}, config, version, sr, f0, embedder, vocoder, name, epoch}
 *   .pth — zip без сжатия: data.pkl (описание, язык pickle) и data/<номер> — числа. Понимаются только словари, списки, числа, строки и тензоры;
 *   любая другая «команда» внутри — отказ (в чужом .pth может лежать программа).
 * index(путь) → {d, n, lists, centers: Float32Array, start: Int32Array, vec: Float32Array} — FAISS «IVF,Flat»; find(ix, v, k) — k ближайших черт к вектору v.
 */
'use strict';
const fs = require('fs'), path = require('path');
const bad = (t) => Object.assign(new Error(t), { say: true });

// ---------- zip (torch.save кладёт файлы без сжатия) ----------
function unzip(b) {
  let e = b.length - 22; for (const lim = Math.max(0, b.length - 66000); e >= lim && b.readUInt32LE(e) !== 0x06054b50; e--); if (e < 0 || b.readUInt32LE(e) !== 0x06054b50) return null;
  let n = b.readUInt16LE(e + 10), at = b.readUInt32LE(e + 16); if (n === 0xffff || at === 0xffffffff) { const l = e - 20; if (l < 0 || b.readUInt32LE(l) !== 0x07064b50) return null; const z = Number(b.readBigUInt64LE(l + 8)); n = Number(b.readBigUInt64LE(z + 32)); at = Number(b.readBigUInt64LE(z + 48)); }
  const out = new Map();
  for (let i = 0; i < n; i++) {
    if (b.readUInt32LE(at) !== 0x02014b50) return null; const how = b.readUInt16LE(at + 10), nl = b.readUInt16LE(at + 28), xl = b.readUInt16LE(at + 30), cl = b.readUInt16LE(at + 32), name = b.toString('utf8', at + 46, at + 46 + nl); let size = b.readUInt32LE(at + 24), off = b.readUInt32LE(at + 42);
    for (let p = at + 46 + nl, z = p + xl; p < z;) { const id = b.readUInt16LE(p), l = b.readUInt16LE(p + 2); if (id === 1) { let q = p + 4; if (size === 0xffffffff) { size = Number(b.readBigUInt64LE(q)); q += 8; } if (b.readUInt32LE(at + 20) === 0xffffffff) q += 8; if (off === 0xffffffff) off = Number(b.readBigUInt64LE(q)); } p += 4 + l; }
    if (how !== 0) throw bad('файл .pth сжат необычно — сохраните модель заново в Applio'); const s = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28); out.set(name, b.subarray(s, s + size)); at += 46 + nl + xl + cl;
  }
  return out;
}

// ---------- pickle: только то, из чего torch складывает словарь тензоров ----------
const TYPES = { FloatStorage: ['f32', 4], HalfStorage: ['f16', 2], BFloat16Storage: ['bf16', 2], DoubleStorage: ['f64', 8], LongStorage: ['i64', 8], IntStorage: ['i32', 4], ShortStorage: ['i16', 2], CharStorage: ['i8', 1], ByteStorage: ['u8', 1], BoolStorage: ['u8', 1] };
function unpickle(b, blob) {
  let p = 0; const st = [], marks = [], memo = new Map(), line = () => { const z = b.indexOf(10, p), s = b.toString('utf8', p, z); p = z + 1; return s; }, cut = () => st.splice(marks.pop()), take = (n) => { const s = b.subarray(p, p + n); p += n; return s; };
  const glob = (m, n) => {
    const k = m + '.' + n; if (m === 'torch' && TYPES[n]) return { t: 'type', v: TYPES[n] }; if (k === 'collections.OrderedDict') return { t: 'dict' }; if (/^torch\._utils\._rebuild_(tensor_v2|parameter|tensor)$/.test(k)) return { t: n.replace('_rebuild_', '') };
    if (k === 'torch.serialization._get_layout' || k === 'torch.Size') return { t: 'pass' }; throw bad('в файле .pth не только модель (' + k.slice(0, 60) + ') — такой файл не открываю');
  };
  const call = (f, a) => {
    if (f.t === 'dict') return new Map(a[0] || []); if (f.t === 'parameter') return a[0]; if (f.t === 'pass') return a[0];
    if (f.t === 'tensor_v2' || f.t === 'tensor') { const [s, off, dims, step] = a; if (!s || !s.type) throw bad('тензор без данных'); return { tensor: true, s, off, dims, step }; } throw bad('непонятная запись в файле .pth');
  };
  for (;;) {
    const c = b[p++];
    switch (c) {
      case 0x80: p++; break; case 0x95: p += 8; break; // версия, рамка
      case 0x2e: return st.pop(); // .
      case 0x28: marks.push(st.length); break; // (
      case 0x7d: st.push(new Map()); break; case 0x5d: st.push([]); break; case 0x29: st.push([]); break; case 0x4e: st.push(null); break; case 0x88: st.push(true); break; case 0x89: st.push(false); break;
      case 0x58: { const n = b.readUInt32LE(p); p += 4; st.push(take(n).toString('utf8')); break; } case 0x8c: { const n = b[p++]; st.push(take(n).toString('utf8')); break; } case 0x55: { const n = b[p++]; st.push(take(n).toString('latin1')); break; } case 0x54: { const n = b.readInt32LE(p); p += 4; st.push(take(n).toString('latin1')); break; }
      case 0x42: { const n = b.readUInt32LE(p); p += 4; st.push(take(n)); break; } case 0x43: { const n = b[p++]; st.push(take(n)); break; }
      case 0x4b: st.push(b[p++]); break; case 0x4d: st.push(b.readUInt16LE(p)); p += 2; break; case 0x4a: st.push(b.readInt32LE(p)); p += 4; break; case 0x47: st.push(b.readDoubleBE(p)); p += 8; break;
      case 0x8a: { const n = b[p++], q = take(n); let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(q[i]); if (n && q[n - 1] & 128) v -= 1n << BigInt(8 * n); st.push(Number(v)); break; }
      case 0x49: { const s = line(); st.push(s === '01' ? true : s === '00' ? false : +s); break; } case 0x4c: st.push(+line().replace('L', '')); break; case 0x46: st.push(+line()); break;
      case 0x71: memo.set(b[p++], st[st.length - 1]); break; case 0x72: memo.set(b.readUInt32LE(p), st[st.length - 1]); p += 4; break; case 0x94: memo.set(memo.size, st[st.length - 1]); break; case 0x70: memo.set(+line(), st[st.length - 1]); break;
      case 0x68: st.push(memo.get(b[p++])); break; case 0x6a: st.push(memo.get(b.readUInt32LE(p))); p += 4; break; case 0x67: st.push(memo.get(+line())); break;
      case 0x63: { const m = line(), n = line(); st.push(glob(m, n)); break; } case 0x93: { const n = st.pop(), m = st.pop(); st.push(glob(m, n)); break; }
      case 0x74: st.push(cut()); break; case 0x85: st.push([st.pop()]); break; case 0x86: st.push(st.splice(-2)); break; case 0x87: st.push(st.splice(-3)); break; case 0x6c: st.push(cut()); break; case 0x64: { const l = cut(), m = new Map(); for (let i = 0; i < l.length; i += 2) m.set(l[i], l[i + 1]); st.push(m); break; }
      case 0x73: { const v = st.pop(), k = st.pop(); st[st.length - 1].set(k, v); break; } case 0x75: { const l = cut(), m = st[st.length - 1]; for (let i = 0; i < l.length; i += 2) m.set(l[i], l[i + 1]); break; }
      case 0x61: { const v = st.pop(); st[st.length - 1].push(v); break; } case 0x65: { const l = cut(); st[st.length - 1].push(...l); break; }
      case 0x51: { const [w, t, key] = st.pop(); if (w !== 'storage' || !t || t.t !== 'type') throw bad('непонятные данные в файле .pth'); st.push({ type: t.v[0], size: t.v[1], data: blob(key) }); break; } // Q — числа тензора
      case 0x52: { const a = st.pop(), f = st.pop(); st.push(call(f, a)); break; } case 0x62: st.pop(); break; // R — собрать; b — свойства словаря (_metadata), не нужны
      case 0x30: st.pop(); break; case 0x32: st.push(st[st.length - 1]); break; default: throw bad('файл .pth не читается (код ' + c + ')');
    }
  }
}
const HALF = (() => { const f = new Float32Array(65536), u = new Uint32Array(f.buffer); for (let h = 0; h < 65536; h++) { const s = (h & 0x8000) << 16; let e = (h >> 10) & 31, m = h & 1023; if (e === 31) u[h] = s | 0x7f800000 | (m << 13); else if (e) u[h] = s | ((e + 112) << 23) | (m << 13); else if (!m) u[h] = s; else { e = 113; while (!(m & 1024)) { m <<= 1; e--; } u[h] = s | (e << 23) | ((m & 1023) << 13); } } return f; })();
function floats(t) { // тензор → подряд, как в памяти torch (строки за строками)
  const n = t.dims.reduce((a, b) => a * b, 1), out = new Float32Array(n), { type, data, size } = t.s, dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const get = { f32: (i) => dv.getFloat32(i, true), f16: (i) => HALF[dv.getUint16(i, true)], bf16: (i) => { const q = new DataView(new ArrayBuffer(4)); q.setUint16(0, dv.getUint16(i, true)); return q.getFloat32(0); }, f64: (i) => dv.getFloat64(i, true), i64: (i) => Number(dv.getBigInt64(i, true)), i32: (i) => dv.getInt32(i, true), i16: (i) => dv.getInt16(i, true), i8: (i) => dv.getInt8(i), u8: (i) => dv.getUint8(i) }[type];
  let row = 1, flat = true; for (let k = t.dims.length - 1; k >= 0; k--) { if (t.dims[k] !== 1 && t.step[k] !== row) flat = false; row *= t.dims[k]; } if ((t.off + (flat ? n : 0)) * size > data.byteLength) throw bad('файл .pth обрезан — скачайте или скопируйте его ещё раз');
  if (flat) { for (let i = 0; i < n; i++) out[i] = get((t.off + i) * size); return out; }
  const ix = t.dims.map(() => 0); for (let i = 0; i < n; i++) { let o = t.off; for (let k = 0; k < ix.length; k++) o += ix[k] * t.step[k]; out[i] = get(o * size); for (let k = ix.length - 1; k >= 0; k--) { if (++ix[k] < t.dims[k]) break; ix[k] = 0; } } return out;
}
const plain = (x) => (x instanceof Map ? Object.fromEntries([...x].map(([k, v]) => [k, plain(v)])) : Array.isArray(x) ? x.map(plain) : x && x.tensor ? undefined : x);
function pth(file) {
  const b = fs.readFileSync(file), z = b.length > 100 && b.readUInt16LE(0) === 0x4b50 ? unzip(b) : null; if (!z) throw bad('это не модель RVC: «' + path.basename(file) + '» — нужен файл .pth, который Applio кладёт в папку logs или weights');
  const pkl = [...z.keys()].find((n) => /(^|\/)data\.pkl$/.test(n)); if (!pkl) throw bad('в файле .pth нет модели'); const dir = pkl.slice(0, -8), root = unpickle(z.get(pkl), (k) => { const d = z.get(dir + 'data/' + k); if (!d) throw bad('файл .pth неполный'); return d; });
  const w = root instanceof Map && (root.get('weight') || root.get('model')); if (!(w instanceof Map)) throw bad('в файле .pth нет голоса. Нужен маленький файл голоса (50–60 МБ), а не G_….pth или D_….pth из обучения');
  if (!root.get('config')) throw bad('это файл обучения, а не готовый голос. Нужен файл голоса из Applio (около 55 МБ), он лежит в logs/<имя> или weights'); const weight = {}; w.forEach((t, k) => { if (t && t.tensor && !/^enc_q\./.test(k)) weight[k] = { dims: t.dims, get data() { return floats(t); } }; });
  const g = (k) => plain(root.get(k)); let sr = g('sr'); sr = typeof sr === 'string' ? Math.round(parseFloat(sr) * 1000) : sr;
  return { weight, config: g('config'), version: String(g('version') || 'v1'), sr: sr || (g('config') || [])[17], f0: g('f0') !== 0, embedder: String(g('embedder_model') || 'contentvec'), vocoder: String(g('vocoder') || 'HiFi-GAN'), name: String(g('model_name') || path.basename(file, path.extname(file))), epoch: g('epoch') || 0, size: b.length };
}

// ---------- черты голоса: FAISS IndexIVFFlat (файл added_….index) ----------
function index(file) {
  const b = fs.readFileSync(file); let p = 0; const cc = () => { const s = b.toString('latin1', p, p + 4); p += 4; return s; }, i32 = () => { p += 4; return b.readInt32LE(p - 4); }, i64 = () => { p += 8; return Number(b.readBigInt64LE(p - 8)); };
  const f32 = (n) => { if (n < 0 || p + n * 4 > b.length) throw bad('файл .index обрезан — скопируйте его ещё раз'); const v = new Float32Array(n); Buffer.from(v.buffer).set(b.subarray(p, p + n * 4)); p += n * 4; return v; };
  const head = () => { const d = i32(), n = i64(); p += 17; const m = i32(); if (m > 1) p += 4; return { d, n, m }; }, wrong = () => bad('это не файл черт RVC — нужен «added_….index» (или «<имя>.index») от этого же голоса');
  const kind = b.length > 60 ? cc() : ''; if (kind === 'IxF2' || kind === 'IxFl') { const h = head(), n = i64(), v = f32(n); return { d: h.d, n: h.n, lists: 1, centers: new Float32Array(h.d), start: Int32Array.of(0, h.n), vec: v }; }
  if (kind !== 'IwFl') throw wrong(); const h = head(), lists = i64(); i64(); if (!(h.d > 0 && h.d < 5000 && lists > 0 && lists < 1e7)) throw wrong(); if (!/^IxF[2lI]$/.test(cc())) throw wrong(); const q = head(), centers = f32(i64()); if (q.d !== h.d || centers.length !== lists * h.d) throw wrong();
  const map = b[p++], nm = i64(); p += nm * 8; if (map === 2) { const k = i64(); p += k * 16; } if (cc() !== 'ilar') throw wrong(); const nl = i64(), code = i64(), how = cc(), ns = i64(); if (nl !== lists || code !== h.d * 4) throw wrong();
  const size = new Int32Array(lists); if (how === 'full') for (let i = 0; i < ns; i++) size[i] = i64(); else for (let i = 0; i < ns; i += 2) { const k = i64(); size[k] = i64(); }
  const start = new Int32Array(lists + 1); for (let i = 0; i < lists; i++) start[i + 1] = start[i] + size[i]; const n = start[lists], vec = new Float32Array(n * h.d); for (let i = 0; i < lists; i++) if (size[i]) { vec.set(f32(size[i] * h.d), start[i] * h.d); p += size[i] * 8; } return { d: h.d, n, lists, centers, start, vec };
}
// расстояние²; стало не меньше lim — дальше не считать: этот вектор уже не ближе найденных (итог тот же, а счёта в несколько раз меньше)
const dist = (a, ao, v, vo, d, lim) => { let s = 0, i = 0; while (i < d) { const z = Math.min(d, i + 48); for (; i < z; i++) { const x = a[ao + i] - v[vo + i]; s += x * x; } if (s >= lim) return Infinity; } return s; };
// ближайшая группа, в ней — k ближайших (nprobe = 1, как в RVC): [[номер, расстояние²], …]; near — группа прошлого кадра: скорее всего, та же, с неё и начать
function find(ix, v, vo, k, near) {
  let c = near && near.c >= 0 ? near.c : -1, best = c < 0 ? Infinity : dist(ix.centers, c * ix.d, v, vo, ix.d, Infinity); for (let i = 0; i < ix.lists; i++) { if (i === c || ix.start[i + 1] === ix.start[i]) continue; const s = dist(ix.centers, i * ix.d, v, vo, ix.d, best); if (s < best) { best = s; c = i; } } if (near) near.c = c; if (c < 0) return [];
  const top = []; for (let i = ix.start[c]; i < ix.start[c + 1]; i++) { const s = dist(ix.vec, i * ix.d, v, vo, ix.d, top.length < k ? Infinity : top[top.length - 1][1]); if (top.length < k || s < top[top.length - 1][1]) { let j = top.length; while (j && top[j - 1][1] > s) j--; top.splice(j, 0, [i, s]); if (top.length > k) top.pop(); } } return top;
}
module.exports = { pth, index, find, unzip, unpickle };
