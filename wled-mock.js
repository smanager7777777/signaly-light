/*
 * wled-mock.js — заглушка контроллеров WLED для проверки без железа.
 * light.htm?mock — страница работает с выдуманными контроллерами 192.168.1.50 (60 светодиодов)
 * и 192.168.1.51 (30); первый знает второго через /json/nodes.
 * В Node: require('./wled-mock.js').createMockFetch({hosts, leds: {ip: число}, effects: [...]}).
 * Ведёт себя как WLED в главном: сегменты по id (новый — в конец, stop 0 — удалить, номера
 * сдвигаются), "i" замораживает сегмент и заливает его чёрным, frz: false — размораживает.
 * mockFetch.view(ip) — что горит на ленте: hex или 'fx<номер>' (эффект) по каждому светодиоду.
 * Файлы: POST /upload (FormData) и GET /<имя>; /json/si; mockFetch.setDown(ip, true) — «нет связи»,
 * mockFetch.reboot(ip) — перезагрузка (участки сбрасываются, uptime с нуля).
 * mockFetch.WebSocket — заглушка ws://<IP>/ws (канал живых команд): JSON → состояние, "p" → "pong",
 *   {"lv":true} → двоичные кадры того, что горит (эффект № k — цвет k, 255−k, 7), раз в 40 мс, пока не придёт {"lv":false}; o.noLv — не отвечать;
 * o.outs: {ip: сколько выходов или список длин} — несколько лент на одном контроллере; lent('?lent=4x300') — то же из адреса страницы: 4x300 — один контроллер с четырьмя лентами, 300,300 — два контроллера.
 * o.noWs: [ip] — контроллеры без WebSocket (соединение закрывается). Розетки — o.plugs.
 * mockFetch.udp(ip, порт, байты) — живой поток (DRGB 21324, DDP 4048) как в WLED 0.15: поверх состояния, до таймаута;
 * "lor": 1 — поток не показывать; mockFetch.live(ip) → {on, frames, pixels}; o.noUdp: [ip] — приём выключен.
 */
