// Проверки этапа 2 без железа и без случайности: анализ звука (audio.js) на синтетических сигналах,
// режимы «звук → свет» и «Аудио → сценарий» (reactive.js), MIDI (midi.js), канал живых команд (wled.js) на заглушке.
// node tests/audio.js
'use strict';
const assert = require('assert');
const A = require('../audio.js');
const R = require('../reactive.js');
const M = require('../midi.js');
const Scene = require('../scene.js');
const Player = require('../player.js');
const W = require('../wled.js');
const { createMockFetch } = require('../wled-mock.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > (ms || 3000)) throw new Error('не дождались'); await sleep(5); } };

// бочка (55 Гц, первая доля такта громче) + хэт на слабых долях, шум — детерминированный
const sr = 22050;
function synth(sec, bpm, o) {
  o = o || {};
  const n = Math.round(sec * sr), x = new Float32Array(n), P = 60 / bpm;
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) * 2 - 1; };
  for (let i = 0; i < n; i++) {
    const t = i / sr, ph = t % P, k = Math.floor(t / P) % 4;
    let v = 0;
    if (ph < 0.15) v += (k === 0 ? 0.9 : 0.6) * Math.sin(2 * Math.PI * 55 * ph) * Math.exp(-ph * 25);
    const ph2 = (t + P / 2) % P;
    if (ph2 < 0.05) v += 0.15 * rnd() * Math.exp(-ph2 * 80);
    if (o.tone) v += 0.05 * Math.sin(2 * Math.PI * 440 * t);
    if (o.silenceFrom != null && t >= o.silenceFrom) v = 0;
    x[i] = v;
  }
  return x;
}

