/*
 * discover.js — контроллер находится сам, без ввода IP (С-49, С49-У1). Без DOM: переносится целиком.
 * Подключение: после wled.js, plug.js, fleet.js; window.Discover / require('./discover.js').
 *
 * Порядок: (1) mDNS — WLED объявляет себя как _wled._tcp (native.mdns); (2) ничего или не все — перебор подсетей
 * этого устройства (native.subnets) и 4.3.2.1 (собственная сеть WLED). Контроллер узнаётся по MAC (/json/info):
 * роутер дал другой IP — запись в списке переезжает сама, имя и выбор остаются.
 * native: {mdns(service, ms) → [{name, ip, port}], subnets() → ['192.168.1', …]} — host.js (Windows, Android).
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Wled = root.Wled || (req ? req('./wled.js') : null);
  const Plug = root.Plug || (req ? req('./plug.js') : null);
  const macOf = (info) => String((info && info.mac) || '').toLowerCase().replace(/[^0-9a-f]/g, '');

  function createFinder(o) {
    const fleet = o.fleet, native = o.native, store = o.store || { get: (k, d) => d, set: () => {} };
    const now = o.now || (() => Date.now());
    const mdnsMs = o.mdnsMs || 3000, retryMs = o.retryMs == null ? 30000 : o.retryMs, lostMs = o.lostMs == null ? 12000 : o.lostMs;
    let running = null, last = -1e15, timer = null, ctl = null, misses = 0;
    const listeners = [];
    const emit = (t, d) => listeners.slice().forEach((fn) => { try { fn(t, d); } catch (e) { /* чужая ошибка */ } });
    const hidden = () => { const l = store.get('hidden', []); return Array.isArray(l) ? l : []; };
    const sopt = () => (native.scanFetch && !o.fetch ? { fetch: native.scanFetch } : fopt()); // перебор — мимо соединений окна
    const fopt = () => (o.fetch ? { fetch: o.fetch } : fleet.fetch ? { fetch: fleet.fetch } : {});

    // найден контроллер: → 'moved' | 'added' | 'known' | 'hidden'
    function seen(ip, info, manual) {
      const mac = macOf(info), by = mac ? fleet.devices.find((d) => d.mac === mac) : null;
      if (by && by.ip === ip) return 'known';
      if (by) { fleet.move(by.ip, ip); return 'moved'; }
      const at = fleet.get(ip);
      if (at) { if (!at.mac) { at.mac = mac; fleet.save(); } return 'known'; }
      if (mac && hidden().includes(mac)) { if (!manual) return 'hidden'; store.set('hidden', hidden().filter((m) => m !== mac)); }
      const d = fleet.add(ip, { sel: !fleet.selected().length });
      if (!d) return 'known';
      d.mac = mac; fleet.save();
      return 'added';
    }
    const lost = () => fleet.devices.filter((d) => (d.sel || d.want) && !d.online);
    const allFound = () => fleet.selOnline().length > 0 && !lost().length;

    async function doFind(manual) {
      const res = { found: [], added: 0, moved: 0 }, ips = new Set();
      ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const got = (ip, info) => {
        if (ips.has(ip)) return;
        ips.add(ip);
        const how = seen(ip, info, manual);
        res.found.push({ ip, info, how });
        if (how === 'added') res.added++;
        if (how === 'moved') res.moved++;
        const d = fleet.get(ip);
        if (d && !d.online) fleet.connect(d);
        emit('found', { ip, info, how });
      };
      emit('start', { manual });
      try {
        const list = await Promise.resolve(native.mdns('_wled._tcp', mdnsMs)).catch(() => []);
        await Promise.all((list || []).filter((x) => x && x.ip).map(async (x) => { const info = await Wled.probe(x.ip, Object.assign({ timeout: 2500 }, fopt())); if (info) got(x.ip, info); }));
        // mDNS назвал не всех (или промолчал) — перебор подсети
        const missing = lost().some((d) => !ips.has(d.ip));
        if (manual || !res.found.length || missing) {
          const nets = (await Promise.resolve(native.subnets()).catch(() => [])) || [];
          await Wled.scan([...new Set(nets)].slice(0, 6).concat('4.3.2.1'), Object.assign({
            signal: ctl && ctl.signal, concurrency: o.concurrency || (native.scanFetch ? 40 : 24), timeout: o.scanMs || 1500, // в окне брошенные соединения копятся: на телефоне — меньше сразу
            onFound: (x) => got(x.ip, x.info), onProgress: (a, n) => emit('progress', { done: a, total: n }),
          }, sopt()));
        }
      } finally { last = now(); running = null; ctl = null; }
      misses = allFound() || res.found.length ? 0 : misses + 1;
      emit('end', res);
      return res;
    }
    const api = {
      on(fn) { listeners.push(fn); },
      find(opt) { if (!running) running = doFind(!!(opt && opt.manual)); return running; },
      get busy() { return !!running; },
      stop() { if (ctl) ctl.abort(); },
      // контроллер убран из списка вручную — сам не вернётся (вернёт кнопка «Найти»)
      hide(d) { if (d && d.mac) store.set('hidden', [...new Set(hidden().concat(d.mac))].slice(-50)); },
      // следить: никого на связи или нужный контроллер потерян дольше lostMs — искать снова (не чаще retryMs)
      check() {
        if (running || now() - last < retryMs * Math.min(4, 1 + Math.floor(misses / 5)) || allFound()) return false; // долго никого — искать реже
        const l = lost();
        if (l.length && l.every((d) => now() - (d.lastOk || 0) < lostMs)) return false; // только что пропал — сначала обычное переподключение
        api.find();
        return true;
      },
      watch() { if (!timer) { timer = setInterval(api.check, 2000); if (timer.unref) timer.unref(); } if (!allFound()) api.find(); },
      unwatch() { if (timer) { clearInterval(timer); timer = null; } },
    };
    return api;
  }

  // умные розетки в сети: mDNS (_shelly._tcp) и перебор подсети → [{ip, kind, name}]
  async function findPlugs(o) {
    const fetchFn = o.native.scanFetch && !o.mock ? o.native.scanFetch : o.fetch, wide = o.native.scanFetch ? 40 : 24, out = [], seen = new Set();
    const get = async (ip, path) => {
      const c = new AbortController(), tm = setTimeout(() => c.abort(), o.timeout || 1500);
      try { const r = await fetchFn('http://' + ip + path, { signal: c.signal }); if (!r.ok) return { status: r.status }; try { return { json: await r.json() }; } catch (e) { return { status: r.status }; } }
      catch (e) { return null; } finally { clearTimeout(tm); }
    };
    async function probe(ip) {
      if (seen.has(ip)) return;
      seen.add(ip);
      const a = await get(ip, '/shelly'); // есть у всех поколений Shelly
      if (!a) return;                     // адрес молчит — дальше не спрашивать
      let x = null;
      if (a.json && (a.json.gen >= 2 || a.json.app)) x = { ip, kind: 'shelly2', name: a.json.name || a.json.id || '' };
      else if (a.json && a.json.type) x = { ip, kind: 'shelly1', name: a.json.name || a.json.type };
      else {
        const t = await get(ip, '/cm?cmnd=Status'), s = t && t.json && t.json.Status;
        if (s) x = { ip, kind: 'tasmota', name: (Array.isArray(s.FriendlyName) ? s.FriendlyName[0] : s.DeviceName) || '' };
      }
      if (x) { out.push(x); if (o.onFound) o.onFound(x); }
    }
    const md = await Promise.resolve(o.native.mdns('_shelly._tcp', 2500)).catch(() => []);
    await Promise.all((md || []).filter((x) => x && x.ip).map((x) => probe(x.ip)));
    const nets = (await Promise.resolve(o.native.subnets()).catch(() => [])) || [], list = [];
    [...new Set(nets)].slice(0, 6).forEach((n) => { for (let i = 1; i < 255; i++) list.push(n + '.' + i); });
    let k = 0, done = 0;
    await Promise.all(Array.from({ length: wide }, async () => { while (k < list.length) { await probe(list[k++]); done++; if (o.onProgress) o.onProgress(done, list.length); } }));
    return out;
  }

  const Discover = { createFinder, findPlugs, macOf };
  void Plug;
  if (typeof module !== 'undefined' && module.exports) module.exports = Discover;
  else root.Discover = Discover;
})(typeof globalThis !== 'undefined' ? globalThis : this);
