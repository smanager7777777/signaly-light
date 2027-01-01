/*
 * voice.js — голосовое управление светом (экран «Музыка»): кнопка микрофона, что услышано и что сделано, «Отменить», «Другой вариант», «Сохранить» своим режимом.
 * Фраза → словарь правил (talk.js); понял не всё — умная модель (talk-ai.js): своя, а у телефона сначала ноутбук; никого нет — снова словарь. Не поняла — свет не меняется.
 *
 * Отвечает на фразу кто-то один: простой режим (коротко, что сделано) или беседа (chat.js); настоящая беда узнаётся раньше всего — ChatAi.alarm.
 *
 * create({Host, api, store, models, tip, speak — ответы вслух (speak.js)}) → {say(текст), press(), open(v), …}
 * Где меняется свет — всегда ясно (Свет-21): место названо — там, не названо — вся лента; где именно — говорит вслух (что из этого звучит, решает notice.js). «Только слева» следом переносит то же самое (st.light — последний приказ о свете).
 *   api: {ctx(), run(приказ) → {say | bad, back, where, touched, skip}, snap(), back(снимок, с частями), save(имя), duck(v)} — делает экран «Музыка»
 *   Host.voice (host.js): {info(), begin(постоянно), end(), stop(), on(fn), brains(), warm()} — слушает и распознаёт программа или приложение; нет его (браузер) — фразу можно написать
 */
