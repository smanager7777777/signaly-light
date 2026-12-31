// Проверки модулей приложений: пакет (pack.js), хранилище звука (media.js), поиск (discover.js), звук сценария (track.js).
// node tests/app.js
'use strict';
const assert = require('assert');
const zlib = require('zlib');
const Scene = require('../scene.js');
const Player = require('../player.js');
const Library = require('../library.js');
const Fleet = require('../fleet.js');
const Plug = require('../plug.js');
const Pack = require('../pack.js');
const Media = require('../media.js');
const Discover = require('../discover.js');
const Track = require('../track.js');
const { createMockFetch } = require('../wled-mock.js');
const mem = (init) => { const m = Object.assign({}, init); return { m, get: (k, d) => (k in m ? JSON.parse(JSON.stringify(m[k])) : d), set: (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); } }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > (ms || 4000)) throw new Error('не дождались: ' + (what || fn)); await sleep(5); } };
const rejects = async (p, re) => { let e = null; try { await p; } catch (x) { e = x; } assert(e && re.test(e.message), 'ожидалась ошибка ' + re + ', получено: ' + (e && e.message)); };

(async () => {
  // ---------- пакет ----------
  assert.strictEqual(Pack.crc32(new TextEncoder().encode('123456789')), 0xCBF43926, 'CRC-32');
  const sound = new Uint8Array(5000).map((_, i) => (i * 7) & 255);
  const media = Media.createStore({ memory: true });
  const key = await media.put(new Blob([sound], { type: 'audio/mpeg' }), 'гул.mp3');
  assert.strictEqual(await media.put(new Blob([sound]), 'другое имя.mp3'), key, 'одинаковый звук — один ключ');
  assert.strictEqual((await media.list()).length, 1);
  const lib = Library.createLibrary({ storage: Library.memoryStorage() });
  const s1 = Scene.create({ name: 'Проба «один»', leds: 60 }), s2 = Scene.create({ name: 'Проба два' });
  s1.audio = { name: 'гул.mp3', len: 5000, offset: 0, key };
  s2.audio = { name: 'нет такого.mp3', len: 1, offset: 0, key: 'abc123' };
  lib.put(s1); lib.put(s2);
  assert.strictEqual(lib.get(s1.id).audio.key, key, 'ключ звука хранится в сценарии');
  const mk = (l, md) => {
    const plugs = Plug.createPlugs({ fetch: async () => { throw new Error('нет'); } });
    let q = [{ name: 'Своя', look: Scene.defaultLook('solid') }];
    return { plugs, quick: { get: () => q, set: (v) => { q = v; } }, packs: null, lib: l, md };
  };
  const A = mk(lib, media);
  A.plugs.list.push({ ip: '192.168.1.60', name: 'Мигалка', kind: 'shelly2', ch: 0, off: true, em: true });
  A.quick.set(A.quick.get().concat({ name: 'Темнота', look: Scene.defaultLook('off'), plugs: 'on' }));
  A.packs = Pack.createPacks({ lib, media, plugs: A.plugs, quick: A.quick, app: 'проверка' });
  const all = await A.packs.all('Мой пакет: №1');
  assert(all.name.endsWith('.svetpack') && !/[:]/.test(all.name), all.name);
  assert.deepStrictEqual([all.scenarios, all.sounds, all.missing], [2, 1, ['нет такого.mp3']], 'чего не хватает — названо');
  const p = await Pack.parse(all.bytes);
  assert.strictEqual(p.name, 'Мой пакет: №1');
  assert.deepStrictEqual(p.scenarios.map((s) => s.id).sort(), [s1.id, s2.id].sort());
  assert.deepStrictEqual(Buffer.from(p.media[0].data), Buffer.from(sound), 'звук цел');
  // другое устройство: пусто → открыть → всё на месте; второй раз — «уже были»
  const libB = Library.createLibrary({ storage: Library.memoryStorage() }), B = mk(libB, Media.createStore({ memory: true }));
  B.packs = Pack.createPacks({ lib: libB, media: B.md, plugs: B.plugs, quick: B.quick });
  let r = await B.packs.open(all.bytes, all.name);
  assert.deepStrictEqual([r.added.length, r.sounds, r.plugs, r.quick], [2, 1, 1, 1], JSON.stringify(r));
  assert(B.plugs.list[0].em && B.plugs.list[0].name === 'Мигалка', 'розетка с пометкой');
  assert.strictEqual(B.quick.get().find((q) => q.name === 'Темнота').plugs, 'on');
  assert.strictEqual((await B.md.get(key)).name, 'гул.mp3');
  assert(/новых сценариев 2/.test(Pack.summary(r)), Pack.summary(r));
  r = await B.packs.open(all.bytes);
  assert.deepStrictEqual([r.added.length, r.skipped.length, r.plugs, r.quick], [0, 2, 0, 0], 'повтор ничего не меняет');
  // один сценарий — только его звук; файл .svet.json тоже открывается
  assert.deepStrictEqual([(await A.packs.one(s2.id)).sounds, (await A.packs.one(s1.id)).sounds], [0, 1]);
  r = await B.packs.open(new TextEncoder().encode(Scene.scenarioFile(Scene.create({ name: 'Из файла' }))), 'x.svet.json');
  assert.strictEqual(r.added[0].name, 'Из файла');
  // пересобранный архиватором (сжатый) пакет
  const deflated = (() => {
    const files = [['manifest.json', JSON.stringify({ format: Pack.FORMAT, v: 1, name: 'Сжатый' })], ['library.svet.json', Scene.libraryFile([s2])]];
    const loc = [], cen = []; let at = 0;
    files.forEach(([n, t]) => {
      const raw = Buffer.from(t), z = zlib.deflateRawSync(raw), nm = Buffer.from(n), h = Buffer.alloc(30), c = Buffer.alloc(46);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(Pack.crc32(raw), 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(Pack.crc32(raw), 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(at, 42);
      loc.push(h, nm, z); cen.push(c, nm); at += 30 + nm.length + z.length;
    });
    const cd = Buffer.concat(cen), e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(2, 8); e.writeUInt16LE(2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
    return new Uint8Array(Buffer.concat(loc.concat(cd, e)));
  })();
  assert.strictEqual((await Pack.parse(deflated)).scenarios[0].name, 'Проба два');
  // испорченное — понятная ошибка, а не полусобранная библиотека
  const cut = all.bytes.slice(0, all.bytes.length - 300), n0 = libB.list().length;
  await rejects(B.packs.open(cut), /не до конца|повреждён/);
  const dirty = all.bytes.slice(); const li = Buffer.from(dirty).indexOf('Проба два'); dirty[li] ^= 1;
  await rejects(B.packs.open(dirty), /не сошёлся|повреждён/);
  await rejects(B.packs.open(new TextEncoder().encode('привет')), /JSON/);
  await rejects(Pack.parse(Pack.zip([{ name: 'a.txt', data: new Uint8Array(3) }])), /manifest/);
  await rejects(Pack.parse(Pack.zip([{ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify({ format: Pack.FORMAT, v: 9 })) }])), /новой версии/);
  assert.strictEqual(libB.list().length, n0, 'испорченный пакет ничего не добавил');
  // уборка звука: нужный и свежий остаются
  assert.strictEqual(await media.clean([key], 0), 0); assert.strictEqual(await media.clean([], 1e6), 0); assert.strictEqual(await media.clean([], 0), 1);

  // ---------- поиск контроллера ----------
  const net = createMockFetch({ hosts: ['192.168.7.20', '192.168.7.99'], leds: {}, delay: 1 });
  const calls = { mdns: 0, nets: 0 };
  let md = [{ name: 'wled', ip: '192.168.7.20', port: 80 }];
  const native = { mdns: async () => { calls.mdns++; return md; }, subnets: async () => { calls.nets++; return ['192.168.7']; } };
  const st = mem(), fleet = Fleet.createFleet({ store: st, fetch: net, timeout: 300 });
  const F = Discover.createFinder({ fleet, native, store: st, retryMs: 0, lostMs: 0, scanMs: 60, concurrency: 254 });
  let f = await F.find();
  assert.deepStrictEqual([f.added, calls.nets], [1, 0], 'mDNS нашёл — подсеть не перебирается');
  await until(() => fleet.devices[0].online);
  assert(fleet.devices[0].sel && fleet.devices[0].mac, 'первый найденный отмечен, MAC запомнен');
  assert.strictEqual(F.check(), false, 'все на связи — искать нечего');
  // второй контроллер: найден перебором, но не отмечен сам
  f = await F.find({ manual: true });
  assert.deepStrictEqual(fleet.devices.map((d) => [d.ip, d.sel]), [['192.168.7.20', true], ['192.168.7.99', false]]);
  // убран вручную — сам не возвращается, по кнопке — возвращается
  F.hide(fleet.get('192.168.7.99')); fleet.remove('192.168.7.99'); md = [{ ip: '192.168.7.99' }];
  f = await F.find(); assert.strictEqual(fleet.devices.length, 1, 'скрытый не вернулся');
  f = await F.find({ manual: true }); assert.strictEqual(fleet.devices.length, 2, 'по кнопке — вернулся');
  // роутер дал другой IP: имя, выбор и сопоставление переезжают
  fleet.get('192.168.7.20').name = 'Зал'; fleet.setMap('A', '192.168.7.20');
  net.devices['192.168.7.33'] = net.devices['192.168.7.20']; delete net.devices['192.168.7.20'];
  await until(() => { fleet.poll(true); return !fleet.get('192.168.7.20').online; }, 4000, 'пропал');
  md = []; await sleep(5);
  assert.strictEqual(F.check(), true, 'нужный потерян — ищет сам'); await F.find();
  await until(() => fleet.get('192.168.7.33') && fleet.get('192.168.7.33').online, 4000, 'переехал');
  assert.deepStrictEqual([fleet.get('192.168.7.33').name, fleet.get('192.168.7.33').sel, fleet.getMap().A, fleet.devices.length], ['Зал', true, '192.168.7.33', 2]);
  // два контроллера поменялись адресами
  const a = net.devices['192.168.7.33'], b = net.devices['192.168.7.99'];
  net.devices['192.168.7.33'] = b; net.devices['192.168.7.99'] = a;
  fleet.move('192.168.7.33', '192.168.7.99');
  assert.deepStrictEqual([fleet.get('192.168.7.99').name, fleet.devices.length], ['Зал', 2]);
  assert(await fleet.connect(fleet.get('192.168.7.99')) && await fleet.connect(fleet.get('192.168.7.33')), 'после обмена оба на связи');
  // чужой контроллер по знакомому IP не принимается за свой
  net.devices['192.168.7.33'] = a; delete net.devices['192.168.7.99'];
  assert.strictEqual(await fleet.connect(fleet.get('192.168.7.33')), false, 'MAC другого из списка — не тот');
  // розетки
  const pn = createMockFetch({ hosts: [], plugs: { '192.168.7.60': { kind: 'shelly2' }, '192.168.7.61': { kind: 'tasmota' }, '192.168.7.62': { kind: 'shelly1' } }, delay: 1 });
  const pl = await Discover.findPlugs({ fetch: pn, native: { mdns: async () => [], subnets: async () => ['192.168.7'] }, timeout: 200 });
  assert.deepStrictEqual(pl.map((x) => x.ip + ' ' + x.kind).sort(), ['192.168.7.60 shelly2', '192.168.7.61 tasmota', '192.168.7.62 shelly1']);
  // «аварийные» розетки
  const ps = Plug.createPlugs({ fetch: pn, store: mem() });
  ps.add('192.168.7.60'); ps.add('192.168.7.61'); ps.setEm('192.168.7.60', true);
  await until(() => ps.list.every((x) => x.online)); await ps.setMarked(true);
  assert.deepStrictEqual(ps.list.map((x) => ps.state(x)), [true, ps.state(ps.list[1])]);
  assert.notStrictEqual(ps.state(ps.list[1]), true, 'не отмеченная не тронута');

  // ---------- звук сценария: звук главный ----------
  let T = 1000;
  const pl2 = Player.createPlayer({ auto: false, now: () => T });
  const el = { paused: true, ended: false, seeking: false, duration: 10, _t: 0, _at: 0, plays: 0,
    get currentTime() { return this.paused ? this._t : this._t + (T - this._at) / 1000; }, set currentTime(v) { this._t = v; this._at = T; },
    play() { this.paused = false; this._at = T; this.plays++; return Promise.resolve(); }, pause() { this._t = this.currentTime; this.paused = true; } };
  const sc = Scene.create({}); sc.len = 8000; sc.marks = [{ t: 2000, name: 'м', stop: true }, { t: 5000, name: 'п', stop: false }];
  sc.tracks.z1 = [{ t: 0, fade: 0, look: Scene.defaultLook('solid') }, { t: 3000, fade: 0, look: Scene.defaultLook('off') }];
  const looks = []; pl2.setSink({ looks: (d, l) => looks.push(l.length) });
  pl2.load(Scene.validate(sc).scenario);
  const tr = Track.createTrack({ player: pl2, media: el });
  tr.set(500); // звук начинается в 0,5 с сценария
  pl2.play(); await sleep(0);
  assert(el.paused, 'до начала звука — тишина');
  T += 600; pl2.tick(); tr.tick(); await sleep(0);
  assert(!el.paused && Math.abs(el.currentTime - 0.1) < 0.01, 'звук начался вовремя: ' + el.currentTime);
  T += 100; el.currentTime = 0; // звук «запнулся» на 0,2 с — свет ждёт его, а не звук прыгает
  const nl = looks.length; tr.tick();
  assert(Math.abs(pl2.time() - 500) < 3, 'свет подстроился: ' + pl2.time());
  pl2.tick(); assert.strictEqual(looks.length, nl, 'без лишней пересылки');
  T += 1500; pl2.tick(); assert.strictEqual(pl2.state, 'wait'); assert(el.paused, 'метка с остановкой — звук ждёт');
  pl2.next(); await sleep(0);
  assert(!el.paused && Math.abs(el.currentTime - 1.5) < 0.01);
  T += 100; el.currentTime = 1.45; tr.tick(); assert(pl2.time() < 2000, 'звук чуть позади метки');
  T += 100; pl2.tick(); assert.strictEqual(pl2.state, 'play', 'пройденная метка второй раз не останавливает');
  T += 500; pl2.seek(5000); tr.align(); assert(Math.abs(el.currentTime - 4.5) < 0.01, 'прыжок — звук за светом');
  T += 2900; pl2.tick(); T += 200; pl2.tick(); assert.strictEqual(pl2.state, 'end'); assert(el.paused, 'конец — тишина');
  tr.off(); pl2.play(); await sleep(0); assert(el.paused, 'звук выключен — не играет'); pl2.stop();
  // ---------- слушание в фоне: чей сейчас микрофон (реестр Windows) и меню значка у часов ----------
  {
    const Mic = require('../windows/mic-use.js'), Tray = require('../windows/tray.js'), K = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone';
    const NOW = 1790000000000, ft = (ms) => '0x' + ((BigInt(ms) + 11644473600000n) * 10000n).toString(16), row = (key, a, z) => '\r\n' + K + '\\' + key + '\r\n    LastUsedTimeStart    REG_QWORD    ' + ft(a) + '\r\n    LastUsedTimeStop    REG_QWORD    ' + (z ? ft(z) : '0x0') + '\r\n', un = (exe) => 'NonPackaged\\' + exe.replace(/\\/g, '#');
    const own = 'C:\\Users\\u\\Programs\\svet\\Svet.exe', tg = 'C:\\Users\\u\\Telegram Desktop\\Telegram.exe', ago = NOW - 60000, head = K + '\r\n    Value    REG_SZ    Allow\r\n';
    let text = head + row(un(own), ago), alive = true, ignore = []; const told = [], m = Mic.create({ own, now: () => NOW, up: () => 3600, ignore: () => ignore, read: async () => text, alive: async () => alive, changed: (n) => told.push(n) });
    assert.strictEqual(await m.look(), '', 'не слушаем — не спрашиваем'); m.watch(true); await sleep(5); assert.strictEqual(m.busy(), '', 'свой микрофон — не чужой');
    text = head + row(un(own), ago) + row(un(tg), ago); await m.look(); assert.deepStrictEqual([m.busy(), told], ['Telegram', ['Telegram']], 'звонок в Telegram');
    text = head + row(un(tg), ago, NOW - 1000); await m.look(); assert.deepStrictEqual(told, ['Telegram', ''], 'договорили — микрофон наш');
    text = head + row(un(tg), NOW - 7200000); assert.strictEqual(await m.look(), '', 'запись осталась с прошлого включения'); text = head + row(un(tg), ago); alive = false; assert.strictEqual(await m.look(), '', 'программы уже нет'); alive = true;
    text = head + row('Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe', ago); assert.strictEqual(await m.look(), 'WindowsSoundRecorder', 'программа из магазина'); ignore = ['WindowsSoundRecorder']; assert.strictEqual(await m.look(), '', 'этой не уступать');
    text = head + row(un(tg), ago); await m.look(); m.watch(false); assert.strictEqual(told[told.length - 1], '', 'перестали слушать — и ждать нечего');
    const lab = (s) => Tray.items(s).filter((x) => x.label).map((x) => x.label); assert.deepStrictEqual(lab({ live: true, hold: '', wake: 'Искра' }), ['Слушаю: «Искра, …»', 'Не слушать', 'Открыть пульт', 'Открыть «Музыку»', 'Выход']); assert.deepStrictEqual(lab({ live: false, hold: 'Telegram' }).slice(0, 2), ['Не слушаю', 'Слушать']); assert(/Telegram/.test(lab({ live: true, hold: 'Telegram' })[0]));
  }
  console.log('app: OK');
  process.exit(0);
})().catch((e) => { console.error('app: FAIL', e); process.exit(1); });
