/*
 * peers.js — ноутбуки с программой «Свет» в одной домашней сети видят друг друга: короткие сообщения по UDP всем в своей сети (порт PORT). Что они значат — game.js, «соседи».
 * Включается только вместе с игровым режимом: при первом включении Windows один раз спросит разрешение на связь. Запретили — каждый ноутбук считает, что он один (лента при этом защищена: чужой поток виден по самому контроллеру, overlay.js).
 * create({hear(сообщение), port, to() → [адреса]}) → {start() → Promise, stop, send(сообщение), on, why}
 */
'use strict';
const dgram = require('dgram'), os = require('os'), PORT = 47813, MAX = 8000, LAN = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
// адрес «всем» каждой домашней сети этого компьютера
function casts(ifs) { const out = []; Object.values(ifs || os.networkInterfaces()).forEach((l) => (l || []).forEach((x) => { if ((x.family !== 'IPv4' && x.family !== 4) || x.internal || !LAN.test(x.address)) return; const a = x.address.split('.').map(Number), m = String(x.netmask || '255.255.255.0').split('.').map(Number); out.push(a.map((v, i) => (v & m[i]) | (~m[i] & 255)).join('.')); })); return [...new Set(out)]; }
function create(o) {
  let s = null, why = ''; const port = o.port || PORT, near = new Map();
  return {
    get on() { return !!s; }, get why() { return why; },
    start() {
      if (s) return Promise.resolve(true);
      return new Promise((res) => {
        const q = dgram.createSocket({ type: 'udp4', reuseAddr: true }); s = q;
        q.on('error', (e) => { why = e.message; if (s === q) s = null; try { q.close(); } catch (e2) { /* уже закрыт */ } res(false); });
        q.on('message', (b, r) => { if (b.length > MAX || !LAN.test(r.address)) return; let m; try { m = JSON.parse(b.toString('utf8')); } catch (e) { return; } if (!m || m.app !== 'svet') return; m.ip = r.address; near.set(r.address, Date.now()); o.hear(m); });
        q.bind(port, () => { try { q.setBroadcast(true); } catch (e) { /* без «всем» останутся знакомые адреса */ } why = ''; res(true); });
      });
    },
    stop() { const q = s; s = null; if (q) setTimeout(() => { try { q.close(); } catch (e) { /* уже закрыт */ } }, 60); }, // последнее «ухожу» успевает уйти
    send(m) {
      if (!s) return; let b = Buffer.from(JSON.stringify(Object.assign({ app: 'svet' }, m))); if (b.length > MAX) b = Buffer.from(JSON.stringify(Object.assign({ app: 'svet' }, m, { game: undefined })));
      const t = Date.now(); near.forEach((v, ip) => { if (t - v > 60000) near.delete(ip); }); [...new Set((o.to ? o.to() : casts()).concat([...near.keys()].filter((ip) => !/^127\./.test(ip))))].forEach((ip) => { const [h, p] = String(ip).split(':'); s.send(b, +p || port, h, () => {}); });
    },
  };
}
module.exports = { create, casts, PORT };
