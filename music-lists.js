/*
 * music-lists.js — «Музыка»: плейлисты на экране (раздел «Треки») и очередь (раздел «Играть»). Данные и порядок — musiclib.js.
 * create({$, el, lib, UI, saveUI, tip, fmt, dialog, open(key, play), cur(), live(), jobOf(key), remove(key), left()}) → {render, sync, queue, play(список, трек), list}
 *   UI.view — какой плейлист на экране, UI.from — из какого играем ('' — вся музыка), UI.order — 'seq' | 'loop' | 'shuffle'
 */
(function (root) {
  'use strict';
  const ORDER = { seq: 'по порядку', loop: 'по кругу', shuffle: 'случайно' };
  const clean = (n) => String(n).replace(/\.[a-z0-9]{2,5}$/i, '');
  function create(o) {
    const { $, el, lib, UI, saveUI, tip, fmt } = o, queue = root.MusicLib.createQueue();
    UI.view = UI.view || ''; UI.from = UI.from || ''; if (!ORDER[UI.order]) UI.order = 'seq';
    const has = (id) => !id || !!lib.list(id), name = (id) => (id ? (lib.list(id) || {}).name : 'Вся музыка');
    function sync() { // список, порядок или треки изменились — очередь подстроилась; играющий трек остаётся
      if (!has(UI.view)) UI.view = ''; if (!has(UI.from)) UI.from = '';
      queue.set(lib.keysOf(UI.from), UI.order); const c = o.cur(); if (c) queue.at(c);
    }
    function play(id, key) { if (id != null && UI.from !== id) { UI.from = id; saveUI(); } sync(); const k = key || (UI.order === 'shuffle' ? queue.next() : lib.keysOf(UI.from)[0]); if (k) o.open(k, true); else tip('В этом плейлисте пусто', true); render(); }

    // ---------- раздел «Треки» ----------
    let drag = null;
    function chips() {
      const box = $('plTabs'); box.textContent = ''; const add = (id, t, n) => { const b = el('button', UI.view === id ? 'on' : '', t + ' · ' + n); b.dataset.list = id; b.onclick = () => { UI.view = id; saveUI(); render(); }; box.appendChild(b); };
      add('', 'Вся музыка', lib.tracks.length); lib.lists.forEach((l) => add(l.id, l.name, lib.keysOf(l.id).length));
      const b = el('button', '', '+ Плейлист'); b.id = 'plNew'; b.onclick = () => { UI.view = lib.addList('').id; saveUI(); render(); const n = $('plName'); n.focus(); n.select(); }; box.appendChild(b);
    }
    function row(key, i, mine) {
      const t = lib.track(key), c = o.cur(), j = o.jobOf(key), r = el('div', 'tr' + (c === key && !o.live() ? ' cur' : '')), g = el('button', 'g', '⠿'), b = el('button', 'n'), p = el('button', 'x', '＋'), x = el('button', 'x', '✕'), bar = el('i'); r.dataset.key = key;
      b.appendChild(el('span', '', clean(t.name)));
      const s = t.sum, sub = j ? j.text : t.bad ? 'не разобран: ' + t.bad : s ? fmt(t.len) + ' · ' + s.bpm + ' уд/мин · частей ' + s.parts + (t.engine !== 'ai' ? (root.Host.kind === 'android' ? ' · разобрал телефон, грубее' + (o.late(key) ? ' · ноутбук ещё доделывает' : '') : ' · без нейросети') : t.ev < root.MusicAi.EV ? ' · нейросеть, прежний разбор' : ' · нейросеть') : 'не разобран';
      const sp = el('span', 'dim' + (t.bad && !j ? ' bad' : ''), sub); b.appendChild(sp); b.title = t.name; b.onclick = () => play(UI.view, key);
      if (j) { if (j.now) bar.style.width = Math.round((j.p || 0) * 100) + '%'; j.bar = bar; j.txt = sp; }
      g.title = 'Потянуть — изменить порядок (или стрелками вверх и вниз)'; g.setAttribute('aria-label', 'Порядок: ' + clean(t.name));
      g.onkeydown = (e) => { const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0; if (!d) return; e.preventDefault(); if (i + d < 0 || i + d >= mine.length) return; lib.listMove(UI.view, i, i + d); sync(); render(); const n = $('list').children[i + d]; if (n) n.querySelector('.g').focus(); };
      g.onpointerdown = (e) => { if (e.button) return; e.preventDefault(); drag = { from: i, to: i, r, id: e.pointerId }; r.classList.add('drag'); root.addEventListener('pointermove', move); root.addEventListener('pointerup', end); root.addEventListener('pointercancel', end); };
      // слушает окно, а не ручка: строка переезжает в списке, и палец «теряет» её
      const move = (e) => {
        if (!drag || drag.r !== r || e.pointerId !== drag.id) return; const l = [...$('list').children], y = e.clientY; let to = l.indexOf(r);
        l.forEach((q, k) => { if (q === r) return; const a = q.getBoundingClientRect(), m = a.top + a.height / 2; if (k < to && y < m) to = Math.min(to, k); else if (k > to && y > m) to = k; });
        if (to !== l.indexOf(r)) { const ref = l[to]; if (to > l.indexOf(r)) ref.after(r); else ref.before(r); drag.to = to; }
        const box = $('side'), z = box.scrollHeight > box.clientHeight + 4 && getComputedStyle(box).overflowY !== 'visible' ? box : document.scrollingElement; if (y < 110) z.scrollBy(0, -12); else if (y > innerHeight - 150) z.scrollBy(0, 12);
      };
      const end = (e) => { if (!drag || drag.r !== r || e.pointerId !== drag.id) return; root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', end); root.removeEventListener('pointercancel', end); const d = drag; drag = null; r.classList.remove('drag'); if (d.to !== d.from) { lib.listMove(UI.view, d.from, d.to); sync(); } render(); };
      p.title = 'В плейлисты…'; p.setAttribute('aria-label', 'В плейлисты: ' + clean(t.name)); p.onclick = () => into(key);
      if (UI.view) { x.title = 'Убрать из плейлиста (трек останется в программе)'; x.onclick = () => { lib.listDrop(UI.view, key); sync(); render(); tip('Убрано из «' + name(UI.view) + '» — трек остался во «Всей музыке»'); }; }
      else { x.title = 'Удалить трек из программы'; x.onclick = async () => { if (x.dataset.sure !== '1') { x.dataset.sure = '1'; x.textContent = 'Удалить?'; setTimeout(() => { x.dataset.sure = ''; x.textContent = '✕'; }, 3000); return; } await o.remove(key); }; }
      if (j && o.cancel) { p.className = 'stop'; p.textContent = 'Отменить'; p.title = 'Отменить разбор'; p.setAttribute('aria-label', 'Отменить разбор: ' + clean(t.name)); p.onclick = () => o.cancel(key); x.style.display = 'none'; }
      r.append(g, b, p, x, bar); return r;
    }
    // трек — в какие плейлисты
    function into(key) {
      o.dialog('«' + clean(lib.track(key).name) + '» — в плейлистах', (box, again) => {
        lib.lists.forEach((l) => { const a = el('label', 'row pick'), c = el('input'); c.type = 'checkbox'; c.checked = l.keys.includes(key); c.onchange = () => { if (c.checked) lib.listAdd(l.id, [key]); else lib.listDrop(l.id, key); sync(); render(); }; a.append(c, l.name); box.appendChild(a); });
        const b = el('button', '', '+ Новый плейлист с этим треком'); b.id = 'intoNew'; b.style.width = '100%'; b.onclick = () => { const l = lib.addList('', [key]); sync(); render(); again(); tip('Создан «' + l.name + '» — переименуйте его в «Треках»'); }; box.appendChild(b);
      });
    }
    // плейлист — какие треки
    function pick(id) {
      o.dialog('Треки в «' + name(id) + '»', (box) => {
        const q = el('input'); q.type = 'text'; q.placeholder = 'Найти…'; q.setAttribute('aria-label', 'Найти трек'); q.style.width = '100%'; if (lib.tracks.length > 8) box.appendChild(q); const l = el('div', 'picks'); box.appendChild(l);
        const draw = () => { l.textContent = ''; const f = q.value.trim().toLowerCase(), inL = lib.list(id).keys; lib.tracks.filter((t) => !f || t.name.toLowerCase().includes(f)).forEach((t) => { const a = el('label', 'row pick'), c = el('input'); c.type = 'checkbox'; c.checked = inL.includes(t.key); c.onchange = () => { if (c.checked) lib.listAdd(id, [t.key]); else lib.listDrop(id, t.key); sync(); render(); }; a.append(c, clean(t.name)); l.appendChild(a); }); }; q.oninput = draw; draw();
      });
    }
    function render() {
      if (drag) return; if (!has(UI.view)) UI.view = ''; chips(); const id = UI.view, keys = lib.keysOf(id), box = $('list'); box.textContent = '';
      $('plHead').style.display = id ? '' : 'none'; if (id && document.activeElement !== $('plName')) $('plName').value = name(id); $('plPick').style.display = id && lib.tracks.length ? '' : 'none'; $('plPlay').disabled = !keys.length;
      keys.forEach((k, i) => box.appendChild(row(k, i, keys))); const q = o.left();
      $('qmsg').textContent = q ? 'Осталось разобрать: ' + q : keys.length ? '' : id ? 'В плейлисте пока пусто: «Выбрать треки…» — из всей музыки, «+ Музыка…» — новые файлы.' : 'Список пуст';
      const w = $('packWhat'), v = w.value; w.textContent = ''; [{ id: '', name: 'вся музыка и все плейлисты' }].concat(lib.lists).forEach((l) => { const p = el('option', '', l.id ? 'плейлист «' + l.name + '»' : l.name); p.value = l.id; w.appendChild(p); }); w.value = has(v) ? v : ''; w.style.display = lib.lists.length ? '' : 'none';
      renderQueue();
    }
    // ---------- раздел «Играть»: плейлист и что дальше ----------
    let qAll = false;
    function renderQueue() {
      const s = $('plSel'), c = o.cur(); s.textContent = ''; [{ id: '', name: 'Вся музыка' }].concat(lib.lists).forEach((l) => { const p = el('option', '', l.name + ' · ' + lib.keysOf(l.id).length); p.value = l.id; s.appendChild(p); }); s.value = UI.from;
      document.querySelectorAll('#order button').forEach((b) => b.classList.toggle('on', b.dataset.order === UI.order)); const box = $('queue'); box.textContent = ''; const keys = lib.keysOf(UI.from);
      // телефон: рядом с играющим — восемь треков, весь список — кнопкой (одна прокрутка на экран)
      const phone = root.Host.kind === 'android' && !qAll && keys.length > 9, from = phone ? Math.min(Math.max(0, keys.indexOf(c) - 1), keys.length - 8) : 0, show = phone ? keys.slice(from, from + 8) : keys;
      show.forEach((k) => { const t = lib.track(k), b = el('button', k === c && !o.live() ? 'cur' : ''); b.append(el('span', '', clean(t.name)), el('small', '', t.len ? fmt(t.len) : '')); b.onclick = () => play(UI.from, k); box.appendChild(b); });
      if (phone) { const b = el('button', '', 'Показать все треки: ' + keys.length); b.onclick = () => { qAll = true; renderQueue(); }; box.appendChild(b); }
      $('qBox').style.display = lib.tracks.length ? '' : 'none'; const at = box.querySelector('.cur'); if (at) box.scrollTop = Math.max(0, at.offsetTop - box.offsetTop - 60); next();
    }
    function next() { const c = o.cur(), k = UI.auto && !o.live() && c ? queue.next() : null, t = k && lib.track(k); $('nextUp').textContent = t ? 'Дальше: ' + clean(t.name) : ''; }

    Object.keys(ORDER).forEach((k) => { const b = el('button', '', ORDER[k]); b.dataset.order = k; b.onclick = () => { UI.order = k; saveUI(); sync(); renderQueue(); }; $('order').appendChild(b); });
    $('plSel').onchange = () => { UI.from = $('plSel').value; saveUI(); sync(); renderQueue(); };
    $('plName').onchange = () => { if (!UI.view) return; if (!lib.renameList(UI.view, $('plName').value)) $('plName').value = name(UI.view); render(); }; $('plName').onkeydown = (e) => { if (e.key === 'Enter') $('plName').blur(); };
    $('plDel').onclick = () => { const b = $('plDel'); if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Удалить плейлист?'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Удалить'; }, 3000); return; } const n = name(UI.view); lib.removeList(UI.view); b.dataset.sure = ''; b.textContent = 'Удалить'; UI.view = ''; saveUI(); sync(); render(); tip('Плейлист «' + n + '» удалён, треки остались'); };
    $('plPick').onclick = () => pick(UI.view); $('plPlay').onclick = () => play(UI.view);
    return { render, renderQueue, next, sync, queue, play, get view() { return UI.view; } };
  }
  root.MusicLists = { create, ORDER, clean };
})(typeof globalThis !== 'undefined' ? globalThis : this);
