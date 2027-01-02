/*
 * desk.js — ассистент на игре: очередь вопросов игроков, кто из ноутбуков отвечает, что видит мастер. Без DOM и сети. Подсказка модели — desk-ai.js, живёт в windows/game-host.js.
 * Подключение: window.Desk / require('./desk.js').
 *
 * createDesk({id, name(), now(), saved, ready() → может ли этот ноутбук отвечать, think(вопрос) → Promise {kind, say, model}, speak({id, text}) → Promise — договорил, hush() — замолчать сейчас,
 *   changed(), send(соседям), event(центру), LATE, WAIT}) →
 *   {ask({id, from, text}) → {id, place} | {bad}, reply(id, слова), drop(id), cut() — замолчать и очистить очередь, set({on, only, pin, wait, code — код мастера: править память во время игры}), hear(сосед), tick(), view(), saved(), hist()}
 *   Вопрос: {id, from, text, at, st: 'wait' | 'think' | 'ready' | 'say' | 'done' | 'late' | 'drop' | 'fail', kind: 'say' | 'no' | 'alarm', say, more — что добавил мастер, seen}
 *   Отвечает по одному, по порядку; пока звучит один ответ, следующий уже считается. Настоящая беда и слова мастера — вне очереди. От одного человека ждёт один вопрос: новый заменяет прежний. Ждал дольше LATE — не отвечает: разговор ушёл.
 *   report() → что с вопросами центра (после обрыва связи — сказать ещё раз); far у вопроса — спросил центр, повтор с тем же id — не новый вопрос: центру ещё раз сказано, что с ним
 *   busy(мс) — сейчас вслух говорит корабль (центр: терминал читает объявление): обдумывать, но не начинать; беда и слова мастера не ждут. 0 — кончил.
 *   kind 'no' — ответа в записях нет: звучит «Доступ ограничен», вопрос остаётся у мастера открытым, пока тот не ответит или не уберёт.
 * Несколько ноутбуков: отвечает один — закреплённый (pin), иначе с меньшим id; остальные передают ему вопросы своих микрофонов и ждут, пока он их не возьмёт; пропал — отвечает следующий.
 *   first(фраза) → {kind: 'hack' | 'shut', say} | null — ответ сразу, без модели (desk-know.js): его пытаются сломать; спросили о закрытом. phrase(слова) — сказать общую фразу в свой черёд; quiet() — сейчас никто не говорит.
 *   hist(вопрос) — прежние вопросы и ответы этого же игрока; с микрофона кто спросил, неизвестно — ничего: слова одного не влияют на ответ другому.
 * События центру: {t: 'say', on: true, id, from, text, max — не дольше, мс} — ассистент заговорил (телефоны выключают фильтр речи), повторяется каждые 2 с; {t: 'say', on: false, id}; {t: 'ask', id, from, st, kind, text?, say?} — что с вопросом.
 */
