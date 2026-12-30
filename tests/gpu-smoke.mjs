// «Видеокарта» на экране «Музыка» в Chrome на выдуманной программе: надпись «Считает», кнопка проверки, таблица, отчёт, обновление после трека с телефона.
// node tests/gpu-smoke.mjs [Chrome] [папка]; SHOT=/путь — снимок
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'dist');
const browser = await pw.chromium.launch({ executablePath: process.argv[2] || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const fail = (m) => { console.error('gpu-smoke: FAIL —', m); process.exitCode = 1; };
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(String(e)));
await page.addInitScript(() => {
  const NV = 'NVIDIA Проба 4060', IN = 'Intel Проба', cards = [{ id: 0, name: IN, vendor: 0x8086, drv: '31.0' }, { id: 1, name: NV, vendor: 0x10de, drv: '32.0.15' }], ways = (w) => Array(6).fill(w), ok = (ms, off) => ({ ms, off });
  const RES = { v: 1, at: '2026-12-30T12:00', sec: 58, cpu: [900, 2600, 2600, 2600, 2600, 1300], rows: [{ card: 1, name: NV, way: 'dml', a: ok(120, 0.00002), b: { err: '0x887A0006 device hung' }, c: ok(90, 0.0001) }, { card: 1, name: NV, way: 'web', a: ok(150, 0.00001), b: ok(420, 0.0002), c: ok(110, 0.00001) }, { card: 0, name: IN, way: 'dml', a: ok(700, 330.75), b: ok(3000, 2), c: ok(900, 0.5) }], plan: { card: 1, name: NV, ways: ['dml', 'web', 'web', 'web', 'web', 'dml'], ms: 1900, cpu: 12600, off: 0.0003 }, whys: [{ name: IN, why: 'DirectML — сжатие — считает неверно (33075 %)' }] };
  const G = window.__gpu = { on: {}, card: { cards, off: '', res: null, skip: {} }, RES, NV, stop: 0, hold: null }, info = () => ({ missing: [], beats: 3, parts: 8, fine: true, engine: 'native', why: '', threads: 8, cpu: 'Проба i7', mem: 16, note: { low: '', fine: true }, gpu: { cpuMs: 0 }, card: JSON.parse(JSON.stringify(G.card)) });
  const el = { kind: 'windows', info: async () => ({ version: '9.9.9', name: 'проба' }), libGet: () => null, libSet() {}, ai: async (cmd) => { if (cmd === 'info') return info(); if (cmd === 'stop') { G.stop++; return null; } if (cmd === 'gpu') { G.on.onAi({ p: 0.3, w: G.NV + ' — WebGPU' }); await new Promise((r) => { G.hold = r; }); if (G.bad) throw new Error(G.bad); G.card.res = RES; return info(); } throw new Error('?'); }, models: async () => [], phone: async () => ({ phones: [], on: 0, job: null, left: 0 }), subnets: async () => [], mdns: async () => [] };
  window.SvetNative = new Proxy(el, { get: (t, k) => (k in t ? t[k] : /^on[A-Z]/.test(k) ? (f) => { G.on[k] = f; } : k === 'then' ? undefined : async () => null) });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { G.copy = t; } } });
});
const text = (s) => page.textContent(s), see = (re, sel) => page.waitForFunction(([r, q]) => new RegExp(r).test((document.querySelector(q) || {}).textContent || ''), [re, sel || '#aiBy'], { timeout: 5000 }).catch(async () => fail('ждали «' + re + '», есть: ' + await text('#aiBox')));
await page.goto('file://' + dir + '/music.htm?mock'); await page.waitForFunction(() => window.__music); await page.click('#nav [data-sec="tracks"]');
await see('^Считает: видеокарта ещё не проверена'); await page.click('#gpuTest'); await see('Проверяю видеокарту, около минуты: 30 % — NVIDIA Проба 4060 — WebGPU', '#gpuGo'); if (await page.locator('#gpuTest').count()) fail('вторая проверка сразу'); await page.click('#gpuStop'); if (await page.evaluate(() => __gpu.stop) !== 1) fail('не остановить');
await page.evaluate(() => __gpu.hold()); await see('^Считает: видеокарта NVIDIA Проба 4060, кусок за 1,9 с \\(процессор — 13 с\\)\\.$'); await page.click('#gpuMore summary');
{ const t = await text('#gpuMore'); for (const w of ['сжатие 0,1 с, расхождение 0,00 %', 'обход ошибка 0x887A0006', 'сжатие 0,7 с, расхождение 33075 %', 'Выбрано: NVIDIA Проба 4060 — DirectML + WebGPU']) if (!t.includes(w)) fail('в таблице нет «' + w + '»: ' + t); }
await page.click('#aiRep'); { const t = await page.evaluate(() => __gpu.copy); if (!/Свет 9\.9\.9/.test(t) || !/№1 NVIDIA Проба 4060, драйвер 32\.0\.15/.test(t) || !/WebGPU — сжатие/.test(t)) fail('отчёт: ' + t); }
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-gpu.png' });
// трек с телефона: проверка закончилась сама — надпись меняется без перезапуска
await page.evaluate(() => { const r = JSON.parse(JSON.stringify(__gpu.RES)); r.plan = null; r.whys.unshift({ name: __gpu.NV, why: 'WebGPU — медленнее процессора' }); __gpu.on.onGpu({ cards: __gpu.card.cards, off: '', res: r, skip: {} }); }); await see('процессор — видеокарта не подошла\\. NVIDIA Проба 4060: WebGPU — медленнее процессора\\. Intel Проба: DirectML — сжатие — считает неверно \\(33075 %\\)\\.$');
await page.evaluate(() => __gpu.on.onGpu({ cards: __gpu.card.cards, off: '', res: null, skip: { '1:dml': 'остановилась на треке: память' } })); await see('процессор — остановилась на треке: память; на следующем треке попробую другие способы');
await page.evaluate(() => { __gpu.bad = 'мало свободной памяти'; }); await page.click('#gpuTest'); await page.waitForFunction(() => document.querySelector('#gpuGo')); await page.evaluate(() => __gpu.hold()); await see('Проверка не закончена: мало свободной памяти\\.', '#aiBox');
await page.evaluate(() => { __gpu.card = { cards: [], off: 'Windows не видит видеокарты', res: null, skip: {} }; __gpu.on.onGpu(__gpu.card); }); await see('^Считает: процессор — Windows не видит видеокарты\\.$'); if (await page.locator('#gpuTest').count()) fail('кнопка без видеокарты');
if (errs.length) fail('ошибки страницы: ' + errs.slice(0, 3).join(' | ')); await browser.close(); if (!process.exitCode) console.log('gpu-smoke: OK');