(function (root) {
  'use strict';
  const EFFECTS = ['Solid', 'Blink', 'Breathe', 'Wipe', 'Wipe Random', 'Random Colors', 'Sweep', 'Dynamic',
    'Colorloop', 'Rainbow', 'Scan', 'Scan Dual', 'Fade', 'Theater', 'Theater Rainbow', 'Running', 'Saw',
    'Twinkle', 'Dissolve', 'Dissolve Rnd', 'Sparkle', 'Sparkle Dark', 'Sparkle+', 'Strobe', 'Strobe Rainbow',
    'Strobe Mega', 'Blink Rainbow', 'Android', 'Chase', 'Chase Random', 'Chase Rainbow', 'Chase Flash',
    'Chase Flash Rnd', 'Rainbow Runner', 'Colorful', 'Traffic Light', 'Sweep Random', 'Chase 2', 'Aurora',
    'Stream', 'Scanner', 'Lighthouse', 'Fireworks', 'Rain', 'Tetrix', 'Fire Flicker', 'Gradient', 'Loading'];
  const hex = (c) => c.map((v) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('').toUpperCase();

  function createMockFetch(o) {
    o = o || {};
    const hosts = o.hosts || ['192.168.1.50'];
    const delay = o.delay == null ? 15 : o.delay;
    const effects = o.effects || EFFECTS;
    const log = [];
    const devices = {};
    hosts.forEach((ip, n) => {
      const count = (o.leds && o.leds[ip]) || 60;
      devices[ip] = {
        info: {
          ver: '0.15.0', vid: 2410270, name: n ? 'WLED-' + (n + 1) : 'WLED-заглушка',
          leds: { count, rgbw: false, cct: false, maxpwr: 850, pwr: 300, maxseg: o.maxseg || 32 },
          wifi: { signal: 76 }, fs: { u: 220, t: 983 }, arch: 'esp32', mac: '00000000000' + n, ip, uptime: 100,
        },
        files: {}, boot: Date.now(), upBase: 100, rt: { mode: '', until: 0, frames: 0, px: new Array(count).fill('000000') },
        live: { en: !(o.noUdp || []).includes(ip), mso: false, 'no-gc': true, timeout: 25 },
        state: { on: true, bri: 128, transition: 7, ps: -1, pl: -1, seg: [newSeg(0, 0, count)] },
        pixels: new Array(count).fill('000000'),
        nodes: o.nodes ? (o.nodes[ip] || []) : hosts.filter((h) => h !== ip),
      };
      devices[ip].state.seg[0].sel = true;
    });
    // выходы контроллера: o.outs[ip] — сколько их, длина поровну, или список длин
    function portsOf(d) { const n = d.info.leds.count, x = (o.outs && o.outs[d.info.ip]) || 1, l = Array.isArray(x) ? x : Array.from({ length: x }, (_, i) => Math.round((i + 1) * n / x) - Math.round(i * n / x)); let at = 0; return l.map((len, i) => { const r = { start: at, len, pin: [[16, 12, 4, 2][i] || 20 + i], order: 0, rev: false, skip: 0, type: 22 }; at += len; return r; }); }
    function newSeg(id, start, stop) {
      return { id, start, stop, len: stop - start, grp: 1, spc: 0, of: 0, on: true, frz: false, bri: 255, cct: 127,
        n: '', col: [[255, 160, 80], [0, 0, 0], [0, 0, 0]], fx: 0, sx: 128, ix: 128, pal: 0, sel: false, rev: false, mi: false };
    }
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    function resp(obj) { return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(obj)) }; }

    function applySeg(d, s, el) {
      const n = d.info.leds.count;
      if (typeof el.start === 'number') s.start = Math.max(0, Math.min(n, el.start));
      if (typeof el.stop === 'number') s.stop = Math.max(0, Math.min(n, el.stop));
      s.len = s.stop - s.start;
      if (el.col) el.col.forEach((c, i) => { if (Array.isArray(c)) s.col[i] = c.slice(0, 3); });
      ['bri', 'fx', 'sx', 'ix', 'pal'].forEach((k) => { if (typeof el[k] === 'number') s[k] = el[k]; });
      if (typeof el.on === 'boolean') s.on = el.on;
      if (typeof el.n === 'string') s.n = el.n;
      if (typeof el.sel === 'boolean') s.sel = el.sel;
      if (el.frz === false) s.frz = false;
      if (Array.isArray(el.i)) {
        if (!s.frz) { s.frz = true; for (let g = s.start; g < s.stop; g++) d.pixels[g] = '000000'; }
        let nums = [], cur = 0;
        const put = (k, h) => { if (k >= 0 && k < s.len) d.pixels[s.start + k] = h; };
        el.i.forEach((x) => {
          if (typeof x === 'number') { nums.push(x); return; }
          const h = Array.isArray(x) ? hex(x) : String(x).toUpperCase();
          if (nums.length >= 2) { for (let k = nums[0]; k < nums[1]; k++) put(k, h); cur = nums[1]; }
          else if (nums.length === 1) { put(nums[0], h); cur = nums[0] + 1; } else { put(cur, h); cur++; }
          nums = [];
        });
      }
    }
    // живой поток: включён, пока не вышел таймаут
    function exitRt(d) { if (!d.rt.mode) return; d.rt.mode = ''; if (d.state.lor === 1) d.state.lor = 0; }
    function rtOn(d) { if (d.rt.mode && Date.now() > d.rt.until) exitRt(d); return !!d.rt.mode; }
    function udp(ip, port, b) {
      const d = devices[ip];
      if (!d || d.down || !d.live.en) return;
      const n = d.info.leds.count, r = d.rt;
      const lock = (ms, mode) => { if (!rtOn(d) && !d.state.lor) r.px = new Array(n).fill('000000'); r.until = Date.now() + ms; r.mode = mode; };
      const put = (at, a, z) => { if (d.state.lor) return; for (let i = a, g = at; i + 2 < z && g < n; i += 3, g++) r.px[g] = hex([b[i], b[i + 1], b[i + 2]]); };
      if (port === 21324 && b[0] === 2) { if (!b[1]) { r.until = 0; rtOn(d); return; } lock(b[1] * 1000 + 1, 'UDP'); put(0, 2, b.length); r.frames++; r.at = Date.now(); }
      else if (port === 4048 && (b[0] & 0xC0) === 0x40) { lock(d.live.timeout * 100, 'DDP'); put(((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7]) / 3, 10, 10 + ((b[8] << 8) | b[9])); if (b[0] & 1) { r.frames++; r.at = Date.now(); } }
    }
    function apply(d, b) {
      const st = d.state;
      if (typeof b.lor === 'number') st.lor = Math.min(2, b.lor);
      if (b.live === false) exitRt(d);
      if (b.on === 't') st.on = !st.on; else if (typeof b.on === 'boolean') st.on = b.on;
      if (typeof b.bri === 'number') { st.bri = Math.max(0, Math.min(255, b.bri)); if (st.bri === 0) st.on = false; }
      if (b.seg && !Array.isArray(b.seg)) {
        const sel = st.seg.filter((s) => s.sel);
        (sel.length ? sel : [st.seg[0]]).forEach((s) => applySeg(d, s, b.seg));
      } else if (Array.isArray(b.seg)) {
        b.seg.forEach((el, k) => {
          const id = typeof el.id === 'number' ? el.id : k;
          if (id >= d.info.leds.maxseg) return;
          if (el.stop === 0) {
            if (id < st.seg.length && st.seg.length > 1) { st.seg.splice(id, 1); st.seg.forEach((s, j) => { s.id = j; }); }
            return;
          }
          let s = st.seg[id];
          if (!s) {
            if (!(el.stop > 0)) return;
            s = newSeg(st.seg.length, 0, d.info.leds.count);
            st.seg.push(s);
          }
          applySeg(d, s, el);
        });
      }
    }
    // что горит на ленте (сегмент с большим номером — поверх)
    function view(ip) {
      const d = devices[ip], n = d.info.leds.count, out = new Array(n).fill('000000');
      if (rtOn(d) && !d.state.lor) return d.rt.px.slice();
      d.state.seg.forEach((s) => {
        for (let g = s.start; g < Math.min(n, s.stop); g++) {
          out[g] = !s.on ? '000000' : s.frz ? d.pixels[g] : s.fx ? 'fx' + s.fx : hex(s.col[0]);
        }
      });
      return out;
    }

    // розетки: plugs {ip: {kind: 'shelly2'|'shelly1'|'tasmota', cors: true}} — on, log
    const plugs = {};
    Object.keys(o.plugs || {}).forEach((ip) => { plugs[ip] = Object.assign({ kind: 'shelly2', cors: true, on: false, name: 'Розетка ' + ip.split('.').pop() }, o.plugs[ip]); });
    async function plugFetch(p, path, init) {
      await wait(delay);
      const q = (k) => { const mm = path.match(new RegExp('[?&]' + k + '=([^&]*)')); return mm ? decodeURIComponent(mm[1]) : null; };
      let out = null;
      if (p.kind === 'shelly2') {
        if (path.startsWith('/rpc/Shelly.GetDeviceInfo') || path === '/shelly') out = { id: 'shellyplugs-mock', name: p.name, gen: 2, model: 'SNPL-00112EU' };
        else if (path.startsWith('/rpc/Switch.GetStatus')) out = { id: 0, output: p.on };
        else if (path.startsWith('/rpc/Switch.Set')) { const was = p.on; p.on = q('on') === 'true'; out = { was_on: was }; }
      } else if (p.kind === 'shelly1') {
        if (path === '/shelly') out = { type: 'SHPLG-S', name: p.name };
        else if (path.startsWith('/relay/0')) { const t = q('turn'); if (t) p.on = t === 'on'; out = { ison: p.on }; }
      } else if (path.startsWith('/cm?cmnd=')) {
        const c = decodeURIComponent(path.slice(9));
        if (c === 'Status') out = { Status: { DeviceName: p.name, FriendlyName: [p.name] } };
        else { const mm = c.match(/^Power1?(?: (On|Off))?$/i); if (mm) { if (mm[1]) p.on = /on/i.test(mm[1]); out = { POWER: p.on ? 'ON' : 'OFF' }; } }
      }
      log.push({ url: 'plug:' + path, host: p.ip, path, method: 'GET', at: Date.now() });
      if (init && init.mode === 'no-cors') return { ok: false, status: 0, type: 'opaque', json: async () => { throw new Error('opaque'); } };
      if (!p.cors) throw new TypeError('Failed to fetch');
      if (!out) return { ok: false, status: 404, json: async () => ({}) };
      return resp(out);
    }
    async function mockFetch(url, init) {
      init = init || {};
      const m = String(url).match(/^http:\/\/([^/]+)(\/.*)$/);
      const host = m && m[1], path = m && m[2];
      let body;
      try { body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? { form: true } : undefined; } catch (e) { body = { bad: true }; }
      log.push({ url: String(url), host, path, method: init.method || 'GET', body, at: Date.now() });
      if (m && plugs[host] && !plugs[host].down) return plugFetch(plugs[host], path, init);
      if (!m || !devices[host] || devices[host].down) {
        // «нет устройства»: висим до таймаута, как настоящая сеть
        await new Promise((res, rej) => {
          const tm = setTimeout(() => rej(new Error('net')), 60000);
          if (tm.unref) tm.unref(); // проверки в Node не ждут этот таймер
          if (init.signal) init.signal.addEventListener('abort', () => { clearTimeout(tm); rej(new Error('abort')); });
        });
      }
      await wait(delay);
      const d = devices[host], get = (init.method || 'GET') === 'GET';
      d.info.uptime = d.upBase + Math.floor((Date.now() - d.boot) / 1000);
      d.info.live = rtOn(d); d.info.lm = d.rt.mode;
      if (path === '/json/cfg' && get) return resp({ hw: { led: { total: d.info.leds.count, ins: portsOf(d) } }, if: { live: d.live }, light: { gc: { bri: 1, col: o.gamma || 2.8, val: o.gamma || 2.8 } } });
      if (path === '/json/info') return resp(d.info);
      if (path === '/json/si') return resp({ state: d.state, info: d.info });
      if (path === '/upload' && !get) {
        const f = init.body && init.body.get ? init.body.get('data') : null;
        if (!f) return { ok: false, status: 400, text: async () => 'no file', json: async () => ({}) };
        if (d.pin) return { ok: false, status: 401, text: async () => 'locked', json: async () => ({}) };
        d.files['/' + String(f.name || 'file').replace(/^\//, '')] = await f.text();
        return { ok: true, status: 200, text: async () => 'File Uploaded!', json: async () => ({}) };
      }
      const fp = path.replace(/\?.*$/, '');
      if (get && d.files[fp] != null && fp.indexOf('sec') < 0) {
        const txt = d.files[fp];
        return { ok: true, status: 200, text: async () => txt, json: async () => JSON.parse(txt) };
      }
      if (path === '/json/eff') return resp(effects);
      if (path === '/json/nodes') {
        return resp({ nodes: d.nodes.filter((h) => devices[h]).map((h) => ({ name: devices[h].info.name, type: 32, ip: h, age: 0, vid: 2410270 })) });
      }
      if (path === '/json/state' && get) return resp(d.state);
      if (path === '/json/state') {
        const b = JSON.parse(init.body || '{}');
        apply(d, b);
        return resp(b.v ? d.state : { success: true });
      }
      if (path === '/json/cfg' && !get) {
        const b = JSON.parse(init.body || '{}');
        if (b.id && typeof b.id.name === 'string') d.info.name = b.id.name;
        return resp({ success: true });
      }
      return { ok: false, status: 404, text: async () => 'Not found', json: async () => ({}) };
    }
    function setDown(ip, v) { devices[ip].down = !!v; }
    function reboot(ip) {
      const d = devices[ip], n = d.info.leds.count;
      const up = d.upBase + Math.floor((Date.now() - d.boot) / 1000);
      d.upBase = Math.max(0, up - 50); d.boot = Date.now(); // uptime стал меньше прежнего
      d.state = { on: true, bri: 128, transition: 7, ps: -1, pl: -1, seg: [newSeg(0, 0, n)] };
      d.state.seg[0].sel = true;
      d.pixels = new Array(n).fill('000000');
      if (ip === hosts[0]) mockFetch.state = d.state;
    }
    Object.keys(plugs).forEach((ip) => { plugs[ip].ip = ip; });
    // WebSocket ws://<IP>/ws
    const noWs = o.noWs || [];
    class MockWS {
      constructor(url) {
        const mm = String(url).match(/^ws:\/\/([^/]+)\/ws$/);
        this.url = url; this.host = mm && mm[1]; this.readyState = 0; this.bufferedAmount = 0;
        this.onopen = this.onclose = this.onmessage = this.onerror = null;
        const d = devices[this.host];
        setTimeout(() => {
          if (!d || d.down || noWs.indexOf(this.host) >= 0) { this.readyState = 3; if (this.onerror) this.onerror({}); if (this.onclose) this.onclose({}); return; }
          this.readyState = 1; if (this.onopen) this.onopen({});
        }, delay);
      }
      send(data) {
        if (this.readyState !== 1) throw new Error('сокет закрыт');
        const d = devices[this.host];
        if (data === 'p') { setTimeout(() => this.onmessage && this.onmessage({ data: 'pong' }), delay); return; }
        let b = {}; try { b = JSON.parse(data); } catch (e) { return; }
        log.push({ url: 'ws://' + this.host + '/ws', host: this.host, path: '/ws', method: b.lv == null ? 'WS' : 'LV', body: b, at: Date.now() });
        if (d.down) return;
        if (b.lv != null) { clearInterval(this.lv); if (b.lv && !o.noLv) this.lv = setInterval(() => this.look(), 40); return; }
        apply(d, b);
      }
      look() {
        const d = devices[this.host]; if (this.readyState !== 1 || d.down) { clearInterval(this.lv); return; }
        const v = view(this.host), out = new Uint8Array(2 + v.length * 3); out[0] = 76; out[1] = 1; mockFetch.looks = (mockFetch.looks || 0) + 1;
        if (d.state.on !== false && d.state.bri) v.forEach((c, i) => { const f = /^fx(\d+)/.exec(c); out.set(f ? [+f[1], 255 - f[1], 7] : [0, 2, 4].map((k) => parseInt(c.substr(k, 2), 16)), 2 + i * 3); });
        if (this.onmessage) this.onmessage({ data: out.buffer });
      }
      close() { clearInterval(this.lv); this.readyState = 3; setTimeout(() => this.onclose && this.onclose({}), 0); }
    }
    mockFetch.plugs = plugs;
    mockFetch.WebSocket = MockWS;
    mockFetch.log = log;
    mockFetch.devices = devices;
    mockFetch.state = hosts.length ? devices[hosts[0]].state : null;
    mockFetch.view = view;
    mockFetch.udp = udp;
    mockFetch.live = (ip) => ({ on: rtOn(devices[ip]), frames: devices[ip].rt.frames, pixels: devices[ip].rt.px.slice() });
    mockFetch.setDown = setDown;
    mockFetch.reboot = reboot;
    return mockFetch;
  }
  function lent(q) { const m = /[?&]lent=([\dx,]+)/.exec(q || ''); if (!m) return null; const r = { hosts: [], leds: {}, outs: {} }; m[1].split(',').slice(0, 8).forEach((t, i) => { const ip = '192.168.1.' + (50 + i), a = t.split('x').map(Number), k = a.length > 1 ? a[0] : 1; r.hosts.push(ip); r.leds[ip] = k * (a[a.length - 1] || 60); r.outs[ip] = k; }); return r; }
  const api = { createMockFetch, EFFECTS, lent };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WledMock = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
