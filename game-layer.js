/*
 * game-layer.js — игровой режим на ленте: показатели на своих участках и сбои поверх света главы. Слои для overlay.js, без DOM и сети.
 * Подключение: после game.js, strips.js, fx.js; window.GameLayer / require('./game-layer.js').
 *
 * createGameLayers({now, get() → {active, cfg, strips, vals, all, off, glitch} | null}) → {layers, on(), cut() — убрать сразу (аварийная кнопка), draw(t, n) → слои вместе (для предпросмотра)}
 *   active — светим; strips — ленты (strips.js): каждая рисуется сама по себе, нет их — одна на всю длину; all — показатели включены; off — участки, где сейчас свет главы; glitch 0…1 — сила сбоев.
 *   Участок появляется, уходит и меняет показатель плавно (FADE); полоса доезжает до нового значения, а не прыгает.
 * Сбои: лента делится на куски, у каждого — свои редкие провалы света; часть светодиодов мигает сама по себе. Картинка зависит только от времени.
 *   Ни один кусок не мигает чаще трёх раз в секунду, вся лента разом не мигает никогда.
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null, Game = root.Game || (req ? req('./game.js') : null), Fx = root.Fx || (req ? req('./fx.js') : null), Render = root.Render || (req ? req('./render.js') : null), Strips = root.Strips || (req ? req('./strips.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), ease = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }, FADE = 700, SLOT = 3000, GAP = 340, H = Render.hash;

  // насколько кусок k погас в момент t, 0…1: в каждом отрезке SLOT — не больше одного сбоя, в нём 1–4 провала не чаще раза в GAP мс
  function dip(k, t, g) {
    const s = Math.floor(t / SLOT), x = t - s * SLOT; if (H(k, s, 1) > 0.12 + 0.75 * g) return 0;
    if (g > 0.45 && H(k, s, 2) < (g - 0.45) * 0.7) { const a = 200 + 400 * H(k, s, 3), d = 900 + 1100 * H(k, s, 4); return x < a || x > a + d ? 0 : 0.95 * Math.min(1, (x - a) / 60, (a + d - x) / 120); } // кусок пропал надолго
    const n = 1 + Math.floor(H(k, s, 5) * (1 + 3 * g)), from = H(k, s, 6) * (SLOT - 300 - n * GAP); let v = 0;
    for (let i = 0; i < n; i++) { const a = from + i * GAP, len = 50 + 130 * H(k, s, 10 + i), y = x - a; if (y >= 0 && y < len) v = Math.max(v, (0.45 + 0.5 * H(k, s, 20 + i)) * Math.min(1, y / 20, (len - y) / 30)); } return v;
  }
  // отдельный светодиод: не мигает (большинство) или гаснет на полсекунды раз в несколько секунд
  function spark(i, t, g) { if (H(i, 7, 7) > 0.05 + 0.2 * g) return 0; const T = 2200 + 2600 * H(i, 8, 8), x = (t + T * H(i, 9, 9)) % T; return x < 500 ? 0.85 * Math.min(1, x / 40, (500 - x) / 60) : 0; }

  function createGameLayers(o) {
    const now = o.now || (() => Date.now()), st = {}; let G = 0, gAt = null;
    const lin = {}, L = (c) => lin[c] || (lin[c] = Fx.lin(c)), data = () => o.get() || { active: false, cfg: { zones: [], gauges: [] }, vals: {}, off: [] };
    const shows = (d, z) => !!(d.active && d.all !== false && z.on && z.gauge && !d.off.includes(z.id) && d.cfg.gauges.some((g) => g.id === z.gauge));
    function zone(d, z, t) {
      const q = st[z.id] || (st[z.id] = { k: 0, t, fill: null, c: null, back: null }), dt = clamp(t - q.t, 0, 200), to = shows(d, z) ? 1 : 0; q.t = t; q.k = clamp(q.k + dt / FADE * (to ? 1 : -1), 0, 1); if (!q.k) { q.fill = null; return null; }
      if (to) { const v = Game.look(d.cfg, z, d.vals[z.gauge]), c = L(v.c), b = L(v.back); if (q.g !== z.gauge) { q.g = z.gauge; } if (q.fill == null) { q.fill = v.fill; q.c = c.slice(); q.back = b.slice(); } else { const e = 1 - Math.exp(-dt / 160); q.fill = Math.abs(v.fill - q.fill) < 0.002 ? v.fill : q.fill + (v.fill - q.fill) * e; for (let j = 0; j < 3; j++) { q.c[j] += (c[j] - q.c[j]) * e; q.back[j] += (b[j] - q.back[j]) * e; } } q.blink = v.blink; }
      return q;
    }
    // ленты контроллера ip (нет его — предпросмотр одной ленты): {i — номер, start, len, zones: [{z, leds}]}
    let memo = {}; const ONE = (n) => [{ i: 0, ip: '', start: 0, len: n }];
    function mine(d, n, x) {
      const all = x && d.strips && d.strips.length ? d.strips : ONE(n), k = Strips.sig(all); if (memo.cfg !== d.cfg || memo.k !== k) memo = { cfg: d.cfg, k, l: Strips.spots(d.cfg, all).map((q, i) => Object.assign({ zones: q.zones }, all[i])) };
      return x && d.strips && d.strips.length ? memo.l.filter((s) => s.ip === x.d.ip) : memo.l;
    }
    function drawZones(t, n, px, x) {
      const d = data(), P = (Game.BLINK[d.cfg.blink] || Game.BLINK.mid)[0]; let any = false; const has = new Set();
      (d.cfg.zones || []).forEach((z) => has.add(z.id));
      mine(d, n, x).forEach((s) => s.zones.forEach(({ z, leds }) => {
        const q = zone(d, z, t); if (!q) return; any = true; const l = leds, all = Game.count(l), dark = z.edge && all > 2 ? 1 : 0, len = all - dark, K = ease(q.k), g = Math.pow(z.bri / 100, 1.6) * (q.blink ? 0.12 + 0.88 * (0.5 + 0.5 * Math.cos(t / P * 2 * Math.PI)) : 1), edge = q.fill * len; let k = 0;
        l.forEach(([a, b]) => { for (let i = s.start + a; i < s.start + b && i < n; i++, k++) { const m = z.rev ? len - 1 - k : k, f = clamp(edge - m, 0, 1), e = i * 4, y = 1 - K, h = k < len ? g * K : 0; for (let j = 0; j < 3; j++) px[e + j] = px[e + j] * y + (q.back[j] + (q.c[j] - q.back[j]) * f) * h; px[e + 3] = 1 - (1 - px[e + 3]) * y; } });
      }));
      Object.keys(st).forEach((id) => { if (!has.has(id)) delete st[id]; }); return any;
    }
    function drawGlitch(t, n, px, x) {
      const d = data(), to = d.active ? clamp(d.glitch || 0, 0, 1) : 0, dt = gAt == null ? 16 : clamp(t - gAt, 0, 200); gAt = t; G += clamp(to - G, -dt / 1500, dt / 1500); if (G < 0.005) { G = to < 0.005 ? 0 : G; if (!G) return false; }
      mine(d, n, x).forEach((s) => { const L = Math.min(s.len, n - s.start), K = clamp(Math.round(L / 16), 3, 20), v = []; for (let k = 0; k < K; k++) v[k] = dip(k + s.i * 64, t, G); for (let i = 0; i < L; i++) px[(s.start + i) * 4 + 3] = Math.max(v[Math.min(K - 1, Math.floor(i * K / L))], spark(i + s.i * 5000, t, G)); }); return true;
    }
    const fading = () => Object.values(st).some((q) => q.k > 0 && now() - q.t < 400), zonesOn = () => { const d = data(); return d.active && d.cfg.zones.some((z) => shows(d, z)); }, glitchOn = () => { const d = data(); return (d.active && d.glitch > 0.005) || (G > 0.005 && gAt != null && now() - gAt < 400); };
    const has = (x) => { const d = data(); return mine(d, x.n, x).some((s) => s.zones.length); };
    const layers = [{ id: 'game-glitch', own: true, order: 4, on: glitchOn, lit: () => false, draw: drawGlitch }, { id: 'game', own: true, at: has, order: 15, on: () => zonesOn() || fading(), lit: () => false, draw: drawZones }];
    return { layers, on: () => zonesOn() || glitchOn(), cut() { Object.keys(st).forEach((k) => delete st[k]); G = 0; gAt = null; }, dip, spark };
  }
  // на странице «Музыка»: слои игры в общий вывод, аварийный свет — мозгу, свет под слоем — с пульта (его команды видны сразу, а не через полсекунды опроса)
  // install({host: Host.game, bus(fn), layers, over() → вывод, busy() → играет «Музыка», fleet}) → {on(), bar(), halt(почему), peer(ip), active}
  function install(o) {
    const host = o.host; let v = null, active = false, at = 0, said = '', strips = []; const seen = {};
    const g = createGameLayers({ get: () => (v && v.cfg ? { active, cfg: v.cfg, strips, vals: v.vals, all: v.all && !v.quiet, off: v.off, glitch: v.wish.glitch } : null) }); g.layers.forEach((l) => o.layers.add(l));
    if (host) {
      host.on((x) => { v = x; const a = !!(x && x.wish && x.wish.active); if (a === active) return; active = a; at = Date.now(); const over = o.over(); if (a) setTimeout(() => { if (active) { over.alarm.reset(); over.begin(); } }, 250); else if (x && x.alarm) { g.cut(); over.kill(); } });
      if (o.bus) o.bus((m) => { if (m && m.type === 'shown' && m.ip) seen[m.ip] = { shown: m.state, stateAt: m.at, shiftMs: m.ms, pixels: (id) => (m.px || {})[id] || null }; });
      if (host.kind === 'pc') setInterval(() => { if (!v || !v.on) return; Strips.learn(o.fleet); strips = Strips.of(o.fleet, v.cfg.strips); }, 500);
      if (host.kind === 'pc') setInterval(() => { const over = o.over(), t = active && g.on() && !over.on && !o.busy() ? over.why() : ''; if (t !== said) { said = t; host.cmd('note', { from: 'layer', text: t ? 'Показатели на ленте не видны: ' + t : '' }).catch(() => {}); } }, 1000);
    }
    return { g, get active() { return active; }, on: () => active && g.on(), bar: () => (host ? host.bar() : ''), peer: (ip) => (active && seen[ip]) || null,
      halt(why) { if (!active || !/аварийн/.test(why) || (Date.now() - at < 2500 && !/нажата/.test(why))) return; /* только что вернули игре: прежний аварийный свет ещё догорает, это не новая кнопка */ const d = o.fleet.selOnline()[0], st = d && d.client && d.client.state; host.cmd('alarm', st && st.on === false ? 'dark' : 'light').catch(() => {}); } };
  }
  const GameLayer = { createGameLayers, install, dip, spark, FADE };
  if (typeof module !== 'undefined' && module.exports) module.exports = GameLayer;
  else root.GameLayer = GameLayer;
})(typeof globalThis !== 'undefined' ? globalThis : this);
