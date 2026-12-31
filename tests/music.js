// Проверки музыки без DOM: формат партитуры, поток на ленту, движок реакций, точность разбора. node tests/music.js
'use strict';
const assert = require('assert');
const Score = require('../score.js'), Stream = require('../stream.js'), Fx = require('../fx.js'), Presets = require('../presets.js'), Analyze = require('../analyze.js'), Director = require('../director.js'), Live = require('../live.js'), Audio2 = require('../audio.js'), MusicPlay = require('../musicplay.js'), ToScene = require('../toscene.js'), Render = require('../render.js');
const Wled = require('../wled.js'), Fleet = require('../fleet.js'), { createMockFetch } = require('../wled-mock.js'), T = require('./tracks.js'), M = require('./measure.js');
const IP = '192.168.1.50', sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEMO = () => Score.create({ key: 'k1', name: 'проба', len: 16000, bpm: 120, meter: 4, beats: Array.from({ length: 32 }, (_, i) => i * 500), bars: Array.from({ length: 8 }, (_, i) => i * 4), mode: 'minor', tonic: 9,
  parts: [{ t: 0, end: 8000, kind: 'verse', label: 'A', energy: 40, rep: 0 }, { t: 8000, end: 16000, kind: 'drop', label: 'B', energy: 95, rep: 0 }], moments: [{ t: 6000, dur: 2000, kind: 'build', v: 80, conf: 90 }, { t: 8000, dur: 0, kind: 'drop', v: 90, conf: 90 }],
  tracks: { kick: Array.from({ length: 16 }, (_, i) => [i * 1000, 60, 90, -1, 90]), snare: Array.from({ length: 16 }, (_, i) => [i * 1000 + 500, 60, 80, -1, 90]), lead: Array.from({ length: 32 }, (_, i) => [i * 500, 400, 80, 60 + (i * 5) % 24, 90]) },
  curves: { loud: Score.enc(new Float32Array(401).fill(0.8)), energy: Score.enc(Float32Array.from({ length: 401 }, (_, i) => (i < 200 ? 0.35 : 0.95))) } });

