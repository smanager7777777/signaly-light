// Приложение на эмуляторе или телефоне (отладочный APK, adb): node tests/android-smoke.mjs <путь к APK>
// Настоящие WebView и плагин: сеть, пакет «Открыть в…», показ со свёрнутым приложением, приём пакета, «назад».
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { execFileSync } from 'child_process';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const { createServer } = require('./fake-wled.js');
const Scene = require('../scene.js'), Pack = require('../pack.js'), sender = require('../windows/send.js');
const PKG = 'com.signaly.svet', HOST = process.env.SVET_HOST || '10.0.2.2'; // 10.0.2.2 — компьютер, каким его видит эмулятор
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1e8 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (m) => { console.error('android: FAIL —', m); process.exitCode = 1; };
// картинка в журнал сборки (файлы сборки сессии недоступны): уменьшенная, base64
const shot = (name) => { if (!process.env.SHOT) return; const f = process.env.SHOT + '-' + name + '.png'; fs.writeFileSync(f, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1e8 })); try { console.log('SHOT ' + name + ' ' + execFileSync('convert', [f, '-resize', '360x', '-quality', '45', 'jpg:-'], { maxBuffer: 1e7 }).toString('base64')); } catch (e) { /* нет ImageMagick */ } };
// предел времени и «где стоим»: зависшая проверка сама говорит, на чём (14 минут — вдвое больше обычного)
let here = 'начало'; const T0 = Date.now(), log0 = console.log; console.log = (...a) => { here = String(a[0]).slice(0, 120); log0(...(/^android:/.test(here) ? ['[' + Math.round((Date.now() - T0) / 1000) + ' с] ' + a[0], ...a.slice(1)] : a)); };
setTimeout(() => { console.error('android: FAIL — вышло время; последнее — ' + here); try { console.error(execFileSync('adb', ['logcat', '-d', '-t', '1500'], { encoding: 'utf8', maxBuffer: 1e8, timeout: 20000 }).split('\n').filter((x) => /svet|Capacitor|chromium|AndroidRuntime|Console|ANR/i.test(x)).slice(-80).join('\n').slice(-12000)); } catch (e) { console.error(String(e).slice(0, 300)); } process.exit(1); }, 14 * 60000).unref();
const until = async (fn, ms, what) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) { fail('не дождались: ' + what); return null; } await sleep(100); } };

