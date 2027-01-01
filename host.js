/*
 * host.js — «где открыта страница»: программа для Windows (Electron, windows/preload.js), приложение Android
 * (Capacitor, плагин Svet) или обычный браузер. Страницы и ядро говорят только с window.Host.
 * Подключение — первым из модулей. В браузере Host.app = false: всё работает как раньше, без поиска и пакетов по Wi-Fi.
 */
(function (root) {
  'use strict';
  // редактор на телефоне открыт поверх пульта (iframe) — мост у родительской страницы
  let top = root;
  try { if (root.parent && root.parent !== root && root.parent.Host && root.parent.Host.app) top = root.parent; } catch (e) { top = root; }
  if (top !== root) { root.Host = top.Host; return; }

  const el = root.SvetNative || null;
  // окно спрятано или свёрнуто — картинку не рисовать (С-190): кадры ждут в очереди и продолжаются, когда окно вернулось. Свет, звук, слушание и связь идут по таймерам и от кадров не зависят
  if (el && el.onSeen && root.requestAnimationFrame) {
    const raf = root.requestAnimationFrame.bind(root), caf = root.cancelAnimationFrame.bind(root), line = new Map(); let seen = true, n = 0;
    root.requestAnimationFrame = (f) => { if (seen) return raf(f); line.set(--n, f); return n; }; root.cancelAnimationFrame = (id) => { if (id < 0) line.delete(id); else caf(id); };
    el.onSeen((v) => { if (seen === !!v) return; seen = !!v; if (seen) { const l = [...line.values()]; line.clear(); l.forEach((f) => raf(f)); } }); root.__seen = () => seen;
  }
  // ноутбук от батареи (Host.battery): картинка на «Музыке» — вдвое реже (С-225)
  let battery = false; if (el && el.onPower) el.onPower((x) => { battery = !!(x && x.battery); });
  const cap = root.Capacitor && root.Capacitor.isNativePlatform && root.Capacitor.isNativePlatform() ? root.Capacitor : null;
  const kind = el ? 'windows' : cap ? 'android' : 'web';
  const P = cap ? (cap.registerPlugin ? cap.registerPlugin('Svet') : cap.Plugins.Svet) : null;
  const store = { getItem: (k) => root.localStorage.getItem(k), setItem: (k, v) => root.localStorage.setItem(k, v), removeItem: (k) => root.localStorage.removeItem(k) };
  const libSubs = [], busSubs = [];
  let chan = null, aiProgress = null; if (el && el.onAi) el.onAi((x) => { if (aiProgress) aiProgress(x.p, x.w, x.gpu); });
  if (!el && !cap && root.BroadcastChannel) { try { chan = new root.BroadcastChannel('svet'); chan.onmessage = (e) => busSubs.slice().forEach((s) => s.fn(e.data)); } catch (e) { chan = null; } }

  // двоичное ↔ base64 кусками (мост Capacitor передаёт только текст)
  function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return root.btoa(s); }

  // ответ, похожий на Response: ровно то, чем пользуются модули
  function reply(r) { const t = r.body == null ? '' : r.body; return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => t, json: async () => JSON.parse(t) }; }
  async function capHttp(url, init) {
    init = init || {};
    const h = Object.assign({}, init.headers || {});
    let body = init.body == null ? '' : init.body, bin = false;
    if (typeof body !== 'string') { // FormData (запись файла в контроллер)
      const q = new Response(body); h['Content-Type'] = q.headers.get('Content-Type');
      body = b64(new Uint8Array(await q.arrayBuffer())); bin = true;
    }
    const sig = init.signal;
    if (sig && sig.aborted) throw new DOMException('Aborted', 'AbortError');
    const p = P.http({ url: String(url), method: init.method || 'GET', headers: h, body, bin, timeout: 8000 });
    const ab = new Promise((res, rej) => { if (sig) sig.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true }); });
    return reply(await Promise.race([p, ab]));
  }

  // запросы контроллеру на телефоне: обычный fetch; если WebView не пускает в локальную сеть — через плагин
  let lanVia = '';
  async function lan(url, init) {
    if (lanVia === 'native') return capHttp(url, init);
    try { const r = await root.fetch(url, init); lanVia = 'web'; return r; }
    catch (e) {
      if (lanVia === 'web' || (e && e.name === 'AbortError')) throw e;
      const r = await capHttp(url, init);
      lanVia = 'native';
      return r;
    }
  }

  const Host = {
    b64, kind, get battery() { return battery; }, app: kind !== 'web', version: '', name: '', native: P, // native — плагин Android (voice-host.js)
    canCapture: kind !== 'android', canSend: kind === 'windows', canReceive: kind === 'android',
    ready: Promise.resolve(),
    // запрос мимо ограничений браузера (розетки Tasmota); null — обычный fetch
    fetch: cap ? capHttp : null,
    lan: cap ? lan : null,
    mdns: (service, ms) => (el ? el.mdns(service, ms) : cap ? P.mdns({ service, ms }).then((r) => r.list || []) : Promise.resolve([])),
    // поиск перебором адресов — мимо соединений окна (windows/main.js, look); null — обычный fetch
    scanFetch: el && el.look ? async (url, init) => { const s = init && init.signal, gone = new Promise((_, rej) => { if (s) { if (s.aborted) rej(new Error('отменено')); s.addEventListener('abort', () => rej(new Error('время вышло'))); } }), r = await Promise.race([el.look(url, 3000), gone]); if (!r) throw new TypeError('нет ответа'); return { ok: r.s >= 200 && r.s < 300, status: r.s, text: async () => r.t, json: async () => JSON.parse(r.t) }; } : null,
    subnets: () => (el ? el.subnets() : cap ? P.subnets().then((r) => r.list || []) : Promise.resolve([])),
    // хранилище библиотеки: на Windows — файл программы
    storage: el ? {
      getItem: (k) => (k === 'signaly-light.lib' ? el.libGet() : store.getItem(k)),
      setItem: (k, v) => { if (k !== 'signaly-light.lib') { store.setItem(k, v); return; } const e = el.libSet(v); if (e) throw new Error(e); },
      removeItem: store.removeItem,
    } : null,
    onLib(fn) { libSubs.push(fn); },
    // v — экран не гаснет; playing — идёт показ (Android: служба держит приложение и Wi-Fi; Windows: вопрос при закрытии)
    awake(v, playing, keep) { if (el) el.awake(!!v, !!playing, !!keep).catch(() => {}); if (cap) P.awake({ on: !!v, play: !!playing }).catch(() => {}); },
    // сохранить пакет: Windows — окно «Сохранить как» (→ путь), Android — «Сохранить» или «Отправить» (→ '')
    async savePack(name, bytes, how) {
      if (el) return el.savePack(name, bytes);
      if (cap) {
        const step = 768 * 1024;
        for (let i = 0; i < bytes.length || i === 0; i += step) await P.packPart({ name, data: b64(bytes.subarray(i, i + step)), first: i === 0 });
        const r = await P.packDone({ name, how: how || 'save' });
        return r.saved ? (r.where || '') : null;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' })); a.download = name;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      return name;
    },
    // пакет, открытый двойным щелчком / «Открыть в…» / полученный по Wi-Fi: fn({name, bytes, from?})
    onPack(fn) {
      if (el) { el.onPack(fn); el.packReady(); }
      if (cap) {
        const take = async (x) => {
          if (x && x.error) { fn({ name: x.name || '', error: x.error }); return; }
          if (!x || !x.path) return;
          try { const b = new Uint8Array(await (await root.fetch(cap.convertFileSrc(x.path))).arrayBuffer()); P.packUsed({ path: x.path }).catch(() => {}); fn({ name: x.name || '', bytes: b, from: x.from || '' }); }
          catch (e) { fn({ name: x.name || '', error: e.message || String(e) }); }
        };
        P.addListener('pack', take);
      }
    },
    // раздать на телефон (Windows)
    sendFind: () => el.sendFind(),
    sendTo: (to, bytes, name) => el.sendTo(to, bytes, name),
    onSendProgress(fn) { if (el) el.onSendProgress(fn); },
    // получить с компьютера (Android)
    receive: (v) => (v ? P.receiveStart() : P.receiveStop()),
    autostart: (v) => (el ? el.autostart(v) : Promise.resolve(null)),
    // живой поток на ленту (stream.js): пакет UDP контроллеру; null — здесь нельзя (браузер)
    udp: el && el.udp ? (ip, port, bytes) => el.udp(ip, port, bytes) : cap ? (ip, port, bytes) => { P.udp({ ip, port, data: b64(bytes) }); } : null,
    // нейросетевой разбор трека (music-ai.js): отдельный процесс программы
    spend: el && el.spend ? (cmd, a) => el.spend(cmd, a) : null,
    ai: el && el.ai ? { info: () => el.ai('info'), run: (a, fn) => { aiProgress = fn; return el.ai('run', a).finally(() => { aiProgress = null; }); }, stop: () => el.ai('stop'), gpu: (fn) => { aiProgress = fn; return el.ai('gpu').finally(() => { aiProgress = null; }); }, onGpu: (f) => { if (el.onGpu) el.onGpu(f); } } : null,
    // треки с телефона: {state(), on(fn)}; score(fn) — программа спрашивает страницу, разобран ли трек здесь
    phone: el && el.phone ? { state: () => el.phone(), on: (f) => el.onPhone(f) } : null,
    onScore(fn) { if (el && el.onScore) el.onScore((x) => { Promise.resolve(fn(x.key)).then((t) => el.scoreIs(x.id, t || null), () => el.scoreIs(x.id, null)); }); },
    // файлы моделей (models-ui.js): подключённые, найденные в «Загрузках», выбрать и подключить
    models: el && el.models ? { list: () => el.models('list'), found: () => el.models('found'), pick: () => el.models('pick'), install: (p) => el.models('install', p), remove: (id) => el.models('remove', id), page: (u) => el.models('page', u), onProgress: (f) => el.onModels(f) }
      : cap ? { list: () => P.models({ cmd: 'list' }).then((r) => r.list || []), pick: () => P.models({ cmd: 'pick' }).then((r) => (r.none ? null : r)), remove: (id) => P.models({ cmd: 'remove', id }), page: (url) => P.models({ cmd: 'page', url }), onProgress: (f) => P.addListener('models', (x) => f(x.v)), onDone: (f) => P.addListener('modelsDone', f) } : null, // onDone — файл открыли прямо из «Загрузок»
    // куда сейчас идёт звук (сдвиг света помнится отдельно для каждого вывода); '' — узнать нельзя
    audioOut: cap ? () => P.audioOut().then((r) => r.name || '').catch(() => '') : null,
    // сообщения между пультом, редактором и «Музыкой»: {type: 'stop' (аварийная кнопка), 'take' (начался другой показ), 'music' (изменились наборы)}
    bus(msg, from) { busSubs.slice().forEach((s) => { if (s.who !== from) { try { s.fn(msg); } catch (e) { /* чужая ошибка */ } } }); if (el && el.bus) el.bus(msg); else if (chan) chan.postMessage(msg); },
    onBus(fn, who) { busSubs.push({ fn, who }); },
    // игровой режим: на компьютере — мозг программы (windows/game-host.js), на телефоне — пульт мастера: ноутбуки подключаются сами (GameLink.java), в браузере — нет
    //   {kind, get() → состояние (game.js, view) | null, pcs() → [{id, name, st}], on(fn), cmd(имя, значение, id ноутбука — на телефоне; '*' — всем) → Promise, bar() → почему лентой сейчас нельзя управлять отсюда}
    game: el && el.game ? (() => { let v = null; const subs = []; el.onGame((x) => { v = x; subs.slice().forEach((f) => f(v)); }); const g = { kind: 'pc', get: () => v, pcs: () => [], on(f) { subs.push(f); if (v) f(v); return () => { subs.splice(subs.indexOf(f), 1); }; }, cmd: async (c, a) => el.game(c, a), bar: () => (v && v.bar) || '' }; el.game('get').then((x) => { if (!v) { v = x; subs.slice().forEach((f) => f(v)); } }).catch(() => {}); return g; })()
      : cap ? (() => {
        let l = [], going = false; const subs = [], take = (r) => { l = ((r && r.list) || []).map((t) => { const i = t.indexOf('\t'); try { const st = JSON.parse(t.slice(i + 1)); return { id: t.slice(0, i), name: st.name, st }; } catch (e) { return null; } }).filter(Boolean); subs.slice().forEach((f) => f(g.get())); }, ask = async () => { try { take(await P.game({ cmd: 'list' })); } catch (e) { /* ноутбуков не видно */ } };
        const best = () => l.find((x) => x.st.on && x.st.mine) || l.find((x) => x.st.on) || l[0] || null;
        const g = { kind: 'phone', get: () => (best() || { st: null }).st, pcs: () => l, on(f) { if (!going) { going = true; P.addListener('game', ask); setInterval(ask, 4000); ask(); } subs.push(f); f(g.get()); return () => { subs.splice(subs.indexOf(f), 1); }; }, bar() { const b = best(); return b && b.st.on && b.st.mine ? 'Светом игры управляет ноутбук «' + b.name + '». Пульт мастера — кнопка «Игра».' : ''; },
          cmd: async (c, a, id) => { /* async: сбой моста — отказ обещания, а не ошибка посреди аварийной кнопки */ const b = best(), to = id === '*' ? '' : id || (b && b.id); if (to == null) return Promise.reject(new Error('Ноутбук с программой «Свет» не найден')); return P.game({ cmd: 'send', id: to, q: JSON.stringify({ cmd: c, a }) }).then((r) => { take(r); if (!r.ok && id !== '*') throw new Error('Ноутбук не на связи'); return true; }); } }; return g;
      })() : null,
    // редактор: Windows — отдельное окно; Android — поверх пульта (сценарий не прерывается)
    openPage(page) { if (el) el.open(page); },
  };
  if (el) { Host.ready = el.info().then((i) => { Host.version = i.version; Host.name = i.name; }); el.onLib(() => libSubs.forEach((f) => f())); }
  if (el && el.onBus) el.onBus((m) => busSubs.slice().forEach((s) => s.fn(m)));
  if (cap) Host.ready = P.info().then((i) => { Host.version = i.version; Host.name = i.name; }).catch(() => {});
  root.Host = Host;
})(typeof globalThis !== 'undefined' ? globalThis : this);
