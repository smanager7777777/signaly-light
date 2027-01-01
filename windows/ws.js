/*
 * ws.js — WebSocket ровно настолько, насколько нужно двери для центра игры (door.js): текстовые сообщения до 256 КБ, пинг, закрытие. Без зависимостей, только Node.
 * connect({host, port, path, ms}) → Promise<связь>; accept(запрос, сокет) → связь (сторона центра — для проверок); связь: {send(текст), ping(), close(), onText, onClose, seen — когда что-то пришло}
 */
'use strict';
const http = require('http'), crypto = require('crypto'), GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', MAX = 256 * 1024;
const proof = (k) => crypto.createHash('sha1').update(k + GUID).digest('base64');

function frame(op, data, mask) {
  const n = data.length, h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 127; b.writeUInt32BE(0, 2); b.writeUInt32BE(n, 6); return b; })();
  if (!mask) return Buffer.concat([h, data]); h[1] |= 0x80; const m = crypto.randomBytes(4), out = Buffer.allocUnsafe(n); for (let i = 0; i < n; i++) out[i] = data[i] ^ m[i & 3]; return Buffer.concat([h, m, out]);
}
function wrap(sock, head, client) {
  let buf = Buffer.alloc(0), parts = [], size = 0, over = false, hear = null, late = []; // пришло, пока слушать было некому, — ждёт слушателя
  const c = { get onText() { return hear; }, set onText(f) { hear = f; if (f) { const l = late; late = []; l.forEach((t) => hear && hear(t)); } }, onClose: null, seen: Date.now(), send(t) { if (!over) sock.write(frame(1, Buffer.from(String(t), 'utf8'), client)); }, ping() { if (!over) sock.write(frame(9, Buffer.alloc(0), client)); }, close() { if (over) return; try { sock.write(frame(8, Buffer.alloc(0), client)); } catch (e) { /* уже закрыт */ } end(); } };
  function end() { if (over) return; over = true; sock.destroy(); if (c.onClose) c.onClose(); }
  function eat(d) {
    buf = buf.length ? Buffer.concat([buf, d]) : d; c.seen = Date.now();
    for (;;) {
      if (over || buf.length < 2) return; const fin = buf[0] & 0x80, op = buf[0] & 15, masked = buf[1] & 0x80; let n = buf[1] & 127, p = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); p = 4; } else if (n === 127) { if (buf.length < 10) return; n = buf.readUInt32BE(2) ? MAX + 1 : buf.readUInt32BE(6); p = 10; }
      if (n > MAX || size + n > MAX) { end(); return; } const need = p + (masked ? 4 : 0) + n; if (buf.length < need) return;
      let b = buf.subarray(p + (masked ? 4 : 0), need); if (masked) { const m = buf.subarray(p, p + 4), q = Buffer.allocUnsafe(n); for (let i = 0; i < n; i++) q[i] = b[i] ^ m[i & 3]; b = q; } else b = Buffer.from(b); buf = buf.subarray(need);
      if (op === 8) { end(); return; } if (op === 9) { sock.write(frame(10, b, client)); continue; } if (op === 10) continue; if (op > 2) { end(); return; }
      parts.push(b); size += n; if (fin) { const t = Buffer.concat(parts).toString('utf8'); parts = []; size = 0; if (hear) hear(t); else if (late.length < 50) late.push(t); }
    }
  }
  sock.setNoDelay(true); sock.setTimeout(0); sock.on('data', eat); sock.on('close', end); sock.on('end', end); sock.on('error', end); if (head && head.length) setImmediate(() => eat(head)); return c;
}
function connect(o) {
  return new Promise((res, rej) => {
    const key = crypto.randomBytes(16).toString('base64'), q = http.request({ host: o.host, port: o.port, path: o.path || '/', agent: false, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': key } });
    q.setTimeout(o.ms || 3000, () => q.destroy(new Error('не отвечает'))); q.on('error', rej); q.on('response', (r) => { r.resume(); q.destroy(); rej(new Error('ответ ' + r.statusCode)); });
    q.on('upgrade', (r, sock, head) => { if (r.headers['sec-websocket-accept'] !== proof(key)) { sock.destroy(); rej(new Error('это не центр')); return; } res(wrap(sock, head, true)); }); q.end();
  });
}
function accept(req, sock, head) { sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + proof(req.headers['sec-websocket-key'] || '') + '\r\n\r\n'); return wrap(sock, head, false); }
module.exports = { connect, accept };