const wled = createServer({ udp: true, udpHost: '0.0.0.0' }), addr = HOST + ':' + (await wled.listen(0, '0.0.0.0')).split(':')[1];
const s = Scene.create({ name: 'Проба телефона', leds: 60 });
s.len = 40000; s.tracks.z1 = [];
for (let i = 0; i < 80; i++) s.tracks.z1.push({ t: i * 500, fade: 0, look: { fx: 'solid', c: [i % 2 ? '#0000FF' : '#FF0000'], bri: 255 } });
const file = path.join(os.tmpdir(), 'proba.svetpack');
fs.writeFileSync(file, Pack.build({ name: 'Проба', scenarios: [s] }));
try {
  adb('install', '-r', process.argv[2]);
  adb('logcat', '-c');
  await until(() => { try { adb('shell', 'content query --uri content://media/external/downloads --projection _id'); return !/Error/.test(adb('shell', 'ls /sdcard/Download 2>&1; echo')); } catch (e) { return false; } }, 60000, 'память эмулятора готова');
  adb('shell', 'am', 'start', '-W', '-n', PKG + '/.MainActivity');
  const device = (await pw._android.devices())[0];
  const view = await device.webView({ pkg: PKG }, { timeout: 60000 });
  const page = await view.page();
  await page.waitForFunction(() => window.__pult && window.__pult.finder, null, { timeout: 60000 });
  const info = await page.evaluate(async () => ({ kind: Host.kind, ver: Host.version, name: Host.name, nets: await Host.subnets(), mdns: await Host.mdns('_wled._tcp', 800), ua: navigator.userAgent.replace(/.*(Chrome\/\d+).*/, '$1'), secure: isSecureContext, top: document.querySelector('h1').getBoundingClientRect().top }));
  console.log('android:', JSON.stringify(info));
  if (info.kind !== 'android' || !info.ver || !Array.isArray(info.mdns) || !info.nets.length) fail('мост: ' + JSON.stringify(info));
  // панели телефона: либо Android сам отодвинул страницу, либо страница знает отступы — кнопки не под часами и не под «домой»
  const bars = await page.evaluate(() => { const c = document.createElement('div'); c.style.cssText = 'position:fixed;top:0;height:var(--sat);width:var(--sab)'; document.body.appendChild(c); const r = c.getBoundingClientRect(); c.remove(); return { screen: screen.height, page: innerHeight, sat: r.height, sab: r.width, cls: document.documentElement.className, raw: document.documentElement.getAttribute('style') }; });
  console.log('android: панели', JSON.stringify(bars)); if (bars.screen - bars.page + bars.sat + bars.sab < 20 || !/phone/.test(bars.cls) || !/safe-area-inset-top/.test(bars.raw || '')) fail('панели: страница под часами или кнопками ' + JSON.stringify(bars));
  // Wi-Fi эмулятора поднимается не сразу
  const t0 = Date.now(), kick = setTimeout(() => { try { adb('shell', 'svc wifi disable; sleep 1; svc wifi enable'); console.log('android: Wi-Fi эмулятора перезапущен'); } catch (e) { /* дальше ждём */ } }, 25000), up = await until(() => page.evaluate((a) => Host.fetch('http://' + a + '/json/info').then((x) => x.ok, () => false), addr), 90000, 'сеть эмулятора');
  clearTimeout(kick);
  console.log('android: сеть готова через ' + Math.round((Date.now() - t0) / 1000) + ' с');
  if (!up) console.log(adb('shell', 'dumpsys connectivity | grep -i "NetworkAgentInfo" | cut -c1-300; ip addr | grep "inet "; ping -c1 -W2 10.0.2.2'));
  // сеть: обычный путь WebView и запасной через плагин, запись файла в контроллер (FormData)
  const net = await page.evaluate(async (a) => {
    const r = {}, u = 'http://' + a + '/json/info';
    r.web = await fetch(u).then((x) => x.ok, (e) => String(e));
    r.native = await Host.fetch(u).then((x) => x.json()).then((x) => x.name, (e) => String(e));
    const c = Wled.createClient(a, { fetch: Host.fetch });
    r.file = await c.uploadFile('proba.json', '{"я":1}').then(() => c.readFile('proba.json'), (e) => String(e));
    r.bad = await Host.fetch('http://' + a.split(':')[0] + ':1/').then(() => 'ответил', () => 'ошибка');
    return r;
  }, addr);
  console.log('android: сеть', JSON.stringify(net));
  if (net.web !== true) console.log('android: WebView не пустил в локальную сеть — работает запасной путь');
  if (net.native !== 'WLED-заглушка' || net.file !== '{"я":1}' || net.bad !== 'ошибка') fail('сеть: ' + JSON.stringify(net));
  await page.evaluate((a) => { window.__pult.fleet.add(a); window.__pult.fleet.get(a).sel = true; window.__pult.fleet.connect(window.__pult.fleet.get(a)); }, addr);
  await page.waitForFunction(() => window.__pult.fleet.selOnline().length === 1, null, { timeout: 15000 }).catch(() => fail('контроллер не на связи'));
  // получить с компьютера
  adb('forward', 'tcp:47899', 'tcp:47811');
  await page.evaluate(() => document.getElementById('packRecv').click());
  await page.waitForFunction(() => /Жду пакет/.test(document.getElementById('packMsg').textContent), null, { timeout: 8000 }).catch(() => fail('приём не включился'));
  const l = await sender.find({ noMdns: true, port: 47899, ips: ['127.0.0.1'] });
  if (l.length !== 1) fail('компьютер не видит телефон'); else await sender.send(l[0], new Uint8Array(fs.readFileSync(file)), 'проба.svetpack');
  await page.waitForFunction(() => document.getElementById('packAsk').style.display !== 'none', null, { timeout: 10000 }).catch(() => fail('не спросил перед открытием'));
  await page.evaluate(() => document.getElementById('packYes').click());
  await page.waitForFunction(() => window.__pult.lib.list().length === 1, null, { timeout: 10000 }).catch(() => fail('пакет не открылся'));
  // «Открыть в…»: файл из медиатеки (content://), приложение уже открыто
  await page.evaluate(() => { const l = window.__pult.lib; l.remove(l.list()[0].id); });
  adb('push', file, '/data/local/tmp/proba.svetpack');
  const row = "content query --uri content://media/external/downloads --projection _id --where \"_display_name='otkryt.svetpack'\"";
  adb('shell', 'content insert --uri content://media/external/downloads --bind _display_name:s:otkryt.svetpack --bind mime_type:s:application/octet-stream');
  const id = (/_id=(\d+)/.exec(adb('shell', row)) || [])[1], uri = id && 'content://media/external/downloads/' + id;
  if (uri) adb('shell', 'content write --uri ' + uri + ' < /data/local/tmp/proba.svetpack');
  if (!uri) fail('медиатека не приняла файл');
  else {
    console.log('android:', adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', uri, '-t', 'application/octet-stream', '--grant-read-uri-permission', '-n', PKG + '/.MainActivity').trim().split('\n').pop());
    await page.waitForFunction(() => /«Проба»/.test(document.getElementById('packMsg').textContent) && window.__pult.lib.list().length === 1, null, { timeout: 10000 })
      .catch(async () => fail('«Открыть в…»: ' + await page.evaluate(() => document.getElementById('packMsg').textContent)));
  }
  if (!await page.evaluate(() => window.__pult.lib.list().length)) await page.evaluate((b) => window.__pult.openBytes(new Uint8Array(b), 'x.svetpack'), [...fs.readFileSync(file)]);
  // показ: служба, свёрнутое приложение — свет меняется вовремя
  await page.evaluate(() => document.getElementById('scnPlay').click());
  const col = () => wled.dev.state.seg[0].col[0].join();
  await until(() => col() === '255,0,0', 5000, 'красный');
  if (!/PlayService/.test(adb('shell', 'dumpsys', 'activity', 'services', PKG))) fail('служба показа не запущена');
  const count = async (ms) => { let n = 0, was = col(); const t = Date.now(); while (Date.now() - t < ms) { const c = col(); if (c !== was) { n++; was = c; } await sleep(20); } return n; };
  const front = await count(4000);
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(1500);
  const back = await count(8000);
  console.log('android: смен цвета за 4 с на экране ' + front + ' (надо 8), за 8 с свёрнутым ' + back + ' (надо 16)');
  if (front < 7 || back < 14) fail('свёрнутое приложение отстаёт');
  adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity'); await sleep(1000);
  // «назад»: редактор закрывается, приложение живо
  await page.evaluate(() => document.getElementById('edBtn').click());
  await page.waitForFunction(() => { const f = document.getElementById('edFrame'); return f && f.contentWindow.__mini && f.contentWindow.__mini.cur; }, null, { timeout: 8000 }).catch(() => fail('редактор'));
  shot('editor');
  const focus = () => (/mCurrentFocus=(.*)/.exec(adb('shell', 'dumpsys', 'window')) || [])[1] || '';
  await until(() => focus().includes(PKG), 20000, 'окно приложения впереди');
  await page.evaluate(() => { const b = window.__back; window.__backs = []; window.__back = () => { let v; try { v = b(); } catch (e) { v = String(e); } window.__backs.push(v); return v; }; });
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await page.waitForFunction(() => !document.getElementById('edFrame'), null, { timeout: 5000 }).catch(async () => fail('«назад» не закрыл редактор: вызовы ' + await page.evaluate(() => JSON.stringify(window.__backs)) + ', впереди ' + focus()));
  if (await page.evaluate(() => window.__pult.player.state) !== 'play') fail('показ прервался');
  shot('pult');
  await page.evaluate(() => scrollTo(0, 1e6)); await sleep(400); shot('pult-end');
  // клавиатура: поле остаётся на виду
  { adb('shell', 'settings put secure show_ime_with_hard_keyboard 1'); await page.evaluate(() => scrollTo(0, 0)); const h0 = await page.evaluate(() => innerHeight); // настоящие касания экрана: точка страницы → точка экрана
    const touch = async (id) => { const t = await page.evaluate((i) => { const n = document.getElementById(i); if (i === 'qsName') n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2 + (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-top')) > 0 ? 0 : screen.height - innerHeight)].map((v) => Math.round(v * devicePixelRatio)); }, id); adb('shell', 'input', 'tap', String(t[0]), String(t[1])); };
    await page.evaluate(() => { window.__hit = 0; document.getElementById('emOn').addEventListener('click', () => { window.__hit++; }); }); await touch('emOn'); await sleep(700); if (await page.evaluate(() => window.__hit) !== 1) fail('«Аварийный свет» не нажался с первого касания'); await page.evaluate(() => document.getElementById('scnPlay').click()); await touch('qsName'); await sleep(3000);
    const k = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return { id: document.activeElement.id, h: innerHeight, vis: visualViewport.height, top: r.top, bottom: r.bottom, cls: document.documentElement.className }; }); console.log('android: клавиатура', h0, JSON.stringify(k)); shot('keyboard');
    if (k.id === 'qsName' && (k.bottom > k.vis + 1 || k.top < 0)) fail('клавиатура закрыла поле ' + JSON.stringify(k)); if (k.h < h0 - 100) { adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(800); } await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); }); }
  // «Музыка»: трек с партитурой из пакета, поток по UDP с телефона, свёрнутое приложение не останавливает
  {
    const T = require('./tracks.js'), Analyze = require('../analyze.js'), c = T.compose('house'), au = T.render(Object.assign({}, c, { len: 24000, notes: c.notes.map((x) => Object.assign({}, x, { t: x.t - 50000 })).filter((x) => x.t > 0 && x.t < 23000) }), 22050), wv = new Uint8Array(T.wav(au)), key = await Pack.hash(wv);
    const score = await Analyze.analyze(Object.assign({ key, name: 'Проба.wav' }, au), {}), mf = path.join(os.tmpdir(), 'music.svetpack');
    fs.writeFileSync(mf, Pack.build({ name: 'Музыка', scenarios: [], music: { tracks: [{ key, name: 'Проба.wav', len: score.len }], scores: { [key]: score }, presets: [], sett: {}, media: [{ key, name: 'Проба.wav', type: 'audio/wav', data: wv }] } }));
    await page.evaluate(() => document.getElementById('scnStop').click()); await page.evaluate(() => { document.getElementById('packRecv').click(); }); await page.waitForFunction(() => /Жду пакет/.test(document.getElementById('packMsg').textContent), null, { timeout: 8000 });
    const l2 = await sender.find({ noMdns: true, port: 47899, ips: ['127.0.0.1'] }); await sender.send(l2[0], new Uint8Array(fs.readFileSync(mf)), 'музыка.svetpack');
    await page.waitForFunction(() => document.getElementById('packAsk').style.display !== 'none', null, { timeout: 15000 }); await page.evaluate(() => document.getElementById('packYes').click()); await page.waitForFunction(() => /треков 1/.test(document.getElementById('packMsg').textContent), null, { timeout: 15000 }).catch(async () => fail('музыка из пакета: ' + await page.evaluate(() => document.getElementById('packMsg').textContent)));
    await page.evaluate(() => document.getElementById('musBtn').click()); await page.waitForFunction(() => { const f = document.getElementById('musFrame'), m = f && f.contentWindow.__music; return m && m.cur && m.cur.open && m.fleet.selOnline().length; }, null, { timeout: 20000 }).catch(() => fail('«Музыка» не открыла трек'));
    await page.evaluate(() => { const d = document.getElementById('musFrame').contentWindow.document; d.getElementById('lightOn').click(); d.getElementById('play').click(); });
    await page.waitForFunction(() => { const s = document.getElementById('musFrame').contentWindow.__music.show.stat()[0]; return s && s.via; }, null, { timeout: 15000 }); await sleep(2500);
    const st = await page.evaluate(() => { const m = document.getElementById('musFrame').contentWindow.__music; return { s: m.show.stat()[0], t: m.aud().currentTime, p: m.aud().paused }; }), f0 = wled.dev.rt.frames; await sleep(3000); const fps = Math.round((wled.dev.rt.frames - f0) / 3); shot('music');
    { // части ленты голосом поверх музыки — на настоящем WebView
      const did = await page.evaluate(async () => { const w = document.getElementById('musFrame').contentWindow, out = []; for (const t of ['левая половина — огонь без музыки, правая — под музыку', 'середину ленты погаси', 'каждые две секунды пробегает белая волна за одну секунду']) { await w.__music.voice.say(t); out.push(w.__music.voice.state.did); } w.__music.voice.open(false); w.__music.go('light', 'parts'); return out; }), M = Math.floor(wled.dev.rt.px.length / 2); await until(() => wled.dev.rt.px[M] === '000000', 6000, 'середина тёмная'); await until(() => wled.dev.rt.px[M] !== '000000', 6000, 'волна поверх тёмной середины'); const f = wled.dev.rt.frames; await sleep(2500); console.log('android: части — ' + did.join(' ') + ' Кадров/с ' + Math.round((wled.dev.rt.frames - f) / 2.5)); if (wled.dev.rt.frames - f < 25) fail('части: лента рвётся'); shot('parts');
      await page.evaluate(() => { const m = document.getElementById('musFrame').contentWindow.__music; m.parts.set({ list: [], waves: [] }); m.go('play'); }); }
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await sleep(1500); const f1 = wled.dev.rt.frames; await sleep(4000); const bg = Math.round((wled.dev.rt.frames - f1) / 4);
    console.log('android: музыка', JSON.stringify(st), 'кадров/с ' + fps + ', свёрнутым ' + bg); if (st.s.via !== 'udp') fail('музыка: поток не по UDP — ' + st.s.why); if (fps < 15) fail('музыка: кадров/с ' + fps); if (bg < 8) fail('музыка: свёрнутое приложение, кадров/с ' + bg);
    adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity'); await sleep(1000); await page.evaluate(() => { document.getElementById('musFrame').contentWindow.document.getElementById('emOff').click(); }); await until(() => wled.dev.state.on === false, 6000, 'погасить всё из «Музыки»'); await page.evaluate(() => { document.getElementById('musFrame').contentWindow.__music.aud().pause(); window.__closeMusic(); });
    await page.evaluate(() => document.getElementById('scnPlay').click()); await sleep(500);
  }
  await page.evaluate(() => document.getElementById('scnStop').click());
  await until(() => !/ServiceRecord.*PlayService/.test(adb('shell', 'dumpsys', 'activity', 'services', PKG)), 5000, 'служба остановлена');
  // голос: распознавание записи, микрофон и тишина, фраза → свет, ноутбук отвечает телефону (windows/link.js), файл моделей подключается
  {
    const F = 'document.getElementById("musFrame").contentWindow', wav = (n) => fs.readFileSync(new URL('./say/' + n + '.wav', import.meta.url)).subarray(44).toString('base64'); adb('shell', 'pm', 'grant', PKG, 'android.permission.RECORD_AUDIO'); console.log('android: процессор ' + adb('shell', 'getprop', 'ro.product.cpu.abilist').trim());
    await page.evaluate(() => { window.__closeMusic(); }); await page.evaluate(() => document.getElementById('voiceBtn').click()); await page.waitForFunction(() => { const f = document.getElementById('musFrame'), w = f && f.contentWindow; return w && w.__music && w.__music.voice && w.__music.voice.state.mode !== 'idle'; }, null, { timeout: 20000 }).catch(() => fail('голос: микрофон с пульта не открылся')); await sleep(1500); shot('voice');
    await page.waitForFunction(() => document.getElementById('musFrame').contentWindow.__music.voice.state.mode === 'idle', null, { timeout: 40000 }).catch(async () => fail('голос: тишина не кончилась ' + await page.evaluate(() => JSON.stringify(document.getElementById('musFrame').contentWindow.__music.voice.state)))); console.log('android: тишина — ' + await page.evaluate(() => document.getElementById('musFrame').contentWindow.__music.voice.state.did));
    const heard = await page.evaluate(async (d) => Host.native.voice({ cmd: 'file', data: d }), wav('les')); console.log('android: распознавание ' + JSON.stringify(heard)); if (!/лес/i.test(heard.text)) fail('голос: не расслышала «лес»: ' + JSON.stringify(heard));
    const look = await page.evaluate(async (t) => { const w = document.getElementById('musFrame').contentWindow; await w.__music.voice.say(t); return { did: w.__music.voice.state.did, who: w.__music.voice.state.who, c: w.__music.voiceApi.ctx().look.colors[1], info: await Host.voice.info() }; }, heard.text); console.log('android: ' + JSON.stringify(look)); if (look.c !== '#14C83C') fail('голос: лес не зелёный');
    const link = require('../windows/link.js').create({ name: () => 'Ноутбук проверки', find: async () => [], has: () => true, think: async () => ({ order: { do: 'look', colors: ['#7A3A0A', '#FF6A00'], scene: 'a-breathe', bri: 22, speed: 15, pic: 'ржавые стены' }, ms: 5 }) }), lp = 41000 + Math.floor(Math.random() * 900); adb('forward', 'tcp:' + lp, 'tcp:' + look.info.link.port); link.talk({ ip: '127.0.0.1', port: lp, name: 'телефон' });
    await until(() => page.evaluate(async () => (await Host.voice.info()).link.on), 10000, 'ноутбук подключился к телефону'); const smart = await page.evaluate(async () => { const w = document.getElementById('musFrame').contentWindow; await w.__music.voice.say('Старый заброшенный завод'); return { did: w.__music.voice.state.did, who: w.__music.voice.state.who, amb: w.__music.ambSet() }; }); console.log('android: ноутбук ответил ' + JSON.stringify(smart)); if (!/ноутбук/.test(smart.who) || smart.amb.id !== 'a-breathe') fail('голос: ответ ноутбука не дошёл'); link.stop(); shot('voice-smart');
    const wide = await page.evaluate(async () => { const w = document.getElementById('musFrame').contentWindow, d = w.document, out = []; const look = (t) => { d.querySelectorAll('#vo button, #vo input, #vo div').forEach((n) => { if (n.offsetParent && n.getBoundingClientRect().right > w.innerWidth + 1) out.push(t + ' ' + (n.id || n.textContent.slice(0, 20))); }); if (d.documentElement.scrollWidth > w.innerWidth) out.push(t + ' страница шире экрана'); }; look('голос:'); d.getElementById('voSet').click(); await new Promise((r) => setTimeout(r, 600)); look('настройки:'); return out; }); if (wide.length) fail('голос не помещается: ' + wide.slice(0, 6).join('; ')); shot('voice-set');
    // файл моделей: подключить, увидеть, убрать
    const one = path.join(os.tmpdir(), 'модель.onnx'.replace('модель', 'm')), md = path.join(os.tmpdir(), 'mp'); fs.mkdirSync(md, { recursive: true }); fs.writeFileSync(one, Buffer.alloc(3000000, 7)); execFileSync('python3', [new URL('../tools/packs.py', import.meta.url).pathname, md, 'proba', 'Проба', '1', 'proba', one]); adb('push', path.join(md, 'proba.svetmodel'), '/data/local/tmp/proba.svetmodel'); adb('shell', 'run-as', PKG, 'cp', '/data/local/tmp/proba.svetmodel', 'files/proba.svetmodel');
    const mp = await page.evaluate(async () => { const r = await Host.native.models({ cmd: 'file', name: 'proba.svetmodel' }), l = await Host.models.list(); await Host.models.remove('proba'); return { r, l, z: await Host.models.list() }; }); console.log('android: модели ' + JSON.stringify(mp)); if (mp.r.done.length !== 1 || mp.l.length !== 1 || mp.l[0].size !== 3000000 || mp.z.length) fail('файл моделей не подключился');
    // точная модель распознавания из файла моделей (сборка: GigaAM v4 без языковой модели)
    if (process.env.SVET_VOICE_PACK) {
      adb('push', process.env.SVET_VOICE_PACK, '/data/local/tmp/golos.svetmodel'); adb('shell', 'run-as', PKG, 'cp', '/data/local/tmp/golos.svetmodel', 'files/golos.svetmodel'); adb('shell', 'rm', '/data/local/tmp/golos.svetmodel');
      const big = await page.evaluate(async (d) => { const t = Date.now(), r = await Host.native.models({ cmd: 'file', name: 'golos.svetmodel' }), ms = Date.now() - t, i = await Host.voice.info(), a = await Host.native.voice({ cmd: 'file', data: d }), b = await Host.native.voice({ cmd: 'file', data: d }); return { done: r.done, ms, i, a, b }; }, wav('zavod')); adb('shell', 'run-as', PKG, 'rm', 'files/golos.svetmodel'); console.log('android: точное распознавание ' + JSON.stringify(big)); if (big.i.asr !== 'big' || !/завод/i.test(big.b.text)) fail('точная модель распознавания не работает');
      await page.evaluate(() => Host.models.remove('golos-telefon')); if (await page.evaluate(async () => (await Host.voice.info()).asr) !== 'small') fail('модель убрали, а распознавание не вернулось к малой');
    }
    await page.evaluate(() => { const w = document.getElementById('musFrame').contentWindow; w.document.getElementById('emOff').click(); }); await sleep(500); await page.evaluate(() => window.__closeMusic());
  }
  // разбор музыки на ноутбуке (Свет-13): настоящие приложение и программа (Electron), между ними — «Wi-Fi», который можно оборвать; SVET_PC=путь к electron
  if (process.env.SVET_PC) {
    const { createWifi } = require('./fake-phone.js'), T = require('./tracks.js'), c = T.compose('house'), song = (at, len) => Buffer.from(T.wav(T.render(Object.assign({}, c, { len, notes: c.notes.map((x) => Object.assign({}, x, { t: x.t - at })).filter((x) => x.t > 0 && x.t < len - 500) }), 22050))).toString('base64'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-pc-'));
    await page.evaluate(() => document.getElementById('musBtn').click()); await page.waitForFunction(() => { const f = document.getElementById('musFrame'); return f && f.contentWindow.__music && f.contentWindow.__music.pc; }, null, { timeout: 20000 }); await page.evaluate(() => document.getElementById('musFrame').contentWindow.__music.go('tracks'));
    const add = (name, data) => page.evaluate(async ([n, d]) => { const w = document.getElementById('musFrame').contentWindow, b = Uint8Array.from(atob(d), (x) => x.charCodeAt(0)); await w.__music.addFiles([new w.File([b], n, { type: 'audio/wav' })]); }, [name, data]);
    const line = (n) => page.evaluate((q) => { const r = [...document.getElementById('musFrame').contentWindow.document.querySelectorAll('#list .tr')].find((x) => x.innerText.includes(q)); return r ? r.innerText.replace(/\s+/g, ' ') : ''; }, n), wait = async (n, re, ms, what) => { let l = ''; const ok = await until(async () => re.test(l = await line(n)), ms, what); if (!ok) console.log('android: строка — ' + l); return ok && l; };
    await add('Проба один.wav', song(15000, 12000)); console.log('android: без ноутбука — ' + await wait('Проба один', /Телефон: .*%/, 15000, 'разбирает телефон')); await wait('Проба один', /разобрал телефон, грубее/, 90000, 'телефон разобрал сам');
    await page.evaluate(async () => { const m = document.getElementById('musFrame').contentWindow.__music, k = m.lib.tracks.find((t) => /Проба один/.test(t.name)).key; m.lib.setSett(k, { palette: 'custom', colors: ['#112233', '#FF8800', '#00FF00', '#0000FF', '#FFFFFF'] }); const s = await m.lib.score(k), tr = Object.keys(s.tracks).find((q) => s.tracks[q].length); s.edits = [{ op: 'del', tr, t: s.tracks[tr][0][0], p: s.tracks[tr][0][3] }]; await m.lib.putScore(s); window.__k1 = k; window.__pal = JSON.stringify([m.lib.sett(k).palette, m.lib.sett(k).colors]); });
    const door = (await page.evaluate(() => Host.native.music({ cmd: 'info' }))).port, dp = 42000 + Math.floor(Math.random() * 900); adb('forward', 'tcp:' + dp, 'tcp:' + door); const wifi = await createWifi(dp), env = Object.assign({}, process.env, { SVET_TEST: '1', SVET_PHONE: '127.0.0.1:' + wifi.port }); delete env.NODE_OPTIONS;
    const inet = require('./fake-web.js').service(); env.SVET_WEB = 'http://127.0.0.1:' + await inet.listen();
    const prog = await pw._electron.launch({ executablePath: process.env.SVET_PC, args: [path.resolve('windows'), '--user-data-dir=' + dir, '--no-sandbox'], env, timeout: 60000 });
    try {
      const inside = (fn, a) => page.evaluate(([f, x]) => { const w = document.getElementById('musFrame').contentWindow; return w.eval('(' + f + ')')(x); }, [String(fn), a]), copies = () => { try { return fs.readdirSync(path.join(dir, 'phone', 'in')).length; } catch (e) { return 0; } };
      await until(() => inside(() => window.__music.pc.ready), 60000, 'ноутбук нашёлся'); console.log('android: ' + await inside(() => document.getElementById('aiBox').innerText)); shot('pc'); /* трек ждал ноутбук — уходит сам, без кнопки */ console.log('android: ' + await wait('Проба один', /Ноутбук «.+»: .*%/, 180000, 'проценты ноутбука')); shot('pc-run'); await wait('Проба один', /· нейросеть/, 180000, 'точный разбор пришёл');
      const kept = await inside(async (k) => { const m = window.__music, s = await m.lib.score(k), t = m.lib.track(k); return { engine: t.engine, edits: s.edits.length, pal: JSON.stringify([(m.lib.sett(k) || {}).palette, (m.lib.sett(k) || {}).colors]) }; }, await page.evaluate(() => window.__k1)); console.log('android: после ноутбука ' + JSON.stringify(kept)); if (kept.engine !== 'ai' || kept.edits !== 1 || kept.pal !== await page.evaluate(() => window.__pal) || !/112233/.test(kept.pal)) fail('правки и настройки телефона: ' + JSON.stringify(kept));
      // обрыв посреди разбора: ноутбук доделывает, результат — когда связь вернулась
      await add('Проба два.wav', song(30000, 13000)); await wait('Проба два', /Можно играть\. Ноутбук «.+»: (?!готовлю|получает|жду|в очереди)[^%]*%/, 90000, 'второй трек на ноутбуке'); wifi.cut(); console.log('android: ' + await wait('Проба два', /не на связи — доделает/, 40000, 'обрыв виден')); shot('pc-lost'); await until(() => !copies(), 120000, 'ноутбук доделал без связи'); wifi.up(); await wait('Проба два', /· нейросеть/, 40000, 'отдал после обрыва');
      // отмена и повтор
      await add('Проба три.wav', song(45000, 14000)); await wait('Проба три', /Можно играть\. Ноутбук «.+»: (?!готовлю|получает|жду|в очереди)[^%]*%/, 90000, 'третий трек на ноутбуке'); await inside(() => [...document.querySelectorAll('#list .tr')].find((r) => /Проба три/.test(r.innerText)).querySelector('button.stop').click()); await wait('Проба три', /разобрал телефон, грубее/, 5000, 'отмена: остался разбор телефона'); await until(() => !copies(), 15000, 'ноутбук убрал копию отменённого');
      const t0 = Date.now(); await inside((k) => { window.__music.enqueue(k); }, await page.evaluate(() => window.__k1)); await until(() => inside(() => !window.__music.pc.count), 10000, 'повтор'); console.log('android: повтор уже разобранного — ' + (Date.now() - t0) + ' мс');
      // голос помощника: звук играет приложение — динамик, а колонки нет — тоже динамик и об этом сказано; фразу считает ноутбук
      const play = await inside(async () => { const c = Speak.chime(true), t = performance.now(), a = await Host.say.play(c, { gain: 1, out: 'phone' }), ms = Math.round(performance.now() - t), b = await Host.say.play(c, { gain: 1, out: 'bt' }); return { ms, a, b, outs: (await Host.say.outs()).map((o) => o.name) }; }); console.log('android: звук помощника ' + JSON.stringify(play)); if (play.a.dev !== 'phone' || play.a.lost || !play.b.lost || play.ms < 350 || play.ms > 4000) fail('звук помощника на телефоне: ' + JSON.stringify(play));
      // речь светом: часы звука самого Android, лента по UDP
      { const l = await require('./lamp-real.js').check({ page: { evaluate: inside }, wled, sound: true, limit: 160 }); console.log('android: речь на ленте ' + JSON.stringify(l)); l.bad.forEach((x) => fail('речь на ленте: ' + x)); }
      { // пульт мастера: «Игра» на телефоне сама видит ноутбук, включает режим, выбирает свет, яркость, аварийный свет; настройки и ключ на телефон не уходят
        await page.evaluate(() => document.getElementById('gameBtn').click()); const game = (fn, a) => page.evaluate(([f, x]) => { const w = document.getElementById('gameFrame').contentWindow; return w.eval('(' + f + ')')(x); }, [String(fn), a]), pc = () => prog.evaluate(() => { const v = global.svetGame.view(); return { on: v.on, mine: v.mine, key: v.key, who: v.who, bri: v.bri, alarm: v.alarm }; });
        await until(() => game(() => !!(window.__game && window.__game.v)), 30000, 'ноутбук в «Игре» на телефоне'); await game(() => document.getElementById('mode').click()); await until(async () => (await pc()).mine, 15000, 'игровой режим с телефона'); await until(() => game(() => !document.querySelector('#moments [data-k="ch2"]').disabled), 10000, 'свет глав на телефоне'); const t = Date.now(); await game(() => document.querySelector('#moments [data-k="ch2"]').click()); await until(async () => (await pc()).key === 'ch2' && (await pc()).who === 'master', 8000, 'свет с телефона'); console.log('android: пульт мастера — ' + (Date.now() - t) + ' мс'); await until(() => game(() => /мастер/.test(document.getElementById('who').textContent)), 8000, 'телефон видит, кто управляет'); shot('game');
        const w = await game(() => [document.documentElement.scrollWidth, innerWidth, JSON.stringify(window.__game.v).includes('door'), getComputedStyle(document.querySelector('.pc')).display]); if (w[0] > w[1] || w[2] || w[3] !== 'none') fail('«Игра» на телефоне: ' + JSON.stringify(w)); await game(() => document.getElementById('emOn').click()); await until(async () => (await pc()).alarm === 'light', 8000, 'аварийный свет с телефона'); await game(() => document.getElementById('toGame').click()); await until(async () => !(await pc()).alarm, 8000, 'вернуть игре с телефона'); await game(() => document.getElementById('mode').click()); await until(async () => !(await pc()).on, 8000, 'выключить с телефона'); await page.evaluate(() => window.__closeGame()); }
      // память помощника: живёт на ноутбуке; без связи правка ждёт и доходит. Беседа без модели на ноутбуке — понятный отказ
      { const pult = await prog.firstWindow(), mem = () => pult.evaluate(async () => (await SvetNative.voice('mem', null)).mem.items.map((x) => x.text).join()); const a = await inside(() => Host.mem.op({ op: 'add', id: 'a1', text: 'любит чай', at: Date.now(), by: 'me' })); if (a.off || await mem() !== 'Любит чай') fail('память через ноутбук: ' + JSON.stringify(a) + ' / ' + await mem()); wifi.cut(); const b = await inside(() => Host.mem.op({ op: 'add', id: 'a2', text: 'боится грозы', at: Date.now(), by: 'me' })); if (!b.off || b.wait !== 1 || b.mem.items.length !== 2) fail('память без ноутбука: ' + JSON.stringify(b)); wifi.up(); await until(async () => { await inside(() => Host.mem.get()); return /Боится грозы/.test(await mem()); }, 60000, 'правка памяти дошла'); const why = await inside(() => Host.voice.chat({ text: 'Привет', now: {}, hist: [], cfg: {} }).then(() => 'ответила', (e) => e.message)); console.log('android: память и беседа — ' + await mem() + ' / ' + why); if (!/Беседа/.test(why)) fail('беседа без модели: ' + why); }
      { // интернет по просьбе: телефон → ноутбук → служба (выдуманная); выключено — ни одного запроса; второй вопрос связь не ждёт
        const q = { kind: 'weather', what: 'all', day: 1 }, ask = () => inside((x) => Host.web.ask(x, { on: false, to: 160 }).then((r) => JSON.stringify(r)), q), r0 = await ask(); if (!/Интернет выключен/.test(r0) || inet.log.length) fail('интернет выключен, а: ' + r0); const s = await inside(() => Host.web.set({ on: true }).then(() => Host.web.set({ city: 'Одесса' })).then((x) => JSON.stringify(x))); if (!/"on":true,"city":"Одесса"/.test(s)) fail('настройка интернета с телефона: ' + s);
        inet.mode = 'slow'; const t = Date.now(), a = ask(); await new Promise((r) => setTimeout(r, 60)); await inside(() => Host.mem.get()); const dt = Date.now() - t, r1 = await a; inet.mode = ''; if (!/Завтра в городе Одесса/.test(r1)) fail('погода с телефона: ' + r1); console.log('android: погода через ноутбук — ' + JSON.parse(r1).say + ' (память тем временем ответила за ' + dt + ' мс)'); }
      if (process.env.SVET_SAY_PACK && fs.existsSync(process.env.SVET_SAY_PACK)) {
        const off = await inside(() => Host.say.info()); if (!off.off) fail('голос без файла моделей: ' + JSON.stringify(off).slice(0, 200)); const pult = await prog.firstWindow(); await pult.evaluate((p) => Host.models.install([p]), path.resolve(process.env.SVET_SAY_PACK)); await until(() => inside(async () => { const i = await Host.say.info(); return i.has && !i.off; }), 90000, 'голос ноутбука виден телефону'); await inside(() => Host.say.set({ f: { rate: 1.1 } })); const rate = await pult.evaluate(async () => (await SvetNative.say('info')).set.f.rate); if (rate !== 1.1) fail('правка с телефона не дошла до ноутбука: ' + rate);
        const say = await inside(async () => { const l = []; for (const t of ['Включаю закат на море.', 'Включаю закат на море.']) { const t0 = performance.now(), a = await Host.say.make(t, {}), ms = Math.round(performance.now() - t0), p = await Host.say.play(a, { gain: 1, out: 'phone' }); l.push({ ms, sec: +a.sec.toFixed(2), n: a.pcm.length, ready: !!a.ready, dev: p.dev, played: Math.round(performance.now() - t0 - ms) }); } return l; }); console.log('android: фраза голосом ноутбука ' + JSON.stringify(say)); if (say[0].n < 20000 || !say[1].ready || say[1].dev !== 'phone' || say[1].played < say[1].sec * 900) fail('фраза голосом ноутбука: ' + JSON.stringify(say)); shot('say');
        // готовые ответы на телефоне: пришли заранее, без ноутбука звучат
        await inside(() => Host.say.common(['Делаю ярче.', 'Забыла всё.'])); await until(() => inside(async () => (await Host.say.stored()).left === 0), 60000, 'частые ответы на телефоне'); wifi.cut(); const own = await inside(async () => { const t = performance.now(), a = await Host.say.make('Делаю ярче.', {}), p = await Host.say.play(a, { gain: 1, out: 'phone' }); return { own: !!a.own, sec: a.sec, ms: Math.round(performance.now() - t), dev: p.dev, st: await Host.say.stored() }; }); console.log('android: без ноутбука — ' + JSON.stringify(own)); if (!own.own || own.dev !== 'phone') fail('готовый ответ без ноутбука: ' + JSON.stringify(own)); wifi.up();
      }
    } finally { await prog.close().catch(() => {}); wifi.close(); await page.evaluate(() => window.__closeMusic()); }
  }
  // быстрые пуск-стоп не роняют службу
  for (let i = 0; i < 5; i++) await page.evaluate(async () => { document.getElementById('scnPlay').click(); await new Promise((r) => setTimeout(r, 30)); document.getElementById('scnStop').click(); });
  await sleep(6000);
  if (!await page.evaluate(() => 1).catch(() => 0)) fail('приложение упало');
  const crash = adb('logcat', '-d', '-b', 'crash');
  if (crash.includes(PKG)) fail('падение:\n' + crash.slice(0, 3000));
} catch (e) { fail(e.stack || e); }
if (process.exitCode) { try { console.error(adb('logcat', '-d', '-t', '400').split('\n').filter((x) => /svet|Capacitor|chromium|AndroidRuntime|Console/i.test(x)).slice(-60).join('\n')); } catch (e) { /* нет устройства */ } }
else console.log('android: OK');
process.exit();
