/*
 * track.js — звук сценария на пульте (С-44, С49-У5): звук и свет вместе, звук главный. Без DOM: <audio> передаётся снаружи.
 * Подключение: window.Track / require('./track.js').
 *
 * createTrack({player, media, lag}) — media: <audio> или объект с теми же полями (currentTime, duration, paused, play(), pause()).
 * Пуск, «Дальше», прыжок к метке — звук встаёт на место света (align); дальше свет подстраивается под звук (tick),
 * если разошлись больше чем на maxDrift мс. Метка с остановкой, пауза, стоп, конец — звук на паузе.
 * offset — момент сценария, в который начинается звук (scenario.audio.offset); lag — плюс: свет позже звука.
 */
(function (root) {
  'use strict';
  function createTrack(o) {
    const player = o.player, media = o.media, maxDrift = o.maxDrift || 60;
    let on = false, offset = 0, lag = o.lag || 0, blocked = false, starting = false;
    const err = (e) => { blocked = true; if (o.onError) o.onError(e); };
    const want = () => player.time() - offset + lag;           // где должен быть звук, мс
    const len = () => (isFinite(media.duration) && media.duration ? media.duration * 1000 : Infinity);
    function pause() { if (!media.paused) media.pause(); }
    function align() {
      if (!on || player.state !== 'play') { pause(); return; }
      const w = want();
      if (w < 0 || w >= len()) { pause(); return; }
      media.currentTime = w / 1000;
      if (media.paused && !starting) {
        starting = true; blocked = false;
        Promise.resolve(media.play()).then(() => { starting = false; if (player.state !== 'play' || !on) pause(); }, (e) => { starting = false; if (e && e.name === 'AbortError') return; err(e); });
      }
    }
    // звать часто (раз в 100 мс и чаще)
    function tick() {
      if (!on || player.state !== 'play' || starting || media.seeking) return;
      const w = want();
      if (media.paused) { if (!blocked && !media.ended && w >= 0 && w < len()) align(); return; }
      if (w >= len()) return;
      const target = media.currentTime * 1000 + offset - lag;
      if (target >= 0 && Math.abs(player.time() - target) > maxDrift && target < player.scenario.len) player.nudge(target);
    }
    player.on((type) => {
      if (type === 'state') { if (player.state === 'play') align(); else pause(); }
      if (type === 'loop') align();
    });
    return {
      // включить для сценария: звук уже в media; выключить — off()
      set(off) { on = true; blocked = false; offset = off || 0; },
      off() { on = false; pause(); },
      get active() { return on; },
      setLag(ms) { lag = ms | 0; align(); },
      align, tick,
    };
  }
  const Track = { createTrack };
  if (typeof module !== 'undefined' && module.exports) module.exports = Track;
  else root.Track = Track;
})(typeof globalThis !== 'undefined' ? globalThis : this);
