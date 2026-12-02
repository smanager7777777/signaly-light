// Редактор в Chrome без железа (editor.htm?mock): node tests/editor-smoke.mjs [путь к Chrome] [папка со страницами]
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const exe = process.argv[2] || '/usr/bin/google-chrome';
// LANG: без UTF-8 Chrome в Linux заменяет русское имя скачиваемого файла на «download»
const browser = await pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox'], env: Object.assign({}, process.env, { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }) });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 }, acceptDownloads: true });
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
page.on('dialog', (d) => d.accept());
let failed = 0;
const fail = (m) => { console.error('editor: FAIL —', m); failed++; process.exitCode = 1; };
const ED = (fn) => page.evaluate(fn);
await page.goto('file://' + dir + '/editor.htm?mock');
await page.waitForFunction(() => window.__ed && window.__ed.cur && window.__ed.fleet.selOnline().length === 1, null, { timeout: 8000 });

// координаты на таймлайне
async function at(t, rowKind, zid) {
  const b = await page.locator('#tl').boundingBox();
  const p = await page.evaluate(([t, rowKind, zid]) => {
    const r = window.__ed.rows().find((q) => q.kind === rowKind && (!zid || (q.zone ? q.zone.id : q.plug.key) === zid));
    return [window.__ed.xOf(t), r.y + r.h / 2];
  }, [t, rowKind, zid]);
  return [b.x + p[0], b.y + p[1]];
}

// новый сценарий и имя
await page.click('#new');
await page.fill('#name', 'Проверка');
await page.waitForFunction(() => window.__ed.cur.name === 'Проверка');
// вторая зона на вкладке «Лента»
await page.click('#tabs button[data-tab="strip"]');
await page.click('text=+ Зона');
await page.waitForFunction(() => window.__ed.cur.zones.length === 2);
// зона 1: 1–30, зона 2: 31–60
let zin = page.locator('#insp table').nth(1).locator('input[type=number]');
await zin.nth(1).fill('30'); // «по» у первой
await zin.nth(2).fill('31'); // «с» у второй
await page.waitForFunction(() => { const z = window.__ed.cur.zones; return z[0].stop === 30 && z[1].start === 30 && z[1].stop === 60; });
const z1 = await ED(() => window.__ed.cur.zones[0].id), z2 = await ED(() => window.__ed.cur.zones[1].id);

// точка двойным щелчком на 2 с у первой зоны, эффект «Мигание», цвет
let [x, y] = await at(2000, 'zone', z1);
await page.mouse.dblclick(x, y);
await page.waitForFunction((z) => window.__ed.cur.tracks[z].length === 2 && window.__ed.sel.keys.length === 1, z1);
const kt = await ED(() => window.__ed.sel.keys[0].t);
if (kt !== 2000) fail('точка не в 2 с: ' + kt);
await page.selectOption('#insp select', 'blink');
await page.waitForFunction((z) => window.__ed.cur.tracks[z][1].look.fx === 'blink', z1);
const hex = page.locator('#insp input[type=text]').first();
await hex.fill('#00FF00');
await page.waitForFunction((z) => window.__ed.cur.tracks[z][1].look.c[0] === '#00FF00', z1);
// переход 1 с
await page.locator('#insp input[type=number]').nth(1).fill('1');
await page.waitForFunction((z) => window.__ed.cur.tracks[z][1].fade === 1000, z1);
// отмена / повтор
await page.click('#tl'); // фокус вне полей
await page.keyboard.press('Control+z');
await page.waitForFunction((z) => window.__ed.cur.tracks[z][1].fade === 0, z1);
await page.keyboard.press('Control+y');
await page.waitForFunction((z) => window.__ed.cur.tracks[z][1].fade === 1000, z1);
// перетаскивание точки на +3 с (привязка 0,1 с)
[x, y] = await at(2500, 'zone', z1);
const [x2] = await at(5500, 'zone', z1);
await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move((x + x2) / 2, y, { steps: 4 }); await page.mouse.move(x2, y, { steps: 4 }); await page.mouse.up();
await page.waitForFunction((z) => window.__ed.cur.tracks[z][1].t === 5000, z1, { timeout: 3000 }).catch(() => fail('перетаскивание: ' + 'не 5 с'));
// копировать / вставить на вторую дорожку в 10 с
await page.keyboard.press('Control+c');
[x, y] = await at(1, 'zone', z2);
const lb = await page.locator('#tl').boundingBox();
await page.mouse.click(lb.x + 20, y); // щелчок по названию — выбрана дорожка
await ED(() => window.__ed.player.seek(10000));
await page.waitForFunction(() => window.__ed.pos === 10000);
await page.keyboard.press('Control+v');
await page.waitForFunction((z) => (window.__ed.cur.tracks[z] || []).some((k) => k.t === 10000 && k.look.fx === 'blink'), z2, { timeout: 3000 }).catch(() => fail('вставка на вторую дорожку'));
// метка с остановкой
await ED(() => window.__ed.player.seek(15000));
await page.click('#addMark');
await page.waitForFunction(() => window.__ed.cur.marks.length === 1);
await page.locator('#insp input[type=checkbox]').check();
await page.waitForFunction(() => window.__ed.cur.marks[0].stop === true);

