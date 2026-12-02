/*
 * midi.js — разбор MIDI-файлов (Standard MIDI File, формат 0 и 1). Без DOM: переносится целиком.
 * Подключение: <script src="midi.js"></script> → window.Midi; в Node — require('./midi.js').
 *
 * parse(ArrayBuffer | Uint8Array) → {format, ppq, tracks: [{name, notes}], notes: [{t, dur (мс), note, vel, ch, track}],
 *   tempos: [{tick, t, us}], bpm (первый темп), len (мс)}. Время — по карте темпов (все дорожки, мета-событие 0x51);
 *   деление SMPTE (отрицательное) — кадры × тики в секунду. Нота с громкостью 0 — «отпущена».
 * build(notes, o) — обратное: простой файл формата 0 (для проверок).
 */
(function (root) {
  'use strict';
  function parse(buf) {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let p = 0;
    const need = (n) => { if (p + n > b.length) throw new Error('файл MIDI обрезан'); };
    const u32 = () => { need(4); const v = (b[p] << 24 >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]; p += 4; return v; };
    const u16 = () => { need(2); const v = (b[p] << 8) | b[p + 1]; p += 2; return v; };
    const str4 = () => { need(4); const s = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]); p += 4; return s; };
    const vlq = () => { let v = 0; for (let i = 0; i < 4; i++) { need(1); const c = b[p++]; v = (v << 7) | (c & 0x7f); if (!(c & 0x80)) return v; } throw new Error('ошибка в длине события'); };
    // RIFF-обёртка (.rmi)
    if (b.length > 20 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF') {
      p = 12;
      while (p + 8 < b.length && str4() !== 'data') { const n = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24); p += 4 + n; }
      p += 4;
    }
    if (str4() !== 'MThd') throw new Error('это не MIDI-файл');
    const hl = u32(), format = u16(), ntr = u16(), div = u16();
    p += hl - 6;
    const smpte = div & 0x8000;
    const ppq = smpte ? 0 : div;
    const tps = smpte ? (256 - (div >> 8)) * (div & 0xff) : 0; // тиков в секунду (SMPTE)
    const raw = [], tempos = [], names = [];
    for (let tr = 0; tr < ntr && p < b.length; tr++) {
      const id = str4(), len = u32(), end = p + len;
      if (id !== 'MTrk') { p = end; tr--; continue; }
      let tick = 0, run = 0;
      names[tr] = '';
      while (p < end) {
        tick += vlq();
        need(1);
        let st = b[p];
        if (st & 0x80) p++; else if (run) st = run; else throw new Error('нет статуса события');
        if (st === 0xff) {
          const type = b[p++], n = vlq(); need(n);
          if (type === 0x51 && n === 3) tempos.push({ tick, us: (b[p] << 16) | (b[p + 1] << 8) | b[p + 2] });
          if (type === 0x03 && !names[tr]) names[tr] = new TextDecoder('utf-8').decode(b.subarray(p, p + n));
          p += n;
          if (type === 0x2f) break;
        } else if (st === 0xf0 || st === 0xf7) { const n = vlq(); need(n); p += n; }
        else {
          run = st;
          const hi = st & 0xf0, ch = st & 0x0f;
          const d1 = b[p++], d2 = hi === 0xc0 || hi === 0xd0 ? 0 : b[p++];
          if (hi === 0x90 && d2 > 0) raw.push({ tick, on: true, note: d1, vel: d2, ch, track: tr });
          else if (hi === 0x80 || (hi === 0x90 && d2 === 0)) raw.push({ tick, on: false, note: d1, ch, track: tr });
        }
      }
      p = end;
    }
    // карта темпов: тик → мс
    tempos.sort((a, c) => a.tick - c.tick);
    if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, us: 500000 });
    let acc = 0;
    tempos.forEach((x, i) => { if (i) acc += ((x.tick - tempos[i - 1].tick) * tempos[i - 1].us) / ppq / 1000; x.t = acc; });
    const ms = (tick) => {
      if (smpte) return (tick / tps) * 1000;
      let lo = 0, hi = tempos.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tempos[m].tick <= tick) lo = m; else hi = m - 1; }
      const x = tempos[lo];
      return x.t + ((tick - x.tick) * x.us) / ppq / 1000;
    };
    // ноты: включение ↔ ближайшее выключение той же ноты и канала
    raw.sort((a, c) => a.tick - c.tick || (a.on === c.on ? 0 : a.on ? 1 : -1));
    const open = {}, notes = [];
    raw.forEach((e) => {
      const k = e.track + ':' + e.ch + ':' + e.note;
      if (e.on) (open[k] = open[k] || []).push(e);
      else if (open[k] && open[k].length) { const s = open[k].shift(); notes.push({ t: ms(s.tick), dur: Math.max(1, ms(e.tick) - ms(s.tick)), note: s.note, vel: s.vel, ch: s.ch, track: s.track }); }
    });
    Object.keys(open).forEach((k) => open[k].forEach((s) => notes.push({ t: ms(s.tick), dur: 250, note: s.note, vel: s.vel, ch: s.ch, track: s.track })));
    notes.sort((a, c) => a.t - c.t || a.note - c.note);
    notes.forEach((x) => { x.t = Math.round(x.t * 10) / 10; x.dur = Math.round(x.dur * 10) / 10; });
    const tracks = names.map((name, i) => ({ name, notes: notes.filter((x) => x.track === i).length }));
    const len = notes.reduce((m, x) => Math.max(m, x.t + x.dur), 0);
    return { format, ppq, smpte: !!smpte, tracks, notes, tempos, bpm: Math.round((60000000 / tempos[0].us) * 10) / 10, len: Math.round(len) };
  }

  // простой файл формата 0: notes [{t, dur, note, vel, ch}] (мс), o: {bpm 120, ppq 480}
  function build(notes, o) {
    o = o || {};
    const ppq = o.ppq || 480, us = Math.round(60000000 / (o.bpm || 120));
    const tk = (msv) => Math.round((msv * 1000 * ppq) / us);
    const ev = [];
    notes.forEach((x) => { ev.push([tk(x.t), 0x90 | (x.ch || 0), x.note, x.vel || 100]); ev.push([tk(x.t + x.dur), 0x80 | (x.ch || 0), x.note, 0]); });
    ev.sort((a, c) => a[0] - c[0] || (a[1] & 0xf0) - (c[1] & 0xf0));
    const out = [];
    const v = (n) => { const s = [n & 0x7f]; while ((n >>= 7)) s.unshift((n & 0x7f) | 0x80); return s; };
    out.push(0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255);
    let last = 0;
    ev.forEach((e) => { out.push(...v(e[0] - last), e[1], e[2], e[3]); last = e[0]; });
    out.push(0, 0xff, 0x2f, 0);
    const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (ppq >> 8) & 255, ppq & 255];
    const n = out.length;
    return new Uint8Array(head.concat([0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255], out));
  }

  const Midi = { parse, build };
  if (typeof module !== 'undefined' && module.exports) module.exports = Midi;
  else root.Midi = Midi;
})(typeof globalThis !== 'undefined' ? globalThis : this);
