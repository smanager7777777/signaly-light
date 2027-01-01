/*
 * player.js — проигрыватель сценариев света. Без DOM: переносится в другое приложение целиком.
 * Подключение: после scene.js, render.js (и wled.js — для createWledSink); window.Player / require('./player.js').
 *
 * Как играет: часы сценария (мс) идут от Date.now(); раз в tickMs проигрыватель смотрит, какая точка
 * каждой зоны сейчас действует, и только при смене точки шлёт контроллеру вид зоны с переходом
 * (tt = оставшееся время перехода) — эффекты и плавность крутит сам WLED. «Живые» эффекты («Сбой»)
 * и подменяемый источник живых команд (setLiveSource — задел для звука) шлют яркость зон часто,
 * но не чаще liveMinMs на зону; очередь модуля wled.js склеивает команды («последняя выигрывает»).
 *
 * Выход — «сток» (sink): {prepare(dev, zones), looks(dev, [{zone, look, tt}]), live(dev, zone, bri, rgb?),
 * master(dev, bri, tt), blackout(dev), plug(key, on)} — plug: умные розетки сценария (v2, С-29). createWledSink(resolve, {plug, lor}) — сток на контроллеры WLED (lor() — запрещать ли чужой живой поток: 0 — нет, null — как обычно);
 * для проверок подходит любой объект с теми же методами.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Scene = root.Scene || (req ? req('./scene.js') : null);
  const Render = root.Render || (req ? req('./render.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  function createPlayer(o) {
    o = o || {};
    const now = o.now || (() => Date.now());
    let tickMs = o.tickMs || 50;
    let liveMinMs = o.liveMinMs == null ? 60 : o.liveMinMs; // живые команды — не чаще, на контроллер (пачкой по всем его зонам)
    let liveAt = {};
    const auto = o.auto !== false; // false — tick() вызывают снаружи (проверки)
    let sink = o.sink || null;
    let scn = null, state = 'stop', t0 = 0, pos = 0, lastT = 0, timer = null, dim = 255;
    let passed = -1; // метки до этого момента уже пройдены (nudge назад не останавливает на них второй раз)
    let sent = {}, sentLive = {}, sentMaster = {}, prepared = {}, sentPlug = {};
    let liveSource = null, soft = 0; // soft — первый свет сценария приходит не быстрее, чем за столько мс (игровой режим: сцены перетекают)
    const listeners = [];
    const emit = (type, data) => listeners.slice().forEach((fn) => { try { fn(type, data); } catch (e) { /* чужая ошибка */ } });
    const devKeys = () => (scn ? scn.devices.map((d) => d.key) : []);
    const call = (m, ...a) => {
      if (!sink || !sink[m]) return;
      try { const p = sink[m](...a); if (p && p.catch) p.catch((e) => emit('error', { dev: a[0], error: e })); } catch (e) { emit('error', { dev: a[0], error: e }); }
    };

    function time() { return state === 'play' ? now() - t0 : pos; }
    function startTimer() { if (auto && !timer) timer = setInterval(tick, tickMs); }
    function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
    function forget(dev) {
      if (!scn) return;
      scn.zones.forEach((z) => { if (dev == null || z.dev === dev) { delete sent[z.id]; delete sentLive[z.id]; } });
      if (dev == null) { sentMaster = {}; sentPlug = {}; liveAt = {}; } else { delete sentMaster[dev]; delete liveAt[dev]; }
    }
    function prepare(dev) {
      if (!scn) return;
      call('prepare', dev, Scene.zonesOf(scn, dev));
      prepared[dev] = Scene.layoutSig(scn, dev);
    }

    // разослать то, что должно гореть в момент t (только изменения)
    function apply(t) {
      if (!scn) return;
      const at = now(), byDev = {}, lives = {};
      const over = liveSource ? safeLive(t) : null;
      scn.zones.forEach((z) => {
        const L = Scene.lookAt(scn, z.id, t);
        const s = sent[z.id];
        if (!s || s.k !== L.k) {
          const tt = Math.max(soft, L.kf ? Math.max(0, L.kf.fade - (t - L.kf.t)) : 0);
          (byDev[z.dev] = byDev[z.dev] || []).push({ zone: z, look: L.look, tt });
          sent[z.id] = { k: L.k };
          sentLive[z.id] = { sig: String(L.look.fx === 'off' ? 0 : L.look.bri), at: -1e15 };
        }
        // «живая» яркость (и цвет): эффект «Сбой» и внешний источник — звук (этап 2)
        let bri = null, rgb = null;
        if (L.look.fx === 'glitch') bri = Math.round(L.look.bri * Render.liveLevel(L.look, t, Render.seedOf(z.id)));
        const ov = over && over[z.id];
        if (ov && ov.bri != null) bri = clamp(Math.round(ov.bri), 0, 255);
        if (ov && Array.isArray(ov.rgb)) { rgb = ov.rgb.map((v) => clamp(Math.round(v), 0, 255)); if (bri == null) bri = L.look.bri || 255; }
        if (bri != null) {
          const sig = bri + (rgb ? ',' + rgb.join(',') : '');
          if (sentLive[z.id].sig !== sig) (lives[z.dev] = lives[z.dev] || []).push({ zone: z, bri, rgb, sig });
        }
      });
      // живые команды: пачкой на контроллер, не чаще liveMinMs (остальное — на следующем такте)
      Object.keys(lives).forEach((dev) => {
        if (at - (liveAt[dev] == null ? -1e15 : liveAt[dev]) < liveMinMs) return;
        liveAt[dev] = at;
        const list = lives[dev];
        if (sink && sink.liveMany) call('liveMany', dev, list.map((x) => ({ zone: x.zone, bri: x.bri, rgb: x.rgb })));
        else list.forEach((x) => call('live', dev, x.zone, x.bri, x.rgb));
        list.forEach((x) => { sentLive[x.zone.id] = { sig: x.sig, at }; });
      });
      Object.keys(byDev).forEach((dev) => call('looks', dev, byDev[dev]));
      // розетки: только при смене; до первой точки — не трогать
      (scn.plugs || []).forEach((p) => {
        const on = Scene.plugAt(scn, p.key, t);
        if (on != null && sentPlug[p.key] !== on) { call('plug', p.key, on); sentPlug[p.key] = on; }
      });
      // общая яркость × яркость оператора
      devKeys().forEach((dev) => {
        const arr = scn.master || [];
        const k = Scene.indexAt(arr, t);
        const target = Math.round(((k >= 0 ? arr[k].bri : 255) * dim) / 255);
        const key = k + ':' + target;
        if (sentMaster[dev] !== key) {
          const tt = Math.max(soft, k >= 0 && sentMaster[dev] != null ? Math.max(0, arr[k].fade - (t - arr[k].t)) : 0);
          call('master', dev, target, tt);
          sentMaster[dev] = key;
        }
      });
    }
    function safeLive(t) { try { return liveSource(t, scn) || null; } catch (e) { emit('error', { error: e }); return null; } }

    function tick() {
      if (!scn) return;
      let t = time();
      if (state === 'play') {
        const from = Math.max(lastT, passed);
        const m = scn.marks.find((x) => x.stop && x.t > from && x.t <= t && x.t < scn.len);
        if (t > passed) passed = -1;
        if (m) {
          t = pos = m.t; state = 'wait'; stopTimer();
          lastT = t; apply(t); emit('wait', m); emit('state', state); emit('time', t);
          return;
        }
        if (t >= scn.len) {
          if (scn.end === 'loop') {
            const c = Math.floor(t / scn.len);
            t0 += c * scn.len; t -= c * scn.len; passed = -1;
            emit('loop', t);
          } else {
            t = pos = scn.len; state = 'end'; stopTimer();
            lastT = t; apply(scn.len - 1);
            if (scn.end === 'off') devKeys().forEach((dev) => call('blackout', dev));
            emit('end'); emit('state', state); emit('time', t);
            return;
          }
        }
      }
      lastT = t;
      apply(Math.min(t, scn.len - 1));
      emit('time', t);
    }

    const api = {
      on(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
      get scenario() { return scn; },
      get state() { return state; },
      get dim() { return dim; },
      time,
      setSink(s) { sink = s; prepared = {}; forget(); },
      // загрузить сценарий; если играет — играет новый с того же времени (правка в редакторе)
      load(s) {
        const was = scn;
        scn = s;
        if (!s) { api.stop(); return; }
        if (was && was.id === s.id && state !== 'stop') {
          devKeys().forEach((dev) => { if (prepared[dev] !== Scene.layoutSig(s, dev)) { prepare(dev); forget(dev); } });
          sent = {}; // разослать заново: точки могли поменяться
          if (pos > s.len) pos = s.len;
          tick();
        } else { state = 'stop'; pos = 0; lastT = 0; stopTimer(); sent = {}; sentLive = {}; sentMaster = {}; sentPlug = {}; liveAt = {}; prepared = {}; emit('state', state); }
      },
      play(x) {
        if (!scn || state === 'play') return;
        if (state === 'stop' || state === 'end') {
          if (state === 'end') pos = 0;
          prepared = {}; forget();
          devKeys().forEach(prepare);
          lastT = pos - 1;
        } else lastT = pos;
        t0 = now() - pos; state = 'play';
        startTimer(); emit('state', state); soft = (x && x.soft) || 0; try { tick(); } finally { soft = 0; }
      },
      pause() {
        if (state !== 'play') return;
        pos = time(); state = 'pause'; stopTimer(); emit('state', state); emit('time', pos);
      },
      // «Дальше» после метки с остановкой (и просто продолжить после паузы)
      next() { if (state === 'wait' || state === 'pause') api.play(); },
      // стоп: свет остаётся как есть; {blackout: true} — погасить зоны сценария
      stop(opt) {
        stopTimer();
        const had = state !== 'stop';
        state = 'stop'; pos = 0; lastT = 0; sent = {}; sentLive = {}; sentMaster = {}; sentPlug = {};
        if (opt && opt.blackout) devKeys().forEach((dev) => call('blackout', dev));
        if (had) { emit('state', state); emit('time', 0); }
      },
      // перемотка; на паузе и в стопе — показать момент t на ленте, если show (проба в редакторе)
      seek(t, opt) {
        if (!scn) return;
        t = clamp(Math.round(t), 0, scn.len);
        sent = {}; sentPlug = {}; passed = -1;
        if (state === 'play') { t0 = now() - t; lastT = t; tick(); return; }
        pos = t; lastT = t;
        if (state === 'end') state = 'pause';
        if (opt && opt.show) {
          devKeys().forEach((dev) => { if (prepared[dev] !== Scene.layoutSig(scn, dev)) prepare(dev); });
          apply(Math.min(t, scn.len - 1));
        }
        emit('time', t); emit('state', state);
      },
      // подправить часы на ходу (звук главный, track.js): без пересылки всего и без пропуска и повтора меток
      nudge(t) {
        if (!scn || state !== 'play') return;
        t = clamp(Math.round(t), 0, scn.len);
        if (t < lastT) passed = Math.max(passed, lastT);
        t0 = now() - t;
      },
      // переслать всё заново контроллеру dev (после обрыва связи или перезагрузки)
      resync(dev) {
        if (!scn || state === 'stop') return;
        prepare(dev); forget(dev);
        apply(Math.min(time(), scn.len - 1));
      },
      setDim(v) { dim = clamp(Math.round(v), 0, 255); if (scn && state !== 'stop') apply(Math.min(time(), scn.len - 1)); },
      // переслать розетки заново (после обрыва связи с розеткой)
      resyncPlugs() { sentPlug = {}; if (scn && state !== 'stop') apply(Math.min(time(), scn.len - 1)); },
      // этап 2: fn(t, scenario) → {zid: {bri, rgb?}} — «живая» яркость и цвет поверх сценария (звук)
      setLiveSource(fn) { liveSource = typeof fn === 'function' ? fn : null; },
      get liveSource() { return liveSource; },
      // частота: такт проигрывателя и живых команд (звук → свет — чаще: 20 и 33 мс)
      setTiming(t) {
        if (t.tickMs) tickMs = Math.max(10, t.tickMs | 0);
        if (t.liveMinMs != null) liveMinMs = Math.max(0, t.liveMinMs | 0);
        if (timer) { stopTimer(); startTimer(); }
      },
      get timing() { return { tickMs, liveMinMs }; },
      tick,
      dispose() { stopTimer(); listeners.length = 0; },
    };
    return api;
  }

  // ---------- сток на контроллеры WLED ----------
  // resolve(devKey) → клиент wled.js (createClient) или null (контроллер не найден / нет связи)
  function segFields(client, look) {
    const E = Scene.EFFECTS[look.fx] || Scene.EFFECTS.solid;
    if (look.fx === 'off' || !look.bri) return { on: false };
    const f = { on: true, bri: look.bri, frz: false, col: [Scene.rgb(look.c[0]), Scene.rgb(look.c[1]), [0, 0, 0]], sx: look.sx, ix: look.ix, pal: 0 };
    if (look.fx === 'wled') { f.fx = client.effectIndex(look.wfx, 0); f.pal = look.pal || 0; }
    else if (E.engine === 'wled') f.fx = client.effectIndex(E.wled, E.fb);
    else f.fx = 0; // 'live', 'leds' — «Solid», дальше яркость / картинка от браузера
    return f;
  }
  function createWledSink(resolve, o) {
    o = o || {};
    const segOf = {}; // zid → номер сегмента
    const sink = {
      prepare(dev, zones) {
        const c = resolve(dev);
        zones.forEach((z, i) => { segOf[z.id] = i; });
        if (!c) return null;
        // на ленте чужой живой поток (музыка с другого устройства) — последняя команда выигрывает
        return c.layout(zones.map((z) => ({ start: z.start, stop: z.stop, fields: { n: String(z.name || '').slice(0, 32) } })), o.lor && o.lor() != null ? { lor: o.lor() } : c.info && c.info.live ? { lor: 1 } : undefined);
      },
      looks(dev, list) {
        const c = resolve(dev);
        if (!c) return null;
        const groups = {};
        const pix = [];
        list.forEach((x) => {
          const id = segOf[x.zone.id] != null ? segOf[x.zone.id] : 0;
          const tt = Math.min(65535, Math.round((x.tt || 0) / 100));
          (groups[tt] = groups[tt] || []).push(Object.assign({ id }, segFields(c, x.look)));
          if (x.look.fx === 'gradfix' && x.look.bri) pix.push([id, Render.fxColors(x.look, x.zone.stop - x.zone.start, 0, 0)]);
        });
        const ps = Object.keys(groups).map((tt) => c.send({ on: true, tt: +tt, seg: groups[tt] }));
        pix.forEach(([id, cols]) => ps.push(c.sendPixels(id, cols)));
        return Promise.all(ps);
      },
      // живые команды — по каналу живых команд (WebSocket, С-34), если он открыт; иначе обычной очередью
      live(dev, zone, bri, rgb) {
        const c = resolve(dev);
        if (!c) return null;
        const id = segOf[zone.id] != null ? segOf[zone.id] : 0;
        const seg = bri ? { id, on: true, bri } : { id, on: false };
        if (bri && rgb) seg.col = [rgb];
        const patch = { tt: 0, seg: [seg] };
        return c.live ? c.live(patch) : c.send(patch);
      },
      // все зоны контроллера одной командой (звук → свет: десятки команд в секунду)
      liveMany(dev, list) {
        const c = resolve(dev);
        if (!c) return null;
        const seg = list.map((x) => {
          const id = segOf[x.zone.id] != null ? segOf[x.zone.id] : 0;
          const g = x.bri ? { id, on: true, bri: x.bri } : { id, on: false };
          if (x.bri && x.rgb) g.col = [x.rgb];
          return g;
        });
        const patch = { tt: 0, seg };
        return c.live ? c.live(patch) : c.send(patch);
      },
      plug(key, on) { return o.plug ? o.plug(key, on) : null; },
      master(dev, bri, ttMs) {
        const c = resolve(dev);
        if (!c) return null;
        const tt = Math.min(65535, Math.round((ttMs || 0) / 100));
        return c.send(bri ? { on: true, bri, tt } : { on: false, tt });
      },
      blackout(dev) {
        const c = resolve(dev);
        if (!c) return null;
        return c.send({ on: false, tt: o.blackoutTt == null ? 5 : o.blackoutTt });
      },
    };
    return sink;
  }

  const Player = { createPlayer, createWledSink, segFields };
  if (typeof module !== 'undefined' && module.exports) module.exports = Player;
  else root.Player = Player;
})(typeof globalThis !== 'undefined' ? globalThis : this);
