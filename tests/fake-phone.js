/*
 * fake-phone.js — телефон для проверок «разбор на ноутбуке»: та же дверь, что в приложении (MusicLink.java), на Node или настоящая Java-дверь.
 * createPhone({java}) → {port, cmd(имя, {key, want, bytes}) → {on, bye, state, done, text}, onSay, net: {cut(), up(), after(байт)}, close()}
 * page(телефон, id) — страница телефона в малом виде (music-pc.js): want({key, name, bytes}), cancel, got[key], job(трек) → что делает ноутбук
 * net — «Wi-Fi» между ними: cut — связи нет, after(n) — оборвётся после n байт от телефона.
 */
'use strict';
const http = require('http'), net = require('net'), fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');

function jsDoor(say) {
  const boot = Math.random().toString(36).slice(2, 10), files = new Map(), done = new Map(), waits = new Set(); let want = null, rev = 0, seen = 0, bye = false, pc = '', state = '';
  const R = () => boot + '.' + rev, out = (s, c, t) => { s.writeHead(c, { 'Content-Type': 'application/json' }); s.end(t || ''); };
  const srv = http.createServer((r, s) => {
    const u = new URL(r.url, 'http://x'), me = u.searchParams.get('pc') || '', key = u.searchParams.get('key') || ''; const ch = []; r.on('data', (d) => ch.push(d)); r.on('end', () => {
      if (!r.headers['x-svet']) return out(s, 404, '{}'); if (me !== pc) { if (pc && (waits.size || Date.now() - seen < 20000)) return out(s, 423, '{}'); pc = me; state = ''; }
      const b = Buffer.concat(ch), p = r.method + ' ' + u.pathname;
      if (p === 'POST /music/state') { seen = Date.now(); bye = false; state = b.toString(); out(s, 200, '{}'); return say('state'); }
      if (p === 'GET /music/next') { let t; const go = (end) => { const fresh = want != null && u.searchParams.get('rev') !== R(); if (!fresh && !end) return; clearTimeout(t); waits.delete(go); seen = Date.now(); if (fresh) out(s, 200, '{"boot":"' + boot + '","rev":"' + R() + '","want":' + want + '}'); else out(s, 204); }; waits.add(go); t = setTimeout(() => go(true), 8000); s.on('close', () => { clearTimeout(t); waits.delete(go); }); return go(); }
      if (p === 'GET /music/file') { const f = files.get(key); if (!f) return out(s, 404, '{}'); s.writeHead(200, { 'Content-Length': f.length }); return s.end(f); }
      if (p === 'POST /music/done') { if (want == null) return out(s, 503); if (!want.includes('"' + key + '"')) return out(s, 410, '{}'); done.set(key, b.toString()); seen = Date.now(); out(s, 200, '{}'); return say('done'); }
      if (p === 'POST /music/bye') { bye = true; pc = ''; seen = 0; out(s, 200, '{}'); return say('bye'); } out(s, 404, '{}');
    });
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ port: srv.address().port, close() { srv.closeAllConnections(); srv.close(); }, cmd(c, a) {
    if (c === 'want' && a.want !== want) { want = a.want; rev++; [...waits].forEach((f) => f()); } if (c === 'file') files.set(a.key, Buffer.from(a.bytes)); if (c === 'drop') files.delete(a.key); if (c === 'used') done.delete(a.key);
    return Promise.resolve({ on: waits.size > 0 || Date.now() - seen < 3000, bye, state, done: [...done.keys()], text: c === 'take' ? done.get(a.key) || '' : '' });
  } })));
}
function javaDoor(say, classes) {
  const env = Object.assign({}, process.env); delete env.JAVA_TOOL_OPTIONS; delete env._JAVA_OPTIONS;
  const p = spawn('java', ['-Dfile.encoding=UTF-8', '-cp', classes, 'com.signaly.svet.MusicLinkRun'], { stdio: ['pipe', 'pipe', 'inherit'], env }), q = []; let buf = '', port, nf = 0;
  return new Promise((res) => {
    const send = (l) => new Promise((r) => { q.push(r); p.stdin.write(l + '\n'); });
    p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const [c, ...x] = buf.slice(0, i).replace(/\r$/, '').split('\t'); buf = buf.slice(i + 1); const v = x.join('\t'); if (c === 'say') say(v); else if (c === 'ok') q.shift()(v); else if (c === 'port') { port = +v; res(api); } } });
    const api = { get port() { return port; }, close() { p.kill(); }, async cmd(c, a) {
      let text = ''; if (c === 'want') await send('want\t\t' + a.want); if (c === 'file') { const f = path.join(os.tmpdir(), 'svet-part-' + process.pid + '-' + port + '-' + (++nf)); fs.writeFileSync(f, a.bytes); await send('part\t' + a.key + '\t' + f); fs.rmSync(f); } if (c === 'drop' || c === 'used') await send(c + '\t' + a.key); if (c === 'take') text = await send('take\t' + a.key);
      const [on, bye, done, ...st] = (await send('info')).split('\t'); return { on: on === 'true', bye: bye === 'true', done: done ? done.split(',') : [], state: st.join('\t'), text };
    } };
  });
}
// «Wi-Fi» до двери: порт, который можно оборвать
async function createWifi(to) {
  const live = new Set(); let down = false, left = Infinity;
  const wifi = net.createServer((a) => { if (down) { a.destroy(); return; } const b = net.connect(to, '127.0.0.1'), end = () => { a.destroy(); b.destroy(); live.delete(end); }; live.add(end); a.pipe(b); b.on('data', (d) => { left -= d.length; if (left < 0) { left = Infinity; end(); return; } a.write(d); }); b.on('end', () => a.end()); [a, b].forEach((s) => { s.on('error', end); s.on('close', () => { if (s === a) end(); }); }); });
  await new Promise((r) => wifi.listen(0, '127.0.0.1', r));
  return { port: wifi.address().port, cut() { down = true; live.forEach((f) => f()); }, up() { down = false; }, after(n) { left = n; }, close() { live.forEach((f) => f()); wifi.close(); } };
}
async function createPhone(o) {
  o = o || {}; const subs = [], say = (w) => subs.slice().forEach((f) => f(w)), door = await (o.java ? javaDoor(say, o.java) : jsDoor(say)), wifi = await createWifi(door.port);
  return { port: wifi.port, cmd: (c, a) => door.cmd(c, a || {}), onSay: (f) => subs.push(f), net: wifi, close() { wifi.close(); door.close(); } };
}
// страница телефона в малом виде: список, файл по просьбе, готовое — забрать
function page(ph, id) {
  const w = new Map(), got = {}, log = []; let st = null, on = false;
  const push = () => ph.cmd('want', { want: JSON.stringify({ id, name: 'Телефон «' + id + '»', list: [...w].map(([key, x]) => ({ key, name: x.t.name, size: x.t.bytes.length, f: x.f })) }) });
  const look = async () => { const r = await ph.cmd('info'); on = r.on; st = r.state ? JSON.parse(r.state) : null; for (const k of r.done) { const t = await ph.cmd('take', { key: k }); if (w.has(k)) { got[k] = JSON.parse(t.text); w.delete(k); } await ph.cmd('used', { key: k }); await push(); } if (st) for (const [k, x] of w) { const q = st.jobs[k]; if (!q) continue; if (log[log.length - 1] !== q.s) log.push(q.s); if (q.s === 'need' && !x.f) { x.f = 1; await ph.cmd('file', { key: k, bytes: x.wrong || x.t.bytes }); await push(); } else if (/wait|run|done/.test(q.s) && x.f) { x.f = 0; await ph.cmd('drop', { key: k }); await push(); } } };
  let busy = false; const t = setInterval(() => { if (!busy) { busy = true; look().finally(() => { busy = false; }); } }, 25);
  return { got, log, get st() { return st; }, get on() { return on; }, job: (t2) => (st && st.jobs[t2.key]) || {}, want: (t2, o) => { w.set(t2.key, Object.assign({ t: t2, f: 0 }, o)); return push(); }, cancel: (t2) => { w.delete(t2.key); return push(); }, push, stop() { clearInterval(t); } };
}
module.exports = { createPhone, createWifi, page };
