/*
 * mdns.js — поиск служб в локальной сети (mDNS / DNS-SD) для программы на Windows. Без зависимостей, только Node.
 * query('_wled._tcp', мс) → [{name, ip, port, host}]
 *
 * Запрос уходит с обычного (не 5353) порта с каждого сетевого адаптера: по RFC 6762 (6.7) на такой запрос
 * отвечают прямо на адрес спросившего — брандмауэр Windows такой ответ пропускает без разрешений и вопросов.
 * Общий порт 5353 (устройства, которые отвечают только «всем») слушается везде, кроме Windows: там это вызвало бы
 * вопрос брандмауэра, а запасной путь — перебор подсети — есть и так.
 */
'use strict';
const dgram = require('dgram');
const os = require('os');
const GROUP = '224.0.0.251', PORT = 5353;
const T = { A: 1, PTR: 12, TXT: 16, SRV: 33 };

function encodeName(n) {
  const parts = n.split('.').filter(Boolean).map((p) => { const b = Buffer.from(p, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat(parts.concat(Buffer.from([0])));
}
function buildQuery(service, id) {
  const h = Buffer.alloc(12);
  h.writeUInt16BE(id || 0, 0); h.writeUInt16BE(1, 4);
  const q = Buffer.alloc(4); q.writeUInt16BE(T.PTR, 0); q.writeUInt16BE(1, 2);
  return Buffer.concat([h, encodeName(service + '.local'), q]);
}
// имя со сжатием (указатели); → [имя, следующий байт]
function readName(b, p) {
  const out = [];
  let next = -1, hops = 0;
  for (;;) {
    if (p >= b.length) throw new Error('конец пакета');
    const n = b[p];
    if ((n & 0xC0) === 0xC0) { if (++hops > 20 || p + 1 >= b.length) throw new Error('петля имён'); if (next < 0) next = p + 2; p = ((n & 0x3F) << 8) | b[p + 1]; continue; }
    p++;
    if (!n) break;
    if (p + n > b.length) throw new Error('конец пакета');
    out.push(b.toString('utf8', p, p + n)); p += n;
  }
  return [out.join('.'), next < 0 ? p : next];
}
// ответ → записи [{name, type, ttl, data}]; чужой или битый пакет → []
function parse(b) {
  const out = [];
  try {
    if (b.length < 12 || !(b.readUInt16BE(2) & 0x8000)) return out;
    let p = 12;
    const qd = b.readUInt16BE(4), n = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10);
    for (let i = 0; i < qd; i++) p = readName(b, p)[1] + 4;
    for (let i = 0; i < n; i++) {
      const [name, q] = readName(b, p);
      const type = b.readUInt16BE(q), ttl = b.readUInt32BE(q + 4), len = b.readUInt16BE(q + 8), d = q + 10;
      if (d + len > b.length) break;
      let data = null;
      if (type === T.A && len === 4) data = [...b.subarray(d, d + 4)].join('.');
      else if (type === T.PTR) data = readName(b, d)[0];
      else if (type === T.SRV) data = { port: b.readUInt16BE(d + 4), host: readName(b, d + 6)[0] };
      if (data) out.push({ name, type, ttl, data });
      p = d + len;
    }
  } catch (e) { /* что разобрали — то разобрали */ }
  return out;
}
// собрать службы из записей (все пакеты вместе); from — адрес приславшего, запасной IP
function collect(recs, service) {
  const low = (s) => String(s).toLowerCase(), tail = low(service + '.local'), res = {};
  const srv = {}, a = {}, via = {};
  recs.forEach((r) => {
    if (r.type === T.SRV) { srv[low(r.name)] = r.data; via[low(r.name)] = r.from; }
    if (r.type === T.A && !/^(127\.|169\.254\.)/.test(r.data)) a[low(r.name)] = r.data;
  });
  recs.filter((r) => r.type === T.PTR && low(r.name) === tail && r.ttl > 0).forEach((r) => {
    const s = srv[low(r.data)], ip = (s && a[low(s.host)]) || r.from;
    if (ip) res[low(r.data)] = { name: r.data.slice(0, Math.max(0, r.data.length - tail.length - 1)), ip, port: s ? s.port : 80, host: s ? s.host : '' };
  });
  return Object.values(res);
}
// IPv4-адреса этого компьютера в локальных сетях
function addresses(ifs) {
  const out = [];
  Object.values(ifs || os.networkInterfaces()).forEach((l) => (l || []).forEach((x) => {
    if ((x.family === 'IPv4' || x.family === 4) && !x.internal && !/^169\.254\./.test(x.address)) out.push(x.address);
  }));
  return out;
}
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
// подсети для перебора: домашние — раньше виртуальных (Hyper-V, WSL, VirtualBox обычно 172.x и 192.168.56)
function subnets(ifs) {
  const rank = (n) => (/^192\.168\.56$/.test(n) ? 3 : /^192\.168\./.test(n) ? 0 : /^10\./.test(n) ? 1 : 2);
  return [...new Set(addresses(ifs).filter(isPrivate).map((ip) => ip.split('.').slice(0, 3).join('.')))].sort((x, y) => rank(x) - rank(y));
}
function query(service, ms, o) {
  o = o || {};
  const group = o.group || GROUP, port = o.port || PORT;
  return new Promise((resolve) => {
    const recs = [], socks = [], msg = buildQuery(service, 1 + Math.floor(Math.random() * 65000)), timers = [];
    const onMsg = (b, r) => parse(b).forEach((x) => recs.push(Object.assign(x, { from: r.address })));
    const open = (opt, bind, after) => {
      const s = dgram.createSocket(opt);
      s.on('error', () => { try { s.close(); } catch (e) { /* уже закрыт */ } const i = socks.indexOf(s); if (i >= 0) socks.splice(i, 1); });
      s.on('message', onMsg);
      s.bind(bind, () => { try { after(s); socks.push(s); } catch (e) { try { s.close(); } catch (e2) { /* уже закрыт */ } } });
    };
    const list = o.addresses || addresses();
    list.forEach((ip) => open({ type: 'udp4' }, { port: 0, address: ip }, (s) => {
      s.setMulticastInterface(ip); s.setMulticastTTL(255);
      const ask = () => { if (socks.includes(s)) s.send(msg, port, group, () => {}); };
      [0, 400, 1200].filter((t) => t < ms).forEach((t) => timers.push(setTimeout(ask, t)));
    }));
    if (!(o.noShared == null ? process.platform === 'win32' : o.noShared)) open({ type: 'udp4', reuseAddr: true }, { port, exclusive: false }, (s) => list.forEach((ip) => { try { s.addMembership(group, ip); } catch (e) { /* адаптер без multicast */ } }));
    setTimeout(() => {
      timers.forEach(clearTimeout);
      socks.splice(0).forEach((s) => { try { s.close(); } catch (e) { /* уже закрыт */ } });
      resolve(collect(recs, service));
    }, ms);
  });
}
module.exports = { query, parse, collect, buildQuery, encodeName, subnets, addresses, T };
