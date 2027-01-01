// Звук → свет в Chrome на заглушке (light.htm?mock): синтетический трек 120 уд/мин (WAV) → анализ Web Audio →
// живые команды по WebSocket заглушки. Плюс «Аудио → сценарий» в редакторе. node tests/sound-smoke.mjs [Chrome] [папка]
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const exe = process.argv[2] || '/usr/bin/google-chrome';
const browser = await pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
let failed = 0;
const fail = (m) => { console.error('sound: FAIL —', m); failed++; process.exitCode = 1; };

// WAV: бочка на долях (первая доля такта громче), хэт между ними, 44,1 кГц моно 16 бит
function wav(sec, bpm) {
  const sr = 44100, n = sr * sec, P = 60 / bpm, data = Buffer.alloc(44 + n * 2);
  let seed = 3; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) * 2 - 1; };
  for (let i = 0; i < n; i++) {
    const t = i / sr, ph = t % P, k = Math.floor(t / P) % 4, ph2 = (t + P / 2) % P;
    let v = ph < 0.15 ? (k === 0 ? 0.9 : 0.6) * Math.sin(2 * Math.PI * 55 * ph) * Math.exp(-ph * 25) : 0;
    if (ph2 < 0.05) v += 0.15 * rnd() * Math.exp(-ph2 * 80);
    data.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2);
  }
  data.write('RIFF', 0); data.writeUInt32LE(36 + n * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(sr, 24); data.writeUInt32LE(sr * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(n * 2, 40);
  return data;
}
const tmp = path.join(os.tmpdir(), 'ритм-120.wav');
fs.writeFileSync(tmp, wav(12, 120));

// ---- пульт ----
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
const W = (fn, arg, t) => page.waitForFunction(fn, arg, { timeout: t || 5000 });
await page.goto('file://' + dir + '/light.htm?mock');
await W(() => document.getElementById('dot').classList.contains('ok'));
await page.locator('#sndAdd').scrollIntoViewIfNeeded();
await page.setInputFiles('#sndFile', tmp);
await W(() => window.__pult.engine && window.__pult.engine.mode === 'file' && window.__pult.engine.media && !window.__pult.engine.media.paused, null, 8000)
  .catch(() => fail('трек не заиграл'));
await page.selectOption('#sndMode', 'flash');
await page.selectOption('#sndWhere', '2');
await page.click('#sndOn');
await W(() => window.__pult.sndOn && window.__pult.player.scenario && window.__pult.player.scenario.zones.length === 2);
const t0 = Date.now();
// темп — медиана за последние 3 с: одно мгновенное значение на загруженной машине сборки прыгает на 2–3 удара
// темп на загруженном сервере подходит к верному медленнее (117,2 → 117,7 за три секунды) — ждать, пока дойдёт, но не дольше пятнадцати секунд; середина последних пятнадцати замеров
await page.waitForTimeout(3000); let bpms = [], bpm = 0; for (let i = 0; i < 75; i++) { await page.waitForTimeout(200); bpms = bpms.concat(await page.evaluate(() => window.__pult.engine.detector.bpm)).slice(-15); bpm = bpms.slice().sort((a, b) => a - b)[bpms.length >> 1]; if (bpms.length === 15 && Math.abs(bpm - 120) <= 2) break; }
const r = await page.evaluate(() => {
  const L = window.__mockFetch.log.filter((x) => x.method === 'WS' && x.at > Date.now() - 5000);
  const bri = L.map((x) => (x.body.seg && x.body.seg[0] && x.body.seg[0].bri) || 0);
  return { n: L.length, max: Math.max(0, ...bri), min: Math.min(255, ...bri), segs: L.length ? L[L.length - 1].body.seg.length : 0, bpm: window.__pult.engine.detector.bpm, stat: document.getElementById('sndStat').textContent };
});
if (r.n < 40) fail('мало живых команд по WebSocket за 5 с: ' + r.n);
if (r.n > 5 * 34) fail('слишком часто: ' + r.n + ' за 5 с');
if (!(r.max >= 240 && r.min <= 40)) fail('вспышки: яркость ' + r.min + '…' + r.max);
if (r.segs !== 2) fail('пачка не по 2 зонам: ' + r.segs);
if (Math.abs(bpm - 120) > 2) fail('темп в браузере: ' + bpms.map((x) => x.toFixed(1)).join(' '));
if (!/WebSocket/.test(r.stat)) fail('нет строки о канале: ' + r.stat);
// выключить: живые команды прекращаются
await page.click('#sndOn');
await page.waitForTimeout(300);
const n1 = await page.evaluate(() => window.__mockFetch.log.filter((x) => x.method === 'WS').length);
await page.waitForTimeout(500);
const n2 = await page.evaluate(() => window.__mockFetch.log.filter((x) => x.method === 'WS').length);
if (n2 !== n1) fail('после выключения команды идут: ' + (n2 - n1));
// захват: в безголовом Chrome без выбора окна — понятная ошибка, страница не падает
await page.evaluate(() => { navigator.mediaDevices.getDisplayMedia = async () => { const e = new Error('Permission denied'); e.name = 'NotAllowedError'; throw e; }; });
await page.click('#sndCap');
await W(() => /отменён/.test(document.getElementById('sndStat').textContent)).catch(() => fail('захват: нет сообщения'));
await page.screenshot({ path: '/tmp/sound-smoke.png' });
if (errs.length) fail('ошибки пульта: ' + errs.join(' | '));
console.log('sound: пульт за ' + Math.round((Date.now() - t0) / 1000) + ' с, команд ' + r.n + ', темп ' + r.bpm.toFixed(1));

// ---- редактор: «Аудио → сценарий» ----
const ed = await browser.newPage({ viewport: { width: 1400, height: 860 } });
const errs2 = []; ed.on('pageerror', (e) => errs2.push(String(e)));
await ed.goto('file://' + dir + '/editor.htm?mock');
await ed.waitForFunction(() => window.__ed && window.__ed.cur && window.__ed.fleet.selOnline().length === 1, null, { timeout: 8000 });
if (await ed.$('#audFile')) {
  await ed.setInputFiles('#audFile', tmp);
  await ed.waitForFunction(() => window.__ed.audio && window.__ed.audio.an && window.__ed.audio.an.bpm > 0, null, { timeout: 15000 }).catch(() => fail('редактор: звук не разобран'));
  const bpm = await ed.evaluate(() => window.__ed.audio.an.bpm);
  if (Math.abs(bpm - 120) > 1.5) fail('редактор: темп ' + bpm);
  await ed.click('#tabs button[data-tab=snd]');
  await ed.selectOption('#a2sMode', 'flash');
  await ed.click('#a2sGo');
  await ed.waitForFunction(() => window.__ed.cur.audio && window.__ed.cur.audio.bpm > 0 && Object.values(window.__ed.cur.tracks)[0].length > 30, null, { timeout: 5000 }).catch(() => fail('редактор: сценарий из звука не создан'));
  const len = await ed.evaluate(() => window.__ed.cur.len);
  if (len !== 12000) fail('редактор: длина ' + len);
  // синхронный пуск звука и света
  await ed.click('#play');
  await ed.waitForTimeout(1500);
  const sync = await ed.evaluate(() => [window.__ed.player.time(), window.__ed.audio.el.currentTime * 1000, window.__ed.player.state]);
  if (sync[2] !== 'play' || Math.abs(sync[0] - sync[1]) > 120) fail('редактор: свет и звук разошлись: ' + sync.map(Math.round));
  await ed.click('#play');
  // MIDI
  const Midi = require(path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'midi.js'));
  const mid = path.join(os.tmpdir(), 'ноты.mid');
  fs.writeFileSync(mid, Midi.build([{ t: 0, dur: 200, note: 40, vel: 120 }, { t: 1000, dur: 200, note: 80, vel: 90 }], { bpm: 100 }));
  await ed.setInputFiles('#midFile', mid);
  await ed.waitForFunction(() => window.__ed.midi && window.__ed.midi.notes.length === 2, null, { timeout: 5000 }).catch(() => fail('редактор: MIDI не прочитан'));
  await ed.click('#m2sGo');
  await ed.waitForFunction(() => Object.values(window.__ed.cur.tracks).some((a) => a.some((k) => k.t === 1000)), null, { timeout: 5000 }).catch(() => fail('редактор: MIDI → сценарий'));
  await ed.screenshot({ path: '/tmp/sound-editor.png' });
} else fail('редактор: нет загрузки звука');
if (errs2.length) fail('ошибки редактора: ' + errs2.join(' | '));
await browser.close();
if (!failed) console.log('sound: OK');
