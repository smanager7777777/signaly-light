/*
 * mem-file.js — память помощника на диске компьютера: pamyat/pamyat.json в данных программы и прежняя копия рядом. Никуда не отправляется; телефон видит её через link.js.
 * create({root, changed()}) → {get(), op(действие) → {mem, item, same}}
 * «Забыть всё» и удаление стирают и копию: удалённого на диске не остаётся.
 */
'use strict';
const fs = require('fs'), path = require('path'), Memory = require('./memory.js');
function create(o) {
  const file = path.join(o.root, 'pamyat.json'), bak = file + '.bak'; let mem = null; const read = (p) => { try { const m = JSON.parse(fs.readFileSync(p, 'utf8')); return m && Array.isArray(m.items) ? Memory.norm(m) : null; } catch (e) { return null; } };
  const get = () => mem || (mem = read(file) || read(bak) || Memory.blank());
  function save(gone) { fs.mkdirSync(o.root, { recursive: true }); const t = JSON.stringify(mem); if (!gone && read(file)) fs.copyFileSync(file, bak); const fd = fs.openSync(file, 'w'); try { fs.writeSync(fd, t); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } if (gone) fs.writeFileSync(bak, t); }
  return { get, op(a) { const was = JSON.stringify(get()), r = Memory.apply(mem, a); if (JSON.stringify(r.mem) !== was) { const old = mem; mem = r.mem; try { save(/^(del|clear|edit)$/.test(a.op)); } catch (e) { mem = old; throw new Error('Память не записалась на диск: ' + (e.code || e.message)); } if (o.changed) o.changed(); } return r; } };
}
module.exports = { create };
