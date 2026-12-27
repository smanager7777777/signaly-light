/*
 * Движки и малые модели голоса для сборки: node tools/voice.mjs win|linux|android — скачать готовое с GitHub, сверить отпечаток, разложить. В репозиторий не попадают.
 *   распознавание: малая модель Zipformer (Alpha Cephei, Apache-2.0), Silero VAD (MIT); на Android — ещё библиотека sherpa-onnx (Apache-2.0), на Windows она приходит через npm;
 *   умная модель: llama.cpp (MIT) — Windows с видеокартой через Vulkan, Android — только arm64.
 */
import { execFileSync } from 'child_process'; import crypto from 'crypto'; import fs from 'fs'; import os from 'os'; import path from 'path'; import { fileURLToPath } from 'url';
const what = process.argv[2], root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svet-voice-')), S = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/', L = 'https://github.com/ggml-org/llama.cpp/releases/download/b13700/';
const FILES = {
  asr: [S + 'asr-models/sherpa-onnx-small-zipformer-ru-2024-09-18.tar.bz2', ''], vad: [S + 'asr-models/silero_vad.onnx', '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'],
  aar: [S + 'v2.0.3/sherpa-onnx-2.0.3.aar', '4c766e2e74c9d33d595338c21fe3b305c73ba45d47e96a235675c33142a2ec50'],
  win: [L + 'llama-b13700-bin-win-vulkan-x64.zip', '8004d6a1a3ae38f1ba6476d230965b4ef464e8e18d901c743ac8286d7beafde5'], android: [L + 'llama-b13700-bin-android-arm64.tar.gz', '7e56894cf3cffa63d672c246e8f7c7eb13c55f0a78ec24a6323d66168138d211'],
};
const SMALL = { 'encoder.int8.onnx': '75653125bf3621d86a2b140ffd84a1c3b7610fc8cd49f2b6d70cf5786be0d085', 'decoder.int8.onnx': '435752764fb93c3e3e8d2537b9d008700114c7e126461e7808de30ef4aed4696', 'joiner.int8.onnx': 'a93e0afc2c82e94d366157b4a8b5f4cba6973ddea8f36ac94010b430be7823f1', 'tokens.txt': '93bbbc0bae6b78c0bbb743d4aa9fded3bb5ff3aac5f0200e3a769a5a05e0fdf6' };
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), check = (p, h) => { if (h && sha(p) !== h) throw new Error('отпечаток не сошёлся: ' + path.basename(p) + ' ' + sha(p)); return p; };
async function get(k) { const [u, h] = FILES[k], to = path.join(tmp, path.basename(u)); for (let n = 0; ; n++) try { const r = await fetch(u); if (!r.ok) throw new Error('ответ ' + r.status); fs.writeFileSync(to, Buffer.from(await r.arrayBuffer())); return check(to, h); } catch (e) { if (n > 3) throw e; await new Promise((x) => setTimeout(x, 3000 * (n + 1))); } }
const tar = (f, to) => { fs.mkdirSync(to, { recursive: true }); execFileSync(process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : f.endsWith('.zip') ? 'unzip' : 'tar', f.endsWith('.zip') && process.platform !== 'win32' ? ['-qo', f, '-d', to] : ['-xf', f, '-C', to]); return to; };
const all = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)])), clean = (d) => { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); return d; };
async function small(to) { clean(to); const l = all(tar(await get('asr'), path.join(tmp, 'asr'))); for (const n in SMALL) fs.copyFileSync(check(l.find((p) => path.basename(p) === n), SMALL[n]), path.join(to, n)); fs.copyFileSync(await get('vad'), path.join(to, 'silero_vad.onnx')); }
if (what === 'win' || what === 'linux') {
  await small(path.join(root, 'windows', 'voice')); const to = clean(path.join(root, 'windows', 'llama'));
  if (what === 'win') for (const p of all(tar(await get('win'), path.join(tmp, 'llama')))) { const n = path.basename(p); if (/^(llama-server\.exe|llama-server-impl\.dll|llama-common\.dll|llama\.dll|mtmd\.dll|ggml(-base|-vulkan|-cpu-[\w]+)?\.dll|libomp\.dll|LICENSE.*)$/.test(n)) fs.copyFileSync(p, path.join(to, n)); }
} else if (what === 'android') {
  const app = path.join(root, 'android', 'native', 'app'); await small(path.join(app, 'src', 'main', 'assets', 'voice')); fs.mkdirSync(path.join(app, 'libs'), { recursive: true }); fs.copyFileSync(await get('aar'), path.join(app, 'libs', 'sherpa-onnx.aar'));
  const to = clean(path.join(app, 'src', 'main', 'jniLibs', 'arm64-v8a')), ndk = process.env.ANDROID_NDK_LATEST_HOME || process.env.ANDROID_NDK_HOME || '', strip = [path.join(ndk, 'toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip'), '/usr/bin/llvm-strip'].find((p) => fs.existsSync(p));
  for (const p of all(tar(await get('android'), path.join(tmp, 'llama')))) { let n = path.basename(p); if (n === 'llama-server') n = 'libllama-server.so'; else if (!/^lib(ggml(-base|-cpu-[\w.]+)?|llama|llama-common|llama-server-impl|mtmd)\.so$/.test(n)) continue; const q = path.join(to, n); if (strip) execFileSync(strip, ['--strip-unneeded', '-o', q, p]); else fs.copyFileSync(p, q); }
} else { console.log('node tools/voice.mjs win|linux|android'); process.exit(1); }
fs.rmSync(tmp, { recursive: true, force: true }); console.log('голос: движки и малые модели на месте (' + what + ')');
