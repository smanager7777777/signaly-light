/*
 * voicelight.js — речь помощника светом: слой поверх нынешних цветов, музыки или режима по громкости и ритму голоса; настройки, «Показать пример», правка голосом.
 * Подключение: после wave.js, overlay.js, talk.js; window.VoiceLight / require('./voicelight.js') — в Node всё, кроме экрана.
 *
 * mood({say, heard, light, bad}) → настроение ответа (MOODS): по словам ответа и фразы и по свету, который выбрала беседа. Саму модель о настроении не спрашивают
 * createLayer({cfg, music(), now, lag()}) → слой для overlay.js + begin({mood, test}), sound(env, pos()), grow(env) — звук подошёл ещё, end(), cut(); pos() — какое место фразы СЛЫШНО сейчас, мс
 * create({store, over, layers, music(), lag(), shift(), phone, example()}) → {begin({mood, test}) → номер (0 — выключено), sound({pcm, sr} | {env}, pos(), 'own' | 'bt' | 'pc', номер), end(номер), cut, prepare, change(настройка) → {say, back}, show(узел, приборы экрана), cfg, …}
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null, Overlay = root.Overlay || (req ? req('./overlay.js') : null), Talk = root.Talk || (req ? req('./talk.js') : null), Wave = root.Wave || (req ? req('./wave.js') : null), { HZ, envelope, unpack, hits: hits0 } = Wave;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), isHex = (c) => /^#[0-9a-f]{6}$/i.test(c || ''), lin = (h) => [1, 3, 5].map((i) => Math.pow(parseInt(h.slice(i, i + 2), 16) / 255, 2.2)), ease = (x) => x * x * (3 - 2 * x);

  // громкость между отсчётами; att/dec — как быстро свет идёт вверх и вниз, мс
  function follow(env, dec) { const o = new Float32Array(env.lv.length + 60), up = 1 - Math.exp(-10 / 18), dn = 1 - Math.exp(-10 / dec); let v = 0; for (let i = 0; i < o.length; i++) { const x = env.lv[i] || 0; v += (x - v) * (x > v ? up : dn); o[i] = v; } return o; }
  const at = (a, ms) => { const x = ms / 10, i = Math.floor(x); return i < 0 || i >= a.length ? 0 : a[i] + ((a[i + 1] || 0) - a[i]) * (x - i); };

  // ---------- настроение ----------
  const MOODS = { calm: ['Спокойно', '#3CB4FF'], joy: ['Радость', '#FFB400'], tender: ['Забота', '#FF8A5A'], sad: ['Грусть', '#4A5CFF'], dark: ['Мрачное', '#C8143C'], alert: ['Тревога', '#FF5A00'], ask: ['Вопрос', '#00D2BE'], done: ['Сделано', '#5AE66E'], miss: ['Не поняла', '#B482FF'] };
  // слова — с начала слова; короткие — целиком: «ого» не «много», «чай» не «случай»
  const RULES = {
    dark: /^(враг|вражеск|мест[ьи]$|отомст|кровав|кров[ьи]$|пеп(ел|л)|сож[жг]|уничтож|колени$|дрож[аи]т$|трепещ|захват|погибел|мрачн|зловещ|прокл[яи]т|кошмар|приговор|казн|власт(ь|и|вуй|вуйте)$|покор(и|я)|трон)/,
    alert: /^(осторожн|опасн|тревог|тревож|страшн|бо(юсь|ишься|итесь)$|берегитесь$|срочно$|беспокой|паник|гроз[аы]$|молни)/,
    sad: /^(жаль$|груст|печал|тоск|скучаю$|скучае|одинок|потер[яь]|слез|слёз|плачет|плачу$|плак|соболезн|увы$|горько$|горе$|умер(ла|ли)?$|прощай)/,
    tender: /^(отдохн|отдых|присядь|приляг|выдых|выдохн|береги(те)?$|обнима|рядом$|плед|чаю$|чая$|чай$|тяжел|тяжёл|устал|боль$|боли$|болит$|голов[аы]$|засыпай|снов$|позабо[чт]|легче$|тише$|тишин)/,
    joy: /^(поздравля|ура$|здорово$|прекрасн|замечательн|отличн|чудесн|великолепн|праздн|весел|весёл|смешн|рад(а|ы)?$|раду(юсь|емся|йся|йтесь)$|радост|обожа|люблю$|танц|побед|молодец$|ого$|счасть|счастлив|рождения$|ярмарк)/,
  }, SC = { 'a-storm': 'alert', 'a-fire': 'tender', 'a-breathe': 'calm', 'a-still': 'calm', 'a-lines': 'joy', club: 'joy' };
  function mood(x) {
    if (x.bad) return 'miss'; if (x.plain) return 'done'; const say = String(x.say || '').toLowerCase(), wd = (t) => String(t || '').toLowerCase().split(/[^а-яёa-z]+/).filter(Boolean), a = wd(say), b = wd(x.heard), n = {};
    Object.keys(RULES).forEach((k) => { n[k] = Math.min(3, a.filter((w) => RULES[k].test(w)).length) * 2 + Math.min(2, b.filter((w) => RULES[k].test(w)).length) * 1.2; }); if (x.light && SC[x.light.scene]) n[SC[x.light.scene]] = (n[SC[x.light.scene]] || 0) + 1; if (/!/.test(say)) n.joy += 0.6;
    const best = Object.keys(n).sort((p, q) => n[q] - n[p])[0]; return n[best] >= 1.1 ? best : /\?[»"]?\s*$/.test(say) ? 'ask' : 'calm';
  }

  // ---------- настройки ----------
  const VIEWS = { center: ['Полоса от середины', 'Полоса расходится от середины: чем громче голос, тем она длиннее'], waves: ['Волны', 'От середины к краям бегут волны, на каждый слог — новая'], twinkle: ['Перемигивание', 'Точки по всей длине мягко вспыхивают в такт голосу'], flash: ['Вспышки', 'Вспыхивает всё место сразу, мягко и не чаще трёх раз в секунду'], column: ['Столбик громкости', 'Растёт от начала, у вершины задерживается яркая точка'], edges: ['С двух краёв', 'Две полосы идут от краёв навстречу друг другу'], breathe: ['Дыхание', 'Всё место плавно светлеет и темнеет вместе с голосом'], string: ['Струна', 'Дрожит, как струна: тихо — едва заметно, громко — широко'] };
  const WHERE = { auto: ['Автоматически', 'играет музыка — средняя треть, без музыки — вся лента'], all: ['Вся лента', 'всегда вся'], part: ['Часть', 'всегда одна и та же часть'] }, PARTS = { start: [0, 33], mid: [33, 67], end: [67, 100] };
  const DEF = { on: true, view: 'center', where: 'auto', a: 33, b: 67, col: 'mood', own: '#3CB4FF', moods: {}, bri: 90, force: 100, dim: 60, soft: 120, out: 700, dark: false, d: { own: 0, bt: 0, pc: 0 } };
  function norm(x) {
    x = x || {}; const n = (k, a, b, d) => { const v = d || x; return isFinite(v[k]) && v[k] != null ? clamp(Math.round(+v[k]), a, b) : (d ? DEF.d : DEF)[k]; }, r = { on: x.on !== false, view: VIEWS[x.view] ? x.view : DEF.view, where: WHERE[x.where] ? x.where : DEF.where, a: n('a', 0, 95), b: n('b', 5, 100), col: x.col === 'own' ? 'own' : 'mood', own: isHex(x.own) ? x.own.toUpperCase() : DEF.own, moods: {}, bri: n('bri', 10, 100), force: n('force', 30, 250), dim: n('dim', 0, 100), soft: n('soft', 40, 600), out: n('out', 100, 4000), dark: !!x.dark, d: {} };
    if (r.b < r.a + 5) { r.b = Math.min(100, r.a + 5); r.a = r.b - 5; } Object.keys(MOODS).forEach((k) => { if (x.moods && isHex(x.moods[k])) r.moods[k] = x.moods[k].toUpperCase(); }); const d = x.d || {}; ['own', 'bt', 'pc'].forEach((k) => { r.d[k] = n(k, -500, 1000, d); }); return r;
  }
  const colorOf = (cfg, m) => (cfg.col === 'own' ? cfg.own : cfg.moods[m] || (MOODS[m] || MOODS.calm)[1]);

  // ---------- картинка: f(u, x) → 0…1 для светодиода; u — место 0…1 внутри куска, x — что слышно ----------
  const h = (i, k) => { const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return s - Math.floor(s); }, bar = (d, r, e) => clamp((r - d) / e + 0.5, 0, 1);
  const PIC = {
    center: (u, x) => bar(Math.abs(u - 0.5) * 2, x.v * 1.02, x.e * 2) * (0.55 + 0.45 * x.v),
    edges: (u, x) => bar(Math.min(u, 1 - u) * 2, x.v * 1.02, x.e * 2) * (0.55 + 0.45 * x.v),
    column: (u, x) => Math.max(bar(u, x.v * 1.02, x.e) * (0.35 + 0.65 * u), x.peak > 0.03 ? bar(Math.abs(u - x.peak), x.e * 1.2, x.e) : 0),
    breathe: (u, x) => x.slow * (0.8 + 0.2 * Math.sin(Math.PI * u)),
    flash: (u, x) => Math.max(x.flash, 0.12 * x.v),
    waves: (u, x) => { const d = Math.abs(u - 0.5) * 2; let s = 0; for (const w of x.waves) { const q = (d - w.r) / 0.16; if (q > -1.6 && q < 1) s = Math.max(s, w.v * (q > 0 ? 1 - q : Math.exp(q * 2.2)) * (1 - 0.45 * d)); } return Math.max(s, bar(d, 0.1 + 0.12 * x.v, 0.1) * x.v); },
    twinkle: (u, x, i) => { const p = x.t / 1000 * (1.1 + 1.6 * h(i, 1)) + h(i, 2) * 7, s = 0.5 + 0.5 * Math.sin(p * 2 * Math.PI); return x.v * Math.pow(s, 3) * (h(i, 3) < 0.75 ? 1 : 0.35) + 0.08 * x.v; },
    string: (u, x) => { const a = Math.sin(Math.PI * u), s = Math.abs(Math.sin(u * Math.PI * 5 + x.t / 90) * 0.6 + Math.sin(u * Math.PI * 8 - x.t / 130) * 0.4); return clamp(a * x.v * (0.25 + 0.95 * s), 0, 1); },
  };

  function createLayer(o) {
    const now = o.now || (() => Date.now()), lag = o.lag || (() => 0); let cfg = norm(o.cfg), cur = null, k = 0, kAt = 0, open = false, col = lin(DEF.own), colTo = col, test = false, peak = 0, peakAt = 0, one = null;
    const gain = () => { const t = now(), dt = clamp(t - kAt, 0, 100); kAt = t; const live = open || (cur && !cur.cut && cur.pos() <= cur.env.ms + 60); k = live ? Math.min(1, k + dt / 180) : Math.max(0, k - dt / (cur && cur.cut ? 160 : cfg.out)); if (!k && !live) cur = null; return k; };
    function hear() { // что слышно в момент, когда свет дойдёт до глаз
      const x = { v: 0, slow: 0, flash: 0, peak: 0, waves: [], t: now() }; if (!cur || cur.cut) return x; const p = cur.pos() + lag() - o.late(cfg), F = cfg.force / 100, g = (v) => clamp(Math.pow(v, 1.25) * F, 0, 1); x.v = g(at(cur.lv, p)); x.slow = g(at(cur.sl, p));
      for (const e of cur.fl) { const d = p - e.t; if (d >= 0 && d < 700) x.flash = Math.max(x.flash, clamp(e.v * F * 1.1, 0, 1) * (d < 40 ? d / 40 : Math.exp(-(d - 40) / (80 + cfg.soft)))); }
      for (const e of cur.env.hits) { const d = p - e.t; if (d >= 0 && d < 900) x.waves.push({ r: d / 600, v: clamp(e.v * F * 1.15, 0, 1) }); }
      return x;
    }
    // один раз на момент времени: слой рисуют и лента, и экран
    function step(t) {
      if (one && one.t === t) return one; const dt = one ? clamp(t - one.t, 0, 100) : 16, g = gain(), x = hear(); if (x.v >= peak) { peak = x.v; peakAt = t; } else if (t - peakAt > 260) peak = Math.max(x.v, peak - dt / 500); x.peak = peak;
      for (let j = 0; j < 3; j++) col[j] += (colTo[j] - col[j]) * (1 - Math.exp(-dt / 120)); return (one = { t, g, x });
    }
    return {
      id: 'speech', order: 50, set(c) { cfg = norm(c); if (cur) prep(cur); }, get cfg() { return cfg; }, on: () => open || k > 0 || !!cur, lit: () => cfg.dark || test,
      begin(x) { test = !!(x && x.test); open = true; kAt = now(); peak = 0; if (cur && cur.cut) cur = null; colTo = lin(colorOf(cfg, (x && x.mood) || 'calm')); if (!k) col = colTo.slice(); },
      sound(env, pos) { cur = prep({ env, pos }); if (!open) { open = true; kAt = now(); } }, grow(env) { if (cur && !cur.cut) prep(Object.assign(cur, { env })); }, end() { open = false; }, cut() { open = false; if (cur) cur.cut = true; },
      place(n) { const w = cfg.where === 'all' || (cfg.where === 'auto' && !(o.music && o.music())) ? [0, 1] : cfg.where === 'auto' ? [1 / 3, 2 / 3] : [cfg.a / 100, cfg.b / 100], a = Math.round(w[0] * n), b = Math.max(a + 1, Math.round(w[1] * n)); return [Math.min(a, n - 1), Math.min(n, b)]; },
      draw(t, n, px) {
        const { g, x } = step(t); if (!g) return false; const [a, b] = this.place(n), m = b - a, f = PIC[cfg.view], K = ease(g), dim = cfg.dim / 100 * K, bri = cfg.bri / 100; x.e = Math.max(1.5 / m, 0.04);
        for (let i = 0; i < m; i++) {
          const u = m > 1 ? (i + 0.5) / m : 0.5, v = clamp(f(u, x, i), 0, 1), al = Math.min(1, v * 1.6) * K, edge = b - a < n ? Math.min(1, (i + 1) / 3, (m - i) / 3) : 1, d = 1 - (1 - dim * edge) * (1 - al), w = 0.22 * v * v, q = (a + i) * 4;
          // самые громкие места чуть белее: оттенок остаётся, а вспышка видна и на таком же цвете
          for (let j = 0; j < 3; j++) px[q + j] = (col[j] * (1 - w) + w) * Math.pow(v, 1.4) * bri * K; px[q + 3] = d;
        }
      },
      get state() { return { k, open, playing: !!cur, x: hear() }; },
    };
    function prep(c) { c.lv = follow(c.env, cfg.soft); c.sl = follow(c.env, 260 + cfg.soft); c.fl = []; let last = -1e9; c.env.hits.forEach((e) => { if (e.t - last >= 340) { c.fl.push(e); last = e.t; } }); return c; } // вспышки всей лентой чаще трёх в секунду опасны для глаз
  }

  // пример без голоса: «слоги» фразы на три секунды
  function demo() { const lv = new Float32Array(330), S = [[10, 14, 0.8], [28, 12, 1], [44, 16, 0.7], [66, 20, 0.95], [100, 12, 0.6], [116, 14, 1], [134, 12, 0.75], [152, 26, 0.9], [200, 14, 0.7], [218, 12, 1], [234, 14, 0.8], [252, 40, 0.85]]; S.forEach(([a, l, v]) => { for (let i = 0; i < l; i++) lv[a + i] = v * Math.sin(Math.PI * Math.pow((i + 1) / (l + 1), 0.6)); }); return { hz: HZ, lv, hits: hits0(lv), ms: 3300 }; }

  // то же на sec секунд: слоги и паузы разные каждый раз
  function murmur(sec, rnd) { rnd = rnd || Math.random; const n = Math.round(sec * 100), lv = new Float32Array(n + 30); for (let i = 8; i < n - 12;) { const l = 10 + Math.floor(rnd() * 16), v = 0.55 + rnd() * 0.45; for (let j = 0; j < l && i + j < n; j++) lv[i + j] = v * Math.sin(Math.PI * Math.pow((j + 1) / (l + 1), 0.6)); i += l + 2 + Math.floor(rnd() * (rnd() < 0.2 ? 34 : 9)); } return { hz: HZ, lv, hits: hits0(lv), ms: n * 10 }; }

  // ---------- вместе: хранение, вывод, правка голосом, экран ----------
  function create(o) {
    let cfg = norm(o.store.get('speech', {})), dev = 'own', turn = 0, box = null, head = null, U = null; const keep = () => { o.store.set('speech', cfg); layer.set(cfg); if (!cfg.on) { turn++; layer.cut(); } draw(); }, put = (x) => { cfg = norm(Object.assign({}, cfg, x)); keep(); };
    const layer = createLayer({ cfg, music: o.music, lag: o.lag, late: (c) => c.d[dev] + (dev === 'own' && o.shift ? o.shift() : 0) }); o.layers.add(layer);
    const api = {
      layer, get cfg() { return cfg; }, put, prepare() { if (cfg.on) o.over.prepare().catch(() => {}); },
      begin(x) { if (!cfg.on && !(x && x.test)) return 0; o.over.begin(); layer.begin(x); return ++turn; },
      sound(a, pos, d, id) { if (id && id !== turn) return; dev = cfg.d[d] != null ? d : 'own'; const env = () => (a.env ? (typeof a.env === 'string' ? unpack(a.env) : a.env) : envelope(a.pcm, a.sr)); layer.sound(env(), pos); if (a.end === false) a.on(() => { if (!id || id === turn) layer.grow(env()); }); }, end(id) { if (id === turn) layer.end(); }, cut() { turn++; layer.cut(); },
      // горит, как при речи, но звука нет (ассистент на игре: вопрос прошёл); кто-то говорит — не мешать
      glow(sec) { if (layer.state.open || layer.state.playing) return false; const t0 = Date.now(), id = api.begin({ mood: 'calm' }); if (!id) return false; layer.sound(murmur(sec), () => Date.now() - t0); setTimeout(() => api.end(id), Math.max(0, sec * 1000 - 200)); return true; },
      demo() { const t0 = Date.now(); api.begin({ mood: 'joy', test: true }); layer.sound(demo(), () => Date.now() - t0); layer.end(); }, change, show(b, ui, h) { box = b; U = ui; head = h; draw(); }, title: () => 'Речь светом на ленте: ' + (cfg.on ? VIEWS[cfg.view][0].toLowerCase() : 'выключена'),
    };
    function change(x) {
      const was = JSON.parse(JSON.stringify(cfg)), back = () => { cfg = norm(was); keep(); }, ok = (p, say) => { put(p); return { back, say }; }, step = (v, a, b) => clamp(Math.round((x.to != null ? x.to : v + x.by) / 5) * 5, a, b), k = x.key;
      if (k === 'lamp') return ok({ on: x.on !== false }, x.on === false ? 'Речь на ленте больше не показываю.' : 'Показываю речь на ленте.');
      if (k === 'lampview') return ok({ on: true, view: x.to }, 'Речь на ленте: ' + VIEWS[cfg.view === x.to ? cfg.view : x.to][0].toLowerCase() + '.');
      if (k === 'lampwhere') return PARTS[x.to] ? ok({ on: true, where: 'part', a: PARTS[x.to][0], b: PARTS[x.to][1] }, { start: 'Показываю речь в начале ленты.', mid: 'Показываю речь в середине ленты.', end: 'Показываю речь в конце ленты.' }[x.to]) : ok({ on: true, where: x.to }, x.to === 'all' ? 'Показываю речь на всей ленте.' : 'Без музыки речь идёт по всей ленте, с музыкой — посередине.');
      if (k === 'lampcol') { if (x.to === 'mood') return ok({ on: true, col: 'mood' }, 'Цвет речи — по настроению ответа.'); return ok({ on: true, col: 'own', own: x.to }, 'Цвет речи — ' + Talk.nameOf(x.to) + '.'); }
      if (k === 'lampbri') { const v = step(cfg.bri, 10, 100); return v === cfg.bri ? { say: v === 100 ? 'Речь на ленте ярче уже не сделать.' : 'Речь на ленте и так ' + v + ' %.' } : ok({ bri: v }, 'Речь на ленте ' + (v > was.bri ? 'ярче' : 'темнее') + ': ' + v + ' %.'); }
      if (k === 'lampforce') { const v = step(cfg.force, 30, 250); return v === cfg.force ? { say: 'Дальше некуда.' } : ok({ force: v }, 'Лента отзывается на голос ' + (v > was.force ? 'сильнее' : 'слабее') + ': ' + v + ' %.'); }
      if (k === 'lampdark') return ok({ dark: x.on !== false }, x.on === false ? 'Погашенную ленту речью не зажигаю.' : 'Если свет погашен, лента загорится на время ответа.');
      if (k === 'lamplate') { const d = Object.assign({}, cfg.d); d[dev] = clamp(x.to != null ? x.to : d[dev] + x.by, -500, 1000); if (d[dev] === cfg.d[dev]) return { say: 'Дальше некуда.' }; return ok({ d }, 'Речь на ленте ' + (d[dev] > was.d[dev] ? 'позже' : 'раньше') + ', сдвиг ' + d[dev] + ' мс.'); }
      return { bad: 'Такой настройки у речи на ленте нет.' };
    }
    // ---------- экран ----------
    let raf = 0; const pv = { n: 60, buf: new Float32Array(180) };
    function preview() { // полоска: как это выглядит, даже когда ленты рядом нет
      const c = box && box.querySelector('#vlView'); raf = 0; if (!c || !c.isConnected) return; const x = c.getContext('2d'), m = o.layers.mix(Date.now(), pv.n), w = c.width / pv.n; for (let i = 0; i < pv.n; i++) { const b = pv.buf, q = i * 3; b[q] = 0.05; b[q + 1] = 0.03; b[q + 2] = 0.12; if (m) Overlay.over(b, q, m, i * 4); x.fillStyle = 'rgb(' + [0, 1, 2].map((j) => Math.round(255 * Math.pow(clamp(b[q + j], 0, 1), 1 / 2.2))).join() + ')'; x.fillRect(Math.floor(i * w), 0, Math.ceil(w) + 1, c.height); }
      const y = box.querySelector('#vlWhy'); if (y) { const t = layer.on() && !o.over.on ? o.over.why() : ''; if (t && y.dataset.t !== t) { y.dataset.t = t; y.textContent = 'На ленте не видно: ' + t + '.'; } }
      raf = root.requestAnimationFrame(preview);
    }
    function draw() {
      const b = box; if (!b || !b.isConnected || !U) return; const a = document.activeElement, focus = a && b.contains(a) ? a.id : ''; if (focus) setTimeout(() => { const q = document.getElementById(focus); if (q && b.contains(q)) q.focus({ preventScroll: true }); }, 0); if (head) head.textContent = api.title(); b.textContent = ''; const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; }, set = (k) => (v) => put({ [k]: v }), pc = (v) => v + ' %', ms = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + ' мс', S = (id, title, r, k, fmt, text) => U.slide(b, id, title, r, cfg[k], DEF[k], fmt, text, set(k));
      U.tick(b, 'vlOn', cfg.on, 'Показывать речь на ленте', set('on')); if (!cfg.on) { U.note(b, 'Включите — и лента будет светиться в такт голосу помощника, поверх того, что на ней сейчас.'); return; }
      const c = el('canvas'); c.id = 'vlView'; c.width = 480; c.height = 14; c.style.cssText = 'display:block;width:100%;height:14px;border-radius:7px'; c.setAttribute('aria-hidden', 'true'); b.appendChild(c); const r = el('div', 'row wrap'); const go = U.btn(r, 'vlTry', 'Показать пример', async () => { go.disabled = true; try { if (o.example) await o.example(); else api.demo(); } finally { go.disabled = false; } }, 'on'); b.appendChild(r); U.note(b, '', 'bad').id = 'vlWhy';
      U.note(b, 'Вид', ''); U.chips(b, 'vlKind', Object.entries(VIEWS).map(([k, v]) => [k, v[0]]), cfg.view, set('view')); U.note(b, VIEWS[cfg.view][1] + '.');
      U.note(b, 'Где', ''); U.chips(b, 'vlWhere', Object.entries(WHERE).map(([k, v]) => [k, v[0]]), cfg.where, set('where')); U.note(b, WHERE[cfg.where][1].replace(/^./, (x) => x.toUpperCase()) + '.');
      if (cfg.where === 'part') { const now = Object.keys(PARTS).find((k) => PARTS[k][0] === cfg.a && PARTS[k][1] === cfg.b) || ''; U.chips(b, 'vlPart', [['start', 'Начало'], ['mid', 'Середина'], ['end', 'Конец']], now, (k) => put({ a: PARTS[k][0], b: PARTS[k][1] })); U.slide(b, 'vlA', 'Откуда', [0, 95, 1], cfg.a, DEF.a, pc, 'Доля длины ленты от её начала.', (v) => put({ a: v, b: Math.max(cfg.b, v + 5) })); U.slide(b, 'vlB', 'Докуда', [5, 100, 1], cfg.b, DEF.b, pc, '100 % — конец ленты.', (v) => put({ b: v, a: Math.min(cfg.a, v - 5) })); }
      const swatch = (id, hex, title, fn) => { const x = el('button', 'vlSw'); x.type = 'button'; x.id = id; const i = el('i'); i.style.cssText = 'display:inline-block;width:18px;height:18px;border-radius:50%;vertical-align:middle;margin-right:8px;background:' + hex; x.append(i, title); x.onclick = () => { if (root.ColorPick) root.ColorPick.open({ value: hex, title, onInput: (v) => { i.style.background = v; }, onDone: fn }); }; return x; };
      U.note(b, 'Цвет', ''); U.chips(b, 'vlCol', [['mood', 'По настроению ответа'], ['own', 'Один цвет']], cfg.col, set('col')); const cs = el('div', 'chips'); cs.id = 'vlCols'; if (cfg.col === 'own') cs.appendChild(swatch('vlOwn', cfg.own, 'Цвет речи', (v) => { if (isHex(v)) put({ own: v }); })); else Object.keys(MOODS).forEach((k) => cs.appendChild(swatch('vlM-' + k, colorOf(cfg, k), MOODS[k][0], (v) => { if (isHex(v)) put({ moods: Object.assign({}, cfg.moods, { [k]: v }) }); }))); b.appendChild(cs);
      if (cfg.col === 'mood') { U.note(b, 'Настроение программа угадывает по словам ответа, поэтому иногда ошибается. Нажмите на цвет, чтобы поменять его.'); if (Object.keys(cfg.moods).length) U.btn(b, 'vlMoods0', 'Вернуть цвета настроений', () => put({ moods: {} }), 'spDef'); }
      S('vlBri', 'Яркость речи', [10, 100, 5], 'bri', pc, 'Общая яркость ленты действует и на речь.'); S('vlForce', 'Сила', [30, 250, 5], 'force', pc, 'Насколько широко и ярко лента отзывается на громкость голоса.'); S('vlDim', 'Притемнить остальное', [0, 100, 5], 'dim', pc, 'На сколько гаснет под речью то, что горело. 0 % — не гаснет.'); S('vlSoft', 'Плавность', [40, 600, 10], 'soft', (v) => v + ' мс', 'Меньше — резче, видно каждый слог; больше — мягче.'); S('vlOut', 'Возвращать прежний свет за', [100, 4000, 100], 'out', (v) => (v / 1000).toFixed(1).replace('.', ',') + ' с', 'После ответа речь плавно уходит с ленты.');
      U.tick(b, 'vlDark', cfg.dark, 'Загораться на время ответа, если свет погашен', set('dark')); U.note(b, 'Аварийный свет и «Погасить всё» главнее: поверх них речь не показывается.');
      const late = (k, id, title, text) => U.slide(b, id, title, [-500, 1000, 10], cfg.d[k], DEF.d[k], ms, text, (v) => put({ d: Object.assign({}, cfg.d, { [k]: v }) })); if (o.phone) { late('own', 'vlLate', 'Сдвиг: динамик телефона', 'Лента спешит — прибавьте, отстаёт — убавьте.'); late('bt', 'vlLateBt', 'Сдвиг: Bluetooth', 'Колонка говорит позже, чем телефон посылает звук; сколько — зависит от колонки. Нажмите «Показать пример» и подвиньте, чтобы свет совпал с голосом.'); late('pc', 'vlLatePc', 'Сдвиг: говорит ноутбук', 'Когда ответ звучит с ноутбука, а светом управляет телефон.'); } else late('own', 'vlLate', 'Сдвиг света', 'Добавляется к «Совпадению» для этой колонки. Лента спешит — прибавьте, отстаёт — убавьте.');
      if (!raf) raf = root.requestAnimationFrame(preview);
    }
    return api;
  }

  const VoiceLight = { envelope, pack: Wave.pack, unpack, mood, MOODS, VIEWS, WHERE, PARTS, DEF, norm, colorOf, createLayer, create, demo, murmur };
  if (typeof module !== 'undefined' && module.exports) module.exports = VoiceLight;
  else root.VoiceLight = VoiceLight;
})(typeof globalThis !== 'undefined' ? globalThis : this);
