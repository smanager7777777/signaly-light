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
const wins = { light: null, editor: null, music: null, game: null }, away = new Set(); // away — окна, спрятанные крестиком в значок у часов
let quitting = false;
let playing = false, pending = [], ready = false, lightOn = false, musicOn = false;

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
function openPage(page, hidden) {
  const old = wins[page]; if (!hidden) away.delete(page);
  if (old && hidden) return old;
  if (old) { if (old.isMinimized()) old.restore(); old.show(); old.focus(); return old; }
  const b = conf()['win.' + page] || (page === 'light' ? { width: 620, height: 940 } : page === 'game' ? { width: 1100, height: 860 } : { width: 1440, height: 900 });
  const w = new BrowserWindow({
    show: !hidden, width: b.width, height: b.height, x: b.x, y: b.y, minWidth: 380, minHeight: 480, backgroundColor: '#111214', autoHideMenuBar: true,
    title: 'Свет', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false },
  });
  wins[page] = w;
  // спрятано или свёрнуто — страница перестаёт рисовать; редактору нельзя: по его кадрам идёт звук
  if (page !== 'editor') { const seen = () => { if (!w.isDestroyed()) w.webContents.send('svet:seen', w.isVisible() && !w.isMinimized()); }; ['show', 'hide', 'minimize', 'restore'].forEach((n) => w.on(n, seen)); w.webContents.on('dom-ready', () => { seen(); w.webContents.send('svet:power', { battery: power.battery() }); }); }
  ['show', 'hide', 'minimize', 'restore'].forEach((n) => w.on(n, () => power.look()));
  if (b.max) { if (hidden) w.once('show', () => w.maximize()); else w.maximize(); } // maximize показывает и спрятанное окно
  // окно осталось на отключённом мониторе — вернуть на основной
  const { screen } = require('electron');
  const area = screen.getDisplayMatching(w.getBounds()).workArea, r = w.getBounds();
  if (r.x > area.x + area.width - 60 || r.y > area.y + area.height - 60 || r.x + r.width < area.x + 60 || r.y < area.y - 20) w.center();
  ['query-session-end', 'session-end'].forEach((n) => w.on(n, () => { quitting = true; })); // Windows выключается — не прятаться, а закрыться
  w.on('close', (e) => {
    // слушание в фоне включено: крестик прячет к часам (С-170); редактор закрывается как обычно
    if (back.on() && !quitting && page !== 'editor' && !w.forceClose) { e.preventDefault(); setConf('win.' + page, Object.assign(w.getNormalBounds(), { max: w.isMaximized() })); w.hide(); away.add(page); back.first(); return; }
    // идёт игра: сценарии играет пульт, показатели рисует «Музыка» — их окна прячутся, а не закрываются; закрыть программу — с вопросом
    if (gameOn() && !quitting && !w.forceClose && page !== 'editor') {
      const seen = Object.entries(wins).some(([k, x]) => k !== page && x && !x.isDestroyed() && (x.isVisible() || x.isMinimized()));
      if (page === 'game' ? !seen : !seen && page !== 'light') openPage('light'); // последнее видимое окно — вместо него пульт
      if (page === 'light' && !seen) { const k = dialog.showMessageBoxSync(w, { type: 'question', buttons: ['Закрыть программу', 'Отмена'], defaultId: 1, cancelId: 1, title: 'Свет', message: 'Идёт игра — светом управляет эта программа', detail: 'Если закрыть, лента останется в последнем виде, управление сможет взять другой ноутбук. Игровой режим включится сам при следующем запуске.' }); e.preventDefault(); if (k === 0) { quitting = true; app.quit(); } return; }
      if (page !== 'game') { e.preventDefault(); setConf('win.' + page, Object.assign(w.getNormalBounds(), { max: w.isMaximized() })); w.hide(); return; }
    }
    if (page === 'light' && playing && !w.forceClose && !(quitting && gameOn())) { /* об игре уже спросили */
      if (!w.isVisible()) w.show();
      const k = dialog.showMessageBoxSync(w, { type: 'question', buttons: ['Закрыть', 'Отмена'], defaultId: 1, cancelId: 1, title: 'Свет', message: 'Сценарий играет', detail: 'Если закрыть пульт, лента останется в последнем виде, дальше сценарий не пойдёт.' });
      if (k !== 0) { e.preventDefault(); quitting = false; return; }
    }
    setConf('win.' + page, Object.assign(w.getNormalBounds(), { max: w.isMaximized() }));
  });
  w.on('closed', () => { wins[page] = null; away.delete(page); gameLeft(); if (!Object.values(wins).some(Boolean) && ear && !ear.isDestroyed()) ear.destroy(); if (page === 'light') { playing = false; ready = false; lightOn = false; keepOn = false; } if (page === 'music') musicOn = false; awake(lightOn || musicOn); });
  // ссылки между пультом и редактором — другим окном: сценарий на пульте не прерывается
  w.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    const m = /\/(light|editor|music|game)\.htm(?:[?#].*)?$/.exec(url);
    if (m && url.startsWith('file:')) openPage(m[1]); else if (/^https:\/\//.test(url)) shell.openExternal(url);
  });
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.loadFile(path.join(WWW, page + '.htm'), process.argv.includes('--mock') ? { search: 'mock' } : {});
  return w;
}
// питание (power.js): от сети или от батареи — экран, модель беседы, частые ответы, кадры «Музыки»
app.on('session-created', (s) => { s.setSpellCheckerEnabled(false); s.setSpellCheckerLanguages([]); }); // Chromium сам ходил бы в интернет за словарями орфографии
let fakeBat = null; const hiddenAll = () => !Object.values(wins).some((w) => w && !w.isDestroyed() && w.isVisible() && !w.isMinimized()), tellPower = (b) => Object.values(wins).forEach((w) => { if (w && !w.isDestroyed()) w.webContents.send('svet:power', { battery: b }); });
const power = require('./power.js').create({ battery: () => (fakeBat != null ? fakeBat : app.isReady() && require('electron').powerMonitor.isOnBatteryPower()), start: (k) => powerSaveBlocker.start(k), stop: (id) => powerSaveBlocker.stop(id), hidden: hiddenAll, changed: tellPower });
app.whenReady().then(() => { const pm = require('electron').powerMonitor; ['on-ac', 'on-battery', 'resume'].forEach((n) => pm.on(n, () => power.look())); power.look(); });
if (process.env.SVET_TEST) global.svetPower = { fake(v) { fakeBat = v; power.look(); }, kind: () => power.kind(), idle: () => power.idle() };
let keepOn = false; const awake = (v) => { power.light(v || gameOn(), keepOn); }; // идёт игра — компьютер не засыпает, даже если лентой управляет сосед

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
  // перебор адресов сети: отвечают единицы из сотен. Из окна так нельзя: у Chromium 256 соединений на всю программу, каждый молчащий адрес держит своё около двадцати секунд — и команды контроллеру, даже аварийный свет, ждут очереди
  look: (w, url, ms) => new Promise((res) => {
    const m = /^http:\/\/([\d.]+)(\/\S*)$/.exec(String(url)); if (!m || !LAN.test(m[1])) { res(null); return; }
    const q = require('http').get({ host: m[1], port: 80, path: m[2], agent: false }, (r) => { let t = ''; r.setEncoding('utf8'); r.on('data', (c) => { t += c; if (t.length > 3e5) q.destroy(); }); r.on('end', () => res({ s: r.statusCode, t })); r.on('error', () => res(null)); }), tm = setTimeout(() => q.destroy(), Math.max(200, Math.min(5000, ms | 0))); q.on('close', () => { clearTimeout(tm); res(null); }); q.on('error', () => res(null));
  }),
  awake: (w, v, play, keep) => { if (w === wins.music) { musicOn = !!play; awake(musicOn || lightOn); return; } if (w !== wins.light) return; playing = !!play; lightOn = !!v; keepOn = !!keep; awake(lightOn || musicOn); },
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
// ---------- нейросетевой разбор (ai-proc.js): отдельный процесс, один трек за раз; свои треки и треки с телефона — по очереди (jobs.js) ----------
// упал сам — ещё раз попроще: видеокарта → процессор → запасной движок; что именно не вышло, помнится до следующей версии программы
const AI = { p: null, n: 0, wait: new Map() }, UNPACK = (d) => path.join(__dirname, d).replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep), MODELS = UNPACK('models');
const aiOff = (k) => { const x = conf().aiOff || {}; return x.v === app.getVersion() && x[k] ? x[k] : ''; };
const aiMark = (k, why) => { const x = conf().aiOff || {}; setConf('aiOff', Object.assign(x.v === app.getVersion() ? x : { v: app.getVersion() }, { [k]: why })); };
const aiMode = () => { const env = process.env.SVET_AI || '', web = env === 'wasm' || !!aiOff('native'), fine = packs.dir('muzyka'); return { dir: MODELS, fine, web, gpu: web || !fine || env === 'cpu' || aiOff('gpu') || !(GPU.cards || []).length ? null : { cards: GPU.cards, saved: gpuConf().res || null, skip: gpuConf().skip || {} } }; };
// видеокарты (gpu.js): список, итог проверки и то, что подвело. Итог помнится, пока не поменялись карты, драйвер или файл моделей
const GPU = { cards: null, step: null, wait: null };
const ortV = () => { try { return require('onnxruntime-node/package.json').version; } catch (e) { return ''; } }, gpuKey = () => [require('./gpu.js').V, ortV()].concat((GPU.cards || []).map((c) => c.name + ' ' + c.drv), packs.list().filter((x) => x.id === 'muzyka').map((x) => 'v' + x.v)).join('|');
const gpuConf = () => { const x = conf().gpu || {}; return x.key === gpuKey() ? x : {}; };
const gpuSave = (res, skip) => { setConf('gpu', { key: gpuKey(), res, skip: skip || {} }); if (wins.music && !wins.music.isDestroyed()) wins.music.webContents.send('svet:gpu', gpuInfo()); };
const gpuInfo = () => ({ cards: GPU.cards || [], off: aiOff('gpu') || (GPU.cards && !GPU.cards.length ? 'Windows не видит видеокарты' : ''), res: gpuConf().res || null, skip: gpuConf().skip || {} });
// номер карты для DirectML — её место в списке Windows (DXGI), в том же порядке их перечисляет Chromium; имя и драйвер — по номеру производителя
const cardList = () => GPU.wait || (GPU.wait = (async () => {
  if (process.env.SVET_GPU_TEST) return [{ id: 0, name: process.env.SVET_GPU_TEST, vendor: 0x10de, drv: '' }]; if (process.platform !== 'win32') return [];
  const names = await new Promise((res) => require('child_process').execFile('powershell', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name + "|" + $_.PNPDeviceID + "|" + $_.DriverVersion }'], { windowsHide: true, timeout: 15000 }, (e, t) => res(e ? [] : String(t).split(/\r?\n/).map((x) => x.trim().split('|')).filter((x) => x[0]))));
  const hex = (v) => v.toString(16).toUpperCase().padStart(4, '0'), dev = await app.getGPUInfo('basic').then((i) => (i.gpuDevice || []).filter((d) => d.vendorId && d.vendorId !== 0x1414), () => []);
  return dev.map((d, i) => { const n = names.find((x) => (x[1] || '').toUpperCase().includes('VEN_' + hex(d.vendorId) + '&DEV_' + hex(d.deviceId))); return { id: i, vendor: d.vendorId, name: n ? n[0] : 'видеокарта ' + hex(d.vendorId) + ':' + hex(d.deviceId), drv: n ? n[2] || '' : '' }; });
})().catch(() => []).then((l) => (GPU.cards = l)));
function aiProc() {
  if (AI.p) return AI.p;
  const { utilityProcess } = require('electron');
  const p = AI.p = utilityProcess.fork(path.join(__dirname, 'ai-proc.js'), [], { serviceName: 'Свет — разбор музыки', stdio: 'ignore' }); AI.gpu = false;
  p.on('message', (m) => { if ('step' in m) { GPU.step = m.step; return; } if ('skip' in m) { gpuSave(m.gpu, m.skip); return; } const q = AI.wait.get(m.id); if (!q) return; if ('p' in m) { AI.gpu = !!m.gpu; if (q.on) q.on(m); else if (!q.w.isDestroyed()) q.w.webContents.send('svet:ai', { p: m.p, w: m.w, gpu: !!m.gpu }); return; } AI.wait.delete(m.id); AI.gpu = false; if ('ok' in m) q.res(m.ok); else q.rej(Object.assign(new Error(m.err), { cancelled: m.cancelled })); aiIdle(); });
  p.on('exit', (code) => {
    if (AI.p === p) AI.p = null; const l = [...AI.wait], mode = AI.mode || {}, step = GPU.step; GPU.step = null;
    if (l.length && code !== 0 && (mode.gpu || !mode.web)) { if (mode.gpu && step) { const g = gpuConf(); gpuSave(null, step.keys.reduce((s, k) => Object.assign(s, { [k]: 'программа расчёта остановилась (' + code + ')' }), Object.assign({}, g.skip))); } else if (mode.gpu && l.some(([, q]) => q.what === 'run')) aiMark('gpu', 'разбор на видеокарте остановился'); else if (!mode.web) aiMark('native', 'обычный движок остановился'); l.forEach(([id, q]) => aiSend(id, q)); return; }
    AI.wait.clear(); l.forEach(([, q]) => q.rej(new Error('процесс разбора остановился (' + code + ')' + (require('os').freemem() < 1.5e9 ? ', мало свободной памяти — закройте лишние программы' : ''))));
  });
  return p;
}
async function aiSend(id, q) { await cardList(); if (!AI.wait.has(id)) return; AI.mode = aiMode(); const m = Object.assign({ id, cmd: q.what, a: q.a }, AI.mode); if (!q.file) { aiProc().postMessage(m); return; } const { port1, port2 } = new (require('electron').MessageChannelMain)(); aiProc().postMessage(m, [port1]); decode(q.file, port2); }
// файл с телефона → звук: невидимое окно (decode.js) читает его тем же способом, что и экран «Музыка», и отдаёт процессу разбора напрямую
let ear = null;
async function decode(f, port) {
  try {
    const bytes = await fs.promises.readFile(f);
    if (!ear || ear.isDestroyed()) { const w = ear = new BrowserWindow({ show: false, width: 200, height: 100, webPreferences: { preload: path.join(__dirname, 'decode.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } }); w.on('closed', () => { if (ear === w) ear = null; }); w.webContents.on('render-process-gone', () => { if (!w.isDestroyed()) w.destroy(); }); await w.loadURL('about:blank'); }
    ear.webContents.postMessage('svet:decode', bytes, [port]);
  } catch (e) { port.postMessage({ err: 'файл не прочитан: ' + (e.message || e) }); setTimeout(() => port.close(), 1000); }
}
const earOff = () => { if (ear && !ear.isDestroyed()) ear.destroy(); }; // звук трека — сотни мегабайт: после разбора окно закрывается
// модели занимают память: после паузы процесс закрывается, понадобится — запустится снова
let aiT = null; function aiIdle() { clearTimeout(aiT); aiT = setTimeout(() => { if (AI.p && !AI.wait.size) AI.p.kill(); }, 60000); }
cmd.ai = async (w, what, a) => {
  if (what === 'stop') { if (AI.own) AI.own.off = true; if (AI.own && AI.own.on && AI.p) AI.p.postMessage({ cmd: 'stop' }); return null; }
  if (what !== 'info' && what !== 'run' && what !== 'gpu') throw new Error('?'); await cardList();
  if (what === 'gpu') { if (!GPU.cards.length) throw new Error('Windows не видит видеокарты'); const x = conf().aiOff; if (x && x.gpu) setConf('aiOff', Object.assign({}, x, { gpu: '' })); if (!aiMode().gpu) throw new Error(packs.dir('muzyka') ? 'работает запасной движок — видеокарта с ним не считает' : 'сначала подключите «Модели музыки»'); }
  clearTimeout(aiT); const id = ++AI.n, extra = (i) => Object.assign(i, { card: gpuInfo() });
  const go = () => new Promise((res, rej) => { const q = { res, rej, w, what, a }; AI.wait.set(id, q); aiSend(id, q); });
  if (what === 'info') return extra(await go());
  if (what === 'gpu') a = null;
  const me = AI.own = { on: false, off: false }; // свой разбор — раньше телефона; начатый трек с телефона доделывается
  try { const r = await jobs.own(() => { me.on = true; if (what === 'gpu') gpuSave(null, {}); if (aiMode().gpu) llm.release(); return go(); }, { cancelled: () => me.off, note: (j) => { if (!w.isDestroyed()) w.webContents.send('svet:ai', { p: j.p, w: 'Жду: идёт трек с телефона', gpu: false }); } }); extra(r.info || r); return r; } finally { if (AI.own === me) AI.own = null; }
}; // видеопамять — по очереди: языковая модель уступает разбору (llm.release)
// ---------- треки с телефона (jobs.js): телефон ждёт у себя, ноутбук подключается, забирает файл и возвращает партитуру ----------
const askPage = { n: 0, m: new Map() };
const jobs = require('./jobs.js').create({
  dir: () => file('phone'), name: () => require('os').hostname(), id: () => conf().pcId || (setConf('pcId', require('crypto').randomUUID()), conf().pcId),
  skill: async () => { const i = await cmd.ai(null, 'info'), fine = !!i.fine && i.engine === 'native'; return { ev: i.missing.length ? 0 : fine ? 300 : 200, fine, why: i.missing.length ? 'нет файлов нейросети' : '' }; }, // music-ai.js: EV, FINE
  find: (key) => new Promise((res) => { const w = [ready && wins.light, wins.music].find((x) => x && !x.isDestroyed()); if (!w) { res(null); return; } const id = ++askPage.n, end = (t) => { if (!askPage.m.delete(id)) return; try { res(t ? JSON.parse(t) : null); } catch (e) { res(null); } }; askPage.m.set(id, end); setTimeout(end, 4000); w.webContents.send('svet:score', { id, key }); }),
  run: (f, t, h) => new Promise((res, rej) => {
    clearTimeout(aiT); if (aiMode().gpu) llm.release(); const id = ++AI.n, s = setInterval(() => { if (h.cancelled() && AI.p) AI.p.postMessage({ cmd: 'stop' }); }, 200), end = (fn) => (x) => { clearInterval(s); earOff(); fn(x); };
    const q = { res: end((r) => res(r.score)), rej: end(rej), what: 'run', a: { key: t.key, name: t.name }, file: f, on: (m) => h.progress(m.p, m.w, m.gpu) }; AI.wait.set(id, q); aiSend(id, q);
  }),
  met: (ip) => { const l = conf().phoneIps || []; if (l[0] !== ip) setConf('phoneIps', [ip].concat(l.filter((x) => x !== ip)).slice(0, 5)); }, // в следующий раз — сначала сюда
  awake: (v) => { if (v && AI.lock == null) AI.lock = powerSaveBlocker.start('prevent-app-suspension'); if (!v && AI.lock != null) { powerSaveBlocker.stop(AI.lock); AI.lock = null; } }, // экран гаснуть может, компьютер — не засыпает
  change: (s) => { if (wins.music && !wins.music.isDestroyed()) wins.music.webContents.send('svet:phone', s); },
});
cmd.phone = () => jobs.state();
ipcMain.on('svet:scoreIs', (e, id, t) => { const f = mine(e) && askPage.m.get(id); if (f) f(typeof t === 'string' ? t : null); });
// ---------- файлы моделей (modelpack.js): выбрать скачанное, собрать, проверить ----------
let packBusy = false;
// отпустить файлы моделей: Windows не даёт заменить или удалить открытый файл; идущий разбор не трогать
const letGo = async (all) => { const l = [all || !AI.wait.size ? AI.p : null, VO.p].filter(Boolean).map((p) => new Promise((r) => { p.once('exit', r); p.kill(); })), had = llm.info().state !== 'off'; llm.dispose(); if (l.length || had) { await Promise.race([Promise.all(l), new Promise((r) => setTimeout(r, 4000))]); await new Promise((r) => setTimeout(r, 400)); } };
cmd.models = async (w, what, a) => {
  const found = () => { const l = packs.list(); return packs.heads(app.getPath('downloads')).filter((h) => !l.some((x) => x.id === h.id && x.v >= h.v)); };
  if (what === 'list') return packs.list(); if (what === 'found') return found();
  if (what === 'page') { if (/^https:\/\/github\.com\/smanager7777777\/signaly-light\/releases\//.test(a)) shell.openExternal(a); return null; }
  if (what === 'remove') { await letGo(true); await speech.drop(); packs.remove(String(a)); jobs.refresh(); return null; }
  if (what !== 'pick' && what !== 'install') throw new Error('?'); if (packBusy) throw new Error('уже подключаю'); let files = a;
  if (what === 'pick') { const r = await dialog.showOpenDialog(w, { title: 'Файлы моделей', defaultPath: app.getPath('downloads'), filters: [{ name: 'Модели «Свет»', extensions: ['svetmodel'] }], properties: ['openFile', 'multiSelections'] }); if (r.canceled) return null; files = r.filePaths; }
  else if (!Array.isArray(a) || !a.every((p) => found().some((h) => h.path === p) || (process.env.SVET_TEST && /\.svetmodel$/.test(p)))) throw new Error('файл не из «Загрузок»');
  packBusy = true; try { await letGo(); await speech.drop(); return await packs.install(files, (p) => { if (!w.isDestroyed()) w.webContents.send('svet:models', p); }); } finally { packBusy = false; await letGo(); jobs.refresh(); speech.common('base', Talk.phrases().concat(ChatAi.common())); tellSay({ ev: 'changed' }); }
};
// ---------- голос: распознавание — отдельным процессом (voice-proc.js), свободные фразы — языковая модель (llm.js), телефон — по домашней сети (link.js) ----------
const VO = { p: null, w: null, n: 0, wait: new Map(), ready: null, asr: '', idle: null }, TalkAi = require('./talk-ai.js'), Talk = require('./talk.js');
const ChatAi = require('./chat-ai.js'), DeskAi = require('./desk-ai.js'), Assist = require('./assist.js'), WebAsk = require('./web-ask.js'), Memory = require('./memory.js'), Wave = require('./wave.js'), ggufOf = (id) => { const d = packs.dir(id); if (!d) return ''; const f = fs.readdirSync(d).find((n) => /\.gguf$/.test(n)); return f ? path.join(d, f) : ''; };
let brainAs = ''; /* у ассистента может быть своя нейросеть (assist.js): пока говорят с ним, в памяти она */ const fastChat = () => (brainAs ? brainAs === 'fast' : !!conf().fast), canPick = () => !!ggufOf('beseda') && !!ggufOf('golos-noutbuk');
const llm = require('./llm.js').create({ bin: () => UNPACK('llama'), work: () => path.join(app.getPath('userData'), 'llm'), ctx: 6144, models: (busy) => (busy || fastChat() ? ['golos-noutbuk'] : ['beseda', 'golos-noutbuk']).map(ggufOf).concat((busy || fastChat()) && !ggufOf('golos-noutbuk') ? ggufOf('beseda') : ''), off: aiOff, mark: aiMark, idle: () => (deskOn() ? 12 * 3600e3 : power.idle()), /* на игре модель не выгружается: вопрос может прийти через час */ busy: () => !!AI.mode && !!AI.mode.gpu && [...AI.wait.values()].some((q) => q.what === 'run'), heads: { light: () => TalkAi.body('Привет', {}), chat: () => ChatAi.head(conf().chat), web: () => WebAsk.head(conf().chat), desk: () => { const a = gameAs() || {}; return DeskAi.head(a, a.id && a.mem === 'own' ? Memory.pick(memWho(a.id).get(), '', { max: Memory.GAME }).mem : []); } } });
let deskOn = () => false; const gameAs = () => Assist.norm((shared.doc.val || {}).assist).find((a) => a.kind === 'game' && a.on) || null; // ассистент на игре: кто он — из общих настроек (assist.js)
// ---------- интернет по просьбе (web.js): своё соединение без куки и кэша; выключатель и город — в настройках программы, одни на ноутбук и телефон ----------
// соединений до шести, по очереди: по настройкам Windows и напрямую (каким идти, решает web.js)
const webSes = {}, webVia = (k) => webSes[k] || (webSes[k] = (async () => { const s = session.fromPartition('svet-web-' + k, { cache: false }); await s.setProxy({ mode: k % 2 ? 'direct' : 'system' }); return s; })());
const web = require('./web.js').create({ conf: () => conf().web, setConf: (x) => setConf('web', x), changed: () => tellSay({ ev: 'web' }),
  async get(url, x, k) {
    const t = process.env.SVET_TEST && process.env.SVET_WEB /* проверки: выдуманная служба на этом же компьютере */, u = t && /^http:\/\/127\.0\.0\.1:\d+$/.test(t) ? t + '/' + url.slice(8) : url, o = Object.assign({ credentials: 'omit', redirect: 'error', cache: 'no-store' }, x);
    return (await webVia(k)).fetch(u, o);
  },
  llm: { has: () => llm.has(), ask: (b, ms, ctl) => llm.ask(b, 'web', ms, null, ctl) } });
// «Точнее / Быстрее» (С-192): выбор один для ноутбука и телефона; прежняя модель сразу уходит из видеопамяти
function chatModel(v) { if (v !== 'best' && v !== 'fast') throw new Error('?'); if (!canPick()) throw new Error('Для выбора нужны оба файла — «Беседа» и «Модели голоса».'); const was = fastChat(); brainAs = ''; setConf('fast', v === 'fast'); if (was !== fastChat()) { llm.swap('chat').catch(() => {}); tellSay({ ev: 'model' }); } return { fast: fastChat() }; }
const smart = async (q) => { web.quiet(); const r = await llm.ask(TalkAi.body(String(q.text || '').slice(0, 300), q.ctx || {}, { prev: (Array.isArray(q.prev) ? q.prev : []).map(Talk.norm).filter(Boolean).slice(-3) }), 'light'), o = TalkAi.read(r.r, q.ctx || {}); return { order: o, ms: r.ms, card: r.by === 'gpu' ? r.card || 'видеокарта' : '' }; };
// ---------- беседа (chat-ai.js) и память помощника (mem-file.js): считает и помнит этот компьютер, телефон спрашивает по той же связи ----------
const mem = require('./mem-file.js').create({ root: path.join(app.getPath('userData'), 'pamyat'), changed: () => { tellSay({ ev: 'mem' }); aheadBase(); } }), memMain = mem;
// частые ответы готовятся заранее; то, что настроено показывать только на экране (notice.js), готовить незачем
let ahead0; function aheadBase() { if (ahead0 === undefined) return; const r = require('./notice.js').rulesOf(mem.get()), off = (g) => !!r[g] && r[g].v === 'mute', k = [off('done'), off('where')].join(); if (k === ahead0) return; ahead0 = k; speech.common('base', Talk.phrases(null, { done: off('done'), where: off('where') }).concat(ChatAi.common())); }
// своя память ассистента — отдельным файлом; настроек уведомлений в ней нет
const mems = new Map(), memWho = (w) => { if (!Assist.okId(w)) return mem; if (!mems.has(w)) mems.set(w, require('./mem-file.js').create({ root: path.join(app.getPath('userData'), 'pamyat'), file: 'pamyat-' + w, rules: false, changed: () => tellSay({ ev: 'mem' }) })); return mems.get(w); };
const shared = require('./shared.js').hubOf({ read: () => readJson(file('shared.json'), null), write: (x) => writeSafe(file('shared.json'), JSON.stringify(x)), changed: () => { tellSay({ ev: 'shared' }); game.cmd('desk', {}); } });
// идёт игра — память всех ассистентов только читается, кто бы и чем ни просил: голосом, буквами, с телефона. Править руками — «Править 10 минут» (с кодом мастера, если он задан; с телефона — только с кодом)
let memTill = 0; const memShut = () => !!game && (game.brain.on || game.desk.on) && Date.now() > memTill;
const memOp = (a, far) => {
  const mem = memWho(a && a.who); if (a && a.op === 'open') { const c = game.desk.conf.code, ok = c ? String(a.code || '').trim() === c : !far; if (ok) memTill = Date.now() + 600000; return { mem: mem.get(), shut: memShut(), bad: ok ? '' : c ? 'Код не тот' : 'Сначала задайте код: «Игра» → «Ассистент»' }; }
  if (a && a.op === 'get') a = null; const shut = memShut(), r = a && !shut ? mem.op(a) : { mem: mem.get() }; return { mem: r.mem, item: r.item || null, same: !!r.same, shut };
};
async function chat(q) {
  q = q || {}; web.quiet(); /* разговор не ждёт ответа из интернета */ const c = ChatAi.norm(q.cfg), text = String(q.text || '').slice(0, 500), hist = (Array.isArray(q.hist) ? q.hist : []).slice(-6).filter((h) => h && typeof h.q === 'string' && typeof h.a === 'string'), care = !!q.care; if (!text.trim()) throw new Error('Пустая фраза');
  const as = Assist.okId(q.who) ? q.who : '', mem = as && q.mem === 'own' ? memWho(as) : memMain, noMem = !!as && q.mem === 'none'; { const was = fastChat(); brainAs = as && canPick() && /^(best|fast)$/.test(q.brain) ? q.brain : ''; if (was !== fastChat()) { await llm.swap('chat').catch(() => {}); tellSay({ ev: 'model' }); } } if (as) c.name = Assist.one({ name: q.name }).name;
  const { from, to, char, own } = c, was = conf().chat || {}; if (!as && (was.from !== from || was.to !== to || was.char !== char || was.own !== own)) setConf('chat', { from, to, char, own }); // начало подсказки зависит от них: при следующем запуске готовится сразу нужное
  const m = care || noMem ? { mem: [], extra: [] } : Memory.pick(mem.get(), text), ahead = q.voice && !care && speech.has() ? speech.ahead() : null; if (ahead) speech.warm(); let told = 0; const r = await llm.ask(ChatAi.body({ text, now: q.now || {}, hist, mem: m.mem, extra: m.extra, care }, c), 'chat', 75000, ahead && ((t) => { const l = ChatAi.early(t, c); for (; told < l.length; told++) ahead.add(l[told]); })).catch((e) => { if (ahead) ahead.drop(); throw e; }), a = ChatAi.read(r.r, care ? { from: 60, to: 300 } : c, care); if (ahead) { if (!a || a.kind === 'alarm') ahead.drop(); else ChatAi.parts(a.say).slice(told).forEach((t) => ahead.add(t)); } /* голос считается, пока ответ идёт на экран */ if (!a) throw new Error('модель не ответила');
  let noted = null; if (a.mem && !Memory.based(a.mem, [text].concat(hist.slice(-2).map((h) => h.q)))) a.mem = ''; if (a.mem && !care && !noMem && !memShut() && mem.get().on) try { const x = mem.op({ op: 'add', id: Memory.id(), text: a.mem, at: Date.now(), by: 'ai' }); if (x.item && !x.same) noted = x.item; } catch (e) { a.memErr = e.message; }
  return Object.assign(a, { noted, mode: canPick() ? (r.model === path.basename(ggufOf('beseda')) ? '«Точнее»' : fastChat() ? '«Быстрее»' : '«Точнее» не поместилась') : '', ms: r.ms, card: r.by === 'gpu' ? r.card || 'видеокарта' : '', model: r.model, n: r.n });
}
// ---------- голос помощника (say.js, say-proc.js): считает эта программа, звук играет окно; телефон просит фразу и меняет настройки по той же связи ----------
const tellSay = (x) => { Object.values(wins).forEach((w) => { if (w && !w.isDestroyed()) w.webContents.send('svet:say', x); }); };
const speech = require('./say.js').create({ root: path.join(app.getPath('userData'), 'golos'), dir: () => packs.dir('golos-pomoshchnik'), conf: () => conf().say, setConf: (x) => setConf('say', x), idle: () => !AI.wait.size && !packBusy, battery: () => power.battery(), changed: () => tellSay({ ev: 'changed' }),
  cards: async () => (await cardList()).slice(0, 2), key: () => ['1', ortV()].concat((GPU.cards || []).map((c) => c.name + ' ' + c.drv)).join('|'), // скорость беседы — кусочков в секунду на одном и том же ответе
  llm: async () => { if (!llm.has()) return 0; const b = ChatAi.body({ text: 'Расскажи, какое бывает море', now: {}, hist: [], mem: [], extra: [] }, {}); b.temperature = 0; const r = await llm.ask(b, 'chat', 90000); return r.n[4] ? r.n[2] * 1000 / r.n[4] : 0; },
  fork: () => require('electron').utilityProcess.fork(path.join(__dirname, 'say-proc.js'), [], { serviceName: 'Свет — голос помощника', stdio: 'ignore' }) });
const sayLoud = { id: 0, top: 0 }; // громкость громких мест — одна на всю фразу, хотя она приходит кусками
const sayLink = (q) => speech.remote(q, { hush: (ms) => tellSay({ ev: 'hush', ms }), cut: () => tellSay({ ev: 'cut' }), here(r, gain, lamp) { const w = [wins.music, wins.light].find((x) => x && !x.isDestroyed()); if (!w) throw new Error('на ноутбуке не открыто окно «Света»'); w.webContents.send('svet:say', { ev: 'play', id: r.id, last: r.last, pcm: r.pcm, sr: r.sr, sec: r.sec, gain, lamp }); if (lamp || !r.pcm.length) return ''; if (!r.id || sayLoud.id !== r.id) { sayLoud.id = r.id; sayLoud.top = 0; } const e = Wave.envelope(new Int16Array(r.pcm.buffer.slice(r.pcm.byteOffset, r.pcm.byteOffset + (r.pcm.byteLength & ~1))), r.sr, sayLoud.top); sayLoud.top = e.top; return Wave.pack(e); } });
cmd.say = async (w, what, a) => {
  if (what === 'info') return speech.info(); if (what === 'set') return speech.set(a && a.set); if (what === 'warm') { speech.warm(); return null; } if (what === 'common') return speech.common('own', a); if (what === 'detach') return speech.detach(a); if (what === 'say') return speech.say(a && a.text, { look: !!(a && a.look), plain: !!(a && a.plain), flow: !!(a && a.flow), list: a && a.list }); if (what === 'ways') return speech.ways(); if (what === 'more') return speech.more(a && a.flow); if (what === 'hush') return speech.hush(a && a.flow);
  if (what === 'mine') { if (!(a instanceof Float32Array) || a.length > 16000 * 90) throw new Error('?'); return speech.mine(a); } if (what === 'tune') return speech.tune((p, t) => { if (!w.isDestroyed()) w.webContents.send('svet:say', { ev: 'tune', p, t }); });
  if (what === 'pick') { const r = await dialog.showOpenDialog(w, { title: 'Ваш голос: файлы .pth и .index', filters: [{ name: 'Голос RVC (Applio)', extensions: ['pth', 'index'] }], properties: ['openFile', 'multiSelections'] }); return r.canceled ? null : speech.attach(r.filePaths); }
  if (what === 'files' && process.env.SVET_TEST) return speech.attach(a); throw new Error('?');
};
const link = require('./link.js').create({ say: sayLink, chat, mem: (a) => memOp(a, true), shared: (x) => shared.sync(x), model: chatModel, web: (q) => web.run(q, 'phone'), can: () => ['web', 'shared-' + shared.rev(), llm.has() && 'llm', llm.has() && 'chat', 'mem', speech.has() && 'say', canPick() && 'pick', canPick() && conf().fast && 'fast'].filter(Boolean).join(), name: () => require('os').hostname(), find: (ms) => mdns.query('_svetvoice._tcp', ms), has: () => true, warm: (kind) => { if (llm.has()) llm.ready(kind === 'chat' ? 'chat' : 'light').catch(() => {}); }, think: smart, music: (p) => { jobs.meet(p); game.meet(p); }, nets: () => mdns.subnets(), known: () => conf().phoneIps || [], live: () => jobs.live() });
// ---------- игровой режим (game-host.js): центр игры, другие ноутбуки, пульт мастера ----------
// ассистент игры в пакете: кто он и его записи. Такой уже есть — его имя и настройки остаются здешними, недостающие записи добавляются
function assistPack() { const a = gameAs(); return a ? { one: a, mem: memWho(a.id).get().items.map((x) => ({ id: x.id, text: x.text })) } : null; }
function assistTake(x) {
  const a = Assist.one(Object.assign({}, x.one, { kind: 'game' })), l = Assist.norm((shared.doc.val || {}).assist), old = l.find((q) => q.id === a.id), m = memWho(a.id), n0 = m.get().items.length; if (!old) { if (l.length >= Assist.MAX) return 'ассистентов уже ' + Assist.MAX + ' — ассистент игры не добавлен'; shared.sync({ v: 1, at: { assist: Date.now() }, val: { assist: l.map((q) => (q.kind === 'game' ? Object.assign({}, q, { on: false }) : q)).concat(a) } }); }
  const all = (Array.isArray(x.mem) ? x.mem : []).slice(0, 2000); for (let i = 0; i < all.length; i += 300) m.op({ op: 'list', at: Date.now(), by: 'me', list: all.slice(i, i + 300) }); return 'ассистент «' + (old || a).name + '»' + (old ? ' остался прежним' : '') + ', записей ' + (m.get().items.length - n0 ? 'добавлено ' + (m.get().items.length - n0) : m.get().items.length);
}
const saidWait = new Map(), game = require('./game-host.js').create({ id: conf().pcId || (setConf('pcId', require('crypto').randomUUID()), conf().pcId), name: () => require('os').hostname(), nets: () => mdns.subnets(), peers: process.env.SVET_TEST && process.env.SVET_PEERS ? { port: +process.env.SVET_PEERS.split('|')[0], to: () => process.env.SVET_PEERS.split('|')[1].split(',') } : null, read: () => readJson(file('game.json'), null), write: (x) => { try { writeSafe(file('game.json'), JSON.stringify(x, null, 1)); } catch (e) { /* диск полон — не мешать показу */ } },
  // вопросы игроков (desk.js): думает модель этого ноутбука, говорит окно «Музыка» — через колонки, которые к нему подключены
  desk: { ready: () => (!!process.env.SVET_TEST && !!global.svetDesk) || (llm.has() && !!gameAs()), alarm: DeskAi.alarm, hush: () => tellSay({ ev: 'deskStop' }), glow: (sec) => tellSay({ ev: 'deskGlow', sec }),
    async think(q) {
      if (process.env.SVET_TEST && global.svetDesk) return global.svetDesk(q);
      const a = gameAs(); if (!a) throw new Error('ассистент для игры не создан — «Голос» → «Ассистенты»'); web.quiet(); const was = fastChat(); brainAs = canPick() && a.brain !== 'main' ? a.brain : ''; if (was !== fastChat()) { await llm.swap('desk').catch(() => {}); tellSay({ ev: 'model' }); }
      const m = a.mem === 'own' ? Memory.pick(memWho(a.id).get(), q.text, { max: Memory.GAME }) : { mem: [], extra: [] }, ahead = speech.has() ? speech.ahead() : null; if (ahead) speech.warm(); let told = 0;
      const r = await llm.ask(DeskAi.body({ text: q.text, hist: q.hist, mem: m.mem, extra: m.extra, facts: q.game ? q.game.facts : game.know.get() ? [] : DeskAi.nowOf(q.text, game.brain.view().gauges), way: q.game ? q.game.way : '', said: q.said }, a), 'desk', 60000, ahead && ((t) => { const l = ChatAi.early(t, a); for (; told < l.length; told++) ahead.add(l[told]); })).catch((e) => { if (ahead) ahead.drop(); throw e; }), x = DeskAi.read(r.r, a), full = !x || x.kind !== 'say' ? '' : q.game ? q.game.finish(x.say) : game.know.guard(x.say), lie = x && (q.game ? !full : x.kind === 'say' && full !== x.say); if (x && full) x.say = full; if (ahead) { if (!x || lie) ahead.drop(); else ChatAi.parts(x.say).slice(told).forEach((t) => ahead.add(t)); } return x && (full || !q.game) ? Object.assign(x, { model: r.model }) : null;
    },
    speak: ({ id, text }) => new Promise((res, rej) => { const w = wins.music; if (!w || w.isDestroyed()) { openPage('music', true); rej(new Error('окно «Музыка» было закрыто — ответ не прозвучал')); return; } saidWait.set(id, res); w.webContents.send('svet:say', { ev: 'desk', id, text }); }) },
  show: (v) => Object.values(wins).forEach((w) => { if (w && !w.isDestroyed()) w.webContents.send('svet:game', v); }),
  // сценарии играет пульт, показатели рисует «Музыка»: открыть их невидимыми; игра кончилась, а на экране ничего нет — показать пульт
  wake(v) { app.whenReady().then(() => { awake(lightOn || musicOn); if (v) { openPage('light', true); openPage('music', true); } else if (!back.on() && hiddenAll()) openPage('light'); }); } });
const gameOn = () => game.brain.on; deskOn = () => game.desk.on; cmd.game = (w, c, a) => { if (c === 'said') { const f = saidWait.get(a); saidWait.delete(a); if (f) f(); return true; } if (c === 'assistPack') return assistPack(); let r = game.cmd(c, a); if (c === 'pack' && a && a.cfg && a.cfg.assist) r += ', ' + assistTake(a.cfg.assist); if (c === 'desk' && game.desk.on && game.desk.lead()) { llm.ready('desk').catch(() => {}); if (speech.has()) { speech.common('desk', DeskAi.common()); speech.warm(); } } return r; }; if (process.env.SVET_TEST) global.svetGame = game;
// аварийная кнопка в любом окне главнее игры; «Музыка» или редактор начали свой показ — это перехват
function gameHears(e, m) { if (!m || !gameOn()) return; if (m.type === 'stop') game.cmd('alarm', m.kind === 'dark' ? 'dark' : 'light'); if (m.type === 'take' && game.brain.mine && !(wins.light && e.sender === wins.light.webContents)) { try { game.cmd('hold', wins.music && e.sender === wins.music.webContents ? 'Музыка' : 'Редактор'); } catch (x) { /* управление только что ушло */ } } }
// закрыли последнее видимое окно — невидимые, открытые ради игры, программу не держат
function gameLeft() { if (quitting || gameOn() || back.on()) return; const l = Object.values(wins).filter((x) => x && !x.isDestroyed()); if (l.length && !l.some((x) => x.isVisible() || x.isMinimized())) l.forEach((x) => { x.forceClose = true; x.close(); }); }
const vPost = (m) => { if (VO.p) VO.p.postMessage(m); };
function voiceProc() {
  if (VO.p) return VO.p; const { utilityProcess } = require('electron'), p = VO.p = utilityProcess.fork(path.join(__dirname, 'voice-proc.js'), [], { serviceName: 'Свет — распознавание речи', stdio: 'ignore' }); VO.ready = null;
  p.on('message', (m) => { if (m.id) { const q = VO.wait.get(m.id); VO.wait.delete(m.id); if (q) { if ('ok' in m) q.res(m.ok); else q.rej(new Error(m.err)); } return; } if (VO.w && !VO.w.isDestroyed()) VO.w.webContents.send('svet:voice', m); });
  p.on('exit', (c) => { if (VO.p === p) VO.p = null; VO.ready = null; VO.wait.forEach((q) => q.rej(new Error('процесс распознавания остановился (' + c + ')'))); VO.wait.clear(); if (c && VO.w && !VO.w.isDestroyed()) VO.w.webContents.send('svet:voice', { ev: 'error', why: 'процесс распознавания остановился (' + c + ')' }); });
  return p;
}
const vAsk = (m) => new Promise((res, rej) => { const id = ++VO.n; VO.wait.set(id, { res, rej }); voiceProc().postMessage(Object.assign({ id }, m)); });
const vInit = () => VO.ready || (voiceProc(), VO.ready = vAsk({ cmd: 'init', small: UNPACK('voice'), big: packs.dir('golos-noutbuk') }).then((r) => { VO.asr = r.model; return r; }, (e) => { VO.ready = null; throw e; }));
// ---------- слушание без окна: значок у часов (tray.js) и «микрофон занят другой программой» (mic-use.js) ----------
const earConf = () => conf().ear || {};
const back = require('./tray.js').create({
  icon: path.join(__dirname, 'icon.png'), show() { const l = [...away]; away.clear(); (l.length ? l : ['light']).forEach((p) => openPage(p)); }, open: (p) => openPage(p), quit() { quitting = true; app.quit(); },
  listen: (v) => { const w = openPage('music', true); if (!w.isDestroyed()) w.webContents.send('svet:voice', { ev: v ? 'on' : 'off', by: 'tray' }); }, told: () => !!earConf().told, tell: () => setConf('ear', Object.assign({}, earConf(), { told: true })),
});
const using = require('./mic-use.js').create({ read: process.env.SVET_TEST && process.env.SVET_MIC_USE ? async () => { try { return fs.readFileSync(process.env.SVET_MIC_USE, 'utf8'); } catch (e) { return ''; } } : null, ignore: () => earConf().ignore || [], changed(name) { back.set({ hold: name }); if (VO.w && !VO.w.isDestroyed()) VO.w.webContents.send('svet:voice', { ev: 'busy', why: name ? 'app' : '', name }); } });
app.on('before-quit', () => { quitting = true; }); if (process.env.SVET_TEST) global.svetBack = back;
app.whenReady().then(() => { if (!earConf().on) return; back.set({ on: true, live: false, wake: earConf().wake || '' }); openPage('music', true); }); // слушает экран «Музыка»: при запуске он открывается невидимым
const earInfo = () => ({ on: back.on(), hold: using.busy(), ignore: earConf().ignore || [] });
const vIdle = () => { clearTimeout(VO.idle); VO.idle = setTimeout(() => { if (VO.p && !VO.always) VO.p.kill(); }, 10 * 60000); };
// ---------- сколько тратит программа (spend.js): мерит по просьбе с экрана «Музыка» ----------
const PAGE = { game: 'окно «Игра»', light: 'окно «Пульт»', music: 'окно «Музыка»', editor: 'окно «Редактор»' }, spend = require('./spend.js').create({ app, llama: () => llm.pid(), windows: () => { const m = {}; Object.keys(PAGE).forEach((p) => { const w = wins[p]; if (w && !w.isDestroyed()) m[w.webContents.getOSProcessId()] = PAGE[p]; }); return m; } }); let folded = [];
cmd.spend = async (w, what, a) => {
  if (what === 'measure') { const c = require('os').cpus(); return Object.assign(await spend.measure(a), { cpuName: String((c[0] || {}).model || '').trim() + ', потоков ' + c.length + ', память ' + Math.round(require('os').totalmem() / 1073741824) + ' ГБ' }); }
  if (what === 'models') return { llm: llm.has(), say: speech.has() }; if (what === 'min') { if (a) { folded = Object.values(wins).filter((x) => x && !x.isDestroyed() && x.isVisible() && !x.isMinimized()); folded.forEach((x) => x.minimize()); } else folded.splice(0).forEach((x) => { if (!x.isDestroyed()) x.restore(); }); return null; }
  if (what === 'load') { llm.dispose(); const t = Date.now(); await llm.ready('chat'); return { ms: Date.now() - t, model: llm.info().model + (llm.info().by === 'gpu' ? ', видеокарта' : ', процессор') }; }
  if (what === 'ask') { const t = Date.now(), tps = await speech.pace(); return { ms: Date.now() - t, tps }; } throw new Error('?');
};
cmd.voice = async (w, what, a) => {
  if (what === 'info') { const i = llm.info(); return { asr: VO.asr || (packs.dir('golos-noutbuk') ? 'big' : 'small'), llm: i.has ? { by: i.by, card: i.card, tps: Math.round(i.tps), model: i.model || '', big: !!ggufOf('beseda'), pick: canPick(), fast: !!conf().fast, why: i.off || i.why, state: i.state, load: i.load } : null, link: link.info(), ear: earInfo() }; }
  if (what === 'bg') { const x = a || {}; if (!!earConf().on !== !!x.on || earConf().wake !== x.wake) setConf('ear', Object.assign({}, earConf(), { on: !!x.on, wake: String(x.wake || '').slice(0, 20) })); if (!x.on && back.on()) [...away].forEach((p) => openPage(p)); if (!x.on && w && !w.isVisible()) w.show(); /* значка больше нет — спрятанные окна вернуть */ back.set({ on: !!x.on, live: !!x.live, wake: String(x.wake || '').slice(0, 20) }); return earInfo(); }
  if (what === 'model') return chatModel(a); if (what === 'fix') { const n = String((a && a.name) || '').slice(0, 80), l = (earConf().ignore || []).filter((q) => q !== n); if (n && a.what === 'ignore') l.push(n); setConf('ear', Object.assign({}, earConf(), { ignore: l })); await using.look(); return earInfo(); }
  if (what === 'warm') { vInit().catch(() => {}); if (llm.has()) llm.ready(a === 'chat' ? 'chat' : 'light').catch(() => {}); return null; } if (what === 'chat') return chat(a); if (what === 'mem') return memOp(a); if (what === 'shared') return a === 'rev' ? shared.rev() : shared.sync(a); if (what === 'web') return web.run(a, 'pc');
  VO.w = w; vIdle(); if (what === 'init') return vInit();
  if (what === 'begin') { vInit().catch(() => {}); VO.always = !!a; using.watch(!!a); vPost({ cmd: 'begin', always: !!a }); return null; } // сказанное, пока модель загружается, ждёт в очереди процесса
  if (what === 'end' || what === 'stop') { VO.always = false; using.watch(false); vPost({ cmd: what }); return null; }
  if (what === 'think') return smart(a || {}); if (what === 'file' && process.env.SVET_TEST) { await vInit(); return vAsk({ cmd: 'file', x: a }); } throw new Error('?');
};
ipcMain.on('svet:voiceAudio', (e, x) => { if (mine(e) && x instanceof Float32Array && x.length <= 16000) vPost({ cmd: 'audio', x }); });
app.whenReady().then(() => { link.start(); setTimeout(() => { ahead0 = null; aheadBase(); }, 60000); }); if (process.env.SVET_TEST && process.env.SVET_PHONE) setInterval(() => { const [ip, port] = process.env.SVET_PHONE.split(':'); jobs.meet({ ip, port: +port }); game.meet({ ip, port: +port }); link.talk({ ip, port: +port, name: 'проверка' }); }, 1000);
app.on('will-quit', () => { if (AI.p) AI.p.kill(); if (VO.p) VO.p.kill(); speech.dispose(); llm.dispose(); link.stop(); game.stop(); jobs.stop(); using.watch(false); back.dispose(); });
// ---------- живой поток на ленту (stream.js): UDP только контроллеру в своей сети ----------
let sock = null;
const LAN = /^(127\.0\.0\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|4\.3\.2\.1)$/;
ipcMain.on('svet:udp', (e, ip, port, bytes) => {
  if (!mine(e) || !LAN.test(String(ip)) || !Number.isInteger(port) || port < 1024 || port > 65535 || !(bytes instanceof Uint8Array) || bytes.length > 1472) return;
  if (!sock) { sock = require('dgram').createSocket('udp4'); sock.on('error', () => { try { sock.close(); } catch (err) { /* уже закрыт */ } sock = null; }); sock.unref(); }
  sock.send(bytes, port, ip, () => {});
});
// сообщение остальным окнам: «аварийная кнопка», «начинаю показ»
ipcMain.on('svet:bus', (e, msg) => { if (mine(e)) gameHears(e, msg); if (mine(e)) Object.values(wins).forEach((w) => { if (w && w.webContents !== e.sender) w.webContents.send('svet:bus', msg); }); });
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

app.on('window-all-closed', () => { jobs.bye().then(() => app.quit(), () => app.quit()); }); // телефон сразу узнаёт, что ждать нечего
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
