/*
 * power.js — от сети или от батареи и что из этого следует (Свет-23, С-222…С-225). Без Electron: его части приходят снаружи, поэтому проверяется в Node (tests/power-rules.js).
 * create({battery() → да | нет, start(вид) → номер, stop(номер), hidden() → окна спрятаны, changed(от батареи)}) →
 *   {battery(), look() — питание или окна могли смениться, light(горит, экран не гасить), idle() — сколько держать модель беседы после последней фразы, kind() — какой запрет сейчас}
 * Экран, пока горит свет: окна на экране — не гаснет; спрятаны и ноутбук в сети — гаснет, но компьютер не засыпает; от батареи — не гаснет: там погасший экран усыпляет и всё остальное.
 */
'use strict';
const SCREEN = 'prevent-display-sleep', WORK = 'prevent-app-suspension', MIN = 60000;
function create(o) {
  let on = false, hold = false, id = null, kind = '', was = null;
  const battery = () => { try { return !!o.battery(); } catch (e) { return false; } };
  function look() {
    const b = battery(), want = !on ? '' : !hold && !b && o.hidden() ? WORK : SCREEN;
    if (want !== kind) { const old = id; kind = want; id = want ? o.start(want) : null; /* новый запрет — раньше, чем снят прежний */ if (old != null) o.stop(old); }
    if (b !== was) { const first = was == null; was = b; if (!first && o.changed) o.changed(b); }
    return kind;
  }
  return { battery, look, kind: () => kind, light(v, keep) { on = !!v; hold = !!keep; return look(); }, idle: () => (battery() ? 3 : 10) * MIN };
}
module.exports = { create, SCREEN, WORK };
