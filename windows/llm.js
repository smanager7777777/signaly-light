/*
 * llm.js — языковая модель для свободных фраз: llama.cpp (llama-server, MIT) отдельной программой на этом же компьютере; слушает только 127.0.0.1, интернет не нужен.
 * create({bin, models(busy) → [пути] лучшая первой, heads: {вид: () => тело запроса}, off(k), mark(k, почему), busy()}) → {info(), ready(вид), swap(вид) — выбор модели поменялся, ask(тело, вид, мс, on — текст ответа по мере счёта) → {r, ms, by, model, n}, release(), dispose()}
 *   видеокарта (Vulkan) — если нашлась и busy() не говорит, что её занял разбор музыки; не запустилась, упала или медленнее 6 слов-кусочков в секунду — процессор (помнится до следующей версии программы).
 *   Моделей может быть две (С-153): большая — «Беседа», она же понимает и просьбы о свете; не поместилась на видеокарту или карта занята — малая из «Моделей голоса». В памяти всегда одна.
 *   Начало подсказки у всех фраз одного вида (свет, беседа) одно: первый раз модель его читает (на процессоре — десяток секунд и больше), дальше берёт готовым из файла в work() — и при следующем запуске тоже.
 *   Память держится, пока голосом пользуются: через idle() (от сети — десять минут, от батареи — три) без вопросов программа закрывается.
 */
