// Сборка: light.htm и editor.htm → dist/ одним файлом каждый (все модули внутри).
// На контроллер загружаются только они: http://<IP>/edit → light.htm, editor.htm.
// node tools/build.mjs [версия]
import fs from 'fs';
import zlib from 'zlib';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ver = process.argv[2] || 'сборка ' + new Date().toISOString().slice(0, 10);
const out = path.join(root, 'dist');
fs.mkdirSync(out, { recursive: true });
for (const page of ['light.htm', 'editor.htm']) {
  let html = fs.readFileSync(path.join(root, page), 'utf8');
  let n = 0;
  html = html.replace(/<script src="([\w.-]+\.js)"><\/script>/g, (m, f) => {
    const code = fs.readFileSync(path.join(root, f), 'utf8').replace(/<\/script/gi, '<\\/script');
    n++;
    return '<script>/* ' + f + ' */\n' + code + '\n</script>';
  });
  if (!/<span id="ver">[^<]*<\/span>/.test(html)) throw new Error(page + ': нет <span id="ver">');
  html = html.replace(/<span id="ver">[^<]*<\/span>/, '<span id="ver">' + ver + '</span>');
  if (/<script src="[\w.-]+\.js"><\/script>/.test(html)) throw new Error(page + ': остались внешние скрипты');
  fs.writeFileSync(path.join(out, page), html);
  // сжатая копия: WLED сам отдаёт <имя>.gz по адресу <имя> (С-33) — меньше памяти контроллера и быстрее загрузка
  const gz = zlib.gzipSync(Buffer.from(html, 'utf8'), { level: 9 });
  fs.writeFileSync(path.join(out, page + '.gz'), gz);
  console.log(page + ': модулей ' + n + ', ' + Math.round(Buffer.byteLength(html) / 1024) + ' КБ, сжатая ' + Math.round(gz.length / 1024) + ' КБ');
}
