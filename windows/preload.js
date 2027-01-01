// Мост страниц к программе: window.SvetNative (host.js). Страницы не видят Node — только эти команды.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch, ...a) => ipcRenderer.invoke('svet', ch, ...a).then((r) => { if (r && r.error) throw new Error(r.error + (r.cancelled ? ' [отменено]' : '')); return r ? r.value : undefined; });
const on = (ch) => (fn) => { ipcRenderer.on('svet:' + ch, (e, x) => fn(x)); };
contextBridge.exposeInMainWorld('SvetNative', {
  kind: 'windows',
  info: () => call('info'),
  mdns: (service, ms) => call('mdns', service, ms),
  subnets: () => call('subnets'),
  look: (url, ms) => call('look', url, ms),
  // библиотека сценариев — файлом программы (не в памяти браузера): без предела 5 МБ и с ежедневными копиями
  libGet: () => ipcRenderer.sendSync('svet:libGet'),
  libSet: (text) => ipcRenderer.sendSync('svet:libSet', text),
  onLib: on('lib'),
  onSeen: on('seen'), // окно на экране или спрятано: спрятанному рисовать незачем (host.js)
  onPower: on('power'), // от батареи или от сети (power.js)
  awake: (v, playing, keep) => call('awake', !!v, !!playing, !!keep),
  savePack: (name, bytes) => call('savePack', name, bytes),
  packReady: () => call('packReady'),
  onPack: on('pack'),
  sendFind: () => call('sendFind'),
  sendTo: (to, bytes, name) => call('sendTo', to, bytes, name),
  onSendProgress: on('sendProgress'),
  autostart: (v) => call('autostart', v),
  open: (page) => call('open', page),
  ai: (cmd, a) => call('ai', cmd, a),
  onAi: on('ai'),
  onGpu: on('gpu'), // проверка видеокарты закончена (gpu.js)
  phone: () => call('phone'), // треки с телефона (jobs.js)
  onPhone: on('phone'),
  onScore: on('score'), // разобран ли трек здесь — знает страница
  scoreIs: (id, text) => ipcRenderer.send('svet:scoreIs', id, text),
  models: (cmd, a) => call('models', cmd, a),
  onModels: on('models'),
  // беседа и память помощника — тоже через voice: 'chat', 'mem'
  voice: (cmd, a) => call('voice', cmd, a),
  voiceAudio: (x) => ipcRenderer.send('svet:voiceAudio', x),
  onVoice: on('voice'),
  say: (cmd, a) => call('say', cmd, a), // голос помощника (say.js)
  onSay: on('say'),
  udp: (ip, port, bytes) => ipcRenderer.send('svet:udp', ip, port, bytes),
  spend: (cmd, a) => call('spend', cmd, a), // сколько тратит программа (spend.js)
  game: (cmd, a) => call('game', cmd, a), // игровой режим (game-host.js)
  onGame: on('game'),
  bus: (msg) => ipcRenderer.send('svet:bus', msg),
  onBus: on('bus'),
});
