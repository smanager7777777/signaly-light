/*
 * fleet.js — список контроллеров: подключение, опрос, обрыв и восстановление связи, перезагрузка,
 * сопоставление контроллеров сценария с настоящими, аварийные команды «всем».
 * Без DOM: хранилище {get(k, d), set(k, v)} передаётся снаружи. Подключение: после wled.js;
 * window.Fleet / require('./fleet.js').
 *
 * События on(fn): fn(тип, устройство): 'change' — что-то поменялось (перерисовать);
 * 'online' / 'offline' — связь появилась / пропала; 'reset' — контроллер перезагрузился
 * (WLED забыл участки — проигрыватель раскладывает их заново).
 */
(function (root) {
  'use strict';
  const Wled = root.Wled || (typeof require === 'function' ? require('./wled.js') : null);

  function createFleet(o) {
    o = o || {};
    const store = o.store || { get: (k, d) => d, set: () => {} };
    const pollMs = o.pollMs || 5000;       // опрос живых
    const retryMs = o.retryMs || 3000;     // попытка достучаться до потерянных
    const timeout = o.timeout || 3000;
    const failsToOffline = o.failsToOffline || 2;
    let fetchImpl = o.fetch || null;
    let devs = [], timer = null;
    const listeners = [];
    const emit = (type, d) => listeners.slice().forEach((fn) => { try { fn(type, d); } catch (e) { /* чужая ошибка */ } });
    const opts = () => (fetchImpl ? { fetch: fetchImpl } : {});

    function mk(ip, name, sel, mac) {
      return { ip: Wled.normHost(ip), name: name || '', sel: !!sel, mac: mac || '', client: null, online: false, busy: false, fails: 0, uptime: null, want: false, lastOk: 0 };
    }
    function client(d) { if (!d.client) d.client = Wled.createClient(d.ip, Object.assign({ timeout }, opts())); return d.client; }
    function save() { store.set('devices', devs.map((d) => ({ ip: d.ip, name: d.name || '', sel: !!d.sel, mac: d.mac || '' }))); }
    function load() {
      let l = store.get('devices', null);
      if (!Array.isArray(l)) { const h = store.get('host', ''); l = h ? [{ ip: h, sel: true }] : []; } // список этапа 1
      devs = l.filter((x) => x && x.ip).map((x) => mk(x.ip, x.name, x.sel, x.mac));
    }
    function setOnline(d, v) {
      if (d.online === v) return;
      d.online = v;
      emit(v ? 'online' : 'offline', d);
    }
    function sawUptime(d, info) {
      const up = info && typeof info.uptime === 'number' ? info.uptime : null;
      const reboot = up != null && d.uptime != null && up < d.uptime;
      if (up != null) d.uptime = up;
      return reboot;
    }

    // контроллер узнаётся по MAC: по этому IP ответил другой (роутер раздал адреса заново)?
    function sameBox(d, info) {
      const mac = String(info.mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
      if (!mac || mac === d.mac) return true;
      if (d.mac && devs.some((x) => x !== d && x.mac === mac)) return false; // это другой из списка — discover.js поменяет адреса
      if (d.mac) d.name = ''; // контроллер заменили на новый
      d.mac = mac; save();
      return true;
    }

    async function connect(d) {
      if (d.busy) return d.online;
      d.busy = true; emit('change', d);
      const gen = d.gen; // адрес сменился, пока ждали ответа (move) — старый ответ не учитывать
      const c = client(d);
      let ok = false, info = null;
      try { info = await c.getInfo(timeout); ok = Wled.isWledInfo(info); } catch (e) { ok = false; }
      if (d.gen !== gen) return d.online;
      if (ok) ok = sameBox(d, info);
      if (ok) {
        await c.loadEffects();
        try { await c.getState(); } catch (e) { /* догонит опрос */ }
        if (d.gen !== gen) return d.online;
        d.fails = 0; d.lastOk = Date.now();
      }
      const reboot = ok && sawUptime(d, info);
      d.busy = false;
      setOnline(d, ok);
      if (reboot) emit('reset', d);
      emit('change', d);
      return ok;
    }

    // живых — раз в pollMs, потерянных (отмеченных или нужных сценарию) — раз в retryMs
    async function pollOne(d, hold, now) {
      if (d.busy || (d.client && !d.client.idle) || (hold && hold(d))) return false;
      if (now - (d.polled || 0) < (d.online ? pollMs : retryMs) - 20) return false;
      d.polled = Date.now();
      if (!d.online) {
        if (d.sel || d.want) { await connect(d); return true; }
        return false;
      }
      const gen = d.gen;
      try {
        const j = await client(d).getSi(timeout);
        if (d.gen !== gen) return true;
        d.fails = 0; d.lastOk = Date.now();
        if (sawUptime(d, j && j.info)) emit('reset', d);
      } catch (e) {
        if (d.gen !== gen) return true;
        d.fails++;
        if (d.fails >= failsToOffline) setOnline(d, false);
      }
      return true;
    }
    let hold = null;
    // force — не ждать своей очереди (проверки, кнопка «обновить»)
    async function poll(force) {
      const now = force ? Infinity : Date.now();
      const r = await Promise.all(devs.map((d) => pollOne(d, hold, now)));
      if (r.some(Boolean)) emit('change', null); // опросили кого-то — перерисовать
    }

    const api = {
      get devices() { return devs; },
      get fetch() { return fetchImpl; },
      setFetch(f) { fetchImpl = f; devs.forEach((d) => { d.client = null; }); },
      load() { load(); return devs; },
      save,
      get(ip) { ip = Wled.normHost(ip); return devs.find((d) => d.ip === ip) || null; },
      add(ip, o2) {
        o2 = o2 || {};
        ip = Wled.normHost(ip);
        if (!ip) return null;
        let d = api.get(ip);
        if (!d) { d = mk(ip, o2.name, o2.sel !== false); if (o2.first) devs.unshift(d); else devs.push(d); }
        else if (o2.sel !== false) d.sel = true;
        save(); emit('change', d);
        return d;
      },
      remove(ip) { devs = devs.filter((d) => d.ip !== Wled.normHost(ip)); save(); emit('change', null); },
      // тот же контроллер теперь по другому адресу (узнан по MAC); если адрес занят другим из списка — меняются местами
      move(oldIp, newIp) {
        const d = api.get(oldIp), at = api.get(newIp); newIp = Wled.normHost(newIp);
        if (!d || !newIp || d === at) return d;
        const reset = (x, ip) => { if (x.client && x.client.liveClose) x.client.liveClose(); x.ip = ip; x.client = null; x.uptime = null; x.fails = 0; x.busy = false; x.gen = (x.gen || 0) + 1; setOnline(x, false); };
        const old = d.ip;
        if (at) reset(at, old);
        reset(d, newIp);
        const m = store.get('devmap', {}) || {};
        Object.keys(m).forEach((k) => { if (m[k] === old) m[k] = newIp; else if (at && m[k] === newIp) m[k] = old; });
        store.set('devmap', m);
        save(); emit('moved', d); emit('change', d);
        return d;
      },
      select(ip, v) { const d = api.get(ip); if (!d) return; d.sel = !!v; save(); emit('change', d); if (v && !d.online) connect(d); },
      connect,
      // имя: в браузер и в контроллер (видно со всех телефонов); → true, если контроллер принял
      async rename(ip, name) {
        const d = api.get(ip); if (!d) return false;
        d.name = String(name || '').trim().slice(0, 32); save(); emit('change', d);
        if (!d.online || !d.name) return false;
        try { return await d.client.setName(d.name); } catch (e) { return false; }
      },
      name(d) { return d.name || (d.client && d.client.info && d.client.info.name) || d.ip; },
      selected() { return devs.filter((d) => d.sel); },
      selOnline() { return devs.filter((d) => d.sel && d.online); },
      online() { return devs.filter((d) => d.online); },
      on(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
      // опрос: hold(d) → true — не трогать (держат ползунок)
      start(h) { hold = h || null; api.stop(); timer = setInterval(() => poll(false), 500); },
      stop() { if (timer) { clearInterval(timer); timer = null; } },
      poll,
      // контроллеры сценария → устройства списка: {key: устройство|null}.
      // Порядок: выбор оператора (map) → имя (своё или WLED) → IP → единственный отмеченный.
      resolve(scnDevices) {
        const map = store.get('devmap', {}) || {};
        const out = {};
        const low = (x) => String(x || '').trim().toLowerCase();
        scnDevices.forEach((sd) => {
          let d = map[sd.key] ? api.get(map[sd.key]) : null;
          if (!d && sd.name) d = devs.find((x) => low(x.name) === low(sd.name) || low(x.client && x.client.info && x.client.info.name) === low(sd.name)) || null;
          if (!d && sd.ip) d = api.get(sd.ip);
          out[sd.key] = d;
        });
        const sel = api.selected();
        const free = scnDevices.filter((sd) => !out[sd.key]);
        if (free.length === 1 && scnDevices.length === 1 && sel.length >= 1) out[free[0].key] = sel[0];
        else free.forEach((sd, i) => { const cand = sel.filter((x) => !Object.values(out).includes(x)); if (cand[i]) out[sd.key] = cand[i]; });
        return out;
      },
      setMap(key, ip) { const m = store.get('devmap', {}) || {}; if (ip) m[key] = ip; else delete m[key]; store.set('devmap', m); emit('change', null); },
      getMap() { return Object.assign({}, store.get('devmap', {}) || {}); },
      // одна команда всем устройствам (отмеченным и нужным сценарию), мимо очереди; не прошла —
      // повтор каждые retry мс до tries раз или до следующей рассылки. body(d) → тело или промис.
      broadcast(body, o2) {
        o2 = o2 || {};
        const gen = (api._gen = (api._gen || 0) + 1);
        const list = devs.filter((d) => d.sel || d.want);
        const tries = o2.tries == null ? 20 : o2.tries, retry = o2.retry || 1500;
        return Promise.all(list.map(async (d) => {
          for (let k = 0; k < tries && gen === api._gen; k++) {
            try {
              const c = client(d);
              c.clearQueue();
              await body(d, c);
              if (!d.online) connect(d);
              return { ip: d.ip, ok: true };
            } catch (e) {
              if (k === 0) emit('change', d);
              await new Promise((r) => setTimeout(r, retry));
            }
          }
          return { ip: d.ip, ok: false };
        }));
      },
    };
    return api;
  }

  // тела аварийных команд
  // «Аварийный свет»: вся лента одним участком, цвет rgb, общая яркость bri, без перехода
  function emergencyBody(c, rgb, bri) {
    const n = c.info && c.info.leds ? c.info.leds.count : 0;
    const look = { on: true, bri: 255, fx: 0, frz: false, col: [rgb, [0, 0, 0], [0, 0, 0]] };
    // lor: 1 — если на ленту идёт живой поток (музыка) с любого устройства, контроллер перестаёт его показывать (stream.js)
    if (n) return c.layout([{ start: 0, stop: n, fields: look }], { bri, tt: 0, lor: 1 });
    return c.send({ on: true, bri, tt: 0, lor: 1, seg: look });
  }
  function blackoutBody(c) { return c.send({ on: false, tt: 0, lor: 1 }); }

  const Fleet = { createFleet, emergencyBody, blackoutBody };
  if (typeof module !== 'undefined' && module.exports) module.exports = Fleet;
  else root.Fleet = Fleet;
})(typeof globalThis !== 'undefined' ? globalThis : this);
