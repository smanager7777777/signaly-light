// Экран «Музыка» в Chrome на заглушке: разбор файла, набор, свет на ленту, правка правил и событий, сценарий, пакет.
// node tests/music-smoke.mjs [Chrome] [папка]; SHOT=/путь — снимки
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const T = require('./tracks.js');
const dir = process.argv[3] ? path.resolve(process.argv[3]) : path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'dist');
const browser = await pw.chromium.launch({ executablePath: process.argv[2] || '/usr/bin/google-chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const fail = (m) => { console.error('music-smoke: FAIL —', m); process.exitCode = 1; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-music-'));
const c = T.compose('house'), a = T.render(Object.assign({}, c, { len: 62000, notes: c.notes.filter((n) => n.t < 61000) }), 44100), f1 = path.join(tmp, 'Пробный дом.wav'), f2 = path.join(tmp, 'Второй.wav');
fs.writeFileSync(f1, T.wav(a)); { const b = T.render(Object.assign({}, T.compose('ballad'), { len: 34000, notes: T.compose('ballad').notes.filter((n) => n.t < 33000) }), 44100); fs.writeFileSync(f2, T.wav(b)); }
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true }), page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
const S = (fn, arg) => page.evaluate(fn, arg), W = (fn, arg, t) => page.waitForFunction(fn, arg, { timeout: t || 6000 });
// раздел и вкладка — кнопками, как рукой; «до любого режима — не больше двух нажатий»
const go = async (p, sec, tab) => { await p.click('#nav [data-sec="' + sec + '"]'); if (tab) await p.click('#tabs [data-tab="' + tab + '"]'); };
// ничего не обрезано: видимые кнопки и поля — в пределах экрана, подписи целиком, аварийные кнопки на виду
const fits = (p) => p.evaluate(() => { const bad = [], W2 = innerWidth, vis = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden'; }; if (document.documentElement.scrollWidth > W2 + 1) bad.push('страница шире экрана: ' + document.documentElement.scrollWidth); document.querySelectorAll('button, select, input:not([type=file]), label, .box').forEach((n) => { if (!vis(n)) return; const r = n.getBoundingClientRect(), nm = (n.id || n.textContent || n.type || '').trim().slice(0, 30); if (r.left < -1 || r.right > W2 + 1) bad.push(nm + ': ' + Math.round(r.left) + '…' + Math.round(r.right)); if (n.tagName === 'BUTTON' && n.scrollWidth > n.clientWidth + 1) bad.push('обрезана подпись: ' + nm); const s = n.closest('#side, #mid, .card'); if (s) { const q = s.getBoundingClientRect(); if (q.width && r.right > q.right + 1) bad.push('за краем колонки: ' + nm); } }); ['emOn', 'emOff'].forEach((id) => { const r = document.getElementById(id).getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight || !r.width) bad.push(id + ' не видно'); }); return bad; });
const step = async (name, fn) => { try { await fn(); } catch (e) { fail(name + ': ' + String(e.message || e).split('\n')[0]); } };
await page.goto('file://' + dir + '/music.htm?mock'); await W(() => window.__music);
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-empty.png' });
await step('разбор', async () => {
  await page.setInputFiles('#file', [f1, f2]); await W(() => window.__music.job, null, 10000); await W(() => /\d+ %/.test(document.querySelector('#list').textContent), null, 10000);
  await W(() => window.__music.cur && window.__music.cur.score, null, 60000); await W(() => !window.__music.job && !window.__music.jobs.length, null, 90000);
  await S(() => __music.open(__music.lib.tracks.find((t) => /дом/.test(t.name)).key, false)); await W(() => /дом/.test(__music.cur.t.name) && __music.cur.score);
  const r = await S(() => { const s = __music.cur.score; return { bpm: s.bpm, kinds: s.parts.map((p) => p.kind), kick: s.tracks.kick.length, name: __music.cur.t.name, n: __music.lib.tracks.map((t) => [t.name, !!t.sum]) }; });
  if (Math.abs(r.bpm - 126) > 1.5 || !r.kinds.includes('drop') || r.kick < 30 || !r.n.every((x) => x[1])) fail('разбор: ' + JSON.stringify(r));
});
await step('открыть первый', async () => { await S(() => __music.open(__music.lib.tracks.find((t) => /дом/.test(t.name)).key, false)); await W(() => /дом/.test(__music.cur.t.name) && __music.cur.open && __music.heat[0] >= __music.heat[1], null, 20000); });
await step('свет на ленту', async () => {
  await page.click('#lightOn'); await W(() => __music.show.stat()[0] && __music.show.stat()[0].via === 'udp' && __mockFetch.live('192.168.1.50').on, null, 8000);
  await S(() => { __music.aud().currentTime = 20; }); await page.click('#play'); await W(() => __music.aud().currentTime > 21.5, null, 8000);
  const l0 = await S(() => __mockFetch.live('192.168.1.50').frames); await page.waitForTimeout(1500); const l1 = await S(() => __mockFetch.live('192.168.1.50').frames); if (l1 - l0 < 45) fail('кадров за 1,5 с: ' + (l1 - l0));
  // вспышка бочки на ленте — тогда же, когда она слышна (часы звука − сеть)
  const sync = await S(() => new Promise((res) => { const seen = [], t0 = performance.now(), ks = __music.cur.open.tracks.kick.map((e) => e[0]); let prev = 0; const id = setInterval(() => { const px = __mockFetch.live('192.168.1.50').pixels, v = px.reduce((m, h) => m + parseInt(h.slice(0, 2), 16) + parseInt(h.slice(2, 4), 16) + parseInt(h.slice(4), 16), 0), t = __music.clock().heard(); if (v > prev * 1.35 && v - prev > 900) { let d = 1e9; ks.forEach((k) => { if (Math.abs(t - k) < Math.abs(d)) d = t - k; }); seen.push(Math.round(d)); } prev = v; if (performance.now() - t0 > 4000) { clearInterval(id); res(seen); } }, 5); }));
  const m = sync.slice().sort((x, y) => x - y)[sync.length >> 1]; if (sync.length < 4 || Math.abs(m) > 60) fail('вспышка и бочка: ' + sync.join(','));
  const same = await S(() => { const v = __music.show.view(30000).rgb.slice(0, 30); return Array.from(v).every((x) => x >= 0 && x <= 1); }); if (!same) fail('кадр экрана');
});
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-simple.png' });
await step('бегущих полос больше нет, прежние настройки открываются', async () => {
  await S(() => { localStorage.setItem('signaly-light.music.run', '{"per":"phrase","min":8000}'); const k = 'signaly-light.music.sett', s = JSON.parse(localStorage.getItem(k) || '{}'); s[__music.cur.key] = { run: { per: 'bar2', min: 3000 }, preset: 'club', updated: 1 }; localStorage.setItem(k, JSON.stringify(s)); });
  await S(() => __music.open(__music.cur.key, false, true)); await W(() => __music.cur.preset.id === 'club'); await go(page, 'light', 'tune'); if (await page.locator('#runBox, [data-run]').count() || /Бегущие полосы/.test(await page.textContent('body'))) fail('настройка полос осталась');
  const n = await S(() => { const L = Fx.createScene({ score: __music.cur.open, preset: __music.cur.preset, n: 60 }).layers.find((q) => q.r.id === 'lead'); return [L.voices.length, __music.cur.open.tracks.lead.length, 'run' in __music.cur.preset]; }); if (n[0] < n[1] * 0.3 || n[2]) fail('кометы — от каждой ноты: ' + n);
  await S(() => { __music.lib.setSett(__music.cur.key, null); }); await go(page, 'play'); await page.click('[data-set="auto"]');
});
await step('аварийная кнопка', async () => { await page.click('#emOn'); await page.waitForTimeout(300); const r = await S(() => [__music.show.wanted, __mockFetch.view('192.168.1.50')[3]]); if (r[0] || r[1] !== 'FFDBBA') fail('аварийный свет: ' + r); });
await step('другое устройство главнее', async () => {
  await page.click('#lightOn'); await W(() => __mockFetch.live('192.168.1.50').on && __music.show.stat()[0].fps > 0, null, 8000); await page.waitForTimeout(1700);
  await S(() => __mockFetch('http://192.168.1.50/json/state', { method: 'POST', body: JSON.stringify({ on: false, lor: 1 }) })); await W(() => !__music.show.wanted, null, 9000);
});
await step('набор и ползунки', async () => {
  await page.click('#play'); const r0 = await S(() => __music.cur.preset.id); await go(page, 'play'); await page.click('[data-set="club"]'); await W(() => __music.cur.preset.rules.some((r) => r.id === 'strobe') && __music.cur.preset.name === 'Клубный');
  await go(page, 'light', 'tune'); await page.evaluate(() => { const i = document.getElementById('s_calm'); i.value = 10; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); }); await W(() => __music.cur.preset.simple.calm === 90);
  await go(page, 'light', 'colors'); await page.click('[data-pal="ice"]'); await W(() => __music.cur.preset.palette === 'ice'); if (r0 !== 'auto') fail('сначала — режиссёр, а не ' + r0);
  await page.check('#onlyThis'); await page.click('[data-pal="blood"]'); await W(() => __music.cur.preset.palette === 'blood'); const other = await S(async () => { await __music.open(__music.lib.tracks[1].key === __music.cur.key ? __music.lib.tracks[0].key : __music.lib.tracks[1].key); return __music.cur.preset.palette; }); if (other !== 'ice') fail('исключение трека задело другой: ' + other);
  await S(() => __music.open(__music.lib.tracks.find((t) => /дом/.test(t.name)).key)); await page.uncheck('#onlyThis');
});
await step('режиссёр, другой вариант', async () => { await go(page, 'play'); await page.click('[data-set="auto"]'); await W(() => __music.cur.preset.id === 'auto'); const x = await S(() => JSON.stringify(__music.cur.preset.rules)); await page.click('#again'); await W((q) => JSON.stringify(__music.cur.preset.rules) !== q, x); });
await step('правила', async () => {
  await go(page, 'light', 'rules'); const n = await page.locator('.rule').count(); if (n < 8) fail('правил ' + n);
  await page.locator('.rule .nm').nth(1).click(); await page.waitForSelector('.rb'); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-full.png' });
  await page.selectOption('.rb select[data-f="src.tr"]', 'snare'); await W(() => __music.cur.preset.rules[1].src.tr === 'snare');
  await page.locator('.rb input[data-f="bri"]').evaluate((i) => { i.value = 7; i.dispatchEvent(new Event('input')); }); await W(() => __music.cur.preset.rules[1].bri === 7);
  await page.click('#ruleAdd'); await W((k) => __music.cur.preset.rules.length === k + 1, n); await page.locator('.rule .sm', { hasText: 'S' }).first().click(); await W(() => document.querySelector('.rule .sm.on')); await page.locator('.rule .sm.on').first().click();
  await page.click('#setCopy'); await W(() => __music.lib.presets().some((p) => !p.ready)); const own = await S(() => __music.cur.preset.name); if (!/мой/.test(own)) fail('своя копия: ' + own);
});
await step('события', async () => {
  await go(page, 'light', 'events'); await page.waitForTimeout(200); await S(() => { __music.view.a = 19000; __music.view.b = 23000; window.dispatchEvent(new Event('resize')); }); await page.waitForTimeout(400);
  const p = await S(() => { const k = __music.cur.open.tracks.kick.find((e) => e[0] > 20000), r = document.getElementById('tl').getBoundingClientRect(); return { x: r.left + (k[0] - 19000) / 4000 * r.width + 1, y: r.top + 24 + 96 + 18, t: k[0], n: __music.cur.open.tracks.kick.length, w: r.width }; });
  await page.mouse.click(p.x, p.y); await W((t) => __music.sel && __music.sel.t === t, p.t); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-events.png' });
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 20, p.y, { steps: 4 }); await page.mouse.move(p.x + p.w / 40, p.y, { steps: 4 }); await page.mouse.up(); await W((t) => __music.sel && Math.abs(__music.sel.t - t - 100) < 15, p.t);
  await page.click('text=Удалить событие'); await W((n) => __music.cur.open.tracks.kick.length === n - 1, p.n); await page.click('#undo'); await W((n) => __music.cur.open.tracks.kick.length === n, p.n);
  await page.mouse.dblclick(p.x + p.w / 16, p.y); await W((n) => __music.cur.open.tracks.kick.length === n + 1, p.n); const ed = await S(async () => (await __music.lib.score(__music.cur.key)).edits.length); if (ed < 2) fail('правки не сохранены: ' + ed);
});
await step('в сценарий', async () => { await go(page, 'tracks'); await page.click('#toScn'); await W(() => __music.scnLib.list().some((s) => /^Музыка: /.test(s.name)), null, 20000); const r = await S(() => { const s = __music.scnLib.list().find((x) => /^Музыка: /.test(x.name)); return [s.zones.length, Object.values(s.tracks).reduce((m, k) => m + k.length, 0), s.audio.key === __music.cur.key, s.marks.length]; }); if (r[0] !== 8 || r[1] < 200 || r[1] > 5000 || !r[2] || !r[3]) fail('сценарий: ' + r); });
await step('пакет', async () => {
  const r = await S(async () => { const p = await __music.packs.music(null, 'Проба'), q = await Pack.parse(p.bytes), store = {}, L = MusicLib.createMusicLib({ store: { get: (k, d) => (k in store ? store[k] : d), set: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } }, media: Media.createStore({ memory: true }), scores: Media.createStore({ memory: true }) }); const t = await L.take(q.music); return { t, tracks: p.tracks, warn: q.warnings, edits: (await L.score(__music.cur.key)).edits.length, own: L.presets().filter((x) => !x.ready).length, audio: !!(await L.audio(__music.cur.key)), again: await L.take(q.music) }; });
  if (r.t.tracks !== 2 || r.t.scores !== 2 || r.edits < 2 || !r.own || !r.audio || r.warn.length || r.again.tracks || r.again.scores) fail('пакет: ' + JSON.stringify(r));
});
await step('совпадение', async () => { await go(page, 'light', 'strips'); await page.click('#calOpen'); await W(() => __mockFetch.live('192.168.1.50').on && !__music.aud().paused, null, 8000); await page.click('#calP'); await page.click('#calP'); if (await S(() => __music.off()) !== 20) fail('сдвиг'); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-cal.png' }); await page.click('#calX'); await W(() => !__music.show.wanted && __music.cur.open); });
await step('плейлисты', async () => {
  await go(page, 'tracks'); const names = () => page.locator('#list .tr .n span:first-child').allTextContents(), all = await names(); if (all.length !== 2) fail('общий список: ' + all);
  await page.click('#plNew'); await page.fill('#plName', 'Вечер'); await page.press('#plName', 'Enter'); await W(() => __music.lib.lists[0].name === 'Вечер'); if ((await names()).length) fail('новый плейлист не пуст');
  await page.click('#plPick'); await page.locator('#dlg .pick input').nth(0).check(); await page.locator('#dlg .pick input').nth(1).check(); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-pick.png' }); await page.click('#dlgX'); if ((await names()).join() !== all.join()) fail('треки в плейлисте: ' + await names());
  // порядок — мышью за ручку
  const g = await page.locator('#list .tr .g').nth(1).boundingBox(), h = await page.locator('#list .tr').nth(0).boundingBox(); await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2); await page.mouse.down(); await page.mouse.move(g.x + 10, g.y - 5, { steps: 4 }); await page.mouse.move(g.x + 10, h.y + 6, { steps: 6 }); await page.mouse.up(); if ((await names()).join() !== all.slice().reverse().join()) fail('порядок мышью: ' + await names());
  await page.click('[data-list=""]'); if ((await names()).join() !== all.join()) fail('порядок плейлиста задел общий список'); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-tracks.png' });
  await page.locator('#list .tr .x').nth(0).click(); await page.click('#intoNew'); await W(() => __music.lib.lists.length === 2); if (!await page.locator('#dlg .pick input').nth(1).isChecked()) fail('в новый плейлист'); await page.keyboard.press('Escape'); if (await page.isVisible('#dlg')) fail('окошко не закрылось');
  // играть из плейлиста: по кругу
  await page.locator('[data-list]', { hasText: 'Вечер' }).click(); await page.click('#plPlay'); await W((n) => __music.cur.t.name.startsWith(n) && !__music.aud().paused, all[1]); await go(page, 'play'); if (!/Дальше: /.test(await page.textContent('#nextUp'))) fail('что дальше'); await page.click('#next'); await W((n) => __music.cur.t.name.startsWith(n), all[0]); await page.click('[data-order="loop"]'); await page.click('#next'); await W((n) => __music.cur.t.name.startsWith(n), all[1]); await page.click('[data-order="shuffle"]'); await page.click('#next'); await W((n) => __music.cur.t.name.startsWith(n), all[0]); await page.click('[data-order="seq"]'); await page.click('#play');
  // убрать из плейлиста — трек остаётся; удалить плейлист — треки остаются
  await go(page, 'tracks'); await page.locator('#list .tr .x').nth(1).click(); await W(() => __music.lib.keysOf(__music.lists.view).length === 1 && __music.lib.tracks.length === 2); await page.click('#plDel'); await page.click('#plDel'); await W(() => __music.lib.lists.length === 1 && __music.lib.tracks.length === 2 && !__music.lists.view); await S(() => { __music.lib.removeList(__music.lib.lists[0].id); __music.lists.sync(); __music.lists.render(); });
});
await step('плавный переход', async () => {
  await S(() => { const l = __music.lib.tracks; __music.open(l[0].key, true); }); await W(() => !__music.aud().paused && __music.aud().duration > 5); const k = await S(() => { const d = __music.aud().duration; __music.aud().currentTime = d - 5.6; return __music.cur.key; }); await W((q) => __music.cur.key !== q && !__music.xf, k, 15000); if (await S(() => __music.aud().paused)) fail('следующий трек не играет'); await page.click('#play');
});
await step('звук компьютера', async () => { // вместо системного звука — дорожка из этого же трека
  await S(async () => { const blob = await __music.lib.audio(__music.lib.tracks.find((t) => /дом/.test(t.name)).key), c = new AudioContext(), b = await c.decodeAudioData(await blob.arrayBuffer()), d = c.createMediaStreamDestination(), n = c.createBufferSource(); n.buffer = b; n.connect(d); n.start(0, 17); navigator.mediaDevices.getDisplayMedia = async () => { const v = document.createElement('canvas'); v.getContext('2d'); const m = new MediaStream([...d.stream.getAudioTracks(), ...v.captureStream(1).getVideoTracks()]); return m; }; });
  await go(page, 'play'); await page.click('[data-set="uni"]'); await page.click('#live'); await W(() => __music.live && __music.live.L.score.beats.length > 4, null, 10000); if (!await S(() => __music.show.wanted)) await page.click('#lightOn'); await W(() => __mockFetch.live('192.168.1.50').on, null, 8000);
  const n = await S(() => new Promise((res) => { let up = 0, prev = 0, k = 0; const id = setInterval(() => { const v = __mockFetch.live('192.168.1.50').pixels.reduce((m, h) => m + parseInt(h.slice(0, 2), 16) + parseInt(h.slice(2, 4), 16) + parseInt(h.slice(4), 16), 0); if (v > prev * 1.3 && v - prev > 500) up++; prev = v; if (++k > 200) { clearInterval(id); res(up); } }, 20); })); if (n < 4) fail('живой звук: вспышек за 4 с — ' + n);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-live.png' }); await page.click('#live'); await W(() => !__music.live); await page.click('#lightOn');
});
await step('музыка закончилась — плавно в свет без музыки', async () => { // В-54 Б: темнеет, загорается последним видом в цветах трека; пуск возвращает музыку
  await go(page, 'play'); await S(() => { const t = __music.lib.tracks.find((x) => /дом/.test(x.name)); return __music.open(t.key, false).then(() => { __music.lib.setSett(t.key, { palette: 'ocean' }); return __music.open(t.key, false); }); });
  const auto = await S(() => { const c = document.getElementById('auto') || [...document.querySelectorAll('input[type=checkbox]')].find((x) => /следующий сам/.test(x.parentNode.textContent)); const v = c.checked; if (v) c.click(); return [c.id, v]; });
  if (!await S(() => __music.show.wanted)) await page.click('#lightOn'); await page.click('#play'); await W(() => __music.aud().currentTime > 0.3); await S(() => { __music.aud().currentTime = __music.aud().duration - 0.8; });
  const sum = () => S(() => __mockFetch.live('192.168.1.50').pixels.reduce((m, h) => m + parseInt(h.slice(0, 2), 16) + parseInt(h.slice(2, 4), 16) + parseInt(h.slice(4), 16), 0)); await W(() => __music.aud().ended, null, 5000); let low = 1e9; for (let i = 0; i < 40 && !await S(() => __music.amb); i++) { low = Math.min(low, await sum()); await page.waitForTimeout(60); }
  await W(() => __music.amb, null, 4000); await page.waitForTimeout(3200); const hi = await sum(), q = await S(() => ({ col: __music.amb.preset.colors, want: Colors.READY.ocean.c, id: __music.amb.preset.id, last: __music.ambSet().id, pal: __music.ambSet().palette, on: __music.show.wanted })); if (!q.on || hi < 300 || JSON.stringify(q.col) !== JSON.stringify(q.want) || q.id !== q.last || q.pal === 'custom') fail('свет после музыки: ' + JSON.stringify([low, hi, q]));
  await page.click('#play'); await W(() => !__music.amb && !__music.aud().paused); await page.click('#play'); await S(() => { __music.aud().currentTime = __music.aud().duration - 0.5; }); await page.waitForTimeout(1600); if (await S(() => __music.amb)) fail('пауза — не конец'); await page.click('#lightOn');
  if (auto[1]) await S((id) => { const c = document.getElementById(id) || [...document.querySelectorAll('input[type=checkbox]')].find((x) => /следующий сам/.test(x.parentNode.textContent)); c.click(); }, auto[0]); await S(() => { __music.lib.setSett(__music.cur.key, null); });
});
await step('размеры ноутбука', async () => {
  await page.addStyleTag({ content: '* { font-family: "DejaVu Sans", system-ui !important; }' });
  for (const [w, h] of [[1920, 960], [1536, 730], [1366, 660], [1280, 600], [1000, 640], [760, 640]]) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(150);
    for (const [s2, tabs] of [['play', ['']], ['light', ['tune', 'colors', 'strips', 'rules', 'events']], ['tracks', ['']]]) for (const t of tabs) { await go(page, s2, t); if (t === 'rules' && !await page.locator('.rb').count()) await page.locator('.rule .nm').nth(1).click(); await page.waitForTimeout(60); const b = await fits(page); if (b.length) fail(w + '×' + h + ' ' + s2 + ' ' + t + ': ' + b.slice(0, 5).join('; ')); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-' + w + '-' + s2 + (t ? '-' + t : '') + '.png' }); } }
  await page.setViewportSize({ width: 1440, height: 900 });
});
await step('пульт', async () => {
  const p2 = await ctx.newPage(); p2.on('pageerror', (e) => errs.push('пульт: ' + e)); await p2.goto('file://' + dir + '/light.htm?mock'); await p2.waitForFunction(() => window.__pult); const q = await p2.evaluate(async () => { const p = await window.__pult.packs.all(), x = await Pack.parse(p.bytes); return [x.music.tracks.length, Object.keys(x.music.scores).length, x.music.media.length]; }); if (q.join() !== '2,2,0') fail('«Экспорт всего» и музыка: ' + q); await p2.close();
});
// телефон: простой режим
const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }), pp = await ph.newPage(); pp.on('pageerror', (e) => errs.push('телефон: ' + e)); await pp.goto('file://' + dir + '/music.htm?mock&noudp'); await pp.waitForFunction(() => window.__music);
await pp.setInputFiles('#file', [f2]); await pp.waitForFunction(() => window.__music.cur && window.__music.cur.open && !window.__music.job, null, { timeout: 60000 }).catch(() => fail('телефон: разбор'));
// шрифт пошире системного: на сборке и на части телефонов подписи длиннее
await pp.addStyleTag({ content: '* { font-family: "DejaVu Sans", system-ui !important; }' }); await go(pp, 'light'); if (await pp.locator('#tabs [data-tab="rules"]').isVisible() || await pp.locator('#tabs [data-tab="events"]').isVisible()) fail('на телефоне — без правил и событий'); await go(pp, 'play'); await pp.click('#lightOn'); await pp.waitForFunction(() => __music.show.stat()[0] && __music.show.stat()[0].via === 'ws', null, { timeout: 8000 }).catch(() => fail('запасной канал')); await pp.waitForTimeout(500);
for (const [w, h] of [[390, 844], [360, 640], [412, 915], [800, 360]]) { await pp.setViewportSize({ width: w, height: h }); await pp.waitForTimeout(150); for (const [s2, t] of [['play', ''], ['light', 'tune'], ['light', 'colors'], ['light', 'strips'], ['tracks', '']]) { await go(pp, s2, t); await pp.waitForTimeout(60); const b = await fits(pp); if (b.length) fail('телефон ' + w + '×' + h + ' ' + s2 + ' ' + t + ': ' + b.slice(0, 5).join('; ')); if (process.env.SHOT) await pp.screenshot({ path: process.env.SHOT + '-phone' + w + '-' + s2 + (t ? '-' + t : '') + '.png' }); } }
// свои режимы: долгое нажатие и правая кнопка → переименовать, удалить, «Вернуть»; горевший режим сменяется готовым, без музыки и под музыку
for (const [name, p, sizes] of [['компьютер', page, [[1366, 768]]], ['телефон', pp, [[360, 640], [412, 915]]]]) for (const [w, h] of sizes) {
  const T2 = name + ' ' + w, ok2 = (v, m) => { if (!v) fail(T2 + ': ' + m); }; await p.setViewportSize({ width: w, height: h }); await p.evaluate(() => { const m = window.__music; if (m.voice) m.voice.open(false); m.lib.presets().filter((x) => !x.ready).forEach((x) => m.lib.removePreset(x.id)); m.lib.common = 'auto'; m.stopAmb(true); }); await go(p, 'play'); await p.evaluate(() => window.__music.go('play')); await p.waitForTimeout(100);
  ok2(!await p.isVisible('#setsHint'), 'подсказка без своих режимов'); await p.evaluate(() => { const m = window.__music, a = (id, n, x) => m.lib.savePreset(Object.assign({}, Presets.get('club'), { id, name: n, note: 'мой режим' }, x)); a('my-m', 'Мой клуб'); a('my-a', 'Проба с очень длинным названием режима', { amb: true }); });
  const open2 = async (id) => { await p.evaluate(() => { document.getElementById('tip').style.display = 'none'; }); const b = p.locator('#sets [data-set="' + id + '"]'); await b.evaluate((n) => n.scrollIntoView({ block: 'center' })); await p.waitForTimeout(80); if (name === 'компьютер') await b.click({ button: 'right' }); else { const q = await b.boundingBox(); await p.mouse.move(q.x + q.width / 2, q.y + q.height / 2); await p.mouse.down(); await p.waitForTimeout(750); await p.mouse.up(); } await p.waitForTimeout(60); }, card = (id) => p.locator('#sets [data-set="' + id + '"]').count(), wide = () => p.evaluate(() => [document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('#dlg button, #dlg input, #tip, #tip button, #setsHint')].filter((n) => n.offsetParent && (n.getBoundingClientRect().right > innerWidth + 1 || n.getBoundingClientRect().left < -1)).map((n) => n.id)]);
  for (const [id, amb, def] of [['my-m', false, 'auto'], ['my-a', true, 'a-glow']]) {
    await p.evaluate(([i, a]) => { const m = window.__music; if (a) m.startAmb(i); else { m.stopAmb(true); m.lib.common = i; m.light(true); } m.go('play'); }, [id, amb]); await p.waitForTimeout(150); ok2(await p.isVisible('#setsHint'), 'нет подсказки про долгое нажатие');
    await open2('' + def); ok2(!await p.isVisible('#dlg'), 'готовый режим открыл меню'); if (await p.evaluate(([i, a]) => (a ? window.__music.ambSet().id : window.__music.lib.common) !== i, [id, amb])) await p.evaluate(([i, a]) => { const m = window.__music; if (a) m.startAmb(i); else { m.lib.common = i; m.light(true); } m.go('play'); }, [id, amb]);
    await open2(id); ok2(await p.isVisible('#mdDel') && await p.isVisible('#mdRename'), id + ': меню не открылось'); { const q = await wide(); ok2(q[0] <= 0 && q.length === 1, 'меню вылезло ' + q); } if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '-mode-' + w + '-' + id + '.png' });
    await p.fill('#mdName', 'Волны'); await p.click('#mdRename'); ok2(/уже есть/.test(await p.textContent('#mdWhy')), 'имя готового режима принято'); await p.fill('#mdName', 'Закат ' + id); await p.click('#mdRename'); await p.waitForTimeout(60); ok2(await p.evaluate((i) => window.__music.lib.preset(i).name, id) === 'Закат ' + id && !await p.isVisible('#dlg') && /Закат/.test(await p.textContent('#sets [data-set="' + id + '"]')), 'не переименовался');
    await open2(id); await p.click('#mdDel'); await p.waitForFunction(() => { const t = document.getElementById('tip'); return t.style.display === 'flex' && /удалён/.test(t.textContent) && document.getElementById('tipAct'); }, null, { timeout: 4000 }).catch(() => fail(T2 + ': нет «Вернуть»')); { const q = await wide(); ok2(q[0] <= 0 && q.length === 1, '«Вернуть» вылезло ' + q); } if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '-modeback-' + w + '-' + id + '.png' });
    const s1 = await p.evaluate(() => { const m = window.__music; return { amb: m.amb ? m.ambSet().id : '', com: m.lib.common, light: m.show.wanted }; }); ok2(await card(id) === 0 && (amb ? s1.amb : s1.com) === def && s1.light, 'после удаления ' + JSON.stringify(s1)); await p.click('#tipAct'); await p.waitForFunction((i) => !!document.querySelector('#sets [data-set="' + i + '"].on'), id, { timeout: 4000 }).catch(async () => fail(T2 + ': «Вернуть» не вернуло ' + id)); await p.waitForTimeout(1500);
  }
  // палец поехал — прокрутка, а не меню
  { const q = await p.locator('#sets [data-set="my-a"]').boundingBox(); await p.mouse.move(q.x + 20, q.y + 10); await p.mouse.down(); await p.mouse.move(q.x + 20, q.y - 30, { steps: 4 }); await p.waitForTimeout(700); await p.mouse.up(); ok2(!await p.isVisible('#dlg'), 'прокрутка открыла меню'); }
}
if (errs.length) fail('ошибки страницы: ' + [...new Set(errs)].slice(0, 5).join(' | '));
await browser.close(); fs.rmSync(tmp, { recursive: true, force: true });
if (!process.exitCode) console.log('music-smoke: OK');
