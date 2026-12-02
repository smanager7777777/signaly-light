// Проверки розеток (plug.js), формата v2 (розетки, ptracks, сдвиг) и проигрывателя с розетками — на заглушке.
// node tests/plug.js
'use strict';
const assert = require('assert');
const Plug = require('../plug.js');
const Scene = require('../scene.js');
const Player = require('../player.js');
const { createMockFetch } = require('../wled-mock.js');

(async () => {
  const f = createMockFetch({ hosts: ['10.0.0.5'], delay: 1, plugs: { '10.0.0.60': { kind: 'shelly2' }, '10.0.0.61': { kind: 'tasmota' }, '10.0.0.62': { kind: 'shelly1' }, '10.0.0.63': { kind: 'tasmota', cors: false } } });
  // распознавание и команды
  for (const [ip, kind] of [['10.0.0.60', 'shelly2'], ['10.0.0.61', 'tasmota'], ['10.0.0.62', 'shelly1']]) {
    const p = Plug.createPlug(ip, { fetch: f });
    assert.strictEqual(await p.detect(), kind, ip + ': тип');
    assert.strictEqual(await p.state(), false);
    assert.strictEqual(await p.set(true), true);
    assert(f.plugs[ip].on, ip + ': включилась');
    await p.toggle();
    assert(!f.plugs[ip].on && p.on === false, ip + ': выключилась');
  }
  // Tasmota без CORS: тип задан вручную — команда уходит «вслепую»
  const blind = Plug.createPlug('10.0.0.63', { fetch: f, kind: 'tasmota' });
  assert.strictEqual(await blind.set(true), true);
  assert(f.plugs['10.0.0.63'].on && blind.blind, 'вслепую включилась');
  // без типа и без CORS — понятная ошибка
  await assert.rejects(Plug.createPlug('10.0.0.63', { fetch: f }).set(true));
  // нет устройства — ошибка по таймауту
  await assert.rejects(Plug.createPlug('10.0.0.99', { fetch: f, timeout: 50 }).set(true));

  // список розеток
  const st = {}; const store = { get: (k, d) => (k in st ? st[k] : d), set: (k, v) => { st[k] = v; } };
  const pl = Plug.createPlugs({ store, fetch: f });
  const a = pl.add('10.0.0.60');
  await pl.pollNow();
  assert(a.online && a.kind === 'shelly2' && a.name, 'список: на связи, тип, имя');
  assert.strictEqual(st.plugs.length, 1);
  const map = pl.resolve([{ key: 'P1', ip: '10.0.0.60' }, { key: 'P2', ip: '10.0.0.61', name: 'Сирена' }, { key: 'P3', name: 'нет такой' }]);
  assert(map.P1 === a && map.P2 && map.P2.ip === '10.0.0.61' && map.P3 === null, 'сопоставление розеток сценария');
  assert(await pl.set(map.P2, true) && f.plugs['10.0.0.61'].on);
  pl.stop();

  // формат v2: розетки, ptracks, починка
  const s0 = Scene.create();
  s0.plugs = [{ key: 'P1', name: 'Лампа', ip: '10.0.0.60' }, { key: 'P1', name: 'дубль' }];
  s0.ptracks = { P1: [{ t: 2000, on: false }, { t: 0, on: true }, { t: 99999, on: true }], X: [{ t: 1, on: true }] };
  const r = Scene.validate(s0);
  assert(r.ok && r.scenario.plugs.length === 1 && r.scenario.ptracks.P1.length === 2 && r.scenario.ptracks.P1[0].t === 0, 'v2: розетки приведены');
  assert(r.warnings.some((w) => /повторяется/.test(w)) && r.warnings.some((w) => /несуществующей розетки/.test(w)));
  const s = r.scenario;
  assert.strictEqual(Scene.plugAt(s, 'P1', 500), true);
  assert.strictEqual(Scene.plugAt(s, 'P1', 2500), false);
  // v1-файл открывается (розеток нет); файлы пишутся с v:2
  const v1 = JSON.stringify({ format: 'signaly-light', type: 'scenario', v: 1, scenario: Scene.create() });
  const pf = Scene.parseFile(v1);
  assert(pf.ok && pf.scenarios[0].plugs.length === 0 && pf.scenarios[0].ptracks, 'v1 → v2');
  assert(/"v": 2/.test(Scene.scenarioFile(s)));
  assert(!Scene.parseFile(JSON.stringify({ format: 'signaly-light', type: 'scenario', v: 3, scenario: s })).ok, 'v3 — не открывать');
  // правка розеток
  let s2 = Scene.ops.setPlugKey(s, 'P1', 1000, false);
  assert.strictEqual(s2.ptracks.P1.length, 3);
  const mv = Scene.ops.movePlugKeys(s2, [{ key: 'P1', t: 1000 }], 500);
  assert(mv.keys[0].t === 1500 && mv.scenario.ptracks.P1.map((k) => k.t).join() === '0,1500,2000');
  assert.strictEqual(Scene.ops.removePlugKeys(s2, [{ key: 'P1', t: 1000 }]).ptracks.P1.length, 2);
  // сдвиг всего после момента
  const sh = Scene.ops.shiftAfter(s, 1000, 3000);
  assert(sh.len === 33000 && sh.ptracks.P1.map((k) => k.t).join() === '0,5000', 'сдвиг: розетки и длина');
  const back = Scene.ops.shiftAfter(sh, 1000, -3000);
  assert(back.ptracks.P1.map((k) => k.t).join() === '0,2000', 'сдвиг назад');

  // проигрыватель шлёт розетки при смене
  let now = 0; const calls = [];
  const sink = { prepare() {}, looks() {}, live() {}, master() {}, blackout() {}, plug(k, on) { calls.push(k + '=' + on); } };
  const pp = Player.createPlayer({ auto: false, now: () => now, sink });
  pp.load(s); pp.play();
  now = 100; pp.tick(); now = 2100; pp.tick(); now = 2200; pp.tick();
  assert.strictEqual(calls.join(), 'P1=true,P1=false', 'розетки: вкл в 0, выкл в 2 с, без повторов');
  pp.resyncPlugs();
  assert.strictEqual(calls[calls.length - 1], 'P1=false', 'досылка розеток');
  console.log('plug: OK');
})().catch((e) => { console.error(e); process.exit(1); });
