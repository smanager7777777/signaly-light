/*
 * plug.js — умные розетки по локальному HTTP (Wi-Fi, без облака). Без DOM: переносится целиком.
 * Подключение: <script src="plug.js"></script> → window.Plug; в Node — require('./plug.js').
 *
 * Поддержано (С-29): Shelly Gen2+ (Plus/Pro/Gen3/Gen4: HTTP RPC), Shelly Gen1 (/relay), Tasmota (/cm).
 * Все команды — GET без своих заголовков («простой» запрос: браузер не спрашивает разрешения заранее).
 *   Shelly Gen2: /rpc/Shelly.GetDeviceInfo · /rpc/Switch.GetStatus?id=K → {output} · /rpc/Switch.Set?id=K&on=true
 *   Shelly Gen1: /shelly → {type} · /relay/K → {ison} · /relay/K?turn=on
 *   Tasmota:     /cm?cmnd=Status → {Status:{…}} · /cm?cmnd=Power<K+1> On → {"POWER1":"ON"} или {"POWER":"ON"}
 * Если розетка не разрешает чтение со страницы (Tasmota без команды «CORS *»), включение и выключение
 * всё равно уходят «вслепую» (fetch mode 'no-cors'), состояние — «неизвестно».
 * Облачные розетки (Tuya, Smart Life, Яндекс) из браузера напрямую не управляются.
 */
