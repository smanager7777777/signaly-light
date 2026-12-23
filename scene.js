/*
 * scene.js — формат сценариев света (версия 2; v1 читается как есть): создание, проверка и починка, файлы, «что горит в момент t».
 * Без DOM и без сети: модуль переносится в другое приложение целиком.
 * Подключение: <script src="scene.js"></script> → window.Scene; в Node — require('./scene.js').
 *
 * Сценарий (все времена — в миллисекундах от начала):
 * {
 *   id, name, note, created, updated,          // id — постоянный ключ в библиотеке
 *   len: 30000,                                // длина
 *   end: 'hold' | 'loop' | 'off',              // в конце: оставить свет / с начала / погасить
 *   devices: [{key:'A', name:'', ip:'', leds:60}],              // контроллеры (по имени WLED, потом IP)
 *   zones:   [{id:'z1', name:'Вся лента', dev:'A', start:0, stop:60}], // участки, stop не включается
 *   tracks:  { z1: [{t:0, fade:0, look:{…}}] },                 // ключевые точки по зонам, по возрастанию t
 *   master:  [{t:0, fade:0, bri:255}],                          // общая яркость (необязательно)
 *   marks:   [{t:5000, name:'…', stop:false}],                  // метки; stop — пауза до кнопки «Дальше»
 *   plugs:   [{key:'P1', name:'', ip:'', ch:0}],                 // умные розетки (v2, С-29)
 *   ptracks: { P1: [{t:0, on:true}] },                           // вкл/выкл розеток по времени (v2)
 *   audio:   {name, len, offset, bpm, key, …}                    // звук сценария (v2, С-38); key — файл в хранилище приложения и в .svetpack
 * }
 * v1 → v2: добавлены plugs, ptracks (в старых файлах их нет — пусто); файлы пишутся с v:2.
 * Вид (look): {fx, c:['#RRGGBB','#RRGGBB'], bri 0–255, sx 0–255 (скорость), ix 0–255 (сила)}
 *   fx 'wled' — любой эффект WLED по имени: wfx (имя), pal (палитра).
 * Точка держит свой вид до следующей точки той же зоны; fade — плавный переход к ней.
 */
