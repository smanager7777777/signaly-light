/*
 * voice.js — голосовое управление светом (экран «Музыка»): кнопка микрофона, что услышано и что сделано, «Отменить», «Другой вариант», «Сохранить» своим режимом.
 * Фраза → словарь правил (talk.js); понял не всё — умная модель (talk-ai.js): своя, а у телефона сначала ноутбук; никого нет — снова словарь. Не поняла — свет не меняется.
 *
 * create({Host, api, store, models, tip, speak — ответы вслух (speak.js)}) → {say(текст), press(), open(v), …}
 *   api: {ctx(), run(приказ), snap(), back(снимок), save(имя), duck(v)} — делает экран «Музыка»
 *   Host.voice (host.js): {info(), begin(постоянно), end(), stop(), on(fn), brains(), warm()} — слушает и распознаёт программа или приложение; нет его (браузер) — фразу можно написать
 */
(function (root) {
  'use strict';
  const WAKE = 'Искра', HELP = ['Сделай как в лесу на рассвете', 'Закат на море', 'Ярче', 'Синий с фиолетовым, медленно', 'Хочу почитать', 'Другой вариант'];
  const low = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ0-9 ]+/g, ' ').replace(/ +/g, ' ').trim();
  const near = (a, b) => { if (a === b) return true; if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false; const d = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { let p = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = t; } } return d[b.length] <= 1; };
  // обращение в начале фразы: → остаток фразы ('' — сказано только имя), нет обращения — null
  function afterWake(text, wake) { const w = low(text).split(' '), k = low(wake).split(' '); for (let s = 0; s < 2; s++) if (k.every((x, i) => w[s + i] && near(w[s + i], x)) && (s === 0 || /^(эй|о|ну|а|слушай|окей|привет)$/.test(w[0]))) { const words = String(text).trim().split(/\s+/); return words.slice(s + k.length).join(' ').replace(/^[,.!:;–—-]+\s*/, ''); } return null; }

  function create(o) {
    const { Host, api, tip } = o, sp = o.speak || null, V = Host.voice || null, doc = document, el = (t, c, x) => { const n = doc.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    const cfg = Object.assign({ always: false, wake: WAKE }, o.store.get('voice', {})), keep = () => o.store.set('voice', cfg);
    const st = { mode: 'idle', heard: '', did: '', who: '', bad: false, last: null, info: null, armed: 0, level: 0, undo: [], tried: [], text: '', cfg: false, ms: 0 }; let ui = null, seq = 0, armT = 0;
    // ---------- кто думает ----------
    async function think(text, ctx, prev, none) { // none — словарь не понял ничего: только тогда спрашиваем малую модель телефона (weak), она проще словаря там, где он тему узнал
      let l = []; try { l = V && V.brains ? await V.brains() : []; } catch (e) { l = []; }
      for (const b of l) { if (b.weak && !none) continue; try { st.mode = 'think'; draw(); const r = await b.ask({ text, ctx, prev: prev || [] }), ord = r && r.order && root.Talk.norm(r.order); if (ord) { if (r.order.pic) ord.pic = String(r.order.pic).slice(0, 60); return { order: ord, who: b.name + (r.card ? ' (видеокарта)' : ''), ms: r.ms }; } } catch (e) { st.err = b.name + ': ' + (e.message || e); } }
      return null;
    }
    const say2 = (ord) => { const t = root.Talk.tell(ord); return ord.pic ? ord.pic.charAt(0).toUpperCase() + ord.pic.slice(1) + ': ' + t.charAt(0).toLowerCase() + t.slice(1) : t; };
    // ---------- фраза ----------
    async function say(text, opt) {
      opt = opt || {}; text = String(text || '').trim(); if (!text) return null; const my = ++seq, t0 = Date.now(), ctx = api.ctx(), d = root.Talk.parse(text, ctx); let ord = d.order, who = 'словарь правил'; st.heard = text; st.did = ''; st.who = ''; st.bad = false; st.err = '';
      if (ord.do === 'other') return other(text); if (ord.do === 'undo') { back(); return ord; } if (ord.do === 'save') { if (ord.name) saveAs(ord.name); else { st.mode = 'idle'; st.did = 'Как назвать? Напишите имя ниже или скажите: «Сохрани как …»'; askName(); } return ord; }
      if (!d.sure) { const m = await think(text, ctx, null, ord.do === 'none'); if (my !== seq) return null; if (m) { if (m.order.do === 'other') return other(text); if (m.order.do === 'undo') { back(); return m.order; } const j = root.TalkAi.join(ord, m.order); if (j) { if (j !== ord) who = m.who; ord = j; } } }
      await act(ord, text, who, Date.now() - t0); return ord;
    }
    // звук — сразу, как поняла; голос — следом: что сделано или почему нет
    const tell = (good, t) => { if (!sp) return; if (good) sp.ok(); else sp.no(); if (t) sp.say(t); };
    async function act(ord, text, who, ms) {
      st.mode = 'idle'; st.who = who; st.ms = ms; if (!ord || ord.do === 'none') { tell(false, root.Talk.speak({ do: 'none' })); st.bad = true; st.did = 'Не поняла — свет не меняю.' + (V && st.info && !st.info.llm ? ' Попробуйте проще: цвет, «ярче», «закат», «следующий трек».' : ''); draw(); return; }
      const s = api.snap(); let r = null; try { r = await api.run(ord); } catch (e) { r = { bad: e.message }; }
      if (r && r.bad) { st.bad = true; st.did = r.bad; tell(false, r.bad); } else { tell(true, (r && r.say) || root.Talk.speak(ord)); st.did = (r && r.say) || say2(ord); if (ord.do === 'look') { st.undo.push(s); if (st.undo.length > 20) st.undo.shift(); if (text !== st.text) st.tried = []; st.text = text; st.last = ord; st.tried.push(ord); } }
      draw();
    }
    async function other(text) {
      if (!st.last) { st.mode = 'idle'; st.bad = true; st.did = 'Сначала скажите, какой свет сделать, — потом предложу другой вариант.'; draw(); return null; }
      const my = ++seq, t0 = Date.now(), ctx = api.ctx(), l = st.last; let ord = null, who = 'словарь правил'; ctx.look = Object.assign({}, ctx.look); if (text) st.heard = text;
      const plain = !l.theme && !l.pic && !l.colors; // «ярче» и подобное — вариантов у модели не спрашиваем
      if (!plain) { const m = await think(st.text, ctx, st.tried.slice(-3), !l.theme); if (my !== seq) return null; if (m && m.order.do === 'look' && st.tried.every((p) => root.Talk.differs(p, m.order) >= 0.3)) { ord = root.TalkAi.join(root.Talk.parse(st.text, ctx).order, m.order); if (ord && st.tried.some((p) => root.Talk.differs(p, ord) < 0.2)) ord = m.order; who = m.who; } }
      if (!ord) ord = root.Talk.other(l, st.tried, ctx); const t = st.text; await act(ord, t, who, Date.now() - t0); return ord;
    }
    function back() { seq++; const s = st.undo.pop(); st.mode = 'idle'; st.who = ''; if (!s) { st.bad = true; st.did = 'Отменять нечего.'; tell(false, st.did); } else { tell(true, 'Вернула, как было.'); api.back(s); st.bad = false; st.did = 'Вернула, как было.'; st.tried.pop(); st.last = st.tried[st.tried.length - 1] || null; } draw(); }
    function saveAs(name) { const n = api.save(String(name).trim().slice(0, 40)); st.mode = 'idle'; st.bad = !n; st.did = n ? 'Сохранила режим «' + n + '» — он в списке режимов, включить можно и голосом.' : 'Сохранять нечего: сначала скажите, какой свет сделать.'; tell(!!n, n ? 'Сохранила режим «' + n + '».' : st.did); st.name = false; draw(); }
    function askName() { st.name = true; st.cfg = false; draw(); const i = ui && ui.name; if (i) { i.value = (st.text || '').replace(/^(сделай|хочу|пусть( будет)?|давай|поставь)( как| чтобы)?\s+/i, '').replace(/^./, (c) => c.toUpperCase()).slice(0, 40); i.focus(); i.select(); } }

    // ---------- микрофон ----------
    async function info() { if (!V) return null; try { st.info = await V.info(); } catch (e) { st.info = { bad: e.message || String(e) }; } draw(); return st.info; }
    async function press() {
      open(true); if (sp) sp.stop(); if (!V) { tip('В браузере микрофон не работает — напишите фразу', true); if (ui) ui.text.focus(); return; }
      if (st.mode === 'listen') { st.mode = 'hear'; draw(); V.end(); return; } if (st.mode === 'start') return;
      const was = st.mode; if (was === 'hear' || was === 'think') { seq++; V.stop(); } st.mode = 'start'; st.heard = st.did = st.who = ''; st.bad = false; draw(); try { if (V.warm) V.warm(); await V.begin(false); st.mode = 'listen'; api.duck(true); } catch (e) { st.mode = 'idle'; st.bad = true; st.did = why(e); } draw();
    }
    const why = (e) => (/NotAllowed|denied|разреш/i.test(String(e.name) + e.message) ? 'Нет доступа к микрофону. Разрешите его в настройках ' + (Host.kind === 'android' ? 'телефона: Приложения → Свет → Разрешения.' : 'Windows: Конфиденциальность → Микрофон → разрешить классическим приложениям.') : /NotFound|Requested device/i.test(String(e.name) + e.message) ? 'Микрофон не найден — подключите его.' : 'Микрофон не включился: ' + (e.message || e));
    async function setAlways(v) { cfg.always = !!v; keep(); if (!V) return; if (!v) { V.stop(); st.mode = 'idle'; draw(); return; } try { await V.begin(true); st.mode = 'always'; } catch (e) { cfg.always = false; keep(); st.mode = 'idle'; st.bad = true; st.did = why(e); } draw(); }
    const rest = () => { api.duck(false); if (cfg.always && V) V.begin(true).then(() => { if (st.mode === 'idle') { st.mode = 'always'; draw(); } }, () => {}); };
    if (V) V.on(async (x) => {
      if (x.ev === 'level') { st.level = x.v; if (ui) ui.ring.style.transform = 'scale(' + (1 + 0.5 * x.v).toFixed(2) + ')'; return; }
      if (x.ev === 'speech') { if (st.mode === 'listen') { st.talk = x.on; if (!x.on) st.mode = 'hear'; draw(); } return; }
      if (x.ev === 'silence') { st.mode = 'idle'; st.bad = true; st.did = 'Ничего не услышала. Нажмите ещё раз и говорите ближе к микрофону.'; tell(false); draw(); rest(); return; }
      if (x.ev === 'error') { st.mode = 'idle'; st.bad = true; st.did = 'Распознавание остановилось: ' + x.why; draw(); rest(); return; }
      if (x.ev !== 'text') return;
      if (st.mode === 'always' || (cfg.always && st.mode !== 'listen' && st.mode !== 'hear')) { // постоянное слушание: только с обращением или сразу после него
        const a = afterWake(x.text, cfg.wake), armed = Date.now() < st.armed; if (a == null && !armed) return; if (a === '') { st.armed = Date.now() + 8000; st.heard = x.text; st.did = 'Слушаю…'; st.bad = false; if (sp) sp.ok(); open(true); clearTimeout(armT); armT = setTimeout(draw, 8100); draw(); return; }
        st.armed = 0; open(true); await say(a == null ? x.text : a); st.mode = cfg.always ? 'always' : 'idle'; draw(); return;
      }
      if (!x.text) { st.mode = 'idle'; st.bad = true; st.did = 'Не разобрала слов. Попробуйте ещё раз.'; tell(false); draw(); rest(); return; }
      const a = afterWake(x.text, cfg.wake); await say(a || x.text); rest();
    });

    // ---------- экран ----------
    const MIC = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
    function build() {
      const b = el('div', 'card'); b.id = 'vo'; b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'Голос'); const top = el('div', 'row'), t = el('b', 'grow', 'Голос'), set = el('button', '', 'Настройки'), x = el('button', '', 'Закрыть'); set.id = 'voSet'; x.id = 'voX'; top.append(t, set, x);
      const micBox = el('div', 'voMicBox'), ring = el('i'), mic = el('button'); mic.id = 'voMic'; mic.innerHTML = MIC; mic.setAttribute('aria-label', 'Говорить'); micBox.append(ring, mic); const s = el('div'); s.id = 'voSt'; s.setAttribute('role', 'status'); const heard = el('div'); heard.id = 'voHeard'; const did = el('div'); did.id = 'voDid'; const who = el('div', 'dim'); who.id = 'voWho';
      const btns = el('div', 'row wrap'); btns.id = 'voBtns'; const un = el('button', 'grow', 'Отменить'), al = el('button', 'grow', 'Другой вариант'), sv = el('button', 'grow', 'Сохранить…'); un.id = 'voUndo'; al.id = 'voAlt'; sv.id = 'voSave'; btns.append(un, al, sv);
      const text = el('input', 'grow'), nameBox = el('form', 'row'), name = el('input', 'grow'), nameOk = el('button', 'on', 'Сохранить'); nameBox.id = 'voNameBox'; name.id = 'voName'; name.type = text.type = 'text'; name.maxLength = 40; name.placeholder = 'Название режима'; name.setAttribute('aria-label', 'Название режима'); nameBox.append(name, nameOk);
      const form = el('form', 'row'), go = el('button', '', 'Сделать'); form.id = 'voForm'; text.id = 'voText'; text.maxLength = 200; text.placeholder = 'или напишите: закат на море'; text.setAttribute('aria-label', 'Что сделать со светом'); form.append(text, go); const help = el('div', 'chips'); help.id = 'voHelp'; HELP.forEach((h) => { const c = el('button', '', h); c.type = 'button'; c.onclick = () => say(h); help.appendChild(c); });
      const conf = el('div'); conf.id = 'voCfg'; const voice = el('div'); voice.id = 'voSay'; b.append(top, micBox, s, heard, did, who, btns, nameBox, form, help, conf, voice); doc.body.appendChild(b);
      set.onclick = () => { st.cfg = !st.cfg; draw(); if (st.cfg) { info(); if (o.models) o.models.refresh(); if (sp) sp.show(voice); } }; x.onclick = () => open(false); mic.onclick = press; un.onclick = () => back(); al.onclick = () => other(); sv.onclick = askName; nameBox.onsubmit = (e) => { e.preventDefault(); if (name.value.trim()) saveAs(name.value); }; form.onsubmit = (e) => { e.preventDefault(); const v = text.value.trim(); if (v) { text.value = ''; say(v); } };
      ui = { b, set, mic, ring, st: s, heard, did, who, btns, un, al, sv, nameBox, name, form, text, help, conf, voice };
    }
    function open(v) { if (!ui) build(); st.open = v; ui.b.classList.toggle('open', !!v); doc.documentElement.classList.toggle('vo-open', !!v); if (v) { if (!st.info) info(); if (V && V.warm) V.warm(); if (sp) { sp.warm(); sp.names(); } } else if (st.mode === 'listen' || st.mode === 'start') { if (V) V.stop(); st.mode = 'idle'; rest(); } draw(); }
    const TXT = { idle: 'Нажмите и скажите, что сделать со светом', start: 'Включаю микрофон…', listen: 'Слушаю — говорите', hear: 'Распознаю…', think: 'Думаю…', always: 'Слушаю постоянно' };
    function draw() {
      const hb = doc.getElementById('voice'); if (hb) { hb.classList.toggle('rec', st.mode === 'listen'); hb.classList.toggle('on', st.mode === 'always'); hb.title = st.mode === 'always' ? 'Микрофон слушает постоянно' : 'Сказать, какой сделать свет'; } if (!ui) return;
      const u = ui, busy = st.mode === 'think' || st.mode === 'hear'; u.b.dataset.mode = st.mode; u.mic.classList.toggle('on', st.mode === 'listen'); if (st.mode !== 'listen' && st.mode !== 'always') u.ring.style.transform = 'scale(1)';
      u.st.textContent = !V ? 'Напишите, что сделать со светом' : st.mode === 'always' ? 'Слушаю постоянно. Начните с обращения: «' + cfg.wake + ', …»' : st.mode === 'listen' && st.talk ? 'Слушаю… Замолчите — пойму, что фраза закончилась' : TXT[st.mode]; u.mic.parentNode.style.display = V ? '' : 'none';
      u.heard.textContent = st.heard ? '«' + st.heard + '»' : ''; u.did.textContent = busy ? '' : st.did; u.did.classList.toggle('bad', st.bad); u.who.textContent = !busy && st.who && !st.bad ? 'Ответила ' + st.who.replace(/^словарь/, 'словарь').replace(/^словарь правил$/, 'программа по словарю правил') + ', ' + (st.ms < 950 ? 'сразу' : 'за ' + (st.ms / 1000).toFixed(1).replace('.', ',') + ' с') + (st.err && /словарь/.test(st.who) ? '. ' + st.err : '') : !busy && st.err ? st.err : '';
      u.btns.style.display = st.undo.length || st.last ? '' : 'none'; u.un.disabled = !st.undo.length; u.al.disabled = !st.last || busy; u.sv.disabled = !st.last; u.nameBox.style.display = st.name ? '' : 'none'; u.help.style.display = st.heard || st.cfg ? 'none' : ''; u.set.classList.toggle('on', st.cfg); u.conf.style.display = u.voice.style.display = st.cfg ? '' : 'none'; if (st.cfg) conf();
    }
    function conf() {
      const c = ui.conf; if (c.contains(doc.activeElement) && doc.activeElement.tagName === 'INPUT' && doc.activeElement.type === 'text') return; c.textContent = ''; const i = st.info || {};
      if (V) {
        const l = el('label', 'row'), k = el('input'); k.type = 'checkbox'; k.id = 'voAlways'; k.checked = cfg.always; k.onchange = () => setAlways(k.checked); l.append(k, el('span', '', 'Слушать постоянно')); c.append(l, el('div', 'dim', 'Тогда кнопку нажимать не нужно, но каждая фраза начинается с обращения: «' + cfg.wake + ', сделай закат». Без него речь и песни из колонок свет не трогают.' + (Host.kind === 'android' ? ' Работает, пока приложение на экране; батарея садится быстрее.' : ' Работает, пока открыто окно «Музыка» (можно свернуть).')));
        const w = el('label', 'row'), t = el('input', 'grow'); t.type = 'text'; t.id = 'voWake'; t.maxLength = 20; t.value = cfg.wake; t.onchange = () => { cfg.wake = t.value.trim() || WAKE; keep(); draw(); }; w.append(el('span', '', 'Обращение'), t); c.appendChild(w);
        c.appendChild(el('div', 'dim', 'Речь распознаёт ' + (i.bad ? '— не запустилось: ' + i.bad : i.asr === 'big' ? 'точная модель.' : 'малая модель, она есть в программе. С файлом «Модели голоса» — точнее.') + ' ' + (i.llm ? 'Свободные фразы понимает умная модель' + (i.llm.state === 'load' ? ' — загружается' : i.llm.by ? ' — ' + (i.llm.by === 'gpu' ? 'видеокарта ' + (i.llm.card || '') : 'процессор') : '') + '.' + (i.llm.state === 'off' && i.llm.why ? ' Не запустилась: ' + i.llm.why + '.' : '') : 'Умной модели нет' + (i.why ? ': ' + i.why : '') + '. Цвета, темы, яркость, режимы и треки понимает словарь.') + (i.link ? ' Ноутбук ' + (i.link.on ? '«' + i.link.name + '» на связи: свободные фразы понимает он.' : 'сейчас не на связи.') : '')));
      }
      if (o.models) { const m = el('div'); c.appendChild(m); o.models.row(m, Host.kind === 'android' ? 'golos-telefon' : 'golos-noutbuk', { tip, changed: () => info() }); }
    }
    const api2 = { say, press, open, info, other: () => other(), undo: back, saveAs, setAlways, cfg, state: st, afterWake, isOpen: () => !!st.open, back() { if (!st.open) return false; if (st.name || st.cfg) { st.name = st.cfg = false; draw(); return true; } open(false); return true; } };
    if (o.models) o.models.on((r) => { if (st.open && st.cfg) { draw(); if (sp) sp.info(); } });
    if (V && cfg.always) setTimeout(() => setAlways(true), 1500);
    return api2;
  }
  root.Voice = { create, afterWake, WAKE };
})(typeof globalThis !== 'undefined' ? globalThis : this);
