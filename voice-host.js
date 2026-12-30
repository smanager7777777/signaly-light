/*
 * voice-host.js — Host.voice: кто слушает и распознаёт. Windows — микрофон открывает страница, распознаёт процесс программы (windows/voice-proc.js);
 * Android — и микрофон, и распознавание у приложения (Voice.java). В браузере Host.voice нет.
 * Host.voice.chat({text, now, hist, cfg, care}) → {say, light, vol, mem, noted, kind, …}, warmChat() — беседа (chat.js); Host.mem: {get(), op(действие), on(fn)} → {mem, off, wait} — память помощника: хранит компьютер, у телефона — копия и правки, которые его ждут.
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
    let mic = null, hush = false; const NONE = new Float32Array(1600);
    const CODE = "registerProcessor('svet-mic', class extends AudioWorkletProcessor { constructor() { super(); this.b = new Float32Array(1600); this.n = 0; } process(i) { const x = i[0][0]; if (x) for (let k = 0; k < x.length; k++) { this.b[this.n++] = x[k]; if (this.n === 1600) { this.port.postMessage(this.b.slice()); this.n = 0; } } return true; } });";
    async function open() {
      if (mic) return; const m = mic = {}; try {
        m.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); m.ctx = new AudioContext({ sampleRate: 16000 }); const u = URL.createObjectURL(new Blob([CODE], { type: 'text/javascript' })); await m.ctx.audioWorklet.addModule(u); URL.revokeObjectURL(u);
        m.node = new AudioWorkletNode(m.ctx, 'svet-mic'); m.node.port.onmessage = (e) => { if (mic === m) el.voiceAudio(hush ? NONE : e.data); }; m.src = m.ctx.createMediaStreamSource(m.stream); m.src.connect(m.node); m.stream.getAudioTracks()[0].onended = () => { if (mic === m) { close(); emit({ ev: 'error', why: 'микрофон отключили' }); } };
      } catch (e) { close(); throw e; }
    }
    function close() { const m = mic; mic = null; if (!m) return; if (m.stream) m.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); if (m.ctx) m.ctx.close().catch(() => {}); }
    let always = false; el.onVoice((x) => { if (!always && (x.ev === 'text' || x.ev === 'silence' || x.ev === 'error')) close(); emit(x); });
    Host.voice = {
      info: () => el.voice('info'), mute(v) { hush = !!v; }, on: (f) => { subs.push(f); }, warm: () => { el.voice('warm').catch(() => {}); },
      async begin(a) { always = !!a; await el.voice('begin', always); await open(); }, end: () => el.voice('end'), stop() { always = false; close(); return el.voice('stop'); },
      async brains() { const i = await el.voice('info'); return i.llm ? [{ id: 'pc', name: 'умная модель', ask: async (q) => { await soon(() => el.voice('info'), () => Host.voice.warm()); return over(el.voice('think', q), 30000, 'не ответила'); } }] : []; },
      warmChat() { el.voice('warm', 'chat').catch(() => {}); }, async chat(q) { const i = await el.voice('info'); if (!i.llm) throw new Error('нет файла «Беседа» или «Модели голоса»'); await soon(() => el.voice('info'), () => Host.voice.warmChat(), 25000); return over(el.voice('chat', q), 80000, 'не ответила'); },
    };
    const ms = []; if (el.onSay) el.onSay((x) => { if (x.ev === 'mem') ms.slice().forEach((f) => f()); }); Host.mem = { get: () => el.voice('mem', null), op: (a) => el.voice('mem', a), on: (f) => { ms.push(f); } };
  } else if (P) {
    // «Музыка» на телефоне — рамка поверх пульта: Host у них общий, закрыли и открыли рамку — прежний голос отпустить
    if (Host.voice) Host.voice.off(); const ear = P.addListener('voice', emit), eye = () => { if (document.hidden) { if (hear && !always) { hear = false; emit({ ev: 'silence' }); } } else if (hear && always) call('begin', { always: true }).catch(() => {}); }; let hear = false, always = false; subs.push((x) => { if (!always && /text|silence|error/.test(x.ev)) hear = false; }); document.addEventListener('visibilitychange', eye); // в фоне Android микрофон не даёт
    const call = (cmd, a) => P.voice(Object.assign({ cmd }, a || {})), warm = () => JSON.stringify(root.TalkAi.body('Привет', {}));
    Host.voice = {
      info: () => call('info'), mute(v) { call('mute', { on: !!v }).catch(() => {}); }, on: (f) => { subs.push(f); }, warm: () => { call('warm', { body: warm() }).catch(() => {}); }, begin: (a) => { hear = true; always = !!a; return call('begin', { always }); }, end: () => call('end'), stop: () => { hear = always = false; return call('stop'); },
      off() { subs.length = 0; hear = always = false; call('stop').catch(() => {}); Promise.resolve(ear).then((h) => h && h.remove && h.remove()); document.removeEventListener('visibilitychange', eye); },
      // сначала ноутбук (он точнее и быстрее), потом модель телефона
      async brains() {
        const i = await call('info'), l = []; if (i.link && i.link.on && (!i.link.can || /llm/.test(i.link.can))) l.push({ id: 'pc', name: 'умная модель ноутбука', ask: (q) => over(call('link', { q: JSON.stringify(q) }).then((r) => JSON.parse(r.a)), 14000, 'ноутбук не ответил') });
        if (i.llm) l.push({ id: 'phone', name: 'умная модель телефона', weak: true, ask: async (q) => { await soon(() => call('info'), () => Host.voice.warm()); const t = Date.now(), r = await over(call('llm', { warm: warm(), body: JSON.stringify(root.TalkAi.body(q.text, q.ctx, { prev: q.prev })) }), 25000, 'модель телефона не ответила'); return { order: root.TalkAi.read(JSON.parse(r.a), q.ctx), ms: Date.now() - t }; } }); return l;
      },
      warmChat() { call('link', { q: '{"warm":"chat"}', ms: 3000 }).catch(() => {}); }, chat: (q) => far({ chat: q }, 'chat', 80000),
    };
    const far = async (q, can, ms) => { const l = (await call('info')).link || {}; if (!l.on) throw new Error('ноутбук не на связи: беседу считает он'); if (!new RegExp(can).test(l.can || '')) throw new Error(can === 'chat' ? 'на ноутбуке нет файла «Беседа» или «Модели голоса»' : 'на ноутбуке прежняя версия «Света»'); const r = JSON.parse((await call('link', { q: JSON.stringify(q), ms: ms || 14000 })).a); if (r && r.err) throw new Error(r.err); return r; };
    // память живёт на ноутбуке; здесь — последняя копия и правки, сделанные без него: уходят по порядку при первой связи
    const LM = 'signaly.light.mem', got = () => { try { const x = JSON.parse(localStorage.getItem(LM)) || {}; return { mem: root.Memory.norm(x.mem), wait: Array.isArray(x.wait) ? x.wait : [] }; } catch (e) { return { mem: root.Memory.blank(), wait: [] }; } }, put = (x) => { try { localStorage.setItem(LM, JSON.stringify(x)); } catch (e) { /* память страницы закрыта */ } return x; }; let line = Promise.resolve();
    const sync = () => (line = line.then(async () => { let x = got(), last = null; while (x.wait.length) { const a = x.wait[0], r = await far({ mem: a }, 'mem'); last = r; x = got(); x.wait = x.wait.filter((w) => JSON.stringify(w) !== JSON.stringify(a)); x.mem = root.Memory.norm(r.mem); put(x); } if (!last) { x.mem = root.Memory.norm((await far({ mem: null }, 'mem')).mem); put(x); } return true; }).catch(() => false));
    const view = (ok) => { const x = got(); let m = x.mem; x.wait.forEach((a) => { m = root.Memory.apply(m, a).mem; }); return { mem: m, off: !ok, wait: x.wait.length }; };
    Host.mem = { async get() { return view(await sync()); }, async op(a) { const x = got(), r = root.Memory.apply(view(true).mem, a); x.wait.push(a); put(x); return Object.assign(view(await sync()), { item: r.item || null, same: !!r.same }); }, on() {} };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
