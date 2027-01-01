/*
 * assist.js — ассистенты: у каждого своё обращение, что ему можно, как отвечает, своя память. Без DOM и сети.
 * Подключение: до chat.js и voice.js; window.Assist / require('./assist.js').
 *
 * Главный — прежний помощник: его обращение и характер живут в настройках голоса и беседы. Здесь — остальные, до MAX:
 *   {id, name — обращение, on, kind: 'home' | 'game', light — можно менять свет и музыку, web — можно в интернет, answer, brain, mem, char, own, from, to}
 *   answer: 'none' — делает молча; 'simple' — коротко, что сделал; 'chat' — беседой; 'both' — на приказ коротко, на остальное беседой. Свет нельзя — только беседа.
 *   brain: 'main' — та же нейросеть, что у главного; 'best' — «Точнее», 'fast' — «Быстрее»: другая загружается, когда к нему обратились.
 *   mem: 'main' — общая память, 'own' — своя, отдельная, 'none' — без памяти.
 *   kind 'game' — говорит с игроками, а не с хозяйкой: подсказка другая (chat-ai.js), память — то, что ему положено знать; свет не меняет, в интернет не ходит.
 * hear(фраза, [обращение главного, …], список, afterWake) → {as: ассистент | null — главный, rest: фраза без обращения} | null — никого не звали
 * clash(список, имя главного) → имена, которые на слух не различить; mix(ассистент, настройки беседы) → настройки для его ответа; does(ассистент) → словами, что он делает
 */
(function (root) {
  'use strict';
  const MAX = 7, NAME = 20, ANSWER = { both: ['На приказ — коротко, на остальное — беседой', 'приказы и беседа'], simple: ['Коротко говорит, что сделал', 'отвечает коротко'], chat: ['Всегда беседой', 'отвечает беседой'], none: ['Делает молча', 'делает молча'] }, BRAIN = { main: 'Как у главного', best: 'Точнее', fast: 'Быстрее' }, MEM = { main: 'Общая', own: 'Своя', none: 'Без памяти' }, CH = ['dark', 'warm', 'witty', 'own', 'mem'];
  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x), cl = (t, n) => String(t == null ? '' : t).replace(/[\u0000-\u001f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n), num = (v, a, b, d) => (v == null || !isFinite(+v) ? d : Math.min(b, Math.max(a, Math.round(+v)))), pick = (v, l, d) => (Object.prototype.hasOwnProperty.call(l, v) ? v : d);
  const okId = (v) => typeof v === 'string' && /^[a-z0-9]{2,16}$/.test(v) && v !== 'main', newId = () => 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  function one(x) {
    x = isObj(x) ? x : {}; const game = x.kind === 'game', light = !game && x.light !== false, r = { id: okId(x.id) ? x.id : newId(), name: cl(x.name, NAME).replace(/[,.!?:;«»"]/g, '').trim() || 'Помощник', on: x.on !== false, kind: game ? 'game' : 'home', light, web: !game && !!x.web, answer: light ? pick(x.answer, ANSWER, 'both') : 'chat', brain: pick(x.brain, BRAIN, 'main'), mem: pick(x.mem, MEM, game ? 'own' : 'main'), char: CH.includes(x.char) ? x.char : game ? 'own' : 'dark', own: cl(x.own, 300), from: num(x.from, 20, 400, game ? 40 : 60), to: num(x.to, 60, 600, game ? 220 : 160) };
    if (r.to < r.from + 40) r.to = Math.min(600, r.from + 40); return r;
  }
  function norm(l) { const seen = new Set(); return (Array.isArray(l) ? l : []).filter(isObj).map(one).filter((a) => !seen.has(a.id) && seen.add(a.id)).slice(0, MAX); }
  // звали кого-то из списка — его; длинное обращение важнее короткого («Искра два» — не «Искра»)
  function hear(text, main, list, afterWake) {
    const l = [{ as: null, name: main }].concat((list || []).filter((a) => a.on).map((a) => ({ as: a, name: a.name }))).filter((x) => x.name).sort((a, b) => b.name.split(' ').length - a.name.split(' ').length || b.name.length - a.name.length);
    const low = (t) => String(t).toLowerCase().replace(/ё/g, 'е'), exact = (x) => low(text).replace(/[^a-zа-яіїєґ0-9 ]+/g, ' ').trim().split(/\s+/).slice(0, 3).includes(low(x.name).split(' ')[0]); // сначала — кого назвали точно, потом — похоже на слух
    for (const x of l.filter(exact).concat(l)) { const rest = afterWake(text, x.name); if (rest != null) return { as: x.as, rest }; } return null;
  }
  const sound = (t) => String(t).toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ0-9 ]+/g, '').replace(/(.)\1/g, '$1').trim();
  function clash(list, main, afterWake) { const all = [main].concat(norm(list).filter((a) => a.on).map((a) => a.name)), bad = new Set(); all.forEach((a, i) => all.forEach((b, j) => { if (i < j && (sound(a) === sound(b) || (afterWake && (afterWake(a, b) === '' || afterWake(b, a) === '')))) { bad.add(a); bad.add(b); } })); return [...bad]; }
  const mix = (a, c) => (a ? Object.assign({}, c, { on: a.answer === 'chat' || a.answer === 'both', simple: a.answer !== 'chat', self: a.light, char: a.char, own: a.own, from: a.from, to: a.to }) : c);
  const does = (a) => [a.kind === 'game' ? 'говорит с игроками' : a.light ? 'меняет свет и музыку' : 'свет не трогает', ANSWER[a.answer][1], a.web ? 'ходит в интернет' : '', a.mem === 'own' ? 'своя память' : a.mem === 'none' ? 'без памяти' : ''].filter(Boolean).join(', ');
  // заготовки — по примерам автора
  const START = [['light', 'Свет без слов', { name: 'Вспышка', answer: 'none', mem: 'none' }], ['simple', 'Коротко', { name: 'Помощник', answer: 'simple', mem: 'none' }], ['talk', 'Только беседа, без света', { name: 'Собеседник', light: false }], ['game', 'Для игры', { name: 'Оракул', kind: 'game', brain: 'best' }]];

  const Assist = { MAX, NAME, ANSWER, BRAIN, MEM, START, norm, one, hear, clash, mix, does, newId, okId };
  if (typeof module !== 'undefined' && module.exports) module.exports = Assist;
  else root.Assist = Assist;
})(typeof globalThis !== 'undefined' ? globalThis : this);
