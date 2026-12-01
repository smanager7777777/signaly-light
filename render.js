/*
 * render.js — картинка ленты в момент t: предпросмотр сценария без железа и «живые» эффекты браузера.
 * Эффекты WLED здесь приближены по их формулам (скорость, ширина, период) — на ленте похоже, но не точь-в-точь.
 * Случайность — детерминированная (от номера зоны и времени): один и тот же t даёт одну и ту же картинку.
 * Подключение: после scene.js; window.Render / require('./render.js').
 */
(function (root) {
  'use strict';
  const Scene = root.Scene || (typeof require === 'function' ? require('./scene.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  // детерминированный «случай» 0…1 от трёх целых
  function hash(a, b, c) {
    let h = 0x9E3779B9 ^ Math.imul(a | 0, 0x85EBCA6B);
    h = Math.imul(h ^ (h >>> 16), 0x7FEB352D);
    h ^= Math.imul(b | 0, 0xC2B2AE35);
    h = Math.imul(h ^ (h >>> 15), 0x846CA68B);
    h ^= Math.imul(c | 0, 0x27D4EB2F);
    h = Math.imul(h ^ (h >>> 16), 0x9E3779B1);
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  }
  function seedOf(s) { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
  const blend = (a, b, p) => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * p));
  const scale = (c, k) => [Math.round(c[0] * k), Math.round(c[1] * k), Math.round(c[2] * k)];
  // цветовой круг WLED (color_wheel)
  function wheel(p) {
    p = 255 - (p & 255);
    if (p < 85) return [255 - p * 3, 0, p * 3];
    if (p < 170) { p -= 85; return [0, p * 3, 255 - p * 3]; }
    p -= 170; return [p * 3, 255 - p * 3, 0];
  }
  const sin8 = (x) => 128 + 127 * Math.sin((2 * Math.PI * (((x % 256) + 256) % 256)) / 256);

  // «Сбой»: уровень 0…1 зоны в момент t (одинаково в предпросмотре и на ленте).
  // sx — скорость смены (шаг 50…1070 мс), ix — доля сбоев (до 60 % шагов).
  function liveLevel(look, t, seed) {
    if (!look || look.fx !== 'glitch') return 1;
    const step = 50 + (255 - look.sx) * 4;
    const slot = Math.floor(t / step);
    if (hash(seed, slot, 1) >= (look.ix / 255) * 0.6) return 1;
    return hash(seed, slot, 2) < 0.6 ? 0 : 0.3;
  }

  // цвета эффекта на n светодиодов (без яркости зоны)
  function fxColors(look, n, t, seed) {
    const c0 = Scene.rgb(look.c[0]), c1 = Scene.rgb(look.c[1]);
    const sx = look.sx, ix = look.ix;
    const out = new Array(n);
    const fill = (c) => { for (let i = 0; i < n; i++) out[i] = c; return out; };
    switch (look.fx) {
      case 'off': return fill([0, 0, 0]);
      case 'solid': return fill(c0);
      case 'glitch': return fill(c0);
      case 'blink': {
        const per = (255 - sx) * 20 + 50, on = 25 + (per * ix) / 256;
        return fill(t % per < on ? c0 : c1);
      }
      case 'strobe': {
        const per = (255 - sx) * 20 + 50;
        return fill(t % per < 25 ? c0 : c1);
      }
      case 'breathe': {
        const per = 209715 / ((sx >> 3) + 10);
        const lum = 30 + 225 * (0.5 - 0.5 * Math.cos((2 * Math.PI * (t % per)) / per));
        return fill(blend(c1, c0, lum / 255));
      }
      case 'gradient': {
        const per = 65536 / ((sx >> 2) + 1);
        const pp = ((t % per) / per) * n, brd = Math.max(1, ix / 2);
        for (let i = 0; i < n; i++) {
          const d = Math.min(Math.abs(pp - i), Math.abs(pp - n - i), Math.abs(pp + n - i));
          out[i] = blend(c0, c1, d < brd ? d / brd : 1);
        }
        return out;
      }
      case 'gradfix': {
        for (let i = 0; i < n; i++) out[i] = blend(c0, c1, n > 1 ? i / (n - 1) : 0);
        return out;
      }
      case 'rainbow': {
        const counter = (Math.floor(t * ((sx >> 2) + 2)) & 0xFFFF) >> 8;
        const spread = 16 << Math.floor(ix / 29);
        for (let i = 0; i < n; i++) out[i] = wheel(Math.floor((i * spread) / Math.max(1, n)) + counter);
        return out;
      }
      case 'running': {
        const xs = ix >> 2, counter = Math.floor((t * sx) / 512);
        for (let i = 0; i < n; i++) out[i] = blend(c1, c0, sin8(i * xs - counter) / 255);
        return out;
      }
      case 'sparkle': {
        const slot = Math.floor(t / (10 + (255 - sx) * 2));
        fill(c1);
        if (n) out[Math.floor(hash(seed, slot, 3) * n)] = c0;
        return out;
      }
      case 'fire': {
        const slot = Math.floor(t / (40 + (255 - sx)));
        const lum = Math.max(c0[0], c0[1], c0[2]) / (Math.floor((256 - ix) / 16) + 1);
        for (let i = 0; i < n; i++) {
          const f = Math.floor(hash(seed + i, slot, 4) * lum);
          out[i] = [Math.max(0, c0[0] - f), Math.max(0, c0[1] - f), Math.max(0, c0[2] - f)];
        }
        return out;
      }
      default: { // 'wled' и всё неизвестное: волна c0/c1 — «здесь эффект контроллера»
        const counter = (t * (sx + 32)) / 2000;
        for (let i = 0; i < n; i++) out[i] = blend(c0, c1, 0.5 - 0.5 * Math.cos((i / 6 - counter) * 1.3));
        return out;
      }
    }
  }
  // вид с яркостью зоны и «живым» уровнем
  function lookColors(look, n, t, seed) {
    if (!look || look.fx === 'off' || !look.bri) return new Array(n).fill([0, 0, 0]);
    const k = (look.bri / 255) * liveLevel(look, t, seed);
    return fxColors(look, n, t, seed).map((c) => scale(c, k));
  }
  // зона в момент t с переходом от прошлой точки
  function zoneColors(s, zone, t) {
    const n = Math.max(0, zone.stop - zone.start), seed = seedOf(zone.id);
    const L = Scene.lookAt(s, zone.id, t);
    const cur = lookColors(L.look, n, t, seed);
    if (!L.prev || L.p >= 1) return cur;
    const prv = lookColors(L.prev, n, t, seed);
    return cur.map((c, i) => blend(prv[i], c, L.p));
  }
  // вся лента контроллера devKey: массив [r,g,b] на каждый светодиод.
  // opts: {n — число светодиодов (иначе из сценария), dim — 0…255 яркость оператора}
  function device(s, devKey, t, opts) {
    opts = opts || {};
    const d = s.devices.find((x) => x.key === devKey);
    const n = opts.n || (d ? d.leds : 0);
    const out = new Array(n).fill([0, 0, 0]);
    Scene.zonesOf(s, devKey).forEach((z) => {
      const cols = zoneColors(s, z, t);
      for (let g = z.start; g < Math.min(n, z.stop); g++) out[g] = cols[g - z.start];
    });
    const m = (Scene.masterAt(s, t) / 255) * ((opts.dim == null ? 255 : opts.dim) / 255);
    return m >= 1 ? out : out.map((c) => scale(c, m));
  }
  const hex = (c) => '#' + c.map((v) => clamp(v | 0, 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();

  const Render = { hash, seedOf, wheel, blend, liveLevel, fxColors, lookColors, zoneColors, device, hex };
  if (typeof module !== 'undefined' && module.exports) module.exports = Render;
  else root.Render = Render;
})(typeof globalThis !== 'undefined' ? globalThis : this);
