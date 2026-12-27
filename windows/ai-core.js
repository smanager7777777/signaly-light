/*
 * ai-core.js — нейросетевой разбор трека (Свет-07, Свет-10): разделение на дорожки → удары, ноты, доли, части → партитура (analyze.js).
 * Node (отдельный процесс программы, ai-proc.js) и проверки. Без сети: модели — файлами рядом (папка models).
 *
 * Модели (лицензии кода и весов — README):
 *   spleeter4.onnx   Spleeter 4 stems (Deezer, MIT): голос, барабаны, бас, остальное; 44,1 кГц, спектр 4096/1024
 *   basicpitch.onnx  Basic Pitch (Spotify, Apache-2.0): ноты с высотой
 *   beats0–2.onnx    Beat This! final (JKU Linz, MIT): доли и такты, три сети сразу; нет файлов — доли считает analyze.js
 *   parts0–7.onnx    All-In-One (Taejun Kim, MIT): границы и вид частей, восемь малых сетей; нет файлов — части считает analyze.js
 * Точные модели (Свет-11) — отдельный файл «Модели музыки», папка fine; нет их — всё работает на прежних:
 *   scnet_a, b0–b3, c.onnx  SCNet XL IHF (starrytong, ZFTurbo): разделение чище; шесть файлов по порядку, вместе — одна сеть (tools/models.py)
 *   adtof.onnx              ADTOF (M. Zehren, CC BY-NC-SA 4.0): удары по дорожке барабанов
 *   muq_a, muq_b, musicfm_a, musicfm_b, songformer.onnx   SongFormer (ASLP-lab, CC BY 4.0) поверх MuQ (Tencent, веса CC BY-NC 4.0) и MusicFM (ByteDance, MIT): границы и вид частей
 *
 * createAi({ort, dir, fine, threads, gpu}) → {analyze({L, R, sr, key, name}, {progress, cancelled, stems}) → партитура, info}
 *   gpu: {try: [номера видеокарт]} — считать разделение на видеокарте (DirectML): перед работой сверка с процессором; не вышло, медленнее, мало памяти — процессор
 */
'use strict';
const fs = require('fs');
const path = require('path');
let Analyze, Grid;
try { Analyze = require('./analyze.js'); Grid = require('./grid.js'); } catch (e) { Analyze = require('../analyze.js'); Grid = require('../grid.js'); }
const VERSION = 2, FINE_VERSION = 3; // партитура: ev = версия × 100 + версия analyze.js; с точными моделями — 3
const NEED = ['spleeter4.onnx', 'basicpitch.onnx'], BEATS = ['beats0.onnx', 'beats1.onnx', 'beats2.onnx'], PARTS = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => 'parts' + i + '.onnx'), OPT = BEATS.concat(PARTS), SEP = ['a', 'b0', 'b1', 'b2', 'b3', 'c'].map((k) => 'scnet_' + k + '.onnx'), HITS = 'adtof.onnx', SF = ['muq_a', 'muq_b', 'musicfm_a', 'musicfm_b', 'songformer'].map((k) => k + '.onnx');
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function plan(n) {
  const rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), bits = Math.round(Math.log2(n)), win = new Float64Array(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1); rev[i] = r; win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); }
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  return { n, rev, cos, sin, win, re: new Float64Array(n), im: new Float64Array(n) };
}
function fft({ n, rev, cos, sin, re, im }) {
  for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; } }
  for (let size = 2; size <= n; size <<= 1) { const half = size >> 1, st = n / size; for (let j = 0, k = 0; j < half; j++, k += st) { const wr = cos[k], wi = sin[k]; for (let a = j; a < n; a += size) { const b = a + half, tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr; re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti; } } }
}

