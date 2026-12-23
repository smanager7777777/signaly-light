/*
 * director.js — «умный режиссёр»: по партитуре сам составляет набор реакций под трек. Без DOM.
 * Подключение: после score.js, fx.js; window.Director / require('./director.js').
 *
 * direct(партитура, {seed}) → набор (fx.js) — обычные правила, их можно править; seed — «Другой вариант».
 * Как думает:
 *   — у каждой части ступень 0…4 по энергии в этом треке: внизу фон и мелодия, вверху — всё сразу;
 *   — каждой музыке (букве) — свой почерк бочки, малого и мелодии; повтор узнаваем, но с вариацией;
 *   — самые яркие приёмы (вся лента, белый, строб) — только на сбросах; строб — перед одним, главным; последний сильный повтор — самый богатый;
 *   — нет ударных или мелодии — их работу берут аккорды, бас, доли.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Score = root.Score || (req ? req('./score.js') : null), Fx = root.Fx || (req ? req('./fx.js') : null), Render = root.Render || (req ? req('./render.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  // что в какой части есть: событий на долю
  function look(sc) {
    const s = sc.score, P = sc.parts.length ? sc.parts : [{ t: 0, end: sc.len, kind: 'verse', label: 'A', energy: 60, rep: 0 }];
    const beat = 60000 / (s.bpm || 120), out = P.map((p, i) => { const d = {}; Score.ORDER.forEach((k) => { const l = sc.tracks[k] || []; let n = 0; for (let j = Math.max(0, Score.last(l, p.t - 1, (e) => e[0]) + 1); j < l.length && l[j][0] < p.end; j++) if (l[j][4] >= 35) n++; d[k] = n / Math.max(1, (p.end - p.t) / beat); }); return { i, p, d }; });
    const E = P.map((p) => p.energy), hi = Math.max(...E), lo = Math.min(...E, 0.6 * hi);
    out.forEach((x) => { const r = (x.p.energy - lo) / Math.max(1, hi - lo); x.lv = x.p.kind === 'drop' ? 4 : x.p.kind === 'build' ? 2 : r > 0.93 && (x.p.kind === 'chorus' || P.length < 4) ? 4 : r > 0.75 ? 3 : r > 0.5 ? 2 : r > 0.22 ? 1 : 0; });
    if (hi < 45) out.forEach((x) => { x.lv = Math.min(x.lv, 2); }); // тихий трек остаётся тихим
    const all = {}; Score.ORDER.forEach((k) => { all[k] = (sc.tracks[k] || []).length / Math.max(1, sc.len / beat); });
    return { parts: out, all, energy: E.reduce((a, b) => a + b, 0) / E.length / 100, bpm: s.bpm || 120 };
  }

  function direct(score, o) {
    o = o || {};
    const sc = score.curve ? score : Score.open(score), L = look(sc), seed = (Render.seedOf(sc.score.key || sc.score.name || 'x') + (o.seed | 0) * 7919) | 0;
    const rnd = (k) => Render.hash(seed, k, 21), pick = (a, k) => a[Math.floor(rnd(k) * a.length) % a.length];
    const drums = L.all.kick + L.all.snare, mel = L.all.lead + L.all.vocal, letters = [...new Set(L.parts.map((x) => x.p.label))];
    const quiet = drums < 0.12, fast = L.bpm > 150, rules = [], groups = {};
    const add = (id, name, tr, fx, x, at) => { const r = Object.assign({ id, name, fx }, x, { src: Object.assign({ tr, at: at || [] }, x.src || {}) }); rules.push(r); return r; };
    // одинаковые реакции разных частей — одно правило со списком мест
    const put = (id, name, tr, fx, x, i) => { const k = id + JSON.stringify([fx, x]); if (groups[k]) { groups[k].src.at.push(i); return; } const n = Object.keys(groups).filter((q) => q.startsWith(id + '[') || q.startsWith(id + '{')).length; groups[k] = add(id + (n ? n + 1 : ''), name + (n ? ' (' + (n + 1) + ')' : ''), tr, fx, x, [i]); };
    const long = Math.round(L.bpm > 120 ? 2 : 1.4);

    // почерки: перемешаны зерном, у каждой буквы — свой
    const shuffle = (a, k) => a.map((v, i) => [Render.hash(seed, i, k), v]).sort((p, q) => p[0] - q[0]).map((q) => q[1]);
    const KICK = shuffle([
      { fx: 'pulse', p: { size: 0.44 }, where: { pos: 'center' }, dec: 260 }, { fx: 'pulse', p: { size: 0.3 }, where: { pos: 'step' }, dec: 240 },
      { fx: 'wave', p: { size: 0.32, time: 1 }, where: { pos: 'center', mirror: true }, dec: 300 }, { fx: 'pulse', p: { size: 0.36 }, where: { pos: 'edges' }, dec: 250 },
    ], 31);
    const SNARE = shuffle([
      { fx: 'pulse', p: { size: 0.27 }, where: { pos: 'edges' }, dec: 200 }, { fx: 'wave', p: { size: 0.22, time: 0.8 }, where: { pos: 'edges' }, dec: 200 },
      { fx: 'sparks', p: { count: 14 }, where: { pos: 'all' }, dec: 260 }, { fx: 'pulse', p: { size: 0.24 }, where: { pos: 'center' }, dec: 190 },
    ], 32);
    const LEAD = shuffle([
      { fx: 'note', p: { size: 0.09, hold: true, glide: 35 }, where: { pos: 'pitch' }, att: 12, dec: 300 }, { fx: 'note', p: { size: 0.12, hold: true, glide: 20 }, where: { pos: 'pitch', mirror: true }, att: 12, dec: 380 },
      { fx: 'comet', p: { size: 0.2, time: long, dir: 'alt' }, where: { pos: 'all' }, gap: 170 },
    ], 33);
    const tops = L.parts.filter((x) => x.lv === 4), lastTop = tops.length > 1 ? tops[tops.length - 1].i : -1;

    add('bed', 'Живой фон', 'curve', 'bed', { src: { curve: 'energy' }, p: { size: pick([0.35, 0.55, 0.75], 1), time: quiet ? 12 : 6 }, col: 'grad', bri: quiet ? 26 : 16, follow: quiet ? 45 : 70, prio: 0 });
    L.parts.forEach((x) => {
      const { i, p, lv, d } = x, li = letters.indexOf(p.label), r2 = p.rep % 2, noLead = d.lead + d.vocal < 0.12, k = KICK[li % KICK.length], sn = SNARE[(li + (k.where.pos === 'edges' ? 1 : 0)) % SNARE.length], ld = LEAD[li % LEAD.length];
      const sn2 = sn.where.pos === k.where.pos ? SNARE.find((q) => q.where.pos !== k.where.pos) : sn; // бочка и малый — в разных местах
      // повтор: та же картинка, но в зеркале или с обратным ходом
      const vary = (q) => (r2 ? Object.assign({}, q, { where: Object.assign({}, q.where, q.where.pos === 'pitch' ? { mirror: !q.where.mirror } : {}) }) : q);
      if (d.chord > 0.02) put('chord', 'Аккорды — цвет', 'chord', 'wash', { mix: 'over', col: 'pitch', bri: [22, 19, 15, 13, 12][lv], p: { size: 1, time: lv < 2 ? 4 : 2, dir: 'alt' }, dec: lv < 2 ? 6000 : 2500, follow: 25, prio: 1, gap: lv < 2 ? 900 : 350 }, i);
      if (d.bass > 0.05 && lv > 0) put('bass', 'Бас', 'bass', 'note', { col: 'second', bri: [0, 28, 38, 42, 44][lv], p: { size: 0.3, hold: true, glide: 40 }, where: { pos: 'pitch', mirror: true }, att: 25, dec: 220, prio: 2 }, i);
      if (d.vocal > 0.05) put('vocal', 'Голос', 'vocal', 'note', { col: 'accent', bri: lv > 2 ? 58 : 66, p: { size: lv < 2 ? 0.3 : 0.2, hold: true, glide: 60 }, where: { a: 0.12, b: 0.88, pos: 'pitch' }, att: lv < 2 ? 120 : 60, dec: lv < 2 ? 700 : 400, prio: 4, mix: 'max' }, i);
      if (d.lead > 0.05) { const q = lv < 2 ? { fx: 'note', p: { size: 0.16, hold: true, glide: 60 }, where: { pos: 'pitch', mirror: !!r2 }, att: 70, dec: 800 } : vary(ld); put('lead', 'Мелодия', 'lead', q.fx, Object.assign({ col: 'pitch', bri: [62, 70, 74, 72, 70][lv], prio: 5, mix: 'max' }, q), i); }
      if (d.kick > 0.05) {
        if (lv >= 2) put('kick', 'Бочка', 'kick', k.fx, Object.assign({ col: r2 ? 'second' : 'main', bri: [0, 0, 68, 80, 92][lv], att: 0, prio: 6, duck: [0, 0, 20, 32, 45][lv] }, k, { dec: Math.round(k.dec * (fast ? 0.75 : 1)) }), i);
        else put('kicks', 'Бочка — тихо', 'kick', 'pulse', { col: 'main', bri: 26, p: { size: 0.2 }, where: { pos: 'center' }, dec: 220, prio: 3 }, i);
      }
      if (d.snare > 0.05 && lv > 0) { const roll = p.kind === 'build' && d.snare > 1.2; put(roll ? 'roll' : 'snare', roll ? 'Дробь — искры гуще' : 'Малый', 'snare', roll ? 'sparks' : sn2.fx, Object.assign({ col: 'accent', bri: [0, 34, 70, 80, 88][lv], att: 0, prio: 6, duck: lv > 2 && !roll ? 18 : 0 }, roll ? { p: { count: 8 }, dec: 200, follow: 90 } : sn2), i); }
      if (d.hat > 0.1 && lv > 0) put('hat', 'Тарелки', 'hat', 'sparks', { col: 'hot', bri: [0, 14, 24, 30, 36][lv], p: { count: lv > 3 ? 5 : 3 }, dec: 120, prio: 3, follow: 80 }, i);
      if (d.tom > 0.02) put('tom', 'Томы', 'tom', 'note', { col: 'second', bri: 75, p: { size: 0.18 }, where: { pos: 'step' }, dec: 240, prio: 6 }, i);
      // нет ни ударных, ни мелодии — дышать по долям; удары без мелодии наверху — шаги по тактам
      if (noLead && d.kick + d.snare < 0.1) put('breath', 'Дыхание', 'curve', 'breathe', { src: { curve: 'loud' }, col: 'main', bri: 18, p: { time: 4 }, follow: 50, prio: 0 }, i);
      else if (noLead && lv >= 3) put('bar', 'Такт — ход цвета', 'bar', 'wash', { mix: 'over', col: 'grad', bri: 13, p: { size: 1, time: 2, dir: 'alt' }, where: { pos: 'step' }, dec: 1500, prio: 1 }, i);
      if (lv === 4 && i === lastTop) { // последний сильный повтор — самый богатый
        put('last', 'Последний раз — волны на малый', 'snare', 'wave', { col: 'hot', bri: 40, p: { size: 0.18, time: 1 }, where: { pos: 'center', mirror: true }, prio: 5 }, i);
      }
    });
    // моменты: самый сильный сброс — отдельно
    const drops = sc.moments.filter((m) => m.kind === 'drop'), best = drops.slice().sort((a, b) => b.v - a.v || b.t - a.t)[0], builds = sc.moments.filter((m) => m.kind === 'build');
    if (sc.moments.some((m) => m.kind === 'crash')) add('crash', 'Крэш — волна', 'crash', 'wave', { col: 'hot', bri: drops.length ? 42 : 62, p: { size: 0.45, time: 2 }, where: { pos: 'center', mirror: true }, prio: 7, mix: 'max', src: { cmin: 60 } });
    if (builds.length) add('build', 'Нарастание — смыкание', 'build', 'fill', { col: 'accent', bri: 66, p: { size: 1 }, where: { pos: pick(['center', 'left'], 5), mirror: rnd(5) < 0.5 }, dec: 200, follow: 30, prio: 7, mix: 'max' });
    if (best && builds.length && !quiet) { const bi = sc.partAt(best.t - 200); add('strobe', 'Строб — только перед главным сбросом', 'build', 'strobe', { col: 'hot', bri: 48, p: { rate: 12 }, dec: 60, prio: 8, follow: 0, mix: 'max' }, bi >= 0 ? [bi, Math.max(0, sc.partAt(builds.filter((m) => m.t < best.t).slice(-1)[0] ? builds.filter((m) => m.t < best.t).slice(-1)[0].t + 80 : best.t - 200))] : []); }
    if (drops.length) {
      const bi = sc.partAt(best.t + 100), others = drops.filter((m) => m !== best).map((m) => sc.partAt(m.t + 100)).filter((i) => i >= 0 && i !== bi);
      add('dropw', 'Сброс — волна', 'drop', 'wave', { col: 'main', bri: 100, p: { size: 0.6, time: 2 }, where: { pos: 'center', mirror: true }, follow: 0, prio: 8 });
      add('drop', 'Главный сброс — вся лента', 'drop', 'flash', { col: 'hot', bri: quiet ? 60 : 100, att: quiet ? 200 : 0, dec: 1500, follow: 0, prio: 9, mix: 'max', duck: 80 }, bi >= 0 ? [bi] : []);
      if (others.length) add('drop2', 'Остальные сбросы', 'drop', 'flash', { col: 'accent', bri: 82, att: 0, dec: 900, follow: 20, prio: 9, mix: 'max', duck: 65 }, [...new Set(others)]);
    }
    if (sc.moments.some((m) => m.kind === 'stop')) add('stop', 'Пауза — темнота', 'stop', 'dark', { bri: 96, att: 30, dec: 60, follow: 0, prio: 9 });
    if (sc.moments.some((m) => m.kind === 'fill')) add('fill', 'Сбивка — искры', 'fill', 'sparks', { col: 'accent', bri: 60, p: { count: 16 }, dec: 500, prio: 5 });
    return Fx.normPreset({ id: 'auto', name: 'Режиссёр', note: describe(sc, L, drops.length), palette: paletteFor(sc, o.seed | 0), simple: { calm: quiet ? 60 : clamp(62 - 40 * L.energy, 25, 60), melody: drums < 0.4 ? 60 : 50, density: 50, bri: 100, dyn: 62 }, rules });
  }
  // «Другой вариант» меняет и цвета: 0 — палитра по настроению (auto), дальше — по кругу подходящих
  function paletteFor(sc, seed) { return seed ? Fx.autoPalettes(sc)[seed % 4] : 'auto'; }
  function describe(sc, L, drops) {
    const has = (k, n) => (L.all[k] > 0.05 ? [n] : []), a = [].concat(L.all.kick + L.all.snare > 0.12 ? ['ударные'] : [], has('bass', 'бас'), has('lead', 'мелодия'), has('vocal', 'голос'), has('chord', 'аккорды'));
    return Math.round(L.bpm) + ' уд/мин · ' + (a.join(', ') || 'без нот') + ' · частей ' + sc.parts.length + (drops ? ' · сбросов ' + drops : '');
  }
  const Director = { direct, look };
  if (typeof module !== 'undefined' && module.exports) module.exports = Director;
  else root.Director = Director;
})(typeof globalThis !== 'undefined' ? globalThis : this);
