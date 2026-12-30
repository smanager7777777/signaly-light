/*
 * say.js — голос помощника в программе (главный процесс): настройки, файлы голоса автора, готовые фразы, очередь. Считает say-proc.js.
 * Модели — файл «Голос помощника» (golos-pomoshchnik); голос автора — её .pth и .index: копируются в данные программы (golos/), никуда не отправляются, в пакеты и релизы не попадают.
 * Настройки одни для компьютера и телефона (телефон меняет их по сети — link.js), у женского и мужского исходного голоса — свои; каждая фраза хранится готовой, пока настройки не поменялись.
 * create({root, dir(), conf, setConf, fork, hear, changed, idle()}) → {info(), set(правка), attach([пути]), detach(что), say(текст, {look}) → {pcm: Buffer, sr, sec, ready, …}, mine(запись), tune(ход), drop(), has()}
 */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), Files = require('./rvc-files.js'), Net = require('./rvc-net.js');
const VOICES = { f: { xenia: 'Ксения — ниже, спокойнее', kseniya: 'Ксения — звонче', baya: 'Байя — мягкая' }, m: { aidar: 'Айдар', eugene: 'Евгений — ниже' } };
const RVC = { pitch: 0, search: 0.75, protect: 0.33, env: 1, f0: 'rmvpe' }, F0 = ['rmvpe', 'crepe', 'simple'], DEF = { on: true, who: 'f', f: Object.assign({ name: 'xenia', rate: 1 }, RVC), m: Object.assign({ name: 'aidar', rate: 1 }, RVC, { pitch: 9 }) };
const lim = (v, a, b, d, k) => { v = +v; return isFinite(v) ? Math.round(Math.min(b, Math.max(a, v)) * (k || 100)) / (k || 100) : d; };
// любая правка — только допустимые значения; чего нет — по умолчанию
function norm(x) { x = x || {}; const one = (g) => { const s = x[g] || {}, d = DEF[g]; return { name: VOICES[g][s.name] ? s.name : d.name, rate: lim(s.rate, 0.6, 1.6, d.rate), pitch: lim(s.pitch, -24, 24, d.pitch, 2), search: lim(s.search, 0, 1, d.search), protect: lim(s.protect, 0, 0.5, d.protect), env: lim(s.env, 0, 1, d.env), f0: F0.includes(s.f0) ? s.f0 : d.f0 }; }; return { on: x.on !== false, who: x.who === 'm' ? 'm' : 'f', f: one('f'), m: one('m') }; }
const merge = (a, b) => { const o = norm(a); if (!b || typeof b !== 'object') return o; return norm(Object.assign({}, o, b, { f: Object.assign({}, o.f, b.f), m: Object.assign({}, o.m, b.m) })); };
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);