(function (root) {
  'use strict';
  const KINDS = { shelly2: 'Shelly (Gen2+)', shelly1: 'Shelly (Gen1)', tasmota: 'Tasmota' };
  const normHost = (s) => String(s || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');

  // одна розетка; kind: 'auto' | 'shelly2' | 'shelly1' | 'tasmota'; ch — номер канала (с 0)
  function createPlug(host, o) {
    o = o || {};
    const fetchFn = o.fetch || ((u, init) => root.fetch(u, init));
    const timeout = o.timeout || 3000;
    const base = 'http://' + normHost(host);
    const ch = Math.max(0, Math.min(7, o.ch | 0));
    let kind = KINDS[o.kind] ? o.kind : 'auto';
    let on = null, name = '', blind = false, chain = Promise.resolve();

    async function get(path, init) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tm = setTimeout(() => ctrl && ctrl.abort(), timeout);
      try {
        const r = await fetchFn(base + path, Object.assign({}, init, ctrl ? { signal: ctrl.signal } : {}));
        if (init && init.mode === 'no-cors') return null;
        if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
        return await r.json();
      } finally { clearTimeout(tm); }
    }
    async function detect() {
      if (kind !== 'auto') return kind;
      try { const j = await get('/rpc/Shelly.GetDeviceInfo'); if (j && (j.gen >= 2 || j.id)) { kind = 'shelly2'; name = j.name || j.id || ''; return kind; } } catch (e) { /* дальше */ }
      try { const j = await get('/shelly'); if (j && j.type) { kind = 'shelly1'; name = j.name || j.type; return kind; } } catch (e) { /* дальше */ }
      const j = await get('/cm?cmnd=Status');
      if (j && j.Status) { kind = 'tasmota'; name = (Array.isArray(j.Status.FriendlyName) ? j.Status.FriendlyName[0] : j.Status.DeviceName) || ''; return kind; }
      throw new Error('не розетка Shelly/Tasmota');
    }
    const pw = () => 'Power' + (ch + 1);
    function readOn(j) {
      if (!j) return null;
      if (kind === 'shelly2') return typeof j.output === 'boolean' ? j.output : null;
      if (kind === 'shelly1') return typeof j.ison === 'boolean' ? j.ison : null;
      const v = j['POWER' + (ch + 1)] != null ? j['POWER' + (ch + 1)] : j.POWER;
      return v == null ? null : String(v).toUpperCase() === 'ON';
    }
    async function state() {
      await detect();
      const j = kind === 'shelly2' ? await get('/rpc/Switch.GetStatus?id=' + ch)
        : kind === 'shelly1' ? await get('/relay/' + ch) : await get('/cm?cmnd=' + pw());
      on = readOn(j); blind = false;
      return on;
    }
    function cmdPath(v) {
      if (kind === 'shelly2') return '/rpc/Switch.Set?id=' + ch + '&on=' + (v ? 'true' : 'false');
      if (kind === 'shelly1') return '/relay/' + ch + '?turn=' + (v ? 'on' : 'off');
      return '/cm?cmnd=' + pw() + '%20' + (v ? 'On' : 'Off');
    }
    async function doSet(v) {
      v = !!v;
      try {
        await detect();
        const j = await get(cmdPath(v));
        if (kind === 'shelly2') on = v; else { const r = readOn(j); on = r == null ? v : r; }
        blind = false;
      } catch (e) {
        if (kind === 'auto' || e.status) throw e;
        // чтение запрещено (CORS) — команда уходит без ответа
        await get(cmdPath(v), { mode: 'no-cors' });
        on = v; blind = true;
      }
      return on;
    }
    // команды одной розетке — по очереди (последняя выигрывает по смыслу: каждая ждёт предыдущую)
    function set(v) { const p = chain.then(() => doSet(v)); chain = p.catch(() => {}); return p; }
    return {
      get host() { return normHost(host); },
      get kind() { return kind; },
      get on() { return on; },
      get name() { return name; },
      get blind() { return blind; },
      ch, detect, state, set,
      toggle() { return set(!on); },
    };
  }

  // список розеток оператора (хранится в браузере); опрос раз в pollMs
  function createPlugs(o) {
    o = o || {};
    const store = o.store || { get: (k, d) => d, set: () => {} };
    const pollMs = o.pollMs || 5000;
    let fetchImpl = o.fetch || null, timer = null, list = [];
    const listeners = [];
    const emit = (t, d) => listeners.slice().forEach((fn) => { try { fn(t, d); } catch (e) { /* чужая ошибка */ } });
    const mk = (x) => ({ ip: normHost(x.ip), name: x.name || '', kind: KINDS[x.kind] ? x.kind : 'auto', ch: x.ch | 0, off: x.off !== false, em: !!x.em, online: false, client: null, fails: 0 });
    function client(p) {
      if (!p.client) p.client = createPlug(p.ip, { kind: p.kind, ch: p.ch, fetch: fetchImpl || undefined, timeout: o.timeout });
      return p.client;
    }
    const save = () => store.set('plugs', list.map((p) => ({ ip: p.ip, name: p.name, kind: p.kind, ch: p.ch, off: p.off, em: p.em })));
    function load() { const l = store.get('plugs', []); list = (Array.isArray(l) ? l : []).filter((x) => x && x.ip).map(mk); }
    async function check(p) {
      const c = client(p);
      try {
        await c.state();
        if (p.kind === 'auto' && c.kind !== 'auto') { p.kind = c.kind; save(); }
        if (!p.name && c.name) { p.name = c.name; save(); }
        p.fails = 0;
        if (!p.online) { p.online = true; emit('online', p); }
      } catch (e) {
        p.fails++;
        if (c.blind) return; // розетка без чтения: на связи не проверить
        if (p.online && p.fails >= 2) { p.online = false; emit('offline', p); }
      }
      emit('change', p);
    }
    const api = {
      on(fn) { listeners.push(fn); },
      get list() { return list; },
      setFetch(f) { fetchImpl = f; list.forEach((p) => { p.client = null; }); },
      load,
      add(ip, x) {
        ip = normHost(ip);
        if (!ip) return null;
        let p = list.find((q) => q.ip === ip);
        if (!p) { p = mk(Object.assign({ ip }, x)); list.push(p); save(); emit('change', p); }
        check(p);
        return p;
      },
      remove(ip) { list = list.filter((p) => p.ip !== normHost(ip)); save(); emit('change', null); },
      rename(ip, name) { const p = list.find((q) => q.ip === normHost(ip)); if (p) { p.name = name; save(); } },
      setOffAll(ip, v) { const p = list.find((q) => q.ip === normHost(ip)); if (p) { p.off = !!v; save(); } },
      // «аварийное освещение» (С-45, С-60): включается по «Аварийный свет» и быстрым сценам
      setEm(ip, v) { const p = list.find((q) => q.ip === normHost(ip)); if (p) { p.em = !!v; save(); emit('change', p); } },
      setMarked(v) { return Promise.all(list.filter((p) => p.em).map((p) => api.set(p, v))); },
      async set(p, v) {
        try { await client(p).set(v); p.online = true; p.fails = 0; emit('change', p); return true; } catch (e) { p.fails++; emit('change', p); emit('error', { plug: p, error: e }); return false; }
      },
      state: (p) => (p.client ? p.client.on : null),
      blind: (p) => !!(p.client && p.client.blind),
      // розетки сценария [{key, name, ip, ch}] → {key: розетка списка | null}; по IP, потом по имени; неизвестный IP — добавить
      resolve(refs) {
        const out = {};
        (refs || []).forEach((r) => {
          let p = r.ip ? list.find((q) => q.ip === normHost(r.ip) && q.ch === (r.ch | 0)) : null;
          if (!p && r.name) p = list.find((q) => q.name === r.name);
          if (!p && r.ip) p = api.add(r.ip, { name: r.name, ch: r.ch | 0 });
          out[r.key] = p || null;
        });
        return out;
      },
      pollNow() { return Promise.all(list.map(check)); },
      start() { if (!timer) { timer = setInterval(() => list.forEach(check), pollMs); if (timer.unref) timer.unref(); } api.pollNow(); },
      stop() { if (timer) { clearInterval(timer); timer = null; } },
    };
    load();
    return api;
  }

  const Plug = { createPlug, createPlugs, KINDS, normHost };
  if (typeof module !== 'undefined' && module.exports) module.exports = Plug;
  else root.Plug = Plug;
})(typeof globalThis !== 'undefined' ? globalThis : this);
