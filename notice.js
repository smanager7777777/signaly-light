/*
 * notice.js — технические уведомления помощника: что он говорит вслух сам, а что показывает только на экране (С-212). Без DOM.
 * Подключение: window.Notice / require('./notice.js') — до talk.js и memory.js.
 *
 * Уведомления собраны в группы (G). У каждой — правило {g, v}: 'say' вслух | 'mute' только на экране; у «где сменился свет» — ещё и как часто:
 *   'say' каждый раз | 'split' лента поделена или названо место | 'change' место другое | 'rare' не чаще раза в min минут | 'mute'.
 * Правило и запись в памяти — одно и то же: оно хранится только записью памяти (memory.js: {id: 'say-<группа>', text, rule}); нет записи — говорит каждый раз.
 *
 * parse(фраза) → {rules: [{g, v, min} | {g, by: -1 реже | 1 чаще}], only, keep — сказано «запомни»} | {ask: true} — «какие уведомления включены» | null; g ещё 'all' и 'this' («говори это реже»)
 * text(правило) → запись для памяти; parse(text(правило)) даёт то же правило. ops(действие памяти, память) → действия: запись, похожая на правило, становится правилом
 * create({mem — Host.mem, store}) → {rule(g), pick([строка | {g, t, place, named}]) → строки, которые сказать, change([правила]) → {say, back}, order(разбор) , tell() — что включено, take(память), load(), on(fn)}
 * Ответы беседы, вопросы («Точно забыть всё?») и прямые ответы хозяйке — просто строки: они говорятся всегда.
 */
