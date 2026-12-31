/*
 * mic-use.js — взяла ли микрофон другая программа (звонок в Telegram, запись, браузер): тогда постоянное слушание его отпускает.
 * Windows сама ведёт этот список в реестре (его же показывает «Конфиденциальность → Микрофон»): у программы, которая сейчас пишет, LastUsedTimeStop = 0.
 * После сбоя ноль может остаться навсегда — такие записи отсеиваются: начало раньше включения компьютера или программы уже нет среди запущенных.
 * create({ignore() → [имена], changed(имя | ''), read, alive, own, now, up}) → {watch(да/нет), look(), busy()}
 */
'use strict';
const { execFile } = require('child_process'), path = require('path'), os = require('os');
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone';
const run = (f, a) => new Promise((res) => execFile(f, a, { windowsHide: true, timeout: 5000, maxBuffer: 4e6 }, (e, t) => res(e ? '' : String(t))));
const sys = (n) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', n);

// вывод reg query /s → [{exe — путь или '', name, start — мс с 1970}], только те, кто пишет сейчас
function parse(text) {
  const out = []; let cur = null; const end = () => { if (cur && cur.stop === 0n && cur.start) out.push({ exe: cur.exe, name: cur.name, start: Number(cur.start / 10000n) - 11644473600000 }); cur = null; };
  String(text).split(/\r?\n/).forEach((l) => {
    if (/^HKEY_/.test(l)) { end(); const id = l.trim().split('\\').pop(), un = /\\NonPackaged\\/.test(l), exe = un ? id.replace(/#/g, '\\') : ''; cur = { exe, name: un ? exe.split('\\').pop().replace(/\.exe$/i, '') : id.replace(/_[^_]*$/, '').split('.').pop() }; return; }
    const m = /^\s+LastUsedTime(Start|Stop)\s+REG_QWORD\s+0x([0-9a-f]+)/i.exec(l); if (m && cur) cur[m[1].toLowerCase()] = BigInt('0x' + m[2]);
  });
  end(); return out;
}

function create(o) {
  const read = o.read || (process.platform === 'win32' ? () => run(sys('reg.exe'), ['query', KEY, '/s']) : async () => ''), alive = o.alive || (async (exe) => (await run(sys('tasklist.exe'), ['/FI', 'IMAGENAME eq ' + path.win32.basename(exe), '/NH', '/FO', 'CSV'])).toLowerCase().includes('"' + path.win32.basename(exe).toLowerCase() + '"'));
  const own = String(o.own || process.execPath).toLowerCase(), now = o.now || Date.now, up = o.up || os.uptime; let t = null, on = false, name = '', busy = false;
  async function look() {
    if (busy) return name; busy = true; let who = '';
    try { const skip = o.ignore(), boot = now() - up() * 1000 - 60000; for (const p of parse(await read())) { if (p.exe.toLowerCase() === own || p.start < boot || skip.includes(p.name)) continue; if (p.exe && !await alive(p.exe)) continue; who = p.name; break; } } finally { busy = false; }
    if (!on) who = ''; if (who !== name) { name = who; o.changed(name); } return name;
  }
  return { look, busy: () => name, watch(v) { if (on === !!v) return; on = !!v; clearInterval(t); if (on) { look(); t = setInterval(look, 3000); if (t.unref) t.unref(); } else if (name) { name = ''; o.changed(''); } } };
}
module.exports = { create, parse };
