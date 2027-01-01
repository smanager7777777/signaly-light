/*
 * stream.js — картинка по отдельным светодиодам прямо на ленту: поток WLED по UDP, 40–60 кадров/с. Без DOM.
 * Подключение: после wled.js; window.Stream / require('./stream.js').
 *
 * Проверено по исходникам WLED 0.15.1 (udp.cpp, e131.cpp, json.cpp):
 *   DRGB, порт 21324:  [2, таймаут с, R, G, B, …] — до 490 светодиодов, показ сразу; таймаут 0 — выйти из потока;
 *   DDP, порт 4048:    заголовок 10 байт + RGB, до 480 в пакете; показ — по флагу «последний» (без разрыва кадра), не чаще 15 мс;
 *   DNRGB не берём: WLED показывает ленту после каждого куска — кадр рвётся.
 *   Поток идёт поверх обычного состояния (цвет, эффект, участки) и ничего в нём не меняет: замолчал — через таймаут
 *   лента сама вернётся к нему. Яркость контроллера (bri) действует и на поток.
 *   "lor": 1 в /json/state — «живой поток не показывать», пока он не кончится: этим аварийные кнопки берут верх
 *   над потоком с любого устройства. Перед пуском потока — "lor": 0.
 *   Гамма: для потока WLED её не применяет (if.live."no-gc", по умолчанию true) — считаем сами: движок даёт линейный свет,
 *   светодиод линейный; если в контроллере гамма для потока включена — посылаем обратную.
 *
 * createStream({udp(ip, port, bytes), client, ip, count, long — самый длинный выход, fps, now, onState}) — один контроллер.
 *   start() → {ok, via: 'udp'|'ws', why}; push(rgb Float32Array 0…1 линейный, 3·count); stop({restore}); stat().
 *   Нет UDP (браузер, приём выключен, контроллер не ответил, что поток принят) — запасной путь: усреднение по кускам ленты → WebSocket.
 *   soft: true — ненадолго поверх обычного света (overlay.js): состояние контроллера не трогать (погашенную ленту WLED сам зажигает на время потока и гасит после),
 *   запасного пути нет; cfg — настройки приёма, если уже известны. push(rgb, true) — послать кадр, не считая частоты; stop({hand: true}) — замолчать, не выходя из потока.
 */
