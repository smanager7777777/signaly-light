// «Музыка» на телефоне и ноутбук (Свет-13): страница приложения ↔ дверь телефона (tests/fake-phone.js) ↔ windows/jobs.js. Нейросеть — подставная.
// Ноутбука нет — разбирает телефон; появился — «Разобрать точнее»; проценты и «Отменить»; обрыв; правки остаются. node tests/pc-smoke.mjs [Chrome] [папка]; SHOT=/путь
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const { createPhone } = require('./fake-phone.js'), Jobs = require('../windows/jobs.js'), T = require('./tracks.js'), Analyze = require('../analyze.js');
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.dirname(fileURLToPath(import.meta.url))), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-pcs-'));
let bad = 0; const fail = (m) => { bad++; console.error('pc: FAIL —', m); process.exitCode = 1; }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const song = (n, len) => { const c = T.compose('house'), f = path.join(tmp, n + '.wav'); fs.writeFileSync(f, T.wav(T.render(Object.assign({}, c, { len, notes: c.notes.map((x) => Object.assign({}, x, { t: x.t - 15000 })).filter((x) => x.t > 0 && x.t < len - 500) }), 44100))); return f; };
const S1 = song('Первая', 20000), S2 = song('Вторая', 21000), S3 = song('Третья', 22000), S4 = song('Четвёртая', 23000);

const phone = await createPhone(); let gate = null, broken = ''; const ran = [];
const hold = () => { let go; gate = { p: new Promise((r) => { go = r; }) }; return () => { const g = go; gate = null; g(); }; };
const pc = () => { const j = Jobs.create({ dir: () => path.join(tmp, 'pc'), id: () => 'pc', name: () => 'DOM', skill: async () => ({ ev: 300, fine: true }), find: async () => null, times: { gap: 200, tell: 60, lost: 80 },
  run: async (f, t, h) => { ran.push(t.name); if (broken) throw new Error(broken); for (let i = 1; i <= 5; i++) { h.progress(i / 10, 'Разделяю инструменты', false); await sleep(40); } if (gate) await Promise.race([gate.p, (async () => { while (!h.cancelled()) await sleep(30); })()]); if (h.cancelled()) throw Object.assign(new Error('отменено'), { cancelled: true });
    const b = fs.readFileSync(f), sr = b.readUInt32LE(24), ch = b.readUInt16LE(22), at = b.indexOf('data') + 8, n = (b.length - at) / 2 / ch | 0, L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = b.readInt16LE(at + i * 2 * ch) / 32768; const s = await Analyze.analyze({ L, R: null, sr, key: t.key, name: t.name }, {}); s.engine = 'ai'; s.ev = 305; return s; } }); const t = setInterval(() => j.meet({ ip: '127.0.0.1', port: phone.port }), 100); return { j, off() { clearInterval(t); } }; };

