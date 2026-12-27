/*
 * colors.js — наборы цветов: готовые и свои, общие для музыки, пульта и редактора (С-107). Без DOM.
 * Подключение: до fx.js; window.Colors / require('./colors.js').
 *
 * Набор — пять цветов: фон, главный, второй, акцент, самый яркий (ROLES).
 * create({get(k, d), set(k, v), now}) → own() / list() (готовые + свои) / get(id) / add(имя, цвета) / copy(id, имя) / save({id, name, c}) / remove(id)
 *   recent() — последние использованные; use('#RRGGBB'); take(список) — из пакета: новое добавить, изменённое позже — заменить.
 * Хранится в 'colors.sets' и 'colors.recent'; прежняя «Своя» палитра музыки ('music.ownPal') переезжает набором «Своя» один раз.
 */
(function (root) {
  'use strict';
  const ROLES = ['Фон', 'Главный', 'Второй', 'Акцент', 'Самый яркий'];
  const READY = {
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
  const NEW = ['#100010', '#FF3C00', '#0050FF', '#FFC800', '#FFFFFF'], RECENT = 14, MAX = 300;
  const hex = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c).toUpperCase() : null);
  const five = (c) => (Array.isArray(c) && c.length === 5 && c.every(hex) ? c.map(hex) : null);
  const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => hex(x) === hex(b[i]));
  const norm = (x) => { const c = x && five(x.c); return c && /^[\w-]{1,40}$/.test(String(x.id || '')) && !READY[x.id] ? { id: String(x.id), name: String(x.name || '').trim().slice(0, 40) || 'Набор', c, updated: isFinite(x.updated) ? +x.updated : 0 } : null; };

  function create(o) {
    const now = o.now || (() => Date.now()), subs = [];
    const raw = () => { const l = o.get('colors.sets', null); return Array.isArray(l) ? l.map(norm).filter(Boolean) : null; };
    const put = (l) => { o.set('colors.sets', l.slice(0, MAX)); subs.slice().forEach((f) => f()); };
    if (raw() == null) { const p = five(o.get('music.ownPal', null)); o.set('colors.sets', p ? [{ id: 'own', name: 'Своя', c: p, updated: now() }] : []); }
    const own = () => raw() || [], uniq = (n) => { const l = api.list().map((s) => s.name); let r = n, k = 2; while (l.includes(r)) r = n + ' ' + k++; return r; };
    const api = {
      own, on(f) { subs.push(f); },
      list: () => Object.keys(READY).map((id) => ({ id, name: READY[id].name, c: READY[id].c.slice(), ready: true })).concat(own()),
      get: (id) => (READY[id] ? { id, name: READY[id].name, c: READY[id].c.slice(), ready: true } : own().find((s) => s.id === id) || null),
      add(name, c) { const l = own(); let n = String(name || '').trim(); if (!n) { let k = 1; while (l.some((s) => s.name === 'Набор ' + k)) k++; n = 'Набор ' + k; } const s = norm({ id: 'c-' + now().toString(36) + Math.floor(Math.random() * 46656).toString(36), name: uniq(n), c: five(c) || NEW, updated: now() }); l.push(s); put(l); return s; },
      copy(id, name) { const s = api.get(id); return s ? api.add(name || (s.ready ? s.name + ' — мой' : s.name + ' — копия'), s.c) : null; },
      save(x) { const l = own(), i = l.findIndex((s) => s.id === x.id); if (i < 0) return null; const s = norm(Object.assign({}, l[i], x, { updated: now() })); if (!s) return null; l[i] = s; put(l); return s; },
      remove(id) { put(own().filter((s) => s.id !== id)); },
      find: (c) => api.list().find((s) => same(s.c, c)) || null,
      recent: () => { const l = o.get('colors.recent', []); return (Array.isArray(l) ? l : []).map(hex).filter(Boolean).slice(0, RECENT); },
      use(c) { const h = hex(c); if (h) o.set('colors.recent', [h].concat(api.recent().filter((x) => x !== h)).slice(0, RECENT)); },
      take(list) { const l = own(); let n = 0; (Array.isArray(list) ? list : []).map(norm).filter(Boolean).forEach((s) => { const i = l.findIndex((x) => x.id === s.id); if (i < 0) { l.push(s); n++; } else if (s.updated > l[i].updated && (s.name !== l[i].name || !same(s.c, l[i].c))) { l[i] = s; n++; } }); if (n) put(l); return n; },
    };
    return api;
  }
  const Colors = { ROLES, READY, NEW, hex, five, same, norm, create };
  if (typeof module !== 'undefined' && module.exports) module.exports = Colors;
  else root.Colors = Colors;
})(typeof globalThis !== 'undefined' ? globalThis : this);
