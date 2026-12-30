/* Речь светом в настоящей программе: лента (tests/fake-wled.js, UDP) против звука, который играет сама программа, — совпадает ли по времени и всё ли вернулось. Общая мера для say-app (Windows) и эмулятора Android.
 * check({page — экран «Музыка» или его рамка (evaluate), wled, text, sound: true — свой звук вместо голоса, limit}) → {lag — на сколько лента позже звука, мс, corr, …}; ошибки — bad: [] */
'use strict';
const Wave = require('../wave.js'), nap = (ms) => new Promise((r) => setTimeout(r, ms));
async function check(o) {
  const w = o.wled, ip = w.dev.info.ip, bad = [], T0 = []; for (let k = 0; k < 5; k++) { const a = Date.now(), t = await o.page.evaluate(() => Date.now()), b = Date.now(); T0.push([b - a, t - (a + b) / 2]); } const off = T0.sort((x, y) => x[0] - y[0])[0][1]; // часы телефона и этой машины
  await o.page.evaluate(() => { const M = __music; if (M.amb) M.stopAmb(); if (M.show.wanted) M.light(false); if (!M.aud().paused) M.aud().pause(); M.speak.stop(); M.lamp.put(Object.assign(JSON.parse(JSON.stringify(VoiceLight.DEF)), { col: 'own', own: '#00FF00', soft: 40, dim: 100, out: 400 })); }); await nap(2600);
  await w.mock('http://' + ip + '/json/state', { method: 'POST', body: JSON.stringify({ on: true, bri: 128, lor: 0, seg: [{ id: 0, start: 0, stop: w.dev.info.leds.count, on: true, bri: 255, fx: 0, frz: false, col: [[0, 0, 255]] }] }) }); await nap(600);
  const rec = [], f0 = w.dev.rt.frames, tm = setInterval(() => { const v = w.mock.view(ip); rec.push([Date.now() + off, v.filter((h) => parseInt(h.slice(2, 4), 16) > 30).length / v.length]); }, 8);
  const r = await o.page.evaluate(async ({ text, sound }) => {
    const out = { pos: [] }, play = Host.say.play, make = Host.say.make; if (sound) { const sr = 24000, pcm = new Int16Array(sr * 3); [[0.3, 0.3], [0.9, 0.16], [1.15, 0.16], [1.7, 0.4], [2.4, 0.2]].forEach(([t, l]) => { for (let i = 0; i < l * sr; i++) pcm[Math.round(t * sr) + i] = 16000 * Math.sin(i / 12) * Math.min(1, i / 300, (l * sr - i) / 300); }); Host.say.make = async () => ({ pcm, sr, sec: 3 }); }
    Host.say.play = (a, x) => { if (!x.live) return play(a, x); out.env = Wave.pack(Wave.envelope(a.pcm, a.sr)); return play(a, Object.assign({}, x, { live: (p, d) => { out.dev = d; const k = setInterval(() => { out.pos.push([Date.now(), Math.round(p())]); if (out.pos.length > 160) clearInterval(k); }, 40); setTimeout(() => clearInterval(k), a.pcm.length / a.sr * 1000 + 300); x.live(p, d); } })); };
    try { const a = await __music.speak.say(text); if (a && a.done) await a.done; out.sec = a && a.sec; out.err = __music.speak.state.err; } finally { Host.say.play = play; Host.say.make = make; } out.why = __music.over.why(); return out;
  }, { text: o.text || 'Проверка света.', sound: !!o.sound });
  await nap(2900); clearInterval(tm); if (!r.env || !r.pos.length) return { bad: ['голос не прозвучал: ' + (r.err || r.why)] };
  // громкость, как она звучала, против длины полосы на ленте
  const e = Wave.unpack(r.env), at = (t) => { let i = r.pos.findIndex((p) => p[0] >= t); if (i < 0) i = r.pos.length - 1; return r.pos[i][1] + (t - r.pos[i][0]); }, corr = (lag) => { const X = [], Y = []; rec.forEach(([t, v]) => { const p = at(t - lag); if (p < 0 || p > e.ms) return; X.push(e.lv[Math.min(e.lv.length - 1, Math.round(p / 10))]); Y.push(v); }); const m = (l) => l.reduce((a, b) => a + b, 0) / l.length, mx = m(X), my = m(Y); let a = 0, b = 0, c = 0; X.forEach((x, i) => { a += (x - mx) * (Y[i] - my); b += (x - mx) ** 2; c += (Y[i] - my) ** 2; }); return a / Math.sqrt(b * c + 1e-9); };
  let best = -400, bc = -1; for (let l = -400; l <= 600; l += 10) { const c = corr(l); if (c > bc) { bc = c; best = l; } }
  const frames = w.dev.rt.frames - f0, end = r.pos[r.pos.length - 1], last = w.mock.view(ip)[0], res = { lag: best, corr: +bc.toFixed(2), dev: r.dev, frames, sec: +(e.ms / 1000).toFixed(1), last: end[1], bad };
  if (frames < 20) bad.push('потока на ленту нет: ' + r.why); if (bc < 0.6) bad.push('лента не похожа на голос'); if (Math.abs(best) > (o.limit || 120)) bad.push('свет и голос врозь: ' + best + ' мс'); if (last !== '0000FF' || w.mock.live(ip).on) bad.push('свет не вернулся: ' + last); if (w.dev.state.on !== true || w.dev.state.bri !== 128) bad.push('состояние контроллера поменялось');
  await o.page.evaluate(() => { __music.lamp.put(VoiceLight.DEF); }); return res;
}
module.exports = { check };
