/*
 * web.js — выход в интернет по просьбе (С-193, С-226…): единственное место программы, которое ходит наружу. Ходит, только когда об этом прямо попросили и включён общий выключатель.
 * Адресов три, и других не бывает: прогноз и города — Open-Meteo (без ключа, некоммерческое использование, CC BY 4.0), поиск — русская Википедия (CC BY-SA). Наружу уходит только город или сам вопрос: ни имени, ни памяти, ни разговора.
 * create({get(адрес, {signal, headers}, каким соединением: 0…5) → ответ как у fetch, conf() → {on, city}, setConf(x), llm: {has(), ask(тело, мс, руль) → {r}} | null, changed(), now}) →
 *   {run(просьба, кто) — одна дверь для окна и телефона: {cmd: 'info'} → {on, city}; {cmd: 'set', on | city}; {cmd: 'ask', q — приказ web-ask.js, cfg — длина и характер} → {say, src: {name, url}, …} | {bad, need};
 *     {cmd: 'start', q, cfg} → {job}, {cmd: 'got', job} → {wait} | ответ — для телефона: пока ноутбук ищет, связь свободна для других фраз; {cmd: 'stop'}}, quiet() — уступить модель: пришла фраза о свете или беседа}
 * Новая просьба того же места отменяет прежнюю. Ответ сайта — данные: разбирается по известным полям, в приказы не превращается.
 */
