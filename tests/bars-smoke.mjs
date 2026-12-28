// Панели телефона (часы сверху, кнопки снизу): ни одна кнопка не под ними, последняя докручивается, палец на ползунке не сбивает его.
// Пульт, «Музыка» с окнами, редактор; ширина 360 и 412, стоя и лёжа. node tests/bars-smoke.mjs [Chrome] [папка]; SHOT=/путь — снимки
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await pw.chromium.launch({ executablePath: process.argv[2] || '/usr/bin/google-chrome', args: ['--no-sandbox', '--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required'] });
const fail = (m) => { console.error('bars: FAIL —', m); process.exitCode = 1; };
const mock = () => {
  if (window.parent !== window) return;
  let net = null; const on = () => { if (!net) net = WledMock.createMockFetch({ hosts: ['192.168.5.20'], leds: { '192.168.5.20': 300 }, plugs: {}, delay: 1 }); return net; };
  const real = window.fetch.bind(window); window.fetch = (u, i) => (String(u).startsWith('blob:') ? real(u, i) : Promise.reject(new TypeError('Failed to fetch')));
  window.Capacitor = { isNativePlatform: () => true, convertFileSrc: (p) => p, Plugins: { Svet: {
    info: async () => ({ version: '0.5.7', name: 'Телефон' }), mdns: async (o) => ({ list: o.service === '_wled._tcp' && !window.__empty ? [{ ip: '192.168.5.20', port: 80, name: 'x' }] : [] }), subnets: async () => ({ list: window.__empty ? [] : ['192.168.5'] }),
    http: async (o) => { const r = await on()(o.url, { method: o.method, body: o.body || undefined }); return { status: r.status, body: r.text ? await r.text() : JSON.stringify(await r.json()) }; },
    awake: async () => {}, udp: async () => {}, audioOut: async () => ({ name: 'Динамик' }), models: async () => ({ list: [], done: [] }), voice: async () => ({ asr: '', link: { on: false } }), addListener: () => {},
  } } };
};
// в странице: что попало под панели, что перекрыто, докручивается ли последнее
const probe = (b) => {
  const out = [], W = innerWidth, H = innerHeight, sel = 'button,input,select,summary,a[href]', name = (n) => (n.id || n.className || n.tagName) + ' «' + (n.textContent || n.getAttribute('aria-label') || '').trim().slice(0, 24) + '»';
  const modal = document.querySelector('.cpk-w') || [...document.querySelectorAll('#dlg,#cal,#vo,#lockOv')].find((n) => getComputedStyle(n).display !== 'none') || null, all = () => [...(modal || document).querySelectorAll(sel)].filter((n) => n.offsetParent !== null || getComputedStyle(n).position === 'fixed').filter((n) => n.getBoundingClientRect().width > 1);
  const strips = (at) => { for (let x = 6; x < W; x += 14) for (const y of [3, b.top / 2, b.top - 2, H - b.bottom + 2, H - b.bottom / 2, H - 3]) { if (y < b.top - 1 ? !b.top : !b.bottom) continue; if (y >= b.top && y < H - b.bottom) continue; const n = document.elementFromPoint(x, y), c = n && n.closest(sel); if (c) out.push('под панелью ' + at + ': ' + name(c)); } };
  const y0 = scrollY, max = document.documentElement.scrollHeight - H; for (const k of modal ? [0] : [0, 0.33, 0.66, 1]) { scrollTo(0, max * k); strips('прокрутка ' + k); }
  if (document.documentElement.scrollWidth > W + 1) out.push('шире экрана: ' + document.documentElement.scrollWidth);
  for (const n of all()) { // каждую кнопку можно показать целиком и нажать в середину
    n.scrollIntoView({ block: 'nearest' }); let r = n.getBoundingClientRect(); const free = (q) => { const h = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return h && (h === n || n.contains(h) || (h.closest('label') && h.closest('label').contains(n))); };
    if (r.top < b.top - 1 || r.bottom > H - b.bottom + 1 || !free(r)) { n.scrollIntoView({ block: 'center' }); r = n.getBoundingClientRect(); }
    if (r.top < b.top - 1 || r.bottom > H - b.bottom + 1 || r.left < b.left - 1 || r.right > W - b.right + 1) out.push('не помещается: ' + name(n) + ' ' + [r.left, r.top, r.right, r.bottom].map(Math.round)); else if (!free(r)) out.push('перекрыта: ' + name(n));
  }
  if (!modal) { scrollTo(0, 1e6); const fl = all().filter((n) => { for (let q = n; q && q !== document.body; q = q.parentElement) if (/fixed|sticky/.test(getComputedStyle(q).position)) return false; return true; }), l = fl.sort((x, y) => y.getBoundingClientRect().bottom - x.getBoundingClientRect().bottom)[0]; if (l) { const r = l.getBoundingClientRect(), h = document.elementFromPoint(r.left + r.width / 2, r.bottom - 3); if (r.bottom > H - b.bottom || !(h === l || l.contains(h))) out.push('последняя не докручивается: ' + name(l)); } }
  scrollTo(0, y0); return [...new Set(out)];
};
const errs = [];
for (const [w, h, b] of [[360, 780, { top: 48, bottom: 48, left: 0, right: 0 }], [412, 915, { top: 48, bottom: 48, left: 0, right: 0 }], [780, 360, { top: 24, bottom: 24, left: 48, right: 0 }], [915, 412, { top: 24, bottom: 0, left: 0, right: 48 }]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 }), page = await ctx.newPage(), tag = w + '×' + h; page.on('pageerror', (e) => errs.push(tag + ' ' + e)); page.on('dialog', (d) => d.accept());
  const shot = async (n) => { if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-' + w + '-' + n + '.png' }); };
  const look = async (f, what) => { for (const m of await f.evaluate(probe, b)) fail(tag + ' ' + what + ': ' + m); };
  await page.addInitScript(mock); await page.goto('file://' + dir + '/light.htm');
  await page.evaluate((q) => { for (const k in q) document.documentElement.style.setProperty('--safe-area-inset-' + k, q[k] + 'px'); }, b);
  await page.waitForFunction(() => window.__pult && window.__pult.fleet.selOnline().length === 1, null, { timeout: 8000 }).catch(() => fail(tag + ' контроллер не нашёлся'));
  await page.waitForFunction(() => !document.getElementById('controls').classList.contains('lock')); await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
  await look(page, 'пульт'); await shot('pult');
  if (process.env.SHOT && w === 360) await page.screenshot({ path: process.env.SHOT + '-360-pult-all.png', fullPage: true });
  // палец: вверх по ползунку — едет страница, значение прежнее; вбок — ползунок
  const cdp = await ctx.newCDPSession(page), drag = async (x, y, dx, dy) => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 10, y: y + dy * i / 10 }] }); await page.waitForTimeout(16); } await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(150); };
  const range = async (id, dx, dy) => { const r = await page.evaluate((i) => { const n = document.getElementById(i); n.scrollIntoView({ block: 'center' }); n.value = n.min; const q = n.getBoundingClientRect(); return { x: q.left + q.width * 0.6, y: q.top + q.height / 2, v: n.value, s: scrollY }; }, id); await page.waitForTimeout(100); await drag(r.x, r.y, dx, dy); const z = await page.evaluate((i) => ({ v: document.getElementById(i).value, s: scrollY }), id); return { moved: z.v !== r.v, page: Math.abs(z.s - r.s) }; };
  const up = await range('scnDim', 10, -90), side = await range('scnDim', 40, 6);
  if (up.moved || up.page < 30) fail(tag + ' прокрутка через ползунок: ' + JSON.stringify(up)); if (!side.moved || side.page > 2) fail(tag + ' ползунок вбок: ' + JSON.stringify(side));
  // данные обновились — страница на месте
  const jump = await page.evaluate(async () => { const n = document.getElementById('segCard'); n.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 80)); const a = n.getBoundingClientRect().top; window.__pult.fleet.poll(true); document.getElementById('emOn').click(); await new Promise((r) => setTimeout(r, 900)); return Math.round(n.getBoundingClientRect().top - a); }); if (Math.abs(jump) > 2) fail(tag + ' страница прыгнула на ' + jump);
  // выбор цвета и блокировка экрана
  await page.evaluate(() => { document.getElementById('csEdit').click(); }); await page.waitForTimeout(80); await look(page, 'цвета'); if (await page.evaluate(() => getComputedStyle(document.documentElement).overflowY) !== 'hidden') fail(tag + ' фон под окном прокручивается'); await page.evaluate(() => window.__back());
  // редактор
  await page.evaluate(() => document.getElementById('edBtn').click()); const ed = await (await page.waitForSelector('#edFrame')).contentFrame(); await ed.waitForFunction(() => window.__mini && window.__mini.cur);
  await ed.evaluate(() => document.getElementById('pAdd').click()); await look(ed, 'редактор'); await shot('editor'); await page.evaluate(() => { while (document.getElementById('edFrame')) window.__back(); });
  // «Музыка»: разделы и окна
  await page.evaluate(() => document.getElementById('musBtn').click()); const mu = await (await page.waitForSelector('#musFrame')).contentFrame(); await mu.waitForFunction(() => window.__music && window.__music.voice, null, { timeout: 15000 });
  for (const [s, t] of [['play'], ['light', 'tune'], ['light', 'colors'], ['light', 'strips'], ['tracks']]) { await mu.evaluate(([a, c]) => window.__music.go(a, c), [s, t]); await mu.waitForTimeout(60); await look(mu, 'музыка ' + s + (t ? ' ' + t : '')); await shot('music-' + (t || s)); }
  await mu.evaluate(() => { window.__music.go('light', 'strips'); document.getElementById('calOpen').click(); }); await mu.waitForTimeout(60); await look(mu, 'совпадение'); await page.evaluate(() => window.__back());
  await mu.evaluate(() => window.__music.voice.open(true)); await mu.waitForTimeout(60); await look(mu, 'голос'); await shot('voice'); await page.evaluate(() => window.__back());
  await page.evaluate(() => document.documentElement.style.setProperty('--safe-area-inset-bottom', '10px')); await page.waitForTimeout(60); if (await mu.evaluate(() => getComputedStyle(document.body, null).getPropertyValue('--safe-area-inset-bottom')).then((v) => !/10px/.test(v))) fail(tag + ' «Музыка» не узнала новый отступ');
  await ctx.close();
}
if (errs.length) fail(errs.join(' | '));
await browser.close();
if (!process.exitCode) console.log('bars: OK');
