/*
 * door.js — дверь для центра игры: центр сообщает, что происходит, «Свет» сам решает, чем светить. Описание обмена — DOOR.md.
 * Подключается «Свет»: он звонит центру по домашней сети (ws://центр:порт/light), поэтому Windows ничего не спрашивает про брандмауэр; наружу, в интернет, адреса не принимаются.
 * Ключ по сети не ходит: стороны доказывают, что он у них один, подписью случайного числа (HMAC-SHA256). Центр доказывает первым.
 * create({conf() → {on, key, ip, port}, nets() → ['192.168.1', …], known() → прежний адрес, met(ip), id, name(), data(сообщение) → true — прислать всё заново, now() → что сейчас на ленте, state(есть связь, текст)}) → {start, stop, look — настройки поменялись, tell — на ленте что-то поменялось, send(сообщение) — ассистент (desk.js), on}
 */
'use strict';
const net = require('net'), crypto = require('crypto'), ws = require('./ws.js'), LAN = /^(127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/, V = 1;
const clean = (k) => String(k || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
const sign = (key, who, a, b) => crypto.createHmac('sha256', clean(key)).update(who + ':' + a + ':' + b).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const newKey = () => { const A = '23456789ABCDEFGHJKMNPQRSTUVWXYZ', b = crypto.randomBytes(12); return [...b].map((x) => A[x % A.length]).join('').replace(/(.{4})(?=.)/g, '$1-'); };

function create(o) {
  const T = Object.assign({ retry: 2000, scan: 15000, silence: 9000, ping: 3000, hello: 4000 }, o.times); let gen = 0, conn = null, timer = null, lastNow = '', bad = new Map(), stopped = true, scanAt = -1e15, tries = 0;
  const say = (v, t) => o.state(v, t), want = () => { const c = o.conf(); return !stopped && c.on && clean(c.key).length >= 8 ? c : null; };
  // порт открыт? не больше 48 адресов сразу — команды контроллеру не ждут (С-117)
  const open = (ip, port) => new Promise((res) => { const s = net.connect({ host: ip, port }), end = (v) => { s.destroy(); res(v ? ip : ''); }; s.setTimeout(900, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false)); });
  async function scan(port, g) { const ips = [], out = []; o.nets().slice(0, 3).forEach((n) => { for (let i = 1; i < 255; i++) ips.push(n + '.' + i); }); let k = 0; await Promise.all(Array.from({ length: 48 }, async () => { while (k < ips.length && g === gen) { const ip = await open(ips[k++], port); if (ip) out.push(ip); } })); return out; }
  // рукопожатие → связь или понятная ошибка
  async function meet(ip, c) {
    const s = await ws.connect({ host: ip, port: c.port, path: '/light', ms: 2500 }), n = crypto.randomBytes(12).toString('hex');
    return new Promise((res, rej) => {
      const tm = setTimeout(() => fail('центр молчит'), T.hello), fail = (t, k) => { clearTimeout(tm); s.onClose = null; s.close(); rej(Object.assign(new Error(t), { key: !!k })); }; let who = '';
      s.onClose = () => { clearTimeout(tm); rej(Object.assign(new Error(who ? 'ключ не подходит' : 'центр закрыл связь'), { key: !!who })); };
      s.onText = (t) => {
        let m; try { m = JSON.parse(t); } catch (e) { fail('центр отвечает непонятно'); return; }
        if (!who) { if (m.t !== 'hi' || typeof m.n !== 'string') { fail('это не центр игры'); return; } if (m.v > V) { fail('центр новее этой программы — обновите «Свет»'); return; } if (!same(m.sig, sign(c.key, 'center', n, m.n))) { fail('ключ не подходит', true); return; } who = String(m.name || 'центр').slice(0, 40); s.send(JSON.stringify({ t: 'in', sig: sign(c.key, 'light', m.n, n) })); return; }
        if (m.t === 'ok') { clearTimeout(tm); s.onClose = s.onText = null; res({ s, who }); }
      };
      s.send(JSON.stringify({ t: 'hi', v: V, id: o.id, name: o.name(), n }));
    });
  }
  function tell() { if (!conn) return; const t = JSON.stringify(Object.assign({ t: 'now' }, o.now())); if (t === lastNow) return; lastNow = t; conn.send(t); }
  function talk(s, who, ip, g) {
    conn = s; lastNow = ''; tries = 0; o.met(ip); say(true, 'На связи: ' + who); tell();
    const p = setInterval(() => { if (Date.now() - s.seen > T.silence) s.close(); else s.ping(); }, T.ping);
    s.onText = (t) => { let m; try { m = JSON.parse(t); } catch (e) { return; } if (o.data(m)) s.send('{"t":"again"}'); };
    return new Promise((res) => { s.onClose = () => { clearInterval(p); if (conn === s) conn = null; if (g === gen) say(false, 'Связь с центром пропала — свет остаётся, подключаюсь снова'); res(); }; });
  }
  async function loop(g) {
    while (g === gen) {
      const c = want(); if (!c) { const q = o.conf(); say(false, q.on ? 'Впишите ключ — он один у центра и у всех ноутбуков' : ''); return; } let err = '';
      const first = [c.ip, o.known()].filter((ip, i, l) => ip && LAN.test(ip) && l.indexOf(ip) === i), go = async (l) => { for (const ip of l) { if (g !== gen) return true; if ((bad.get(ip) || 0) > Date.now()) continue; try { const r = await meet(ip, c); if (g !== gen) { r.s.close(); return true; } await talk(r.s, r.who, ip, g); return true; } catch (e) { if (e.key) err = e.message; else if (!first.includes(ip)) bad.set(ip, Date.now() + 60000); else if (!err && !/ECONN|EHOST|ENET|не отвечает/.test(e.message)) err = e.message; } } return false; };
      const was = await go(first); /* да — поговорили, и связь пропала: об этом уже сказано */ if (!was && g === gen && !c.ip && Date.now() - scanAt > (tries < 5 ? T.scan : 60000)) { tries++; scanAt = Date.now(); if (!conn && !err) say(false, 'Ищу центр игры в домашней сети…'); await go(await scan(c.port, g)); }
      if (g !== gen) return; if (was) { /* сразу ещё раз */ } else if (!conn && err) say(false, 'Центр: ' + err); else if (!conn) say(false, c.ip ? 'Центр ' + c.ip + ' не отвечает — жду' : 'Центр игры не найден — ищу дальше'); await new Promise((r) => { timer = setTimeout(r, T.retry); });
    }
  }
  const again = () => { gen++; clearTimeout(timer); if (conn) { const c = conn; conn = null; c.close(); } bad = new Map(); scanAt = -1e15; tries = 0; if (!stopped) loop(gen); };
  return { start() { stopped = false; again(); }, stop() { stopped = true; again(); say(false, ''); }, look: again, tell, send(m) { if (!conn) return false; conn.send(JSON.stringify(m)); return true; }, get on() { return !!conn; } };
}
module.exports = { create, sign, clean, newKey, same, V };