(function (root) {
  'use strict';
  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x), cl = (t, n) => String(t == null ? '' : t).replace(/[\u0000-\u001f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n), okId = (v) => /^[\wа-яё.:~-]{1,60}$/i.test(String(v || ''));
  const LIVE = /^(wait|think|ready|say)$/, KEEP = 60, MANY = 12, LOST = 4500, PAUSE = 700;
  // сколько может звучать текст: с запасом, чтобы телефоны не включили фильтр раньше времени, и с пределом, чтобы включили, если связь пропала
  const lasts = (t) => Math.round(4000 + String(t).length * 110);
  function createDesk(o) {
    const now = o.now || (() => Date.now()), me = String(o.id), LATE = o.LATE || 90000, was = isObj(o.saved) ? o.saved : {}, changed = o.changed || (() => {}), send = o.send || (() => {}), event = o.event || (() => {});
    const conf = { on: !!was.on, only: was.only !== false, pin: !!was.pin, wait: Math.min(30, Math.max(0, was.wait | 0)), code: cl(was.code, 20) }; let log = (Array.isArray(was.log) ? was.log : []).filter((q) => isObj(q) && okId(q.id)).slice(-KEEP).map((q) => Object.assign({}, q, { st: LIVE.test(q.st) ? 'late' : q.st })), n = 0, talking = null, mute = 0, beatAt = -1e15, saidAt = 0;
    const near = new Map(), out = new Map(), find = (id) => log.find((q) => q.id === id), alive = (p) => now() - p.seen < LOST;
    // ---------- кто отвечает ----------
    const mine = () => ({ id: me, name: cl(o.name ? o.name() : '', 40), pin: conf.pin }), able = () => conf.on && o.ready() !== false;
    function top() { const l = [...near.values()].filter((p) => p.able && alive(p)).concat(able() ? mine() : []); return l.sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || (a.id < b.id ? -1 : 1))[0] || null; }
    const lead = () => { const t = top(); return !!t && t.id === me; };
    function beat() { beatAt = now(); send(Object.assign({ t: 'desk', able: able(), got: log.slice(-12).map((q) => q.id) }, mine())); }
    // ---------- очередь ----------
    const line = (q, again) => Object.assign({ t: 'ask', id: q.id, from: q.from, st: q.st, text: q.text }, again ? { again: true } : null, q.kind ? { kind: q.kind } : null, q.st === 'done' || q.st === 'drop' || q.kind ? { say: q.say || '' } : null), tell = (q, again) => { if (!q.own) event(line(q, again)); };
    function put(q, st, x) { Object.assign(q, { st }, x); tell(q); changed(); }
    function ask(x) {
      x = isObj(x) ? x : {}; const far = !!x.far, text = cl(x.text, 400), from = cl(x.from, 40) || 'игрок', id = okId(x.id) ? String(x.id) : me.slice(0, 8) + '-' + now().toString(36) + (n++); if (!text) return { bad: 'Пустой вопрос' }; if (!conf.on && !top()) return { bad: 'Ассистент на игре выключен — включите его на экране «Игра»' };
      const had = find(id); if (had) { if (far) tell(had, true); /* центр спросил ещё раз — прежний ответ до него не дошёл */ return { id, place: 0 }; }
      if (!lead()) { const t = top(); if (!t) return { bad: 'Отвечать некому: ни на одном ноутбуке нет моделей для беседы' }; out.set(id, { id, from, text, far, at: now(), sent: -1e15 }); pass(); return { id, place: 0, by: t.name }; }
      return take({ id, from, text, far });
    }
    function take({ id, from, text, far }) {
      const old = find(id); if (old) return { id, place: 0 }; const wait = log.filter((q) => q.st === 'wait' || q.st === 'think' || q.st === 'ready'), twin = wait.find((q) => q.from === from && q.st === 'wait'); if (twin) put(twin, 'drop'); else if (wait.length >= MANY) return { bad: 'Слишком много вопросов — спросите чуть позже' };
      const q = { id, from, text, far: !!far, at: now(), st: 'wait' }, al = o.alarm ? o.alarm(text) : '', fs = !al && o.first ? o.first(text) : null; if (al) Object.assign(q, { st: 'ready', kind: 'alarm', say: al, open: true }); else if (fs && fs.say) Object.assign(q, { st: 'ready', kind: fs.kind, say: cl(fs.say, 300) }); log = log.concat(q).slice(-KEEP); tell(q); changed(); go(); return { id, place: wait.length + (talking ? 1 : 0) };
    }
    // готовые — по порядку; беда и слова мастера — первыми
    const order = (l) => l.sort((a, b) => (b.kind === 'alarm') - (a.kind === 'alarm') || (b.more ? 1 : 0) - (a.more ? 1 : 0) || a.at - b.at);
    async function think(q) {
      put(q, 'think'); let r = null, err = ''; try { r = await o.think(q); } catch (e) { err = cl(e && e.message, 160) || 'не ответила'; } if (q.st !== 'think') return go();
      if (!r || !r.say) put(q, 'fail', { err: err || 'модель не ответила', open: true }); else put(q, 'ready', { kind: r.kind, say: cl(r.say, 800), model: r.model || '', ms: now() - q.at, open: r.kind === 'no', hold: r.kind === 'no' && conf.wait ? now() + conf.wait * 1000 : 0 }); go();
    }
    async function say(q, text, more) {
      talking = { q, id: q.id, text, at: now(), max: lasts(text) }; if (!more) put(q, 'say'); voice(); let bad = ''; try { await Promise.race([o.speak({ id: q.id, text }), new Promise((res) => { talking.end = res; })]); } catch (e) { bad = cl(e && e.message, 160); } const t = talking; talking = null; event({ t: 'say', on: false, id: q.id }); if (!more && q.st === 'say') put(q, t && t.cut ? 'drop' : 'done', bad ? { err: bad } : null); else changed(); go();
    }
    const voice = () => { if (!talking) return; saidAt = now(); event({ t: 'say', on: true, id: talking.id, from: talking.q.from, text: talking.text, max: Math.max(3000, talking.at + talking.max - now()) }); };
    function go() {
      if (!conf.on) return; const t = now(); log.forEach((q) => { if (q.st === 'wait' && t - q.at > LATE) put(q, 'late', { open: false }); });
      if (!talking) { const m = log.find((q) => q.add), r = order(log.filter((q) => q.st === 'ready' && !(q.hold > t)))[0]; if (r && r.kind !== 'alarm' && !m && t < mute) { /* говорит корабль — подождём */ } else if (m && !(r && r.kind === 'alarm')) { const text = m.add; m.add = ''; say(m, text, true); } else if (r) say(r, r.say); }
      if (!log.some((q) => q.st === 'think') && log.filter((q) => q.st === 'ready').length < 2) { const w = log.find((q) => q.st === 'wait'); if (w && able()) think(w); }
    }
    // ---------- соседи ----------
    function pass() { const t = top(), at = now(); out.forEach((x, id) => { if (at - x.at > LATE) { out.delete(id); return; } if (t && t.id === me) { out.delete(id); take(x); return; } if (t && at - x.sent > 900) { x.sent = at; send({ t: 'desk-ask', id: me, to: t.id, ask: { id: x.id, from: x.from, text: x.text, far: x.far } }); } }); }
    function hear(m) {
      if (!isObj(m) || !okId(m.id) || m.id === me) return; if (m.t === 'desk') { const was2 = (top() || {}).id; near.set(String(m.id), { id: String(m.id), name: cl(m.name, 40) || 'ноутбук', able: !!m.able, pin: !!m.pin, seen: now() }); const got = new Set(Array.isArray(m.got) ? m.got : []); if ((top() || {}).id === String(m.id)) out.forEach((x, id) => { if (got.has(id)) out.delete(id); }); if (was2 !== (top() || {}).id) changed(); }
      if (m.t === 'desk-ask' && m.to === me && isObj(m.ask) && lead()) { if (!find(String(m.ask.id))) ask(m.ask); beat(); }
    }
    const api = {
      // связь с центром вернулась: что стало с его вопросами, пока её не было (последние пять минут)
      report: () => log.filter((q) => q.far && now() - q.at < 300000).map((q) => line(q, true)),
      ask, hear, lead, get on() { return conf.on; }, get able() { return o.ready() !== false; }, get conf() { return Object.assign({}, conf); }, get talking() { return talking && talking.id; },
      // слова мастера — голосом ассистента, сразу после того, что звучит сейчас; без вопроса (id нет) — просто сказать
      reply(id, text) { text = cl(text, 600); if (!text) return { bad: 'Пустой ответ' }; if (!conf.on) return { bad: 'Ассистент на игре выключен — включите его на экране «Игра»' }; let q = id && find(id); if (!q) { q = { id: me.slice(0, 8) + '-m' + now().toString(36) + (n++), from: 'мастер', text: '', at: now(), st: 'done', kind: 'say', say: '' }; log = log.concat(q).slice(-KEEP); } if (q.st === 'ready' && q.kind === 'no') { q.kind = 'say'; q.say = text; q.hold = 0; q.open = false; q.more = text; tell(q); } else { q.add = text; q.more = text; q.open = false; } changed(); go(); return { id: q.id }; },
      // корабль договорил — короткая пауза, как между его же фразами
      busy(ms) { mute = ms > 0 ? now() + Math.min(600000, +ms) + PAUSE : mute > now() ? now() + PAUSE : 0; changed(); go(); },
      quiet: () => !talking && !(mute > now()) && !log.some((q) => q.st === 'ready'),
      phrase(text) { text = cl(text, 300); if (!text || !conf.on || log.some((q) => q.own && LIVE.test(q.st))) return; log = log.concat({ id: me.slice(0, 8) + '-p' + now().toString(36) + (n++), from: 'всем', text: 'Спросили о своём задании', own: true, at: now(), st: 'ready', kind: 'say', say: text }).slice(-KEEP); changed(); go(); },
      drop(id) { out.delete(id); const q = find(id); if (!q) return; if (q.st === 'say') { api.cut(true); return; } q.open = false; q.hold = 0; if (LIVE.test(q.st)) put(q, 'drop'); else { q.seen = true; changed(); } go(); },
      // замолчать: one — только то, что звучит сейчас
      cut(one) { if (!one) log.forEach((q) => { q.add = ''; if (/^(wait|think|ready)$/.test(q.st)) put(q, 'drop', { open: false }); }); if (talking) { talking.cut = true; if (o.hush) o.hush(); const t = talking; if (t.end) t.end(); } },
      set(x) { x = isObj(x) ? x : {}; const up = conf.on; ['on', 'only', 'pin'].forEach((k) => { if (x[k] != null) conf[k] = !!x[k]; }); if (x.code != null) conf.code = cl(x.code, 20); if (x.wait != null) conf.wait = Math.min(30, Math.max(0, Math.round(+x.wait) || 0)); if (up && !conf.on) { api.cut(); out.clear(); } beat(); changed(); go(); },
      clear() { log = log.filter((q) => LIVE.test(q.st)); changed(); },
      tick() { const t = now(); if (talking && t - saidAt > 2000) voice(); if (talking && t - talking.at > talking.max + 20000 && talking.end) talking.end(); /* звук так и не кончился — не молчать же до конца игры */ if (conf.on && t - beatAt > 1000) beat(); near.forEach((p, id) => { if (t - p.seen > 60000) near.delete(id); }); if (mute && mute <= now()) { mute = 0; changed(); } pass(); go(); },
      hist: (w) => (!w || !w.far ? [] : log).filter((q) => q.far && q.from === w.from && q.id !== w.id && !/^(hack|shut|alarm)$/.test(q.kind) && q.st === 'done' && q.say && q.text && now() - q.at < 5 * 60000).slice(-4).map((q) => ({ q: q.text, a: q.more || q.say, no: q.kind === 'no' && !q.more })),
      view() { const t = top(); return { on: conf.on, only: conf.only, pin: conf.pin, wait: conf.wait, code: !!conf.code, lead: lead(), by: t ? t.name : '', able: o.ready() !== false, say: talking ? { id: talking.id, text: talking.text } : null, busy: mute > now(), line: log.filter((q) => /^(wait|think|ready)$/.test(q.st)).length, sent: out.size, log: log.slice(-14).map((q) => ({ id: q.id, from: q.from, text: q.text, at: q.at, st: q.st, kind: q.kind || '', say: q.say || '', more: q.more || '', open: !!q.open && !q.seen, err: q.err || '' })) }; },
      saved: () => Object.assign({}, conf, { log: log.slice(-KEEP).map((q) => ({ id: q.id, from: q.from, text: q.text, at: q.at, st: q.st, kind: q.kind, say: q.say, more: q.more, open: q.open && !q.seen })) }),
    };
    return api;
  }
  const Desk = { createDesk, lasts, KEEP, MANY };
  if (typeof module !== 'undefined' && module.exports) module.exports = Desk;
  else root.Desk = Desk;
})(typeof globalThis !== 'undefined' ? globalThis : this);
