/*
 * shared.js — настройки, одни на ноутбук и телефон: обращение, ассистенты, характер и длина ответов, звуки и голос, речь на ленте, цвет аварийного света. Без DOM.
 * Подключение: window.Shared / require('./shared.js'). Своими у каждого остаются громкость, колонка, «слушать постоянно», телефон близкого человека.
 *
 * Запись: {v: 1, at: {ключ: когда поменяли}, val: {ключ: значение}}. Поменяли в двух местах — остаётся последнее; поменяли только в одном — оно.
 * merge(a, b) → общее; same(a, b); norm(x); rev(x) — короткая подпись: другая — на ноутбуке что-то поменялось.
 * create({store, bind: {ключ: {get(), set(значение)}}, hub: {sync(запись) → общая запись}, now(), first — как было из коробки: {ключ: значение}}) → {tick(), pull(), doc}
 *   tick() — заметить здешнюю правку и отдать её; pull() — спросить, не поменялось ли там. Без связи правка ждёт.
 * hubOf({read(), write(запись), changed()}) → {sync(запись | null), rev()} — на ноутбуке: хранит и сводит.
 */
(function (root) {
  'use strict';
  const KEYS = ['wake', 'assist', 'chat', 'speak', 'speech', 'em'], ROOM = 20000, isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  // порядок полей у телефона и ноутбука может быть разным — сравнивать по содержанию
  const flat = (x) => JSON.stringify(x, (k, v) => (isObj(v) ? Object.keys(v).sort().reduce((r, q) => { r[q] = v[q]; return r; }, {}) : v));
  const blank = () => ({ v: 1, at: {}, val: {} });
  function norm(x) { const r = blank(); if (isObj(x) && isObj(x.val)) KEYS.forEach((k) => { const v = x.val[k]; if (v === undefined || v === null || flat(v).length > ROOM) return; r.val[k] = v; r.at[k] = Math.max(0, +(x.at && x.at[k]) || 0); }); return r; }
  function merge(a, b) { a = norm(a); b = norm(b); const r = blank(); KEYS.forEach((k) => { const A = k in a.val, B = k in b.val; if (!A && !B) return; const t = !B || (A && a.at[k] >= b.at[k]) ? a : b; r.val[k] = t.val[k]; r.at[k] = t.at[k]; }); return r; }
  const same = (a, b) => flat(norm(a)) === flat(norm(b));
  function rev(x) { const t = flat(norm(x)); let h = 2166136261; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); return (h >>> 0).toString(36); }
  function create(o) {
    const now = o.now || (() => Date.now()); let doc = norm(o.store.get('shared', null)), run = null, dirty = false; const last = {}, save = () => o.store.set('shared', doc);
    // первый запуск: поменянное когда-то раньше важнее заводского, но слабее любой новой правки
    KEYS.forEach((k) => { if (!o.bind[k]) return; const v = o.bind[k].get(); last[k] = flat(v); if (!(k in doc.val)) { doc.val[k] = v; doc.at[k] = o.first && flat(o.first[k]) !== last[k] ? 1 : 0; dirty = true; } else if (flat(doc.val[k]) !== last[k]) { doc.val[k] = v; doc.at[k] = now(); dirty = true; } }); if (dirty) save();
    function look() { let ch = false; KEYS.forEach((k) => { if (!o.bind[k]) return; const v = o.bind[k].get(), f = flat(v); if (f === last[k]) return; last[k] = f; doc.val[k] = JSON.parse(f); doc.at[k] = Math.max(now(), (doc.at[k] || 0) + 1); ch = true; }); if (ch) { dirty = true; save(); } return ch; }
    function take(x) { const was = doc; doc = merge(x, doc); /* поменяли одновременно — как на ноутбуке */ KEYS.forEach((k) => { if (!o.bind[k] || !(k in doc.val) || flat(doc.val[k]) === flat(was.val[k])) return; o.bind[k].set(JSON.parse(flat(doc.val[k]))); last[k] = flat(o.bind[k].get()); }); save(); }
    function go() { if (run) return run; const sent = doc; return (run = Promise.resolve().then(() => o.hub.sync(sent)).then((r) => { run = null; if (!r) return false; if (flat(sent) === flat(doc)) dirty = false; look(); take(r); return true; }, () => { run = null; return false; })); }
    return { get doc() { return doc; }, get dirty() { return dirty; }, tick() { look(); return dirty ? go() : Promise.resolve(true); }, pull: () => { look(); return go(); } };
  }
  function hubOf(o) { let doc = norm(o.read()); return { rev: () => rev(doc), get doc() { return doc; }, sync(x) { if (x) { const n = merge(doc, x); if (!same(n, doc)) { doc = n; o.write(doc); if (o.changed) o.changed(); } } return doc; } }; }
  const Shared = { KEYS, blank, norm, merge, same, rev, flat, create, hubOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = Shared;
  else root.Shared = Shared;
})(typeof globalThis !== 'undefined' ? globalThis : this);
