/*
 * models-ui.js — файлы моделей на экране: что подключено, где взять, выбрать скачанный файл, ход подключения. Общий для «Музыки» и голоса.
 * create(Host) → {available, list() (подключённые), on(f), refresh(), row(box, id, {tip, changed})}; PACKS — какие наборы есть и что они дают.
 * Подключает программа (windows/modelpack.js) или приложение (Android, ModelPack.java): собирает части, сверяет отпечатки, интернет не нужен.
 */
(function (root) {
  'use strict';
  const PAGE = 'https://github.com/smanager7777777/signaly-light/releases/tag/models-1';
  const PACKS = {
    muzyka: { name: 'Модели музыки', on: 'windows', files: ['Svet-modeli-muzyka.svetmodel'], mb: 1242, no: 'Можно разбирать треки ещё точнее (бас, малый барабан, тарелки, части песни): один раз скачать файл моделей и выбрать его здесь. Без него всё работает по-прежнему.', yes: 'Точные модели подключены.' },
    'golos-noutbuk': { name: 'Модели голоса для ноутбука', on: 'windows', files: ['Svet-modeli-golos-noutbuk-1.svetmodel', 'Svet-modeli-golos-noutbuk-2.svetmodel'], mb: 2990, no: 'Сейчас голос понимает цвета, темы, яркость, режимы и треки. С моделями голоса речь распознаётся точнее, а свободную фразу — «старый заброшенный завод» — программа сама превращает в свет.', yes: 'Модели голоса подключены: точное распознавание и умная модель.' },
    beseda: { name: 'Беседа', on: 'windows', files: ['Svet-modeli-beseda-1.svetmodel', 'Svet-modeli-beseda-2.svetmodel', 'Svet-modeli-beseda-3.svetmodel', 'Svet-modeli-beseda-4.svetmodel'], mb: 6717, no: 'Беседу уже ведёт умная модель из «Моделей голоса», если они подключены. С этим файлом помощник отвечает заметно умнее и живее и лучше понимает просьбы о свете. Нужна видеокарта с 8 ГБ памяти.', yes: 'Большая модель беседы подключена.' },
    'golos-pomoshchnik': { name: 'Голос помощника', on: 'windows', files: ['Svet-modeli-golos-pomoshchnik.svetmodel'], mb: 652, no: 'Чтобы помощник отвечал голосом, один раз скачайте файл «Голос помощника» и выберите его здесь. Свой голос (.pth и .index) подключается потом.', yes: 'Голос помощника подключён.' },
    'golos-telefon': { name: 'Модели голоса для телефона', on: 'android', files: ['Svet-modeli-golos-telefon.svetmodel'], mb: 1530, no: 'Сейчас голос понимает цвета, темы, яркость, режимы и треки. С моделями голоса речь распознаётся точнее, а свободные фразы телефон понимает и без ноутбука.', yes: 'Модели голоса подключены: точное распознавание и умная модель телефона.' },
  };
  const size = (mb) => (mb >= 1000 ? (mb / 1000).toFixed(1).replace('.', ',') + ' ГБ' : mb + ' МБ');
  function create(Host) {
    const M = Host.models || null, subs = []; let have = [], found = [], busy = null, need = {}, err = '';
    const tell = () => subs.slice().forEach((f) => f());
    async function refresh() { if (!M) return; try { have = await M.list(); } catch (e) { have = []; } try { found = M.found ? await M.found() : []; } catch (e) { found = []; } tell(); }
    async function run(fn) {
      if (busy) return null; busy = { p: 0 }; err = ''; tell(); let r = null;
      try { r = await fn((p) => { if (busy) { busy.p = p; tell(); } }); if (r) { r.done.forEach((x) => { delete need[x.id]; }); r.need.forEach((x) => { need[x.id] = x; }); } } catch (e) { err = String(e.message || e); } busy = null; await refresh(); return r;
    }
    const api = {
      available: !!M, PACKS, list: () => have.slice(), has: (id) => have.some((x) => x.id === id), on(f) { subs.push(f); }, refresh, busy: () => busy,
      row(box, id, o) {
        const p = PACKS[id]; if (!M || !p || (p.on && p.on !== Host.kind)) return; const w = document.createElement('div'); w.className = 'mpack'; w.id = 'mp-' + id; w.style.cssText = 'margin-top:10px;padding:10px;border:1px solid var(--line,#33363d);border-radius:10px;display:flex;flex-direction:column;gap:6px'; box.appendChild(w);
        const say = (t, cls) => { const d = document.createElement('div'); d.textContent = t; if (cls) d.className = cls; w.appendChild(d); return d; }, btn = (t, k, fn, on) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.dataset.mp = k; if (on) b.className = 'on'; b.style.cssText = 'width:100%;white-space:normal;height:auto;min-height:38px'; b.onclick = fn; w.appendChild(b); return b; };
        const x = have.find((q) => q.id === id), f = found.filter((q) => q.id === id && q.whole && (!x || q.v > x.v)), n = need[id], after = async (r) => { if (r && r.done.length) o.tip('Подключено: ' + r.done.map((q) => q.name).join(', ')); if (o.changed) o.changed(); };
        if (busy) { say('Подключаю и проверяю файлы… ' + Math.round(busy.p * 100) + ' %. Окно не закрывайте.'); const b = document.createElement('div'); b.style.cssText = 'height:6px;border-radius:3px;background:#0004;overflow:hidden'; const i = document.createElement('i'); i.style.cssText = 'display:block;height:100%;background:var(--acc,#ffb03a);width:' + Math.round(busy.p * 100) + '%'; b.appendChild(i); w.appendChild(b); return; }
        say(x ? '✓ ' + p.yes : p.no); if (err) say(err, 'bad'); if (n) say('Подключена не вся: нужна ещё часть ' + n.parts.join(', ') + ' из ' + n.of + '.', 'bad');
        if (f.length) btn('Подключить найденное в «Загрузках»' + (f.length > 1 ? ' (файлов: ' + f.length + ')' : ''), 'found', () => run((pr) => M.install(f.map((q) => q.path), pr)).then(after), true);
        if (!x || n || (f.length && x)) { btn('Скачать: ' + p.files.length + (p.files.length === 1 ? ' файл' : p.files.length < 5 ? ' файла' : ' файлов') + ', ' + size(p.mb), 'get', () => { if (M.page) M.page(PAGE); else root.open(PAGE, '_blank'); }); btn('Выбрать скачанные файлы…', 'pick', () => run((pr) => M.pick(pr)).then(after), !f.length && !x); }
        else btn('Убрать модели с диска', 'del', async () => { if (!root.confirm('Убрать «' + p.name + '» с диска? Скачанный файл останется, подключить можно снова.')) return; await M.remove(id); await refresh(); if (o.changed) o.changed(); });
      },
    };
    if (M && M.onDone) M.onDone((r) => { if (r.error) err = r.error; else if (r.need) r.need.forEach((x) => { need[x.id] = x; }); refresh().then(() => subs.forEach((f) => f(r))); });
    if (M && M.onProgress) M.onProgress((p) => { if (busy) { busy.p = p; tell(); } });
    return api;
  }
  root.ModelsUi = { create, PACKS, PAGE };
})(typeof globalThis !== 'undefined' ? globalThis : this);