'use strict';
const { spawn, execFile } = require('child_process'), http = require('http'), net = require('net'), os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const IDLE = 10 * 60000, LOOK = 30000;
function create(o) {
  let srv = null, gen = 0, timer = null, cards = null, warm = null; const st = { state: 'off', by: '', card: '', why: '', tps: 0, load: 0 };
  const exe = () => { const n = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server', p = o.bin(); return p ? path.join(p, n) : ''; };
  const list = () => (o.models ? o.models(!!o.busy()) : [o.model()]).filter(Boolean), heads = o.heads || { light: o.warm }, has = () => !!list().length && fs.existsSync(exe());
  const port = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  // видеокарты глазами llama.cpp: отдельная — раньше встроенной
  const listCards = () => cards || (cards = new Promise((res) => { execFile(exe(), ['--list-devices'], { windowsHide: true, timeout: 20000, cwd: path.dirname(exe()) }, (e, a, b) => { const l = [], re = /^\s*(\w+\d+):\s*(.+?)\s*\((\d+) MiB,\s*(\d+) MiB free\)/gm; let m; const t = String(a) + String(b); while ((m = re.exec(t))) if (!/^CPU/i.test(m[1])) l.push({ id: m[1], name: m[2], mb: +m[3], free: +m[4] }); const w = (c) => (/nvidia|geforce|rtx|gtx|radeon rx|arc a/i.test(c.name) ? 1e6 : /llvmpipe|swiftshader|basic render/i.test(c.name) ? (process.env.SVET_LLM_SOFT ? 0 : -1e6) : 0) + c.mb; res(l.filter((c) => w(c) > 0).sort((x, y) => w(y) - w(x))); }); }));
  const post = (p, body, ms, sig) => new Promise((res, rej) => { const d = body ? Buffer.from(JSON.stringify(body)) : null, q = http.request({ host: '127.0.0.1', port: p.port, path: p.path, method: d ? 'POST' : 'GET', headers: d ? { 'Content-Type': 'application/json', 'Content-Length': d.length } : {} }, (r) => { let t = ''; r.setEncoding('utf8'); r.on('data', (c) => { t += c; }); r.on('end', () => { if (r.statusCode !== 200) { rej(new Error('ответ ' + r.statusCode + ' ' + t.slice(0, 200))); return; } try { res(JSON.parse(t)); } catch (e) { rej(e); } }); }); q.setTimeout(ms, () => q.destroy(new Error('не ответила за ' + Math.round(ms / 1000) + ' с'))); q.on('error', rej); if (sig) sig.stop = () => q.destroy(new Error('остановлено')); q.end(d || undefined); });
  // ответ по мере счёта (строки «data: …»): on(текст, сколько уже есть); в конце — то же, что даёт обычный запрос
  const flow = (p, body, ms, sig, on) => new Promise((res, rej) => { const d = Buffer.from(JSON.stringify(Object.assign({}, body, { stream: true }))), q = http.request({ host: '127.0.0.1', port: p.port, path: p.path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': d.length } }, (r) => {
    let buf = '', text = '', timings = null, bad = ''; r.setEncoding('utf8'); r.on('data', (c) => { if (r.statusCode !== 200) { bad += c; return; } buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith('data:') || l === 'data: [DONE]') continue; let x; try { x = JSON.parse(l.slice(5)); } catch (e) { continue; } if (x.error) { bad = String(x.error.message || x.error); continue; } if (x.timings) timings = x.timings; const t = x.choices && x.choices[0] && x.choices[0].delta && x.choices[0].delta.content; if (t) { text += t; try { on(text); } catch (e) { /* чужая ошибка ответу не мешает */ } } } });
    r.on('end', () => { if (r.statusCode !== 200 || (bad && !text)) rej(new Error('ответ ' + r.statusCode + ' ' + bad.slice(0, 200))); else res({ choices: [{ message: { role: 'assistant', content: text } }], timings }); }); r.on('error', rej);
  }); q.setTimeout(ms, () => q.destroy(new Error('не ответила за ' + Math.round(ms / 1000) + ' с'))); q.on('error', rej); if (sig) sig.stop = () => q.destroy(new Error('остановлено')); q.end(d); });
  function kill() { gen++; clearTimeout(timer); const s = srv; srv = null; warm = null; st.state = 'off'; if (s && s.p) { s.dead = true; try { s.p.kill(); } catch (e) { /* уже закрыта */ } } }
  // первый счёт на видеокарте бывает мусором (так вышло на программной карте, Свет-16): сначала простой вопрос с известным ответом, и только потом — подсказка, которая ляжет в файл
  async function sane(s) { for (let k = 0; k < 3; k++) { const r = await post({ port: s.port, path: '/v1/chat/completions' }, { messages: [{ role: 'user', content: 'Повтори одно слово: море' }], max_tokens: 12, temperature: 0, cache_prompt: false, chat_template_kwargs: { enable_thinking: false } }, 60000 * (o.slow || 1)); if (/море/i.test(r.choices[0].message.content)) return k; } throw new Error('видеокарта считает неверно'); }
  async function start(card, spare, model, kind, tight) { // tight — память разговора вдвое меньше: большая модель помещается в 8 ГБ целиком; spare — сколько МБ видеопамяти оставить свободными; не помещается целиком — часть слоёв останется процессору
    if (!card) { const need = fs.statSync(model).size * 1.25 + 6e8; if (os.freemem() < need) throw new Error('мало свободной памяти: нужно ' + (need / 1e9).toFixed(1).replace('.', ',') + ' ГБ'); }
    const my = ++gen, p = await port(), th = String(o.threads || Math.max(2, Math.min(8, Math.round(os.cpus().length * 0.5)))), t0 = Date.now(); st.state = 'load'; st.by = card ? 'gpu' : 'cpu'; st.card = card ? card.name : ''; fs.mkdirSync(o.work(), { recursive: true });
    const args = ['-m', model, '--host', '127.0.0.1', '--port', String(p), '-c', String(o.ctx || 4096), '-np', '1', '-t', th, '--no-webui', '--reasoning', 'off', '--prio', '-1', '--cache-ram', '0', '--slot-save-path', o.work() + path.sep, ...(card ? ['--device', card.id, '--load-mode', 'none' /* файл не держать отображённым в памяти: он уже на видеокарте. Без этого Windows числит за моделью ещё и весь файл (Свет-22: 5,3 → 3,2 ГБ у модели 2,7 ГБ, загрузка та же) */, '--fit', 'on', '--fit-target', String(spare), ...(tight ? ['-ctk', 'q8_0', '-ctv', 'q8_0'] : [])] : ['--device', 'none', '-ngl', '0'])], s = { port: p, by: st.by, log: '', model, state: {}, head: {}, last: '', stick: true }; st.model = path.basename(model);
    s.p = spawn(exe(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: path.dirname(exe()) }); const eat = (d) => { s.log = (s.log + d).slice(-6000); if (process.env.SVET_LLM_LOG) fs.appendFileSync(process.env.SVET_LLM_LOG, d); }; s.p.stdout.on('data', eat); s.p.stderr.on('data', eat);
    const gone = new Promise((_, rej) => { s.p.on('error', rej); s.p.on('exit', (c) => { if (!s.dead) { s.dead = true; if (srv === s) { srv = null; warm = null; st.state = 'off'; if (s.by === 'gpu') o.mark('llm', 'видеокарта: модель остановилась'); } rej(new Error('модель остановилась (' + c + ') ' + s.log.split('\n').filter((l) => /error|fail|memory/i.test(l)).slice(-2).join(' ').slice(0, 200))); } }); }); s.gone = gone.catch(() => {});
    const up = (async () => { for (;;) { if (s.dead || my !== gen) throw new Error('остановлено'); try { await post({ port: p, path: '/health' }, null, 2000); return; } catch (e) { if (Date.now() - t0 > 120000) throw new Error('не загрузилась за две минуты'); await new Promise((r) => setTimeout(r, 200)); } } })();
    try { await Promise.race([up, gone]); { if (card) st.sane = await Promise.race([sane(s), gone]); await Promise.race([prepare(s, kind), gone]); const r = await Promise.race([post({ port: p, path: '/v1/chat/completions' }, heads[kind](), 240000), gone]); s.last = kind; st.tps = r.timings ? r.timings.predicted_per_second : 0; } } catch (e) { s.dead = true; try { s.p.kill(); } catch (er) { /* уже */ } throw e; }
    if (my !== gen) { s.dead = true; s.p.kill(); throw new Error('остановлено'); } if (card && st.tps && st.tps < 6) { s.dead = true; s.p.kill(); throw new Error('видеокарта медленнее процессора'); }
    srv = s; st.state = 'on'; st.load = Date.now() - t0; st.why = ''; return s;
  }
  // готовое начало подсказки: из файла, а нет его — посчитать и сохранить
  const file = (s, k) => path.join(o.work(), s.state[k]);
  const restore = async (s, k) => { if (!s.state[k] || !fs.existsSync(file(s, k))) return false; try { await post({ port: s.port, path: '/slots/0?action=restore' }, { filename: s.state[k] }, 20000); return true; } catch (e) { fs.rmSync(file(s, k), { force: true }); return false; } };
  async function prepare(s, k, ctl) {
    const b = heads[k](), key = crypto.createHash('sha1').update(JSON.stringify(b.messages)).digest('hex'); if (s.head[k] === key) return; s.head[k] = key; // характер или длину ответа поменяли — начало другое
    try {
      const u = b.messages[b.messages.length - 1].content, t = (await post({ port: s.port, path: '/apply-template' }, b, 10000)).prompt, i = t.lastIndexOf(u), h = (i > 0 ? t.slice(0, i) : '').trimEnd(); if (!h) return;
      s.state[k] = 'svet-' + k + '-' + crypto.createHash('sha256').update(h + '|' + fs.statSync(s.model).size + '|' + s.by + '|' + (o.ctx || 4096)).digest('hex').slice(0, 16) + '.bin'; if (await restore(s, k)) { s.last = ''; return; }
      const r = await post({ port: s.port, path: '/completion' }, { prompt: h, n_predict: 0, cache_prompt: true }, 300000, s); s.last = ''; await post({ port: s.port, path: '/slots/0?action=save' }, { filename: s.state[k] }, 20000);
      fs.readdirSync(o.work()).filter((n) => /^svet-.*\.bin$/.test(n)).map((n) => ({ n, t: fs.statSync(path.join(o.work(), n)).mtimeMs })).sort((x, y) => y.t - x.t).slice(o.keep || 6).forEach((x) => fs.rmSync(path.join(o.work(), x.n), { force: true })); return r;
    } catch (e) { if (s.dead) throw e; s.state[k] = ''; if (ctl && ctl.cut) s.head[k] = ''; } // без файла тоже работает, просто дольше начинает
  }
  function ready(kind) {
    kind = kind || Object.keys(heads)[0]; if (!has()) return Promise.reject(new Error('нет модели')); if (srv && !(srv.by === 'gpu' && o.busy())) return Promise.resolve(srv); if (srv) kill();
    return warm || (warm = (async () => {
      st.state = 'load'; st.why = ''; let last = null;
      try {
        const m = list(), l = o.busy() || o.off('llm') || process.env.SVET_LLM === 'cpu' ? [] : await listCards().catch(() => []);
        if (l.length) for (const [i, f] of m.entries()) { let bad = null; for (const spare of [256, 1200]) try { return await start(l[0], spare, f, kind, spare === 256 && fs.statSync(f).size > 5e9); } catch (e) { bad = e; if (/остановлено|медленнее/.test(e.message)) break; } if (/остановлено/.test(bad.message)) throw bad; if (i === m.length - 1) o.mark('llm', String(bad.message).slice(0, 160)); st.why = bad.message; last = bad; }
        for (const f of m.slice().reverse()) try { return await start(null, 0, f, kind); } catch (e) { if (/остановлено/.test(e.message)) throw e; last = e; } throw last; // на процессоре — сначала малая: ответа ждут
      } catch (e) { st.state = 'off'; st.why = e.message; throw e; } finally { warm = null; }
    })());
  }
  let used = 0; const span = () => (o.idle ? o.idle() : IDLE), watch = () => { clearTimeout(timer); const left = used + span() - Date.now(); if (left <= 0) { kill(); return; } timer = setTimeout(watch, Math.min(left, o.look || LOOK)); if (timer.unref) timer.unref(); }, idle = () => { used = Date.now(); watch(); }; /* питание могло смениться, пока модель ждёт, — срок сверяется заново */
  return {
    has, pid: () => (srv && srv.p && srv.p.pid) || 0, info: () => Object.assign({ has: has(), off: o.off('llm') }, st), ready: (kind) => ready(kind).then(() => { idle(); return true; }),
    async ask(body, kind, ms, on, ctl) { // ctl: {signal — больше не нужно, model — сюда кладётся «прервать счёт»}
      kind = kind || Object.keys(heads)[0]; const t = Date.now();
      for (let k = 0; ; k++) {
        const s = await ready(kind); idle(); if (ctl && ctl.signal.aborted) throw new Error('отменено');
        try { // разговор продолжается — модель помнит его начало сама; не помнит (так устроены не все) — вернуть готовое начало
          const no = () => { if (ctl) { ctl.cut = true; if (s.stop) s.stop(); } }; if (ctl) { s.stop = null; ctl.model = no; ctl.signal.addEventListener('abort', no); }
          try { await prepare(s, kind, ctl); } finally { if (ctl) { ctl.model = null; ctl.signal.removeEventListener('abort', no); } } if (ctl && ctl.cut) throw new Error('отменено');
          if (s.last !== kind || !s.stick || kind === 'light') await restore(s, kind); const same = s.last === kind; s.last = kind; const at = { port: s.port, path: '/v1/chat/completions' }, job = on ? flow(at, body, ms || 25000, s, on) : post(at, body, ms || 25000, s), cut = s.stop, end = () => { if (ctl) { ctl.cut = true; cut(); } }; if (ctl) { ctl.model = end; ctl.signal.addEventListener('abort', end); } let r; try { r = await job; } finally { if (ctl) { ctl.model = null; ctl.signal.removeEventListener('abort', end); } } const g = r.timings || {}; st.tps = g.predicted_per_second || st.tps; if (same && s.stick && kind !== 'light' && !(g.cache_n > 0)) s.stick = false;
          return { r: { choices: r.choices }, ms: Date.now() - t, by: s.by, card: st.card, model: path.basename(s.model), n: [g.cache_n, g.prompt_n, g.predicted_n, Math.round(g.prompt_ms), Math.round(g.predicted_ms)] };
        } catch (e) { s.last = ''; if (ctl && ctl.cut) throw e; if (!k && !s.dead) await Promise.race([s.gone, new Promise((r) => setTimeout(r, 700))]); if (k || !s.dead) throw e; } // упала на видеокарте — ещё раз на процессоре
      }
    },
    // выбрали другую модель (С-192): прежняя — вон из памяти, новая готовится сразу
    async swap(kind) { const l = list(); if (warm) kill(); else if (srv && srv.model !== l[0]) kill(); if (has()) { await ready(kind); idle(); } },
    release() { if (srv && srv.by === 'gpu' || st.state === 'load' && st.by === 'gpu') kill(); }, dispose: kill,
  };
}
module.exports = { create };
