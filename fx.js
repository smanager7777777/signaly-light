/*
 * fx.js — движок реакций: партитура + набор правил → свет каждого светодиода в момент t. Без DOM и сети.
 * Подключение: после score.js, render.js; window.Fx / require('./fx.js').
 *
 * Картинка — функция времени: один и тот же t всегда даёт один и тот же кадр (случайности — от времени события).
 * Поэтому на экране и на ленте одно и то же, можно прыгать по треку и показывать свет заранее, с учётом задержек.
 *
 * Правило: «что слушать → что делать → где → каким цветом»
 * {
 *   id, on, name,
 *   src: {tr, curve, every, off, vmin, vmax, pmin, pmax, cmin, parts[], beats[], at[]},  // SOURCES; parts — виды частей, at — номера частей этого трека
 *   fx, p: {size, time, count, dir, hold, glide, rate},                            // EFFECTS; size 0…1 — доля места, time — доли (beats)
 *   where: {a, b, pos, mirror},                                                    // место 0…1 и точка внутри него
 *   col, bri 0–100, att, dec (мс), follow 0–100 (насколько важна сила удара),
 *   prob 0–100, gap (мс, не чаще), prio 0–9 (выше — поверх), mix: 'add'|'max'|'over', duck 0–100 (насколько приглушить всё ниже)
 * }
 * Набор: {format:'signaly-music', v:1, id, name, note, palette, rules[], simple:{calm, melody, density, bri, dyn}, run:{per, min}}.
 *
 * Бегущие полосы (С-104, С-105): «Комета» и «Волна» от нот (бас, мелодия, голос, аккорды) — не на каждую ноту, а одна на такт,
 * 2 такта или фразу (run.per; 'note' — на каждую ноту, как раньше), не короче run.min мс. Полоса приходит к концу ленты ровно
 * к концу своего отрезка; ноты внутри неё меняют её цвет и дают блик. Удары барабанов и смена цвета от аккордов — как были.
 *
 * createScene({score (Score.open), preset, n, loop}) → {render(t, out Float32Array 3n), info}; свет линейный, 0…1.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Score = root.Score || (req ? req('./score.js') : null);
  const Render = root.Render || (req ? req('./render.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const hash = Render.hash, seedOf = Render.seedOf;
  const FORMAT = 'signaly-music', VERSION = 1;

  // ---------- справочники (их же показывает экран) ----------
  const SOURCES = Object.assign({}, ...Score.ORDER.map((k) => ({ [k]: { name: Score.TRACKS[k].name, kind: 'track', pitch: !!Score.TRACKS[k].pitch } })), {
    beat: { name: 'Каждая доля', kind: 'grid' }, bar: { name: 'Каждый такт', kind: 'grid' }, phrase: { name: 'Новая фраза', kind: 'grid' }, part: { name: 'Новая часть', kind: 'grid' },
    drop: { name: 'Сброс', kind: 'moment' }, build: { name: 'Нарастание', kind: 'moment' }, stop: { name: 'Пауза в музыке', kind: 'moment' }, crash: { name: 'Крэш (акцент)', kind: 'moment' }, fill: { name: 'Сбивка', kind: 'moment' },
    curve: { name: 'Плавная кривая', kind: 'curve' },
  });
  const EFFECTS = {
    flash: { name: 'Вспышка', kind: 'hit' }, pulse: { name: 'Рост полосы', kind: 'hit' }, wave: { name: 'Волна', kind: 'hit' }, comet: { name: 'Комета', kind: 'hit' },
    sparks: { name: 'Искры', kind: 'hit' }, note: { name: 'Нота (пятно)', kind: 'hit' }, wash: { name: 'Заливка волной', kind: 'hit' }, strobe: { name: 'Строб', kind: 'hit' },
    fill: { name: 'Заполнение', kind: 'hit' }, dark: { name: 'Затемнение', kind: 'hit' },
    bed: { name: 'Живой фон', kind: 'flow' }, breathe: { name: 'Дыхание', kind: 'flow' }, level: { name: 'Полоса уровня', kind: 'flow' }, shimmer: { name: 'Мерцание', kind: 'flow' },
  };
  const POS = { all: 'Всё место', center: 'От центра', left: 'Слева', right: 'Справа', edges: 'От краёв', pitch: 'По высоте ноты', step: 'По шагам', rand: 'Случайно' };
  const COLS = { base: 'Фон', main: 'Главный', second: 'Второй', accent: 'Акцент', hot: 'Самый яркий', grad: 'По месту', pitch: 'По высоте ноты', hue: 'Радуга по нотам' };
  const DIRS = { out: 'Наружу', fwd: 'Вперёд', back: 'Назад', alt: 'По очереди' };
  const MIX = { add: 'Сложить', max: 'Ярче из двух', over: 'Закрыть' };
  // палитры: фон, главный, второй, акцент, самый яркий
  const PALETTES = {
    ember: { name: 'Угли', c: ['#3A0A02', '#FF4A12', '#C81E3C', '#FFB03A', '#FFE9C8'] },
    ocean: { name: 'Океан', c: ['#02142E', '#0A6CFF', '#00B4C8', '#5CF0D8', '#D8FFF6'] },
    neon: { name: 'Неон', c: ['#14022E', '#FF1E9C', '#5A2BFF', '#00E0FF', '#FFFFFF'] },
    forest: { name: 'Лес', c: ['#04200C', '#1EB450', '#86C81E', '#FFD23C', '#F4FFD8'] },
    dusk: { name: 'Сумерки', c: ['#180830', '#7A32FF', '#FF5A8C', '#FFA050', '#FFE6D2'] },
    ice: { name: 'Лёд', c: ['#061A30', '#5AB4FF', '#A8DCFF', '#FFFFFF', '#FFFFFF'] },
    gold: { name: 'Золото', c: ['#241000', '#FF9A1E', '#FFC850', '#FF5A1E', '#FFF2D0'] },
    toxic: { name: 'Кислота', c: ['#061E06', '#78FF14', '#14E6B4', '#FFF014', '#F0FFE0'] },
    blood: { name: 'Кровь', c: ['#200004', '#E60A14', '#8C0A50', '#FF6432', '#FFDCD2'] },
    aurora: { name: 'Сияние', c: ['#021E1E', '#1EE696', '#1E8CFF', '#B45AFF', '#E6FFF5'] },
  };
  const DEF_SIMPLE = { calm: 50, melody: 50, density: 50, bri: 100, dyn: 60 };
  const RUNS = { bar: 'на такт', bar2: 'на 2 такта', phrase: 'на фразу', note: 'по нотам' }, DEF_RUN = { per: 'bar', min: 1000 };

  // ---------- проверка набора ----------
  const num = (v, a, b, d) => (isFinite(v) && v !== null && v !== '' ? clamp(+v, a, b) : d);
  const strs = (a, ok) => (Array.isArray(a) ? a.filter((x) => ok(x)).slice(0, 32) : []);
  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
  function normRule(r, i) {
    r = r && typeof r === 'object' ? r : {};
    const s = r.src || {}, p = r.p || {}, w = r.where || {};
    const tr = SOURCES[s.tr] ? s.tr : 'kick', flow = SOURCES[tr].kind === 'curve';
    let fx = EFFECTS[r.fx] ? r.fx : flow ? 'bed' : 'flash';
    if (flow !== (EFFECTS[fx].kind === 'flow')) fx = flow ? 'bed' : 'flash'; // плавному — плавное, событиям — удары
    const a = num(w.a, 0, 0.98, 0);
    return {
      id: String(r.id || 'r' + (i || 0)).slice(0, 24), on: r.on !== false, name: String(r.name || '').slice(0, 60),
      src: { tr, curve: Score.CURVES[s.curve] ? s.curve : 'loud', every: Math.round(num(s.every, 1, 64, 1)), off: Math.round(num(s.off, 0, 63, 0)), vmin: num(s.vmin, 0, 100, 0), vmax: num(s.vmax, 0, 100, 100),
        pmin: num(s.pmin, 0, 127, 0), pmax: num(s.pmax, 0, 127, 127), cmin: num(s.cmin, 0, 100, 35), parts: strs(s.parts, (x) => Score.PARTS[x]), beats: strs(s.beats, (x) => x >= 0 && x < 16).map(Number), at: Array.isArray(s.at) ? [...new Set(s.at.filter((x) => Number.isInteger(x) && x >= 0 && x < 400))].slice(0, 200) : [] },
      fx, p: { size: num(p.size, 0.01, 1, 0.3), time: num(p.time, 0.05, 64, 1), count: Math.round(num(p.count, 1, 60, 6)), dir: DIRS[p.dir] ? p.dir : 'out', hold: !!p.hold, glide: num(p.glide, 0, 100, 0), rate: num(p.rate, 1, 30, 12) },
      where: { a, b: num(w.b, a + 0.02, 1, 1), pos: POS[w.pos] ? w.pos : 'all', mirror: !!w.mirror },
      col: COLS[r.col] || isHex(r.col) ? r.col : 'main', bri: num(r.bri, 0, 100, 70), att: num(r.att, 0, 10000, 5), dec: num(r.dec, 10, 20000, 300), follow: num(r.follow, 0, 100, 60),
      prob: num(r.prob, 0, 100, 100), gap: num(r.gap, 0, 60000, 50), prio: Math.round(num(r.prio, 0, 9, 4)), mix: MIX[r.mix] ? r.mix : 'add', duck: num(r.duck, 0, 100, 0),
    };
  }
  function normPreset(x) {
    x = x && typeof x === 'object' ? x : {};
    const sm = x.simple || {}, used = new Set();
    const rules = (Array.isArray(x.rules) ? x.rules : []).slice(0, 60).map(normRule);
    rules.forEach((r, i) => { let id = r.id, k = 1; while (used.has(id)) id = r.id + '_' + k++; r.id = id; used.add(id); });
    const custom = x.colors && Array.isArray(x.colors) && x.colors.length === 5 && x.colors.every(isHex) ? x.colors.map((c) => c.toUpperCase()) : null;
    return {
      format: FORMAT, v: VERSION, id: String(x.id || 'p' + Math.random().toString(36).slice(2, 10)).slice(0, 40), name: String(x.name || 'Набор').slice(0, 60), note: String(x.note || '').slice(0, 300),
      palette: PALETTES[x.palette] || x.palette === 'auto' || (x.palette === 'custom' && custom) ? x.palette : 'auto', colors: custom,
      simple: { calm: num(sm.calm, 0, 100, 50), melody: num(sm.melody, 0, 100, 50), density: num(sm.density, 0, 100, 50), bri: num(sm.bri, 5, 100, 100), dyn: num(sm.dyn, 0, 100, 60) },
      run: normRun(x.run), rules, updated: num(x.updated, 0, 1e14, 0),
    };
  }
  function normRun(r) { r = r && typeof r === 'object' ? r : {}; return { per: RUNS[r.per] ? r.per : DEF_RUN.per, min: Math.round(num(r.min, 200, 20000, DEF_RUN.min)) }; }
  // правило — бегущая полоса от нот?
  const isRun = (r) => (r.fx === 'comet' || r.fx === 'wave') && !!Score.TRACKS[r.src.tr] && Score.TRACKS[r.src.tr].group === 'notes';
  // отрезки полос: такты (по одному, по два, фразами), короткие склеены до run.min; счёт — от начала фразы
  function runSpans(sc, run) {
    const n = sc.bars.length, len = sc.len, out = []; if (!isFinite(len)) return out;
    const T = sc.bars.map((b) => sc.beats[b]), bar = n > 1 ? (T[n - 1] - T[0]) / (n - 1) : 2000; if (!n) T.push(0);
    let pre = 0; while (T[0] > bar * 0.35 && pre < 4000) { T.unshift(Math.max(0, T[0] - bar)); pre++; } // до первого и после последнего такта — такой же шаг
    while (len - T[T.length - 1] > bar * 1.35 && T.length < 60000) T.push(T[T.length - 1] + bar); T.push(len);
    const N = T.length - 1, ph = [...new Set([0].concat((sc.phrases || []).map((i) => i + pre)))].filter((i) => i < N).sort((a, b) => a - b);
    ph.forEach((a, k) => {
      const b = k + 1 < ph.length ? ph[k + 1] : N, st = run.per === 'phrase' ? b - a : run.per === 'bar2' ? 2 : 1, g = [];
      for (let i = a; i < b; i += st) { const e = T[Math.min(b, i + st)], q = g[g.length - 1]; if (q && q[1] - q[0] < run.min) q[1] = e; else g.push([T[i], e]); }
      if (g.length > 1 && g[g.length - 1][1] - g[g.length - 1][0] < run.min) { const q = g.pop(); g[g.length - 1][1] = q[1]; }
      const w = out[out.length - 1]; if (w && w[1] - w[0] < run.min) { w[1] = g[0][1]; g.shift(); } // целая фраза короче предела
      out.push(...g);
    });
    return out;
  }

  // ---------- цвет: sRGB → линейный ----------
  const lin = (hex) => { const n = parseInt(String(hex).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.pow(v / 255, 2.2)); };
  const LIN = {}; Object.keys(PALETTES).forEach((k) => { LIN[k] = PALETTES[k].c.map(lin); });
  const mix3 = (a, b, p) => [a[0] + (b[0] - a[0]) * p, a[1] + (b[1] - a[1]) * p, a[2] + (b[2] - a[2]) * p];
  function hueLin(h) { h = ((h % 1) + 1) % 1; const i = Math.floor(h * 6), f = h * 6 - i, q = 1 - f, c = [[1, f, 0], [q, 1, 0], [0, 1, f], [0, q, 1], [f, 0, 1], [1, 0, q]][i % 6]; return c.map((v) => Math.pow(v, 2.2)); }
  // точка 0…1 на палитре: главный → второй → акцент
  function gradLin(P, x) { x = clamp(x, 0, 1) * 2; return x < 1 ? mix3(P[1], P[2], x) : mix3(P[2], P[3], x - 1); }
  // палитра «сама»: настроение (лад, яркость тембра, энергия) → список, из которого части берут по букве
  function autoPalettes(sc) {
    const s = sc.score, c = sc.curves, avg = (k) => { const a = c[k]; if (!a || !a.length) return 0.5; let m = 0; for (let i = 0; i < a.length; i++) m += a[i]; return m / a.length / 255; };
    const e = avg('energy'), br = avg('bright'), minor = s.mode === 'minor';
    const pool = e > 0.55 ? (minor ? ['neon', 'blood', 'dusk', 'toxic'] : ['neon', 'gold', 'toxic', 'ember']) : e > 0.35 ? (minor ? ['dusk', 'ocean', 'blood', 'aurora'] : ['ember', 'aurora', 'gold', 'forest']) : (minor ? ['ocean', 'dusk', 'ice', 'aurora'] : ['gold', 'forest', 'aurora', 'ice']);
    const k = (seedOf(s.key || s.name || '') + Math.round(br * 7)) % pool.length; // разным трекам — разное начало
    return pool.slice(k).concat(pool.slice(0, k));
  }

  // ---------- сборка: события → «голоса» ----------
  function createScene(o) {
    const n = Math.max(1, o.n | 0), loop = !!o.loop, sc = o.score;
    const preset = normPreset(o.preset), S = preset.simple;
    const solo = o.solo || null, mute = o.mute || null; // id правила → слушать один слой / заглушить
    // ползунки: 50 — как в правилах
    const calm = (S.calm - 50) / 50, dens = (S.density - 50) / 50, mel = (S.melody - 50) / 50;
    const kAtt = calm < 0 ? 1 : 1 + 6 * calm, kDec = calm < 0 ? 1 + 0.45 * calm : 1 + 1.6 * calm, kHit = calm < 0 ? 1 - 0.35 * calm : 1 - 0.45 * calm;
    const groupGain = (r) => { const g = Score.TRACKS[r.src.tr] ? Score.TRACKS[r.src.tr].group : ''; return g === 'drums' || r.src.tr === 'beat' ? (mel > 0 ? 1 - 0.85 * mel : 1 - 0.25 * mel) : g === 'notes' ? (mel < 0 ? 1 + 0.85 * mel : 1 + 0.25 * mel) : 1; };
    // палитры частей: одинаковой музыке (букве) — одинаковые цвета, повтор — та же палитра со сдвигом
    const list = preset.palette === 'auto' ? autoPalettes(sc) : null;
    const fixed = preset.palette === 'custom' ? preset.colors.map(lin) : !list ? LIN[preset.palette] : null;
    const letters = [];
    function partPal(i) {
      const p = sc.parts[i]; if (p && !letters.includes(p.label)) letters.push(p.label);
      const li = p ? Math.max(0, letters.indexOf(p.label)) : 0;
      const P = fixed || LIN[list[li % Math.min(3, list.length)]];
      // повтор узнаваем, но не копия: главный и второй меняются местами через раз; без своей палитры части — сдвиг ролей
      const turn = (p ? p.rep : 0) % 2 + (fixed ? li : 0);
      return turn % 2 ? [P[0], P[2], P[1], P[3], P[4]] : P;
    }
    const pals = sc.parts.length ? sc.parts.map((p, i) => partPal(i)) : [partPal(-1)];
    function palAt(t) {
      while (pals.length < sc.parts.length) pals.push(partPal(pals.length)); // живой звук: части появляются на ходу
      const i = Math.max(0, Score.last(sc.parts, t, (p) => p.t));
      if (!sc.parts.length || !i) return pals[0];
      const d = t - sc.parts[i].t;
      return d >= 700 || d < 0 ? pals[Math.min(i, pals.length - 1)] : pals[i - 1].map((c, k) => mix3(c, pals[i][k], d / 700));
    }
    const ROLE = { base: 0, main: 1, second: 2, accent: 3, hot: 4 };
    function color(col, t, pitch, u) {
      const P = palAt(t);
      if (ROLE[col] != null) return P[ROLE[col]];
      if (col === 'pitch') return gradLin(P, pitch);
      if (col === 'grad') return gradLin(P, u);
      return lin(col);
    }

    // высоты: рабочий диапазон дорожки в этом треке → место 0…1
    const range = {};
    Score.ORDER.forEach((k) => {
      const ps = (sc.tracks[k] || []).filter((e) => e[3] >= 0).map((e) => e[3]).sort((a, b) => a - b);
      if (ps.length) { let lo = ps[Math.floor(ps.length * 0.03)], hi = ps[Math.floor((ps.length - 1) * 0.97)]; if (hi - lo < 7) { const m = (hi + lo) / 2; lo = m - 3.5; hi = m + 3.5; } range[k] = [lo, hi]; }
    });
    const pitchPos = (tr, p) => { const r = range[tr]; return p < 0 || !r ? 0.5 : clamp((p - r[0]) / (r[1] - r[0]), 0, 1); };

    const layers = preset.rules.map((r, i) => ({ r, i, seed: seedOf(r.id) & 0xFFFF, gain: Math.pow(r.bri / 100, 1.6) * groupGain(r) /* проценты — на глаз: светодиод на 10 % тока выглядит как треть яркости */, run: preset.run.per !== 'note' && isRun(r), voices: [], maxLife: 0, lastT: -1e9, count: 0, prev: null, a: Math.round(r.where.a * n), b: Math.max(Math.round(r.where.a * n) + 1, Math.round(r.where.b * n)) }))
      .filter((L) => L.r.on && !(mute && mute[L.r.id]) && (!solo || solo === L.r.id)).sort((x, y) => x.r.prio - y.r.prio || x.i - y.i);
    const partIn = (r, i) => i >= 0 && !!sc.parts[i] && (!r.src.parts.length || r.src.parts.includes(sc.parts[i].kind)) && (!r.src.at.length || r.src.at.includes(i));
    const partOk = (r, t) => (!r.src.parts.length && !r.src.at.length) || partIn(r, sc.partAt(t));

    const tint = (L, t, pitch, k, x) => (L.r.col === 'hue' ? hueLin(pitch >= 0 ? ((pitch * 7) % 12) / 12 : hash(L.seed, k, 3)) : color(L.r.col, t + 1, L.r.where.pos === 'pitch' || pitch >= 0 ? pitchPos(L.r.src.tr, pitch) : hash(L.seed, k, 5), x));
    // одно событие → голос (или null); порядок событий — по времени
    function pass(L, e) {
      const r = L.r, s = r.src, [t, , vel, pitch, conf] = e;
      if (vel < s.vmin || vel > s.vmax || conf < s.cmin + (dens < 0 ? -dens * 30 : -dens * 20)) return false;
      if (pitch >= 0 && (pitch < s.pmin || pitch > s.pmax)) return false;
      if (!partOk(r, t + 60)) return false; // удар на самой границе — уже новая часть
      if (!s.beats.length) return true;
      const B = sc.beatAt(t + 30); return B.i >= 0 && s.beats.includes(B.inBar); // удар чуть раньше сетки — всё равно эта доля
    }
    const force = (L, vel, big) => { const f = L.r.follow / 100; return L.gain * (1 - f + f * Math.pow(vel / 100, 0.8)) * (big ? 1 : kHit); };
    function voice(L, e, extra) {
      const r = L.r, s = r.src, [t, dur, vel, pitch] = e;
      if (!(extra && extra.run) && !pass(L, e)) return null; // ноты полосы уже отобраны
      const B = sc.beatAt(t + 30), k = L.count++;
      if ((k + s.every - (s.off % s.every)) % s.every) return null;
      if (t - L.lastT < r.gap * (dens < 0 ? 1 - 3 * dens : 1)) return null;
      const pr = (r.prob / 100) * (dens < 0 ? 1 + 0.6 * dens : 1);
      if (pr < 1 && hash(L.seed, t, 7) >= pr) return null;
      const gap = t - L.lastT; L.lastT = t;
      const big = r.src.tr === 'drop' || r.src.tr === 'crash' || r.src.tr === 'stop';
      const v = { t, dur, pitch: pitchPos(s.tr, pitch), k, per: B.period || 500, seed: (L.seed * 31 + t) | 0, amp: force(L, vel, big), prev: L.prev, gap };
      v.att = r.att * kAtt; v.dec = r.dec * kDec; v.span = r.p.time * v.per; // длительность движения — в долях музыки
      const pos = r.where.pos;
      v.x = pos === 'pitch' ? v.pitch : pos === 'center' || pos === 'all' ? 0.5 : pos === 'left' ? 0 : pos === 'right' ? 1 : pos === 'edges' ? 0 : pos === 'step' ? ((k * 0.381966) % 1) : hash(L.seed, t, 9);
      v.dir = r.p.dir === 'back' ? -1 : r.p.dir === 'alt' ? (k % 2 ? -1 : 1) : 1;
      v.c = tint(L, t, pitch, k, v.x);
      v.hold = r.p.hold || r.fx === 'fill' ? Math.max(0, dur) : 0;
      if (r.fx === 'dark' || r.fx === 'strobe') v.hold = Math.max(v.hold, dur);
      v.end = t + v.att + v.hold + v.dec * (r.fx === 'sparks' ? 1.5 : 1.35);
      if (r.fx === 'wave' || r.fx === 'comet') v.end = Math.max(v.end, t + v.span * 1.3);
      if (r.fx === 'wash') v.end = t + Math.max(v.span * 1.5, v.att + v.dec);
      if (extra) Object.assign(v, extra);
      return v;
    }
    // события источника правила
    function eventsOf(r) {
      const s = r.src;
      if (sc.tracks[s.tr]) return sc.tracks[s.tr];
      if (s.tr === 'beat') return sc.beats.map((t, i) => [t, Math.round((sc.beats[i + 1] || t + 500) - t), sc.inBar[i] === 0 ? 100 : 65, -1, 100]);
      if (s.tr === 'bar') return sc.bars.map((bi, i) => { const t = sc.beats[bi], e = sc.beats[sc.bars[i + 1]]; return [t, Math.round((e || t + 2000) - t), 100, -1, 100]; });
      if (s.tr === 'phrase') return (sc.phrases || []).map((q, i, l) => { const t = sc.beats[sc.bars[q]], e = i + 1 < l.length ? sc.beats[sc.bars[l[i + 1]]] : sc.len; return [t, Math.round(Math.max(200, (isFinite(e) ? e : t + 8000) - t)), 100, -1, 100]; });
      if (s.tr === 'part') return sc.parts.map((p) => [p.t, p.end - p.t, p.energy, -1, 100]);
      return sc.moments.filter((m) => m.kind === s.tr).map((m) => [m.t, m.dur, m.v, -1, m.conf]);
    }
    function add(L, e) {
      const v = voice(L, e);
      if (!v) return null;
      const prev = L.prev;
      // частые удары не сливаются в ровный свет: спад не длиннее, чем до следующего события
      if (prev && !L.r.p.hold && ['flash', 'pulse', 'note'].includes(L.r.fx)) { const g = v.t - prev.t; if (g < prev.dec * 1.2) { prev.dec = Math.max(40, g * 0.85); prev.end = Math.min(prev.end, prev.t + prev.att + prev.hold + prev.dec * 1.35); } }
      if (prev && L.r.fx === 'wash') prev.end = Math.max(prev.end, v.t + v.span * 1.1); // прежний цвет держится, пока новый не прошёл
      L.voices.push(v); L.prev = v;
      L.maxLife = Math.max(L.maxLife, v.end - v.t, prev ? prev.end - prev.t : 0);
      return v;
    }
    // ---------- бегущие полосы ----------
    const noteOf = (L, v, e) => ({ t: e[0], end: e[0] + Math.max(60, e[1]), k: force(L, e[2]), c: tint(L, e[0], e[3], v.k, v.x) });
    function addRun(L, t, end, list) { // полоса от t до end; list — ноты, которые звучат в это время
      const v = voice(L, [t, end - t, Math.max(...list.map((e) => e[2])), list[0][3], 100], { run: true }); if (!v) return null;
      v.span = Math.max(100, end - t); v.att = 0; v.hold = v.span; v.notes = list.map((e) => noteOf(L, v, e));
      const mir = L.r.where.mirror || L.r.where.pos === 'edges', far = L.r.fx === 'comet' || mir ? 1 : Math.max(v.x, 1 - v.x) || 1; v.far = far;
      v.end = t + v.span * (1 + L.r.p.size / far); L.voices.push(v); L.prev = v; L.maxLife = Math.max(L.maxLife, v.end - t); return v;
    }
    function fillRuns(L, spans) {
      const ev = eventsOf(L.r).filter((e) => pass(L, e)), long = ev.reduce((m, e) => Math.max(m, e[1]), 0); if (!ev.length) return;
      const heard = (a, b) => { const l = []; for (let i = Math.max(0, Score.last(ev, a - long - 1, (e) => e[0])); i < ev.length && ev[i][0] < b; i++) { const e = ev[i], q = Math.min(b, e[0] + e[1]) - Math.max(a, e[0]); if (e[0] >= a ? true : q > Math.min(400, (b - a) * 0.25)) l.push(e); } return l; };
      for (let i = 0; i < spans.length; i++) {
        const a = spans[i][0]; let b = spans[i][1], l = heard(a, b); if (!l.length) continue;
        const t = l[0][0] > a + (b - a) * 0.25 ? l[0][0] : a; // нота вступила посреди такта — полоса с неё
        while (b - t < preset.run.min && i + 1 < spans.length) { i++; b = spans[i][1]; } // осталось слишком мало — до конца следующего
        l = heard(t, b); if (l.length) addRun(L, t, b, l);
      }
    }
    // живой звук: конец такта — по нынешнему темпу; новая нота в бегущей полосе — цвет и блик
    function feedRun(L, e) {
      if (!pass(L, e)) return null; const p = L.prev, t = e[0]; if (p && t < p.t + p.span * 0.92) { p.notes.push(noteOf(L, p, e)); if (p.notes.length > 60) p.notes.shift(); return null; }
      const B = sc.beatAt(t), M = sc.score.meter || 4, bar = B.period * M, k = { bar: 1, bar2: 2, phrase: 4 }[preset.run.per] || 1; let d = bar - (B.inBar % M + B.phase) * B.period + (k - 1) * bar; if (!(bar > 200)) d = 2000; while (d < Math.max(preset.run.min, bar * 0.4)) d += Math.max(bar, 200);
      return addRun(L, t, t + d, [e]);
    }
    { let spans = null; layers.forEach((L) => { if (SOURCES[L.r.src.tr].kind === 'curve') return; if (L.run) fillRuns(L, spans || (spans = runSpans(sc, preset.run))); else eventsOf(L.r).forEach((e) => add(L, e)); }); }

    // ---------- рисование ----------
    const acc = new Float32Array(n * 3), washB = new Float32Array(n * 3), washC = new Float32Array(n);
    const ease = (x) => 1 - (1 - x) * (1 - x), smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
    function env(v, a) {
      if (a < 0) return 0;
      if (a < v.att) return smooth(a / v.att);
      a -= v.att + v.hold;
      if (a <= 0) return 1;
      const x = a / v.dec;
      return x >= 1.35 ? 0 : Math.exp(-2.6 * x) * clamp((1.35 - x) / 0.35, 0, 1);
    }
    // цвет r,g,b с силой k в светодиод i
    function put(i, c, k, m) {
      if (k <= 0.0008) return;
      const j = i * 3;
      if (m === 'max') { const r = c[0] * k, g = c[1] * k, b = c[2] * k; if (r > acc[j]) acc[j] = r; if (g > acc[j + 1]) acc[j + 1] = g; if (b > acc[j + 2]) acc[j + 2] = b; }
      else if (m === 'over') { const q = Math.min(1, k), z = 1 - q; acc[j] = acc[j] * z + c[0] * k; acc[j + 1] = acc[j + 1] * z + c[1] * k; acc[j + 2] = acc[j + 2] * z + c[2] * k; }
      else { acc[j] += c[0] * k; acc[j + 1] += c[1] * k; acc[j + 2] += c[2] * k; }
    }
    const dist = (u, x, wrap) => { const d = Math.abs(u - x); return wrap ? Math.min(d, 1 - d) : d; };

    // полоса сейчас: цвет и сила звучащей ноты; нота вступает — короткий блик, ноты кончились — тише, но до конца ленты добегает
    function runLook(v, t) {
      const l = v.notes, i = Math.max(0, Score.last(l, t, (q) => q.t)), q = l[i], a = Math.max(0, t - q.t), x = i ? smooth(a / 160) : 1, p = i ? l[i - 1] : q;
      const rest = t > q.end ? 1 - 0.45 * smooth((t - q.end) / 350) : 1;
      return { c: x < 1 ? mix3(p.c, q.c, x) : q.c, k: (p.k + (q.k - p.k) * x) * rest * smooth((t - v.t + 8) / Math.min(120, v.span * 0.1)) * (1 + 0.3 * Math.exp(-a / 110)) };
    }
    function drawRun(L, v, t) {
      const r = L.r, N = L.b - L.a, mir = r.where.mirror || r.where.pos === 'edges', full = N === n && loop && !mir, size = r.p.size, p = (t - v.t) / v.span, q = runLook(v, t), edge = Math.max(1.2 / N, r.fx === 'wave' ? 0.03 : 0), pw = r.fx === 'wave' ? 1.8 : 2.2;
      const head = p * v.far, X = mir ? 0 : v.x; if (q.k <= 0) return;
      for (let i = 0; i < N; i++) {
        let u = N > 1 ? i / (N - 1) : 0.5; if (mir) u = r.where.pos === 'edges' ? 1 - Math.abs(2 * u - 1) : Math.abs(2 * u - 1);
        if (r.fx === 'wave') u = dist(u, X, full); else if (v.dir < 0) u = 1 - u;
        const d = head - u; if (d <= -edge || d >= size) continue;
        const s = d < 0 ? 1 + d / edge : Math.pow(1 - d / size, pw); put(L.a + i, r.fx === 'comet' && d < size * 0.12 ? mix3(q.c, [1, 1, 1], 0.35) : q.c, q.k * s, r.mix); // передний край мягкий: медленная полоса не дёргается
      }
    }

    function drawHit(L, v, t) {
      if (v.run) { drawRun(L, v, t); return; }
      const r = L.r, a = t - v.t, fx = r.fx, m = r.mix, A = L.a, N = L.b - L.a, mir = r.where.mirror || r.where.pos === 'edges', full = N === n && loop && !mir;
      const size = r.p.size;
      // u — место светодиода 0…1; зеркало: 0 — центр, 1 — края (у «от краёв» наоборот)
      const U = (i) => { const u = N > 1 ? i / (N - 1) : 0.5; return mir ? (r.where.pos === 'edges' ? 1 - Math.abs(2 * u - 1) : Math.abs(2 * u - 1)) : u; };
      const X = mir ? (r.where.pos === 'pitch' || r.where.pos === 'step' || r.where.pos === 'rand' ? v.x : 0) : v.x;
      const all = r.where.pos === 'all';
      if (fx === 'flash') {
        const k = v.amp * env(v, a); if (k <= 0) return;
        for (let i = 0; i < N; i++) { const s = all ? 1 : clamp((size - dist(U(i), X, full) * 2) / Math.max(0.02, size * 0.35), 0, 1); put(A + i, v.c, k * s, m); }
      } else if (fx === 'pulse') {
        const e = env(v, a), k = v.amp * Math.min(1, e * 1.6); if (e <= 0) return;
        const w = size * (0.25 + 0.75 * Math.sqrt(v.amp)) * (0.18 + 0.82 * Math.pow(e, 0.7)); // чем сильнее удар — тем шире
        const soft = Math.max(1.5 / N, w * 0.22);
        for (let i = 0; i < N; i++) { const d = dist(U(i), X, full); if (d < w + soft) { const s = clamp((w + soft - d) / soft, 0, 1); put(A + i, v.c, k * s * (0.62 + 0.38 * d / Math.max(w, 1e-3)), m); } }
      } else if (fx === 'wave') {
        const p = a / v.span, far = mir ? 1 : Math.max(X, 1 - X) || 1, front = (p < 1 ? ease(p) : p) * (far + size), k = v.amp * (1 - 0.55 * clamp(p, 0, 1)) * clamp((1.3 - p) / 0.3, 0, 1);
        if (k <= 0) return;
        for (let i = 0; i < N; i++) { const d = front - dist(U(i), X, full); if (d > -0.03 && d < size) { const s = d < 0 ? 1 + d / 0.03 : Math.pow(1 - d / size, 1.8); put(A + i, v.c, k * s, m); } }
      } else if (fx === 'comet') {
        const p = a / v.span; if (p > 1.3) return;
        const head = p * (1 + size), k = v.amp;
        for (let i = 0; i < N; i++) { let u = U(i); if (v.dir < 0) u = 1 - u; const d = head - u; if (d >= 0 && d < size) { const s = Math.pow(1 - d / size, 2.2); put(A + i, d < size * 0.12 ? mix3(v.c, [1, 1, 1], 0.35) : v.c, k * s, m); } }
      } else if (fx === 'sparks') {
        const cnt = Math.max(1, Math.round(r.p.count * (dens > 0 ? 1 + dens : 1 + 0.6 * dens)));
        for (let q = 0; q < cnt; q++) {
          const t1 = hash(v.seed, q, 11) * v.dec * 0.35, b = a - t1; if (b < 0) continue;
          const life = v.dec * (0.5 + 0.8 * hash(v.seed, q, 12)), e = b < 12 ? b / 12 : Math.exp(-3 * b / life); if (e < 0.01) continue;
          const u = all ? hash(v.seed, q, 13) : clamp(X + (hash(v.seed, q, 13) - 0.5) * size, 0, 1), x = u * (N - 1), i0 = Math.floor(x), f = x - i0, k = v.amp * e * (0.5 + 0.5 * hash(v.seed, q, 14));
          put(A + i0, v.c, k * (1 - f), m); if (i0 + 1 < N) put(A + i0 + 1, v.c, k * f, m);
        }
      } else if (fx === 'note') {
        const e = env(v, a); if (e <= 0) return;
        let x = X;
        if (r.p.glide && v.prev && v.gap < 1200 && (r.where.pos === 'pitch')) x = v.prev.x + (X - v.prev.x) * smooth(a / Math.max(1, r.p.glide * 3));
        const w = Math.max(0.8 / N, size * 0.5) * (0.85 + 0.15 * Math.sin(a / 90)) * (1 + 0.25 * (1 - e)), k = v.amp * e * (1 + 0.35 * Math.exp(-a / 90)); // удар ноты ярче её тела
        for (let i = 0; i < N; i++) { const d = dist(U(i), x, full) / w; if (d < 2.6) put(A + i, v.c, k * Math.exp(-d * d), m); }
      } else if (fx === 'wash') {
        const p = clamp(a / v.span, 0, 1.2), k = v.amp;
        const far = mir ? 1 : Math.max(X, 1 - X) || 1, front = p * (far + 0.25);
        const tail = clamp((v.end - t) / Math.max(200, v.span * 0.5), 0, 1);
        for (let i = 0; i < N; i++) { let u = U(i); if (!mir && v.dir < 0) u = 1 - u; const s = clamp((front - dist(u, r.p.dir === 'fwd' || r.p.dir === 'back' || (r.p.dir === 'alt' && !mir) ? 0 : X, full)) / 0.25, 0, 1); if (s <= 0) continue; const j = (A + i) * 3, z = 1 - s, q = k * tail * s; washC[A + i] = washC[A + i] * z + s * tail; washB[j] = washB[j] * z + v.c[0] * q; washB[j + 1] = washB[j + 1] * z + v.c[1] * q; washB[j + 2] = washB[j + 2] * z + v.c[2] * q; } // новый цвет закрывает прежний, а не складывается с ним
      } else if (fx === 'strobe') {
        if (a > v.hold + v.att + v.dec) return;
        const span = v.hold || v.dec, hz = r.p.rate * (v.hold ? 0.45 + 0.75 * clamp(a / span, 0, 1) : 1), ph = (a / 1000) * hz % 1; // в нарастании — всё чаще
        if (ph < 0.32) { const k = v.amp * (v.hold ? 0.35 + 0.65 * clamp(a / span, 0, 1) : 1 - clamp(a / span, 0, 1)); for (let i = 0; i < N; i++) put(A + i, v.c, k, m); }
      } else if (fx === 'fill') {
        const span = Math.max(100, v.hold), p = clamp(a / span, 0, 1), fade = a > span ? Math.exp(-(a - span) / Math.max(20, v.dec * 0.3)) : 1;
        const w = Math.pow(p, 1.4) * size, k = v.amp * (0.25 + 0.75 * p * p) * fade, B = sc.beatAt(t), thr = 0.75 + 0.25 * Math.exp(-3 * B.phase);
        for (let i = 0; i < N; i++) {
          let u = U(i); if (!mir && v.dir < 0) u = 1 - u;
          const d = mir ? 1 - u : u; // зеркало — смыкается от краёв к центру
          if (d <= w) { const edge = Math.exp(-(w - d) * 14); put(A + i, edge > 0.3 ? mix3(v.c, [1, 1, 1], edge * 0.4) : v.c, k * thr * (0.45 + 0.55 * edge + 0.25 * hash(i, Math.floor(t / 45), v.seed) * p), m); }
        }
      } else if (fx === 'dark') {
        const k = clamp((L.r.bri / 100) * env(v, a), 0, 1);
        for (let i = A * 3; i < (A + N) * 3; i++) acc[i] *= 1 - k;
      }
    }

    // мягкий шум 0…1 вдоль ленты и времени
    function noise(x, y, s) { const xi = Math.floor(x), yi = Math.floor(y), fx = smooth(x - xi), fy = smooth(y - yi); const h = (a, b) => hash(xi + a, yi + b, s); const p = h(0, 0) + (h(1, 0) - h(0, 0)) * fx, q = h(0, 1) + (h(1, 1) - h(0, 1)) * fx; return p + (q - p) * fy; }
    function gate(r, t) { // правило только для некоторых частей — включается и выключается плавно
      if (!r.src.parts.length && !r.src.at.length) return 1;
      const i = sc.partAt(t), on = partIn(r, i) ? 1 : 0; if (i < 0) return on;
      const d = t - sc.parts[i].t; if (d > 500 || !i) return on;
      const was = partIn(r, i - 1) ? 1 : 0; return was + (on - was) * (d / 500);
    }
    function drawFlow(L, t) {
      const r = L.r, g = gate(r, t) * L.gain; if (g <= 0) return;
      const A = L.a, N = L.b - L.a, raw = sc.curve(r.src.curve, t), x = clamp((raw * 100 - r.src.vmin) / Math.max(1, r.src.vmax - r.src.vmin), 0, 1), f = r.follow / 100, lv = 1 - f + f * x;
      const P = palAt(t), mir = r.where.mirror, B = sc.beatAt(t), m = r.mix;
      const own = ROLE[r.col] != null ? P[ROLE[r.col]] : isHex(r.col) ? lin(r.col) : null;
      if (r.fx === 'bed') {
        const sp = t / (Math.max(0.25, r.p.time) * 1000), cells = 1.5 + 5 * (1 - r.p.size);
        for (let i = 0; i < N; i++) { let u = N > 1 ? i / (N - 1) : 0.5; if (mir) u = Math.abs(2 * u - 1); const q = noise(u * cells, sp, L.seed), z = noise(u * cells * 0.6 + 40, sp * 0.7, L.seed + 1); const c = own ? own : mix3(P[0], gradLin(P, z), 0.25 + 0.75 * q); put(A + i, c, g * lv * (0.25 + 0.75 * q * q), m); }
      } else if (r.fx === 'breathe') {
        const beats = Math.max(1, r.p.time), ph = B.i < 0 ? (t / 4000) % 1 : ((((B.i % beats) + B.phase) / beats) % 1), k = g * lv * (0.3 + 0.7 * (0.5 - 0.5 * Math.cos(2 * Math.PI * ph)));
        for (let i = 0; i < N; i++) put(A + i, own || gradLin(P, N > 1 ? i / (N - 1) : 0), k, m);
      } else if (r.fx === 'level') {
        const w = Math.pow(x, 0.9) * r.p.size, pos = r.where.pos;
        for (let i = 0; i < N; i++) { const u = N > 1 ? i / (N - 1) : 0, d = mir || pos === 'center' || pos === 'all' ? Math.abs(2 * u - 1) : pos === 'right' ? 1 - u : pos === 'edges' ? 1 - Math.abs(2 * u - 1) : u; const s = clamp((w - d) * N / 3 + 0.5, 0, 1); if (s) put(A + i, own || gradLin(P, d / Math.max(0.05, r.p.size)), g * s * (0.5 + 0.5 * d / Math.max(w, 0.01)), m); }
      } else if (r.fx === 'shimmer') {
        const slot = Math.floor(t / 70), f2 = t / 70 - slot, dn = clamp(x * r.p.count / Math.max(6, N / 10) * (dens > 0 ? 1 + dens : 1 + 0.6 * dens), 0, 0.6);
        for (let i = 0; i < N; i++) for (let q = 0; q < 3; q++) { const h = hash(i, slot - q, L.seed); if (h < dn / 3) { const age = (q + f2) / 3; put(A + i, own || P[4], g * (1 - age) * (1 - age), m); } }
      }
    }

    // общая сила: тихие места сдержанны, сброс — в полную
    const dyn = S.dyn / 100, master = S.bri / 100;
    const strength = (t) => { const e = sc.curves.energy ? sc.curve('energy', t) : 0.7; return master * (1 - dyn + dyn * (0.22 + 0.78 * Math.pow(e, 0.9)) ) * (dyn ? 1 + 0.12 * dyn * e : 1); };

    let live = 0;
    function render(t, out) {
      acc.fill(0); live = 0;
      for (const L of layers) {
        const r = L.r;
        if (SOURCES[r.src.tr].kind === 'curve') { drawFlow(L, t); continue; }
        const V = L.voices; if (!V.length) continue;
        const hi = Score.last(V, t, (v) => v.t);
        let lo = hi; const min = t - L.maxLife; while (lo > 0 && V[lo - 1].t >= min) lo--;
        if (hi < 0) continue;
        if (r.duck) { // приглушить всё, что ниже
          let k = 0; for (let i = lo; i <= hi; i++) { const v = V[i]; if (v.end > t) k = Math.max(k, Math.min(1, v.amp) * env(v, t - v.t)); }
          if (k > 0) { const z = 1 - (r.duck / 100) * k; for (let i = L.a * 3; i < L.b * 3; i++) acc[i] *= z; }
        }
        const wash = r.fx === 'wash'; if (wash) { washB.fill(0); washC.fill(0); }
        for (let i = lo; i <= hi; i++) if (V[i].end > t) { drawHit(L, V[i], t); live++; }
        if (wash) for (let i = L.a; i < L.b; i++) { const j = i * 3; if (r.mix === 'max') { for (let c = 0; c < 3; c++) if (washB[j + c] > acc[j + c]) acc[j + c] = washB[j + c]; } else { if (r.mix === 'over') { const z = 1 - 0.85 * washC[i]; acc[j] *= z; acc[j + 1] *= z; acc[j + 2] *= z; } acc[j] += washB[j]; acc[j + 1] += washB[j + 1]; acc[j + 2] += washB[j + 2]; } }
      }
      const g = strength(t);
      for (let i = 0; i < n * 3; i += 3) { // не упираться в потолок грубо: сохранить оттенок, избыток — чуть в белый
        let R = acc[i] * g, G = acc[i + 1] * g, B = acc[i + 2] * g; const m = Math.max(R, G, B);
        if (m > 1) { const w = Math.min(0.35, (m - 1) * 0.18); R = R / m; G = G / m; B = B / m; R += (1 - R) * w; G += (1 - G) * w; B += (1 - B) * w; }
        out[i] = R; out[i + 1] = G; out[i + 2] = B;
      }
      return out;
    }
    return {
      n, preset, layers, render, palAt, strength,
      get live() { return live; },
      // живой звук: новое событие дорожки (или момент) сразу становится голосом
      feed(tr, e) {
        if (e[3] >= 0) { const q = range[tr] || (range[tr] = [e[3] - 4, e[3] + 4]); q[0] = Math.min(q[0] + 0.02, e[3] - 1); q[1] = Math.max(q[1] - 0.02, e[3] + 1); }
        layers.forEach((L) => { if (L.r.src.tr === tr) { const v = L.run ? feedRun(L, e) : add(L, e); if (v && L.voices.length > 400) L.voices.splice(0, 200); } });
      },
      // какие правила сейчас горят: id → сила 0…1 (подсветка на экране)
      active(t) { const o2 = {}; layers.forEach((L) => { if (SOURCES[L.r.src.tr].kind === 'curve') return; const V = L.voices, hi = Score.last(V, t, (v) => v.t); let k = 0; for (let i = hi; i >= 0 && i > hi - 6; i--) k = Math.max(k, env(V[i], t - V[i].t)); if (k > 0.02) o2[L.r.id] = k; }); return o2; },
      counts() { const o2 = {}; layers.forEach((L) => { o2[L.r.id] = L.voices.length; }); return o2; },
    };
  }

  const Fx = { FORMAT, VERSION, SOURCES, EFFECTS, POS, COLS, DIRS, MIX, PALETTES, DEF_SIMPLE, RUNS, DEF_RUN, normRule, normPreset, normRun, isRun, runSpans, createScene, lin, gradLin, autoPalettes };
  if (typeof module !== 'undefined' && module.exports) module.exports = Fx;
  else root.Fx = Fx;
})(typeof globalThis !== 'undefined' ? globalThis : this);
