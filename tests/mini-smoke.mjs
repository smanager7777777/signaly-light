// Упрощённый редактор для телефона (mini.htm) поверх пульта и сам по себе: node tests/mini-smoke.mjs [Chrome] [папка]
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await pw.chromium.launch({ executablePath: process.argv[2] || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
const errs = []; page.on('pageerror', (e) => errs.push(String(e))); page.on('dialog', (d) => d.accept());
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.error('mini: FAIL —', m, JSON.stringify(a), '≠', JSON.stringify(b)); process.exitCode = 1; } };
const S = (fn, arg) => page.evaluate(fn, arg);
await page.goto('file://' + dir + '/mini.htm?mock');
await page.waitForFunction(() => window.__mini && window.__mini.cur && window.__mini.fleet.selOnline().length);
await page.fill('#name', 'С телефона');
await page.fill('#len', '12'); await page.dispatchEvent('#len', 'change');
eq(await S(() => __mini.cur.len), 12000, 'длина');
// точка на 3 с: синяя, яркость, переход
await S(() => __mini.seek(3000)); await page.click('#pAdd');
await page.locator('.pt.open input[type=color]').first().evaluate((n) => { n.value = '#0000ff'; n.dispatchEvent(new Event('input')); });
await page.locator('.pt.open .sl input').first().evaluate((n) => { n.value = 128; n.dispatchEvent(new Event('input')); });
await page.locator('.pt.open .row').last().locator('input').fill('1.5');
await page.locator('.pt.open .row').last().locator('input').dispatchEvent('change');
eq(await S(() => { const k = __mini.cur.tracks.z1[1]; return [k.t, k.fade, k.look.c[0], k.look.bri]; }), [3000, 1500, '#0000FF', 128], 'точка');
// сдвиг времени и эффект
await page.fill('.pt.open .pTime', '4.2'); await page.dispatchEvent('.pt.open .pTime', 'change');
await page.selectOption('.pt.open .pFx', 'breathe');
eq(await S(() => { const k = __mini.cur.tracks.z1[1]; return [k.t, k.look.fx]; }), [4200, 'breathe'], 'время и эффект');
// зона пополам, границы, метка с ожиданием
await page.click('#zAdd');
eq(await S(() => __mini.cur.zones.map((z) => [z.start, z.stop])), [[0, 30], [30, 60]], 'зоны');
await page.fill('#zFrom', '41'); await page.dispatchEvent('#zFrom', 'change');
eq(await S(() => __mini.cur.zones[1].start), 40, 'граница');
await S(() => __mini.seek(6000)); await page.click('#mAdd');
await page.locator('#marks input[type=checkbox]').check();
eq(await S(() => __mini.cur.marks), [{ t: 6000, name: 'Метка 1', stop: true }], 'метка');
// отмена, сохранность, проба на ленте
await page.click('#undo'); eq(await S(() => __mini.cur.marks[0].stop), false, 'отмена');
eq(await S(() => __mini.lib.get(__mini.cur.id).name), 'С телефона', 'сохранено в библиотеке');
await page.check('#proba');
await S(() => __mini.seek(5900));
await page.waitForFunction(() => { const st = __mini.fleet.selOnline()[0].client.state; return st.seg.length === 2 && st.seg[0].fx === 2; }, null, { timeout: 5000 }).catch(() => { console.error('mini: FAIL — проба на ленте'); process.exitCode = 1; });
eq(await S(() => document.documentElement.scrollWidth <= innerWidth), true, 'не шире экрана');
if (errs.length) { console.error('mini: FAIL —', errs); process.exitCode = 1; }
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
await browser.close();
if (!process.exitCode) console.log('mini: OK');
