// Выбор цвета и наборы на всех страницах в Chrome на заглушке: node tests/colors-smoke.mjs [Chrome] [папка]; SHOT=/путь — снимки
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'dist');
const browser = await pw.chromium.launch({ executablePath: process.argv[2] || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const fail = (m) => { console.error('colors-smoke: FAIL —', m); process.exitCode = 1; }, step = async (n, fn) => { try { await fn(); } catch (e) { fail(n + ': ' + String(e.message || e).split('\n')[0]); } };
const ctx = await browser.newContext({ viewport: { width: 620, height: 940 } }), errs = [], open = async (p) => { const g = await ctx.newPage(); g.on('pageerror', (e) => errs.push(p + ': ' + e)); await g.goto('file://' + dir + '/' + p + '?mock'); return g; }, shot = async (g, n) => { if (process.env.SHOT) await g.screenshot({ path: process.env.SHOT + '-' + n + '.png' }); };
const wide = async (g, n) => { const r = await g.evaluate(() => [...document.querySelectorAll('.cpk')].map((b) => { const q = b.getBoundingClientRect(); return [b.scrollWidth - b.clientWidth, q.left, innerWidth - q.right, q.top, innerHeight - q.bottom].map(Math.round); })); if (!r.length || r.some((x) => x[0] > 1 || x.slice(1).some((y) => y < 0))) fail(n + ': окно не помещается ' + JSON.stringify(r)); };
const own = (g) => g.evaluate(() => JSON.parse(localStorage.getItem('signaly-light.colors.sets') || '[]')), view = (g) => g.evaluate(() => window.__mockFetch.view('192.168.1.50'));
const pult = await open('light.htm'); await pult.waitForFunction(() => document.getElementById('dot').classList.contains('ok'));
await step('пульт: окно выбора', async () => {
  await pult.click('#colGrid'); await pult.waitForSelector('.cpk'); await wide(pult, 'пульт'); await shot(pult, 'pick'); const r = await pult.locator('.cpk-sp').boundingBox();
  await pult.mouse.click(r.x + r.width / 3, r.y + r.height / 2); await pult.waitForFunction(() => window.__mockFetch.view('192.168.1.50').every((c) => /^(0[0-9A-F]|1[0-9A-F])F[A-F0-9](0|1)/.test(c)), null, { timeout: 5000 }); // треть ширины, середина — чистый зелёный
  await pult.locator('.cpk-gr button').nth(12 * 4).click(); await pult.waitForFunction(() => window.__mockFetch.view('192.168.1.50')[0] === 'FF0000', null, { timeout: 5000 }); if (await pult.inputValue('.cpk input[type=text]') !== '#FF0000') fail('код цвета'); await pult.click('#cpkOk');
  await pult.click('#colGrid'); if ((await pult.locator('#cpkRecent button').first().getAttribute('title')) !== '#FF0000') fail('последние использованные'); await pult.locator('.cpk-gr button').nth(12 * 4 + 6).click(); await pult.click('#cpkNo'); await pult.waitForFunction(() => window.__mockFetch.view('192.168.1.50')[0] === 'FF0000', null, { timeout: 5000 });
});
await step('пульт: наборы', async () => {
  await pult.selectOption('#csSel', 'ocean'); await pult.locator('#csSw button').nth(1).click(); await pult.waitForFunction(() => window.__mockFetch.view('192.168.1.50')[5] === '0A6CFF', null, { timeout: 5000 });
  await pult.click('#csGrad'); await pult.waitForFunction(() => { const v = window.__mockFetch.view('192.168.1.50'); return v[0] === '0A6CFF' && v[59] === '5CF0D8' && v[20] !== v[40]; }, null, { timeout: 5000 });
  await pult.click('#csEdit'); await pult.click('.cpk [data-pal="new"]'); await pult.fill('.cpk-nm', 'Пустыня'); await pult.press('.cpk-nm', 'Enter'); await pult.click('.cpk [data-role="1"]'); await pult.waitForSelector('.cpk-sp'); await pult.fill('.cpk input[maxlength="7"]', '#FFAA33'); await wide(pult, 'пульт, набор'); await shot(pult, 'sets'); await pult.click('#cpkOk'); await pult.click('#cpkSetsOk');
  const l = await own(pult); if (l.length !== 1 || l[0].name !== 'Пустыня' || l[0].c[1] !== '#FFAA33') fail('новый набор: ' + JSON.stringify(l)); if (!/Пустыня/.test(await pult.textContent('#csSel'))) fail('набор не появился на пульте');
});
const mus = await open('music.htm'); await mus.waitForFunction(() => window.__music);
await step('музыка: те же наборы', async () => {
  await mus.setViewportSize({ width: 1366, height: 700 }); await mus.click('#nav [data-sec="light"]'); await mus.click('#tabs [data-tab="colors"]'); const id = (await own(mus))[0].id; await mus.click('[data-pal="' + id + '"]'); let c = await mus.evaluate(() => JSON.parse(localStorage.getItem('signaly-light.music.commonTune'))); if (c.palette !== 'custom' || c.pid !== id || c.colors[1] !== '#FFAA33') fail('палитра музыки: ' + JSON.stringify(c)); await shot(mus, 'music');
  // готовый набор менять нельзя — делается копия; удаление — в два нажатия
  await mus.click('[data-pal="forest"]'); await mus.click('#pals [data-act="copy"]'); await mus.waitForFunction(() => /Лес — мой/.test(document.getElementById('pals').textContent)); await mus.click('#pals [data-role="3"]'); await mus.locator('.cpk-gr button').nth(12 * 4 + 9).click(); await mus.click('#cpkOk'); let l = await own(mus); if (l.length !== 2 || l[1].c[3] !== await mus.evaluate(() => ColorPick.GRID[4][9]) || await mus.evaluate(() => Colors.READY.forest.c[3]) !== '#FFD23C') fail('копия готового: ' + JSON.stringify(l));
  await mus.click('#pals [data-act="del"]'); if ((await own(mus)).length !== 2) fail('удалён с первого нажатия'); await mus.click('#pals [data-act="del"]'); l = await own(mus); c = await mus.evaluate(() => JSON.parse(localStorage.getItem('signaly-light.music.commonTune'))); if (l.length !== 1 || c.palette !== 'custom' || c.colors.length !== 5) fail('удаление: цвета остаются — ' + JSON.stringify(c)); if (!await mus.isVisible('#pals [data-act="keep"]')) fail('цвета без набора'); await mus.click('[data-pal="' + id + '"]');
});
await step('поменяли набор на пульте — поменялся в музыке', async () => {
  await pult.click('#csEdit'); const id = (await own(pult))[0].id; await pult.click('.cpk [data-pal="' + id + '"]'); await pult.click('.cpk [data-role="2"]'); await pult.fill('.cpk input[maxlength="7"]', '#12AB34'); await pult.click('#cpkOk'); await pult.click('#cpkSetsOk'); await mus.waitForFunction(() => __music.colorSets.own()[0].c[2] === '#12AB34'); await mus.waitForTimeout(200); if (!/18, 171, 52/.test(await mus.locator('#pals [data-role="2"] i').getAttribute('style'))) fail('в музыке прежний цвет');
});
await step('редактор: поле цвета и набор на точки', async () => {
  const ed = await open('editor.htm'); await ed.waitForFunction(() => window.__ed); await ed.setViewportSize({ width: 1366, height: 768 });
  await ed.evaluate(() => { const e = window.__ed, z = e.cur.zones[0].id, n = Scene.clone(e.cur); n.tracks[z] = [0, 1000, 2000, 3000].map((t) => ({ t, fade: 0, look: { fx: 'solid', c: ['#FFFFFF', '#000000'], bri: 255 } })); e.commit(Scene.validate(n).scenario); e.select(n.tracks[z].map((k) => ({ zid: z, t: k.t }))); }); await ed.waitForSelector('#setPaint', { timeout: 4000 }); await ed.selectOption('#setSel', 'neon'); await ed.click('#setPaint');
  const c = await ed.evaluate(() => window.__ed.cur.tracks[window.__ed.cur.zones[0].id].map((k) => k.look.c[0])); if (c.join() !== '#FF1E9C,#5A2BFF,#00E0FF,#FF1E9C') fail('раскрасить по набору: ' + c);
  await ed.locator('#insp input[type=color]').first().click(); await ed.waitForSelector('.cpk'); await ed.locator('.cpk-gr button').nth(12 * 4 + 6).click(); await shot(ed, 'editor'); await ed.click('#cpkOk'); const d = await ed.evaluate(() => window.__ed.cur.tracks[window.__ed.cur.zones[0].id].map((k) => k.look.c[0])); if (new Set(d).size !== 1 || d[0] !== '#00FF00') fail('цвет точек: ' + d); await ed.close();
});
await step('телефон', async () => {
  const p = await open('mini.htm'); await p.setViewportSize({ width: 360, height: 640 }); await p.evaluate(() => ColorPick.open({ value: '#336699' })); await p.waitForTimeout(200); await wide(p, 'телефон, градиент'); if (await p.isVisible('.cpk-gr')) fail('на телефоне — вкладками'); await shot(p, 'phone1'); await p.click('.cpk-tabs [data-t="grid"]'); if (!await p.isVisible('.cpk-gr') || await p.isVisible('.cpk-sp')) fail('вкладка «Сетка»'); await wide(p, 'телефон, сетка'); await shot(p, 'phone2'); if (await p.evaluate(() => window.__back()) !== true || await p.locator('.cpk').count()) fail('«назад» закрывает окно'); await p.close();
});
if (errs.length) fail('ошибки страницы: ' + [...new Set(errs)].slice(0, 5).join(' | '));
await browser.close(); if (!process.exitCode) console.log('colors-smoke: OK');
