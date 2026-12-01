// Пульт: сценарии, аварийный свет, перезагрузка контроллера (light.htm?mock): node tests/pult-smoke.mjs [Chrome] [папка]
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const exe = process.argv[2] || '/usr/bin/google-chrome';
const browser = await pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 400, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const fail = (m) => { console.error('pult: FAIL —', m); failed++; process.exitCode = 1; };
const W = (fn, arg, t) => page.waitForFunction(fn, arg, { timeout: t || 5000 });
const A = '192.168.1.50';
await page.goto('file://' + dir + '/light.htm?mock');
await W(() => document.getElementById('dot').classList.contains('ok'));
// сценарий в памяти контроллера (как после «Сохранить на контроллер» в редакторе)
await page.evaluate(() => {
  const s = Scene.create({ leds: 60, devName: 'WLED-заглушка' });
  s.name = 'Проба пульта'; s.len = 6000;
  s.zones = [{ id: 'z1', name: 'Лево', dev: 'A', start: 0, stop: 20 }, { id: 'z2', name: 'Право', dev: 'A', start: 20, stop: 60 }];
  s.tracks = { z1: [{ t: 0, look: { fx: 'solid', c: ['#FF0000'] } }, { t: 1000, look: { fx: 'solid', c: ['#0000FF'] } }], z2: [{ t: 0, look: { fx: 'blink', c: ['#00FF00', '#000000'] } }] };
  s.marks = [{ t: 2000, name: 'Ждём', stop: true }];
  window.__mockFetch.devices['192.168.1.50'].files['/sgl-lib.json'] = Scene.libraryFile([Scene.validate(s).scenario]);
});
await page.click('#scnRefresh');
await W(() => /Проба пульта/.test(document.getElementById('scnSel').textContent));
if (!/→ WLED-заглушка/.test(await page.textContent('#scnMap'))) fail('куда играет: ' + await page.textContent('#scnMap'));
// пуск: участки разложены, цвета на месте
await page.click('#scnPlay');
const D = (fn, t) => page.waitForFunction((f) => new Function('d', 'v', 'return ' + f)(window.__mockFetch.devices['192.168.1.50'], window.__mockFetch.view('192.168.1.50')), fn, { timeout: t || 5000 });
await D('d.state.seg.length === 2 && d.state.seg[0].stop === 20 && v[0] === "FF0000" && d.state.seg[1].fx === 1');
await D('v[0] === "0000FF"', 3000);
// метка с остановкой → «Дальше»
await W(() => window.__pult.player.state === 'wait', null, 4000);
if (!/Ждём/.test(await page.textContent('#scnWait'))) fail('нет надписи «ждёт оператора»');
if ((await page.textContent('#scnPlay')).indexOf('Дальше') < 0) fail('кнопка не «Дальше»');
await page.click('#scnPlay');
await W(() => window.__pult.player.state === 'play' && window.__pult.player.time() > 2100);
// яркость сценария
await page.evaluate(() => { const r = document.getElementById('scnDim'); r.value = 50; r.dispatchEvent(new Event('input')); });
await D('d.state.bri === 128');
// аварийный свет: сценарий на паузе, вся лента одним участком
await page.click('#emOn');
await D('d.state.on && d.state.seg.length === 1 && d.state.seg[0].stop === 60 && d.state.bri === 204');
if (await page.evaluate(() => window.__pult.player.state) !== 'pause') fail('сценарий не на паузе после аварийного');
if ((await page.textContent('#scnPlay')).indexOf('Продолжить') < 0) fail('нет «Продолжить»');
// продолжить — свет сценария вернулся
await page.click('#scnPlay');
await D('d.state.seg.length === 2 && v[0] === "0000FF"');
// перезагрузка контроллера во время сценария → участки снова на месте
await page.evaluate(() => window.__mockFetch.reboot('192.168.1.50'));
await D('d.state.seg.length === 2 && v[0] === "0000FF"', 9000);
// погасить всё
await page.click('#emOff');
await D('!d.state.on');
await page.click('#scnStop').catch(() => {});
await W(() => window.__pult.player.state === 'stop' || window.__pult.player.state === 'pause');
// файл сценария с телефона
const tmp = path.join(os.tmpdir(), 'svet-pult-test.svet.json');
fs.writeFileSync(tmp, JSON.stringify({ format: 'signaly-light', type: 'scenario', v: 1, scenario: { id: 's-file', name: 'Из файла', len: 3000, zones: [{ id: 'a', dev: 'A' }], devices: [{ key: 'A', leds: 60 }], tracks: { a: [{ t: 0, look: { fx: 'rainbow' } }] } } }));
if (await page.evaluate(() => window.__pult.player.state) === 'pause') await page.click('#scnStop');
await page.setInputFiles('#scnFile', tmp);
await W(() => /Из файла/.test(document.getElementById('scnSel').textContent));
await W(() => /sgl-lib/.test(JSON.stringify(Object.keys(window.__mockFetch.devices['192.168.1.50'].files))) && window.__mockFetch.devices['192.168.1.50'].files['/sgl-lib.json'].indexOf('Из файла') > 0, null, 4000)
  .catch(() => fail('файл не попал в память контроллера'));
// «Ещё эффекты»: радуга из каталога
await page.locator('#fxMore').scrollIntoViewIfNeeded();
await page.selectOption('#fxMore', 'cat:rainbow');
await D('d.state.on && d.state.seg.every((s) => s.fx === 9)');
await page.selectOption('#fxMore', 'wled:Aurora');
await D('d.state.seg.every((s) => s.fx === 38)');
// ночной режим
await page.check('#night');
if (!(await page.evaluate(() => document.documentElement.classList.contains('night')))) fail('ночной режим');
await page.reload();
await W(() => document.documentElement.classList.contains('night') && document.getElementById('dot').classList.contains('ok'));
await page.uncheck('#night');
await page.screenshot({ path: '/tmp/pult-smoke.png', fullPage: false });
if (errs.length) fail('ошибки страницы: ' + errs.join(' | '));
await browser.close();
if (!failed) console.log('pult: OK');
