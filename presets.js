/*
 * presets.js — готовые наборы реакций (fx.js). Без DOM. window.Presets / require('./presets.js').
 * Порядок слоёв: фон (0–1) → аккорды и бас (2–3) → мелодия и голос (4–5) → барабаны (6–7) → нарастания и сбросы (8–9).
 * Главные приёмы (вся лента, белый, строб) — только на сбросах и крэшах: если они идут всё время, сброс не читается.
 */
(function (root) {
  'use strict';
  const Fx = root.Fx || (typeof require === 'function' ? require('./fx.js') : null);
  const R = (id, name, tr, fx, o) => { o = o || {}; const src = Object.assign({ tr }, o.src || {}); const r = Object.assign({ id, name, fx }, o, { src }); return r; };
  const bed = (o) => R('bed', 'Живой фон', 'curve', 'bed', Object.assign({ src: { curve: 'energy' }, p: { size: 0.5, time: 6 }, bri: 16, follow: 70, prio: 0, col: 'grad' }, o));
  const drop = (o) => R('drop', 'Сброс — вся лента', 'drop', 'flash', Object.assign({ col: 'hot', bri: 100, att: 0, dec: 1100, follow: 20, prio: 9, mix: 'max', duck: 80 }, o));
  const dropWave = (o) => R('dropw', 'Сброс — волна от центра', 'drop', 'wave', Object.assign({ col: 'main', bri: 100, p: { size: 0.6, time: 2 }, where: { pos: 'center', mirror: true }, follow: 0, prio: 8 }, o));
  const build = (o) => R('build', 'Нарастание — смыкание к центру', 'build', 'fill', Object.assign({ col: 'accent', bri: 70, p: { size: 1 }, where: { pos: 'center', mirror: true }, dec: 200, follow: 30, prio: 7, mix: 'max' }, o));
  const stop = (o) => R('stop', 'Пауза — темнота', 'stop', 'dark', Object.assign({ bri: 96, att: 30, dec: 60, follow: 0, prio: 9 }, o));
  const crash = (o) => R('crash', 'Крэш — волна', 'crash', 'wave', Object.assign({ col: 'hot', bri: 60, p: { size: 0.5, time: 2 }, where: { pos: 'center', mirror: true }, prio: 7, mix: 'max' }, o));

  const LIST = [
    { id: 'uni', name: 'Универсальный', note: 'Барабаны, бас и мелодия — каждый по-своему, сбросы — вся лента', rules: [
      bed(),
      R('chord', 'Аккорды — тихая заливка', 'chord', 'wash', { mix: 'over', col: 'pitch', bri: 14, p: { size: 1, time: 2, dir: 'alt' }, dec: 2500, follow: 30, prio: 1, gap: 400 }),
      R('bass', 'Бас — тёмные пятна по высоте', 'bass', 'note', { col: 'second', bri: 42, p: { size: 0.3, hold: true, glide: 40 }, where: { pos: 'pitch', mirror: true }, att: 25, dec: 220, prio: 2 }),
      R('lead', 'Мелодия — светлая точка по высоте', 'lead', 'note', { col: 'pitch', bri: 78, p: { size: 0.09, hold: true, glide: 30 }, where: { pos: 'pitch' }, att: 12, dec: 260, prio: 5, mix: 'max' }),
      R('vocal', 'Голос — мягкий свет', 'vocal', 'note', { col: 'accent', bri: 55, p: { size: 0.22, hold: true, glide: 60 }, where: { pos: 'pitch' }, att: 70, dec: 420, prio: 4, mix: 'max' }),
      R('kick', 'Бочка — рост от центра', 'kick', 'pulse', { col: 'main', bri: 82, p: { size: 0.42 }, where: { pos: 'center' }, att: 0, dec: 260, prio: 6, duck: 35 }),
      R('snare', 'Малый — удар от краёв', 'snare', 'pulse', { col: 'accent', bri: 85, p: { size: 0.26 }, where: { pos: 'edges' }, att: 0, dec: 210, prio: 6, duck: 20 }),
      R('hat', 'Тарелки — искры', 'hat', 'sparks', { col: 'hot', bri: 30, p: { count: 3 }, dec: 130, prio: 3, follow: 80 }),
      R('tom', 'Томы — по шагам', 'tom', 'note', { col: 'second', bri: 70, p: { size: 0.18 }, where: { pos: 'step' }, dec: 240, prio: 6 }),
      crash(), build(), dropWave(), drop(), stop(),
    ] },
    { id: 'club', name: 'Клубный', note: 'Ритм впереди: бочка, строб в нарастании, плотные искры', simple: { calm: 35, melody: 35, density: 60, dyn: 70 }, rules: [
      bed({ bri: 12, col: 'grad' }),
      R('bass', 'Бас — волны от центра', 'bass', 'wave', { col: 'second', bri: 45, p: { size: 0.3, time: 1 }, where: { pos: 'center', mirror: true }, prio: 2, gap: 90 }),
      R('kick', 'Бочка — рост от центра', 'kick', 'pulse', { col: 'main', bri: 95, p: { size: 0.6 }, where: { pos: 'center' }, att: 0, dec: 230, prio: 6, duck: 55 }),
      R('snare', 'Малый — вспышка краёв', 'snare', 'pulse', { col: 'hot', bri: 80, p: { size: 0.3 }, where: { pos: 'edges' }, att: 0, dec: 170, prio: 6, duck: 30 }),
      R('hat', 'Тарелки — искры', 'hat', 'sparks', { col: 'accent', bri: 42, p: { count: 5 }, dec: 100, prio: 3 }),
      R('lead', 'Мелодия — кометы', 'lead', 'comet', { col: 'accent', bri: 60, p: { size: 0.22, time: 1.5, dir: 'alt' }, prio: 4, gap: 160 }),
      R('strobe', 'Нарастание — строб чаще и чаще', 'build', 'strobe', { col: 'hot', bri: 55, p: { rate: 13 }, dec: 60, prio: 8, follow: 0, mix: 'max' }),
      crash({ bri: 75 }), build({ bri: 60, prio: 5 }), dropWave(), drop({ dec: 1400 }), stop(),
    ] },
    { id: 'melody', name: 'Мелодия', note: 'Ноты рисуют линию по ленте, барабаны едва заметны', simple: { calm: 60, melody: 75, density: 50, dyn: 55 }, rules: [
      bed({ bri: 14, p: { size: 0.8, time: 10 } }),
      R('chord', 'Аккорды — смена цвета', 'chord', 'wash', { mix: 'over', col: 'pitch', bri: 22, p: { size: 1, time: 3, dir: 'alt' }, dec: 4000, follow: 20, prio: 1, gap: 500 }),
      R('bass', 'Бас — дно', 'bass', 'note', { col: 'main', bri: 38, p: { size: 0.4, hold: true, glide: 60 }, where: { pos: 'pitch', mirror: true }, att: 50, dec: 400, prio: 2 }),
      R('lead', 'Мелодия — точка по высоте', 'lead', 'note', { col: 'pitch', bri: 95, p: { size: 0.08, hold: true, glide: 45 }, where: { pos: 'pitch' }, att: 15, dec: 600, prio: 6, mix: 'max' }),
      R('trail', 'Мелодия — отзвук искрами', 'lead', 'sparks', { col: 'pitch', bri: 35, p: { count: 4, size: 0.18 }, where: { pos: 'pitch' }, dec: 700, prio: 3 }),
      R('vocal', 'Голос — широкое тёплое пятно', 'vocal', 'note', { col: 'accent', bri: 75, p: { size: 0.26, hold: true, glide: 80 }, where: { pos: 'pitch' }, att: 90, dec: 700, prio: 5, mix: 'max' }),
      R('kick', 'Бочка — лёгкий толчок', 'kick', 'pulse', { col: 'main', bri: 30, p: { size: 0.25 }, where: { pos: 'center' }, dec: 220, prio: 2 }),
      R('snare', 'Малый — блик по краям', 'snare', 'pulse', { col: 'second', bri: 28, p: { size: 0.15 }, where: { pos: 'edges' }, dec: 200, prio: 2 }),
      crash({ bri: 40 }), build({ bri: 45 }), dropWave({ bri: 80 }), drop({ bri: 80, dec: 1800, col: 'accent' }), stop({ bri: 85 }),
    ] },
    { id: 'calm', name: 'Спокойный', note: 'Медленные волны и дыхание, без вспышек', simple: { calm: 80, melody: 60, density: 35, dyn: 45 }, rules: [
      bed({ bri: 26, p: { size: 0.9, time: 14 } }),
      R('breath', 'Дыхание с музыкой', 'curve', 'breathe', { src: { curve: 'loud' }, col: 'main', bri: 16, p: { time: 8 }, follow: 60, prio: 0 }),
      R('chord', 'Аккорды — цвет медленно меняется', 'chord', 'wash', { mix: 'over', col: 'pitch', bri: 27, p: { size: 1, time: 6, dir: 'alt' }, dec: 7000, follow: 20, prio: 1, gap: 1200 }),
      R('lead', 'Мелодия — мягкие пятна', 'lead', 'note', { col: 'pitch', bri: 70, p: { size: 0.24, hold: true, glide: 90 }, where: { pos: 'pitch' }, att: 160, dec: 1100, prio: 4, mix: 'max', gap: 220 }),
      R('vocal', 'Голос — тёплый свет', 'vocal', 'note', { col: 'accent', bri: 68, p: { size: 0.36, hold: true, glide: 90 }, where: { pos: 'pitch' }, att: 200, dec: 1200, prio: 4, mix: 'max', gap: 220 }),
      R('part', 'Новая часть — волна', 'part', 'wave', { col: 'second', bri: 45, p: { size: 0.7, time: 6 }, where: { pos: 'center', mirror: true }, prio: 5, follow: 0 }),
      drop({ bri: 55, col: 'accent', att: 250, dec: 3500, duck: 20 }), stop({ bri: 60, att: 200, dec: 300 }),
    ] },
    { id: 'rock', name: 'Живые инструменты', note: 'Малый и крэши ярко, гитара и голос — середина ленты', simple: { calm: 42, melody: 50, density: 50, dyn: 60 }, rules: [
      bed({ bri: 18, p: { size: 0.3, time: 3 }, src: { curve: 'mid' } }),
      R('chord', 'Аккорды — толчок цвета', 'chord', 'flash', { col: 'pitch', bri: 34, p: { size: 0.9 }, where: { pos: 'center' }, att: 10, dec: 600, prio: 2, gap: 200 }),
      R('bass', 'Бас — низ ленты', 'bass', 'note', { col: 'main', bri: 45, p: { size: 0.35, hold: true }, where: { pos: 'pitch', mirror: true }, att: 15, dec: 200, prio: 2 }),
      R('vocal', 'Голос — свет в середине', 'vocal', 'note', { col: 'accent', bri: 70, p: { size: 0.3, hold: true, glide: 60 }, where: { a: 0.2, b: 0.8, pos: 'pitch' }, att: 50, dec: 380, prio: 5, mix: 'max' }),
      R('lead', 'Соло — точка по высоте', 'lead', 'note', { col: 'pitch', bri: 70, p: { size: 0.1, hold: true, glide: 40 }, where: { pos: 'pitch' }, dec: 260, prio: 4, mix: 'max' }),
      R('kick', 'Бочка — четверти ленты', 'kick', 'pulse', { col: 'main', bri: 72, p: { size: 0.3 }, where: { pos: 'step' }, dec: 200, prio: 6, duck: 20 }),
      R('snare', 'Малый — вся лента коротко', 'snare', 'flash', { col: 'hot', bri: 52, p: { size: 1 }, where: { pos: 'all' }, dec: 150, prio: 6, duck: 25 }),
      R('hat', 'Тарелки — искры', 'hat', 'sparks', { col: 'second', bri: 26, p: { count: 3 }, dec: 110, prio: 3 }),
      R('tom', 'Томы — шагами', 'tom', 'note', { col: 'accent', bri: 85, p: { size: 0.2 }, where: { pos: 'step' }, dec: 260, prio: 7 }),
      crash({ bri: 80 }), build(), dropWave(), drop(), stop(),
    ] },
    { id: 'beat', name: 'Только ритм', note: 'Когда мелодии нет: шаги по долям, волны, искры', simple: { calm: 45, melody: 30, density: 50, dyn: 60 }, rules: [
      bed({ bri: 12 }),
      R('bar', 'Такт — заливка', 'bar', 'wash', { mix: 'over', col: 'grad', bri: 24, p: { size: 1, time: 2, dir: 'alt' }, dec: 1500, prio: 1, where: { pos: 'step' } }),
      R('kick', 'Бочка — шагами', 'kick', 'pulse', { col: 'main', bri: 85, p: { size: 0.28 }, where: { pos: 'step' }, dec: 240, prio: 6, duck: 25 }),
      R('snare', 'Малый — волна от центра', 'snare', 'wave', { col: 'accent', bri: 80, p: { size: 0.25, time: 0.9 }, where: { pos: 'center', mirror: true }, prio: 6 }),
      R('hat', 'Тарелки — бегущие точки', 'hat', 'note', { col: 'hot', bri: 34, p: { size: 0.04 }, where: { pos: 'step' }, dec: 120, prio: 3 }),
      R('tom', 'Томы — кометы', 'tom', 'comet', { col: 'second', bri: 75, p: { size: 0.3, time: 1, dir: 'alt' }, prio: 6 }),
      R('bass', 'Бас — дно', 'bass', 'note', { col: 'second', bri: 36, p: { size: 0.35, hold: true }, where: { pos: 'pitch', mirror: true }, dec: 200, prio: 2 }),
      crash(), build(), dropWave(), drop(), stop(),
    ] },
  ].map(Fx.normPreset);
  const Presets = { LIST, get: (id) => LIST.find((p) => p.id === id) || null, DEFAULT: 'uni' };
  if (typeof module !== 'undefined' && module.exports) module.exports = Presets;
  else root.Presets = Presets;
})(typeof globalThis !== 'undefined' ? globalThis : this);
