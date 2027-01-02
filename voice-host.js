/*
 * voice-host.js — Host.voice: кто слушает и распознаёт. Windows — микрофон открывает страница, распознаёт процесс программы (windows/voice-proc.js);
 * Android — и микрофон, и распознавание у приложения (Voice.java). В браузере Host.voice нет.
 * Host.voice.chat({text, now, hist, cfg, care}) → {say, light, vol, mem, noted, kind, …}, warmChat(), brain('best' | 'fast') — какая модель отвечает: выбор один на ноутбук и телефон — беседа (chat.js); Host.mem: {get(чья), op(действие, чья), on(fn)} → {mem, off, wait} — память помощника (чья — id ассистента со своей памятью, нет — общая): хранит компьютер, у телефона — копия и правки, которые его ждут.
 * Host.web: {info(), set({on | city}), ask(приказ, cfg) → {say, src} | {bad}, stop(), open(ссылка), on(fn)} — интернет по просьбе (web-ui.js): ходит только ноутбук.
 * Host.voice.back({on — слушать и в фоне, live — слушает постоянно, wake}) — фон: Windows — значок у часов (windows/tray.js), Android — служба и уведомление (PlayService.java); fix(что) — home, battery, app (Android), ignore <программа> (Windows).
 *   События фона: busy {why, name} — микрофон отпущен (call, app, wifi, battery), пусто — снова слушает; off {by}, on — выключили или включили в уведомлении, у часов; front — приложение снова на экране.
 * Host.voice: {info(), begin(постоянно), end(), stop(), warm(), mute(да/нет) — пока говорит сам помощник, on(fn), brains() → [{id, name, ask({text, ctx, prev}) → {order, ms, card}}]}
 */
