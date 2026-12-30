// Полоса ленты в шторке телефона (ledbar.js): картинка из состояния контроллера, читаемость часов, «живой вид» и команды. node tests/ledbar.js
'use strict';
const assert = require('assert');
const LedBar = require('../ledbar.js'), Wled = require('../wled.js'), { createMockFetch } = require('../wled-mock.js');
const names = []; names[0] = 'Solid'; names[1] = 'Blink'; names[9] = 'Rainbow'; names[74] = 'Colortwinkles';
const seg = (o) => Object.assign({ id: 0, start: 0, stop: 10, on: true, bri: 255, fx: 0, sx: 128, ix: 128, pal: 0, col: [[255, 0, 0], [0, 0, 255], [0, 0, 0]], frz: false }, o);
const pic = (state, o) => LedBar.picture(Object.assign({ state, n: 10, t: 0, names }, o)), at = (p, i) => [...p.rgb.slice(i * 3, i * 3 + 3)];
const eye = (v, b) => Math.round(v * Math.pow(b / 255, 1 / 2.2)), near = (a, b, e) => a.every((v, i) => Math.abs(v - b[i]) <= (e || 1));

(async () => {
  // цвет, погашено, яркость, выключенный участок, участок поверх участка
  let p = pic({ on: true, bri: 255, seg: [seg()] }); assert.deepStrictEqual([at(p, 0), at(p, 9), p.moves, p.unsure], [[255, 0, 0], [255, 0, 0], false, false]);
  p = pic({ on: false, bri: 255, seg: [seg()] }); assert(p.rgb.every((v) => !v));
  p = pic({ on: true, bri: 64, seg: [seg({ bri: 128 })] }); assert(near(at(p, 3), [eye(255, 64 * 128 / 255), 0, 0], 2), String(at(p, 3)));
  p = pic({ on: true, bri: 255, seg: [seg(), seg({ id: 1, start: 4, stop: 6, col: [[0, 255, 0]] }), seg({ id: 2, start: 8, stop: 10, on: false })] }); assert.deepStrictEqual([at(p, 3), at(p, 4), at(p, 6), at(p, 9)], [[255, 0, 0], [0, 255, 0], [255, 0, 0], [0, 0, 0]]);
  // отдельные светодиоды: свои — видны, чужие — «спросить контроллер»; задом наперёд и зеркально
  const leds = Array.from({ length: 10 }, (_, i) => [i * 10, 0, 0]); p = pic({ on: true, bri: 255, seg: [seg({ frz: true })] }, { pixels: () => leds }); assert.deepStrictEqual([at(p, 0), at(p, 9), p.unsure], [[0, 0, 0], [90, 0, 0], false]);
  assert.strictEqual(pic({ on: true, bri: 255, seg: [seg({ frz: true })] }, { pixels: () => null }).unsure, true);
  const f = (x) => pic({ on: true, bri: 255, seg: [seg(Object.assign({ fx: 9 }, x))] }), a = f({}), r = f({ rev: true }), m = f({ mi: true }); assert(a.moves && !a.unsure); assert.deepStrictEqual(at(a, 2), at(r, 7)); assert.deepStrictEqual(at(m, 1), at(m, 8)); assert.notDeepStrictEqual(at(a, 1), at(a, 8));
  // эффект без формулы и чужая палитра — точно знает только контроллер
  assert(pic({ on: true, bri: 255, seg: [seg({ fx: 74 })] }).unsure && f({ pal: 6 }).unsure && !f({ fx: 1 }).unsure);

  // под часами и значками белое читается (от 4,5) на любой ленте; нижний край — в полную силу, у любой высоты шторки
  for (const H of [24, 28, 32, 36, 40, 48, 54]) {
    const S = Math.round(Math.max(H, H / 2 + 15)), cap = LedBar.caps(H, S); for (let y = Math.floor(H / 2 - 8); y < H / 2 + 8; y++) for (const c of [[255, 255, 255], [255, 255, 0], [0, 255, 0], [255, 0, 0], [0, 0, 255], [255, 160, 80]]) { const k = LedBar.under(cap[y], LedBar.lum(...c)), L = LedBar.lum(...c.map((v) => Math.floor(v * k))); assert(1.05 / (L + 0.05) >= 4.5, H + ' ' + c + ' ' + L); }
    assert(cap[S - 1] > 0.98 && cap[S - 2] > 0.6, 'край ' + H + ': ' + cap.slice(-4));
  }
  assert(LedBar.caps(0, 8).every((v) => v === 1)); // часов нет (два окна на экране) — вся полоса яркая

  // живой вид: один кадр по просьбе; занят командами — не просит; контроллер не умеет — null, дальше всё работает
  const net = createMockFetch({ hosts: ['10.0.0.5', '10.0.0.6'], leds: { '10.0.0.5': 30, '10.0.0.6': 30 }, delay: 2, noWs: ['10.0.0.6'] }), c = Wled.createClient('10.0.0.5', { fetch: net }); await c.getInfo(); await c.getState();
  await c.setSegFx({ fx: 74 }); assert.strictEqual(await c.peek(), undefined, 'сразу после команды кадр не просят'); await new Promise((q) => setTimeout(q, 450));
  let k = await c.peek(); assert(k && k.n === 30 && k.px[0] === 74 && k.px[1] === 255 - 74, JSON.stringify(k && [...k.px.slice(0, 6)]));
  const n0 = net.looks; await new Promise((q) => setTimeout(q, 200)); assert(net.looks - n0 <= 1, 'после одного кадра контроллер молчит: ' + (net.looks - n0)); const lv = net.log.filter((x) => x.method === 'LV').map((x) => x.body.lv); assert.deepStrictEqual(lv, [true, false]);
  const d = Wled.createClient('10.0.0.6', { fetch: net }); await d.getInfo(); await d.getState(); assert.strictEqual(await d.peek(300), null); await d.setColor([1, 2, 3]); assert.deepStrictEqual(d.state.seg[0].col[0], [1, 2, 3]);
  // команда не ждёт кадра: он попрошен — команда уходит сразу
  const w = []; for (let i = 0; i < 12; i++) { const ask = i % 2 ? c.peek() : null, t = performance.now(); await c.setBri(100 + i); w.push([i % 2, performance.now() - t]); await ask; await new Promise((q) => setTimeout(q, 460)); } const avg = (z) => { const l = w.filter((x) => x[0] === z).map((x) => x[1]); return l.reduce((x, y) => x + y, 0) / l.length; }; assert(avg(1) - avg(0) < 8, 'команда ждёт кадра: ' + avg(0).toFixed(1) + ' → ' + avg(1).toFixed(1) + ' мс');
  // живая команда видна в состоянии сразу, хотя WLED на неё не отвечает
  c.live({ seg: [{ id: 0, bri: 7, col: [[9, 9, 9]] }] }); assert.deepStrictEqual([c.shown.seg[0].bri, c.shown.seg[0].col[0]], [7, [9, 9, 9]]); assert.notStrictEqual(c.state.seg[0].bri, 7); await new Promise((q) => setTimeout(q, 60)); await c.getState(); assert.strictEqual(c.shown, c.state); c.liveClose();
  console.log('ledbar: OK'); process.exit(0);
})().catch((e) => { console.error('ledbar: FAIL —', e.message); process.exit(1); });
