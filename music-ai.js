/*
 * music-ai.js — нейросетевой разбор на экране «Музыка» (есть только в программе для Windows): Host.ai → windows/ai-proc.js.
 * create(Host) → null или {ready, state, analyze(a, {progress, cancelled}), render(box, {again, stale, tip}), report()}
 * EV — версия разбора: партитура нейросети со старым ev разобрана прежними моделями, её предлагают разобрать заново.
 */
(function (root) {
  'use strict';
  const EV = 200; // windows/ai-core.js: VERSION × 100
  function create(Host) {
    if (!Host.ai) return null;
    const st = { ok: false, why: '', info: null, last: '' };
    const ready = Host.ai.info().then((i) => { st.info = i; st.ok = !i.missing.length; if (!st.ok) st.why = 'нет файлов: ' + i.missing.join(', '); return st; }, (e) => { st.why = e.message; return st; });
    // почему нейросеть не работает — словами и строкой для отправки
    const report = () => 'Свет ' + (Host.version || '') + ' · нейросеть: ' + (st.ok ? 'работает' : 'не работает') + (st.info ? ' · движок ' + st.info.engine + (st.info.why ? ' (' + st.info.why + ')' : '') + ' · долей ' + st.info.beats + ' · части ' + st.info.parts + ' · ' + st.info.cpu + ', потоков ' + st.info.threads + ', память ' + st.info.mem + ' ГБ' : '') + (st.why ? ' · ' + st.why : '') + (st.last ? ' · последний сбой: ' + st.last : '');
    return {
      ready, state: st, report,
      async analyze(a, o) {
        await ready; if (!st.ok) return null; // разберёт analyze.js
        const t = setInterval(() => { if (o.cancelled && o.cancelled()) Host.ai.stop(); }, 200);
        try { return await Host.ai.run({ L: a.L, R: a.R, sr: a.sr, key: a.key, name: a.name }, (p, w) => { if (o.progress) o.progress(p, w); }); } catch (e) { if (!e.cancelled && !(o.cancelled && o.cancelled())) st.last = String(e.message || e); throw e; } finally { clearInterval(t); }
      },
      render(box, h) {
        box.textContent = '';
        const say = (t, cls) => { const d = document.createElement('div'); d.textContent = t; if (cls) d.className = cls; box.appendChild(d); }, btn = (t, id, fn, on) => { const b = document.createElement('button'); b.textContent = t; b.id = id; b.style.cssText = 'width:100%;margin-top:6px'; if (on) b.className = 'on'; b.onclick = fn; box.appendChild(b); };
        const copy = () => { const t = report(); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => h.tip('Отчёт скопирован — вставьте его в сообщение'), () => h.tip(t)); };
        if (!st.info && !st.why) { say('Проверяю нейросеть…'); return; }
        if (!st.ok) { say('Нейросеть не запустилась: ' + String(st.why || 'причина неизвестна').replace(/\.+$/, '') + '. Треки разбираются без неё — грубее.', 'bad'); btn('Скопировать отчёт', 'aiRep', copy); return; }
        const n = h.stale(); say('Точный разбор — нейросетью на этом компьютере, без интернета.' + (st.info.engine === 'wasm' ? ' Работает запасной движок: точность та же, но дольше раза в три.' : ''));
        if (n) btn('Разобрать точнее: ' + n + (n % 10 === 1 && n % 100 !== 11 ? ' трек' : n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20) ? ' трека' : ' треков'), 'aiAgain', h.again, true);
        if (st.last || st.info.engine === 'wasm') btn('Скопировать отчёт', 'aiRep', copy);
      },
    };
  }
  root.MusicAi = { create, EV };
})(typeof globalThis !== 'undefined' ? globalThis : this);
