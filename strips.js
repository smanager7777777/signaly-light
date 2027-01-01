/*
 * strips.js — ленты в игровом режиме: сколько их, где какая кончается и как на них ложатся свет главы и показатели. Без DOM и сети.
 * Подключение: до game-layer.js; window.Strips / require('./strips.js').
 *
 * Лента — выход контроллера (WLED: Config → LED Preferences, по выходу на ленту). Ленты одного контроллера идут в нём подряд: 4 по 300 — это 1200 светодиодов.
 * Выход один, а светодиодов в нём две, три или больше полных лент (conf.per, обычно 300) — ленты соединены цепочкой, делим сами; другое число — руками (conf.by).
 *
 * outs(ответ /json/cfg) → [{start, len}]                 выходы контроллера
 * list([{ip, mac, name, count, outs}], conf) → [{i, k, ip, name, start, len}]   ленты подряд по всем контроллерам
 * fit(сценарий, ленты, conf, {ip: сколько участков умеет контроллер}) → сценарий для этих лент (исходный не меняется):
 *   mode 'each' — на каждой ленте вся картина; 'one' — одна картина на все ленты подряд. В сценарии контроллеров несколько — первой ленте первый, второй второй, дальше по кругу.
 *   Участков не хватает — одна картина ложится на две или больше соседних лент.
 * place(участки, n) → {id: [[с, до)…]}                    показатели на ленте из n светодиодов: своего размера, от того же края
 * spots(cfg, ленты) → [{i, zones: [{z, leds}]}]           какие показатели на какой ленте: at 'one' — на выбранной, 'all' — на каждой, 'split' — полосы на выбранной, системы на следующей
 * learn(fleet) — спросить контроллеры о выходах; of(fleet, conf) — ленты отмеченных контроллеров; sig(ленты) — подпись: поменялась — раскладывать заново; longest(client) — самый длинный выход
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), MAX = 16, BIG = 0.5;

  function outs(j) {
    const l = j && j.hw && j.hw.led && j.hw.led.ins; if (!Array.isArray(l)) return null;
    const r = l.filter((x) => x && x.len > 0).map((x) => ({ start: Math.max(0, x.start | 0), len: x.len | 0 })).sort((a, b) => a.start - b.start); return r.length ? r : null;
  }
  // куски одного контроллера
  function cut(d, conf) {
    const n = d.count | 0; if (!(n > 0)) return []; const man = conf && conf.by && conf.by[d.mac || d.ip], per = (conf && conf.per) || 300;
    const even = (k) => Array.from({ length: k }, (_, i) => { const a = Math.round(i * n / k); return { start: a, len: Math.round((i + 1) * n / k) - a }; });
    if (man) return even(clamp(man, 1, Math.min(MAX, n)));
    const o = (d.outs || []).map((x) => ({ start: x.start, len: Math.min(x.len, n - x.start) })).filter((x) => x.len > 0);
    if (o.length > 1) return o.slice(0, MAX); const k = Math.round(n / per); return k > 1 && Math.abs(n - k * per) <= k * 2 ? even(Math.min(MAX, k)) : even(1);
  }
  function list(devs, conf) {
    const r = []; devs.forEach((d) => { const l = cut(d, conf); l.forEach((x, k) => { if (r.length < MAX) r.push({ i: r.length, k, of: l.length, ip: d.ip, name: d.name || d.ip, start: x.start, len: x.len }); }); }); return r;
  }
  const sig = (l) => l.map((s) => s.ip + ':' + s.start + '+' + s.len).join(' ');

  // ---------- свет главы ----------
  function fit(s, strips, conf, maxseg) {
    if (!s || !strips.length || !s.devices.length) return s; const one = conf && conf.mode === 'one', by = {}, zones = [], tracks = {}, D = s.devices, of = (key) => s.zones.filter((z) => z.dev === key);
    strips.forEach((x) => { (by[x.ip] = by[x.ip] || []).push(x); });
    const add = (ip, z, a, b, tag) => { const id = z.id + '@' + tag; zones.push({ id, name: z.name, dev: ip, start: a, stop: b }); tracks[id] = s.tracks[z.id] || []; };
    const total = strips.reduce((q, x) => q + x.len, 0), at = {}; let off = 0; strips.forEach((x) => { at[x.i] = off; off += x.len; });
    Object.keys(by).forEach((ip) => {
      const l = by[ip], lim = (maxseg && maxseg[ip]) || 32, each = Math.max(1, ...D.map((d) => of(d.key).length));
      // соседние ленты под одной картиной, если участков не хватает на каждую
      const per = Math.max(1, Math.floor(lim / each)), size = Math.ceil(l.length / per); let g = [];
      for (let i = 0; i < l.length; i += size) { const q = l.slice(i, i + size), e = q[q.length - 1]; g.push({ i: q[0].i, start: q[0].start, len: e.start + e.len - q[0].start, at: at[q[0].i] }); }
      if (one) g = g.length && l.length > 1 ? [{ i: l[0].i, start: l[0].start, len: l[l.length - 1].start + l[l.length - 1].len - l[0].start, at: at[l[0].i] }] : g;
      g.forEach((x) => {
        const d = one ? D[0] : D[x.i % D.length], L = d.leds;
        of(d.key).forEach((z) => {
          let a, b; if (one) { a = Math.round(z.start * total / L) - x.at; b = Math.round(z.stop * total / L) - x.at; a = clamp(a, 0, x.len); b = clamp(b, 0, x.len); if (b <= a) return; } else { a = clamp(Math.round(z.start * x.len / L), 0, x.len - 1); b = clamp(Math.round(z.stop * x.len / L), a + 1, x.len); }
          add(ip, z, x.start + a, x.start + b, x.i);
        });
      });
    });
    return Object.assign({}, s, { devices: Object.keys(by).map((ip) => { const l = by[ip]; return { key: ip, name: '', ip, leds: Math.max(...l.map((x) => x.start + x.len)) }; }), zones, tracks });
  }

  // ---------- показатели ----------
  const tidy = (l, gap) => { const r = l.slice().sort((a, b) => a[0] - b[0]), o = []; r.forEach((x) => { const p = o[o.length - 1]; if (p && x[0] <= p[1] + gap) p[1] = Math.max(p[1], x[1]); else o.push(x.slice()); }); return o; };
  function place(zones, n) {
    const res = {}, byN = {}; zones.forEach((z) => { (byN[z.n] = byN[z.n] || []).push(z); });
    Object.keys(byN).forEach((k) => {
      const N = +k, zs = byN[k]; if (N === n) { zs.forEach((z) => { res[z.id] = z.leds; }); return; }
      const bl = tidy([].concat(...zs.map((z) => z.leds)), 2), sum = bl.reduce((s, x) => s + x[1] - x[0], 0), big = sum > N * BIG || sum > n * 0.7;
      const move = (a, b) => {
        if (big) { const x = Math.min(n - 1, Math.round(a * n / N)); return [x, Math.max(x + 1, Math.round(b * n / N))]; }
        const c = bl.find((x) => a >= x[0] && b <= x[1]), m = (c[0] + c[1]) / 2, w = c[1] - c[0], to = clamp(c[1] === N || m > N * 2 / 3 ? c[0] + n - N : c[0] === 0 || m < N / 3 ? c[0] : Math.round(m * n / N - w / 2), 0, Math.max(0, n - w)); return [clamp(to + a - c[0], 0, n - 1), clamp(to + b - c[0], 1, n)];
      };
      zs.forEach((z) => { res[z.id] = z.leds.map(([a, b]) => move(a, b)); });
    });
    return res;
  }
  function spots(cfg, strips) {
    const c = cfg.strips || {}, zs = (cfg.zones || []).filter((z) => z.on && z.gauge), main = strips.length ? clamp((c.strip || 1) - 1, 0, strips.length - 1) : 0, next = (main + 1) % Math.max(1, strips.length), kind = (z) => ((cfg.gauges || []).find((g) => g.id === z.gauge) || {}).kind;
    return strips.map((s, i) => { const l = c.at === 'all' ? zs : c.at === 'split' && strips.length > 1 ? zs.filter((z) => (kind(z) === 'sys' ? next : main) === i) : i === main ? zs : [], p = place(zs, s.len); return { i, zones: l.map((z) => ({ z, leds: p[z.id] })) }; });
  }

  // ---------- что знают контроллеры ----------
  const info = (fleet, d) => ({ ip: d.ip, mac: d.mac, name: fleet.name(d), count: (d.client && d.client.count) || 0, outs: d.client && d.client.outs });
  function learn(fleet, now) {
    const t = now || Date.now(); fleet.selOnline().forEach((d) => { const c = d.client; if (!c || !c.liveCfg || !c.count || (d.outsAt && (d.outsN === c.count ? c.outs || t - d.outsAt < 15000 : t - d.outsAt < 1500))) return; d.outsAt = t; d.outsN = c.count; c.liveCfg(2500).catch(() => {}); });
  }
  const of = (fleet, conf) => list(fleet.selected().filter((d) => d.client && d.client.count).map((d) => info(fleet, d)), conf);
  const longest = (c) => { const n = (c && c.count) || 0, o = c && c.outs; return o && o.length > 1 ? Math.max(...o.map((x) => x.len)) : n; };
  const segs = (fleet) => { const r = {}; fleet.selected().forEach((d) => { const i = d.client && d.client.info; if (i && i.leds && i.leds.maxseg) r[d.ip] = i.leds.maxseg; }); return r; };

  const Strips = { MAX, outs, list, sig, fit, place, spots, learn, of, longest, segs };
  if (typeof module !== 'undefined' && module.exports) module.exports = Strips;
  else root.Strips = Strips;
})(typeof globalThis !== 'undefined' ? globalThis : this);
