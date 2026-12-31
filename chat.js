/*
 * chat.js — беседа и память на экране «Голос»: кто отвечает на фразу (простой режим или беседа), разговор, громкость трека и настройки голосом, список памяти.
 * Подсказка и разбор ответа — chat-ai.js, правила памяти — memory.js; считает и помнит компьютер (Host.voice.chat, Host.mem — voice-host.js).
 *
 * create({Host, store, speak, api — действия экрана «Музыка», tip, models, redraw()}) →
 *   {cfg, takes(текст, разбор словаря) — отвечать беседой?, turn(текст, разбор, done) → {say, light, vol, noted, back, …}, help(вид беды), kin() — «Кому позвонить: …», tune(приказ) → {say, back} | {bad},
 *    confirm(текст) — ответ на «Точно забыть всё?», settings(узел), memory(узел), drop(запись), reset(), common()}
 * На одну фразу отвечает один: простой режим — на ясный приказ («ярче», «закат»), беседа — на остальное; выключен простой — приказ выполняется сразу, а отвечает беседа.
 */
(function (root) {
  'use strict';
  const A = root.ChatAi, T = root.Talk, HOUR = 3600e3, KEEP = 0.5 * HOUR, CARE = HOUR; // разговор помнится полчаса, серьёзный тон после беды — час
  const num = (n, a, b, c) => { const k = Math.abs(n) % 100, d = k % 10; return n + ' ' + (k > 10 && k < 20 ? c : d === 1 ? a : d > 1 && d < 5 ? b : c); };
  function create(o) {
    const { Host, store, speak, api, tip } = o, V = Host.voice, M = Host.mem, phone = Host.kind === 'android', el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    const cfg = A.norm(store.get('chat', A.DEF)), talk = Object.assign({ list: [], at: 0, care: 0 }, store.get('chat.talk', {})), st = { ask: 0, mem: null, err: '', q: '', edit: '', gone: null, sure: false, add: '' }; let setBox = null, memBox = null, sig = '';
    const keep = () => { store.set('chat', cfg); o.redraw(); }, keepTalk = () => store.set('chat.talk', talk), put = (x) => { Object.assign(cfg, A.norm(Object.assign({}, cfg, x))); keep(); };
    const fresh = () => { if (Date.now() - talk.at > KEEP) talk.list = []; if (Date.now() - talk.care > CARE) talk.care = 0; }, reset = () => { talk.list = []; talk.care = 0; keepTalk(); };
    // ---------- кто отвечает ----------
    const care = () => { fresh(); return !!talk.care; };
    const takes = (text, d) => cfg.on && !(cfg.simple && d.sure && d.order.do !== 'none' && !T.chatty(text) && !care());
    function help(kind, text) { const say = A.HELP[kind] || A.HELP.other; fresh(); talk.care = talk.at = Date.now(); talk.list = talk.list.concat({ q: String(text).slice(0, 500), a: 'вид: беда\nсвет: нет\nмузыка: нет\nзапомнить: нет\nответ: ' + say }).slice(-6); keepTalk(); return say; }
    const kin = () => A.kinLine(cfg.kin);
    async function turn(text, d, done) {
      fresh(); const x = api.ctx(), serious = !!talk.care, r = await V.chat({ text, now: { time: Date.now(), music: x.music, track: x.track, vol: x.vol, look: x.look, done: done || '' }, hist: talk.list, care: serious, voice: !!speak.cfg.voice, cfg: { from: cfg.from, to: cfg.to, char: cfg.char, own: cfg.own } }); if (!r || !r.say) throw new Error('пустой ответ');
      if (r.kind === 'alarm' && !serious) return Object.assign(r, { say: help(A.alarm(text) || 'other', text), light: null, vol: null, noted: null, alarm: true }); // беду узнала модель — говорим проверенными словами, а не её
      talk.list = talk.list.concat({ q: text.slice(0, 500), a: r.raw }).slice(-6); talk.at = Date.now(); keepTalk(); if (serious || done) { r.light = r.vol = null; }
      if (r.light && d.order.do === 'look' && !d.order.theme && !d.order.name) r.light = root.TalkAi.join(d.order, r.light); // цвет назван в самой фразе
      // громкость сама — только если разрешено; просили — всегда. Пауза и другой трек — только по просьбе
      if (r.vol) { const asked = /(музык|песн|трек|звук|громк|громч|тише|тих|пауз|замолч|дальше|следующ|другую|поставь|включи|вруби)/i.test(text); if (r.vol.do === 'pause' && /(надоел|друг(ую|ой|ое)|следующ)/i.test(text)) r.vol = { do: 'next' }; if (x.music ? r.vol.do === 'play' : r.vol.do !== 'play') r.vol = null; else if (r.vol.do !== 'vol' && !asked) r.vol = null; else if (!asked && !cfg.self) r.vol = null; else if (r.vol.do === 'vol' && !asked) { r.vol = { do: 'vol', to: Math.max(10, Math.min(90, r.vol.to != null ? r.vol.to : (x.vol || 0) + r.vol.by)) }; if (Math.abs(r.vol.to - x.vol) < 4) r.vol = null; } }
      return r;
    }
    // ---------- настройки голосом: что изменила и как вернуть ----------
    async function tune(ord) {
      if (ord.do === 'mem') return memory(ord); const k = ord.key, yes = (v, a, b) => (v ? a : b);
      if (k === 'simple' || k === 'chat' || k === 'self') { const f = { simple: 'simple', chat: 'on', self: 'self' }[k], was = cfg[f], on = ord.on !== false; put({ [f]: on }); return { say: { simple: yes(on, 'Простой режим включён: на приказы отвечаю коротко.', cfg.on ? 'Простой режим выключен: теперь только беседа.' : 'Простой режим выключен.'), chat: yes(on, 'Беседа включена. Говорите со мной о чём угодно.', 'Беседа выключена.'), self: yes(on, 'Буду сама менять громкость, когда это к месту.', 'Громкость сама больше не меняю.') }[k], back: () => put({ [f]: was }) }; }
      if (k === 'brain') { const i = await V.info(), L = i.link || {}, can = L.can || '', fast = phone ? /fast/.test(can) : !!(i.llm && i.llm.fast), to = ord.to, say = (v) => (v === 'fast' ? 'Отвечаю быстрее: думает модель поменьше.' : 'Отвечаю точнее: думает большая модель. Первый ответ — чуть позже, она загружается.'); if (phone && !L.on) return { bad: 'Ноутбук не на связи: модель беседы выбирается на нём.' }; if (!(phone ? /pick/.test(can) : i.llm && i.llm.pick)) return { bad: 'Для выбора нужны оба файла на ноутбуке — «Беседа» и «Модели голоса».' }; if (fast === (to === 'fast')) return { say: fast ? 'И так отвечаю быстрее.' : 'И так отвечаю точнее.' }; await V.brain(to); o.redraw(true); return { say: say(to), back: async () => { await V.brain(fast ? 'fast' : 'best'); o.redraw(true); } }; }
      if (k === 'char') { const was = cfg.char; put({ char: ord.to }); return { say: 'Характер: ' + A.CHARS[cfg.char][0].toLowerCase() + '.', back: () => put({ char: was }) }; }
      if (k === 'len') { const was = { from: cfg.from, to: cfg.to }; let { from, to } = was; if (ord.by) { const q = ord.by > 0 ? 1.6 : 1 / 1.6; from = Math.round(from * q / 5) * 5; to = Math.round(to * q / 5) * 5; } else { if (ord.from) from = ord.from; if (ord.to) to = ord.to; if (ord.from && !ord.to && to < from + 40) to = from + 80; if (ord.to && !ord.from && from > to - 40) from = Math.max(A.LIM.from[0], to - 80); } put({ from, to }); const same = cfg.from === was.from && cfg.to === was.to; return { say: same ? 'Дальше некуда: сейчас от ' + cfg.from + ' до ' + num(cfg.to, 'знака', 'знаков', 'знаков') + '.' : 'Отвечаю ' + (cfg.to < was.to ? 'короче' : 'длиннее') + ': от ' + cfg.from + ' до ' + num(cfg.to, 'знака', 'знаков', 'знаков') + '.', back: () => put(was) }; }
      if (k === 'memory') { const m = await load(), was = m.mem.on, on = ord.on !== false; await op({ op: 'on', v: on, at: Date.now() }); return { say: on ? 'Память включена.' : 'Память выключена: нового не записываю и старым не пользуюсь.', back: () => op({ op: 'on', v: was, at: Date.now() }) }; }
      return speak.change(ord);
    }
    // ---------- память ----------
    async function load() { try { st.mem = await M.get(); st.err = ''; } catch (e) { st.err = e.message || String(e); if (!st.mem) st.mem = { mem: root.Memory.blank(), off: true }; } drawMem(); return st.mem; }
    async function op(a) { const r = await M.op(a); st.mem = r; drawMem(); return r; }
    const add = (text, by) => op({ op: 'add', id: root.Memory.id(), text, at: Date.now(), by: by || 'me' }), del = (x) => op({ op: 'del', id: x.id, at: Date.now() }), again = (x) => op({ op: 'add', id: root.Memory.id(), text: x.text, at: x.at, by: x.by });
    async function memory(ord) {
      const { mem } = await load();
      if (ord.act === 'add') { const r = await add(ord.text); if (r.same) return { say: 'Это я уже помню.' }; return { say: 'Запомнила.' + (mem.on ? '' : ' Но память сейчас выключена — в разговоре я её не использую.'), noted: r.item, back: () => del(r.item) }; }
      if (ord.act === 'show') return { say: mem.items.length ? 'Помню ' + num(mem.items.length, 'запись', 'записи', 'записей') + '. Вот они.' : 'Пока ничего не помню.', show: true };
      if (ord.act === 'clear') { if (!mem.items.length) return { say: 'Забывать нечего: память пуста.' }; st.ask = Date.now() + 25000; st.sure = true; return { say: 'Точно забыть всё? Вернуть будет нельзя. Скажите «да» или «нет».', show: true }; }
      const x = ord.text ? root.Memory.best(mem.items, ord.text) : mem.items[mem.items.length - 1]; if (!x) return { bad: 'Такого в памяти нет.' }; await del(x); return { say: 'Забыла: ' + x.text.charAt(0).toLowerCase() + x.text.slice(1) + '.', back: () => again(x) };
    }
    const wipe = async () => { st.ask = 0; st.sure = false; await op({ op: 'clear', at: Date.now() }); reset(); };
    // «да» и «нет» после вопроса; что-то другое — вопрос снят, фраза идёт обычным путём
    async function confirm(text) { if (!(Date.now() < st.ask)) return null; st.ask = 0; const w = T.words(text).join(' '); if (/^(да|точно|конечно|подтверждаю|забудь|забывай|уверена|ага)( |$)/.test(w) && !/ не /.test(' ' + w + ' ')) { await wipe(); return { say: 'Забыла всё.' }; } st.sure = false; drawMem(); return /^(нет|не|отмена|стоп|оставь|передумала)( |$)/.test(w) ? { say: 'Хорошо, ничего не забываю.' } : null; }

    // ---------- экран ----------
    const typing = (b) => { const a = document.activeElement; return a && b.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type === 'text')); };
    function settings(box, i) {
      if (box) setBox = box; if (!setBox || !setBox.isConnected || typing(setBox)) return; const U = speak.ui, b = setBox, m = i || {}, L = m.link || {}, sg = JSON.stringify([cfg, !!m.llm, m.llm && [m.llm.pick, m.llm.fast], L.on, L.can, o.models && [o.models.list(), o.models.busy()], talk.list.length > 0]); if (sg === sig && b.firstChild) return; sig = sg; b.textContent = ''; b.appendChild(el('b', '', 'Беседа'));
      const ready = m.llm || (m.link && /chat/.test(m.link.can || '')); U.tick(b, 'chOn', cfg.on, 'Беседа (сложный режим)', (v) => { put({ on: v }); if (v && V.warmChat) V.warmChat(); }); U.note(b, 'Отвечает на любую фразу разговором и сама подбирает свет.' + (ready ? '' : phone ? ' Считает ноутбук: откройте на нём «Свет» с файлами «Модели голоса» или «Беседа».' : ' Нужен файл «Беседа» — он умнее — или «Модели голоса».'), ready ? 'dim' : 'bad').id = 'chNeed';
      U.tick(b, 'chSimple', cfg.simple, 'Простой режим', (v) => put({ simple: v })); U.note(b, cfg.on && cfg.simple ? 'Включены оба: на ясный приказ — «ярче», «закат» — коротко отвечает простой, на остальное — беседа. На одну фразу отвечает один.' : cfg.on ? 'Только беседа: приказы выполняются так же быстро, но отвечает на них она.' : cfg.simple ? 'Коротко говорит, что сделано.' : 'Выключены оба: приказы выполняются молча.').id = 'chWho';
      if (cfg.on) {
        { const pick = phone ? /pick/.test(L.can || '') : !!(m.llm && m.llm.pick), fast = phone ? /fast/.test(L.can || '') : !!(m.llm && m.llm.fast); U.note(b, 'Кто отвечает', ''); U.chips(b, 'chModel', [['best', 'Точнее', !pick], ['fast', 'Быстрее', !pick]], pick ? (fast ? 'fast' : 'best') : '', (k) => { V.brain(k).then(() => o.redraw(true), (e) => { tip(e.message || String(e), true); o.redraw(true); }); }); U.note(b, !pick ? (phone && !L.on ? 'Выбор откроется, когда ноутбук будет на связи.' : 'Для выбора на ноутбуке нужны оба файла: «Беседа» и «Модели голоса».') : fast ? 'Qwen3.5-4B: отвечает быстрее, занимает вдвое меньше видеопамяти, но чаще ошибается.' : 'Gemma 4 12B: понимает лучше, но думает дольше.').id = 'chModelNote'; }
        const f = U.fold('chChar', 'Характер: ' + A.CHARS[cfg.char][0].toLowerCase(), b); U.chips(f, 'chChars', Object.entries(A.CHARS).map(([k, v]) => [k, v[0]]), cfg.char, (k) => put({ char: k })); U.note(f, A.CHARS[cfg.char][1].replace(/^./, (c) => c.toUpperCase()) + '.').id = 'chCharNote'; if (cfg.char === 'own') { const t = el('textarea'); t.id = 'chOwn'; t.rows = 3; t.maxLength = 300; t.value = cfg.own; t.placeholder = 'Например: старый библиотекарь, говорит на «вы», любит сравнения с книгами'; t.setAttribute('aria-label', 'Каким быть помощнику'); t.onchange = () => { t.blur(); put({ own: t.value }); }; f.appendChild(t); } if (cfg.char !== 'mem') U.note(f, 'Записи памяти о том, как с вами говорить, действуют при любом характере.');
        const g = U.fold('chLen', 'Длина ответа: ' + cfg.from + '–' + cfg.to + ' знаков', b), pc = (v) => num(v, 'знак', 'знака', 'знаков'); U.slide(g, 'chFrom', 'От', [A.LIM.from[0], A.LIM.from[1], 10], cfg.from, A.DEF.from, pc, 'Короче не ответит.', (v) => put({ from: v, to: Math.max(cfg.to, v + 40) })); U.slide(g, 'chTo', 'До', [A.LIM.to[0], A.LIM.to[1], 10], cfg.to, A.DEF.to, pc, 'Сто знаков — около семи секунд речи. Фраза не обрывается: последнее предложение может быть чуть длиннее.', (v) => put({ to: v, from: Math.min(cfg.from, v - 40) }));
        U.tick(b, 'chSelf', cfg.self, 'Сама меняет громкость трека, если это к месту', (v) => put({ self: v })); if (talk.list.length) U.btn(b, 'chReset', 'Начать разговор заново', () => { reset(); tip('Разговор начат заново. Память осталась'); settings(null, i); });
      }
      { const f = U.fold('chKin', 'Кому позвонить в беде' + (cfg.kin.name || cfg.kin.tel ? ': ' + (cfg.kin.name || cfg.kin.tel) : ''), b), inp = (id, k, ph, max, type) => { const t = el('input'); t.type = 'text'; if (type) t.inputMode = type; t.id = id; t.maxLength = max; t.value = cfg.kin[k]; t.placeholder = ph; t.setAttribute('aria-label', ph); t.onchange = () => { t.blur(); put({ kin: Object.assign({}, cfg.kin, { [k]: t.value }) }); if (speak.names) speak.names(); }; f.appendChild(t); }; U.note(f, 'Близкий человек. Если случится настоящая беда, помощник назовёт и покажет его вместе со 112. Хранится только на этом устройстве, модели не передаётся.'); inp('chKinName', 'name', 'Имя', 40); inp('chKinTel', 'tel', 'Телефон', 24, 'tel'); }
      if (!phone && o.models) { const w = el('div'); b.appendChild(w); o.models.row(w, 'beseda', { tip, changed: () => o.redraw(true) }); }
    }
    const day = (t) => { const d = new Date(t); return d.getDate() + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear(); };
    function drawMem() {
      const b = memBox; if (!b || !b.isConnected || b.style.display === 'none') return; const U = speak.ui, s = st.mem; if (typing(b) && b.querySelector('#meList')) { list(); return; } b.textContent = ''; const h = el('div', 'row'); h.append(el('b', 'grow', 'Память')); b.appendChild(h);
      if (!s) { U.note(b, st.err || 'Открываю…'); return; } const m = s.mem; U.tick(b, 'meOn', m.on, 'Помнить между разговорами', (v) => { op({ op: 'on', v, at: Date.now() }).catch(oops); }); U.note(b, m.on ? 'Важное записывает сама и показывает «Запомнила» — убрать можно одним нажатием. Записи хранятся на ' + (phone ? 'ноутбуке' : 'этом компьютере') + ' и никуда не отправляются.' : 'Выключена: нового не записывает и старым не пользуется. Записи остались.');
      if (s.off) U.note(b, 'Ноутбук не на связи — это последняя копия.' + (s.wait ? ' Правок ждёт ноутбук: ' + s.wait + '.' : ' Правки сохранятся и уйдут, когда он появится.'), 'bad').id = 'meOff'; if (st.err) U.note(b, st.err, 'bad');
      const f = el('form', 'row'), t = el('input', 'grow'), ok = el('button', 'on', 'Добавить'); t.type = 'text'; t.id = 'meAdd'; t.maxLength = root.Memory.LEN; t.placeholder = 'Добавить: люблю чай с мятой'; t.setAttribute('aria-label', 'Новая запись'); f.append(t, ok); f.onsubmit = (e) => { e.preventDefault(); const v = t.value.trim(); if (!v) return; t.value = ''; t.blur(); add(v).then((r) => { if (r.same) tip('Такая запись уже есть'); }, oops); }; b.appendChild(f);
      if (m.items.length > 3 || st.q) { const q = el('input'); q.type = 'text'; q.id = 'meFind'; q.value = st.q; q.placeholder = 'Найти'; q.setAttribute('aria-label', 'Найти в памяти'); q.oninput = () => { st.q = q.value; list(); }; b.appendChild(q); }
      const l = el('div'); l.id = 'meList'; b.appendChild(l); list();
      if (st.sure) { const w = el('div', 'bad', 'Забыть все записи — ' + m.items.length + '? Вернуть будет нельзя.'), r = el('div', 'row'); w.id = 'meSure'; U.btn(r, 'meYes', 'Да, забыть всё', () => wipe().then(() => tip('Память пуста'), oops), 'grow'); U.btn(r, 'meNo', 'Нет', () => { st.sure = false; st.ask = 0; drawMem(); }, 'on grow'); b.append(w, r); } else if (m.items.length) U.btn(b, 'meClear', 'Забыть всё…', () => { st.sure = true; drawMem(); });
    }
    const oops = (e) => { st.err = e.message || String(e); drawMem(); };
    function list() {
      const l = memBox && memBox.querySelector('#meList'), m = st.mem && st.mem.mem; if (!l || !m) return; const L = root.Memory.find(m.items, st.q), U = speak.ui; l.textContent = '';
      if (st.gone) { const r = el('div', 'row meGone'); r.append(el('span', 'grow dim', 'Удалено: ' + st.gone.text)); U.btn(r, 'meBack', 'Вернуть', () => { const x = st.gone; st.gone = null; again(x).catch(oops); }); l.appendChild(r); }
      if (!L.length) l.appendChild(el('div', 'dim', st.q ? 'Ничего не нашлось.' : 'Пока пусто. Скажите «запомни, что…» или просто поговорите.'));
      L.slice(0, 300).forEach((x) => {
        const w = el('div', 'meItem'); w.dataset.id = x.id;
        if (st.edit === x.id) { const f = el('form', 'row'), t = el('input', 'grow'), ok = el('button', 'on', 'Готово'); t.type = 'text'; t.maxLength = root.Memory.LEN; t.value = x.text; t.setAttribute('aria-label', 'Исправить запись'); f.append(t, ok); f.onsubmit = (e) => { e.preventDefault(); const v = t.value.trim(); st.edit = ''; t.blur(); if (v && v !== x.text) op({ op: 'edit', id: x.id, text: v, at: Date.now() }).catch(oops); else drawMem(); }; w.appendChild(f); l.appendChild(w); setTimeout(() => t.focus(), 0); return; }
        w.append(el('div', '', x.text)); const r = el('div', 'row'); r.append(el('span', 'grow dim', (x.by === 'ai' ? 'записала сама' : 'ваша запись') + (x.at ? ', ' + day(x.at) : ''))); U.btn(r, '', 'Исправить', () => { st.edit = x.id; list(); }, 'spDef'); U.btn(r, '', 'Удалить', () => { st.gone = x; del(x).catch(oops); }, 'spDef'); w.appendChild(r); l.appendChild(w);
      }); if (L.length > 300) l.appendChild(el('div', 'dim', 'Показаны 300 из ' + L.length + ' — ищите словами.'));
    }
    if (M && M.on) M.on(() => { if (memBox && memBox.isConnected && memBox.style.display !== 'none') load(); });
    return { cfg, state: st, talk, takes, turn, help, kin, care, tune, confirm, settings, reset, put, load, op, drop: (x) => del(x), memory(b) { memBox = b; st.edit = ''; st.gone = null; drawMem(); return load(); } };
  }
  root.Chat = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
