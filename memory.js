/*
 * memory.js — память помощника: записи о хозяйке, которые остаются между разговорами. Правила — здесь (без DOM и файлов), хранит компьютер (windows/mem-file.js), телефон держит копию.
 * Подключение: window.Memory / require('./memory.js').
 *
 * Память: {v: 1, on, items: [{id, text, at, by: 'me' | 'ai'}]} — записала хозяйка или помощник сам.
 * apply(память, действие) → {mem, item, same} — новая память, прежняя не меняется. Действия: {op: 'add', id, text, at, by}, {op: 'edit', id, text, at}, {op: 'del', id}, {op: 'clear', at — забыть всё, что было до}, {op: 'on', v}.
 *   У действия свои id и время: сделанное на телефоне без ноутбука применяется позже, и повтор ничего не портит.
 * Настройка уведомлений (notice.js) — тоже запись: {id: 'say-<группа>', rule}, ставит её {op: 'rule', id, rule, text, gone — вернуть обычное}, несколько сразу — {op: 'rules', list}; в подсказку модели не идёт. Много записей разом — {op: 'list', list: [{id, text}], at, by}.
 * find(записи, слова) → записи по убыванию сходства; best(записи, слова) → одна самая похожая или null
 * pick(память, фраза, {max}) → {mem: [строки в подсказку], extra: [что вспомнилось к этой фразе из не поместившегося]}
 */
