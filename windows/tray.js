/*
 * tray.js — значок у часов, пока включено слушание в фоне: видно, слушает ли программа, и отсюда её можно выключить.
 * create({icon, show(), open(страница), listen(да/нет), quit(), told(), tell()}) → {on(), set({on, live, hold, wake}), first(), menu(), dispose()}
 *   live — слушает постоянно; hold — имя программы, у которой сейчас микрофон; first() — в первый раз сказать, куда делось окно.
 * items(состояние) — строки меню без Electron: их проверяет tests/app.js.
 */
'use strict';
const state = (s) => (!s.live ? 'Не слушаю' : s.hold ? 'Пока не слушаю: микрофон у «' + s.hold + '»' : 'Слушаю' + (s.wake ? ': «' + s.wake + ', …»' : ''));
const items = (s) => [{ label: state(s), enabled: false }, { id: 'listen', label: s.live ? 'Не слушать' : 'Слушать' }, { type: 'separator' }, { id: 'light', label: 'Открыть пульт' }, { id: 'music', label: 'Открыть «Музыку»' }, { type: 'separator' }, { id: 'quit', label: 'Выход' }];

function create(o) {
  const s = { on: false, live: false, hold: '', wake: '' }; let tray = null, pics = null, menu = null;
  // не слушает — тот же значок серым
  function icons() {
    const { nativeImage } = require('electron'), a = nativeImage.createFromPath(o.icon).resize({ width: 32, height: 32, quality: 'best' }), z = a.getSize(), b = Buffer.from(a.toBitmap());
    for (let i = 0; i < b.length; i += 4) { const y = Math.round(0.11 * b[i] + 0.59 * b[i + 1] + 0.3 * b[i + 2]); b[i] = b[i + 1] = b[i + 2] = y; }
    return { on: a, off: nativeImage.createFromBitmap(b, z) };
  }
  function draw() {
    if (!s.on) { if (tray) tray.destroy(); tray = null; return; }
    const { Tray, Menu } = require('electron'); if (!pics) pics = icons(); const pic = s.live && !s.hold ? pics.on : pics.off; if (!tray) { tray = new Tray(pic); tray.on('click', o.show); } else tray.setImage(pic);
    tray.setToolTip('Свет — ' + state(s).replace(/^./, (c) => c.toLowerCase()));
    const act = { listen: () => o.listen(!s.live), light: () => o.open('light'), music: () => o.open('music'), quit: o.quit };
    menu = Menu.buildFromTemplate(items(s).map((x) => (x.id ? Object.assign({ click: act[x.id] }, x) : x))); tray.setContextMenu(menu);
  }
  return {
    on: () => s.on, menu: () => menu, state: () => Object.assign({}, s),
    set(x) { const was = JSON.stringify(s); Object.keys(x).forEach((k) => { if (k in s) s[k] = x[k]; }); if (JSON.stringify(s) !== was) draw(); },
    first() { if (!tray || o.told()) return; o.tell(); if (process.platform === 'win32') tray.displayBalloon({ iconType: 'info', title: '«Свет» остался у часов', content: s.live ? 'Музыка, свет и слушание продолжаются. Нажмите на значок, чтобы вернуть окно; правой кнопкой — «Не слушать» и «Выход».' : 'Нажмите на значок, чтобы вернуть окно; правой кнопкой — «Слушать» и «Выход».' }); },
    dispose() { s.on = false; draw(); },
  };
}
module.exports = { create, items, state };
