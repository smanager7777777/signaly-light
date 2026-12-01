// Проверки ядра: формат (scene.js), картинка (render.js), проигрыватель (player.js),
// библиотека (library.js), контроллеры (fleet.js) — на заглушке, без железа и без случайности.
// node tests/core.js
'use strict';
const assert = require('assert');
const Scene = require('../scene.js');
const Render = require('../render.js');
const Player = require('../player.js');
const Library = require('../library.js');
const Fleet = require('../fleet.js');
const W = require('../wled.js');
const { createMockFetch } = require('../wled-mock.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > (ms || 3000)) throw new Error('не дождались'); await sleep(5); } };

function scnTwoZones() {
  const s = Scene.create({ leds: 60 });
  s.zones = [
    { id: 'a', name: 'Левая', dev: 'A', start: 0, stop: 30 },
    { id: 'b', name: 'Правая', dev: 'A', start: 30, stop: 60 },
  ];
  s.tracks = {
    a: [{ t: 0, fade: 0, look: { fx: 'solid', c: ['#FF0000'] } }, { t: 1000, fade: 500, look: { fx: 'solid', c: ['#0000FF'] } }],
    b: [{ t: 0, fade: 0, look: { fx: 'blink', c: ['#00FF00', '#000000'], sx: 200 } }],
  };
  s.len = 3000;
  return Scene.validate(s).scenario;
}

(async () => {
  // ---------- формат ----------
  const s0 = Scene.create({ leds: 60 });
  let r = Scene.validate(s0);
  assert(r.ok && !r.warnings.length, 'новый сценарий проходит проверку без замечаний: ' + r.warnings);
  assert.deepStrictEqual(Scene.validate(JSON.parse(JSON.stringify(r.scenario))).scenario, r.scenario, 'проверка идемпотентна');
  assert(!Scene.validate(null).ok && !Scene.validate({ v: 99 }).ok, 'не объект / новая версия — ошибка');
  r = Scene.validate({
    name: 'Х', len: 500, end: 'boom',
    devices: [{ key: 'A', leds: 10 }, { key: 'A', leds: 5 }],
    zones: [{ id: 'z', dev: 'Q', start: 8, stop: 3 }, { id: 'z' }],
    tracks: { z: [{ t: 100, look: { fx: 'nope', c: ['#abc', 'zzz'], bri: 999 } }, { t: 100, look: {} }, { t: 5000 }, { fade: 3 }], ghost: [{ t: 0 }] },
    master: [{ t: 0, bri: 300 }], marks: [{ t: 200, name: '', stop: 1 }],
  });
  assert(r.ok, 'плохой файл чинится');
  const v = r.scenario;
  assert.strictEqual(v.len, 1000); assert.strictEqual(v.end, 'hold');
  assert.strictEqual(v.devices.length, 1); assert.strictEqual(v.zones.length, 1);
  assert.deepStrictEqual([v.zones[0].dev, v.zones[0].start, v.zones[0].stop], ['A', 0, 10], 'пустая зона → вся лента');
  assert.strictEqual(v.tracks.z.length, 1, 'дубль времени и точка за концом убраны');
  assert.strictEqual(v.tracks.z[0].look.fx, 'solid');
  assert.strictEqual(v.master[0].bri, 255);
  assert.deepStrictEqual(v.marks[0], { t: 200, name: 'Метка', stop: true });
  assert(r.warnings.length >= 5, 'замечания собраны: ' + r.warnings.length);
  assert.strictEqual(Scene.color('#abc'), '#AABBCC'); assert.strictEqual(Scene.color([255, 0, 16]), '#FF0010'); assert.strictEqual(Scene.color('x'), null);

  const s2 = scnTwoZones();
  let L = Scene.lookAt(s2, 'a', 999);
  assert.strictEqual(L.look.c[0], '#FF0000'); assert.strictEqual(L.p, 1);
  L = Scene.lookAt(s2, 'a', 1250);
  assert.strictEqual(L.look.c[0], '#0000FF'); assert.strictEqual(L.prev.c[0], '#FF0000'); assert.strictEqual(L.p, 0.5);
  assert.strictEqual(Scene.lookAt(Object.assign({}, s2, { tracks: { a: [] } }), 'a', 10).look.fx, 'off', 'нет точек — погашено');
  const sl = Object.assign(Scene.clone(s2), { end: 'loop' }); sl.tracks.a[0].t = 200;
  assert.strictEqual(Scene.lookAt(sl, 'a', 100).look.c[0], '#0000FF', 'по кругу: до первой точки — последняя');
  const sm = Scene.clone(s2); sm.master = [{ t: 0, fade: 0, bri: 255 }, { t: 1000, fade: 1000, bri: 55 }];
  assert.strictEqual(Scene.masterAt(sm, 1500), 155); assert.strictEqual(Scene.masterAt(sm, 2500), 55);

  // правка
  let e = Scene.ops.setKey(s2, 'b', 2000, { fx: 'solid', c: ['#FFFFFF'] }, 300);
  assert.strictEqual(e.tracks.b.length, 2); assert.strictEqual(s2.tracks.b.length, 1, 'исходный не тронут');
  let mv = Scene.ops.moveKeys(e, [{ zid: 'b', t: 2000 }], -2500);
  assert.deepStrictEqual(mv.keys, [{ zid: 'b', t: 0 }]); assert.strictEqual(mv.scenario.tracks.b.length, 1, 'наехала на точку 0 — заменила');
  e = Scene.ops.patchKeys(s2, [{ zid: 'a', t: 1000 }], { fade: 900, look: { c: [null, '#123456'], sx: 10 } });
  assert.deepStrictEqual([e.tracks.a[1].fade, e.tracks.a[1].look.c, e.tracks.a[1].look.sx], [900, ['#0000FF', '#123456'], 10]);
  e = Scene.ops.removeKeys(e, [{ zid: 'a', t: 0 }]); assert.strictEqual(e.tracks.a.length, 1);
  e = Scene.ops.setLen(s2, 1000); assert.strictEqual(e.tracks.a.length, 1, 'укоротили — точка в 1000 ушла');
  assert.notStrictEqual(Scene.ops.copy(s2).id, s2.id);

  // файлы
  let pf = Scene.parseFile(Scene.scenarioFile(s2));
  assert(pf.ok && pf.type === 'scenario' && pf.scenarios[0].id === s2.id);
  pf = Scene.parseFile(Scene.libraryFile([s2, s0], { deleted: [{ id: 'x', at: '2026-01-01T00:00:00Z' }] }));
  assert(pf.ok && pf.scenarios.length === 2 && pf.deleted.length === 1);
  assert(!Scene.parseFile('{').ok && !Scene.parseFile('{"a":1}').ok && !Scene.parseFile(JSON.stringify({ format: 'signaly-light', v: 9 })).ok);
  assert(Scene.parseFile('﻿' + JSON.stringify([s2])).ok, 'массив и BOM');
  assert.strictEqual(Scene.fileName('a/b:c?'), 'a b c.svet.json');

  // ---------- картинка ----------
  let fr = Render.device(s2, 'A', 500);
  assert.deepStrictEqual(fr[0], [255, 0, 0]); assert.deepStrictEqual(fr[45], [0, 255, 0], 'мигание sx 200: в начале периода — первый цвет');
  fr = Render.device(s2, 'A', 1250);
  assert.deepStrictEqual(fr[0], [128, 0, 128], 'середина перехода красный→синий');
  assert.deepStrictEqual(Render.device(s2, 'A', 1250), fr, 'одинаковый t — одинаковая картинка');
  assert.deepStrictEqual(Render.device(sm, 'A', 2500)[0], [0, 0, Math.round(255 * 55 / 255)]);
  assert.strictEqual(Render.device(s2, 'A', 0, { dim: 0 })[0][0], 0, 'яркость оператора 0');
  const gl = Scene.normLook({ fx: 'glitch', sx: 255, ix: 255 });
  const lv = new Set(); for (let t = 0; t < 20000; t += 50) lv.add(Render.liveLevel(gl, t, 7));
  assert(lv.has(1) && lv.has(0), 'сбой: бывает и свет, и темнота');
  assert.strictEqual(Render.liveLevel(gl, 1234, 7), Render.liveLevel(gl, 1234, 7));
  Scene.FX_ORDER.forEach((fx) => {
    const c = Render.fxColors(Scene.normLook({ fx, c: ['#FF8000', '#0020FF'] }), 17, 12345, 3);
    assert(c.length === 17 && c.every((x) => x.length === 3 && x.every((y) => y >= 0 && y <= 255 && Number.isInteger(y))), 'эффект ' + fx);
  });
  const gf = Render.fxColors(Scene.normLook({ fx: 'gradfix', c: ['#FF0000', '#0000FF'] }), 5, 0, 0);
  assert.deepStrictEqual([gf[0], gf[4]], [[255, 0, 0], [0, 0, 255]]);

  // ---------- проигрыватель: сток-записыватель и ручные часы ----------
  let clock = 0;
  const rec = [];
  const sink = {
    prepare: (dev, zones) => rec.push(['prepare', dev, zones.map((z) => z.id).join()]),
    looks: (dev, list) => rec.push(['looks', dev, list.map((x) => x.zone.id + ':' + x.look.fx + ':' + x.look.c[0] + ':' + x.tt).join()]),
    live: (dev, z, bri) => rec.push(['live', dev, z.id, bri]),
    master: (dev, bri, tt) => rec.push(['master', dev, bri, tt]),
    blackout: (dev) => rec.push(['blackout', dev]),
  };
  const P = Player.createPlayer({ now: () => clock, sink, auto: false, liveMinMs: 0 });
  const states = []; P.on((type, d) => { if (type === 'state') states.push(d); });
  P.load(s2);
  P.play();
  assert.deepStrictEqual(rec.slice(0, 3).map((x) => x[0]), ['prepare', 'looks', 'master']);
  assert.strictEqual(rec[1][2], 'a:solid:#FF0000:0,b:blink:#00FF00:0');
  assert.deepStrictEqual(rec[2], ['master', 'A', 255, 0]);
  rec.length = 0; clock = 900; P.tick();
  assert.strictEqual(rec.length, 0, 'ничего не поменялось — ничего не шлём');
  clock = 1100; P.tick();
  assert.deepStrictEqual(rec, [['looks', 'A', 'a:solid:#0000FF:400']], 'переход: осталось 400 мс');
  rec.length = 0; P.seek(1250);
  assert.deepStrictEqual(rec[0], ['looks', 'A', 'a:solid:#0000FF:250,b:blink:#00FF00:0'], 'перемотка — переслать всё, переход — остаток');
  rec.length = 0; P.pause(); clock = 5000; P.tick();
  assert.strictEqual(P.time(), 1250); assert.strictEqual(rec.length, 0);
  P.play(); clock = 5000 + 1750; P.tick();
  assert.strictEqual(P.state, 'end', 'hold: дошли до конца'); assert(!rec.some((x) => x[0] === 'blackout'));
  P.stop(); rec.length = 0;
  // выключить в конце
  const soff = Object.assign(Scene.clone(s2), { end: 'off' });
  P.load(soff); clock = 0; P.play(); clock = 3100; P.tick();
  assert(rec.some((x) => x[0] === 'blackout'), 'off: в конце погасить');
  // по кругу
  const sloop = Object.assign(Scene.clone(s2), { end: 'loop' });
  P.load(sloop); rec.length = 0; clock = 0; P.play(); clock = 1100; P.tick(); clock = 3050; P.tick();
  assert.strictEqual(P.state, 'play'); assert.strictEqual(P.time(), 50);
  assert(rec.some((x) => x[0] === 'looks' && x[2].indexOf('a:solid:#FF0000') === 0), 'новый круг — снова красный');
  P.stop();
  // метки с остановкой
  const smk = Scene.clone(s2); smk.marks = [{ t: 2000, name: 'Ждём', stop: true }, { t: 500, name: 'Просто', stop: false }];
  P.load(smk); clock = 0; P.play(); clock = 2400; P.tick();
  assert.strictEqual(P.state, 'wait'); assert.strictEqual(P.time(), 2000);
  clock = 9000; P.tick(); assert.strictEqual(P.time(), 2000, 'ждём оператора');
  P.next(); clock = 9100; P.tick(); assert.strictEqual(P.state, 'play'); assert.strictEqual(P.time(), 2100);
  P.stop();
  // яркость оператора и общая яркость
  P.load(sm); rec.length = 0; clock = 0; P.play(); P.setDim(128);
  assert.deepStrictEqual(rec.filter((x) => x[0] === 'master').pop(), ['master', 'A', 128, 0]);
  clock = 1000; P.tick();
  assert.deepStrictEqual(rec.filter((x) => x[0] === 'master').pop(), ['master', 'A', Math.round(55 * 128 / 255), 1000]);
  P.stop();
  // «Сбой» — живая яркость; внешний источник (этап 2)
  const sg = Scene.clone(s2); sg.tracks.a = [{ t: 0, fade: 0, look: Scene.normLook({ fx: 'glitch', c: ['#FFFFFF'], sx: 255, ix: 255 }) }];
  P.load(sg); rec.length = 0; clock = 0; P.play();
  for (clock = 0; clock < 3000; clock += 50) P.tick();
  const lives = rec.filter((x) => x[0] === 'live' && x[2] === 'a').map((x) => x[3]);
  assert(lives.includes(0) && lives.includes(255), 'сбой гасит и зажигает: ' + lives.slice(0, 8));
  P.stop();
  P.load(s2); P.setLiveSource((t) => ({ b: { bri: (t / 10) % 256 } })); rec.length = 0; clock = 0; P.play(); clock = 1000; P.tick();
  assert.deepStrictEqual(rec.filter((x) => x[0] === 'live').pop(), ['live', 'A', 'b', 100], 'источник живых команд');
  P.setLiveSource(null); P.stop();
  // переслать после обрыва
  P.load(s2); clock = 0; P.play(); rec.length = 0; P.resync('A');
  assert.deepStrictEqual(rec.map((x) => x[0]), ['prepare', 'looks', 'master']);
  P.stop({ blackout: true }); assert.strictEqual(rec.pop()[0], 'blackout');
  assert(states.includes('play') && states.includes('wait') && states.includes('end'));

  // ---------- проигрыватель на заглушке WLED ----------
  const f = createMockFetch({ delay: 2, hosts: ['10.0.0.5', '10.0.0.6'], leds: { '10.0.0.6': 20 } });
  const cA = W.createClient('10.0.0.5', { fetch: f, minGap: 0 }), cB = W.createClient('10.0.0.6', { fetch: f, minGap: 0 });
  await cA.getInfo(); await cA.loadEffects(); await cA.getState(); await cB.getInfo(); await cB.getState();
  await cA.send({ seg: [{ id: 1, start: 50, stop: 60 }, { id: 2, start: 55, stop: 58 }] });
  const s3 = Scene.clone(s2);
  s3.devices.push({ key: 'B', name: '', ip: '', leds: 20 });
  s3.zones.push({ id: 'c', name: 'Вторая', dev: 'B', start: 0, stop: 20 });
  s3.tracks.c = [{ t: 0, fade: 0, look: Scene.normLook({ fx: 'gradfix', c: ['#FF0000', '#0000FF'] }) }];
  s3.tracks.b = [{ t: 0, fade: 0, look: Scene.normLook({ fx: 'off' }) }];
  const clients = { A: cA, B: cB };
  const P2 = Player.createPlayer({ sink: Player.createWledSink((k) => clients[k]), auto: false });
  P2.load(Scene.validate(s3).scenario); P2.play();
  await until(() => cA.idle && cB.idle);
  const stA = f.devices['10.0.0.5'].state;
  assert.deepStrictEqual(stA.seg.map((x) => [x.start, x.stop]), [[0, 30], [30, 60]], 'раскладка: лишние участки удалены');
  assert.deepStrictEqual(stA.seg[0].col[0], [255, 0, 0]); assert.strictEqual(stA.seg[1].on, false);
  assert.strictEqual(stA.seg[0].n, 'Левая');
  const vB = f.view('10.0.0.6');
  assert.deepStrictEqual([vB[0], vB[19]], ['FF0000', '0000FF'], 'неподвижный градиент — по светодиодам');
  // перезагрузка контроллера → переслать
  f.reboot('10.0.0.5'); await cA.getState();
  assert.strictEqual(f.devices['10.0.0.5'].state.seg.length, 1);
  P2.resync('A'); await until(() => cA.idle);
  assert.deepStrictEqual(f.devices['10.0.0.5'].state.seg.map((x) => [x.start, x.stop]), [[0, 30], [30, 60]], 'после перезагрузки участки снова на месте');
  const fxB = Player.segFields(cA, Scene.normLook({ fx: 'blink' })).fx;
  assert.strictEqual(fxB, 1, 'номер эффекта по имени /json/eff');
  assert.strictEqual(Player.segFields(cA, Scene.normLook({ fx: 'wled', wfx: 'Aurora' })).fx, 38);
  P2.stop();

  // ---------- библиотека ----------
  const st = Library.memoryStorage();
  const lib = Library.createLibrary({ storage: st });
  const a1 = lib.put(Scene.create({ name: 'Б' })), a2 = lib.put(Scene.create({ name: 'А' }));
  assert.deepStrictEqual(lib.list().map((x) => x.name), ['А', 'Б']);
  const lib2 = Library.createLibrary({ storage: st });
  assert.strictEqual(lib2.list().length, 2, 'хранится в браузере');
  lib.remove(a1.id); assert.strictEqual(lib.list().length, 1); assert.strictEqual(lib.deleted[0].id, a1.id);
  // импорт: новее — заменить, старее — пропустить, копия
  const older = Object.assign(Scene.clone(a2), { name: 'старый', updated: '2000-01-01T00:00:00.000Z' });
  let im = lib.importText(Scene.scenarioFile(older)); assert.strictEqual(im.skipped.length, 1);
  const newer = Object.assign(Scene.clone(a2), { name: 'новый', updated: '2999-01-01T00:00:00.000Z' });
  im = lib.importText(Scene.scenarioFile(newer)); assert.strictEqual(im.updated.length, 1); assert.strictEqual(lib.get(a2.id).name, 'новый');
  im = lib.importText(Scene.scenarioFile(newer), { asCopy: true }); assert.strictEqual(im.added.length, 1); assert.strictEqual(lib.list().length, 2);
  assert(!lib.importText('мусор').ok);
  im = lib.importText(lib.exportAll()); assert.strictEqual(im.skipped.length, 2, 'свой экспорт — всё уже есть');
  // слияние
  const m = Library.merge(
    { scenarios: [{ id: 'x', updated: '2026-01-02T00:00:00Z' }, { id: 'y', updated: '2026-01-01T00:00:00Z' }], deleted: [] },
    { scenarios: [{ id: 'x', updated: '2026-01-01T00:00:00Z', mark: 1 }], deleted: [{ id: 'y', at: '2026-01-05T00:00:00Z' }] });
  assert.deepStrictEqual(m.scenarios.map((x) => x.id), ['x']); assert(!m.scenarios[0].mark, 'новее выигрывает');
  // синхронизация через память контроллера
  const libPc = Library.createLibrary({ storage: Library.memoryStorage() });
  const libPhone = Library.createLibrary({ storage: Library.memoryStorage() });
  const made = libPc.put(scnTwoZones());
  let sy = await libPc.sync(cA, { push: true });
  assert(sy.pushed && !sy.error, 'ПК записал файл на контроллер');
  assert(f.devices['10.0.0.5'].files['/' + Library.FILE], 'файл в памяти контроллера');
  sy = await libPhone.sync(cA);
  assert(sy.changed && libPhone.get(made.id), 'телефон увидел сценарий с ПК');
  libPhone.remove(made.id); await libPhone.sync(cA, { push: true }); await libPc.sync(cA);
  assert(!libPc.get(made.id), 'удаление дошло до ПК');
  f.devices['10.0.0.5'].pin = true;
  libPc.put(scnTwoZones());
  sy = await libPc.sync(cA, { push: true }); assert(/PIN/.test(sy.error), 'PIN — понятная ошибка');
  f.devices['10.0.0.5'].pin = false;
  f.setDown('10.0.0.6', true);
  const cBslow = W.createClient('10.0.0.6', { fetch: f, timeout: 100 });
  sy = await Library.createLibrary({}).sync(cBslow); assert(/нет связи/.test(sy.error));
  f.setDown('10.0.0.6', false);

  // ---------- контроллеры ----------
  const mem = {};
  const store = { get: (k, d) => (k in mem ? JSON.parse(mem[k]) : d), set: (k, v) => { mem[k] = JSON.stringify(v); } };
  const fl = Fleet.createFleet({ fetch: f, store, timeout: 150, failsToOffline: 2 });
  const ev = []; fl.on((type, d) => { if (type !== 'change') ev.push(type + ':' + (d && d.ip)); });
  const dA = fl.add('10.0.0.5'), dB = fl.add('http://10.0.0.6/');
  assert.deepStrictEqual(JSON.parse(mem.devices).map((x) => x.ip), ['10.0.0.5', '10.0.0.6']);
  await fl.connect(dA); await fl.connect(dB);
  assert(dA.online && dB.online && ev.includes('online:10.0.0.5'));
  f.setDown('10.0.0.6', true);
  await fl.poll(true); await fl.poll(true);
  assert(!dB.online && ev.includes('offline:10.0.0.6'), 'два промаха — нет связи');
  f.setDown('10.0.0.6', false);
  await fl.poll(true);
  assert(dB.online && ev.filter((x) => x === 'online:10.0.0.6').length === 2, 'связь вернулась');
  f.reboot('10.0.0.5'); await sleep(5); await fl.poll(true);
  assert(ev.includes('reset:10.0.0.5'), 'перезагрузка замечена по uptime');
  // сопоставление
  dA.name = 'Зал'; dB.name = '';
  let rs = fl.resolve([{ key: 'A', name: 'зал' }, { key: 'B', ip: '10.0.0.6' }]);
  assert(rs.A === dA && rs.B === dB);
  rs = fl.resolve([{ key: 'Q' }]); assert(rs.Q === dA, 'один контроллер — первый отмеченный');
  fl.setMap('Q', '10.0.0.6'); rs = fl.resolve([{ key: 'Q' }]); assert(rs.Q === dB, 'выбор оператора важнее');
  // аварийный свет: всем, без очереди; недоступный — повторяется
  f.setDown('10.0.0.6', true);
  const em = fl.broadcast((d, c) => Fleet.emergencyBody(c, [255, 255, 255], 200), { tries: 2, retry: 20 });
  const res = await em;
  assert.deepStrictEqual(res.map((x) => x.ok), [true, false]);
  const sA = f.devices['10.0.0.5'].state;
  assert(sA.on && sA.bri === 200 && sA.seg.length === 1 && sA.seg[0].stop === 60 && sA.seg[0].col[0].join() === '255,255,255', 'аварийный: вся лента белым');
  f.setDown('10.0.0.6', false);
  await fl.broadcast((d, c) => Fleet.blackoutBody(c), { tries: 1 });
  assert(!f.devices['10.0.0.5'].state.on && !f.devices['10.0.0.6'].state.on, 'погасить всё');
  fl.stop();

  console.log('core: OK');
})().catch((e) => { console.error(e); process.exit(1); });
