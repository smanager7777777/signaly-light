/*
 * part-talk.js — фраза → приказ частям ленты (parts.js): свет в названном месте, бегущий свет, «только слева», наборы частей. Без DOM и сети.
 * Подключение: до talk.js не обязательно, но на странице вместе с ним; window.PartTalk / require('./part-talk.js'). Спрашивает его Talk.parse, цвета и виды внутри фразы разбирает снова Talk.
 *
 * parse(слова, ctx, Talk, фраза как есть) → приказ или null. ctx.parts — [{id, name}], ctx.waves — сколько среди них бегущих, ctx.partSets — [{id, name}] наборы частей, ctx.sets — наборы цветов, ctx.last — свет только что меняли.
 *   {do: 'part', act: 'set', items: [{place, look}]} | {act: 'del', place} | {act: 'off' | 'on' | 'clear'} | {act: 'split', k}
 *     place: {name, frac: [[0…1, 0…1]…]} | {name, leds: [[с, по]…] — с единицы} | {last: N} | {every: N} | {rest: true} | {part: id}
 *     look: {kind, set, mode, colors, bri, briBy, speed, speedBy, hear, soft, off} — только то, что названо
 *   {do: 'wave', act: 'add' | 'change' | 'del' | 'off' | 'on', every, dur, len | leds, c, tail, share, dir, bri, briBy, more: {every, dur, len} — во сколько раз, place}
 *   {do: 'part', act: 'move', places: [место…] | all: true, copy} — «только слева», «то же самое справа», «теперь на всей ленте»: прежний приказ — на другое место
 *   {do: 'part', act: 'save' | 'use' | 'ren' | 'drop' | 'sets', name, to} — наборы частей; place ещё {all: true} — вся лента, {list: [место…]} — несколько мест сразу
 * spot(слова, ctx, разговор ли) → места, названные в фразе, которую словарь понял не всю, [место…] | 'many' | null; from(приказ look, Talk) → look для части
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  // ---------- числа словами → цифры: «с десятого по двадцать пятый» → «с 10 по 25», «полторы» → 1.5 ----------
  const CARD = { один: 1, одну: 1, одна: 1, одного: 1, два: 2, две: 2, двух: 2, три: 3, трех: 3, четыре: 4, четырех: 4, пять: 5, пяти: 5, шесть: 6, шести: 6, семь: 7, семи: 7, восемь: 8, восьми: 8, девять: 9, девяти: 9, десять: 10, десяти: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19, двадцать: 20, двадцати: 20, тридцать: 30, тридцати: 30, сорок: 40, сорока: 40, пятьдесят: 50, пятидесяти: 50, шестьдесят: 60, шестидесяти: 60, семьдесят: 70, семидесяти: 70, восемьдесят: 80, восьмидесяти: 80, девяносто: 90, девяноста: 90, сто: 100, ста: 100, двести: 200, двухсот: 200, триста: 300, трехсот: 300, четыреста: 400, пятьсот: 500, полтора: 1.5, полторы: 1.5, полутора: 1.5 };
  const ORDS = [['перв', 1], ['втор', 2], ['трет', 3], ['четверт', 4], ['пят', 5], ['шест', 6], ['седьм', 7], ['восьм', 8], ['девят', 9], ['десят', 10], ['одиннадцат', 11], ['двенадцат', 12], ['тринадцат', 13], ['четырнадцат', 14], ['пятнадцат', 15], ['шестнадцат', 16], ['семнадцат', 17], ['восемнадцат', 18], ['девятнадцат', 19], ['двадцат', 20], ['тридцат', 30], ['сороков', 40], ['пятидесят', 50], ['шестидесят', 60], ['семидесят', 70], ['восьмидесят', 80], ['девяност', 90], ['сот', 100], ['двухсот', 200]];
  const END = /^(ый|ой|ий|ого|его|ьего|ому|ему|ьему|ым|им|ьим|ом|ем|ьем|ая|ья|ую|ью|ое|ье|ей|ьей)$/;
  const ord = (w) => { for (const [s, v] of ORDS) if (w.startsWith(s) && END.test(w.slice(s.length))) return v; return null; };
  function digits(w) {
    const out = []; for (let i = 0; i < w.length; i++) {
      const next = w[i + 1] || ''; let v = null, last = false, k = i;
      for (; k < w.length && !last; k++) { const x = w[k]; if (x === 'третью' && !/^(част|четверт)/.test(w[k + 1] || '')) break; let y = CARD[x]; if (y == null) { y = ord(x); if (y == null) break; last = true; } if (v == null) v = y; else if ((v >= 100 && v % 100 === 0 && y < 100) || (v % 10 === 0 && v % 100 >= 20 && y > 0 && y < 10)) v += y; else break; }
      if (v == null) { out.push(w[i] === 'полсекунды' ? '0.5 секунды' : w[i] === 'полминуты' ? '30 секунд' : w[i]); continue; } out.push(String(v)); i = k - 1; if (next === '' && i < 0) break;
    } return out.join(' ');
  }

  // ---------- места ----------
  const LED = '(?:светодиод|диод|лампоч|лампа|лампы|огонек|огоньк)[а-я]*', LN = '(?: (?:всей )?лент[а-я]*)?', PRE = '(?:(?:в|во|на|по|у|с|со|для|от) )?', HALF = [[0, 0.5]], HALF2 = [[0.5, 1]];
  const th = (k, n) => [[(k - 1) / n, k / n]], FR = { трет: 3, четверт: 4 }, NTH = ['Первая', 'Вторая', 'Третья', 'Четвёртая'], WORD = { 3: 'треть', 4: 'четверть' };
  // [выражение, место, крепкое ли: слабое («начало», «конец») годится, только если понято всё остальное]
  const PLACES = [
    [PRE + '(?:(?:вся|всю|все|весь) )?(?:остальн[а-я]*|остаток)(?: (?:част[а-я]*|лент[а-я]*|' + LED + '))?' + LN, () => ({ rest: true }), true],
    ['(?:' + LED + ' )?(?:с|от) (\\d+) (?:по|до) (\\d+)(?: ' + LED + ')?' + LN, (m) => (new RegExp(LED).test(m[0]) || /лент/.test(m[0]) ? { leds: [[+m[1], +m[2]]] } : null), true],
    [PRE + 'кажд[а-я]* (\\d+) ' + LED + LN, (m) => ({ every: +m[1] }), true],
    [PRE + 'первы[а-я]* (\\d+) ' + LED + LN, (m) => ({ leds: [[1, +m[1]]] }), true], [PRE + 'последн[а-я]* (\\d+) ' + LED + LN, (m) => ({ last: +m[1] }), true],
    [PRE + 'первы[а-я]* (\\d+) процент[а-я]*' + LN, (m) => ({ name: 'Первые ' + m[1] + ' %', frac: [[0, clamp(+m[1], 1, 100) / 100]] }), true], [PRE + 'последн[а-я]* (\\d+) процент[а-я]*' + LN, (m) => ({ name: 'Последние ' + m[1] + ' %', frac: [[1 - clamp(+m[1], 1, 100) / 100, 1]] }), true],
    [PRE + LED + ' (?:номер )?(\\d+(?:(?: и)? \\d+)*)' + LN, (m) => ({ leds: m[1].match(/\d+/g).map((x) => [+x, +x]) }), true], [PRE + '(\\d+(?:(?: и)? \\d+)*) ' + LED + LN, (m) => ({ leds: m[1].match(/\d+/g).map((x) => [+x, +x]) }), true],
    [PRE + 'лев[а-я]* кра[а-я]*' + LN, () => ({ name: 'Левый край', frac: [[0, 1 / 6]] }), true], [PRE + 'прав[а-я]* кра[а-я]*' + LN, () => ({ name: 'Правый край', frac: [[5 / 6, 1]] }), true],
    [PRE + '(?:лев[а-я]*|1) (?:половин|сторон|част)[а-я]*' + LN, (m, c) => (/^\S*\s?1 част|(^| )1 част/.test(m[0]) ? null : { name: 'Левая половина', frac: HALF }), true], [PRE + '(?:прав[а-я]*|2) (?:половин|сторон|част)[а-я]*' + LN, (m) => (/(^| )2 част/.test(m[0]) ? null : { name: 'Правая половина', frac: HALF2 }), true],
    [PRE + 'последн[а-я]* половин[а-я]*' + LN, () => ({ name: 'Правая половина', frac: HALF2 }), true], ['слева', () => ({ name: 'Левая половина', frac: HALF }), false], [PRE + 'лев(?:ая|ую|ой)', () => ({ name: 'Левая половина', frac: HALF, bare: true }), false], [PRE + 'прав(?:ая|ую|ой)', () => ({ name: 'Правая половина', frac: HALF2, bare: true }), false], ['справа', () => ({ name: 'Правая половина', frac: HALF2 }), false],
    [PRE + '([1-4]) (трет|четверт)[а-я]*' + LN, (m) => (+m[1] <= FR[m[2]] ? { name: NTH[m[1] - 1] + ' ' + WORD[FR[m[2]]], frac: th(+m[1], FR[m[2]]), of: FR[m[2]] } : null), true], [PRE + '(последн|средн)[а-я]* (трет|четверт)[а-я]*' + LN, (m) => (m[1] === 'средн' ? { name: 'Середина', frac: th(2, 3) } : { name: 'Последняя ' + WORD[FR[m[2]]], frac: th(FR[m[2]], FR[m[2]]) }), true],
    [PRE + '(половин|трет|четверт)[а-я]* лент[а-я]*', (m) => (m[1] === 'половин' ? { name: 'Левая половина', frac: HALF } : { name: 'Первая ' + WORD[FR[m[1]]], frac: th(1, FR[m[1]]) }), true],
    [PRE + '(?:оба кра[а-я]*|кра(?:я|ях|ям|ев))' + LN, () => ({ name: 'Края', frac: [[0, 1 / 6], [5 / 6, 1]] }), false], [PRE + 'начал(?:о|е|а|у)' + LN, () => ({ name: 'Начало', frac: th(1, 3) }), false], [PRE + '(?:середин[а-я]*|посередине|центр[а-я]*)' + LN, () => ({ name: 'Середина', frac: th(2, 3) }), false], [PRE + '(?:конец|конца|конце|концу)' + LN, () => ({ name: 'Конец', frac: th(3, 3) }), false],
  ].map(([r, f, s]) => [new RegExp('(?:^| )(' + r + ')(?= |$)', 'g'), f, s]);
  // «в начале лета», «в центре города», «в конце концов» — не о ленте
  const OF = /^ (концов|город|улиц|лета|весны|зимы|осени|ночи|дня|вечера|утра|года|недели|месяца|фильма|кино|мира|света|жизни|моря|леса|песни|трека|музыки|танца|вечеринки|игры|праздника|сказки|пустыни|космоса|океана)/;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), fold = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ0-9]+/g, ' ').trim();

  function places(line, ctx) {
    const l = []; let m; const free = (a, b) => !l.some((x) => a < x.b && b > x.a), put = (a, b, p, s) => { if (p && free(a, b)) l.push({ a, b, p, strong: s || /лент|светодиод/.test(line.slice(a, b)) }); };
    (ctx.parts || []).forEach((q, i) => { // часть по имени или по номеру: «часть окно», «вторая часть»
      const nm = fold(q.name), list = ['(?:част[а-я]* )(?:номер )?' + (i + 1), (i + 1) + ' част[а-я]*'].concat(nm ? [(/^часть \d+$|^\d/.test(nm) ? '' : '(?:част[а-я]* )') + esc(nm)] : []);
      list.forEach((r) => { const re = new RegExp('(?:^| )(' + PRE + r + ')(?= |$)', 'g'); while ((m = re.exec(line))) put(m.index + m[0].length - m[1].length, m.index + m[0].length, { part: q.id, name: q.name }, true); });
    });
    PLACES.forEach(([re, f, s]) => { re.lastIndex = 0; while ((m = re.exec(line))) { const a = m.index + m[0].length - m[1].length, g = [m[1]].concat(m.slice(2)); const after = line.slice(a + m[1].length); if ((!/лент/.test(m[1]) && OF.test(after)) || /(^| )(до|к|из) $/.test(line.slice(0, a))) continue; put(a, a + m[1].length, f(g, ctx), s); } });
    const fr = l.find((x) => x.p.frac && x.p.of); if (fr) { const re = /(?:^| )((?:в |на )?([1-4]))(?= |$)/g; while ((m = re.exec(line))) if (+m[2] <= fr.p.of) put(m.index + m[0].length - m[1].length, m.index + m[0].length, { name: NTH[m[2] - 1] + ' ' + WORD[fr.p.of], frac: th(+m[2], fr.p.of) }, false); } // «первая треть…, вторая…»
    const half = l.some((x) => /половина$/.test(x.p.name || '') && !x.p.bare); return l.filter((x) => !x.p.bare || half).sort((x, y) => x.a - y.a); // «правая» без слова «половина» — только следом за «левая половина»
  }

  // ---------- свет части ----------
  const HEARW = [['drums', /(барабан|ударн|бочк|ритм)[а-я]*/], ['bass', /бас(ы|а|у|ом|ам|ов)?(?= |$)/], ['lead', /(мелоди|гитар|клавиш)[а-я]*/], ['vocal', /(голос|вокал|пени[ею])[а-я]*/]];
  const TOMUS = { 'a-glow': 'auto', 'a-waves': 'calm', 'a-breathe': 'calm', 'a-stars': 'melody', 'a-fire': 'uni', 'a-lines': 'melody', 'a-storm': 'club', 'a-still': 'calm' };
  // понятое словарём или моделью (приказ look) → свет части; no — «без музыки», yes — «под музыку»
  function fill(r, o, T, no, yes) {
    if (o.bri != null && (!o.name || (o.said || []).includes('bri'))) r.bri = o.bri; if (o.briBy) r.briBy = o.briBy; if (o.speed != null) r.speed = o.speed; if (o.speedBy) r.speedBy = o.speedBy; if (o.colors) r.colors = o.colors; if (o.name && o.colors) { r.theme = o.name; if (o.bri != null) r.bri = o.bri; } if (o.set) r.pal = o.set; if (o.mode) r.mode = o.mode; if (o.scene) r.set = o.scene;
    return kindOf(r, T, no, yes);
  }
  function kindOf(r, T, no, yes) {
    if (r.set && T.isMusic(r.set)) { if (no) { r.set = 'a-glow'; } else yes = true; } else if (r.set && yes) r.set = TOMUS[r.set] || 'auto';
    if (yes) r.kind = 'music'; else if (no || r.set || r.theme) r.kind = 'amb'; else if (r.colors) r.kind = r.colors.length > 1 ? 'amb' : 'color'; return r;
  }
  const from = (o, T) => { if (!o || o.do !== 'look') return null; const r = fill({}, o, T, o.music === false, o.music === true); return Object.keys(r).length ? Object.assign(r, { src: o }) : null; };
  function look(text, ctx, T) {
    let s = ' ' + text + ' ', got = false; const r = {}, cut = (re) => { const m = re.exec(s); if (!m) return null; s = s.replace(re, ' '); got = true; return m; };
    if (cut(/ без (вспышек|вспышки|миганий|мигания|строба)(?= )/) || cut(/ (пусть )?не мига(ет|ют|й)(?= )/)) r.soft = true;
    let no = !!(cut(/ (?:без|не под) музык[а-я]*(?= )/) || cut(/ не (?:реагир|слуша|слыш|отзыва)[а-я]*(?: (?:на|под))?(?: музык[а-я]*)?(?= )/) || cut(/ (?:независимо|отдельно) от музыки(?= )/) || cut(/ сам[аои]? по себе(?= )/)), yes = false;
    const verb = !no && !!cut(/ (?:реагир|слуша|слыш|отзыва|танцу)[а-я]*(?= )/), only = / (только|лишь) /.test(s) || verb || / (под|на) (бас|барабан|ударн|мелоди|голос|вокал)/.test(s) || /^ ((барабан|ударн|бочк|бас|мелоди|голос|вокал)[а-я]* |и )+$/.test(s); if (only && !no) { const h = HEARW.filter(([, re]) => new RegExp(' ' + re.source + '(?= )').test(s)).map(([k]) => k); if (h.length) { r.hear = h; HEARW.forEach(([, re]) => { s = s.replace(new RegExp(' (?:(?:только|лишь|и|на|под) )*' + re.source + '(?= )', 'g'), ' '); }); yes = got = true; } }
    if (!no && (cut(/ (?:под|в такт|за|на) музык[а-я]*(?= )/) || cut(/ в такт(?= )/) || verb)) yes = true;
    if (cut(/ (?:погаси|погасить|потуши|выключи|отключи|выруби|темно(?! (?:син|зел|крас|фиол|голуб|оранж|роз|бирюз|сер|корич|сирен))|темнота|темнотой|темн(?:ый|ая|ое|ую|ой|ые|ым)|черн[а-я]*)(?= )/) || cut(/ (?:пусть )?(?:не (?:горит|горят|светит|светят|свети))(?= )/) || cut(/ без света(?= )/)) return { off: true, left: rest1(s, ctx, T) };
    const q = T.parse(s, Object.assign({}, ctx, { music: false, noParts: true })), o = q.order; let left = q.left;
    if (o.do === 'look') {
      got = true; fill(r, o, T, no, yes); if (o.colors || o.scene) r.src = o;
    } else if (o.do !== 'none' && o.do !== 'on') return null;
    if (!got) return null; if (!r.kind) kindOf(r, T, no, yes); r.left = left; return r;
  }
  const rest1 = (s, ctx, T) => { const q = T.parse(s, Object.assign({}, ctx, { noParts: true })); return q.order.do === 'none' || q.order.do === 'on' ? q.left : q.left.concat('?'); };

  // ---------- волна ----------
  const N1 = '(\\d+(?:[.,]\\d+)?)', sec = (m) => (m ? (m[1] ? +m[1].replace(',', '.') : 1) * (/^минут/.test(m[2]) ? 60 : 1) : null);
  function wave(line, ctx, T) {
    const has = (re) => re.test(' ' + line + ' '); const run = has(/ бегущ[а-я]* (свет|цвет|огонек|огонь|картинк[а-я]*|полос[ауы]|полоск[ауи]) /); if (!run && !has(/ (волн(а|у|ы|ой|е)|комет(а|у|ы|ой)|полос(а|у|ка|ку|ой)) /)) return null; const many = +ctx.waves || 0, per = has(/ (кажд[а-я]*( \d+([.,]\d+)?)? (секунд|минут)[а-я]*|раз в( \d+([.,]\d+)?)? (секунд|минут)[а-я]*|(с )?интервал[а-я]*) /), tail = has(/ хвост[а-я]* /), one = run || has(/ волн(а|у|ой) | комет(а|у|ой) /);
    if (!per && has(/ (убери|удали|убрать|удалить|сотри) /) && (run || has(/ (волну|волны|комету|кометы) /)) && !tail) return { do: 'wave', act: 'del', all: has(/ (волны|кометы|все) /) }; if (!per && !tail && has(/ (выключи|отключи|останови|хватит|не надо|без) /) && (run || has(/ (волну|волны|волн|комету|кометы) /)) && (many || one)) return { do: 'wave', act: 'off' };
    if (!per && !tail && has(/ (верни|включи) /) && has(/ (волну|волны) /) && many && line.split(' ').length <= 3) return { do: 'wave', act: 'on' };
    const go = run || has(/ (пусти|запусти|пускай|пробеги|пробегает|пробежит|пробегала|пробегай|добавь|еще|беги|бежит|бегает|пронеси|проносится) /), more = {}; if (!(per || tail || (one && go) || (one && many))) return null;
    const r = { do: 'wave' }, L = ' ' + line + ' ', num = (re) => sec(re.exec(L)); let s = L; const cut = (re) => { s = s.replace(re, ' '); };
    const ev = num(new RegExp(' (?:кажд[а-я]*|раз в|(?:с )?интервал[а-я]*(?: в)?)(?: ' + N1 + ')? (секунд|минут)[а-я]*(?= )')); if (ev) r.every = ev; cut(new RegExp(' (?:через )?(?:кажд[а-я]*|раз в|(?:с )?интервал[а-я]*(?: в)?)(?: ' + N1 + ')? (секунд|минут)[а-я]*(?= )'));
    const du = num(new RegExp(' (?:за|в течение|длится|длительност[а-я]*|пробегает за)(?: ' + N1 + ')? (секунд|минут)[а-я]*(?= )')); if (du) r.dur = du; cut(new RegExp(' (?:за|в течение|длится|длительност[а-я]*)(?: ' + N1 + ')? (секунд|минут)[а-я]*(?= )'));
    let m = new RegExp(' (?:(?:длин|ширин|размер)[а-я]* )?(?:в |на |с )?(\\d+) (процент|' + LED + ')[а-я]*(?: лент[а-я]*)?(?= )').exec(s), br = m && / яркост[а-я]*/.test(s); if (m && !br) { if (/^процент/.test(m[2])) r.len = clamp(+m[1], 3, 100); else r.leds = +m[1]; s = s.replace(m[0], ' '); } else if (br) { r.bri = clamp(+m[1], 5, 100); s = s.replace(m[0], ' ').replace(/ яркост[а-я]*/, ' '); }
    m = / (?:(?:длин|ширин|размер)[а-я]* )?(?:в |на |во )?(половин|трет|четверт|вс)(?:у|ь|и|ю|ей|ью)?(?: (?:длин[а-я]*|лент[а-я]*))*(?= )/.exec(s); if (m && r.len == null && !r.leds && (m[1] !== 'вс' || /длин|размер|во всю/.test(m[0]))) { r.len = { половин: 50, трет: 33, четверт: 25, вс: 100 }[m[1]]; s = s.replace(m[0], ' '); }
    if (/ туда (?:и |а потом )?обратно /.test(s)) { r.dir = 'alt'; cut(/ туда (?:и |а потом )?обратно(?= )/); } else if (/ (?:от|из) (?:середин|центр)[а-я]* /.test(s)) { r.dir = 'out'; cut(/ (?:от|из) (?:середин|центр)[а-я]*(?: лент[а-я]*)?(?: (?:к|до) кра[а-я]*)?(?= )/); } else if (/ (?:к (?:середин|центр)[а-я]*|(?:с|от) кра(?:ев|я)) /.test(s)) { r.dir = 'in'; cut(/ (?:с|от) кра(?:ев|я)(?: лент[а-я]*)?(?= )/); cut(/ к (?:середин|центр)[а-я]*(?= )/); } else if (/ (?:назад|обратно|справа налево|(?:с|от) конца|в обратную сторону|в другую сторону|наоборот) /.test(s)) { r.dir = 'back'; cut(/ (?:назад|обратно|справа налево|(?:с|от) конца(?: лент[а-я]*)?(?: (?:к|до) начал[а-я]*)?|в обратную сторону|в другую сторону|наоборот)(?= )/); } else if (/ (?:слева направо|вперед|(?:с|от) начала) /.test(s)) { r.dir = 'fwd'; cut(/ (?:слева направо|вперед|(?:с|от) начала(?: лент[а-я]*)?(?: (?:к|до) конц[а-я]*)?)(?= )/); }
    const cols = (t) => { const o = T.parse(t, { noParts: true }).order; return (o.do === 'look' && o.colors) || []; };
    if (/ без хвоста /.test(s)) { r.share = 0; cut(/ без хвоста(?= )/); } else if (tail) { const w = s.trim().split(' '), i = w.findIndex((x) => /^хвост/.test(x)); let a = i; while (a > 0 && !/^(с|со|и|а|у|волн[а-я]*|комет[а-я]*)$/.test(w[a - 1])) a--; let t = cols(w.slice(a, i).join(' ')), b = i + 1; if (!t.length) { while (b < w.length && b < i + 4 && (cols(w[b]).length || /^(темно|светло|ярко|и|у|волн[а-я]*|комет[а-я]*)$/.test(w[b]))) b++; t = cols(w.slice(i + 1, b).join(' ')); a = i; } else b = i + 1; if (t.length) { r.tail = t[0]; r.share = 60; } s = ' ' + w.slice(0, a).concat(w.slice(b)).join(' ').replace(/ (с|со|а|и|у)$/, '') + ' '; }
    const c = cols(s); if (c.length) { r.c = c[0]; if (c[1] && !r.tail) { r.tail = c[1]; r.share = 60; } }
    if (/ (по)?чаще /.test(s)) more.every = 0.6; if (/ (по)?реже /.test(s)) more.every = 1.6; if (/ (по)?быстрее | побыстрее /.test(s)) more.dur = 0.65; if (/ (по)?медленнее | помедленнее /.test(s)) more.dur = 1.5; if (/ (по)?длиннее | подлиннее | шире /.test(s)) more.len = 1.4; if (/ (по)?короче | покороче | уже /.test(s)) more.len = 0.7; if (Object.keys(more).length) r.more = more; if (/ (по)?ярче /.test(s)) r.briBy = 20; if (/ (по)?(темнее|тусклее) | потемнее /.test(s)) r.briBy = -20;
    if (/ (на|по|во) всей (длине )?лент[а-я]* | везде | повсюду /.test(L)) r.place = { all: true }; const pl = r.place ? [] : places(line, ctx).filter((x) => !x.p.rest && !/^(с|от|к|до|из) /.test(line.slice(x.a, x.b)) && !/(^| )(с|от|к|до|из) $/.test(line.slice(0, x.a)) && !/(длин|размер|ширин)[а-я]* ((в|на) )?$/.test(line.slice(0, x.a)) && !(x.p.frac && (r.len === 33 || r.len === 50 || r.len === 25) && /^(в |на )?(треть|половину|четверть) лент/.test(line.slice(x.a, x.b))) && !(r.leds && /\d/.test(line.slice(x.a, x.b)))); if (pl.length) r.place = one1(pl.map((x) => x.p));
    const keys = Object.keys(r).filter((k) => k !== 'do'); if (!keys.length && !go) return null; r.act = many && !run && !has(/ (добавь|еще|другую|вторую|новую|пусти|запусти) /) && !(r.c && r.every && r.dur) ? 'change' : 'add'; if (r.act === 'add' && r.more) return null; return r;
  }

  // ---------- фраза целиком ----------
  const JOIN = /^(а|и|но|зато|еще|пусть|сделай|поставь|включи|давай|там|будет|чтобы|потом|тогда|также) /;
  function parse(words, ctx, T, orig) {
    if (!words.length || words.length > 60) return null; const line = digits(words); return sets(orig || words.join(' '), ctx, T) || wave(line, ctx, T) || light(line, ctx, T) || move(line, ctx);
  }
  const one1 = (l) => (l.length > 1 ? { list: l } : l[0]), same1 = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  // ---------- «только слева», «то же самое справа», «а теперь на всей ленте»: в фразе только место ----------
  const FILL = /^(только|лишь|лучше|нет|не|а|но|и|ну|давай|пусть|пускай|сделай|включи|это|этот|эту|все|весь|то|же|самое|такое|такой|так|тоже|также|еще|свет|теперь|потом|там|туда|сюда|перенеси|передвинь|перемести|сдвинь|переставь|оставь|будет|пожалуйста|хочу|именно|вот|на|в|во|по|с|у|ленте|ленты|ленту|лента)$/;
  function move(line, ctx) {
    if (line.split(' ').length > 12) return null; let s = ' ' + line + ' ', all = false, l = []; const ALL = / (?:(?:на|по|во) )?(?:вся|всю|всей) (?:длин[а-я]* )?лент[а-я]*(?= )| (?:везде|повсюду)(?= )/, mark = / (только|лишь|лучше|теперь|перенеси|передвинь|перемести|сдвинь|переставь|оставь|туда|тоже|также|то же|так же) /.test(s) || !!ctx.last;
    if (ALL.test(s)) { all = true; s = s.replace(ALL, ' '); } else { l = places(line, ctx); if (!l.length) return null; let k = 0; s = ''; l.forEach((x) => { s += line.slice(k, x.a) + ' '; k = x.b; }); s += line.slice(k); }
    if (s.split(' ').filter(Boolean).some((w) => !FILL.test(w))) return null; const yes = l.filter((x) => !/(^| )не (только )?$/.test(line.slice(0, x.a))); if (!all && !yes.length) return null; /* «не слева, а справа» */
    if (!all && !mark && !yes.every((x) => x.strong || /^(слева|справа)$/.test(line.slice(x.a, x.b)))) return null; /* одно слово «конец» — ещё не место */
    const r = { do: 'part', act: 'move' }; if (all) r.all = true; else r.places = yes.map((x) => x.p); if (/ (то же|тоже|также|так же|такое же|еще) |^ и /.test(' ' + line + ' ')) r.copy = true; return r;
  }
  // место в фразе, которую словарь понял не всю: свет подберёт модель, а место — отсюда. В разговоре («у меня справа болит») — только с «лентой» или «частью»
  function spot(words, ctx, soft) {
    const line = digits(words), l = places(line, ctx).filter((x) => { const t = line.slice(x.a, x.b); return /лент|диод|лампоч/.test(t) || (x.p.part && /част/.test(t)) || (!soft && (x.strong || /^(слева|справа)$/.test(t))); }); if (!l.length || / (яркост[а-я]* (на|в) половин[а-я]*|половин[а-я]* яркост[а-я]*) /.test(' ' + line + ' ')) return null;
    return l.every((x, i) => !i || !strip(line.slice(l[i - 1].b, x.a))) ? l.map((x) => x.p) : 'many';
  }

  // ---------- наборы частей под именем ----------
  function sets(orig, ctx, T) {
    const t = String(orig).trim().replace(/[.!?…\s]+$/, '').replace(/^\s*(?:пожалуйста,?\s+)/i, ''), all = ctx.partSets || [], names = all.map((x) => x.name), bare = (s) => String(s || '').trim().replace(/^[«"“„]+|[»"”]+$/g, '').trim(), up = (s) => { s = bare(s); return s.charAt(0).toUpperCase() + s.slice(1); };
    const the = (s, soft) => { const q = T.words(bare(s)); return q.length ? names.find((n) => same1(T.words(n), q)) || T.same(names, bare(s)) || (soft ? T.match(names, bare(s)) : '') || '' : ''; }, BY = '(?:(?:как|под\\s+(?:именем|названием)|с\\s+(?:именем|названием)|назови(?:\\s+его|\\s+их)?)\\s+)', NAB = 'набор(?:а|ы|ом)?(?!\\s+цвет)(?:\\s+част[а-яё]+)?', CH = '(?:част[ьи]|делени[ея])(?:\\s+ленты)?';
    let m = new RegExp('^(?:сохрани|запомни|запиши)\\s+(?:(?:мои|эти|все|этот|мой|это|текущие|нынешние|новый)\\s+)*(?:' + NAB + '|' + CH + ')(?:\\s+' + BY + '?(.+))?$', 'i').exec(t); if (m) return { do: 'part', act: 'save', name: up(m[1]).slice(0, 40) };
    if (/^(какие|перечисли|покажи|назови)\s+((у меня|есть|мои|все)\s+)*набор(ы|ов)(\s+част[а-яё]+)?(\s+(у меня|есть))*$/i.test(t)) return { do: 'part', act: 'sets' };
    m = new RegExp('^(?:удали(?:ть)?|сотри|стереть)\\s+(?:(?:этот|мой)\\s+)?' + NAB + '(?:\\s+' + BY + '?(.+))?$', 'i').exec(t); if (m && !/^цвет/i.test(m[1] || '')) return { do: 'part', act: 'drop', name: the(m[1]) || bare(m[1]) };
    m = new RegExp('^(?:переименуй|переименовать|переназови|назови)\\s+(?:(?:этот|мой)\\s+)?' + NAB + '(?:\\s+(.+))?$', 'i').exec(t);
    if (m) { const s = ' ' + (m[1] || ''), cut = [], re = /\s(?:в|на|как)\s+/gi; let k; while ((k = re.exec(s))) { cut.push([s.slice(0, k.index).trim(), s.slice(re.lastIndex).trim()]); re.lastIndex = k.index + 1; } const good = cut.filter((c) => c[1]), hit = good.filter((c) => c[0] && the(c[0])).pop() || good[0]; return { do: 'part', act: 'ren', name: hit ? the(hit[0]) || bare(hit[0]) : the(s) || bare(s), to: hit ? up(hit[1]).slice(0, 40) : '' }; }
    m = new RegExp('^(?:(включи|включай|поставь|запусти|верни|покажи|давай|сделай|хочу)\\s+)?(?:(?:мой|мои|свой)\\s+)?(' + NAB + '|' + CH + ')\\s+' + BY + '?(.+)$', 'i').exec(t); if (!m) return null; const nab = /^набор/i.test(m[2]); if (!nab && !m[1]) return null;
    const n = the(m[3], true), q = T.words(bare(m[3])), col = nab && !/част/i.test(m[2]) && (ctx.sets || []).some((x) => same1(T.words(x.name), q)); if (n && !(col && !same1(T.words(n), q))) return { do: 'part', act: 'use', name: n }; return nab && /част/i.test(m[2]) ? { do: 'part', act: 'use', name: bare(m[3]) } : null;
  }

  function light(line, ctx, T) {
    const has = (re) => re.test(' ' + line + ' ');
    if (/^(пожалуйста )?(убери|выключи|отключи|спрячь) (все )?(части|деление)( лент[а-я]*)?( и волны)?$/.test(line) || /^(сделай |пусть |верни )?(вся|всю) лент[ау] (снова |опять )?(одинаков[а-я]*|целиком|целой|целая|без частей)$/.test(line)) return { do: 'part', act: 'off' };
    if (/^(включи|верни|покажи) (все )?(части|деление)( лент[а-я]*)?( и волны)?$/.test(line)) return { do: 'part', act: 'on' }; if (/^(удали|сотри) (все )?части( лент[а-я]*)?$/.test(line)) return { do: 'part', act: 'clear' };
    const sp = /^(?:раздели|разбей|подели|разделить) лент[а-я]* (?:(пополам)|на (\d+)(?: (?:равн[а-я]* )?част[а-я]*)?)$/.exec(line); if (sp) return { do: 'part', act: 'split', k: sp[1] ? 2 : clamp(+sp[2], 2, 12) };
    const l = places(line, ctx); if (!l.length || has(/ (яркост[а-я]* (на|в) половин[а-я]*|половин[а-я]* яркост[а-я]*) /)) return null;
    const dl = /^(?:убери|удали|сотри) /.test(line) && l.length === 1 && (l[0].p.part || / част/.test(' ' + line)) && !line.slice(l[0].b).trim() && /^(убери|удали|сотри)( част[а-я]*)?$/.test(line.slice(0, l[0].a).trim()); if (dl) return { do: 'part', act: 'del', place: l[0].p };
    // место впереди («слева огонь, справа волны») или позади («огонь слева, волны справа»)
    const lead = line.slice(0, l[0].a).trim(), empty = (t) => { t = strip(t); return !t || !T.parse(t, { noParts: true }).left.length && T.parse(t, { noParts: true }).order.do === 'none'; }, tailLed = l.length > 1 ? !empty(lead) && empty(line.slice(l[l.length - 1].b)) : true, items = [];
    const groups = []; l.forEach((x, i) => { // «начало и конец красным» — два места, один свет
      const g = groups[groups.length - 1]; if (g && !strip(line.slice(l[i - 1].b, x.a))) g.push(x); else groups.push([x]);
    });
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i], a = g[0].a, b = g[g.length - 1].b, prev = i ? groups[i - 1][groups[i - 1].length - 1].b : 0, next = i < groups.length - 1 ? groups[i + 1][0].a : line.length; let t = groups.length === 1 ? line.slice(0, a) + ' ' + line.slice(b) : tailLed ? line.slice(prev, a) : (i ? '' : lead + ' ') + line.slice(b, next);
      t = strip(t); const keep = /^(как (было|есть|сейчас|раньше)|не (трогай|меняй))$/.test(t), q = keep ? { keep: true, left: [] } : look(t, ctx, T); if (!q) return null; const strong = g.every((x) => x.strong); if (q.left.length && !(strong && q.left.length <= 1 && (q.kind || q.off || q.bri != null))) return null;
      delete q.left; if (!keep) g.forEach((x) => items.push({ place: x.p, look: q }));
    }
    return items.length ? { do: 'part', act: 'set', items } : null;
  }
  function strip(t) { t = String(t || '').replace(/ +/g, ' ').trim(); let q; do { q = t; t = (t + ' ').replace(JOIN, '').trim(); t = (' ' + t).replace(/ (а|и|но|в|на|с|у|по|пусть|сделай|поставь|включи)$/, '').trim(); } while (q !== t); return t; }

  function norm(o) { if (!o || typeof o !== 'object') return null; if (o.do === 'part') return ['set', 'del', 'off', 'on', 'clear', 'split', 'move', 'save', 'use', 'ren', 'drop', 'sets'].includes(o.act) && (o.act !== 'set' || (Array.isArray(o.items) && o.items.length)) && (o.act !== 'move' || o.all || (Array.isArray(o.places) && o.places.length)) ? o : null; return o.do === 'wave' && ['add', 'change', 'del', 'off', 'on', 'move'].includes(o.act) ? o : null; }
  const PartTalk = { parse, norm, digits, places, look, spot, from };
  if (typeof module !== 'undefined' && module.exports) module.exports = PartTalk;
  else root.PartTalk = PartTalk;
})(typeof globalThis !== 'undefined' ? globalThis : this);