(async () => {
  // ---------- партитура ----------
  const d = DEMO(), v = Score.parse(Score.toText(d)); assert(v.ok); assert.deepStrictEqual(v.score.tracks, d.tracks); assert.strictEqual(v.score.curves.loud, d.curves.loud);
  assert(!Score.parse('{').ok); assert(!Score.validate({ format: 'x' }).ok); assert(!Score.validate(Object.assign(DEMO(), { v: 99 })).ok);
  const junk = Score.validate({ format: Score.FORMAT, v: 1, len: 5000, beats: ['x', 3, 2, 2, 9e9], bars: [0, 99], parts: [{ t: 9, end: 1 }, null], moments: [{ kind: 'zzz' }], tracks: { kick: [[5000, 1, 1], [-3], 'x', [10, -5, 500, 999, null], [5, 1, 1]], zzz: [[1]] }, curves: { loud: '<b>', zzz: 'AA' }, edits: [{ op: 'zzz' }] });
  assert(junk.ok); assert.deepStrictEqual(junk.score.beats, [2, 3]); assert.deepStrictEqual(junk.score.tracks, { kick: [[5, 1, 1, -1, 100], [10, 0, 100, 127, 100]] }); assert.deepStrictEqual(junk.score.curves, {});
  // правки человека — отдельно от разбора и переживают повторный разбор
  d.edits = [{ op: 'del', tr: 'kick', t: 1003 }, { op: 'add', tr: 'kick', t: 1500, dur: 60, vel: 100, pitch: -1 }, { op: 'set', tr: 'lead', t: 0, t1: 40, vel: 10 }, { op: 'set', tr: 'part', t: 8100, kind: 'chorus' }];
  const e = Score.effective(d); assert(!e.tracks.kick.some((x) => x[0] === 1000)); assert(e.tracks.kick.some((x) => x[0] === 1500)); assert.deepStrictEqual(e.tracks.lead[0].slice(0, 3), [40, 400, 10]); assert.strictEqual(e.parts[1].kind, 'chorus');
  assert.strictEqual(d.tracks.kick[1][0], 1000, 'исходный разбор цел'); const moved = DEMO(); moved.tracks.kick[1][0] = 1010; assert(!Score.effective(Score.carry(moved, d)).tracks.kick.some((x) => x[0] === 1010), 'правка нашла событие и после нового разбора');
  const o = Score.open(DEMO()); assert.strictEqual(o.beatAt(2250).i, 4); assert.strictEqual(o.beatAt(2250).inBar, 0); assert(Math.abs(o.beatAt(2250).phase - 0.5) < 1e-6); assert.strictEqual(o.partAt(8000), 1); assert.strictEqual(o.partAt(16000), -1); assert(Math.abs(o.curve('loud', 5000) - 0.8) < 0.01); assert.strictEqual(o.curve('нет', 5), 0);

  // ---------- поток на ленту ----------
  const px = new Uint8Array(490 * 3).fill(7), a = Stream.drgb(px, 490); assert.deepStrictEqual([a.length, a[0], a[1], a[2]], [1472, 2, 2, 7], 'DRGB: 490 светодиодов — ровно предел пакета WLED');
  const dd = Stream.ddp(new Uint8Array(1000 * 3), 1000, 5); assert.strictEqual(dd.length, 3); assert.deepStrictEqual(dd.map((b) => b[0] & 1), [0, 0, 1], 'показ — только с последним куском'); assert.strictEqual((dd[1][6] << 8) | dd[1][7], 1440); assert.strictEqual((dd[2][8] << 8) | dd[2][9], 120);
  assert.strictEqual(Stream.maxFps(60), 60); assert(Stream.maxFps(1000) < 32);
  // тихий свет: среднее по кадрам равно заданному (дрожание), темнота — ровно ноль
  const pk = Stream.createPacker(1); let sum = 0; for (let i = 0; i < 1000; i++) sum += pk.pack([1.3 / 255, 0, 1])[0]; assert(Math.abs(sum / 1000 - 1.3) < 0.02); assert.strictEqual(pk.pack([0, 0, 1])[1], 0); assert.strictEqual(pk.pack([0, 0, 1])[2], 255);
  async function rig(opt) {
    const f = createMockFetch(Object.assign({ hosts: [IP], leds: { [IP]: 60 }, delay: 1 }, opt)), c = Wled.createClient(IP, { fetch: f, minGap: 0, WebSocket: f.WebSocket });
    await c.getInfo(); await c.getState();
    const s = Stream.createStream({ udp: opt && opt.web ? null : f.udp, client: c, ip: IP, count: c.count, wait: (ms) => sleep(ms / 20) });
    return { f, c, s };
  }
  {
    const { f, c, s } = await rig(); await c.setColor([10, 20, 30]); const was = f.view(IP)[0];
    const r = await s.start(); assert.deepStrictEqual([r.ok, r.via], [true, 'udp']);
    const rgb = new Float32Array(180); rgb[0] = 1; rgb[179] = 1; await sleep(20); assert(s.push(rgb)); assert.strictEqual(s.push(rgb), false, 'чаще fps — пропуск');
    assert.strictEqual(f.view(IP)[0], 'FF0000'); assert.strictEqual(f.view(IP)[59], '0000FF');
    await s.stop(); assert.strictEqual(f.view(IP)[0], was, 'после остановки — прежний свет'); assert.strictEqual(s.push(rgb), false);
    // аварийный свет с другого устройства: поток идёт, а лента показывает аварийный
    await s.start(); await sleep(20); s.push(rgb); const c2 = Wled.createClient(IP, { fetch: f, minGap: 0 }); await c2.getInfo(); await c2.getState(); await Fleet.emergencyBody(c2, [255, 200, 150], 200);
    await sleep(20); s.push(rgb); assert.strictEqual(f.view(IP)[0], 'FFC896', 'аварийный свет главнее потока'); assert(s.overridden(await c.getState()), 'поток узнаёт, что его перебили');
    await s.stop({ quiet: true }); await sleep(5); assert.strictEqual(f.view(IP)[0], 'FFC896');
    await s.start(); await sleep(20); s.push(rgb); assert.strictEqual(f.view(IP)[0], 'FF0000', 'новый пуск снимает запрет'); await Fleet.blackoutBody(c2); s.push(rgb); assert.strictEqual(f.state.on, false); assert.strictEqual(f.state.lor, 1, 'погашено и поток не пускается'); await s.stop();
  }
  { const { f, c, s } = await rig(); await c.setOn(false); await s.start(); await sleep(20); s.push(new Float32Array(180).fill(1)); assert.strictEqual(f.view(IP)[5], 'FFFFFF', 'погашенная лента на время показа включается'); await s.stop(); assert.strictEqual(f.state.on, false, 'и снова гаснет'); }
  for (const opt of [{ noUdp: [IP] }, { web: true }]) { // приём выключен или браузер — запасной канал
    const { f, s } = await rig(opt), r = await s.start(); assert.strictEqual(r.via, 'ws'); assert(r.why);
    const rgb = new Float32Array(180).fill(0); for (let i = 0; i < 90; i++) rgb[i] = 1; for (let k = 0; k < 6; k++) { await sleep(36); s.push(rgb); }
    await sleep(60); assert.strictEqual(f.view(IP)[2], 'FFFFFF'); assert.strictEqual(f.view(IP)[57], '000000'); await s.stop();
  }

  // ---------- движок реакций ----------
  const render = (sc, id, t, n, x) => Fx.createScene(Object.assign({ score: Score.open(sc), preset: typeof id === 'string' ? Presets.get(id) : id, n: n || 60 }, x)).render(t, new Float32Array((n || 60) * 3)), pow = (q) => q.reduce((m, w) => m + w, 0);
  for (const p of Presets.LIST) for (const t of [0, 10, 3333, 7999, 8000, 8050, 15999, 60000]) { const q = render(DEMO(), p.id, t); assert(q.every((w) => w >= 0 && w <= 1 && isFinite(w)), p.id + ' ' + t); }
  assert.deepStrictEqual(render(DEMO(), 'uni', 4321), render(DEMO(), 'uni', 4321), 'один момент — один кадр');
  { const S = Fx.createScene({ score: Score.open(DEMO()), preset: Presets.get('uni'), n: 60 }), A = S.render(9100, new Float32Array(180)).slice(); S.render(200, new Float32Array(180)); assert.deepStrictEqual(S.render(9100, new Float32Array(180)), A, 'прыжок по треку не меняет кадр'); }
  assert(pow(render(DEMO(), 'uni', 8020)) > 3 * pow(render(DEMO(), 'uni', 3020)), 'сброс заметно ярче куплета');
  const one = (r, x) => Fx.normPreset(Object.assign({ rules: [r], simple: { dyn: 0 }, palette: 'ice' }, x)), lit = (q) => q.reduce((m, w) => m + (w > 0.02 ? 1 : 0), 0) / 3;
  assert(lit(render(DEMO(), one({ src: { tr: 'kick' }, fx: 'pulse', col: '#FFFFFF', p: { size: 0.4 }, where: { pos: 'center' } }), 1005)) > 5);
  assert.strictEqual(lit(render(DEMO(), one({ src: { tr: 'kick', parts: ['drop'] }, fx: 'flash' }), 1005)), 0, 'правило только для сброса');
  assert(lit(render(DEMO(), one({ src: { tr: 'kick', parts: ['drop'] }, fx: 'flash' }), 9005)) > 0);
  assert.strictEqual(lit(render(DEMO(), one({ src: { tr: 'kick', every: 2 }, fx: 'flash', dec: 100 }), 1005)), 0, 'каждый второй'); assert(lit(render(DEMO(), one({ src: { tr: 'kick', every: 2 }, fx: 'flash', dec: 100 }), 2005)) > 0);
  assert.strictEqual(lit(render(DEMO(), one({ src: { tr: 'lead', pmin: 80 }, fx: 'flash', dec: 50 }), 5)), 0, 'диапазон нот');
  assert.strictEqual(lit(render(DEMO(), one({ src: { tr: 'beat', beats: [0] }, fx: 'flash', dec: 100 }), 505)), 0, 'только первая доля'); assert(lit(render(DEMO(), one({ src: { tr: 'beat', beats: [0] }, fx: 'flash', dec: 100 }), 2005)) > 0);
  { const q = render(DEMO(), one({ src: { tr: 'kick' }, fx: 'flash', where: { a: 0.5, b: 1 } }), 1005); assert.strictEqual(q[0], 0); assert(q[179] > 0, 'место на ленте'); }
  { const m = Fx.createScene({ score: Score.open(DEMO()), preset: Presets.get('uni'), n: 60, solo: 'kick' }); assert.strictEqual(m.layers.length, 1); assert(!Fx.createScene({ score: Score.open(DEMO()), preset: Presets.get('uni'), n: 60, mute: { kick: 1 } }).layers.some((L) => L.r.id === 'kick')); }
  { const q = Fx.normPreset({ rules: [{ src: { tr: 'curve' }, fx: 'flash' }, { src: { tr: 'kick' }, fx: 'bed' }, null, { id: 'r0', p: { size: 'x' } }], palette: 'zzz' }); assert.strictEqual(q.rules[0].fx, 'bed'); assert.strictEqual(q.rules[1].fx, 'flash'); assert.strictEqual(new Set(q.rules.map((r) => r.id)).size, 4); assert.strictEqual(q.palette, 'auto'); assert.deepStrictEqual(Fx.normPreset(JSON.parse(JSON.stringify(q))), q, 'сохранить и открыть — то же'); }
  { const t0 = Date.now(), S = Fx.createScene({ score: Score.open(DEMO()), preset: Presets.get('uni'), n: 300 }), b = new Float32Array(900); for (let i = 0; i < 300; i++) S.render(i * 50, b); assert((Date.now() - t0) / 300 < 8, 'кадр на 300 светодиодов дольше 8 мс'); }

  // ---------- бегущих полос на длинных нотах больше нет (Свет-14): комета — на каждую ноту; прежние наборы и пакеты открываются, поле run пропускается ----------
  { const D = DEMO(); D.tracks.lead = Array.from({ length: 40 }, (_, i) => [i * 390 + 40, 200, 80, 60 + (i % 9), 90]); const rule = { id: 'l', src: { tr: 'lead' }, fx: 'comet', col: 'pitch', bri: 100, p: { size: 0.2, time: 1.5 }, gap: 0 }, S = (x) => Fx.createScene({ score: Score.open(D), preset: one(rule, x), n: 50 });
    const was = S({ run: { per: 'phrase', min: 20000 } }), now = S(); assert.strictEqual(was.layers[0].voices.length, 40); assert.deepStrictEqual(Array.from(was.render(3000, new Float32Array(150))), Array.from(now.render(3000, new Float32Array(150)))); assert(!('run' in Fx.normPreset({ run: { per: 'bar', min: 1 } })));
    const ML = require('../musiclib.js'), Media = require('../media.js'), st = { 'music.run': '{"per":"phrase","min":8000}', 'music.sett': JSON.stringify({ a: { run: { per: 'bar2', min: 3000 }, preset: 'club', updated: 5 }, b: { run: { per: 'bar' }, updated: 6 } }) }, L = ML.createMusicLib({ store: { get: (k, d) => (k in st ? JSON.parse(st[k]) : d), set: (k, v) => { st[k] = JSON.stringify(v); } }, media: Media.createStore({ memory: true }), scores: Media.createStore({ memory: true }) });
    assert.deepStrictEqual(L.sett('a'), { preset: 'club', updated: 5 }); assert.deepStrictEqual(L.sett('b'), { updated: 6 }); await L.take({ tracks: [], scores: {}, presets: [Object.assign(Fx.normPreset({ id: 'old', name: 'Старый', rules: [rule] }), { run: { per: 'bar', min: 1000 } })], sett: { c: { run: { per: 'note', min: 1 }, simple: { calm: 10 }, updated: 9 } }, common: 'club', run: { per: 'bar', min: 1000 }, commonAt: 99, lists: [], colors: [], media: [] }); assert.strictEqual(L.sett('c').simple.calm, 10); assert(!('run' in L.sett('c')) && L.common === 'club' && L.preset('old').name === 'Старый'); }

  // ---------- свои режимы: удалить, вернуть на то же место, переименовать; трек, где он выбран, играет общим ----------
  { const ML = require('../musiclib.js'), Media = require('../media.js'), st = { 'music.sett': JSON.stringify({ a: { preset: 'my-2', updated: 5 } }) }, store = { get: (k, d) => (st[k] == null ? d : JSON.parse(st[k])), set: (k, v) => { st[k] = JSON.stringify(v); } }, L = ML.createMusicLib({ store, media: Media.createStore({ memory: true }), scores: Media.createStore({ memory: true }) }), own = () => L.presets().filter((p) => !p.ready).map((p) => p.name);
    ['Утро', 'Вечер', 'Ночь'].forEach((n, i) => L.savePreset(Object.assign({}, Presets.get('club'), { id: 'my-' + (i + 1), name: n }))); L.common = 'rock'; assert.strictEqual(L.presetFor('a').id, 'my-2'); const q = L.removePreset('my-2'); assert.deepStrictEqual(own(), ['Утро', 'Ночь']); assert.strictEqual(L.presetFor('a').id, 'rock', 'режим трека удалён — играет общий'); assert.strictEqual(L.sett('a').preset, 'my-2');
    L.putBack(q); L.putBack(q); assert.deepStrictEqual(own(), ['Утро', 'Вечер', 'Ночь']); assert.strictEqual(L.presetFor('a').id, 'my-2', 'вернули — трек снова с ним'); assert.strictEqual(L.renamePreset('my-2', '  Закат <b> '), ''); assert.deepStrictEqual(own(), ['Утро', 'Закат b', 'Ночь']); assert(L.renamePreset('my-2', '  ') && L.renamePreset('club', 'Мой') && L.removePreset('club') === null, 'готовый не трогать'); assert(Presets.get('club')); }

  // ---------- трек разобран точнее посреди игры: прежняя картинка перетекает в новую, без скачка ----------
  { const { createShow } = require('../musicplay.js'); let T = 0; const flat = (v) => ({ n: 4, loop: false, render(t, b) { b.fill(v); } }), sh = createShow({ fleet: { on() {}, selOnline: () => [], get() {} }, now: () => T, scene: (x) => flat(x.score.v) }), at = (t) => { T = t; return sh.view(1000).rgb[0]; };
    sh.set({ score: { v: 0.2 } }); assert(Math.abs(at(0) - 0.2) < 1e-6); sh.set({ score: { v: 1 }, fade: 1500 }); assert(Math.abs(at(0) - 0.2) < 1e-6, 'начало перехода — прежняя'); let last = 0, step = 0; for (let t = 0; t <= 1500; t += 15) { const v = at(t); assert(v >= last - 1e-6 || !t); if (t) step = Math.max(step, v - last); last = v; } assert(step < 0.02 && Math.abs(at(1600) - 1) < 1e-6, 'плавно и до конца: ' + step);
    sh.set({ score: { v: 0.5 }, fade: 1500 }); at(1700); sh.set({ score: { v: 0.7 } }); assert(Math.abs(at(1701) - 0.7) < 1e-6, 'поменяли сами — сразу'); }

  // ---------- нарастание → заполнение: занятое хорошо видно, вспышки его не прячут ----------
  { const D = DEMO(); D.moments = [{ t: 8000, dur: 4000, kind: 'build', v: 80, conf: 90 }]; const lum = (o, i) => o[i * 3] + o[i * 3 + 1] + o[i * 3 + 2]; ['uni', 'club', 'rock', 'beat'].forEach((id) => { const p = JSON.parse(JSON.stringify(require('../presets.js').get(id))); assert(p.rules.some((r) => r.fx === 'fill' && r.src.tr === 'build'), id); p.rules = p.rules.filter((r) => r.src.tr !== 'build' || r.fx === 'fill'); const S = Fx.createScene({ score: Score.open(D), preset: p, n: 60 }), o = new Float32Array(180); let q = 0, k = 0; for (let t = 10000; t < 11400; t += 40) { S.render(t, o); let a = 0, b = 0; for (let i = 0; i < 12; i++) a += lum(o, i) + lum(o, 59 - i); for (let i = 27; i < 33; i++) b += lum(o, i); q += a / 24 > 1.5 * b / 6 ? 1 : 0; k++; } assert(q / k > 0.7, id + ': заполнение видно в ' + q + ' кадрах из ' + k); }); }

  // ---------- плейлисты и порядок (С-102, С-103) ----------
  {
    const ML = require('../musiclib.js'), Media = require('../media.js'), Pack = require('../pack.js'), mk = () => { const st = {}; return { st, L: ML.createMusicLib({ store: { get: (k, d) => (k in st ? JSON.parse(st[k]) : d), set: (k, v) => { st[k] = JSON.stringify(v); } }, media: Media.createStore({ memory: true }), scores: Media.createStore({ memory: true }) }) }; };
    const A = mk(), B = mk(), f = (n) => new File([new Uint8Array([n, 1, 2, 3, n])], 'Трек ' + n + '.mp3', { type: 'audio/mpeg' }), K = []; for (let i = 1; i <= 5; i++) K.push((await A.L.add(f(i))).key);
    assert.deepStrictEqual(A.L.keysOf(''), K, 'вся музыка — прежний общий список'); const p1 = A.L.addList('Тренировка', [K[2], K[0]]), p2 = A.L.addList(''); assert.strictEqual(p2.name, 'Плейлист 1');
    A.L.listAdd(p2.id, [K[0], K[4], K[0]]); assert.deepStrictEqual(A.L.keysOf(p2.id), [K[0], K[4]], 'трек может быть в нескольких, но в одном списке — один раз'); A.L.listAdd(p1.id, [K[3]]); A.L.listMove(p1.id, 2, 0); assert.deepStrictEqual(A.L.keysOf(p1.id), [K[3], K[2], K[0]]); A.L.listDrop(p1.id, K[2]); assert.deepStrictEqual(A.L.keysOf(p1.id), [K[3], K[0]]);
    A.L.renameList(p1.id, ' Бег '); assert.strictEqual(A.L.list(p1.id).name, 'Бег'); assert.strictEqual(A.L.renameList(p1.id, '  '), null); A.L.listMove('', 0, 4); assert.strictEqual(A.L.keysOf('')[4], K[0]); assert(A.L.listMove('', 9, 0) && A.L.tracks.length === 5);
    // пакет: списки едут вместе с треками; повторно — ничего нового; изменили — новее главнее; один плейлист — только его треки
    const send = async (q) => B.L.take((await Pack.parse((Pack.build({ name: 'п', scenarios: [], music: await A.L.packPart(Object.assign({ audio: true }, q)) })))).music); let r = await send({ list: p1.id }); assert.deepStrictEqual([r.tracks, r.lists], [2, 1]); assert.deepStrictEqual(B.L.keysOf(p1.id), [K[3], K[0]]);
    r = await send({}); assert.deepStrictEqual([r.tracks, r.lists], [3, 1]); assert.strictEqual(B.L.lists.length, 2); r = await send({}); assert.deepStrictEqual([r.tracks, r.lists], [0, 0]); await new Promise((q) => setTimeout(q, 3)); A.L.listAdd(p1.id, [K[1]]); r = await send({}); assert.strictEqual(r.lists, 1); assert.strictEqual(B.L.keysOf(p1.id).length, 3);
    A.L.removeList(p2.id); assert.strictEqual(A.L.tracks.length, 5, 'удаление плейлиста не удаляет треки'); await A.L.remove(K[3]); assert(!A.L.list(p1.id).keys.includes(K[3]) && A.L.tracks.length === 4, 'убранный трек пропадает и из списков');
    // порядок
    const Q = ML.createQueue(), abc = ['a', 'b', 'c']; Q.set(abc, 'seq'); Q.at('b'); assert.strictEqual(Q.next(), 'c'); assert.strictEqual(Q.prev(), 'a'); Q.at('c'); assert.strictEqual(Q.next(), null, 'по порядку — до конца'); Q.set(abc, 'loop'); assert.strictEqual(Q.next(), 'a'); Q.at('a'); assert.strictEqual(Q.prev(), 'c'); Q.at('чужой'); assert.strictEqual(Q.next(), 'a');
    for (let z = 0; z < 30; z++) { const S = ML.createQueue(), k = Array.from({ length: 7 }, (_, i) => 't' + i); S.set(k, 'shuffle'); S.at('t3'); const seq = ['t3']; for (let i = 0; i < 34; i++) { const n = S.next(); assert.strictEqual(S.next(), n, 'следующий известен заранее'); S.at(n); seq.push(n); } for (let c = 0; c < 5; c++) assert.strictEqual(new Set(seq.slice(c * 7, c * 7 + 7)).size, 7, 'круг ' + c + ': каждый по разу — ' + seq); assert(seq.every((x, i) => !i || x !== seq[i - 1]), 'подряд один и тот же'); if (!z) { const back = []; for (let i = 0; i < 5; i++) back.push(S.prev()); assert.deepStrictEqual(back, seq.slice(-6, -1).reverse(), 'назад — как играли'); } }
    { const S = ML.createQueue(); S.set(['a', 'b'], 'shuffle'); S.at('a'); S.set(['a', 'b', 'c'], 'shuffle'); const w = [S.next()]; S.at(w[0]); w.push(S.next()); assert.deepStrictEqual(w.sort(), ['b', 'c'], 'добавленный по ходу — в этом же круге'); S.set(['a'], 'shuffle'); assert.strictEqual(S.next(), 'a'); S.set([], 'shuffle'); assert.strictEqual(S.next(), null); }
  }

  // ---------- разбор: точность на выдуманных треках ----------
  const names = process.env.FULL ? T.STYLES : ['dnb', 'waltz'], min = { dnb: { kick: 0.85, snare: 0.88, hat: 0.85, bass: 0.5, beat: 0.8, bar: 0.8, part: 0.8, drop: 0.9 }, waltz: { kick: 0.9, snare: 0.9, hat: 0.9, bass: 0.55, beat: 0.8, bar: 0.8 } };
  const songs = {};
  for (const n of names) {
    const c = T.compose(n), au = T.render(c), seen = []; const s = await Analyze.analyze(Object.assign({ name: n, key: 'k' + n }, au), { progress: (p, w) => seen.push([p, w]) });
    songs[n] = s; assert(Score.validate(s).ok); assert.strictEqual(seen[seen.length - 1][0], 1); assert(seen.every((x, i) => !i || x[0] >= seen[i - 1][0] - 0.01), 'индикатор не идёт назад');
    const r = M.rate(c, s); Object.keys(min[n] || {}).forEach((k) => assert(r[k].f >= min[n][k], n + ' ' + k + ': ' + r[k].f.toFixed(2)));
    assert(Score.toText(s).length < 400000, 'партитура не раздувается: ' + Score.toText(s).length);
    if (n === 'waltz') assert.strictEqual(s.meter, 3);
    if (n === 'dnb') { let stop = false; const t0 = Date.now(); await assert.rejects(Analyze.analyze(au, { cancelled: () => stop, progress: (p) => { if (p > 0.05) stop = true; } }), (x) => x.cancelled === true); assert(Date.now() - t0 < 4000, 'отмена сразу'); }
  }
  // доли нейросети (шаг 20 мс, сдвиг 12 мс) притягиваются к ударам
  { const c = T.compose('house'), au = T.render(Object.assign({}, c, { len: 31000, notes: c.notes.filter((x) => x.t < 30000) })), D = await Analyze.drums(Analyze.midOf(au), 44100, {}), tr = c.beats.filter((t) => t < 29000), b = Analyze.snapBeats(tr.map((t) => Math.round((t + 12) / 20) * 20), D.odf), r = T.match(tr, b, 70); assert.strictEqual(b.length, tr.length); assert(r.f === 1 && r.err < 6, 'доли к ударам: ' + r.err.toFixed(1) + ' мс'); }
  // разная музыка — разная картинка: доля совпавших «вспышек» у двух треков мала
  { const f = (s) => { const S = Fx.createScene({ score: Score.open(s), preset: Presets.get('uni'), n: 30 }), b = new Float32Array(90), out = []; for (let t = 30000; t < 40000; t += 50) { S.render(t, b); out.push(...b); } return out; }, A = f(songs.dnb), B = f(songs.waltz), m = (x) => x.reduce((p, q) => p + q, 0) / x.length, ma = m(A), mb = m(B); let ab = 0, aa = 0, bb = 0; A.forEach((x, i) => { ab += (x - ma) * (B[i] - mb); aa += (x - ma) ** 2; bb += (B[i] - mb) ** 2; }); const cor = ab / Math.sqrt(aa * bb); assert(cor < 0.4, 'картинки двух треков похожи: ' + cor.toFixed(2)); }
  // ---------- режиссёр ----------
  for (const n of names) {
    const s = songs[n], sc = Score.open(s), P = Director.direct(s); assert(P.rules.length >= 5 && P.rules.length <= 60, n + ': правил ' + P.rules.length); assert.deepStrictEqual(Director.direct(s), P, 'один трек — один вариант'); assert.notDeepStrictEqual(Director.direct(s, { seed: 1 }).rules, P.rules, '«Другой вариант» — другой');
    const S = Fx.createScene({ score: sc, preset: P, n: 60 }), b = new Float32Array(180), lum = s.parts.map((p) => { let q = 0, k = 0; for (let t = p.t + 300; t < p.end; t += 90) { S.render(t, b); q += pow(b); k++; } return q / Math.max(1, k); });
    const by = s.parts.map((p, i) => [p.energy, lum[i]]).sort((x, y) => x[0] - y[0]); assert(by[by.length - 1][1] > 1.8 * by[0][1], n + ': громкая часть ярче тихой: ' + by.map((x) => x[0] + ':' + x[1].toFixed(1)).join(' '));
  }
  { // строб и белая вспышка всей ленты — в одном месте трека, остальные сбросы скромнее
    const s = songs.dnb, P = Director.direct(s), drops = s.moments.filter((m) => m.kind === 'drop').length; assert.strictEqual(drops, 2); const main = P.rules.find((r) => r.id === 'drop'), rest = P.rules.find((r) => r.id === 'drop2'); assert.strictEqual(main.src.at.length, 1); assert(rest && rest.bri < main.bri && !rest.src.at.includes(main.src.at[0])); const st = P.rules.find((r) => r.id === 'strobe'); assert(st && st.src.at.length <= 2);
    const cnt = Fx.createScene({ score: Score.open(s), preset: P, n: 60 }).counts(); assert.strictEqual(cnt.drop, 1); assert.strictEqual(cnt.strobe, 1, 'строб — один раз за трек');
    // повтор той же музыки: похож, но не копия
    const A = s.parts.filter((p) => p.kind === 'drop'); assert.strictEqual(A[0].label, A[1].label); const S = Fx.createScene({ score: Score.open(s), preset: P, n: 40 }), f = (t0) => { const o = []; for (let t = 4000; t < 9000; t += 40) o.push(...S.render(t0 + t, new Float32Array(120))); return o; }, x = f(A[0].t), y = f(A[1].t); let d = 0, e = 0; x.forEach((v, i) => { d += Math.abs(v - y[i]); e += v; }); assert(d / e > 0.15, 'повтор — точная копия');
  }
  { const s = Score.create({ len: 60000, bpm: 0 }); const P = Director.direct(Score.validate(s).score); assert(P.rules.length); render(s, P, 1000); } // пустая партитура не роняет

  // ---------- живой звук ----------
  { const c = T.compose('house'), au = T.render(Object.assign({}, c, { len: 46000, notes: c.notes.filter((x) => x.t < 45000) })), x = Audio2.mono([au.L, au.R]), L = Live.createLive({ sampleRate: 44100, fftSize: 2048 }), mag = new Float32Array(1024), got = [], S = Fx.createScene({ score: L.score, preset: Presets.get('uni'), n: 30 }), b = new Float32Array(90); let lit2 = 0, fr = 0;
    for (let i = 0; i + 2048 < x.length; i += 882) { Audio2.spectrum(x, i, 2048, mag); const t = (i + 2048) / 44.1; L.step(mag, t).forEach((q) => { S.feed(q.tr, q.e); got.push(q); }); S.render(t, b); assert(b.every((v) => v >= 0 && v <= 1)); fr++; if (pow(b) > 1) lit2++; }
    const k = T.match(c.notes.filter((q) => q.tr === 'kick' && q.t < 45000).map((q) => q.t), got.filter((q) => q.tr === 'kick').map((q) => q.e[0]), 90); assert(k.f > 0.65, 'живая бочка: ' + k.f.toFixed(2)); assert(k.bias < 45, 'задержка: ' + k.bias); assert(lit2 > fr * 0.3); assert(L.score.parts.length > 1, 'тихо и громко различаются'); }

  // ---------- часы звука и показ ----------
  { let tn = 0; const m = { currentTime: 0, paused: false, seeking: false, ended: false, playbackRate: 1 }, ck = MusicPlay.createClock({ media: m, latency: () => 50, now: () => tn }); let last = -1e9, bad = 0, err = 0; for (let i = 0; i < 2000; i++) { tn += 8; m.currentTime = Math.floor(tn / 23) * 23 / 1000; const p = ck.heard(); if (p < last - 0.01) bad++; last = p; if (i > 200) err = Math.max(err, Math.abs(p - (tn - 50))); } assert.strictEqual(bad, 0, 'часы не идут назад'); assert(err < 30, 'ошибка часов ' + err); m.currentTime = 100; assert(Math.abs(ck.heard() - 99950) < 1, 'перемотка — сразу'); m.paused = true; assert.strictEqual(ck.heard(), 100000); }
  { const f = createMockFetch({ hosts: [IP, '192.168.1.51'], leds: { [IP]: 60, '192.168.1.51': 30 }, delay: 1 }), fl = Fleet.createFleet({}); fl.setFetch(f); fl.add(IP); fl.add('192.168.1.51'); await Promise.all(fl.devices.map((q) => fl.connect(q)));
    const sh = MusicPlay.createShow({ fleet: fl, udp: f.udp, wait: (ms) => sleep(ms / 20) }), sc = Score.open(DEMO()); sh.set({ score: sc, preset: Presets.get('uni') }); sh.light(true); await sleep(80); assert(sh.stat().every((q) => q.via === 'udp') && sh.stat().length === 2);
    const hex = (q, i) => [0, 1, 2].map((c) => Math.round(Math.min(1, q.rgb[i * 3 + c]) * 255)); sh.frame(9100); const v2 = sh.view(9100), px = f.live(IP).pixels; let worst = 0; for (let i = 0; i < 60; i++) hex(v2, i).forEach((x, c) => { worst = Math.max(worst, Math.abs(x - parseInt(px[i].substr(c * 2, 2), 16))); }); assert(worst <= 2, 'экран и лента: разница ' + worst);
    // лента с конца; ленты подряд — одна картинка
    sh.layout({ strips: [{ ip: IP, a: 0, b: 1, rev: true }] }); await sleep(20); sh.frame(9100); const rp = f.live(IP).pixels; assert(Math.abs(parseInt(rp[0].slice(0, 2), 16) - parseInt(px[59].slice(0, 2), 16)) <= 2 && Math.abs(parseInt(rp[10].slice(2, 4), 16) - parseInt(px[49].slice(2, 4), 16)) <= 2, 'с конца');
    sh.layout({ strips: [], mode: 'chain' }); assert.strictEqual(sh.view(9100).n, 90); await sleep(20); sh.frame(9100); const cv = sh.view(9100), p51 = f.live('192.168.1.51').pixels; assert(Math.abs(hex(cv, 60)[0] - parseInt(p51[0].slice(0, 2), 16)) <= 2, 'вторая лента продолжает первую');
    // контроллер пропал и вернулся — поток поднимается сам
    f.setDown('192.168.1.51', true); await fl.poll(true).catch(() => {}); sh.light(false); await sleep(20); assert(!f.live(IP).on); sh.dispose(); }

  // ---------- музыка → сценарий ----------
  { const s = songs.waltz, S = Fx.createScene({ score: Score.open(s), preset: Presets.get('uni'), n: 48 }), r = await ToScene.convert({ scene: S, len: s.len, zones: 6, name: 'проба', leds: 48, audio: { name: 'a.wav', len: s.len, key: 'k' }, marks: [{ t: 0, name: 'А' }] }); assert.strictEqual(r.scenario.zones.length, 6); assert(r.keys > 300 && r.keys <= 5000, 'точек ' + r.keys); assert.deepStrictEqual(r.warnings, []);
    let e = 0, k = 0; const b = new Float32Array(144); for (let t = 20000; t < 30000; t += 70) { S.render(t + 5, b); const D = Render.device(r.scenario, 'A', t); for (let z = 0; z < 6; z++) { let g = 0, h = 0; for (let i = z * 8; i < z * 8 + 8; i++) { g += b[i * 3] + b[i * 3 + 1] + b[i * 3 + 2]; } h = D[z * 8 + 4].reduce((m, x) => m + Math.pow(x / 255, 2.2), 0); e += Math.abs(g / 8 - h); k += g / 8; } } assert(e / k < 0.45, 'сценарий похож на показ: ' + (e / k).toFixed(2)); }
  // ---------- сетка: ответы сети «кадр за кадром» → ровные доли и такты, смена темпа, пропуски, фразы ----------
  { const G = require('../grid.js'), fps = 50, F = fps * 120, b = new Float32Array(F).fill(-8), dn = new Float32Array(F).fill(-8), rnd = T.rng(7), tr = [], br = []; let i = 0;
    for (let t = 0.5; t < 119; i++) { const f = Math.round(t * fps); tr.push(t * 1000); if (i % 9 === 5) b[f] = -1; else { b[f] = 4; b[f - 1] = b[f + 1] = 1; } if (i % 4 === 0) { br.push(t * 1000); if (i % 20) dn[f] = 3; } else if (i % 37 === 0) dn[f] = 1.5; t += 60 / (t < 40 ? 100 : t < 80 ? 132 : 100); } // пропуски, ложные «начала такта», 100 → 132 → 100
    for (let q = 0; q < 40; q++) b[Math.floor(rnd() * F)] = 1; const g = G.decode(b, dn, { fps }), hit = (a, l, tol) => a.filter((x) => l.some((y) => Math.abs(x - y) <= tol)).length;
    assert(hit(tr, g.beats, 45) > tr.length - 6, 'доли: ' + hit(tr, g.beats, 45) + ' из ' + tr.length); assert(Math.abs(g.beats.length - tr.length) < 5); assert.strictEqual(g.meter, 4); assert(hit(br, g.bars.map((x) => g.beats[x]), 45) >= br.length - 3, 'такты держатся через пропуски');
    const tp = G.tempo(g.beats); assert.strictEqual(tp.length, 3, JSON.stringify(tp)); assert([100, 132, 100].every((v, k) => Math.abs(tp[k].bpm - v) < 2)); assert.deepStrictEqual(G.decode(new Float32Array(500).fill(-9), new Float32Array(500).fill(-9), {}).bars, []);
    const beats = Array.from({ length: 128 }, (_, k) => k * 500), bars = Array.from({ length: 32 }, (_, k) => k * 4); assert.deepStrictEqual(G.phrases({ beats, bars, parts: [{ t: 0 }, { t: 16000 }, { t: 28000 }] }), [0, 4, 8, 12, 14, 18, 22, 26, 30].map((x) => x).filter((x) => x < 32), 'фразы начинаются с каждой частью'); }
  // границы и вид частей — от сети, буквы, сила и сбросы — свои
  { const s = songs.waltz, L = Math.round(s.len / 1000), sec = new Float32Array(L * 10).fill(-9), fn = Array.from({ length: 10 }, () => new Float32Array(L * 10).fill(-3)), at = [Math.round(L * 0.25) * 10, Math.round(L * 0.7) * 10]; at.forEach((f) => { sec[f] = 3; }); for (let f = 0; f < L * 10; f++) fn[f < at[0] ? 2 : f < at[1] ? 9 : 3][f] = 4;
    const C = (n) => ({ loud: n(), low: n(), mid: n(), high: n(), bright: n(), energy: n(), tension: n() }), c = C(() => new Float32Array(Math.ceil(s.len / 40) + 2).fill(0.5)), r = Analyze.structure({ beats: s.beats, bars: s.bars, meter: s.meter, len: s.len, cv: { out: c, raw: { loud: c.loud }, dens: c.loud, topL: 0 }, CH: new Float32Array(Math.ceil(s.len / 20) * 12 + 12).fill(0.3), ev: s.tracks,
      nn: { fps: 10, section: sec, fn, names: ['start', 'end', 'intro', 'outro', 'break', 'bridge', 'inst', 'solo', 'verse', 'chorus'] }, w: { wa: 0.02 } });
    assert.deepStrictEqual([r.parts[0].kind, r.parts[r.parts.length - 1].kind], ['intro', 'outro']); assert(r.parts.some((x) => x.kind === 'chorus')); assert(at.every((f) => r.parts.some((x) => Math.abs(x.t - f * 100) < 1300)), 'границы сети: ' + JSON.stringify(r.parts.map((x) => x.t))); assert(r.phrases[0] === 0 && r.phrases.length > 4); }
  { const x = Score.validate(Object.assign(DEMO(), { phrases: [4, 0, 99, 'я'] })).score; assert.deepStrictEqual(x.phrases, [0, 4]); assert.deepStrictEqual(Score.open(Object.assign(DEMO(), { phrases: undefined })).phrases, [0, 4], 'старая партитура — по 4 такта');
    const q = Fx.createScene({ score: Score.open(x), preset: Fx.normPreset({ id: 'q', name: 'q', rules: [{ id: 'a', src: { tr: 'phrase' }, fx: 'flash', bri: 100, dec: 300 }] }), n: 20 }), u = new Float32Array(60); q.render(8030, u); assert(u[0] > 0.1, 'источник «Новая фраза»'); q.render(6000, u); assert(u[0] < 0.02); }
  await assert.rejects(Analyze.analyze({ L: new Float32Array(100), sr: 44100 }, {}));
  { const s = await Analyze.analyze({ L: new Float32Array(44100 * 5), sr: 44100 }, {}); assert.deepStrictEqual(Object.values(s.tracks).flat(), [], 'в тишине событий нет'); }
  console.log('music: OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
