/*
 * modelpack.js — файлы моделей «*.svetmodel» (отдельные файлы релиза, tools/packs.py): выбрать один раз, программа сама собирает, проверяет и подключает.
 * Файл: строка «SVETMODEL1 <длина описания>\n», описание (JSON), дальше — куски файлов подряд.
 * Описание: {id, name, v, part, parts, files: [{n, size, sha, at, len}], bytes, sha}: n — имя, size и sha — всего файла, at и len — какой кусок здесь; sha — отпечаток кусков этой части.
 * Модели лежат в данных программы (models/<id>): обновление программы их не трогает, интернет не нужен.
 *
 * create({root()}) → {dir(id) → папка или '', list(), heads(папка), install([пути], ход) → {done, need}, remove(id)}
 */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const MAGIC = 'SVETMODEL1 ';
function head(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(64), n = fs.readSync(fd, b, 0, 64, 0), l = b.indexOf(10), len = +b.toString('latin1', MAGIC.length, l); if (n < 16 || b.toString('latin1', 0, MAGIC.length) !== MAGIC || l < 0 || !(len > 2 && len < 1 << 20)) throw new Error('это не файл моделей «Свет»');
    const j = Buffer.alloc(len); fs.readSync(fd, j, 0, len, l + 1); const h = JSON.parse(j.toString('utf8')), ok = /^[a-z0-9-]{2,30}$/.test(h.id) && h.v > 0 && h.part >= 1 && h.part <= h.parts && Array.isArray(h.files) && h.files.length && h.files.every((f) => /^[\w.-]{1,80}$/.test(f.n) && !f.n.startsWith('.') && f.size > 0 && f.at >= 0 && f.len >= 0 && f.at + f.len <= f.size && /^[0-9a-f]{64}$/.test(f.sha));
    if (!ok) throw new Error('описание повреждено'); h.start = l + 1 + len; h.file = file; h.whole = fs.fstatSync(fd).size === h.start + h.bytes; return h;
  } finally { fs.closeSync(fd); }
}
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } };
// только что записанные гигабайты проверяет антивирус: Windows несколько секунд не даёт переименовать папку (EPERM, EBUSY) — ждать до минуты
const LOCKED = ['EPERM', 'EBUSY', 'EACCES'];
async function move(a, b, ms) { const end = Date.now() + (ms || 60000); for (;;) { try { fs.renameSync(a, b); return; } catch (e) { if (!LOCKED.includes(e.code) || Date.now() > end) throw e; await new Promise((r) => setTimeout(r, 500)); } } }
function create(o) {
  const root = () => o.root(), good = (d) => { const p = readJson(path.join(d, 'pack.json')); if (!p) return null; try { return p.files.every((f) => fs.statSync(path.join(d, f.n)).size === f.size) ? p : null; } catch (e) { return null; } };
  const fileSha = (p, tick) => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(p, { highWaterMark: 4 << 20 }).on('data', (b) => { h.update(b); tick(b.length); }).on('end', () => res(h.digest('hex'))).on('error', rej); });
  // часть → временная папка; отпечаток сверяется на ходу
  async function unpack(h, tmp, tick) {
    const all = crypto.createHash('sha256'); let pos = h.start;
    for (const f of h.files) {
      const to = path.join(tmp, f.n), fd = await fs.promises.open(to, fs.existsSync(to) ? 'r+' : 'w+'); let at = f.at;
      try { if (f.len) for await (const b of fs.createReadStream(h.file, { start: pos, end: pos + f.len - 1, highWaterMark: 4 << 20 })) { all.update(b); await fd.write(b, 0, b.length, at); at += b.length; tick(b.length); } } finally { await fd.close(); }
      if (at !== f.at + f.len) throw new Error('файл скачан не до конца: ' + path.basename(h.file)); pos += f.len;
    }
    if (all.digest('hex') !== h.sha) throw new Error('файл повреждён, скачайте ещё раз: ' + path.basename(h.file));
  }
  const api = {
    head, dir: (id) => { const d = path.join(root(), id); return good(d) ? d : ''; },
    list() { let l = []; try { l = fs.readdirSync(root()); } catch (e) { /* ещё ничего не подключали */ } return l.filter((n) => !n.endsWith('.tmp')).map((n) => { const p = good(path.join(root(), n)); return p && { id: p.id, name: p.name, v: p.v, size: p.files.reduce((s, f) => s + f.size, 0) }; }).filter(Boolean); },
    // какие файлы моделей лежат в папке (Загрузки): описание без кусков
    heads(dir) { let l = []; try { l = fs.readdirSync(dir).filter((n) => /\.svetmodel$/i.test(n)); } catch (e) { return []; } return l.map((n) => { try { const h = head(path.join(dir, n)); return { path: h.file, id: h.id, name: h.name, v: h.v, part: h.part, parts: h.parts, whole: h.whole }; } catch (e) { return null; } }).filter(Boolean); },
    async install(files, progress) {
      const hs = files.map((f) => { try { return head(f); } catch (e) { throw new Error(path.basename(f) + ': ' + e.message); } }), ids = [...new Set(hs.map((h) => h.id))], out = { done: [], need: [] };
      const bad = hs.find((h) => !h.whole); if (bad) throw new Error('файл скачан не до конца: ' + path.basename(bad.file)); fs.mkdirSync(root(), { recursive: true });
      const total = hs.reduce((s, h) => s + h.bytes, 0); let did = 0, last = 0; const tick = (n) => { did += n; const t = Date.now(); if (progress && t - last > 150) { last = t; progress(Math.min(0.99, did / (total * 2))); } };
      try { const st = await fs.promises.statfs(root()); if (st.bavail * st.bsize < total + 3e8) throw Object.assign(new Error('на диске мало места: нужно ещё ' + Math.ceil((total + 3e8) / 1e9) + ' ГБ'), { space: true }); } catch (e) { if (e.space) throw e; }
      for (const id of ids) {
        const mine = hs.filter((h) => h.id === id).sort((a, b) => b.v - a.v || a.part - b.part), v = mine[0].v, tmp = path.join(root(), id + '.tmp'); let st = readJson(path.join(tmp, 'state.json')); if (!st || st.v !== v) { fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true }); st = { v, got: [] }; }
        for (const h of mine) if (h.v === v && !st.got.includes(h.part)) { await unpack(h, tmp, tick); st.got.push(h.part); st.name = h.name; st.parts = h.parts; fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify(st)); }
        const miss = Array.from({ length: mine[0].parts }, (_, i) => i + 1).filter((p) => !st.got.includes(p)); if (miss.length) { out.need.push({ id, name: mine[0].name, parts: miss, of: mine[0].parts }); continue; }
        const list = mine[0].files.map((f) => ({ n: f.n, size: f.size, sha: f.sha })); // в описании каждой части — все файлы набора
        for (const f of list) if ((await fileSha(path.join(tmp, f.n), tick)) !== f.sha) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('модель не сошлась с отпечатком: ' + f.n + '. Скачайте файлы ещё раз'); }
        fs.rmSync(path.join(tmp, 'state.json'), { force: true }); fs.writeFileSync(path.join(tmp, 'pack.json'), JSON.stringify({ id, name: mine[0].name, v, files: list })); const d = path.join(root(), id); fs.rmSync(d, { recursive: true, force: true }); await move(tmp, d).catch((e) => { fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify(st)); throw new Error('Windows не отдаёт файлы модели — обычно их ещё проверяет антивирус. Подождите минуту и выберите файл снова (' + (e.code || e.message) + ')'); }); out.done.push({ id, name: mine[0].name, v });
      }
      if (progress) progress(1); return out;
    },
    remove(id) { if (/^[a-z0-9-]{2,30}$/.test(id)) { fs.rmSync(path.join(root(), id), { recursive: true, force: true }); fs.rmSync(path.join(root(), id + '.tmp'), { recursive: true, force: true }); } },
  };
  return api;
}
module.exports = { create, head };
