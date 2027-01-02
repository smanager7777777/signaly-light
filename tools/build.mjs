// Сборка: страницы → dist/ одним файлом каждая (все модули внутри) и в приложения: windows/www, android/www.
// node tools/build.mjs [версия]
// Страницы для самого контроллера заморожены на v0.4.5 (С-54): в релизы с v0.5 они не входят.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ver = process.argv[2] || 'сборка ' + new Date().toISOString().slice(0, 10);
const out = process.env.OUT || path.join(root, 'dist');
fs.mkdirSync(out, { recursive: true });
for (const page of ['light.htm', 'editor.htm', 'mini.htm', 'music.htm', 'game.htm']) {
  let html = fs.readFileSync(path.join(root, page), 'utf8');
  let n = 0;
  html = html.replace(/<script src="([\w.-]+\.js)"><\/script>/g, (m, f) => {
    const code = fs.readFileSync(path.join(root, f), 'utf8').replace(/<\/script/gi, '<\\/script');
    n++;
    return '<script>/* ' + f + ' */\n' + code + '\n</script>';
  });
  if (!/<span id="ver"[^>]*>[^<]*<\/span>/.test(html)) throw new Error(page + ': нет <span id="ver">');
  html = html.replace(/(<span id="ver"[^>]*>)[^<]*<\/span>/, (m, a) => a + ver + '</span>');
  if (/<script src="[\w.-]+\.js"><\/script>/.test(html)) throw new Error(page + ': остались внешние скрипты');
  fs.writeFileSync(path.join(out, page), html);
  for (const a of ['windows', 'android']) {
    fs.mkdirSync(path.join(root, a, 'www'), { recursive: true });
    fs.writeFileSync(path.join(root, a, 'www', page), html);
  }
  console.log(page + ': модулей ' + n + ', ' + Math.round(Buffer.byteLength(html) / 1024) + ' КБ');
}
// процессу разбора (windows/ai-core.js) — те же модули
for (const f of ['analyze.js', 'score.js', 'grid.js', 'talk.js', 'talk-ai.js', 'chat-ai.js', 'web-ask.js', 'memory.js', 'notice.js', 'wave.js', 'game.js', 'assist.js', 'shared.js', 'desk.js', 'desk-ai.js', 'desk-know.js']) fs.copyFileSync(path.join(root, f), path.join(root, 'windows', f));
// Android открывает index.html
fs.writeFileSync(path.join(root, 'android', 'www', 'index.html'), fs.readFileSync(path.join(out, 'light.htm'))); fs.copyFileSync(path.join(root, 'windows', 'LICENSES-VOICE.txt'), path.join(root, 'android', 'www', 'LICENSES-VOICE.txt'));
