/*
 * game-phone.js — пульт мастера на телефоне: ноутбук сам подключается к телефону (его находит link.js), рассказывает, что на ленте, и забирает команды.
 * POST /game/state?id=… — состояние (game.js, view), при каждой перемене и раз в 8 с; GET /game/next?id=… — до 25 с ждёт команду: 200 {cmd, a} или 204. Старое приложение без этой двери отвечает 404 — к нему возвращаемся через пять минут.
 * create({id, view() → состояние, run(команда, значение) → ошибка | ''}) → {meet({ip, port}), tell(), stop(), list()}
 */
'use strict';
const http = require('http');
function create(o) {
  const on = new Map(), later = new Map(); let stopped = false;
  const ask = (p, method, path, body, ms) => new Promise((res, rej) => { const d = body ? Buffer.from(body) : null, q = http.request({ host: p.ip, port: p.port, path, method, headers: Object.assign({ 'X-Svet': '1' }, d ? { 'Content-Type': 'application/json', 'Content-Length': d.length } : {}) }, (r) => { let t = ''; r.setEncoding('utf8'); r.on('data', (c) => { t += c; if (t.length > 100000) q.destroy(new Error('слишком длинно')); }); r.on('end', () => res({ s: r.statusCode, t })); r.on('error', rej); }); q.setTimeout(ms, () => q.destroy(new Error('тишина'))); q.on('error', rej); p.q.add(q); q.on('close', () => p.q.delete(q)); q.end(d || undefined); });
  const at = '?id=' + encodeURIComponent(o.id);
  // состояние: одно за раз; поменялось, пока шло, — ещё раз
  async function push(p, always) { if (p.busy) { p.more = true; return; } p.busy = true; try { do { p.more = false; const t = JSON.stringify(o.view()); if (t === p.sent && !always) break; always = false; const r = await ask(p, 'POST', '/game/state' + at, t, 5000); if (r.s === 404) p.old = true; else if (r.s === 200) p.sent = t; } while (p.more && !stopped); } catch (e) { p.sent = ''; } finally { p.busy = false; } }
  async function talk(k, p) {
    on.set(k, p); let miss = 0; await push(p, true); const beat = setInterval(() => push(p, true), 8000);
    while (!stopped && miss < 3 && !p.old) { try { const r = await ask(p, 'GET', '/game/next' + at, null, 40000); if (r.s === 404) { p.old = true; break; } miss = 0; if (r.s !== 200) continue; const m = JSON.parse(r.t); let err = ''; try { err = o.run(String(m.cmd || ''), m.a) || ''; } catch (e) { err = e.message; } p.err = err; p.sent = ''; push(p); } catch (e) { miss++; await new Promise((r) => setTimeout(r, 700)); } }
    clearInterval(beat); on.delete(k); if (p.old) later.set(k, Date.now() + 300000);
  }
  return { meet(x) { const k = x.ip + ':' + x.port; if (stopped || on.has(k) || (later.get(k) || 0) > Date.now()) return; talk(k, { ip: x.ip, port: x.port, q: new Set(), sent: '' }); }, tell() { on.forEach((p) => push(p)); }, stop() { stopped = true; on.forEach((p) => p.q.forEach((q) => q.destroy())); }, list: () => [...on.keys()] };
}
module.exports = { create };
