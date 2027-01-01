/*
 * web-ui.js — «Интернет по просьбе» на экране «Голос»: выключатель, город, что уходит наружу. Ходит ноутбук (windows/web.js); телефон спрашивает его. Настройка одна на двоих.
 * create({Host, tip, redraw()}) → {state, info(), ask(приказ web-ask.js, {cfg беседы}) → {say, src} | {bad, need}, order(приказ: выключатель, город, что сейчас) → {say | bad, back}, settings(узел, U — части экрана из speak.js)}
 */
(function (root) {
  'use strict';
  function create(o) {
    const W = o.Host.web, phone = o.Host.kind === 'android', el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; }, st = { info: null, bad: '', busy: false, at: 0 };
    async function info() { st.at = Date.now(); try { st.info = await W.info(); st.bad = ''; } catch (e) { st.bad = e.message || String(e); } o.redraw(); return st.info; }
    async function set(x) { st.busy = true; try { st.info = await W.set(x); st.bad = ''; return st.info; } catch (e) { st.bad = e.message || String(e); throw e; } finally { st.busy = false; o.redraw(); } }
    const cityOf = (i) => i.city + (i.country ? ', ' + i.country : '');
    async function order(q) {
      if (q.kind === 'switch') { const i = await info(); if (!i) return { bad: st.bad }; if (q.on === i.on) return { say: i.on ? 'Интернет уже включён.' : 'Интернет и так выключен.' }; if (q.on) return { bad: 'Включить интернет можно только рукой: «Настройки» → «Интернет по просьбе».' }; /* выключить — голосом, включить — рукой: как и слушание */ await set({ on: false }); return { say: 'Интернет выключен.', back: () => set({ on: true }) }; }
      const i = await info(); if (!i) return { bad: st.bad }; if (q.kind === 'status') return { say: (i.on ? 'Интернет включён: хожу туда, только когда вы просите.' : 'Интернет выключен.') + (i.city ? ' Город для погоды — ' + cityOf(i) + '.' : ' Город для погоды не выбран.') };
      const was = i.city; await set({ city: q.city }); return { say: 'Город для погоды — ' + cityOf(st.info) + '.' + (st.info.on ? '' : ' Интернет пока выключен.'), back: () => set({ city: was }) };
    }
    const ask = (q, cfg) => W.ask(q, cfg);
    function settings(b, U) {
      if (!st.at || Date.now() - st.at > 15000) info(); const i = st.info, f = U.fold('voWeb', 'Интернет по просьбе: ' + (!i ? '…' : i.on ? 'включён' + (i.city ? ', ' + i.city : '') : 'выключен'), b); if (!i) { U.note(f, st.bad || 'Спрашиваю ноутбук…', st.bad ? 'bad' : 'dim').id = 'weBad'; return; }
      U.tick(f, 'weOn', i.on, 'Искать в интернете, когда прошу', (v) => set({ on: v }).catch(() => {})); U.note(f, '«Какая завтра погода», «будет ли дождь вечером», «найди, сколько лет Эйфелевой башне». Сама в интернет не ходит: только после такой просьбы.' + (phone ? ' Ходит ноутбук — он должен быть включён и в сети.' : '') + ' Выключить можно и голосом: «выключи интернет».');
      const w = el('form', 'row'), t = el('input', 'grow'), ok = el('button', '', 'Сохранить'); t.type = 'text'; t.id = 'weCity'; t.maxLength = 40; t.value = i.city; t.placeholder = 'Например, Киев'; t.setAttribute('aria-label', 'Город для погоды'); ok.id = 'weOk'; w.append(el('span', '', 'Город'), t, ok); w.onsubmit = (e) => { e.preventDefault(); t.blur(); ok.disabled = true; set({ city: t.value.trim() }).then((r) => o.tip(r.city ? 'Город для погоды — ' + cityOf(r) : 'Город убран'), () => {}); }; f.appendChild(w);
      U.note(f, i.city ? (i.known ? cityOf(i) + '. ' : i.on ? '' : 'Город проверю, когда интернет будет включён. ') + 'Голосом: «мой город — ' + (i.city === 'Львов' ? 'Одесса' : 'Львов') + '».' : 'Без города спрошу, где смотреть погоду.').id = 'weWhere'; if (st.bad) U.note(f, st.bad, 'bad').id = 'weBad';
      U.note(f, 'Наружу уходит только город или сам вопрос — без имени, памяти и разговоров. Погода — Open-Meteo, поиск — русская Википедия: новостей, цен и расписаний там нет.');
    }
    if (W && W.on) W.on(() => { if (st.at) info(); });
    return { state: st, info, ask, order, set, settings };
  }
  root.WebUi = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
