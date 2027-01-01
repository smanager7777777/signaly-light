/*
 * game-play.js — игровой режим: сценарий нынешнего момента играет проигрыватель пульта. Без DOM и сети.
 * Подключение: после player.js; window.GamePlay / require('./game-play.js').
 *
 * createGamePlay({player, get(id) → сценарий | null, start(id, с какого места, мс, плавно, мс) → да / нет, stop(), dim(0…100 %, поменяли на ходу), say(текст)}) → {set(wish), on, busy — свет сейчас ведёт игра}
 *   wish — game.js. Меняется момент (seq) — сценарий начинается; игра шла раньше — с того места, где он был бы сейчас. Перестали управлять — сценарий останавливается, свет остаётся.
 *   У момента нет сценария — горит прежний свет, об этом сказано в say.
 */
(function (root) {
  'use strict';
  const SOFT = 1800, FAST = 350; // глава перетекает в главу; тревога и другие события поверх главы — почти сразу
  // сценарий начался since — где он должен быть сейчас
  function placeOf(s, since, now) { const t = Math.max(0, now - (since || now)); if (t < 1500) return 0; return s.end === 'loop' ? t % s.len : Math.min(t, s.len - 1); }
  function createGamePlay(o) {
    const now = o.now || (() => Date.now()); let seq = null, on = false, bri = null, playing = '';
    return {
      get on() { return on; }, get busy() { return on && !!playing; }, get scn() { return playing; },
      // сценарий на пульте сменил человек или «Музыка» — игра его больше не держит
      lost() { playing = ''; },
      set(w) {
        w = w || { active: false }; const was = on; on = !!w.active;
        if (!on) { if (was) { seq = null; if (playing) o.stop(); playing = ''; o.say(''); } return; }
        if (bri !== w.bri) { const moved = was && bri != null; bri = w.bri; o.dim(bri, moved); } if (was && seq === w.seq) return; seq = w.seq;
        if (!w.key) { if (playing && !w.hold) o.stop(); playing = w.hold ? playing : ''; o.say(''); return; }
        if (!w.scn) { o.say('У света «' + (w.name || w.key) + '» нет сценария — горит прежний'); return; }
        const s = o.get(w.scn); if (!s) { o.say('Сценария для «' + (w.name || w.key) + '» здесь нет — откройте пакет на этом ноутбуке'); return; }
        playing = o.start(w.scn, placeOf(s, w.since, now()), w.fast ? FAST : SOFT) ? w.scn : ''; o.say(playing ? '' : 'Сценарий «' + s.name + '» не начался');
      },
    };
  }
  const GamePlay = { createGamePlay, placeOf, SOFT };
  if (typeof module !== 'undefined' && module.exports) module.exports = GamePlay;
  else root.GamePlay = GamePlay;
})(typeof globalThis !== 'undefined' ? globalThis : this);
