/*
 * live.js — живой звук → партитура на ходу: те же реакции, что и для файлов, но без заглядывания вперёд. Без DOM.
 * Подключение: после score.js, audio.js; window.Live / require('./live.js').
 *
 * createLive({sampleRate, fftSize}) → {step(mag, t) → события кадра [{tr, e}], score} ;
 *   score — тот же вид, что Score.open(): curve, beatAt, partAt, parts, beats…; части — «тихо / средне / громко» по энергии последних секунд.
 *   События передать движку: scene.feed(tr, e). Задержка — один кадр анализатора (~20 мс) плюс сеть.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Score = root.Score || (req ? req('./score.js') : null), Audio2 = root.Audio2 || (req ? req('./audio.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  function createLive(o) {
    o = o || {};
    const sr = o.sampleRate || 48000, N = o.fftSize || 2048, hz = sr / N, det = Audio2.createDetector({ sampleRate: sr, fftSize: N, nBands: 4 });
    const B = { low: [30, 130], lowmid: [130, 500], mid: [500, 2000], pres: [2000, 6000], top: [7000, 15000] }, K = Object.keys(B);
    const rng = {}; K.forEach((k) => { rng[k] = [Math.max(1, Math.round(B[k][0] / hz)), Math.min(N / 2, Math.round(B[k][1] / hz))]; });
    const prev = {}, avg = {}, dev = {}, last = {}, cur = { loud: 0, low: 0, mid: 0, high: 0, bright: 0, energy: 0.5, tension: 0, vocal: 0, wide: 0 };
    let pk = 1e-4, slow = 0, slower = 0, t0 = null, lastT = 0, bpm = 120, note = { bass: null, lead: null }, hold = 0, warm = 0;
    const beats = [], bars = [], parts = [{ t: 0, end: Infinity, kind: 'verse', label: 'B', energy: 55, rep: 0 }], reps = { A: -1, B: 0, C: -1 };
    const old = []; // прошлые кадры (рост — против того, что было ~40 мс назад)
    const score = {
      live: true, score: { key: 'live', name: 'live', bpm: 120, meter: 4, mode: o.mode || 'minor', parts }, len: Infinity, tracks: {}, parts, moments: [], beats, bars, inBar: [], curves: {}, rate: 25,
      curve: (k) => cur[k] || 0,
      beatAt(t) { const i = Score.last(beats, t); const per = 60000 / (bpm || 120); if (i < 0) return { i: -1, phase: 0, period: per, bar: -1, inBar: 0 }; return { i: i + base, phase: clamp((t - beats[i]) / per, 0, 1), period: per, bar: 0, inBar: score.inBar[i] || 0 }; },
      partAt(t) { return Score.last(parts, t, (p) => p.t); },
    };
    let base = 0;
    // прирост 1,2–6 кГц — ровный шум (малый), а не гребёнка гармоник (голос, гитара)
    const na0 = Math.round(1200 / hz), na1 = Math.round(6000 / hz);
    function noisy(mag, was) { if (!was) return false; let g = 0, a = 0; for (let i = na0; i < na1; i++) { const d = Math.max(1e-7, mag[i] - was.m[i]), q = d * d; g += Math.log(q); a += q; } return Math.exp(g / (na1 - na0)) > 0.012 * a / (na1 - na0); }
    function strongest(mag, f0, f1, harm) { // высота: сумма гармоник, шаг полтона
      let bp = -1, bv = 0, sum = 0, cnt = 0;
      for (let p = Math.ceil(69 + 12 * Math.log2(f0 / 440)); 440 * Math.pow(2, (p - 69) / 12) < f1; p++) { const f = 440 * Math.pow(2, (p - 69) / 12); let s = 0; for (let h = 1; h <= harm; h++) { const x = f * h / hz, k = Math.round(x); if (k + 1 >= mag.length) break; s += Math.sqrt(Math.max(mag[k], 0.7 * mag[k - 1], 0.7 * mag[k + 1])) * Math.pow(0.8, h - 1); } sum += s; cnt++; if (s > bv) { bv = s; bp = p; } }
      return { p: bp, v: bv, clear: bv / (sum / Math.max(1, cnt) + 1e-9) };
    }
    function step(mag, t) {
      if (t0 == null) t0 = t; const out = [], dt = clamp(t - lastT, 5, 100); lastT = t;
      const f = det.step(mag, t), e = {}; let tot = 0, num = 0, den = 1e-9;
      K.forEach((k) => { let s = 0; for (let i = rng[k][0]; i < rng[k][1]; i++) s += mag[i] * mag[i]; e[k] = Math.sqrt(s); tot += s; }); for (let i = 1; i < mag.length; i += 2) { num += mag[i] * i; den += mag[i]; }
      const lv = Math.sqrt(tot); pk = Math.max(lv, pk * Math.exp(-dt / 20000), 1e-4);
      const db = (x) => clamp(1 + 20 * Math.log10(x / pk + 1e-6) / 32, 0, 1), sm = (k, v, ms) => { cur[k] += (v - cur[k]) * (1 - Math.exp(-dt / ms)); };
      const loud = lv < 1.5e-4 ? 0 : db(lv); sm('loud', loud, 60); sm('low', db(e.low), 80); sm('mid', db(e.mid) , 80); sm('high', db(e.top * 3), 80); sm('bright', clamp(num / den * hz / 5000, 0, 1), 200);
      // удары: рост полосы против того, что было 30–50 мс назад, выше обычного для этой музыки
      const was = old.find((x) => t - x.t <= 55 && t - x.t >= 25) || old[old.length - 1]; old.push({ t, e, m: Float32Array.from(mag.subarray(0, na1)) }); while (old.length > 5) old.shift();
      const up = {}; K.forEach((k) => { const d = was ? Math.max(0, Math.sqrt(e[k] / pk) - Math.sqrt(was.e[k] / pk)) : 0; up[k] = d; const a = avg[k] || 0; prev[k] = d; dev[k] = (dev[k] || 0) * 0.985 + Math.abs(d - a) * 0.015; avg[k] = a * 0.985 + d * 0.015; });
      const over = (k, q) => up[k] > avg[k] + q * dev[k] + 0.035, free = (n, ms) => t - (last[n] || -1e9) >= ms, hit = (tr, v) => { last[tr] = t; out.push({ tr, e: [t, 60, Math.round(clamp(35 + 170 * v, 20, 100)), -1, 85] }); };
      if (loud > 0) {
        if (free('kick', 140) && over('low', 3) && up.low > up.lowmid * 0.7) hit('kick', up.low);
        if (free('snare', 130) && over('pres', 1.8) && up.top > 0.3 * up.pres && up.pres > 0.62 * up.top && up.mid > 0.15 * up.pres && up.pres + up.mid > 0.1 && noisy(mag, was)) hit('snare', (up.pres + up.mid) / 2);
        else if (free('hat', 85) && free('snare', 60) && over('top', 2.4)) hit('hat', up.top * 0.8);
        // ноты: высота держится два кадра подряд
        [['bass', 40, 200, 4, 1.7], ['lead', 260, 1800, 4, 2.3]].forEach(([tr, a, b, h, cl]) => {
          const q = strongest(mag, a, b, h), n = note[tr], ok = q.clear > cl && q.v > (tr === 'bass' ? 0.12 : 0.1) * Math.sqrt(pk);
          if (!ok) { if (n) n.miss = (n.miss || 0) + 1; if (n && n.miss > 4) note[tr] = null; return; }
          if (n && Math.abs(n.p - q.p) < 0.6) { n.miss = 0; if (!n.sent && ++n.k >= 2 && t - (last[tr] || -1e9) > 110) { n.sent = true; last[tr] = t; out.push({ tr, e: [t, 260, Math.round(clamp(40 + 60 * db(tr === 'bass' ? e.low : e.mid), 20, 100)), q.p, 75] }); } return; }
          note[tr] = { p: q.p, k: 0, miss: 0 };
        });
      }
      // доли
      if (f.beat) { bpm = f.bpm || bpm; score.score.bpm = bpm; beats.push(t); score.inBar.push(f.downbeat ? 0 : (score.inBar[score.inBar.length - 1] + 1 || 1) % 4); out.push({ tr: 'beat', e: [t, 60000 / bpm, f.downbeat ? 100 : 65, -1, 100] }); if (f.downbeat) out.push({ tr: 'bar', e: [t, 240000 / bpm, 100, -1, 100] }); if (beats.length > 600) { beats.splice(0, 300); score.inBar.splice(0, 300); base += 300; } }
      // части: энергия последних 2 с против последних 30 с
      const act = 0.6 * loud + 0.4 * db(e.low); if (!warm && loud > 0) { warm = 1; slow = slower = act; } slow += (act - slow) * (1 - Math.exp(-dt / 1500)); slower += (act - slower) * (1 - Math.exp(-dt / 20000)); cur.energy = clamp(0.15 + 0.95 * slow, 0, 1); cur.tension = clamp((cur.high - cur.low) + 0.2, 0, 1);
      const P = parts[parts.length - 1], want = slow > 0.82 || slow > slower + 0.14 ? 'C' : slow < 0.45 || slow < slower - 0.16 ? 'A' : 'B';
      if (want !== P.label && t - P.t > 4000 && t - t0 > 9000) { hold += dt; if (hold > 700 || (want === 'C' && P.label === 'A' && hold > 120)) {
        hold = 0; P.end = t; reps[want]++; parts.push({ t, end: Infinity, kind: { A: 'break', B: 'verse', C: 'drop' }[want], label: want, energy: { A: 25, B: 60, C: 95 }[want], rep: reps[want] }); out.push({ tr: 'part', e: [t, 4000, 80, -1, 100] });
        const calm = parts.slice(-4, -1).reverse().find((q) => q.label === 'A');
        if (want === 'C' && calm && t - calm.end < 9000 && t - (last.drop || -1e9) > 12000) { last.drop = t; out.push({ tr: 'drop', e: [t, 0, 90, -1, 90] }); }
      } } else hold = 0;
      return out;
    }
    return { step, score, cur, get bpm() { return bpm; } };
  }
  const Live = { createLive };
  if (typeof module !== 'undefined' && module.exports) module.exports = Live;
  else root.Live = Live;
})(typeof globalThis !== 'undefined' ? globalThis : this);
