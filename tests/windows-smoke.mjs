// Программа для Windows целиком (Electron): node tests/windows-smoke.mjs <путь к Svet.exe | electron> [папка windows — если electron]
// Пакет «двойным щелчком», библиотека файлом, пульт играет сценарий со звуком на настоящий HTTP-контроллер (tests/fake-wled.js),
// редактор — отдельным окном, второй запуск отдаёт файл первому, розетка без CORS, раздача на телефон.
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import os from 'os';
import http from 'http';
import { spawn } from 'child_process';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const { createServer } = require('./fake-wled.js'), { createPhone, page: phonePage } = require('./fake-phone.js');
const Scene = require('../scene.js'), Pack = require('../pack.js');
const exe = path.resolve(process.argv[2]), dir = process.argv[3] ? [path.resolve(process.argv[3])] : [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-'));
const fail = (m) => { console.error('windows: FAIL —', m); process.exitCode = 1; };
// журнал сети Chromium: что происходило с последними запросами к контроллеру
const netlog = (f) => { try {
  const L = fs.readFileSync(f, 'utf8').split('\n'), c = JSON.parse(L[0].replace(/^\{"constants":\s*/, '').replace(/,\s*$/, '')), T = Object.fromEntries(Object.entries(c.logEventTypes).map(([k, v]) => [v, k])), S = Object.fromEntries(Object.entries(c.logSourceType).map(([k, v]) => [v, k])), ev = L.slice(1).map((l) => { try { return JSON.parse(l.replace(/^"events":\s*\[/, '').replace(/,\s*$/, '')); } catch (e) { return null; } }).filter((e) => e && e.source), t1 = +ev[ev.length - 1].time;
  const ids = new Set(ev.filter((e) => e.params && /json\/state/.test(e.params.url || '') && t1 - e.time < 9000).map((e) => e.source.id)); for (let k = 0; k < 3; k++) ev.forEach((e) => { const d = e.params && e.params.source_dependency; if (d && ids.has(e.source.id)) ids.add(d.id); });
  console.log('NET событий ' + ev.length + ', источников ' + ids.size); ev.filter((e) => ids.has(e.source.id) && t1 - e.time < 14000).slice(-70).forEach((e) => console.log('NET ' + Math.round(e.time - t1) + ' ' + e.source.id + ' ' + S[e.source.type] + ' ' + T[e.type] + ' ф' + e.phase + ' ' + JSON.stringify(e.params || {}).slice(0, 260)));
  const by = {}; ev.filter((e) => t1 - e.time < 9000).forEach((e) => { const k = S[e.source.type] + ':' + T[e.type]; by[k] = (by[k] || 0) + 1; }); console.log('NET за 9 с: ' + JSON.stringify(by).slice(0, 1800));
} catch (e) { console.log('NET журнал не прочитан: ' + e.message); } };
const until = async (fn, ms, what) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('не дождались: ' + what); await new Promise((r) => setTimeout(r, 100)); } };

const wled = createServer({ udp: true }), addr = await wled.listen();
// 4 с тишины с тоном — WAV
const sr = 8000, n = sr * 4, wav = Buffer.alloc(44 + n * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(2000 * Math.sin(i / 3)), 44 + i * 2);
const key = await Pack.hash(new Uint8Array(wav));
const s = Scene.create({ name: 'Проба программы', leds: 60 });
s.len = 3500; s.audio = { name: 'тон.wav', len: 4000, offset: 0, key };
s.tracks.z1 = [{ t: 0, fade: 0, look: { fx: 'solid', c: ['#FF0000'], bri: 255 } }, { t: 1500, fade: 0, look: { fx: 'solid', c: ['#0000FF'], bri: 255 } }];
const packFile = path.join(tmp, 'проба пакета.svetpack'), pack2 = path.join(tmp, 'второй.svetpack');
fs.writeFileSync(packFile, Pack.build({ name: 'Проба', scenarios: [Scene.validate(s).scenario], media: [{ key, name: 'тон.wav', type: 'audio/wav', data: new Uint8Array(wav) }] }));
const s2 = Scene.create({ name: 'Из второго' });
fs.writeFileSync(pack2, Pack.build({ name: 'Второй', scenarios: [s2] }));

const data = path.join(tmp, 'data');
const args = [...dir, '--user-data-dir=' + data, ...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...(process.env.SVET_NETLOG ? ['--log-net-log=' + path.join(tmp, 'net.json')] : [])];
const tel = await createPhone(), P = phonePage(tel, 'проверка'); // телефон, который просит ноутбук разобрать музыку
const inet = require('./fake-web.js').service(), inetPort = await inet.listen(); // выдуманные погода и поиск
const env = Object.assign({ SVET_TEST: '1', SVET_PHONE: '127.0.0.1:' + tel.port, SVET_WEB: 'http://127.0.0.1:' + inetPort }, process.env); delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE;
const app = await pw._electron.launch({ executablePath: exe, args: [...args, packFile], env, timeout: 60000 });
try {
  const page = await app.firstWindow();
  const errs = []; page.on('pageerror', (e) => errs.push(String(e))); page.on('dialog', (d) => d.accept());
  await page.evaluate(() => { const f = window.fetch.bind(window), l = window.__net = []; window.fetch = (u, o) => { const x = { t: Date.now(), m: (o && o.method) || 'GET', u: String(u).replace(/^http:\/\/[^/]+/, '').slice(0, 30) }; l.push(x); if (l.length > 40) l.shift(); return f(u, o).then((r) => { x.ms = Date.now() - x.t; x.s = r.status; return r; }, (e) => { x.ms = Date.now() - x.t; x.e = e.name + ' ' + e.message; throw e; }); }; });
  await page.waitForFunction(() => window.__pult && window.__pult.lib.list().length === 1, null, { timeout: 15000 });
  // контроллер — скрытым вводом IP (в проверке нет сети с mDNS)
  if (await page.locator('#host').isVisible()) fail('ввод IP должен быть скрыт');
  for (let k = 0; k < 5 && !(await page.locator('#host').isVisible()); k++) { await page.locator('#ver').scrollIntoViewIfNeeded(); await page.hover('#ver'); await page.mouse.down(); await page.waitForTimeout(1500); await page.mouse.up(); } // строка «Ищу контроллер…» меняет высоту страницы — надпись уезжает из-под мыши
  await page.fill('#host', addr); await page.click('#connect');
  await page.waitForFunction(() => window.__pult.fleet.selOnline().length === 1, null, { timeout: 8000 });
  // пуск: звук из пакета, свет на контроллере
  await page.click('#scnPlay');
  await until(() => { const g = wled.dev.state.seg[0]; return g.on && g.col[0].join() === '255,0,0'; }, 4000, 'красный на ленте');
  await page.waitForFunction(() => { const a = document.getElementById('scnAudio'); return !a.paused && a.currentTime > 0.3; }, null, { timeout: 5000 }).catch(() => fail('звук сценария не играет'));
  await until(() => wled.dev.state.seg[0].col[0].join() === '0,0,255', 5000, 'синий на ленте');
  const drift = await page.evaluate(() => Math.abs(window.__pult.player.time() - document.getElementById('scnAudio').currentTime * 1000));
  if (drift > 150) fail('звук и свет разошлись на ' + Math.round(drift) + ' мс');
  await page.waitForFunction(() => window.__pult.player.state === 'end', null, { timeout: 6000 });
  // библиотека — файлом программы
  const libFile = path.join(data, 'library.svet.json');
  if (!fs.readFileSync(libFile, 'utf8').includes('Проба программы')) fail('нет файла библиотеки');
  // редактор — отдельным окном; правка видна на пульте
  const [ed] = await Promise.all([app.waitForEvent('window'), page.locator('#toEditor').evaluate((a) => a.click())]);
  await ed.waitForFunction(() => window.__ed && window.__ed.cur && window.__ed.audio.name === 'тон.wav', null, { timeout: 15000 }).catch(() => fail('редактор не открыл звук сценария'));
  await ed.fill('#name', 'Поправлено'); await page.waitForFunction(() => window.__pult.lib.list().some((x) => x.name === 'Поправлено'), null, { timeout: 5000 }).catch(() => fail('правка редактора не дошла до пульта'));
  if (app.windows().length !== 2) fail('окон ' + app.windows().length);
  // «Музыка»: своё окно, разбор файла, каждый светодиод отдельно по UDP, аварийная кнопка пульта останавливает
  {
    const T = require('./tracks.js'), c = T.compose('house'), wv = path.join(tmp, 'Проба музыки.wav');
    fs.writeFileSync(wv, T.wav(T.render(Object.assign({}, c, { len: 40000, notes: c.notes.map((x) => Object.assign({}, x, { t: x.t - 15000 })).filter((x) => x.t > 0 && x.t < 39000) }), 44100)));
    const [mu] = await Promise.all([app.waitForEvent('window'), page.evaluate(() => Host.openPage('music'))]); mu.on('pageerror', (e) => errs.push('музыка: ' + e));
    await mu.waitForFunction(() => window.__music, null, { timeout: 15000 }); await mu.setInputFiles('#file', wv);
    // время по шагам — видно, что в программе идёт дольше, чем отдельно (tests/ai-time.js)
    await mu.evaluate(() => { const st = window.__steps = {}; let w = '', t = Date.now(); setInterval(() => { const j = window.__music.job, x = j ? j.what : ''; if (x !== w) { if (w) st[w] = (st[w] || 0) + Math.round((Date.now() - t) / 100) / 10; w = x; t = Date.now(); } }, 50); });
    const t0 = Date.now(); await mu.waitForFunction(() => window.__music.cur && window.__music.cur.open && !window.__music.job, null, { timeout: 420000 });
    console.log('windows: шаги, с — ' + await mu.evaluate(() => JSON.stringify(window.__steps)));
    console.log('windows: разбор 40 с музыки — ' + Math.round((Date.now() - t0) / 1000) + ' с, ' + await mu.evaluate(() => __music.cur.score.engine + ', ' + Math.round(__music.cur.score.bpm) + ' уд/мин, ' + JSON.stringify(Score.summary(__music.cur.score).events)));
    if ((!dir.length || fs.existsSync(path.join(dir[0], 'models', 'spleeter4.onnx'))) && await mu.evaluate(() => __music.cur.score.engine) !== 'ai') fail('нейросеть не сработала: ' + await mu.evaluate(() => document.getElementById('aiBox').textContent + ' / ' + document.getElementById('tip').textContent));
    { const i = await mu.evaluate(() => Host.ai.info()).catch((e) => ({ engine: String(e) })), want = process.env.SVET_AI === 'wasm' ? 'wasm' : 'native'; console.log('windows: движок нейросети — ' + JSON.stringify(i)); if (await mu.evaluate(() => __music.cur.score.engine) === 'ai' && i.engine !== want) fail('движок ' + i.engine + ' вместо ' + want + ': ' + i.why); }
    // точные модели: файл подключается, прежний разбор остаётся, «Разобрать точнее» даёт новый; видеокарты на сервере нет — считает процессор и говорит об этом
    if (process.env.SVET_PACK) {
      await mu.click('[data-sec="tracks"]'); const ev0 = await mu.evaluate(() => __music.cur.score.ev), wasm = process.env.SVET_AI === 'wasm'; if (!wasm && !(await mu.locator('#mp-muzyka [data-mp=pick]').count())) fail('нет кнопки «Выбрать скачанные файлы»');
      const r = await mu.evaluate((p) => Host.models.install([p]), path.resolve(process.env.SVET_PACK)); if (!r.done.length) fail('модели не подключились: ' + JSON.stringify(r)); await mu.reload(); await mu.waitForFunction(() => window.__music && window.__music.cur && window.__music.cur.open, null, { timeout: 30000 });
      if (wasm) { await mu.waitForTimeout(1500); if (await mu.locator('#aiAgain').count()) fail('запасной движок предлагает точные модели'); }
      else {
        await mu.click('[data-sec="tracks"]'); await mu.waitForSelector('#aiAgain', { timeout: 30000 }).catch(() => fail('нет «Разобрать точнее»')); if (await mu.evaluate(() => __music.cur.score.ev) !== ev0) fail('прежний разбор пропал'); const t1 = Date.now(); await mu.click('#aiAgain'); await mu.waitForFunction((e) => __music.cur && __music.cur.score && __music.cur.score.ev > e && !__music.job, ev0, { timeout: 900000 });
        const i = await mu.evaluate(() => Host.ai.info()); console.log('windows: точный разбор 40 с — ' + Math.round((Date.now() - t1) / 1000) + ' с; ' + await mu.evaluate(() => __music.cur.score.ev + ' ' + JSON.stringify(Score.summary(__music.cur.score).events) + ' · ' + (document.getElementById('aiBy') || {}).textContent) + ' · видеокарта: ' + JSON.stringify(i.gpu) + ' ' + JSON.stringify(i.cards) + ' ' + i.gpuOff); if (!i.fine) fail('точные модели не видны'); if (i.note && i.note.low) fail('разобрано прежними: ' + i.note.low); if (process.env.SHOT) await mu.screenshot({ path: process.env.SHOT + '-models.png' });
      }
      await mu.click('[data-sec="play"]');
    }
    // трек с телефона, который уже разобран здесь, — сразу; своих правок с собой не берёт
    const ai = await mu.evaluate(() => __music.cur.score.engine) === 'ai', asked = { key: await mu.evaluate(() => __music.cur.key), name: 'С телефона.wav', bytes: fs.readFileSync(wv) }, t9 = Date.now();
    if (ai) {
      await until(() => P.st && P.st.pc.ev, 30000, 'программа нашла телефон'); const ev = await mu.evaluate(() => __music.cur.score.ev); if (P.st.pc.ev !== (process.env.SVET_PACK && process.env.SVET_AI !== 'wasm' ? 300 : 200)) fail('телефону сказано: ' + JSON.stringify(P.st.pc)); await P.want(asked); await until(() => P.got[asked.key], 20000, 'готовый разбор — телефону');
      if (P.got[asked.key].ev !== ev || P.log.includes('load')) fail('готовый разбор: ' + P.got[asked.key].ev + ' ' + P.log); console.log('windows: уже разобранный трек отдан телефону за ' + (Date.now() - t9) + ' мс');
    }
    // новый трек с телефона: ждёт своего разбора, потом считается, пока здесь играет музыка со светом
    const fresh = ai && !process.env.SVET_PACK && !process.env.SVET_AI, short = fresh && T.wav(T.render(Object.assign({}, c, { len: 14000, notes: c.notes.map((x) => Object.assign({}, x, { t: x.t - 20000 })).filter((x) => x.t > 0 && x.t < 13000) }), 44100)), B = fresh && { key: await Pack.hash(new Uint8Array(short)), name: 'Телефонный.wav', bytes: short };
    // отмена на ходу и упрощённый разбор без нейросети — рядом
    await mu.click('[data-sec="light"]'); await mu.click('[data-tab="events"]'); await mu.click('#reAn'); await mu.waitForFunction(() => window.__music.job && window.__music.job.p > 0.02, null, { timeout: 240000 }); await mu.click('[data-sec="tracks"]'); if (fresh) { await P.want(B); await until(() => P.job(B).s === 'wait' && P.st.own, 10000, 'телефон в очереди за своим разбором'); if (!/С телефона в очереди: 1 — после вашего разбора/.test(await until(() => mu.evaluate(() => (document.getElementById('aiTel') || {}).textContent), 5000, 'строка о телефоне'))) fail('строка о телефоне'); } await mu.click('#qStop'); await mu.waitForFunction(() => !window.__music.job, null, { timeout: 60000 }).catch(() => fail('разбор не отменяется')); await mu.click('[data-sec="play"]');
    await mu.waitForFunction(() => window.__music.fleet.selOnline().length === 1, null, { timeout: 10000 }).catch(() => fail('музыка: контроллер не на связи'));
    await mu.click('#lightOn'); await mu.click('#play'); await mu.waitForFunction(() => __music.show.stat()[0] && __music.show.stat()[0].via === 'udp' && __music.aud().currentTime > 1, null, { timeout: 15000 }).catch(async () => fail('музыка: поток ' + await mu.evaluate(() => JSON.stringify(__music.show.stat()))));
    const f0 = wled.dev.rt.frames; await mu.waitForTimeout(3000); const fps = (wled.dev.rt.frames - f0) / 3; console.log('windows: кадров в секунду дошло до контроллера — ' + Math.round(fps)); if (fps < 30) fail('музыка: мало кадров ' + fps);
    if (fresh) { // показ не вздрагивает: самый длинный промежуток между кадрами, пока идёт чужой трек
      const lib0 = await mu.evaluate(() => __music.lib.tracks.length); await until(() => /run|bad/.test(P.job(B).s) || P.got[B.key], 40000, 'трек с телефона пошёл').catch((e) => { throw new Error(e.message + ' ' + JSON.stringify(P.st) + P.log); }); const t2 = Date.now(), gaps = []; let n = wled.dev.rt.frames, at = Date.now(), told = '';
      while (!P.got[B.key] && Date.now() - t2 < 240000) { await new Promise((r) => setTimeout(r, 4)); const k = wled.dev.rt.frames, now = Date.now(); if (k !== n) { gaps.push(now - at); n = k; at = now; } if (!told && now - t2 > 1500) { told = await mu.evaluate(() => (document.getElementById('aiTel') || {}).textContent || ''); at = Date.now(); n = wled.dev.rt.frames; } if (!P.got[B.key] && k === n && now - at > 5000) { await mu.evaluate(() => { __music.aud().currentTime = 0; return __music.aud().play(); }); at = Date.now(); } }
      if (!P.got[B.key]) fail('трек с телефона не разобран: ' + JSON.stringify(P.st)); else if (P.got[B.key].engine !== 'ai') fail('с телефона разобрано без нейросети'); gaps.sort((a, b) => b - a); console.log('windows: трек с телефона 14 с — за ' + Math.round((Date.now() - t2) / 1000) + ' с; кадров света ' + gaps.length + ', самые длинные промежутки, мс: ' + gaps.slice(0, 5).join(', ') + '; «' + told + '»');
      if (!/С телефона «Телефон «проверка»»: «Телефонный» — /.test(told)) fail('не сказано, чей трек: ' + told); if (await mu.evaluate(() => __music.lib.tracks.length) !== lib0) fail('трек с телефона попал в список ноутбука'); if (fs.readdirSync(path.join(data, 'phone', 'in')).length) fail('копия трека осталась'); if (gaps[0] > 1500) fail('показ замер на ' + gaps[0] + ' мс');
    }
    if (!wled.dev.rt.px.some((x) => x !== '000000')) fail('музыка: лента тёмная');
    if (process.env.SHOT) await mu.screenshot({ path: process.env.SHOT + '-music.png' });
    { // части ленты и волна поверх музыки — в установленной программе, настоящим UDP; потом убрать: дальше проверяется аварийный свет
      await mu.evaluate(() => { const k = (l) => __music.parts.order(Talk.parse(l, __music.voiceApi.ctx()).order); window.__p = [k('левую половину сделай зелёной'), k('середину ленты погаси'), k('каждые две секунды пробегает белая волна за полсекунды')]; }); const N = wled.dev.rt.px.length; let wave = 0; await until(() => { const v = wled.dev.rt.px; if (v[Math.floor(N / 2)] !== '000000') wave++; return parseInt(v[1].slice(2, 4), 16) > 100; }, 6000, 'часть ленты зелёная').catch((e) => fail(e.message + ' ' + wled.dev.rt.px.slice(0, 5)));
      await until(() => wled.dev.rt.px[Math.floor(N / 2)] === '000000', 5000, 'середина тёмная').catch((e) => fail(e.message)); await until(() => wled.dev.rt.px[Math.floor(N / 2)] !== '000000', 5000, 'волна поверх тёмной середины').catch((e) => fail(e.message)); const f0 = wled.dev.rt.frames; await new Promise((r) => setTimeout(r, 2000)); console.log('windows: части и волна — кадров/с ' + Math.round((wled.dev.rt.frames - f0) / 2) + '; ' + await mu.evaluate(() => __p.map((x) => x.say || x.bad).join(' '))); await mu.evaluate(() => __music.go('light', 'parts')); if (process.env.SHOT) await mu.screenshot({ path: process.env.SHOT + '-parts.png' }); 
      // интернет по просьбе (С-193): выключен — ни одного запроса; включён — погода соединением самой программы, без куки; музыка и свет идут дальше
      { const ask = (t) => mu.evaluate((x) => __music.voice.say(x).then(() => document.getElementById('voDid').textContent), t); await mu.evaluate(() => __music.voice.open(true)); const d0 = await ask('какая завтра погода'); if (!/Интернет выключен/.test(d0) || inet.log.length) fail('интернет выключен, а: ' + d0 + ' ' + inet.log.length); await mu.evaluate(() => Host.web.set({ on: true })); await ask('мой город — Одесса'); const u = wled.dev.rt.frames, t = Date.now(), d1 = await ask('какая завтра погода'); await ask('какая погода'); const dt = Date.now() - t; await new Promise((r) => setTimeout(r, 1000)); const fps = (wled.dev.rt.frames - u) / (Date.now() - t) * 1000;
        if (!/^Завтра в городе Одесса небольшой дождь/.test(d1)) fail('погода: ' + d1); if (inet.log.some((q) => q.headers.cookie || !/^SvetLight/.test(q.headers['user-agent']))) fail('наружу ушло лишнее: ' + JSON.stringify(inet.log.map((q) => q.headers))); if (fps < 50) fail('свет сбился из-за интернета: ' + fps); inet.mode = '500'; const d2 = await ask('какая погода'); if (!/сейчас не отвечает/.test(d2)) fail('беда службы: ' + d2); inet.mode = ''; const d3 = await ask('найди Эйфелеву башню'); if (!/^Эйфелева башня — металлическая/.test(d3)) fail('поиск: ' + d3);
        const n = inet.log.length; await ask('выключи интернет'); await ask('какая погода'); if (inet.log.length !== n) fail('выключен голосом, а ходит'); console.log('windows: интернет — ' + dt + ' мс на два вопроса, свет ' + Math.round(fps) + ' кадров/с; «' + d1 + '»'); await mu.evaluate(() => __music.voice.open(false)); }
      // экономия (С-190): свёрнутое и спрятанное окно не рисует, а свет на ленту идёт так же; расход меряется
      { const FR = () => { if (!window.__fr) { window.__fr = { n: 0 }; const f = () => { window.__fr.n++; requestAnimationFrame(f); }; f(); } return window.__fr.n; }, rate = async () => { const a = await mu.evaluate(FR), u = wled.dev.rt.frames; await new Promise((r) => setTimeout(r, 2000)); return [Math.round((await mu.evaluate(FR) - a) / 2), Math.round((wled.dev.rt.frames - u) / 2)]; }, act = async (k) => { await app.evaluate(({ BrowserWindow }, m) => { BrowserWindow.getAllWindows().filter((w) => /music\.htm/.test(w.webContents.getURL())).forEach((w) => w[m]()); }, k); await new Promise((r) => setTimeout(r, 800)); }; await act('show'); const seen = await rate(), out = { видно: seen }; for (const [n, a, b] of [['спрятано', 'hide', 'show'], ...(process.platform === 'win32' ? [['свёрнуто', 'minimize', 'restore']] : [])]) { await act(a); const r = out[n] = await rate(); if (r[0] > 1) fail(n + ', а рисует: ' + r); if (r[1] < seen[1] * 0.9) fail(n + ': поток на ленту реже: ' + seen + ' → ' + r); await act(b); } const back = out['вернулось'] = await rate(); if (back[0] < seen[0] * 0.5) fail('окно вернулось, а картинка стоит: ' + back);
        { // от батареи «Музыка» рисует вдвое реже, лента — так же (С-225); экран может гаснуть, только когда окна спрятаны и ноутбук в сети (С-223)
          const pw2 = (v) => app.evaluate((e, x) => { if (x !== undefined) global.svetPower.fake(x); return [global.svetPower.kind(), global.svetPower.idle()]; }, v), draws = async () => { const k = await mu.evaluate(() => __music.stat.draws), u = wled.dev.rt.frames; await new Promise((r) => setTimeout(r, 2000)); return [Math.round((await mu.evaluate(() => __music.stat.draws) - k) / 2), Math.round((wled.dev.rt.frames - u) / 2)]; };
          const k1 = await pw2(false), net = await draws(), k2 = await pw2(true); await until(() => mu.evaluate(() => Host.battery), 3000, 'окно узнало о батарее').catch((e) => fail(e.message)); const bat = await draws(); const every = (k) => app.evaluate(({ BrowserWindow }, m) => BrowserWindow.getAllWindows().forEach((w) => w[m]()), k); await act('hide'); const k6 = await pw2(); await every('hide'); const k3 = await pw2(true), k4 = await pw2(false); await every('show'); await act('show'); const k5 = await pw2();
          console.log('windows: питание — кадров картинки и ленты: сеть ' + net + ', батарея ' + bat + '; экран ' + [k1, k2, k3, k4, k5].map((x) => x[0]).join()); if (bat[0] > 32 || bat[0] < 5 || bat[1] < 30) fail('от батареи: ' + bat); if (k1[0] !== 'prevent-display-sleep' || k2[0] !== k1[0] || k3[0] !== k1[0] || k4[0] !== 'prevent-app-suspension' || k5[0] !== k1[0] || k6[0] !== k1[0] || k1[1] !== 600000 || k2[1] !== 180000) fail('питание: ' + JSON.stringify([k1, k2, k3, k4, k5])); }
        const m = await mu.evaluate(() => Host.spend('measure', 2000)).catch((e) => ({ err: String(e) })); if (m.err || !(m.mem > 50) || !m.rows.some((x) => /Музыка/.test(x.name))) fail('расход не меряется: ' + JSON.stringify(m)); console.log('windows: экономия — кадров окна и ленты в секунду ' + JSON.stringify(out) + '; расход ' + JSON.stringify(m)); }
      await mu.evaluate(() => { __music.parts.set({ list: [], waves: [] }); }); }
    await page.evaluate(() => document.getElementById('emOn').click()); await mu.waitForFunction(() => !__music.show.wanted, null, { timeout: 5000 }).catch(() => fail('аварийная кнопка пульта не остановила музыку'));
    await until(() => wled.dev.state.seg[0].col[0].join() === '255,219,186' && !(wled.dev.rt.mode && !wled.dev.state.lor), 8000, 'аварийный свет поверх музыки').catch(async (e) => { if (process.env.SVET_NETLOG) netlog(path.join(tmp, 'net.json')); console.log('windows: пульт — ' + await page.evaluate(() => (document.getElementById('status') || {}).textContent) + ' · запросы пульта ' + await page.evaluate(() => JSON.stringify(window.__net.slice(-14).map((x) => [x.t - Date.now(), x.m, x.u, x.ms, x.s || x.e]).concat([['окно', document.visibilityState, document.hasFocus()]]))) + ' · сервер ' + JSON.stringify(wled.seen.slice(-14).map((x) => [x.t - Date.now(), x.m, x.u, x.ms, x.s, x.p])) + ' соединений ' + await new Promise((r) => wled.srv.getConnections((e2, n) => r(n))) + ' · контроллер ' + JSON.stringify([wled.dev.rt.mode, wled.dev.rt.until - Date.now(), wled.dev.state.lor, wled.dev.state.on, wled.dev.state.seg[0].col[0]])); throw e; }); await mu.close();
  }
  // второй запуск с файлом — открывает его в уже работающей программе
  const p2 = spawn(exe, [...args, pack2], { env, stdio: 'ignore' });
  const code = await new Promise((r) => { const t = setTimeout(() => { p2.kill(); r('завис'); }, 15000); p2.on('exit', (c) => { clearTimeout(t); r(c); }); });
  if (code !== 0) fail('второй запуск: ' + code);
  await page.waitForFunction(() => window.__pult.lib.list().some((x) => x.name === 'Из второго'), null, { timeout: 8000 }).catch(() => fail('второй пакет не открылся'));
  // устройство без CORS читается (Tasmota)
  const nc = createServer({ cors: false }), na = await nc.listen();
  if (await page.evaluate((a) => fetch('http://' + a + '/json/info').then((r) => r.ok, () => false), na) !== true) fail('ответ без CORS не читается');
  nc.close();
  // раздать на телефон
  let got = 0;
  const phone = http.createServer((q, r) => { q.on('data', (c) => { got += c.length; }); q.on('end', () => r.end('{}')); });
  await new Promise((r) => phone.listen(0, '127.0.0.1', r));
  const sent = await page.evaluate(async (port) => { const p = await window.__pult.packs.all(); await Host.sendTo({ ip: '127.0.0.1', port }, p.bytes, p.name); return [p.bytes.length, p.sounds]; }, phone.address().port);
  if (got !== sent[0] || sent[1] !== 1) fail('раздача: ' + got + ' из ' + sent);
  phone.close();
  // сеть: mDNS и подсети отвечают без ошибок; автозапуск — только у установленной программы
  const net = await page.evaluate(async () => [Array.isArray(await Host.mdns('_wled._tcp', 500)), Array.isArray(await Host.subnets()), await Host.autostart(), Host.version, Host.kind]);
  if (!net[0] || !net[1] || net[4] !== 'windows') fail('сеть: ' + JSON.stringify(net));
  console.log('windows: версия ' + net[3] + ', автозапуск ' + net[2]);
  if (process.platform === 'win32' && !dir.length) {
    if (net[2] !== true) fail('после первого запуска автозапуск не включён');
    if (await page.evaluate(() => Host.autostart(false)) !== false) fail('автозапуск не выключается');
    // системный звук без окна выбора: дорожка есть (на сервере проверки может не быть звуковой карты — тогда только сообщить)
    console.log('windows: системный звук — ' + await page.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).then((m) => { const k = m.getAudioTracks().length; m.getTracks().forEach((t) => t.stop()); return 'дорожек ' + k; }, (e) => 'ошибка ' + e.name + ': ' + e.message)));
  }
  if (process.env.SHOT) { await page.screenshot({ path: process.env.SHOT + '-pult.png', fullPage: true }); await ed.screenshot({ path: process.env.SHOT + '-editor.png' }); }
  if (errs.length) fail('ошибки страницы: ' + errs.join(' | '));
} catch (e) { fail(e.stack || e); }
await app.close().catch(() => {});
wled.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows ещё держит файлы */ }
if (!process.exitCode) console.log('windows: OK');
process.exit();