(function (root) {
  'use strict';
  const Host = root.Host; if (!Host) return;
  const el = root.SvetNative, P = Host.kind === 'android' ? Host.native : null, subs = [], emit = (x) => subs.slice().forEach((f) => f(x));
  const over = (p, ms, t) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(t)), ms))]);
  // модель ещё грузится: немного подождать; первый запуск (она читает подсказку) — минута-две, столько не ждём, отвечает словарь
  const soon = async (info, warm, ms) => { for (let t = Date.now(), k = 0; ; k++) { const i = await info(); if (!i.llm || i.llm.state === 'on') return; if (k && i.llm.state === 'off' && i.llm.why) throw new Error('не запустилась: ' + i.llm.why); if (!k && i.llm.state !== 'load') warm(); if (Date.now() - t > (ms || 9000)) throw new Error('ещё готовится — первый раз это минута-две, потом сразу'); await new Promise((r) => setTimeout(r, 250)); } };
  if (el && el.voice) {
    // микрофон: 16 кГц моно кусками по 0,1 с; Chromium сам убирает из него звук колонок этого компьютера
    let mic = null, hush = false, held = '', last = 0; const NONE = new Float32Array(1600);
    const CODE = "registerProcessor('svet-mic', class extends AudioWorkletProcessor { constructor() { super(); this.b = new Float32Array(1600); this.n = 0; } process(i) { const x = i[0][0]; if (x) for (let k = 0; k < x.length; k++) { this.b[this.n++] = x[k]; if (this.n === 1600) { this.port.postMessage(this.b.slice()); this.n = 0; } } return true; } });";
    async function open() {
      if (mic) return; const m = mic = {}; try {
        m.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); if (mic !== m) { m.stream.getTracks().forEach((t) => t.stop()); return; } last = Date.now(); m.ctx = new AudioContext({ sampleRate: 16000 }); const u = URL.createObjectURL(new Blob([CODE], { type: 'text/javascript' })); await m.ctx.audioWorklet.addModule(u); URL.revokeObjectURL(u); if (mic !== m) return; // пока открывали, микрофон уже отпустили
        m.node = new AudioWorkletNode(m.ctx, 'svet-mic'); m.node.port.onmessage = (e) => { last = Date.now(); if (mic === m) el.voiceAudio(hush ? NONE : e.data); }; m.src = m.ctx.createMediaStreamSource(m.stream); m.src.connect(m.node); m.stream.getAudioTracks()[0].onended = () => { if (mic === m) { close(); emit({ ev: 'error', why: 'микрофон отключили' }); } };
      } catch (e) { if (mic === m) close(); throw e; }
    }
    // ноутбук спал, микрофон переткнули — звук перестал идти, а ошибки нет: закрыть и дать открыть заново
    setInterval(() => { if (mic && mic.node && always && Date.now() - last > 8000) { close(); emit({ ev: 'error', why: 'микрофон замолчал' }); } }, 2000);
    function close() { const m = mic; mic = null; if (!m) return; if (m.stream) m.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); if (m.ctx) m.ctx.close().catch(() => {}); }
    let always = false; el.onVoice((x) => { if (x.ev === 'busy') { held = x.why || ''; if (held) { if (always) close(); } else if (always) open().catch((e) => emit({ ev: 'error', why: e.message || String(e) })); emit(x); return; } if (!always && (x.ev === 'text' || x.ev === 'silence' || x.ev === 'error')) close(); emit(x); });
    Host.voice = {
      info: () => el.voice('info'), mute(v) { hush = !!v; }, on: (f) => { subs.push(f); }, warm: () => { el.voice('warm').catch(() => {}); },
      async begin(a) { always = !!a; if (!always) held = ''; await el.voice('begin', always); if (!always || !held) await open(); }, end: () => el.voice('end'), stop() { always = false; held = ''; close(); return el.voice('stop'); }, back: (o) => el.voice('bg', o), fix: (what, name) => el.voice('fix', { what, name }),
      async brains() { const i = await el.voice('info'); return i.llm ? [{ id: 'pc', name: 'умная модель', ask: async (q) => { await soon(() => el.voice('info'), () => Host.voice.warm()); return over(el.voice('think', q), 30000, 'не ответила'); } }] : []; },
      warmChat() { el.voice('warm', 'chat').catch(() => {}); }, brain: (v) => el.voice('model', v), async chat(q) { const i = await el.voice('info'); if (!i.llm) throw new Error('нет файла «Беседа» или «Модели голоса»'); await soon(() => el.voice('info'), () => Host.voice.warmChat(), 25000); return over(el.voice('chat', q), 80000, 'не ответила'); },
    };
    const ms = [], ws = [], hs = [], ds = []; Host.desk = { on: (f) => { ds.push(f); } }; /* ассистент на игре: что сказать вслух (desk.js) */ if (el.onSay) el.onSay((x) => { if (x.ev === 'mem') ms.slice().forEach((f) => f()); if (x.ev === 'shared') hs.slice().forEach((f) => f()); if (/^desk/.test(x.ev)) ds.slice().forEach((f) => f(x)); if (x.ev === 'web') ws.slice().forEach((f) => f()); });
    Host.web = { info: () => el.voice('web', { cmd: 'info' }), set: (x) => el.voice('web', Object.assign({ cmd: 'set' }, x)), ask: (q, cfg) => over(el.voice('web', { cmd: 'ask', q, cfg }), 75000, 'Интернет не ответил вовремя.').catch((e) => ({ bad: e.message })), stop: () => { el.voice('web', { cmd: 'stop' }).catch(() => {}); }, open: (u) => { root.open(u, '_blank'); }, on: (f) => { ws.push(f); } };
    Host.shared = { sync: (x) => el.voice('shared', x), rev: () => el.voice('shared', 'rev'), on: (f) => { hs.push(f); } };
    Host.mem = { get: (w) => el.voice('mem', w ? { op: 'get', who: w } : null), op: (a, w) => el.voice('mem', w ? Object.assign({}, a, { who: w }) : a), on: (f) => { ms.push(f); } };
  } else if (P) {
    // «Музыка» на телефоне — рамка поверх пульта: Host у них общий, закрыли и открыли рамку — прежний голос отпустить
    if (Host.voice) Host.voice.off(); const ear = P.addListener('voice', emit); // свернули и вернулись — решает приложение (SvetPlugin.handleOnPause): страница не всегда знает, что её не видно
    const call = (cmd, a) => P.voice(Object.assign({ cmd }, a || {})), warm = () => JSON.stringify(root.TalkAi.body('Привет', {}));
    Host.voice = {
      info: () => call('info'), mute(v) { call('mute', { on: !!v }).catch(() => {}); }, on: (f) => { subs.push(f); }, warm: () => { call('warm', { body: warm() }).catch(() => {}); }, begin: (a) => call('begin', { always: !!a }), end: () => call('end'), stop: () => call('stop'), back: (o) => call('bg', { on: !!(o.on && o.live), wake: o.wake }), fix: (what) => call('fix', { what }),
      off() { subs.length = 0; call('stop').catch(() => {}); Promise.resolve(ear).then((h) => h && h.remove && h.remove()); },
      // сначала ноутбук (он точнее и быстрее), потом модель телефона
      async brains() {
        const i = await call('info'), l = []; if (i.link && i.link.on && (!i.link.can || /llm/.test(i.link.can))) l.push({ id: 'pc', name: 'умная модель ноутбука', ask: (q) => over(call('link', { q: JSON.stringify(q) }).then((r) => JSON.parse(r.a)), 14000, 'ноутбук не ответил') });
        if (i.llm) l.push({ id: 'phone', name: 'умная модель телефона', weak: true, ask: async (q) => { await soon(() => call('info'), () => Host.voice.warm()); const t = Date.now(), r = await over(call('llm', { warm: warm(), body: JSON.stringify(root.TalkAi.body(q.text, q.ctx, { prev: q.prev })) }), 25000, 'модель телефона не ответила'); return { order: root.TalkAi.read(JSON.parse(r.a), q.ctx), ms: Date.now() - t }; } }); return l;
      },
      warmChat() { call('link', { q: '{"warm":"chat"}', ms: 3000 }).catch(() => {}); }, async brain(v) { await far({ model: v }, 'pick'); await new Promise((r) => setTimeout(r, 250)); /* что выбрано, ноутбук говорит следующим запросом */ }, chat: (q) => far({ chat: q }, 'chat', 80000),
    };
    const far = async (q, can, ms) => { const l = (await call('info')).link || {}; if (!l.on) throw new Error(can === 'web' ? 'Ноутбук не на связи, а в интернет ходит он.' : 'ноутбук не на связи: беседу считает он'); if (!new RegExp(can).test(l.can || '')) throw new Error(can === 'pick' ? 'для выбора на ноутбуке нужны оба файла — «Беседа» и «Модели голоса»' : can === 'chat' ? 'на ноутбуке нет файла «Беседа» или «Модели голоса»' : can === 'web' ? 'На ноутбуке прежняя версия «Света» — обновите её.' : 'на ноутбуке прежняя версия «Света»'); const r = JSON.parse((await call('link', { q: JSON.stringify(q), ms: ms || 14000 })).a); if (r && r.err) throw new Error(r.err); return r; };
    // интернет по просьбе: ходит ноутбук. Вопрос он берёт в работу, ответ забираем отдельно — связь тем временем свободна для фраз о свете и для голоса
    { const web = (x) => far({ web: x }, 'web'); let run = 0; Host.web = { info: () => web({ cmd: 'info' }), set: (x) => web(Object.assign({ cmd: 'set' }, x)), stop() { run++; web({ cmd: 'stop' }).catch(() => {}); }, open: (u) => { Promise.resolve(Host.models.page(u)).catch(() => {}); }, on() {},
      async ask(q, cfg) { const my = ++run; try { const { job } = await web({ cmd: 'start', q, cfg }); for (const t = Date.now(); Date.now() - t < 75000 && my === run;) { await new Promise((r) => setTimeout(r, 350)); if (my !== run) break; const r = await web({ cmd: 'got', job }); if (!r.wait) return r; } return my === run ? { bad: 'Ноутбук не ответил вовремя.' } : { bad: 'отменено', gone: true }; } catch (e) { return { bad: e.message || String(e) }; } } }; }
    // память живёт на ноутбуке; здесь — последняя копия и правки, сделанные без него: уходят по порядку при первой связи
    const box = (w) => { const LM = 'signaly.light.mem' + (w ? '.' + w : ''), own = (a) => (w ? Object.assign({}, a || { op: 'get' }, { who: w }) : a), got = () => { try { const x = JSON.parse(localStorage.getItem(LM)) || {}; return { mem: root.Memory.norm(x.mem), wait: Array.isArray(x.wait) ? x.wait : [] }; } catch (e) { return { mem: root.Memory.blank(), wait: [] }; } }, put = (x) => { try { localStorage.setItem(LM, JSON.stringify(x)); } catch (e) { /* память страницы закрыта */ } return x; }; let line = Promise.resolve(), shut = false; /* идёт игра: память только читается */
    const sync = () => (line = line.then(async () => { let x = got(), last = null; while (x.wait.length) { const a = x.wait[0], r = await far({ mem: own(a) }, 'mem'); last = r; shut = !!r.shut; x = got(); x.wait = x.wait.filter((w) => JSON.stringify(w) !== JSON.stringify(a)); x.mem = root.Memory.norm(r.mem); put(x); } if (!last) { const r = await far({ mem: own(null) }, 'mem'); shut = !!r.shut; x.mem = root.Memory.norm(r.mem); put(x); } return true; }).catch(() => false));
    const view = (ok) => { const x = got(); let m = x.mem; x.wait.forEach((a) => { m = root.Memory.apply(m, a).mem; }); return { mem: m, off: !ok, wait: x.wait.length, shut: ok && shut }; };
    return { async get() { return view(await sync()); }, async op(a) { if (a && a.op === 'open') { const r = await far({ mem: own(a) }, 'mem'); shut = !!r.shut; return Object.assign(view(true), { bad: r.bad || '' }); } const x = got(), m = view(true).mem; let r = { mem: m }; (w ? [a] : root.Notice.ops(a, m)).forEach((b) => { r = root.Memory.apply(r.mem, b); x.wait.push(b); }); put(x); return Object.assign(view(await sync()), { item: r.item || null, same: !!r.same }); } }; }, boxes = {}, of = (w) => boxes[w || ''] || (boxes[w || ''] = box(w || ''));
    Host.mem = { get: (w) => of(w).get(), op: (a, w) => of(w).op(a), on() {} };
    Host.shared = { sync: (x) => far({ shared: x }, 'shared'), async rev() { const l = (await call('info')).link || {}; return l.on ? ((/(?:^|,)shared-(\w+)/.exec(l.can || '') || [])[1] || '') : ''; } };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