(async () => {
  // БПФ: синус 1 кГц → пик в своём отсчёте
  const N = 1024, sine = new Float32Array(N);
  for (let i = 0; i < N; i++) sine[i] = Math.sin((2 * Math.PI * 1000 * i) / sr);
  const sp = A.spectrum(sine, 0, N);
  let pk = 0; for (let k = 1; k < sp.length; k++) if (sp[k] > sp[pk]) pk = k;
  assert(Math.abs(pk - Math.round((1000 * N) / sr)) <= 1, 'БПФ: пик 1 кГц');

  // полосы: тон попадает в свою полосу
  for (const [fr, band] of [[80, 'bass'], [300, 'lowmid'], [1000, 'mid'], [5000, 'high']]) {
    const y = new Float32Array(sr); for (let i = 0; i < y.length; i++) y[i] = 0.3 * Math.sin((2 * Math.PI * fr * i) / sr);
    const d = A.createDetector({ sampleRate: sr, fftSize: 1024, nBands: 4 }); const m = new Float32Array(512); let f;
    for (let s = 0; s + 1024 <= y.length; s += 512) { A.spectrum(y, s, 1024, m); f = d.step(m, (s / sr) * 1000); }
    const best = ['bass', 'lowmid', 'mid', 'high'].reduce((a, b) => (f[b] > f[a] ? b : a), 'bass');
    assert.strictEqual(best, band, fr + ' Гц → ' + band);
    assert(f.bands.filter((v) => v > 0.5).length === 1, fr + ' Гц: одна полоса для зон (тишина не раздувается)');
  }

  // весь файл заранее: темп, доли, такты
  for (const bpm of [96, 120, 140]) {
    const r = A.analyze(synth(20, bpm, { tone: true }), sr);
    const P = 60000 / bpm;
    assert(Math.abs(r.bpm - bpm) < 1.5, 'темп ' + bpm + ' → ' + r.bpm);
    const err = Math.max(...r.beats.slice(2).map((b) => Math.abs(b - Math.round(b / P) * P)));
    assert(err < 45, bpm + ': доли на ударах (ошибка ' + Math.round(err) + ' мс)');
    const derr = Math.max(...r.downbeats.slice(1, 5).map((b) => Math.abs(b - Math.round(b / (4 * P)) * 4 * P)));
    assert(derr < 45, bpm + ': первые доли тактов (ошибка ' + Math.round(derr) + ' мс)');
    assert(Math.abs(r.kicks.length - Math.floor(20000 / P)) <= 2, bpm + ': удары в басу');
  }

  // в реальном времени (кадры как у анализатора): доли на ударах, такт — каждые 4 доли, тишина → 0
  {
    const x = synth(16, 120, { silenceFrom: 14 }), d = A.createDetector({ sampleRate: sr, fftSize: 1024 }), m = new Float32Array(512);
    const beats = [], downs = []; let last;
    for (let s = 0; s + 1024 <= x.length; s += 256) {
      A.spectrum(x, s, 1024, m); const t = ((s + 512) / sr) * 1000; const f = d.step(m, t); last = f;
      if (f.beat && t > 8000 && t < 14000) beats.push(t);
      if (f.downbeat && t > 8000 && t < 14000) downs.push(t);
    }
    assert(Math.abs(d.bpm - 120) < 2, 'темп в реальном времени ' + d.bpm);
    assert(beats.every((t) => Math.abs(t - Math.round(t / 500) * 500) < 40) && beats.length >= 10, 'доли в реальном времени: ' + beats.map(Math.round));
    assert(downs.length >= 2 && downs.every((t) => Math.abs(t - Math.round(t / 2000) * 2000) < 40), 'такты в реальном времени: ' + downs.map(Math.round));
    assert(last.level === 0 && last.bass === 0, 'тишина — нули');
  }

  // живые режимы
  const re = R.createReactive({ mode: 'pulse', floor: 0, max: 100, smooth: 0.5, thresh: 0 });
  re.setZones(['a', 'b', 'c']);
  let o = re.update({ t: 0, level: 0.5, bass: 1, bands: [1, 0, 0] });
  assert(o.a.bri === 255 && o.b.bri === 255, 'бас → яркость');
  o = re.update({ t: 200, level: 0, bass: 0, bands: [0, 0, 0] });
  assert(o.a.bri < 10, 'спад за 200 мс при сглаживании 0,5: ' + o.a.bri);
  re.set({ floor: 50, max: 100 });
  o = re.update({ t: 220, level: 0, bass: 0 });
  assert.strictEqual(o.a.bri, 128, 'пол 50 % = 128 (не 127)');
  re.set({ mode: 'spectrum', floor: 0, smooth: 0 });
  o = re.update({ t: 240, bands: [1, 0, 0.6], level: 1 });
  assert(o.a.bri === 255 && o.b.bri === 0 && o.c.bri > 100 && o.c.bri < 200, 'частоты → зоны');
  assert(o.a.rgb.join() === R.rgbOf(R.DEFAULTS.c1).join() && o.c.rgb.join() === R.rgbOf(R.DEFAULTS.c2).join(), 'цвета зон — от цвета 1 к цвету 2');
  re.set({ mode: 'chase', smooth: 0.2 });
  o = re.update({ t: 300, beat: true }); assert(o.a.bri === 255 && o.b.bri === 0);
  o = re.update({ t: 500, beat: true }); assert(o.b.bri === 255 && o.a.bri < 20, 'бег по зонам');
  re.set({ mode: 'flash' });
  o = re.update({ t: 600, beat: true, downbeat: true }); assert(o.a.bri === 255 && o.c.bri === 255 && o.a.rgb.join() === R.rgbOf(R.DEFAULTS.c1).join());
  re.set({ mode: 'vu', smooth: 0 });
  o = re.update({ t: 700, level: 0.5 }); assert(o.a.bri === 255 && o.c.bri === 0, 'VU');
  re.set({ mode: 'color', smooth: 0, thresh: 0 });
  o = re.update({ t: 800, level: 1, bass: 1, lowmid: 0, mid: 0, high: 0 }); assert(o.a.rgb.join() === R.rgbOf(R.DEFAULTS.c1).join(), 'бас — цвет 1');

  // «Аудио → сценарий»
  const an = A.analyze(synth(12, 120), sr, { nBands: 2 });
  let s = Scene.create({ leds: 60 });
  s.zones = [{ id: 'l', name: 'Л', dev: 'A', start: 0, stop: 30 }, { id: 'r', name: 'П', dev: 'A', start: 30, stop: 60 }];
  s = Scene.validate(s).scenario;
  let g = R.fromAnalysis(an, s, { mode: 'flash', name: 'проба.mp3' });
  assert(g.scenario.len === 12000 && g.scenario.audio.bpm > 118 && g.scenario.audio.name === 'проба.mp3', 'длина и звук сценария');
  assert(g.scenario.tracks.l.length >= 2 * an.beats.length - 2, 'вспышки на долях');
  assert(g.scenario.marks.length >= 1, 'метки частей');
  g = R.fromAnalysis(an, s, { mode: 'chase' });
  assert(g.scenario.tracks.l.length > 4 && g.scenario.tracks.r.length > 4, 'бег: обе зоны');
  g = R.fromAnalysis(an, s, { mode: 'spectrum', maxKeys: 120 });
  assert(g.keys <= 120 && g.keys > 10, 'полосы: точек не больше заданного (' + g.keys + ')');
  g = R.fromAnalysis(an, s, { mode: 'sections' });
  assert(g.scenario.master.length >= 1, 'части: общая яркость');
  assert(Scene.validate(JSON.parse(JSON.stringify(g.scenario))).ok, 'сценарий из звука проходит проверку');

  // MIDI: сборка → разбор → сценарий
  const notes = [{ t: 0, dur: 250, note: 36, vel: 120 }, { t: 500, dur: 250, note: 60, vel: 64 }, { t: 1000, dur: 500, note: 84, vel: 100, ch: 1 }];
  const mid = M.parse(M.build(notes, { bpm: 90 }));
  assert.strictEqual(mid.notes.length, 3);
  assert(mid.notes.every((x, i) => Math.abs(x.t - notes[i].t) < 2 && Math.abs(x.dur - notes[i].dur) < 2), 'время нот по темпу: ' + JSON.stringify(mid.notes));
  assert(Math.abs(mid.bpm - 90) < 0.1 && mid.notes[2].ch === 1);
  assert.throws(() => M.parse(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), /не MIDI/);
  let gm = R.fromMidi(mid, s, { map: 'pitch' });
  assert(gm.scenario.tracks.l.some((k) => k.t === 0 && k.look.bri > 200) && gm.scenario.tracks.r.some((k) => k.t === 1000), 'ноты → зоны по высоте');
  gm = R.fromMidi(mid, s, { map: 'channel', color: 'fixed', c1: '#00FF00' });
  assert(gm.scenario.tracks.r.length === 2 && gm.scenario.tracks.r[0].look.c[0] === '#00FF00', 'ноты → зоны по каналу');

  // проигрыватель: живые команды пачкой на контроллер и не чаще заданного
  let now = 0; const calls = [];
  const sink = { prepare() {}, looks() {}, master() {}, blackout() {}, liveMany(dev, list) { calls.push([now, dev, list.length]); } };
  const pp = Player.createPlayer({ auto: false, now: () => now, sink, liveMinMs: 30 });
  pp.load(s); pp.play();
  let v = 0;
  pp.setLiveSource(() => ({ l: { bri: v, rgb: [255, 0, 0] }, r: { bri: 255 - v } }));
  for (now = 0; now <= 200; now += 10) { v = now; pp.tick(); }
  assert(calls.length >= 5 && calls.length <= 8 && calls.every((c) => c[2] === 2), 'пачки по 2 зоны, ~раз в 30 мс: ' + calls.length);

  // канал живых команд: WebSocket, склейка, запасной HTTP
  const f = createMockFetch({ hosts: ['10.0.0.5', '10.0.0.6'], delay: 2, noWs: ['10.0.0.6'] });
  const c = W.createClient('10.0.0.5', { fetch: f, liveGap: 20 });
  await c.getInfo(); await c.getState();
  for (let i = 1; i <= 30; i++) { c.live({ tt: 0, seg: [{ id: 0, on: true, bri: i, col: [[i, 0, 0]] }] }); await sleep(2); }
  await until(() => f.devices['10.0.0.5'].state.seg[0].bri === 30, 2000);
  const wsN = f.log.filter((x) => x.method === 'WS' && x.host === '10.0.0.5').length;
  assert(wsN >= 2 && wsN < 30, 'по WebSocket, склеено: ' + wsN);
  assert.strictEqual(c.liveInfo().channel, 'ws');
  await sleep(40);
  assert(c.liveInfo().rtt != null, 'задержка измерена (pong)');
  const c2 = W.createClient('10.0.0.6', { fetch: f, liveGap: 20 });
  c2.live({ tt: 0, seg: [{ id: 0, bri: 77 }] });
  await until(() => f.devices['10.0.0.6'].state.seg[0].bri === 77, 2000);
  assert(f.log.some((x) => x.host === '10.0.0.6' && x.path === '/json/state' && x.body && !x.body.v), 'без WebSocket — HTTP без «v»');
  assert.strictEqual(c2.liveInfo().channel, 'http');
  c.liveClose(); c2.liveClose();
  console.log('audio: OK');
})().catch((e) => { console.error(e); process.exit(1); });
