// Страницы приложения Android в Chrome с подставным мостом Capacitor: поиск по mDNS, переезд контроллера, получение пакета,
// редактор поверх пульта, «назад», сцены с аварийными розетками. node tests/phone-smoke.mjs [Chrome] [папка]
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const Scene = require('../scene.js'), Pack = require('../pack.js');
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await pw.chromium.launch({ executablePath: process.argv[2] || '/usr/bin/google-chrome', args: ['--no-sandbox', '--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 400, height: 850 }, hasTouch: true });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
const fail = (m) => { console.error('phone: FAIL —', m); process.exitCode = 1; };
const W = (fn, arg, t, what) => page.waitForFunction(fn, arg, { timeout: t || 6000 }).catch(() => fail(what || String(fn)));
const s = Scene.create({ name: 'С компьютера', leds: 60 });
s.tracks.z1 = [{ t: 0, fade: 0, look: { fx: 'solid', c: ['#00FF00'], bri: 255 } }];
const pack = Pack.build({ name: 'Пакет', scenarios: [s], quick: [{ name: 'Моя сцена', look: Scene.defaultLook('solid'), plugs: 'on' }] });
await page.addInitScript((bytes) => {
  if (window.parent !== window) return;
  const subs = {}, log = (window.__log = []);
  let mock = null; // сеть телефона — заглушка: 192.168.5.20 и розетка .60 без CORS
  const net = () => { if (!mock) { mock = window.__net = WledMock.createMockFetch({ hosts: ['192.168.5.20'], plugs: { '192.168.5.60': { kind: 'tasmota' } }, delay: 1 }); } return mock; };
  window.__ip = '192.168.5.20';
  const real = window.fetch.bind(window);
  window.fetch = (u, i) => (String(u).startsWith('blob:') ? real(u, i) : Promise.reject(new TypeError('Failed to fetch'))); // WebView «не пускает» — должен выручить плагин
  window.Capacitor = {
    isNativePlatform: () => true, convertFileSrc: (p) => p,
    Plugins: { Svet: {
      info: async () => ({ version: '0.5.7', name: 'Телефон' }),
      mdns: async (o) => { log.push('mdns ' + o.service); return { list: o.service === '_wled._tcp' && window.__ip ? [{ ip: window.__ip, port: 80, name: 'x' }] : [] }; },
      subnets: async () => ({ list: ['192.168.5'] }),
      http: async (o) => { const r = await net()(o.url, { method: o.method, body: o.body || undefined }); return { status: r.status, body: r.text ? await r.text() : JSON.stringify(await r.json()) }; },
      awake: async (o) => { log.push('awake ' + o.on + ' ' + o.play); },
      receiveStart: async () => { log.push('recv'); return { ip: '192.168.5.9', port: 47811 }; }, receiveStop: async () => { log.push('stop'); },
      packUsed: async () => {}, packPart: async (o) => { log.push('part ' + o.name + ' ' + o.first); }, packDone: async (o) => { log.push('done ' + o.how); return { saved: true, where: '' }; },
      addListener: (e, fn) => { subs[e] = fn; },
    } },
  };
  window.__give = (from) => subs.pack({ path: URL.createObjectURL(new Blob([new Uint8Array(bytes)])), name: 'п.svetpack', from });
}, [...pack]);
await page.goto('file://' + dir + '/light.htm');
await W(() => window.__pult && window.__pult.fleet.selOnline().length === 1, null, 8000, 'контроллер не нашёлся сам');
if (await page.evaluate(() => document.getElementById('ver').textContent) !== '0.5.7') fail('версия приложения');
for (const id of ['host', 'packSend', 'sndCap']) if (await page.locator('#' + id).isVisible()) fail('лишнее на телефоне: ' + id);
await page.evaluate(() => document.querySelectorAll('.card.fold').forEach((c) => window.Phone.fold(c, false))); // редкое свёрнуто (С-119) — раскрыть
// получить с компьютера: вопрос → сценарий и сцена на месте
await page.click('#packRecv'); await W(() => window.__log.includes('recv'));
await page.evaluate(() => window.__give('ПК'));
await page.locator('#packAsk').waitFor({ state: 'visible', timeout: 5000 }).catch(() => fail('нет вопроса перед открытием'));
if (!/ПК.*сценариев 1/.test(await page.textContent('#packAskT')) || await page.evaluate(() => window.__pult.lib.list().length)) fail('вопрос: ' + await page.textContent('#packAskT'));
await page.click('#packYes');
await W(() => window.__pult.lib.list().length === 1 && /новых сценариев 1/.test(document.getElementById('packMsg').textContent), null, 5000, 'пакет не открылся');
if (!await page.evaluate(() => window.__log.includes('stop'))) fail('приём не закрылся');
if (!/Моя сцена/.test(await page.textContent('#qsBtns'))) fail('быстрая сцена из пакета');
// пуск: служба показа; редактор поверх — сценарий играет дальше
await page.click('#scnPlay');
await W(() => window.__net.view('192.168.5.20')[0] === '00FF00', null, 5000, 'свет сценария');
if (!await page.evaluate(() => window.__log.includes('awake true true'))) fail('служба показа не включена');
await page.click('#edBtn');
const fr = await (await page.waitForSelector('#edFrame')).contentFrame();
await fr.waitForFunction(() => window.__mini && window.__mini.cur && window.__mini.cur.name === 'С компьютера').catch(() => fail('редактор не открыл сценарий'));
await fr.fill('#name', 'Поправлен');
if (await page.evaluate(() => window.__back()) !== true || await page.locator('#edFrame').count()) fail('«назад» не закрыл редактор');
if (await page.evaluate(() => window.__back()) !== false) fail('«назад» на пульте — свернуть');
await W(() => /Поправлен/.test(document.getElementById('scnSel').textContent), null, 3000, 'правка с телефона');
if (await page.evaluate(() => window.__pult.player.state) !== 'play') fail('сценарий прервался');
// розетки: найти, отметить, сцена «Тревога» включает, «Погасить всё» — выключает
await page.click('#plugFind'); await W(() => window.__pult.plugs.list.length === 1 && window.__pult.plugs.list[0].online, null, 30000, 'розетка не нашлась');
await page.locator('.plug input.em').check();
await page.locator('#qsBtns button', { hasText: 'Тревога' }).click();
await W(() => window.__pult.plugs.state(window.__pult.plugs.list[0]) === true, null, 4000, 'сцена не включила розетку');
await page.click('#emOff'); await W(() => window.__pult.plugs.state(window.__pult.plugs.list[0]) === false, null, 4000, 'розетка не выключилась');
await page.click('#scnStop'); await W(() => window.__log[window.__log.length - 1] === 'awake false false', null, 3000, 'служба не остановлена');
// экспорт файлом
await page.click('#packShare'); await W(() => window.__log.includes('done share'), null, 4000, 'отправка файлом');
// контроллер получил другой IP — находится сам, имя остаётся
await page.evaluate(() => { window.__pult.fleet.devices[0].name = 'Лента'; const d = window.__net.devices; d['192.168.5.44'] = d['192.168.5.20']; delete d['192.168.5.20']; window.__ip = '192.168.5.44'; });
await W(() => { const d = window.__pult.fleet.devices; return d.length === 1 && d[0].ip === '192.168.5.44' && d[0].online && d[0].name === 'Лента'; }, null, 60000, 'контроллер с новым IP не найден');
if (errs.length) fail(errs.join(' | '));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await browser.close();
if (!process.exitCode) console.log('phone: OK');
