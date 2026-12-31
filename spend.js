/*
 * spend.js — «Сколько тратит программа» на экране «Музыка» (компьютер): замеры по кнопке и отчёт, который можно скопировать (С-190). Считает windows/spend.js.
 * create({Host, box, tip, state() → [что сейчас происходит словами], voice — speak.js}) → {draw(), rows, report()}
 * «Измерить сейчас» — через пять секунд, чтобы успеть спрятать окна. «Измерить по очереди» — как сейчас, окна свёрнуты, модель беседы: загрузка, в памяти, ответ; голос.
 */
(function (root) {
  'use strict';
  const nap = (ms) => new Promise((r) => { setTimeout(r, ms); }), num = (v, d) => (v == null ? '—' : v.toFixed(d == null ? 1 : d).replace(/\.0$/, '').replace('.', ',')), gb = (mb) => (mb >= 1024 ? num(mb / 1024) + ' ГБ' : Math.round(mb) + ' МБ');
  // одна строка замера — и на экране, и в отчёте
  const line = (r) => r.name + ': процессор ' + num(r.cpu) + ' %, память ' + gb(r.mem) + (r.gpu ? ', видеокарта ' + (r.gpu.w == null ? '' : num(r.gpu.w) + ' Вт, ') + num(r.gpu.use, 0) + ' %, видеопамять занята ' + gb(r.gpu.mem) + ' из ' + gb(r.gpu.all) : '') + (r.bat && r.bat.on ? ', весь ноутбук от батареи ' + num(r.bat.w) + ' Вт' : '') + (r.more ? ' (' + r.more + ')' : '') + '.';
  const full = (r) => line(r) + '\n   ' + r.rows.filter((x) => x.cpu >= 0.1 || x.mem >= 20).map((x) => x.name + ' ' + num(x.cpu) + ' % ' + gb(x.mem)).join('; ');
  function create(o) {
    const { Host, box, tip } = o, S = Host.spend, st = { busy: '', rows: [], err: '' }, el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    const report = () => 'Сколько тратит «Свет» ' + (Host.version || '') + (st.cpu ? ', ' + st.cpu : '') + '\n' + st.rows.map(full).join('\n');
    const one = async (name, ms, fn) => { st.busy = name; draw(); const job = fn ? fn() : null, r = await S('measure', ms); let more = ''; if (job) more = await job; if (r.cpuName) st.cpu = r.cpuName; const row = Object.assign({ name: name.charAt(0).toUpperCase() + name.slice(1), more }, r); st.rows.push(row); if (st.rows.length > 24) st.rows.shift(); draw(); return row; };
    const work = async (fn) => { if (st.busy) return; st.err = ''; try { await fn(); } catch (e) { st.err = e.message || String(e); } st.busy = ''; draw(); };
    const now = () => { const w = root.__seen && !root.__seen() ? ['окна спрятаны'] : []; return o.state().concat(w).join(', '); };
    const go = () => work(async () => { for (let k = 5; k; k--) { st.busy = 'через ' + k + ' с — можно спрятать окна или ничего не трогать'; draw(); await nap(1000); } const name = now(); await one(name, 20000); });
    const all = () => work(async () => {
      await one(now(), 15000); await S('min', true); try { await nap(1500); await one(o.state().concat('окна свёрнуты').join(', '), 15000); } finally { await S('min', false); }
      const i = await S('models'); if (i.llm) { st.busy = 'модель беседы загружается'; draw(); const t = await S('load'); await one('модель беседы в памяти, молчит', 10000, async () => 'загрузка — ' + num(t.ms / 1000) + ' с, ' + t.model); await one('беседа отвечает', 8000, async () => { const a = await S('ask'); return 'ответ за ' + num(a.ms / 1000) + ' с, ' + num(a.tps) + ' слов-кусочков в секунду'; }); }
      if (i.say && o.voice) await one('ответ голосом', 10000, async () => { const t = Date.now(); await o.voice.say('Так я говорю, пока программа меряет, сколько это стоит. Ещё одно предложение, чтобы успеть.', { test: true, lamp: false }); return 'первый звук — через ' + num((Date.now() - t) / 1000) + ' с'; });
    });
    function draw() {
      if (!S) return; box.textContent = ''; box.appendChild(el('h2', '', 'Сколько тратит программа')); box.appendChild(el('div', 'dim', 'Процессор, память и видеокарта «Света» прямо сейчас. Ватты всего ноутбука видны, когда он работает от батареи.'));
      const r = el('div', 'row wrap'); r.style.marginTop = '6px'; const btn = (id, t, fn, on) => { const b = el('button', on ? 'on' : '', t); b.type = 'button'; b.id = id; b.style.flex = '1 1 140px'; b.disabled = !!st.busy; b.onclick = fn; r.appendChild(b); }; btn('spNow', 'Измерить сейчас', go); btn('spAll', 'Измерить по очереди', all); if (st.rows.length) btn('spRepC', 'Скопировать отчёт', () => { const t = report(); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => tip('Отчёт скопирован — вставьте его в сообщение'), () => tip(t)); }, true); box.appendChild(r);
      if (st.busy) { const b = el('div', '', 'Меряю: ' + st.busy + '…'); b.id = 'spBusy'; box.appendChild(b); } if (st.err) box.appendChild(el('div', 'bad', st.err)); if (st.rows.length) { const l = el('div'); l.id = 'spRows'; l.style.cssText = 'display:grid;gap:4px;margin-top:6px;overflow-wrap:anywhere'; st.rows.slice(-8).forEach((x) => l.appendChild(el('div', '', line(x)))); box.appendChild(l); }
    }
    draw(); return { draw, report, get rows() { return st.rows; }, state: st };
  }
  root.Spend = { create, line, full }; if (typeof module !== 'undefined' && module.exports) module.exports = root.Spend;
})(typeof globalThis !== 'undefined' ? globalThis : this);
