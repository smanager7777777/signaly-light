/*
 * music-ai.js — нейросетевой разбор на экране «Музыка» (есть только в программе для Windows): Host.ai → windows/ai-proc.js.
 * create(Host, models) → null или {ready, state, ev(), analyze(a, {progress, cancelled}), render(box, {again, stale, tip}), report()}
 * ev() — версия разбора, которую программа умеет сейчас: партитуру с меньшим ev разобрали прежние модели, её предлагают разобрать точнее.
 */
(function (root) {
  'use strict';
  const EV = 200, FINE = 300; // windows/ai-core.js: VERSION × 100, FINE_VERSION × 100
  function create(Host, models) {
    if (!Host.ai) return null;
    const st = { ok: false, why: '', info: null, last: '', gpu: false };
    const look = () => Host.ai.info().then((i) => { st.info = i; st.ok = !i.missing.length; st.why = st.ok ? '' : 'нет файлов: ' + i.missing.join(', '); return st; }, (e) => { st.why = e.message; return st; });
    const api = { ready: look(), state: st };
    const where = () => { const i = st.info, g = i.gpu || {}; if (!i.fine) return ''; const by = g.last || g.ok ? 'видеокарта' + (g.ms ? ', кусок за ' + (g.ms / 1000).toFixed(1).replace('.', ',') + ' с (процессор — ' + (g.cpuMs / 1000).toFixed(0) + ' с)' : '') : 'процессор'; let why = g.last || g.ok ? '' : i.gpuOff || (g.cpuMs ? g.why : ''); if (/onnxruntime|Exception|0x|DXGI|[A-Z]:\\/i.test(why)) why = 'ускорение на ней не запустилось'; /* подробности — в «Скопировать отчёт» */ return by + (why ? ' — видеокарта не подошла: ' + why : ''); };
    // почему нейросеть не работает — словами и строкой для отправки
    api.report = () => { const i = st.info, g = (i && i.gpu) || {}; return 'Свет ' + (Host.version || '') + ' · нейросеть: ' + (st.ok ? 'работает' : 'не работает') + (i ? ' · движок ' + i.engine + (i.why ? ' (' + i.why + ')' : '') + ' · точные модели ' + (i.fine ? 'есть' : 'нет') + ' · видеокарта ' + (g.ok ? '№' + g.id + ', ' + g.ms + ' мс против ' + g.cpuMs : (i.gpuOff || g.why || 'не проверялась')) + (i.cards && i.cards.length ? ' [' + i.cards.join('; ') + ']' : '') + (i.note && i.note.low ? ' · прежними моделями: ' + i.note.low : '') + ' · долей ' + i.beats + ' · части ' + i.parts + ' · ' + i.cpu + ', потоков ' + i.threads + ', память ' + i.mem + ' ГБ' : '') + (st.why ? ' · ' + st.why : '') + (st.last ? ' · последний сбой: ' + st.last : ''); };
    api.ev = () => (st.info && st.info.fine && st.info.engine === 'native' ? FINE : EV);
    api.again = () => { api.ready = look(); return api.ready; };
    api.analyze = async (a, o) => {
      await api.ready; if (!st.ok) return null; // разберёт analyze.js
      const t = setInterval(() => { if (o.cancelled && o.cancelled()) Host.ai.stop(); }, 200);
      try { const r = await Host.ai.run({ L: a.L, R: a.R, sr: a.sr, key: a.key, name: a.name }, (p, w, gpu) => { st.gpu = !!gpu; if (o.progress) o.progress(p, w + (st.info && st.info.fine && /Разделяю/.test(w) ? (gpu ? ' — видеокарта' : ' — процессор') : '')); }); st.info = r.info; return r.score; } catch (e) { if (!e.cancelled && !(o.cancelled && o.cancelled())) st.last = String(e.message || e); throw e; } finally { clearInterval(t); st.gpu = false; }
    };
    api.render = (box, h) => {
      box.textContent = '';
      const say = (t, cls) => { const d = document.createElement('div'); d.textContent = t; if (cls) d.className = cls; box.appendChild(d); }, btn = (t, id, fn, on) => { const b = document.createElement('button'); b.textContent = t; b.id = id; b.style.cssText = 'width:100%;margin-top:6px'; if (on) b.className = 'on'; b.onclick = fn; box.appendChild(b); };
      const copy = () => { const t = api.report(); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => h.tip('Отчёт скопирован — вставьте его в сообщение'), () => h.tip(t)); };
      if (!st.info && !st.why) { say('Проверяю нейросеть…'); return; }
      if (!st.ok) { say('Нейросеть не запустилась: ' + String(st.why || 'причина неизвестна').replace(/\.+$/, '') + '. Треки разбираются без неё — грубее.', 'bad'); btn('Скопировать отчёт', 'aiRep', copy); return; }
      const n = h.stale(), wasm = st.info.engine === 'wasm', by = where(), low = st.info.note && st.info.note.low; say((st.info.fine && !wasm ? 'Самый точный разбор' : 'Точный разбор') + ' — нейросетью на этом компьютере, без интернета.' + (wasm ? ' Работает запасной движок: он дольше раза в три и точные модели не берёт.' : ''));
      if (by) { say('Считает: ' + by + '.'); box.lastChild.id = 'aiBy'; } if (low) say('Последний трек разобран прежними моделями: ' + low + '.', 'bad');
      if (n) btn('Разобрать точнее: ' + n + (n % 10 === 1 && n % 100 !== 11 ? ' трек' : n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20) ? ' трека' : ' треков'), 'aiAgain', h.again, true);
      if (models && !wasm) models.row(box, 'muzyka', { tip: h.tip, changed: () => { api.again().then(h.changed || (() => {})); } });
      if (st.last || wasm || low || (st.info.fine && !(st.info.gpu || {}).ok && st.info.gpu && st.info.gpu.cpuMs)) btn('Скопировать отчёт', 'aiRep', copy);
    };
    return api;
  }
  root.MusicAi = { create, EV, FINE };
})(typeof globalThis !== 'undefined' ? globalThis : this);
