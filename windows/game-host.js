/*
 * game-host.js — игровой режим в программе: мозг (game.js) живёт здесь один на все окна; пульт играет сценарии, «Музыка» рисует показатели, «Игра» показывает и командует.
 * Вокруг него — другие ноутбуки (peers.js), центр игры (door.js) и пульт мастера на телефоне (game-phone.js). Настройки — game.json в данных программы.
 * create({read() → сохранённое | null, write(данные), id, name(), show(состояние) — окнам, wake(да / нет) — открыть невидимые окна, nets(), times, peers, door}) → {cmd(имя, значение), view, meet({ip, port}) — найден телефон, stop, brain, door, phone}
 */
'use strict';
let Game; try { Game = require('./game.js'); } catch (e) { Game = require('../game.js'); }
const Door = require('./door.js');
function create(o) {
  const was = o.read() || {}, name = () => o.name(); let sig = '', saved = '', putT = null, tellT = null, quit = false;
  const view = () => Object.assign(brain.view(true), { peersWhy: brain.on && !peers.on ? peers.why : '', doorIp: was.doorIp || '', pc: name() });
  function put(now) { clearTimeout(putT); const f = () => { const t = JSON.stringify({ v: 1, cfg: brain.cfg, state: brain.saved(), doorIp: was.doorIp || '' }); if (t !== saved) { saved = t; o.write(JSON.parse(t)); } }; if (now) f(); else putT = setTimeout(f, 400); }
  function changed() { if (!brain || tellT) return; tellT = setTimeout(() => { tellT = null; if (quit) return; const v = view(), s = JSON.stringify(v); if (s === sig) return; sig = s; o.show(v); phone.tell(); door.tell(); put(); }, 0); }
  const peers = require('./peers.js').create(Object.assign({ hear: (m) => brain.hear(m) }, o.peers));
  const brain = Game.createBrain({ id: o.id, name: name(), cfg: was.cfg, saved: was.state, changed, send: (m) => peers.send(m) });
  const brief = () => { const v = brain.view(); return { mine: v.mine, owner: v.owner, who: v.alarm ? 'alarm' : v.who, key: v.key, alarm: v.alarm, bri: v.bri, unknown: v.unknown }; };
  const door = Door.create(Object.assign({ id: o.id, name, conf: () => brain.cfg.door, nets: o.nets || (() => []), known: () => was.doorIp || '', met: (ip) => { if (was.doorIp !== ip) { was.doorIp = ip; put(); } }, data: (m) => brain.data(m), now: brief, state: (v, t) => brain.center(v, t) }, o.door));
  const phone = require('./game-phone.js').create({ id: o.id, view: () => brain.view(), run: (c, a) => { if (!/^(on|take|scene|hold|back|bri|show|alarm)$/.test(c)) return 'Так с телефона нельзя'; cmd(c, a); return ''; } });
  const timer = setInterval(() => brain.tick(), 150); let up = false;
  async function look() { if (brain.on === up) return; up = brain.on; if (up) { o.wake(true); await peers.start(); door.start(); } else { door.stop(); peers.stop(); o.wake(false); } changed(); }
  function cmd(c, a) {
    if (c === 'pack') { const r = Game.merge(brain.cfg, a && a.cfg, a && a.full); brain.cmd('cfg', r.cfg); return r.text; }
    if (c === 'get') return view(); if (c === 'newKey') return Door.newKey(); const d = JSON.stringify(brain.cfg.door); if (c === 'on' && a) o.wake(true); // окна готовятся, пока слушаем соседей
    brain.cmd(c, a); if (c === 'on' || c === 'take') look(); if (c === 'cfg' && JSON.stringify(brain.cfg.door) !== d && up) door.look(); return true;
  }
  if (was.state && was.state.on) setTimeout(() => { if (!quit) cmd('on', true); }, 0);
  return { cmd, view, brain, door, phone, peers, meet: (p) => phone.meet(p), stop() { quit = true; put(true); clearInterval(timer); brain.bye(); door.stop(); phone.stop(); peers.stop(); } };
}
module.exports = { create };
