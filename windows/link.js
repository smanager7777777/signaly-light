/*
 * link.js — ноутбук отвечает на фразы с телефона: телефон распознал речь сам и ждёт у себя, ноутбук сам к нему подключается и забирает текст.
 * Подключение исходящее, поэтому Windows ничего не спрашивает про брандмауэр; только домашняя сеть, интернет не нужен.
 * Телефон (VoiceLink.java) виден как служба _svetvoice._tcp: GET /voice/next?pc=имя — висит до 25 с, пока нет фразы; POST /voice/answer {id, a}.
 * {q: {warm: true}} — на телефоне открыли голос: приготовить модель заранее, ответ пустой.
 * Тот же поиск — для разбора музыки (jobs.js): он нужен и без «Моделей голоса», поэтому телефон ищется всегда, а фразы — только с ними.
 * create({name(), warm(), find(мс) → [{ip, port, name}], has(), think({text, ctx, prev}) → приказ…, music({ip, port})}) → {start, stop, info}
 */
'use strict';
const http = require('http'), LAN = /^(127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
function create(o) {
  const on = new Map(); let timer = null, stopped = false;
  const ask = (p, path, body, ms) => new Promise((res, rej) => { const d = body ? Buffer.from(JSON.stringify(body)) : null, q = http.request({ host: p.ip, port: p.port, path, method: d ? 'POST' : 'GET', headers: d ? { 'Content-Type': 'application/json', 'Content-Length': d.length } : {} }, (r) => { let t = ''; r.setEncoding('utf8'); r.on('data', (c) => { t += c; if (t.length > 200000) q.destroy(new Error('слишком длинно')); }); r.on('end', () => res({ s: r.statusCode, t })); r.on('error', rej); }); q.setTimeout(ms, () => q.destroy(new Error('тишина'))); q.on('error', rej); p.q = q; q.end(d || undefined); });
  async function talk(p) {
    const k = p.ip + ':' + p.port; if (on.has(k)) return; on.set(k, p); let miss = 0;
    while (!stopped && o.has() && miss < 3) {
      try { const r = await ask(p, '/voice/next?v=1&pc=' + encodeURIComponent(o.name()), null, 40000); miss = 0; p.seen = Date.now(); if (r.s !== 200) { if (r.s !== 204) throw new Error('ответ ' + r.s); continue; } const m = JSON.parse(r.t); let a; try { if (m.q && m.q.warm) { a = {}; if (o.warm) o.warm(); } else a = await o.think(m.q || {}); } catch (e) { a = { err: String(e.message || e) }; } await ask(p, '/voice/answer', { id: m.id, a }, 8000); p.did = (p.did || 0) + 1; } catch (e) { miss++; await new Promise((r) => setTimeout(r, 800 * miss)); }
    }
    on.delete(k);
  }
  async function look() { if (o.has() || o.music) try { (await o.find(1500)).filter((p) => LAN.test(p.ip) && p.port > 0 && p.port < 65536).forEach((p) => { if (o.music) o.music({ ip: p.ip, port: p.port }); if (o.has()) talk({ ip: p.ip, port: p.port, name: p.name }); }); } catch (e) { /* сети нет */ } if (!stopped) timer = setTimeout(look, on.size && !o.music ? 30000 : 8000); }
  return { start() { stopped = false; look(); }, stop() { stopped = true; clearTimeout(timer); on.forEach((p) => { if (p.q) p.q.destroy(); }); }, info: () => null, phones: () => [...on.values()].map((p) => ({ name: p.name, did: p.did || 0 })), talk };
}
module.exports = { create };
