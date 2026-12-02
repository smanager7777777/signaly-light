/*
 * reactive.js — признаки звука → свет. Без DOM и сети: переносится целиком.
 * Подключение: после scene.js; <script src="reactive.js"></script> → window.Reactive; в Node — require('./reactive.js').
 *
 * 1) Живой режим (С-38): createReactive(o).update(признаки кадра из audio.js) → source(t, scn) = {zid: {bri, rgb}}
 *    для проигрывателя (player.setLiveSource). Режимы — MODES. Настройки: чувствительность, сглаживание (спад),
 *    порог, яркость «пол» и «потолок» (%), два цвета.
 * 2) «Аудио → сценарий» (С-39): fromAnalysis(анализ файла, сценарий, o) — точки на таймлайне по долям, тактам, полосам.
 * 3) MIDI → сценарий (С-40): fromMidi(разобранный midi.js файл, сценарий, o) — ноты → вспышки зон.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Scene = root.Scene || (req ? req('./scene.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const pct = (p) => Math.round((clamp(p, 0, 100) * 255) / 100); // 0–100 % → 0–255 (не p·2,55: ошибка 30)
  const rgbOf = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '')); const n = m ? parseInt(m[1], 16) : 0xffffff; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const hexOf = (c) => '#' + c.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
  const mix = (a, b, p) => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * p);
  function hue(h) { // 0–1 → насыщенный цвет (H по кругу, S = V = 1)
    h = ((h % 1) + 1) % 1;
    const i = Math.floor(h * 6), f = h * 6 - i, q = 1 - f;
    return [[1, f, 0], [q, 1, 0], [0, 1, f], [0, q, 1], [f, 0, 1], [1, 0, q]][i % 6].map((v) => Math.round(v * 255));
  }

  const MODES = {
    pulse: { name: 'Бас → яркость' },
    level: { name: 'Громкость → яркость' },
    flash: { name: 'Удары → вспышки' },
    chase: { name: 'Удары → бег по зонам' },
    spectrum: { name: 'Частоты → зоны' },
    color: { name: 'Частоты → цвет' },
    vu: { name: 'Уровень по зонам (VU)' },
  };
  const MODE_ORDER = ['pulse', 'flash', 'chase', 'spectrum', 'color', 'level', 'vu'];
  const DEFAULTS = { mode: 'pulse', sens: 1, smooth: 0.85, thresh: 0.1, floor: 5, max: 100, c1: '#FF5A1E', c2: '#1E6BFF', onBeat: 'beat' };

  // ---------- живой режим ----------
  function createReactive(o) {
    let set = Object.assign({}, DEFAULTS, o || {});
    let zones = [];              // [zid] по порядку (полосы и бег идут по нему)
    let out = {};                // zid → {bri, rgb}
    let env = [], lastT = null, beatN = 0, flashCol = null;
    const shape = (x) => {       // чувствительность и порог
      x = clamp(x * set.sens, 0, 1);
      return x <= set.thresh ? 0 : (x - set.thresh) / Math.max(0.01, 1 - set.thresh);
    };
    function follow(i, x, dt) {  // мгновенный рост, плавный спад (сглаживание = доля, остающаяся за 20 мс)
      const k = Math.pow(clamp(set.smooth, 0, 0.98), dt / 20);
      env[i] = x >= (env[i] || 0) ? x : (env[i] || 0) * k + x * (1 - k);
      return env[i];
    }
    function bri(y) { const lo = pct(set.floor), hi = Math.max(lo, pct(set.max)); return Math.round(lo + (hi - lo) * clamp(y, 0, 1)); }
    function update(f) {
      const dt = lastT == null ? 20 : clamp(f.t - lastT, 1, 200);
      lastT = f.t;
      const n = zones.length, c1 = rgbOf(set.c1), c2 = rgbOf(set.c2), res = {};
      if (!n) { out = res; return res; }
      const grad = (i) => (n > 1 ? mix(c1, c2, i / (n - 1)) : c1);
      const hit = set.onBeat === 'kick' ? f.kick : set.onBeat === 'onset' ? f.onset : f.beat;
      const m = set.mode;
      if (m === 'pulse' || m === 'level') {
        const y = follow(0, shape(m === 'pulse' ? f.bass : f.level), dt);
        zones.forEach((z) => { res[z] = { bri: bri(y), rgb: c1 }; });
      } else if (m === 'flash') {
        follow(0, 0, dt); // сначала спад, потом вспышка — в кадре удара полная яркость
        if (hit) { flashCol = f.downbeat ? c1 : c2; env[0] = 1; }
        zones.forEach((z) => { res[z] = { bri: bri(env[0]), rgb: flashCol || c1 }; });
      } else if (m === 'chase') {
        zones.forEach((z, i) => follow(i, 0, dt));
        if (hit) { env[beatN % n] = 1; beatN++; }
        zones.forEach((z, i) => { res[z] = { bri: bri(env[i] || 0), rgb: i % 2 ? c2 : c1 }; });
      } else if (m === 'spectrum') {
        const b = f.bands || [];
        zones.forEach((z, i) => {
          const v = b.length ? b[Math.min(b.length - 1, Math.floor((i * b.length) / n))] : f.level;
          res[z] = { bri: bri(follow(i, shape(v), dt)), rgb: grad(i) };
        });
      } else if (m === 'color') {
        const y = follow(0, shape(f.level), dt);
        const lo = (f.bass || 0) + 0.5 * (f.lowmid || 0), hiE = (f.high || 0) + 0.5 * (f.mid || 0);
        const p = follow(1, hiE / Math.max(1e-6, lo + hiE), dt);
        zones.forEach((z) => { res[z] = { bri: bri(y), rgb: mix(c1, c2, clamp(p, 0, 1)) }; });
      } else if (m === 'vu') {
        const y = follow(0, shape(f.level), dt);
        zones.forEach((z, i) => { const on = clamp(y * n - i, 0, 1); res[z] = { bri: bri(on), rgb: grad(i) }; });
      }
      Object.keys(res).forEach((z) => { res[z].rgb = res[z].rgb.map((v) => Math.round(v)); });
      out = res;
      return res;
    }
    return {
      update,
      get out() { return out; },
      get settings() { return Object.assign({}, set); },
      set(patch) { set = Object.assign({}, set, patch || {}); if (patch && patch.mode) { env = []; beatN = 0; } },
      setZones(list) { zones = (list || []).slice(); env = []; out = {}; },
      get zones() { return zones.slice(); },
      // для проигрывателя: «живая» яркость и цвет зон поверх сценария
      source() { return out; },
      reset() { env = []; out = {}; lastT = null; beatN = 0; },
    };
  }

  // ---------- «Аудио → сценарий» ----------
  // an — Audio2.analyze(...) (nBands = числу зон для 'spectrum'); s — сценарий (зоны берутся из него)
  // o: {mode: 'flash'|'chase'|'spectrum'|'level'|'sections', c1, c2, decay (мс), floor (%), max (%), rate (точек/с для полос),
  //     maxKeys, marks (метки «Часть N» каждые 8 тактов), name}
  function fromAnalysis(an, s, o) {
    o = Object.assign({ mode: 'flash', c1: DEFAULTS.c1, c2: DEFAULTS.c2, decay: 250, floor: 5, max: 100, rate: 8, maxKeys: 4000, marks: true }, o || {});
    const n = Scene.clone(s);
    n.len = clamp(Math.ceil(Math.max(an.len, 1000) / 100) * 100, Scene.LIMITS.len[0], Scene.LIMITS.len[1]);
    const zs = n.zones, Z = zs.length;
    const lo = pct(o.floor), hi = Math.max(lo, pct(o.max));
    const look = (c, b) => ({ fx: 'solid', c: [c, '#000000'], bri: clamp(Math.round(b), 0, 255) });
    const tracks = {}; zs.forEach((z) => { tracks[z.id] = []; });
    const put = (zid, t, fade, lk) => { t = Math.round(t); if (t >= 0 && t < n.len) tracks[zid].push({ t, fade: Math.round(fade), look: lk }); };
    const beats = an.beats || [], down = new Set(an.downbeats || []);
    const P = an.bpm ? 60000 / an.bpm : 500;
    const dec = clamp(o.decay, 30, Math.max(60, P * 0.9));
    if (o.mode === 'flash' || o.mode === 'chase') {
      beats.forEach((t, i) => {
        const c = down.has(t) ? o.c1 : o.c2;
        const targets = o.mode === 'flash' ? zs : [zs[i % Z]];
        targets.forEach((z) => { put(z.id, t, 0, look(c, hi)); put(z.id, t + Math.min(60, dec / 3), dec, look(c, lo)); });
      });
    } else if (o.mode === 'spectrum' || o.mode === 'level') {
      // огибающая каждой зоны, точки — только при заметном изменении (порог растёт, пока не влезем в maxKeys)
      const step = Math.max(an.frameMs, 1000 / clamp(o.rate, 1, 30));
      const series = zs.map((z, i) => an.frames.filter((f, k) => k % Math.max(1, Math.round(step / an.frameMs)) === 0).map((f) => {
        const b = f.bands || [];
        const v = o.mode === 'level' || !b.length ? f.level : b[Math.min(b.length - 1, Math.floor((i * b.length) / Z))];
        return [f.t, v];
      }));
      let th = 0.06, total = Infinity, pass = 0;
      let res;
      while (total > o.maxKeys && pass < 12) {
        res = series.map((arr) => {
          const keys = []; let last = -1, lastT = -1e9;
          arr.forEach(([t, v]) => { if (Math.abs(v - last) >= th || t - lastT > 4000) { keys.push([t, v]); last = v; lastT = t; } });
          return keys;
        });
        total = res.reduce((m, k) => m + k.length, 0);
        th *= 1.4; pass++;
      }
      res.forEach((keys, i) => {
        const c = Z > 1 ? hexOf(mix(rgbOf(o.c1), rgbOf(o.c2), i / (Z - 1))) : o.c1;
        keys.forEach(([t, v], k) => put(zs[i].id, t, k ? Math.min(step, 400) : 0, look(c, lo + (hi - lo) * v)));
      });
    } else if (o.mode === 'sections') {
      // фразы по 8 тактов: смена цвета и общая яркость по средней громкости фразы
      const db = an.downbeats && an.downbeats.length ? an.downbeats : beats.filter((t, i) => i % 4 === 0);
      const starts = [0].concat(db.filter((t, i) => i > 0 && i % 8 === 0));
      n.master = [];
      starts.forEach((t0, k) => {
        const t1 = starts[k + 1] || an.len;
        const fr = an.frames.filter((f) => f.t >= t0 && f.t < t1);
        const lv = fr.length ? fr.reduce((m, f) => m + f.level, 0) / fr.length : 0.5;
        zs.forEach((z, i) => put(z.id, t0, P, look((k + i) % 2 ? o.c2 : o.c1, hi)));
        n.master.push({ t: Math.round(t0), fade: Math.round(P), bri: Math.round(lo + (hi - lo) * clamp(lv * 1.3, 0, 1)) });
      });
    }
    // слишком много точек — равномерно проредить (оставив первые)
    let all = 0; Object.keys(tracks).forEach((z) => { all += tracks[z].length; });
    if (all > o.maxKeys) {
      const keep = o.maxKeys / all;
      Object.keys(tracks).forEach((z) => { let acc = 0; tracks[z] = tracks[z].filter((k, i) => { acc += keep; if (i === 0 || acc >= 1) { acc -= 1; return true; } return false; }); });
    }
    n.tracks = tracks;
    if (o.marks) {
      const db = an.downbeats || [];
      n.marks = db.filter((t, i) => i % 8 === 0 && t < n.len).map((t, i) => ({ t: Math.round(t), name: 'Часть ' + (i + 1), stop: false }));
    }
    n.audio = Object.assign({}, n.audio || {}, { name: o.name || (n.audio && n.audio.name) || '', len: an.len, offset: (n.audio && n.audio.offset) || 0, bpm: an.bpm || null, beats: beats.length });
    const r = Scene.validate(n);
    return { scenario: r.scenario, keys: Object.keys(r.scenario.tracks).reduce((m, z) => m + r.scenario.tracks[z].length, 0), warnings: r.warnings };
  }

  // ---------- MIDI → сценарий ----------
  // midi — Midi.parse(...); o: {map: 'pitch'|'channel'|'all', color: 'pitch'|'fixed', c1, decay (мс), floor (%), max (%), tracks: [номера] (пусто — все), maxKeys}
  function fromMidi(midi, s, o) {
    o = Object.assign({ map: 'pitch', color: 'pitch', c1: DEFAULTS.c1, decay: 150, floor: 0, max: 100, maxKeys: 4000, minGap: 25 }, o || {});
    const n = Scene.clone(s), zs = n.zones, Z = zs.length;
    const notes = midi.notes.filter((x) => !o.tracks || !o.tracks.length || o.tracks.indexOf(x.track) >= 0);
    const lenMs = Math.max(1000, ...notes.map((x) => x.t + x.dur + o.decay + 100));
    n.len = clamp(Math.max(s.len, Math.ceil(lenMs / 100) * 100), Scene.LIMITS.len[0], Scene.LIMITS.len[1]); // не короче сценария (под звук)
    let pMin = 127, pMax = 0; notes.forEach((x) => { pMin = Math.min(pMin, x.note); pMax = Math.max(pMax, x.note); });
    const chans = [...new Set(notes.map((x) => x.ch))].sort((a, b) => a - b);
    const zoneOf = (x) => {
      if (o.map === 'all' || Z === 1) return -1;
      if (o.map === 'channel') return chans.indexOf(x.ch) % Z;
      return pMax > pMin ? Math.min(Z - 1, Math.floor(((x.note - pMin) / (pMax - pMin + 1)) * Z)) : 0;
    };
    const lo = pct(o.floor), hi = Math.max(lo, pct(o.max));
    const ev = {}; zs.forEach((z) => { ev[z.id] = []; });
    notes.forEach((x) => {
      const zi = zoneOf(x), col = o.color === 'pitch' ? hexOf(hue((x.note % 12) / 12)) : o.c1;
      const b = Math.round(lo + (hi - lo) * clamp(x.vel / 127, 0.15, 1));
      (zi < 0 ? zs : [zs[zi]]).forEach((z) => {
        ev[z.id].push({ t: Math.round(x.t), fade: 0, look: { fx: 'solid', c: [col, '#000000'], bri: b } });
        ev[z.id].push({ t: Math.round(x.t + Math.max(o.minGap, x.dur)), fade: o.decay, look: { fx: 'solid', c: [col, '#000000'], bri: lo }, off: true });
      });
    });
    const tracks = {};
    let total = 0;
    zs.forEach((z) => {
      const arr = ev[z.id].sort((a, b) => a.t - b.t || (a.off ? -1 : 1));
      const outA = [];
      arr.forEach((k) => {
        const last = outA[outA.length - 1];
        if (last && k.t - last.t < o.minGap) { if (!k.off) outA[outA.length - 1] = k; return; } // аккорд и дребезг — одна точка
        outA.push(k);
      });
      tracks[z.id] = outA.filter((k) => k.t < n.len).map((k) => ({ t: k.t, fade: k.fade, look: k.look }));
      total += tracks[z.id].length;
    });
    if (total > o.maxKeys) {
      const keep = o.maxKeys / total;
      Object.keys(tracks).forEach((z) => { let acc = 0; tracks[z] = tracks[z].filter((k, i) => { acc += keep; if (i === 0 || acc >= 1) { acc -= 1; return true; } return false; }); });
    }
    n.tracks = tracks;
    n.audio = Object.assign({}, n.audio || {}, { midi: { name: o.name || '', notes: notes.length, bpm: midi.bpm || null } });
    const r = Scene.validate(n);
    return { scenario: r.scenario, keys: Object.keys(r.scenario.tracks).reduce((m, z) => m + r.scenario.tracks[z].length, 0), notes: notes.length, warnings: r.warnings };
  }

  const Reactive = { MODES, MODE_ORDER, DEFAULTS, createReactive, fromAnalysis, fromMidi, rgbOf, hexOf, hue, pct };
  if (typeof module !== 'undefined' && module.exports) module.exports = Reactive;
  else root.Reactive = Reactive;
})(typeof globalThis !== 'undefined' ? globalThis : this);