(function (root) {
  'use strict';
  const MAX = 3000, LEN = 200, BEST = 120, ROOM = 3600, GAME = 6500; // записей; знаков в записи; знаков памяти в подсказке (у ассистента на игре — GAME: разговоры у него короче) — остальное находится по словам фразы
  const tidy = (t) => { const s = String(t == null ? '' : t).replace(/[\u0000-\u001f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LEN); return s.charAt(0).toUpperCase() + s.slice(1); };
  const STOP = new Set('и в во на с со к ко о об у за по до от из не ни но а что как это эта этот я мне меня мой моя мое мои мы нас нам она ее ей он его ему их они ты тебе тебя мной зовут есть был была были быть же ли бы очень'.split(' '));
  // основа слова: без окончания — «кота», «коту», «котом» → «кот»
  const END = /(иями|ями|ами|иях|ого|его|ому|ему|ыми|ими|ешь|ишь|ете|ите|ать|ять|ить|еть|ает|яет|ают|яют|ала|ила|ела|али|или|ели|ия|ию|ии|ая|яя|ое|ее|ые|ие|ый|ий|ой|ей|ую|юю|ом|ем|ам|ям|ах|ях|ов|ев|ет|ит|ют|ут|ат|ят|ла|ло|ли|[аяоеыиуюьйъ])$/, stem = (w) => { const s = w.replace(END, ''); return s.length >= 3 ? s : w.length > 3 ? w.slice(0, 3) : w; }, words = (t) => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ0-9]+/g, ' ').trim().split(' ').filter(Boolean), key = (t) => [...new Set(words(t).filter((w) => !STOP.has(w)).map(stem))];
  const eq = (a, b) => a === b || (Math.min(a.length, b.length) >= 3 && Math.abs(a.length - b.length) <= 2 && (a.startsWith(b) || b.startsWith(a)));
  const share = (q, k) => (q.length ? q.filter((x) => k.some((y) => eq(x, y))).length / q.length : 0), alike = (a, b) => { const x = key(a), y = key(b); return x.length && y.length ? Math.min(share(x, y), share(y, x)) : +(words(a).join() === words(b).join()); };
  const blank = () => ({ v: 1, on: true, items: [] }), isRule = (x) => !!(x.rule && x.id === 'say-' + x.rule.g && /^[a-z]{2,8}$/.test(x.rule.v)), okId = (x) => typeof x === 'string' && /^[\w-]{1,40}$/.test(x);
  function norm(m) { if (!m || !Array.isArray(m.items)) return blank(); const seen = new Set(); return { v: 1, on: m.on !== false, items: m.items.filter((x) => x && okId(x.id) && tidy(x.text) && !seen.has(x.id) && seen.add(x.id)).map((x) => ({ id: x.id, text: tidy(x.text), at: +x.at || 0, by: x.by === 'ai' ? 'ai' : 'me', ...(isRule(x) ? { rule: { g: x.rule.g, v: x.rule.v, ...(x.rule.min ? { min: +x.rule.min } : null) } } : null) })).slice(-MAX) }; }
  function apply(m, a) {
    m = norm(m); a = a || {}; const at = +a.at || Date.now(), items = m.items, out = (l, x) => Object.assign({ mem: { v: 1, on: m.on, items: l } }, x);
    if (a.op === 'on') return { mem: { v: 1, on: !!a.v, items } }; if (a.op === 'clear') return out(items.filter((x) => x.at > at)); if (a.op === 'del') return out(items.filter((x) => x.id !== a.id), { item: items.find((x) => x.id === a.id) });
    if (a.op === 'rules') return (Array.isArray(a.list) ? a.list : []).slice(0, 12).filter((x) => x && x.op === 'rule').reduce((r, x) => apply(r.mem, x), out(items)); // несколько настроек сразу — одной правкой
    if (a.op === 'list') return (Array.isArray(a.list) ? a.list : []).slice(0, 300).reduce((r, x) => apply(r.mem, { op: 'add', id: x && x.id, text: x && x.text, at, by: a.by === 'ai' ? 'ai' : 'me' }), out(items));
    const text = tidy(a.text); if (!text || !okId(a.id)) return out(items); const old = items.find((x) => x.id === a.id);
    // настройка уведомлений: одна запись на группу; сделанная раньше прежней (телефон был без связи) её не перебивает
    if (a.op === 'rule') { const n = { id: a.id, text, at, by: a.by === 'ai' ? 'ai' : 'me', rule: a.rule }; if (!isRule(n) || (old && old.at > at)) return out(items, { item: old }); if (old && !a.gone && old.text === text) return out(items, { item: old, same: true }); return out(items.filter((x) => x !== old).concat(a.gone ? [] : n), a.gone ? null : { item: n }); }
    if (a.op === 'edit') { if (!old) return out(items); const n = Object.assign({}, old, { text, by: 'me', at: Math.max(at, old.at) }); return out(items.map((x) => (x === old ? n : x)), { item: n }); }
    if (a.op !== 'add') return out(items); if (old) return out(items, { item: old, same: true }); const twin = items.find((x) => alike(x.text, text) >= 0.99); if (twin) return out(items, { item: twin, same: true });
    // помощник уточнил свою же свежую запись («едет в горы» → «едет в горы на неделе») — дополнить её, а не копить почти одинаковые
    if (a.by === 'ai') { const k = key(text), part = items.slice(-12).reverse().find((x) => x.by === 'ai' && at - x.at < 864e5 && key(x.text).length > 1 && key(x.text).length < k.length && share(key(x.text), k) > 0.99); if (part) { const n = Object.assign({}, part, { text, at }); return out(items.map((x) => (x === part ? n : x)), { item: n }); } if (items.some((x) => k.length > 1 && share(k, key(x.text)) > 0.99)) return out(items, { item: items.find((x) => share(k, key(x.text)) > 0.99), same: true }); }
    const n = { id: a.id, text, at, by: a.by === 'ai' ? 'ai' : 'me' }; return out(items.concat(n).slice(-MAX), { item: n });
  }
  const find = (items, q) => { const raw = words(q).join(' '), k = words(q).map(stem); if (!raw) return items.slice().reverse(); return items.map((x) => ({ x, s: words(x.text).join(' ').includes(raw) ? 2 : share(k, words(x.text).map(stem)) })).filter((r) => r.s >= 0.5).sort((a, b) => b.s - a.s || b.x.at - a.x.at).map((r) => r.x); };
  const best = (items, q) => { const k = key(q); if (!k.length) return null; const l = items.map((x) => ({ x, s: share(k, key(x.text)) + 0.2 * share(key(x.text), k) })).sort((a, b) => b.s - a.s || b.x.at - a.x.at)[0]; return l && l.s >= 0.6 ? l.x : null; };
  const MON = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
  const line = (x, now) => { const d = new Date(x.at), old = now - x.at > 30 * 864e5 && x.at > 0; return (/(^| )(я|мне|меня|мной|мо[йяеёи]|моего|моей|моих|мою|у нас|мы|нас|наш[аеи]?|ты|тебя|тебе)( |$|[,.])/i.test(x.text) ? 'её слова: «' + x.text + '»' : x.text) + (old ? ' (записано в ' + MON[d.getMonth()] + ' ' + d.getFullYear() + ')' : ''); };
  function pick(m, text, o) {
    m = norm(m); m.items = m.items.filter((x) => !x.rule); /* уведомления выполняет программа, модели о них знать незачем */ const now = (o && o.now) || Date.now(), max = (o && o.max) || ROOM; if (!m.on) return { mem: [], extra: [] };
    // сначала — записанное самой хозяйкой, потом новое; порядок в подсказке — по времени, чтобы новая запись дописывалась в конец
    let n = 0; const take = new Set(); for (const x of m.items.slice().sort((a, b) => (b.by === 'me') - (a.by === 'me') || b.at - a.at)) { const l = x.text.length + 12; if (n + l > max) break; n += l; take.add(x); }
    const q = key(text), rest = m.items.filter((x) => !take.has(x)), extra = !q.length ? [] : rest.map((x) => ({ x, s: share(key(x.text), q) + share(q, key(x.text)) })).filter((r) => r.s >= 0.3).sort((a, b) => b.s - a.s || b.x.at - a.x.at).slice(0, 6).map((r) => line(r.x, now)); return { mem: m.items.filter((x) => take.has(x)).sort((a, b) => a.at - b.at).map((x) => line(x, now)), extra };
  }
  // запись опирается на сказанное? Модель иногда «вспоминает» людей из примеров подсказки
  const based = (text, said) => { const k = key(text), s = key((Array.isArray(said) ? said : [said]).join(' ')); return k.some((x) => s.some((y) => eq(x, y))); };
  const id = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), Memory = { blank, norm, apply, find, best, pick, based, id, tidy, alike, MAX, LEN, BEST, ROOM, GAME };
  if (typeof module !== 'undefined' && module.exports) module.exports = Memory; else root.Memory = Memory;
})(typeof globalThis !== 'undefined' ? globalThis : this);