function createAi(o) {
  const ort = o.ort, dir = o.dir, sess = {};
  const at = (f) => (o.fine && fs.existsSync(path.join(o.fine, f)) ? path.join(o.fine, f) : path.join(dir, f)), have = (f) => fs.existsSync(at(f));
  const note = { low: '', fine: false }; // чем разобран последний трек
  const gpu = { on: false, last: false, ok: false, id: -1, why: o.gpu ? '' : 'не искала', ms: 0, cpuMs: 0 };
  const arena = !!o.arena; // общий запас памяти: быстрее процентов на десять, но памяти вдвое больше (1,3 ГБ против 0,6 на трек в 4 минуты)
  const free = async (f) => { const s = sess[f]; delete sess[f]; if (s) try { await s.release(); } catch (e) { /* уже закрыта */ } }; // модели — по очереди: вместе не нужны, а память занимают
  const ses = async (f) => sess[f] || (sess[f] = await ort.InferenceSession.create(at(f), { executionProviders: ['cpu'], intraOpNumThreads: o.threads || 0, graphOptimizationLevel: 'all', enableCpuMemArena: arena, enableMemPattern: arena })); // запас растёт вдвое кусками до 2 ГБ: в Electron для Linux процесс на этом падает (Свет-10)

  // ---------- разделение: маски Spleeter на спектр смеси ----------
  async function separate(a, tick) {
    const N = 4096, H = 1024, T = 512, FB = 1024, P = plan(N), L = a.L, R = a.R || a.L, len = L.length, F = Math.ceil(len / H) + 4, s = await ses('spleeter4.onnx');
    const names = ['drums', 'bass', 'vocals', 'other'], out = {}; names.forEach((k) => { out[k] = new Float32Array(len); });
    const half = N / 2, S = N / 2 + 1, re = new Float32Array(T * S), im = new Float32Array(T * S); // спектр моно для сборки дорожек
    const inp = new Float32Array(2 * T * FB), norm = 1 / 1.5; // окно Ханна дважды при перекрытии 4: сумма квадратов 1,5
    for (let f0 = 0; f0 < F; f0 += T) {
      const cnt = Math.min(T, F - f0); inp.fill(0);
      for (let f = 0; f < cnt; f++) { // левый — в действительной части, правый — в мнимой: два спектра за одно преобразование
        const st = (f0 + f) * H - half - H; for (let i = 0; i < N; i++) { const p = st + i, w = P.win[i], ok = p >= 0 && p < len; P.re[i] = ok ? L[p] * w : 0; P.im[i] = ok ? R[p] * w : 0; }
        fft(P);
        for (let k = 0; k < S; k++) { const j = (N - k) & (N - 1), ar = 0.5 * (P.re[k] + P.re[j]), ai = 0.5 * (P.im[k] - P.im[j]), br = 0.5 * (P.im[k] + P.im[j]), bi = 0.5 * (P.re[j] - P.re[k]); if (k < FB) { inp[f * FB + k] = Math.hypot(ar, ai); inp[T * FB + f * FB + k] = Math.hypot(br, bi); } re[f * S + k] = 0.5 * (ar + br); im[f * S + k] = 0.5 * (ai + bi); }
      }
      const r = await s.run({ mix: new ort.Tensor('float32', inp, [1, 2, T, FB]) }), m = {}; names.forEach((k) => { m[k] = r[k].data; });
      const g = {}; names.forEach((k) => { g[k] = new Float32Array(cnt * S); });
      for (let f = 0; f < cnt; f++) {
        for (let k = 0; k < FB; k++) { const p = f * FB + k, q = T * FB + p; let sum = 1e-10; const e = names.map((n) => { const v = 0.5 * (m[n][p] + m[n][q]), z = v * v; sum += z; return z; }); names.forEach((n, i) => { g[n][f * S + k] = e[i] / sum; }); }
        // выше 11 кГц сеть не слышит: там — как в самом верху слышимого (тарелки остаются с барабанами)
        names.forEach((n) => { let v = 0; for (let k = 900; k < FB; k++) v += g[n][f * S + k]; v /= FB - 900; for (let k = FB; k < S; k++) g[n][f * S + k] = v; });
      }
      // обратно в звук: по две дорожки за преобразование
      for (let q = 0; q < 4; q += 2) { const A = names[q], B = names[q + 1];
        for (let f = 0; f < cnt; f++) {
          for (let k = 0; k < S; k++) { const p = f * S + k, x = re[p] * g[A][p], y = im[p] * g[A][p], u = re[p] * g[B][p], v = im[p] * g[B][p]; // A + iB, берём сопряжённое — прямое БПФ даёт обратное
            P.re[k] = x - v; P.im[k] = -(y + u); if (k && k < half) { P.re[N - k] = x + v; P.im[N - k] = -(-y + u); } }
          fft(P); const st = (f0 + f) * H - half - H, c = norm / N;
          for (let i = 0; i < N; i++) { const p = st + i; if (p < 0 || p >= len) continue; const w = P.win[i] * c; out[A][p] += P.re[i] * w; out[B][p] -= P.im[i] * w; }
        } }
      await tick(Math.min(1, (f0 + T) / F));
    }
    return out;
  }

  // ---------- точное разделение: SCNet XL (спектр 4096/1024 без окна, куски по 11 с, соседние перекрываются на четверть) ----------
  // сеть — шесть файлов подряд; на видеокарте — те же файлы, счёт сверяется с процессором
  async function chain(ss, spec, step) { // step(доля куска) — ход и отмена между частями сети
    const T3 = (d, dims) => new ort.Tensor('float32', d, dims), r = await ss[0].run({ spec }); let x = r.x;
    for (let i = 1; i < 5; i++) { if (step) await step(0.05 + (i - 1) * 0.22); const y = await ss[i].run({ x: T3(x.data, x.dims) }); x = y.y; }
    if (step) await step(0.93); return (await ss[5].run({ x: T3(x.data, x.dims), s0: r.s0, s1: r.s1, s2: r.s2 })).stems.data;
  }
  const off = (a, b) => { let d = 0, m = 1e-9; for (let i = 0; i < a.length; i += 7) { d += Math.abs(a[i] - b[i]); m += Math.abs(b[i]); } return d / m; };
  async function drop(l) { for (const x of l) try { await x.release(); } catch (e) { /* уже закрыта */ } }
  async function gpuSet(id) { const l = []; try { for (const f of SEP) l.push(await ort.InferenceSession.create(at(f), { executionProviders: [{ name: 'dml', deviceId: id }], graphOptimizationLevel: 'all', enableMemPattern: false, enableCpuMemArena: false, executionMode: 'sequential' })); return l; } catch (e) { await drop(l); throw e; } }
  // самая быстрая из видеокарт, которая считает верно; сверка — на настоящем куске трека
  async function pickGpu(spec, cpu) {
    if (!o.gpu) return null;
    if (gpu.id >= 0 && gpu.ok) try { const l = await gpuSet(gpu.id); gpu.on = true; return l; } catch (e) { gpu.ok = false; gpu.why = String(e.message || e).split('\n')[0].slice(0, 160); } // в этот раз уже проверена
    const t0 = Date.now(), want = await chain(await cpu(), spec); gpu.cpuMs = Date.now() - t0; let best = null;
    for (const id of o.gpu.try || [0]) {
      let l = null; try { l = await gpuSet(id); await chain(l, spec); const t = Date.now(), y = await chain(l, spec), ms = Date.now() - t, e = off(y, want); if (!(e < 0.03)) { gpu.why = 'считает неверно (' + (100 * e).toFixed(0) + ' %)'; await drop(l); continue; } if (ms > gpu.cpuMs * 0.9) { gpu.why = 'медленнее процессора'; await drop(l); continue; } if (best && best.ms <= ms) { await drop(l); continue; } if (best) await drop(best.l); best = { l, id, ms }; } catch (err) { if (l) await drop(l); gpu.why = gpu.why || String(err.message || err).split('\n')[0].slice(0, 160); }
    }
    if (best) { gpu.on = gpu.ok = true; gpu.id = best.id; gpu.ms = best.ms; gpu.why = ''; } return best && best.l;
  }
  async function separateXl(a, tick) {
    const N = 4096, H = 1024, T = 476, S = N / 2 + 1, len = a.L.length, L = a.L, R = a.R || a.L, P = plan(N), names = ['drums', 'bass', 'other', 'vocals'], M = (T - 1) * H, pad = M / 4 | 0, st = M - pad, out = {}, W = new Float32Array(len), half = N / 2; let cpu = null, card = null;
    const main = async () => cpu || (cpu = await (async () => { const l = []; for (const f of SEP) l.push(await ses(f)); return l; })());
    names.forEach((k) => { out[k] = new Float32Array(len); });
    const env = new Float32Array(M), fade = new Float32Array(M); for (let f = 0; f < T; f++) for (let i = 0; i < N; i++) { const p = f * H - half + i; if (p >= 0 && p < M) env[p]++; } for (let i = 0; i < M; i++) fade[i] = Math.min(1, (Math.min(i, M - 1 - i) + 1) / pad);
    const cnt = Math.max(1, Math.ceil((len + pad) / st)), specOf = (o0) => {
      const inp = new Float32Array(4 * S * T), at2 = (x, i) => { const p = o0 + (i < 0 ? -i : i >= M ? 2 * M - 2 - i : i); return p >= 0 && p < len ? x[p] : 0; };
      for (let f = 0; f < T; f++) {
        for (let i = 0; i < N; i++) { const p = f * H - half + i; P.re[i] = at2(L, p) / 64; P.im[i] = at2(R, p) / 64; }
        fft(P); for (let k = 0; k < S; k++) { const j = (N - k) & (N - 1), q = k * T + f; inp[q] = 0.5 * (P.re[k] + P.re[j]); inp[S * T + q] = 0.5 * (P.im[k] - P.im[j]); inp[2 * S * T + q] = 0.5 * (P.im[k] + P.im[j]); inp[3 * S * T + q] = 0.5 * (P.re[j] - P.re[k]); }
      }
      return new ort.Tensor('float32', inp, [1, 4, S, T]);
    };
    if (o.gpu) { // сверка — на самом громком куске: на тишине ошибка не видна
      let bc = 0, bv = -1; for (let c = 0; c < cnt; c++) { let v = 0; for (let i = Math.max(0, c * st - pad); i < Math.min(len, c * st - pad + M); i += 97) v += Math.abs(L[i]); if (v > bv) { bv = v; bc = c; } }
      await tick(0.001); card = await pickGpu(specOf(bc * st - pad), main); if (card) { for (const f of SEP) await free(f); cpu = null; }
    }
    for (let c = 0; c < cnt; c++) {
      const o0 = c * st - pad, spec = specOf(o0), step = (p) => tick((c + p) / cnt); let y = null;
      if (card) try { y = await chain(card, spec, step); } catch (e) { if (e.cancelled) { await drop(card); gpu.on = false; throw e; } gpu.on = gpu.ok = false; gpu.why = 'остановилась: ' + String(e.message || e).split('\n')[0].slice(0, 160); await drop(card); card = null; } // памяти не хватило — дальше процессор
      if (!y) y = await chain(await main(), spec, step);
      for (let q = 0; q < 4; q += 2) { const A = q * 2 * S * T, B = (q + 1) * 2 * S * T, I = S * T, x = out[names[q]], z = out[names[q + 1]];
        for (let f = 0; f < T; f++) {
          for (let k = 0; k < S; k++) { const g = k * T + f, ar = y[A + g], ai = k && k < half ? y[A + I + g] : 0, br = y[B + g], bi = k && k < half ? y[B + I + g] : 0; P.re[k] = ar - bi; P.im[k] = -(ai + br); if (k && k < half) { P.re[N - k] = ar + bi; P.im[N - k] = -(-ai + br); } }
          fft(P); for (let i = 0; i < N; i++) { const p = f * H - half + i, w = o0 + p; if (p < 0 || p >= M || w < 0 || w >= len) continue; const g = fade[p] / env[p] / 64; x[w] += P.re[i] * g; z[w] -= P.im[i] * g; }
        } }
      for (let i = 0; i < M; i++) { const w = o0 + i; if (w >= 0 && w < len) W[w] += fade[i]; }
      await tick((c + 1) / cnt);
    }
    if (card) await drop(card); gpu.last = gpu.on; gpu.on = false; names.forEach((k) => { const x = out[k]; for (let i = 0; i < len; i++) x[i] /= W[i] || 1; });
    return out;
  }

  // ---------- удары: ADTOF на барабанной дорожке (спектр как у madmom: окно 2048, шаг 441, 84 полосы, log10(1 + x)), 100 кадров/с ----------
  let bank84 = null;
  function filt84() {
    if (bank84) return bank84; const ix = []; for (let f = 20; f <= 20000 * (1 + 1e-12); f *= Math.pow(2, 1 / 12)) { const x = f * 2048 / 44100, lo = Math.min(1023, Math.floor(x)), hi = Math.min(1023, lo + 1), i = x - lo <= hi - x || hi === lo ? lo : hi; if (!ix.length || i > ix[ix.length - 1]) ix.push(i); }
    bank84 = []; for (let b = 0; b + 2 < ix.length; b++) { const l = ix[b], c = ix[b + 1], r = ix[b + 2], w = []; let sum = 0; if (r - l < 2) w.push([l, 1]); else for (let k = l; k < r; k++) { const v = k < c ? (k - l) / (c - l) : k === c ? 1 : (r - k) / (r - c); if (v > 0) w.push([k, v]); } w.forEach((x) => { sum += x[1]; }); w.forEach((x) => { x[1] /= sum; }); bank84.push(w); } return bank84;
  }
  async function hits(x, tick) { // → [бочка, малый, томы, хай-хэт, тарелки] — уверенность 0…1 в каждом кадре
    const B = filt84(), NB = B.length, F = Math.floor(x.length / 441) + 1, X = new Float32Array(F * NB), Y = new Float32Array(F * NB); spec81(x, x, X, Y, B); const s = await ses(HITS), C = 6000, OV = 200, out = Array.from({ length: 5 }, () => new Float32Array(F));
    for (let a = 0; a < F; a += C) { const p = Math.max(0, a - OV), z = Math.min(F, a + C + OV), r = (await s.run({ spec: new ort.Tensor('float32', X.slice(p * NB, z * NB), [1, z - p, NB, 1]) })).hits.data; for (let f = a; f < Math.min(F, a + C); f++) for (let k = 0; k < 5; k++) out[k][f] = r[(f - p) * 5 + k]; await tick(Math.min(1, (a + C) / F)); }
    await free(HITS); return out;
  }

  // ---------- части по смеси: SongFormer. Спектр — 24 кГц, окно 2048, шаг 240, 128 полос мел, дБ; каждая сеть слушает окна по 30 с и по 7 минут ----------
  // 44,1 → 24 кГц без искажений верха: окно Кайзера, 80 фаз (24000 / 44100 = 80 / 147); грубое усреднение портит верхние полосы на 3 дБ
  function to24(x) {
    const U = 80, D = 147, W = 44, cut = 0.945 * U / D, bes = (v) => { let s = 1, t = 1; for (let k = 1; k < 25; k++) { t *= (v / (2 * k)) * (v / (2 * k)); s += t; } return s; }, b0 = bes(9), tab = Array.from({ length: U }, (_, p) => { const h = new Float64Array(2 * W); let sum = 0; for (let i = 0; i < 2 * W; i++) { const t = i - W + 1 - p / U, z = Math.PI * t * cut, q = t / W; h[i] = (t ? Math.sin(z) / z : 1) * (Math.abs(q) < 1 ? bes(9 * Math.sqrt(1 - q * q)) / b0 : 0); sum += h[i]; } return h.map((v) => v / sum); });
    const n = Math.floor(x.length * U / D), o2 = new Float32Array(n); for (let j = 0; j < n; j++) { const i0 = Math.floor(j * D / U), h = tab[(j * D) % U]; let s = 0; for (let i = Math.max(0, W - 1 - i0), e = Math.min(2 * W, x.length - i0 + W - 1); i < e; i++) s += x[i0 - W + 1 + i] * h[i]; o2[j] = s; } return o2;
  }
  let bank128 = null;
  function mel128() { if (bank128) return bank128; const m = (f) => 2595 * Math.log10(1 + f / 700), pt = Array.from({ length: 130 }, (_, i) => 700 * (Math.pow(10, (m(12000) * i) / 129 / 2595) - 1)); bank128 = Array.from({ length: 128 }, (_, b) => { const w = []; for (let k = 0; k <= 1024; k++) { const f = k * 12000 / 1024, v = Math.min((f - pt[b]) / (pt[b + 1] - pt[b]), (pt[b + 2] - f) / (pt[b + 2] - pt[b + 1])); if (v > 0) w.push([k, v]); } return w; }); return bank128; }
  function melDb(x) { // → {T, d: [128 × T]}
    const n = 2048, P = plan(n), B = mel128(), L = x.length, T = Math.floor(L / 240) & ~3, d = new Float32Array(128 * T), at2 = (i) => { if (i < 0) i = -i; if (i >= L) i = 2 * L - 2 - i; return x[i] || 0; }, a = new Float64Array(1025), b = new Float64Array(1025);
    for (let f = 0; f < T; f += 2) { for (let i = 0; i < n; i++) { P.re[i] = at2(f * 240 - 1024 + i) * P.win[i]; P.im[i] = f + 1 < T ? at2((f + 1) * 240 - 1024 + i) * P.win[i] : 0; } fft(P); for (let k = 0; k <= 1024; k++) { const j = (n - k) & (n - 1), r1 = P.re[k] + P.re[j], i1 = P.im[k] - P.im[j], r2 = P.im[k] + P.im[j], i2 = P.re[j] - P.re[k]; a[k] = 0.25 * (r1 * r1 + i1 * i1); b[k] = 0.25 * (r2 * r2 + i2 * i2); }
      for (let m = 0; m < 128; m++) { let u = 0, v = 0; for (const [k, w] of B[m]) { u += w * a[k]; v += w * b[k]; } d[m * T + f] = 10 * Math.log10(Math.max(1e-10, u)); if (f + 1 < T) d[m * T + f + 1] = 10 * Math.log10(Math.max(1e-10, v)); } }
    return { T, d };
  }
  async function segments(mix44, tick) { // → {fps, section, fn, names}
    const x = to24(mix44), R = 24000, WIN = 420 * R, SM = 30 * R, H = 1024, edge = [], kind = Array.from({ length: 8 }, () => []); let done = 0; const wins = []; for (let a = 0; a < x.length; a += WIN) if (x.length - a > 2 * R) wins.push(x.subarray(a, Math.min(x.length, a + WIN)));
    const all = wins.length * 2, cat = wins.map((w) => new Float32Array((Math.floor(w.length / 240) >> 2) * 4 * H));
    const nets = [['musicfm', 0], ['muq', 1]];
    for (const [name, col] of nets) {
      const A = await ses(name + '_a.onnx'), Bc = await ses(name + '_b.onnx');
      const body = async (h, n, run) => (await run.run({ h: new ort.Tensor('float32', h, [1, n, H]) })).emb.data;
      const front = async (w) => { const { T, d } = melDb(w), n = T >> 2, h = new Float32Array(n * H), C = 3000, M = 16; for (let a = 0; a < T; a += C) { const p = Math.max(0, a - M), z = Math.min(T, a + C + M), t = z - p, q = new Float32Array(128 * t); for (let m = 0; m < 128; m++) q.set(d.subarray(m * T + p, m * T + z), m * t); const r = (await A.run({ db: new ort.Tensor('float32', q, [1, 128, t]) })).h.data, s0 = (a - p) >> 2, c = (Math.min(T, a + C) - a) >> 2; h.set(r.subarray(s0 * H, (s0 + c) * H), (a >> 2) * H); } return { h, n }; };
      let card = null;
      for (let q = 0; q < wins.length; q++) {
        const w = wins[q], e = cat[q], N = e.length / (4 * H), put = (r, n, to, k) => { for (let i = 0; i < n && to + i < N; i++) e.set(r.subarray(i * H, (i + 1) * H), ((to + i) * 4 + k) * H); };
        const go = async (h, n) => { if (card) try { return await body(h, n, card); } catch (er) { gpu.why = 'части: ' + String(er.message || er).split('\n')[0].slice(0, 120); await drop([card]); card = null; } return body(h, n, Bc); };
        for (let a = 0; a < w.length; a += SM) { // короткие окна; хвост короче двух секунд дополняется тишиной
          let c = w.subarray(a, Math.min(w.length, a + SM)); if (c.length < 1024) break; const len = c.length; if (len < 2 * R) { const z = new Float32Array(2 * R); z.set(c); c = z; } const { h, n } = await front(c);
          if (gpu.ok && gpu.id >= 0 && !a && !q && o.gpu) try { const y = await body(h, n, Bc), l = await ort.InferenceSession.create(at(name + '_b.onnx'), { executionProviders: [{ name: 'dml', deviceId: gpu.id }], graphOptimizationLevel: 'all', enableMemPattern: false, enableCpuMemArena: false, executionMode: 'sequential' }); if (off(await body(h, n, l), y) < 0.05) card = l; else await drop([l]); } catch (er) { /* на видеокарте не вышло — процессор */ }
          put(await go(h, n), Math.min(n, Math.ceil(len / 960)), Math.round(a / 960), col); await tick((done + 0.35 * Math.min(1, (a + SM) / w.length)) / all * 0.97);
        }
        const { h, n } = await front(w); put(await go(h, n), n, 0, 2 + col); done++; await tick(done / all * 0.97);
      }
      if (card) await drop([card]); await free(name + '_a.onnx'); await free(name + '_b.onnx');
    }
    const s = await ses('songformer.onnx'); let fps = 25 / 3;
    for (let q = 0; q < wins.length; q++) { const e = cat[q], r = await s.run({ emb: new ort.Tensor('float32', e, [1, e.length / (4 * H), 4 * H]) }), n = r.edge.data.length; for (let i = 0; i < n; i++) { edge.push(r.edge.data[i]); for (let k = 0; k < 8; k++) kind[k].push(r.kind.data[i * 8 + k]); } }
    await free('songformer.onnx'); await tick(1); return { fps, section: Float32Array.from(edge), fn: kind.map((v) => Float32Array.from(v)), names: ['intro', 'verse', 'chorus', 'bridge', 'inst', 'outro', 'silence', 'intchorus'] };
  }

  // ---------- доли и такты ----------
  const hz2mel = (f) => (f < 1000 ? f * 3 / 200 : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27)), mel2hz = (m) => (m < 15 ? m * 200 / 3 : 1000 * Math.exp((m - 15) * Math.log(6.4) / 27));
  let bank = null;
  function melBank() { if (bank) return bank; const M = 128, n = 1024, sr = 22050, a = hz2mel(30), b = hz2mel(11000), pt = Array.from({ length: M + 2 }, (_, i) => mel2hz(a + (b - a) * i / (M + 1))); bank = []; for (let m = 0; m < M; m++) { const w = []; for (let k = 0; k <= n / 2; k++) { const f = k * sr / n, v = Math.max(0, Math.min((f - pt[m]) / (pt[m + 1] - pt[m]), (pt[m + 2] - f) / (pt[m + 2] - pt[m + 1]))); if (v > 0) w.push([k, v]); } bank.push(w); } return bank; } // без нормировки площади — как torchaudio с norm=None
  async function beats(mono22, tick) {
    const n = 1024, hop = 441, P = plan(n), F = Math.floor(mono22.length / hop) + 1, M = 128, X = new Float32Array(F * M), B = melBank(), k0 = 1 / Math.sqrt(n), at = (i) => { const L = mono22.length; if (i < 0) i = -i; if (i >= L) i = 2 * L - 2 - i; return mono22[i] || 0; }; // края отражением, как torch.stft
    const mg = [new Float32Array(n / 2 + 1), new Float32Array(n / 2 + 1)];
    for (let f = 0; f < F; f += 2) { for (let i = 0; i < n; i++) { P.re[i] = at(f * hop - n / 2 + i) * P.win[i]; P.im[i] = f + 1 < F ? at((f + 1) * hop - n / 2 + i) * P.win[i] : 0; } fft(P); for (let k = 0; k <= n / 2; k++) { const j = (n - k) & (n - 1); mg[0][k] = 0.5 * Math.hypot(P.re[k] + P.re[j], P.im[k] - P.im[j]); mg[1][k] = 0.5 * Math.hypot(P.im[k] + P.im[j], P.re[j] - P.re[k]); }
      for (let z = 0; z < 2 && f + z < F; z++) for (let m = 0; m < M; m++) { let s = 0; for (const [k, w] of B[m]) s += w * mg[z][k]; X[(f + z) * M + m] = Math.log1p(1000 * s * k0); } }
    const list = BEATS.filter(have), C = 1500, D = 6, beat = new Float32Array(F), down = new Float32Array(F), starts = []; for (let q = -D; q < F - D; q += C - 2 * D) starts.push(q); if (F > C - 2 * D) starts[starts.length - 1] = F - (C - D);
    for (let z = 0; z < list.length; z++) { // ответы сетей — в среднее
      const s = await ses(list[z]), b1 = new Float32Array(F).fill(-12), d1 = new Float32Array(F).fill(-12);
      for (let q = starts.length - 1; q >= 0; q--) { // раньше начатый кусок — главнее (keep_first)
        const a = starts[q], sz = Math.min(C, F - a + D), x = new Float32Array(C * M); for (let f = 0; f < sz; f++) /* граф — ровно на 1500 кадров, хвост нулями */ { const g = a + f; if (g >= 0 && g < F) x.set(X.subarray(g * M, g * M + M), f * M); }
        const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, C, M]) }), b = r[s.outputNames[0]].data, d = r[s.outputNames[1]].data; for (let f = D; f < sz - D; f++) { const g = a + f; if (g >= 0 && g < F) { b1[g] = b[f]; d1[g] = d[f]; } }
        await tick((z + (starts.length - q) / starts.length) / list.length);
      }
      for (let f = 0; f < F; f++) { beat[f] += b1[f] / list.length; down[f] += d1[f] / list.length; } await free(list[z]);
    }
    const g = Grid.decode(beat, down, { fps: 50 }); return { beats: g.beats, downbeats: g.bars.map((i) => g.beats[i]), meter: g.meter, sure: g.sure, raw: { beat, down } };
  }

  // ---------- части: спектр четырёх дорожек (madmom: окно 2048, шаг 441, 81 полоса, log10(1 + x)) → границы и вид, 100 кадров/с ----------
  let bank81 = null;
  function filt81() {
    if (bank81) return bank81; const ix = []; for (let q = Math.floor(Math.log2(30 / 440) * 12); q < Math.ceil(Math.log2(17000 / 440) * 12); q++) { const f = 440 * Math.pow(2, q / 12); if (f < 30 || f > 17000) continue; const x = f * 2048 / 44100, lo = Math.ceil(x) - 1, i = x - lo < lo + 1 - x ? lo : lo + 1; if (ix[ix.length - 1] !== i) ix.push(i); }
    bank81 = []; for (let b = 0; b + 2 < ix.length; b++) { const s = ix[b], c = ix[b + 1], e = ix[b + 2], w = []; let sum = 0; for (let k = s; k < e; k++) { const v = k < c ? (k - s) / (c - s) : 1 - (k - c) / (e - c); if (v > 0) { w.push([k, v]); sum += v; } } w.forEach((x) => { x[1] /= sum; }); bank81.push(w); } return bank81;
  }
  function spec81(x, y, X, Y, bank) { // две дорожки за одно преобразование; X, Y — [кадры × полосы]
    const n = 2048, P = plan(n), B = bank || filt81(), NB = B.length, F = X.length / NB, len = x.length, w = new Float64Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
    const m0 = new Float32Array(1024), m1 = new Float32Array(1024);
    for (let f = 0; f < F; f++) { const s = f * 441 - 1024; for (let i = 0; i < n; i++) { const p = s + i, ok = p >= 0 && p < len; P.re[i] = ok ? x[p] * w[i] : 0; P.im[i] = ok ? y[p] * w[i] : 0; } fft(P);
      for (let k = 0; k < 1024; k++) { const j = (n - k) & (n - 1); m0[k] = 0.5 * Math.hypot(P.re[k] + P.re[j], P.im[k] - P.im[j]); m1[k] = 0.5 * Math.hypot(P.im[k] + P.im[j], P.re[j] - P.re[k]); }
      for (let b = 0; b < NB; b++) { let u = 0, v = 0; for (const [k, g] of B[b]) { u += g * m0[k]; v += g * m1[k]; } X[f * NB + b] = Math.log10(1 + u); Y[f * NB + b] = Math.log10(1 + v); } }
  }
  async function parts(st, tick) {
    const F = Math.ceil(st.bass.length / 441), MAX = 24000, OV = 6000, X = [0, 1, 2, 3].map(() => new Float32Array(F * 81)); spec81(st.bass, st.drums, X[0], X[1]); await tick(0.05); spec81(st.other, st.vocals, X[2], X[3]); await tick(0.1);
    const list = PARTS.filter(have), sec = new Float32Array(F), fun = Array.from({ length: 10 }, () => new Float32Array(F)), W = new Float32Array(F), n = F <= MAX ? 1 : Math.ceil((F - OV) / (MAX - OV));
    for (let q = 0; q < list.length; q++) {
      const s = await ses(list[q]);
      for (let c = 0; c < n; c++) { const a = n === 1 ? 0 : Math.round(c * (F - MAX) / (n - 1)), z = Math.min(F, a + MAX), t = Math.max(10240, z - a), inp = new Float32Array(4 * t * 81); X.forEach((x, k) => inp.set(x.subarray(a * 81, z * 81), k * t * 81));
        const r = await s.run({ spec: new ort.Tensor('float32', inp, [1, 4, t, 81]) }), u = r.section.data, v = r.function.data;
        for (let f = a; f < z; f++) { const g = n === 1 ? 1 : Math.min(1, (c ? f - a + 1 : 1e9) / OV, (c < n - 1 ? z - f : 1e9) / OV); W[f] += g; sec[f] += g * u[f - a]; for (let k = 0; k < 10; k++) fun[k][f] += g * v[k * t + f - a]; }
        await tick(0.1 + 0.9 * (q + (c + 1) / n) / list.length); }
      await free(list[q]);
    }
    for (let f = 0; f < F; f++) { sec[f] /= W[f]; for (let k = 0; k < 10; k++) fun[k][f] /= W[f]; }
    return { fps: 100, section: sec, fn: fun, names: ['start', 'end', 'intro', 'outro', 'break', 'bridge', 'inst', 'solo', 'verse', 'chorus'] };
  }

  // ---------- ноты ----------
  async function notes(x22, o2, tick) { // o2: {on, fr, minMs, lo, hi} → [[t, dur, амплитуда, midi]]
    const N = 43844, HOP = 256, ov = 30, step = N - ov * HOP, s = await ses('basicpitch.onnx'), W = Math.max(1, Math.ceil((x22.length + ov / 2 * HOP) / step)), per = 172 - ov, F = W * per, fr = new Float32Array(F * 88), on = new Float32Array(F * 88);
    const oname = s.outputNames, BT = 4;
    for (let w = 0; w < W; w += BT) {
      const k = Math.min(BT, W - w), inp = new Float32Array(k * N); for (let q = 0; q < k; q++) { const st = (w + q) * step - ov / 2 * HOP; for (let i = 0; i < N; i++) { const p = st + i; inp[q * N + i] = p >= 0 && p < x22.length ? x22[p] : 0; } }
      const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', inp, [k, N, 1]) }); const note = r['StatefulPartitionedCall:1'] || r[oname[1]], ons = r['StatefulPartitionedCall:2'] || r[oname[0]];
      for (let q = 0; q < k; q++) { fr.set(note.data.subarray((q * 172 + ov / 2) * 88, (q * 172 + 172 - ov / 2) * 88), (w + q) * per * 88); on.set(ons.data.subarray((q * 172 + ov / 2) * 88, (q * 172 + 172 - ov / 2) * 88), (w + q) * per * 88); }
      await tick((w + k) / W);
    }
    // время кадра: окна идут шагом step сэмплов, внутри — по HOP
    const tm = (f) => { const w = Math.floor(f / per); return (w * step + (f - w * per) * HOP) / 22050 * 1000; };
    const lo = clamp((o2.lo || 21) - 21, 0, 87), hi = clamp((o2.hi || 108) - 21, 0, 87); let mo = 0, md = 0; const df = new Float32Array(F * 88);
    for (let f = 2; f < F; f++) for (let p = lo; p <= hi; p++) { const i = f * 88 + p, d = Math.max(0, Math.min(fr[i] - fr[i - 88], fr[i] - fr[i - 176])); df[i] = d; if (d > md) md = d; if (on[i] > mo) mo = on[i]; }
    const E = Float32Array.from(fr), ev = [], min = Math.round((o2.minMs || 90) / (HOP / 22.05));
    for (let i = 0; i < on.length; i++) on[i] = Math.max(on[i], md ? mo * df[i] / md : 0);
    for (let f = F - 2; f > 0; f--) for (let p = lo; p <= hi; p++) {
      const i = f * 88 + p, v = on[i]; if (v < o2.on || v <= on[i - 88] || v < on[i + 88]) continue;
      let e = f + 1, z = 0; while (e < F - 1 && z < 11) { if (E[e * 88 + p] < o2.fr) z++; else z = 0; e++; } e -= z; if (e - f <= min) continue;
      let am = 0; for (let q = f; q < e; q++) { am += fr[q * 88 + p]; E[q * 88 + p] = 0; if (p < 87) E[q * 88 + p + 1] = 0; if (p) E[q * 88 + p - 1] = 0; } ev.push([tm(f), tm(e) - tm(f), am / (e - f), p + 21]);
    }
    return ev.sort((a, b) => a[0] - b[0]);
  }
  // громкость дорожки около момента (для силы ноты и чтобы не верить «нотам» из тишины)
  function loudness(x, sr) { const w = Math.round(sr / 50), n = Math.ceil(x.length / w), v = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let k = i * w; k < (i + 1) * w && k < x.length; k++) s += x[k] * x[k]; v[i] = Math.sqrt(s / w); } return { v, at: (t0, t1) => { let m = 0; for (let i = Math.max(0, Math.floor(t0 / 20)); i <= Math.min(n - 1, Math.ceil(t1 / 20)); i++) if (v[i] > m) m = v[i]; return m; } }; }
  const pct = (a, p) => { if (!a.length) return 0; const b = Float32Array.from(a).sort(); return b[Math.floor(p * (b.length - 1))]; };
  // одна линия из нескольких голосов: в каждый момент — самая заметная нота; dir +1 — охотнее верхняя (мелодия), −1 — нижняя (бас)
  function mono(ev, L, o2) {
    const top = pct(Array.from(L.v), 0.97) || 1e-6, a = ev.map((e) => ({ t: e[0], e: e[0] + e[1], p: e[3], a: e[2], l: L.at(e[0], e[0] + 120) / top })).filter((e) => e.l > (o2.gate || 0.12));
    const mid = pct(a.map((e) => e.p), 0.5); a.forEach((e) => { e.s = e.a * (0.5 + 0.5 * Math.min(1, e.l)) * (1 + (o2.dir || 0) * clamp((e.p - mid) / 24, -0.6, 0.6)) * Math.min(1, 0.6 + (e.e - e.t) / 500); });
    const out = []; a.sort((p, q) => p.t - q.t || q.s - p.s);
    for (const n of a) { const q = out[out.length - 1]; if (q && n.t < q.e - 30) { if (n.t - q.t < 60) { if (n.s > q.s) out[out.length - 1] = n; continue; } if (n.s < q.s * (o2.keep || 0.75)) continue; q.e = n.t; } out.push(Object.assign({}, n)); }
    return out.filter((n) => n.e - n.t >= 45).map((n) => [Math.max(0, Math.round(n.t)), Math.round(n.e - n.t), Math.round(clamp(25 + 75 * n.l, 10, 100)), n.p, Math.round(clamp(100 * n.a * 1.35, 25, 100))]);
  }

  async function analyze(a, o2) {
    o2 = o2 || {}; let p0 = 0, p1 = 1, what = '';
    let fit = (x) => x; const stage = (x, y, w) => { p0 = fit(x); p1 = fit(y); what = w; }, tick = async (p) => { if (o2.cancelled && o2.cancelled()) throw Object.assign(new Error('отменено'), { cancelled: true }); if (o2.progress) o2.progress(p0 + (p1 - p0) * p, what); await new Promise((r) => setImmediate(r)); };
    if (a.sr !== 44100) { const q = Analyze.resample(a.L, a.sr, 44100); a = Object.assign({}, a, { R: a.R ? Analyze.resample(a.R, a.sr, 44100) : null, L: q, sr: 44100 }); }
    // тихая запись — поднять до обычного уровня: сети учили на обычной громкости
    let pk = 0; for (let i = 0; i < a.L.length; i += 3) pk = Math.max(pk, Math.abs(a.L[i]), a.R ? Math.abs(a.R[i]) : 0); if (pk < 1e-4) return Analyze.analyze(a, o2);
    const g = 0.9 / pk, src = { L: a.L.map((v) => v * g), R: a.R ? a.R.map((v) => v * g) : null }; let xl = SEP.every(have) && !o2.base && !o.lite, st = o2.given || null, low = '';
    if (!st && xl) { // точное разделение — самая долгая часть; не вышло (память) — прежнее
      if (o.free && o.free() < 2.6e9) { xl = false; low = 'мало свободной памяти'; } else { p0 = 0; p1 = 0.72; what = 'Разделяю инструменты'; await tick(0); try { st = await separateXl(src, tick); } catch (e) { if (e.cancelled) throw e; xl = false; low = String(e.message || e).split('\n')[0].slice(0, 160); } for (const f of SEP) await free(f); }
    }
    if (!st) { stage(0, 0.3, 'Разделяю инструменты'); await tick(0); st = await separate(src, tick); await free('spleeter4.onnx'); } else fit = (x) => (x < 0.3 ? 0.72 : 0.72 + 0.4 * (x - 0.3));
    note.low = low; note.fine = xl;
    const mix = new Float32Array(src.L.length); for (let i = 0; i < mix.length; i++) mix[i] = src.R ? 0.5 * (src.L[i] + src.R[i]) : src.L[i];
    let bt = null, pt = null; if (BEATS.some(have)) { stage(0.3, 0.52, 'Доли и такты'); await tick(0); bt = await beats(Analyze.resample(mix, 44100, 22050), tick); if (bt.beats.length < 8) bt = null; }
    let p2 = null; const two = xl && SF.every(have); if (PARTS.some(have)) { stage(0.52, two ? 0.6 : 0.8, 'Части песни'); await tick(0); pt = await parts(st, tick); }
    if (two) { stage(0.6, 0.8, 'Части песни: вторая сеть'); await tick(0); try { p2 = await segments(mix, tick); } catch (e) { if (e.cancelled) throw e; note.low = 'части — одной сетью: ' + String(e.message || e).split('\n')[0].slice(0, 120); for (const f of SF) await free(f); } }
    const at = (k, x, y, w, opt) => { stage(x, y, w); return notes(Analyze.resample(st[k], 44100, 22050), opt, tick); };
    const nb = await at('bass', 0.8, 0.83, 'Ноты баса', { on: 0.45, fr: 0.25, minMs: 80, lo: 26, hi: 62 }), nv = await at('vocals', 0.83, 0.86, 'Ноты голоса', { on: 0.45, fr: 0.28, minMs: 100, lo: 40, hi: 88 }), no = await at('other', 0.86, 0.89, 'Ноты инструментов', { on: 0.5, fr: 0.3, minMs: 90, lo: 45, hi: 100 });
    // дорожка почти молчит — там только просочившееся чужое
    const lo = {}; Object.keys(st).forEach((k) => { lo[k] = loudness(st[k], 44100); }); const lm = loudness(mix, 44100), ref = pct(Array.from(lm.v), 0.9) || 1e-6, dead = (k) => pct(Array.from(lo[k].v), 0.95) < (k === 'drums' ? 0.22 : 0.045) * ref;
    let hit = null; if (dead('drums')) st.drums.fill(0); /* ударных нет: не искать их в просочившемся */ else if (xl && have(HITS)) { stage(0.89, 0.9, 'Удары'); hit = await hits(st.drums, tick); }
    const N = { bass: dead('bass') ? [] : mono(nb, lo.bass, { dir: -0.7, gate: 0.18 }), vocal: dead('vocals') ? [] : mono(nv, lo.vocals, { gate: 0.16 }), lead: dead('other') ? [] : mono(no, lo.other, { dir: 0.9, gate: 0.1, keep: 0.9 }) };
    if (o2.stems) o2.stems(st, { nb, nv, no }, { bt, pt, hit });
    const s = await Analyze.analyze(Object.assign({}, a, { L: src.L, R: src.R }), { stems: st, beats: bt, parts: pt, parts2: p2, notes: N, hits: hit && { fps: 100, act: hit }, engine: 'ai', ev: (xl ? FINE_VERSION : VERSION) * 100 + Analyze.VERSION, cancelled: o2.cancelled, progress: o2.progress ? (p, w) => o2.progress(fit(0.9) + (1 - fit(0.9)) * p, w) : null });
    return s;
  }
  const missing = () => NEED.filter((f) => !have(f));
  return { analyze, separate, separateXl, hits, segments, melDb, to24, beats, parts, spec81, notes, missing, gpu, note, info: () => ({ missing: missing(), beats: BEATS.filter(have).length, parts: PARTS.filter(have).length, fine: SEP.every(have) && have(HITS) && SF.every(have), gpu, note, version: VERSION }), async dispose() { for (const k of Object.keys(sess)) { try { await sess[k].release(); } catch (e) { /* уже закрыта */ } delete sess[k]; } } };
}
module.exports = { createAi, NEED, OPT, SEP, HITS, SF, VERSION, FINE_VERSION };
