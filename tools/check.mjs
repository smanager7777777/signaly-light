// Дешёвая проверка синтаксиса: все модули и встроенные скрипты страниц (исходники и dist/, если есть).
// node tools/check.mjs
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let bad = 0;
const check = (name, code) => { try { new vm.Script(code, { filename: name }); } catch (e) { bad++; console.error(name + ': ' + e.message); } };
for (const f of fs.readdirSync(root).filter((f) => f.endsWith('.js'))) check(f, fs.readFileSync(path.join(root, f), 'utf8'));
for (const f of fs.readdirSync(path.join(root, 'windows')).filter((f) => f.endsWith('.js'))) check('windows/' + f, '(function(require,module,__dirname){' + fs.readFileSync(path.join(root, 'windows', f), 'utf8') + '\n})');
for (const dir of ['.', 'dist']) {
  for (const page of ['light.htm', 'editor.htm', 'mini.htm', 'music.htm', 'game.htm']) {
    const p = path.join(root, dir, page);
    if (!fs.existsSync(p)) continue;
    const html = fs.readFileSync(p, 'utf8');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    if (!scripts.length) { bad++; console.error(p + ': нет встроенного скрипта'); }
    scripts.forEach((code, i) => check(path.join(dir, page) + '#' + i, code));
  }
}
if (bad) process.exit(1);
console.log('синтаксис: OK');
