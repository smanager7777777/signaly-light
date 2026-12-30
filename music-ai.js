/*
 * music-ai.js — нейросетевой разбор на экране «Музыка» (есть только в программе для Windows): Host.ai → windows/ai-proc.js.
 * create(Host, models) → null или {ready, state, ev(), analyze(a, {progress, cancelled}), gpu(перерисовать) — проверка видеокарты, render(box, {again, stale, tip, changed}), report()}
 * ev() — версия разбора, которую программа умеет сейчас: партитуру с меньшим ev разобрали прежние модели, её предлагают разобрать точнее.
 */
(function (root) {
  'use strict';
  const EV = 200, FINE = 300; // windows/ai-core.js: VERSION × 100, FINE_VERSION × 100
  function create(Host, models) {
    if (!Host.ai) return null;
    const st = { ok: false, why: '', info: null, last: '', gpu: false, busy: '', gpuErr: '' };
    const look = () => Host.ai.info().then((i) => { st.info = i; st.ok = !i.missing.length; st.why = st.ok ? '' : 'нет файлов: ' + i.missing.join(', '); return st; }, (e) => { st.why = e.message; return st; });
    const api = { ready: look(), state: st };
    // ---------- чем считает: видеокарта или процессор, и почему ----------
    const sec = (ms) => (ms / 1000).toFixed(ms < 9950 ? 1 : 0).replace('.', ',') + ' с', pct = (e) => (e >= 1e6 ? 'не числа' : (100 * e < 1 ? (100 * e).toFixed(2).replace('.', ',') : Math.round(100 * e)) + ' %'), WAY = { dml: 'DirectML', dml0: 'DirectML без упрощений', web: 'WebGPU' }, FILE = { a: 'сжатие', b: 'обход', c: 'обратно' };
    const card = () => (st.info && st.info.card) || null, clean = (w) => String(w).replace(/\.+$/, '');
    const where = () => {
      const i = st.info, c = card(), g = i.gpu || {}; if (!i.fine || i.engine === 'wasm') return ''; if (!c) return 'процессор'; if (c.off) return 'процессор — ' + c.off;
      if (!c.res) { const k = Object.keys(c.skip || {}); return k.length ? 'процессор — ' + clean(c.skip[k[k.length - 1]]) + '; на следующем треке попробую другие способы' : 'видеокарта ещё не проверена' + (g.cpuMs ? '' : ' — проверится на первом треке, или нажмите «Проверить видеокарту»'); }
      const p = c.res.plan; if (p) return 'видеокарта ' + p.name + ', кусок за ' + sec(p.ms) + ' (процессор — ' + sec(p.cpu) + ')' + (p.ways.some((w) => !w) ? '; часть считает процессор' : '');
      return 'процессор — видеокарта не подошла. ' + c.res.whys.map((w) => w.name + ': ' + clean(w.why)).join('. ');
    };
    // таблица проверки: по каждой карте и способу — время, расхождение с процессором, ошибка
    const lines = () => {
      const c = card(), r = c && c.res; if (!r) return []; const l = ['Процессор: ' + ['a', 'b', 'c'].map((k, i) => FILE[k] + ' ' + sec(r.cpu[[0, 1, 5][i]])).join(' · ') + ' · кусок целиком ' + sec(r.cpu.reduce((s, x) => s + x, 0))]; let was = '';
      r.rows.forEach((q) => { if (q.name !== was) l.push((was = q.name) + ':'); l.push('  ' + WAY[q.way] + ' — ' + (q.err ? q.err : ['a', 'b', 'c'].filter((k) => q[k]).map((k) => FILE[k] + ' ' + (q[k].err ? 'ошибка ' + q[k].err : sec(q[k].ms) + ', расхождение ' + pct(q[k].off))).join(' · ')) + (q.whole ? ' · ' + q.whole : '') + (q.late ? ' · не успела за минуту' : '')); });
      const p = r.plan; l.push(p ? 'Выбрано: ' + p.name + ' — ' + [...new Set(p.ways.map((w) => WAY[w] || 'процессор'))].join(' + ') + '; кусок ' + sec(p.ms) + ', расхождение ' + pct(p.off) : 'Выбран процессор'); if (r.seg) l.push('Части песни: ' + (r.seg.way ? WAY[r.seg.way] + ', ' + sec(r.seg.ms) + ' вместо ' + sec(r.seg.cpu) : 'процессор' + (r.seg.why ? ' — ' + r.seg.why : ''))); return l;
    };
    // почему нейросеть или видеокарта не работает — строками для отправки
    api.report = () => {
      const i = st.info, c = card(); if (!i) return 'Свет ' + (Host.version || '') + ' · нейросеть не работает · ' + st.why + (st.last ? ' · последний сбой: ' + st.last : '');
      return ['Свет ' + (Host.version || '') + ' · нейросеть ' + (st.ok ? 'работает' : 'не работает') + ' · движок ' + i.engine + (i.why ? ' (' + i.why + ')' : '') + ' · точные модели ' + (i.fine ? 'есть' : 'нет') + (i.note && i.note.low ? ' · прежними моделями: ' + i.note.low : '') + ' · долей ' + i.beats + ' · части ' + i.parts,
        i.cpu + ', потоков ' + i.threads + ', память ' + i.mem + ' ГБ' + (st.why ? ' · ' + st.why : '') + (st.last ? ' · последний сбой: ' + st.last : ''),
        c ? 'Видеокарты: ' + (c.cards.map((x) => '№' + x.id + ' ' + x.name + (x.drv ? ', драйвер ' + x.drv : '')).join('; ') || 'нет') + (c.off ? ' · ' + c.off : '') + (c.res ? ' · проверка ' + c.res.at.replace('T', ' ') + ', ' + c.res.sec + ' с' : ' · ещё не проверены') : 'Видеокарта: здесь не используется']
        .concat(lines(), c ? Object.keys(c.skip || {}).map((k) => 'Подвёл способ ' + k + ': ' + c.skip[k]) : [], st.gpuErr ? ['Проверка не закончена: ' + st.gpuErr] : []).join('\n');
    };
    // проверить видеокарту без разбора трека
    api.gpu = async (draw) => { if (st.busy) return; st.busy = 'Готовлюсь…'; st.gpuErr = ''; draw(); try { const i = await Host.ai.gpu((p, w) => { st.busy = Math.round(p * 100) + ' % — ' + (w || 'проверяю'); draw(); }); if (i) st.info = i; } catch (e) { if (!/отменено/.test(e.message)) st.gpuErr = String(e.message || e); } st.busy = ''; draw(); };
    if (Host.ai.onGpu) Host.ai.onGpu((c) => { if (st.info) { st.info.card = c; if (api.changed) api.changed(); } }); // и после трека с телефона
    api.ev = () => (st.info && st.info.fine && st.info.engine === 'native' ? FINE : EV);
    api.again = () => { api.ready = look(); return api.ready; };
    api.analyze = async (a, o) => {
      await api.ready; if (!st.ok) return null; // разберёт analyze.js
      const t = setInterval(() => { if (o.cancelled && o.cancelled()) Host.ai.stop(); }, 200);
      try { const r = await Host.ai.run({ L: a.L, R: a.R, sr: a.sr, key: a.key, name: a.name }, (p, w, gpu) => { st.gpu = !!gpu; if (o.progress) o.progress(p, w + (st.info && st.info.fine && /Разделяю/.test(w) ? (gpu ? ' — видеокарта' : ' — процессор') : '')); }); st.info = r.info; return r.score; } catch (e) { if (!e.cancelled && !(o.cancelled && o.cancelled())) st.last = String(e.message || e); throw e; } finally { clearInterval(t); st.gpu = false; }
    };
    api.render = (box, h) => {
      api.changed = h.changed; const open = box.querySelector && box.querySelector('#gpuMore') && box.querySelector('#gpuMore').open; box.textContent = '';
      const say = (t, cls) => { const d = document.createElement('div'); d.textContent = t; if (cls) d.className = cls; box.appendChild(d); }, btn = (t, id, fn, on) => { const b = document.createElement('button'); b.textContent = t; b.id = id; b.style.cssText = 'width:100%;margin-top:6px'; if (on) b.className = 'on'; b.onclick = fn; box.appendChild(b); };
      const copy = () => { const t = api.report(); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => h.tip('Отчёт скопирован — вставьте его в сообщение'), () => h.tip(t)); };
      if (!st.info && !st.why) { say('Проверяю нейросеть…'); return; }
      if (!st.ok) { say('Нейросеть не запустилась: ' + String(st.why || 'причина неизвестна').replace(/\.+$/, '') + '. Треки разбираются без неё — грубее.', 'bad'); btn('Скопировать отчёт', 'aiRep', copy); return; }
      const n = h.stale(), wasm = st.info.engine === 'wasm', by = where(), low = st.info.note && st.info.note.low; say((st.info.fine && !wasm ? 'Самый точный разбор' : 'Точный разбор') + ' — нейросетью на этом компьютере, без интернета.' + (wasm ? ' Работает запасной движок: он дольше раза в три и точные модели не берёт.' : ''));
      if (by) { say('Считает: ' + clean(by) + '.'); box.lastChild.id = 'aiBy'; } if (low) say('Последний трек разобран прежними моделями: ' + low + '.', 'bad');
      if (n) btn('Разобрать точнее: ' + n + (n % 10 === 1 && n % 100 !== 11 ? ' трек' : n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20) ? ' трека' : ' треков'), 'aiAgain', h.again, true);
      if (models && !wasm) models.row(box, 'muzyka', { tip: h.tip, changed: () => { api.again().then(h.changed || (() => {})); } });
      const c = card(), can = by && c && c.cards.length;
      if (can) {
        if (st.busy) { say('Проверяю видеокарту, около минуты: ' + st.busy); box.lastChild.id = 'gpuGo'; btn('Остановить проверку', 'gpuStop', () => Host.ai.stop()); } else btn('Проверить видеокарту', 'gpuTest', () => api.gpu(h.changed));
        if (st.gpuErr) say('Проверка не закончена: ' + clean(st.gpuErr) + '.', 'bad');
        if (c.res && !st.busy) { const d = document.createElement('details'), t = document.createElement('summary'), pre = document.createElement('div'); d.id = 'gpuMore'; d.open = !!open || !c.res.plan; t.textContent = 'Что показала проверка'; pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;margin-top:4px'; pre.textContent = lines().join('\n'); d.append(t, pre); box.appendChild(d); }
      }
      if (st.last || wasm || low || st.gpuErr || (can && (c.res || Object.keys(c.skip || {}).length))) btn('Скопировать отчёт', 'aiRep', copy);
    };
    return api;
  }
  root.MusicAi = { create, EV, FINE };
})(typeof globalThis !== 'undefined' ? globalThis : this);
