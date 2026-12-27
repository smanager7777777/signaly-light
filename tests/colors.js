// Наборы цветов (colors.js): готовые и свои, копия, правка, последние, перенос прежней «Своей» палитры, пакет. node tests/colors.js
'use strict';
const assert = require('assert'), Colors = require('../colors.js'), Fx = require('../fx.js'), ML = require('../musiclib.js'), Media = require('../media.js'), Pack = require('../pack.js'), Wled = require('../wled.js');
const store = (init) => { const st = {}; Object.keys(init || {}).forEach((k) => { st[k] = JSON.stringify(init[k]); }); return { st, get: (k, d) => (k in st ? JSON.parse(st[k]) : d), set: (k, v) => { st[k] = JSON.stringify(v); } }; };
(async () => {
  let t = 1000; const s = store(), A = Colors.create({ get: s.get, set: s.set, now: () => ++t }), L = Object.keys(Colors.READY).length;
  assert.strictEqual(A.list().length, L); assert(A.get('forest').ready && !A.get('нет'));
  const a = A.add(''), b = A.add('Закат', ['#100000', '#ff4400', '#aa0044', '#ffcc00', '#ffffff']); assert.strictEqual(a.name, 'Набор 1'); assert.strictEqual(b.c[1], '#FF4400'); assert.strictEqual(A.add('Закат').name, 'Закат 2', 'одинаковых названий не бывает');
  const c = A.copy('forest'); assert.strictEqual(c.name, 'Лес — мой'); assert.deepStrictEqual(c.c, Colors.READY.forest.c); assert.strictEqual(A.copy(b.id).name, 'Закат — копия');
  A.save({ id: c.id, name: 'Лес ночью', c: c.c.map((x, i) => (i ? x : '#000000')) }); assert.strictEqual(A.get(c.id).name, 'Лес ночью'); assert.strictEqual(A.get(c.id).c[0], '#000000'); assert.strictEqual(Colors.READY.forest.c[0], '#04200C', 'готовый набор не меняется'); assert.strictEqual(A.save({ id: 'forest', name: 'x' }), null); assert.strictEqual(A.save({ id: c.id, c: ['#zzz'] }), null);
  assert.strictEqual(A.find(b.c.map((x) => x.toLowerCase())).id, b.id); A.remove(b.id); assert.strictEqual(A.get(b.id), null); assert.strictEqual(A.own().length, 4);
  for (let i = 0; i < 20; i++) A.use('#0000' + (16 + i).toString(16)); A.use('#000015'); assert.strictEqual(A.recent()[0], '#000015'); assert.strictEqual(new Set(A.recent()).size, A.recent().length); assert(A.recent().length <= 14); A.use('мимо'); assert.strictEqual(A.recent()[0], '#000015');
  // прежняя «Своя» палитра и настройки треков — без потерь
  const old = ['#101010', '#112233', '#445566', '#778899', '#AABBCC'], o = store({ 'music.ownPal': old, 'music.commonTune': { palette: 'custom', colors: old }, 'music.sett': { k1: { palette: 'custom', colors: old.slice().reverse(), simple: { calm: 10 } }, k2: { palette: 'ice' } } }), O = Colors.create({ get: o.get, set: o.set });
  assert.deepStrictEqual(O.own().map((x) => [x.id, x.name, x.c]), [['own', 'Своя', old]]); assert.strictEqual(O.find(old).id, 'own'); O.remove('own'); assert.strictEqual(Colors.create({ get: o.get, set: o.set }).own().length, 0, 'удалённая не возвращается');
  const M = ML.createMusicLib({ store: { get: o.get, set: o.set }, media: Media.createStore({ memory: true }), scores: Media.createStore({ memory: true }), colors: O }); assert.deepStrictEqual(M.sett('k1').colors, old.slice().reverse()); assert.strictEqual(M.sett('k2').palette, 'ice'); assert.strictEqual(Fx.normPreset({ palette: 'custom', colors: old }).palette, 'custom');
  M.setSett('k3', { palette: 'custom', colors: old, pid: 'c-7' }); assert.strictEqual(M.sett('k3').pid, 'c-7'); assert.strictEqual(M.sett('k1').pid, undefined);
  // пакет: свои наборы едут на телефон; новее — главнее
  const p = store(), P = Colors.create({ get: p.get, set: p.set }), N = ML.createMusicLib({ store: { get: p.get, set: p.set }, media: Media.createStore({ memory: true }), scores: Media.createStore({ memory: true }), colors: P }), q = O.add('Море', old), send = async () => N.take((await Pack.parse(Pack.build({ name: 'п', scenarios: [], music: await M.packPart({}) }))).music);
  assert.strictEqual((await send()).colors, 1); assert.strictEqual(P.get(q.id).name, 'Море'); assert.strictEqual((await send()).colors, 0); await new Promise((r) => setTimeout(r, 3)); O.save({ id: q.id, name: 'Океан ночью' }); assert.strictEqual((await send()).colors, 1); assert.strictEqual(P.get(q.id).name, 'Океан ночью');
  // неподвижный переход через несколько цветов
  const g = Wled.color.gradientOf(5, [[255, 0, 0], [0, 255, 0], [0, 0, 255]]); assert.deepStrictEqual([g[0], g[2], g[4]], [[255, 0, 0], [0, 255, 0], [0, 0, 255]]); assert.deepStrictEqual(g[1], [128, 128, 0]); assert.strictEqual(Wled.color.gradientOf(1, [[1, 2, 3], [4, 5, 6]]).length, 1);
  console.log('colors: OK');
})().catch((e) => { console.error(e); process.exit(1); });
