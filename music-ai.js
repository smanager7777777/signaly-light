/*
 * music-ai.js — нейросетевой разбор на экране «Музыка» (есть только в программе для Windows): Host.ai → windows/ai-proc.js.
 * create(Host) → null или {ready, analyze(a, {progress, cancelled}), render(box, {again, plain})}
 */
(function (root) {
  'use strict';
  function create(Host) {
    if (!Host.ai) return null;
    const st = { ok: false, why: '', info: null };
    const ready = Host.ai.info().then((i) => { st.info = i; st.ok = !i.missing.length; if (!st.ok) st.why = 'нет файлов: ' + i.missing.join(', '); return st; }, (e) => { st.why = e.message; return st; });
    return {
      ready, state: st,
      async analyze(a, o) {
        await ready; if (!st.ok) return null; // разберёт analyze.js
        const t = setInterval(() => { if (o.cancelled && o.cancelled()) Host.ai.stop(); }, 200);
        try { return await Host.ai.run({ L: a.L, R: a.R, sr: a.sr, key: a.key, name: a.name }, (p, w) => { if (o.progress) o.progress(p, w); }); } finally { clearInterval(t); }
      },
      render(box, h) {
        box.textContent = '';
        const say = (t) => { const d = document.createElement('div'); d.textContent = t; box.appendChild(d); };
        if (!st.ok) { say('Нейросетевой разбор недоступен (' + (st.why || 'не запустился') + ') — треки разбираются упрощённо.'); return; }
        const n = h.plain(); say('Разбор — нейросетью на этом компьютере, без интернета.');
        if (n) { const b = document.createElement('button'); b.textContent = 'Разобрать нейросетью ещё ' + n; b.style.cssText = 'width:100%;margin-top:6px'; b.id = 'aiAgain'; b.onclick = h.again; box.appendChild(b); }
      },
    };
  }
  root.MusicAi = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
