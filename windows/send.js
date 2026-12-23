/*
 * send.js — «Раздать на телефон» (С-53): программа сама отправляет пакет телефону, который ждёт
 * («Получить с компьютера»). Приём — на телефоне, поэтому брандмауэр Windows ничего не спрашивает.
 * Телефон: GET http://<IP>:47811/svet → {app:'svet', name, v}; POST /svet/pack — тело пакета.
 */
'use strict';
const http = require('http');
const mdns = require('./mdns.js');
const PORT = 47811, SERVICE = '_svet._tcp';

function hello(ip, port, timeout) {
  return new Promise((res) => {
    const rq = http.get({ host: ip, port, path: '/svet', timeout, agent: false }, (r) => {
      let t = '';
      r.setEncoding('utf8');
      r.on('data', (c) => { t += c; if (t.length > 4096) rq.destroy(); });
      r.on('end', () => { try { const j = JSON.parse(t); res(j && j.app === 'svet' ? { ip, port, name: String(j.name || ip).slice(0, 60) } : null); } catch (e) { res(null); } });
    });
    rq.on('timeout', () => rq.destroy());
    rq.on('error', () => res(null)); rq.on('close', () => res(null));
  });
}
// телефоны, которые ждут пакет: mDNS и — если молчит — перебор подсети
async function find(o) {
  o = o || {};
  const port = o.port || PORT, out = {};
  const add = (x) => { if (x) out[x.ip] = x; };
  const md = o.noMdns ? [] : await mdns.query(SERVICE, o.mdnsMs || 1500).catch(() => []);
  await Promise.all(md.map(async (x) => add(await hello(x.ip, x.port || port, 1500))));
  if (!Object.keys(out).length) {
    const ips = o.ips || [];
    if (!o.ips) mdns.subnets().slice(0, 4).forEach((n) => { for (let i = 1; i < 255; i++) ips.push(n + '.' + i); });
    let k = 0;
    await Promise.all(Array.from({ length: 64 }, async () => { while (k < ips.length) add(await hello(ips[k++], port, 700)); }));
  }
  return Object.values(out);
}
// отправить; onProgress(доля 0…1); → {ok: true} или исключение с понятным текстом
function send(to, bytes, name, onProgress) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return new Promise((res, rej) => {
    const rq = http.request({ host: to.ip, port: to.port, path: '/svet/pack', method: 'POST', agent: false, timeout: 30000,
      headers: { 'Content-Type': 'application/zip', 'Content-Length': buf.length, 'X-Svet': '1', 'X-Svet-Name': encodeURIComponent(name || ''), 'X-Svet-From': encodeURIComponent(require('os').hostname()) } }, (r) => {
      let t = '';
      r.setEncoding('utf8'); r.on('data', (c) => { t += c; });
      r.on('end', () => { if (r.statusCode === 200) res({ ok: true }); else rej(new Error('телефон ответил отказом (' + r.statusCode + (t ? ': ' + t.slice(0, 100) : '') + ')')); });
    });
    rq.on('timeout', () => rq.destroy(new Error('телефон не отвечает')));
    rq.on('error', (e) => rej(new Error(e.code === 'ECONNREFUSED' ? 'телефон больше не ждёт — нажмите на нём «Получить с компьютера» ещё раз' : 'не отправлено: ' + e.message)));
    let p = 0;
    (function more() {
      while (p < buf.length) {
        const part = buf.subarray(p, p + 65536); p += part.length;
        const ok = rq.write(part);
        if (onProgress) onProgress(p / buf.length);
        if (!ok) { rq.once('drain', more); return; }
      }
      rq.end();
    })();
  });
}
module.exports = { find, send, hello, PORT, SERVICE };
