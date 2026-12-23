// Проверки музыки без DOM: формат партитуры, поток на ленту, движок реакций, точность разбора. node tests/music.js
'use strict';
const assert = require('assert');
const Score = require('../score.js'), Stream = require('../stream.js'), Fx = require('../fx.js'), Presets = require('../presets.js'), Analyze = require('../analyze.js');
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
  // разная музыка — разная картинка: доля совпавших «вспышек» у двух треков мала
  { const f = (s) => { const S = Fx.createScene({ score: Score.open(s), preset: Presets.get('uni'), n: 30 }), b = new Float32Array(90), out = []; for (let t = 30000; t < 40000; t += 50) { S.render(t, b); out.push(...b); } return out; }, A = f(songs.dnb), B = f(songs.waltz), m = (x) => x.reduce((p, q) => p + q, 0) / x.length, ma = m(A), mb = m(B); let ab = 0, aa = 0, bb = 0; A.forEach((x, i) => { ab += (x - ma) * (B[i] - mb); aa += (x - ma) ** 2; bb += (B[i] - mb) ** 2; }); const cor = ab / Math.sqrt(aa * bb); assert(cor < 0.4, 'картинки двух треков похожи: ' + cor.toFixed(2)); }
  await assert.rejects(Analyze.analyze({ L: new Float32Array(100), sr: 44100 }, {}));
  { const s = await Analyze.analyze({ L: new Float32Array(44100 * 5), sr: 44100 }, {}); assert.deepStrictEqual(Object.values(s.tracks).flat(), [], 'в тишине событий нет'); }
  console.log('music: OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