(function (root) {
  'use strict';

  const FORMAT = 'signaly-light';
  const VERSION = 2;
  const LIMITS = {
    len: [1000, 4 * 3600 * 1000], fade: [0, 600000], devices: 8, zones: 64, zonesPerDev: 32,
    keys: 5000, marks: 500, plugs: 16, plugKeys: 2000, leds: 2000, name: 80, note: 2000, fileBytes: 8 * 1024 * 1024,
  };

  // Каталог эффектов: один и тот же для пульта, редактора, предпросмотра и проигрывателя.
  // wled — имя эффекта в WLED (номер берётся по /json/eff), fb — номер, если имени нет;
  // engine: 'wled' — эффект крутит контроллер; 'live' — считает браузер и шлёт яркость;
  // 'leds' — неподвижная картинка по светодиодам (команда "i"); 'off' — зона погашена.
  const EFFECTS = {
    solid:    { name: 'Цвет', wled: 'Solid', fb: 0, cols: 1 },
    off:      { name: 'Погашено', engine: 'off', cols: 0 },
    blink:    { name: 'Мигание', wled: 'Blink', fb: 1, cols: 2, sx: 1, ix: 'Доля свечения' },
    breathe:  { name: 'Дыхание', wled: 'Breathe', fb: 2, cols: 2, sx: 1 },
    strobe:   { name: 'Стробоскоп', wled: 'Strobe', fb: 23, cols: 2, sx: 1 },
    gradient: { name: 'Градиент бегущий', wled: 'Gradient', fb: 46, cols: 2, sx: 1, ix: 'Ширина' },
    gradfix:  { name: 'Градиент неподвижный', engine: 'leds', cols: 2 },
    rainbow:  { name: 'Радуга', wled: 'Rainbow', fb: 9, cols: 0, sx: 1, ix: 'Размер' },
    running:  { name: 'Бегущие волны', wled: 'Running', fb: 15, cols: 2, sx: 1, ix: 'Ширина' },
    sparkle:  { name: 'Искры', wled: 'Sparkle', fb: 20, cols: 2, sx: 1 },
    fire:     { name: 'Огонь (мерцание)', wled: 'Fire Flicker', fb: 45, cols: 1, sx: 1, ix: 'Сила' },
    glitch:   { name: 'Сбой (лампа барахлит)', engine: 'live', cols: 1, sx: 1, ix: 'Частота сбоев' },
    wled:     { name: 'Эффект WLED по имени', wled: '', fb: 0, cols: 2, sx: 1, ix: 'Сила', any: 1 },
  };
  Object.keys(EFFECTS).forEach((k) => { if (!EFFECTS[k].engine) EFFECTS[k].engine = 'wled'; });
  const FX_ORDER = ['solid', 'off', 'blink', 'breathe', 'strobe', 'gradient', 'gradfix', 'rainbow', 'running', 'sparkle', 'fire', 'glitch', 'wled'];

  // ---------- мелочи ----------
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const isNum = (x) => typeof x === 'number' && isFinite(x);
  function int(v, a, b, d) { return isNum(v) ? clamp(Math.round(v), a, b) : d; }
  function str(v, max, d) { return typeof v === 'string' ? v.slice(0, max) : d; }
  // цвет: '#RGB', '#RRGGBB', 'RRGGBB', [r,g,b] → '#RRGGBB'; не цвет → null
  function color(v) {
    if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every(isNum)) {
      return '#' + v.slice(0, 3).map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    if (typeof v !== 'string') return null;
    let s = v.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((c) => c + c).join('');
    return /^[0-9a-f]{6}$/i.test(s) ? '#' + s.toUpperCase() : null;
  }
  function rgb(hex) {
    const s = color(hex) || '#000000';
    return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  }
  let idSeq = 0;
  function newId(prefix) {
    idSeq = (idSeq + 1) % 1296;
    return (prefix || 's') + '-' + Date.now().toString(36) + idSeq.toString(36).padStart(2, '0') + Math.floor(Math.random() * 1296).toString(36).padStart(2, '0');
  }
  const nowIso = () => new Date().toISOString();
  const clone = (x) => JSON.parse(JSON.stringify(x));

  // ---------- вид ----------
  function defaultLook(fx) {
    return { fx: fx || 'solid', c: ['#FFFFFF', '#000000'], bri: 255, sx: 128, ix: 128 };
  }
  function normLook(l, where, warn) {
    l = isObj(l) ? l : {};
    let fx = typeof l.fx === 'string' ? l.fx : 'solid';
    if (!EFFECTS[fx]) { if (warn) warn(where + ': неизвестный эффект «' + fx + '» — заменён на «Цвет»'); fx = 'solid'; }
    const c = Array.isArray(l.c) ? l.c : [];
    const out = {
      fx,
      c: [color(c[0]) || '#FFFFFF', color(c[1]) || '#000000'],
      bri: int(l.bri, 0, 255, 255), sx: int(l.sx, 0, 255, 128), ix: int(l.ix, 0, 255, 128),
    };
    if (fx === 'wled') { out.wfx = str(l.wfx, 40, 'Solid') || 'Solid'; out.pal = int(l.pal, 0, 255, 0); }
    return out;
  }
  const OFF = Object.freeze({ fx: 'off', c: ['#000000', '#000000'], bri: 0, sx: 128, ix: 128 });

  // ---------- создание ----------
  function create(o) {
    o = o || {};
    const leds = int(o.leds, 1, LIMITS.leds, 60);
    const t = nowIso();
    const look = defaultLook('solid'); look.c[0] = '#FFB060';
    return {
      id: newId('s'), name: str(o.name, LIMITS.name, '') || 'Новый сценарий', note: '',
      created: t, updated: t, len: 30000, end: 'hold',
      devices: [{ key: 'A', name: str(o.devName, 32, ''), ip: str(o.ip, 64, ''), leds }],
      zones: [{ id: 'z1', name: 'Вся лента', dev: 'A', start: 0, stop: leds }],
      tracks: { z1: [{ t: 0, fade: 0, look }] },
      master: [], marks: [], plugs: [], ptracks: {},
    };
  }

  // ---------- проверка и починка ----------
  // Возвращает {ok, errors[], warnings[], scenario}. errors — открыть нельзя; warnings — исправлено само.
  function validate(input) {
    const errors = [], warnings = [];
    const warn = (m) => { if (warnings.length < 200) warnings.push(m); };
    const fail = (m) => { errors.push(m); return { ok: false, errors, warnings, scenario: null }; };
    if (!isObj(input)) return fail('это не сценарий (нужен объект JSON)');
    if (isNum(input.v) && input.v > VERSION) return fail('сценарий из более новой версии приложения (v' + input.v + '), обновите страницу');
    const s = {};
    s.id = str(input.id, 64, '') || newId('s');
    if (!input.id) warn('у сценария не было номера — присвоен новый');
    s.name = (str(input.name, LIMITS.name, '') || '').trim() || 'Без названия';
    s.note = str(input.note, LIMITS.note, '');
    s.created = str(input.created, 40, '') || nowIso();
    s.updated = str(input.updated, 40, '') || s.created;
    s.len = int(input.len, LIMITS.len[0], LIMITS.len[1], 30000);
    if (isNum(input.len) && s.len !== Math.round(input.len)) warn('длина приведена к ' + s.len / 1000 + ' с (от 1 с до 4 ч)');
    s.end = ['hold', 'loop', 'off'].indexOf(input.end) >= 0 ? input.end : 'hold';

    // контроллеры
    const devs = Array.isArray(input.devices) ? input.devices : [];
    s.devices = [];
    devs.forEach((d, i) => {
      if (!isObj(d)) return;
      const key = (str(d.key, 16, '') || '').trim() || String.fromCharCode(65 + i);
      if (s.devices.some((x) => x.key === key)) { warn('контроллер «' + key + '» повторяется — лишний убран'); return; }
      if (s.devices.length >= LIMITS.devices) { warn('контроллеров больше ' + LIMITS.devices + ' — лишние убраны'); return; }
      s.devices.push({ key, name: str(d.name, 32, ''), ip: str(d.ip, 64, ''), leds: int(d.leds, 1, LIMITS.leds, 60) });
    });
    if (!s.devices.length) { s.devices.push({ key: 'A', name: '', ip: '', leds: 60 }); warn('не было контроллеров — добавлен «A» на 60 светодиодов'); }
    const devBy = {}; s.devices.forEach((d) => { devBy[d.key] = d; });

    // зоны
    const zs = Array.isArray(input.zones) ? input.zones : [];
    s.zones = [];
    const perDev = {};
    zs.forEach((z, i) => {
      if (!isObj(z)) return;
      const id = (str(z.id, 32, '') || '').trim() || 'z' + (i + 1);
      if (s.zones.some((x) => x.id === id)) { warn('зона «' + id + '» повторяется — лишняя убрана'); return; }
      let dev = str(z.dev, 16, '');
      if (!devBy[dev]) { if (dev) warn('зона «' + (z.name || id) + '»: нет контроллера «' + dev + '» — отнесена к «' + s.devices[0].key + '»'); dev = s.devices[0].key; }
      const n = devBy[dev].leds;
      let start = int(z.start, 0, n, 0), stop = int(z.stop, 0, n, n);
      if (!(stop > start)) { warn('зона «' + (z.name || id) + '» пустая — растянута на всю ленту'); start = 0; stop = n; }
      if (s.zones.length >= LIMITS.zones || (perDev[dev] || 0) >= LIMITS.zonesPerDev) { warn('слишком много зон — лишние убраны'); return; }
      perDev[dev] = (perDev[dev] || 0) + 1;
      s.zones.push({ id, name: (str(z.name, 40, '') || '').trim() || 'Зона ' + (s.zones.length + 1), dev, start, stop });
    });
    if (!s.zones.length) {
      const d = s.devices[0];
      s.zones.push({ id: 'z1', name: 'Вся лента', dev: d.key, start: 0, stop: d.leds });
      if (zs.length) warn('ни одной годной зоны — добавлена «Вся лента»');
    }

    // дорожки
    const tr = isObj(input.tracks) ? input.tracks : {};
    s.tracks = {};
    let total = 0;
    Object.keys(tr).forEach((zid) => {
      if (!s.zones.some((z) => z.id === zid)) { if (Array.isArray(tr[zid]) && tr[zid].length) warn('точки для несуществующей зоны «' + zid + '» убраны'); }
    });
    s.zones.forEach((z) => {
      const arr = Array.isArray(tr[z.id]) ? tr[z.id] : [];
      const out = [];
      arr.forEach((k, i) => {
        if (!isObj(k)) return;
        const where = 'зона «' + z.name + '», точка ' + (i + 1);
        const t = int(k.t, 0, Number.MAX_SAFE_INTEGER, -1);
        if (t < 0) { warn(where + ': нет времени — убрана'); return; }
        if (t >= s.len) { warn(where + ': после конца сценария — убрана'); return; }
        if (total >= LIMITS.keys) { warn('точек больше ' + LIMITS.keys + ' — лишние убраны'); return; }
        total++;
        out.push({ t, fade: int(k.fade, LIMITS.fade[0], LIMITS.fade[1], 0), look: normLook(k.look, where, warn) });
      });
      out.sort((a, b) => a.t - b.t);
      const uniq = [];
      out.forEach((k) => {
        if (uniq.length && uniq[uniq.length - 1].t === k.t) { warn('зона «' + z.name + '»: две точки в ' + k.t / 1000 + ' с — оставлена последняя'); uniq[uniq.length - 1] = k; } else uniq.push(k);
      });
      s.tracks[z.id] = uniq;
    });

    // общая яркость
    s.master = [];
    (Array.isArray(input.master) ? input.master : []).forEach((k) => {
      if (!isObj(k)) return;
      const t = int(k.t, 0, s.len - 1, -1);
      if (t < 0) return;
      s.master.push({ t, fade: int(k.fade, LIMITS.fade[0], LIMITS.fade[1], 0), bri: int(k.bri, 0, 255, 255) });
    });
    s.master.sort((a, b) => a.t - b.t);
    s.master = s.master.filter((k, i, a) => !(i + 1 < a.length && a[i + 1].t === k.t));

    // метки
    s.marks = [];
    (Array.isArray(input.marks) ? input.marks : []).forEach((m) => {
      if (!isObj(m) || s.marks.length >= LIMITS.marks) return;
      const t = int(m.t, 0, s.len, -1);
      if (t < 0) return;
      s.marks.push({ t, name: (str(m.name, 40, '') || '').trim() || 'Метка', stop: !!m.stop });
    });
    s.marks.sort((a, b) => a.t - b.t);

    // розетки (v2)
    s.plugs = []; s.ptracks = {};
    (Array.isArray(input.plugs) ? input.plugs : []).forEach((p, i) => {
      if (!isObj(p)) return;
      const key = (str(p.key, 16, '') || '').trim() || 'P' + (i + 1);
      if (s.plugs.some((x) => x.key === key)) { warn('розетка «' + key + '» повторяется — лишняя убрана'); return; }
      if (s.plugs.length >= LIMITS.plugs) { warn('розеток больше ' + LIMITS.plugs + ' — лишние убраны'); return; }
      s.plugs.push({ key, name: (str(p.name, 40, '') || '').trim() || 'Розетка ' + (s.plugs.length + 1), ip: str(p.ip, 64, ''), ch: int(p.ch, 0, 7, 0) });
    });
    const pt = isObj(input.ptracks) ? input.ptracks : {};
    s.plugs.forEach((p) => {
      const out = [];
      (Array.isArray(pt[p.key]) ? pt[p.key] : []).forEach((k) => {
        if (!isObj(k) || out.length >= LIMITS.plugKeys) return;
        const t = int(k.t, 0, Number.MAX_SAFE_INTEGER, -1);
        if (t < 0 || t >= s.len) return;
        out.push({ t, on: !!k.on });
      });
      out.sort((a, b) => a.t - b.t);
      s.ptracks[p.key] = out.filter((k, i, a) => !(i + 1 < a.length && a[i + 1].t === k.t));
    });
    Object.keys(pt).forEach((k) => { if (!s.plugs.some((p) => p.key === k) && Array.isArray(pt[k]) && pt[k].length) warn('точки несуществующей розетки «' + k + '» убраны'); });

    // звук (v2): известные поля приводятся, остальное хранится как есть
    if (isObj(input.audio)) {
      const a = clone(input.audio);
      a.name = str(a.name, 200, '');
      a.len = int(a.len, 0, LIMITS.len[1], 0);
      a.offset = int(a.offset, -600000, 600000, 0);
      if (a.key != null) a.key = str(a.key, 40, '').replace(/[^\w-]/g, ''); // звук в хранилище приложения (media.js)
      if (a.bpm != null) a.bpm = isNum(a.bpm) ? clamp(a.bpm, 20, 400) : null;
      s.audio = a;
    } else if (input.audio !== undefined && input.audio !== null) warn('поле «audio» не объект — убрано');
    return { ok: true, errors, warnings, scenario: s };
  }

  // ---------- расчёт по времени ----------
  // последний индекс в отсортированном по t массиве с k.t <= t (−1, если нет)
  function indexAt(arr, t) {
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].t <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }
  // Вид зоны в момент t: {k, look, prev, p}; p — доля перехода (0…1) от prev к look.
  // До первой точки — погашено; в сценарии «по кругу» до первой точки — последняя точка (прошлый круг).
  function lookAt(s, zid, t) {
    const arr = (s.tracks && s.tracks[zid]) || [];
    let k = indexAt(arr, t);
    if (k < 0) {
      if (s.end === 'loop' && arr.length) return { k: arr.length - 1, look: arr[arr.length - 1].look, prev: null, p: 1, kf: arr[arr.length - 1] };
      return { k: -1, look: OFF, prev: null, p: 1, kf: null };
    }
    const kf = arr[k];
    const prevKf = k > 0 ? arr[k - 1] : (s.end === 'loop' && arr.length > 1 ? arr[arr.length - 1] : null);
    const p = kf.fade > 0 ? clamp((t - kf.t) / kf.fade, 0, 1) : 1;
    return { k, look: kf.look, prev: p < 1 ? (prevKf ? prevKf.look : OFF) : null, p, kf };
  }
  // общая яркость 0–255 в момент t (без точек — 255)
  function masterAt(s, t) {
    const arr = s.master || [];
    const k = indexAt(arr, t);
    if (k < 0) return 255;
    const kf = arr[k], from = k > 0 ? arr[k - 1].bri : 255;
    if (!(kf.fade > 0) || t - kf.t >= kf.fade) return kf.bri;
    return Math.round(from + (kf.bri - from) * ((t - kf.t) / kf.fade));
  }
  // розетка в момент t: true / false; до первой точки — null (не трогать)
  function plugAt(s, key, t) {
    const arr = (s.ptracks && s.ptracks[key]) || [];
    const k = indexAt(arr, t);
    if (k < 0) return s.end === 'loop' && arr.length ? arr[arr.length - 1].on : null;
    return arr[k].on;
  }
  function zonesOf(s, devKey) { return s.zones.filter((z) => z.dev === devKey); }
  // подпись раскладки контроллера: изменилась — участки надо разложить заново
  function layoutSig(s, devKey) { return zonesOf(s, devKey).map((z) => z.start + '-' + z.stop).join(','); }

  // ---------- правка (для редактора; всё возвращает новый объект, исходный не трогает) ----------
  const ops = {
    // поставить точку (в то же время — заменить)
    setKey(s, zid, t, look, fade) {
      s = clone(s);
      const arr = s.tracks[zid] || (s.tracks[zid] = []);
      t = clamp(Math.round(t), 0, s.len - 1);
      const kf = { t, fade: int(fade, LIMITS.fade[0], LIMITS.fade[1], 0), look: normLook(look) };
      const i = arr.findIndex((k) => k.t === t);
      if (i >= 0) arr[i] = kf; else { arr.push(kf); arr.sort((a, b) => a.t - b.t); }
      return s;
    },
    // точки: [{zid, t}]
    removeKeys(s, keys) {
      s = clone(s);
      keys.forEach((x) => { const a = s.tracks[x.zid]; if (a) s.tracks[x.zid] = a.filter((k) => k.t !== x.t); });
      return s;
    },
    // сдвиг точек на dt (мс); столкновение с чужой точкой — та заменяется сдвинутой.
    // Возвращает {scenario, keys} — новые адреса сдвинутых точек.
    moveKeys(s, keys, dt) {
      s = clone(s);
      const moved = [];
      const byZone = {};
      keys.forEach((x) => { (byZone[x.zid] = byZone[x.zid] || []).push(x.t); });
      Object.keys(byZone).forEach((zid) => {
        const arr = s.tracks[zid] || [];
        const sel = arr.filter((k) => byZone[zid].indexOf(k.t) >= 0);
        const rest = arr.filter((k) => byZone[zid].indexOf(k.t) < 0);
        sel.forEach((k) => { k.t = clamp(Math.round(k.t + dt), 0, s.len - 1); });
        const out = rest.filter((k) => !sel.some((m) => m.t === k.t));
        sel.forEach((k) => { if (!out.some((m) => m.t === k.t)) { out.push(k); moved.push({ zid, t: k.t }); } });
        out.sort((a, b) => a.t - b.t);
        s.tracks[zid] = out;
      });
      return { scenario: s, keys: moved };
    },
    // изменить поля точек: patch = {fade?, look: {…частично}}
    patchKeys(s, keys, patch) {
      s = clone(s);
      keys.forEach((x) => {
        const k = (s.tracks[x.zid] || []).find((m) => m.t === x.t);
        if (!k) return;
        if (patch.fade != null) k.fade = int(patch.fade, LIMITS.fade[0], LIMITS.fade[1], k.fade);
        if (patch.look) {
          const l = Object.assign({}, k.look, patch.look);
          if (patch.look.c) { l.c = k.look.c.slice(); patch.look.c.forEach((c, i) => { if (c != null) l.c[i] = c; }); }
          k.look = normLook(l);
        }
      });
      return s;
    },
    // розетки: точка вкл/выкл (в то же время — заменить); точки [{key, t}] — удалить / сдвинуть
    setPlugKey(s, key, t, on) {
      s = clone(s);
      const arr = (s.ptracks || (s.ptracks = {}))[key] || (s.ptracks[key] = []);
      t = clamp(Math.round(t), 0, s.len - 1);
      const i = arr.findIndex((k) => k.t === t);
      if (i >= 0) arr[i].on = !!on; else { arr.push({ t, on: !!on }); arr.sort((a, b) => a.t - b.t); }
      return s;
    },
    removePlugKeys(s, keys) {
      s = clone(s);
      keys.forEach((x) => { const a = s.ptracks[x.key]; if (a) s.ptracks[x.key] = a.filter((k) => k.t !== x.t); });
      return s;
    },
    movePlugKeys(s, keys, dt) {
      s = clone(s);
      const moved = [];
      const byKey = {};
      keys.forEach((x) => { (byKey[x.key] = byKey[x.key] || []).push(x.t); });
      Object.keys(byKey).forEach((key) => {
        const arr = s.ptracks[key] || [];
        const sel = arr.filter((k) => byKey[key].indexOf(k.t) >= 0);
        const out = arr.filter((k) => byKey[key].indexOf(k.t) < 0);
        sel.forEach((k) => { k.t = clamp(Math.round(k.t + dt), 0, s.len - 1); });
        const rest = out.filter((k) => !sel.some((m) => m.t === k.t));
        sel.forEach((k) => { if (!rest.some((m) => m.t === k.t)) { rest.push(k); moved.push({ key, t: k.t }); } });
        rest.sort((a, b) => a.t - b.t);
        s.ptracks[key] = rest;
      });
      return { scenario: s, keys: moved };
    },
    // сдвинуть всё (точки зон, яркость, метки, розетки) от момента t на dt; dt < 0 — то, что попало до t, убирается
    shiftAfter(s, t, dt) {
      s = clone(s);
      const mv = (arr, maxT) => {
        const keep = arr.filter((k) => k.t < t);
        const moved = arr.filter((k) => k.t >= t).map((k) => Object.assign(k, { t: k.t + dt })).filter((k) => k.t >= t && k.t <= maxT);
        const out = keep.filter((k) => !moved.some((m) => m.t === k.t)).concat(moved);
        return out.sort((a, b) => a.t - b.t);
      };
      if (dt > 0) s.len = int(s.len + dt, LIMITS.len[0], LIMITS.len[1], s.len);
      Object.keys(s.tracks).forEach((z) => { s.tracks[z] = mv(s.tracks[z], s.len - 1); });
      Object.keys(s.ptracks || {}).forEach((z) => { s.ptracks[z] = mv(s.ptracks[z], s.len - 1); });
      s.master = mv(s.master, s.len - 1);
      s.marks = mv(s.marks, s.len);
      return s;
    },
    setLen(s, len) {
      s = clone(s);
      s.len = int(len, LIMITS.len[0], LIMITS.len[1], s.len);
      Object.keys(s.tracks).forEach((z) => { s.tracks[z] = s.tracks[z].filter((k) => k.t < s.len); });
      Object.keys(s.ptracks || {}).forEach((z) => { s.ptracks[z] = s.ptracks[z].filter((k) => k.t < s.len); });
      s.master = s.master.filter((k) => k.t < s.len);
      s.marks = s.marks.filter((m) => m.t <= s.len);
      return s;
    },
    copy(s) {
      const c = clone(s);
      c.id = newId('s'); c.name = (s.name + ' (копия)').slice(0, LIMITS.name);
      c.created = c.updated = nowIso();
      return c;
    },
  };

  // ---------- файлы ----------
  function scenarioFile(s) {
    return JSON.stringify({ format: FORMAT, type: 'scenario', v: VERSION, saved: nowIso(), scenario: s }, null, 1);
  }
  function libraryFile(list, extra) {
    return JSON.stringify(Object.assign({ format: FORMAT, type: 'library', v: VERSION, saved: nowIso(), scenarios: list }, extra || {}), null, 1);
  }
  // Разбор файла: сценарий, библиотека, массив сценариев или сам объект сценария.
  // → {ok, type, scenarios[], deleted[], errors[], warnings[]}
  function parseFile(text) {
    const res = { ok: false, type: '', scenarios: [], deleted: [], errors: [], warnings: [] };
    if (typeof text !== 'string') { res.errors.push('файл не прочитан'); return res; }
    if (text.length > LIMITS.fileBytes) { res.errors.push('файл больше 8 МБ'); return res; }
    let j;
    try { j = JSON.parse(text.replace(/^﻿/, '')); } catch (e) { res.errors.push('это не JSON: ' + e.message); return res; }
    let list;
    if (Array.isArray(j)) { res.type = 'list'; list = j; }
    else if (isObj(j) && j.format === FORMAT) {
      if (isNum(j.v) && j.v > VERSION) { res.errors.push('файл из более новой версии приложения (v' + j.v + ')'); return res; }
      if (j.type === 'library') { res.type = 'library'; list = Array.isArray(j.scenarios) ? j.scenarios : []; }
      else { res.type = 'scenario'; list = [j.scenario]; }
      if (Array.isArray(j.deleted)) res.deleted = j.deleted.filter((d) => isObj(d) && typeof d.id === 'string').map((d) => ({ id: d.id, at: str(d.at, 40, '') }));
    } else if (isObj(j) && (j.tracks || j.zones)) { res.type = 'scenario'; list = [j]; }
    else { res.errors.push('в файле нет сценариев света'); return res; }
    list.forEach((x, i) => {
      const r = validate(x);
      const nm = (isObj(x) && x.name) || ('№' + (i + 1));
      if (!r.ok) r.errors.forEach((e) => res.errors.push('«' + nm + '»: ' + e));
      else { res.scenarios.push(r.scenario); r.warnings.forEach((w) => res.warnings.push('«' + r.scenario.name + '»: ' + w)); }
    });
    res.ok = res.scenarios.length > 0 || (res.type === 'library' && !res.errors.length);
    return res;
  }
  // безопасное имя файла
  function fileName(name, ext) {
    const base = String(name || 'сценарий').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'сценарий';
    return base + (ext || '.svet.json');
  }

  const Scene = {
    FORMAT, VERSION, LIMITS, EFFECTS, FX_ORDER, OFF,
    color, rgb, newId, clone, defaultLook, normLook,
    create, validate, indexAt, lookAt, masterAt, plugAt, zonesOf, layoutSig, ops,
    scenarioFile, libraryFile, parseFile, fileName,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Scene;
  else root.Scene = Scene;
})(typeof globalThis !== 'undefined' ? globalThis : this);
