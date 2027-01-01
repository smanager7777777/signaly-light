/*
 * say.js — голос помощника в программе (главный процесс): настройки, файлы голоса автора, готовые фразы, очередь. Считает say-proc.js.
 * Модели — файл «Голос помощника» (golos-pomoshchnik). Голос автора — её .pth и .index: копируются в данные программы (golos/) и никуда не отправляются.
 * Настройки одни для компьютера и телефона (телефон меняет их по сети, link.js); у женского и мужского исходного голоса — свои. Фраза хранится готовой, пока не поменялись настройки, файлы или модели.
 * create({root, dir() — папка моделей или null, conf(), setConf(x), fork(), idle(), changed()}) →
 *   {has, info, set(правка, когда), say(текст, {look — с измерениями для отчёта, plain — без RVC}), attach([пути]), detach('index'|всё), mine(запись 16 кГц), tune(ход), common(ключ, [фразы]), remote(просьба телефона), warm, drop, dispose}
 * Ответ звучит по мере счёта (Свет-20): say(текст, {list: [предложения], flow: true, here(кусок) — сказать на компьютере}) → первый кусок {flow: номер | 0 — это всё, pcm, sr, sec, ms}; дальше more(номер) → {pcm, last}, пока не last; hush(номер) — не нужен.
 *   Начало предложения придерживается, только если компьютер считает медленнее, чем звучит: чтобы внутри него не было пауз. ahead() → {add(предложение), drop()} — считать, пока беседа ещё договаривает: тот же ответ потом подхватит say. calm() — телефон или страница скоро спросят: приготовить модели.
 * ways() — «Проверить» (С-194): процессор с разным числом потоков и видеокарта, одна и рядом с беседой; что быстрее и верно, помнится в настройках (fast), пока не сменились карта, драйвер или движок. o.cards(), o.key(), o.llm() — карты, их отпечаток, скорость беседы.
 */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
// «Евгений» не взят: 84 Гц — слишком низко, после превращения в женский голос распознавание теряет до половины слов (мера Свет-15)
const VOICES = { f: { xenia: 'Ксения', kseniya: 'Ксения, звонче', baya: 'Байя' }, m: { aidar: 'Айдар' } }, F0 = ['rmvpe', 'crepe', 'simple'];
const RVC = { pitch: 0, search: 0.75, protect: 0.33, env: 1, f0: 'rmvpe' }, DEF = { on: true, who: 'f', f: Object.assign({ name: 'xenia', rate: 1 }, RVC), m: Object.assign({ name: 'aidar', rate: 1 }, RVC, { pitch: 9 }) };
const lim = (v, a, b, d, k) => (v == null || !isFinite(+v) ? d : Math.round(Math.min(b, Math.max(a, +v)) * k) / k);
// только допустимые значения; чего нет — по умолчанию
function norm(x) { x = x || {}; const one = (g) => { const s = x[g] || {}, d = DEF[g]; return { name: VOICES[g][s.name] ? s.name : d.name, rate: lim(s.rate, 0.6, 1.6, d.rate, 100), pitch: lim(s.pitch, -24, 24, d.pitch, 2), search: lim(s.search, 0, 1, d.search, 100), protect: lim(s.protect, 0, 0.5, d.protect, 100), env: lim(s.env, 0, 1, d.env, 100), f0: F0.includes(s.f0) ? s.f0 : d.f0 }; }; return { on: x.on !== false, who: x.who === 'm' ? 'm' : 'f', f: one('f'), m: one('m') }; }
const merge = (a, b) => { const o = norm(a); return b && typeof b === 'object' ? norm(Object.assign({}, o, b, { f: Object.assign({}, o.f, b.f), m: Object.assign({}, o.m, b.m) })) : o; };
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20), same = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }, oops = (t) => Object.assign(new Error(t), { say: true });
const NO = 'Нет файла «Голос помощника»', TRY = 'Сегодня вечером будет тихо и тепло, а свет станет мягче.', KEEP = 1500;

