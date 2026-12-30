/*
 * Файлы «Модели голоса» для релиза models-1: node tools/voice-packs.mjs <куда> [beseda]. Сборка скачивает готовые модели, сверяет отпечатки и складывает в *.svetmodel (tools/packs.py).
 *   распознавание — GigaAM v4 (Сбер, MIT; перевод в ONNX — sherpa-onnx); умная модель — Qwen3.5 (Alibaba, Apache-2.0; сжатие до 4 бит — Unsloth): ноутбук — 4B, телефон — 2B; беседа — Gemma 4 12B (Google, Apache-2.0; обучена для 4 бит, QAT).
 */
import { execFileSync } from 'child_process'; import crypto from 'crypto'; import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url';
const out = path.resolve(process.argv[2]), here = path.dirname(fileURLToPath(import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-vp-')), G = 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28';
const only = process.argv[3]; // 'beseda' — только большая модель беседы (С-153)
const BIG = { beseda: ['unsloth/gemma-4-12B-it-qat-GGUF', 'gemma-4-12B-it-qat-UD-Q4_K_XL.gguf', '90fd44e29e0d7cffeb0fd00dc73cfdab9ed0b0e95306ecf7821ea634c940c370'] };
const LLM = only === 'beseda' ? BIG : { 'golos-noutbuk': ['unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-Q4_K_M.gguf', '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4'], 'golos-telefon': ['unsloth/Qwen3.5-2B-GGUF', 'Qwen3.5-2B-Q4_K_M.gguf', 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223'] };
const ASR = { 'encoder.int8.onnx': 'fb46dc31e87e4984dae9a2505dceb2cb9bf7b45dc12992dd09425dc0a773ce9d', 'decoder.onnx': 'af4b2b18119edd8886f7f1707e425fdf6d33b04fecee10694946c097b75073d2', 'joiner.onnx': '5dd00da87105cefba92ee239a04d6e1fdb8b22c3e8240223aa435da732828aee', 'tokens.txt': '4af4f59269ff664ea6a55838b12fa0cb5e07bd5e019202b4d38b3fbc9275e923' };
const run = (c, a) => execFileSync(c, a, { stdio: 'inherit' }), sha = (p) => { const h = crypto.createHash('sha256'), fd = fs.openSync(p, 'r'), b = Buffer.alloc(1 << 22); for (let n; (n = fs.readSync(fd, b, 0, b.length)) > 0;) h.update(b.subarray(0, n)); fs.closeSync(fd); return h.digest('hex'); };
const load = (u, p) => run('curl', ['-sSfL', '--retry', '5', '--retry-delay', '5', '-o', p, u]);
let g = []; if (only !== 'beseda') { load('https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/' + G + '.tar.bz2', path.join(tmp, 'g.tar.bz2')); run('tar', ['-xjf', path.join(tmp, 'g.tar.bz2'), '-C', tmp]); g = Object.keys(ASR).map((n) => path.join(tmp, G, n)); g.forEach((p) => { if (sha(p) !== ASR[path.basename(p)]) throw new Error('отпечаток не сошёлся: ' + p); }); }
for (const id in LLM) {
  const [repo, name, pin] = LLM[id], p = path.join(tmp, name); load('https://huggingface.co/' + repo + '/resolve/main/' + name, p); const h = sha(p); console.log(name, fs.statSync(p).size, h); if (h !== pin) throw new Error('отпечаток не сошёлся: ' + name + ' — ' + h + ', а должно быть ' + pin);
  run('python3', [path.join(here, 'packs.py'), out, id, { 'golos-noutbuk': 'Модели голоса для ноутбука', beseda: 'Беседа' }[id] || 'Модели голоса для телефона', '1', 'Svet-modeli-' + id, ...g, p, path.join(here, '..', 'windows', 'LICENSES-VOICE.txt')]); fs.rmSync(p);
}
fs.rmSync(tmp, { recursive: true, force: true });
