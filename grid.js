/*
 * grid.js — сетка трека: из ответов нейросети «здесь доля», «здесь начало такта» (кадр за кадром) — ровная цепочка долей и тактов;
 * из тактов и частей — фразы; из долей — карта темпа. Без DOM и сети.
 * Подключение: window.Grid / require('./grid.js').
 *
 * decode(beat, down, {fps}) → {beats: [мс…], bars: [номер доли…], meter, sure 0–1}
 * phrases({beats, bars, parts, len, nov}) → [номер такта…] — начала фраз (номера в bars)
 * tempo(beats) → [{t, bpm}…] — где темп меняется
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), median = (a) => { const b = Array.from(a).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
  // числа подобраны на настоящей музыке с разметкой (tests/real.js); менять — с таблицей до и после
  const K = { top: 6, neg: 0.45, floor: -4, skip: 1, jump: 14, bend: 45, down: 1, dneg: 0.5, meter: 9, odd: 10, prior3: 0.3 };

  // доли: лучшая цепочка — на вершинах ответа сети, с шагом, который меняется плавно (резкая смена темпа возможна, но дорога)
  function beatPath(b, fps, k) {
    const F = b.length, lo = Math.round(fps * 60 / 260), hi = Math.round(fps * 60 / 38), S = hi - lo + 1, NO = -1e9;
    const obs = new Float32Array(F), sk = new Float64Array(F + 1); // sk — сумма пропущенных вершин
    for (let i = 0; i < F; i++) {
      const v = Math.min(k.top, b[i]); obs[i] = v > 0 ? v : Math.max(k.floor, v * k.neg);
      let pk = b[i] > 0; for (let q = -3; q <= 3 && pk; q++) if (q && (b[i + q] === undefined ? -99 : b[i + q]) > b[i] - (q > 0 ? 0 : 1e-6)) pk = false;
      sk[i + 1] = sk[i] + (pk ? k.skip * v : 0);
    }
    const dp = new Float32Array(F * S).fill(NO), from = new Int16Array(F * S).fill(-1), top = new Float32Array(F).fill(NO), arg = new Int16Array(F); // состояние: доля в кадре f, прошлый шаг lo+j
    const near = []; for (let j = 0; j < S; j++) { const t = lo + j, l = []; for (let q = 0; q < S; q++) { const c = k.bend * Math.max(0, Math.abs(q - j) - 1) / Math.min(t, lo + q); if (c < k.jump) l.push(q, c); } near.push(l); }
    for (let f = 0; f < F; f++) {
      const o = obs[f];
      for (let j = 0; j < S; j++) {
        const g = f - lo - j; let v = 0, w = -1; // v = 0 — первая доля трека
        if (g >= 0) {
          let m = top[g] - k.jump, a = arg[g]; const l = near[j], base = g * S;
          for (let q = 0; q < l.length; q += 2) { const x = dp[base + l[q]] - l[q + 1]; if (x > m) { m = x; a = l[q]; } }
          m -= sk[Math.max(g + 4, f - 3)] - sk[g + 4 > F ? F : g + 4]; if (m > v) { v = m; w = a; }
        }
        dp[f * S + j] = v + o; from[f * S + j] = w; if (v + o > top[f]) { top[f] = v + o; arg[f] = j; }
      }
    }
    let f = 0; for (let i = 0; i < F; i++) if (top[i] > top[f]) f = i;
    const out = []; let j = arg[f];
    while (f >= 0) { out.push(f); const w = from[f * S + j]; if (w < 0) break; f -= lo + j; j = w; }
    return out.reverse();
  }
  // такты: где первая доля. Размер постоянный, сменить его или вставить короткий такт — дорого
  function barPath(d, k) {
    const B = d.length, st = [], id = {}; [2, 3, 4, 5, 6, 7].forEach((m) => { for (let p = 0; p < m; p++) { id[m + '.' + p] = st.length; st.push([m, p]); } });
    const S = st.length, prior = { 2: 2.5, 3: 0.3, 4: 0, 5: 4, 6: 1.5, 7: 4 }; let C = new Float32Array(S); const back = [];
    st.forEach(([m], s) => { C[s] = -prior[m] * 2; });
    for (let i = 0; i < B; i++) {
      const v = clamp(d[i], -k.top, k.top), on = v > 0 ? k.down * v : k.dneg * v, off = v > 0 ? -k.down * v : 0, N = new Float32Array(S), P = new Int8Array(S);
      let end = -1e9, ei = 0, any = -1e9, ai = 0; for (let s = 0; s < S; s++) { const [m, p] = st[s]; if (p === m - 1 && C[s] > end) { end = C[s]; ei = s; } if (C[s] > any) { any = C[s]; ai = s; } }
      for (let s = 0; s < S; s++) {
        const [m, p] = st[s]; let x, y;
        if (!i) { x = C[s]; y = s; } else if (p) { y = id[m + '.' + (p - 1)]; x = C[y]; }
        else { y = id[m + '.' + (m - 1)]; x = C[y]; if (end - k.meter - prior[m] > x) { x = end - k.meter - prior[m]; y = ei; } if (any - k.odd - prior[m] > x) { x = any - k.odd - prior[m]; y = ai; } }
        N[s] = x + (p ? off : on); P[s] = y;
      }
      C = N; back.push(P);
    }
    let s = 0; for (let i = 1; i < S; i++) if (C[i] > C[s]) s = i;
    const bars = []; for (let i = B - 1; i >= 0; i--) { if (!st[s][1]) bars.push(i); s = back[i][s]; }
    return bars.reverse();
  }
  function decode(beat, down, o) {
    const fps = (o && o.fps) || 50, k = Object.assign({}, K, (o && o.k) || {}), p = beatPath(beat, fps, k); if (p.length < 8) return { beats: [], bars: [], meter: 4, sure: 0 };
    const mx = (v, f) => { let m = -99; for (let q = -2; q <= 2; q++) if (v[f + q] > m) m = v[f + q]; return m; };
    // точнее кадра: вершина параболы, если доля стоит на вершине
    const t = p.map((f) => { const a = beat[f - 1], b = beat[f], c = beat[f + 1], q = a - 2 * b + c; return (f + (b > 0 && a <= b && c <= b && q < 0 && a > -50 && c > -50 ? clamp(0.5 * (a - c) / q, -0.5, 0.5) : 0)) * 1000 / fps; });
    const bars = barPath(p.map((f) => mx(down, f)), k), df = bars.slice(1).map((b, i) => b - bars[i]);
    return { beats: t, bars, meter: median(df) || 4, sure: p.filter((f) => mx(beat, f) > 0).length / p.length };
  }

  // темп: участки, где он держится; плавное замедление — несколько участков
  function tempo(beats, tol) {
    const n = beats.length; if (n < 9) return n > 2 ? [{ t: beats[0], bpm: 60000 / ((beats[n - 1] - beats[0]) / (n - 1)) }] : [];
    const at = beats.map((_, i) => { const a = Math.max(0, i - 4), b = Math.min(n - 1, i + 4); return median(beats.slice(a + 1, b + 1).map((t, q) => t - beats[a + q])); }), out = []; tol = tol || 0.04;
    let a = 0; const mean = (x, y) => (beats[y] - beats[x]) / (y - x);
    for (let i = 1; i <= n; i++) { const m = i - a > 4 ? mean(a, i - 1) : at[a]; if (i === n || Math.abs(at[i] / m - 1) > tol) { if (i - a >= 4 || !out.length) out.push({ t: beats[a], bpm: 60000 / mean(a, Math.min(n - 1, Math.max(a + 1, i - 1))) }); a = i; } }
    return out.filter((x, i) => !i || Math.abs(x.bpm / out[i - 1].bpm - 1) > tol * 0.75).map((x) => ({ t: Math.round(x.t), bpm: Math.round(x.bpm * 10) / 10 }));
  }

  // фразы: внутри каждой части — куски по 4 такта (реже 2 или 8), границы охотнее там, где слышна перемена. nov — перемена на входе в такт, 0–1
  function phrases(o) {
    const { beats, bars, parts, nov } = o, B = bars.length; if (B < 2) return bars.map((_, i) => i);
    const st = bars.map((i) => beats[i]), edge = new Set([0]); (parts || []).forEach((p) => { let bi = 0; for (let i = 0; i < B; i++) if (Math.abs(st[i] - p.t) < Math.abs(st[bi] - p.t)) bi = i; if (p.t > 0) edge.add(bi); });
    const cost = [0, 2.2, 0.75, 1.5, 0, 1.4, 0.9, 1.6, 0.7], E = [...edge].sort((a, b) => a - b), out = [];
    E.forEach((a, q) => { const z = E[q + 1] || B, n = z - a, best = new Float64Array(n + 1).fill(1e9), from = new Int16Array(n + 1); best[0] = 0;
      for (let j = 1; j <= n; j++) for (let l = 1; l <= 8 && l <= j; l++) { const v = best[j - l] + cost[l] * (j === n && l < 4 ? 0.7 : 1) - (j < n ? 1.2 * ((nov && nov[a + j]) || 0) : 0) + (l === 4 ? 0 : 0.05 * l); if (v < best[j]) { best[j] = v; from[j] = l; } }
      const cut = []; for (let j = n; j > 0; j -= from[j]) cut.push(a + j - from[j]); out.push(...cut.reverse()); });
    return out;
  }
  const Grid = { decode, beatPath, barPath, tempo, phrases, K };
  if (typeof module !== 'undefined' && module.exports) module.exports = Grid;
  else root.Grid = Grid;
})(typeof globalThis !== 'undefined' ? globalThis : this);
