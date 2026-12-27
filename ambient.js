/*
 * ambient.js — свет без музыки: переливы, волны, огонь, звёзды тем же движком реакций (fx.js). Без DOM.
 * Подключение: после score.js, fx.js; window.Ambient / require('./ambient.js').
 *
 * LIST — готовые виды: наборы правил fx.js (amb: true), слушают не ноты, а спокойный счёт времени; цвета — любой набор.
 * score(calm) → выдуманная «партитура» на 10 минут: чем спокойнее (0…100), тем медленнее доли; дальше — по кругу.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Score = root.Score || (req ? req('./score.js') : null), Fx = root.Fx || (req ? req('./fx.js') : null), Render = root.Render || (req ? req('./render.js') : null);
  const LEN = 600000, R = (id, name, tr, fx, o) => { o = o || {}; return Object.assign({ id, name, fx }, o, { src: Object.assign({ tr }, o.src || {}) }); };
  const bed = (o) => R('bed', 'Живой фон', 'curve', 'bed', Object.assign({ src: { curve: 'energy' }, p: { size: 0.6, time: 9 }, bri: 62, follow: 25, prio: 0, col: 'grad' }, o));
  const LIST = [
    { id: 'a-glow', palette: 'gold', name: 'Перелив', note: 'Цвета медленно перетекают вдоль ленты', rules: [bed({ bri: 80, p: { size: 0.75, time: 8 } }), R('sp', 'Редкие блики', 'curve', 'shimmer', { src: { curve: 'loud' }, col: 'hot', bri: 26, p: { count: 2 }, follow: 40, prio: 3 })] },
    { id: 'a-waves', palette: 'ocean', name: 'Волны', note: 'Широкие волны света одна за другой', rules: [bed({ bri: 34 }), R('w1', 'Волна', 'bar', 'wash', { col: 'grad', bri: 58, p: { size: 1, time: 5, dir: 'alt' }, where: { pos: 'step' }, att: 400, dec: 5000, follow: 0, prio: 1, mix: 'over' }), R('w2', 'Гребень', 'bar', 'wave', { col: 'accent', bri: 46, p: { size: 0.4, time: 4 }, where: { pos: 'step' }, follow: 0, prio: 3, mix: 'max' })] },
    { id: 'a-breathe', palette: 'dusk', name: 'Дыхание', note: 'Вся лента плавно светлеет и темнеет', rules: [R('br', 'Дыхание', 'curve', 'breathe', { src: { curve: 'loud' }, col: 'grad', bri: 74, p: { time: 4 }, follow: 0, prio: 1 }), bed({ bri: 24 })] },
    { id: 'a-stars', palette: 'ice', name: 'Звёзды', note: 'Тёмный фон и мерцающие точки', rules: [bed({ bri: 16, col: 'base', follow: 0 }), R('st', 'Звёзды', 'curve', 'shimmer', { src: { curve: 'loud' }, col: 'hot', bri: 82, p: { count: 5 }, follow: 30, prio: 3 }), R('sk', 'Искры', 'beat', 'sparks', { col: 'grad', bri: 64, p: { count: 4 }, dec: 1600, att: 200, follow: 0, prio: 2 })] },
    { id: 'a-fire', palette: 'ember', name: 'Огонь', note: 'Живое пламя: неровно, тепло, с искрами', rules: [bed({ bri: 86, col: 'grad', p: { size: 0.12, time: 0.55 }, follow: 40 }), R('f2', 'Язык пламени', 'beat', 'pulse', { src: { }, col: 'accent', bri: 40, p: { size: 0.3 }, where: { pos: 'rand' }, att: 90, dec: 700, prob: 70, follow: 0, prio: 2 }), R('f3', 'Искры', 'beat', 'sparks', { col: 'hot', bri: 34, p: { count: 2 }, dec: 500, prob: 55, prio: 3 })] },
    { id: 'a-lines', palette: 'neon', name: 'Полосы', note: 'Полосы света бегут по ленте туда и обратно', rules: [bed({ bri: 22 }), R('l1', 'Полоса', 'bar', 'comet', { col: 'main', bri: 88, p: { size: 0.32, time: 4, dir: 'alt' }, follow: 0, prio: 3, mix: 'max' }), R('l2', 'Вторая полоса', 'bar', 'comet', { src: { every: 2, off: 1 }, col: 'accent', bri: 60, p: { size: 0.2, time: 3, dir: 'back' }, follow: 0, prio: 2, mix: 'max' })] },
    { id: 'a-storm', palette: 'ocean', name: 'Гроза', note: 'Тёмные тучи и вспышки молний', rules: [bed({ bri: 34, col: 'base', p: { size: 0.8, time: 6 } }), R('cl', 'Тучи', 'bar', 'wash', { col: 'main', bri: 24, p: { size: 1, time: 6, dir: 'alt' }, dec: 6000, follow: 0, prio: 1, mix: 'over' }), R('z1', 'Молния', 'beat', 'flash', { col: 'hot', bri: 100, p: { size: 1 }, where: { pos: 'all' }, att: 0, dec: 460, prob: 13, gap: 2500, follow: 0, prio: 8, mix: 'max' }), R('z2', 'Отсвет', 'beat', 'flash', { col: 'accent', bri: 58, p: { size: 0.5 }, where: { pos: 'rand' }, att: 0, dec: 420, prob: 14, follow: 0, prio: 6, mix: 'max' })] },
    { id: 'a-still', palette: 'gold', name: 'Ровный свет', note: 'Не движется: один цвет или плавный переход', rules: [R('s', 'Ровный свет', 'curve', 'steady', { src: { curve: 'loud' }, col: 'grad', bri: 86, follow: 0, prio: 1 })] },
  ].map((p) => Object.assign(Fx.normPreset(Object.assign({ simple: { calm: 60, melody: 50, density: 50, bri: 100, dyn: 0 } }, p)), { amb: true }));

  function score(calm) {
    const c = Math.min(100, Math.max(0, calm == null ? 60 : calm)), beat = Math.round(420 + 2600 * Math.pow(c / 100, 1.7)), n = Math.floor(LEN / beat), beats = Array.from({ length: n }, (_, i) => i * beat), bars = beats.map((_, i) => i).filter((i) => i % 4 === 0), F = LEN / 1000 * 5, h = Render.hash;
    const slow = (k, sp) => Score.enc(Array.from({ length: F }, (_, i) => { const x = i / 5 / sp, a = Math.floor(x), f = x - a, s = f * f * (3 - 2 * f); return 0.35 + 0.6 * (h(a, k, 5) + (h(a + 1, k, 5) - h(a, k, 5)) * s); }));
    return Score.open(Score.create({ key: 'ambient', name: 'без музыки', len: LEN, bpm: 60000 / beat, meter: 4, beats, bars, rate: 5, parts: [{ t: 0, end: LEN, kind: 'verse', label: 'A', energy: 60, rep: 0 }], curves: { loud: slow(1, 5), energy: slow(2, 9), tension: slow(3, 14) } }));
  }
  const Ambient = { LIST, LEN, get: (id) => LIST.find((p) => p.id === id) || null, DEFAULT: 'a-glow', score };
  if (typeof module !== 'undefined' && module.exports) module.exports = Ambient;
  else root.Ambient = Ambient;
})(typeof globalThis !== 'undefined' ? globalThis : this);
