// «Проверить видеокарту» в самой программе: node tests/gpu-app.mjs <Svet.exe | electron> [папка windows]; SVET_PACK — файл «Модели музыки», SVET_GPU_TEST — имя карты (на сервере видеокарты нет: WebGPU считает на программной).
// Проверка, отчёт, гибель процесса расчёта посреди проверки, память после перезапуска. Моделей в папке может не быть — для этой проверки хватает пустых файлов.
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { execFileSync } from 'child_process';
const require = createRequire(import.meta.url); let pw; try { pw = require('playwright'); } catch { pw = require('/opt/npm-tools/node_modules/playwright'); }
const exe = path.resolve(process.argv[2]), dir = process.argv[3] ? [path.resolve(process.argv[3])] : [], tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-gpu-')), fail = (m) => { console.error('gpu-app: FAIL —', m); process.exitCode = 1; };
if (dir.length) { const m = path.join(dir[0], 'models'); fs.mkdirSync(m, { recursive: true }); for (const f of ['spleeter4.onnx', 'basicpitch.onnx']) if (!fs.existsSync(path.join(m, f))) fs.writeFileSync(path.join(m, f), ''); }
const env = Object.assign({ SVET_TEST: '1', SVET_GPU_TEST: 'Программная карта' }, process.env); delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE;
const open = async () => { const app = await pw._electron.launch({ executablePath: exe, args: [...dir, '--user-data-dir=' + path.join(tmp, 'data'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env, timeout: 60000 }), page = await app.firstWindow(); await page.waitForFunction(() => window.__pult); const [mu] = await Promise.all([app.waitForEvent('window'), page.evaluate(() => Host.openPage('music'))]); await mu.waitForFunction(() => window.__music, null, { timeout: 20000 }); await mu.click('#nav [data-sec="tracks"]'); return { app, mu }; };
const by = (mu, re, ms) => mu.waitForFunction((r) => new RegExp(r).test((document.getElementById('aiBy') || {}).textContent || ''), re, { timeout: ms || 20000 }).catch(async () => fail('ждали «' + re + '», есть: ' + await mu.textContent('#aiBox')));
let { app, mu } = await open();
{ const r = await mu.evaluate((p) => Host.models.install([p]), path.resolve(process.env.SVET_PACK)); if (!r.done.length) fail('модели не подключились'); await mu.reload(); await mu.waitForFunction(() => window.__music); await mu.click('#nav [data-sec="tracks"]'); }
await by(mu, 'видеокарта ещё не проверена'); await mu.click('#gpuTest'); await mu.waitForSelector('#gpuGo');
if (process.env.KILL) { // процесс расчёта погиб, пока считала карта: способ отмечен, проверка идёт дальше сама
  await mu.waitForFunction(() => /WebGPU/.test((document.getElementById('gpuGo') || {}).textContent || ''), null, { timeout: 240000 }); await mu.waitForTimeout(1500); const pid = await app.evaluate(({ app: a }) => a.getAppMetrics().filter((m) => /разбор музыки/.test(m.name || m.serviceName || '')).map((m) => m.pid)[0]); process.kill(pid, 'SIGKILL'); console.log('gpu-app: процесс расчёта остановлен', pid);
}
await mu.waitForFunction(() => !document.getElementById('gpuGo') && document.getElementById('gpuTest'), null, { timeout: 1500000 }); const rep = await mu.evaluate(() => Host.ai.info().then((i) => JSON.stringify(i.card))); console.log('gpu-app: ' + await mu.textContent('#aiBy')); console.log(await mu.evaluate(() => document.querySelector('#gpuMore div') && document.querySelector('#gpuMore div').textContent)); console.log('gpu-app: ' + rep);
if (!JSON.parse(rep).res) fail('итога нет'); if (process.env.KILL && !/программа расчёта остановилась/.test(rep)) fail('гибель процесса не отмечена'); if (process.env.WANT && !JSON.parse(rep).res.plan) fail('видеокарта не выбрана');
const was = await mu.textContent('#aiBy'); await app.close(); ({ app, mu } = await open()); await by(mu, '^Считает: (видеокарта Про|процессор — видеокарта не)'); if (await mu.textContent('#aiBy') !== was) fail('после перезапуска: ' + await mu.textContent('#aiBy')); await app.close();
fs.rmSync(tmp, { recursive: true, force: true }); if (!process.exitCode) console.log('gpu-app: OK');