(function (root) {
  'use strict';
  const G = {
    where: ['Где сменился свет', '«На всей ленте», «Свет — слева»', 'где сменился свет'],
    done: ['Что включила или поменяла', '«Включаю: закат», «Делаю ярче», «Вернула, как было»', 'что включила или поменяла'],
    parts: ['Части и наборы', '«Слева — огонь», «Включаю набор Вечеринка»', 'о частях и наборах'],
    music: ['Громкость и трек', '«Делаю музыку тише», «Играет плейлист…»', 'о громкости и треках'],
    set: ['Настройки и память', '«Запомнила», «Отвечаю короче»', 'о настройках и памяти'],
    miss: ['«Не поняла»', '«Не поняла», «Скажите по одному»', 'что не поняла'],
    hint: ['Ошибки и подсказки', '«Треков пока нет», «Колонка отключилась»', 'об ошибках и подсказках'],
  }, IDS = Object.keys(G), FREQ = { say: 'Каждый раз', split: 'Когда лента поделена или названо место', change: 'Когда место другое', rare: 'Не чаще раза в…', mute: 'Никогда' }, MIN = 5, LIM = [1, 60];
  const mins = (n) => { const k = n % 100, d = n % 10; return n === 1 ? 'минуту' : n === 60 ? 'час' : n + ' ' + (k > 10 && k < 20 ? 'минут' : d === 1 ? 'минуту' : d > 1 && d < 5 ? 'минуты' : 'минут'); };
  const clean = (r) => { if (!r || !G[r.g] || !(r.g === 'where' ? FREQ[r.v] : r.v === 'say' || r.v === 'mute')) return null; const x = { g: r.g, v: r.v }; if (r.v === 'rare') x.min = Math.min(LIM[1], Math.max(LIM[0], Math.round(+r.min) || MIN)); return x; };
  const same = (a, b) => a.v === b.v && (a.v !== 'rare' || a.min === b.min);
  const WHEN = { split: 'только когда лента поделена или названо место', change: 'только когда место изменилось' };
  const text = (r) => G[r.g][0] + ' — ' + (r.v === 'mute' ? 'не говорить, только на экране' : 'говорить ' + (WHEN[r.v] || (r.v === 'rare' ? 'не чаще раза в ' + mins(r.min) : r.g === 'where' ? 'каждый раз' : 'вслух')));

  // ---------- фраза → правило ----------
  const NUM = { один: 1, одну: 1, два: 2, две: 2, двух: 2, три: 3, трех: 3, четыре: 4, пять: 5, пяти: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, десяти: 10, пятнадцать: 15, пятнадцати: 15, двадцать: 20, двадцати: 20, тридцать: 30, тридцати: 30, сорок: 40, пятьдесят: 50, несколько: MIN, пару: 2 };
  // фраза — правило, только если в ней нет других слов: «не говори со мной о работе» — просьба к беседе, а не настройка
  const WORDS = /^(и|или|а|но|же|бы|ты|мне|меня|я|ей|ее|мы|это|этого|об|о|про|в|во|на|по|с|со|к|что|чтоб|чтобы|где|куда|как|когда|если|только|лишь|вслух|голосом|экран[а-я]*|больше|пока|теперь|сейчас|снова|опять|всегда|кажд[а-я]+|раз|раза|разу|не|без|надо|нужно|ненужно|пожалуйста|все|всю|всей|всех|вся|весь|именно|какие|какой|какое|какую|каком|какая|есть|у|тебя|тебе|себе|еще|очень|чуть|немного|совсем|вообще|само|сама|сам|уже|ли|быть|будь|будет|постоянно|для|от|при|кроме|остальн[а-я]*|этом|эти|этих|можешь|можно|давай|хочу|хочет|хочется|просит|просила|хозяйка|помощни[а-я]+|сво[а-я]+|там|тут|нет|стоят|стоит|настроен[а-я]*|ну|другом|другое|друг[а-я]+|одно|одному|ни|то|того|именно|будто|постоянн[а-я]*|так|слишком|часто|играет|звучит)$/;
  const STEM = 'говор сообща сообщен озвуч проговар произнос объявл рассказыва докладыва комментир повторя уведом оповещ упомина предупрежда слыш раздража надоел перестан хват прекрат выключ отключ убери убира включ верни вернул возвра молч реже пореже чаще почаще минут час полчас несколько техническ служебн вещ фраз перечисл покаж назов подсказ ошибк сбо проблем неполад понял понима разобра непонят мест свет лент подсветк смен помен мен измен перемен перенос перен перее переш переключ сдела поставил режим част делен подел раздел набор трек громкост музык песн плейлист настройк памят запомнил запомин назва назов'.split(' ');
  const norm = (t) => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
  function parse(phrase) {
    let l = norm(phrase); const k0 = /^((а|слушай|пожалуйста) )*(запомни|запиши|имей в виду)( (себе|пожалуйста|что|это))* /.exec(l + ' '); if (k0) l = (l + ' ').slice(k0[0].length).trim(); if (!l) return null; l = l.replace(/(^| )(не )?(?=(.*) )(.*)(так|слишком|очень) часто(?= |$)/, (m, a, no, x, b) => a + b + 'реже'); /* «не говори так часто», «слишком часто говоришь» — реже */
    const w = l.split(' '); if (w.length > 22 || w.some((x) => !WORDS.test(x) && !/^\d{1,3}$/.test(x) && NUM[x] == null && !STEM.some((s) => x.startsWith(s)))) return null; let s = ' ' + w.join(' ') + ' '; const has = (re) => re.test(s), cut = (re) => { const m = re.exec(s); if (!m) return null; s = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/ +/g, ' '); return m; };
    const NOUN = / (уведомлени|оповещени|объявлени|сообщени|техническ|служебн)[а-я]* /, SAY = / (не)?(говор|сообща|озвуч|проговар|произнос|объявля|рассказыва|докладыва|комментир|повторя|уведомля|упомина|предупрежда|слыш)[а-я]* /, dub = /(реже|пореже|чаще|почаще) /;
    if (!k0 && has(/ (какие|какое|перечисли|покажи|назови|что с) /) && has(NOUN) && !has(/ не (говори|озвучивай|сообщай) /)) return { ask: true }; if (!k0 && /^(о чем|про что|что) (ты )?(сейчас )?(говоришь|сообщаешь|озвучиваешь)( сейчас)? (вслух|сама)$/.test(l)) return { ask: true };
    if (!has(SAY) && !has(NOUN)) { if (!/^((еще|чуть|немного|пожалуйста|давай|это|пока) )*(реже|пореже|чаще|почаще)( пожалуйста| это)*$/.test(l)) return null; return { rules: [{ g: 'this', by: has(/ (по)?реже /) ? -1 : 1 }] }; }
    // как часто: сначала вынуть условие — слова «место» и «части» в нём не о группах
    let v = '', min = 0, by = 0; const per = cut(/ (не чаще |не больше |не чаще чем )?(одного |один )?раза? в (([а-я0-9]+) )?(минут[а-я]*|час|полчаса) /); if (per) { v = 'rare'; min = per[5] === 'час' ? 60 * (+per[4] || NUM[per[4]] || 1) : per[5] === 'полчаса' ? 30 : per[4] ? +per[4] || NUM[per[4]] || 0 : 1; if (!min) return null; }
    if (!v) { const c = cut(/ (только|лишь) (когда|если|при) .*$/); if (c) { if (/ (подел|раздел|делен|част|назва|назов)/.test(c[0])) v = 'split'; else if (/ (мест|лент|свет|друг)/.test(c[0]) && / (смен|помен|мен|измен|перемен|друг)/.test(c[0])) v = 'change'; else return null; if (/ (не говор|на экран)/.test(c[0])) return null; } }
    const every = cut(/ (каждый раз|всегда|постоянно) /); if (!v) { if (has(/ не (реже|чаще) /)) return null; const m = cut(/ (еще |чуть |немного )*(реже|пореже|чаще|почаще) /); if (m) by = /реже/.test(m[0]) ? -1 : 1; }
    const scr = cut(/ (и |а |,)?(только |лишь )?(на|в) экран[а-я]* /), offs = has(/ (не|нет|перестань|перестать|хватит|прекрати|прекратить|без|выключи|отключи|убери|убирай|раздража[а-я]*|надоел[а-я]*|молчи|молча) /);
    // о чём
    const l2 = []; s = s.replace(/ не (понял|понимаешь|поняла|понимает|разобрала)/g, ' непонят'); const off = (scr || offs) && (!!scr || / (не|нет|перестань|перестать|хватит|прекрати|прекратить|без|выключи|отключи|убери|убирай|раздража[а-я]*|надоел[а-я]*|молчи|молча) /.test(s)); if (has(/ непонят/)) l2.push('miss');
    if (has(/ (где|куда|мест[а-я]*) /) && has(/ (свет|подсветк|лент|смен|помен|мен|измен|перемен|перен|перее|переш|переключ|мест)[а-я]* /)) l2.push('where'); else if (has(/ (на )?всей ленте /)) l2.push('where');
    if (has(/ (что|какой|какую|какое|какие|как|когда) (ты |именно |там |свет |режим |сама |уже )*(включ|помен|мен|измен|сдела|поставил|переключ|смен)[а-я]* /) && !(l2.includes('where') && !has(/ (что|какой|какую) /)) && !has(/ (трек|песн|плейлист|музык|громкост|част|набор)[а-я]* /) || has(/ (о|об|про) (сво[а-я]+ )?(измен|перемен|режим)[а-я]* /)) l2.push('done'); else if (!l2.length && has(/ (о|об|про) (этот )?(свет|свете|подсветк[а-я]*) /)) l2.push('where', 'done');
    if (has(/ (част[а-я]*|набор[а-я]*) /)) l2.push('parts'); if (has(/ (громкост|трек|плейлист)[а-я]* /) || has(/ как[а-я]+ (песн|музык)[а-я]* /)) l2.push('music'); if (has(/ (настройк|памят|запомнил|запомин)[а-я]* /) && !has(/ настройк[а-я]* уведомлен/)) l2.push('set'); if (has(/ (ошибк|подсказк|сбо|проблем|неполад)[а-я]* /)) l2.push('hint');
    let g = l2.filter((x, i) => l2.indexOf(x) === i); if (!g.length) { if (has(NOUN) || (has(SAY) && has(/ (остальн[а-я]*|все это) /))) g = ['all']; else if (has(/ (это|этого|об этом|про это) /) || by) g = ['this']; else return null; } else if (has(/ (кроме|остальн[а-я]*) /)) return null;
    const out = (rules, x) => Object.assign({ rules }, x, k0 ? { keep: true } : null);
    if (v) return g.length === 1 && /^(where|this|all)$/.test(g[0]) && !off ? out([clean({ g: 'where', v, min })]) : null; if (by) return out(g.map((x) => ({ g: x === 'all' ? 'where' : x, by })));
    if (off) return out(g.map((x) => ({ g: x, v: 'mute' }))); const only = has(/ (только|лишь) /) && !g.includes('all') && !g.includes('this');
    if (!only && !every && !k0 && !has(/ (говори|говорить|сообщай|сообщать|озвучивай|озвучивать|объявляй|объявлять|проговаривай|докладывай|комментируй|включи|включай|верни|возвращай|можешь|вслух|слышать|предупреждай|повторяй|повторять) /)) return null; return out(g.map((x) => ({ g: x, v: 'say' })), only ? { only: true } : null);
  }
  // приказ от словаря или чужой → проверенный (talk.js, norm)
  function check(o) { if (o.unclear) return { do: 'set', key: 'notice', unclear: true }; const l = (Array.isArray(o.rules) ? o.rules : []).map((r) => (!r || !(G[r.g] || r.g === 'all' || r.g === 'this') ? null : r.by ? { g: r.g, by: r.by < 0 ? -1 : 1 } : G[r.g] ? clean(r) : /^(say|mute)$/.test(r.v) ? { g: r.g, v: r.v } : null)); if (!l.length || l.includes(null)) return null; const x = { do: 'set', key: 'notice', rules: l }; if (o.only) x.only = true; if (o.keep) x.keep = true; return x; }

  // ---------- память ----------
  const op = (r, keep, at, by) => { r = clean(r); return { op: 'rule', id: 'say-' + r.g, rule: r, text: text(r), gone: r.v === 'say' && !keep, at: at || Date.now(), by: by || 'me' }; };
  // запись из памяти → правила; слова «это» и «реже» без разговора смысла не имеют
  const plain = (t) => { const p = parse(t); if (!p || !p.rules || p.rules.some((r) => r.by || r.g === 'this')) return null; const all = p.rules.some((r) => r.g === 'all'), l = all ? IDS.map((g) => ({ g, v: p.rules[0].v })) : p.rules; return p.only ? IDS.map((g) => l.find((r) => r.g === g) || { g, v: 'mute' }) : l; };
  function ops(a, mem) {
    if (!a || (a.op !== 'add' && a.op !== 'edit')) return [a]; const old = a.op === 'edit' && ((mem && mem.items) || []).find((x) => x.id === a.id), l = plain(a.text), make = () => l.map((r) => op(r, true, a.at, a.by)); if (a.op === 'add') return l ? make() : [a];
    if (!l) return old && old.rule ? [] : [a]; return (!old || (old.rule && l.some((r) => r.g === old.rule.g)) ? [] : [{ op: 'del', id: a.id, at: a.at }]).concat(make());
  }
  const rulesOf = (mem) => { const m = {}; ((mem && mem.items) || []).forEach((x) => { const r = x.rule && clean(x.rule); if (r) m[r.g] = r; }); return m; };

  function create(o) {
    const M = o.mem || null, subs = []; let map = {}, last = null, place = '', told = 0, asked = 0; { const c = (o.store && o.store.get('notice', {})) || {}; IDS.forEach((g) => { const r = clean(c[g]); if (r) map[g] = r; }); }
    const rule = (g) => map[g] || { g, v: 'say' }, emit = () => subs.forEach((f) => f());
    function take(mem) { const n = rulesOf(mem), ch = JSON.stringify(n) !== JSON.stringify(map); map = n; if (ch) { if (o.store) o.store.set('notice', n); emit(); } return ch; }
    async function load(old) { if (!M || (old && Date.now() - asked < old)) return; asked = Date.now(); try { take((await M.get()).mem); } catch (e) { /* ноутбук не на связи — действует копия */ } }
    // что из ответа сказать вслух; место запоминается, даже если не сказано
    function pick(list, now) {
      now = now || Date.now(); const said = [], out = (list || []).filter(Boolean).map((x) => {
        if (typeof x === 'string') return x; if (!x.t) return ''; const r = rule(x.g); let ok = r.v !== 'mute';
        if (x.g === 'where') { const was = place; if (x.place) place = x.place; if (r.v === 'split') ok = !!x.named || /част/.test(x.place || ''); else if (r.v === 'change') ok = place !== was; else if (r.v === 'rare') ok = !told || now - told >= r.min * 60e3; if (ok) told = now; } if (ok && G[x.g]) said.push(x.g); return ok ? x.t : '';
      }).filter(Boolean); if (said.length) last = { g: said, at: now }; return out;
    }
    const at = (p) => { if (p) place = p; };
    const put = async (l, keep) => { l.forEach((r) => { if (r.v === 'say') delete map[r.g]; else map[r.g] = r; }); if (o.store) o.store.set('notice', map); emit(); if (!M) return; const at2 = Date.now(), all = l.map((x) => op(x, keep, at2)); if (!all.length) return; const r = await M.op(all.length > 1 ? { op: 'rules', list: all, at: at2 } : all[0]); take(r.mem); }; // одной правкой: телефону — один запрос, и связь не прервётся на половине
    // правила → что сказать и как вернуть
    async function change(l, keep) {
      l = l.map(clean).filter(Boolean); const was = l.map((r) => rule(r.g)), diff = l.filter((r, i) => !same(r, was[i])); if (!diff.length && !keep) return { say: 'Так и есть: ' + words(l) + '.' };
      await put(keep ? l : diff, keep); return { say: (diff.length ? 'Хорошо: ' : 'Запомнила: ') + words(l) + '.', back: diff.length ? () => put(was) : null };
    }
    const one = (r) => (r.g === 'where' && r.v !== 'mute' && r.v !== 'say' ? ' — ' + (r.v === 'rare' ? 'не чаще раза в ' + mins(r.min) : WHEN[r.v]) : r.g === 'where' && r.v === 'say' ? ' — каждый раз' : ''), list = (l) => l.map((r) => G[r.g][2] + one(r)).join('; ');
    const words = (l) => { const a = l.filter((r) => r.v !== 'mute'), b = l.filter((r) => r.v === 'mute'); return b.length === IDS.length ? 'технические вещи — только на экране' : a.length === IDS.length && a.every((r) => r.v === 'say') ? 'снова говорю вслух всё' : [a.length ? 'говорю вслух, ' + list(a) : '', b.length ? 'только на экране — ' + list(b) : ''].filter(Boolean).join('; '); };
    function tell() { const l = IDS.map(rule), a = l.filter((r) => r.v !== 'mute'), b = l.filter((r) => r.v === 'mute'); return !b.length && a.every((r) => r.v === 'say') ? 'Включены все: говорю вслух, ' + list(a) + '.' : [a.length ? 'Вслух говорю, ' + list(a) + '.' : 'Вслух — только ответы в беседе и на ваши вопросы.', b.length ? 'Только на экране — ' + list(b) + '.' : ''].filter(Boolean).join(' '); }
    // приказ голосом: {rules, only, keep}
    async function order(q) {
      const WHAT = 'Скажите целиком, например: «Не говори, где сменился свет».', fresh = last && Date.now() - last.at < 10 * 60e3 ? last.g[last.g.length - 1] : ''; if (q.unclear || !q.rules) return { bad: 'О чём именно? ' + WHAT }; let l = [];
      for (const r of q.rules) {
        const g = r.g === 'this' ? (r.by && (!fresh || last.g.includes('where')) ? 'where' : fresh) : r.g; if (!g) return { bad: 'О чём именно? ' + WHAT };
        if (r.by) { if (g !== 'where') return { bad: 'Реже или чаще умею говорить только о том, где сменился свет. А ' + G[g][2] + ' — вслух или только на экране.' }; const c = rule('where'), m = c.v === 'rare' ? c.min : 0; if (r.by < 0) { if (c.v === 'mute') return { say: 'Где сменился свет, я и так не говорю.' }; if (m >= LIM[1]) return { bad: 'Реже раза в час не бывает. Можно совсем: «Не говори, где сменился свет».' }; l.push({ g, v: 'rare', min: m ? Math.min(LIM[1], m * 2) : MIN }); } else l.push(m > 2 ? { g, v: 'rare', min: Math.max(2, Math.floor(m / 2)) } : { g, v: 'say' }); continue; }
        if (g === 'all') { IDS.forEach((k) => { const c = rule(k); l.push(r.v === 'say' && c.v !== 'mute' ? c : { g: k, v: r.v }); }); continue; } l.push({ g, v: r.v, min: r.min });
      }
      if (q.only) l = IDS.map((g) => l.find((r) => r.g === g) || { g, v: 'mute' }); return change(l, q.keep);
    }
    // коротко, для заголовка настроек
    const brief = () => { const b = IDS.filter((g) => rule(g).v === 'mute').length; return b === IDS.length ? 'ничего' : b ? IDS.length - b + ' из ' + IDS.length : rule('where').v !== 'say' ? 'место света — не всегда' : 'всё'; };
    if (M && M.on) M.on(() => load()); load();
    return { rule, brief, pick, at, change, order, tell, take, load, on: (f) => { subs.push(f); }, get last() { return last; } };
  }
  const Notice = { G, IDS, FREQ, LIM, MIN, mins, clean, text, parse, check, op, ops, plain, rulesOf, create };
  if (typeof module !== 'undefined' && module.exports) module.exports = Notice; else root.Notice = Notice;
})(typeof globalThis !== 'undefined' ? globalThis : this);
