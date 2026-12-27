/*
 * llm.js — языковая модель для свободных фраз: llama.cpp (llama-server, MIT) отдельной программой на этом же компьютере; слушает только 127.0.0.1, интернет не нужен.
 * create({bin, model(), log, off(k), mark(k, почему), busy()}) → {info(), ready(), ask(тело) → {text, ms, by}, release(), dispose()}
 *   видеокарта (Vulkan) — если нашлась и busy() не говорит, что её занял разбор музыки; не запустилась, упала или медленнее 6 слов-кусочков в секунду — процессор (помнится до следующей версии программы).
 *   Начало подсказки у всех фраз одно: первый раз модель его читает (на процессоре — десяток секунд), дальше берёт готовым из файла в work() — и при следующем запуске тоже.
 *   Память держится, пока голосом пользуются: через IDLE без вопросов программа закрывается.
 */
'use strict';
const { spawn, execFile } = require('child_process'), http = require('http'), net = require('net'), os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const IDLE = 10 * 60000;
function create(o) {
  let srv = null, gen = 0, timer = null, cards = null, warm = null; const st = { state: 'off', by: '', card: '', why: '', tps: 0, load: 0 };
  const exe = () => { const n = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server', p = o.bin(); return p ? path.join(p, n) : ''; };
  const has = () => !!o.model() && fs.existsSync(exe());
  const port = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  // видеокарты глазами llama.cpp: отдельная — раньше встроенной
  const listCards = () => cards || (cards = new Promise((res) => { execFile(exe(), ['--list-devices'], { windowsHide: true, timeout: 20000, cwd: path.dirname(exe()) }, (e, a, b) => { const l = [], re = /^\s*(\w+\d+):\s*(.+?)\s*\((\d+) MiB,\s*(\d+) MiB free\)/gm; let m; const t = String(a) + String(b); while ((m = re.exec(t))) if (!/^CPU/i.test(m[1])) l.push({ id: m[1], name: m[2], mb: +m[3], free: +m[4] }); const w = (c) => (/nvidia|geforce|rtx|gtx|radeon rx|arc a/i.test(c.name) ? 1e6 : /llvmpipe|swiftshader|basic render/i.test(c.name) ? -1e6 : 0) + c.mb; res(l.filter((c) => w(c) > 0).sort((x, y) => w(y) - w(x))); }); }));
  const post = (p, body, ms, sig) => new Promise((res, rej) => { const d = body ? Buffer.from(JSON.stringify(body)) : null, q = http.request({ host: '127.0.0.1', port: p.port, path: p.path, method: d ? 'POST' : 'GET', headers: d ? { 'Content-Type': 'application/json', 'Content-Length': d.length } : {} }, (r) => { let t = ''; r.setEncoding('utf8'); r.on('data', (c) => { t += c; }); r.on('end', () => { if (r.statusCode !== 200) { rej(new Error('ответ ' + r.statusCode + ' ' + t.slice(0, 200))); return; } try { res(JSON.parse(t)); } catch (e) { rej(e); } }); }); q.setTimeout(ms, () => q.destroy(new Error('не ответила за ' + Math.round(ms / 1000) + ' с'))); q.on('error', rej); if (sig) sig.stop = () => q.destroy(new Error('остановлено')); q.end(d || undefined); });
  function kill() { gen++; clearTimeout(timer); const s = srv; srv = null; warm = null; st.state = 'off'; if (s && s.p) { s.dead = true; try { s.p.kill(); } catch (e) { /* уже закрыта */ } } }
  async function start(card, spare) { // spare — сколько МБ видеопамяти оставить свободными; не помещается целиком — часть слоёв останется процессору
    if (!card) { const need = fs.statSync(o.model()).size * 1.25 + 6e8; if (os.freemem() < need) throw new Error('мало свободной памяти: нужно ' + (need / 1e9).toFixed(1).replace('.', ',') + ' ГБ'); }
    const my = ++gen, p = await port(), th = String(o.threads || Math.max(2, Math.min(8, Math.round(os.cpus().length * 0.5)))), t0 = Date.now(); st.state = 'load'; st.by = card ? 'gpu' : 'cpu'; st.card = card ? card.name : ''; fs.mkdirSync(o.work(), { recursive: true });
    const args = ['-m', o.model(), '--host', '127.0.0.1', '--port', String(p), '-c', '4096', '-np', '1', '-t', th, '--no-webui', '--reasoning', 'off', '--prio', '-1', '--cache-ram', '0', '--slot-save-path', o.work() + path.sep, ...(card ? ['--device', card.id, '--fit', 'on', '--fit-target', String(spare)] : ['--device', 'none', '-ngl', '0'])], s = { port: p, by: st.by, log: '' };
    s.p = spawn(exe(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: path.dirname(exe()) }); const eat = (d) => { s.log = (s.log + d).slice(-6000); }; s.p.stdout.on('data', eat); s.p.stderr.on('data', eat);
    const gone = new Promise((_, rej) => { s.p.on('error', rej); s.p.on('exit', (c) => { if (!s.dead) { s.dead = true; if (srv === s) { srv = null; warm = null; st.state = 'off'; if (s.by === 'gpu') o.mark('llm', 'видеокарта: модель остановилась'); } rej(new Error('модель остановилась (' + c + ') ' + s.log.split('\n').filter((l) => /error|fail|memory/i.test(l)).slice(-2).join(' ').slice(0, 200))); } }); }); s.gone = gone.catch(() => {});
    const up = (async () => { for (;;) { if (s.dead || my !== gen) throw new Error('остановлено'); try { await post({ port: p, path: '/health' }, null, 2000); return; } catch (e) { if (Date.now() - t0 > 120000) throw new Error('не загрузилась за две минуты'); await new Promise((r) => setTimeout(r, 200)); } } })();
    try { await Promise.race([up, gone]); if (o.warm) { await Promise.race([prepare(s), gone]); const r = await Promise.race([post({ port: p, path: '/v1/chat/completions' }, o.warm(), 120000), gone]); st.tps = r.timings ? r.timings.predicted_per_second : 0; } } catch (e) { s.dead = true; try { s.p.kill(); } catch (er) { /* уже */ } throw e; }
    if (my !== gen) { s.dead = true; s.p.kill(); throw new Error('остановлено'); } if (card && st.tps && st.tps < 6) { s.dead = true; s.p.kill(); throw new Error('видеокарта медленнее процессора'); }
    srv = s; st.state = 'on'; st.load = Date.now() - t0; st.why = ''; return s;
  }
  // готовое начало подсказки: из файла, а нет его — посчитать и сохранить
  const restore = async (s) => { if (!s.state || !fs.existsSync(path.join(o.work(), s.state))) return false; try { await post({ port: s.port, path: '/slots/0?action=restore' }, { filename: s.state }, 20000); return true; } catch (e) { fs.rmSync(path.join(o.work(), s.state), { force: true }); return false; } };
  async function prepare(s) {
    try {
      const b = o.warm(), u = b.messages[b.messages.length - 1].content, t = (await post({ port: s.port, path: '/apply-template' }, b, 10000)).prompt, i = t.lastIndexOf(u), h = (i > 0 ? t.slice(0, i) : '').trimEnd(); if (!h) return;
      s.state = 'svet-' + crypto.createHash('sha256').update(h + '|' + fs.statSync(o.model()).size + '|' + s.by).digest('hex').slice(0, 16) + '.bin'; if (await restore(s)) return; fs.readdirSync(o.work()).filter((n) => /^svet-.*\.bin$/.test(n)).forEach((n) => fs.rmSync(path.join(o.work(), n), { force: true }));
      await post({ port: s.port, path: '/completion' }, { prompt: h, n_predict: 0, cache_prompt: true }, 120000); await post({ port: s.port, path: '/slots/0?action=save' }, { filename: s.state }, 20000);
    } catch (e) { if (s.dead) throw e; s.state = ''; } // без файла тоже работает, просто дольше начинает
  }
  function ready() {
    if (!has()) return Promise.reject(new Error('нет модели')); if (srv && !(srv.by === 'gpu' && o.busy())) return Promise.resolve(srv); if (srv) kill();
    return warm || (warm = (async () => { st.state = 'load'; st.why = ''; try { const l = o.busy() || o.off('llm') || process.env.SVET_LLM === 'cpu' ? [] : await listCards().catch(() => []); let bad = null; if (l.length) for (const spare of [256, 1200]) try { return await start(l[0], spare); } catch (e) { bad = e; if (/остановлено|медленнее/.test(e.message)) break; } if (bad) { const e = bad; if (/остановлено/.test(e.message)) throw e; o.mark('llm', String(e.message).slice(0, 160)); st.why = e.message; } return await start(null); } catch (e) { st.state = 'off'; st.why = e.message; throw e; } finally { warm = null; } })());
  }
  const idle = () => { clearTimeout(timer); timer = setTimeout(kill, IDLE); if (timer.unref) timer.unref(); };
  return {
    has, info: () => Object.assign({ has: has(), off: o.off('llm') }, st), ready: () => ready().then(() => { idle(); return true; }),
    async ask(body, ms) { const t = Date.now(); for (let k = 0; ; k++) { const s = await ready(); idle(); try { await restore(s); const r = await post({ port: s.port, path: '/v1/chat/completions' }, body, ms || 25000, s); if (r.timings) st.tps = r.timings.predicted_per_second; return { r: { choices: r.choices }, ms: Date.now() - t, by: s.by, card: st.card }; } catch (e) { if (!k && !s.dead) await Promise.race([s.gone, new Promise((r) => setTimeout(r, 700))]); if (k || !s.dead) throw e; } } }, // упала на видеокарте — ещё раз на процессоре
    release() { if (srv && srv.by === 'gpu' || st.state === 'load' && st.by === 'gpu') kill(); }, dispose: kill,
  };
}
module.exports = { create };