function create(o) {
  const at = (n) => path.join(o.root, n), wait = new Map(), line = [], lists = {}; let p = null, n = 0, busy = null, idle = null, soon = null, err = '', opened = '', nf = 0, loud = {}, pace = 0, fresh = true, note = '', testing = false; const flows = new Map(), GONE = 'отменено';
  const cfg = () => { const c = o.conf() || {}; return { set: norm(c.set), at: c.at || 0, files: c.files || {}, me: c.me || null, like: c.like == null ? null : c.like }; }, keep = (x) => { o.setConf(Object.assign({}, o.conf(), x)); if (o.changed) o.changed(); };
  const has = () => !!o.dir(), own = () => { const f = cfg().files; return f.pth && fs.existsSync(at(f.pth.file)) ? f : {}; };
  // от чего зависит звук
  const stamp = (set) => { const s = norm(set || cfg().set), g = s[s.who], f = s.on ? own() : {}; return hash(JSON.stringify([3, g.name, g.rate, f.pth ? [g.pitch, g.search, g.protect, g.env, g.f0, f.pth.sha, f.index && f.index.sha] : 0, o.dir()])); };
  function proc() {
    if (p) return p; const q = p = o.fork(); opened = ''; fresh = true; q.on('message', (m) => { const w = wait.get(m.id); if (m.part) { if (w && w.on) w.on(m.part); return; } if ('note' in m) { note = m.note; return; } if (m.lost) { giveUp(m.lost); return; } wait.delete(m.id); if (w) { if ('ok' in m) w.res(m.ok); else w.rej(Object.assign(new Error(m.err), { say: m.say })); } });
    q.on('exit', (c) => { if (p === q && c && !testing && busy && plan().way) giveUp('процесс голоса остановился (' + c + ')'); if (p === q) { p = null; opened = ''; } wait.forEach((w, id) => { if (w.q === q) { wait.delete(id); w.rej(new Error('процесс голоса остановился (' + c + ')')); } }); }); return q;
  }
  // каким способом считать: проверенным на этой машине; не проверяли или что-то сменилось — процессор, как раньше
  const fast = () => { const x = (o.conf() || {}).fast; return x && x.key === (o.key ? o.key() : '') ? x : null; }, plan = () => { const x = fast(); return (x && x.plan) || {}; };
  function giveUp(why) { const x = fast(); if (!x || !x.plan.way) return; const { threads, prio } = x.plan; o.setConf(Object.assign({}, o.conf(), { fast: Object.assign({}, x, { plan: { threads, prio }, why: 'видеокарта подвела: ' + why }) })); opened = ''; if (o.changed) o.changed(); }
  async function ways() {
    if (!has()) throw oops(NO); if (!own().pth) throw oops('Сначала подключите файл вашего голоса (.pth): меряется он.'); const cards = o.cards ? await o.cards() : [], skip = {}; testing = true;
    try { return await job(async () => {
      let r = null; for (let k = 0; !r; k++) { note = ''; opened = ''; try { await open(Object.assign({}, cfg().set, { on: true })); r = await ask({ cmd: 'ways', cards, skip }); } catch (e) { if (!note || k > 5) throw e; skip[note] = 'процесс голоса остановился'; } }
      let g = r.best, why = '', t1 = 0, t2 = 0; const c = r.cpu, plan1 = { threads: c.threads, prio: c.prio };
      if (g) { if (o.llm) t1 = await o.llm().catch(() => 0); const h = ask({ cmd: 'hold', way: g }); h.catch(() => {}); await new Promise((q) => setTimeout(q, o.wait == null ? 1500 : 5)); if (t1) t2 = await o.llm().catch(() => 0); if (p) p.postMessage({ cmd: 'free' }); try { g.busy = (await h).busy; } catch (e) { why = 'рядом с беседой не поместилась: ' + e.message; } if (!why && t1 && t2 < t1 * 0.85) why = 'беседа рядом с ней медленнее: ' + Math.round(t2) + ' против ' + Math.round(t1) + ' кусочков в секунду'; if (!why && !(g.busy < c.ms * 0.8)) why = 'рядом с беседой не быстрее процессора'; if (!why) Object.assign(plan1, { way: g.way, card: g.card, name: g.name }); }
      else why = !cards.length ? 'видеокарт не нашлось' : 'не быстрее процессора или считает неверно'; if (p) await ask({ cmd: 'done' }).catch(() => {}); opened = ''; pace = 0;
      const x = { key: o.key ? o.key() : '', at: Date.now(), rows: r.rows, cpu: c, busy: g ? g.busy : 0, llm: [Math.round(t1), Math.round(t2)], plan: plan1, why }; o.setConf(Object.assign({}, o.conf(), { fast: x })); if (o.changed) o.changed(); return x;
    }, true); } finally { testing = false; note = ''; }
  }
  const ask = (m, on) => new Promise((res, rej) => { const id = ++n, q = proc(); wait.set(id, { res, rej, q, on }); if (busy) busy.id = id; q.postMessage(Object.assign({ id }, m)); }), quit = (j) => { if (j && j.id && p) p.postMessage({ cmd: 'stop', of: j.id }); };
  async function open(set) { if ((o.conf() || {}).fast && o.cards) await o.cards(); /* без списка карт не понять, та ли это машина */ const f = set.on ? own() : {}, m = { cmd: 'open', dir: o.dir(), pth: f.pth && at(f.pth.file), index: f.index && at(f.index.file), stamp: f.pth && f.pth.sha + (f.index ? f.index.sha : ''), way: plan() }, k = JSON.stringify(m); if (k !== opened || !p) { await ask(m); opened = k; } return !!f.pth; }
  // работа — по одной; сказать сейчас — вперёд фраз, которые готовятся впрок
  const job = (fn, first) => new Promise((res, rej) => { const j = { fn, res, rej, first }, k = first ? line.findIndex((q) => !q.first) : -1; if (k < 0) line.push(j); else line.splice(k, 0, j); if (first && busy && !busy.first) quit(busy); /* фраза впрок уступает: её посчитают потом */ pump(); });
  async function pump() { if (busy || !line.length) return; const j = busy = line.shift(); clearTimeout(idle); try { j.res(await j.fn()); } catch (e) { j.rej(e); } busy = null; clearTimeout(idle); idle = setTimeout(() => { if (p && !busy) p.kill(); }, 4 * 60000); pump(); } // модели занимают до 2,5 ГБ памяти — без дела не держать, частые фразы лежат готовыми
  // ---------- готовые фразы ----------
  const fileOf = (st, t) => path.join(at('ready'), st, hash(t) + '.pcm'), tidy = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, 600);
  function ready(st, t) { try { const b = fs.readFileSync(fileOf(st, t)), sr = b.readUInt32LE(0), n = b.readUInt32LE(4); return n && b.length === 8 + n * 2 ? { pcm: b.subarray(8), sr, sec: n / sr, ready: true } : null; } catch (e) { return null; } }
  // без переименования: антивирус Windows держит новый файл; недописанный узнаётся по длине
  function store(st, t, pcm, sr) { try { const f = fileOf(st, t), h = Buffer.alloc(8); h.writeUInt32LE(sr); h.writeUInt32LE(pcm.length >> 1, 4); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.concat([h, pcm])); } catch (e) { /* диск полон — фраза просто не сохранится */ } }
  function make(t, set, look, first) {
    const st = stamp(set), old = !look && ready(st, t); if (old) return Promise.resolve(old);
    return job(async () => {
      const again = !look && ready(st, t); if (again) return again; const s = norm(set), g = s[s.who], mine = await open(s), r = await ask({ cmd: 'say', text: t, look: !!look, set: { name: g.name, rate: g.rate, rvc: mine ? { pitch: g.pitch, search: g.search, protect: g.protect, env: g.env, f0: g.f0 } : null } });
      const x = { pcm: Buffer.from(r.pcm.buffer, r.pcm.byteOffset, r.pcm.byteLength), sr: r.sr, sec: r.sec, ms: r.ms, f0: r.f0, text: r.text, mine, like: likeOf(r.id) }; learn(st, r); err = ''; if (t.length <= 160 && r.sec < 20) store(st, t, x.pcm, x.sr); return x;
    }, first).catch((e) => { if (e.message !== GONE) err = e.message; throw e; });
  }
  // ---------- звук по мере счёта ----------
  const rvcOf = (g) => ({ pitch: g.pitch, search: g.search, protect: g.protect, env: g.env, f0: g.f0 }), wake = (f) => { const w = f.wait; f.wait = null; if (w) w(); }, tick = (f) => new Promise((r) => { const old = f.wait; f.wait = () => { if (old) old(); r(); }; });
  function put(f, x) { f.sr = x.sr; f.made += x.pcm.length / 2 / x.sr; f.got.push(x.pcm); if (f.here) while (f.got.length) tell(f, f.got.shift()); wake(f); }
  const tell = (f, pcm, last) => { try { f.env = (f.env || '') + (f.here({ id: f.id, pcm: pcm || Buffer.alloc(0), sr: f.sr, sec: pcm ? pcm.length / 2 / f.sr : 0, last: !!last }) || ''); } catch (e) { f.err = e; stop(f); } };
  const learn = (st, r) => { if (r.k && r.sec > 0.8) loud[st] = loud[st] ? loud[st] * 0.7 + r.k * 0.3 : r.k; if (r.ms && r.ms.all > 50 && r.sec > 1 && !fresh) { const v = r.sec * 1000 / r.ms.all; pace = pace ? pace * 0.6 + v * 0.4 : v; } fresh = false; }, likeOf = (id) => { const me = cfg().me; return id && me && me.id ? +same(id, me.id).toFixed(3) : null; };
  function start(list, set, look) { const f = { id: ++nf, list, set, look: !!look, res: null, st: stamp(set), k: 0, got: [], made: 0, sr: 48000, open: false, last: false, dead: false, err: null, wait: null, here: null, ms: { t: Date.now() }, at: Date.now() }; flows.set(f.id, f); flows.forEach((q) => { if (q !== f && Date.now() - q.at > 60000) stop(q); }); work(f).catch((e) => { f.err = e; }).then(() => { f.last = true; if (f.here && !f.dead) tell(f, null, true); wake(f); }); return f; }
  function stop(f) { if (!f || f.dead) return; f.dead = true; flows.delete(f.id); quit(f.job); wake(f); }
  async function work(f) {
    for (; !f.dead; f.k++) {
      while (f.k >= f.list.length && f.open && !f.dead) await tick(f); if (f.dead || f.k >= f.list.length) return; const t = f.list[f.k], gap = () => { if (f.made) put(f, { pcm: Buffer.alloc(2 * Math.round(f.sr * 0.16)), sr: f.sr }); }, old = !f.look && ready(f.st, t); if (old) { gap(); put(f, old); if (!f.ms.first) f.ms.first = Date.now() - f.ms.t; continue; }
      const t0 = Date.now(), all = [], pend = []; let one = false, step = null, have = 0;
      // считает медленнее, чем звучит, — предложение начинается, когда посчитанного хватит договорить его без пауз; быстрый компьютер отдаёт первый кусок сразу
      const need = () => { if (!pace || pace >= 1.15) return 0; const all1 = t.length * 0.066 / f.set[f.set.who].rate, slack = f.told ? Math.max(0, f.made - (Date.now() - f.told) / 1000) : 0; return all1 - pace * 0.9 * (all1 + slack); }; const got = (x) => { if (f.dead) return; const b = Buffer.from(x.pcm.buffer, x.pcm.byteOffset, x.pcm.byteLength); if (!b.length) return; if (!one) { one = true; f.sr = x.sr; gap(); if (!f.ms.first) f.ms.first = Date.now() - f.ms.t; if (step) f.ms.steps = step = Object.assign({}, x.ms, step); } all.push(b); have += b.length / 2 / x.sr; pend.push({ pcm: b, sr: x.sr }); if (x.end || have >= need()) pend.splice(0).forEach((q) => put(f, q)); };
      const r = await job(async () => { f.job = busy; if (f.dead) throw new Error(GONE); const w = Date.now() - t0, g = f.set[f.set.who], mine = await open(f.set), op = Date.now() - t0 - w, go = () => ask({ cmd: 'say', parts: true, look: f.look, text: t, k: loud[f.st] || 0, set: { name: g.name, rate: g.rate, rvc: mine ? rvcOf(g) : null } }, got); if (!f.ms.steps) { f.ms.steps = { wait: w, open: op }; step = f.ms.steps; } const a = await go().catch(async (e) => { if (one || f.dead || !/остановился/.test(e.message)) throw e; await open(f.set); return go(); }); /* процесс упал, а звука ещё не было — сразу ещё раз */ if (step) f.ms.steps = Object.assign({}, a.ms, step); step = null; return a; }, true).catch((e) => { if (e.message !== GONE) err = e.message; throw e; });
      if (f.dead) return; got({ pcm: r.pcm, sr: r.sr, end: true }); pend.splice(0).forEach((q) => put(f, q)); err = ''; learn(f.st, r); if (f.look) f.res = { sec: r.sec, ms: Object.assign({}, r.ms, { open: f.ms.steps.open, wait: f.ms.steps.wait }), f0: r.f0, text: r.text, like: likeOf(r.id) }; else if (t.length <= 160 && r.sec < 20) store(f.st, t, Buffer.concat(all), r.sr);
    }
  }
  async function take(f, first) { f.at = Date.now(); while (!f.dead && !f.last && (f.here ? (first ? !f.made : !f.env) : !f.got.length)) await tick(f); if (!f.last) await new Promise((r) => setImmediate(r)); /* это и был последний кусок — сказать сразу */ if (f.dead) throw new Error(GONE); if (f.err && (first ? !f.made : true) && !f.got.length && !f.env) { flows.delete(f.id); if (first) throw f.err; } const pcm = Buffer.concat(f.got.splice(0)), end = f.last && !f.got.length; if (end) flows.delete(f.id); const x = { flow: end ? 0 : f.id, last: end, sr: f.sr, sec: pcm.length / 2 / f.sr }; if (!f.told) f.told = Date.now(); x.left = Math.max(0, Math.round(f.made * 1000 - (Date.now() - f.told))); if (f.here) { x.env = f.env || ''; f.env = ''; x.sec = f.made; } else x.pcm = pcm; if (end && f.err) x.err = f.err.message; if (end && f.res) x.res = f.res; return x; }
  let auto = null; // ответ, который считается, пока беседа договаривает
  async function speak(list, set, x) {
    const t0 = Date.now(), a = auto; auto = null; let f = null; if (a && !(x && x.look) && !a.dead && !a.err && a.st === stamp(set) && a.list.length <= list.length && a.list.every((t, i) => t === list[i])) { f = a; f.list = list; f.open = false; wake(f); } else { stop(a); f = start(list, set, x && x.look); } const who = (x && x.who) || 'pc'; flows.forEach((q) => { if (q !== f && q.who === who) stop(q); }); f.who = who; /* говорит одно место — одно за раз: прежнее уже не нужно */
    if (x && x.here) { f.here = x.here; while (f.got.length) tell(f, f.got.shift()); if (f.last) tell(f, null, true); if (f.err) throw f.err; } const r = await take(f, true); err = ''; return Object.assign(r, { mine: f.set.on && !!own().pth, ms: Object.assign({}, f.ms.steps, { first: f.ms.first, early: f === a ? t0 - f.ms.t : 0, took: Date.now() - t0, pace: +pace.toFixed(2) }) });
  }
  // частые фразы — заранее, когда программа не занята; от прежних настроек — удаляются; от батареи — ждут зарядки (С-224)
  let rest = false;
  const all = () => [...new Set(Object.values(lists).flat())], left = () => { const st = stamp(); return all().filter((t) => !fs.existsSync(fileOf(st, t))).length; };
  function clean(st) { try { for (const d of fs.readdirSync(at('ready'))) if (d !== st) fs.rmSync(path.join(at('ready'), d), { recursive: true, force: true }); const w = new Set(all().map((t) => hash(t) + '.pcm')), l = fs.readdirSync(path.join(at('ready'), st)).filter((f) => !w.has(f)).map((f) => ({ f: path.join(at('ready'), st, f), t: 0 })); if (l.length > KEEP) { l.forEach((x) => { x.t = fs.statSync(x.f).mtimeMs; }); l.sort((a, b) => a.t - b.t).slice(0, l.length - KEEP).forEach((x) => fs.rmSync(x.f, { force: true })); } } catch (e) { /* ещё ничего не готово */ } }
  function prepare(ms) {
    clearTimeout(soon); soon = setTimeout(async () => {
      if (!has()) return; const st = stamp(); clean(st); for (const t of all()) { if (fs.existsSync(fileOf(st, t))) continue; if (o.battery && o.battery()) { if (!rest) { rest = true; if (o.changed) o.changed(); } return prepare(o.wait == null ? 30000 : 10); } if (rest) { rest = false; if (o.changed) o.changed(); } if (busy || line.length || (o.idle && !o.idle())) return prepare(o.wait == null ? 5000 : 10); const my = soon; try { await make(t, cfg().set, false, false); } catch (e) { if (e.message === GONE && p) return prepare(o.wait == null ? 5000 : 10); if (o.changed) o.changed(); return; } if (my !== soon || st !== stamp()) return; await new Promise((r) => setTimeout(r, o.gap == null ? 200 : o.gap)); if (my !== soon) return; } if (o.changed) o.changed();
    }, ms == null ? (o.wait == null ? 4000 : o.wait) : ms);
  }
  async function drop() { clearTimeout(soon); flows.forEach(stop); line.splice(0).forEach((j) => j.rej(new Error('отменено'))); const q = p; p = null; opened = ''; if (q) await Promise.race([new Promise((r) => { q.once('exit', r); q.kill(); }), new Promise((r) => setTimeout(r, 3000))]); }
  const file = (f) => f && { name: f.name, sr: f.sr, version: f.version, epoch: f.epoch, embedder: f.embedder, voice: f.voice, mb: f.mb, n: f.n };
  const api = {
    has, norm, drop, stamp: () => stamp(), 
    // открыли голос — загрузить модели, пока человек говорит: первая фраза не ждёт
    warm() { if (!has() || p || busy) return; job(async () => { const s = cfg().set, g = s[s.who], v = await open(s); await ask({ cmd: 'say', text: 'Большой замок.', set: { name: g.name, rate: 1, rvc: v ? rvcOf(g) : null } }); }, true).catch((e) => { err = e.message; }); }, ready: (t) => !!ready(stamp(), tidy(t)),
    info() { const c = cfg(), f = own(); return { has: has(), stamp: has() ? stamp() : '', set: c.set, at: c.at, def: norm(null), voices: VOICES, files: { pth: file(f.pth), index: file(f.index) }, me: c.me && { f0: c.me.f0, at: c.me.at, id: !!c.me.id }, like: c.like, common: all().length, left: has() ? left() : all().length, rest: rest && !!(o.battery && o.battery()), err, fast: fast() }; },
    // when — когда поменяли на телефоне: правка старше здешней не затирает её
    set(x, when) { const c = cfg(); if (when && when < c.at) return api.info(); keep({ set: merge(c.set, x), at: when || Date.now(), like: null }); prepare(); return api.info(); },
    common(key, l) { lists[key] = (Array.isArray(l) ? l : []).map(tidy).filter(Boolean).slice(0, 400); prepare(); return api.info(); },
    ways,
    // беседа ещё пишет ответ — готовые предложения уже считаются
    ahead() { if (!has()) return null; stop(auto); let f = null; const s = cfg().set; return { add(t) { t = tidy(t); if (!t || (f && (f.dead || !f.open))) return; if (!f) { f = auto = start([t], s); f.open = true; } else { f.list = f.list.concat(t); wake(f); } }, drop() { if (f && f.open) { if (auto === f) auto = null; stop(f); } } }; },
    async more(id) { const f = flows.get(+id); if (!f) throw new Error(GONE); return take(f, false); }, hush(id) { stop(flows.get(+id)); return {}; },
    async say(t, x) { if (x && x.flow) { const l = (Array.isArray(x.list) && !x.look ? x.list : [t]).slice(0, 40).map(tidy).filter(Boolean); if (!l.length) throw oops('Нечего произносить'); if (!has()) throw oops(NO); return speak(l, x.plain ? merge(cfg().set, { on: false }) : cfg().set, x); } t = tidy(t); if (!t) throw oops('Нечего произносить'); if (!has()) throw oops(NO); const s = cfg().set; return make(t, x && x.plain ? merge(s, { on: false }) : s, x && x.look, true); },
    async attach(paths) {
      const by = {}; for (const q of paths) { const e = path.extname(q).toLowerCase().slice(1); if (e !== 'pth' && e !== 'index') throw oops('«' + path.basename(q) + '» — не .pth и не .index'); by[e] = q; } const old = own(); if (!by.pth && !by.index) throw oops('Файлы не выбраны'); if (!by.pth && !old.pth) throw oops('Сначала подключите файл .pth: .index работает только вместе с ним');
      const r = await job(() => ask({ cmd: 'look', pth: by.pth, index: by.index }), true), v = r.pth || old.pth; if (r.index && r.index.d !== v.dim) throw oops('Файл .index от другого голоса или другой версии RVC: у него ' + r.index.d + ' черт, а у .pth — ' + v.dim);
      await drop(); fs.mkdirSync(o.root, { recursive: true }); const files = r.pth ? {} : Object.assign({}, old); for (const k of ['pth', 'index']) if (r[k]) { const to = 'moy-golos.' + k; if (path.resolve(by[k]) !== at(to)) { fs.rmSync(at(to), { force: true, maxRetries: 5, retryDelay: 200 }); await fs.promises.copyFile(by[k], at(to)); } files[k] = Object.assign({ name: path.basename(by[k]), file: to }, r[k]); }
      if (!files.index) fs.rmSync(at('moy-golos.index'), { force: true }); keep({ files, like: null }); prepare(); return api.info();
    },
    async detach(what) { await drop(); const f = Object.assign({}, cfg().files); for (const k of what === 'index' ? ['index'] : ['pth', 'index']) { fs.rmSync(at('moy-golos.' + k), { force: true }); delete f[k]; } keep({ files: f, like: null }); prepare(); return api.info(); },
    // запись автора: высота голоса и отпечаток — для подбора и отчёта; сама запись не хранится
    async mine(x) { if (!has()) throw oops(NO); const r = await job(async () => { await open(cfg().set); return ask({ cmd: 'mine', x }); }, true); if (!(r.f0 > 50) || r.voiced < 0.15) throw oops('Голоса почти не слышно — запишите ещё раз, ближе к микрофону'); keep({ me: { f0: r.f0, at: Date.now(), id: r.id }, like: null }); return api.info(); },
    // подобрать: высота — по записи, потом исходный голос и поправка высоты — где больше сходства (сила черт на сходство почти не влияет, а при 100 % слова мажутся — мера Свет-15)
    async tune(step) {
      const c = cfg(), g = c.set.who, names = Object.keys(VOICES[g]), out = []; if (!has()) throw oops(NO); if (!own().pth) throw oops('Сначала подключите файл .pth'); if (!c.me) throw oops('Сначала запишите свой голос'); let k = 0; const total = names.length * 2 + 2, tick = (t) => { if (step) step(Math.min(1, ++k / total), t); }, shot = async (x) => { const r = await make(TRY, merge(c.set, { on: true, [g]: x }), true, true); return { x, like: r.like || 0, f0: r.f0.out }; };
      for (const name of names) { const a = await make(TRY, merge(c.set, { on: false, [g]: { name } }), true, true); tick(VOICES[g][name]); const pitch = a.f0.out ? Math.round(24 * Math.log2(c.me.f0 / a.f0.out)) / 2 : c.set[g].pitch; out.push(await shot({ name, pitch, search: DEF[g].search })); tick(VOICES[g][name]); }
      let best = out.slice().sort((a, b) => b.like - a.like)[0]; if (best.like) { const p = best.x.pitch; for (const d of [-1.5, 1.5]) { const q = await shot(Object.assign({}, best.x, { pitch: p + d })); tick('высота'); if (q.like > best.like + 0.01) best = q; } }
      if (c.at !== cfg().at) throw oops('Настройки поменяли во время подбора — подбор остановлен'); keep({ set: merge(c.set, { on: true, [g]: best.x }), at: Date.now(), like: best.like ? best.like : null }); prepare(); return Object.assign(api.info(), { tried: out.map((q) => ({ name: q.x.name, pitch: q.x.pitch, like: q.like })) });
    },
    // просьба телефона (link.js): x.here(звук, громкость, показывать ли речь на ленте) — сказать на компьютере; светом займётся телефон (lamp) — ему громкость голоса, env, x.hush(мс) — говорит телефон, здешнему микрофону не слушать
    async remote(q, x) {
      if (q.cmd === 'info') return api.info(); if (q.cmd === 'set') return api.set(q.set, q.ago >= 0 ? Date.now() - q.ago : 0); if (q.cmd === 'warm') { api.warm(); return {}; } if (q.cmd === 'hush') { api.hush(q.flow); if (q.here && x.cut) x.cut(); return {}; } const over = (r) => Object.assign({}, r, { pcm: r.pcm ? r.pcm.toString('base64') : undefined }); if (q.cmd === 'more') { const r = await api.more(q.flow); if (r.pcm) x.hush(r.left + 900); return over(r); } if (q.cmd !== 'say') throw new Error('?');
      if (q.quiet) { const t = tidy(q.text); if (!t || !has()) throw oops(NO); const g = await make(t, cfg().set, false, false); return { sr: g.sr, sec: g.sec, pcm: g.pcm.toString('base64') }; } // телефон запасает частые ответы (С-154): никто не говорит, микрофону не мешать
      if (q.flow) { const g = Math.min(2, Math.max(0.1, +q.gain || 1)), r = await api.say(q.text, { who: 'phone', flow: true, list: q.list, look: !!q.look, plain: !!q.plain, here: q.here && ((c) => x.here(c, g, !q.lamp)) }); if (!q.here) x.hush(r.left + 900); return over(r); }
      const r = await api.say(q.text, { look: !!q.look, plain: !!q.plain }), a = Object.assign({}, r, { pcm: undefined }); if (q.here) { const env = x.here(r, Math.min(2, Math.max(0.1, +q.gain || 1)), !q.lamp); if (q.lamp && env) a.env = env; return a; } x.hush(Math.round(r.sec * 1000) + 900); a.pcm = r.pcm.toString('base64'); return a;
    },
    pace: () => (o.llm ? o.llm() : Promise.resolve(0)), dispose() { clearTimeout(soon); clearTimeout(idle); if (p) p.kill(); },
  };
  return api;
}
module.exports = { create, norm, merge, VOICES, DEF };
