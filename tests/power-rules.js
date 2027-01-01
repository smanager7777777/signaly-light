// Питание (windows/power.js) без Electron: экран, срок модели беседы, переходы сеть ↔ батарея; модель закрывается по новому сроку (windows/llm.js берёт idle). node tests/power-rules.js
'use strict';
const assert = require('assert'), Power = require('../windows/power.js'), log = [], live = new Map(); let bat = false, hid = false, n = 0; const told = [];
const p = Power.create({ battery: () => bat, hidden: () => hid, start: (k) => { live.set(++n, k); log.push('+' + k); return n; }, stop: (id) => { assert(live.has(id), 'снят чужой запрет'); log.push('-' + live.get(id)); live.delete(id); }, changed: (b) => told.push(b) }), now = () => [...live.values()].join();
assert.strictEqual(p.look(), ''); assert.strictEqual(now(), '');
p.light(true); assert.strictEqual(now(), Power.SCREEN, 'окна на экране — экран горит');
hid = true; p.look(); assert.strictEqual(now(), Power.WORK, 'окна спрятаны, сеть — экран может гаснуть, компьютер не спит'); assert.deepStrictEqual(log.slice(-2), ['+' + Power.WORK, '-' + Power.SCREEN], 'сначала новый запрет, потом снять прежний');
bat = true; p.look(); assert.strictEqual(now(), Power.SCREEN, 'от батареи — экран горит: иначе усыпит и свет'); assert.deepStrictEqual(told, [true]);
p.look(); p.look(); assert.deepStrictEqual(told, [true], 'одно и то же не повторять'); assert.strictEqual(live.size, 1);
bat = false; p.look(); assert.strictEqual(now(), Power.WORK); p.light(true, true); assert.strictEqual(now(), Power.SCREEN, '«Не гасить экран» включено рукой — важнее'); p.light(true, false);
p.light(false); assert.strictEqual(now(), '', 'света нет — ничего не держать'); assert.strictEqual(live.size, 0);
assert.strictEqual(p.idle(), 600000); bat = true; assert.strictEqual(p.idle(), 180000); assert.strictEqual(Power.create({ battery() { throw new Error('нет'); }, hidden: () => false }).battery(), false, 'нечем узнать — считать, что от сети');
console.log('power-rules: OK');
