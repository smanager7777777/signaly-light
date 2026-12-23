// Проверки сети программы для Windows: mDNS (windows/mdns.js) и «Раздать на телефон» (windows/send.js) — на 127.0.0.1.
// node tests/net.js
'use strict';
const assert = require('assert');
const dgram = require('dgram');
const http = require('http');
const mdns = require('../windows/mdns.js');
const sender = require('../windows/send.js');
const u16 = (x) => { const b = Buffer.alloc(2); b.writeUInt16BE(x); return b; }, u32 = (x) => { const b = Buffer.alloc(4); b.writeUInt32BE(x); return b; };
const rec = (name, type, data, ttl) => Buffer.concat([Buffer.isBuffer(name) ? name : mdns.encodeName(name), u16(type), u16(0x8001), u32(ttl == null ? 120 : ttl), u16(data.length), data]);

(async () => {
  // ответ WLED: PTR, SRV, TXT, A; имена сжаты указателями, как делает ESP32
  function answer(id, inst, ip, port) {
    const head = Buffer.concat([u16(id), u16(0x8400), u16(0), u16(1), u16(0), u16(3)]);
    const svcAt = head.length; // «_wled._tcp.local» — начало первой записи
    const ptrData = Buffer.concat([Buffer.from([Buffer.byteLength(inst)]), Buffer.from(inst), Buffer.from([0xC0, svcAt])]);
    const ptr = rec('_wled._tcp.local', mdns.T.PTR, ptrData);
    const instAt = svcAt + ptr.length - ptrData.length, ref = Buffer.from([0xC0 | (instAt >> 8), instAt & 255]);
    const srv = rec(ref, mdns.T.SRV, Buffer.concat([u16(0), u16(0), u16(port), mdns.encodeName('wled-ab12.local')]));
    return Buffer.concat([head, ptr, srv, rec(ref, mdns.T.TXT, Buffer.from('\x08mac=ab12')), rec('wled-ab12.local', mdns.T.A, Buffer.from(ip.split('.').map(Number)))]);
  }
  const recs = mdns.parse(answer(1, 'Зал', '192.168.1.77', 80));
  assert.deepStrictEqual(mdns.collect(recs, '_wled._tcp'), [{ name: 'Зал', ip: '192.168.1.77', port: 80, host: 'wled-ab12.local' }]);
  assert.deepStrictEqual(mdns.collect(recs, '_svet._tcp'), [], 'чужая служба не берётся');
  // битые и чужие пакеты не роняют программу
  const whole = answer(1, 'x', '1.2.3.4', 80);
  for (let i = 0; i < whole.length; i++) { mdns.parse(whole.subarray(0, i)); const b = Buffer.from(whole); b[i] ^= 0xC5; mdns.collect(mdns.parse(b), '_wled._tcp'); }
  assert.deepStrictEqual(mdns.parse(Buffer.concat([whole.subarray(0, 12), Buffer.from([0xC0, 12, 0, 12])])), [], 'петля имён');
  // запрос с обычного порта — ответ приходит прямо спросившему
  const resp = dgram.createSocket('udp4');
  let asked = 0;
  resp.on('message', (b, r) => { asked++; assert.strictEqual(b.readUInt16BE(4), 1); resp.send(answer(b.readUInt16BE(0), 'WLED', '192.168.1.78', 80), r.port, r.address); });
  await new Promise((r) => resp.bind(0, '127.0.0.1', r));
  const got = await mdns.query('_wled._tcp', 700, { group: '127.0.0.1', port: resp.address().port, addresses: ['127.0.0.1'], noShared: true });
  resp.close();
  assert.deepStrictEqual(got.map((x) => x.ip), ['192.168.1.78']); assert(asked >= 2, 'запрос повторяется');
  // подсети: домашняя раньше виртуальных, 169.254 и внешние — нет
  const ifs = { a: [{ family: 'IPv4', address: '172.20.0.1' }], b: [{ family: 'IPv4', address: '192.168.56.1' }], c: [{ family: 'IPv4', address: '192.168.0.5' }, { family: 'IPv6', address: 'fe80::1' }], d: [{ family: 'IPv4', address: '169.254.1.1' }], e: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], f: [{ family: 'IPv4', address: '8.8.8.8' }] };
  assert.deepStrictEqual(mdns.subnets(ifs), ['192.168.0', '172.20.0', '192.168.56']);

  // раздать: телефон ждёт
  let body = null, head = null;
  const phone = http.createServer((q, r) => {
    if (q.url === '/svet') { r.end(JSON.stringify({ app: 'svet', name: 'Телефон', v: 1 })); return; }
    const p = []; head = q.headers; q.on('data', (c) => p.push(c)); q.on('end', () => { body = Buffer.concat(p); r.end('{"ok":true}'); });
  });
  await new Promise((r) => phone.listen(0, '127.0.0.1', r));
  const port = phone.address().port;
  const l = await sender.find({ noMdns: true, port, ips: ['127.0.0.1'] });
  assert.deepStrictEqual(l, [{ ip: '127.0.0.1', port, name: 'Телефон' }]);
  const big = new Uint8Array(3e6).map((_, i) => i * 31), prog = [];
  await sender.send(l[0], big, 'Мой пакет.svetpack', (x) => prog.push(x));
  assert(body.equals(Buffer.from(big)), 'пакет дошёл целиком'); assert.strictEqual(decodeURIComponent(head['x-svet-name']), 'Мой пакет.svetpack'); assert.strictEqual(prog[prog.length - 1], 1);
  phone.close(); phone.closeAllConnections();
  let e = null; try { await sender.send(l[0], big, 'x'); } catch (x) { e = x; }
  assert(e && /больше не ждёт/.test(e.message), e && e.message);
  assert.deepStrictEqual(await sender.find({ noMdns: true, port, ips: ['127.0.0.1'] }), []);
  console.log('net: OK');
  process.exit(0);
})().catch((e) => { console.error('net: FAIL', e); process.exit(1); });