const browser = await pw.chromium.launch({ executablePath: process.argv[2] || '/usr/bin/google-chrome', args: ['--no-sandbox', '--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true }); const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
const parts = new Map();
await page.exposeFunction('__door', async (a) => { if (a.cmd === 'part') { const l = a.first ? [] : parts.get(a.key) || []; l.push(Buffer.from(a.data, 'base64')); parts.set(a.key, l); if (!a.last) return phone.cmd('info'); parts.delete(a.key); return phone.cmd('file', { key: a.key, bytes: Buffer.concat(l) }); } return phone.cmd(a.cmd, a); });
await page.addInitScript(() => {
  window.__pcTimes = { give: 2500, bye: 300, look: 200 }; const subs = {}; window.__say = (w) => { if (subs.music) subs.music({ ev: w }); };
  window.Capacitor = { isNativePlatform: () => true, convertFileSrc: (p) => p, Plugins: { Svet: { info: async () => ({ version: '0.5.7', name: 'realme' }), mdns: async () => ({ list: [] }), subnets: async () => ({ list: [] }), http: async () => { throw new Error('нет'); }, awake: async () => {}, udp: async () => {}, audioOut: async () => ({ name: 'Динамик' }), models: async () => ({ list: [], done: [] }), voice: async () => ({ asr: '', link: { on: false } }), music: (a) => window.__door(a), addListener: (e, f) => { subs[e] = f; return { remove() {} }; } } } };
});
phone.onSay((w) => { page.evaluate((x) => window.__say && window.__say(x), w).catch(() => {}); });
const W = (fn, arg, what, t) => page.waitForFunction(fn, arg, { timeout: t || 15000 }).catch(async () => fail('не дождались: ' + what + ' — ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('#list .tr')].map((r) => r.innerText)).catch(() => 0)))), row = (n) => page.locator('#list .tr').nth(n), shot = async (n) => { if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-' + n + '.png' }); };
const text = (n) => page.evaluate((i) => (document.querySelectorAll('#list .tr')[i] || {}).innerText || '', n), tr = (i) => page.evaluate((k) => { const t = window.__music.lib.tracks[k]; return { engine: t.engine, ev: t.ev, bad: t.bad, sum: !!t.sum }; }, i);
const seen = (i, re, what, t) => W(([k, r]) => new RegExp(r).test((document.querySelectorAll('#list .tr')[k] || {}).innerText || ''), [i, re.source], what, t);

await page.goto('file://' + dir + '/music.htm'); await W(() => window.__music && window.__music.pc, null, 'страница'); await page.evaluate(() => window.__music.go('tracks'));
// 1. ноутбука нет: телефон сам, видно кто, трек помечен
await page.setInputFiles('#file', S1); await seen(0, /Телефон: .* %/, 'кто разбирает (телефон)'); await seen(0, /разобрал телефон, грубее/, 'пометка', 60000);
if (!/Ноутбука нет на связи/.test(await page.textContent('#aiBox')) || await page.locator('#pcAll').count()) fail('подсказка без ноутбука: ' + await page.textContent('#aiBox')); await shot('alone');
// мои правки и настройки трека
await page.evaluate(async () => { const m = window.__music, k = m.lib.tracks[0].key, s = await m.lib.score(k), ev = s.tracks[Object.keys(s.tracks).find((q) => s.tracks[q].length)]; s.edits = [{ op: 'del', tr: Object.keys(s.tracks).find((q) => s.tracks[q].length), t: ev[0][0], p: ev[0][3] }]; await m.lib.putScore(s); m.lib.setSett(k, { preset: 'calm', palette: 'ocean' }); window.__ed = JSON.stringify((await m.lib.score(k)).edits); window.__set = JSON.stringify(Object.assign({}, m.lib.sett(k), { updated: 0 })); });
if (await page.evaluate(() => window.__ed) === '[]') fail('правка для проверки не записалась');
// 2. ноутбук появился: кнопка, проценты, имя ноутбука, результат, правки на месте
let L = pc(); await W(() => document.getElementById('pcAll'), null, 'кнопка «Разобрать точнее»'); if (!/Разобрать точнее на ноутбуке: 1 трек$/.test(await page.textContent('#pcAll'))) fail('кнопка: ' + await page.textContent('#pcAll')); await shot('button');
let go = hold(); await page.click('#pcAll'); await seen(0, /Ноутбук «DOM»: Разделяю инструменты… 50 %/, 'проценты ноутбука'); if (!await row(0).locator('button.stop').isVisible()) fail('нет «Отменить»'); await shot('run'); go(); await seen(0, /· нейросеть/, 'точный разбор');
{ const t = await tr(0); if (t.engine !== 'ai' || t.ev !== 305) fail('трек ' + JSON.stringify(t)); const k = await page.evaluate(async () => { const m = window.__music, q = m.lib.tracks[0].key; return [JSON.stringify((await m.lib.score(q)).edits) === window.__ed, JSON.stringify(Object.assign({}, m.lib.sett(q), { updated: 0 })) === window.__set, m.cur.score.engine]; }); if (!k[0] || !k[1] || k[2] !== 'ai') fail('правки, настройки, открытый трек: ' + k); }
if (await page.locator('#pcAll').count()) fail('кнопка осталась после точного разбора');
// 3. новые треки — сразу на ноутбук; очередь; отмена одного, остальные идут
go = hold(); await page.setInputFiles('#file', [S2, S3]); await seen(1, /Ноутбук «DOM»: Разделяю/, 'второй разбирается'); await seen(2, /в очереди, следующий|в очереди, перед ним 1/, 'третий в очереди'); await shot('queue');
await row(1).locator('button.stop').click(); await seen(1, /не разобран/, 'отменён'); go = hold(); await seen(2, /Ноутбук «DOM»: Разделяю/, 'следующий пошёл'); go(); await seen(2, /· нейросеть/, 'третий готов'); if ((await tr(1)).sum) fail('отменённый разобран');
// повтор: уже разобран на ноутбуке — без разбора
{ const n = ran.length; await page.evaluate(async () => { const m = window.__music, k = m.lib.tracks[2].key; m.enqueue(k); }); await W(() => !window.__music.pc.count, null, 'повтор'); if (ran.length !== n) fail('повторный разбор'); }
// 4. связь пропала посреди разбора: сказано; через время — телефон сам; вернулась — результат ноутбука главнее
go = hold(); await page.evaluate(() => { const m = window.__music; m.enqueue(m.lib.tracks[1].key); }); await seen(1, /Ноутбук «DOM»: Разделяю/, 'снова второй'); phone.net.cut(); await seen(1, /не на связи — доделает/, 'сказано про обрыв', 20000); await seen(1, /Телефон: |разобрал телефон/, 'телефон не ждёт вечно', 20000); await shot('lost'); await seen(1, /разобрал телефон, грубее · ноутбук ещё доделывает/, 'ноутбук доделывает', 60000);
go(); await sleep(1500); phone.net.up(); await seen(1, /· нейросеть/, 'отдал после обрыва', 20000); if (ran.filter((x) => /Вторая/.test(x)).length !== 2) fail('разборов «Второй»: ' + ran);
// 5. ноутбук не справился — телефон; программу закрыли посреди разбора — телефон сразу
broken = 'мало памяти'; await page.setInputFiles('#file', S4); await seen(3, /Телефон: |разобрал телефон/, 'после сбоя — телефон'); await seen(3, /разобрал телефон/, 'разобрал сам', 60000); broken = '';
go = hold(); await page.evaluate(() => { const m = window.__music; m.lib.track(m.lib.tracks[3].key).sum = null; m.enqueue(m.lib.tracks[3].key); }); await seen(3, /Ноутбук «DOM»: Разделяю/, 'четвёртый на ноутбуке'); L.off(); await L.j.bye(); L.j.stop(); await seen(3, /Телефон: |разобрал телефон/, 'закрыли программу — телефон сразу', 4000); await seen(3, /разобрал телефон/, 'доделал сам', 60000);
if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) fail('шире экрана'); if (errs.length) fail('ошибки страницы: ' + errs.slice(0, 5).join(' | '));
await browser.close(); phone.close(); console.log(bad ? 'pc: ошибок ' + bad : 'pc: OK'); process.exit(bad ? 1 : 0);
