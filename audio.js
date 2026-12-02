/*
 * audio.js — звук → признаки для света (этап 2). Ядро без DOM: переносится целиком; в браузере — ещё плеер.
 * Подключение: <script src="audio.js"></script> → window.Audio2; в Node — require('./audio.js').
 *
 * Ядро (одинаково в реальном времени и при расчёте заранее, С-35):
 *   fft(re, im)                      — БПФ на месте (размер — степень двойки)
 *   createDetector(o).step(mag, t)   — кадр спектра (амплитуды, fftSize/2) → признаки:
 *       {t, level, bass, lowmid, mid, high (0…1, с автоусилением), bands[] (полосы для зон), flux,
 *        onset (атака), kick (удар в басу), beat (доля), downbeat (первая доля такта), bpm, phase (0…1 доли)}
 *   analyze(samples, sampleRate, o)  — весь файл заранее: кадры, атаки, темп, сетка долей и тактов
 *   bandEdges(n, fmin, fmax)          — границы n полос по логарифмической шкале (полосы → зоны)
 * Браузер (createEngine): плейлист из файлов (<audio> → AnalyserNode), захват звука вкладки/экрана
 *   (getDisplayMedia), опрос анализатора, задержка звука/света для совпадения (С-36).
 * Микрофон не используется (шумит; задание автора).
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  // ---------- БПФ ----------
  const tables = {};
  function fft(re, im) {
    const n = re.length;
    let T = tables[n];
    if (!T) {
      const rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
      const bits = Math.round(Math.log2(n));
      for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1); rev[i] = r; }
      for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
      T = tables[n] = { rev, cos, sin };
    }
    for (let i = 0; i < n; i++) { const j = T.rev[i]; if (j > i) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * T.cos[k] - im[b] * T.sin[k], ti = re[b] * T.sin[k] + im[b] * T.cos[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
  }
  // окно Блэкмана — как у AnalyserNode в браузере (кадры заранее и в реальном времени сравнимы)
  const windows = {};
  function blackman(n) {
    if (!windows[n]) {
      const w = new Float32Array(n);
      for (let i = 0; i < n; i++) w[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
      windows[n] = w;
    }
    return windows[n];
  }
  // амплитудный спектр кадра (как getFloatFrequencyData, но в разах, не в дБ)
  function spectrum(samples, start, n, out) {
    const re = new Float64Array(n), im = new Float64Array(n), w = blackman(n);
    for (let i = 0; i < n; i++) { const v = samples[start + i]; re[i] = (v === undefined ? 0 : v) * w[i]; }
    fft(re, im);
    out = out || new Float32Array(n / 2);
    for (let k = 0; k < n / 2; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / n;
    return out;
  }

  // ---------- полосы ----------
  const BANDS = { bass: [20, 150], lowmid: [150, 500], mid: [500, 2000], high: [2000, 12000] };
  function bandEdges(n, fmin, fmax) {
    fmin = fmin || 40; fmax = fmax || 10000;
    const out = [];
    for (let i = 0; i <= n; i++) out.push(fmin * Math.pow(fmax / fmin, i / n));
    return out;
  }
  function bandEnergy(mag, sr, fftSize, f0, f1) {
    const hz = sr / fftSize;
    const a = clamp(Math.floor(f0 / hz), 1, mag.length - 1), b = clamp(Math.ceil(f1 / hz), a + 1, mag.length);
    let s = 0;
    for (let k = a; k < b; k++) s += mag[k] * mag[k];
    return Math.sqrt(s);
  }

  // ---------- признаки кадр за кадром ----------
  // o: {sampleRate, fftSize, nBands (полосы для зон, 1–16), agcMs (спад автоусиления), sens (0.25–4: выше — больше атак),
  //     minGapMs (атаки не чаще), bpmMin, bpmMax}
  function createDetector(o) {
    o = o || {};
    const sr = o.sampleRate || 44100, N = o.fftSize || 2048;
    let nBands = clamp(o.nBands | 0 || 4, 1, 16), edges = bandEdges(nBands);
    const agcMs = o.agcMs || 6000;
    let sens = clamp(o.sens || 1, 0.25, 4);
    const minGap = o.minGapMs == null ? 120 : o.minGapMs;
    const bpmMin = o.bpmMin || 70, bpmMax = o.bpmMax || 180;
    const peaks = {};
    let prevLog = null, lastT = null, lastOnset = -1e9, lastKick = -1e9;
    const fluxHist = [], kickHist = [];   // ~1 с для порога
    const env = [];                       // огибающая атак ~8 с для темпа: [t, поток]
    const envM = { f: 0, k: 0 };          // скользящие средние потоков (для сложения на равных)
    let bpm = 0, period = 0, nextBeat = 0, lastBeat = -1e9, beatN = 0, lastTempoAt = -1e9;
    const slotE = [0, 0, 0, 0];
    let bestSlot = 0, pend = null;

    // автоусиление: своя «вершина» у каждой величины, спадает за agcMs; ref — общая вершина группы
    // (полосы не раздуваются из тишины: делитель не меньше 15 % общей вершины)
    function agc(name, v, dt, ref) {
      const p = peaks[name] == null ? v : Math.max(v, peaks[name] * Math.exp(-dt / agcMs));
      peaks[name] = Math.max(p, 1e-6);
      return clamp(v / Math.max(peaks[name], ref ? 0.15 * ref : 0), 0, 1);
    }
    const peakOf = (names) => names.reduce((m, n) => Math.max(m, peaks[n] || 0), 0);
    function stats(arr) {
      if (!arr.length) return [0, 0];
      let m = 0; arr.forEach((v) => { m += v; }); m /= arr.length;
      let d = 0; arr.forEach((v) => { d += (v - m) * (v - m); });
      return [m, Math.sqrt(d / arr.length)];
    }
    // темп: автокорреляция огибающей атак за последние секунды, с предпочтением ~120 уд/мин
    function tempo() {
      if (env.length < 64) return 0;
      // кадры в браузере приходят неровно (таймер): разложить огибающую по ровной сетке (максимум в ячейке)
      const t0 = env[0][0], span = env[env.length - 1][0] - t0;
      const frameMs = Math.max(5, span / (env.length - 1));
      const e = new Array(Math.floor(span / frameMs) + 1).fill(0);
      env.forEach(([t, v]) => { const i = Math.round((t - t0) / frameMs); if (i < e.length && v > e[i]) e[i] = v; });
      const [m] = stats(e);
      const z = e.map((v) => v - m);
      let best = 0, bestLag = 0;
      const lagMin = Math.round(60000 / bpmMax / frameMs), lagMax = Math.round(60000 / bpmMin / frameMs);
      for (let lag = lagMin; lag <= lagMax && lag < z.length / 2; lag++) {
        let s = 0;
        for (let i = lag; i < z.length; i++) s += z[i] * z[i - lag];
        const b = 60000 / (lag * frameMs);
        s *= Math.exp(-0.5 * Math.pow(Math.log2(b / 120) / 0.9, 2));
        if (s > best) { best = s; bestLag = lag; }
      }
      if (!bestLag) return 0;
      // уточнение между соседними сдвигами (парабола)
      const ac = (lag) => { let s = 0; for (let i = lag; i < z.length; i++) s += z[i] * z[i - lag]; return s; };
      const a = ac(bestLag - 1), b0 = ac(bestLag), c = ac(bestLag + 1);
      const d = a - 2 * b0 + c, off = d ? clamp(0.5 * (a - c) / d, -0.5, 0.5) : 0;
      return 60000 / ((bestLag + off) * frameMs);
    }

    function step(mag, t) {
      const dt = lastT == null ? 0 : Math.max(0, t - lastT);
      const frameMs = dt || (N / 2 / sr) * 1000;
      lastT = t;
      // энергия полос и громкость
      const raw = {};
      Object.keys(BANDS).forEach((k) => { raw[k] = bandEnergy(mag, sr, N, BANDS[k][0], BANDS[k][1]); });
      let tot = 0; for (let k = 1; k < mag.length; k++) tot += mag[k] * mag[k];
      raw.level = Math.sqrt(tot);
      const f = { t };
      const gate = raw.level < (o.gate || 1e-4); // тишина (≈ −80 дБ): всё по нулям, вершины не трогать
      const named = ['bass', 'lowmid', 'mid', 'high'], bn = [];
      for (let i = 0; i < nBands; i++) bn.push('b' + i);
      f.level = gate ? 0 : agc('level', raw.level, dt);
      const refN = peakOf(named);
      named.forEach((k) => { f[k] = gate ? 0 : agc(k, raw[k], dt, refN); });
      const refB = peakOf(bn);
      f.bands = bn.map((n, i) => (gate ? 0 : agc(n, bandEnergy(mag, sr, N, edges[i], edges[i + 1]), dt, refB)));
      // спектральный поток (рост логарифма амплитуд) — всего спектра и баса
      const lg = new Float32Array(mag.length);
      for (let k = 0; k < mag.length; k++) lg[k] = Math.log1p(1000 * mag[k]);
      let flux = 0, kflux = 0;
      const kb = Math.ceil(150 / (sr / N));
      if (prevLog) for (let k = 1; k < mag.length; k++) { const d = lg[k] - prevLog[k]; if (d > 0) { flux += d; if (k <= kb) kflux += d; } }
      prevLog = lg;
      f.flux = flux; f.kflux = kflux; f.bassE = raw.bass;
      // атака: поток выше среднего + k·разброс за ~1 с; чувствительность снижает порог
      const [m, sd] = stats(fluxHist), [km, ksd] = stats(kickHist);
      const k = 1.6 / sens;
      f.onset = fluxHist.length > 8 && flux > m + k * sd + 1e-3 && t - lastOnset >= minGap;
      f.kick = kickHist.length > 8 && kflux > km + k * ksd + 1e-3 && t - lastKick >= minGap;
      if (f.onset) lastOnset = t;
      if (f.kick) lastKick = t;
      fluxHist.push(flux); kickHist.push(kflux);
      const keep = Math.max(16, Math.round(1000 / frameMs));
      while (fluxHist.length > keep) fluxHist.shift();
      while (kickHist.length > keep) kickHist.shift();
      // темп раз в 0,5 с по огибающей ~8 с
      envM.f = envM.f * 0.99 + flux * 0.01; envM.k = envM.k * 0.99 + kflux * 0.01;
      env.push([t, flux / (envM.f || 1) + 2 * kflux / (envM.k || 1)]);
      while (env.length && t - env[0][0] > 8000) env.shift();
      if (t - lastTempoAt >= 500) {
        lastTempoAt = t;
        const b = tempo();
        if (b) { bpm = bpm ? bpm * 0.6 + b * 0.4 : b; if (Math.abs(b - bpm) > 6) bpm = b; period = 60000 / bpm; }
      }
      // доли: «маховик» с темпом из автокорреляции; фазу подтягивают удары в басу (без них — атаки)
      f.beat = false; f.downbeat = false;
      const ev = f.kick || (f.onset && t - lastKick > 2 * (period || 500));
      if (period) {
        if (!nextBeat) nextBeat = t + period;
        if (ev) {
          let pred = nextBeat; if (pred - t > period / 2) pred -= period;
          const err = t - pred;
          if (Math.abs(err) <= period * 0.5) nextBeat += err * (Math.abs(err) > period * 0.4 ? 0.5 : 0.35); // и «в противофазе» — тоже тянуть
        }
        if (ev && Math.abs(t - nextBeat) <= period * 0.2 && t - lastBeat > period * 0.6) { f.beat = true; lastBeat = t; nextBeat = t + period; }
        else if (t >= nextBeat) { f.beat = true; lastBeat = t; nextBeat += period; } // доля без удара (пауза в музыке)
        f.phase = clamp((t - lastBeat) / period, 0, 1);
      } else {
        f.phase = 0;
        if (f.kick && t - lastBeat > 250) { f.beat = true; lastBeat = t; }
      }
      // первая доля такта: место в четвёрке, где энергия баса после доли обычно больше (с запасом 15 % на смену)
      if (pend) { pend.e += raw.bass; if (t >= pend.until) { slotE[pend.slot] = slotE[pend.slot] * 0.7 + 0.3 * pend.e; pend = null; let b = 0; for (let i = 1; i < 4; i++) if (slotE[i] > slotE[b]) b = i; if (slotE[b] > slotE[bestSlot] * 1.15) bestSlot = b; } }
      if (f.beat) {
        const slot = beatN % 4;
        f.downbeat = slot === bestSlot;
        pend = { slot, until: t + 100, e: raw.bass };
        beatN++;
      }
      f.bpm = Math.round(bpm * 10) / 10;
      return f;
    }
    return {
      step,
      get bpm() { return bpm; },
      setSens(v) { sens = clamp(+v || 1, 0.25, 4); },
      setBands(n) { nBands = clamp(n | 0, 1, 16); edges = bandEdges(nBands); Object.keys(peaks).forEach((p) => { if (/^b\d/.test(p)) delete peaks[p]; }); },
      reset() { Object.keys(peaks).forEach((p) => delete peaks[p]); prevLog = null; lastT = null; fluxHist.length = 0; kickHist.length = 0; env.length = 0; bpm = 0; period = 0; nextBeat = 0; beatN = 0; slotE.fill(0); bestSlot = 0; pend = null; },
    };
  }

  // ---------- весь файл заранее ----------
  // samples — моно Float32Array; o: {fftSize 2048, hop 512, nBands, sens}
  // → {len, frameMs, frames[{t, level, bass, lowmid, mid, high, bands, flux, onset, kick}], onsets[], kicks[], bpm, beats[], downbeats[]}
  function analyze(samples, sr, o) {
    o = o || {};
    const N = o.fftSize || 2048, hop = o.hop || 512;
    const det = createDetector({ sampleRate: sr, fftSize: N, nBands: o.nBands || 4, sens: o.sens || 1, agcMs: o.agcMs || 20000 });
    const frames = [], onsets = [], kicks = [];
    const mag = new Float32Array(N / 2);
    const frameMs = (hop / sr) * 1000;
    for (let start = 0; start + N <= samples.length + hop; start += hop) {
      spectrum(samples, start, N, mag);
      const t = Math.round(((start + N / 2) / sr) * 1000);
      const f = det.step(mag, t);
      frames.push({ t, level: f.level, bass: f.bass, lowmid: f.lowmid, mid: f.mid, high: f.high, bands: f.bands, flux: f.flux, kflux: f.kflux, bassE: f.bassE, onset: f.onset, kick: f.kick });
      if (f.onset) onsets.push(t);
      if (f.kick) kicks.push(t);
    }
    const len = Math.round((samples.length / sr) * 1000);
    const g = beatGrid(frames, frameMs, o);
    return { len, frameMs, frames, onsets, kicks, bpm: g.bpm, beats: g.beats, downbeats: g.downbeats };
  }
  // сетка долей по всему файлу: темп — автокорреляция огибающей, фаза — лучшая гребёнка, доли — с подстройкой
  function beatGrid(frames, frameMs, o) {
    o = o || {};
    if (frames.length < 32) return { bpm: 0, beats: [], downbeats: [] };
    // огибающая: поток всего спектра + удары в басу (каждый — к своему среднему), минус среднее
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length || 1;
    const mf = mean(frames.map((f) => f.flux)), mk = mean(frames.map((f) => f.kflux || 0));
    const e = frames.map((f) => f.flux / mf + 2 * (f.kflux || 0) / mk);
    const kb = frames.map((f) => f.bass);
    const m = mean(e);
    const z = e.map((v) => Math.max(0, v - m));
    const bpmMin = o.bpmMin || 70, bpmMax = o.bpmMax || 180;
    const ac = (lag) => { let s = 0; for (let i = lag; i < z.length; i++) s += z[i] * z[i - lag]; return s; };
    let best = 0, bestLag = 0;
    for (let lag = Math.round(60000 / bpmMax / frameMs); lag <= Math.round(60000 / bpmMin / frameMs) && lag < z.length / 2; lag++) {
      const b = 60000 / (lag * frameMs);
      const s = ac(lag) * Math.exp(-0.5 * Math.pow(Math.log2(b / 120) / 0.9, 2));
      if (s > best) { best = s; bestLag = lag; }
    }
    if (!bestLag) return { bpm: 0, beats: [], downbeats: [] };
    const a = ac(bestLag - 1), b0 = ac(bestLag), c = ac(bestLag + 1), d = a - 2 * b0 + c;
    const lagF = bestLag + (d ? clamp(0.5 * (a - c) / d, -0.5, 0.5) : 0);
    const P = lagF; // в кадрах
    // фаза: сумма огибающей по гребёнке
    let bestPh = 0, bestS = -1;
    for (let ph = 0; ph < P; ph += 1) {
      let s = 0;
      for (let x = ph; x < z.length; x += P) s += z[Math.round(x)] || 0;
      if (s > bestS) { bestS = s; bestPh = ph; }
    }
    // доли с подстройкой к ближайшему пику (±12 % доли), без накопления ошибки
    const beats = [];
    const win = Math.max(1, Math.round(P * 0.12));
    let x = bestPh;
    while (x < z.length) {
      const c0 = Math.round(x);
      let bi = c0, bv = -1;
      for (let i = Math.max(0, c0 - win); i <= Math.min(z.length - 1, c0 + win); i++) if (z[i] > bv) { bv = z[i]; bi = i; }
      const use = bv > 0 ? bi : c0;
      beats.push(frames[Math.min(frames.length - 1, use)].t);
      x = (bv > 0 ? 0.5 * use + 0.5 * c0 : c0) + P;
    }
    // первая доля такта: сдвиг 0–3 с наибольшим басом
    let off = 0, offS = -1;
    for (let k = 0; k < 4; k++) {
      let s = 0;
      for (let i = k; i < beats.length; i += 4) {
        const fi = Math.round((beats[i] - frames[0].t) / frameMs);
        for (let j = fi - 2; j <= fi + 4; j++) s += frames[clamp(j, 0, frames.length - 1)].bassE || 0; // энергия баса около доли
      }
      if (s > offS) { offS = s; off = k; }
    }
    const downbeats = beats.filter((t, i) => i >= off && (i - off) % 4 === 0);
    return { bpm: Math.round((60000 / (P * frameMs)) * 10) / 10, beats, downbeats };
  }
  // стерео → моно
  function mono(channels) {
    if (channels.length === 1) return channels[0];
    const n = channels[0].length, out = new Float32Array(n);
    channels.forEach((c) => { for (let i = 0; i < n; i++) out[i] += c[i] / channels.length; });
    return out;
  }
  // проредить до частоты дискретизации sr2 (усреднение — для анализа хватает)
  function downsample(x, sr, sr2) {
    if (sr2 >= sr) return x;
    const r = sr / sr2, n = Math.floor(x.length / r), out = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; const a = Math.floor(i * r), b = Math.floor((i + 1) * r); for (let j = a; j < b; j++) s += x[j]; out[i] = s / Math.max(1, b - a); }
    return out;
  }

  // ---------- браузер: плеер, захват, опрос анализатора ----------
  // o: {fftSize, onFrame(features), detector opts, AudioContext}
  function createEngine(o) {
    o = o || {};
    const AC = o.AudioContext || root.AudioContext || root.webkitAudioContext;
    if (!AC) throw new Error('браузер не умеет Web Audio');
    const N = o.fftSize || 2048;
    let ctx = null, an = null, delay = null, gain = null, media = null, srcEl = null, srcStream = null, stream = null;
    let timer = null, det = null, mode = 'none', soundDelayMs = 0;
    const list = []; let idx = -1;
    const listeners = [];
    const emit = (t, d) => listeners.slice().forEach((fn) => { try { fn(t, d); } catch (e) { /* чужая ошибка */ } });
    function ensure() {
      if (ctx) return;
      ctx = new AC({ latencyHint: 'interactive' });
      an = ctx.createAnalyser(); an.fftSize = N; an.smoothingTimeConstant = 0; an.minDecibels = -110; an.maxDecibels = -10;
      delay = ctx.createDelay(1.0); gain = ctx.createGain();
      an.connect(delay); delay.connect(gain); gain.connect(ctx.destination);
      det = createDetector(Object.assign({ sampleRate: ctx.sampleRate, fftSize: N }, o.detector || {}));
    }
    const buf = new Float32Array(N / 2), mag = new Float32Array(N / 2);
    function poll() {
      if (!an) return;
      an.getFloatFrequencyData(buf);
      for (let k = 0; k < buf.length; k++) mag[k] = isFinite(buf[k]) ? Math.pow(10, buf[k] / 20) : 0;
      const f = det.step(mag, ctx.currentTime * 1000); // часы звука: темп — по времени музыки, не по таймеру страницы
      f.src = mode;
      if (o.onFrame) o.onFrame(f);
      emit('frame', f);
    }
    function startPoll() { if (!timer) timer = setInterval(poll, o.pollMs || 20); }
    function stopPoll() { if (timer) { clearInterval(timer); timer = null; } }
    function useEl() {
      ensure();
      if (!srcEl) {
        media = new root.Audio(); media.preload = 'auto';
        srcEl = ctx.createMediaElementSource(media); srcEl.connect(an);
        media.addEventListener('ended', () => { emit('ended', idx); if (idx + 1 < list.length) api.play(idx + 1); else { mode = 'none'; stopPoll(); emit('state', 'stop'); } });
        media.addEventListener('timeupdate', () => emit('time', media.currentTime * 1000));
        media.addEventListener('pause', () => emit('state', 'pause'));
        media.addEventListener('playing', () => emit('state', 'play'));
      }
    }
    const api = {
      on(fn) { listeners.push(fn); },
      get mode() { return mode; },
      get list() { return list; },
      get index() { return idx; },
      get media() { return media; },
      get context() { return ctx; },
      get analyser() { return an; },
      get detector() { return det; },
      // задержка вывода звука (динамики/Bluetooth): свет надо задержать на столько же
      outLatencyMs() { return ctx ? Math.round(((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000) : 0; },
      setSoundDelay(ms) { soundDelayMs = clamp(ms | 0, 0, 1000); if (delay) delay.delayTime.value = soundDelayMs / 1000; },
      get soundDelay() { return soundDelayMs; },
      setVolume(v) { ensure(); gain.gain.value = clamp(v, 0, 1); },
      add(files) { [].concat(files).forEach((f) => list.push({ name: f.name || 'звук', url: f.url || URL.createObjectURL(f), file: f })); emit('list', list); },
      remove(i) { const x = list.splice(i, 1)[0]; if (x && x.file && x.url.startsWith('blob:')) URL.revokeObjectURL(x.url); if (i === idx) { api.stop(); idx = -1; } else if (i < idx) idx--; emit('list', list); },
      async play(i) {
        useEl();
        if (stream) api.stopCapture();
        if (ctx.state === 'suspended') await ctx.resume();
        if (i != null && i !== idx) { idx = clamp(i, 0, list.length - 1); media.src = list[idx].url; det.reset(); emit('track', idx); }
        if (idx < 0 && list.length) { idx = 0; media.src = list[0].url; emit('track', idx); }
        if (idx < 0) return false;
        mode = 'file'; startPoll();
        await media.play();
        return true;
      },
      pause() { if (media) media.pause(); },
      stop() { if (media) { media.pause(); media.currentTime = 0; } if (mode === 'file') { mode = 'none'; stopPoll(); } emit('state', 'stop'); },
      next() { if (idx + 1 < list.length) return api.play(idx + 1); },
      prev() { if (media && media.currentTime > 3) { media.currentTime = 0; return; } if (idx > 0) return api.play(idx - 1); },
      seek(ms) { if (media) media.currentTime = Math.max(0, ms / 1000); },
      // звук вкладки или всего экрана (Chrome на ПК; на Android — нет, С-37). Звук не выводится второй раз.
      async capture() {
        ensure();
        if (root.isSecureContext === false) throw new Error('со страницы http://<IP> захват запрещён браузером — откройте пульт из файла на компьютере (light.htm из архива релиза двойным щелчком)');
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('этот браузер не умеет захват звука: нужен Chrome на компьютере (на телефонах Android его нет)');
        const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include', selfBrowserSurface: 'exclude' });
        const at = s.getAudioTracks();
        if (!at.length) { s.getTracks().forEach((x) => x.stop()); throw new Error('звук не выбран: в окне выбора отметьте «Поделиться звуком» (вкладка или весь экран)'); }
        s.getVideoTracks().forEach((x) => x.stop()); // картинка не нужна
        if (media) media.pause(); // свой плеер — на паузу, пока слушаем чужой звук
        if (ctx.state === 'suspended') await ctx.resume();
        stream = s;
        srcStream = ctx.createMediaStreamSource(new MediaStream(at));
        srcStream.connect(an); an.disconnect(); // анализ без вывода: звук и так играет в той вкладке
        at[0].addEventListener('ended', () => api.stopCapture());
        det.reset(); mode = 'capture'; startPoll(); emit('state', 'capture');
        return at[0].label || 'звук';
      },
      stopCapture() {
        if (stream) { stream.getTracks().forEach((x) => x.stop()); stream = null; }
        if (srcStream) { srcStream.disconnect(); srcStream = null; an.connect(delay); }
        if (mode === 'capture') { mode = 'none'; stopPoll(); emit('state', 'stop'); }
      },
      // расшифровать файл целиком (для «Аудио → сценарий»): → {samples (моно), sampleRate, len}
      async decode(file) {
        ensure();
        const ab = await (file.arrayBuffer ? file.arrayBuffer() : new Response(file).arrayBuffer());
        const b = await ctx.decodeAudioData(ab);
        const ch = []; for (let c = 0; c < b.numberOfChannels; c++) ch.push(b.getChannelData(c));
        let x = mono(ch), sr = b.sampleRate;
        if (sr > 24000) { x = downsample(x, sr, sr / 2); sr = sr / 2; } // до ~22 кГц: вдвое быстрее, верх до 11 кГц хватает
        return { samples: x, sampleRate: sr, len: Math.round(b.duration * 1000) };
      },
      poll,
      dispose() { stopPoll(); api.stopCapture(); if (media) media.pause(); if (ctx) ctx.close(); ctx = null; },
    };
    return api;
  }

  const Audio2 = { fft, spectrum, blackman, BANDS, bandEdges, bandEnergy, createDetector, analyze, beatGrid, mono, downsample, createEngine };
  if (typeof module !== 'undefined' && module.exports) module.exports = Audio2;
  else root.Audio2 = Audio2;
})(typeof globalThis !== 'undefined' ? globalThis : this);
