/*
 * music-ui.js — экран «Музыка» (music.htm): треки и разбор, лента и дорожки партитуры, реакции, правка событий, показ.
 * Всё, что считает, — в модулях без DOM: analyze, score, fx, director, stream, musicplay, musiclib, live, toscene.
 */
(function (root) {
  'use strict';
  function start() {
    const $ = (id) => document.getElementById(id), el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), Host = root.Host, APP = Host.app, PHONE = Host.kind === 'android' || (!APP && matchMedia('(max-width: 700px)').matches);
    const NATIVE = PHONE && APP; // приложение на телефоне: лента — в шторке (ledbar.js, на пульте), здесь сверху — только развёртка; на пульт — «Назад» телефона
    const MOCK = /[?&]mock\b/.test(location.search);
    const LS = { get(k, d) { try { const v = localStorage.getItem('signaly-light.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('signaly-light.' + k, JSON.stringify(v)); } catch (e) { tip('Не сохранено: в памяти программы нет места', true); } } };
    const store = { get: LS.get, set: LS.set };
    if (APP) document.documentElement.classList.add('app');
    if (PHONE) document.documentElement.classList.add('phone');
    const fmt = (ms) => { ms = Math.max(0, Math.floor(ms / 1000)); return Math.floor(ms / 60) + ':' + String(ms % 60).padStart(2, '0'); };
    let tipT = 0; function tip(t, bad, act) { const n = $('tip'); n.textContent = ''; n.appendChild(el('span', '', t)); if (act) { const b = el('button', 'on', act.text); b.id = 'tipAct'; b.onclick = () => { n.style.display = 'none'; act.fn(); }; n.appendChild(b); } n.classList.toggle('bad', !!bad); n.style.display = act ? 'flex' : 'block'; clearTimeout(tipT); tipT = setTimeout(() => { n.style.display = 'none'; }, act ? 9000 : bad ? 7000 : 3500); }
    const msg = (t, bad) => { $('msg').textContent = t || ''; $('msg').classList.toggle('bad', !!bad); };

    // ---------- хранилище, контроллеры, показ ----------
    const media = Media.createStore({ db: 'svet-music' }), scores = Media.createStore({ db: 'svet-scores' });
    const colorSets = Colors.create(store); ColorPick.install({ sets: colorSets }); // наборы цветов — общие с пультом и редактором (С-107)
    const lib = MusicLib.createMusicLib({ store, media, scores, colors: colorSets });
    const fleet = Fleet.createFleet({ store });
    if (Host.lan) fleet.setFetch(Host.lan);
    let udp = Host.udp, finder = null;
    if (MOCK) { const f = WledMock.createMockFetch(WledMock.lent(location.search) || { hosts: ['192.168.1.50', '192.168.1.51'], leds: { '192.168.1.51': 30 } }); fleet.setFetch(f); root.__mockFetch = f; udp = /[?&]noudp\b/.test(location.search) ? null : f.udp; }
    const show = MusicPlay.createShow({ fleet, udp });
    // слои поверх света (overlay.js): играет «Музыка» — кладёт их она, иначе — отдельный вывод поверх цвета, эффекта или сценария
    const layers = Overlay.createLayers(), over = Overlay.createOver({ fleet, udp, show, layers, calm: () => !!LS.get('lamp.calm', false), steady: () => (!!parts && parts.running) || game.on(), again: () => (game.on() ? 500 : 4000), bar: () => game.bar(), halt: (why) => { if (parts) parts.stop(why, true); game.halt(why); }, peer: (ip) => { const w = game.peer(ip); if (w) return w; try { const p = root.parent !== root && root.parent.__pult, d = p && p.fleet.get(ip); return d && d.client; } catch (e) { return null; } } }); show.over(layers);
    const game = root.GameLayer.install({ host: Host.game, bus: (f) => Host.onBus(f, 'game'), layers, over: () => over, busy: () => show.wanted, fleet }); // игровой режим: показатели и сбои поверх света главы
    const UI = Object.assign({ vol: 80, auto: true, xfade: true, sec: 'play', tab: 'tune', stripMode: 'same', strips: [], offs: {} }, LS.get('music.ui', {}));
    const saveUI = () => LS.set('music.ui', UI);
    // раздел (С-106): play — играть, light — свет, tracks — треки; tab — вкладка внутри «Света»
    const TABS = ['tune', 'colors', 'parts', 'strips'].concat(PHONE ? [] : ['rules', 'events']);
    let sec = ['play', 'light', 'tracks'].includes(UI.sec) ? UI.sec : 'play', tab = { simple: 'tune', full: 'rules' }[UI.tab] || UI.tab; if (!TABS.includes(tab)) tab = 'tune';
    const inEvents = () => sec === 'light' && tab === 'events';
    let cur = null;       // {key, t, score, open, preset}
    let live = null;      // {engine, L, preset} — звук компьютера
    let amb = null;       // {open, preset, calm, t0} — свет без музыки (ambient.js)
    let solo = null, mute = {}, calOn = false, seekHold = false, parts = null; // parts — части ленты (parts-ui.js)

    // ---------- звук: два проигрывателя (плавный переход) через Web Audio — ради задержки вывода и громкости ----------
    let ctx = null; const decks = ['audA', 'audB'].map((id) => ({ a: $(id), url: '', g: null })); let dk = 0, hall = null; const quiet = { mic: 1, say: 1 };
    const aud = () => decks[dk].a;
    function audio() {
      if (ctx) return ctx;
      const AC = root.AudioContext || root.webkitAudioContext; ctx = new AC({ latencyHint: 'interactive' });
      hall = ctx.createGain(); hall.gain.value = Math.min(quiet.say, quiet.mic); hall.connect(ctx.destination); decks.forEach((d) => { d.g = ctx.createGain(); ctx.createMediaElementSource(d.a).connect(d.g); d.g.connect(hall); d.g.gain.value = UI.vol / 100; });
      return ctx;
    }
    const outLat = () => (ctx ? ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000 : 0);
    let outName = 'обычный вывод'; // сдвиг помнится отдельно для колонок, наушников, Bluetooth
    async function whichOut() {
      let n = ''; try { if (Host.audioOut) n = await Host.audioOut(); if (!n && navigator.mediaDevices) { const l = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput'), d = l.find((x) => x.deviceId === 'default') || l[0]; if (d) n = (d.label || '').replace(/^(Default|По умолчанию) - /, '') || (d.groupId ? 'вывод ' + d.groupId.slice(0, 6) : ''); } } catch (e) { /* останется прежнее */ }
      outName = n || 'обычный вывод'; $('calDev').textContent = outName; showOff();
    }
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', whichOut);
    const off = () => UI.offs[outName] || 0;
    let clock = MusicPlay.createClock({ media: aud(), latency: outLat });
    // что должно гореть сейчас: слышимое место + запас на сеть и ленту − сдвиг человека
    const lightAt = () => clock.heard() + (show.wanted ? show.lagMs() : 0) - off();

    // ---------- набор для трека ----------
    function baseFor(key) { const s = lib.sett(key) || {}, id = s.preset || lib.common; return id === 'auto' || !lib.preset(id) ? Director.direct(cur.open, { seed: s.seed || 0 }) : lib.preset(id); }
    const setId = () => { const s = cur ? lib.sett(cur.key) || {} : {}, id = s.preset || lib.common; return id !== 'auto' && !lib.preset(id) ? 'auto' : id; };
    // общие ползунки и палитра — на все треки; у трека могут быть свои
    const common = () => Object.assign({ simple: null, palette: '', colors: null, pid: '' }, LS.get('music.commonTune', {}));
    const palOf = (x) => { const s = x.pid ? colorSets.get(x.pid) : null; return { palette: x.palette, colors: s && !s.ready ? s.c : x.colors || null, pid: x.pid || '' }; }; // свой набор поменяли — поменялось везде, где он выбран
    function presetNow() {
      if (!cur) return null;
      const b = JSON.parse(JSON.stringify(baseFor(cur.key))), c = common(); if (b.pid) Object.assign(b, palOf(b)); if (c.simple) b.simple = Object.assign({}, b.simple, c.simple); if (c.palette) Object.assign(b, palOf(c));
      const s = lib.sett(cur.key) || {}; if (s.rules) b.rules = s.rules; if (s.simple) b.simple = Object.assign({}, b.simple, s.simple); if (s.palette) Object.assign(b, palOf(s));
      return Fx.normPreset(b);
    }
    let swapMs = 0; // за сколько прежняя картинка перетекает в новую; 0 — сразу
    function refresh(what) { // набор или партитура изменились → картинка, экран
      if (parts) parts.touch(); if (live) { live.preset = livePreset(); live.scene = null; }
      if (cur) { cur.preset = presetNow(); if (!amb) show.set({ score: cur.open, preset: cur.preset, solo, mute, fade: swapMs }); heatReset(true); }
      if (amb) ambShow();
      if (what !== 'draw') renderOpts();
      dirty = true;
    }

    // ---------- треки ----------
    let started = false; const jobs = []; let job = null; // очередь разбора: {key, p, what, stop}
    function renderList() {
      lists.render(); const q = left(); $('qStop').style.display = q ? '' : 'none'; $('navQ').textContent = q; $('navQ').classList.toggle('hide', !q);
      $('empty').style.display = cur || live || amb ? 'none' : ''; if (started) renderAi();
    }
    async function removeTrack(key) { dropJob(key); if (pc) pc.cancel(key); if (cur && cur.key === key) { stopAudio(); cur = null; show.set({ score: null }); dirty = true; renderOpts(); renderInfo(); } await lib.remove(key); lists.sync(); renderList(); }
    // окошко поверх экрана: заголовок, содержимое, «Готово»
    function dialog(title, build, close) { $('dlgX').textContent = close || 'Готово'; $('dlgX').classList.toggle('on', !close); const box = $('dlgBody'), again = () => { box.textContent = ''; build(box, again); }; $('dlgT').textContent = title; again(); $('dlg').style.display = 'flex'; const f = box.querySelector('input,button'); if (f && !PHONE) f.focus(); }
    const closeDlg = () => { $('dlg').style.display = 'none'; $('dlgBody').textContent = ''; };
    $('dlgX').onclick = closeDlg; $('dlg').onclick = (e) => { if (e.target === $('dlg')) closeDlg(); };
    const lists = root.MusicLists.create({ $, el, lib, UI, saveUI, tip, fmt, dialog, open: (k, p) => open(k, p), cur: () => cur && cur.key, live: () => !!live, jobOf, remove: removeTrack, left, cancel: PHONE ? cancelJob : null, late: (k) => !!pc && pc.late(k) });
    if (Host.onScore) Host.onScore((key) => lib.score(key).then((s) => (s ? Score.toText(s) : null))); // телефон просит разбор: может быть, он уже есть (jobs.js)
    // разбирает ноутбук (pc) или эта программа
    // на телефоне — обоими сразу: сначала видно, как разбирает он сам (это быстро), потом — как уточняет ноутбук
    const mineJob = (k) => (job && job.key === k && !job.stop ? job : jobs.find((q) => q.key === k)), done1 = (k) => { const t = lib.track(k); return !!(t && t.sum && !t.bad); };
    function jobOf(k) { const j = mineJob(k), r = pc && pc.job(k); if (j) { j.now = j === job; j.text = jobText(j); return j; } if (r && done1(k)) r.text = 'Можно играть. ' + r.text; return r || j; }
    const jobText = (j) => (PHONE && APP ? 'Телефон: ' : '') + (j === job ? j.what + '… ' + Math.round((j.p || 0) * 100) + ' %' : 'в очереди') + (pc && pc.job(j.key) ? ', потом точнее — ноутбук' : '');
    function left() { const l = jobs.concat(job ? [job] : []); return l.length + (pc ? pc.count - l.filter((j) => pc.job(j.key)).length : 0); }
    function cancelJob(key) { dropJob(key); if (pc) pc.cancel(key); renderList(); }
    function dropJob(key) { for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].key === key) jobs.splice(i, 1); if (job && job.key === key) job.stop = true; }
    async function addFiles(files, auto) {
      const l = [...files].filter((f) => /^audio\//.test(f.type) || /\.(mp3|wav|ogg|m4a|flac|opus|aac|wma)$/i.test(f.name)).sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, 'ru', { numeric: true }));
      if (!l.length) { tip('Здесь нет файлов музыки', true); return; }
      let first = null;
      for (const f of l) { try { const t = await lib.add(f); first = first || t; if (!t.sum || t.bad) enqueue(t.key); if (UI.view && sec === 'tracks') lib.listAdd(UI.view, [t.key]); } catch (e) { tip('«' + f.name + '»: ' + (e.message || e), true); } }
      lists.sync(); renderList(); if (first && (!cur || auto)) open(first.key, false);
    }
    // o.here — ноутбук не взял: разобрать здесь
    function enqueue(key, o) { o = o || {}; if (pc && !o.here && pc.take(key, o.first) && done1(key)) { dropJob(key); renderList(); return; } dropJob(key); const j = Object.assign({ key, p: 0, what: 'Жду' }, o); if (o.first) jobs.unshift(j); else jobs.push(j); renderList(); pump(); }
    async function decode(blob, sr) { // весь файл в 44,1 кГц стерео
      const OC = root.OfflineAudioContext || root.webkitOfflineAudioContext, b = await new OC(2, 1, sr || 44100).decodeAudioData(await blob.arrayBuffer());
      return { L: b.getChannelData(0), R: b.numberOfChannels > 1 ? b.getChannelData(1) : null, sr: b.sampleRate, len: Math.round(b.duration * 1000) };
    }
    // длина без расшифровки: длинный микс (больше 15 минут) в нейросеть не идёт — не хватит памяти, разбирается упрощённо
    const lengthOf = (blob) => new Promise((res) => { const a = new Audio(), u = URL.createObjectURL(blob), end = (v) => { URL.revokeObjectURL(u); res(v); }; a.preload = 'metadata'; a.onloadedmetadata = () => end(isFinite(a.duration) ? a.duration * 1000 : 0); a.onerror = () => end(0); setTimeout(() => end(0), 8000); a.src = u; });
    // отдельный поток: экран и показ не замирают. Код — из этой же страницы
    function worker() {
      const code = ['score.js', 'grid.js', 'analyze.js'].map((n) => { const s = [...document.scripts].find((x) => x.textContent.startsWith('/* ' + n + ' */')); return s ? s.textContent : null; });
      if (code.some((c) => !c)) return null;
      const w = new Worker(URL.createObjectURL(new Blob([code.join('\n') + '\nlet stop=false;onmessage=(e)=>{if(e.data==="stop"){stop=true;return;}Analyze.analyze(e.data,{cancelled:()=>stop,progress:(p,w)=>postMessage({p,w})}).then((s)=>postMessage({s}),(x)=>postMessage({err:x.message,c:!!x.cancelled}));};'], { type: 'text/javascript' })));
      return w;
    }
    function dsp(a, j) {
      const w = worker(), on = (p, what) => step(j, p, what);
      if (!w) return Analyze.analyze(a, { progress: on, cancelled: () => j.stop });
      return new Promise((res, rej) => {
        const t = setInterval(() => { if (j.stop) w.postMessage('stop'); }, 200), end = (f, x) => { clearInterval(t); w.terminate(); f(x); };
        w.onmessage = (e) => { const d = e.data; if (d.s) end(res, d.s); else if ('err' in d) end(rej, Object.assign(new Error(d.err), { cancelled: d.c })); else on(d.p, d.w); };
        w.onerror = (e) => end(rej, new Error(e.message || 'разбор остановился'));
        w.postMessage({ L: a.L, R: a.R, sr: a.sr, key: a.key, name: a.name });
      });
    }
    function step(j, p, what) { j.p = p; j.what = what || j.what; if (j.bar) j.bar.style.width = Math.round(p * 100) + '%'; if (j.txt) j.txt.textContent = jobText(j); if (cur && cur.key === j.key && !cur.score) dirty = true; }
    async function pump() {
      if (job || !jobs.length) return;
      job = jobs.shift(); const j = job, t = lib.track(j.key); renderList();
      try {
        if (!t) return;
        step(j, 0.01, 'Читаю файл'); const blob = await lib.audio(j.key); if (!blob) throw new Error('нет файла — добавьте его ещё раз');
        const dur = await lengthOf(blob), long = dur > 15 * 60000; if (dur > 75 * 60000) throw new Error('длиннее 75 минут — разрежьте на части');
        const a = await decode(blob, long ? 22050 : 44100).catch(() => { throw new Error('этот формат не читается'); }); a.key = j.key; a.name = t.name;
        let s = null;
        if (ai && !long) { try { s = await ai.analyze(a, { progress: (p, w) => step(j, p, w), cancelled: () => j.stop }); } catch (e) { if (j.stop) throw Object.assign(e, { cancelled: true }); tip('Нейросеть не справилась (' + e.message + ') — разобрано без неё', true); renderAi(); } }
        if (!s) s = await dsp(a, j);
        if (j.stop || (pc && s.engine !== 'ai' && done1(j.key) && (lib.track(j.key) || {}).engine === 'ai')) return; await lib.putScore(s, true); // ноутбук успел раньше — его разбор точнее
        if (cur && cur.key === j.key) await open(j.key, false, true);
      } catch (e) { if (!e.cancelled && !j.stop) { lib.mark(j.key, { bad: String(e.message || e).slice(0, 120) }); } } finally { job = null; renderList(); pump(); }
    }
    const models = root.ModelsUi ? root.ModelsUi.create(Host) : null; let ai = root.MusicAi ? root.MusicAi.create(Host, models) : null; // нейросеть есть только в программе для Windows

    // телефон: пока ноутбук на связи, разбирает он (music-pc.js)
    let pcT = 0; const pc = root.MusicPc ? root.MusicPc.create({ Host, lib, LS, lengthOf, tip, cur: () => cur && cur.key, local: (key) => { if (!mineJob(key)) enqueue(key, { here: true }); },
     
      change: () => { if (!pcT) pcT = setTimeout(() => { pcT = 0; renderList(); renderInfo(); dirty = true; }, 60); },
      back: () => { jobs.concat(job ? [job] : []).filter((j) => !j.here).forEach((j) => pc.take(j.key, j === job)); renderList(); },
      // точный разбор готов: играет этот трек — картинка сменяется на ходу, за полторы секунды, звук не прерывается
      got: async (key) => { dropJob(key); if (cur && cur.key === key) { const on = playing() && !!cur.score && !live && !amb; swapMs = on ? 1500 : 0; try { await open(key, false, true); } finally { swapMs = 0; } if (on) tip('Ноутбук разобрал точнее — свет уже по его разбору'); } renderList(); },
    }) : null;

    let telT = null; if (Host.phone) { Host.phone.on((s) => { telT = s; renderTel(); }); Host.phone.state().then((s) => { telT = s; renderTel(); }).catch(() => {}); }

    // ---------- открыть трек, играть ----------
    async function open(key, play, keep) {
      const t = lib.track(key); if (!t) return; if (!keep) tail = null;
      if (live && !keep) stopLive(); if (amb && play) stopAmb(true);
      const same = cur && cur.key === key, sc = await lib.score(key);
      cur = { key, t, score: sc, open: sc ? Score.open(sc) : null, preset: null }; solo = null; if (!same) { mute = {}; sel = null; undo.length = 0; $('onlyThis').checked = hasOwn(key); } lists.queue.at(key);
      LS.set('music.last', key); $('empty').style.display = 'none';
      if (!keep || !aud().src) await load(key);
      if (cur.open) { if (!same) { view.a = 0; view.b = cur.open.len; } refresh(); } else { show.set({ score: null }); renderOpts(); if (!mineJob(key)) enqueue(key, { first: true }); }
      renderList(); renderInfo(); dirty = true;
      if (play) resume();
    }
    async function load(key, deck) {
      const d = decks[deck == null ? dk : deck], blob = await lib.audio(key); if (d.url) URL.revokeObjectURL(d.url); d.url = '';
      if (!blob) { d.a.removeAttribute('src'); d.a.load(); msg('Самого файла здесь нет — добавьте его ещё раз кнопкой «+ Музыка…»: разбор и настройки уже есть', true); return false; }
      msg(''); d.url = URL.createObjectURL(blob); d.a.src = d.url; clock.reset(); return true;
    }
    async function resume() { tail = null; if (amb) stopAmb(true); audio(); if (ctx.state === 'suspended') await ctx.resume(); try { await aud().play(); if (show.wanted) Host.bus({ type: 'take' }, 'music'); } catch (e) { if (e.name !== 'AbortError') msg('Не играет: ' + e.message, true); } awake(); renderPlay(); }
    function stopAudio() { decks.forEach((d) => d.a.pause()); renderPlay(); }
    const playing = () => !aud().paused && !aud().ended;
    function renderPlay() { $('play').textContent = $('miniPlay').textContent = playing() ? '⏸\uFE0E' : '▶\uFE0E'; }
    function awake() { const p = !!parts && parts.running; if (APP) Host.awake(playing() || show.wanted || p, ((playing() || !!amb) && show.wanted) || !!live || p); }
    function step1(d, auto) { // порядок — по плейлисту, из которого играем (musiclib.js, createQueue)
      if (!lib.tracks.length) return; if (d < 0 && !auto && aud().currentTime > 3) { aud().currentTime = 0; return; }
      const k = d > 0 ? lists.queue.next() : lists.queue.prev(); if (k == null) { if (auto) { fadeOut(); awake(); renderPlay(); } else if (d < 0) seek(0); else tip('Это последний трек — включите «по кругу» или «случайно»'); return; }
      if (cur && k === cur.key) { seek(0); resume(); } else open(k, true);
    }
    // плавный переход: следующий трек вступает, пока этот затихает; свет на середине перехода меняет хозяина через тёмное место
    let xf = null; const XF = 5000;
    async function crossfade() {
      const k = lists.queue.next(), n = k && lib.track(k); if (!n || !n.sum || n.bad || (cur && k === cur.key)) return;
      const from = dk, to = 1 - dk; xf = { at: performance.now(), from, to, swapped: false };
      if (!await load(n.key, to)) { xf = null; return; }
      const g0 = decks[from].g.gain, g1 = decks[to].g.gain, v = UI.vol / 100, T = ctx.currentTime, D = XF / 1000; g1.cancelScheduledValues(T); g1.setValueAtTime(0.0001, T); g1.linearRampToValueAtTime(v, T + D); g0.cancelScheduledValues(T); g0.setValueAtTime(v, T); g0.linearRampToValueAtTime(0.0001, T + D);
      await decks[to].a.play().catch(() => {}); xf.at = performance.now();
      xf.next = n.key;
    }
    async function xfTick() {
      if (!xf || !xf.next) return 1;
      const p = (performance.now() - xf.at) / XF;
      if (p >= 0.5 && !xf.swapped) { xf.swapped = true; dk = xf.to; clock = MusicPlay.createClock({ media: aud(), latency: outLat }); const f = xf.from; await open(xf.next, false, true); xf && (xf.from = f); }
      if (p >= 1) { decks[xf.from].a.pause(); decks[xf.from].g.gain.cancelScheduledValues(0); decks[xf.from].g.gain.value = UI.vol / 100; xf = null; }
    }
    const xfGain = () => { if (!xf || !xf.next) return 1; const p = clamp((performance.now() - xf.at) / XF, 0, 1); return Math.abs(2 * p - 1) ** 0.7; };
    decks.forEach((d, i) => { d.a.addEventListener('ended', () => { if (i !== dk || xf) return; renderPlay(); if (UI.auto && !calOn) step1(1, true); else { fadeOut(); awake(); } }); ['play', 'pause'].forEach((e) => d.a.addEventListener(e, () => { if (i === dk) { renderPlay(); awake(); } })); });

    // ---------- звук компьютера (живой) ----------
    const livePreset = () => { const id = lib.common === 'auto' || !lib.preset(lib.common) ? 'uni' : lib.common, b = JSON.parse(JSON.stringify(lib.preset(id))), c = common(); if (c.simple) b.simple = Object.assign({}, b.simple, c.simple); if (c.palette) Object.assign(b, palOf(c)); b.rules.forEach((r) => { r.src.cmin = Math.min(r.src.cmin, 40); }); return Fx.normPreset(b); };
    async function startLive() {
      if (live) { stopLive(); return; } if (amb) stopAmb(true);
      stopAudio(); audio();
      const e = Audio2.createEngine({ pollMs: 12, onFrame: () => {} });
      try { await e.capture(); } catch (er) { tip(er && er.name === 'NotAllowedError' ? 'Захват отменён' : 'Звук компьютера не захвачен: ' + (er.message || er), true); return; }
      const N = e.analyser.fftSize, L = Live.createLive({ sampleRate: e.context.sampleRate, fftSize: N }), buf = new Float32Array(N / 2), mag = new Float32Array(N / 2);
      live = { e, L, preset: livePreset(), scene: null, t: 0, timer: 0 }; $('live').classList.add('on'); $('live').textContent = 'Звук компьютера: стоп';
      const poll = () => { if (!live) return; e.analyser.getFloatFrequencyData(buf); for (let k = 0; k < buf.length; k++) mag[k] = isFinite(buf[k]) ? Math.pow(10, buf[k] / 20) : 0; live.t = e.context.currentTime * 1000; const ev = L.step(mag, live.t); liveScenes().forEach((S) => ev.forEach((x) => S.feed(x.tr, x.e))); if (parts) ev.forEach((x) => parts.feed(x.tr, x.e)); };
      live.timer = setInterval(poll, 12);
      e.on((type, d) => { if (type === 'state' && d === 'stop') stopLive(); });
      show.set({ score: L.score, preset: live.preset, solo, mute }); $('empty').style.display = 'none'; renderList(); renderOpts(); renderInfo(); awake(); if (show.wanted) Host.bus({ type: 'take' }, 'music'); dirty = true;
    }
    const liveScenes = () => { const l = []; const v = show.view(live.t); if (v) l.push(v.scene); show.plan().list.forEach((x) => { const S = show.sceneFor(x.len); if (S && !l.includes(S)) l.push(S); }); return l; };
    function stopLive() { if (!live) return; clearInterval(live.timer); const e = live.e; live = null; try { e.dispose(); } catch (er) { /* уже закрыт */ } $('live').classList.remove('on'); $('live').textContent = 'Звук компьютера'; if (cur && cur.open) refresh(); else show.set({ score: null }); renderList(); renderInfo(); awake(); }

    // ---------- без музыки: тот же движок, вместо партитуры — спокойный счёт времени (ambient.js) ----------
    const ambSet = () => Object.assign({ id: Ambient.DEFAULT, simple: {}, palette: '', colors: null, pid: '' }, LS.get('music.amb', {})), ambOwn = () => lib.presets().filter((p) => p.amb), ambBase = (id) => Ambient.get(id) || ambOwn().find((p) => p.id === id) || Ambient.get(Ambient.DEFAULT);
    function ambPreset() { let s = ambSet(); const b = JSON.parse(JSON.stringify(ambBase(s.id))); if (amb && amb.col) s = Object.assign({}, s, { palette: 'custom', colors: amb.col, pid: '' }); if (b.pid) Object.assign(b, palOf(b)); b.simple = Object.assign({}, b.simple, s.simple); if (s.palette) Object.assign(b, palOf(s)); return Fx.normPreset(b); }
    function ambPut(x) { if (amb && ('palette' in x || 'id' in x)) amb.col = null; LS.set('music.amb', Object.assign(ambSet(), x)); if (parts) parts.draw(); }
    function ambShow() { const p = ambPreset(); if (!amb.open || amb.calm !== p.simple.calm) { amb.open = Ambient.score(p.simple.calm); amb.calm = p.simple.calm; } amb.preset = p; show.set({ score: amb.open, preset: p, solo: null, mute: {} }); }
    // музыка закончилась сама, свет включён: лента плавно темнеет и загорается последним видом «без музыки» в цветах этого трека (В-54 Б)
    let tail = null; const T_OUT = 1200, T_IN = 2500;
    function fadeOut() { if (!show.wanted || live || amb || calOn || !cur || !cur.open || (sec === 'light' && ['rules', 'events'].includes(tab))) return; tail = { at: performance.now(), col: lookNow().colors, dark: false }; }
    function tailGain() { // 0…1 или null — перехода нет
      if (!tail) return null; const p = performance.now() - tail.at; if (tail.dark) { if (p >= T_IN) { tail = null; return 1; } return (p / T_IN) ** 1.5; }
      if (p < T_OUT) return 1 - p / T_OUT; const c = tail.col; startAmb(); amb.col = c; amb.calm = -1; ambShow(); ambUi(); tail = { at: performance.now(), dark: true }; return 0;
    }
    const ambT = () => (performance.now() - amb.t0) % Ambient.LEN;
    function startAmb(id) { tail = null; if (live) stopLive(); if (playing()) stopAudio(); if (id) ambPut({ id }); if (['rules', 'events'].includes(tab)) tab = 'tune'; if (!amb) amb = { open: null, preset: null, calm: -1, t0: performance.now() - 20000 }; ambShow(); $('empty').style.display = 'none'; ambUi(); if (!show.wanted) light(true); awake(); dirty = true; }
    function stopAmb(quiet) { if (!amb) return; amb = null; if (cur && cur.open) refresh(); else show.set({ score: null }); ambUi(); if (!quiet) light(false); renderList(); awake(); dirty = true; }
    function ambUi() { $('amb').classList.toggle('on', !!amb); $('amb').textContent = amb ? 'Без музыки: стоп' : 'Без музыки'; $('main').dataset.src = amb ? 'amb' : ''; renderOpts(); renderInfo(); }

    // ---------- сцена: лента, части, дорожки ----------
    const led = $('led'), tl = $('tl'), lx = led.getContext('2d'), tx = tl.getContext('2d');
    const view = { a: 0, b: 60000 }; let pinch = null, dirty = true, W = 0, laneOf = [], sel = null;
    const PARTC = { intro: '#4a5568', verse: '#3b6ea5', build: '#b7791f', drop: '#c0392b', chorus: '#9b3fb5', break: '#2f7d6b', bridge: '#5a6b2f', solo: '#a0762c', outro: '#4a5568' };
    const back = document.createElement('canvas'), bx = back.getContext('2d'), heat = document.createElement('canvas'), hx = heat.getContext('2d');
    let heatBusy = true, heatX = 0, heatN = 48, heatS = null, heatBuf = null, heatImg = null;
    let heatOld = false; function heatReset(keep) { heatX = 0; heatS = null; heatOld = !!keep; heatBusy = true; } // keep — прежняя развёртка видна, пока считается новая
    const X = (t) => (t - view.a) / (view.b - view.a) * W, Tm = (x) => view.a + x / W * (view.b - view.a);
    function lanes() { return Score.ORDER.filter((k) => cur && cur.open && (cur.open.tracks[k] || []).length || (inEvents() && ['kick', 'snare', 'hat', 'bass', 'lead', 'vocal'].includes(k))); }
    const NARROW = matchMedia('(max-width: 860px)');
    function H() {
      const small = PHONE || (NARROW.matches && !inEvents()), l = small ? [] : lanes(), q = { part: NATIVE ? 0 : 24, heat: NATIVE && innerHeight <= 480 ? 40 : small ? 64 : 96, lane: 26, tall: 44, list: l }; if (!l.length || inEvents()) return q;
      const n = l.filter((k) => Score.TRACKS[k].pitch).length, need = q.heat + (l.length - n) * q.lane + n * q.tall, k = clamp((innerHeight - 350 - q.part) / need, 0.56, 1); q.heat = Math.round(q.heat * Math.max(0.7, k)); q.lane = Math.round(q.lane * k); q.tall = Math.round(q.tall * k); return q;
    }
    function layoutStage() {
      const dpr = devicePixelRatio || 1; W = Math.max(200, $('stage').clientWidth); const q = H(); let y = q.part + q.heat; laneOf = q.list.map((k) => { const h = Score.TRACKS[k].pitch ? q.tall : q.lane, r = { k, y, h }; y += h; return r; }); const h = y + (q.list.length ? 6 : 0);
      [[tl, h], [led, 58], [back, h]].forEach(([c, hh]) => { const w = Math.round(W * dpr), k = Math.round(hh * dpr); if (c.width !== w || c.height !== k) { c.width = w; c.height = k; } }); tl.style.height = h + 'px'; led.style.height = '58px';
      tx.setTransform(dpr, 0, 0, dpr, 0, 0); lx.setTransform(dpr, 0, 0, dpr, 0, 0); bx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const hw = Math.min(1400, Math.round(W)); if (heat.width !== hw) { heat.width = hw; heat.height = heatN; heatReset(); } return h;
    }
    function drawBack() {
      const h = layoutStage(); bx.clearRect(0, 0, W, h); if (!cur || !cur.open || live) return;
      const sc = cur.open, q = H();
      if (!q.part) sc.parts.forEach((p) => { const a = X(p.t), b = X(p.end); if (b < 0 || a > W) return; bx.fillStyle = '#0b0c0e'; bx.fillRect(a, h - 4, b - a, 4); bx.fillStyle = PARTC[p.kind] || '#444'; bx.fillRect(a + 0.5, h - 3, b - a - 1, 3); }); // телефон: части песни — тонкой чертой по нижнему краю
      else sc.parts.forEach((p, i) => { const a = X(p.t), b = X(p.end); if (b < 0 || a > W) return; bx.fillStyle = PARTC[p.kind] || '#444'; bx.globalAlpha = 0.45 + 0.55 * p.energy / 100; bx.fillRect(a + 0.5, 2, b - a - 1, q.part - 4); bx.globalAlpha = 1; if (b - a > 26) { bx.fillStyle = '#fff'; bx.font = '12px system-ui'; bx.save(); bx.beginPath(); bx.rect(a, 0, b - a, q.part); bx.clip(); bx.fillText(Score.PARTS[p.kind] + ' ' + p.label, Math.max(a, 0) + 5, 16); bx.restore(); } if (sel && sel.part === i) { bx.strokeStyle = '#fff'; bx.lineWidth = 2; bx.strokeRect(a + 1, 2, b - a - 2, q.part - 4); } });
      const y1 = q.part + q.heat; if (!q.part) sc.moments.forEach((m) => { const x = X(m.t); if (m.kind === 'drop' && x >= 0 && x <= W) { bx.fillStyle = '#fff'; bx.fillRect(x - 1, h - 10, 2, 10); } }); if (!laneOf.length) return;
      // фразы — отметки под частями; сетка тактов
      bx.fillStyle = '#ffffff88'; (sc.phrases || []).forEach((i) => { const x = X(sc.beats[sc.bars[i]]); if (x >= 0 && x <= W) bx.fillRect(x, q.part - 2, 1.5, 5); });
      const per = view.b - view.a; bx.fillStyle = '#ffffff10'; if (per < 90000) sc.bars.forEach((b) => { const x = X(sc.beats[b]); if (x >= 0 && x <= W) bx.fillRect(x, y1, 1, h - y1); }); if (per < 16000) { bx.fillStyle = '#ffffff08'; sc.beats.forEach((t) => { const x = X(t); if (x >= 0 && x <= W) bx.fillRect(x, y1, 1, h - y1); }); }
      laneOf.forEach(({ k, y, h: lh }) => {
        const T = Score.TRACKS[k], l = sc.tracks[k] || []; bx.fillStyle = '#ffffff08'; bx.fillRect(0, y + lh - 1, W, 1);
        let lo = 127, hi = 0; if (T.pitch) l.forEach((e) => { if (e[3] >= 0) { lo = Math.min(lo, e[3]); hi = Math.max(hi, e[3]); } }); if (hi - lo < 12) { hi += 6; lo -= 6; } laneOf.find((z) => z.k === k).r = [lo, hi];
        bx.fillStyle = T.col; const i0 = Math.max(0, Score.last(l, view.a - 4000, (e) => e[0]));
        for (let i = i0; i < l.length && l[i][0] < view.b; i++) { const e = l[i], x = X(e[0]); bx.globalAlpha = 0.25 + 0.75 * e[4] / 100 * (0.4 + 0.6 * e[2] / 100); if (T.pitch && e[3] >= 0) { const yy = y + 3 + (lh - 9) * (1 - (e[3] - lo) / (hi - lo)); bx.fillRect(x, yy, Math.max(2, X(e[0] + e[1]) - x - 1), 4); } else { const hh = (lh - 5) * (0.25 + 0.75 * e[2] / 100); bx.fillRect(x, y + lh - 2 - hh, Math.max(1.5, Math.min(5, W / per * 60)), hh); } if (sel && sel.tr === k && sel.t === e[0] && sel.p === e[3]) { bx.globalAlpha = 1; bx.strokeStyle = '#fff'; bx.lineWidth = 1.5; const yy = T.pitch && e[3] >= 0 ? y + (lh - 9) * (1 - (e[3] - lo) / (hi - lo)) : y + 2; bx.strokeRect(x - 3, yy, Math.max(9, T.pitch ? X(e[0] + e[1]) - x + 5 : 9), T.pitch ? 10 : lh - 4); } }
        bx.globalAlpha = 1; bx.font = '11px system-ui'; const w = bx.measureText(T.name).width + 8; bx.fillStyle = '#0b0c0ecc'; bx.fillRect(0, y + 2, w, 15); bx.fillStyle = T.col; bx.fillText(T.name, 4, y + 13);
      });
      // энергия — тонкой линией по развёртке
      if (sc.curves.energy) { bx.strokeStyle = '#ffffff66'; bx.lineWidth = 1; bx.beginPath(); for (let x = 0; x <= W; x += 3) { const v = sc.curve('energy', Tm(x)), y = y1 - 3 - v * (q.heat - 8); if (x) bx.lineTo(x, y); else bx.moveTo(x, y); } bx.stroke(); }
      sc.moments.forEach((m) => { if (m.kind === 'crash') return; const x = X(m.t); if (x < -200 || x > W) return; bx.fillStyle = m.kind === 'drop' ? '#fff' : '#ffffff55'; if (m.dur) bx.fillRect(x, q.part - 3, X(m.t + m.dur) - x, 3); else bx.fillRect(x, 0, 2, q.part); });
    }
    function drawHeat() { // развёртка: вся лента во времени; считается понемногу, чтобы экран не замирал
      if (!cur || !cur.open || live || amb || heatX >= heat.width) return false;
      if (!heatS) { heatS = Fx.createScene({ score: cur.open, preset: cur.preset, n: heatN, solo, mute }); heatBuf = new Float32Array(heatN * 3); heatImg = null; }
      if (!heatImg) heatImg = hx.createImageData(1, heatN);
      const end = performance.now() + (playing() || show.wanted ? 4 : 14);
      while (heatX < heat.width && performance.now() < end) { heatS.render(view.a + (view.b - view.a) * (heatX + 0.5) / heat.width, heatBuf); const d = heatImg.data; for (let i = 0; i < heatN; i++) { const p = (heatN - 1 - i) * 4; d[p] = Stream.toSrgb(heatBuf[i * 3]); d[p + 1] = Stream.toSrgb(heatBuf[i * 3 + 1]); d[p + 2] = Stream.toSrgb(heatBuf[i * 3 + 2]); d[p + 3] = 255; } hx.putImageData(heatImg, heatX, 0); heatX++; }
      if (NATIVE && heatX >= heat.width) { full.width = heat.width; full.height = heatN; full.getContext('2d').drawImage(heat, 0, 0); fullOf = { key: cur.key, a: view.a, b: view.b }; }
      return true;
    }
    const full = document.createElement('canvas'); let fullOf = null; // телефон: последняя готовая развёртка — пока пальцы меняют масштаб, растягивается она
    // развёртка живого звука и света без музыки бежит: на кадр — один новый столбец
    const RUN = 300, run = document.createElement('canvas'), rx = run.getContext('2d'); run.width = RUN; run.height = heatN; let runN = 0, runX = 0, runImg = null;
    function runDraw(v, y, h) {
      if (v) { if (!runImg) runImg = rx.createImageData(1, heatN); const d = runImg.data; for (let i = 0; i < heatN; i++) { const j = Math.min(v.n - 1, Math.floor(i * v.n / heatN)) * 3, p = (heatN - 1 - i) * 4; d[p] = Stream.toSrgb(v.rgb[j]); d[p + 1] = Stream.toSrgb(v.rgb[j + 1]); d[p + 2] = Stream.toSrgb(v.rgb[j + 2]); d[p + 3] = 255; } rx.putImageData(runImg, runX, 0); runX = (runX + 1) % RUN; runN = Math.min(RUN, runN + 1); }
      if (!runN) return; tx.imageSmoothingEnabled = false; const a = runN < RUN ? 0 : runX, k = W / RUN, l = runN < RUN ? runN : RUN - a; tx.drawImage(run, a, 0, l, heatN, 0, y, l * k, h); if (a) tx.drawImage(run, 0, 0, a, heatN, l * k, y, a * k, h);
    }
    // на экране ничего не изменилось — не перерисовывать: шестьдесят одинаковых кадров в секунду грели видеокарту в покое (С-190)
    let still = '', stillRgb = null, calm = 0; const sameAs = (v) => { if (!v) { const s = !stillRgb; stillRgb = null; return s; } let s = !!stillRgb && stillRgb.length === v.rgb.length; if (s) for (let i = 0; i < v.rgb.length; i++) if (stillRgb[i] !== v.rgb[i]) { s = false; break; } if (!s) stillRgb = Float32Array.from(v.rgb); return s; };
    function draw(t) {
      const moved = dirty || heatBusy; if (dirty) { drawBack(); dirty = false; heatBusy = true; }
      if (heatBusy && !pinch) heatBusy = drawHeat();
      const q = H(), v = show.view(t), key = live || amb || (cur && !cur.open) || pinch ? '' : [cur ? cur.key : '-', clock.heard(), view.a, view.b, W, tl.height, tl.width, led.width, heatX, devicePixelRatio, heatOld ? 1 : 0].join(), same = sameAs(v) && !moved && key && key === still; still = key; calm = same ? calm + 1 : 0; if (same) return; const h = tl.height / (devicePixelRatio || 1);
      lx.fillStyle = '#000'; if (!NATIVE) lx.fillRect(0, 0, W, 58);
      if (v && !NATIVE) { const n = v.n, w = W / n, r = Math.min(w * 0.46, 15); for (let i = 0; i < n; i++) { const R = v.rgb[i * 3], G = v.rgb[i * 3 + 1], B = v.rgb[i * 3 + 2], m = Math.max(R, G, B); if (m < 0.001) { if (w > 5) { lx.fillStyle = '#16181b'; lx.fillRect(i * w + w * 0.25, 26, w * 0.5, 6); } continue; } const c = Stream.toSrgb(R) + ',' + Stream.toSrgb(G) + ',' + Stream.toSrgb(B); lx.fillStyle = 'rgba(' + c + ',' + (0.35 * Math.min(1, m * 2)).toFixed(3) + ')'; lx.fillRect(i * w - w * 0.5, 4, w * 2, 50); lx.fillStyle = 'rgb(' + c + ')'; lx.fillRect(i * w + w / 2 - r, 29 - Math.min(16, r * 1.3), r * 2, Math.min(32, r * 2.6)); } }
      tx.fillStyle = '#0b0c0e'; tx.fillRect(0, 0, W, h);
      if (live || amb) {
        runDraw(v, q.part, q.heat); if (!q.part) return;
        if (amb) { tx.fillStyle = PARTC.verse; tx.fillRect(0, 2, W, q.part - 4); tx.fillStyle = '#fff'; tx.font = '12px system-ui'; tx.fillText('Без музыки · ' + modeName(), 6, 16); return; }
        const p = live.L.score.parts, z = p[p.length - 1]; tx.fillStyle = PARTC[z.kind]; tx.fillRect(0, 2, W, q.part - 4); tx.fillStyle = '#fff'; tx.font = '12px system-ui'; tx.fillText('Звук компьютера · ' + { A: 'тихо', B: 'средне', C: 'громко' }[z.label] + ' · ' + Math.round(live.L.bpm) + ' уд/мин', 6, 16);
        return;
      }
      if (!cur || !cur.open) { if (cur) { tx.fillStyle = '#9a9ca3'; tx.font = '14px system-ui'; { const j = jobOf(cur.key); tx.fillText(j ? j.text : 'Трек ещё не разобран', 14, NATIVE ? h / 2 + 5 : 60, W - 28); } } return; }
      tx.imageSmoothingEnabled = false; if (NATIVE && !heatOld && heatX < heat.width && fullOf && fullOf.key === cur.key) tx.drawImage(full, X(fullOf.a), q.part, X(fullOf.b) - X(fullOf.a), q.heat); { const hw = heatOld ? heat.width : Math.max(1, heatX); tx.drawImage(heat, 0, 0, hw, heatN, 0, q.part, W * hw / heat.width, q.heat); } tx.drawImage(back, 0, 0, W, h);
      const x = X(clock.heard()); if (x >= 0 && x <= W) { tx.fillStyle = '#fff'; tx.fillRect(x, 0, 1.5, h); }
    }
    function zoom(k, cx) { if (!cur || !cur.open) return; const L = cur.open.len, t = Tm(cx), w = clamp((view.b - view.a) * k, 2000, L); view.a = clamp(t - (t - view.a) * w / (view.b - view.a), 0, L - w); view.b = view.a + w; heatReset(); dirty = true; }
    function pan(d) { const L = cur.open.len, w = view.b - view.a; view.a = clamp(view.a + d, 0, L - w); view.b = view.a + w; heatReset(); dirty = true; }
    tl.addEventListener('wheel', (e) => { if (!cur || !cur.open || live) return; e.preventDefault(); if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) pan((e.deltaX || e.deltaY) / W * (view.b - view.a)); else zoom(e.deltaY > 0 ? 1.25 : 0.8, e.offsetX); }, { passive: false });
    const seek = (t) => { if (cur && aud().src) { aud().currentTime = clamp(t / 1000, 0, (aud().duration || 1e9) - 0.05); clock.reset(); } };
    // мышь: перемотка; на вкладке «События» — выбрать, добавить, сдвинуть
    let drag = null;
    const hitEv = (x, y) => { const L = laneOf.find((l) => y >= l.y && y < l.y + l.h); if (!L) return null; const l = cur.open.tracks[L.k] || [], T = Score.TRACKS[L.k]; let best = null, bd = 9; const i0 = Math.max(0, Score.last(l, Tm(x) - 6000, (e) => e[0])); for (let i = i0; i < l.length && X(l[i][0]) < x + 10; i++) { const e = l[i], a = X(e[0]), b = T.pitch ? Math.max(a + 3, X(e[0] + e[1])) : a + 4; let d = x < a ? a - x : x > b ? x - b : 0; if (T.pitch && e[3] >= 0) { const yy = L.y + 5 + (L.h - 9) * (1 - (e[3] - L.r[0]) / (L.r[1] - L.r[0])); d += Math.max(0, Math.abs(y - yy) - 5); } if (d < bd) { bd = d; best = { tr: L.k, t: e[0], p: e[3], e }; } } return best || { tr: L.k, none: true, L }; };
    // телефон: два пальца на развёртке — масштаб и сдвиг
    const fing = new Map(); const fx1 = (e) => e.clientX - tl.getBoundingClientRect().left, up1 = (e) => { fing.delete(e.pointerId); if (fing.size < 2 && pinch) { pinch = null; heatBusy = true; } };
    if (NATIVE) {
      tl.addEventListener('pointerdown', (e) => { if (!cur || !cur.open || live || amb || e.pointerType !== 'touch') return; if (e.isPrimary) fing.clear(); fing.set(e.pointerId, fx1(e)); if (fing.size === 2) { drag = null; const [a, b] = [...fing.values()]; pinch = { d: Math.max(24, Math.abs(a - b)), t: Tm((a + b) / 2), w: view.b - view.a }; [...fing.keys()].forEach((k) => { try { tl.setPointerCapture(k); } catch (x) { /* палец уже поднят */ } }); e.stopImmediatePropagation(); } });
      tl.addEventListener('pointermove', (e) => { if (!fing.has(e.pointerId)) return; fing.set(e.pointerId, fx1(e)); if (!pinch) return; e.stopImmediatePropagation(); const [a, b] = [...fing.values()], L = cur.open.len, w = clamp(pinch.w * pinch.d / Math.max(24, Math.abs(a - b)), 2000, L); view.a = clamp(pinch.t - (a + b) / 2 / W * w, 0, L - w); view.b = view.a + w; heatReset(); dirty = true; });
      ['pointerup', 'pointercancel'].forEach((n) => tl.addEventListener(n, (e) => { const p = pinch; up1(e); if (p) { drag = null; e.stopImmediatePropagation(); } }));
    }
    tl.addEventListener('pointerdown', (e) => {
      if (!cur || !cur.open || live || (NATIVE && (amb || pinch))) return; const x = e.offsetX, y = e.offsetY;
      if (inEvents()) { if (y < 24) { const i = cur.open.partAt(Tm(x)); if (i >= 0) { sel = { part: i }; dirty = true; renderEvent(); } } else { const q = hitEv(x, y); if (q && !q.none) { sel = q; drag = { x, y, q, moved: false }; tl.setPointerCapture(e.pointerId); dirty = true; renderEvent(); return; } if (q) { sel = null; dirty = true; renderEvent(); } } }
      if (e.pointerType === 'touch' && !inEvents()) { drag = { wait: true, x: e.clientX, to: x }; return; } // палец: сначала понять, не прокрутка ли это
      drag = { seek: true }; tl.setPointerCapture(e.pointerId); seek(Tm(x));
    });
    tl.addEventListener('pointermove', (e) => { if (!drag) return; if (drag.wait) { if (Math.abs(e.clientX - drag.x) < 8) return; drag = { seek: true }; tl.setPointerCapture(e.pointerId); } if (drag.seek) { seek(Tm(e.offsetX)); return; } if (Math.abs(e.offsetX - drag.x) + Math.abs(e.offsetY - drag.y) > 4) drag.moved = true; drag.to = [e.offsetX, e.offsetY]; });
    tl.addEventListener('pointercancel', () => { drag = null; });
    tl.addEventListener('pointerup', () => { const d = drag; drag = null; if (d && d.wait) seek(Tm(d.to)); if (!d || d.wait || d.seek || !d.moved || !d.to) return; const L = laneOf.find((l) => l.k === d.q.tr), dt = Math.round((d.to[0] - d.x) / W * (view.b - view.a)), dp = L && L.r && d.q.p >= 0 ? Math.round(-(d.to[1] - d.y) / (L.h - 9) * (L.r[1] - L.r[0])) : 0; edit({ op: 'set', tr: d.q.tr, t: d.q.t, p0: d.q.p, t1: d.q.t + dt, pitch: d.q.p >= 0 ? d.q.p + dp : -1 }, { t: d.q.t + dt, p: d.q.p >= 0 ? d.q.p + dp : -1 }); });
    tl.addEventListener('dblclick', (e) => { if (!inEvents() || !cur || !cur.open) return; const q = hitEv(e.offsetX, e.offsetY); if (!q || !q.none) return; const T = Score.TRACKS[q.tr], L = q.L, t = Math.round(Tm(e.offsetX)), p = T.pitch ? Math.round(L.r[0] + (1 - (e.offsetY - L.y - 5) / (L.h - 9)) * (L.r[1] - L.r[0])) : -1; edit({ op: 'add', tr: q.tr, t, dur: T.pitch ? 300 : 60, vel: 80, pitch: p }, { tr: q.tr, t, p }); });

    // ---------- правка событий ----------
    const undo = [];
    async function edit(e, select) {
      if (!cur || !cur.score) return; undo.push(JSON.stringify(cur.score.edits)); if (undo.length > 100) undo.shift();
      const L = cur.score.edits; // повторная правка того же события не копится
      if (e.op === 'set' && L.length) { const q = L[L.length - 1]; if (q.tr === e.tr && ((q.op === 'set' && (q.t1 == null ? q.t : q.t1) === e.t) || (q.op === 'add' && q.t === e.t)) && (q.pitch == null || e.p0 == null || q.pitch === e.p0)) { if (q.op === 'add') Object.assign(q, { t: e.t1 == null ? q.t : e.t1 }, e.dur == null ? {} : { dur: e.dur }, e.vel == null ? {} : { vel: e.vel }, e.pitch == null ? {} : { pitch: e.pitch }); else { const p0 = q.p0, t = q.t; Object.assign(q, e); q.p0 = p0; q.t = t; } } else L.push(e); } else L.push(e);
      await commit(select);
    }
    async function commit(select) { cur.open = Score.open(cur.score); if (select) sel = Object.assign({}, sel, select); if (sel && sel.tr && !(cur.open.tracks[sel.tr] || []).some((x) => x[0] === sel.t && x[3] === sel.p)) { const l = cur.open.tracks[sel.tr] || [], i = Score.near(l, sel.t, sel.p); sel = i >= 0 ? { tr: sel.tr, t: l[i][0], p: l[i][3], e: l[i] } : null; } refresh('draw'); renderEvent(); renderInfo(); await lib.putScore(cur.score); }
    const evOf = () => (sel && sel.tr ? (cur.open.tracks[sel.tr] || []).find((x) => x[0] === sel.t && x[3] === sel.p) : null);
    function num(label, v, a, b, fn, st) { const l = el('label'), i = el('input'); i.type = 'number'; i.min = a; i.max = b; i.step = st || 1; i.value = v; l.append(el('span', '', label), i); i.onchange = () => fn(clamp(+i.value || 0, a, b)); return l; }
    function renderEvent() {
      const box = $('evBox'); box.textContent = ''; if (!cur || !cur.open) { box.textContent = 'Откройте разобранный трек.'; return; }
      $('undo').disabled = !undo.length; $('evReset').disabled = !cur.score.edits.length;
      if (sel && sel.part != null && cur.open.parts[sel.part]) {
        const p = cur.open.parts[sel.part], g = el('div', 'rb'); g.style.border = '0'; g.appendChild(el('h3', '', 'Часть ' + p.label + ' · ' + fmt(p.t) + '–' + fmt(p.end)));
        const l = el('label'), s = el('select'); Object.keys(Score.PARTS).forEach((k) => { const o = el('option', '', Score.PARTS[k]); o.value = k; s.appendChild(o); }); s.value = p.kind; s.onchange = () => edit({ op: 'set', tr: 'part', t: p.t, kind: s.value, energy: p.energy }); l.append(el('span', '', 'Что это'), s); g.append(l, num('Энергия, %', p.energy, 0, 100, (v) => edit({ op: 'set', tr: 'part', t: p.t, kind: p.kind, energy: v }))); box.appendChild(g); return;
      }
      const e = evOf(); if (!e) { box.appendChild(el('div', 'dim', 'Событие не выбрано.')); renderLanes(); return; }
      const T = Score.TRACKS[sel.tr], g = el('div', 'rb'), S = (x, s2) => edit(Object.assign({ op: 'set', tr: sel.tr, t: sel.t, p0: sel.p }, x), s2); g.style.border = '0'; g.appendChild(el('h3', '', T.name));
      g.append(num('Время, мс', e[0], 0, cur.open.len, (v) => S({ t1: v }, { t: v })), num('Длина, мс', e[1], 0, 60000, (v) => S({ dur: v })), num('Сила, %', e[2], 0, 100, (v) => S({ vel: v })));
      if (e[3] >= 0) g.appendChild(num('Высота (MIDI)', e[3], 0, 127, (v) => S({ pitch: v }, { p: v })));
      const d = el('button', 'w', 'Удалить событие'); d.onclick = () => edit({ op: 'del', tr: sel.tr, t: sel.t, p0: sel.p }); g.appendChild(d); box.appendChild(g); renderLanes();
    }
    function renderLanes() { const n = cur && cur.open ? Score.summary(Object.assign({}, cur.score, { tracks: cur.open.tracks })) : null; $('lanes').textContent = n ? Object.keys(n.events).map((k) => Score.TRACKS[k].name + ' — ' + n.events[k]).join(' · ') + (cur.score.edits.length ? ' · правок ' + cur.score.edits.length : '') : ''; }
    $('undo').onclick = async () => { if (!undo.length) return; cur.score.edits = JSON.parse(undo.pop()); await commit(); };
    $('evReset').onclick = async () => { undo.push(JSON.stringify(cur.score.edits)); cur.score.edits = []; await commit(); };
    $('reAn').onclick = () => { if (cur) { enqueue(cur.key, { first: true }); tip('Разбираю заново — правки останутся'); } };

    // ---------- режимы, ползунки, палитра ----------
    const only = () => $('onlyThis').checked && !!cur;
    const hasOwn = (key) => { const s = lib.sett(key); return !!s && !!(s.preset || s.simple || s.palette || s.rules); }; // у трека свои настройки
    const forTrack = (fn) => { const s = lib.sett(cur.key) || {}; fn(s); lib.setSett(cur.key, s); };
    function setCommon(k, v) { LS.set('music.' + k, v); LS.set('music.commonAt', Date.now()); } // время — для пакета: новее главнее
    function setSimple(k, v) { if (amb) { ambPut({ simple: Object.assign({}, ambSet().simple, { [k]: v }) }); return; } if (only()) forTrack((s) => { s.simple = Object.assign({}, presetNow().simple, s.simple, { [k]: v }); }); else { const c = common(); c.simple = Object.assign({}, c.simple, { [k]: v }); setCommon('commonTune', c); } }
    function setPal(id, colors, pid, what) { const p = { palette: id, colors: colors || null, pid: pid || '' }; if (amb) { ambPut(id === 'auto' ? { palette: '', colors: null, pid: '' } : p); refresh(what); return; } if (only()) forTrack((s) => { Object.assign(s, p); }); else setCommon('commonTune', Object.assign(common(), p)); refresh(what); }
    function chooseSet(id) { if (only()) forTrack((s) => { s.preset = id; delete s.rules; }); else { lib.common = id; setCommon('commonTune', {}); if (cur && lib.sett(cur.key)) forTrack((s) => { delete s.preset; delete s.rules; }); } refresh(); }
    const SL = [['calm', 'спокойно', 'бурно', (v) => 100 - v], ['melody', 'ярче ритм', 'ярче мелодия', (v) => v], ['density', 'реже', 'плотнее', (v) => v], ['dyn', 'ровно', 'тихое — тише', (v) => v], ['bri', 'темнее', 'ярче', (v) => v]];
    SL.forEach(([k, a, b, f], n) => { const e = el('div', 'ends dim'), i = el('input'); e.append(el('span', '', a), el('span', '', b)); i.type = 'range'; i.min = k === 'bri' ? 5 : 0; i.max = 100; i.id = 's_' + k; i.setAttribute('aria-label', a + ' — ' + b); let tm = 0; i.addEventListener('input', () => { setSimple(k, f(+i.value)); clearTimeout(tm); tm = setTimeout(() => refresh('draw'), 90); }); i.addEventListener('change', () => refresh()); $(n < 2 ? 'sl1' : 'sl2').append(e, i); });
    const curPreset = () => (live ? live.preset : amb ? amb.preset : cur && cur.preset);
    function renderModes() {
      const id = amb ? ambSet().id : live ? lib.common : setId(), box = $('sets'); box.textContent = ''; let mine = false;
      const card = (pid, name, note, own) => { const b = el('button', pid === id ? 'on' : ''); b.append(name); if (note) b.appendChild(el('small', '', note)); b.onclick = () => (amb ? (ambPut({ id: pid, simple: {}, palette: '', colors: null, pid: '' }), refresh()) : chooseSet(pid)); b.dataset.set = pid; if (ownPreset(pid)) { holdable(b, pid); mine = true; } box.appendChild(b); }, hint = () => { const h = $('setsHint'); h.style.display = mine ? '' : 'none'; h.textContent = PHONE ? 'Долгое нажатие на свой режим — переименовать или удалить' : 'Долгое нажатие или правая кнопка мыши на своём режиме — переименовать или удалить'; };
      $('modesT').textContent = amb ? 'Вид света без музыки' : 'Режим'; if (amb) { Ambient.LIST.concat(ambOwn()).forEach((p) => card(p.id, p.name, p.note)); $('again').style.display = 'none'; hint(); return; }
      card('auto', 'Режиссёр', cur && cur.open && !live ? Director.direct(cur.open).note : 'сам подбирает под каждый трек'); lib.presets().filter((p) => !p.amb).forEach((p) => card(p.id, p.name, p.note)); hint();
      $('again').style.display = id === 'auto' && !live ? '' : 'none';
    }
    // ---------- свои режимы: переименовать, удалить (долгое нажатие, правая кнопка мыши, голос) ----------
    const norm1 = (s) => Talk.words(s).join(' '), READY = () => [{ id: 'auto', name: 'Режиссёр' }].concat(Presets.LIST, Ambient.LIST), ownPreset = (id) => (Presets.get(id) || Ambient.get(id) ? null : lib.preset(id));
    // горит то, что поменяется, — лента плавно гаснет и загорается уже новым; dip — множитель яркости для такта
    let dip = null; const D_OUT = 700, D_IN = 1300; const dipGain = () => { if (!dip) return 1; const p = performance.now() - dip.at; if (!dip.done) return Math.max(0, 1 - p / D_OUT); if (p >= D_IN) { dip = null; return 1; } return (p / D_IN) ** 1.5; };
    async function soft(lit, fn) { while (dip && !dip.done) await dip.wait; if (!lit || !show.wanted) return fn(); const d = dip = { at: performance.now(), done: false }; d.wait = new Promise((r) => setTimeout(r, D_OUT)); await d.wait; try { return fn(); } finally { d.done = true; d.at = performance.now(); } }
    const litBy = (id) => (amb ? ambSet().id === id : live ? lib.common === id : !!cur && setId() === id);
    // → снимок для возврата: сам режим и что было выбрано
    async function removeMode(id) {
      const p = ownPreset(id); if (!p) return null;
      return soft(litBy(id), () => { const q = lib.removePreset(id); if (!q) return null; if (lib.common === id) { q.tune = common(); lib.common = 'auto'; setCommon('commonTune', {}); q.common = true; } if (ambSet().id === id) { q.amb = ambSet(); ambPut({ id: Ambient.DEFAULT, simple: {}, palette: '', colors: null, pid: '' }); if (amb) amb.calm = -1; } refresh(); return q; });
    }
    // вернуть; то, что с тех пор выбрали сами, не трогать
    function returnMode(q) {
      const mine = (q.common && lib.common === 'auto' && !amb) || (q.amb && amb && ambSet().id === Ambient.DEFAULT) || (!amb && cur && (lib.sett(cur.key) || {}).preset === q.p.id);
      return soft(mine, () => { lib.putBack(q); if (q.common && lib.common === 'auto') { lib.common = q.p.id; setCommon('commonTune', q.tune); } if (q.amb && ambSet().id === Ambient.DEFAULT) { ambPut(q.amb); if (amb) amb.calm = -1; } refresh(); });
    }
    function renameMode(id, name) { const n = norm1(name), twin = READY().concat(lib.presets()).find((p) => p.id !== id && norm1(p.name) === n && n); if (twin) return 'Режим «' + twin.name + '» уже есть — выберите другое название.'; const bad = lib.renamePreset(id, name); if (!bad) refresh(); return bad; }
    async function dropMode(id) { $('tip').style.display = 'none'; const q = await removeMode(id); if (q) tip('Режим «' + q.p.name + '» удалён', false, { text: 'Вернуть', fn: () => returnMode(q).then(() => tip('Режим «' + q.p.name + '» снова в списке')) }); }
    function modeMenu(id) {
      const p = ownPreset(id); if (!p) return;
      dialog('Режим «' + p.name + '»', (box) => {
        const f = el('form', 'row'), i = el('input', 'grow'), ok = el('button', 'on', 'Переименовать'), why = el('div', 'dim bad'), del = el('button', '', 'Удалить режим'); i.type = 'text'; i.id = 'mdName'; i.maxLength = 60; i.value = p.name; i.setAttribute('aria-label', 'Новое название'); ok.id = 'mdRename'; del.id = 'mdDel'; del.type = 'button'; why.id = 'mdWhy'; f.append(i, ok); f.style.flexWrap = 'wrap'; i.style.flexBasis = '150px';
        f.onsubmit = (e) => { e.preventDefault(); if (i.value.trim() === p.name) { closeDlg(); return; } const bad = renameMode(id, i.value); if (bad) { why.textContent = bad; return; } closeDlg(); tip('Теперь режим называется «' + lib.preset(id).name + '»', false, { text: 'Вернуть', fn: () => { lib.renamePreset(id, p.name); refresh(); } }); };
        del.onclick = () => { closeDlg(); dropMode(id); }; box.append(f, why, del);
      }, 'Закрыть');
    }
    // голосом; → {bad} или {say, back}
    async function modeOrder(o2) {
      const own = lib.presets().filter((p) => !p.ready), nm = norm1(o2.name || ''), what = o2.act === 'del' ? 'удалить' : 'переименовать'; let p = null;
      if (nm) { p = own.find((x) => norm1(x.name) === nm); if (!p) { const r = READY().find((x) => norm1(x.name) === nm); return { bad: r ? '«' + r.name + '» — готовый режим, его нельзя ' + what + '.' : 'Режима «' + o2.name + '» нет.' }; } }
      else if (o2.now) { p = ownPreset(amb ? ambSet().id : live ? lib.common : setId()); if (!p) return { bad: '«' + modeName() + '» — готовый режим, его нельзя ' + what + '.' }; } else return { bad: 'Какой режим ' + what + '? Скажите с названием: «' + (o2.act === 'del' ? 'Удали режим Вечер' : 'Переименуй режим Вечер в Закат') + '».' };
      if (o2.act === 'ren') { if (!o2.to) return { bad: 'Как назвать? Скажите: «Переименуй режим ' + p.name + ' в …».' }; const was = p.name, bad = renameMode(p.id, o2.to); return bad ? { bad } : { say: 'Режим «' + was + '» теперь называется «' + lib.preset(p.id).name + '».', back: () => { lib.renamePreset(p.id, was); refresh(); } }; }
      const q = await removeMode(p.id); return q ? { say: 'Удалила режим «' + p.name + '».', back: () => returnMode(q) } : { bad: 'Режима «' + p.name + '» уже нет.' };
    }
    // долгое нажатие пальцем или мышью; палец поехал — это прокрутка
    function holdable(b, id) {
      let t = 0, at = null, held = false; const off2 = () => { clearTimeout(t); at = null; }, fire = () => { off2(); held = true; setTimeout(() => { held = false; }, 700); if ($('dlg').style.display !== 'flex') modeMenu(id); }; b.dataset.own = '1';
      b.addEventListener('pointerdown', (e) => { if (e.button) return; off2(); held = false; at = [e.clientX, e.clientY]; t = setTimeout(fire, 550); }); b.addEventListener('pointermove', (e) => { if (at && Math.hypot(e.clientX - at[0], e.clientY - at[1]) > 10) off2(); }); ['pointerup', 'pointercancel', 'pointerleave'].forEach((n) => b.addEventListener(n, off2));
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!held) fire(); }); b.addEventListener('click', (e) => { if (held) { held = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
    }
    const modeName = () => { if (amb) return ambBase(ambSet().id).name; const id = live ? lib.common : setId(); return id === 'auto' ? (live ? 'Универсальный (режиссёру нужен разобранный трек)' : 'Режиссёр') : (lib.preset(id) || {}).name || ''; };
    function renderTune() { const P = curPreset(); ['sl2more'].forEach((k) => { if ($(k)) $(k).style.display = amb ? 'none' : ''; }); $('s_melody').style.display = $('s_melody').previousSibling.style.display = $('s_dyn').style.display = $('s_dyn').previousSibling.style.display = $('s_density').style.display = $('s_density').previousSibling.style.display = amb ? 'none' : ''; $('modeNow').textContent = modeName(); if (P) SL.forEach(([k, , , f]) => { const i = $('s_' + k); if (document.activeElement !== i) i.value = f(P.simple[k]); }); }
    // какой набор цветов сейчас: 'auto', готовый, свой или цвета без набора (настроены раньше)
    function setNow() { const c = amb ? ambSet() : common(), P = curPreset() || (c.palette ? palOf(c) : null); if (!P) return { id: 'auto' }; if (P.palette !== 'custom') return { id: P.palette }; const s = (P.pid && colorSets.get(P.pid)) || colorSets.find(P.colors); return { id: s ? s.id : '', c: P.colors }; }
    let palUi = null, palT = 0;
    function renderColors() {
      if (palUi) { palUi.draw(); return; }
      palUi = ColorPick.panel($('pals'), { auto: true, tip, value: setNow, removed: (id, c) => setPal('custom', c, ''), pick: (id, c, live2) => { const f = () => (id === 'auto' || Colors.READY[id] ? setPal(id) : setPal('custom', c, id, live2 ? 'draw' : null)); clearTimeout(palT); if (live2) palT = setTimeout(f, 40); else f(); } });
    }
    $('again').onclick = () => { if (!cur) return; const s = lib.sett(cur.key) || {}; s.seed = (s.seed || 0) + 1; delete s.rules; lib.setSett(cur.key, s); refresh(); tip('Вариант ' + (s.seed + 1) + ' — только для этого трека'); };
    $('reset').onclick = () => { lib.setSett(cur.key, null); $('onlyThis').checked = false; refresh(); tip('У этого трека снова общие настройки'); };
    $('onlyThis').onchange = () => renderOpts(); $('modeGo').onclick = () => go('play');

    // ---------- «Подробно»: правила ----------
    let openRule = null;
    const editable = () => { const id = setId(); return cur && ((lib.sett(cur.key) || {}).rules || id === 'auto' || only()) ? 'track' : id; };
    // сохранить правила: набор трека — как исключение; готовый набор — своей копией
    function saveRules(rules, quiet) {
      if (editable() === 'track') { const s = lib.sett(cur.key) || {}; s.rules = rules; lib.setSett(cur.key, s); }
      else { const id = setId(), p = lib.preset(id), own = lib.savePreset(Object.assign({}, p, { rules, name: Presets.get(id) ? p.name + ' — мой' : p.name, id: Presets.get(id) ? 'my-' + Date.now().toString(36) : id })); if (own.id !== id) { lib.common = own.id; tip('Сделана ваша копия набора: «' + own.name + '»'); } }
      refresh(quiet ? 'draw' : null);
    }
    const describe = (r) => Fx.SOURCES[r.src.tr].name + (r.src.tr === 'curve' ? ' «' + Score.CURVES[r.src.curve].toLowerCase() + '»' : '') + ' → ' + Fx.EFFECTS[r.fx].name.toLowerCase() + (Fx.EFFECTS[r.fx].kind === 'hit' ? ', ' + Fx.POS[r.where.pos].toLowerCase() : '');
    function renderRules() {
      const box = $('rules'); box.textContent = ''; if (!cur || !cur.preset) { box.textContent = 'Откройте разобранный трек.'; return; }
      const R = cur.preset.rules, cnt = show.sceneFor(60) ? show.sceneFor(60).counts() : {};
      const s = $('setSel'), id = setId(); s.textContent = ''; [{ id: 'auto', name: 'Режиссёр (свой для каждого трека)' }].concat(lib.presets().filter((p) => !p.amb)).forEach((p) => { const o = el('option', '', p.name); o.value = p.id; s.appendChild(o); }); s.value = id;
      const mine = id !== 'auto' && !Presets.get(id); $('setName').value = id === 'auto' ? 'Режиссёр' : lib.preset(id).name; $('setName').disabled = $('setDel').disabled = !mine;
      $('setHint').textContent = editable() === 'track' ? 'Правила этого трека: ваши изменения не затронут остальные.' : mine ? 'Свой набор: изменения — для всех треков, где он выбран.' : 'Готовый набор: при первой правке сделается ваша копия.';
      R.forEach((r, i) => {
        const b = el('div', 'rule' + (r.on ? '' : ' off')), h = el('div', 'rh'), c = el('input'), lamp = el('em'), n = el('button', 'nm'), so = el('button', 'sm' + (solo === r.id ? ' on' : ''), 'S'), mu = el('button', 'sm' + (mute[r.id] ? ' on' : ''), 'M');
        c.type = 'checkbox'; c.checked = r.on; c.title = 'Включено'; c.onchange = () => { const q = R.slice(); q[i] = Object.assign({}, r, { on: c.checked }); saveRules(q); }; lamp.dataset.r = r.id;
        n.append(el('span', '', r.name || describe(r)), el('small', '', describe(r) + (cnt[r.id] != null && Fx.EFFECTS[r.fx].kind === 'hit' ? ' · ' + cnt[r.id] : ''))); n.onclick = () => { openRule = openRule === r.id ? null : r.id; renderRules(); };
        so.title = 'Послушать только этот слой'; so.onclick = () => { solo = solo === r.id ? null : r.id; refresh(); }; mu.title = 'Заглушить на время'; mu.onclick = () => { mute = Object.assign({}, mute, { [r.id]: !mute[r.id] }); refresh(); };
        h.append(c, lamp, n, so, mu); b.appendChild(h); if (openRule === r.id) b.appendChild(ruleForm(r, i, R)); box.appendChild(b);
      });
    }
    function ruleForm(r, i, R) {
      const f = el('div', 'rb'); let tm = 0; const d = JSON.parse(JSON.stringify(r));
      const put = (redraw) => { const q = R.slice(); q[i] = Fx.normRule(d, i); R = q; clearTimeout(tm); tm = setTimeout(() => { saveRules(q, !redraw); }, redraw ? 0 : 120); };
      const at = (path) => path.split('.').reduce((o, k) => o[k], d), set = (path, v) => { const p = path.split('.'), k = p.pop(); p.reduce((o, x) => o[x], d)[k] = v; };
      const h = (t) => f.appendChild(el('h3', '', t));
      const pick = (label, path, opts, redraw) => { const l = el('label'), s = el('select'); Object.keys(opts).forEach((k) => { const o = el('option', '', opts[k].name || opts[k]); o.value = k; s.appendChild(o); }); s.value = at(path); s.dataset.f = path; s.onchange = () => { set(path, s.value); put(redraw !== false); }; l.append(el('span', '', label), s); f.appendChild(l); return s; };
      const range = (label, path, a, b, st, show2, w) => { const l = el('label', w ? 'w' : ''), t = el('span', '', label), v = el('b'), n = el('input'), sq = b > 1500; const to = (x) => (sq ? Math.sqrt((x - a) / (b - a)) * 1000 : x), from = (x) => (sq ? Math.round(a + (b - a) * (x / 1000) ** 2) : x); n.type = 'range'; n.min = sq ? 0 : a; n.max = sq ? 1000 : b; n.step = sq ? 1 : st; n.value = to(at(path)); n.dataset.f = path; const txt = () => { v.textContent = show2 ? show2(at(path)) : at(path); }; txt(); t.appendChild(v); n.oninput = () => { set(path, from(+n.value)); txt(); put(); }; l.append(t, n); f.appendChild(l); };
      const chips = (label, path, list) => { const w = el('div', 'w'); w.appendChild(el('div', 'dim', label)); const c = el('div', 'chips'); list.forEach(([k, t]) => { const b = el('button', at(path).includes(k) ? 'on' : '', t); b.onclick = () => { const q = at(path), j = q.indexOf(k); if (j >= 0) q.splice(j, 1); else q.push(k); b.classList.toggle('on', j < 0); put(); }; c.appendChild(b); }); w.appendChild(c); f.appendChild(w); };
      const check = (label, path) => { const l = el('label', 'ck'), c = el('input'); c.type = 'checkbox'; c.checked = !!at(path); c.onchange = () => { set(path, c.checked); put(); }; l.append(c, label); f.appendChild(l); };
      const pc = (v) => Math.round(v) + ' %', ms = (v) => (v >= 1000 ? (v / 1000).toFixed(1) + ' с' : Math.round(v) + ' мс'), flow = Fx.EFFECTS[r.fx].kind === 'flow', src = Fx.SOURCES[r.src.tr], nn = (p) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'H'][p % 12] + (Math.floor(p / 12) - 1);
      { const l = el('label', 'w'), n = el('input'); n.type = 'text'; n.maxLength = 60; n.value = r.name; n.placeholder = describe(r); n.onchange = () => { d.name = n.value; put(true); }; l.append(el('span', '', 'Название'), n); f.appendChild(l); }
      h('Что слушать'); pick('Источник', 'src.tr', Fx.SOURCES);
      if (src.kind === 'curve') pick('Кривая', 'src.curve', Score.CURVES); else { range('Каждое', 'src.every', 1, 16, 1, (v) => (v === 1 ? 'каждое' : v + '-е')); if (r.src.every > 1) range('Начать с', 'src.off', 0, r.src.every - 1, 1, (v) => (v + 1) + '-го'); }
      range('Сила от', 'src.vmin', 0, 100, 1, pc); range('Сила до', 'src.vmax', 0, 100, 1, pc);
      if (src.pitch) { range('Ноты от', 'src.pmin', 0, 127, 1, nn); range('Ноты до', 'src.pmax', 0, 127, 1, nn); }
      if (src.kind === 'track') range('Уверенность разбора от', 'src.cmin', 0, 100, 1, pc, true);
      if (src.kind !== 'curve') chips('Доли такта (пусто — все)', 'src.beats', Array.from({ length: cur.open.score.meter || 4 }, (_, k) => [k, k + 1 + '-я']));
      chips('Виды частей (пусто — все)', 'src.parts', Object.keys(Score.PARTS).map((k) => [k, Score.PARTS[k]]));
      if (cur.open.parts.length > 1 && (editable() === 'track' || r.src.at.length)) chips('Места этого трека (пусто — все)', 'src.at', cur.open.parts.map((p, k) => [k, fmt(p.t) + ' ' + p.label]));
      h('Что делать'); pick('Приём', 'fx', Object.fromEntries(Object.entries(Fx.EFFECTS).filter(([, v]) => (v.kind === 'flow') === flow)));
      if (['flash', 'pulse', 'wave', 'comet', 'note', 'fill', 'sparks', 'bed', 'level'].includes(r.fx)) range(r.fx === 'bed' ? 'Крупность' : 'Размер', 'p.size', 0.01, 1, 0.01, (v) => pc(v * 100));
      if (['wave', 'comet', 'wash', 'breathe'].includes(r.fx)) range('Длится, долей', 'p.time', 0.25, 16, 0.25); if (r.fx === 'bed') range('Медленность', 'p.time', 0.5, 30, 0.5, (v) => v + ' с');
      if (['sparks', 'shimmer'].includes(r.fx)) range('Сколько', 'p.count', 1, 60, 1); if (r.fx === 'strobe') range('Частота', 'p.rate', 1, 30, 1, (v) => v + ' Гц');
      if (['comet', 'wash', 'fill'].includes(r.fx)) pick('Направление', 'p.dir', Fx.DIRS, false); if (['note', 'flash', 'pulse'].includes(r.fx)) check('держать, пока звучит нота', 'p.hold'); if (r.fx === 'note') range('Скольжение между нотами', 'p.glide', 0, 100, 1, pc);
      h('Где'); range('От', 'where.a', 0, 0.98, 0.01, (v) => pc(v * 100)); range('До', 'where.b', 0.02, 1, 0.01, (v) => pc(v * 100)); if (!flow || r.fx === 'level') pick('Точка', 'where.pos', Fx.POS, false); check('зеркально от центра', 'where.mirror');
      h('Каким светом'); const custom = /^#/.test(r.col), cs = pick('Цвет', 'col', Object.assign({}, Fx.COLS, { [custom ? r.col : '#FF8000']: 'Свой цвет…' })); void cs;
      if (custom) { const l = el('label'), c = el('input'); c.type = 'color'; c.value = r.col.toLowerCase(); c.onchange = () => { d.col = c.value.toUpperCase(); put(true); }; l.append(el('span', '', 'Свой'), c); f.appendChild(l); }
      range('Яркость', 'bri', 0, 100, 1, pc); if (r.fx !== 'dark') range(flow ? 'Насколько слушать кривую' : 'Зависит от силы', 'follow', 0, 100, 1, pc);
      if (!flow) { range('Появление', 'att', 0, 3000, 1, ms); range('Угасание', 'dec', 10, 8000, 1, ms); range('Не чаще', 'gap', 0, 5000, 1, ms); range('Вероятность', 'prob', 0, 100, 1, pc); range('Приглушить остальное', 'duck', 0, 100, 1, pc); }
      range('Слой (выше — поверх)', 'prio', 0, 9, 1); pick('Смешивание', 'mix', Fx.MIX, false);
      const bt = el('div', 'row w'), cp = el('button', 'grow', 'Копия'), dl = el('button', 'grow', 'Удалить'); cp.onclick = () => { const q = R.slice(), n = JSON.parse(JSON.stringify(q[i])); n.id = 'u' + Date.now().toString(36); n.name = (n.name || describe(n)) + ' — копия'; q.splice(i + 1, 0, n); openRule = n.id; saveRules(q); }; dl.onclick = () => { const q = R.slice(); q.splice(i, 1); openRule = null; if (solo === r.id) solo = null; saveRules(q); }; bt.append(cp, dl); f.appendChild(bt); return f;
    }
    $('ruleAdd').onclick = () => { if (!cur || !cur.preset) return; const r = Fx.normRule({ id: 'u' + Date.now().toString(36), name: 'Новое правило', src: { tr: 'kick' }, fx: 'flash', p: { size: 0.4 }, where: { pos: 'center' } }); openRule = r.id; saveRules(cur.preset.rules.concat([r])); };
    $('setSel').onchange = () => chooseSet($('setSel').value);
    $('setName').onchange = () => { const p = lib.preset(setId()); if (p && !Presets.get(p.id)) { p.name = $('setName').value.trim() || p.name; lib.savePreset(p); refresh(); } };
    $('setCopy').onclick = () => { if (!cur) return; const n = lib.savePreset(Object.assign({}, cur.preset, { id: 'my-' + Date.now().toString(36), name: (setId() === 'auto' ? cur.t.name.replace(/\.\w+$/, '').slice(0, 40) : lib.preset(setId()).name) + ' — мой', rules: cur.preset.rules.map((r) => Object.assign({}, r, { src: Object.assign({}, r.src, { at: [] }) })) })); lib.common = n.id; const s = lib.sett(cur.key); if (s) { delete s.rules; delete s.preset; lib.setSett(cur.key, s); } refresh(); tip('Набор «' + n.name + '» — теперь общий для всех треков'); };
    $('setDel').onclick = () => dropMode(setId());
    $('setSave').onclick = () => { if (!cur) return; const p = cur.preset, a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lib.presetFile(p)], { type: 'application/json' })); a.download = 'Набор ' + p.name.replace(/[^\p{L}\p{N} ._-]/gu, '') + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
    $('setOpen').onclick = () => $('setFile').click(); $('setFile').onchange = async () => { const f = $('setFile').files[0]; $('setFile').value = ''; if (!f) return; try { const p = lib.takePreset(await f.text()); lib.common = p.id; refresh(); tip('Набор «' + p.name + '» добавлен'); } catch (e) { tip(e.message, true); } };

    // ---------- ленты ----------
    function renderStrips() {
      $('stripMode').value = UI.stripMode; const box = $('strips'); box.textContent = ''; const l = fleet.selected();
      if (!l.length) { box.appendChild(el('div', 'dim', 'Контроллер пока не найден.')); return; }
      l.forEach((d) => { let c = UI.strips.find((s) => (s.mac && s.mac === d.mac) || s.ip === d.ip); const r = el('div', 'box'), w = el('div', 'row wrap'), w2 = el('div', 'row dim'), get = () => { if (!c) { c = { ip: d.ip, mac: d.mac, a: 0, b: 1 }; UI.strips.push(c); } return c; }, n = (d.client && d.client.count) || 0, save = () => { saveUI(); show.layout({ strips: UI.strips }); dirty = true; };
        r.style.margin = '0'; r.appendChild(el('div', '', fleet.name(d) + (n ? ' · светодиодов ' + n : ' · нет связи'))); w.style.cssText = 'gap:4px 16px;margin:6px 0'; const mk = (t, k) => { const x = el('label', 'dim row'), i = el('input'); i.type = 'checkbox'; i.checked = !!(c && c[k]); i.onchange = () => { get()[k] = i.checked; save(); }; x.append(i, t); w.appendChild(x); }; mk('с конца', 'rev'); mk('замкнута в кольцо', 'loop');
        r.append(w, w2); if (n) { const mkn = (t, k, dv) => { const i = el('input'); i.type = 'number'; i.min = 0; i.max = n; i.value = Math.round((c && c[k] != null ? c[k] : dv) * n); i.title = t; i.onchange = () => { get()[k] = clamp(+i.value / n, 0, 1); save(); }; w2.append(i); }; w2.append('Работают с'); mkn('С какого светодиода', 'a', 0); w2.append('по'); mkn('По какой светодиод', 'b', 1); } box.appendChild(r); });
    }
    $('stripMode').onchange = () => { UI.stripMode = $('stripMode').value; saveUI(); show.layout({ mode: UI.stripMode }); dirty = true; };

    // ---------- разделы ----------
    function renderOpts() {
      const m = $('main'); m.dataset.sec = sec; m.dataset.tab = tab; document.querySelectorAll('#nav button').forEach((b) => { b.classList.toggle('on', b.dataset.sec === sec); b.setAttribute('aria-current', b.dataset.sec === sec); });
      document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab)); TABS.concat(PHONE ? ['rules', 'events'] : []).forEach((t) => { $('tab-' + t).style.display = tab === t ? '' : 'none'; });
      $('scope').style.display = cur && !live && !amb && (sec === 'play' || ['tune', 'colors', 'rules'].includes(tab)) ? '' : 'none'; $('reset').style.display = cur && !live && !amb && ['tune', 'colors', 'rules'].includes(tab) && lib.sett(cur.key) ? '' : 'none';
      if (sec === 'play') renderModes(); if (sec !== 'light') return;
      if (tab === 'tune') renderTune(); if (tab === 'colors') renderColors(); if (tab === 'parts') parts.show($('tab-parts')); if (tab === 'strips') renderStrips(); if (tab === 'rules') renderRules(); if (tab === 'events') { renderEvent(); renderLanes(); }
    }
    function go(s2, t2) { const was = sec + inEvents(); sec = UI.sec = s2; if (t2 && TABS.includes(t2)) tab = UI.tab = t2; saveUI(); sel = null; renderOpts(); if (was !== sec + inEvents()) dirty = true; if (NARROW.matches) root.scrollTo(0, 0); else $('side').scrollTop = 0; }
    document.querySelectorAll('#nav button').forEach((b) => { b.onclick = () => go(b.dataset.sec); });
    document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => { go('light', b.dataset.tab); dirty = true; }; });
    // темп: один на весь трек или как он меняется
    function tempoText(s) { const m = root.Grid.tempo(s.beats).map((x) => Math.round(x.bpm)).filter((v, i, a) => !i || Math.abs(v - a[i - 1]) > 1); return m.length < 2 ? Math.round(s.bpm) + ' уд/мин' : m.length < 6 ? 'темп ' + m.join(' → ') : 'темп меняется, ' + Math.min(...m) + '–' + Math.max(...m) + ' уд/мин'; }
    function renderInfo() { const s = cur && cur.score; const nm = amb ? 'Свет без музыки' : live ? 'Звук компьютера' : cur ? cur.t.name.replace(/\.[a-z0-9]{2,5}$/i, '') : 'Трек не выбран'; $('title').textContent = nm; $('miniName').textContent = nm; $('info').textContent = amb ? 'Вид «' + modeName() + '» — вид, цвета и скорость меняются в «Играть» и «Свет».' : live ? 'Свет идёт за звуком компьютера: без заглядывания вперёд, поэтому сбросы угадываются хуже, чем в разобранном файле.' : s ? tempoText(s) + ', ' + s.meter + '/4' + (s.tonic >= 0 ? ', ' + ['до', 'до♯', 'ре', 'ре♯', 'ми', 'фа', 'фа♯', 'соль', 'соль♯', 'ля', 'ля♯', 'си'][s.tonic] + (s.mode === 'minor' ? ' минор' : ' мажор') : '') + ' · частей ' + s.parts.length + (PHONE ? (APP && s.engine !== 'ai' ? ' · разобрал телефон, грубее' : '') : ', фраз ' + cur.open.phrases.length + ' · ' + (s.engine === 'ai' ? 'разобрано нейросетью' + (s.ev < (ai ? ai.ev() : root.MusicAi.EV) ? ' (прежней — можно точнее: «Треки» → «Разобрать точнее»)' : '') : 'разобрано без нейросети' + (ai && ai.state.ok ? ' — «Треки» → «Разобрать точнее»' : PHONE ? ' — точнее разберёт компьютер: пакет с него' : ''))) : ''; }

    // ---------- свет на ленту ----------
    function renderLight() {
      const on = show.wanted, st = show.stat(), n = fleet.selOnline().length; $('lightOn').classList.toggle('on', on); $('lightOn').textContent = 'Свет на ленту: ' + (on ? 'включён' : 'выключен'); $('miniLight').classList.toggle('on', on); $('miniLight').textContent = on ? 'Свет вкл' : 'Свет выкл';
      $('dot').className = 'dot ' + (n ? 'ok' : fleet.selected().length ? '' : 'none'); $('devs').textContent = n ? fleet.selOnline().map((d) => fleet.name(d) + ' (' + ((d.client && d.client.count) || '?') + ')').join(', ') : fleet.selected().length ? 'нет связи с контроллером' : 'контроллер не найден';
      if (on && st.length) msg(st.map((s) => (s.via === 'udp' ? 'Каждый светодиод отдельно, ' + Math.round(s.fps) + ' кадров/с' : s.via === 'ws' ? 'Запасной канал (кусками ленты)' + (s.why ? ': ' + s.why : '') : 'Подключаю…')).join(' · ') + (off() ? ' · сдвиг ' + off() + ' мс' : '') + parts.brief()); else if (on && !n) msg('Свет включится, как только контроллер появится в сети'); else if (!on && !$('msg').classList.contains('bad')) msg(!n && NARROW.matches ? 'Свет: ' + $('devs').textContent : ''); // на телефоне наверху — только точка
    }
    function light(v, x) { const no = v && game.bar(); if (no) { tip(no, true); v = false; } tail = null; if (v) { Host.bus({ type: 'take' }, 'music'); } show.light(v, x); UI.light = !!v; saveUI(); if (v) parts.lit(); else parts.stop('свет на ленту выключен'); renderLight(); awake(); }
    $('lightOn').onclick = $('miniLight').onclick = () => light(!show.wanted);
    show.on((t, d) => { if (t === 'override') { parts.stop('управление взяло другое устройство', true); UI.light = false; saveUI(); tip('На «' + fleet.name(d) + '» управление взяло другое устройство (аварийная кнопка или показ) — музыка света остановлена', true); renderLight(); awake(); } else renderLight(); });
    Host.onBus((m) => { if (!m) return; if (m.type === 'voice') { LS.set('voice.ask', 0); if (voice) voice.press(); return; } if (m.type === 'stop') { noLamp(false); setTimeout(() => over.mark(), 700); } if (m.type === 'take') parts.stop('на пульте начался показ'); if (m.type === 'stop' || m.type === 'take') { if (show.wanted) { light(false, { quiet: m.type === 'stop' }); tip(m.type === 'stop' ? 'Нажата аварийная кнопка — музыка света остановлена' : 'На пульте начался показ — музыка света остановлена'); } } }, 'music');
    // аварийная кнопка: слои убрать сразу; calm — погасили голосом, тогда на время ответа загораться можно (если так настроено)
    const noLamp = (calm) => { parts.stop(calm ? 'свет погашен' : 'нажата аварийная кнопка', true); over.kill(); over.alarm.reset(); LS.set('lamp.calm', calm); };
    async function blast(kind, calm) {
      noLamp(!!calm);
      if (finder) finder.stop(); light(false, { quiet: true }); Host.bus({ type: 'stop', kind: kind === 'on' ? 'light' : 'dark' }, 'music'); if (Host.game && Host.game.kind === 'phone') Host.game.cmd('alarm', kind === 'on' ? 'light' : 'dark', '*').catch(() => {}); const rgb = root.Scene.rgb(LS.get('emColor', '#ffdbba')), bri = Math.max(1, Math.round(+LS.get('emBri', 80) * 255 / 100));
      const r = await fleet.broadcast(kind === 'on' ? (d, c) => Fleet.emergencyBody(c, rgb || [255, 219, 186], bri) : (d, c) => Fleet.blackoutBody(c), { tries: 20, retry: 1500 }); over.mark(); const bad = r.filter((x) => !x.ok).length; tip((kind === 'on' ? 'Аварийный свет включён' : 'Всё погашено') + (bad ? ', но ' + bad + ' контроллер не ответил' : ''), !!bad);
    }
    $('emOn').onclick = () => blast('on'); $('emOff').onclick = () => blast('off');

    // ---------- голос (voice.js): что сейчас горит, выполнить приказ, снимок для «Отменить» ----------
    const clean = (n) => String(n || '').replace(/\.[a-z0-9]{2,5}$/i, ''), hasMusic = () => !amb && (playing() || !!live);
    function lookNow() {
      const P = curPreset(), id = amb ? ambSet().id : live ? lib.common : cur ? setId() : lib.common; let c = null; if (P) { if (P.palette === 'custom') c = P.colors; else if (P.palette === 'auto') { const l = cur && cur.open && !amb && !live ? Fx.autoPalettes(cur.open) : ['neon'], q = cur && cur.open ? cur.open.parts[Math.max(0, cur.open.partAt(clock.heard()))] : null; c = (Colors.READY[l[(q ? q.label.charCodeAt(0) - 65 : 0) % l.length]] || {}).c; } else c = (Colors.READY[P.palette] || {}).c; }
      return { colors: c && c.length === 5 && c.every(Colors.hex) ? c.slice() : Colors.READY.gold.c.slice(), scene: Talk.SCENES[id] ? id : amb ? 'a-glow' : 'uni', bri: P ? P.simple.bri : 100, speed: P ? 100 - P.simple.calm : 40, id: id || 'auto', melody: P ? P.simple.melody : 50, music: hasMusic() };
    }
    // громкость трека голосом: плавно, за полсекунды; посреди перехода между треками — после него
    function setVol(v) { UI.vol = Math.min(100, Math.max(0, Math.round(v))); saveUI(); $('vol').value = UI.vol; if (ctx && !xf) decks.forEach((d) => { d.g.gain.cancelScheduledValues(0); d.g.gain.setTargetAtTime(UI.vol / 100, ctx.currentTime, 0.17); }); }
    const TOMUS = { 'a-glow': 'calm', 'a-waves': 'calm', 'a-breathe': 'calm', 'a-stars': 'melody', 'a-fire': 'uni', 'a-lines': 'melody', 'a-storm': 'club', 'a-still': 'calm' };
    function runLook(o2) {
      const now = lookNow(), hm = hasMusic(), own = o2.mode && lib.preset(o2.mode); let sc = o2.scene || '', music = o2.music === false ? false : own ? !own.amb : sc ? Talk.isMusic(sc) : hm;
      if (hm && o2.music !== false && sc && !Talk.isMusic(sc)) { sc = TOMUS[sc]; music = true; } // играет музыка — вид под музыку
      if (music && !hm) { if (own || Talk.isMusic(sc)) { lib.common = own ? own.id : sc; setCommon('commonTune', {}); if (!amb && !show.wanted) { refresh(); return { say: 'Режим «' + (own ? own.name : Talk.SCENES[sc][0]) + '» выбран — включите музыку' }; } if (!o2.colors && o2.bri == null && !o2.briBy) { refresh(); return { say: 'Режим «' + (own ? own.name : Talk.SCENES[sc][0]) + '» выбран — заработает с музыкой' }; } } music = false; sc = ''; }
      const w = Talk.apply(Object.assign({}, o2, { scene: sc || undefined }), now), set = o2.set && colorSets.get(o2.set), newC = !!(o2.colors || o2.add || o2.drop || o2.shift);
      if (music) {
        if (own) chooseSet(own.id); else if (sc) chooseSet(sc); if (w.speed !== now.speed) setSimple('calm', 100 - w.speed); if (w.bri !== now.bri || sc || own) setSimple('bri', w.bri); if (o2.melody != null) setSimple('melody', o2.melody);
        if (set) { if (set.ready) setPal(set.id); else setPal('custom', set.c, set.id); } else if (newC || sc) setPal('custom', w.colors, ''); else refresh();
      } else {
        const s = ambSet(), p = { simple: Object.assign({}, s.simple) }; if (own || sc) { p.id = own ? own.id : sc; } if (own) { p.simple = {}; p.palette = ''; p.colors = null; p.pid = ''; } if (o2.speed != null || o2.speedBy) p.simple.calm = 100 - w.speed; if (o2.bri != null || o2.briBy) p.simple.bri = w.bri;
        if (set) Object.assign(p, set.ready ? { palette: set.id, colors: null, pid: '' } : { palette: 'custom', colors: set.c, pid: set.id }); else if (newC) Object.assign(p, { palette: 'custom', colors: w.colors, pid: '' }); ambPut(p); if (amb) refresh(); else startAmb();
      }
      if (!show.wanted) light(true); return null;
    }
    // приказ голосом: где сменился свет. Место не названо — вся лента, кроме частей; «всю ленту сделай…» — части убираются; части закрыли всё — тоже, иначе просьбы не было бы видно. own — свет выбрала беседа сама: под частями его не видно — не менять
    function lookAll(o2) {
      const full = parts.full(), only = !['colors', 'scene', 'mode', 'set', 'add', 'drop', 'shift', 'melody', 'name'].some((k) => o2[k]) && o2.music == null, all = o2.all || full; if (o2.own && full) return { skip: true };
      const s = parts.snap(), some = s.cfg.on && s.cfg.list.some((p) => p.on), off = all && some && !only; if (off) parts.clear(); const r = runLook(o2); if (r) { if (off) parts.back(s); return r; }
      if (all && some && only) { parts.dim(o2); return { where: 'на всей ленте, вместе с частями', touched: true }; } return { where: 'на всей ленте' + (off ? ', части убрала' : parts.shown() ? ', кроме частей' : ''), touched: off };
    }
    // свет остальной ленты в наборе частей: запомнить и включить; играет музыка — остальная лента под музыку, её не трогаем
    const restApi = {
      free: () => !(live || playing()), now: () => (amb ? Object.assign(ambSet(), amb.col ? { palette: 'custom', colors: amb.col, pid: '' } : null) : null),
      use(r) { if (!r || !restApi.free()) return null; const s = voiceApi.snap(); if (amb) amb.col = null; LS.set('music.amb', r); if (amb) { amb.calm = -1; refresh(); } else startAmb(); return () => voiceApi.back(s, true); },
    };
    parts = root.PartsUi.create({ store, rest: restApi, show, over, layers, fleet, lib, colorSets, dialog, tip, changed: awake, goPlay: () => go('play'), time: () => (live ? live.t : amb ? ambT() : clock.heard()),
      music: () => (live ? { score: live.L.score, t: live.t } : !amb && !calOn && cur && cur.open && playing() ? { score: cur.open, t: lightAt() } : null),
      base: () => (amb || (show.wanted && (live || cur)) ? '«' + modeName() + '»' : show.wanted ? 'темно' : 'что включено на пульте') });
    const voiceApi = {
      ctx: () => ({ ...parts.state(), music: hasMusic(), lists: (lib.lists || []).map((l) => l.name), modes: [{ id: 'auto', name: 'Режиссёр' }].concat(lib.presets().map((p) => ({ id: p.id, name: p.name })), Ambient.LIST.map((p) => ({ id: p.id, name: p.name }))), sets: colorSets.list().map((s) => ({ id: s.id, name: s.name })), tracks: lib.tracks.map((t) => clean(t.name)), look: lookNow(), vol: UI.vol, track: cur && playing() ? clean((lib.track(cur.key) || {}).name) : '' }),
      async run(o2) {
        const d = o2.do; if (d === 'look') return lookAll(o2); if (d === 'mode') return modeOrder(o2); if (d === 'part' || d === 'wave') return parts.order(o2);
        if (d === 'on') { if (show.wanted) return { say: 'Свет уже включён' }; if (hasMusic() || (cur && playing())) light(true); else startAmb(); return null; }
        if (d === 'off') { if (amb) stopAmb(true); await blast('off', true); return { say: 'Погасила свет' }; }
        if (d === 'vol') { if (live) return { bad: 'Сейчас слышен звук другой программы — его громкость меняется в Windows.' }; const was = UI.vol; setVol(o2.to != null ? o2.to : was + o2.by); return UI.vol === was ? { say: was >= 100 ? 'Громче музыку уже не сделать.' : was <= 0 ? 'Музыка и так без звука.' : 'Громкость музыки и так ' + was + ' %.' } : { say: o2.to != null ? Talk.speak({ do: 'vol', to: UI.vol }) : Talk.speak(o2), show: 'Музыка ' + (UI.vol > was ? 'громче' : 'тише') + ': ' + was + ' → ' + UI.vol + ' %' }; }
        if (d === 'next' || d === 'prev') { if (!lib.tracks.length) return { bad: 'Треков пока нет — добавьте музыку.' }; step1(d === 'next' ? 1 : -1); return null; }
        if (d === 'play') { if (!lib.tracks.length) return { bad: 'Треков пока нет — добавьте музыку.' }; if (!cur) lists.play(); else await resume(); return null; }
        if (d === 'pause') { if (live) stopLive(); stopAudio(); return null; }
        if (d === 'list') { const n = Talk.match((lib.lists || []).map((l) => l.name), o2.name), l = n && lib.lists.find((x) => x.name === n); if (!l) return { bad: 'Плейлиста «' + o2.name + '» нет.' }; lists.play(l.id); return { say: 'Играет плейлист «' + l.name + '»' }; }
        if (d === 'track') { const n = Talk.match(lib.tracks.map((t) => clean(t.name)), o2.name), t = n && lib.tracks.find((x) => clean(x.name) === n); if (!t) return { bad: 'Трека «' + o2.name + '» нет.' }; open(t.key, true); return { say: 'Играет «' + n + '»' }; }
        return { bad: 'Не поняла — свет не меняю.' };
      },
      // «где сейчас свет?»: что на всей ленте и что на каждой части
      where() { if (parts.alarmed() === 'light') return 'Горит аварийный свет.'; const l = parts.tell(), base = amb || (show.wanted && (live || cur)) ? '«' + modeName() + '»' : ''; if (!show.wanted && !l.length) return 'Сейчас светом управляет пульт: музыка света выключена.'; const rest = l.some((p) => p.solid); return (base ? 'На всей ленте' + (rest ? ', кроме частей,' : '') + ' — ' + base + '.' : l.length ? 'На ленте — то, что включено на пульте.' : 'Свет включён, но показывать пока нечего: музыка не играет.') + (l.length ? ' Части: ' + l.slice(0, 6).map((p) => p.say).join('; ') + (l.length > 6 ? ' и ещё ' + (l.length - 6) : '') + '.' : ''); },
      vol(v) { if (v != null) setVol(v); return UI.vol; },
      snap: () => ({ parts: parts.snap(), tune: LS.get('music.commonTune', {}), mode: lib.common, amb: LS.get('music.amb', {}), on: !!amb, light: show.wanted, key: cur ? cur.key : '', sett: cur ? JSON.parse(JSON.stringify(lib.sett(cur.key) || null)) : null }),
      // части — тоже, если их меняла сама просьба (all); иначе только показать снова, если их спрятал выключенный свет
      back(s, all) { const em = parts.alarmed() === 'light'; /* горит аварийный свет: вернуть настройки, но не гасить его */ LS.set('music.amb', s.amb); lib.common = s.mode; setCommon('commonTune', s.tune); if (s.key && lib.track(s.key)) lib.setSett(s.key, s.sett); if (s.on) { if (amb) { amb.calm = -1; refresh(); } else if (!em) startAmb(); } else if (amb) stopAmb(true); refresh(); if (show.wanted !== s.light && !(em && s.light)) light(s.light); if (s.parts) parts.back(s.parts, !all); },
      save(name) { const P = curPreset(); if (!P || !name) return ''; const l = lib.presets().map((p) => p.name); let n = name, k = 2; while (l.includes(n)) n = name + ' ' + k++; const x = lookNow(), p = lib.savePreset(Object.assign({}, JSON.parse(JSON.stringify(P)), { id: 'my-' + Date.now().toString(36), name: n, note: 'мой режим', palette: 'custom', colors: x.colors, pid: '' }, amb ? { amb: true } : {})); if (amb) { ambPut({ id: p.id, simple: {}, palette: '', colors: null, pid: '' }); refresh(); } else chooseSet(p.id); return n; },
      // тише, пока слушаем (да/нет) или пока говорит помощник (0…1, мс): побеждает тот, кому нужнее тишина
      duck(v, ms) { quiet[typeof v === 'number' ? 'say' : 'mic'] = typeof v === 'number' ? v : v ? 0.15 : 1; if (hall) { hall.gain.cancelScheduledValues(0); hall.gain.setTargetAtTime(Math.min(quiet.say, quiet.mic), ctx.currentTime, (ms || 240) / 3000); } },
    };
    const lamp = VoiceLight.create({ store, over, layers, music: () => show.wanted && hasMusic(), lag: () => show.lagMs(), shift: () => (Host.kind === 'android' ? 0 : off()), phone: Host.kind === 'android', example: () => (speak ? speak.example() : lamp.demo()) });
    const notice = root.Notice.create({ mem: Host.mem || null, store });
    const speak = root.Speak && Host.say ? root.Speak.create({ lamp, notice, Host, store, models, tip, vol: () => (hasMusic() ? UI.vol / 100 : 1), duck: voiceApi.duck, mute: (v) => { if (Host.voice && Host.voice.mute) Host.voice.mute(v); }, names: () => Talk.phrases(lib.presets().map((p) => p.name), { done: notice.rule('done').v === 'mute', where: notice.rule('where').v === 'mute' }).concat(root.ChatAi.common(root.ChatAi.norm(LS.get('chat', {})).kin)) }) : null;
    const voice = root.Voice ? root.Voice.create({ Host, api: voiceApi, store, models, tip, speak }) : null; if (voice) { $('voice').onclick = () => (voice.isOpen() && voice.state.mode !== 'idle' && voice.state.mode !== 'always' ? voice.press() : voice.press()); } else $('voice').style.display = 'none';
    // ассистент на игре: вопросы и очередь — в программе (desk.js), звук — отсюда, через колонки этого ноутбука
    if (Host.desk && Host.game && speak) Host.desk.on(async (m) => {
      if (m.ev === 'deskStop') { speak.stop(); return; } if (m.ev === 'deskGlow') { lamp.glow(m.sec); return; } if (m.ev !== 'desk') return; let a = null; try { a = await speak.tell(root.ChatAi.parts(m.text), { mood: 'calm', desk: true }); if (a && a.done) await a.done; } catch (e) { a = null; }
      if (!a) await new Promise((r) => setTimeout(r, 1200 + m.text.length * 55)); /* голоса нет — ответ на экране: дать прочитать */ Host.game.cmd('said', m.id).catch(() => {});
    });
    // настройки, одни на ноутбук и телефон (shared.js): правка с любой стороны доходит до другой за секунды, без связи — когда она появится
    const shared = root.Shared && Host.shared && voice && voice.chat && speak ? (() => {
      const chatOf = (c) => ({ on: c.on, simple: c.simple, self: c.self, char: c.char, own: c.own, from: c.from, to: c.to }), two = (c) => ({ beep: c.beep !== false, voice: c.voice !== false }), lampOf = (c) => { const r = Object.assign({}, c); delete r.d; return r; };
      const bind = { wake: { get: () => voice.cfg.wake, set: voice.setWake }, assist: { get: () => voice.crew, set: voice.setCrew }, chat: { get: () => chatOf(voice.chat.cfg), set: (v) => voice.chat.put(chatOf(Object.assign({}, voice.chat.cfg, v))) }, speak: { get: () => two(speak.cfg), set: (v) => speak.put(two(v)) }, speech: { get: () => lampOf(lamp.cfg), set: (v) => lamp.put(lampOf(v)) }, em: { get: () => ({ c: LS.get('emColor', '#ffdbba'), b: +LS.get('emBri', 80) }), set: (v) => { if (/^#[0-9a-f]{6}$/i.test(v.c)) LS.set('emColor', v.c); if (v.b >= 10 && v.b <= 100) LS.set('emBri', Math.round(v.b)); } } };
      const x = root.Shared.create({ store, bind, hub: Host.shared, first: { wake: root.Voice.WAKE, assist: [], chat: chatOf(root.ChatAi.norm(root.ChatAi.DEF)), speak: two({}), speech: lampOf(VoiceLight.norm({})), em: { c: '#ffdbba', b: 80 } } }); let seen = '', late = 0;
      const look = async () => { await x.tick(); let r = ''; try { r = await Host.shared.rev(); } catch (e) { return; } if (r && (r !== seen || r !== root.Shared.rev(x.doc)) && Date.now() > late) { seen = r; late = Date.now() + 1500; await x.pull(); } }; if (Host.shared.on) Host.shared.on(look); setInterval(look, 2500); setTimeout(look, 300); return Object.assign(x, { look });
    })() : null;
    if (Host.spend) root.Spend.create({ Host, box: $('spendBox'), tip, voice: speak, state: () => [hasMusic() ? 'музыка играет' : amb ? 'свет без музыки' : 'музыка не играет', show.wanted ? 'свет горит' : 'свет выключен', job ? 'идёт разбор трека' : '', voice && voice.state.mode === 'always' ? 'слушаю постоянно' : ''].filter(Boolean) });

    // ---------- совпадение: щелчок и вспышка ----------
    let calUrl = '', calWas = null;
    function clicks() { const sr = 22050, n = sr * 30, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }; w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true); for (let i = 0; i < n; i++) { const t = (i / sr) % 1; v.setInt16(44 + i * 2, t < 0.03 ? Math.round(24000 * Math.sin(2 * Math.PI * 1800 * t) * Math.exp(-t * 160)) : 0, true); } return URL.createObjectURL(new Blob([b], { type: 'audio/wav' })); }
    const showOff = () => { $('calV').textContent = (off() > 0 ? '+' : '') + off() + ' мс'; $('calR').value = off(); };
    const setOff = (v) => { UI.offs[outName] = clamp(Math.round(v), -400, 600); saveUI(); showOff(); };
    $('calOpen').onclick = async () => {
      if (calOn) return; if (live) stopLive(); if (amb) stopAmb(true); await whichOut(); calOn = true; calWas = { t: aud().currentTime, url: aud().src, light: show.wanted }; aud().pause(); audio(); calUrl = calUrl || clicks(); aud().src = calUrl; aud().loop = true;
      const s = Score.create({ len: 30000, bpm: 60, beats: Array.from({ length: 30 }, (_, i) => i * 1000), bars: Array.from({ length: 30 }, (_, i) => i) }); show.set({ score: Score.open(s), preset: Fx.normPreset({ palette: 'ice', simple: { dyn: 0 }, rules: [{ src: { tr: 'beat' }, fx: 'flash', where: { pos: 'all' }, col: '#FFFFFF', bri: 100, att: 0, dec: 130, follow: 0 }] }), solo: null, mute: {} });
      if (!show.wanted) show.light(true); $('cal').style.display = 'flex'; showOff(); clock.reset(); await ctx.resume(); aud().play().catch(() => {}); renderLight();
    };
    $('calX').onclick = async () => { $('cal').style.display = 'none'; calOn = false; aud().pause(); aud().loop = false; if (!calWas.light) light(false); if (cur) { await load(cur.key); aud().currentTime = calWas.t; if (cur.open) refresh(); } else { aud().removeAttribute('src'); show.set({ score: null }); } clock.reset(); renderPlay(); };
    $('calR').oninput = () => setOff(+$('calR').value); $('calM').onclick = () => setOff(off() - 10); $('calP').onclick = () => setOff(off() + 10); $('cal0').onclick = () => setOff(0);

    // ---------- пакеты ----------
    let storage = Host.storage; if (!storage) { try { storage = localStorage; storage.getItem('x'); } catch (e) { storage = Library.memoryStorage(); } }
    const scnLib = Library.createLibrary({ storage }), scnMedia = Media.createStore(), packs = Pack.createPacks({ lib: scnLib, media: scnMedia, fleet, music: lib, app: 'Свет' });
    const packName = () => { const l = lib.list($('packWhat').value); return l ? 'Плейлист ' + l.name : 'Музыка ' + new Date().toISOString().slice(0, 10); };
    const mb = (n) => (n / 1048576).toFixed(1).replace('.', ',') + ' МБ';
    $('packSave').onclick = async () => { if (!lib.tracks.length) { tip('Сначала добавьте музыку', true); return; } $('packSave').disabled = true; try { const p = await packs.music({ list: $('packWhat').value }, packName()), w = await Host.savePack(p.name, p.bytes); if (w != null) tip('Сохранено: треков ' + p.tracks + ', ' + mb(p.bytes.length) + (p.missing.length ? ' · без файла: ' + p.missing.join(', ') : '')); } catch (e) { tip('Не сохранено: ' + e.message, true); } $('packSave').disabled = false; };
    $('packOpen').onclick = () => $('packFile').click(); $('packFile').onchange = async () => { const f = $('packFile').files[0]; $('packFile').value = ''; if (!f) return; try { const r = await packs.open(new Uint8Array(await f.arrayBuffer()), f.name); tip(Pack.summary(r)); lib.tracks.forEach((t) => { if (!t.sum) lib.score(t.key).then((s) => { if (s) lib.putScore(s); }); }); lists.sync(); renderList(); if (!cur && lib.tracks[0]) open(lib.tracks[0].key); refresh(); } catch (e) { tip(e.message, true); } };
    if (Host.canSend) {
      $('packSend').style.display = ''; $('packSend').onclick = async () => { $('packSend').disabled = true; $('sendList').textContent = 'Ищу телефон… На телефоне: «Свет» → «Получить с компьютера».'; const l = await Host.sendFind().catch(() => []); $('packSend').disabled = false; $('sendList').textContent = l.length ? '' : 'Телефон не найден. На телефоне откройте «Свет» → «Получить с компьютера» и нажмите здесь ещё раз.'; l.forEach((to) => { const b = el('button', '', 'Отправить на «' + to.name + '»'); b.onclick = async () => { b.disabled = true; try { const p = await packs.music({ list: $('packWhat').value }, packName()); b.textContent = 'Отправляю ' + mb(p.bytes.length) + '…'; await Host.sendTo(to, p.bytes, p.name); b.textContent = 'Отправлено на «' + to.name + '»'; } catch (e) { b.textContent = 'Не отправлено: ' + e.message; b.disabled = false; } }; $('sendList').appendChild(b); }); };
      Host.onSendProgress((p) => { const b = $('sendList').querySelector('button:disabled'); if (b && p < 1) b.textContent = 'Отправляю… ' + Math.round(p * 100) + ' %'; });
    }
    // свет трека → сценарий для редактора
    $('toScn').onclick = async () => {
      if (!cur || !cur.open) return; const b = $('toScn'); b.disabled = true;
      try {
        const d = fleet.selOnline()[0], n = (d && d.client && d.client.count) || 60, S = Fx.createScene({ score: cur.open, preset: cur.preset, n, solo, mute }), blob = await lib.audio(cur.key); if (blob) await scnMedia.put(blob, cur.t.name, cur.key);
        const r = await ToScene.convert({ scene: S, len: cur.open.len, zones: 8, name: 'Музыка: ' + cur.t.name.replace(/\.\w+$/, ''), devName: d ? fleet.name(d) : '', leds: n, audio: { name: cur.t.name, len: cur.open.len, key: cur.key, bpm: cur.score.bpm }, marks: cur.open.parts.map((p) => ({ t: p.t, name: Score.PARTS[p.kind] + ' ' + p.label })), progress: (p) => { b.textContent = 'Считаю… ' + Math.round(p * 100) + ' %'; } });
        scnLib.put(r.scenario); tip('Сценарий «' + r.scenario.name + '» — в редакторе и на пульте: точек ' + r.keys);
      } catch (e) { tip('Не получилось: ' + e.message, true); }
      b.disabled = false; b.textContent = 'Свет этого трека — в сценарий';
    };

    // ---------- кнопки ----------
    $('add').onclick = $('emptyAdd').onclick = () => $('file').click(); $('miniPlay').onclick = () => $('play').click(); $('file').onchange = () => { const f = [...$('file').files]; $('file').value = ''; addFiles(f); }; $('addDir').onclick = () => $('dir').click(); $('dir').onchange = () => { const f = [...$('dir').files]; $('dir').value = ''; addFiles(f); };
    document.addEventListener('dragover', (e) => { e.preventDefault(); }); document.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files, true); });
    $('qStop').onclick = () => { jobs.length = 0; if (job) job.stop = true; if (pc) pc.cancelAll(); renderList(); };
    $('play').onclick = () => { if (live) { stopLive(); return; } if (amb) stopAmb(true); if (!cur) { if (lib.tracks[0]) lists.play(); else $('file').click(); return; } if (playing()) { aud().pause(); if (xf) decks[1 - dk].a.pause(); } else resume(); };
    $('prev').onclick = () => step1(-1); $('next').onclick = () => step1(1); $('live').onclick = startLive; $('amb').onclick = () => (amb ? stopAmb() : startAmb()); if (!Host.canCapture) $('live').style.display = 'none';
    $('vol').value = UI.vol; $('vol').oninput = () => { UI.vol = +$('vol').value; saveUI(); if (ctx && !xf) decks.forEach((d) => { d.g.gain.cancelScheduledValues(0); d.g.gain.value = UI.vol / 100; }); };
    $('auto').checked = UI.auto; $('auto').onchange = () => { UI.auto = $('auto').checked; saveUI(); lists.next(); }; $('xfade').checked = UI.xfade; $('xfade').onchange = () => { UI.xfade = $('xfade').checked; saveUI(); };
    $('pos').addEventListener('pointerdown', () => { seekHold = true; }); $('pos').addEventListener('change', () => { seekHold = false; }); $('pos').oninput = () => { if (cur) seek((+$('pos').value / 10000) * (aud().duration * 1000 || 0)); };
    document.addEventListener('keydown', (e) => { if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox') return; if (e.key === 'Escape' && $('dlg').style.display === 'flex') { closeDlg(); return; } if (e.code === 'Space') { e.preventDefault(); $('play').click(); } if (/^[123]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) { go(['play', 'light', 'tracks'][e.key - 1]); return; } if (!inEvents() || !cur) return; if (e.key === 'Delete' && evOf()) edit({ op: 'del', tr: sel.tr, t: sel.t, p0: sel.p }); if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); $('undo').click(); } if (/^Arrow(Left|Right)$/.test(e.key) && evOf()) { e.preventDefault(); const d = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 50 : 10); edit({ op: 'set', tr: sel.tr, t: sel.t, p0: sel.p, t1: sel.t + d }, { t: sel.t + d }); } });
    root.addEventListener('resize', () => { heatReset(); dirty = true; }); new ResizeObserver(() => { if ($('stage').clientWidth && Math.abs($('stage').clientWidth - W) > 1) dirty = true; }).observe($('stage'));
    if (NATIVE) { /* на пульт — «Назад» телефона (__back) */ } else if (root.parent !== root && root.parent.__closeMusic) { $('back').style.display = ''; $('back').onclick = () => root.parent.__closeMusic(); } else if (!APP) { $('back').style.display = ''; $('back').onclick = () => { location.href = 'light.htm' + location.search; }; }

    // ---------- такт ----------
    // свет — по таймеру (идёт и когда окно свёрнуто), экран — по кадрам
    const now0 = () => (live ? live.t : amb ? ambT() : lightAt());
    function beat() {
      over.tick();
      if (xf) xfTick();
      if (show.wanted) { const g = tailGain(), idle = !live && !amb && !playing() && !calOn; show.frame(now0(), (g != null ? g : idle ? 0.35 * xfGain() : xfGain()) * dipGain()); }
      if (!live && !calOn && cur && playing() && UI.auto && UI.xfade && !xf && aud().duration > 30 && aud().duration - aud().currentTime < XF / 1000 + 0.1) crossfade();
    }
    // свет не горит, музыка не играет — считать нечего: такт реже, чтобы слушание в фоне не тратило батарею
    let beatT = 0, idle8 = 0, slow = false; const pace = () => { clearInterval(beatT); beatT = setInterval(pulse, slow ? 40 : 8); };
    function pulse() { beat(); idle8 = show.wanted || xf || over.on || layers.active() || playing() ? 0 : idle8 + 1; const s = idle8 > 250; if (s !== slow) { slow = s; pace(); } }
    pace();
    let secT = 0;
    let drawn = -1e9; const stat = { draws: 0 }; // stat — для проверок
    function frame(ts) {
      // от батареи — не чаще 30 кадров в секунду (С-225): на ленту это не влияет, её кадры — по таймеру
      if (Host.battery && ts - drawn < 30 && !calOn) { requestAnimationFrame(frame); return; } drawn = ts; stat.draws++;
      if (document.visibilityState === 'visible') {
        const t = live ? live.t : amb ? ambT() : clock.heard(); if (!NATIVE || sec !== 'tracks') draw(t);
        if (!live && cur) { const d = aud().duration * 1000 || (cur.open ? cur.open.len : 0); if (!seekHold) $('pos').value = d ? Math.round(clock.raw() / d * 10000) : 0; $('time').textContent = $('miniTime').textContent = fmt(clock.raw()) + ' / ' + fmt(d); if (playing() && view.b - view.a < d * 0.9 && (t > view.b || t < view.a) && !drag) { const w = view.b - view.a; view.a = clamp(t - w * 0.1, 0, Math.max(0, d - w)); view.b = view.a + w; heatReset(); dirty = true; } }
        if (sec === 'light' && tab === 'rules' && cur && cur.open && !live) { const v = show.view(t), a = v ? v.scene.active(t) : {}; document.querySelectorAll('#rules em').forEach((n) => { const k = a[n.dataset.r] || 0; n.style.background = k > 0.05 ? 'rgba(255,179,71,' + k.toFixed(2) + ')' : '#333'; }); }
        if (calOn) { const p = ((clock.heard() - off()) % 1000 + 1000) % 1000, k = Math.round(255 * Math.exp(-p / 90)); $('calFl').style.background = 'rgb(' + k + ',' + k + ',' + k + ')'; }
        if (ts - secT > 700) { secT = ts; renderLight(); }
      }
      // секунду ничего не менялось — кадры реже; любое касание, колесо или клавиша — снова сразу
      if (calm > 60 && !calOn) dozeT = setTimeout(() => { dozeT = 0; requestAnimationFrame(frame); }, 100); else requestAnimationFrame(frame);
    }
    let dozeT = 0; ['pointerdown', 'pointermove', 'wheel', 'keydown'].forEach((n) => root.addEventListener(n, () => { calm = 0; if (dozeT) { clearTimeout(dozeT); dozeT = 0; requestAnimationFrame(frame); } }, { passive: true, capture: true }));

    // ---------- старт ----------
    (async () => {
      show.layout({ strips: UI.strips, mode: UI.stripMode }); fleet.load(); if (MOCK && !fleet.devices.length) fleet.add('192.168.1.50');
      fleet.on((t) => { if (t === 'online' || t === 'offline') { renderLight(); if (sec === 'light' && tab === 'strips') renderStrips(); dirty = true; heatReset(); } });
      fleet.devices.forEach((d) => { if (d.sel) fleet.connect(d); }); fleet.start();
      if (APP) { finder = Discover.createFinder({ fleet, native: Host, store, retryMs: 45000 }); if (root.Phone) root.Phone.banner($('bar'), fleet, finder); if (!MOCK) finder.watch(); Host.ready.then(() => { $('ver').textContent = Host.version; }); }
      // список контроллеров поменяли на пульте
      root.addEventListener('storage', (e) => { if (e.key === 'signaly-light.music.tracks' || e.key === 'signaly-light.music.lists') { lib.reload(); lists.sync(); renderList(); if (!cur && lib.tracks[0]) open(lib.tracks[0].key, false); } if (e.key === 'signaly-light.colors.sets') { refresh(); return; } if (e.key !== 'signaly-light.devices') return; const want = (LS.get('devices', []) || []), have = fleet.devices.map((d) => d.ip + d.sel).sort().join(); if (want.map((d) => d.ip + !!d.sel).sort().join() !== have) { fleet.load(); fleet.devices.forEach((d) => { if (d.sel) fleet.connect(d); }); show.sync(); } });
      if (!lib.tracks.length) sec = 'play'; whichOut(); lists.sync(); renderList(); renderInfo(); renderOpts(); renderLight(); requestAnimationFrame(frame);
      started = true; renderAi(); if (ai) ai.ready.then(() => { renderAi(); renderInfo(); }).catch(() => {}); if (ai && models) { models.on(renderAi); models.refresh(); }
      const last = LS.get('music.last', ''); if (lib.track(last)) await open(last, false); else if (lib.tracks[0]) await open(lib.tracks[0].key, false);
      if (voice && Date.now() - LS.get('voice.ask', 0) < 15000) { LS.set('voice.ask', 0); voice.press(); } // микрофон нажали на пульте
      root.__music = { colorSets, lists, go, get sec() { return sec; }, get tab() { return tab; }, lib, show, fleet, packs, open, get cur() { return cur; }, get job() { return job; }, jobs, pc, enqueue, get live() { return live; }, get amb() { return amb; }, startAmb, stopAmb, ambSet, speak, voice, shared, voiceApi, lamp, layers, over, game, parts, addFiles, light, scnLib, clock: () => clock, startLive, get undo() { return undo; }, get sel() { return sel; }, view, get xf() { return xf; }, off, lightAt, aud, get heat() { return [heatX, heat.width]; }, stat };
    })();
    // компьютер: что он сейчас делает для телефона
    function renderTel() {
      let n = $('aiTel'); const s = telT, j = s && s.job; if (!s) return; if (!n) { n = el('div'); n.id = 'aiTel'; n.style.marginBottom = '8px'; } if (n.parentNode !== $('aiBox')) $('aiBox').prepend(n);
      n.textContent = j ? 'С телефона «' + j.phone + '»: «' + j.name.replace(/\.[a-z0-9]{2,5}$/i, '') + '» — ' + (j.w || 'Разбираю') + '… ' + Math.round(j.p * 100) + ' %' + (s.left ? ', ещё в очереди: ' + s.left : '') + '. В списке треков здесь он не появится.' : 'С телефона в очереди: ' + s.left + (s.own ? ' — после вашего разбора' : '');
      if (!j && !s.left) n.textContent = s.on ? 'Телефон' + (s.phones[0] ? ' «' + s.phones[0] + '»' : '') + ' на связи: его треки разбирает этот компьютер.' : 'Телефона нет на связи. Откройте на нём «Свет» → «Музыка» в этой же сети Wi-Fi: он найдётся сам, обычно за полминуты.';
    }
    function renderAi() { if (pc) { pc.render($('aiBox')); return; } if (!ai) return; const old = () => lib.tracks.filter((t) => t.sum && (t.engine !== 'ai' || t.ev < ai.ev()) && !(job && job.key === t.key) && !jobs.some((q) => q.key === t.key)); ai.render($('aiBox'), { again: () => old().forEach((t) => enqueue(t.key)), stale: () => old().length, tip, changed: renderAi }); renderTel(); }
    root.__back = () => { if (ColorPick.back()) return true; if (voice && voice.back()) return true; if ($('dlg').style.display === 'flex') { closeDlg(); return true; } if ($('cal').style.display === 'flex') { $('calX').click(); return true; } return false; };
  }
  root.MusicUi = { start };
})(typeof globalThis !== 'undefined' ? globalThis : this);
