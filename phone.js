/*
 * phone.js — телефон (Android): отступы под часы и кнопки телефона, клавиатура, прокрутка мимо ползунков.
 * Страница занимает весь экран на любом Android; отступы даёт приложение (MainActivity): --safe-area-inset-* у пульта; env() — запасной путь.
 * Экраны «Музыка» и редактор открыты поверх пульта (iframe) — берут готовые числа у него; в шторке — полоса ленты (ledbar.js).
 * На компьютере не делает ничего. Подключение — сразу после host.js.
 */
(function (root) {
  'use strict';
  if (!root.Host || root.Host.kind !== 'android') return;
  const doc = root.document, h = doc.documentElement, SIDES = ['top', 'right', 'bottom', 'left'];
  h.classList.add('phone');
  let up = null;
  try { if (root.parent !== root && root.parent.document) up = root.parent; } catch (e) { up = null; }

  // --sat, --sar, --sab, --sal: наибольшее из двух источников (стили — в самих страницах)
  function insets() {
    if (!up) return;
    const cs = up.getComputedStyle(up.document.documentElement);
    SIDES.forEach((s) => { const v = cs.getPropertyValue('--sa' + s[0]).trim() || '0px', k = '--safe-area-inset-' + s; if (h.style.getPropertyValue(k) !== v) h.style.setProperty(k, v); });
  }
  if (up) {
    insets();
    const mo = new up.MutationObserver(insets); mo.observe(up.document.documentElement, { attributes: true, attributeFilter: ['style'] });
    const later = () => { insets(); root.setTimeout(insets, 350); };
    root.addEventListener('resize', later); root.addEventListener('pagehide', () => mo.disconnect());
  }

  // клавиатура открыта: нижние панели прячутся, поле видно целиком
  let tall = root.innerHeight, wide = root.innerWidth;
  const typing = () => { const a = doc.activeElement; return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|number|search|url|tel)$/.test(a.type))); };
  function kbd() {
    if (root.innerWidth !== wide) { wide = root.innerWidth; tall = root.innerHeight; }
    tall = Math.max(tall, root.innerHeight);
    const on = typing() && root.innerHeight < tall - 120;
    if (h.classList.contains('kbd') === on) return;
    h.classList.toggle('kbd', on);
    if (on) root.setTimeout(() => { if (typing()) doc.activeElement.scrollIntoView({ block: 'nearest' }); }, 60);
  }
  root.addEventListener('resize', kbd); doc.addEventListener('focusin', kbd); doc.addEventListener('focusout', () => root.setTimeout(kbd, 0));

  // палец прокручивает страницу и попал на ползунок: Chrome сдвигает его сразу по касанию. Ждём, куда пошёл палец:
  // вбок — ползунок, вверх или вниз — страница (значение прежнее, лампа не дёргается), без движения — выбор места.
  let t = null;
  const mine = (e) => t && e.isTrusted && e.target === t.r && t.dir !== 'range', stop = (e) => { e.stopImmediatePropagation(); };
  const opt = { capture: true, passive: true };
  root.addEventListener('touchstart', (e) => {
    const r = e.target; t = null;
    if (e.touches.length === 1 && r.tagName === 'INPUT' && r.type === 'range' && !r.disabled) t = { r, v: r.value, want: null, x: e.touches[0].clientX, y: e.touches[0].clientY, dir: '' };
  }, opt);
  root.addEventListener('touchmove', (e) => {
    if (!t || t.dir) return;
    const dx = Math.abs(e.touches[0].clientX - t.x), dy = Math.abs(e.touches[0].clientY - t.y);
    if (Math.max(dx, dy) >= 6) t.dir = dx > dy ? 'range' : 'page';
  }, opt);
  root.addEventListener('input', (e) => { if (mine(e)) { t.want = t.r.value; t.r.value = t.v; stop(e); } }, true);
  root.addEventListener('change', (e) => { if (mine(e)) stop(e); }, true);
  const end = (e) => {
    const q = t; if (!q || q.dir === 'range') { t = null; return; }
    if (e.type === 'touchcancel') q.dir = 'page';
    if (!q.dir && q.want != null) { q.r.value = q.want; ['input', 'change'].forEach((n) => q.r.dispatchEvent(new root.Event(n, { bubbles: true }))); }
    root.setTimeout(() => { if (t === q) t = null; }, 60);
  };
  root.addEventListener('touchend', end, opt); root.addEventListener('touchcancel', end, opt);

  // ---------- удобство: сворачивание карточек, порядок пульта, «нет контроллера», короткий ответ на нажатие ----------
  const el = (t, c, x) => { const n = doc.createElement(t); if (c) n.className = c; if (x) n.textContent = x; return n; };
  const css = el('style'); css.textContent = `
  .ph-none { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: center; background: #33260f; border: 1px solid #7a5a22; border-radius: 14px; padding: 10px 12px; margin: 0 0 12px; font-size: 14px; }
  .ph-none[hidden] { display: none; } .ph-none div { flex: 1 1 190px; min-width: 0; } .ph-none b { display: block; font-size: 16px; } .ph-none button { flex: 1 1 130px; font-weight: 600; }
  .ph-say { position: fixed; left: calc(12px + var(--sal)); right: calc(12px + var(--sar)); bottom: calc(12px + var(--sab)); z-index: 30; margin: auto; max-width: 520px; background: #2a2d33; color: #e9e9ec; border: 1px solid #4a4e57; border-radius: 12px; padding: 11px 14px; pointer-events: none; opacity: 0; transition: opacity .15s; box-shadow: 0 6px 24px #000a; } .ph-say.on { opacity: 1; } .ph-say.bad { border-color: #ff6b6b; }
  .card > h2.ph-h { display: flex; align-items: center; justify-content: space-between; min-height: 48px; margin: -10px 0 0; cursor: pointer; user-select: none; -webkit-user-select: none; } .card > h2.ph-h::after { content: '▾'; font-size: 18px; transition: transform .15s; } .card.fold > h2.ph-h::after { transform: rotate(-90deg); }
  .card.fold { padding-bottom: 4px; } .card.fold > :not(h2) { display: none !important; }`;
  doc.head.appendChild(css);

  const KEY = 'signaly-light.fold'; let folds = {};
  try { folds = JSON.parse(root.localStorage.getItem(KEY)) || {}; } catch (e) { folds = {}; }
  const nameOf = (c) => c.id || c.querySelector('h2').textContent;
  function fold(c, v, keep) {
    const g = c.querySelector('h2'); c.classList.toggle('fold', v); g.setAttribute('aria-expanded', String(!v));
    if (keep) { folds[nameOf(c)] = v; try { root.localStorage.setItem(KEY, JSON.stringify(folds)); } catch (e) { /* без памяти — откроется как обычно */ } }
    if (!v) root.dispatchEvent(new root.Event('resize'));
  }
  // открыть карточку, если программа показывает в ней что-то сама (вопрос о пакете); выбор человека не меняется
  const unfold = (id) => { const c = doc.getElementById(id); if (c && c.classList.contains('fold')) fold(c, false); };

  // пульт: частое — сверху, редкое — ниже и свёрнуто
  function pult() {
    const $ = (id) => doc.getElementById(id), body = doc.body, controls = $('controls'), card = (n) => $(n).closest('.card');
    const top = el('div', 'lock'); top.id = 'ctlTop'; top.append(card('power'), card('bri'));
    const order = [$('musCard'), $('qsCard'), top, $('scnCard'), controls, $('sndCard'), card('devs'), $('plugCard'), $('packCard'), card('steps')];
    let at = $('emBar'); order.forEach((n) => { at.after(n); at = n; });
    const shut = [card('kel'), card('fxSolid'), $('segCard'), $('ledCard'), $('sndCard'), card('devs'), $('plugCard'), $('packCard'), card('steps')];
    body.querySelectorAll('.card').forEach((c) => {
      const g = c.querySelector('h2'); if (!g || c.id === 'musCard') return;
      g.classList.add('ph-h'); g.tabIndex = 0; g.setAttribute('role', 'button');
      const k = nameOf(c); fold(c, k in folds ? folds[k] : shut.includes(c));
      const flip = () => fold(c, !c.classList.contains('fold'), true); g.onclick = flip; g.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } };
    });
  }

  // «контроллер не найден»: понятная подсказка и кнопка; короткий обрыв связи (до 4 с) не показывается
  function banner(before, fleet, finder) {
    const box = el('div', 'ph-none'), txt = el('div'), head = el('b'), hint = el('span'), btn = el('button'); txt.append(head, hint); box.append(txt, btn); box.hidden = true; box.id = 'noCtl'; before.before(box);
    let busy = false, pc = 0, gone = root.performance.now(), done = false;
    const put = (n, t) => { if (n.textContent !== t) n.textContent = t; };
    function draw() {
      const on = fleet.devices.filter((d) => d.online), sel = fleet.selOnline().length; if (sel) gone = root.performance.now();
      const late = root.performance.now() - gone > 4000; box.hidden = !!sel || !late; if (box.hidden) return;
      if (on.length) { put(head, 'Контроллер не выбран'); put(hint, 'Он на связи, но свет ему не отправляется.'); put(btn, 'Выбрать'); btn.disabled = false; return; }
      put(head, busy ? 'Ищу контроллер…' + (pc ? ' ' + pc + ' %' : '') : fleet.devices.length ? 'Нет связи с контроллером' : done ? 'Контроллер не найден' : 'Ищу контроллер…');
      put(hint, 'Проверьте: контроллер включён в розетку, телефон — в той же сети Wi-Fi.'); put(btn, busy ? 'Ищу…' : 'Искать снова'); btn.disabled = busy;
    }
    btn.onclick = () => { const on = fleet.devices.filter((d) => d.online); if (on.length) fleet.select(on[0].ip, true); else finder.find({ manual: true }); draw(); };
    finder.on((type, x) => { if (type === 'start') { busy = true; pc = 0; } if (type === 'progress') pc = Math.round(x.done / x.total * 100); if (type === 'end') { busy = false; done = true; } draw(); });
    fleet.on(() => draw()); root.setInterval(draw, 1000); draw();
  }

  // кнопка срабатывает с первого касания: пока страница катится сама, Chrome тратит касание на остановку и нажатия не присылает
  function first(b) {
    let at = null, done = -1e9;
    b.addEventListener('pointerdown', (e) => { at = e.isPrimary ? e.pointerId : null; });
    b.addEventListener('pointerup', (e) => { if (at !== e.pointerId || b.disabled) return; at = null; const r = b.getBoundingClientRect(), k = 12; if (e.clientX < r.left - k || e.clientX > r.right + k || e.clientY < r.top - k || e.clientY > r.bottom + k) return; b.click(); done = root.performance.now(); });
    root.addEventListener('click', (e) => { if (e.isTrusted && b.contains(e.target) && root.performance.now() - done < 700) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  }

  // ответ на нажатие виден сразу, где бы ни стояла страница: строка состояния пульта — внизу экрана на три секунды
  let sayBox = null, sayT = 0, tap = -1e9; root.addEventListener('pointerdown', () => { tap = root.performance.now(); }, true);
  function say(t, bad) {
    if (!t || root.performance.now() - tap > (bad ? 40000 : 5000)) return;
    if (!sayBox) { sayBox = el('div', 'ph-say'); sayBox.setAttribute('role', 'status'); doc.body.appendChild(sayBox); }
    sayBox.textContent = t; sayBox.className = 'ph-say on' + (bad ? ' bad' : ''); root.clearTimeout(sayT); sayT = root.setTimeout(() => { sayBox.className = 'ph-say'; }, bad ? 6000 : 3000);
  }
  root.Phone = { pult, fold, unfold, banner, say, first };
})(typeof globalThis !== 'undefined' ? globalThis : this);
