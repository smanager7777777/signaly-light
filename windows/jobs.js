/*
 * jobs.js — ноутбук разбирает треки с телефона (Свет-13). Телефон ждёт у себя (MusicLink.java), ноутбук сам к нему подключается —
 * поэтому Windows ничего не спрашивает про брандмауэр. Чего хочет телефон, знает телефон: он отдаёт весь список, ноутбук его выполняет.
 * Обрыв, перезапуск, повтор — просто новая сверка списка. Готовое лежит на диске (done), копия трека — только до конца разбора.
 *
 *   GET  /music/next?pc=&rev=   висит до 8 с, пока список прежний: 200 {boot, rev, want: {id, name, list: [{key, name, size, f}]}} | 204 | 404 старое приложение | 423 занят другим ноутбуком
 *   GET  /music/file?pc=&key=   сам трек (f = 1 — файл на телефоне приготовлен)
 *   POST /music/state?pc=       {pc: {id, name, ev, fine, why}, jobs: {key: {s, p, w, gpu, n, why}}, own}; s: look | need | load | wait | run | done | bad
 *   POST /music/done?pc=&key=   готовая партитура; 410 — уже не нужна
 *   POST /music/bye?pc=         программу закрывают
 *
 * create({dir(), id(), name(), skill() → {ev, fine, why}, find(key) → партитура|null, run(файл, {key, name}, {progress, cancelled}) → партитура, awake(да|нет), change(state)})
 *   → {meet({ip, port}), own(fn, {note, cancelled}), refresh(), state(), bye(), stop()}
 */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const KEY = /^[a-z0-9]{8,40}$/, MAX = 400e6, KEEP = 300;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function create(o) {
  const T = Object.assign({ gap: 15000, tell: 500, poll: 20000, lost: 800, old: 60000 }, o.times);
  const phones = new Map(), conns = new Map(), jobs = new Map(); // телефон по id; подключение по ip:port; трек по отпечатку
  let stopped = false, leaving = false, cur = null, ownN = 0, ownEnd = 0, seq = 0, timer = null, skill = null, ready = false;
  const room = (n) => { const d = path.join(o.dir(), n); if (!ready) { fs.rmSync(path.join(o.dir(), 'in'), { recursive: true, force: true }); ready = true; } fs.mkdirSync(d, { recursive: true }); return d; }; // копии прошлого запуска — убрать
  const doneFile = (key) => path.join(room('done'), key + '.json');
  const able = async () => { if (!skill) { const s = await o.skill().catch((e) => ({ ev: 0, why: String(e.message || e) })); skill = s; if (!s.ev) setTimeout(() => { if (skill === s) skill = null; }, 60000).unref(); } return skill; };

  // ---------- запрос к телефону ----------
  function ask(c, method, url, x) {
    x = x || {};
    return new Promise((res, rej) => {
      const body = x.body == null ? null : Buffer.from(x.body), q = http.request({ host: c.ip, port: c.port, method, path: url + (url.includes('?') ? '&' : '?') + 'pc=' + encodeURIComponent(o.id()), agent: false, headers: Object.assign({ 'X-Svet': '1' }, body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {}) }, (r) => {
        if (x.to && r.statusCode === 200) { x.to(r, q).then(res, rej); return; }
        let t = ''; r.setEncoding('utf8'); r.on('data', (d) => { t += d; if (t.length > 3e6) q.destroy(new Error('слишком длинно')); }); r.on('end', () => res({ s: r.statusCode, t })); r.on('aborted', () => rej(new Error('обрыв'))); r.on('error', rej);
      });
      q.setTimeout(x.ms || 10000, () => q.destroy(new Error('тишина'))); q.on('error', (e) => { c.live.delete(q); rej(e); }); q.on('close', () => c.live.delete(q)); c.live.add(q); q.end(body || undefined);
    });
  }

  // ---------- подключение: сверять список, пока телефон отвечает ----------
  async function meet(a) {
    const k = a.ip + ':' + a.port; if (stopped || leaving || conns.has(k)) return; const c = { ip: a.ip, port: a.port, k, live: new Set(), said: false }; conns.set(k, c);
    let miss = 0, rev = '', ph = null, rest = 0;
    while (!stopped && !leaving && miss < 3) {
      try {
        await able(); while (c.said !== skill && !leaving && !stopped) { const now = skill, r = await ask(c, 'POST', '/music/state', { body: JSON.stringify(report(null)) }); if (r.s === 404) { rest = T.old; break; } if (r.s === 423) { await sleep(T.gap); await able(); continue; } if (r.s !== 200) throw new Error('ответ ' + r.s); if (!c.said && o.met) o.met(c.ip); c.said = now; changed(); await able(); } if (rest || leaving) break;
        const r = await ask(c, 'GET', '/music/next?rev=' + encodeURIComponent(rev), { ms: T.poll }); miss = 0;
        if (r.s === 423) { c.said = false; await sleep(T.gap); continue; }
        if (r.s === 200) {
          const m = JSON.parse(r.t), id = String(m.want.id || k).slice(0, 60); rev = String(m.rev);
          ph = phones.get(id); if (!ph) phones.set(id, ph = { id, want: new Map(), sent: new Set() });
          ph.name = String(m.want.name || 'телефон').slice(0, 60); ph.c = c; if (ph.boot !== m.boot) { ph.boot = m.boot; ph.sent.clear(); } c.ph = ph;
          sync(ph, m.want.list);
        } else if (r.s !== 204) throw new Error('ответ ' + r.s);
        if (ph) act(ph);
      } catch (e) { miss++; c.said = false; if (!stopped) await sleep(T.lost * miss); }
    }
    if (rest && !stopped) await sleep(rest);
    conns.delete(k); if (ph && ph.c === c) { ph.c = null; } changed();
  }

  // ---------- список телефона → треки ----------
  function sync(ph, list) {
    const want = new Map(); (Array.isArray(list) ? list.slice(0, 5000) : []).forEach((x) => { if (x && KEY.test(x.key) && !(x.size > MAX)) want.set(x.key, { name: String(x.name || 'трек').slice(0, 200), size: x.size | 0, f: !!x.f }); });
    ph.want = want; [...ph.sent].forEach((k) => { if (!want.has(k)) ph.sent.delete(k); });
    want.forEach((x, key) => { if (jobs.has(key)) return; const j = { key, name: x.name, st: 'look', p: 0, w: '', gpu: false, why: '', file: '', tries: 0, stop: false }; jobs.set(key, j); look(j); });
    jobs.forEach((j) => { if (![...phones.values()].some((p) => p.want.has(j.key))) drop(j); }); // никому не нужен — отменён
    changed();
  }
  function drop(j) { if (jobs.get(j.key) === j) jobs.delete(j.key); j.stop = true; if (j.load) j.load.destroy(new Error('отменено')); if (j !== cur) wipe(j); }
  function wipe(j) { const f = j.file; j.file = ''; if (f) fs.rm(f, { force: true }, () => {}); }
  const good = (s, key) => !!s && s.key === key && s.engine === 'ai' && s.ev >= skill.ev;
  // уже разобран на этом ноутбуке: треки с телефона — в done, свои — в библиотеке программы
  async function look(j) {
    let s = null; await able();
    try { s = JSON.parse(await fs.promises.readFile(doneFile(j.key), 'utf8')); } catch (e) { s = null; }
    if (!good(s, j.key)) { s = await o.find(j.key).catch(() => null); if (good(s, j.key)) save(j.key, s); else s = null; }
    if (jobs.get(j.key) !== j) return;
    if (s) j.st = 'done'; else if (!skill.ev) { j.st = 'bad'; j.why = skill.why || 'нейросеть не запустилась'; } else j.st = 'need';
    changed(); actAll();
  }
  // правки человека не едут: на телефоне остаются его собственные
  function save(key, s) {
    s.edits = []; const f = doneFile(key), t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(s)); fs.renameSync(t, f);
    const d = room('done'), l = fs.readdirSync(d).filter((n) => n.endsWith('.json')); if (l.length > KEEP) l.map((n) => ({ n, t: fs.statSync(path.join(d, n)).mtimeMs })).sort((a, b) => a.t - b.t).slice(0, l.length - KEEP).forEach((x) => fs.rmSync(path.join(d, x.n), { force: true }));
  }

  // ---------- отдать готовое, забрать следующий файл ----------
  const actAll = () => phones.forEach((p) => { act(p); });
  async function act(ph) {
    if (ph.busy) { ph.more = true; return; } ph.busy = true;
    try {
      do {
        ph.more = false;
        for (const key of [...ph.want.keys()]) {
          const j = jobs.get(key); if (!ph.c || !j || j.st !== 'done' || ph.sent.has(key)) continue;
          const r = await ask(ph.c, 'POST', '/music/done?key=' + key, { body: await fs.promises.readFile(doneFile(key)), ms: 30000 });
          if (r.s === 200 || r.s === 410) ph.sent.add(key); else throw new Error('ответ ' + r.s);
        }
        const next = [...ph.want].find(([key, x]) => { const j = jobs.get(key); return x.f && j && j.st === 'need'; });
        if (next && ph.c) { await load(ph, jobs.get(next[0]), next[1]); ph.more = true; }
      } while (ph.more && ph.c && !stopped); ph.fails = 0;
    } catch (e) { ph.fails = Math.min(8, (ph.fails || 0) + 1); setTimeout(() => { if (ph.c && !stopped) act(ph); }, T.lost * ph.fails); /* связи нет совсем — доделает сверка после переподключения */ } finally { ph.busy = false; tell(ph); }
  }
  async function load(ph, j, x) {
    const f = path.join(room('in'), j.key + '-' + (++seq) + '.trk'); j.st = 'load'; j.p = 0; changed();
    try {
      await ask(ph.c, 'GET', '/music/file?key=' + j.key, { ms: 10000, to: (r, q) => new Promise((res, rej) => {
        j.load = q; const len = +r.headers['content-length'] || 0; if (len <= 0 || len > MAX) { q.destroy(); rej(new Error('размер')); return; }
        const h = crypto.createHash('sha256'), out = fs.createWriteStream(f); let n = 0;
        const bad = (e) => { out.destroy(); q.destroy(); rej(e); };
        r.on('data', (d) => { n += d.length; h.update(d); j.p = n / len; tellAll(); }); r.on('aborted', () => bad(new Error('обрыв'))); r.on('error', bad); q.on('error', bad); out.on('error', (e) => bad(Object.assign(new Error(e.code === 'ENOSPC' ? 'на диске ноутбука нет места' : e.message), { mine: true })));
        r.pipe(out); out.on('finish', () => { const sum = h.digest('hex').slice(0, 20); if (n !== len || (j.key.length === 20 && sum !== j.key)) bad(Object.assign(new Error('файл передан с ошибкой'), { mine: ++j.tries > 2 })); else res({ s: 200 }); });
      }) }).then((r) => { if (r.s !== 200) throw new Error('ответ ' + r.s); });
      j.load = null; if (jobs.get(j.key) !== j) { fs.rm(f, { force: true }, () => {}); return; }
      j.file = f; j.st = 'wait'; j.p = 0; changed(); pump();
    } catch (e) {
      j.load = null; fs.rm(f, { force: true }, () => {}); if (jobs.get(j.key) !== j) return;
      if (e.mine) { j.st = 'bad'; j.why = e.message; } else j.st = 'need'; j.p = 0; changed(); if (!e.mine) throw e;
    }
  }

  // ---------- разбор: по одному, свой — раньше ----------
  function pick() { for (const p of phones.values()) for (const key of p.want.keys()) { const j = jobs.get(key); if (j && j.st === 'wait') return j; } return null; }
  function pump() {
    clearTimeout(timer); if (cur || stopped || ownN) return; const j = pick(); if (!j) return;
    const w = ownEnd ? ownEnd + T.gap - Date.now() : 0; if (w > 0) { timer = setTimeout(pump, w + 5); return; } // между своими треками телефон не вклинивается
    run(j);
  }
  async function run(j) {
    let end; cur = j; j.end = new Promise((r) => { end = r; }); j.st = 'run'; j.p = 0; j.w = 'Читаю файл'; if (o.awake) o.awake(true); changed();
    try {
      const s = await o.run(j.file, { key: j.key, name: j.name }, { cancelled: () => j.stop, progress: (p, w, gpu) => { j.p = p; j.w = w || j.w; j.gpu = !!gpu; tellAll(); } });
      if (!j.stop) { if (!s || s.key !== j.key) throw new Error('пустой ответ'); save(j.key, s); j.st = 'done'; }
    } catch (e) { if (!j.stop) { j.st = 'bad'; j.why = String(e.message || e).slice(0, 160); } }
    wipe(j); cur = null; if (o.awake) o.awake(false); end(); changed(); actAll(); setTimeout(pump, 0);
  }
  // свой разбор: ждёт, только если трек с телефона уже начат
  async function own(fn, h) {
    ownN++; changed();
    try { while (cur) { h.note(cur); await Promise.race([cur.end, sleep(300)]); if (h.cancelled()) throw Object.assign(new Error('отменено'), { cancelled: true }); } return await fn(); } finally { ownN--; ownEnd = Date.now(); changed(); pump(); }
  }

  // ---------- рассказать телефону и программе ----------
  function report(ph) {
    const out = {}; let n = 0; const line = []; for (const p of phones.values()) p.want.forEach((x, k) => { const j = jobs.get(k); if (j && j.st === 'wait' && !line.includes(j)) line.push(j); });
    if (ph) ph.want.forEach((x, key) => { const j = jobs.get(key); if (!j) return; const q = out[key] = { s: j.st }; if (j.st === 'run' || j.st === 'load') { q.p = Math.round(j.p * 1000) / 1000; if (j.w) q.w = j.w; if (j.gpu) q.gpu = 1; } if (j.st === 'wait') { n = line.indexOf(j) + (cur ? 1 : 0); q.n = n; } if (j.why) q.why = j.why; });
    return { pc: Object.assign({ id: o.id(), name: o.name() }, skill || { ev: 0 }), jobs: out, own: ownN > 0 };
  }
  function tell(ph) { // не чаще двух раз в секунду, последнее — всегда
    if (!ph.c || ph.tt || stopped || leaving) return; ph.tt = setTimeout(async () => { ph.tt = 0; const c = ph.c; if (!c || leaving) return; try { await ask(c, 'POST', '/music/state', { body: JSON.stringify(report(ph)), ms: 5000 }); } catch (e) { /* скажет в следующий раз */ } }, T.tell);
  }
  let ct = 0; const state = () => { const l = [...jobs.values()], who = (j) => ([...phones.values()].find((p) => p.want.has(j.key)) || {}).name || 'телефон'; return { phones: [...phones.values()].filter((p) => p.c).map((p) => p.name), on: [...conns.values()].filter((c) => c.said).length, job: cur && !cur.stop ? { name: cur.name, phone: who(cur), p: cur.p, w: cur.w } : null, left: l.filter((j) => j !== cur && /need|load|wait/.test(j.st)).length, own: ownN > 0 }; };
  function tellAll() { phones.forEach(tell); if (!ct && o.change) ct = setTimeout(() => { ct = 0; if (!stopped) o.change(state()); }, 300); }
  const changed = tellAll;
  return {
    meet, own, state, live: () => [...conns.values()].some((c) => c.said),
    async refresh() { skill = null; await able(); conns.forEach((c) => { if (!c.ph) ask(c, 'POST', '/music/state', { body: JSON.stringify(report(null)) }).catch(() => {}); }); jobs.forEach((j) => { if (j.st === 'bad' || (j.st === 'done' && ![...phones.values()].some((p) => p.sent.has(j.key)))) { j.st = 'look'; j.why = ''; look(j); } }); changed(); },
    async bye() { leaving = true; const l = [...conns.values()].filter((c) => c.said); await Promise.all(l.map((c) => ask(c, 'POST', '/music/bye', { ms: 400 }).catch(() => {}))); return l.length; },
    stop() { stopped = true; clearTimeout(timer); clearTimeout(ct); phones.forEach((p) => clearTimeout(p.tt)); if (cur) cur.stop = true; conns.forEach((c) => c.live.forEach((q) => q.destroy())); try { fs.rmSync(path.join(o.dir(), 'in'), { recursive: true, force: true }); } catch (e) { /* уберёт следующий запуск */ } },
  };
}
module.exports = { create };
