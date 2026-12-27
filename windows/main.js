/*
 * main.js — программа «Свет» для Windows (Electron, С-50): пульт и редактор — те же страницы, что и раньше
 * (www/light.htm, www/editor.htm), здесь — то, чего не умеет браузер: поиск контроллера по mDNS, системный звук,
 * пакеты двойным щелчком, раздача на телефон, автозапуск, «не гасить экран».
 */
'use strict';
const { app, BrowserWindow, ipcMain, dialog, session, desktopCapturer, powerSaveBlocker, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const mdns = require('./mdns.js');
const sender = require('./send.js');
const packs = require('./modelpack.js').create({ root: () => path.join(app.getPath('userData'), 'models') });

app.setAppUserModelId('com.signaly.svet');
app.commandLine.appendSwitch('disable-features', 'LocalNetworkAccessChecks,CalculateNativeWinOcclusion');
if (!app.requestSingleInstanceLock()) app.exit(0);

const WWW = path.join(__dirname, 'www');
const file = (n) => path.join(app.getPath('userData'), n);
const wins = { light: null, editor: null, music: null };
let playing = false, blocker = null, pending = [], ready = false, lightOn = false, musicOn = false;

// ---------- настройки и библиотека ----------
function readJson(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return d; } }
// запись целиком или никак: временный файл → переименование
function writeSafe(p, text) {
  const tmp = p + '.tmp', fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, p);
}
let cfg = null;
const conf = () => cfg || (cfg = readJson(file('settings.json'), {}));
function setConf(k, v) { conf()[k] = v; try { writeSafe(file('settings.json'), JSON.stringify(cfg, null, 1)); } catch (e) { /* диск полон — не мешать показу */ } }
const LIB = () => file('library.svet.json');
// раз в день перед первой записью — копия вчерашней библиотеки (последние 14)
function dailyCopy() {
  const dir = file('backup'), name = 'library-' + new Date().toISOString().slice(0, 10) + '.svet.json';
  try {
    if (!fs.existsSync(LIB()) || fs.existsSync(path.join(dir, name))) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(LIB(), path.join(dir, name));
    fs.readdirSync(dir).filter((n) => /^library-.*\.json$/.test(n)).sort().slice(0, -14).forEach((n) => fs.unlinkSync(path.join(dir, n)));
  } catch (e) { /* копия — не повод не сохранить саму библиотеку */ }
}

// ---------- окна ----------
function openPage(page) {
  const old = wins[page];
  if (old) { if (old.isMinimized()) old.restore(); old.show(); old.focus(); return old; }
  const b = conf()['win.' + page] || (page === 'light' ? { width: 620, height: 940 } : { width: 1440, height: 900 });
  const w = new BrowserWindow({
    width: b.width, height: b.height, x: b.x, y: b.y, minWidth: 380, minHeight: 480, backgroundColor: '#111214', autoHideMenuBar: true,
    title: 'Свет', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false },
  });
  wins[page] = w;
  if (b.max) w.maximize();
  // окно осталось на отключённом мониторе — вернуть на основной
  const { screen } = require('electron');
  const area = screen.getDisplayMatching(w.getBounds()).workArea, r = w.getBounds();
  if (r.x > area.x + area.width - 60 || r.y > area.y + area.height - 60 || r.x + r.width < area.x + 60 || r.y < area.y - 20) w.center();
  w.on('close', (e) => {
    if (page === 'light' && playing && !w.forceClose) {
      const k = dialog.showMessageBoxSync(w, { type: 'question', buttons: ['Закрыть', 'Отмена'], defaultId: 1, cancelId: 1, title: 'Свет', message: 'Сценарий играет', detail: 'Если закрыть пульт, лента останется в последнем виде, дальше сценарий не пойдёт.' });
      if (k !== 0) { e.preventDefault(); return; }
    }
    setConf('win.' + page, Object.assign(w.getNormalBounds(), { max: w.isMaximized() }));
  });
  w.on('closed', () => { wins[page] = null; if (page === 'light') { playing = false; ready = false; lightOn = false; } if (page === 'music') musicOn = false; awake(lightOn || musicOn); });
  // ссылки между пультом и редактором — другим окном: сценарий на пульте не прерывается
  w.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    const m = /\/(light|editor|music)\.htm(?:[?#].*)?$/.exec(url);
    if (m && url.startsWith('file:')) openPage(m[1]); else if (/^https:\/\//.test(url)) shell.openExternal(url);
  });
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.loadFile(path.join(WWW, page + '.htm'), process.argv.includes('--mock') ? { search: 'mock' } : {});
  return w;
}
function awake(v) {
  if (v && blocker == null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!v && blocker != null) { powerSaveBlocker.stop(blocker); blocker = null; }
}

