/* Ассистенты и общие настройки: кого назвали, что ему можно, своя память, записи списком; правки с двух сторон. node tests/assist.js */
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), A = require('../assist.js'), S = require('../shared.js'), M = require('../memory.js');
// обращение — из самой voice.js (она для страницы)
const ctx = { window: {}, globalThis: {} }; vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'voice.js'), 'utf8').replace(/globalThis : this\)/, 'globalThis : this)'), ctx); const after = (ctx.Voice || ctx.globalThis.Voice).afterWake;

// ---------- список ----------
const L = A.norm([{ id: 'aa1', name: 'Вспышка', answer: 'none', mem: 'none' }, { id: 'aa2', name: 'Собеседник', light: false, answer: 'none' }, { id: 'aa3', name: 'Оракул', kind: 'game', light: true, web: true, mem: 'main' }, { id: 'aa4', name: 'Спящий', on: false }, { id: 'aa1', name: 'Двойник' }, null, 'x']);
assert.deepStrictEqual(L.map((a) => a.name), ['Вспышка', 'Собеседник', 'Оракул', 'Спящий']); assert(L[1].answer === 'chat' && !L[1].light, 'без света — только беседа'); assert(!L[2].light && !L[2].web && L[2].answer === 'chat', 'игровому доверили свет или интернет'); assert.deepStrictEqual(A.norm(JSON.parse(JSON.stringify(L))), L, 'повторная чистка меняет'); assert(A.norm(Array(20).fill({ name: 'Имя' })).length === A.MAX);
for (const x of [{}, { name: '  ,, ' }, { name: 'Ж'.repeat(90), from: -5, to: 1e9, char: 'нет', brain: {}, id: '../x' }, { id: 'main' }]) { const a = A.one(x); assert(a.name && a.name.length <= A.NAME && A.okId(a.id) && a.to >= a.from + 40 && a.to <= 600); }

// ---------- кого назвали ----------
const who = (t, l) => { const h = A.hear(t, 'Искра', l || L, after); return h && (h.as ? h.as.name : 'главный') + '|' + h.rest; };
assert.strictEqual(who('Искра, закат на море'), 'главный|закат на море'); assert.strictEqual(who('Вспышка, закат на море.'), 'Вспышка|закат на море.'); assert.strictEqual(who('Эй, собеседник, как дела?'), 'Собеседник|как дела?'); assert.strictEqual(who('Оракул'), 'Оракул|'); assert.strictEqual(who('Спящий, проснись'), null, 'выключенный отозвался'); assert.strictEqual(who('Сделай закат'), null); assert.strictEqual(who('Оракол, что на корабле'), 'Оракул|что на корабле', 'ослышалась на букву');
{ const l = A.norm([{ id: 'bb1', name: 'Искра два' }, { id: 'bb2', name: 'Искры' }]); assert.strictEqual(who('Искра два, ярче', l), 'Искра два|ярче', 'длинное имя важнее'); assert.strictEqual(who('Искры, ярче', l), 'Искры|ярче', 'точное имя важнее похожего'); assert.strictEqual(who('Искра, ярче', l), 'главный|ярче'); assert(A.clash(l, 'Искра', after).includes('Искры')); assert.deepStrictEqual([...A.clash(L, 'Искра', after)], []); }
{ const c = { on: false, simple: true, self: true, char: 'warm', own: '', from: 60, to: 160, kin: { name: 'М' } }; assert.strictEqual(A.mix(null, c), c); const m = A.mix(L[2], c); assert(m.on && !m.simple && !m.self && m.kin === c.kin && m.to === 220); assert(!A.mix(L[0], c).on); L.forEach((a) => assert(A.does(a).length > 5)); }

