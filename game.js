/*
 * game.js — игровой режим света: что сейчас происходит в игре, кто управляет лентой и что из этого следует для света. Без DOM и сети.
 * Одинаков на компьютере (windows/game-host.js), на странице «Игра» и в проверках. window.Game / require('./game.js').
 *
 * Настройки (norm): {gauges: [показатель], zones: [участок], moments: [момент], colors, blink, strips, door}
 *   показатель {id, name, kind: 'sys' — система | 'total' — общий прогресс | 'hero' — прогресс персонажа}
 *   участок    {id, name, on, leds: [[с, до)…], n, gauge, view: 'state' — цвет состояния | 'bar' — полоса, colors — свои цвета, bri, rev, blink, edge — последний светодиод тёмный: соседние участки не сливаются}
 *   момент     {key, name, kind: 'base' — сама глава | 'over' — поверх неё, scn — сценарий, glitch — сколько сбоев, когда ничего не починено, %, sec — сколько держится, если это событие без конца}
 *   Кто выше в списке моментов «поверх» — тот и главнее. quiet у момента — показатели на это время гаснут сами (мастер может вернуть — peek, до следующего света).
 *   strips {mode: 'each' — на каждой ленте вся картина | 'one' — одна на все, at: 'one' | 'all' | 'split' — где показатели, strip — номер ленты, per — светодиодов в ленте, by: {mac: лент на контроллере}} — strips.js
 * Данные игры (от центра, рукой или от другого ноутбука): {chapter, on: {ключ: с какого времени}, scene, g: {id: {s, v, u, name}}}
 *   s — состояние: work, repair, broken, closed; v — заполнение 0…100; u — срочная поломка, мигает.
 *
 * createBrain({now, id, name, cfg, saved, changed(), send(сообщение соседям)}) → {cmd(имя, значение), data(сообщение центра) → нужно ли прислать всё заново, hear(сообщение соседа), tick(), view(), wish(), cfg, saved()}
 *   Команды: on, take, leave, scene, hold, back, bri, show, alarm, cfg, try, tryOff, note, key, chapter.
 *   wish() — что делать с лентой этому ноутбуку: {active, seq, key, scn, since, bri, glitch}; active — лентой управляем мы и аварийного света нет.
 *   Главное правило: аварийный свет важнее мастера, мастер важнее игры. Данные игры копятся всегда — «Вернуть игре» сразу показывает нынешнее место.
 *   Несколько ноутбуков: управляет один. У права управлять есть номер; больший номер выигрывает, при равных — больший id. Взявший ждёт SETTLE мс, пока прежний замолчит, и только потом светит.
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x), isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
  const num = (v, a, b, d) => (v !== null && v !== '' && typeof v !== 'boolean' && isFinite(v) ? clamp(Math.round(+v), a, b) : d), text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n), isKey = (v) => /^[\wа-яё.:-]{1,40}$/i.test(String(v || ''));
  const STATES = { work: 'работает', repair: 'ремонтировалась', broken: 'требует ремонта', closed: 'не открыта' }, KINDS = { sys: 'Система', total: 'Общий прогресс', hero: 'Прогресс персонажа' };
  const COLORS = { work: '#00C853', repair: '#FFB000', broken: '#FF1414', closed: '#2E3138' }, BLINK = { slow: [1600, 'Медленно'], mid: [1000, 'Обычно'], fast: [600, 'Быстро'] };
  const LIMIT = { gauges: 40, zones: 32, moments: 40, ranges: 100 }, SETTLE = 450, LOST = 4500, BEAT = 1000, uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

  // ---------- место на ленте (те же правила, что у частей, parts.js) ----------
  function tidy(l, n) {
    const r = (Array.isArray(l) ? l : []).filter(Array.isArray).map((x) => [clamp(Math.round(+x[0]) || 0, 0, n), clamp(Math.round(+x[1]) || 0, 0, n)]).filter((x) => x[1] > x[0]).sort((a, b) => a[0] - b[0]), out = [];
    r.forEach((x) => { const p = out[out.length - 1]; if (p && x[0] <= p[1]) p[1] = Math.max(p[1], x[1]); else out.push(x); }); return out.slice(0, LIMIT.ranges);
  }
  const fit = (l, from, n) => (from === n ? l : tidy(l.map(([a, b]) => { const x = Math.min(n - 1, Math.round(a * n / from)); return [x, Math.max(x + 1, Math.round(b * n / from))]; }), n));
  const count = (l) => l.reduce((s, x) => s + x[1] - x[0], 0);

  // ---------- настройки ----------
  const uniq = (l, k) => { const seen = new Set(); return l.filter((x) => !seen.has(x[k]) && seen.add(x[k])); };
  function normColors(c, all) { const r = {}; Object.keys(COLORS).forEach((k) => { if (isObj(c) && isHex(c[k])) r[k] = c[k].toUpperCase(); else if (all) r[k] = COLORS[k]; }); return r; }
  function normZone(x, i) {
    x = isObj(x) ? x : {}; const n = num(x.n, 1, 20000, 100); let leds = tidy(x.leds, n); if (!leds.length) leds = [[0, n]];
    return { id: isKey(x.id) ? String(x.id) : uid('z'), name: text(x.name, 40) || 'Участок ' + ((i || 0) + 1), on: x.on !== false, leds, n, gauge: isKey(x.gauge) ? String(x.gauge) : '', view: x.view === 'bar' ? 'bar' : 'state', colors: normColors(x.colors), bri: num(x.bri, 5, 100, 100), rev: !!x.rev, blink: x.blink !== false, edge: !!x.edge };
  }
  const normGauge = (x) => ({ id: String(x.id), name: text(x.name, 40) || String(x.id), kind: KINDS[x.kind] ? x.kind : 'sys' });
  // где картина важнее показателей (ключи — как в DOOR.md): в старом пакете этой настройки ещё нет
  const QUIET = ['prologue', 'interlude', 'expedition', 'finale'];
  function normStrips(x, by) { x = isObj(x) ? x : {}; const r = { mode: x.mode === 'one' ? 'one' : 'each', at: /^(all|split)$/.test(x.at) ? x.at : 'one', strip: num(x.strip, 1, 16, 1), per: num(x.per, 10, 2000, 300), by: {} }, b = by || x.by; if (isObj(b)) Object.keys(b).slice(0, 16).forEach((k) => { const v = num(b[k], 1, 16, 0); if (v && /^[0-9a-f.:]{4,40}$/i.test(k)) r.by[k] = v; }); return r; }
  const normMoment = (x) => ({ key: String(x.key), name: text(x.name, 40) || String(x.key), kind: x.kind === 'over' ? 'over' : 'base', scn: text(x.scn, 80), glitch: num(x.glitch, 0, 100, 0), sec: num(x.sec, 1, 3600, 20), quiet: x.quiet == null ? QUIET.includes(String(x.key)) : !!x.quiet });
  const LAN = /^(127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
  const normDoor = (x) => { x = isObj(x) ? x : {}; return { on: !!x.on, key: String(x.key || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 40), ip: LAN.test(x.ip) ? x.ip : '', port: num(x.port, 1, 65535, 8790) }; };
  // заготовка: нейтральные названия, место участков человек выбирает сам; персонажи сначала выключены (участков под них нет)
  const START = {
    gauges: [{ id: 'total', name: 'Прогресс главы', kind: 'total' }].concat(Array.from({ length: 4 }, (_, i) => ({ id: 'sys' + (i + 1), name: 'Система ' + (i + 1), kind: 'sys' }))),
    moments: [['ch1', 'Глава 1', 'base'], ['ch2', 'Глава 2', 'base'], ['ch3', 'Глава 3', 'base'], ['alarm', 'Тревога', 'over']].map(([key, name, kind]) => ({ key, name, kind, glitch: kind === 'base' ? 60 : 0 })),
  };
  function norm(x) {
    x = isObj(x) ? x : {}; const list = (l, k, max, f) => uniq((Array.isArray(l) ? l : []).filter((y) => isObj(y) && (k === 'zone' || isKey(y[k]))).slice(0, max).map(f), k === 'zone' ? 'id' : k);
    return { gauges: list(Array.isArray(x.gauges) ? x.gauges : START.gauges, 'id', LIMIT.gauges, normGauge), zones: list(x.zones, 'zone', LIMIT.zones, normZone), moments: list(Array.isArray(x.moments) ? x.moments : START.moments, 'key', LIMIT.moments, normMoment), colors: normColors(x.colors, true), blink: BLINK[x.blink] ? x.blink : 'mid', strips: normStrips(x.strips), door: normDoor(x.door) };
  }
  // в пакет .svetpack — всё, кроме ключа, адреса центра и числа лент на здешних контроллерах
  const packOf = (cfg) => { const c = norm(cfg); delete c.door; c.strips.by = {}; return c; };

  // пакет поверх своих настроек: моменты и показатели — из пакета, своё, чего в нём нет, остаётся; участки и цвета — свои, если они уже есть; full — всё из пакета
  function merge(cfg, pack, full) {
    const a = norm(cfg), b = norm(Object.assign({ gauges: [], moments: [] }, pack)), mix = (x, y, k) => y.concat(x.filter((q) => !y.some((w) => w[k] === q[k]))), keep = !full && a.zones.length > 0;
    const st = (x) => normStrips(x, a.strips.by), own = st(isObj(pack) && pack.strips && !keep ? b.strips : a.strips), c = norm(full ? Object.assign(b, { door: a.door, strips: own }) : { gauges: mix(a.gauges, b.gauges, 'id'), moments: mix(a.moments.filter((m) => m.scn || b.moments.length === 0), b.moments, 'key'), zones: keep ? a.zones : b.zones, colors: keep ? a.colors : b.colors, blink: keep ? a.blink : b.blink, strips: own, door: a.door });
    return { cfg: c, text: 'настройки игры: моментов ' + b.moments.length + ', показателей ' + b.gauges.length + (keep && b.zones.length ? ', участки остались свои' : b.zones.length ? ', участков ' + b.zones.length : '') };
  }

  // ---------- данные игры ----------
  function normVal(x) {
    if (typeof x === 'number') x = { v: x }; if (typeof x === 'string') x = { s: x }; if (!isObj(x)) return null; const r = {};
    if (STATES[x.s]) r.s = x.s; if (x.v != null && typeof x.v !== 'boolean' && isFinite(x.v)) r.v = clamp(+x.v, 0, 100); if (x.u != null) r.u = !!x.u; if (x.name) r.name = text(x.name, 40); if (KINDS[x.kind]) r.kind = x.kind; return Object.keys(r).length ? r : null;
  }
  const empty = () => ({ chapter: '', on: {}, scene: '', g: {}, since: 0 });
  // насколько всё починено, 0…1: общий прогресс, нет его — среднее по открытым системам; null — неизвестно
  function repaired(cfg, g) {
    const t = cfg.gauges.find((q) => q.kind === 'total'), v = t && g[t.id]; if (v && v.v != null) return v.v / 100;
    const l = cfg.gauges.filter((q) => q.kind === 'sys' && g[q.id] && (g[q.id].v != null || (g[q.id].s && g[q.id].s !== 'closed'))).map((q) => { const y = g[q.id]; return y.v != null ? y.v / 100 : { work: 1, repair: 0.5, broken: 0 }[y.s]; });
    return l.length ? l.reduce((a, b) => a + b, 0) / l.length : null;
  }
  // что показывает участок: {c — цвет, back — цвет незаполненного, fill 0…1 (1 — весь), blink}
  function look(cfg, z, v) {
    const C = Object.assign({}, cfg.colors, z.colors), y = v || {}, s = y.s || (y.v == null ? 'closed' : y.v >= 100 ? 'work' : y.v > 0 ? 'repair' : 'broken'), bar = z.view === 'bar';
    return { c: C[s], back: C.closed, fill: bar ? (y.v != null ? y.v : s === 'work' ? 100 : s === 'repair' ? 50 : 0) / 100 : 1, blink: !!y.u && z.blink, s, bar };
  }

  // ---------- мозг ----------
  function createBrain(o) {
    const now = o.now || (() => Date.now()), me = String(o.id || uid('pc')), changed = o.changed || (() => {}), send = o.send || (() => {});
    const was = isObj(o.saved) ? o.saved : {}; let cfg = norm(o.cfg), on = false, game = empty(), events = {}, tries = null, seq = 0, shown = { key: null, scn: '', since: 0, scene: '' }, rev = 0, center = { on: false, text: '' }, notes = {}, odd = '';
    let ctl = { who: 'game', key: '', note: '', alarm: '', bri: num(was.bri, 1, 100, 100), all: was.all !== false, peek: false, off: Array.isArray(was.off) ? was.off.filter(isKey).slice(0, 40) : [] };
    const own = { mine: false, term: 0, at: -1e15, seek: 0 }, peers = new Map(); let beatAt = -1e15, alarmN = 0, alarmSeen = {};
    const moment = (k) => cfg.moments.find((m) => m.key === k) || null;

    // ---- что должно гореть по данным игры
    function auto() {
      if (game.scene && moment(game.scene)) return { key: game.scene, since: game.since };
      const t = now(); let best = null; cfg.moments.forEach((m) => { if (best || m.kind !== 'over') return; if (game.on[m.key]) best = { key: m.key, since: game.on[m.key] }; else if (events[m.key] && events[m.key].to > t) best = { key: m.key, since: events[m.key].at }; });
      return best || (moment(game.chapter) ? { key: game.chapter, since: game.since } : { key: '', since: 0 });
    }
    function decide(force) {
      const w = ctl.who === 'master' ? { key: ctl.key, since: ctl.since || now() } : auto(), m = moment(w.key);
      if (!force && shown.key === w.key && (!m || shown.scn === m.scn)) return; shown = { key: w.key, scn: m ? m.scn : '', since: force === 'fresh' ? now() : w.since }; ctl.peek = false; seq++;
    }
    const settled = () => own.mine && now() - own.at >= SETTLE;
    function wish() { const m = moment(shown.key), r = repaired(cfg, vals()); return { active: on && settled() && !ctl.alarm, mine: on && own.mine, seq, key: shown.key, scn: shown.scn, name: m ? m.name : '', fast: !!m && m.kind === 'over', hold: ctl.who === 'master' && !ctl.key, since: shown.since, bri: ctl.bri, glitch: m && r != null ? m.glitch / 100 * (1 - r) : 0 }; }
    // показатели гаснут сами: у мастера — по его свету, в игре — если этого просит глава или что-то поверх неё (тревога в прологе их не зажигает)
    const lives = () => cfg.moments.filter((m) => m.key === game.scene || (m.kind === 'over' ? game.on[m.key] || (events[m.key] && events[m.key].to > now()) : m.key === game.chapter));
    const quiet = () => !ctl.peek && (ctl.who === 'master' ? !!(moment(shown.key) || {}).quiet : lives().some((m) => m.quiet));
    const vals = () => (tries ? Object.assign({}, game.g, tries) : game.g);

    // ---- соседи: кто управляет
    const alive = (p) => now() - p.seen < LOST, rival = () => [...peers.values()].filter((p) => p.mine && p.on).sort((a, b) => b.term - a.term || (a.id < b.id ? 1 : -1))[0] || null;
    const stronger = (p) => p.term > own.term || (p.term === own.term && p.id > me);
    function beat(x) { beatAt = now(); const m = Object.assign({ t: 'here', id: me, name: text(o.name, 40), on, mine: own.mine, term: own.term, ctl: { who: ctl.who, key: ctl.key, note: ctl.note, alarm: ctl.alarm, bri: ctl.bri, all: ctl.all, peek: ctl.peek, off: ctl.off }, game: own.mine ? { chapter: game.chapter, scene: game.scene, on: Object.keys(game.on), g: game.g } : undefined }, x); send(m); return m; }
    function claim() { const top = Math.max(own.term, ...[...peers.values()].map((p) => p.term || 0)); own.mine = true; own.term = top + 1; own.at = now(); own.seek = 0; decide(true); beat(); }
    function yieldTo() { own.mine = false; own.seek = 0; beat(); }
    function hear(m) {
      if (!isObj(m) || !isKey(m.id) || m.id === me) return; const t = now();
      if (m.t === 'alarm') { if (alarmSeen[m.id] === m.n) return; alarmSeen[m.id] = m.n; if (on && own.mine) alarm(m.kind, true); return; }
      if (m.t !== 'here') return; const old = peers.get(m.id), p = { id: String(m.id), name: text(m.name, 40) || 'ноутбук', on: !!m.on, mine: !!m.mine && !!m.on, term: num(m.term, 0, 1e9, 0), seen: t, ctl: isObj(m.ctl) ? m.ctl : {}, game: isObj(m.game) ? m.game : null, ip: text(m.ip, 20) }; peers.set(p.id, p);
      if (p.mine && own.mine) { if (stronger(p)) yieldTo(); else beat(); }
      // управляет другой: его состояние — наше, чтобы подхватить с того же места; данные игры берём у него, только если сами без центра
      if (on && !own.mine && rival() === p) {
        const c = p.ctl; ctl = Object.assign(ctl, { who: c.who === 'master' ? 'master' : 'game', key: isKey(c.key) ? c.key : '', note: text(c.note, 40), alarm: c.alarm === 'dark' || c.alarm === 'light' ? c.alarm : '', bri: num(c.bri, 1, 100, ctl.bri), all: c.all !== false, off: Array.isArray(c.off) ? c.off.filter(isKey).slice(0, 40) : [] });
        if (!center.on && p.game) state({ chapter: p.game.chapter, scene: p.game.scene, on: p.game.on, gauges: p.game.g }); decide(); ctl.peek = !!c.peek;
      }
      if (!old || old.mine !== p.mine || old.on !== p.on || (on && !own.mine)) changed();
    }
    // управлять некому: при включении — слушаем полторы секунды, никто не отозвался — берём сами
    function seek() { if (own.seek && now() >= own.seek && !own.mine) { own.seek = 0; const r = rival(); if (!r || !alive(r)) claim(); return true; } return false; }

    // ---- данные игры
    function setKeys(l, full) { const t = now(), next = full ? {} : Object.assign({}, game.on); (Array.isArray(l) ? l.map((k) => [k, true]) : isObj(l) ? Object.entries(l) : []).forEach(([k, v]) => { if (!isKey(k)) return; if (v) next[k] = game.on[k] || t; else delete next[k]; }); game.on = next; }
    function gauges(x, full) { const g = full ? {} : Object.assign({}, game.g); if (isObj(x)) Object.keys(x).slice(0, 80).forEach((k) => { if (!isKey(k)) return; const v = normVal(x[k]); if (v) g[k] = Object.assign({}, full ? null : g[k], v); else if (x[k] === null) delete g[k]; }); game.g = g; }
    function state(x) { if (x.chapter !== undefined && String(x.chapter || '') !== game.chapter) { game.chapter = isKey(x.chapter) ? String(x.chapter) : ''; game.since = now(); } const sc = isKey(x.scene) ? String(x.scene) : ''; if (sc !== game.scene) { game.scene = sc; game.since = now(); } setKeys(x.on, true); gauges(x.gauges, true); }
    const known = () => { const l = [game.chapter, game.scene].concat(Object.keys(game.on)).filter((k) => k && !moment(k)); return l.length ? [...new Set(l)] : []; };
    // сообщение центра; true — что-то пропустили, пусть пришлёт всё
    function data(m) {
      if (!isObj(m)) return false; const r = num(m.rev, 0, 1e15, 0);
      if (m.t === 'state') { rev = r; state(m); } else {
        if (rev && r && r !== rev + 1) return true; if (r) rev = r;
        if (m.t === 'set') { if (m.chapter !== undefined && String(m.chapter || '') !== game.chapter) { game.chapter = isKey(m.chapter) ? String(m.chapter) : ''; game.since = now(); } if (m.scene !== undefined) { game.scene = isKey(m.scene) ? String(m.scene) : ''; game.since = now(); } if (m.on !== undefined) setKeys(m.on, Array.isArray(m.on)); if (m.gauges !== undefined) gauges(m.gauges, false); }
        else if (m.t === 'event' && isKey(m.key)) { const q = moment(m.key), t = now(); if (q) events[m.key] = { at: t, to: t + 1000 * num(m.sec, 1, 3600, q.sec) }; else odd = String(m.key); } else return false;
      }
      decide(); changed(); return false;
    }

    function alarm(kind, far) { kind = kind === 'dark' ? 'dark' : 'light'; if (!far) send({ t: 'alarm', id: me, n: me + '.' + now() + '.' + (++alarmN), kind }); if (!on || !own.mine || ctl.alarm === kind) return; ctl.alarm = kind; beat(); changed(); }
    const CMD = {
      on(v) { if (!!v === on) return; on = !!v; if (on) { ctl.alarm = ''; ctl.who = 'game'; ctl.key = ctl.note = ''; own.seek = now() + 1500; decide(true); } else { own.mine = false; own.seek = 0; tries = null; } beat(); },
      take() { if (!on) CMD.on(true); if (!own.mine) claim(); },
      leave() { if (own.mine) yieldTo(); },
      // мастер: момент по ключу; hold — оставить, что горит (или «музыка» — note), и не слушать игру
      scene(k) { if (!moment(k)) throw new Error('Такого света нет'); mine(); ctl.who = 'master'; ctl.key = String(k); ctl.note = ''; ctl.alarm = ''; ctl.since = now(); decide('fresh'); beat(); },
      hold(n) { mine(); n = text(n, 40); if (ctl.who === 'master' && ctl.note === n && !ctl.alarm) return; ctl.who = 'master'; ctl.note = n; ctl.key = n ? '' : shown.key || ''; ctl.since = shown.since; if (n) shown = { key: '', scn: '', since: 0 }; beat(); },
      back() { mine(); ctl.who = 'game'; ctl.key = ctl.note = ctl.alarm = ''; decide(true); beat(); },
      bri(v) { mine(); ctl.bri = num(v, 1, 100, ctl.bri); beat(); },
      // {all: да / нет} — все участки; {zone, on} — один: показатель или то, что под ним
      show(x) { mine(); if (!isObj(x)) return; if (x.all != null) ctl.all = !!x.all; if (x.peek != null) ctl.peek = !!x.peek; if (isKey(x.zone)) ctl.off = ctl.off.filter((z) => z !== x.zone).concat(x.on ? [] : [String(x.zone)]); beat(); },
      alarm: (k) => alarm(k), cfg(x) { cfg = norm(Object.assign({}, cfg, isObj(x) ? x : {})); ctl.off = ctl.off.filter((z) => cfg.zones.some((q) => q.id === z)); decide(); },
      // проба: показатель рукой, настоящие данные копятся под ним
      try(x) { tries = Object.assign({}, tries); if (isObj(x)) Object.keys(x).forEach((k) => { const v = isKey(k) && normVal(x[k]); if (v) tries[k] = Object.assign({}, game.g[k], tries[k], v); }); },
      tryOff() { tries = null; }, note(x) { if (isObj(x) && /^(play|layer)$/.test(x.from)) notes[x.from] = text(x.text, 200); },
      key(x) { if (!isObj(x) || !isKey(x.key)) return; setKeys({ [x.key]: !!x.on }); decide(); }, chapter(k) { if (k && !moment(k)) throw new Error('Такой главы нет'); game.chapter = k ? String(k) : ''; game.since = now(); decide(); beat(); },
    };
    function mine() { if (!on) throw new Error('Игровой режим выключен'); if (!own.mine) throw new Error('Светом управляет ' + ownerName()); }
    const ownerName = () => { const r = rival(); return r ? '«' + r.name + '»' : 'другой ноутбук'; };
    // пока управляет другой ноутбук — почему этому нельзя
    const bar = () => { const r = rival(); return on && !own.mine && r && alive(r) ? 'Светом игры управляет ноутбук «' + r.name + '». Чтобы светить отсюда, откройте «Игра» и нажмите «Взять управление».' : ''; };

    function view(full) {
      const r = rival(), v = vals(), w = wish(), a = auto();
      const q = { id: me, name: text(o.name, 40), on, mine: own.mine, settled: settled(), seeking: !!own.seek, owner: own.mine ? text(o.name, 40) : r ? r.name : '', lost: !own.mine && !!r && !alive(r), others: [...peers.values()].filter(alive).map((p) => ({ id: p.id, name: p.name, on: p.on, mine: p.mine })),
        who: ctl.who, note: ctl.note, alarm: ctl.alarm, bri: ctl.bri, all: ctl.all, quiet: quiet(), peek: ctl.peek, off: ctl.off.slice(), key: shown.key || '', auto: a.key, chapter: game.chapter, over: cfg.moments.filter((m) => m.kind === 'over' && (game.on[m.key] || (events[m.key] && events[m.key].to > now()))).map((m) => m.key), trying: !!tries, bar: bar(), center: { on: center.on, text: center.text, want: cfg.door.on },
        moments: cfg.moments.map((m) => ({ key: m.key, name: m.name, kind: m.kind, scn: !!m.scn, quiet: m.quiet })), gauges: cfg.gauges.map((g) => Object.assign({ id: g.id, name: (v[g.id] && v[g.id].name) || g.name, kind: g.kind }, { s: (v[g.id] || {}).s, v: (v[g.id] || {}).v, u: !!(v[g.id] || {}).u })), zones: cfg.zones.filter((z) => z.on).map((z) => ({ id: z.id, name: z.name, gauge: z.gauge })), notes: Object.values(notes).filter(Boolean), unknown: known().concat(odd ? [odd] : []), glitch: Math.round(w.glitch * 100) };
      return full ? Object.assign(q, { cfg, wish: w, vals: v }) : q;
    }
    return {
      view, wish, data, hear, bar, get cfg() { return cfg; }, get on() { return on; }, get mine() { return own.mine; }, peers, packOf: () => packOf(cfg),
      cmd(name, a) { if (!Object.prototype.hasOwnProperty.call(CMD, name)) throw new Error('?'); CMD[name](a); changed(); return true; },
      center(v, t) { if (center.on === !!v && center.text === (t || '')) return; center = { on: !!v, text: t || '' }; if (!v) rev = 0; changed(); },
      // раз в ~200 мс: события кончаются, соседи пропадают, право управлять вступает в силу
      tick() { const t = now(); let ch = seek(); if (own.mine && !own.told && settled()) { own.told = true; ch = true; } if (!own.mine) own.told = false; Object.keys(events).forEach((k) => { if (events[k].to <= t) { delete events[k]; ch = true; } }); peers.forEach((p, id) => { if (!p.gone && !alive(p)) { p.gone = true; ch = true; } if (t - p.seen > 60000 && !p.mine) peers.delete(id); }); if (ch) { decide(); changed(); } if (t - beatAt >= BEAT) beat(); },
      bye() { if (own.mine) { own.mine = false; on = false; } beat({ on: false }); },
      saved: () => ({ on, bri: ctl.bri, all: ctl.all, off: ctl.off }),
    };
  }

  const Game = { STATES, KINDS, COLORS, BLINK, LIMIT, SETTLE, LOST, norm, normZone, normVal, normStrips, packOf, merge, QUIET, tidy, fit, count, look, repaired, createBrain, uid, LAN };
  if (typeof module !== 'undefined' && module.exports) module.exports = Game;
  else root.Game = Game;
})(typeof globalThis !== 'undefined' ? globalThis : this);