// предпросмотр: в 1 с первая зона — исходный цвет, в 5,5 с — середина перехода к зелёному мигающему
const pix = (t, led) => page.evaluate(([t, led]) => Render.device(window.__ed.cur, 'A', t)[led], [t, led]);
const p0 = await pix(1000, 0);
if (p0.join() !== '255,176,96') fail('предпросмотр в 1 с: ' + p0);
// проба на ленте: заглушка получает участки и цвета
await page.check('#proba');
await ED(() => window.__ed.player.seek(11000, { show: true }));
await page.waitForFunction(() => { const s = window.__mockFetch.devices['192.168.1.50'].state; return s.seg.length === 2 && s.seg[0].stop === 30 && s.seg[1].fx === 1; }, null, { timeout: 4000 })
  .catch(async () => fail('проба: на ленте ' + JSON.stringify(await ED(() => window.__mockFetch.devices['192.168.1.50'].state.seg.map((s) => [s.start, s.stop, s.fx, s.col[0].join()])))));
// пуск: время идёт, на метке ждёт
await ED(() => window.__ed.player.seek(14000));
await page.click('#play');
await page.waitForFunction(() => window.__ed.player.state === 'wait', null, { timeout: 4000 }).catch(() => fail('метка с остановкой не остановила'));
if ((await page.textContent('#play')).indexOf('Дальше') < 0) fail('кнопка не «Дальше»');
await page.click('#play');
await page.waitForFunction(() => window.__ed.player.state === 'play' && window.__ed.pos > 15100, null, { timeout: 3000 }).catch(() => fail('«Дальше» не продолжил'));
await page.click('#play'); // пауза
await page.uncheck('#proba');

// экспорт → импорт: тот же сценарий уже есть
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exp')]);
const file = await dl.path();
const text = fs.readFileSync(file, 'utf8');
if (!/"format": "signaly-light"/.test(text) || !/Проверка/.test(text)) fail('экспорт: нет сценария');
if (dl.suggestedFilename() !== 'Проверка.svet.json') fail('имя файла: ' + dl.suggestedFilename());
await page.setInputFiles('#impFile', file);
await page.waitForFunction(() => /уже есть/.test(document.getElementById('status').textContent));
// испорченный файл — понятная ошибка
const bad = path.join(path.dirname(file), 'bad.json'); fs.writeFileSync(bad, '{"x":');
await page.setInputFiles('#impFile', bad);
await page.waitForFunction(() => /не JSON/.test(document.getElementById('status').textContent));
// на контроллер и обратно
await page.click('#sync');
await page.waitForFunction(() => /записана на контроллер/.test(document.getElementById('status').textContent), null, { timeout: 4000 });
const remote = await ED(() => window.__mockFetch.devices['192.168.1.50'].files['/sgl-lib.json']);
if (!remote || remote.indexOf('Проверка') < 0) fail('на контроллере нет библиотеки');
// перезагрузка: сценарий на месте
const id = await ED(() => window.__ed.cur.id);
await page.waitForTimeout(500);
await page.reload();
await page.waitForFunction(() => window.__ed && window.__ed.cur);
const after = await ED(() => ({ id: window.__ed.cur.id, n: window.__ed.cur.tracks[window.__ed.cur.zones[0].id].length, m: window.__ed.cur.marks.length }));
if (after.id !== id || after.n !== 2 || after.m !== 1) fail('после перезагрузки: ' + JSON.stringify(after));
// удаление точки клавишей
[x, y] = await at(5100, 'zone', z1);
await page.mouse.click(x, y);
await page.keyboard.press('Delete');
await page.waitForFunction((z) => window.__ed.cur.tracks[z].length === 1, z1).catch(() => fail('Delete не удалил'));
// эффект WLED по имени
[x, y] = await at(20000, 'zone', z1);
await page.mouse.dblclick(x, y);
await page.selectOption('#insp select', 'wled');
await page.locator('#insp input[list=wfxList]').fill('Aurora');
await page.waitForFunction((z) => window.__ed.cur.tracks[z].some((k) => k.look.fx === 'wled' && k.look.wfx === 'Aurora'), z1);

