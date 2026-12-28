/*
 * phone.js — телефон (Android): отступы под часы и кнопки телефона, клавиатура, прокрутка мимо ползунков.
 * Отступы даёт Android (Capacitor SystemBars, «css»): --safe-area-inset-* у пульта; env() — запасной путь.
 * Экраны «Музыка» и редактор открыты поверх пульта (iframe) — берут готовые числа у него.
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
})(typeof globalThis !== 'undefined' ? globalThis : this);