// ---------- память: списком, своя у каждого ----------
{ const r = M.apply(M.blank(), { op: 'list', at: 5, by: 'me', list: [{ id: 'm1', text: 'корабль летит' }, { id: 'm2', text: 'Корабль летит.' }, { id: 'm3', text: '' }, { id: 'плохо', text: 'Текст' }, { id: 'm4', text: 'На борту девять систем' }] }); assert.deepStrictEqual(r.mem.items.map((x) => x.text), ['Корабль летит', 'На борту девять систем']); assert.strictEqual(M.apply(r.mem, { op: 'list', list: [{ id: 'm1', text: 'корабль летит' }] }).mem.items.length, 2, 'повтор добавил ещё раз'); assert(M.BEST < M.LEN); }
{ for (const f of ['memory', 'notice', 'talk']) { const to = path.join(__dirname, '..', 'windows', f + '.js'); if (!fs.existsSync(to)) fs.copyFileSync(path.join(__dirname, '..', f + '.js'), to); } const F = require('../windows/mem-file.js'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-as-')), a = F.create({ root: dir }), b = F.create({ root: dir, file: 'pamyat-aa3', rules: false }); a.op({ op: 'add', id: 'm1', text: 'Любит чай', at: 1, by: 'me' }); b.op({ op: 'add', id: 'm2', text: 'Не говори, где сменился свет', at: 1, by: 'me' }); assert(b.get().items.length === 1 && !b.get().items[0].rule && a.get().items.length === 1, 'память смешалась'); const again = F.create({ root: dir, file: 'pamyat-aa3', rules: false }); assert.strictEqual(again.get().items[0].text, 'Не говори, где сменился свет'); fs.rmSync(dir, { recursive: true }); }

// ---------- общие настройки ----------
(async () => {
  assert(S.same({ val: { em: { c: 1, b: 2 } }, at: {} }, { val: { em: { b: 2, c: 1 } }, at: {} }), 'порядок полей'); assert.strictEqual(S.rev({ val: { em: { c: 1, b: 2 } } }), S.rev({ val: { em: { b: 2, c: 1 } } })); assert.deepStrictEqual(S.norm({ val: { чужое: 1, wake: null, chat: 'x'.repeat(30000) } }), S.blank());
  let disk = null, t = 1000, net = true; const mk = (wake, extra) => { const v = Object.assign({ wake, em: { c: '#ffdbba', b: 80 } }, extra), mem = {}, bind = {}; Object.keys(v).forEach((k) => { bind[k] = { get: () => v[k], set: (x) => { v[k] = x; } }; }); return { v, mem, x: () => S.create({ store: { get: (k, d) => (k in mem ? JSON.parse(mem[k]) : d), set: (k, y) => { mem[k] = JSON.stringify(y); } }, bind, now: () => t, hub: { sync: async (d) => { if (!net) throw new Error('нет связи'); return JSON.parse(JSON.stringify(hub.sync(JSON.parse(JSON.stringify(d))))); } }, first: { wake: 'Искра', em: { c: '#ffdbba', b: 80 } } }) }; };
  let told = 0; const hub = S.hubOf({ read: () => disk, write: (d) => { disk = JSON.parse(JSON.stringify(d)); }, changed: () => { told++; } });
  // на ноутбуке имя меняли ещё до этой версии, на телефоне — нет
  const pc = mk('Алиса'), ph = mk('Искра'), P = pc.x(), F = ph.x(); await F.tick(); await P.tick(); await F.pull(); assert.strictEqual(ph.v.wake, 'Алиса', 'имя с ноутбука не пришло'); assert(!P.dirty && !F.dirty);
  // правка на телефоне, потом на ноутбуке — побеждает последняя; разные настройки не мешают друг другу
  t = 2000; ph.v.wake = 'Марта'; await F.tick(); t = 3000; pc.v.em = { c: '#ff0000', b: 50 }; await P.tick(); assert.strictEqual(pc.v.wake, 'Марта'); await F.pull(); assert(ph.v.em.b === 50 && ph.v.wake === 'Марта'); const r0 = hub.rev(), n0 = told; await F.pull(); await P.tick(); assert(hub.rev() === r0 && told === n0, 'переписывается без правок');
  // без связи правка ждёт и не теряется, даже если страницу закрыли; на другой стороне тем временем меняли другое
  net = false; t = 4000; ph.v.wake = 'Веста'; assert.strictEqual(await F.tick(), false); assert(F.dirty); net = true; t = 4500; pc.v.em = { c: '#00ff00', b: 60 }; await P.tick(); t = 5000; const F2 = ph.x(); await F2.pull(); await P.pull(); assert(pc.v.wake === 'Веста' && ph.v.em.b === 60, 'правка без связи потерялась');
  // часы телефона отстают — правка всё равно новее той, что он видел
  t = 1; ph.v.wake = 'Нова'; await F2.tick(); await P.pull(); assert.strictEqual(pc.v.wake, 'Нова', 'отстающие часы');
  console.log('assist: OK');
})().catch((e) => { console.error(e); process.exit(1); });