// ---- Свет-04: розетки, рамка, переход мышью, сдвиг, шаблоны, буфер между сценариями ----
await page.click('#tabs button[data-tab=strip]');
await page.click('#addPlug');
await page.waitForFunction(() => window.__ed.cur.plugs.length === 1);
await page.locator('#insp input[placeholder=IP]').fill('192.168.1.60');
await page.waitForFunction(() => window.__ed.cur.plugs[0].ip === '192.168.1.60');
[x, y] = await at(3000, 'plug', 'P1');
await page.mouse.dblclick(x, y);
await page.waitForFunction(() => (window.__ed.cur.ptracks.P1 || []).length === 1 && window.__ed.cur.ptracks.P1[0].on === true).catch(() => fail('точка розетки'));
[x, y] = await at(6000, 'plug', 'P1');
await page.mouse.dblclick(x, y);
await page.waitForFunction(() => window.__ed.cur.ptracks.P1.length === 2 && window.__ed.cur.ptracks.P1[1].on === false).catch(() => fail('вторая точка розетки — выкл'));
// рамка: Alt+перетаскивание через зону и розетку
const zq = await page.evaluate((z) => window.__ed.cur.tracks[z].map((k) => k.t), z1);
const [bx0, by0] = await at(500, 'zone', z1); const [bx1, by1] = await at(7000, 'plug', 'P1');
await page.keyboard.down('Alt'); await page.mouse.move(bx0, by0 - 15); await page.mouse.down(); await page.mouse.move(bx1, by1 + 10, { steps: 5 }); await page.mouse.up(); await page.keyboard.up('Alt');
const nsel = await page.evaluate(() => [window.__ed.sel.keys.length, window.__ed.sel.pkeys.length]);
const inBox = await page.evaluate(() => window.__ed.sel.keys.every((k) => k.t >= 300 && k.t <= 7300));
if (nsel[1] !== 2 || !inBox) fail('рамка: ' + nsel + ' / ' + zq);
await page.keyboard.press('Escape');
// переход мышью: выбрать точку, тянуть белый квадрат
await page.evaluate(() => window.__ed.seekTo(9000));
await page.click('#addKey');
const kq = await page.evaluate(() => window.__ed.sel.keys[0]);
const ft = await page.evaluate((k) => { const r = window.__ed.rows().find((q) => q.zone && q.zone.id === k.zid); return [window.__ed.xOf(k.t), r.y + r.h - 7]; }, kq);
const tb = await page.locator('#tl').boundingBox();
await page.mouse.move(tb.x + ft[0], tb.y + ft[1]); await page.mouse.down(); await page.mouse.move(tb.x + ft[0] + 60, tb.y + ft[1], { steps: 4 }); await page.mouse.up();
const fq = await page.evaluate((k) => window.__ed.cur.tracks[k.zid].find((m) => m.t === k.t).fade, kq);
if (!(fq > 500)) fail('переход мышью: ' + fq);
// шаблон вида
await page.click('#insp button:text("+ Шаблон")');
await page.waitForFunction(() => document.querySelectorAll('#tplSel option').length === 2);
// сдвиг всего после курсора
const len0 = await page.evaluate(() => window.__ed.cur.len);
await page.evaluate(() => window.__ed.seekTo(5000));
await page.click('#tabs button[data-tab=scn]');
await page.fill('#shiftSec', '2');
await page.click('#shiftBtn');
const sh = await page.evaluate(() => [window.__ed.cur.len, window.__ed.cur.ptracks.P1.map((k) => k.t).join()]);
if (sh[0] !== len0 + 2000 || sh[1] !== '3000,8000') fail('сдвиг: ' + sh);
// буфер между сценариями
await page.evaluate((k) => { window.__ed.seekTo(0); }, kq);
[x, y] = await at(9000 + 2000, 'zone', z1);
await page.mouse.click(x + 3, y);
await page.keyboard.press('Control+c');
const id0 = await page.evaluate(() => window.__ed.cur.id);
await page.click('#new');
await page.waitForFunction((n) => window.__ed.cur.id !== n, id0);
await page.evaluate(() => window.__ed.seekTo(1000));
await page.locator('#tl').focus();
await page.keyboard.press('Control+v');
await page.waitForFunction(() => Object.values(window.__ed.cur.tracks).some((a) => a.some((k) => k.t === 1000)), null, { timeout: 3000 }).catch(async () => fail('вставка в другой сценарий: ' + await page.textContent('#status') + ' ' + await page.evaluate(() => localStorage.getItem('signaly-light.ed.clip'))));
await page.screenshot({ path: '/tmp/editor-smoke.png' });
if (errs.length) fail('ошибки страницы: ' + errs.join(' | '));
await browser.close();
if (!failed) console.log('editor: OK');
