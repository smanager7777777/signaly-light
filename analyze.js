/*
 * analyze.js — звук → партитура (score.js) без нейросети. Без DOM: работает в окне, в отдельном потоке (Worker) и в Node.
 * Подключение: после score.js; window.Analyze / require('./analyze.js').
 *
 * analyze({L, R, sr, key, name}, {progress(доля, что), cancelled()}) → партитура (await)
 *   барабаны — разложение роста спектра по образцам (бочка, малый, тарелки), образцы подстраиваются под трек;
 *   доли — темп по окнам (может меняться) + лучшая цепочка долей по всему треку; такт 3/4 или 4/4;
 *   бас и мелодия — самая сильная линия по сумме гармоник; аккорды — по долям; части — по похожести тактов.
 * Те же шаги по готовым дорожкам (барабаны, бас, голос, остальное) — ai.js: opts.stems, opts.beats, opts.notes.
 */
(function (root) {
  'use strict';
  const Score = root.Score || (typeof require === 'function' ? require('./score.js') : null), Grid = root.Grid || (typeof require === 'function' ? require('./grid.js') : null);
  const VERSION = 1; // растёт, когда разбор становится другим: старые партитуры можно пересобрать
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const median = (a) => { if (!a.length) return 0; const b = Float32Array.from(a).sort(); return b[b.length >> 1]; };
  const pctl = (a, p) => { if (!a.length) return 0; const b = Float32Array.from(a).sort(); return b[clamp(Math.floor(p * (b.length - 1)), 0, b.length - 1)]; };
  const mean = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; };

  // ---------- БПФ вещественное: два кадра за раз ----------
  const FT = {};
  function plan(n) {
    if (FT[n]) return FT[n];
    const rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), bits = Math.round(Math.log2(n)), win = new Float64Array(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1); rev[i] = r; win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); }
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
    return (FT[n] = { n, rev, cos, sin, win, re: new Float64Array(n), im: new Float64Array(n) });
  }
  function fft(P) {
    const { n, rev, cos, sin, re, im } = P;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; } }
    for (let i = 0; i < n; i += 2) { const a = re[i], b = im[i], c = re[i + 1], d = im[i + 1]; re[i] = a + c; im[i] = b + d; re[i + 1] = a - c; im[i + 1] = b - d; }
    for (let size = 4; size <= n; size <<= 1) {
      const half = size >> 1, st = n / size;
      for (let j = 0, k = 0; j < half; j++, k += st) {
        const wr = cos[k], wi = sin[k];
        for (let a = j; a < n; a += size) { const b = a + half, tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr; re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti; }
      }
    }
  }
  // кадры по центру i·hop; each(i, mag Float32Array(n/2+1)) — амплитуда синуса = её амплитуде
  async function stft(x, n, hop, each, tick) {
    const P = plan(n), F = Math.floor(x.length / hop) + 1, h = n / 2, a = new Float32Array(h + 1), b = new Float32Array(h + 1), k = 2 / n; // окно Ханна: сумма n/2
    for (let f = 0; f < F; f += 2) {
      const s0 = Math.round(f * hop) - h, s1 = Math.round((f + 1) * hop) - h;
      for (let i = 0; i < n; i++) { const p = s0 + i, q = s1 + i, w = P.win[i]; P.re[i] = p >= 0 && p < x.length ? x[p] * w : 0; P.im[i] = q >= 0 && q < x.length ? x[q] * w : 0; }
      fft(P);
      for (let i = 0; i <= h; i++) { const j = (n - i) & (n - 1), r1 = P.re[i], i1 = P.im[i], r2 = P.re[j], i2 = P.im[j]; a[i] = k * Math.hypot(r1 + r2, i1 - i2); b[i] = k * Math.hypot(i1 + i2, r2 - r1); }
      each(f, a); if (f + 1 < F) each(f + 1, b);
      if (tick && !(f & 1022)) await tick(f / F);
    }
    return F;
  }
  // полосы: границы в Гц → сумма энергий бинов (с долями на краях)
  function bandMap(edges, sr, n) {
    const hz = sr / n, out = [];
    for (let b = 0; b + 1 < edges.length; b++) { const lo = edges[b] / hz, hi = Math.min(n / 2, edges[b + 1] / hz), a = Math.max(0, Math.round(lo)), z = Math.max(a + 1, Math.round(hi)); out.push([a, z]); }
    return out;
  }
  const logEdges = (n, a, b) => Array.from({ length: n + 1 }, (_, i) => a * Math.pow(b / a, i / n));

  const FPS = 100;
  // ---------- 1. кратковременный спектр в полосах: ударные и громкость ----------
  const DE = [30, 55, 80, 110, 150, 200, 260, 340, 440, 580, 760, 1000, 1300, 1700, 2200, 2900, 3800, 5000, 6500, 8500, 11000, 14000, 18000]; // 22 полосы
  async function drumBands(x, sr, tick) {
    const hop = sr / FPS, n = 1024, nl = 2048, NB = DE.length - 1, F = Math.floor(x.length / hop) + 1, Y = new Float32Array(F * NB);
    const ms = bandMap(DE, sr, n), ml = bandMap(DE, sr, nl);
    // верх — короткое окно (точное время), низ до 260 Гц — длиннее (различает бочку и бас)
    await stft(x, n, hop, (f, m) => { for (let b = 6; b < NB; b++) { let s = 0; for (let k = ms[b][0]; k < ms[b][1] && k < m.length; k++) s += m[k] * m[k]; Y[f * NB + b] = Math.sqrt(s); } }, tick && ((p) => tick(p * 0.5)));
    await stft(x, nl, hop, (f, m) => { for (let b = 0; b < 6; b++) { let s = 0; for (let k = ml[b][0]; k < ml[b][1]; k++) s += m[k] * m[k]; Y[f * NB + b] = Math.sqrt(s); } }, tick && ((p) => tick(0.5 + p * 0.5)));
    return { Y, F, NB };
  }
  // рост в полосах: сейчас+10 мс против того, что было 20–40 мс назад; сжатие, чтобы тихие удары не терялись
  function rise({ Y, F, NB }) {
    const G = new Float32Array(F * NB), ref = new Float32Array(NB);
    for (let b = 0; b < NB; b++) { const v = []; for (let f = 0; f < F; f += 7) v.push(Y[f * NB + b]); ref[b] = Math.max(1e-5, pctl(v, 0.95)); }
    const top = Math.max(...ref); for (let b = 0; b < NB; b++) ref[b] = Math.max(ref[b], top * 0.004);
    for (let f = 3; f + 1 < F; f++) for (let b = 0; b < NB; b++) {
      const now = Math.max(Y[f * NB + b], Y[(f + 1) * NB + b]), was = Math.max(Y[(f - 2) * NB + b], Y[(f - 3) * NB + b]);
      const d = Math.sqrt(now / ref[b]) - Math.sqrt(was / ref[b]) * 1.05;
      G[f * NB + b] = d > 0 ? d : 0;
    }
    return { G, ref };
  }
  const bump = (c, w) => DE.slice(0, -1).map((e, b) => { const m = Math.log2(Math.sqrt(DE[b] * DE[b + 1]) / c) / w; return Math.exp(-m * m); });
  const plus = (...a) => a[0].map((_, i) => a.reduce((s, x) => s + x[i], 0));
  const times = (a, k) => a.map((v) => v * k);
  // образцы: чем бьёт каждый барабан; два лишних (бас/низ и «всё остальное») забирают чужое
  const TPL = {
    kick: plus(bump(60, 0.8), times(bump(120, 0.7), 0.6), times(bump(3000, 1.2), 0.22)),
    snare: plus(times(bump(210, 0.6), 0.8), times(bump(1500, 1.4), 0.7), times(bump(5000, 1.5), 0.8)),
    hat: plus(bump(10500, 0.8), times(bump(6000, 0.6), 0.3)),
    low: bump(140, 0.5), mid: bump(650, 1.1),
  };
  function peaks(a, F, o) { // пики выше местного порога; o: {gap, k, floor}
    const out = [], W = 120, pre = new Float64Array(F + 1);
    for (let i = 0; i < F; i++) pre[i + 1] = pre[i] + a[i];
    for (let i = 2; i < F - 2; i++) {
      const v = a[i];
      if (v < o.floor || v < a[i - 1] || v < a[i - 2] || v <= a[i + 1] || v <= a[i + 2]) continue;
      const l = Math.max(0, i - W), h = Math.min(F, i + W), m = (pre[h] - pre[l]) / (h - l);
      if (v < m * o.k) continue;
      const q = out[out.length - 1];
      if (q && i - q.i < o.gap) { if (v > q.v) { q.i = i; q.v = v; } continue; }
      out.push({ i, v });
    }
    // точное время — между кадрами (парабола)
    out.forEach((p) => { const A = a[p.i - 1], B = a[p.i], C = a[p.i + 1], d = A - 2 * B + C; p.t = (p.i + (d ? clamp(0.5 * (A - C) / d, -0.5, 0.5) : 0)) * 1000 / FPS; });
    return out;
  }
  // «шумность» прироста в момент удара: малый и тарелки — ровный шум, голос и гитара — гребёнка гармоник.
  // → {flat: 0…1 ровность 1,2–6 кГц, mid: сила этого прироста, top: 7–14 кГц, body: 150–500 Гц}
  function noiseAt(x, sr, t) {
    const n = 1024, P = plan(n), at = (ms) => Math.round(ms / 1000 * sr) - n / 2, mag = (s0) => { for (let i = 0; i < n; i++) { const p = s0 + i; P.re[i] = p >= 0 && p < x.length ? x[p] * P.win[i] : 0; P.im[i] = 0; } fft(P); const m = new Float32Array(n / 2); for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(P.re[i], P.im[i]) * 2 / n; return m; };
    const a = mag(at(t - 26)), b = mag(at(t + 14)), hz = sr / n, rg = (f0, f1) => { const o = []; for (let k = Math.round(f0 / hz); k < Math.round(f1 / hz) && k < n / 2; k++) o.push(Math.max(1e-7, b[k] - a[k])); return o; };
    const m = rg(1200, 6000), pw = m.map((v) => v * v), av = mean(pw), geo = Math.exp(mean(pw.map(Math.log)));
    const rms = (o) => Math.sqrt(o.reduce((q, v) => q + v * v, 0));
    return { flat: geo / av, mid: rms(m), top: rms(rg(7000, 14000)), body: rms(rg(150, 500)), low: rms(rg(30, 120)) };
  }
  // чистая дорожка барабанов: бочка и малый — по их собственным «отпечаткам» в этом треке, удар раскладывается на два
  function splitKit(raw, Y, F, NB) {
    const all = [], add = (q, k) => { const z = all.find((x) => Math.abs(x.i - q.i) <= 2); if (z) { z[k] = q; return; } all.push({ i: q.i, t: q.t, [k]: q }); };
    raw.kick.p.forEach((q) => add(q, 'k')); raw.snare.p.forEach((q) => add(q, 's')); if (all.length < 16) return;
    const at = (f, b) => Y[clamp(f, 0, F - 1) * NB + b];
    all.forEach((h) => { const v = new Float32Array(NB); let lo = 0, hi = 0; for (let b = 0; b < NB; b++) { const d = Math.max(0, Math.max(at(h.i + 1, b), at(h.i + 2, b)) - Math.min(at(h.i - 3, b), at(h.i - 4, b))); v[b] = Math.sqrt(d); if (b < 4) lo += d * d; else if (b >= 8) hi += d * d; } h.v = v; h.r = Math.log((Math.sqrt(lo) + 1e-6) / (Math.sqrt(hi) + 1e-6)); h.n = Math.sqrt(v.reduce((q, x) => q + x * x, 0)) || 1e-6; });
    const nTop = pctl(all.map((h) => h.n), 0.8), strong = all.filter((h) => h.n > 0.5 * nTop).sort((x, y) => x.r - y.r), m = Math.max(4, Math.floor(strong.length * 0.22)); if (strong.length < 12) return;
    // граница — самый большой разрыв между «низкими» и «шумными» ударами; разрыва нет — барабан один
    const tpl = (l) => { const t = new Float32Array(NB); for (let b = 0; b < NB; b++) t[b] = median(l.map((h) => h.v[b])); return t; }, S = tpl(strong.slice(0, m)), K = tpl(strong.slice(-m)), dot = (x, y) => { let q = 0; for (let b = 0; b < NB; b++) q += x[b] * y[b]; return q; };
    const kk = dot(K, K), ss = dot(S, S), ks = dot(K, S), cos = ks / Math.sqrt(kk * ss + 1e-12); if (cos > 0.94) return;
    const det = kk * ss - ks * ks, kp = [], sp = [];
    all.forEach((h) => { const a = dot(h.v, K), b = dot(h.v, S); let x = (a * ss - b * ks) / det, y = (b * kk - a * ks) / det; if (x < 0) { x = 0; y = b / ss; } if (y < 0) { y = 0; x = a / kk; } // сила в долях типичного удара (образец — корень амплитуды)
      const q = h.k || h.s; if (x > 0.42 && (h.k || x > 0.8)) kp.push(Object.assign({}, q, { v: raw.kick.top * Math.min(1.3, x) })); if (y > 0.42 && (h.s || y > 0.8)) sp.push(Object.assign({}, q, { v: raw.snare.top * Math.min(1.3, y), n: h.s ? h.s.n : null })); });
    raw.kick.p = kp.sort((a, b) => a.i - b.i); raw.snare.p = sp.sort((a, b) => a.i - b.i);
  }
  async function drums(x, sr, o, tick) {
    const D = await drumBands(x, sr, tick && ((p) => tick(p * 0.6))), { G, ref } = rise(D), { F, NB, Y } = D;
    const names = Object.keys(TPL), K = names.length, W = new Float32Array(NB * K), W0 = new Float32Array(NB * K), H = new Float32Array(F * K);
    names.forEach((k, j) => { let s = 0; TPL[k].forEach((v) => { s += v; }); for (let b = 0; b < NB; b++) W0[b * K + j] = W[b * K + j] = TPL[k][b] / s + 1e-4; });
    // только кадры, где что-то растёт: остальное — нули (быстрее и чище)
    const act = []; for (let f = 0; f < F; f++) { let s = 0; for (let b = 0; b < NB; b++) s += G[f * NB + b]; if (s > 0.15) { act.push(f); for (let j = 0; j < K; j++) H[f * K + j] = s / K; } }
    const WH = new Float32Array(NB), nW = new Float32Array(NB * K), dW = new Float32Array(K);
    for (let it = 0; it < 24; it++) {
      nW.fill(0); dW.fill(0);
      for (const f of act) {
        for (let q = 0; q < 2; q++) {
          for (let b = 0; b < NB; b++) { let s = 1e-6; for (let j = 0; j < K; j++) s += W[b * K + j] * H[f * K + j]; WH[b] = G[f * NB + b] / s; }
          if (q) break;
          for (let j = 0; j < K; j++) { let s = 0; for (let b = 0; b < NB; b++) s += W[b * K + j] * WH[b]; H[f * K + j] *= s / (1 + 0.02); }
        }
        if (it >= 8 && it < 20) for (let j = 0; j < K; j++) { const h = H[f * K + j]; dW[j] += h; for (let b = 0; b < NB; b++) nW[b * K + j] += h * WH[b]; }
      }
      if (it >= 8 && it < 20) for (let j = 0; j < K; j++) { // образцы подстраиваются, но не дальше 40 % от исходных
        let s = 0; for (let b = 0; b < NB; b++) { const v = W[b * K + j] * nW[b * K + j] / (dW[j] + 1e-6); W[b * K + j] = 0.6 * W0[b * K + j] + 0.4 * v; s += W[b * K + j]; }
        for (let b = 0; b < NB; b++) W[b * K + j] /= s;
      }
      if (tick && it % 4 === 0) await tick(0.6 + 0.35 * it / 24);
    }
    const act1 = (j) => { const a = new Float32Array(F); for (let f = 1; f + 1 < F; f++) a[f] = 0.25 * H[(f - 1) * K + j] + 0.5 * H[f * K + j] + 0.25 * H[(f + 1) * K + j]; return a; };
    const A = { kick: act1(0), snare: act1(1), hat: act1(2) };
    const eb = (f, a, b) => { let s = 0; f = clamp(f, 0, F - 1); for (let k = a; k < b; k++) s += Y[f * NB + k] * Y[f * NB + k]; return Math.sqrt(s); };
    const res = {}, raw = {};
    const cfg = { kick: { gap: 9, k: 2.2, floor: 0.12 }, snare: { gap: 7, k: 2.2, floor: 0.16 }, hat: { gap: 6, k: 1.8, floor: 0.1 } };
    Object.keys(cfg).forEach((k) => {
      let p = peaks(A[k], F, cfg[k]);
      const top = pctl(p.map((q) => q.v), 0.85) || 1;
      p = p.filter((q) => q.v > top * (o.drumFloor || 0.22));
      raw[k] = { p, top };
    });
    // проверка по звуку: чтобы бас не считался бочкой, а бочка — малым
    const refLow = Math.max(1e-6, pctl(raw.kick.p.map((q) => eb(q.i + 2, 0, 4)), 0.8)), refHi = Math.max(1e-6, pctl(raw.snare.p.map((q) => eb(q.i + 1, 12, 19)), 0.8));
    raw.kick.all = raw.kick.p;
    raw.kick.p = raw.kick.p.filter((q) => {
      const e0 = Math.max(eb(q.i - 4, 0, 4), eb(q.i - 6, 0, 4)), e1 = eb(q.i + 2, 0, 4), e2 = Math.min(eb(q.i + 14, 0, 3), eb(q.i + 18, 0, 3)), click = eb(q.i + 1, 9, 18) / (eb(q.i - 4, 9, 18) + refHi * 0.02);
      q.decay = e2 / (e1 + 1e-9); q.rise = e1 / (e0 + refLow * 0.05); q.low = e1 / refLow;
      q.click = click; return q.low > 0.2 && (o.stem || q.rise > 1.1) && (o.stem || q.decay < 0.85 || click > 2.2);
    });
    const near = (list, i, w) => list.find((q) => Math.abs(q.i - i) <= w);
    raw.snare.p = raw.snare.p.filter((q) => { const h = eb(q.i + 1, 12, 19) / refHi, body = eb(q.i + 1, 4, 9), kk = near(raw.kick.p, q.i, 2); q.noise = h; return h > 0.16 && body > 0 && !(kk && q.v < raw.snare.top * 0.5); });
    raw.snare.p.forEach((q) => { q.n = noiseAt(x, sr, q.t); });
    { // малый — шум во всей полосе: есть и верх (7–14 кГц), и середина; одна бочка — почти только низ
      const like = raw.snare.p.filter((q) => q.n.top > 0.35 * q.n.mid && q.n.low < 3 * q.n.mid), rm = pctl(like.map((q) => q.n.mid), 0.6) || 1e-6;
      raw.snare.p = raw.snare.p.filter((q) => { q.v2 = q.n.mid / rm; return q.n.top > 0.32 * q.n.mid && q.v2 > 0.3 && !(q.n.low > 3.2 * q.n.mid && q.v2 < 0.6) && q.n.top < 6 * q.n.mid; });
    }
    { // бочка в одном треке звучит одинаково: чужое (бас, малый с низом) не похоже на её «отпечаток»
      const P = raw.kick.p, sig = (i) => { const v = new Float32Array(NB); let s = 0; for (let b = 0; b < NB; b++) { const d = Math.max(0, Math.max(Y[clamp(i + 1, 0, F - 1) * NB + b], Y[clamp(i + 2, 0, F - 1) * NB + b]) - Y[clamp(i - 3, 0, F - 1) * NB + b]); v[b] = Math.sqrt(d); s += d; } s = Math.sqrt(s) || 1; for (let b = 0; b < NB; b++) v[b] /= s; return v; };
      if (P.length > 12) {
        P.forEach((q) => { q.s = sig(q.i); });
        const T = new Float32Array(NB), top = P.slice().sort((a, b) => b.v - a.v).slice(0, Math.ceil(P.length * 0.4)); for (let b = 0; b < NB; b++) T[b] = median(top.map((q) => q.s[b])); let z = 0; for (let b = 0; b < NB; b++) z += T[b] * T[b]; z = Math.sqrt(z) || 1;
        P.forEach((q) => { let d = 0; for (let b = 0; b < NB; b++) d += q.s[b] * T[b] / z; q.sim = d; });
        const m = median(top.map((q) => q.sim));
        // оценка: похожесть, сила низа, короткий спад и щелчок — вместе, а не по одному
        P.forEach((q) => { q.z = clamp(4 * (q.sim - m + 0.1), -0.3, 0.4) + 1.6 * (Math.min(1.1, q.low) - 0.6) + 2.4 * (0.5 - q.decay) + 0.15 * clamp(q.click - 1.5, 0, 2); });
        raw.kick.p = P.filter((q) => q.z > 0);
      }
    }
    if (o.stem) splitKit(raw, Y, F, NB);
    // тарелка в момент малого и бочки — только если явно сильнее их собственного верха
    raw.hat.p = raw.hat.p.filter((q) => { const s = near(raw.snare.p, q.i, 2); return !(s && q.v < raw.hat.top * 0.9); });
    // бочка: точное время — по щелчку и общему росту рядом (низ в длинном окне запаздывает)
    const sum = new Float32Array(F); for (let f = 0; f < F; f++) { let q = 0; for (let b = 5; b < NB; b++) q += G[f * NB + b]; sum[f] = q; }
    raw.kick.p.forEach((q) => { let bi = -1, bv = 0.12; for (let k = q.i - 4; k <= q.i + 2; k++) if (k > 0 && k < F - 1 && sum[k] > bv && sum[k] >= sum[k - 1] && sum[k] >= sum[k + 1]) { bv = sum[k]; bi = k; } if (bi >= 0) q.t = bi * 1000 / FPS; });
    const vel = (q, top) => Math.round(clamp(100 * Math.pow(q.v / (top * 1.15), 0.8), 8, 100));
    const conf = (q, top) => Math.round(clamp(40 + 60 * (q.v / top - 0.2) / 0.6, 20, 100));
    Object.keys(cfg).forEach((k) => { res[k] = raw[k].p.map((q) => [Math.max(0, Math.round(q.t)), 60, vel(q, raw[k].top), -1, conf(q, raw[k].top)]); });
    // томы: удар в 80–330 Гц без верха малого и без низа бочки (только по дорожке барабанов — в смеси это часто бас и гитара)
    res.tom = [];
    if (o.stem) { const a = act1(3), p = peaks(a, F, { gap: 8, k: 2.5, floor: 0.15 }), top = Math.max(pctl(p.map((q) => q.v), 0.9), 0.3); p.forEach((q) => { if (q.v > top * 0.45 && !near(raw.kick.p, q.i, 3) && !near(raw.snare.p, q.i, 3) && eb(q.i + 2, 3, 7) > 0.35 * refLow) res.tom.push([Math.round(q.t), 120, vel(q, top), -1, 60]); }); }
    // крэш: верх (от 4 кГц) вырос и долго не гаснет
    res.cym = [];
    const hi = new Float32Array(F); for (let f = 0; f < F; f++) hi[f] = eb(f, 16, NB);
    const hs = pctl(hi, 0.9) || 1e-6;
    let lastC = -1e9;
    raw.snare.p.concat(raw.kick.p, raw.hat.p).slice().sort((p, q) => p.i - q.i).forEach((q) => {
      if (q.i - lastC < 60) return;
      let b = 0, a = 0; for (let k = 5; k < 35; k++) b += hi[Math.max(0, q.i - k)]; for (let k = 15; k < 60; k++) a += Math.min(hi[Math.min(F - 1, q.i + k)], hs * 2); b /= 30; a /= 45;
      let mn = 1e9; for (let k = 12; k < 45; k++) mn = Math.min(mn, hi[Math.min(F - 1, q.i + k)]);
      if (a > 0.35 * hs && a > 2.7 * b && mn > 0.18 * hs && hi[Math.min(F - 1, q.i + 1)] > 0.6 * hs) { lastC = q.i; res.cym.push([Math.round(q.t), 1200, Math.round(clamp(60 + 40 * (a / hs - 0.35), 40, 100)), -1, Math.round(clamp(30 * a / b, 40, 100))]); }
    });
    if (o.hits) { // удары — от нейросети, сила — по звуку барабанной дорожки
      const q = pickHits(o.hits), band = { kick: [0, 4], snare: [4, 19], hat: [16, NB], tom: [3, 7], cym: [16, NB] }, dur = { tom: 120, cym: 1200 }, k = FPS / (o.hits.fps || 100);
      Object.keys(q).forEach((n) => { const e = q[n].map(([i]) => { let m = 0; for (let z = 0; z <= 3; z++) m = Math.max(m, eb(Math.round(i * k) + z, band[n][0], band[n][1])); return m; }), top = pctl(e, 0.85) || 1; res[n] = q[n].map(([i, a], x) => [Math.round(i * 1000 / (o.hits.fps || 100)), dur[n] || 60, Math.round(clamp(100 * Math.pow(e[x] / (top * 1.15), 0.8), 8, 100)), -1, Math.round(clamp(40 + 75 * a, 40, 100))]); });
    }
    // общая огибающая атак для долей
    const odf = new Float32Array(F);
    for (let f = 0; f < F; f++) { let s = 0; for (let b = 0; b < NB; b++) s += G[f * NB + b] * (b < 5 ? 1.6 : 1); odf[f] = s; }
    return { ev: res, odf, act: A, bands: D, ref, raw };
  }

  // удары из ответа нейросети (ADTOF: бочка, малый, томы, хай-хэт, тарелки — уверенность в каждом кадре) → [[кадр, уверенность]…].
  // Пороги подобраны на настоящих записях (16, Свет-11): доля от уверенных ударов самого трека. «hat» — хай-хэт и райд вместе; «cym» — крэш: тарелка, перед которой 0,4 с не было другой
  function pickHits(h) {
    const fps = h.fps || 100, pk = (a, th) => { const p = []; for (let i = 0; i < a.length; i++) if (a[i] >= th && a[i] >= (i ? a[i - 1] : -1) && a[i] > (i + 1 < a.length ? a[i + 1] : -1)) { const q = p[p.length - 1]; if (q && i - q[0] < 2) { if (a[i] > q[1]) p[p.length - 1] = [i, a[i]]; } else p.push([i, a[i]]); } return p; };
    const rel = (a, k, lo) => { const p = pk(a, 0.05), top = p.length ? pctl(p.map((q) => q[1]), 0.9) : 1; return pk(a, Math.max(lo, k * top)); };
    const [k, s, t, hh, cy] = h.act, out = { kick: rel(k, 0.25, 0.1), snare: rel(s, 0.35, 0.1), tom: pk(t, 0.32) }, near = pk(cy, 0.15); let j = 0, last = -1e9;
    const m = rel(hh, 0.25, 0.05).concat(pk(cy, 0.25)).sort((x, y) => x[0] - y[0]), hat = []; m.forEach((q) => { const z = hat[hat.length - 1]; if (z && q[0] - z[0] < 3) { if (q[1] > z[1]) hat[hat.length - 1] = q; } else hat.push(q); }); out.hat = hat;
    out.cym = pk(cy, 0.3).filter((q) => { while (j < near.length && near[j][0] < q[0]) last = near[j++][0]; return q[0] - last >= 0.4 * fps; });
    return out;
  }

  // ---------- 2. доли: темп меняется, цепочка — лучшая по всему треку ----------
  function smoothArr(a, r) { const n = a.length, o = new Float32Array(n), p = new Float64Array(n + 1); for (let i = 0; i < n; i++) p[i + 1] = p[i] + a[i]; for (let i = 0; i < n; i++) { const l = Math.max(0, i - r), h = Math.min(n, i + r + 1); o[i] = (p[h] - p[l]) / (h - l); } return o; }
  function beatTrack(odf, act) {
    const F = odf.length;
    if (F < 300) return { beats: [], bpm: 0 };
    const base = smoothArr(odf, 60), e = new Float32Array(F);
    let sd = 0; for (let i = 0; i < F; i++) { e[i] = Math.max(0, odf[i] - base[i]); sd += e[i] * e[i]; } sd = Math.sqrt(sd / F) || 1;
    for (let i = 0; i < F; i++) e[i] = Math.min(4, e[i] / sd);
    const es = new Float32Array(F); for (let i = 2; i < F - 2; i++) es[i] = 0.1 * e[i - 2] + 0.25 * e[i - 1] + 0.3 * e[i] + 0.25 * e[i + 1] + 0.1 * e[i + 2];
    // темпограмма: окна 8 с через 1 с, сдвиги 28…120 кадров (50–214 уд/мин)
    const lo = 28, hi = 120, W = Math.min(800, F), st = 100, T = Math.max(1, Math.ceil((F - W) / st) + 1), S = hi - lo + 1, TG = [];
    for (let w = 0; w < T; w++) {
      const s = Math.min(F - W, w * st), r = new Float32Array(hi * 4 + 2);
      for (let lag = lo >> 1; lag < r.length && lag < W * 0.75; lag++) { let q = 0; for (let i = s + lag; i < s + W; i++) q += es[i] * es[i - lag]; r[lag] = q / (W - lag); }
      let z = 1e-9; for (let i = s; i < s + W; i++) z += es[i] * es[i]; z /= W;
      const row = new Float32Array(S);
      const pk = (x) => { const c = Math.round(x); return Math.max(r[c - 1] || 0, r[c] || 0, r[c + 1] || 0); };
      for (let k = 0; k < S; k++) { const lag = lo + k; const v = (r[lag] + 0.5 * pk(lag * 2) + 0.35 * pk(lag * 4) + 0.25 * pk(lag * 3)) / z / 2.1; row[k] = v * Math.exp(-0.5 * Math.pow(Math.log2(6000 / lag / 118) / 0.75, 2)); }
      TG.push(row);
    }
    // путь темпа: плавно, скачок — дорого
    let C = TG[0].slice(), back = [];
    for (let w = 1; w < T; w++) {
      const N = new Float32Array(S), B = new Int16Array(S); let gm = -1e9, gi = 0; for (let k = 0; k < S; k++) if (C[k] > gm) { gm = C[k]; gi = k; }
      for (let k = 0; k < S; k++) { let b = gm - 0.55, bi = gi; for (let d = -3; d <= 3; d++) { const q = k + d; if (q < 0 || q >= S) continue; const v = C[q] - 0.03 * d * d; if (v > b) { b = v; bi = q; } } N[k] = b + TG[w][k]; B[k] = bi; }
      C = N; back.push(B);
    }
    let k = 0; for (let i = 1; i < S; i++) if (C[i] > C[k]) k = i;
    const path = new Array(T); for (let w = T - 1; w >= 0; w--) { path[w] = lo + k; if (w) k = back[w - 1][k]; }
    const lagAt = (f) => { const x = clamp((f - W / 2) / st, 0, T - 1), i = Math.floor(x), p = path[i], q = path[Math.min(T - 1, i + 1)]; return Math.abs(p - q) > 6 ? (x - i < 0.5 ? p : q) : p + (q - p) * (x - i); };
    const chain = (mul) => { // лучшая цепочка (Эллис): удар рядом с долей + ровный шаг
      const best = new Float32Array(F), prev = new Int32Array(F).fill(-1);
      for (let i = 0; i < F; i++) {
        const P = lagAt(i) * mul, a = Math.max(0, Math.floor(i - P * 1.9)), z = Math.floor(i - P * 0.55); let b = -1e9, bi = -1;
        for (let j = a; j <= z; j++) { const l = Math.log2((i - j) / P), v = best[j] - 55 * l * l; if (v > b) { b = v; bi = j; } }
        best[i] = es[i] * 1.0 + (bi >= 0 && b > 0 ? b : 0); prev[i] = b > 0 ? bi : -1;
      }
      let i = F - 1; for (let j = Math.max(0, F - 200); j < F; j++) if (best[j] > best[i]) i = j;
      const out = []; while (i >= 0) { out.push(i); i = prev[i]; } out.reverse();
      return out;
    };
    // октава темпа: где бочка и малый чередуются через долю — там и доля
    const kAt = (list, i, w) => { let m = 0; for (let j = Math.max(0, i - w); j <= Math.min(F - 1, i + w); j++) m = Math.max(m, list[j]); return m; };
    const kt = pctl(act.kick, 0.985) || 1, sn = pctl(act.snare, 0.985) || 1;
    function backbeat(b) { if (b.length < 16) return 0; const v = b.map((i) => [Math.min(1, kAt(act.kick, i, 4) / kt), Math.min(1, kAt(act.snare, i, 4) / sn)]); let bs = 0; for (const o2 of [0, 1]) { let s = 0, c = 0; for (let i = o2; i + 1 < v.length; i += 2) { s += v[i][0] * (1 - v[i][1]) * (v[i + 1][1]); c++; } bs = Math.max(bs, s / c); } return bs; }
    const mLag = median(path), cand = [1, 2, 0.5, 1.5, 2 / 3].filter((m) => mLag * m <= 105 && mLag * m >= 30), noDrums = act.drums < 0.5; // ударов меньше одного в две секунды
    let beats = null, bestS = -1;
    // насколько удары и ноты ложатся на доли и их половины
    const fit = (b) => { let on = 0, all = 1e-6; for (let i = 0; i < F; i++) all += es[i]; for (let i = 0; i + 1 < b.length; i++) for (const q of [0, 0.5]) { const c = Math.round(b[i] + (b[i + 1] - b[i]) * q); for (let j = Math.max(0, c - 2); j <= Math.min(F - 1, c + 2); j++) on += es[j]; } return on / all; };
    cand.forEach((m) => {
      const b = chain(m), P = mLag * m, bpm = 6000 / P, odd = m === 1.5 || m === 2 / 3, c0 = noDrums ? 80 : 118;
      const s = (noDrums ? 0 : 1.1 * backbeat(b)) + (m === 1 ? 0.12 : 0) - (odd ? 0.12 : 0) + 1.0 * (fit(b) - 10 / P) + (noDrums ? 0.6 : 0.25) * Math.exp(-0.5 * Math.pow(Math.log2(bpm / c0) / 0.6, 2));
      if (s > bestS) { bestS = s; beats = b; }
    });
    // точнее кадра и плавнее: каждая доля — к пику рядом, потом слегка к соседям
    const t = beats.map((i) => { const A = es[i - 1] || 0, B = es[i], C2 = es[i + 1] || 0, d = A - 2 * B + C2; return (i + (d < 0 ? clamp(0.5 * (A - C2) / d, -0.5, 0.5) : 0)) * 1000 / FPS; });
    const sm = t.map((x, i) => (i > 1 && i < t.length - 2 ? 0.5 * x + 0.5 * (0.5 * (t[i - 1] + t[i + 1]) * 0.6 + 0.5 * (t[i - 2] + t[i + 2]) * 0.4) : x));
    return { beats: sm.map((x, i) => (Math.abs(x - t[i]) < 25 ? x : t[i])), bpm: beats.length > 2 ? 60000 / median(t.slice(1).map((x, i) => x - t[i])) : 0 };
  }
  // доли от нейросети верны, но с шагом 20 мс: притянуть к настоящим атакам рядом; нет атаки — сдвиг соседей
  function snapBeats(t, odf) {
    const F = odf.length, base = smoothArr(odf, 40), d = t.map((x) => { const c = x / 10; let bi = -1, bv = 0; for (let i = Math.max(1, Math.round(c) - 4); i <= Math.min(F - 2, Math.round(c) + 4); i++) { const v = (odf[i] - base[i]) * (1 - 0.06 * Math.abs(i - c)); if (odf[i] >= odf[i - 1] && odf[i] >= odf[i + 1] && v > bv) { bv = v; bi = i; } } if (bi < 0 || odf[bi] < 1.6 * base[bi]) return null; const A = odf[bi - 1], B = odf[bi], C = odf[bi + 1], q = A - 2 * B + C; return (bi + (q < 0 ? clamp(0.5 * (A - C) / q, -0.5, 0.5) : 0)) * 10 - x; });
    return t.map((x, i) => { const near = []; for (let k = i - 4; k <= i + 4; k++) if (d[k] != null) near.push(d[k]); const m = near.length ? median(near) : 0; return x + (d[i] != null && Math.abs(d[i] - m) < 18 ? d[i] : m); }).filter((x, i, a) => !i || x > a[i - 1] + 100);
  }
  // такт: 3 или 4 доли и где первая — по бочке, малому, смене аккорда и баса
  function meterOf(beats, feat) {
    const B = beats.length; if (B < 12) return { meter: 4, bars: beats.map((_, i) => i).filter((i) => i % 4 === 0) };
    const nz = (a) => { const m = mean(a), s = Math.sqrt(mean(a.map((v) => (v - m) * (v - m)))) || 1; return a.map((v) => clamp((v - m) / s, -2, 3)); };
    const k = nz(feat.kick), s = nz(feat.snare), h = nz(feat.harm), b = nz(feat.bass), c = nz(feat.cym), a = k.map((v, i) => 0.6 * v - 0.7 * s[i] + 1.1 * h[i] + 0.7 * b[i] + 0.8 * c[i]);
    let best = { v: -1e9 };
    for (const m of [4, 3]) {
      // путь: фаза такта почти не меняется, сбой стоит дорого
      const S = m; let C = new Float32Array(S), back = [];
      for (let i = 0; i < B; i++) { const N = new Float32Array(S), P = new Int8Array(S); let gm = -1e9, gi = 0; for (let q = 0; q < S; q++) if (C[q] > gm) { gm = C[q]; gi = q; } for (let q = 0; q < S; q++) { const p = (q + S - 1) % S; let v = C[p], pi = p; if (gm - 7 > v) { v = gm - 7; pi = gi; } N[q] = v + (q === 0 ? a[i] : -a[i] / (S - 1)) + (m === 4 && q === 2 ? 0.25 * k[i] - 0.25 * s[i] : 0); P[q] = pi; } C = N; back.push(P); }
      let q = 0; for (let i = 1; i < S; i++) if (C[i] > C[q]) q = i;
      const v = C[q] / B * (m === 3 ? 0.8 : 1), ph = new Array(B); for (let i = B - 1; i >= 0; i--) { ph[i] = q; q = back[i][q]; }
      if (v > best.v) best = { v, meter: m, bars: ph.map((x, i) => (x === 0 ? i : -1)).filter((i) => i >= 0) };
    }
    return best;
  }

  // ---------- 3. высота: сумма гармоник по полутонам ----------
  const PMIN = 24, PMAX = 100, BINS = 3; // от C1 до E7, три деления на полутон
  async function pitchMap(x, sr, tick) {
    const hop = sr / 50, n = sr > 30000 ? 8192 : 4096, NP = (PMAX - PMIN) * BINS, F = Math.floor(x.length / hop) + 1, M = new Float32Array(F * NP);
    const lo = new Float32Array(NP + 1); for (let i = 0; i <= NP; i++) lo[i] = 440 * Math.pow(2, (PMIN + (i - 0.5) / BINS - 69) / 12) * n / sr;
    await stft(x, n, hop, (f, m) => {
      for (let i = 0; i < NP; i++) { const a = lo[i], b = lo[i + 1]; let v; if (b - a < 1.2) { const c = (a + b) / 2, k = Math.floor(c), z = c - k; v = m[k] * (1 - z) + (m[k + 1] || 0) * z; } else { v = 0; for (let k = Math.ceil(a); k < b && k < m.length; k++) if (m[k] > v) v = m[k]; } M[f * NP + i] = v; }
    }, tick);
    return { M, F, NP };
  }
  // убрать удары: медиана во времени (ноты длинные, удары короткие) и общий фон спектра
  function harmonicOnly({ M, F, NP }) {
    const O = new Float32Array(M.length), w = new Float32Array(5);
    for (let i = 0; i < NP; i++) for (let f = 0; f < F; f++) { for (let k = -2; k <= 2; k++) w[k + 2] = M[clamp(f + k, 0, F - 1) * NP + i]; // сортировка пяти чисел
      for (let a = 1; a < 5; a++) { const v = w[a]; let b = a - 1; while (b >= 0 && w[b] > v) { w[b + 1] = w[b]; b--; } w[b + 1] = v; }
      O[f * NP + i] = Math.min(M[f * NP + i] * 1.0, w[2] * 1.15); }
    for (let f = 0; f < F; f++) { // только пики по высоте: вычесть среднее соседей (±2 полутона)
      const row = O.subarray(f * NP, f * NP + NP), pre = new Float64Array(NP + 1); for (let i = 0; i < NP; i++) pre[i + 1] = pre[i] + row[i];
      const r = 2 * BINS, src = Float32Array.from(row); for (let i = 0; i < NP; i++) { const a = Math.max(0, i - r), b = Math.min(NP, i + r + 1); row[i] = Math.max(0, src[i] - 1.1 * (pre[b] - pre[a]) / (b - a)); }
    }
    return { M: O, F, NP };
  }
  // линия: самая сильная высота в [p0, p1] с плавным путём; → {p: Float32Array (0 — молчит), s: сила}
  function line(H, p0, p1, o) {
    const { M, F, NP } = H, a0 = (p0 - PMIN) * BINS, S = (p1 - p0) * BINS + 1, harm = [], NH = o.harm || 8;
    for (let h = 1; h <= NH; h++) harm.push([Math.round(12 * Math.log2(h) * BINS), Math.pow(h === 1 ? o.w1 || 1 : 0.84, h === 1 ? 1 : h - 1)]);
    const E = new Float32Array(F * S), mx = new Float32Array(F);
    for (let f = 0; f < F; f++) for (let i = 0; i < S; i++) {
      let s = 0, cnt = 0; for (const [d, w] of harm) { const q = a0 + i + d; if (q >= NP) break; const v = Math.max(M[f * NP + q], 0.8 * (M[f * NP + q - 1] || 0), 0.8 * (M[f * NP + q + 1] || 0)); s += w * Math.sqrt(v); if (v > 1e-4) cnt++; }
      if (o.own) { // своя основа должна быть не слабее обертонов: иначе это октава или квинта ниже настоящей ноты
        const g = (d) => Math.max(M[f * NP + a0 + i + d] || 0, M[f * NP + a0 + i + d - 1] || 0, M[f * NP + a0 + i + d + 1] || 0), z = Math.max(g(12 * BINS), g(19 * BINS), g(24 * BINS)); s *= 1 - o.own + o.own * Math.min(1, 1.2 * g(0) / (z + 1e-9)); }
      s *= 1 - (o.lowPen || 0) * (1 - i / S); // чуть предпочесть верхнюю из двух октав (мелодия) или нижнюю (бас: отрицательное)
      E[f * S + i] = s; if (s > mx[f]) mx[f] = s;
    }
    const ref = pctl(mx, 0.9) || 1e-6, un = (o.voice || 0.38) * ref, MJ = 4 * BINS;
    let C = new Float32Array(S + 1); const back = new Int16Array(F * (S + 1));
    for (let f = 0; f < F; f++) {
      const N = new Float32Array(S + 1); let gm = -1e9, gi = S; for (let i = 0; i <= S; i++) if (C[i] > gm) { gm = C[i]; gi = i; }
      const jump = 0.55 * ref;
      for (let i = 0; i < S; i++) { let b = gm - jump, bi = gi; for (let d = -2; d <= 2; d++) { const q = i + d; if (q < 0 || q >= S) continue; const v = C[q] - 0.04 * ref * d * d; if (v > b) { b = v; bi = q; } } if (C[S] - 0.3 * ref > b) { b = C[S] - 0.3 * ref; bi = S; } N[i] = b + E[f * S + i]; back[f * (S + 1) + i] = bi; }
      let b = C[S], bi = S; if (gm - 0.3 * ref > b) { b = gm - 0.3 * ref; bi = gi; } N[S] = b + un; back[f * (S + 1) + S] = bi;
      const z = Math.max(...N); for (let i = 0; i <= S; i++) N[i] -= z; C = N;
    }
    void MJ;
    let k = 0; for (let i = 1; i <= S; i++) if (C[i] > C[k]) k = i;
    const p = new Float32Array(F), s = new Float32Array(F); for (let f = F - 1; f >= 0; f--) { if (k < S) { p[f] = p0 + k / BINS; s[f] = E[f * S + k] / ref; } k = back[f * (S + 1) + k]; }
    return { p, s, ref };
  }
  // линия → ноты: новая нота — смена высоты на полтона и больше или новая атака; on — огибающая атак этой полосы (100/с)
  function notesOf(L, on, o) {
    const F = L.p.length, out = [], ms = 20; let st = -1, buf = [];
    const thr = on ? pctl(on, 0.93) : 0, flush = (e) => { if (st >= 0 && (e - st) * ms >= (o.minMs || 70)) { const p = median(buf.map((x) => x[0])); let v = 0; buf.forEach((x) => { v = Math.max(v, x[1]); }); out.push([st * ms, (e - st) * ms, v, Math.round(p), buf.length]); } st = -1; buf = []; };
    for (let f = 0; f < F; f++) {
      const p = L.p[f];
      if (!p) { flush(f); continue; }
      if (st >= 0) {
        const m = median(buf.slice(-5).map((x) => x[0]));
        const nx = f + 1 < F ? L.p[f + 1] : 0;
        if (Math.abs(p - m) > 0.6 && Math.abs(nx - m) > 0.6) flush(f);
        else if (on && f - st > 5) { const i = f * 2; const v = on[i] || 0; if (v > thr && v >= (on[i - 1] || 0) && v >= (on[i + 1] || 0) && v >= (on[i - 2] || 0) && v >= (on[i + 2] || 0) && !(o.mask && o.mask[f])) flush(f); }
      }
      if (st < 0) st = f;
      buf.push([p, L.s[f]]);
    }
    flush(F);
    // начало — к ближайшей атаке (±60 мс): высота в длинном окне появляется раньше или позже удара
    if (on) out.forEach((n) => { const c = Math.round(n[0] / 10); let bi = -1, bv = thr * 0.5; for (let i = Math.max(1, c - 6); i <= Math.min(on.length - 2, c + 7); i++) if (on[i] > bv && on[i] >= on[i - 1] && on[i] >= on[i + 1]) { bv = on[i]; bi = i; } if (bi >= 0) { const e = n[0] + n[1]; n[0] = bi * 10; n[1] = Math.max(50, e - n[0]); } });
    const top = pctl(out.map((n) => n[2]), 0.9) || 1;
    return out.filter((n) => n[2] > top * (o.min || 0.3)).map((n) => [Math.round(n[0]), Math.round(n[1]), Math.round(clamp(100 * n[2] / top / 1.05, 10, 100)), n[3], Math.round(clamp(35 + 65 * (n[2] / top - 0.3) + Math.min(15, n[4]), 20, 100))]);
  }
  // цветность (12 нот) по кадрам
  function chroma(H, p0, p1) { const { M, F, NP } = H, C = new Float32Array(F * 12); for (let f = 0; f < F; f++) for (let p = p0; p < p1; p++) { const i = (p - PMIN) * BINS; let v = 0; for (let k = -1; k <= 1; k++) v = Math.max(v, M[f * NP + i + k] || 0); C[f * 12 + (p % 12)] += Math.sqrt(v); } return C; }

  // ---------- 4. аккорды, тональность ----------
  const CUT = [0.7, 1.4];
  const TRI = []; for (let r = 0; r < 12; r++) { TRI.push([r, (r + 4) % 12, (r + 7) % 12, 1]); TRI.push([r, (r + 3) % 12, (r + 7) % 12, 0]); }
  function avgChroma(C, t0, t1) { const a = clamp(Math.round(t0 / 20), 0, C.length / 12 - 1), b = clamp(Math.round(t1 / 20), a + 1, C.length / 12), o = new Float32Array(12); for (let f = a; f < b; f++) for (let i = 0; i < 12; i++) o[i] += C[f * 12 + i]; let n = 0; for (let i = 0; i < 12; i++) n += o[i] * o[i]; n = Math.sqrt(n) || 1; const e = n / (b - a); for (let i = 0; i < 12; i++) o[i] /= n; return { v: o, e }; }
  function chords(CH, beats, len) {
    if (beats.length < 4) return [];
    const S = 24, obs = beats.map((t, i) => avgChroma(CH, t + 30, (beats[i + 1] || Math.min(len, t + 500)) - 10)), top = pctl(obs.map((o) => o.e), 0.9) || 1;
    let C = new Float32Array(S), back = [];
    obs.forEach((o) => { const N = new Float32Array(S), B = new Int8Array(S); let g = 0; for (let i = 1; i < S; i++) if (C[i] > C[g]) g = i; for (let i = 0; i < S; i++) { const T = TRI[i], s = (o.v[T[0]] * 1.1 + o.v[T[1]] + o.v[T[2]]) / 1.8, st = C[i], jm = C[g] - 0.42; N[i] = Math.max(st, jm) + s; B[i] = st >= jm ? i : g; } C = N; back.push(B); });
    let k = 0; for (let i = 1; i < S; i++) if (C[i] > C[k]) k = i; const seq = new Array(obs.length); for (let i = obs.length - 1; i >= 0; i--) { seq[i] = k; k = back[i][k]; }
    const out = []; for (let i = 0; i < seq.length; i++) { if (obs[i].e < top * 0.12) continue; const pr = out[out.length - 1]; if (pr && pr.c === seq[i] && i === pr.i1 + 1) { pr.i1 = i; pr.e = Math.max(pr.e, obs[i].e); } else out.push({ c: seq[i], i0: i, i1: i, e: obs[i].e }); }
    return out.map((x) => { const t = Math.round(beats[x.i0]); return [t, Math.round((beats[x.i1 + 1] || len) - t), Math.round(clamp(100 * x.e / top, 10, 100)), 60 + TRI[x.c][0], 70]; });
  }
  const KMAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], KMIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function keyOf(CH, bass) { const c = new Float32Array(12); let tot = 0; for (let i = 0; i < CH.length; i++) { c[i % 12] += CH[i]; tot += CH[i]; } let bs = 1; (bass || []).forEach((e) => { bs += e[1]; }); (bass || []).forEach((e) => { c[((e[3] % 12) + 12) % 12] += 0.5 * tot * e[1] / bs; }); const cor = (K, r) => { const mk = mean(K), mc = mean(c); let a = 0, b = 0, d = 0; for (let i = 0; i < 12; i++) { const x = K[i] - mk, y = c[(i + r) % 12] - mc; a += x * y; b += x * x; d += y * y; } return a / Math.sqrt(b * d + 1e-12); }; let best = [-2, -1, '']; for (let r = 0; r < 12; r++) { const A = cor(KMAJ, r), B = cor(KMIN, r); if (A > best[0]) best = [A, r, 'major']; if (B > best[0]) best = [B, r, 'minor']; } return best[0] > 0.3 ? { tonic: best[1], mode: best[2] } : { tonic: -1, mode: '' }; }

  // ---------- 5. кривые ----------
  function norm(a, lo, hi) { const o = new Float32Array(a.length), d = Math.max(1e-9, hi - lo); for (let i = 0; i < a.length; i++) o[i] = clamp((a[i] - lo) / d, 0, 1); return o; }
  function curves(D, wide, ev, len) {
    const { Y, F, NB } = D, C = Math.ceil(len / 40) + 1, c = { loud: new Float32Array(C), low: new Float32Array(C), mid: new Float32Array(C), high: new Float32Array(C), bright: new Float32Array(C) };
    const wt = DE.slice(0, -1).map((f) => (f < 60 ? 0.35 : f < 150 ? 0.6 : f < 500 ? 0.8 : 1));
    for (let i = 0; i < C; i++) {
      let l = 0, lo = 0, md = 0, hi = 0, num = 0, den = 1e-9; const a = Math.min(F - 1, i * 4), b = Math.min(F, a + 4);
      for (let f = a; f < b; f++) for (let k = 0; k < NB; k++) { const v = Y[f * NB + k], e = v * v; l += e * wt[k] * wt[k]; if (k < 5) lo += e; else if (k < 14) md += e; else hi += e; num += v * k; den += v; }
      const n = Math.max(1, b - a), dB = (x) => 10 * Math.log10(x / n + 1e-9); c.loud[i] = dB(l); c.low[i] = dB(lo); c.mid[i] = dB(md); c.high[i] = dB(hi); c.bright[i] = l / n > 1e-7 ? num / den : 0;
    }
    const out = {}, topL = pctl(c.loud, 0.97);
    // тихий трек не раздувается до громкого: шкала — от «самого громкого места» вниз на 30 дБ
    out.loud = norm(c.loud, topL - 30, topL); ['low', 'mid', 'high'].forEach((k) => { const t = pctl(c[k], 0.96); out[k] = norm(c[k], Math.max(t - 28, topL - 55), Math.max(t, topL - 30)); });
    const br = Array.from(c.bright).filter((v) => v > 0); out.bright = norm(c.bright, pctl(br, 0.05), pctl(br, 0.97));
    // плотность ударов и нот в секунду (окно 2 с)
    const dens = new Float32Array(C); ['kick', 'snare', 'hat', 'bass', 'lead', 'vocal'].forEach((k) => (ev[k] || []).forEach((e) => { const i = Math.round(e[0] / 40); if (i < C) dens[i] += (k === 'hat' ? 0.4 : 1) * e[2] / 100; }));
    const d2 = smoothArr(dens, 25), dn = norm(d2, 0, pctl(d2, 0.95) || 1), sl = smoothArr(out.loud, 20), lw = smoothArr(out.low, 20), sb = smoothArr(out.bright, 25);
    const en = new Float32Array(C); for (let i = 0; i < C; i++) en[i] = 0.42 * sl[i] + 0.24 * lw[i] + 0.24 * dn[i] + 0.1 * sb[i];
    out.energy = norm(en, Math.min(pctl(en, 0.03), 0.25), pctl(en, 0.97));
    // напряжение: верх и плотность растут за последние 4–8 с
    const hs = smoothArr(out.high, 25), tn = new Float32Array(C); for (let i = 0; i < C; i++) { const p = Math.max(0, i - 150); tn[i] = Math.max(0, hs[i] - hs[p]) * 0.6 + Math.max(0, dn[i] - dn[p]) * 0.5 + Math.max(0, sb[i] - sb[p]) * 0.5; } out.tension = smoothArr(tn, 12);
    if (wide) out.wide = wide(C);
    return { out, raw: c, dens: dn, topL };
  }

  // ---------- 6. части ----------
  // ответы сети All-In-One (windows/ai-core.js, parts) по тактам: насколько здесь граница и что это за часть
  // SongFormer (точные модели) — вторая сеть: её ответы складываются с первой (sfk — доля в виде части, sfs — вес границы, sfb — сдвиг)
  const NN = { wa: 1, wl: 0.08, bp: 1, wb: 0.8, c0: 4, min: 0.5, hi: 2, vote: 0.2, sfk: 0.7, sfs: 0.7, sfb: 0 }; // веса подобраны на настоящей музыке (tests/real-tune.js)
  function partNet(nn, starts, bEnd, sf, W) {
    const B = starts.length, K = nn.fn.length, fq = nn.fnFps || nn.fps, sec = new Float32Array(B), lp = Array.from({ length: K }, () => new Float32Array(B));
    for (let i = 0; i < B; i++) {
      const w = Math.min(900, 0.5 * (bEnd(i) - starts[i])), a = Math.max(0, Math.round((starts[i] - w) * nn.fps / 1000)), b = Math.min(nn.section.length - 1, Math.round((starts[i] + w) * nn.fps / 1000)); let m = -20; for (let f = a; f <= b; f++) m = Math.max(m, nn.section[f]); sec[i] = m;
      const x = Math.max(0, Math.floor(starts[i] * fq / 1000)), y = Math.max(x + 1, Math.min(nn.fn[0].length, Math.ceil(bEnd(i) * fq / 1000))), st = Math.max(1, Math.floor((y - x) / 20)); let n = 0;
      for (let f = x; f < y; f += st) { let s = 0, mx = -99; for (let k = 0; k < K; k++) mx = Math.max(mx, nn.fn[k][f]); for (let k = 0; k < K; k++) s += Math.exp(nn.fn[k][f] - mx); const l = mx + Math.log(s); for (let k = 0; k < K; k++) lp[k][i] += Math.max(-8, nn.fn[k][f] - l); n++; }
      for (let k = 0; k < K; k++) lp[k][i] /= n || 1;
    }
    // «начало» — это вступление, «конец» — финал, соло — проигрыш
    if (sf) { const q = partNet(sf, starts, bEnd).raw, k = W.sfk, z = new Float32Array(B).fill(-8), get = (r, n) => (r.names.includes(n) ? r.lp[r.names.indexOf(n)] : z), lse = (r, l) => { const o = new Float32Array(B); for (let i = 0; i < B; i++) o[i] = Math.log(l.reduce((v, n) => v + Math.exp(get(r, n)[i]), 0)); return o; }, me = { names: nn.names, lp }; // по видам: у сетей они называются по-разному
      const G = { start: null, end: null, intro: [['start', 'intro'], ['intro', 'silence']], outro: [['end', 'outro'], ['outro']], break: [['break'], ['silence']], bridge: [['bridge'], ['bridge']], inst: [['inst', 'solo'], ['inst', 'intchorus']], solo: null, verse: [['verse'], ['verse']], chorus: [['chorus'], ['chorus']] }, m = {}; Object.keys(G).forEach((n) => { if (!G[n]) return; const a = lse(me, G[n][0]), b = lse(q, G[n][1]); m[n] = a.map((v, i) => (1 - k) * v + k * b[i]); });
      nn.names.forEach((n, i) => { lp[i] = m[n] || z; }); for (let i = 0; i < B; i++) sec[i] = (1 - W.sfs) * sec[i] + W.sfs * (q.sec[i] + W.sfb); }
    const raw = { names: nn.names, lp, sec }; if (!nn.names.includes('start')) return { raw };
    const at = (n) => lp[nn.names.indexOf(n)], or = (...l) => { const q = l.map(at), o = new Float32Array(B); for (let i = 0; i < B; i++) o[i] = Math.log(q.reduce((s, v) => s + Math.exp(v[i]), 0)); return o; };
    const kinds = { intro: or('start', 'intro'), outro: or('end', 'outro'), break: at('break'), bridge: at('bridge'), solo: or('inst', 'solo'), verse: at('verse'), chorus: at('chorus') }, sum = {};
    Object.keys(kinds).forEach((k) => { const s = sum[k] = new Float64Array(B + 1); for (let i = 0; i < B; i++) s[i + 1] = s[i] + kinds[k][i]; });
    const best = (i, j) => { let v = -1e9, b = 'verse'; for (const k in sum) { const q = sum[k][j] - sum[k][i]; if (q > v) { v = q; b = k; } } return [b, v]; };
    // вид части; одинаковая музыка (одна буква) голосует вместе — кроме вступления и финала
    const kind = (l, m, vote) => { let v = -1e9, b = 'verse'; const of = (k, [i, j]) => (sum[k][j] - sum[k][i]) / (j - i); for (const k in sum) { let q = of(k, l); if (m.length && k !== 'intro' && k !== 'outro') q = (q + vote * m.reduce((s, x) => s + of(k, x), 0)) / (1 + vote * m.length); if (q > v) { v = q; b = k; } } return b; };
    return { sec, best, kind };
  }
  function structure(o) { // o: {beats, bars, meter, len, cv, CH, ev, nn}
    const { beats, bars, len, cv, CH, ev } = o;
    const starts = bars.map((i) => beats[i]).filter((t) => t < len - 300); if (starts.length < 4) return { parts: [{ t: 0, end: len, kind: 'verse', label: 'A', energy: 60, rep: 0 }], moments: [], phrases: [] };
    const B = starts.length, bEnd = (i) => (i + 1 < B ? starts[i + 1] : Math.min(len, starts[i] + (starts[i] - (starts[i - 1] || 0)))), at = (c, a, b) => { const x = Math.max(0, Math.round(a / 40)), y = Math.max(x + 1, Math.min(c.length, Math.round(b / 40))); let s = 0; for (let k = x; k < y; k++) s += c[k]; return s / (y - x); };
    const cnt = (k, a, b) => { let s = 0; const l = ev[k] || []; for (let i = Math.max(0, Score.last(l, a - 1, (e) => e[0]) + 1); i < l.length && l[i][0] < b; i++) s += l[i][2] / 100; return s; };
    const names = ['kick', 'snare', 'hat', 'bass', 'lead', 'vocal'], md = names.map((k) => Math.max(1, pctl(starts.map((t, i) => cnt(k, t, bEnd(i))), 0.8)));
    const X = starts.map((t, i) => { const e = bEnd(i), c = cv.out; const v = [2.2 * at(c.loud, t, e), 1.8 * at(c.low, t, e), 1.2 * at(c.mid, t, e), 1.5 * at(c.high, t, e), 1 * at(c.bright, t, e)]; names.forEach((k, j) => v.push((k === 'kick' || k === 'bass' ? 1.1 : 0.8) * Math.min(1.5, cnt(k, t, e) / md[j]))); return { v, h: avgChroma(CH, t, e).v }; });
    const dF = (p, q) => { let s = 0; for (let i = 0; i < p.length; i++) s += (p[i] - q[i]) * (p[i] - q[i]); return Math.sqrt(s); }, dH = (p, q) => { let s = 0; for (let i = 0; i < 12; i++) s += p[i] * q[i]; return 1 - s; };
    const avg = (a, b) => { const v = new Float32Array(X[0].v.length), h = new Float32Array(12); for (let i = a; i < b; i++) { X[i].v.forEach((x, k) => { v[k] += x / (b - a); }); X[i].h.forEach((x, k) => { h[k] += x / (b - a); }); } return { v, h }; };
    // границы: лучшее деление на куски, внутри которых такты похожи; цена границы — от «шума» самого трека, длина — охотнее по 4 и 8 тактов
    const dim = X[0].v.length, Z = X.map((x, i) => { const h = new Float32Array(12); let w = 0; for (let k = Math.max(0, i - 1); k <= Math.min(B - 1, i + 2); k++) { X[k].h.forEach((q, j) => { h[j] += q; }); w++; } const o2 = new Float32Array(dim + 12); o2.set(x.v); h.forEach((q, j) => { o2[dim + j] = 0.9 * q / w; }); return o2; });
    const DZ = dim + 12, S1 = [new Float64Array(DZ)], S2 = [0]; Z.forEach((z, i) => { const a = S1[i].slice(); let q = S2[i]; for (let k = 0; k < DZ; k++) { a[k] += z[k]; q += z[k] * z[k]; } S1.push(a); S2.push(q); });
    const cost = (i, j) => { let q = 0; const a = S1[i], b = S1[j]; for (let k = 0; k < DZ; k++) { const d = b[k] - a[k]; q += d * d; } return S2[j] - S2[i] - q / (j - i); };
    const nb = []; for (let i = 2; i < B; i++) { let q = 0; for (let k = 0; k < DZ; k++) { const d = Z[i][k] - Z[i - 2][k]; q += d * d; } nb.push(q); } const lam = CUT[0] + CUT[1] * median(nb);
    const hit = starts.map((t) => (cnt('cym', t - 90, t + 90) > 0.5 ? 0.25 : 0)), bestC = new Float64Array(B + 1).fill(1e18), from = new Int32Array(B + 1); bestC[0] = 0;
    const W = Object.assign({}, NN, o.w || {}), net = o.nn ? partNet(o.nn, starts, bEnd, o.sf, W) : null;
    if (net) for (let j = 1; j <= B; j++) for (let i = Math.max(0, j - 64); i < j; i++) { // граница там, где её слышит сеть; внутри части — один вид и похожие такты
      const n = j - i, edge = i === 0 || j === B, q = i ? W.bp - hit[i] - W.wb * clamp(net.sec[i] + W.c0, -4, W.hi) + (edge ? 0 : n % 4 === 0 ? 0 : n % 2 === 0 ? 0.2 * W.bp : 0.45 * W.bp) + (n < 4 && !edge ? W.min : 0) + (n < 2 ? 1 : 0) : 0, v = bestC[i] + W.wa * cost(i, j) / lam - W.wl * net.best(i, j)[1] + q; if (v < bestC[j]) { bestC[j] = v; from[j] = i; }
    } else for (let j = 1; j <= B; j++) for (let i = Math.max(0, j - 64); i < j; i++) { const n = j - i, edge = i === 0 || j === B, pen = lam * (1 - hit[i] + (edge ? 0 : n % 4 === 0 ? 0 : n % 2 === 0 ? 0.2 : 0.45) + (n < 4 && !edge ? 0.5 : 0) + (n < 2 ? 1 : 0)), v = bestC[i] + cost(i, j) + pen; if (v < bestC[j]) { bestC[j] = v; from[j] = i; } }
    const cuts = []; for (let j = B; j > 0; j = from[j]) cuts.push(from[j]); cuts.reverse();
    // одинаковые места — одна буква: похожи и состав, и порядок тактов
    const segs = cuts.map((a, i) => { const b = cuts[i + 1] || B; return { a, b, m: avg(a, b) }; });
    let next = 0; segs.forEach((s, i) => { let bi = -1, bd = 1e9; for (let j = 0; j < i; j++) { const q = segs[j], n = Math.min(s.b - s.a, q.b - q.a); let seq = 0; for (let k = 0; k < n; k++) seq += dH(X[s.a + k].h, X[q.a + k].h); const d = dF(s.m.v, q.m.v) + 0.9 * seq / n + 0.15 * Math.abs(Math.log2((s.b - s.a) / (q.b - q.a))); if (d < bd) { bd = d; bi = j; } } s.l = bd < 0.62 ? segs[bi].l : next++; });
    const E = segs.map((s) => at(cv.out.energy, starts[s.a], bEnd(s.b - 1))), low = segs.map((s) => 0.6 * at(cv.out.low, starts[s.a], bEnd(s.b - 1)) + 0.4 * s.m.v[5] / 1.65), hiE = Math.max(...E), loE = Math.min(...E, 0.55 * hiE), rel = E.map((e) => (e - loE) / Math.max(0.05, hiE - loE));
    const seen = {}, parts = segs.map((s, i) => ({ t: Math.round(i ? starts[s.a] : 0), end: Math.round(i + 1 < segs.length ? starts[segs[i + 1].a] : len), kind: 'verse', label: String.fromCharCode(65 + (s.l % 26)), energy: Math.round(E[i] * 100), rep: (seen[s.l] = (seen[s.l] == null ? -1 : seen[s.l]) + 1) }));
    const N = parts.length, moments = [], slope = (a, b) => { const c = cv.out, m = (a + b) / 2; return at(c.high, m, b) - at(c.high, a, m) + 0.7 * (at(cv.dens, m, b) - at(cv.dens, a, m)) + 0.5 * (at(c.bright, m, b) - at(c.bright, a, m)); };
    const bars1 = (i) => segs[i].b - segs[i].a, perBar = (k, i) => cnt(k, starts[segs[i].a], bEnd(segs[i].b - 1)) / bars1(i);
    // самая сильная буква среди громких — припев; если в неё входят сбросом — «сброс»
    const isRoll = (i) => i + 1 < N && perBar('snare', i) > 5 && perBar('kick', i) < 0.5 * perBar('kick', i + 1) && perBar('snare', i) > 1.5 * perBar('snare', i + 1);
    const loudL = {}; segs.forEach((s, i) => { if (rel[i] > 0.6 && !isRoll(i)) { const q = loudL[s.l] = loudL[s.l] || { e: 0, n: 0, k: 0 }; q.e += E[i] + (cnt('cym', starts[s.a] - 90, starts[s.a] + 90) > 0 ? 0.04 : 0) + 0.02 * s.m.v[9]; q.n++; q.k += perBar('kick', i); } });
    const keys = Object.keys(loudL), topL2 = keys.sort((x, y) => (loudL[y].e / loudL[y].n + 0.015 * Math.min(3, loudL[y].n)) - (loudL[x].e / loudL[x].n + 0.015 * Math.min(3, loudL[x].n)))[0];
    for (let i = 0; i < N; i++) {
      const p = parts[i], top = String(segs[i].l) === topL2 && rel[i] > 0.6, nx = i + 1 < N;
      if (isRoll(i) || (nx && rel[i + 1] - rel[i] > 0.18 && slope(p.t, p.end) > 0.12 && p.end - p.t < 40000)) p.kind = 'build';
      else if (i && top && loudL[segs[i].l].k / loudL[segs[i].l].n > 0.8 && ((low[i] - low[i - 1] > 0.2 && rel[i] - rel[i - 1] > 0.25) || parts[i - 1].kind === 'build')) p.kind = 'drop';
      else if (top && keys.length > 1) p.kind = 'chorus'; else if (i && rel[i] < 0.45 && nx) p.kind = 'break';
      if (net) { const k = net.kind([segs[i].a, segs[i].b], segs.filter((q, j) => j !== i && q.l === segs[i].l).map((q) => [q.a, q.b]), W.vote); p.jump = p.kind === 'drop'; if (p.kind === 'drop' && (k === 'chorus' || k === 'solo' || k === 'break')) { if (cnt('vocal', p.t, p.end) / bars1(i) > 0.5 * md[5]) p.kind = 'chorus'; } else if (p.kind !== 'build' || k === 'chorus') p.kind = k; }
    }
    // одинаковая музыка называется одинаково
    parts.forEach((p) => { if (p.kind === 'chorus' && parts.some((q) => q.label === p.label && q.kind === 'drop')) p.kind = 'drop'; });
    if (N > 2 && !net) { if (parts[0].kind !== 'build' && parts[0].kind !== 'drop' && (rel[0] < 0.6 || parts[0].end - parts[0].t < 14000)) parts[0].kind = 'intro'; if (rel[N - 1] < 0.6 || parts[N - 1].label === parts[0].label && parts[0].kind === 'intro') parts[N - 1].kind = 'outro'; }
    // моменты: сброс, нарастание перед ним, паузы, сбивки
    for (let i = 1; i < N; i++) {
      const p = parts[i], jump = rel[i] - rel[i - 1], jl = low[i] - low[i - 1];
      if ((p.kind === 'drop' || p.jump) && ((parts[i - 1].kind !== 'drop' && !parts[i - 1].jump) || jump > 0.2)) { // припев, в который входят скачком, — тоже сброс
        moments.push({ t: p.t, dur: 0, kind: 'drop', v: Math.round(clamp(55 + 60 * jump, 50, 100)), conf: Math.round(clamp(50 + 100 * jl, 50, 100)) });
        // где началось нарастание: идём назад, пока верх и плотность ниже
        const q = parts[i - 1], from = Math.max(q.t, p.t - 16500); let t0 = q.t;
        if (q.kind === 'build' && q.t < from) { const bs = starts.filter((t) => t >= from && t < p.t - 1500); let bv = -1e9; bs.forEach((t) => { const v = slope(t, p.t); if (v > bv) { bv = v; t0 = t; } }); if (!bs.length) t0 = from; }
        else if (q.kind !== 'build') { const bs = starts.filter((t) => t >= from && t < p.t - 100); t0 = bs.length ? bs[Math.max(0, bs.length - 4)] : p.t; if (slope(t0, p.t) < 0.05) t0 = bs.length ? bs[Math.max(0, bs.length - 2)] : t0; }
        if (p.t - t0 > 900) moments.push({ t: Math.round(t0), dur: Math.round(p.t - t0), kind: 'build', v: Math.round(clamp(50 + 60 * jump, 40, 100)), conf: q.kind === 'build' ? 90 : 60 });
      }
      const lb = segs[i].a - 1; if (lb > 1) { const a = starts[lb], b = starts[segs[i].a], f = cnt('snare', a, b) + 1.2 * cnt('tom', a, b), u = median(Array.from({ length: Math.min(6, lb) }, (_, k) => cnt('snare', starts[lb - 1 - k], starts[lb - k]) + 1.2 * cnt('tom', starts[lb - 1 - k], starts[lb - k]))); if (f > 2.5 && f > 1.7 * u && p.kind !== 'drop') moments.push({ t: Math.round((a + b) / 2), dur: Math.round((b - a) / 2), kind: 'fill', v: 60, conf: 60 }); }
    }
    // паузы: громкость проваливается на 18 дБ и быстро возвращается
    const l = cv.raw.loud, loudAt = l.map((v) => (v > cv.topL - 17 ? 1 : 0)), before = smoothArr(loudAt, 25);
    for (let i = 60; i < l.length - 10; i++) {
      if (l[i] >= cv.topL - 24 || l[i - 1] < cv.topL - 24) continue;
      let k = i; while (k < l.length && l[k] < cv.topL - 22) k++;
      const d = (k - i) * 40; if (d >= 240 && d <= 4500 && before[i - 27] > 0.86 && k + 27 < l.length && before[k + 27] > 0.8) moments.push({ t: i * 40, dur: d, kind: 'stop', v: 80, conf: 80 });
      i = k;
    }
    (ev.cym || []).forEach((e) => moments.push({ t: e[0], dur: 0, kind: 'crash', v: e[2], conf: e[4] }));
    moments.sort((a, b) => a.t - b.t);
    // перемена на входе в такт — для границ фраз
    const nv = new Float32Array(B); for (let i = 1; i < B; i++) { const a = avg(Math.max(0, i - 2), i), b = avg(i, Math.min(B, i + 2)); nv[i] = dF(a.v, b.v) + dH(a.h, b.h); } const nq = pctl(nv, 0.9) || 1; for (let i = 0; i < B; i++) nv[i] = Math.min(1, nv[i] / nq * (hit[i] ? 1.3 : 1));
    parts.forEach((p) => { delete p.jump; });
    return { parts, moments, phrases: Grid.phrases({ beats, bars: bars.slice(0, B), parts, nov: nv }) };
  }

  // ---------- всё вместе ----------
  function resample(x, sr, to) { if (Math.abs(sr - to) < 1) return x; const r = sr / to, n = Math.floor(x.length / r), o = new Float32Array(n); if (r > 1) { for (let i = 0; i < n; i++) { const a = i * r, b = a + r; let s = 0, w = 0; for (let k = Math.floor(a); k < b && k < x.length; k++) { const g = Math.min(k + 1, b) - Math.max(k, a); s += x[k] * g; w += g; } o[i] = w ? s / w : 0; } } else for (let i = 0; i < n; i++) { const p = i * r, k = Math.floor(p), f = p - k; o[i] = x[k] * (1 - f) + (x[k + 1] || 0) * f; } return o; }
  // огибающая атак в полосах [a, b) — для начала нот
  function onsetIn(D, G, a, b) { const o = new Float32Array(D.F); for (let f = 0; f < D.F; f++) { let s = 0; for (let k = a; k < b; k++) s += G[f * D.NB + k]; o[f] = s; } return o; }
  const midOf = (a) => { const n = a.L.length, m = new Float32Array(n), R = a.R || a.L; for (let i = 0; i < n; i++) m[i] = 0.5 * (a.L[i] + R[i]); return m; };

  // o: {progress, cancelled, stems: {drums, bass, vocals, other} (моно, sr), beats: {beats, downbeats} (готовые, мс), notes: {bass, lead, vocal} (готовые), engine}
  async function analyze(a, o) {
    o = o || {};
    let p0 = 0, p1 = 1, what = '', lastY = 0;
    const stage = (from, to, w) => { p0 = from; p1 = to; what = w; };
    const tick = async (p) => {
      if (o.cancelled && o.cancelled()) { const e = new Error('отменено'); e.cancelled = true; throw e; }
      if (o.progress) o.progress(p0 + (p1 - p0) * p, what);
      const n = Date.now(); if (n - lastY > 40) { await new Promise((r) => setTimeout(r, 0)); lastY = Date.now(); } // отпустить поток: отмена и рисование
    };
    const sr = a.sr, mix = midOf(a), len = Math.round(mix.length / sr * 1000), ST = o.stems || null;
    if (len < 1000) throw new Error('звук короче секунды');
    stage(0, 0.3, 'Ударные'); await tick(0);
    const dr = await drums(ST ? ST.drums : mix, sr, { stem: !!ST, drumFloor: ST ? 0.16 : 0.22, hits: ST && o.hits }, tick);
    let full = dr; if (ST) { stage(0.3, 0.4, 'Атаки'); const D = await drumBands(mix, sr, tick), g = rise(D); const odf = new Float32Array(D.F); for (let f = 0; f < D.F; f++) for (let b = 0; b < D.NB; b++) odf[f] += g.G[f * D.NB + b] * (b < 5 ? 1.6 : 1); full = { bands: D, odf, G: g.G }; } else full = { bands: dr.bands, odf: dr.odf, G: rise(dr.bands).G };
    stage(0.4, 0.45, 'Доли и такты'); await tick(0);
    if (o.beats && o.beats.beats.length > 4) o.beats = { beats: snapBeats(o.beats.beats, full.odf), downbeats: o.beats.downbeats };
    const mixOdf = full.odf, bt = o.beats && o.beats.beats.length > 4 ? { beats: o.beats.beats, bpm: 60000 / median(o.beats.beats.slice(1).map((t, i) => t - o.beats.beats[i])) } : beatTrack(mixOdf, Object.assign({ drums: (dr.ev.kick.length + dr.ev.snare.length) / (len / 1000) }, dr.act));
    stage(0.45, 0.62, 'Высота нот'); await tick(0);
    const harmSrc = ST ? ST.other : mix, HM = harmonicOnly(await pitchMap(harmSrc, sr, tick)), CH = chroma(HM, 45, 88);
    const ev = Object.assign({}, dr.ev), G = full.G, D = full.bands;
    stage(0.62, 0.75, 'Бас'); await tick(0);
    if (o.notes && o.notes.bass) ev.bass = o.notes.bass;
    else {
      const HB = ST ? harmonicOnly(await pitchMap(ST.bass, sr, tick)) : HM; let on;
      if (ST) { const Db = await drumBands(ST.bass, sr); on = onsetIn(Db, rise(Db).G, 0, 9); } else on = onsetIn(D, G, 1, 8);
      const L = line(HB, 28, 55, { harm: 6, w1: 0.9, lowPen: -0.25, voice: ST ? 0.3 : 0.42 }); await tick(0.7);
      const mask = new Uint8Array(L.p.length); if (!ST) ev.kick.forEach((e) => { const f = Math.round(e[0] / 20); for (let k = f - 2; k <= f + 2; k++) if (k >= 0 && k < mask.length) mask[k] = 1; }); // бочка не рвёт ноту баса
      ev.bass = notesOf(L, on, { minMs: 90, mask, min: 0.42 });
    }
    if (!ST) { // музыка без ударных: «бочка» — это щипок баса или удар клавиши; настоящая играет вместе с малым или тарелками
      const sec = len / 1000, rest = ev.snare.length + ev.hat.length, own = ev.kick.filter((e) => !ev.bass.some((b) => Math.abs(b[0] - e[0]) < 60)).length;
      if (rest / sec < 0.25 && (ev.kick.length / sec < 0.8 || own < 0.35 * ev.kick.length)) { ev.kick = []; ev.cym = []; if (rest / sec < 0.1) { ev.snare = []; ev.hat = []; } }
    }
    stage(0.75, 0.88, 'Мелодия'); await tick(0);
    if (o.notes && o.notes.lead) ev.lead = o.notes.lead;
    else { const L = line(HM, 57, 93, { harm: 6, w1: 1.15, lowPen: 0.22, voice: 0.45, own: 0.6 }); await tick(0.6); ev.lead = notesOf(L, onsetIn(D, G, 6, 15), { minMs: 90 }); }
    if (o.notes && o.notes.vocal) ev.vocal = o.notes.vocal;
    stage(0.88, 0.95, 'Аккорды и части'); await tick(0);
    ev.chord = chords(CH, bt.beats, len);
    // признаки долей → такты
    const near = (l, t, w) => { const i = Score.last(l, t + w, (e) => e[0]); let m = 0; for (let k = i; k >= 0 && l[k][0] >= t - w; k--) m = Math.max(m, l[k][2] / 100); return m; };
    const cb = bt.beats.map((t, i) => avgChroma(CH, t + 20, (bt.beats[i + 1] || t + 500)).v);
    const feat = { kick: bt.beats.map((t) => near(ev.kick, t, 60)), snare: bt.beats.map((t) => near(ev.snare, t, 60)), cym: bt.beats.map((t) => near(ev.cym, t, 80)), bass: bt.beats.map((t) => { const l = ev.bass, i = Score.last(l, t + 70, (e) => e[0]); return i >= 0 && l[i][0] >= t - 70 ? l[i][2] / 100 * Math.min(1, l[i][1] / 400) : 0; }),
      harm: cb.map((v, i) => { if (!i) return 0; let s = 0; for (let k = 0; k < 12; k++) s += v[k] * cb[i - 1][k]; return 1 - s; }) };
    let mt; if (o.beats && o.beats.downbeats && o.beats.downbeats.length > 2) { const bars = [...new Set(o.beats.downbeats.map((t) => { let bi = 0; bt.beats.forEach((b, i) => { if (Math.abs(b - t) < Math.abs(bt.beats[bi] - t)) bi = i; }); return bi; }))].sort((x, y) => x - y); const df = bars.slice(1).map((b, i) => b - bars[i]); mt = { bars, meter: Math.round(median(df)) || 4 }; } else mt = meterOf(bt.beats, feat);
    await tick(0.5);
    const side = a.R && a.R !== a.L ? (C) => { const o2 = new Float32Array(C), w = Math.round(sr / 25); for (let i = 0; i < C; i++) { let s = 0, m = 1e-9; for (let k = i * w; k < (i + 1) * w && k < mix.length; k += 3) { const d = 0.5 * (a.L[k] - a.R[k]); s += d * d; m += mix[k] * mix[k]; } o2[i] = Math.sqrt(s / (s + m)); } return smoothArr(o2, 6); } : null;
    const cv = curves(D, side, ev, len);
    if (ST) { const w = Math.round(sr / 25), C = cv.out.loud.length, v = new Float32Array(C); for (let i = 0; i < C; i++) { let s = 0; for (let k = i * w; k < (i + 1) * w && k < ST.vocals.length; k += 2) s += ST.vocals[k] * ST.vocals[k]; v[i] = 10 * Math.log10(s / w * 2 + 1e-9); } const t = pctl(v, 0.97); cv.out.vocal = norm(v, Math.max(t - 28, -50), Math.max(t, -26)); }
    if (o.inner) o.inner({ CH, bt, mt, ev, cv }); // для меры (tests/real.js)
    const str = structure({ beats: bt.beats, bars: mt.bars, meter: mt.meter, len, cv, CH, ev, nn: o.parts || null, sf: o.parts2 || null }), key = keyOf(CH, ev.bass);
    await tick(1);
    const s = Score.create({ key: a.key || '', name: a.name || '', len, engine: o.engine || 'dsp', ev: o.ev || VERSION, bpm: Math.round(bt.bpm * 100) / 100, meter: mt.meter, beats: bt.beats.map(Math.round), bars: mt.bars, phrases: str.phrases, tonic: key.tonic, mode: key.mode, parts: str.parts, moments: str.moments, tracks: ev, rate: 25, curves: {} });
    Object.keys(cv.out).forEach((k) => { s.curves[k] = Score.enc(cv.out[k]); });
    const r = Score.validate(s); if (!r.ok) throw new Error(r.error);
    if (o.progress) o.progress(1, 'Готово');
    return r.score;
  }

  const Analyze = { pickHits, CUT, NN, VERSION, analyze, structure, snapBeats, midOf, drums, beatTrack, resample, stft, pitchMap, harmonicOnly, line, notesOf, median, pctl };
  if (typeof module !== 'undefined' && module.exports) module.exports = Analyze;
  else root.Analyze = Analyze;
})(typeof globalThis !== 'undefined' ? globalThis : this);
