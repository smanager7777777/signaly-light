// Настоящий HTTP поверх заглушки WLED (wled-mock.js) — для проверок программ: в них работают сеть и адреса, а не подмена fetch.
// createServer({leds, cors, udp}) → {listen() → 'IP:порт', mock, close}; udp: true — ещё и живой поток на порту 21324. Канала WebSocket нет — программа идёт по HTTP.
'use strict';
const http = require('http');
const { createMockFetch } = require('../wled-mock.js');
function createServer(o) {
  o = o || {};
  const IP = '192.168.1.50', mock = createMockFetch({ hosts: [IP], leds: { [IP]: o.leds || 60 }, outs: { [IP]: o.outs || 1 }, delay: 1 }); if (o.mac) mock.devices[IP].info.mac = o.mac;
  const seen = []; // последние запросы — для разбора сбоев
  const srv = http.createServer((q, r) => {
    const parts = [], log = { t: Date.now(), m: q.method, u: q.url.slice(0, 40), p: q.socket.remotePort }; seen.push(log); seen.n = (seen.n || 0) + 1; if (seen.length > 60) seen.shift(); r.on('close', () => { log.ms = Date.now() - log.t; log.s = r.statusCode; });
    q.on('data', (c) => parts.push(c));
    q.on('end', async () => {
      const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Allow-Headers': '*' };
      if (o.cors === false) delete h['Access-Control-Allow-Origin'];
      if (q.method === 'OPTIONS') { r.writeHead(200, h); r.end(); return; }
      try {
        const init = { method: q.method };
        if (q.method === 'POST') {
          const b = Buffer.concat(parts), ct = q.headers['content-type'] || '';
          init.body = /multipart/.test(ct) ? await new Response(b, { headers: { 'Content-Type': ct } }).formData() : b.toString('utf8');
        }
        const x = await mock('http://' + IP + q.url, init), t = x.text ? await x.text() : JSON.stringify(await x.json());
        r.writeHead(x.status, Object.assign(h, { 'Content-Type': 'application/json' })); r.end(t);
      } catch (e) { r.writeHead(500, h); r.end(String(e)); }
    });
  });
  let sock = null, ddp = null; // поток приходит на этот же компьютер
  if (o.udp) { sock = require('dgram').createSocket({ type: 'udp4', reuseAddr: true }); sock.on('message', (b) => mock.udp(IP, 21324, new Uint8Array(b))); sock.on('error', () => {}); sock.bind(21324, o.udpHost || '127.0.0.1'); ddp = require('dgram').createSocket({ type: 'udp4', reuseAddr: true }); ddp.on('message', (b) => mock.udp(IP, 4048, new Uint8Array(b))); ddp.on('error', () => {}); ddp.bind(4048, o.udpHost || '127.0.0.1'); }
  return { mock, seen, dev: mock.devices[IP], srv, listen: (port, host) => new Promise((res) => srv.listen(port || 0, host || '127.0.0.1', () => res((host || '127.0.0.1') + ':' + srv.address().port))), close: () => { srv.close(); if (sock) sock.close(); if (ddp) ddp.close(); } };
}
module.exports = { createServer };
