/*
 * score.js — партитура трека: что и когда в нём звучит (похоже на MIDI, но богаче). Без DOM и сети: переносится целиком.
 * Подключение: window.Score / require('./score.js'). Делают её analyze.js (без нейросети) и ai.js (Windows), играет fx.js.
 *
 * {
 *   format: 'signaly-score', v: 1,
 *   key,                                  // отпечаток файла звука (тот же, что audio.key сценария и media.js)
 *   name, len,                            // имя файла, длина, мс
 *   engine: 'dsp'|'ai'|'live', ev: 3,     // чем разобрано и версия разбора (новее — можно разобрать заново)
 *   bpm, meter,                           // средний темп, долей в такте
 *   beats: [мс…], bars: [номер доли…],    // доли и сильные доли (номера в beats)
 *   tonic: 0–11|-1, mode: 'major'|'minor'|'',
 *   phrases: [номер такта…],              // с каких тактов начинаются фразы (номера в bars); пусто — разобрано до Свет-10
 *   parts: [{t, end, kind, label, energy 0–100, rep}],   // label — одинаковая музыка = одна буква; rep — который раз она звучит
 *   moments: [{t, dur, kind: 'drop'|'build'|'stop'|'crash'|'fill', v 0–100, conf 0–100}],
 *   tracks: {kick: [[t, dur, сила 0–100, высота MIDI или −1, уверенность 0–100], …], …},
 *   rate: 25, curves: {loud: '<base64, байт на точку>', …},   // плавные кривые, точек в секунду — rate
 *   edits: [{op: 'add'|'del'|'set', tr, t, …}],              // правки человека: отдельно, переживают повторный разбор
 * }
 * Времена — целые мс от начала файла. Дорожки — TRACKS, кривые — CURVES, части — PARTS.
 */