function create(o) {
  const at = (n) => path.join(o.root, n), READY = () => at('ready'); let p = null, n = 0, busy = null, idle = null, soon = null, err = '', opened = '', voice = null; const wait = new Map(), line = [];
  const cfg = () => { const c = o.conf() || {}; return { set: norm(c.set), at: c.at || 0, files: c.files || {}, me: c.me || null, like: c.like || null }; }, keep = (x) => { o.setConf(Object.assign({}, o.conf(), x)); if (o.changed) o.changed(); };
  const has = () => !!o.dir(), own = () => { const f = cfg().files; return f.pth && fs.existsSync(at(f.pth.file)) ? f : {}; };
  // от чего зависит звук: исходный голос, настройки RVC, сами файлы, модели
  const stamp = (set) => { const c = cfg(), s = norm(set || c.set), g = s[s.who], f = own(), mine = s.on && f.pth; return sha(JSON.stringify([2, g.name, g.rate, mine ? [g.pitch, g.search, g.protect, g.env, g.f0, f.pth.sha, f.index && f.index.sha] : 0, o.dir()])); };
  function proc() {
    if (p) return p; const q = p = o.fork(); opened = '';
    q.on('message', (m) => { const w = wait.get(m.id); wait.delete(m.id); if (w) { if ('ok' in m) w.res(m.ok); else w.rej(Object.assign(new Error(m.err), { say: m.say })); } });
    q.on('exit', (c) => { if (p === q) { p = null; opened = ''; } wait.forEach((w) => w.rej(new Error('процесс голоса остановился (' + c + ')'))); wait.clear(); }); return q;
  }
  const ask = (m) => new Promise((res, rej) => { const id = ++n; wait.set(id, { res, rej }); proc().postMessage(Object.assign({ id }, m)); });
  async function open(set) { const f = set.on ? own() : {}, m = { cmd: 'open', dir: o.dir(), pth: f.pth && at(f.pth.file), index: f.index && at(f.index.file), stamp: f.pth && f.pth.sha + (f.index ? f.index.sha : '') }, k = JSON.stringify(m); if (k === opened && p) return voice; const r = await ask(m); opened = k; voice = r.mine; return voice; }
  // работа по одной: сказать сейчас — вперёд готовых заранее
  function job(fn, first) { return new Promise((res, rej) => { line[first ? 'unshift' : 'push']({ fn, res, rej, first }); pump(); }); }
  async function pump() { if (busy || !line.length) return; const j = busy = line.shift(); clearTimeout(idle); try { j.res(await j.fn()); } catch (e) { j.rej(e); } busy = null; idle = setTimeout(() => { if (p && !busy) p.kill(); }, 6 * 60000); pump(); }
  const fileOf = (st, text) => path.join(READY(), st, sha(text) + '.pcm');
  function ready(st, text) { try { const f = fileOf(st, text), b = fs.readFileSync(f), sr = b.readUInt32LE(0); return { pcm: b.subarray(4), sr, sec: (b.length - 4) / 2 / sr, ready: true, key: st + '-' + path.basename(f, '.pcm') }; } catch (e) { return null; } }
  async function make(text, set, look, first) {
    if (!has()) throw Object.assign(new Error('Нет файла «Голос помощника»'), { say: true }); const st = stamp(set), old = !look && ready(st, text); if (old) return old;
    return job(async () => { const s = norm(set), g = s[s.who], v = await open(s), r = await ask({ cmd: 'say', text, look, set: { name: g.name, rate: g.rate, rvc: v ? { pitch: g.pitch, search: g.search, protect: g.protect, env: g.env, f0: g.f0 } : null } }), pcm = Buffer.from(r.pcm.buffer, r.pcm.byteOffset, r.pcm.byteLength), h = Buffer.alloc(4); h.writeUInt32LE(r.sr); err = '';
      if (text.length <= 120 && r.sec < 12) try { const f = fileOf(st, text); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', Buffer.concat([h, pcm])); fs.renameSync(f + '.tmp', f); } catch (e) { /* диск полон — фраза просто не сохранится */ }
      return { pcm, sr: r.sr, sec: r.sec, ms: r.ms, f0: r.f0, text: r.text, mine: !!v, key: st + '-' + sha(text) }; }, first !== false).catch((e) => { err = e.message; throw e; });
  }
  // частые фразы — заранее, когда программа не занята; настройки поменялись — старые готовые удаляются
  let list = [];
  function prepare() {
    clearTimeout(soon); if (!list.length) return; soon = setTimeout(async function next() {
      if (!has()) return; const st = stamp(); try { fs.readdirSync(READY()).filter((d) => d !== st).forEach((d) => fs.rmSync(path.join(READY(), d), { recursive: true, force: true })); } catch (e) { /* ещё ничего не готово */ }
      const t = list.find((q) => !fs.existsSync(fileOf(st, q))); if (!t) { if (o.changed) o.changed(); return; } if (busy || line.length || (o.idle && !o.idle())) { soon = setTimeout(next, 4000); return; }
      try { await make(t, cfg().set, false, false); } catch (e) { return; } soon = setTimeout(next, 250);
    }, 5000);
  }
  const left = () => { const st = stamp(); return has() ? list.filter((t) => !fs.existsSync(fileOf(st, t))).length : list.length; };
  const api = {
    has, norm, VOICES, DEF: norm(null), stamp: () => stamp(), ready: (t) => ready(stamp(), t),
    info() { const c = cfg(), f = own(); return { has: has(), set: c.set, at: c.at, def: norm(null), voices: VOICES, files: { pth: f.pth || null, index: f.index || null }, me: c.me, like: c.like, common: list.length, left: left(), stamp: stamp(), err, busy: !!busy && !!busy.first }; },
    set(x, when) { const c = cfg(); if (when && when < c.at) return api.info(); keep({ set: merge(c.set, x), at: when || Date.now(), like: null }); prepare(); return api.info(); },
    // файлы автора: проверить, что это голос, и скопировать к себе
    async attach(paths) {
      const got = {}; for (const q of paths) { const e = path.extname(q).toLowerCase(), name = path.basename(q);
        if (e === '.pth') { const v = Files.pth(q); Net.build(v); got.pth = { name, sr: v.sr, version: v.version, epoch: v.epoch, embedder: v.embedder, voice: v.name, mb: +(v.size / 1e6).toFixed(1), from: q, sha: sha(fs.readFileSync(q)) }; }
        else if (e === '.index') { const x = Files.index(q); got.index = { name, n: x.n, d: x.d, from: q, sha: sha(fs.readFileSync(q)) }; } else throw new Error('«' + name + '» — не .pth и не .index'); }
      if (!got.pth && !got.index) throw new Error('файлы не выбраны'); const old = own(), d = got.index && (got.pth || old.pth); if (got.index && !d) throw new Error('сначала подключите файл .pth — .index работает только вместе с ним');
      await api.drop(); fs.mkdirSync(o.root, { recursive: true }); const files = got.pth ? {} : Object.assign({}, old); for (const k of ['pth', 'index']) if (got[k]) { const f = got[k], to = 'moy-golos.' + k; fs.copyFileSync(f.from, at(to + '.tmp')); fs.renameSync(at(to + '.tmp'), at(to)); delete f.from; files[k] = Object.assign(f, { file: to }); }
      if (got.pth && !got.index) fs.rmSync(at('moy-golos.index'), { force: true }); keep({ files, like: null }); prepare(); return api.info();
    },
    async detach(what) { await api.drop(); const f = Object.assign({}, cfg().files); if (what === 'index') { fs.rmSync(at('moy-golos.index'), { force: true }); delete f.index; } else { fs.rmSync(at('moy-golos.pth'), { force: true }); fs.rmSync(at('moy-golos.index'), { force: true }); delete f.pth; delete f.index; } keep({ files: f, like: null }); prepare(); return api.info(); },
    say: (text, x) => make(String(text || '').trim().slice(0, 600), cfg().set, x && x.look, true),
    common(l) { list = [...new Set(l.map(String))].slice(0, 300); prepare(); },
    // моя запись (16 кГц): высота голоса → сдвиг для женского и мужского исходного; отпечаток — чтобы мерить сходство
    async mine(x) {
      if (!has()) throw new Error('Нет файла «Голос помощника»'); const r = await job(async () => { await open(cfg().set); return ask({ cmd: 'pitch', x }); }, true); if (!(r.f0 > 50) || r.voiced < 0.15) throw new Error('Голоса почти не слышно — прочитайте фразу ещё раз, ближе к микрофону'); const id = o.hear ? await o.hear(x, 16000, 'who').catch(() => null) : null;
      fs.mkdirSync(o.root, { recursive: true }); keep({ me: { f0: Math.round(r.f0), at: Date.now(), id: id ? Array.from(id, (v) => +v.toFixed(4)) : null } }); return api.info().me;
    },
    // подобрать: высота — по записи; из исходных голосов и силы черт — то, что больше похоже на автора (сходство отпечатков)
    async tune(step) {
      const c = cfg(), g = c.set.who; if (!c.me) throw new Error('Сначала запишите свой голос'); if (!own().pth) throw new Error('Сначала подключите файл .pth'); const T = 'Сегодня вечером будет тепло и тихо, а свет станет мягче.', out = [], names = Object.keys(VOICES[g]); let k = 0; const all = names.length + 3, tick = (t) => { if (step) step(Math.min(1, ++k / all), t); };
      const shot = async (x) => { const s = merge(c.set, { on: true, [g]: x }), r = await make(T, s, true), id = o.hear && c.me.id ? await o.hear(float(r.pcm), r.sr, 'who') : null; return { x, r, like: id ? same(id, c.me.id) : 0 }; };
      for (const name of names) { const plain = await make(T, merge(c.set, { on: false, [g]: { name } }), true), pitch = Math.round(12 * Math.log2(c.me.f0 / (plain.f0.out || c.me.f0)) * 2) / 2, q = await shot({ name, pitch }); out.push(q); tick(VOICES[g][name]); }
      out.sort((a, b) => b.like - a.like); let best = out[0]; for (const search of [0.4, 0.9]) { const q = await shot(Object.assign({}, best.x, { search })); tick('сила черт ' + search); if (q.like > best.like + 0.005) best = q; }
      keep({ set: merge(cfg().set, { on: true, [g]: best.x }), at: Date.now(), like: best.like ? +best.like.toFixed(3) : null }); prepare(); tick('готово'); return { x: best.x, like: best.like, tried: out.map((q) => ({ name: q.x.name, pitch: q.x.pitch, like: +q.like.toFixed(3) })) };
    },
    async like(r) { const c = cfg(); if (!c.me || !c.me.id || !o.hear) return null; const id = await o.hear(float(r.pcm), r.sr, 'who').catch(() => null); return id ? same(id, c.me.id) : null; },
    async drop() { clearTimeout(soon); line.splice(0).forEach((j) => j.rej(new Error('отменено'))); const q = p; if (q) { p = null; opened = ''; await Promise.race([new Promise((r) => { q.once('exit', r); q.kill(); }), new Promise((r) => setTimeout(r, 3000))]); } },
    pause(ms) { clearTimeout(soon); soon = setTimeout(prepare, ms || 30000); }, dispose() { clearTimeout(soon); clearTimeout(idle); if (p) p.kill(); },
  };
  return api;
}
const float = (b) => { const n = b.length >> 1, x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = b.readInt16LE(i * 2) / 32768; return x; };
const same = (a, b) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return s / Math.sqrt(x * y || 1); };
module.exports = { create, norm, merge, VOICES, float, same };
