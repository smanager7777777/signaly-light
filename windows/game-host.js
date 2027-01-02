/*
 * game-host.js — игровой режим в программе: мозг (game.js) живёт здесь один на все окна; пульт играет сценарии, «Музыка» рисует показатели, «Игра» показывает и командует.
 * Вокруг него — другие ноутбуки (peers.js), центр игры (door.js) и пульт мастера на телефоне (game-phone.js). Настройки — game.json в данных программы.
 * Ассистент на игре (desk.js) — здесь же: o.desk = {ready(), think({text, from, hist}) → Promise {kind, say, model}, speak({id, text}) → Promise, hush(), alarm(фраза)}; работает и без игрового режима.
 * create({read() → сохранённое | null, write(данные), id, name(), show(состояние) — окнам, wake(да / нет) — открыть невидимые окна, nets(), times, peers, door}) → {cmd(имя, значение), view, meet({ip, port}) — найден телефон, stop, brain, door, phone}
 */
'use strict';
let Game; try { Game = require('./game.js'); } catch (e) { Game = require('../game.js'); }
const Door = require('./door.js'); let Desk, Know; try { Desk = require('./desk.js'); Know = require('./desk-know.js'); } catch (e) { Desk = require('../desk.js'); Know = require('../desk-know.js'); }
function create(o) {
  const was = o.read() || {}, name = () => o.name(); let sig = '', saved = '', putT = null, tellT = null, quit = false;
  const view = () => Object.assign(brain.view(true), { peersWhy: brain.on && !peers.on ? peers.why : '', doorIp: was.doorIp || '', pc: name(), desk: desk.view() });
  function put(now) { clearTimeout(putT); const f = () => { const t = JSON.stringify({ v: 1, cfg: brain.cfg, state: brain.saved(), desk: desk.saved(), doorIp: was.doorIp || '' }); if (t !== saved) { saved = t; o.write(JSON.parse(t)); } }; if (now) f(); else putT = setTimeout(f, 400); }
  function changed() { if (!brain || tellT) return; tellT = setTimeout(() => { tellT = null; if (quit) return; const v = view(), s = JSON.stringify(v); if (s === sig) return; sig = s; o.show(v); phone.tell(); door.tell(); put(); }, 0); }
  const peers = require('./peers.js').create(Object.assign({ hear: (m) => (m && /^desk/.test(m.t) ? desk.hear(m) : brain.hear(m)) }, o.peers));
  const brain = Game.createBrain({ id: o.id, name: name(), cfg: was.cfg, saved: was.state, changed, send: (m) => peers.send(m) });
  // что происходит в игре, центр говорит сам — только то, что можно знать всем (desk-know.js). Вопрос о ней: факты — отсюда, словами — модель; ошиблась или её нет — готовый ответ
  const know = Know.create({}), ask0 = (o.desk && o.desk.think) || (() => Promise.reject(new Error('нет моделей')));
  async function think(q) {
    const k = know.ask(q), x = { id: q.id, text: q.text, from: q.from, far: q.far, hist: desk.hist(q), said: know.said(q.text), game: k }; if (k && !k.model) return { kind: 'say', say: k.plain }; let r = null; try { r = await ask0(x); } catch (e) { if (!k) throw e; }
    if (k) { const s = r && r.kind === 'say' ? k.finish(r.say) : ''; return s ? Object.assign({}, r, { say: s }) : { kind: 'say', say: k.plain }; } return r && r.kind === 'say' ? Object.assign({}, r, { say: know.guard(r.say) }) : r;
  }
  // игрок спросил с телефона о своём задании: ответ — у него, сюда — только знак. Лента — как при речи, без звука; аварийный свет, мастер и тот, кто сейчас говорит, — главнее
  function own(m) { if (m.how === 'say') { if (desk.lead()) desk.phrase(m.text); return; } const v = brain.view(); if (m.how !== 'light' || !desk.quiet() || v.alarm || v.who === 'master' || (brain.on && !v.mine)) return; if (o.desk && o.desk.glow) o.desk.glow(Math.min(30, Math.max(1, +m.sec || 7))); }
  const desk = Desk.createDesk(Object.assign({ id: o.id, name, saved: was.desk, changed, send: (m) => peers.send(m), event: (m) => { if (door && (m.t === 'say' || m.again || desk.lead())) door.send(m); }, ready: () => false, think: () => Promise.reject(new Error('нет моделей')), speak: () => Promise.resolve() }, o.desk, { think, first: (t) => know.first(t) }));
  const brief = () => { const v = brain.view(); return { mine: v.mine, owner: v.owner, who: v.alarm ? 'alarm' : v.who, key: v.key, alarm: v.alarm, bri: v.bri, unknown: v.unknown, desk: { on: desk.on, able: desk.able } }; }; // desk — центру: есть ли кому отвечать игрокам
  const door = Door.create(Object.assign({ id: o.id, name, conf: () => brain.cfg.door, nets: o.nets || (() => []), known: () => was.doorIp || '', met: (ip) => { if (was.doorIp !== ip) { was.doorIp = ip; put(); } }, data: (m) => { if (m && m.t === 'ask') { const r = desk.ask({ id: m.id, from: m.from, text: m.text, far: true }); if (r.bad && door) door.send({ t: 'ask', id: String(m.id || '').slice(0, 60), st: 'drop', why: r.bad }); return false; } if (m && m.t === 'reply') { desk.reply(m.id, m.text); return false; } if (m && m.t === 'hush') { desk.cut(); return false; } if (m && m.t === 'busy') { desk.busy(m.ms); return false; } if (m && m.t === 'know') { know.put(m); return false; } if (m && m.t === 'own') { own(m); return false; } if (m && m.t === 'drop') { desk.drop(String(m.id || '')); return false; } return brain.data(m); }, now: brief, state: (v, t) => { brain.center(v, t); know[v ? 'back' : 'lost'](); if (v) desk.report().forEach((m) => door.send(m)); } }, o.door));
  const phone = require('./game-phone.js').create({ id: o.id, view: () => Object.assign(brain.view(), { desk: desk.view() }), run: (c, a) => { if (!/^(on|take|scene|hold|back|bri|show|alarm|ask|reply|drop|hush|desk|deskClear)$/.test(c)) return 'Так с телефона нельзя'; const r = cmd(c, a); return (r && r.bad) || ''; } });
  const timer = setInterval(() => { brain.tick(); desk.tick(); }, 150); let up = false; const net = () => brain.on || desk.on; // соседи и центр нужны и ассистенту без игрового света
  async function look() { if (net() === up) { if (up) o.wake(true); return; } up = net(); if (up) { o.wake(true); await peers.start(); door.start(); } else { door.stop(); peers.stop(); o.wake(false); } changed(); }
  function cmd(c, a) {
    if (c === 'pack') { const r = Game.merge(brain.cfg, a && a.cfg, a && a.full); brain.cmd('cfg', r.cfg); return r.text; }
    if (c === 'get') return view(); if (c === 'newKey') return Door.newKey(); const d = JSON.stringify(brain.cfg.door); if (c === 'on' && a) o.wake(true); // окна готовятся, пока слушаем соседей
    if (c === 'ask') return desk.ask(a); if (c === 'reply') return desk.reply(a && a.id, a && a.text); if (c === 'drop') { desk.drop(a); return true; } if (c === 'hush') { desk.cut(); return true; } if (c === 'deskClear') { desk.clear(); return true; }
    if (c === 'desk') { desk.set(a); look(); return true; }
    brain.cmd(c, a); if (c === 'on' || c === 'take') look(); if (c === 'cfg' && JSON.stringify(brain.cfg.door) !== d && up) door.look(); return true;
  }
  if (desk.on) setTimeout(() => { if (!quit) look(); }, 0);
  if (was.state && was.state.on) setTimeout(() => { if (!quit) cmd('on', true); }, 0);
  return { cmd, view, brain, desk, know, door, phone, peers, meet: (p) => phone.meet(p), stop() { quit = true; put(true); clearInterval(timer); brain.bye(); door.stop(); phone.stop(); peers.stop(); } };
}
module.exports = { create };
