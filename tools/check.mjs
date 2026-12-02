// Дешёвая проверка синтаксиса: все модули и встроенные скрипты страниц (исходники и dist/, если есть).
// node tools/check.mjs
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let bad = 0;
const check = (name, code) => { try { new vm.Script(code, { filename: name }); } catch (e) { bad++; console.error(name + ': ' + e.message); } };
for (const f of fs.readdirSync(root).filter((f) => f.endsWith('.js'))) check(f, fs.readFileSync(path.join(root, f), 'utf8'));
for (const dir of ['.', 'dist']) {
  for (const page of ['light.htm', 'editor.htm']) {
    const p = path.join(root, dir, page);
    if (!fs.existsSync(p)) continue;
    const html = fs.readFileSync(p, 'utf8');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    if (!scripts.length) { bad++; console.error(p + ': нет встроенного скрипта'); }
    scripts.forEach((code, i) => check(path.join(dir, page) + '#' + i, code));
    if (dir === 'dist') {
      const gz = p + '.gz';
      if (!fs.existsSync(gz)) { bad++; console.error(gz + ': нет сжатой копии'); }
      else if (zlib.gunzipSync(fs.readFileSync(gz)).toString('utf8') !== html) { bad++; console.error(gz + ': не совпадает со страницей'); }
    }
  }
}
if (bad) process.exit(1);
console.log('синтаксис: OK');