(function (root) {
  'use strict';
  const WAKE = 'Искра', TALK = ['Сегодня был тяжёлый день', 'Как дела?', 'Запомни, что я люблю…', 'Музыку тише', 'Отвечай короче', 'Какая завтра погода?', 'Что ты обо мне помнишь?'], HELP = ['Сделай как в лесу на рассвете', 'Закат на море', 'Левую половину сделай огнём', 'Каждые 5 секунд пробегает синяя волна', 'Ярче', 'Синий с фиолетовым, медленно', 'Хочу почитать', 'Другой вариант'];
  const low = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ0-9 ]+/g, ' ').replace(/ +/g, ' ').trim();
  const near = (a, b) => { if (a === b) return true; if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false; const d = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { let p = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = t; } } return d[b.length] <= 1; };
  // обращение в начале фразы: → остаток фразы ('' — сказано только имя), нет обращения — null
  function afterWake(text, wake) { const w = low(text).split(' '), k = low(wake).split(' '); for (let s = 0; s < 2; s++) if (k.every((x, i) => w[s + i] && near(w[s + i], x)) && (s === 0 || /^(эй|о|ну|а|слушай|окей|привет)$/.test(w[0]))) { const words = String(text).trim().split(/\s+/); return words.slice(s + k.length).join(' ').replace(/^[,.!:;–—-]+\s*/, ''); } return null; }

  function create(o) {
    const sp0 = o.speak || null, still = () => !!st.as && st.as.answer === 'none', hush = (k) => (...a) => (still() ? Promise.resolve(null) : sp0[k](...a)); // ассистент «делает молча» — ни голоса, ни сигналов; ответ — на экране
    const { Host, api, tip } = o, sp = sp0 && Object.assign(Object.create(sp0), { ok: hush('ok'), no: hush('no'), say: hush('say'), tell: hush('tell') }), V = Host.voice || null, doc = document, el = (t, c, x) => { const n = doc.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    const cfg = Object.assign({ always: false, bg: false, wake: WAKE }, o.store.get('voice', {})), keep = () => o.store.set('voice', cfg);
    // ассистенты (assist.js): кого назвали в начале фразы, тот и отвечает
    const As = root.Assist; let crew = As ? As.norm(o.store.get('assist', [])) : []; const setCrew = (l) => { crew = As.norm(l); o.store.set('assist', crew); draw(); }, setWake = (t) => { t = String(t || '').trim().slice(0, 20) || WAKE; if (t === cfg.wake) return; cfg.wake = t; keep(); back2(); draw(); };
    const hearing = (t) => { if (As) return As.hear(t, cfg.wake, crew, afterWake); const rest = afterWake(t, cfg.wake); return rest == null ? null : { as: null, rest }; };
    const st = { as: null, mode: 'idle', heard: '', did: '', who: '', bad: false, last: null, info: null, armed: 0, level: 0, undo: [], tried: [], text: '', spot: null, light: null, cfg: false, ms: 0, hold: null, ear: '', view: '', more: '', noted: null }; let ui = null, seq = 0, armT = 0;
    const chat = root.Chat && sp && V && V.chat && Host.mem ? root.Chat.create({ crew: () => crew, Host, store: o.store, speak: sp, api, tip, models: o.models, redraw: (again) => { if (again) info(); else draw(); } }) : null;
    const web = Host.web && sp && root.WebUi ? root.WebUi.create({ Host, tip, redraw: () => { if (st.open && st.cfg) draw(); } }) : null; // интернет по просьбе (С-193)
    // ---------- кто думает ----------
    async function think(text, ctx, prev, none, notPc) { // none — словарь не понял ничего: только тогда спрашиваем малую модель телефона (weak), она проще словаря там, где он тему узнал
      let l = []; try { l = V && V.brains ? await V.brains() : []; } catch (e) { l = []; }
      for (const b of l) { if ((b.weak && !none) || (notPc && b.id === 'pc')) continue; try { st.mode = 'think'; draw(); const r = await b.ask({ text, ctx, prev: prev || [] }), ord = r && r.order && root.Talk.norm(r.order); if (ord) { if (r.order.pic) ord.pic = String(r.order.pic).slice(0, 60); return { order: ord, who: b.name + (r.card ? ' (видеокарта)' : ''), ms: r.ms }; } } catch (e) { st.err = b.name + ': ' + (e.message || e); } }
      return null;
    }
    // ---------- где меняется свет ----------
    const FRESH = 5 * 60e3, recent = (ms) => st.light && Date.now() - st.light.at < ms && st.light, here = () => Object.assign(api.ctx(), { last: !!recent(120e3), web: st.web && Date.now() - st.web.at < 180e3 ? st.web.q : null }), MANY = 'Мест несколько, а свет для каждого я не разобрала. Скажите по одному: «слева — огонь», потом — «справа — звёзды».';
    const toPart = (ord, spot) => { const k = root.PartTalk.from(ord, root.Talk); return k ? { do: 'part', act: 'set', items: spot.map((p) => ({ place: p, look: Object.assign({}, k) })) } : null; };
    // приказ о свете выполнен: запомнить, чтобы «только слева» перенесло именно его
    function mark(q, src, spot, text) { const was = st.light; st.light = { q, at: Date.now(), entry: st.undo[st.undo.length - 1], was: was && st.undo.includes(was.entry) ? was : null }; if (src) { if (text !== st.text) st.tried = []; st.text = text; st.last = src; st.spot = spot; st.tried.push(src); st.light.entry.look = true; } }
    function lit(q, r, text) {
      if (!r || r.bad || !r.back || !st.undo.length) return; if (q.do === 'wave') { if (/^(add|change|move)$/.test(q.act)) mark(q); return; } if (q.do !== 'part' || q.act !== 'set') return;
      const l = q.items.filter((x) => !x.look.keep), src = l.length && l.every((x) => x.look === l[0].look || JSON.stringify(x.look) === JSON.stringify(l[0].look)) && l[0].look.src; if (l.length) mark(q, src, l.map((x) => x.place), text);
    }
    // свет всей ленты → то же самое для её части: режим, цвета и яркость такие, какие сейчас горят; только «ярче» или «темнее» — только это
    function carry(q, now) { if (!['colors', 'scene', 'mode', 'set', 'add', 'drop', 'shift', 'name', 'melody'].some((k) => q[k] != null) && q.music == null) { const r = {}; ['bri', 'briBy', 'speed', 'speedBy'].forEach((k) => { if (q[k] != null) r[k] = q[k]; }); return r; } const r = { kind: now.music ? 'music' : 'amb', colors: now.colors, bri: now.bri, src: q }; if (q.mode) r.mode = q.mode; else r.set = now.id || now.scene; if (!now.music) r.speed = now.speed; return r; }
    async function move(ord, my) {
      const L = recent(FRESH); if (!L) return note({ miss: true, bad: 'Что там сделать? Скажите целиком, например: «слева — огонь».' });
      if (L.q.do === 'wave') { const q = { do: 'wave', act: 'move', all: ord.all, copy: ord.copy, place: ord.all ? null : ord.places.length > 1 ? { list: ord.places } : ord.places[0] }, r = await api.run(q); if (my !== seq) return r.back && push(r.back); note(Object.assign({}, r, r.where ? { place: r.where } : null), 'parts'); return lit(q, r); }
      const s = api.snap(), whole = L.q.do === 'look', looks = whole ? [] : L.q.items.filter((x) => !x.look.keep).map((x) => x.look), one = whole ? carry(L.q, api.ctx().look) : looks.length && looks.every((x) => JSON.stringify(x) === JSON.stringify(looks[0])) ? looks[0] : null; if (!one) return note({ miss: true, bad: MANY });
      let next; if (!ord.all) next = { do: 'part', act: 'set', items: ord.places.map((p) => ({ place: p, look: Object.assign({}, one) })) }; else { const src = whole ? L.q : one.src || (one.off ? { do: 'off' } : (() => { const x = { do: 'look' }; ['bri', 'briBy', 'speed', 'speedBy'].forEach((k) => { if (one[k] != null) x[k] = one[k]; }); return Object.keys(x).length > 1 ? x : null; })()); if (!src) return note({ miss: true, bad: 'Не поняла, каким сделать всю ленту. Скажите целиком: «всю ленту сделай синей».' }); next = Object.assign({}, src, { all: true }); }
      const i = st.undo.indexOf(L.entry), gone = i >= 0 && (whole || !ord.copy), again = () => { if (gone) { st.undo.push(L.entry); st.light = Object.assign(L, { at: Date.now() }); draw(); } }; if (gone) { st.undo.splice(i, 1); await L.entry.fn(); } /* с прежнего места — убрать; «то же самое справа» — оставить и там */ if (my !== seq) return null;
      if (next.do !== 'part') return act(next, st.text || st.heard, 'словарь правил', 0, { s, again }); const r = await api.run(next), back = () => { api.back(s, true); again(); }; if (r.bad) { back(); return note({ bad: r.bad }); }
      note(Object.assign({}, r, { say: (ord.copy && !whole ? 'То же самое — ' : 'Перенесла: ') + r.where + '.', place: r.where, back })); lit(next, r, st.text); return next;
    }
    const say2 = (ord) => { const t = root.Talk.tell(ord); return ord.pic ? ord.pic.charAt(0).toUpperCase() + ord.pic.slice(1) + ': ' + t.charAt(0).toLowerCase() + t.slice(1) : t; };
    // ---------- что из ответа сказать вслух: группа уведомления (notice.js); ответ на прямой вопрос — просто строка, он звучит всегда ----------
    const GROUP = { vol: 'music', next: 'music', prev: 'music', play: 'music', pause: 'music', list: 'music', track: 'music', part: 'parts', wave: 'parts', set: 'set', mem: 'set', ear: 'set' }, tech = (g, t, x) => Object.assign({ g, t }, x), lights = (t, place, named) => tech('where', t, { place, named });
    // ---------- фраза ----------
    const OWN = ['mode', 'part', 'wave'];
    async function say(text, opt) {
      opt = opt || {}; text = String(text || '').trim(); if (!text) return null; const my = ++seq, t0 = Date.now(), ctx = here(), d = root.Talk.parse(text, ctx); let ord = d.order, who = 'словарь правил'; st.heard = text; st.did = ''; st.who = ''; st.bad = false; st.err = ''; st.more = ''; st.noted = null; st.src = null; let lost = false; if (st.net) { st.net = 0; Host.web.stop(); } /* новая фраза — прежний вопрос в интернет больше не нужен */
      const as = (st.as = opt.as || null); if (chat) chat.as(as); if (as && !as.light) return only(text, d, my, t0); if (as && ord.do === 'web' && !as.web) { note({ bad: as.name + ' в интернет не ходит — спросите другого или разрешите в «Ассистентах».' }, 'hint'); return ord; }
      if (ord.do === 'ear') { if (V && cfg.always) { await setAlways(false); st.heard = text; note({ say: 'Больше не слушаю. Включить снова можно только рукой — в настройках голоса.' }, 'set'); } else note({ say: 'Я и так слушаю только по кнопке.' }, 'set'); return ord; }
      if (ord.do === 'ask') { note(ord.what === 'where' ? { say: api.where(), ask: true } : sp ? { say: sp.notice.tell(), ask: true } : { bad: 'Вслух отвечает только программа или приложение.' }); return ord; } if (sp) sp.notice.load(60e3);
      if (chat) {
        const sure = await chat.confirm(text).catch((e) => ({ bad: e.message || String(e) })); if (my !== seq) return null; if (sure) { note(sure, 'set'); return { do: 'mem' }; }
        const al = root.ChatAi.alarm(text); if (al && !chat.care()) { serious(chat.help(al, text)); return { do: 'none' }; }
        if (ord.do === 'web') return inet(ord, my, t0);
        if (OWN.includes(ord.do)) { await mode(ord, my, text); return ord; }
        if (ord.do === 'set' || ord.do === 'mem') { st.mode = 'think'; draw(); let r; try { r = await chat.tune(ord); } catch (e) { r = { bad: e.message || String(e) }; } if (my !== seq) return null; note(r, 'set'); return ord; }
        if (chat.takes(text, d) && !(d.sure && /^(undo|save)$/.test(ord.do))) { const r = await converse(text, d, my, t0); if (r !== false) return r; if (my !== seq) return null; lost = true; }
      } else if (ord.do === 'web') return inet(ord, my, t0); else if (OWN.includes(ord.do)) { await mode(ord, my, text); return ord; } else if (ord.do === 'set' || ord.do === 'mem') { note({ bad: 'Эта настройка меняется в программе и приложении.' }); return ord; }
      if (ord.do === 'other') return other(text); if (ord.do === 'undo') { back(); return ord; } if (ord.do === 'save') { if (ord.name) saveAs(ord.name); else { st.mode = 'idle'; st.did = 'Как назвать? Напишите имя ниже или скажите: «Сохрани как …»'; askName(); } return ord; }
      if (!d.sure) { const m = await think(text, ctx, null, ord.do === 'none', lost); if (my !== seq) return null; if (m) { if (m.order.do === 'other') return other(text); if (m.order.do === 'undo') { back(); return m.order; } const j = root.TalkAi.join(ord, m.order); if (j) { if (j !== ord) who = m.who; ord = j; } } }
      if (d.all && ord.do === 'look') ord.all = true; if (d.place === 'many' && ord.do === 'look') { note({ miss: true, bad: MANY }); return ord; }
      await act(ord, text, who, Date.now() - t0, { spot: d.place }); return ord;
    }
    // ассистент, которому свет не доверен: что бы ни сказали — только разговор
    async function only(text, d, my, t0) {
      if (!chat) { note({ bad: 'Беседа есть только в программе и приложении.' }); return { do: 'none' }; } const al = root.ChatAi.alarm(text); if (al && !chat.care()) { serious(chat.help(al, text)); return { do: 'none' }; }
      if (d.order.do === 'web' && st.as.web) return inet(d.order, my, t0); if (d.order.do === 'mem' && st.as.kind !== 'game') { st.mode = 'think'; draw(); let r; try { r = await chat.tune(d.order); } catch (e) { r = { bad: e.message || String(e) }; } if (my === seq) note(r, 'set'); return d.order; }
      const r = await converse(text, { order: { do: 'none' }, sure: false }, my, t0); if (r === false && my === seq) note({ bad: st.as.name + ' сейчас не отвечает. ' + (st.err || '') }); return r || { do: 'none' };
    }
    // интернет по просьбе: погода, поиск, город. Ответ — только слова и ссылка: ни свет, ни настройки, ни память он поменять не может, в разговор беседы не попадает
    async function inet(ord, my, t0) {
      if (!web) { note({ bad: 'В интернет ходит только программа на ноутбуке — и телефон через неё.' }, 'hint'); return ord; } st.mode = 'think'; st.net = my; draw(); let r;
      if (ord.kind === 'weather' || ord.kind === 'find') r = await web.ask(ord, chat ? (({ on, from, to, char, own }) => ({ on, from, to, char, own }))(chat.now()) : null); else try { r = await web.order(ord); } catch (e) { r = { bad: e.message || String(e) }; }
      if (my !== seq) return ord; st.net = 0; if (ord.kind === 'city' || ord.kind === 'switch' || ord.kind === 'status') { note(Object.assign({ ask: true }, r)); return ord; }
      st.mode = 'idle'; st.bad = !r.say; st.did = r.say || r.bad || 'Ответа нет.'; st.ms = Date.now() - t0; if (r.say && ord.kind === 'weather') st.web = { q: ord, at: Date.now() }; if (r.src) st.src = Object.assign({ did: st.did }, r.src); if (sp) { if (r.say) sp.ok(); else sp.no(); sp.tell(root.ChatAi.parts(st.did), { mood: r.say ? 'calm' : 'miss', after: st.ms }); } draw(); return ord;
    }
    // режимы и части ленты — одинаково с беседой и без неё
    async function mode(ord, my, text) { if (ord.do === 'part' && ord.act === 'move') return move(ord, my); let r; try { r = await api.run(ord); } catch (e) { r = { bad: e.message || String(e) }; } if (my === seq) { if (sp && r.where) sp.notice.at(r.where); note(ord.act === 'sets' ? Object.assign({ ask: true }, r) : r, GROUP[ord.do] || 'done'); lit(ord, r, text); } else if (r && r.back) push(r.back); }
    // ответ на настройку, память и вопрос «точно?»: что сделано, как вернуть
    function note(r, g) { /* g — группа уведомления; r.ask — прямой вопрос или ответ на него */ st.mode = 'idle'; st.who = ''; st.bad = !!r.bad; st.did = r.bad || r.say; st.noted = r.noted || null; if (r.back) push(r.back); if (r.show && chat) { st.view = 'mem'; open(true); chat.memory(ui.mem); } if (sp) { if (r.bad) sp.no(); else sp.ok(); const m = { mood: r.bad ? 'miss' : 'done' }; if (r.ask) sp.say(st.did, m); else sp.tell([r.place ? lights(st.did, r.place, true) : tech(r.bad ? (r.miss ? 'miss' : 'hint') : g || 'done', st.did)], m); } draw(); }
    const push = (fn) => { st.undo.push({ fn }); if (st.undo.length > 20) st.undo.shift(); };
    // настоящая беда: без роли, без сигналов, свет и музыку не трогать; говорит, даже если голос выключен в простом режиме
    function serious(t) { st.as = null; /* беда важнее «делает молча» */ st.mode = 'idle'; st.who = ''; st.bad = false; const k = chat && chat.kin(); st.did = t + (k ? ' ' + k.show : ''); if (sp) sp.tell(root.ChatAi.parts(t).concat(k ? root.ChatAi.parts(k.say) : []), { lamp: false }); draw(); }
    // беседа: → приказ света или {do: 'talk'}; не вышло — false, тогда отвечает словарь и малая модель
    async function converse(text, d, my, t0) {
      const undo = [], s = api.snap(), v0 = api.vol(), did = []; let done = '', look = null, where = '', via = null;
      const run = async (x, own) => { let q = x; if (x.do === 'look') { if (d.all) x.all = true; else if (d.place === 'many') return false; else if (d.place) q = toPart(x, d.place) || x; if (own && !d.place && !d.all && !root.Talk.asks(text)) q = Object.assign({}, x, { own: true }); } const r = await api.run(q); if (r && (r.bad || r.skip)) return false; if (x.do === 'look') { where = (r && r.where) || ''; via = q === x || q.own ? null : q; } if (x.do === 'vol' && api.vol() !== v0) { undo.push(() => api.vol(v0)); did.push('музыка ' + (api.vol() > v0 ? 'громче' : 'тише') + ': ' + v0 + ' → ' + api.vol() + ' %'); } else if (x.do === 'look') { undo.push(via && r.back ? r.back : () => api.back(s, r && r.touched)); look = x; did.push('свет: ' + say2(x).replace(/^./, (c) => c.toLowerCase()) + (where ? ' — ' + where : '')); } else if (x.do !== 'vol') did.push(root.Talk.tell(x).toLowerCase()); return true; };
      if (d.sure && d.order.do !== 'none' && !root.Talk.chatty(text)) { if (await run(d.order)) done = root.Talk.tell(d.order); } // приказ ясен — выполнить сразу, беседа только отвечает
      st.mode = 'think'; draw(); let r = null; try { r = await chat.turn(text, d, done); } catch (e) { st.err = 'Беседа: ' + (e.message || e) + '.'; }
      if (my !== seq) return done ? d.order : null; if (!r) { if (!done) return false; act0(done); }
      else {
        if (r.alarm) { serious(r.say); return { do: 'talk' }; } if (r.light) await run(r.light, true); if (r.vol) await run(r.vol); if (my !== seq) return null;
        st.mode = 'idle'; st.bad = false; st.did = r.say; st.who = 'беседа' + (r.model ? ' (' + (r.mode ? r.mode + ', ' : '') + r.model.replace(/-(UD-)?I?Q\d.*$|\.gguf$/i, '') + (r.card ? ', видеокарта' : ', процессор') + ')' : ''); st.ms = Date.now() - t0; st.noted = r.noted || null; if (r.noted && r.noted.rule && sp) await sp.notice.load(); st.notedOf = st.as && st.as.mem === 'own' ? st.as.id : ''; if (r.noted) { const w = st.notedOf; undo.push(() => chat.drop(r.noted, w)); } if (r.memErr) st.err = r.memErr;
        if (sp) sp.tell(root.ChatAi.parts(r.say).concat(look && where ? lights(root.Talk.whereSay(where)[1], where, !!(d.place || d.all)) : r.light && d.place === 'many' ? root.ChatAi.parts(MANY).map((t) => tech('miss', t)) : []), { after: st.ms, mood: root.VoiceLight ? root.VoiceLight.mood({ say: r.say, heard: text, light: r.light }) : 'calm', lamp: done && d.order.do === 'off' ? false : undefined }).then((a) => (a && a.done ? a.done : null)).then(() => { if (/\?[»"]?$/.test(r.say) && my === seq && cfg.always) { st.armed = Date.now() + 10000; st.armedAs = st.as; clearTimeout(armT); armT = setTimeout(draw, 10100); draw(); } }); // спросила сама — ответ ждёт без обращения
      }
      if (r && r.light && d.place === 'many') did.push(MANY); st.more = did.join(' · '); if (look) { if (text !== st.text) st.tried = []; st.text = text; st.last = look; st.tried.push(look); } if (undo.length) push(async () => { for (const f of undo.reverse()) await f(); }); if (st.undo.length) st.undo[st.undo.length - 1].look = !!look; if (look) { st.spot = via ? d.place : null; st.light = { q: via || look, at: Date.now(), entry: st.undo[st.undo.length - 1] }; } draw(); return look || { do: 'talk' };
    }
    const act0 = (t) => { st.mode = 'idle'; st.bad = false; st.did = t; tell(true, ''); };
    // звук — сразу, как поняла; голос — следом: что сделано или почему нет
    const tell = (good, t, lamp, g) => { if (!sp) return; if (good) sp.ok(); else sp.no(); if (t && (!chat || chat.now().simple)) sp.tell([].concat(t).map((x) => (typeof x === 'string' ? tech(g || (good ? 'done' : 'hint'), x) : x)), { mood: good ? 'done' : 'miss', lamp }); };
    async function act(ord, text, who, ms, x) { // x: spot — места из фразы; s — снимок до переноса, again() — вернуть и прежнюю отмену
      st.mode = 'idle'; st.who = who; st.ms = ms; if (!ord || ord.do === 'none') { tell(false, root.Talk.speak({ do: 'none' }), undefined, 'miss'); st.bad = true; st.did = 'Не поняла — свет не меняю.' + (V && st.info && !st.info.llm ? ' Попробуйте проще: цвет, «ярче», «закат», «следующий трек».' : ''); draw(); return; }
      const s = (x && x.s) || api.snap(), v0 = api.vol ? api.vol() : 0, via = x && x.spot && ord.do === 'look' ? toPart(ord, x.spot) : null; let r = null; try { r = await api.run(via || ord); } catch (e) { r = { bad: e.message }; }
      if (r && r.bad) { st.bad = true; st.did = r.bad; tell(false, r.bad); } else { const w = !via && r && r.where; tell(true, [(r && r.say) || root.Talk.speak(ord)].concat(w ? lights(root.Talk.whereSay(w)[sp && sp.notice.rule('done').v === 'mute' ? 1 : 0], w, !!(ord.all || (x && x.s))) : []), ord.do === 'off' ? false : undefined, via ? 'parts' : GROUP[ord.do]); if (via && r && r.where && sp) sp.notice.at(r.where); st.did = ((r && (r.show || r.say)) || say2(ord)) + (w ? ' — ' + w : ''); if (ord.do === 'vol' && api.vol() !== v0) push(() => api.vol(v0)); const undo = (all) => () => { api.back(s, all); if (x && x.again) x.again(); }; if (x && x.s && ord.do !== 'look') push(undo(true)); if (ord.do === 'look' && !(r && r.say && !via)) { push(via ? r.back : undo((r && r.touched) || !!(x && x.s))); mark(via || ord, ord, via ? x.spot : null, text); } else if (ord.do === 'look') { push(() => api.back(s)); st.light = null; if (text !== st.text) st.tried = []; st.text = text; st.last = ord; st.spot = null; st.tried.push(ord); st.undo[st.undo.length - 1].look = true; } }
      draw();
    }
    async function other(text) {
      if (!st.last) { st.mode = 'idle'; st.bad = true; st.did = 'Сначала скажите, какой свет сделать, — потом предложу другой вариант.'; draw(); return null; }
      const my = ++seq, t0 = Date.now(), ctx = here(), l = st.last, spot = st.spot; let ord = null, who = 'словарь правил'; ctx.look = Object.assign({}, ctx.look); if (text) st.heard = text;
      const plain = !l.theme && !l.pic && !l.colors; // «ярче» и подобное — вариантов у модели не спрашиваем
      if (!plain) { const m = await think(st.text, ctx, st.tried.slice(-3), !l.theme); if (my !== seq) return null; if (m && m.order.do === 'look' && st.tried.every((p) => root.Talk.differs(p, m.order) >= 0.3)) { ord = root.TalkAi.join(root.Talk.parse(st.text, ctx).order, m.order); if (ord && st.tried.some((p) => root.Talk.differs(p, ord) < 0.2)) ord = m.order; who = m.who; } }
      if (!ord) ord = root.Talk.other(l, st.tried, ctx); const t = st.text; if (l.all) ord.all = true; await act(ord, t, who, Date.now() - t0, { spot }); return ord;
    }
    function back() { seq++; const s = st.undo.pop(); if (st.light && st.light.entry === s) { st.light = st.light.was || null; if (st.light) st.light.at = Date.now(); } st.mode = 'idle'; st.who = ''; if (!s) { st.bad = true; st.did = 'Отменять нечего.'; tell(false, st.did); } else { tell(true, 'Вернула, как было.'); st.bad = false; st.did = 'Вернула, как было.'; Promise.resolve().then(s.fn).catch((e) => { st.bad = true; st.did = 'Не вышло вернуть: ' + (e.message || e); draw(); }); if (s.look) { st.tried.pop(); st.last = st.tried[st.tried.length - 1] || null; if (!st.last) st.spot = null; } } st.more = ''; st.noted = null; draw(); }
    function saveAs(name) { if (st.spot) { st.mode = 'idle'; st.bad = true; st.name = false; st.did = 'Это свет одной части. Все части вместе сохраняются набором: «Сохрани части как Вечеринка».'; tell(false, st.did); draw(); return; } const n = api.save(String(name).trim().slice(0, 40)); st.mode = 'idle'; st.bad = !n; st.did = n ? 'Сохранила режим «' + n + '» — он в списке режимов, включить можно и голосом.' : 'Сохранять нечего: сначала скажите, какой свет сделать.'; tell(!!n, n ? 'Сохранила режим «' + n + '».' : st.did); st.name = false; draw(); }
    function askName() { st.name = true; st.cfg = false; draw(); const i = ui && ui.name; if (i) { i.value = (st.text || '').replace(/^(сделай|хочу|пусть( будет)?|давай|поставь)( как| чтобы)?\s+/i, '').replace(/^./, (c) => c.toUpperCase()).slice(0, 40); i.focus(); i.select(); } }

    // ---------- микрофон ----------
    async function info() { if (!V) return null; try { st.info = await V.info(); } catch (e) { st.info = { bad: e.message || String(e) }; } draw(); return st.info; }
    async function press() {
      open(true); if (sp) sp.stop(); if (!V) { tip('В браузере микрофон не работает — напишите фразу', true); if (ui) ui.text.focus(); return; }
      if (st.mode === 'listen') { st.mode = 'hear'; draw(); V.end(); return; } if (st.mode === 'start') return;
      const was = st.mode; if (was === 'hear' || was === 'think') { seq++; V.stop(); } st.mode = 'start'; st.hold = null; clearTimeout(tryT); st.heard = st.did = st.who = ''; st.bad = false; draw(); try { warm(); await V.begin(false); st.mode = 'listen'; api.duck(true); } catch (e) { st.mode = 'idle'; st.bad = true; st.did = why(e); } draw();
    }
    const warm = () => { if (chat && chat.cfg.on) V.warmChat(); else if (V && V.warm) V.warm(); };
    const why = (e) => (/NotAllowed|denied|разреш/i.test(String(e.name) + e.message) ? 'Нет доступа к микрофону. Разрешите его в настройках ' + (Host.kind === 'android' ? 'телефона: Приложения → Свет → Разрешения.' : 'Windows: Конфиденциальность → Микрофон → разрешить классическим приложениям.') : /NotFound|Requested device/i.test(String(e.name) + e.message) ? 'Микрофон не найден — подключите его.' : 'Микрофон не включился: ' + (e.message || e));
    async function setAlways(v) { cfg.always = !!v; keep(); st.hold = null; clearTimeout(tryT); if (!V) return; if (!v) { V.stop(); st.mode = 'idle'; back2(); draw(); return; } try { await V.begin(true); st.mode = 'always'; begun = Date.now(); } catch (e) { cfg.always = false; keep(); st.mode = 'idle'; st.bad = true; st.did = why(e); } draw(); await back2(); }
    // постоянное слушание само не выключается: микрофона нет (занят, переткнули, компьютер только включился) — пробует снова, всё реже, до раза в минуту
    let tryT = 0, tries = 0, begun = 0; const HOLD = { call: 'идёт звонок', app: 'микрофон занят другим приложением', wifi: 'телефон не в домашнем Wi-Fi', battery: 'заряд ниже 20 %', lost: 'микрофон не отвечает' };
    const later = (w) => { st.hold = { why: 'lost', name: w }; clearTimeout(tryT); if (Date.now() - begun > 30000) tries = 0; tryT = setTimeout(listen, Math.min(60000, 3000 * Math.pow(2, tries++))); draw(); };
    async function listen() { clearTimeout(tryT); if (!cfg.always || !V || /^(start|listen|hear)$/.test(st.mode)) return; try { await V.begin(true); begun = Date.now(); if (st.hold && st.hold.why === 'lost') st.hold = null; if (st.mode === 'idle') st.mode = 'always'; draw(); } catch (e) { if (/NotAllowed|denied|доступ/i.test(String(e.name) + e.message)) { cfg.always = false; keep(); st.mode = 'idle'; st.bad = true; st.did = why(e); back2(); draw(); } else later(e.message || String(e)); } }
    const rest = () => { api.duck(false); listen(); };
    // фон: значок у часов или служба телефона знает, слушать ли без окна
    async function back2() { if (!V || !V.back) return; try { await V.back({ on: cfg.bg, live: cfg.always, wake: cfg.wake }); st.ear = ''; } catch (e) { cfg.bg = false; keep(); st.ear = 'Не включилось: ' + (e.message || e) + '.'; } if (st.open && st.cfg) info(); else draw(); }
    async function setBg(v) { cfg.bg = !!v; keep(); st.ear = ''; await back2(); draw(); }
    if (V) V.on(async (x) => {
      if (x.ev === 'level') { st.level = x.v; if (ui) ui.ring.style.transform = 'scale(' + (1 + 0.5 * x.v).toFixed(2) + ')'; return; }
      if (x.ev === 'busy') { st.hold = x.why ? { why: x.why, name: x.name || '' } : null; if (x.why === 'call' && sp) sp.stop(); if (st.open && st.cfg) info(); else draw(); return; }
      if (x.ev === 'front') { if (st.open && st.cfg) info(); return; }
      if (x.ev === 'off' || x.ev === 'on') { await setAlways(x.ev === 'on'); if (x.ev === 'off') { st.heard = ''; st.bad = false; st.did = 'Больше не слушаю: выключили ' + (x.by === 'tray' ? 'у часов.' : 'в уведомлении.'); draw(); } return; }
      if (x.ev === 'speech') { if (st.mode === 'listen') { st.talk = x.on; if (!x.on) st.mode = 'hear'; draw(); } return; }
      if (x.ev === 'silence') { st.mode = 'idle'; st.bad = true; st.did = 'Ничего не услышала. Нажмите ещё раз и говорите ближе к микрофону.'; tell(false); draw(); rest(); return; }
      if (x.ev === 'error') { api.duck(false); if (cfg.always && (st.mode === 'always' || st.mode === 'idle')) { later(x.why); return; } st.mode = 'idle'; st.bad = true; st.did = 'Распознавание остановилось: ' + x.why; draw(); rest(); return; }
      if (x.ev !== 'text') return;
      if (st.mode === 'always' || (cfg.always && st.mode !== 'listen' && st.mode !== 'hear')) { // постоянное слушание: только с обращением или сразу после него
        const h = hearing(x.text), a = h && h.rest, armed = Date.now() < st.armed; if (a == null && !armed) return; if (a === '') { st.armed = Date.now() + 8000; st.armedAs = st.as = h.as; st.heard = x.text; st.did = 'Слушаю…'; st.bad = false; if (sp) sp.ok(); open(true); clearTimeout(armT); armT = setTimeout(draw, 8100); draw(); return; }
        st.armed = 0; open(true); await say(a == null ? x.text : a, { as: h ? h.as : st.armedAs }); st.mode = cfg.always ? 'always' : 'idle'; draw(); return;
      }
      if (!x.text) { st.mode = 'idle'; st.bad = true; st.did = 'Не разобрала слов. Попробуйте ещё раз.'; tell(false); draw(); rest(); return; }
      await route(x.text); rest();
    });

    const route = (t) => { const h = hearing(t); return say((h && h.rest) || t, { as: h && h.as }); }; // кнопка и текст: без имени — главный

    // ---------- экран ----------
    const MIC = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
    let teamUi = null;
    function build() {
      const b = el('div', 'card'); b.id = 'vo'; b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'Голос'); const top = el('div', 'row'), t = el('b', 'grow', 'Голос'), mem = el('button', '', 'Память'), crewB = el('button', '', 'Ассистенты'), set = el('button', '', 'Настройки'), x = el('button', '', 'Закрыть'); set.id = 'voSet'; x.id = 'voX'; mem.id = 'voMemo'; top.append(t); crewB.id = 'voCrew'; if (chat) { if (As && root.AssistUi) top.append(crewB); top.append(mem); } top.append(set, x);
      const micBox = el('div', 'voMicBox'), ring = el('i'), mic = el('button'); mic.id = 'voMic'; mic.innerHTML = MIC; mic.setAttribute('aria-label', 'Говорить'); micBox.append(ring, mic); const s = el('div'); s.id = 'voSt'; s.setAttribute('role', 'status'); const heard = el('div'); heard.id = 'voHeard'; const did = el('div'); did.id = 'voDid'; const src = el('div'); src.id = 'voSrc'; const who = el('div', 'dim'); who.id = 'voWho'; const more = el('div', 'dim'); more.id = 'voMore'; const noted = el('div'); noted.id = 'voNote';
      const btns = el('div', 'row wrap'); btns.id = 'voBtns'; const un = el('button', 'grow', 'Отменить'), al = el('button', 'grow', 'Другой вариант'), sv = el('button', 'grow', 'Сохранить…'); un.id = 'voUndo'; al.id = 'voAlt'; sv.id = 'voSave'; btns.append(un, al, sv);
      const text = el('input', 'grow'), nameBox = el('form', 'row'), name = el('input', 'grow'), nameOk = el('button', 'on', 'Сохранить'); nameBox.id = 'voNameBox'; name.id = 'voName'; name.type = text.type = 'text'; name.maxLength = 40; name.placeholder = 'Название режима'; name.setAttribute('aria-label', 'Название режима'); nameBox.append(name, nameOk);
      const form = el('form', 'row'), go = el('button', '', 'Сделать'); form.id = 'voForm'; text.id = 'voText'; text.maxLength = 200; text.placeholder = 'или напишите: закат на море'; text.setAttribute('aria-label', 'Что сделать со светом'); form.append(text, go); const help = el('div', 'chips'); help.id = 'voHelp'; HELP.forEach((h) => { const c = el('button', '', h); c.type = 'button'; c.onclick = () => say(h); help.appendChild(c); });
      const talkBox = el('div'); talkBox.id = 'voChat'; const memory = el('div'); memory.id = 'voMem'; const team = el('div'); team.id = 'voTeam'; if (chat && As && root.AssistUi) teamUi = root.AssistUi.create({ U: sp.ui, chat, tip, afterWake, phone: Host.kind === 'android', voice: { crew: () => crew, setCrew, wake: () => cfg.wake, setWake }, openMem(w) { st.view = 'mem'; draw(); chat.memory(memory, w); }, settings() { st.view = ''; if (!st.cfg) set.onclick(); } }); crewB.onclick = () => { st.view = st.view === 'as' ? '' : 'as'; st.cfg = false; draw(); if (st.view) { info(); teamUi.show(team); } }; const conf = el('div'); conf.id = 'voCfg'; const voice = el('div'); voice.id = 'voSay'; b.append(top, micBox, s, heard, did, src, noted, more, who, btns, nameBox, form, help, memory, team, talkBox, conf, voice); doc.body.appendChild(b);
      mem.onclick = () => { st.view = st.view === 'mem' ? '' : 'mem'; st.cfg = false; draw(); if (st.view) chat.memory(memory, st.as && st.as.mem === 'own' ? st.as.id : ''); }; set.onclick = () => { st.cfg = !st.cfg; st.view = ''; draw(); if (st.cfg) { info(); if (o.models) o.models.refresh(); if (sp) sp.show(voice); } }; x.onclick = () => open(false); mic.onclick = press; un.onclick = () => back(); al.onclick = () => other(); sv.onclick = askName; nameBox.onsubmit = (e) => { e.preventDefault(); if (name.value.trim()) saveAs(name.value); }; form.onsubmit = (e) => { e.preventDefault(); const v = text.value.trim(); if (v) { text.value = ''; route(v); } };
      ui = { b, crewB, team, set, src, memo: mem, mem: memory, chat: talkBox, more, noted, mic, ring, st: s, heard, did, who, btns, un, al, sv, nameBox, name, form, text, help, conf, voice };
    }
    function open(v) { if (!ui) build(); st.open = v; ui.b.classList.toggle('open', !!v); doc.documentElement.classList.toggle('vo-open', !!v); if (v) { if (!st.info) info(); warm(); if (sp) { sp.warm(); sp.names(); sp.notice.load(5000); } } else if (st.mode === 'listen' || st.mode === 'start') { if (V) V.stop(); st.mode = 'idle'; rest(); } draw(); }
    const held = () => (st.hold && cfg.always ? (st.hold.why === 'app' && st.hold.name ? 'микрофон занят: ' + st.hold.name : HOLD[st.hold.why] || 'микрофон занят') : '');
    const TXT = { idle: 'Нажмите и скажите, что сделать со светом', start: 'Включаю микрофон…', listen: 'Слушаю — говорите', hear: 'Распознаю…', think: 'Думаю…', always: 'Слушаю постоянно' }; let helpFor = null;
    function draw() {
      const hb = doc.getElementById('voice'); if (hb) { hb.classList.toggle('rec', st.mode === 'listen'); hb.classList.toggle('on', st.mode === 'always' && !held()); hb.title = st.mode === 'always' ? (held() ? 'Пока не слушает: ' + held() : 'Микрофон слушает постоянно') : 'Сказать, какой сделать свет'; } if (!ui) return;
      const u = ui, busy = st.mode === 'think' || st.mode === 'hear'; u.b.dataset.mode = st.mode; u.mic.classList.toggle('on', st.mode === 'listen'); if (st.mode !== 'listen' && st.mode !== 'always') u.ring.style.transform = 'scale(1)';
      u.st.textContent = !V ? 'Напишите, что сделать со светом' : st.mode === 'always' && held() ? 'Пока не слушаю: ' + held() + '. Продолжу сама' : st.mode === 'always' && Date.now() < st.armed ? 'Слушаю ответ — можно без обращения' : st.mode === 'idle' && chat && chat.cfg.on ? 'Нажмите и говорите — о чём угодно' : st.mode === 'always' ? 'Слушаю постоянно. Начните с обращения: «' + cfg.wake + ', …»' : st.mode === 'listen' && st.talk ? 'Слушаю… Замолчите — пойму, что фраза закончилась' : TXT[st.mode]; u.mic.parentNode.style.display = V ? '' : 'none';
      u.heard.textContent = st.heard ? '«' + st.heard + '»' : ''; u.did.textContent = busy ? '' : st.did; u.did.classList.toggle('bad', st.bad); u.who.textContent = !busy && st.who && !st.bad ? (st.as ? st.as.name + ': ответила ' : 'Ответила ') + st.who.replace(/^словарь/, 'словарь').replace(/^словарь правил$/, 'программа по словарю правил') + ', ' + (st.ms < 950 ? 'сразу' : 'за ' + (st.ms / 1000).toFixed(1).replace('.', ',') + ' с') + (st.err && /словарь/.test(st.who) ? '. ' + st.err : '') : !busy && st.err ? st.err : '';
      { const x = !busy && st.src && st.src.did === st.did ? st.src : null, k = x ? x.url + x.note : ''; if (u.src.dataset.k !== k) { u.src.dataset.k = k; u.src.textContent = ''; if (x) { const a = el('button', '', 'Источник: ' + x.name + (x.note ? ' — ' + x.note : '')); a.type = 'button'; a.id = 'voLink'; a.title = x.url; a.onclick = () => Host.web.open(x.url); u.src.appendChild(a); } } }
      u.more.textContent = busy ? '' : st.more.replace(/^./, (c) => c.toUpperCase()); u.noted.style.display = st.noted && !busy ? '' : 'none'; if (st.noted && u.noted.dataset.id !== st.noted.id) { const n = st.noted, x = el('button', 'spDef', 'Убрать'); x.type = 'button'; x.id = 'voForget'; u.noted.dataset.id = n.id; x.onclick = async () => { x.disabled = true; try { await chat.drop(n, st.notedOf); st.noted = null; delete u.noted.dataset.id; tip('Запись убрана'); } catch (e) { tip(e.message || String(e), true); } draw(); }; u.noted.textContent = ''; u.noted.append(el('span', '', 'Запомнила: ' + n.text), x); } if (!st.noted) delete u.noted.dataset.id;
      if (chat && helpFor !== chat.cfg.on) { helpFor = chat.cfg.on; u.help.textContent = ''; (chat.cfg.on ? TALK : HELP).forEach((h) => { const c = el('button', '', h); c.type = 'button'; c.onclick = () => { if (/…$/.test(h)) { u.text.value = h.replace(/…$/, ' '); u.text.focus(); } else say(h); }; u.help.appendChild(c); }); u.text.placeholder = chat.cfg.on ? 'или напишите' : 'или напишите: закат на море'; }
      if (chat) { u.crewB.classList.toggle('on', st.view === 'as'); u.team.style.display = st.view === 'as' ? '' : 'none'; if (st.view === 'as' && teamUi) teamUi.draw(); u.memo.classList.toggle('on', st.view === 'mem'); u.mem.style.display = st.view === 'mem' ? '' : 'none'; u.chat.style.display = st.cfg ? '' : 'none'; if (st.cfg) chat.settings(u.chat, st.info); else u.chat.textContent = ''; }
      u.btns.style.display = (st.undo.length || st.last) && !st.view ? '' : 'none'; u.form.style.display = st.view ? 'none' : ''; u.un.disabled = !st.undo.length; u.al.disabled = !st.last || busy; u.sv.disabled = !st.last || !!st.spot; u.nameBox.style.display = st.name ? '' : 'none'; u.help.style.display = st.heard || st.cfg || st.view ? 'none' : ''; u.set.classList.toggle('on', st.cfg); u.conf.style.display = u.voice.style.display = st.cfg ? '' : 'none'; if (st.cfg) conf();
    }
    function conf() {
      const c = ui.conf; if (c.contains(doc.activeElement) && doc.activeElement.tagName === 'INPUT' && doc.activeElement.type === 'text') return; c.textContent = ''; const i = st.info || {};
      if (V) {
        const l = el('label', 'row'), k = el('input'); k.type = 'checkbox'; k.id = 'voAlways'; k.checked = cfg.always; k.onchange = async () => { await setAlways(k.checked); draw(); }; l.append(k, el('span', '', 'Слушать постоянно')); c.append(l, el('div', 'dim', 'Тогда кнопку нажимать не нужно, но каждая фраза начинается с обращения: «' + cfg.wake + ', сделай закат». Без него речь и песни из колонок свет не трогают. Выключить можно и голосом: «' + cfg.wake + ', не слушай», снова включить — только здесь.' + (Host.kind === 'android' ? ' Работает, пока приложение на экране; батарея садится быстрее.' : ' Работает, пока открыто окно «Музыка» (можно свернуть).')));
        if (cfg.always && V.back) backConf(c, i.ear || {});
        const w = el('label', 'row'), t = el('input', 'grow'); t.type = 'text'; t.id = 'voWake'; t.maxLength = 20; t.value = cfg.wake; t.onchange = () => setWake(t.value); w.append(el('span', '', 'Обращение'), t); c.appendChild(w);
        c.appendChild(el('div', 'dim', 'Речь распознаёт ' + (i.bad ? '— не запустилось: ' + i.bad : i.asr === 'big' ? 'точная модель.' : 'малая модель, она есть в программе. С файлом «Модели голоса» — точнее.') + ' ' + (i.llm ? 'Свободные фразы понимает умная модель' + (i.llm.state === 'load' ? ' — загружается' : i.llm.by ? ' — ' + (i.llm.by === 'gpu' ? 'видеокарта ' + (i.llm.card || '') : 'процессор') : '') + '.' + (i.llm.state === 'off' && i.llm.why ? ' Не запустилась: ' + i.llm.why + '.' : '') : 'Умной модели нет' + (i.why ? ': ' + i.why : '') + '. Цвета, темы, яркость, режимы и треки понимает словарь.') + (i.link ? ' Ноутбук ' + (i.link.on ? '«' + i.link.name + '» на связи: свободные фразы понимает он.' : 'сейчас не на связи.') : '')));
      }
      if (web) web.settings(c, sp.ui);
      if (o.models) { const m = el('div'); c.appendChild(m); o.models.row(m, Host.kind === 'android' ? 'golos-telefon' : 'golos-noutbuk', { tip, changed: () => info() }); }
    }
    // слушание без окна: что можно, чего Android не даёт и что сделать в телефоне
    function backConf(c, e) {
      const phone = Host.kind === 'android', note = (t, cls) => { const n = el('div', cls ? 'dim ' + cls : 'dim', t); c.appendChild(n); return n; }, btn = (id, t, what, name) => { const b = el('button', '', t); b.type = 'button'; b.id = id; b.onclick = () => Promise.resolve(V.fix(what, name)).then(info, (x) => tip(x.message || String(x), true)); return b; };
      const l = el('label', 'row'), k = el('input'); k.type = 'checkbox'; k.id = 'voBg'; k.checked = cfg.bg; k.onchange = () => setBg(k.checked); l.append(k, el('span', '', phone ? 'И когда приложение свёрнуто или экран погашен' : 'И когда окна закрыты')); c.appendChild(l); if (st.ear) note(st.ear, 'bad').id = 'voBgBad';
      note(phone ? 'В шторке будет уведомление «Слушаю» с кнопкой «Выключить». Только для дома: в другом Wi-Fi или без него микрофон закрыт. На игре выключайте — рядом говорят игроки.' : 'Крестик прячет окна в значок у часов: музыка, свет и слушание продолжаются. Там же — «Не слушать» и «Выход». Только для дома: на игре рядом говорят игроки.'); if (!cfg.bg) return;
      const box = el('div'); box.id = 'voBack'; box.style.cssText = 'display:grid;gap:8px;justify-items:start'; c.appendChild(box); c = box;
      if (phone) {
        if (e.where === 'other') { note('Сейчас телефон в другом Wi-Fi — в фоне здесь не слушаю.', 'bad'); c.appendChild(btn('voHome', 'Это мой домашний Wi-Fi', 'home')); }
        const r = el('div', 'row wrap'); if (e.free === false) { note('Телефон может остановить «Свет» ради батареи. Снимите это ограничение:', 'bad'); r.appendChild(btn('voFree', 'Не ограничивать', 'battery')); } else note('Ограничение батареи снято.'); r.appendChild(btn('voApp', 'Настройки приложения', 'app')); c.appendChild(r);
        if (/realme|oppo|oneplus/.test(e.brand || '')) note('На realme этого мало. Ещё: Настройки → Батарея → «Параметры энергосбережения» (или «Дополнительные настройки») → «Управление батареей приложений» → «Свет» → «Разрешить работу в фоне». И в списке открытых приложений: удержать «Свет» → «Закрепить». Названия на вашем телефоне могут немного отличаться.').id = 'voRealme';
        note('Чего Android не даёт. Включить микрофон из фона нельзя: после перезагрузки телефона, если смахнуть «Свет» из списка открытых приложений или если телефон сам его остановил, откройте приложение — и оно снова слушает. Зелёную точку у часов убрать нельзя. Во время звонка и голосовых сообщений микрофон отдаётся им, потом «Свет» продолжает сам. Заряд ниже 20 % — перестаёт и сообщает, на зарядке продолжает.');
      } else {
        if (st.hold && st.hold.why === 'app' && st.hold.name) c.appendChild(btn('voIgnore', 'Слушать, даже когда микрофон у «' + st.hold.name + '»', 'ignore', st.hold.name));
        (e.ignore || []).forEach((n, q) => c.appendChild(btn('voYield' + q, 'Снова уступать «' + n + '»', 'yield', n)));
        note('Звонок или другая программа берёт микрофон — «Свет» его отпускает и продолжает сам, когда он освободится. Ноутбук спит или закрыт — не слышит; проснулся — слушает снова.');
      }
    }
    const api2 = { say, press, open, info, chat, other: () => other(), undo: back, saveAs, setAlways, setBg, cfg, get crew() { return crew; }, setCrew, setWake, route, hearing, state: st, afterWake, isOpen: () => !!st.open, back() { if (!st.open) return false; if (st.name || st.cfg || st.view) { st.name = st.cfg = false; st.view = ''; draw(); return true; } open(false); return true; } };
    if (o.models) o.models.on((r) => { if (st.open && st.cfg) { draw(); if (sp) sp.info(); } });
    if (V && (cfg.always || cfg.bg)) setTimeout(async () => { if (cfg.always) await listen(); await back2(); }, 1500);
    return api2;
  }
  root.Voice = { create, afterWake, WAKE };
})(typeof globalThis !== 'undefined' ? globalThis : this);
