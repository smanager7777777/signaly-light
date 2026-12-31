/*
 * music-pc.js — «Музыка» на телефоне: трек разбирает ноутбук (Свет-13). Есть только в приложении Android.
 * Телефон держит список «что разобрать» (плагин music → MusicLink.java); ноутбук подключается сам (windows/jobs.js), забирает файл, приносит партитуру.
 * Новый трек телефон разбирает и сам, сразу и грубее (music-ui.js, enqueue), — играть можно почти без ожидания; результат ноутбука, когда придёт, заменит его, хоть посреди игры (правки остаются).
 * Ноутбука нет — трек ждёт его в этом же списке (late: ждёт или доделывается молча) и уходит сам, когда ноутбук появится.
 *
 * create({Host, lib, LS, lengthOf(blob) → мс, tip, change(), local(key) — разобрать здесь, back() — ноутбук появился, got(key) — партитура на месте, cur() → key})
 *   → {ready, on, name, ev(), take(key, first) → взял ли; нет связи — запомнит трек без разбора, job(key), late(key), cancel(key), cancelAll(), count, stale() → [трек], render(box)}
 */
(function (root) {
  'use strict';
  const LONG = 15 * 60000, PART = 768 * 1024;
  const many = (n) => (n % 10 === 1 && n % 100 !== 11 ? ' трек' : n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20) ? ' трека' : ' треков');
  function create(o) {
    const { Host, lib, LS } = o, P = Host.native; if (Host.kind !== 'android' || !P || !P.music) return null;
    const T = Object.assign({ give: 60000, bye: 3000, look: 2000 }, root.__pcTimes);
    let me = LS.get('music.me', ''); if (!me) LS.set('music.me', me = 'tel-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36));
    const wants = new Map(); let on = false, st = null, lost = Date.now(), byeAt = 0, feeding = '', looking = false, again = false, sent = '', drawn = '';
    (LS.get('music.pc', []) || []).forEach((w) => { if (w && typeof w.key === 'string' && lib.track(w.key)) wants.set(w.key, { key: w.key, got: !!w.got, late: !!w.late, f: 0, size: 0, bad: 0, old: false }); });
    const pc = () => (st && st.pc) || {}, ready = () => on && pc().ev > 0, name = () => 'Ноутбук' + (pc().name ? ' «' + pc().name + '»' : ''), jobOf = (key) => (st && st.jobs && st.jobs[key]) || null;
    const call = (cmd, a) => P.music(Object.assign({ cmd }, a || {}));
    const scored = (key) => { const t = lib.track(key); return !!(t && t.sum && !t.bad); };

    // список — ноутбуку (и в память: приложение могут закрыть)
    function push() {
      LS.set('music.pc', [...wants.values()].map((w) => ({ key: w.key, got: w.got, late: w.late })));
      const s = JSON.stringify({ id: me, name: Host.name || 'телефон', list: [...wants.values()].map((w) => ({ key: w.key, name: (lib.track(w.key) || {}).name || 'трек', size: w.size, f: w.f })) });
      if (s !== sent) { sent = s; call('want', { want: s }).then(apply, () => { sent = ''; }); }
    }
    function forget(w) { if (wants.get(w.key) === w) wants.delete(w.key); if (w.f || feeding === w.key) call('drop', { key: w.key }).catch(() => {}); push(); }
    function here(w, why) { forget(w); if (why) o.tip(name() + ' не справился: ' + why + (scored(w.key) ? '' : ' — телефон разбирает сам'), true); if (!scored(w.key)) o.local(w.key); o.change(); }

    // файл — в приложение, оттуда его заберёт ноутбук; по одному, чтобы не держать копию всей музыки
    async function feed(w) {
      if (feeding) return; feeding = w.key;
      try {
        const blob = await lib.audio(w.key); if (!blob) { here(w, 'самого файла на телефоне нет'); return; }
        if (await o.lengthOf(blob) > LONG) { here(w, ''); return; } // длинный микс нейросеть не берёт и на ноутбуке
        for (let i = 0; i < blob.size; i += PART) { if (wants.get(w.key) !== w) return; await call('part', { key: w.key, data: Host.b64(new Uint8Array(await blob.slice(i, i + PART).arrayBuffer())), first: i === 0, last: i + PART >= blob.size }); }
        if (wants.get(w.key) !== w) { call('drop', { key: w.key }).catch(() => {}); return; }
        w.f = 1; w.size = blob.size; push();
      } catch (e) { if (wants.get(w.key) === w && ++w.bad > 2) here(w, 'файл не передан (' + (e.message || e) + ')'); } finally { feeding = ''; }
    }
    async function take(key) {
      if (taking.has(key)) return; taking.add(key);
      try {
        const w = wants.get(key), r = w ? await call('take', { key }) : null, p = r && root.Score.parse(r.text || '');
        if (w && lib.track(key)) { if (!p.ok || p.score.key !== key) { await call('used', { key }); here(w, p.error || 'ответ не от этого трека'); return; } await lib.putScore(p.score, true); }
        if (w) { wants.delete(key); if (w.f) call('drop', { key }).catch(() => {}); push(); }
        await call('used', { key }); if (w && lib.track(key)) o.got(key);
      } catch (e) { /* останется в приложении — возьмём при следующей сверке */ } finally { taking.delete(key); o.change(); }
    }
    const taking = new Set();

    function apply(r) {
      let s = st; try { s = r.state ? JSON.parse(r.state) : null; } catch (e) { s = null; }
      const was = ready(); st = s || st; on = !!r.on && !r.bye && !!s; if (r.bye && !byeAt) { byeAt = Date.now(); wants.forEach((w) => { w.got = false; }); } if (!r.bye) byeAt = 0;
      if (ready() !== was) { if (ready()) { lost = 0; wants.forEach((w) => { w.late = false; }); push(); setTimeout(o.back, 0); } else lost = Date.now(); }
      (r.done || []).forEach(take);
      if (ready()) [...wants.values()].forEach((w) => {
        const q = jobOf(w.key); if (!q || q.s !== 'bad') w.old = false; if (!q || taking.has(w.key)) return;
        if (q.s === 'need') { w.got = false; if (!w.f) feed(w); } else if (/wait|run|done/.test(q.s)) { if (!w.got) { w.got = true; push(); } if (w.f) { w.f = 0; call('drop', { key: w.key }).catch(() => {}); push(); } } else if (q.s === 'bad' && !w.old) here(w, q.why || 'причина неизвестна');
      });
      const d = JSON.stringify([ready(), pc(), [...wants.keys()].map((k) => (job(k) || {}).text)]); if (d !== drawn) { drawn = d; o.change(); }
    }
    async function look() { if (looking) { again = true; return; } looking = true; try { do { again = false; apply(await call('info')); } while (again); } catch (e) { /* приложение закрывается */ } finally { looking = false; } }
    // ноутбука нет слишком долго — трек без разбора разбирает телефон; отданное ноутбуку остаётся за ним
    function tick() {
      if (document.visibilityState === 'hidden') { if (lost) lost = Date.now(); return; }
      look(); if (ready() || !lost || Date.now() - lost < (byeAt ? T.bye : T.give)) return;
      const l = [...wants.values()].filter((w) => !w.late); if (!l.length) return; l.forEach((w) => { w.late = true; }); push(); l.forEach((w) => { if (!scored(w.key)) o.local(w.key); }); o.change();
    }
    const timer = setInterval(tick, T.look), ear = P.addListener('music', look);
    root.addEventListener('pagehide', () => { clearInterval(timer); Promise.resolve(ear).then((h) => h && h.remove && h.remove()); });
    Promise.resolve(Host.ready).then(() => { push(); look(); });

    // что происходит с треком: {key, now, p, what, text}
    function job(key) {
      const w = wants.get(key); if (!w || w.late) return null; const q = jobOf(key), pct = (p) => ' ' + Math.round((p || 0) * 100) + ' %', j = (now, p, t) => ({ key, by: 'pc', now, p: p || 0, what: t, text: name() + ': ' + t });
      if (!ready()) return j(false, 0, w.got ? 'не на связи — доделает и отдаст, когда вернётся' : 'не на связи — жду');
      if (!q || q.s === 'look') return j(false, 0, 'жду ответа'); if (q.s === 'need') return j(false, 0, 'готовлю файл'); if (q.s === 'load') return j(true, q.p, 'получает файл…' + pct(q.p)); if (q.s === 'done') return j(true, 1, 'готово, получаю');
      if (q.s === 'wait') return j(false, 0, st.own ? 'в очереди — там идёт свой разбор' : q.n ? 'в очереди, перед ним ' + q.n : 'в очереди, следующий');
      return j(true, q.p, (q.w || 'разбирает') + '…' + pct(q.p));
    }
    const stale = () => lib.tracks.filter((t) => t.sum && !wants.has(t.key) && !(t.len > LONG) && (t.engine !== 'ai' || t.ev < (pc().ev || 0)));
    const api = {
      get ready() { return ready(); }, get on() { return on; }, get name() { return name(); }, ev: () => pc().ev || 0, job, stale, look,
      late: (key) => { const w = wants.get(key); return !!w && w.late && w.got; }, get count() { return [...wants.values()].filter((w) => !w.late).length; },
      take(key, first) {
        const t = lib.track(key), go = ready(); if (!t || t.len > LONG || (!go && (wants.has(key) || scored(key)))) return false; if (wants.has(key)) { wants.get(key).late = false; return true; }
        const w = { key, got: false, late: !go, f: 0, size: 0, bad: 0, old: !!jobOf(key) }, l = [...wants]; if (first) { wants.clear(); wants.set(key, w); l.forEach(([k, x]) => wants.set(k, x)); } else wants.set(key, w); push(); return go;
      },
      cancel(key) { const w = wants.get(key); if (w) { forget(w); o.change(); } }, cancelAll() { [...wants.values()].forEach((w) => { if (!w.late) forget(w); }); },
      render(box) {
        box.textContent = ''; const say = (t, id) => { const d = document.createElement('div'); d.textContent = t; if (id) d.id = id; box.appendChild(d); }, btn = (t, id, fn) => { const b = document.createElement('button'); b.textContent = t; b.id = id; b.style.cssText = 'width:100%;margin-top:6px;white-space:normal'; b.onclick = fn; box.appendChild(b); return b; };
        if (!ready()) { say(on ? name() + ' на связи, но нейросеть на нём не запустилась' + (pc().why ? ' (' + pc().why + ')' : '') + '. Телефон разбирает сам — грубее.' : 'Ноутбука нет на связи — телефон разбирает сам, грубее. Откройте «Свет» на ноутбуке в этой же сети Wi-Fi: он найдётся сам и разберёт новые треки точнее.', 'pcSay'); return; }
        say(name() + ' на связи. Новый трек сначала быстро разбирает телефон — можно сразу играть, а ноутбук следом уточняет нейросетью' + (pc().fine ? ', самыми точными моделями.' : '. С «Моделями музыки» на нём будет ещё точнее.'), 'pcSay');
        const l = stale(), c = o.cur(), one = l.find((t) => t.key === c), go = (a) => { a.forEach((t) => api.take(t.key)); o.change(); };
        if (l.length) btn('Разобрать точнее на ноутбуке: ' + l.length + many(l.length), 'pcAll', () => go(l)).className = 'on'; if (one && l.length > 1) btn('Только этот: «' + one.name.replace(/\.[a-z0-9]{2,5}$/i, '') + '»', 'pcOne', () => go([one]));
      },
    };
    return api;
  }
  root.MusicPc = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