(function (root) {
  'use strict';
  const FORMAT = 'signaly-score', VERSION = 1, RATE = 25;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const TRACKS = {
    kick: { name: 'Бочка', group: 'drums', col: '#FF5A3C' }, snare: { name: 'Малый', group: 'drums', col: '#FFC24A' },
    hat: { name: 'Тарелки', group: 'drums', col: '#9FE8FF' }, cym: { name: 'Крэш', group: 'drums', col: '#FFFFFF' },
    tom: { name: 'Томы', group: 'drums', col: '#D9874A' }, bass: { name: 'Бас', group: 'notes', col: '#7A5CFF', pitch: 1 },
    lead: { name: 'Мелодия', group: 'notes', col: '#3CE0A0', pitch: 1 }, vocal: { name: 'Голос', group: 'notes', col: '#FF6FB5', pitch: 1 },
    chord: { name: 'Аккорды', group: 'notes', col: '#5CA8FF', pitch: 1 },
  };
  const ORDER = Object.keys(TRACKS);
  const CURVES = {
    loud: 'Громкость', bright: 'Яркость тембра', energy: 'Энергия', tension: 'Напряжение',
    low: 'Низ', mid: 'Середина', high: 'Верх', vocal: 'Голос', wide: 'Ширина стерео',
  };
  const PARTS = { intro: 'Вступление', verse: 'Куплет', build: 'Нарастание', drop: 'Сброс', chorus: 'Припев', break: 'Затишье', bridge: 'Бридж', solo: 'Проигрыш', outro: 'Финал' };
  const MOMENTS = { drop: 'Сброс', build: 'Нарастание', stop: 'Пауза', crash: 'Крэш', fill: 'Сбивка' };
  const LIMITS = { len: 4 * 3600 * 1000, events: 40000, beats: 60000, parts: 400, moments: 4000, edits: 20000 };

  // ---------- кривые: байт на точку, base64 ----------
  function enc(arr) { // 0…1 → строка
    let s = '';
    for (let i = 0; i < arr.length; i++) s += String.fromCharCode(clamp(Math.round(arr[i] * 255), 0, 255));
    return root.btoa ? root.btoa(s) : Buffer.from(s, 'latin1').toString('base64');
  }
  function dec(b) { // строка → Uint8Array
    const s = root.atob ? root.atob(b) : Buffer.from(b, 'base64').toString('latin1'), u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }

  function create(o) {
    return Object.assign({ format: FORMAT, v: VERSION, key: '', name: '', len: 0, engine: 'dsp', ev: 0, bpm: 0, meter: 4, beats: [], bars: [], phrases: [],
      tonic: -1, mode: '', parts: [], moments: [], tracks: {}, rate: RATE, curves: {}, edits: [] }, o || {});
  }
  const int = (x, a, b, d) => { const v = Math.round(+x); return isFinite(v) && x !== null && x !== '' ? clamp(v, a, b) : d; };
  // событие: [t, dur, сила, высота, уверенность] → исправленное или null
  function event(e, len) {
    if (!Array.isArray(e)) return null;
    const t = int(e[0], -1, LIMITS.len, null);
    if (t == null || t < 0 || (len && t >= len)) return null;
    const p = e[3] == null ? -1 : +e[3];
    return [t, int(e[1], 0, 600000, 0), int(e[2], 0, 100, 60), isFinite(p) && p >= 0 ? clamp(Math.round(p * 10) / 10, 0, 127) : -1, int(e[4], 0, 100, 100)];
  }
  // проверка и починка: → {ok, score, warnings}
  function validate(x) {
    if (!isObj(x) || x.format !== FORMAT) return { ok: false, error: 'это не партитура' };
    if (x.v > VERSION) return { ok: false, error: 'партитура из более новой версии программы — обновите эту' };
    const w = [], len = int(x.len, 0, LIMITS.len, 0);
    const s = create({ key: String(x.key || '').slice(0, 64), name: String(x.name || '').slice(0, 200), len, engine: ['dsp', 'ai', 'live'].includes(x.engine) ? x.engine : 'dsp', ev: int(x.ev, 0, 1e6, 0),
      bpm: clamp(Math.round((+x.bpm || 0) * 100) / 100, 0, 400), meter: int(x.meter, 1, 16, 4), tonic: int(x.tonic, -1, 11, -1), mode: x.mode === 'major' || x.mode === 'minor' ? x.mode : '' });
    const nums = (a, n) => (Array.isArray(a) ? a.filter((v) => isFinite(v)).slice(0, n).map((v) => Math.round(v)) : []);
    s.beats = nums(x.beats, LIMITS.beats).filter((t) => t >= 0 && (!len || t <= len)).sort((a, b) => a - b).filter((t, i, a) => !i || t > a[i - 1]);
    s.bars = nums(x.bars, LIMITS.beats).filter((i) => i >= 0 && i < s.beats.length).sort((a, b) => a - b);
    s.phrases = nums(x.phrases, LIMITS.beats).filter((i) => i >= 0 && i < s.bars.length).sort((a, b) => a - b);
    s.parts = (Array.isArray(x.parts) ? x.parts : []).filter(isObj).slice(0, LIMITS.parts).map((p) => ({ t: int(p.t, 0, len, 0), end: int(p.end, 0, len, len), kind: PARTS[p.kind] ? p.kind : 'verse',
      label: String(p.label || '').slice(0, 8), energy: int(p.energy, 0, 100, 50), rep: int(p.rep, 0, 1000, 0) })).filter((p) => p.end > p.t).sort((a, b) => a.t - b.t);
    s.moments = (Array.isArray(x.moments) ? x.moments : []).filter((m) => isObj(m) && MOMENTS[m.kind]).slice(0, LIMITS.moments).map((m) => ({ t: int(m.t, 0, len, 0), dur: int(m.dur, 0, 600000, 0), kind: m.kind,
      v: int(m.v, 0, 100, 60), conf: int(m.conf, 0, 100, 100) })).sort((a, b) => a.t - b.t);
    ORDER.forEach((k) => {
      const a = isObj(x.tracks) && Array.isArray(x.tracks[k]) ? x.tracks[k] : [];
      if (a.length > LIMITS.events) w.push(TRACKS[k].name + ': слишком много событий, лишние отброшены');
      const r = a.slice(0, LIMITS.events).map((e) => event(e, len)).filter(Boolean).sort((p, q) => p[0] - q[0]);
      if (r.length) s.tracks[k] = r;
    });
    s.rate = int(x.rate, 1, 100, RATE);
    Object.keys(CURVES).forEach((k) => { if (isObj(x.curves) && typeof x.curves[k] === 'string' && x.curves[k].length < LIMITS.len / 1000 * 100 * 1.4 && /^[A-Za-z0-9+/]*={0,2}$/.test(x.curves[k])) s.curves[k] = x.curves[k]; });
    s.edits = (Array.isArray(x.edits) ? x.edits : []).filter((e) => isObj(e) && ['add', 'del', 'set'].includes(e.op) && (TRACKS[e.tr] || e.tr === 'part') && isFinite(e.t)).slice(0, LIMITS.edits);
    return { ok: true, score: s, warnings: w };
  }
  function parse(text) {
    let x;
    try { x = JSON.parse(text); } catch (e) { return { ok: false, error: 'партитура повреждена' }; }
    return validate(x);
  }
  const toText = (s) => JSON.stringify(s);

  // ---------- правки ----------
  const NEAR = 25; // правка находит «своё» событие по дорожке и времени (±25 мс) — и после повторного разбора
  function near(list, t, pitch) {
    let bi = -1, bd = NEAR + 1;
    for (let i = 0; i < list.length; i++) {
      const d = Math.abs(list[i][0] - t) + (pitch != null && pitch >= 0 && list[i][3] >= 0 ? Math.min(20, Math.abs(list[i][3] - pitch) * 8) : 0);
      if (d < bd) { bd = d; bi = i; }
    }
    return bi;
  }
  // партитура с применёнными правками (исходная не меняется)
  function effective(s) {
    if (!s.edits || !s.edits.length) return s;
    const r = Object.assign({}, s, { tracks: {}, parts: s.parts.map((p) => Object.assign({}, p)) });
    ORDER.forEach((k) => { if (s.tracks[k]) r.tracks[k] = s.tracks[k].map((e) => e.slice()); });
    s.edits.forEach((e) => {
      if (e.tr === 'part') {
        const p = r.parts.find((q) => Math.abs(q.t - e.t) < 1500);
        if (e.op === 'set' && p) { if (PARTS[e.kind]) p.kind = e.kind; if (isFinite(e.energy)) p.energy = clamp(+e.energy, 0, 100); }
        return;
      }
      const l = r.tracks[e.tr] || (r.tracks[e.tr] = []);
      if (e.op === 'add') { const n = event([e.t, e.dur, e.vel, e.pitch, 100], s.len); if (n) l.push(n); return; }
      const i = near(l, e.t, e.p0);
      if (i < 0) return;
      if (e.op === 'del') l.splice(i, 1);
      else { const c = l[i], n = event([e.t1 == null ? c[0] : e.t1, e.dur == null ? c[1] : e.dur, e.vel == null ? c[2] : e.vel, e.pitch == null ? c[3] : e.pitch, 100], s.len); if (n) l[i] = n; }
    });
    Object.keys(r.tracks).forEach((k) => r.tracks[k].sort((a, b) => a[0] - b[0]));
    return r;
  }

  // ---------- чтение ----------
  // номер последнего элемента с временем ≤ t (−1 — раньше первого); f — как взять время
  function last(a, t, f) {
    let lo = 0, hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if ((f ? f(a[m]) : a[m]) <= t) lo = m + 1; else hi = m; }
    return lo - 1;
  }
  // партитура, готовая к игре: кривые раскрыты, доли пронумерованы
  function open(src) {
    const s = effective(src), cur = {};
    Object.keys(s.curves || {}).forEach((k) => { cur[k] = dec(s.curves[k]); });
    const barOf = new Int32Array(s.beats.length).fill(-1), inBar = new Int32Array(s.beats.length);
    for (let i = 0, b = -1, st = 0; i < s.beats.length; i++) {
      if (b + 1 < s.bars.length && s.bars[b + 1] === i) { b++; st = i; }
      barOf[i] = b; inBar[i] = b < 0 ? ((i - (s.bars[0] || 0)) % s.meter + s.meter) % s.meter : i - st;
    }
    return {
      src, score: s, len: s.len, tracks: s.tracks, parts: s.parts, moments: s.moments, beats: s.beats, bars: s.bars, phrases: s.phrases && s.phrases.length ? s.phrases : s.bars.map((_, i) => i).filter((i) => i % 4 === 0), barOf, inBar, curves: cur, rate: s.rate,
      curve(name, t) { // 0…1 с плавной подстановкой между точками
        const c = cur[name];
        if (!c || !c.length) return 0;
        const x = clamp((t / 1000) * s.rate, 0, c.length - 1), i = Math.floor(x), f = x - i;
        return (c[i] + ((i + 1 < c.length ? c[i + 1] : c[i]) - c[i]) * f) / 255;
      },
      beatAt(t) { // {i, phase 0…1, period, bar, inBar}
        const b = s.beats, i = last(b, t);
        if (i < 0 || !b.length) return { i: -1, phase: 0, period: s.bpm ? 60000 / s.bpm : 500, bar: -1, inBar: 0 };
        const per = i + 1 < b.length ? b[i + 1] - b[i] : i ? b[i] - b[i - 1] : 500;
        return { i, phase: clamp((t - b[i]) / per, 0, 1), period: per, bar: barOf[i], inBar: inBar[i] };
      },
      partAt(t) { const i = last(s.parts, t, (p) => p.t); return i >= 0 && t < s.parts[i].end ? i : -1; },
    };
  }
  // сколько чего — для подписи
  function summary(s) {
    const n = {}; ORDER.forEach((k) => { if (s.tracks[k]) n[k] = s.tracks[k].length; });
    return { bpm: Math.round(s.bpm), parts: s.parts.length, drops: s.moments.filter((m) => m.kind === 'drop').length, events: n, total: Object.values(n).reduce((a, b) => a + b, 0) };
  }
  // новый разбор того же трека: правки человека переезжают
  const carry = (fresh, old) => Object.assign(fresh, { edits: old && Array.isArray(old.edits) ? old.edits : [] });

  const Score = { FORMAT, VERSION, RATE, TRACKS, ORDER, CURVES, PARTS, MOMENTS, LIMITS, create, validate, parse, toText, event, effective, near, open, last, enc, dec, summary, carry };
  if (typeof module !== 'undefined' && module.exports) module.exports = Score;
  else root.Score = Score;
})(typeof globalThis !== 'undefined' ? globalThis : this);
