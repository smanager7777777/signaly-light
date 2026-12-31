/*
 * Чего стоит голос помощника при разных настройках движка (С-190): время, секунды процессора, память; звук обязан совпасть до отсчёта.
 * node tests/say-cost.js <папка golos-pomoshchnik> <голос без .pth> [потоков] — строки «COST …». Каждый вариант — своим процессом, по кругу, дважды.
 */
'use strict';
const path = require('path'), W = path.join(__dirname, '..', 'windows');
if (process.env.SVET_ORT) { // процесс голоса с другими настройками движка
  const M = require('module'), load = M._load, V = JSON.parse(process.env.SVET_ORT); let ort = null; M._load = function (q, p, i) { if (q !== 'onnxruntime-node') return load.call(this, q, p, i); if (!ort) { const o = load.call(this, q, p, i), c = o.InferenceSession.create.bind(o.InferenceSession); ort = Object.assign({}, o, { Tensor: o.Tensor, InferenceSession: { create: (f, x) => c(f, Object.assign({}, x, V)) } }); } return ort; };
  process.on('message', (m) => { if (m.stat) { const u = process.cpuUsage(); process.send({ id: m.stat, cpu: (u.user + u.system) / 1e6, mem: process.memoryUsage().rss / 1048576 }); } }); require(path.join(W, 'say-proc.js'));
} else (async () => {
  const { fork } = require('child_process'), [, , dir, voice, th] = process.argv, spin = { extra: { session: { intra_op: { allow_spinning: '0' } } } }, TEXT = ['Присядьте, на сегодня довольно подвигов, свет я уже приглушила.', 'Пусть будет глубокая вода, и пусть она не торопится к берегу.', 'Включаю: закат и море.', 'Вы хорошо потрудились, а теперь отдыхайте, я посторожу музыку до самого утра.'], set = { name: 'xenia', rate: 1, rvc: { pitch: 0, search: 0.5, protect: 0.33, env: 1, f0: 'rmvpe' } };
  const VARS = [['запас есть', { enableCpuMemArena: true }], ['без запаса', { enableCpuMemArena: false }], ['запас есть, потоки спят', Object.assign({ enableCpuMemArena: true }, spin)], ['без запаса, потоки спят', Object.assign({ enableCpuMemArena: false }, spin)]];
  for (let round = 0; round < 2; round++) for (const [n, v] of VARS) {
    const p = fork(__filename, [], { env: Object.assign({}, process.env, { SVET_ORT: JSON.stringify(v) }, th ? { SVET_SAY_THREADS: th } : null), serialization: 'advanced', stdio: 'inherit' }), w = new Map(); let id = 0; p.on('message', (m) => { if (m.part || 'note' in m) return; const q = w.get(m.id); if (q) { w.delete(m.id); q(m); } }); const ask = (m) => new Promise((r) => { const i = ++id; w.set(i, r); p.send(m.stat ? { stat: i } : Object.assign({ id: i }, m)); });
    const o = await ask({ cmd: 'open', dir: path.resolve(dir), pth: path.resolve(voice + '.pth'), index: path.resolve(voice + '.index') }); if (o.err) { console.log('COST ' + n + ': ' + o.err); p.kill(); continue; } await ask({ cmd: 'say', text: TEXT[2], set, parts: true });
    const a = await ask({ stat: 1 }), t = Date.now(), first = []; let h = 0; for (const x of TEXT) { const q = await ask({ cmd: 'say', text: x, set, parts: false }); first.push(q.ok.ms.first); for (let i = 0; i < q.ok.pcm.length; i++) h = (h * 31 + q.ok.pcm[i]) | 0; } const s = (Date.now() - t) / 1000, b = await ask({ stat: 1 });
    console.log('COST ' + n + ', потоков ' + (th || 'сам') + ': время ' + s.toFixed(1) + ' с, процессор ' + (b.cpu - a.cpu).toFixed(1) + ' с, память ' + Math.round(b.mem) + ' МБ, первый кусок ' + Math.round(first.reduce((x, y) => x + y) / first.length) + ' мс, звук ' + h); p.kill();
  }
})();