(function (root) {
  'use strict';
  const Wled = root.Wled || (typeof require === 'function' ? require('./wled.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const PORT_RT = 21324, PORT_DDP = 4048, MAX_DRGB = 490, MAX_DDP = 480, TIMEOUT_S = 2;

  function drgb(px, n, timeout) {
    const b = new Uint8Array(2 + n * 3);
    b[0] = 2; b[1] = timeout == null ? TIMEOUT_S : timeout;
    b.set(px.subarray(0, n * 3), 2);
    return b;
  }
  const bye = () => new Uint8Array([2, 0]); // таймаут 0 — WLED сразу выходит из потока
  // DDP: версия 1, флаг PUSH — у последнего куска; тип 0x0B — RGB по 8 бит; назначение 1 — лента
  function ddp(px, n, seq) {
    const out = [];
    for (let a = 0; a < n; a += MAX_DDP) {
      const k = Math.min(MAX_DDP, n - a), b = new Uint8Array(10 + k * 3), off = a * 3, len = k * 3;
      b[0] = 0x40 | (a + k >= n ? 1 : 0); b[1] = seq & 15; b[2] = 0x0B; b[3] = 1;
      b[4] = off >>> 24; b[5] = (off >> 16) & 255; b[6] = (off >> 8) & 255; b[7] = off & 255; b[8] = len >> 8; b[9] = len & 255;
      b.set(px.subarray(off, off + len), 10);
      out.push(b);
    }
    return out;
  }
  // сколько кадров в секунду лента вообще успевает: 30 мкс на светодиод + запас контроллеру
  // выходов несколько — они светят одновременно: время кадра — по самому длинному (long), а разобрать контроллеру надо всё (48 тысяч светодиодов в секунду — с запасом)
  const maxFps = (n, long) => clamp(Math.floor(Math.min(1000 / ((long || n) * 0.03 + 5), long && long < n ? 48000 / n : 60)), 15, 60);

  // линейный свет 0…1 → байты. Остаток округления переносится в следующий кадр (дрожание во времени):
  // медленное затухание у самого низа не идёт ступеньками. gamma — если контроллер сам применит гамму (тогда обратная).
  function createPacker(n) {
    const err = new Float32Array(n * 3), out = new Uint8Array(n * 3);
    let gamma = 1;
    return {
      setGamma(g) { gamma = g || 1; },
      pack(rgb, keepErr) {
        for (let i = 0; i < out.length; i++) {
          let v = clamp(rgb[i] || 0, 0, 1);
          if (gamma !== 1) v = Math.pow(v, 1 / gamma);
          v *= 255;
          if (v < 0.02) { err[i] = 0; out[i] = 0; continue; }
          const w = v + (keepErr === false ? 0 : err[i]), q = clamp(Math.round(w), 0, 255);
          // дрожание — только в самом низу (там ступенька видна); выше — обычное округление, без ряби
          err[i] = v < 24 ? clamp(w - q, -1, 1) : 0;
          out[i] = q;
        }
        return out;
      },
    };
  }
  // линейный цвет → 0…255 для экрана и для обычных команд WLED (sRGB)
  const toSrgb = (v) => Math.round(255 * Math.pow(clamp(v, 0, 1), 1 / 2.2));

  // o: {udp, client (wled.js), ip, count, fps, now, wait, onState(текст), noUdp, parts}
  function createStream(o) {
    const now = o.now || (() => Date.now()), wait = o.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const ip = String(o.ip || '').replace(/:\d+$/, ''), n = o.count | 0, parts = clamp(o.parts || Math.min(16, Math.ceil(n / 8)), 1, 32);
    const packer = createPacker(n);
    let on = false, via = '', why = '', seq = 0, lastAt = -1e9, sent = 0, t0 = 0, fps = Math.min(o.fps || 60, maxFps(n, o.long)), errs = 0, gen = 0, wsAt = -1e9, layoutDone = false, pushed = 0, wasOff = false;
    const say = () => { if (o.onState) o.onState({ on, via, why }); };
    function put(bytes, port) {
      try { const p = o.udp(ip, port, bytes); if (p && p.catch) p.catch(() => { errs++; }); } catch (e) { errs++; }
    }
    function send(px) {
      if (n <= MAX_DRGB) put(drgb(px, n), PORT_RT);
      else { seq = (seq % 15) + 1; ddp(px, n, seq).forEach((b) => put(b, PORT_DDP)); }
      sent++;
    }
    async function start() {
      const g = ++gen;
      on = true; why = ''; sent = 0; errs = 0; pushed = 0; t0 = now(); lastAt = -1e9;
      let udpOk = !!o.udp && !o.noUdp;
      if (!o.udp) why = 'здесь нет прямого потока (браузер)';
      if (udpOk) {
        // настройки приёма: выключен «Receive UDP realtime» — WLED молча выбросит поток
        const live = o.cfg || await o.client.liveCfg().catch(() => null);
        if (g !== gen) return { ok: false };
        if (live && live.en === false) { udpOk = false; why = 'в контроллере выключен приём потока (Sync settings → Receive UDP realtime)'; }
        if (live && live['no-gc'] === false) packer.setGamma(2.8); else packer.setGamma(1);
      }
      if (o.soft) {
        if (!udpOk) { on = false; return { ok: false, why }; }
        if (o.client.state && o.client.state.lor) { await o.client.send({ lor: 0 }).catch(() => {}); if (g !== gen) return { ok: false }; } // старый запрет, аварийного света уже нет
        via = 'udp'; say();
        for (let k = 0; k < 3; k++) {
          await wait(300); if (g !== gen) return { ok: true, via };
          const inf = await o.client.getInfo(1500).catch(() => null); if (g !== gen || (inf && inf.live)) return { ok: true, via };
        }
        why = 'контроллер не показал поток'; return { ok: false, why };
      }
      if (udpOk) {
        const st = o.client.state || await o.client.getState().catch(() => null); if (g !== gen) return { ok: false };
        wasOff = !!st && st.on === false; // лента была погашена — после показа погасить снова
        // включить ленту и снять прежний запрет потока; яркость и цвет оператора не трогаем
        await o.client.send({ on: true, lor: 0, tt: 0 }).catch(() => {});
        if (g !== gen) return { ok: false };
        via = 'udp'; say();
        // проверить, что контроллер действительно показывает поток
        for (let k = 0; k < 3; k++) {
          send(last || new Uint8Array(n * 3));
          await wait(250);
          if (g !== gen) return { ok: false };
          const inf = await o.client.getInfo(1500).catch(() => null);
          if (g !== gen) return { ok: false };
          if (inf && inf.live) return { ok: true, via };
        }
        why = 'контроллер не показал поток — запасной канал';
        put(bye(), PORT_RT);
      }
      via = 'ws'; fps = Math.min(o.fps || 60, 30); say();
      return { ok: true, via, why };
    }
    let last = null;
    async function layout() {
      layoutDone = true;
      const seg = [];
      for (let k = 0; k < parts; k++) { const a = Math.floor((n * k) / parts), b = Math.floor((n * (k + 1)) / parts); if (b > a) seg.push({ start: a, stop: b, fields: { on: true, bri: 255, fx: 0, frz: false } }); }
      try { await o.client.layout(seg, { on: true, tt: 0 }); } catch (e) { layoutDone = false; }
    }
    function pushWs(rgb) {
      if (!layoutDone) { layout(); return; }
      const seg = [];
      for (let k = 0, id = 0; k < parts; k++) {
        const a = Math.floor((n * k) / parts), b = Math.floor((n * (k + 1)) / parts);
        if (b <= a) continue;
        const c = [0, 0, 0];
        for (let i = a; i < b; i++) for (let j = 0; j < 3; j++) c[j] += rgb[i * 3 + j];
        seg.push({ id: id++, on: true, bri: 255, col: [c.map((v) => toSrgb(v / (b - a)))] });
      }
      o.client.live({ tt: 0, seg });
      sent++;
    }
    return {
      start,
      get on() { return on; }, get via() { return via; }, get fps() { return fps; }, count: n,
      // кадр; лишние (чаще fps) пропускаются. → послан ли
      push(rgb, force) {
        if (!on || !via) return false;
        const t = now();
        if (!force && t - lastAt < 1000 / fps - 3) return false;
        lastAt = t; pushed++;
        if (via === 'udp') { last = packer.pack(rgb, force ? false : undefined); send(last); } else if (t - wsAt >= 33) { wsAt = t; pushWs(rgb); }
        return true;
      },
      // конец показа: лента сразу возвращается к обычному управлению
      stop(o2) {
        if (!on) return Promise.resolve();
        gen++; on = false;
        const was = via; via = ''; layoutDone = false; say();
        if (was !== 'udp' || (o2 && o2.hand)) return Promise.resolve();
        put(bye(), PORT_RT); put(bye(), PORT_RT); // UDP может потеряться — дважды, и ещё раз командой
        return o2 && o2.quiet ? Promise.resolve() : o.client.send(wasOff ? { live: false, on: false, tt: 0 } : { live: false }).catch(() => {});
      },
      // кто-то нажал аварийную кнопку на другом устройстве: контроллер показывает не наш поток
      overridden: (st) => !!(on && via === 'udp' && st && st.lor),
      stat() { const s = Math.max(0.001, (now() - t0) / 1000); return { via, why, sent, errs, fps: Math.round((sent / s) * 10) / 10 }; },
    };
  }

  const Stream = { PORT_RT, PORT_DDP, MAX_DRGB, MAX_DDP, drgb, ddp, bye, maxFps, createPacker, createStream, toSrgb };
  if (typeof module !== 'undefined' && module.exports) module.exports = Stream;
  else root.Stream = Stream;
})(typeof globalThis !== 'undefined' ? globalThis : this);