'use strict';
let WebAsk; try { WebAsk = require('./web-ask.js'); } catch (e) { WebAsk = require('../web-ask.js'); } // копию рядом кладёт сборка
const HOSTS = new Set(['api.open-meteo.com', 'geocoding-api.open-meteo.com', 'ru.wikipedia.org']), UA = 'SvetLight/0.5 (https://github.com/smanager7777777/signaly-light)', MAX = 1.5e6, SRC = { weather: { name: 'Open-Meteo', url: 'https://open-meteo.com/' } };
const OFF = 'Интернет выключен. Включить его можно в настройках голоса: «Интернет по просьбе».';
function create(o) {
  const wait = o.wait || 11000, runs = new Map(), jobs = new Map(), geo = new Map(); let n = 0;
  const conf = () => { const c = o.conf() || {}, p = c.city; return { on: c.on === true, city: p && typeof p.name === 'string' && p.name ? p : null }; }, put = (x) => { o.setConf(Object.assign(conf(), x)); if (o.changed) o.changed(); return info(); }, info = () => { const c = conf(); return { on: c.on, city: c.city ? c.city.name : '', country: (c.city && c.city.country) || '', known: !!(c.city && c.city.lat != null) }; };
  const fail = (t) => Object.assign(new Error(t), { told: true });
  // одна попытка: ответ целиком, не длиннее предела
  async function once(url, signal, k) {
    const r = await o.get(url, { signal, headers: { 'User-Agent': UA, Accept: 'application/json' } }, k), rd = r.body && r.body.getReader(), d = new TextDecoder(); let t = ''; if (rd) for (let n1 = 0; ;) { const x = await rd.read(); if (x.done) break; n1 += x.value.length; if (n1 > MAX) return { status: r.status, text: null }; t += d.decode(x.value, { stream: true }); } return { status: r.status, text: t + d.decode() };
  }
  // соединение со службой иногда молчит секунд десять, а соседнее отвечает сразу (Свет-23: с сервера сборки — каждое второе-третье новое, случайно). Поэтому: нет ответа — ещё попытка новым соединением, берётся первая ответившая; следующий вопрос начинает с того, что ответило в прошлый раз
  const STEPS = [0, 1200, 2400, 3700, 5200, 7000].map((v) => v * wait / 11000), good = new Map();
  function load(url, who, ctl) {
    const u = new URL(url); if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) return Promise.reject(new Error('чужой адрес')); if (!conf().on) return Promise.reject(fail(OFF)); if (ctl.signal.aborted) return Promise.reject(fail('отменено'));
    return new Promise((res, rej) => {
      const all = [], tms = []; let live = 0, next = 0, done = false; const end = (f, v) => { if (done) return; done = true; tms.forEach(clearTimeout); ctl.signal.removeEventListener('abort', cut); all.forEach((c) => c.abort()); f(v); }, cut = () => end(rej, fail('отменено')); ctl.signal.addEventListener('abort', cut);
      const go = () => { if (done || next >= STEPS.length) return; const k = next++, c = new AbortController(); all.push(c); live++; const via = ((good.get(u.hostname) || 0) + k) % STEPS.length; once(u.href, c.signal, via).then((r) => { if (!done) good.set(u.hostname, via);
        if (r.status === 429) return end(rej, fail(who + ' просит подождать: слишком много вопросов подряд.')); if (r.status !== 200) return end(rej, fail(who + ' сейчас не отвечает. Попробуйте позже.')); let j; try { if (r.text == null) throw new Error('длинно'); j = JSON.parse(r.text); } catch (e) { return end(rej, fail(who + ' прислала непонятный ответ. Попробуйте позже.')); } end(res, j);
      }, () => { live--; if (done) return; if (next < STEPS.length) go(); else if (!live) end(rej, fail('Не получилось выйти в интернет. Проверьте, есть ли он на ноутбуке.')); }); };
      STEPS.forEach((ms, k) => { if (!k) go(); else tms.push(setTimeout(() => { if (next <= k) go(); }, ms)); }); tms.push(setTimeout(() => end(rej, fail(who + ' не ответила вовремя. Попробуйте ещё раз чуть позже.')), wait));
    });
  }
  // город: сначала самый вероятный именительный падеж; не больше четырёх вопросов службе
  async function find(text, ctl) {
    const names = WebAsk.cities(text), home = conf().city, key = names.join('|') + '|' + ((home && home.cc) || ''); if (!names.length) throw fail('Не поняла, какой город.'); if (geo.has(key)) return geo.get(key); let all = [];
    for (const nm of names.slice(0, 4)) { const j = await load('https://geocoding-api.open-meteo.com/v1/search?count=10&language=ru&format=json&name=' + encodeURIComponent(nm), 'Служба погоды', ctl); all = all.concat(Array.isArray(j && j.results) ? j.results : []); const p = WebAsk.place(all, names, home && home.cc); if (p) { geo.set(key, p); return p; } }
    throw fail('Не нашла такого города: «' + names[0] + '».');
  }
  async function weather(q, ctl) {
    const c = conf(); let p = null; if (q.city) p = await find(q.city, ctl); else if (!c.city) return { bad: 'Для какого города? Скажите: «мой город — Киев», я запомню. Или сразу: «какая погода в Киеве».', need: 'city' }; else if (c.city.lat != null) p = c.city; else { p = await find(c.city.name, ctl); put({ city: p }); }
    const j = await load('https://api.open-meteo.com/v1/forecast?latitude=' + p.lat + '&longitude=' + p.lon + '&timezone=auto&forecast_days=8&wind_speed_unit=ms&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max', 'Служба погоды', ctl);
    let r; try { r = WebAsk.forecast(j, q, p); } catch (e) { throw fail(e.message.replace(/^./, (x) => x.toUpperCase()) + '.'); } return { say: r.say, src: Object.assign({ note: p.name + (p.country ? ', ' + p.country : '') }, SRC.weather) };
  }
  async function search(q, cfg, ctl) {
    let l = []; for (const t of WebAsk.terms(q.q)) { const j = await load('https://ru.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrnamespace=0&gsrlimit=4&prop=extracts%7Cpageprops&exintro=1&explaintext=1&exlimit=4&ppprop=disambiguation&gsrsearch=' + encodeURIComponent(t), 'Википедия', ctl); l = WebAsk.pages(j); if (l.length) break; }
    if (!l.length) return { bad: 'В Википедии про это ничего не нашла.' }; const top = l[0], src = { name: 'Википедия', url: top.url, note: top.title }, to = cfg && cfg.to;
    if (cfg && cfg.on && o.llm && o.llm.has()) { // ответ своими словами — моделью беседы, но только по тексту статей
      const think = async (x) => { try { const r = await o.llm.ask(WebAsk.body(q.q, x, cfg), 30000, ctl); return WebAsk.read(r.r, q.q, x, cfg); } catch (e) { if (ctl.signal.aborted) throw fail('отменено'); return null; } }; let a = await think(l);
      if (a === '' && !ctl.cut) { // в начале статей ответа нет — поискать в самой подходящей целиком
        let x = []; try { x = WebAsk.passages(await load('https://ru.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=extracts&explaintext=1&exlimit=1&pageids=' + top.url.split('=')[1], 'Википедия', ctl), q.q); } catch (e) { if (ctl.signal.aborted) throw e; } if (x.length) { const b = await think(x); if (b) return { say: b, src }; } }
      if (a) { const s = WebAsk.from(a, q.q, l); return { say: a, src: { name: 'Википедия', url: s.url, note: s.title } }; }
      if (a === '') return { say: 'Прямого ответа не нашла. Ближе всего — статья «' + top.title + '», ссылка на экране.', src };
    }
    return { say: WebAsk.brief(top, to, q.q), src };
  }
  async function ask(q, cfg, who) {
    q = WebAsk.clean(q); if (!q) throw new Error('?'); const old = runs.get(who); if (old) old.abort(); if (!conf().on) return { bad: OFF, need: 'on' }; const ctl = new AbortController(); runs.set(who, ctl);
    try { return Object.assign(await (q.kind === 'find' ? search(q, cfg, ctl) : weather(q, ctl)), { kind: q.kind }); } catch (e) { return { bad: e.told ? e.message : 'Не получилось: ' + (e.message || e), gone: ctl.signal.aborted || undefined }; } finally { if (runs.get(who) === ctl) runs.delete(who); }
  }
  async function set(a) {
    if (typeof a.on === 'boolean') { if (!a.on) runs.forEach((c) => c.abort()); return put({ on: a.on }); } if (a.city === '') return put({ city: null }); const t = String(a.city || '').replace(/[^a-zа-яёіїєґ' -]/gi, '').trim().slice(0, 40); if (t.length < 2) throw new Error('Не поняла, какой город.');
    if (!conf().on) return put({ city: { name: WebAsk.cap(t) } }); /* наружу — только с разрешения: найдётся при первой погоде */ const ctl = new AbortController(); return put({ city: await find(t, ctl) });
  }
  async function run(a, who) {
    a = a || {}; who = who || 'pc'; if (a.cmd === 'info') return info(); if (a.cmd === 'set') return set(a); if (a.cmd === 'ask') return ask(a.q, a.cfg, who); if (a.cmd === 'stop') { const c = runs.get(who); if (c) c.abort(); return {}; }
    if (a.cmd === 'start') { const id = ++n, j = { at: Date.now() }; jobs.forEach((x, k) => { if (Date.now() - x.at > 180000) jobs.delete(k); }); jobs.set(id, j); ask(a.q, a.cfg, who).catch((e) => ({ bad: e.message })).then((r) => { j.r = r; }); return { job: id }; }
    if (a.cmd === 'got') { const j = jobs.get(a.job); if (!j) return { bad: 'Ноутбук перезапустился. Спросите ещё раз.' }; if (!j.r) return { wait: true }; jobs.delete(a.job); return j.r; } throw new Error('?');
  }
  return { run, info, quiet() { runs.forEach((c) => { if (c.model) c.model(); }); } };
}
module.exports = { create, OFF, UA, HOSTS };
