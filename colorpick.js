/*
 * colorpick.js — выбор цвета и свои наборы цветов, одинаковые на всех страницах (С-107).
 * Подключение: после wled.js, colors.js; window.ColorPick. ColorPick.install({sets}) — sets из colors.js; дальше любое
 * поле <input type="color"> открывает это окно вместо системного: события input (на ходу) и change (готово) — как у обычного поля.
 *   open({value, title, onInput, onDone}) — окно само по себе; back() — закрыть верхнее окно (кнопка «назад»), true — если было что закрывать
 *   panel(box, {value() → {id, c}, pick(id, c), auto, autoName, tip}) — карточки наборов и правка выбранного; manage() — то же отдельным окном
 */
(function (root) {
  'use strict';
  const C = root.Wled.color, Sets = root.Colors, el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), toHex = (h, s, v) => C.rgbToHex(C.hsvToRgb(h, s, v));
  let sets = null, stack = [];
  // готовые цвета: белые от свечи до холодного, 12 оттенков — светлее, чистые, темнее
  const KELVIN = [1900, 2200, 2700, 3000, 3500, 4000, 4500, 5500, 6500, 7500, 9000, 12000], HUES = [0, 14, 28, 42, 58, 90, 120, 158, 190, 225, 268, 315];
  const GRID = [KELVIN.map((k) => C.rgbToHex(C.kelvinToRgb(k)))].concat([[0.3, 1], [0.55, 1], [0.8, 1], [1, 1], [1, 0.7], [1, 0.42], [1, 0.2]].map(([s, v]) => HUES.map((h) => toHex(h, s, v))));
  const CSS = `
  .cpk-w { position: fixed; inset: 0; z-index: 60; background: #000b; display: flex; align-items: center; justify-content: center; padding: calc(12px + var(--sat, 0px)) calc(12px + var(--sar, 0px)) calc(12px + var(--sab, 0px)) calc(12px + var(--sal, 0px)); font: 15px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #e9e9ec; }
  .cpk { background: #1b1d21; border: 1px solid #2b2e34; border-radius: 14px; padding: 12px; width: 100%; max-width: 760px; max-height: 100%; overflow: auto; box-sizing: border-box; display: grid; gap: 10px; } .cpk.sm { max-width: 520px; } .cpk * { box-sizing: border-box; }
  .cpk button { background: #262930; color: #e9e9ec; border: 1px solid #2b2e34; border-radius: 10px; padding: 8px 12px; font: inherit; min-height: 40px; min-width: 0; cursor: pointer; margin: 0; } .cpk button.on { background: #ffb347; color: #1a1205; border-color: #ffb347; } .cpk button:focus-visible { outline: 2px solid #ffb347; outline-offset: 1px; }
  .cpk input[type=text], .cpk select { background: #0d0e10; color: #e9e9ec; border: 1px solid #2b2e34; border-radius: 9px; padding: 7px 9px; font: inherit; min-height: 40px; min-width: 0; } .cpk input.err { border-color: #ff6b6b; } .cpk input[type=range] { width: 100%; min-width: 0; accent-color: #ffb347; min-height: 28px; margin: 0; }
  .cpk-end { position: sticky; bottom: -12px; background: #1b1d21; padding: 6px 0 12px; margin-bottom: -12px; } .cpk-r { display: flex; gap: 8px; align-items: center; } .cpk-g { flex: 1 1 0; min-width: 0; } .cpk-d { color: #9a9ca3; font-size: 13px; }
  .cpk-two { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; } .cpk-tabs { display: none; gap: 5px; } .cpk-tabs button { flex: 1; }
  .cpk-sp { position: relative; touch-action: none; cursor: crosshair; border-radius: 10px; overflow: hidden; height: 190px; border: 1px solid #2b2e34; } .cpk-sp canvas { width: 100%; height: 100%; display: block; } .cpk-sp i { position: absolute; width: 24px; height: 24px; margin: -12px 0 0 -12px; border-radius: 50%; border: 3px solid #fff; box-shadow: 0 0 0 1px #000a, 0 1px 4px #000; pointer-events: none; }
  .cpk-gr { display: grid; grid-template-columns: repeat(12, 1fr); gap: 2px; } .cpk .cpk-gr button { padding: 0; min-height: 0; height: 29px; border-radius: 4px; border: 0; } .cpk .cpk-gr button.cur { outline: 3px solid #fff; outline-offset: -3px; box-shadow: inset 0 0 0 4px #000; }
  .cpk-sw { display: flex; flex-wrap: wrap; gap: 6px; } .cpk .cpk-sw button { width: 36px; min-height: 36px; padding: 0; border-radius: 9px; border: 1px solid #ffffff30; }
  .cpk-now { width: 64px; height: 40px; border-radius: 9px; border: 1px solid #2b2e34; overflow: hidden; display: flex; flex: none; } .cpk-now b { flex: 1; }
  .cpk-sets { display: grid; grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); gap: 6px; } .cpk-sets button, .cpk .cpk-sets button { padding: 4px; min-height: 0; text-align: left; border-radius: 10px; background: #262930; color: #e9e9ec; border: 1px solid #2b2e34; cursor: pointer; font: inherit; min-width: 0; } .cpk-sets button.on, .cpk .cpk-sets button.on { background: #262930; color: #e9e9ec; outline: 2px solid #ffb347; } .cpk-sets i { display: block; height: 26px; border-radius: 7px; } .cpk-sets small { display: block; font-size: 12px; line-height: 1.2; margin: 3px 2px 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cpk-ed { border: 1px solid #2b2e34; border-radius: 12px; background: #16181b; padding: 10px; margin-top: 10px; display: grid; gap: 8px; } .cpk-five { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; } .cpk-five button, .cpk .cpk-five button { padding: 0; min-height: 0; min-width: 0; background: none; border: 0; color: #9a9ca3; font-size: 11.5px; line-height: 1.2; cursor: pointer; } .cpk-five i { display: block; height: 42px; border-radius: 9px; border: 1px solid #ffffff30; margin-bottom: 3px; }
  @media (max-width: 560px) { .cpk-two { grid-template-columns: 1fr; } .cpk-tabs { display: flex; } .cpk[data-t=grad] .cpk-gr, .cpk[data-t=grid] .cpk-grad { display: none; } .cpk-sp { height: min(210px, 26vh); } .cpk { gap: 8px; } .cpk-w { align-items: flex-end; padding: calc(8px + var(--sat, 0px)) 8px calc(8px + var(--sab, 0px)); } }`;
  function css() { if (document.getElementById('cpkCss')) return; const s = el('style'); s.id = 'cpkCss'; s.textContent = CSS; document.head.appendChild(s); }
  function win(cls, close) { // окно поверх страницы; нажатие мимо, Esc и «назад» — закрыть
    css(); const w = el('div', 'cpk-w'), b = el('div', 'cpk ' + cls); w.appendChild(b); document.body.appendChild(w); const q = { w, close: () => { stack = stack.filter((x) => x !== q); w.remove(); if (close) close(); } }; stack.push(q); let down = null; w.addEventListener('pointerdown', (e) => { down = e.target; }); w.addEventListener('click', (e) => { if (e.target === w && down === w) q.close(); }); return { box: b, close: q.close };
  }
  const back = () => { const q = stack[stack.length - 1]; if (!q) return false; q.close(); return true; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stack.length) { e.stopPropagation(); back(); } }, true);
  const paint = (n, c) => { n.style.background = c; n.title = c; n.setAttribute('aria-label', 'Цвет ' + c); return n; }, strip = (c) => 'linear-gradient(90deg,' + c.slice(1).join(',') + ')';

  function open(o) {
    let hex = Sets.hex(o.value) || '#FFFFFF', was = hex, done = false, hsv = C.rgbToHsv(C.hexToRgb(hex)), raf = 0;
    const { box, close } = win('', () => { if (done) return; done = true; if (hex !== was && sets) sets.use(hex); if (o.onDone) o.onDone(hex); });
    box.dataset.t = root.__cpkTab || 'grad'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Выбор цвета');
    const top = el('div', 'cpk-r'), now = el('div', 'cpk-now'), n0 = el('b'), n1 = el('b'), inp = el('input'), ok = el('button', 'on', 'Готово'), no = el('button', '', 'Отмена'); now.append(n0, n1); now.title = 'Было и стало'; n0.style.background = was;
    inp.type = 'text'; inp.maxLength = 7; inp.style.width = '96px'; inp.setAttribute('aria-label', 'Код цвета'); inp.spellcheck = false; ok.id = 'cpkOk'; no.id = 'cpkNo'; top.append(el('b', 'cpk-g', o.title || 'Цвет'), now, inp); box.appendChild(top);
    const tabs = el('div', 'cpk-tabs'); [['grad', 'Градиент'], ['grid', 'Сетка']].forEach(([k, t]) => { const b = el('button', box.dataset.t === k ? 'on' : '', t); b.dataset.t = k; b.onclick = () => { root.__cpkTab = box.dataset.t = k; [...tabs.children].forEach((x) => x.classList.toggle('on', x === b)); draw(); }; tabs.appendChild(b); }); box.appendChild(tabs);
    const two = el('div', 'cpk-two'), grad = el('div', 'cpk-grad'), sp = el('div', 'cpk-sp'), cv = el('canvas'), mk = el('i'), gr = el('div', 'cpk-gr'); sp.append(cv, mk); grad.appendChild(sp);
    const sl = (t, k) => { const r = el('label', 'cpk-r cpk-d'), i = el('input'); i.type = 'range'; i.min = 0; i.max = 100; i.oninput = () => { hsv[k] = i.value / 100; set(toHex(hsv.h, hsv.s, hsv.v), true); }; const s = el('span', '', t); s.style.minWidth = '92px'; r.append(s, i); grad.appendChild(r); return i; }, iS = sl('Насыщенность', 's'), iV = sl('Яркость', 'v');
    GRID.forEach((row) => row.forEach((c) => { const b = paint(el('button'), c); b.dataset.c = c; b.onclick = () => set(c); gr.appendChild(b); })); two.append(grad, gr); box.appendChild(two);
    if (sets) {
      const rc = sets.recent(); if (rc.length) { box.appendChild(el('div', 'cpk-d', 'Последние')); const l = el('div', 'cpk-sw'); l.id = 'cpkRecent'; rc.forEach((c) => { const b = paint(el('button'), c); b.onclick = () => set(c); l.appendChild(b); }); box.appendChild(l); }
      if (!o.noSets) { const r = el('div', 'cpk-r'), s = el('select'), l = el('div', 'cpk-sw'), fill = () => { l.textContent = ''; const q = sets.get(s.value); if (q) q.c.forEach((c) => { const b = paint(el('button'), c); b.onclick = () => set(c); l.appendChild(b); }); }; s.id = 'cpkSet'; s.setAttribute('aria-label', 'Набор цветов'); s.style.cssText = 'flex:1 1 130px;max-width:220px'; const opts = () => { const v = s.value || root.__cpkSet || 'ember'; s.textContent = ''; sets.list().forEach((q) => { const p = el('option', '', q.name); p.value = q.id; s.appendChild(p); }); s.value = sets.get(v) ? v : 'ember'; fill(); }; s.onchange = () => { root.__cpkSet = s.value; fill(); }; opts(); r.style.flexWrap = 'wrap'; const m = el('button', '', 'Наборы…'); m.id = 'cpkSets'; m.onclick = () => manage(opts); r.append(el('span', 'cpk-d', 'Из набора'), s, l, m); box.appendChild(r); }
    }
    const end = el('div', 'cpk-r cpk-end'); end.append(el('span', 'cpk-g'), no, ok); box.appendChild(end);
    ok.onclick = close; no.onclick = () => { set(was); if (o.onInput) o.onInput(was); close(); };
    function draw() { const w = sp.clientWidth, h = sp.clientHeight; if (!w) return; if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; const x = cv.getContext('2d'), a = x.createLinearGradient(0, 0, w, 0); for (let i = 0; i <= 6; i++) a.addColorStop(i / 6, toHex(i * 60 % 360, 1, 1)); x.fillStyle = a; x.fillRect(0, 0, w, h); const b = x.createLinearGradient(0, 0, 0, h); b.addColorStop(0, '#fff'); b.addColorStop(0.5, '#fff0'); b.addColorStop(0.5, '#0000'); b.addColorStop(1, '#000'); x.fillStyle = b; x.fillRect(0, 0, w, h); } mk.style.left = hsv.h / 360 * 100 + '%'; mk.style.top = clamp(hsv.s * 50 + (1 - hsv.v) * 50, 0, 100) + '%'; mk.style.background = hex; }
    function show() { n1.style.background = hex; if (document.activeElement !== inp) { inp.value = hex; inp.classList.remove('err'); } iS.value = Math.round(hsv.s * 100); iV.value = Math.round(hsv.v * 100); [...gr.children].forEach((b) => b.classList.toggle('cur', b.dataset.c === hex)); draw(); }
    function set(c, keep) { hex = c; if (!keep) { const q = C.rgbToHsv(C.hexToRgb(c)); if (!q.s || !q.v) q.h = hsv.h; hsv = q; } show(); if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!done && o.onInput) o.onInput(hex); }); }
    const at = (e) => { const r = sp.getBoundingClientRect(), x = clamp((e.clientX - r.left) / r.width, 0, 1), y = clamp((e.clientY - r.top) / r.height, 0, 1); hsv = { h: Math.min(359.9, x * 360), s: Math.min(1, y * 2), v: y <= 0.5 ? 1 : 2 - 2 * y }; set(toHex(hsv.h, hsv.s, hsv.v), true); };
    sp.addEventListener('pointerdown', (e) => { sp.setPointerCapture(e.pointerId); at(e); }); sp.addEventListener('pointermove', (e) => { if (sp.hasPointerCapture(e.pointerId)) at(e); });
    inp.oninput = () => { const q = /^#?[0-9a-f]{6}$/i.test(inp.value.trim()) && C.hexToRgb(inp.value); inp.classList.toggle('err', !q); if (q) set(C.rgbToHex(q)); }; inp.onkeydown = (e) => { if (e.key === 'Enter') close(); };
    show(); requestAnimationFrame(show); return { close, set };
  }

  // ---------- наборы: карточки, название, пять цветов ----------
  function panel(box, o) {
    css(); const tip = o.tip || (() => {}); let sure = 0;
    function draw() {
      const v = o.value() || {}, g = el('div', 'cpk-sets'); box.textContent = '';
      const card = (id, name, c, on) => { const b = el('button', on ? 'on' : ''), i = el('i'); i.style.background = c ? strip(c) : 'conic-gradient(#f55,#fd5,#5f8,#5cf,#a5f,#f55)'; b.append(i, el('small', '', name)); b.title = name; b.dataset.pal = id; b.onclick = () => { o.pick(id, c); draw(); }; g.appendChild(b); };
      if (o.auto) card('auto', o.autoName || 'Сама', null, v.id === 'auto'); sets.list().forEach((s) => card(s.id, s.name, s.c, v.id === s.id)); if (!v.id && v.c) card('', 'Без названия', v.c, true);
      const nw = el('button', ''), pl = el('i', '', '＋'); pl.style.cssText = 'text-align:center;font-style:normal;line-height:26px;background:#1b1d21'; nw.append(pl, el('small', '', 'Новый набор')); nw.dataset.pal = 'new'; nw.onclick = () => { const s = sets.add('', v.c); o.pick(s.id, s.c); draw(); const n = box.querySelector('.cpk-nm'); if (n) { n.focus(); n.select(); } }; g.appendChild(nw); box.appendChild(g);
      const q = v.id && v.id !== 'auto' ? sets.get(v.id) : !v.id && v.c ? { id: '', name: '', c: v.c } : null; if (!q) return;
      const e = el('div', 'cpk-ed'), h = el('div', 'cpk-r'), five = el('div', 'cpk-five'); h.style.flexWrap = 'wrap';
      if (q.ready) { const b = el('button', '', 'Копия — чтобы менять'); b.dataset.act = 'copy'; b.onclick = () => copy(q); h.append(el('b', 'cpk-g', q.name), b); }
      else if (!q.id) { const b = el('button', 'on', 'Сохранить как набор'); b.dataset.act = 'keep'; b.onclick = () => { const s = sets.add('Свои цвета', q.c); o.pick(s.id, s.c); draw(); }; h.append(el('span', 'cpk-g cpk-d', 'Цвета без набора'), b); }
      else {
        const n = el('input', 'cpk-g cpk-nm'), cp = el('button', '', 'Копия'), dl = el('button', '', 'Удалить'); n.type = 'text'; n.maxLength = 40; n.value = q.name; n.setAttribute('aria-label', 'Название набора'); n.style.flex = '1 1 130px'; n.onchange = () => { if (!n.value.trim() || !sets.save({ id: q.id, name: n.value.trim() })) n.value = q.name; draw(); }; n.onkeydown = (x) => { if (x.key === 'Enter') n.blur(); };
        cp.dataset.act = 'copy'; cp.onclick = () => copy(q); dl.dataset.act = 'del'; dl.onclick = () => { if (Date.now() - sure > 3000) { sure = Date.now(); dl.textContent = 'Удалить?'; setTimeout(() => { if (dl.isConnected) dl.textContent = 'Удалить'; }, 3000); return; } sure = 0; sets.remove(q.id); if (o.removed) o.removed(q.id, q.c); else o.pick(o.auto ? 'auto' : 'ember', null); tip('Набор «' + q.name + '» удалён'); draw(); }; h.append(n, cp, dl);
      }
      q.c.forEach((c, i) => { const b = el('button'), k = el('i'); k.style.background = c; b.append(k, Sets.ROLES[i]); b.title = c; b.dataset.role = i; b.onclick = () => edit(q, i); five.appendChild(b); }); e.append(h, five); box.appendChild(e);
    }
    function copy(q) { const s = sets.copy(q.id); o.pick(s.id, s.c); tip('Сделана копия «' + s.name + '»'); draw(); return s; }
    function edit(q, i) { // цвет набора: готовый — сначала своя копия
      if (q.ready) { q = copy(q); } const c = q.c.slice();
      open({ value: c[i], title: Sets.ROLES[i], onInput: (h) => { c[i] = h; const s = q.id ? sets.save({ id: q.id, c: c.slice() }) : null; o.pick(q.id, s ? s.c : c.slice(), true); const k = box.querySelector('[data-role="' + i + '"] i'); if (k) k.style.background = h; }, onDone: (h) => { c[i] = h; if (q.id) sets.save({ id: q.id, c: c.slice() }); o.pick(q.id, c.slice()); draw(); } });
    }
    draw(); return { draw };
  }
  function manage(done) { const { box, close } = win('sm', done); let id = root.__cpkSet || 'ember'; const h = el('div', 'cpk-r'), x = el('button', 'on', 'Готово'), b = el('div'); x.id = 'cpkSetsOk'; x.onclick = close; h.append(el('b', 'cpk-g', 'Наборы цветов'), x); box.append(h, el('div', 'cpk-d', 'Общие для музыки, пульта и редактора.'), b); panel(b, { value: () => ({ id: sets.get(id) ? id : 'ember' }), pick: (v) => { id = v; root.__cpkSet = v; } }); }

  function install(o) {
    sets = o.sets; css();
    document.addEventListener('click', (e) => { // поле цвета — своим окном вместо системного
      const i = e.target && e.target.closest ? e.target.closest('input[type=color]') : null; if (!i || i.disabled) return; e.preventDefault();
      const lb = i.title || (i.labels && i.labels[0] && i.labels[0].textContent.trim()) || i.getAttribute('aria-label') || 'Цвет', fire = (t, v) => { i.value = v.toLowerCase(); i.dispatchEvent(new Event(t, { bubbles: true })); };
      open({ value: i.value, title: lb.length > 46 ? 'Цвет' : lb, onInput: (v) => fire('input', v), onDone: (v) => { if (i.value.toUpperCase() !== v) fire('input', v); fire('change', v); } });
    }, true);
  }
  root.ColorPick = { install, open, panel, manage, back, get isOpen() { return stack.length > 0; }, GRID };
})(typeof globalThis !== 'undefined' ? globalThis : this);
