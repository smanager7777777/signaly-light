/*
 * parts.js — части ленты: у каждой части (или отдельных светодиодов, или всей ленты) свой свет и свои ограничения. Без DOM и сети.
 * Подключение: после score.js, fx.js, presets.js, director.js, ambient.js; window.Parts / require('./parts.js').
 *
 * Часть: {id, name, on, leds: [[с, до)…] — номера с нуля из n светодиодов (лента другой длины — место то же по доле), n, kind (KINDS), set — режим для «под музыку» или вид для «без музыки»,
 *   col: {palette, colors, pid} — цвета (пусто — как у режима), c — цвет для «Один цвет», bri 5…100, speed 0…100 | null — как у вида, hear [HEAR…] — что слушать (пусто — всё), soft — без вспышек, rev — с конца;
 *   для «бегущего света»: every — раз в сколько секунд, dur — за сколько пробегает, len — длина, % места, c — цвет, tail — цвет хвоста, share — сколько занимает хвост, %, dir (DIRS)}
 * Настройки: {on, list: [часть…]}; прежний список waves (до Свет-21) norm() сам превращает в части. Кто ниже в списке — лежит поверх; речь помощника (voicelight.js) — поверх частей.
 * normSets([{id, name, list, rest — свет остальной ленты без музыки}]) — наборы частей под именем; paces(части) — как часто бегущие бегут на самом деле: вместе не чаще трёх раз в секунду.
 *
 * createParts({now(), music() → {score, t} | null — что играет и какое место должно быть видно, preset(часть, score) → набор fx.js, color(часть) → {palette, colors} | null, changed(why)}) →
 *   layers — два слоя для overlay.js; set(настройки), cfg; run(да / нет, почему) — показывать или остановлено; mark(id, мс) — подсветить края части; feed(дорожка, событие) — живой звук; touch() — режимы или наборы цветов поменялись снаружи; restart(id) — пустить бегущий свет сейчас
 * parseLeds('1–74, 100, 1–222 через 10', n) → куски или null; tellLeds(куски) → то же словами; rest(части, n) — всё, что не занято
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Fx = root.Fx || (req ? req('./fx.js') : null), Score = root.Score || (req ? req('./score.js') : null), Presets = root.Presets || (req ? req('./presets.js') : null), Director = root.Director || (req ? req('./director.js') : null), Ambient = root.Ambient || (req ? req('./ambient.js') : null);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || '')), ease = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
  const KINDS = { music: ['Под музыку', 'свой режим, отзывается на музыку'], amb: ['Без музыки', 'светит сама, музыку не слышит'], color: ['Один цвет', 'ровный свет, не движется'], run: ['Бегущий свет', 'цвет пробегает по этому месту и повторяется; между проходами видно то, что под ним'], same: ['Как вся лента', 'только своя яркость'], dark: ['Темно', 'не горит никогда'] };
  const HEAR = { drums: ['Барабаны', ['kick', 'snare', 'hat', 'cym', 'tom', 'crash', 'fill']], bass: ['Бас', ['bass']], lead: ['Мелодия', ['lead', 'chord']], vocal: ['Голос', ['vocal']] };
  const DIRS = { fwd: 'Вперёд', back: 'Назад', alt: 'Туда и обратно', out: 'От середины', in: 'К середине' };
  const LIMIT = { parts: 32, ranges: 300, sets: 20, rate: 3 }, FADE = 700;
  const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

  // ---------- светодиоды: куски и запись словами ----------
  function tidy(l, n) {
    const r = (Array.isArray(l) ? l : []).filter((x) => Array.isArray(x)).map((x) => [clamp(Math.round(+x[0]) || 0, 0, n), clamp(Math.round(+x[1]) || 0, 0, n)]).filter((x) => x[1] > x[0]).sort((a, b) => a[0] - b[0]), out = [];
    r.forEach((x) => { const p = out[out.length - 1]; if (p && x[0] <= p[1]) p[1] = Math.max(p[1], x[1]); else out.push(x); }); return out.slice(0, LIMIT.ranges);
  }
  function parseLeds(text, n) {
    const s = String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[–—−]/g, '-').replace(/\s*-\s*/g, '-').replace(/кажд[а-я]+\s+(\d+)(-?[а-я]+)?/g, '1-' + n + '/$1').replace(/\s*(через|\/)\s*/g, '/'), out = [];
    for (const q of s.split(/[,;\s]+/).filter(Boolean)) {
      const m = /^(\d{1,5})(?:-(\d{1,5}))?(?:\/(\d{1,4}))?$/.exec(q); if (!m) return null; let a = +m[1], b = m[2] ? +m[2] : a; if (a > b) [a, b] = [b, a]; if (a < 1 || a > n) return null; b = Math.min(b, n);
      if (m[3]) { const st = +m[3]; if (st < 1) return null; for (let i = a; i <= b; i += st) out.push([i - 1, i]); } else out.push([a - 1, b]);
    }
    const r = tidy(out, n); return r.length ? r : null;
  }
  function tellLeds(l) {
    const out = []; for (let i = 0; i < l.length; i++) {
      const one = (k) => l[k] && l[k][1] - l[k][0] === 1; let k = i; if (one(i) && one(i + 1)) { const st = l[i + 1][0] - l[i][0]; while (one(k + 1) && l[k + 1][0] - l[k][0] === st) k++; if (k - i >= 3) { out.push((l[i][0] + 1) + '–' + (l[k][0] + 1) + ' через ' + st); i = k; continue; } }
      out.push(one(i) ? String(l[i][0] + 1) : (l[i][0] + 1) + '–' + l[i][1]);
    } return out.join(', ');
  }
  // место на ленте из n светодиодов: край соседних частей округляется одинаково, щелей не бывает
  const fit = (l, from, n) => (from === n ? l : tidy(l.map(([a, b]) => { const x = Math.min(n - 1, Math.round(a * n / from)); return [x, Math.max(x + 1, Math.round(b * n / from))]; }), n));
  const count = (l) => l.reduce((s, x) => s + x[1] - x[0], 0);
  function rest(parts, n) { let free = [[0, n]]; parts.forEach((p) => fit(p.leds, p.n, n).forEach(([a, b]) => { free = free.reduce((o, [x, y]) => { if (b <= x || a >= y) o.push([x, y]); else { if (a > x) o.push([x, a]); if (b < y) o.push([b, y]); } return o; }, []); })); return free; }
  // насколько два места совпадают, 0…1
  function alike(a, b, n) { const m = new Uint8Array(n); a.forEach(([x, y]) => m.fill(1, x, y)); let i = 0, u = count(a); b.forEach(([x, y]) => { for (let k = x; k < y; k++) if (m[k]) i++; else u++; }); return u ? i / u : 0; }

  // ---------- проверка ----------
  const num = (v, a, b, d) => (v !== null && v !== '' && isFinite(v) ? clamp(+v, a, b) : d), r1 = (v) => Math.round(v * 10) / 10;
  function normCol(c) { c = c || {}; const l = Array.isArray(c.colors) && c.colors.length === 5 && c.colors.every(isHex) ? c.colors.map((x) => x.toUpperCase()) : null, p = c.palette === 'custom' ? (l ? 'custom' : '') : Fx.PALETTES[c.palette] ? c.palette : ''; return { palette: p, colors: p === 'custom' ? l : null, pid: p === 'custom' && /^[\w-]{1,40}$/.test(String(c.pid || '')) ? String(c.pid) : '' }; }
  function normPart(x, i) {
    x = x && typeof x === 'object' ? x : {}; const n = Math.round(num(x.n, 1, 20000, 100)); let leds = tidy(x.leds, n); if (!leds.length) leds = [[0, n]]; const kind = KINDS[x.kind] ? x.kind : 'color';
    return { id: /^[\w-]{1,40}$/.test(String(x.id || '')) ? String(x.id) : uid('p'), name: String(x.name || '').trim().slice(0, 40) || 'Часть ' + ((i || 0) + 1), on: x.on !== false, leds, n, kind, set: String(x.set || (kind === 'amb' ? 'a-fire' : 'auto')).slice(0, 40), col: normCol(x.col), c: isHex(x.c) ? x.c.toUpperCase() : '#FF6A00',
      bri: Math.round(num(x.bri, 5, 100, 100)), speed: x.speed == null ? null : Math.round(num(x.speed, 0, 100, 40)), hear: Object.keys(HEAR).filter((k) => Array.isArray(x.hear) && x.hear.includes(k)), soft: !!x.soft, rev: !!x.rev,
      every: r1(num(x.every, 0.5, 600, 5)), dur: r1(num(x.dur, 0.3, 60, 2)), len: Math.round(num(x.len, 3, 100, 33)), tail: isHex(x.tail) ? x.tail.toUpperCase() : '#1432FF', share: Math.round(num(x.share, 0, 90, 60)), dir: DIRS[x.dir] ? x.dir : 'fwd' };
  }
  // до Свет-21 волны лежали отдельным списком поверх частей (x.waves): каждая становится частью вида «Бегущий свет» на том же месте, сверху
  function waves(list, l) {
    (Array.isArray(l) ? l : []).slice(0, 8).forEach((w, i) => {
      w = w && typeof w === 'object' ? w : {}; const at = w.where && w.where !== 'all' ? list.find((p) => p.id === w.where) : null, whole = [[0, (list[0] || {}).n || 100]];
      const p = normPart(Object.assign({}, w, { id: list.some((q) => q.id === w.id) ? '' : w.id, kind: 'run', name: w.name || 'Волна ' + (i + 1), leds: at ? at.leds : whole, n: at ? at.n : whole[0][1] }), list.length);
      if (at && at.kind === 'same' && at.bri === 100 && l.filter((q) => q && q.where === at.id).length === 1) { p.name = at.name; list.splice(list.indexOf(at), 1); } // такую часть заводил только голос — чтобы волне было где бежать
      list.push(p);
    }); return list;
  }
  const own = (l) => { const seen = new Set(); return l.filter((p) => !seen.has(p.id) && seen.add(p.id)); };
  function norm(x) { x = x && typeof x === 'object' ? x : {}; const list = own((Array.isArray(x.list) ? x.list : []).slice(0, LIMIT.parts).map(normPart)); return { on: x.on !== false, list: waves(list, x.waves) }; }
  // наборы частей под именем: [{id, name, list}]
  // свет остальной ленты в наборе (С-213): вид без музыки, цвета, яркость — как в настройке «Без музыки»
  function normRest(r) { if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id) return null; const s = {}, hex = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c); Object.keys(r.simple || {}).slice(0, 12).forEach((k) => { if (/^[a-z]{2,12}$/i.test(k) && isFinite(r.simple[k])) s[k] = +r.simple[k]; }); return { id: r.id.slice(0, 60), simple: s, palette: String(r.palette || '').slice(0, 60), colors: Array.isArray(r.colors) && r.colors.length === 5 && r.colors.every(hex) ? r.colors.slice() : null, pid: String(r.pid || '').slice(0, 60) }; }
  function normSets(l) { return own((Array.isArray(l) ? l : []).filter((x) => x && typeof x === 'object' && String(x.name || '').trim()).slice(0, LIMIT.sets).map((x) => ({ id: /^[\w-]{1,40}$/.test(String(x.id || '')) ? String(x.id) : uid('s'), name: String(x.name).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40), ...(normRest(x.rest) ? { rest: normRest(x.rest) } : null), list: norm({ list: x.list, waves: x.waves }).list }))); }
  // бегущие части, что задевают друг друга, вместе бегут не чаще трёх раз в секунду: → {номер части: раз в сколько секунд на самом деле}
  function paces(list) {
    const l = list.filter((p) => p.on && p.kind === 'run'), hit = (a, b) => a.leds.some(([x, y]) => b.leds.some(([u, v]) => x / a.n < v / b.n - 1e-9 && u / b.n < y / a.n - 1e-9)), r = {};
    l.forEach((p) => { const sum = l.reduce((s, q) => s + (q === p || hit(p, q) ? 1 / q.every : 0), 0); r[p.id] = p.every * Math.max(1, sum / LIMIT.rate); }); return r;
  }

  // ---------- набор части: ограничения — правкой правил ----------
  const QUIET = { calm: 'a-breathe', melody: 'a-glow', club: 'a-lines', beat: 'a-lines', rock: 'a-glow' }; // музыка замолчала — спокойный вид теми же цветами
  function limit(preset, p) {
    const b = JSON.parse(JSON.stringify(preset)); b.simple = Object.assign({}, b.simple, { bri: p.bri }); if (p.kind === 'amb' && p.speed != null) b.simple.calm = 100 - p.speed;
    if (p.kind === 'music' && p.hear.length) {
      const ok = new Set([].concat(...p.hear.map((k) => HEAR[k][1]))), uni = Presets.get('uni').rules, all = new Set([].concat(...Object.values(HEAR).map((h) => h[1])));
      b.rules = b.rules.filter((r) => { const t = r.src.tr; return t === 'curve' ? true : all.has(t) ? ok.has(t) : p.hear.includes('drums'); }); // сбросы, доли и нарастания — это ритм
      p.hear.forEach((k) => { const l = HEAR[k][1]; if (!b.rules.some((r) => l.includes(r.src.tr) && r.on !== false)) b.rules.push(...uni.filter((r) => l.includes(r.src.tr) && r.id !== 'crash').map((r) => JSON.parse(JSON.stringify(r)))); }); // в режиме этого не слышно — реакции из «Универсального»
      if (!p.hear.includes('vocal') && !p.hear.includes('lead')) b.rules.forEach((r) => { if (r.src.tr === 'curve' && ['vocal', 'mid', 'bright'].includes(r.src.curve)) r.src.curve = 'low'; });
    }
    if (p.soft) { b.rules = b.rules.filter((r) => r.fx !== 'strobe'); b.rules.forEach((r) => { if (r.fx === 'flash' || (r.fx === 'pulse' && r.p.size > 0.5)) { r.att = Math.max(r.att, 260); r.dec = Math.max(r.dec, 900); r.gap = Math.max(r.gap || 0, 700); r.bri = Math.min(r.bri, 60); } }); }
    return Fx.normPreset(b);
  }
  // какой набор нужен части сейчас: играет музыка — её режим, молчит — спокойный вид
  function basePreset(p, score) { if (p.kind === 'amb') return Ambient.get(p.set) || Ambient.get(Ambient.DEFAULT); return p.set === 'auto' || !Presets.get(p.set) ? (score && !score.live ? Director.direct(score) : Presets.get('uni')) : Presets.get(p.set); }

  function createParts(o) {
    const now = o.now || (() => Date.now()), pick = o.preset || basePreset, tint = o.color || ((p) => (p.col.palette ? p.col : null)), T0 = now(); let cfg = norm(o.cfg), run = false, why = '', marks = {}, scenes = {}, t0 = {}, ids = new WeakMap(), idN = 0, ver = 0, pace = paces(cfg.list);
    const calmScore = {}, idOf = (s) => { if (!ids.has(s)) ids.set(s, ++idN); return ids.get(s); }, quiet = (calm) => { const k = Math.round(calm / 5) * 5; return calmScore[k] || (calmScore[k] = Ambient.score(k)); };
    const partOn = () => cfg.list.some((p) => p.on), marked = (t) => Object.values(marks).some((x) => x > t);
    // картинка части: {S, t()} по нынешнему набору; поменялось — прежняя 0,7 с перетекает в новую
    function build(p, len) {
      const m = p.kind === 'music' ? (o.music ? o.music() : null) : null, live = m && m.score, amb = !live, cl = tint(p); let b;
      if (live) b = pick(p, m.score); else if (p.kind === 'amb') b = pick(p, null); else { const own = pick(p, null); b = Object.assign({}, Ambient.get(QUIET[own.id] || 'a-glow'), own.palette && own.palette !== 'auto' ? { palette: own.palette, colors: own.colors } : {}); }
      const key = [p.id, len, live ? idOf(m.score) : 'тихо', JSON.stringify([p.kind, p.set, cl, p.bri, p.speed, p.hear, p.soft]), b.id, b.updated || 0, JSON.stringify([b.palette, b.colors, b.simple])].join('|');
      return { key, make() { const q = limit(b, amb && p.kind === 'music' ? Object.assign({}, p, { kind: 'amb', speed: null, bri: Math.min(p.bri, 60) }) : p); if (cl) Object.assign(q, { palette: cl.palette, colors: cl.colors, pid: '' }); const sc = live ? m.score : quiet(q.simple.calm); return { S: Fx.createScene({ score: sc, preset: q, n: len }), live, buf: new Float32Array(len * 3), at: live ? null : (seed(p.id) % 400) * 1000 }; } };
    }
    const seed = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
    const clock = (q, t) => { if (q.at != null) return (q.at + t - T0) % Ambient.LEN; const m = o.music && o.music(); return m ? m.t : q.last || 0; };
    function draw(q, t) { q.last = clock(q, t); q.S.render(q.last, q.buf); return q.buf; }
    function picture(p, len, t) {
      const k = p.id + ':' + len, h = scenes[k] || (scenes[k] = {}); if (h.seenAt === t) return h.out;
      const m0 = p.kind === 'music' && o.music ? o.music() : null, quick = ver + ':' + (m0 && m0.score ? idOf(m0.score) : ''); // подбирать набор — только когда что-то поменялось
      if (h.quick !== quick) { h.quick = quick; const w = build(p, len); if (h.key !== w.key) { h.old = h.now && t - h.used < 1500 ? h.now : null; h.now = w.make(); h.at = t; h.key = w.key; } } h.seenAt = h.used = t; const a = draw(h.now, t); if (!h.old) return (h.out = a);
      const g = (t - h.at) / FADE; if (g >= 1) { h.old = null; return (h.out = a); } const b = draw(h.old, t), m = h.mix || (h.mix = new Float32Array(a.length)), z = ease(g); for (let i = 0; i < m.length; i++) m[i] = b[i] * (1 - z) + a[i] * z; return (h.out = m);
    }
    const gone = {}; // часть включили, выключили, сменили вид — плавно: её непрозрачность идёт к нужной
    function drawParts(t, n, px) {
      let any = false;
      cfg.list.forEach((p) => {
        const f = gone[p.id + ':' + n] || (gone[p.id + ':' + n] = { v: 0, t: t - 16 }), to = p.on && run ? 1 : 0; f.v = clamp(f.v + clamp(t - f.t, 0, 100) / 400 * (to ? 1 : -1), 0, 1); f.t = t; if (!f.v) { delete t0[p.id]; return; } any = true; if (p.kind === 'run') { if (to) f.v = 1; /* начинается сразу, уходит плавно */ const R = fit(p.leds, p.n, n); drawRun(p, R, count(R), ease(f.v), t, px); return; }
        const L = fit(p.leds, p.n, n), len = count(L), K = ease(f.v), g = Math.pow(p.bri / 100, 1.6), c = p.kind === 'color' ? Fx.lin(p.c) : null, pic = p.kind === 'music' || p.kind === 'amb' ? picture(p, len, t) : null; let k = 0;
        L.forEach(([a, b]) => { for (let i = a; i < b; i++, k++) {
          const q = i * 4, j = (p.rev ? len - 1 - k : k) * 3, al = p.kind === 'same' ? (1 - g) * K : K, z = 1 - al;
          for (let e = 0; e < 3; e++) px[q + e] = px[q + e] * z + (c ? c[e] * g : pic ? Math.min(1, pic[j + e]) : 0) * K; px[q + 3] = 1 - (1 - px[q + 3]) * z;
        } });
      });
      return any;
    }
    // бегущий свет: d — сколько светодиод позади головы, в долях длины; голова — своим цветом, дальше хвост, к концу тает; между проходами видно то, что под ним
    function drawRun(w, L, N, K, t, px) {
      if (t0[w.id] == null) t0[w.id] = t; const age = t - t0[w.id], every = (pace[w.id] || w.every) * 1000, dur = w.dur * 1000, k1 = Math.floor(age / every), head = Fx.lin(w.c), tail = Fx.lin(w.tail), g = Math.pow(w.bri / 100, 1.6), two = w.dir === 'out' || w.dir === 'in';
      for (let k = Math.max(0, k1 - Math.ceil(dur / every)); k <= k1; k++) {
        const x = (age - k * every) / dur; if (x < 0 || x >= 1) continue; const len = Math.max(w.len / 100, 2 / N) * (two ? 0.5 : 1), way = two ? 0.5 : 1, h = x * (way + len), back = w.dir === 'back' || (w.dir === 'alt' && k % 2); let m = 0;
        L.forEach(([a, b]) => { for (let i = a; i < b; i++, m++) {
          const u = (m + 0.5) / N, s = two ? (w.dir === 'out' ? Math.abs(u - 0.5) : 0.5 - Math.abs(u - 0.5)) : back ? 1 - u : u, d = (h - s) / len; if (d < 0 || d > 1) continue;
          const S = w.share / 100, H = 1 - S, mixT = S ? ease((d - H * 0.8) / Math.max(0.08, 0.3 * S)) : 0, al = K * Math.min(1, d * len * N / 1.5) * (S ? (d <= H ? 1 : Math.pow(1 - (d - H) / S, 1.1)) : Math.min(1, (1 - d) * len * N / 1.5)), q = i * 4, z = 1 - al;
          for (let e = 0; e < 3; e++) px[q + e] = px[q + e] * z + (head[e] + (tail[e] - head[e]) * mixT) * g * al; px[q + 3] = 1 - (1 - px[q + 3]) * z;
        } });
      }
    }
    function drawMarks(t, n, px) {
      let any = false;
      cfg.list.forEach((p) => { if (!(marks[p.id] > t)) return; any = true; fit(p.leds, p.n, n).forEach(([a, b]) => { const e = Math.max(1, Math.min(3, Math.round((b - a) / 12))); for (let i = a; i < b; i++) if (i < a + e || i >= b - e) { const q = i * 4; px[q] = px[q + 1] = px[q + 2] = px[q + 3] = 1; } }); });
      return any;
    }
    const fading = () => Object.keys(gone).some((k) => gone[k].v > 0 && now() - gone[k].t < 500);
    const api = {
      layers: [{ id: 'parts', order: 10, on: () => (run && partOn()) || fading(), lit: () => run, draw: drawParts }, { id: 'marks', order: 20, on: () => run && marked(now()), lit: () => run, draw: drawMarks }],
      get cfg() { return cfg; }, get running() { return run; }, get why() { return why; }, any: () => cfg.on && partOn(), get pace() { return pace; },
      set(x) { const old = cfg; cfg = norm(x); ver++; const have = new Set(cfg.list.map((p) => p.id)); [scenes, gone].forEach((m) => Object.keys(m).forEach((k) => { if (!have.has(k.replace(/:\d+$/, ''))) delete m[k]; })); const was = pace; pace = paces(cfg.list); cfg.list.forEach((w) => { const q = old.list.find((y) => y.id === w.id); if (q && (q.every !== w.every || q.dur !== w.dur || q.kind !== w.kind || (was[w.id] && pace[w.id] && was[w.id] !== pace[w.id]))) delete t0[w.id]; }); if (!cfg.on) api.run(false); },
      // остановка сразу (аварийная кнопка) — без плавного угасания
      run(v, reason, fast) { v = !!v && cfg.on; if (v && !run) t0 = {}; const was = run; run = v; why = v ? '' : reason || ''; if (!v) marks = {}; if (fast) Object.keys(gone).forEach((k) => delete gone[k]); if (was !== v && o.changed) o.changed(why); return run; },
      touch() { ver++; }, mark(id, ms) { marks[id] = now() + (ms || 1500); }, restart(id) { t0[id] = now(); },
      feed(tr, e) { Object.values(scenes).forEach((h) => { [h.now, h.old].forEach((q) => { if (q && q.live && q.S.feed) q.S.feed(tr, e); }); }); },
    };
    return api;
  }

  const Parts = { KINDS, HEAR, DIRS, LIMIT, norm, normPart, normSets, normRest, paces, parseLeds, tellLeds, tidy, fit, count, rest, alike, limit, basePreset, createParts, uid };
  if (typeof module !== 'undefined' && module.exports) module.exports = Parts;
  else root.Parts = Parts;
})(typeof globalThis !== 'undefined' ? globalThis : this);
