/*
 * Файлы «Модели голоса» для релиза models-1: node tools/voice-packs.mjs <куда>. Сборка скачивает готовые модели, сверяет отпечатки и складывает в *.svetmodel (tools/packs.py).
 *   распознавание — GigaAM v4 (Сбер, MIT; перевод в ONNX — sherpa-onnx); умная модель — Qwen3.5 (Alibaba, Apache-2.0; сжатие до 4 бит — Unsloth): ноутбук — 4B, телефон — 2B.
 */
import { execFileSync } from 'child_process'; import crypto from 'crypto'; import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url';
const out = path.resolve(process.argv[2]), here = path.dirname(fileURLToPath(import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-vp-')), G = 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28';
const LLM = { 'golos-noutbuk': ['unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-Q4_K_M.gguf', ''], 'golos-telefon': ['unsloth/Qwen3.5-2B-GGUF', 'Qwen3.5-2B-Q4_K_M.gguf', ''] };
const run = (c, a) => execFileSync(c, a, { stdio: 'inherit' }), sha = (p) => { const h = crypto.createHash('sha256'), fd = fs.openSync(p, 'r'), b = Buffer.alloc(1 << 22); for (let n; (n = fs.readSync(fd, b, 0, b.length)) > 0;) h.update(b.subarray(0, n)); fs.closeSync(fd); return h.digest('hex'); };
const load = (u, p) => run('curl', ['-sSfL', '--retry', '5', '--retry-delay', '5', '-o', p, u]);
load('https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/' + G + '.tar.bz2', path.join(tmp, 'g.tar.bz2')); run('tar', ['-xjf', path.join(tmp, 'g.tar.bz2'), '-C', tmp]); const g = ['encoder.int8.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'].map((n) => path.join(tmp, G, n)); g.forEach((p) => console.log(path.basename(p), sha(p)));
for (const id in LLM) {
  const [repo, name, pin] = LLM[id], p = path.join(tmp, name), info = await (await fetch('https://huggingface.co/api/models/' + repo + '/tree/main')).json(), want = pin || (info.find((f) => f.path === name) || { lfs: {} }).lfs.oid; load('https://huggingface.co/' + repo + '/resolve/main/' + name, p); const h = sha(p); console.log(name, fs.statSync(p).size, h); if (h !== want) throw new Error('отпечаток не сошёлся: ' + name + ' — ' + h + ', а должно быть ' + want);
  run('python3', [path.join(here, 'packs.py'), out, id, id === 'golos-noutbuk' ? 'Модели голоса для ноутбука' : 'Модели голоса для телефона', '1', 'Svet-modeli-' + id, ...g, p, path.join(here, '..', 'windows', 'LICENSES-VOICE.txt')]); fs.rmSync(p);
}
fs.rmSync(tmp, { recursive: true, force: true });
