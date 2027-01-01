/*
 * fake-center.js — выдуманный центр игры: та же дверь, что опишет приложение (DOOR.md). Для проверок и чтобы попробовать руками:
 *   node tests/fake-center.js КЛЮЧ [порт] — потом строками: chapter ch2 | on alarm | off alarm | event alarm 5 | g sys1 {"s":"broken","u":true} | scene ch1 | ask Имя вопрос | reply q1 слова | hush | state
 * says, asks — что сообщил ассистент: {t: 'say', on, …} и {t: 'ask', id, st, …}; ask(id, от кого, текст) — вопрос с телефона игрока.
 * createCenter({key, name}) → {listen(порт) → порт, set(…), event(ключ, с), skip() — пропустить номер (сбой), cut() — оборвать всех, down(), nows: [что ответил свет], clients(), state, close()}
 */
'use strict';
const http = require('http'), crypto = require('crypto'), ws = require('../windows/ws.js'), { sign, same } = require('../windows/door.js');
function createCenter(o) {
  const st = { chapter: '', on: [], scene: '', gauges: {} }, live = new Map(), nows = [], log = [], says = [], asks = []; let rev = 1, srv = null, liar = false;
  const full = () => JSON.stringify(Object.assign({ t: 'state', rev }, st)), all = (m) => live.forEach((x, c) => c.send(JSON.stringify(m)));
  function join(req, sock, head) {
    if (!/^\/light(\?|$)/.test(req.url)) { sock.destroy(); return; } const c = ws.accept(req, sock, head); let hi = null, n = crypto.randomBytes(12).toString('hex');
    c.onClose = () => { live.delete(c); };
    c.onText = (t) => {
      const m = JSON.parse(t); log.push(m.t);
      if (!hi) { if (m.t !== 'hi') { c.close(); return; } hi = m; c.send(JSON.stringify({ t: 'hi', v: 1, name: o.name || 'Выдуманный центр', n, sig: liar ? 'враньё' : sign(o.key, 'center', m.n, n) })); return; }
      if (m.t === 'in') { if (!same(m.sig, sign(o.key, 'light', n, hi.n))) { c.close(); return; } live.set(c, { id: hi.id, name: hi.name }); c.send('{"t":"ok"}'); c.send(full()); return; }
      if (!live.has(c)) { c.close(); return; } if (m.t === 'again') c.send(full()); if (m.t === 'now') { live.get(c).now = m; nows.push(Object.assign({ from: hi.name }, m)); } if (m.t === 'say') says.push(Object.assign({ pc: hi.name }, m)); if (m.t === 'ask') asks.push(Object.assign({ pc: hi.name }, m));
    };
  }
  return {
    st, nows, log, says, asks, send: (m) => all(m), ask: (id, from, text) => all({ t: 'ask', id, from, text }), clients: () => [...live.values()], liar(v) { liar = v; },
    listen: (port) => new Promise((res) => { srv = http.createServer((q, r) => { r.writeHead(404); r.end(); }); srv.on('upgrade', join); srv.listen(port || 0, '127.0.0.1', () => res(srv.address().port)); }),
    set(x) { if (x.chapter !== undefined) st.chapter = x.chapter; if (x.scene !== undefined) st.scene = x.scene; if (x.on) Object.keys(x.on).forEach((k) => { st.on = st.on.filter((y) => y !== k).concat(x.on[k] ? k : []); }); if (x.gauges) Object.keys(x.gauges).forEach((k) => { st.gauges[k] = Object.assign({}, st.gauges[k], x.gauges[k]); }); rev++; all(Object.assign({ t: 'set', rev }, x)); },
    event(key, sec) { rev++; all({ t: 'event', rev, key, sec }); }, skip() { rev++; }, cut() { live.forEach((x, c) => c.close()); }, close() { live.forEach((x, c) => c.close()); return new Promise((r) => (srv ? srv.close(() => r()) : r())); },
  };
}
module.exports = { createCenter };
if (require.main === module) {
  const [, , key, port] = process.argv, c = createCenter({ key: key || 'TEST-TEST-TEST' });
  c.listen(+port || 8790).then((p) => { console.log('Выдуманный центр: порт ' + p + ', ключ ' + (key || 'TEST-TEST-TEST')); let n = 0; setInterval(() => { while (n < c.nows.length) console.log('свет:', JSON.stringify(c.nows[n++])); while (c.says.length) console.log('ассистент:', JSON.stringify(c.says.shift())); while (c.asks.length) console.log('вопрос:', JSON.stringify(c.asks.shift())); }, 200); });
  require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const [a, b, ...r] = l.trim().split(/\s+/); try { if (a === 'chapter' || a === 'scene') c.set({ [a]: b || '' }); else if (a === 'on' || a === 'off') c.set({ on: { [b]: a === 'on' } }); else if (a === 'ask') c.ask('q' + Date.now().toString(36), b, r.join(' ')); else if (a === 'reply') c.send({ t: 'reply', id: b, text: r.join(' ') }); else if (a === 'hush') c.send({ t: 'hush' }); else if (a === 'event') c.event(b, +r[0] || undefined); else if (a === 'g') c.set({ gauges: { [b]: JSON.parse(r.join(' ')) } }); else console.log(JSON.stringify(c.st)); } catch (e) { console.log(e.message); } });
}
