/*
 * link.js — ноутбук отвечает на фразы с телефона: телефон распознал речь сам и ждёт у себя, ноутбук сам к нему подключается и забирает текст.
 * Подключение исходящее, поэтому Windows ничего не спрашивает про брандмауэр; только домашняя сеть, интернет не нужен.
 * Телефон (VoiceLink.java) виден как служба _svetvoice._tcp: GET /voice/next?pc=имя — висит до 25 с, пока нет фразы; POST /voice/answer {id, a}.
 * {q: {say: {cmd: 'info' | 'set' | 'say' | 'warm', …}}} — голос помощника: настройки одни на двоих, звук фразы — в ответе (say.js); can=llm,say — что умеет этот ноутбук.
 * {q: {chat: {text, now, hist, cfg, care}}} — беседа, {q: {mem: действие | null}} — память помощника (memory.js): обе — на ноутбуке.
 * {q: {web: {cmd, …}}} — интернет по просьбе (web.js): вопрос ставится в работу и забирается отдельно — связь не ждёт; can=web.
 * {q: {shared: запись}} — общие настройки ноутбука и телефона (shared.js), в ответ — сведённые; can=shared-<подпись>: подпись другая — на ноутбуке что-то поменяли.
 * {q: {model: 'best' | 'fast'}} — какая модель беседы отвечает: выбор один на двоих; can=…,pick — выбрать есть из чего, fast — сейчас «Быстрее».
 * {q: {warm: true | 'chat'}} — на телефоне открыли голос: приготовить модель заранее, ответ пустой.
 * Тот же поиск — для разбора музыки (jobs.js): он нужен и без «Моделей голоса», поэтому телефон ищется всегда, а фразы — только с ними.
 * Поиск: mDNS; никого — прежние адреса и перебор домашней сети по порту PORT (многие роутеры и телефоны mDNS глушат).
 * create({nets() → ['192.168.1', …], known() → [ip], live() → есть ли связь, name(), warm(), find(мс) → [{ip, port, name}], has(), think({text, ctx, prev}) → приказ…, music({ip, port})}) → {start, stop, info}
 */
'use strict';
const net = require('net'), PORT = 47812, http = require('http'), LAN = /^(127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
function create(o) {
  const on = new Map(); let timer = null, stopped = false;
  const ask = (p, path, body, ms) => new Promise((res, rej) => { const d = body ? Buffer.from(JSON.stringify(body)) : null, q = http.request({ host: p.ip, port: p.port, path, method: d ? 'POST' : 'GET', headers: d ? { 'Content-Type': 'application/json', 'Content-Length': d.length } : {} }, (r) => { let t = ''; r.setEncoding('utf8'); r.on('data', (c) => { t += c; if (t.length > 200000) q.destroy(new Error('слишком длинно')); }); r.on('end', () => res({ s: r.statusCode, t })); r.on('error', rej); }); q.setTimeout(ms, () => q.destroy(new Error('тишина'))); q.on('error', rej); p.q = q; q.end(d || undefined); });
  async function talk(p) {
    const k = p.ip + ':' + p.port; if (on.has(k)) return; on.set(k, p); let miss = 0;
    while (!stopped && o.has() && miss < 3) {
      try { const r = await ask(p, '/voice/next?v=1&pc=' + encodeURIComponent(o.name()) + (o.can ? '&can=' + o.can() : ''), null, 40000); miss = 0; p.seen = Date.now(); if (r.s !== 200) { if (r.s !== 204) throw new Error('ответ ' + r.s); continue; } const m = JSON.parse(r.t); let a; try { if (m.q && m.q.warm) { a = {}; if (o.warm) o.warm(m.q.warm); } else if (m.q && m.q.say && o.say) a = await o.say(m.q.say); else if (m.q && m.q.chat && o.chat) a = await o.chat(m.q.chat); else if (m.q && m.q.model && o.model) a = await o.model(m.q.model); else if (m.q && m.q.web && o.web) a = await o.web(m.q.web); else if (m.q && 'mem' in m.q && o.mem) a = await o.mem(m.q.mem); else if (m.q && m.q.shared && o.shared) a = await o.shared(m.q.shared); else a = await o.think(m.q || {}); } catch (e) { a = { err: String(e.message || e) }; } await ask(p, '/voice/answer', { id: m.id, a }, 20000); p.did = (p.did || 0) + 1; } catch (e) { miss++; await new Promise((r) => setTimeout(r, 800 * miss)); }
    }
    on.delete(k);
  }
  // порт открыт? Из главного процесса и не больше 48 сразу: команды контроллеру не ждут (С-117)
  const open = (ip, port) => new Promise((res) => { const s = net.connect({ host: ip, port }), end = (v) => { s.destroy(); res(v ? { ip, port } : null); }; s.setTimeout(900, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false)); });
  async function scan(ips) { const out = []; let k = 0; await Promise.all(Array.from({ length: 48 }, async () => { while (k < ips.length && !stopped) { const p = await open(ips[k++], o.port || PORT); if (p) out.push(p); } })); return out; }
  let tries = 0, next = 0; const busy = () => on.size > 0 || !!(o.live && o.live());
  async function search() {
    const l = await o.find(1500).catch(() => []); if (l.length || !o.nets) return l;
    if (busy()) { tries = 0; next = 0; return l; }
    const near = await scan(o.known ? o.known() : []); if (near.length || Date.now() < next) return near;
    next = Date.now() + (tries++ < 5 ? 15000 : 60000); const ips = []; o.nets().slice(0, 3).forEach((n) => { for (let i = 1; i < 255; i++) ips.push(n + '.' + i); }); return scan(ips);
  }
  async function look() { if (o.has() || o.music) try { (await search()).filter((p) => LAN.test(p.ip) && p.port > 0 && p.port < 65536).forEach((p) => { if (o.music) o.music({ ip: p.ip, port: p.port }); if (o.has()) talk({ ip: p.ip, port: p.port, name: p.name }); }); } catch (e) { /* сети нет */ } if (!stopped) timer = setTimeout(look, on.size && !o.music ? 30000 : 8000); }
  return { start() { stopped = false; look(); }, stop() { stopped = true; clearTimeout(timer); on.forEach((p) => { if (p.q) p.q.destroy(); }); }, info: () => null, phones: () => [...on.values()].map((p) => ({ name: p.name, did: p.did || 0 })), talk };
}
module.exports = { create, PORT };
