/*
 * mem-file.js — память помощника на диске компьютера: pamyat/pamyat.json в данных программы и прежняя копия рядом. Никуда не отправляется; телефон видит её через link.js.
 * create({root, file — имя без .json: у ассистента память своя (assist.js), rules: false — настроек уведомлений в ней нет, changed()}) → {get(), op(действие) → {mem, item, same}}
 * «Забыть всё» и удаление стирают и копию: удалённого на диске не остаётся.
 */
'use strict';
const fs = require('fs'), path = require('path'), Memory = require('./memory.js'), Notice = require('./notice.js');
function create(o) {
  const file = path.join(o.root, (o.file || 'pamyat') + '.json'), bak = file + '.bak'; let mem = null; const read = (p) => { try { const m = JSON.parse(fs.readFileSync(p, 'utf8')); return m && Array.isArray(m.items) ? Memory.norm(m) : null; } catch (e) { return null; } };
  const get = () => mem || (mem = tidy(read(file) || read(bak) || Memory.blank()));
  // записи прежних версий о том, что говорить вслух, — тоже настройки
  function tidy(m) { if (o.rules === false) return m; m.items.filter((x) => !x.rule && Notice.plain(x.text)).forEach((x) => { Notice.ops({ op: 'edit', id: x.id, text: x.text, at: x.at, by: x.by }, m).forEach((a) => { m = Memory.apply(m, a).mem; }); }); return m; }
  function save(gone) { fs.mkdirSync(o.root, { recursive: true }); const t = JSON.stringify(mem); if (!gone && read(file)) fs.copyFileSync(file, bak); const fd = fs.openSync(file, 'w'); try { fs.writeSync(fd, t); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } if (gone) fs.writeFileSync(bak, t); }
  function one(a) { const was = JSON.stringify(get()), r = Memory.apply(mem, a); if (JSON.stringify(r.mem) !== was) { const old = mem; mem = r.mem; try { save(/^(del|clear|edit|rules?)$/.test(a.op)); } catch (e) { mem = old; throw new Error('Память не записалась на диск: ' + (e.code || e.message)); } if (o.changed) o.changed(); } return r; }
  // запись «не говори, где сменился свет», откуда бы ни пришла — рукой, голосом, от модели, с телефона, — становится настройкой уведомлений
  return { get, op(a) { const l = o.rules === false ? [a] : Notice.ops(a, get()); let r = { mem }; l.forEach((x) => { r = one(x); }); return r; } };
}
module.exports = { create };
