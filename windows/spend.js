/*
 * spend.js — сколько сейчас тратит программа (С-190): процессор и память каждого её процесса, языковая модель, видеокарта NVIDIA (ватты, видеопамять), батарея (ватты, если ноутбук не в сети). Меряет только по просьбе: сами замеры тоже тратят.
 * create({app, windows() → {pid: имя}, llama() → pid | 0, run(файл, аргументы) → текст}) → measure(мс, {tick}) → {sec, cores, cpu — % всего процессора, mem — МБ, rows: [{name, cpu, mem}], gpu: {name, w, use, mem, all} | null, bat: {on — от батареи, w} | null}
 * Время процессора берётся с начала работы каждого процесса — разницей за время меры, поэтому другие программы в счёт не попадают; ватты — всего компьютера.
 */
'use strict';
const { execFile } = require('child_process'), path = require('path'), os = require('os'), WIN = process.platform === 'win32';
const nap = (ms) => new Promise((r) => { setTimeout(r, ms); }), r1 = (v) => Math.round(v * 10) / 10, mid = (l) => l.reduce((a, b) => a + b, 0) / l.length;
const call = (f, a) => new Promise((res) => execFile(f, a, { windowsHide: true, timeout: 8000, maxBuffer: 1e6 }, (e, t) => res(e ? '' : String(t))));
const sys = (...n) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...n);
// «NVIDIA GeForce RTX 4060 Laptop GPU, 12.34, 5, 6821, 8188» → {name, w, use, mem, all}; ватт карта может не сказать: [N/A]
function gpuOf(t) { const c = String(t).trim().split(/\r?\n/)[0].split(',').map((x) => x.trim()); if (c.length < 5 || !c[0]) return null; const n = (x) => (isFinite(parseFloat(x)) ? parseFloat(x) : null); return { name: c[0], w: n(c[1]), use: n(c[2]), mem: n(c[3]), all: n(c[4]) }; }
// «False 14230» → {on: true, w: 14.2} — в сети: да / нет, мВт
function batOf(t) { const m = /^(True|False)\s+(\d+)/im.exec(String(t)); return m ? { on: /false/i.test(m[1]), w: r1(+m[2] / 1000) } : null; }
const TYPES = { Browser: 'программа', GPU: 'картинка' }, NAMES = { 'Network Service': 'сеть', 'Audio Service': 'звук' };
function create(o) {
  const run = o.run || call;
  async function llama() { const pid = o.llama ? o.llama() : 0; if (!pid) return []; if (!WIN && !o.run) return []; const c = (await run(sys('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command', '$p=Get-Process -Id ' + (pid | 0) + '; [string]::Format([Globalization.CultureInfo]::InvariantCulture, "{0} {1} {2}", $p.CPU, $p.PrivateMemorySize64, $p.WorkingSet64)'])).trim().split(' ').map(Number); return c.length === 3 && c.every(isFinite) ? [{ pid, name: 'модель беседы', cpu: c[0], mem: Math.max(c[1], c[2]) / 1048576 }] : []; }
  const look = async () => { const who = o.windows(), l = await llama(), t = Date.now(); return { t, l: o.app.getAppMetrics().map((m) => ({ pid: m.pid, name: who[m.pid] || TYPES[m.type] || NAMES[m.name] || String(m.name || m.type).replace(/^Свет — /, ''), cpu: m.cpu.cumulativeCPUUsage || 0, mem: (m.memory.privateBytes || m.memory.workingSetSize || 0) / 1024 })).concat(l) }; };
  const card = async () => (WIN || o.run ? gpuOf(await run(sys('nvidia-smi.exe'), ['--query-gpu=name,power.draw,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'])) : null);
  async function measure(ms) {
    ms = Math.min(60000, Math.max(1000, ms | 0)); const a = await look(), g = []; for (let k = 0; k < 4; k++) { await nap(ms / 4); const c = await card(); if (c) g.push(c); } const b = await look(), sec = (b.t - a.t) / 1000, cores = os.cpus().length, by = {};
    b.l.forEach((x) => { const y = a.l.find((z) => z.pid === x.pid), q = by[x.name] = by[x.name] || { name: x.name, cpu: 0, mem: 0 }; q.cpu += Math.max(0, x.cpu - (y ? y.cpu : 0)) / sec * 100 / cores; q.mem += x.mem; });
    const rows = Object.values(by).map((x) => ({ name: x.name, cpu: r1(x.cpu), mem: Math.round(x.mem) })).sort((x, y) => y.mem - x.mem), avg = (k) => { const l = g.map((c) => c[k]).filter((v) => v != null); return l.length ? r1(mid(l)) : null; };
    const bat = WIN || o.run ? batOf(await run(sys('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command', 'Get-CimInstance -Namespace root/wmi -ClassName BatteryStatus | Select-Object -First 1 | % { "$($_.PowerOnline) $($_.DischargeRate)" }'])) : null;
    return { sec: r1(sec), cores, cpu: r1(rows.reduce((s, x) => s + x.cpu, 0)), mem: rows.reduce((s, x) => s + x.mem, 0), rows, gpu: g.length ? { name: g[0].name, w: avg('w'), use: avg('use'), mem: Math.round(avg('mem') || 0), all: g[0].all } : null, bat };
  }
  return { measure };
}
module.exports = { create, gpuOf, batOf };