// ---------- пакеты: двойной щелчок по файлу ----------
const packArg = (argv) => argv.slice(1).filter((a) => /\.(svetpack|svet\.json)$/i.test(a) && fs.existsSync(a));
function givePacks(list) {
  pending.push(...list);
  if (!ready || !wins.light) return;
  pending.splice(0).forEach((p) => {
    try { wins.light.webContents.send('svet:pack', { name: path.basename(p), bytes: new Uint8Array(fs.readFileSync(p)) }); }
    catch (e) { dialog.showErrorBox('Свет', 'Файл не открыт: ' + p + '\n' + e.message); }
  });
}
app.on('second-instance', (e, argv, cwd) => { openPage('light'); givePacks(packArg(argv.map((a) => (/\.(svetpack|svet\.json)$/i.test(a) ? path.resolve(cwd, a) : a)))); });

// ---------- команды страниц ----------
const cmd = {
  info: () => ({ kind: 'windows', version: app.getVersion(), packaged: app.isPackaged, name: require('os').hostname() }),
  mdns: (w, service, ms) => { if (!/^_[a-z0-9-]+\._(tcp|udp)$/.test(service)) throw new Error('служба?'); return mdns.query(service, Math.max(300, Math.min(10000, ms | 0))); },
  subnets: () => mdns.subnets(),
  awake: (w, v, play) => { if (w === wins.music) { musicOn = !!play; awake(musicOn || lightOn); return; } if (w !== wins.light) return; playing = !!play; lightOn = !!v; awake(lightOn || musicOn); },
  packReady: () => { ready = true; givePacks([]); },
  async savePack(w, name, bytes) {
    const r = await dialog.showSaveDialog(w, { title: 'Сохранить пакет', defaultPath: path.join(conf().packDir || app.getPath('documents'), name), filters: [{ name: 'Пакет «Свет»', extensions: ['svetpack'] }] });
    if (r.canceled || !r.filePath) return null;
    writeSafe(r.filePath, bytes); setConf('packDir', path.dirname(r.filePath));
    return r.filePath;
  },
  sendFind: () => sender.find(),
  sendTo(w, to, bytes, name) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(to.ip)) throw new Error('адрес?');
    let last = 0;
    return sender.send({ ip: to.ip, port: to.port | 0 }, bytes, name, (p) => { if (Date.now() - last > 100 || p === 1) { last = Date.now(); if (!w.isDestroyed()) w.webContents.send('svet:sendProgress', p); } });
  },
  // автозапуск с Windows (С-63); без значения — узнать
  autostart(w, v) {
    if (process.platform !== 'win32' || !app.isPackaged) return null;
    const args = ['--autostart'];
    if (typeof v === 'boolean') { app.setLoginItemSettings({ openAtLogin: v, args }); setConf('autostart', v); }
    return app.getLoginItemSettings({ args }).openAtLogin;
  },
  open: (w, page) => { if (page in wins) openPage(page); },
};
// ---------- нейросетевой разбор (ai-proc.js): отдельный процесс, один трек за раз ----------
// упал сам — ещё раз попроще: видеокарта → процессор → запасной движок; что именно не вышло, помнится до следующей версии программы
const AI = { p: null, n: 0, wait: new Map() }, UNPACK = (d) => path.join(__dirname, d).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep), MODELS = UNPACK('models');
const aiOff = (k) => { const x = conf().aiOff || {}; return x.v === app.getVersion() && x[k] ? x[k] : ''; };
const aiMark = (k, why) => { const x = conf().aiOff || {}; setConf('aiOff', Object.assign(x.v === app.getVersion() ? x : { v: app.getVersion() }, { [k]: why })); };
const aiMode = () => { const env = process.env.SVET_AI || '', web = env === 'wasm' || !!aiOff('native'), fine = packs.dir('muzyka'); return { dir: MODELS, fine, web, gpu: web || !fine || env === 'cpu' || process.platform !== 'win32' || aiOff('gpu') ? null : { try: [0, 1, 2] } }; };
function aiProc() {
  if (AI.p) return AI.p;
  const { utilityProcess } = require('electron');
  const p = AI.p = utilityProcess.fork(path.join(__dirname, 'ai-proc.js'), [], { serviceName: 'Свет — разбор музыки', stdio: 'ignore' }); AI.gpu = false;
  p.on('message', (m) => { const q = AI.wait.get(m.id); if (!q) return; if ('p' in m) { AI.gpu = !!m.gpu; if (!q.w.isDestroyed()) q.w.webContents.send('svet:ai', { p: m.p, w: m.w, gpu: !!m.gpu }); return; } AI.wait.delete(m.id); AI.gpu = false; if ('ok' in m) q.res(m.ok); else q.rej(Object.assign(new Error(m.err), { cancelled: m.cancelled })); aiIdle(); });
  p.on('exit', (code) => {
    if (AI.p === p) AI.p = null; const l = [...AI.wait], mode = AI.mode || {};
    if (l.length && code !== 0 && (mode.gpu || !mode.web)) { if (mode.gpu && l.some(([, q]) => q.what === 'run')) aiMark('gpu', 'разбор на видеокарте остановился'); else if (!mode.web) aiMark('native', 'обычный движок остановился'); l.forEach(([id, q]) => aiSend(id, q)); return; }
    AI.wait.clear(); l.forEach(([, q]) => q.rej(new Error('процесс разбора остановился (' + code + ')' + (require('os').freemem() < 1.5e9 ? ', мало свободной памяти — закройте лишние программы' : ''))));
  });
  return p;
}
function aiSend(id, q) { AI.mode = aiMode(); aiProc().postMessage(Object.assign({ id, cmd: q.what, a: q.a }, AI.mode)); }
// модели занимают память: после паузы процесс закрывается, понадобится — запустится снова
let aiT = null; function aiIdle() { clearTimeout(aiT); aiT = setTimeout(() => { if (AI.p && !AI.wait.size) AI.p.kill(); }, 60000); }
// названия видеокарт — только для подписи и отчёта
let cards = null; const cardNames = () => cards || (cards = new Promise((res) => { if (process.platform !== 'win32') { res([]); return; } require('child_process').execFile('powershell', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_VideoController).Name'], { windowsHide: true, timeout: 15000 }, (e, t) => res(e ? [] : String(t).split(/\r?\n/).map((x) => x.trim()).filter(Boolean))); }));
cmd.ai = async (w, what, a) => {
  if (what === 'stop') { if (AI.p) AI.p.postMessage({ cmd: 'stop' }); return null; }
  if (what !== 'info' && what !== 'run') throw new Error('?');
  clearTimeout(aiT); const id = ++AI.n, extra = async (i) => Object.assign(i, { cards: await cardNames(), gpuOff: aiOff('gpu') });
  const r = await new Promise((res, rej) => { const q = { res, rej, w, what, a }; AI.wait.set(id, q); aiSend(id, q); });
  if (what === 'info') return extra(r); await extra(r.info); return r;
};
// ---------- файлы моделей (modelpack.js): выбрать скачанное, собрать, проверить ----------
let packBusy = false;
cmd.models = async (w, what, a) => {
  const found = () => { const l = packs.list(); return packs.heads(app.getPath('downloads')).filter((h) => !l.some((x) => x.id === h.id && x.v >= h.v)); };
  if (what === 'list') return packs.list(); if (what === 'found') return found();
  if (what === 'page') { if (/^https:\/\/github\.com\/smanager7777777\/signaly-light\/releases\//.test(a)) shell.openExternal(a); return null; }
  if (what === 'remove') { if (AI.p) AI.p.kill(); packs.remove(String(a)); return null; }
  if (what !== 'pick' && what !== 'install') throw new Error('?'); if (packBusy) throw new Error('уже подключаю'); let files = a;
  if (what === 'pick') { const r = await dialog.showOpenDialog(w, { title: 'Файлы моделей', defaultPath: app.getPath('downloads'), filters: [{ name: 'Модели «Свет»', extensions: ['svetmodel'] }], properties: ['openFile', 'multiSelections'] }); if (r.canceled) return null; files = r.filePaths; }
  else if (!Array.isArray(a) || !a.every((p) => found().some((h) => h.path === p) || (process.env.SVET_TEST && /\.svetmodel$/.test(p)))) throw new Error('файл не из «Загрузок»');
  packBusy = true; try { return await packs.install(files, (p) => { if (!w.isDestroyed()) w.webContents.send('svet:models', p); }); } finally { packBusy = false; if (AI.p && !AI.wait.size) AI.p.kill(); }
};
app.on('will-quit', () => { if (AI.p) AI.p.kill(); });
// ---------- живой поток на ленту (stream.js): UDP только контроллеру в своей сети ----------
let sock = null;
const LAN = /^(127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|4\.3\.2\.1)$/;
ipcMain.on('svet:udp', (e, ip, port, bytes) => {
  if (!mine(e) || !LAN.test(String(ip)) || !Number.isInteger(port) || port < 1024 || port > 65535 || !(bytes instanceof Uint8Array) || bytes.length > 1472) return;
  if (!sock) { sock = require('dgram').createSocket('udp4'); sock.on('error', () => { try { sock.close(); } catch (err) { /* уже закрыт */ } sock = null; }); sock.unref(); }
  sock.send(bytes, port, ip, () => {});
});
// сообщение остальным окнам: «аварийная кнопка», «начинаю показ»
ipcMain.on('svet:bus', (e, msg) => { if (mine(e)) Object.values(wins).forEach((w) => { if (w && w.webContents !== e.sender) w.webContents.send('svet:bus', msg); }); });
const mine = (e) => { const f = e.senderFrame; return !!f && f.url.startsWith(pathToFileURL(WWW).href + '/'); };
ipcMain.handle('svet', async (e, name, ...a) => {
  if (!mine(e) || !Object.prototype.hasOwnProperty.call(cmd, name)) return { error: 'нет такой команды' };
  try { return { value: await cmd[name](BrowserWindow.fromWebContents(e.sender), ...a) }; } catch (err) { return { error: err.message || String(err), cancelled: !!err.cancelled }; }
});
ipcMain.on('svet:libGet', (e) => {
  let t = null;
  if (mine(e)) { try { t = fs.readFileSync(LIB(), 'utf8'); } catch (err) { t = null; } }
  e.returnValue = t;
});
ipcMain.on('svet:libSet', (e, text) => {
  if (!mine(e) || typeof text !== 'string') { e.returnValue = 'отказано'; return; }
  try {
    dailyCopy(); writeSafe(LIB(), text); e.returnValue = '';
    Object.values(wins).forEach((w) => { if (w && w.webContents !== e.sender) w.webContents.send('svet:lib'); });
  } catch (err) { e.returnValue = err.code === 'ENOSPC' ? 'на диске нет места' : err.message; }
});

app.on('window-all-closed', () => app.quit());
app.whenReady().then(() => {
  const s = session.defaultSession;
  s.setSpellCheckerEnabled(false);
  const ours = (wc) => !!wc && wc.getURL().startsWith('file:');
  s.setPermissionRequestHandler((wc, perm, cb) => cb(ours(wc) && ['media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write', 'local-network-access', 'local-network', 'loopback-network'].includes(perm)));
  // «Звук компьютера»: весь системный звук без окна выбора (С-55)
  s.setDisplayMediaRequestHandler((req, cb) => {
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).then((src) => cb(src.length ? { video: src[0], audio: 'loopback' } : {}), () => cb({}));
  });
  // розетки Tasmota отвечают без разрешения браузеру (CORS) — для программы его дописываем (С49-У3)
  s.webRequest.onHeadersReceived({ urls: ['http://*/*'] }, (d, cb) => {
    const h = d.responseHeaders || {};
    if (!Object.keys(h).some((k) => k.toLowerCase() === 'access-control-allow-origin')) h['Access-Control-Allow-Origin'] = ['*'];
    cb({ responseHeaders: h });
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Окно', submenu: [
      { label: 'Пульт', accelerator: 'F2', click: () => openPage('light') }, { label: 'Редактор', accelerator: 'F3', click: () => openPage('editor') }, { label: 'Музыка', accelerator: 'F4', click: () => openPage('music') }, { type: 'separator' },
      { label: 'Во весь экран', role: 'togglefullscreen' }, { label: 'Крупнее', role: 'zoomIn', accelerator: 'CommandOrControl+Plus' }, { label: 'Мельче', role: 'zoomOut' }, { label: 'Обычный размер', role: 'resetZoom' }, { type: 'separator' },
      { label: 'Для разработчика', role: 'toggleDevTools' }, { label: 'Выход', role: 'quit' }] },
  ]));
  if (app.isPackaged && conf().autostart === undefined) cmd.autostart(null, true); // первый запуск: автозапуск включён, выключается в «Настройках»
  openPage('light');
  givePacks(packArg(process.argv));
});
