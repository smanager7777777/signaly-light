/*
 * say-host.js — Host.say: голос помощника для страниц. Windows — считает программа (windows/say.js), звук играет страница; Android — считает ноутбук (VoiceLink.java), звук играет приложение (Speaker.java). В браузере Host.say нет.
 * Host.say: {
 *   info() → {has, set, def, voices, files, me, like, common, left, off — ноутбука нет, pc — его имя, wait — правка ждёт ноутбук}, set(правка), make(текст, {look, here}) → {pcm: Int16Array, sr, sec, …},
 *   play({pcm, sr}, {gain, out}) → Promise {lost, dev} когда доиграло, stop(), outs() → [{id, name, off}], on(fn) — события {ev: 'changed' | 'tune' | 'play' | 'hush'},
 *   только на компьютере: pick(), detach(), mine(запись), tune(), common(фразы), warm() }
 */
(function (root) {
  'use strict';
  const Host = root.Host; if (!Host) return; const el = root.SvetNative, P = Host.kind === 'android' ? Host.native : null, subs = [], emit = (x) => subs.slice().forEach((f) => { try { f(x); } catch (e) { /* чужая ошибка звуку не мешает */ } });
  // громче и тише — здесь, пики мягко: один путь для страницы и приложения
  function loud(pcm, k) { const o = new Int16Array(pcm.length); for (let i = 0; i < pcm.length; i++) { let v = pcm[i] / 32768 * k; const a = Math.abs(v); if (a > 0.8) v = Math.sign(v) * (0.8 + 0.19 * Math.tanh((a - 0.8) / 0.19)); o[i] = Math.round(v * 32767); } return o; }
  const ints = (b) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.byteLength & ~1)));
  // звук на странице
  let ctx = null, now = null; const stopWeb = () => { const n = now; now = null; if (n) { n.src.onended = null; try { n.src.stop(); } catch (e) { /* уже доиграл */ } n.res({ stopped: true }); } };
  async function playWeb(a, x) { stopWeb(); const C = root.AudioContext || root.webkitAudioContext; if (!ctx) ctx = new C({ latencyHint: 'interactive' }); if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 800))]); const p = loud(a.pcm, (x && x.gain) || 1), b = ctx.createBuffer(1, Math.max(1, p.length), a.sr), d = b.getChannelData(0); for (let i = 0; i < p.length; i++) d[i] = p[i] / 32768; const src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination); return new Promise((res) => { now = { src, res }; const t = setTimeout(() => { if (now && now.src === src) stopWeb(); }, b.duration * 1000 + 1500); src.onended = () => { clearTimeout(t); if (now && now.src === src) now = null; res({}); }; src.start(); }); }

  if (el && el.say) {
    el.onSay((x) => { if (x.ev === 'play') { const a = { pcm: ints(x.pcm), sr: x.sr, sec: x.sec }; (Host.say.onPlay || ((q) => playWeb(q, { gain: x.gain })))(a).catch(() => {}); } else emit(x); }); const call = (cmd, a) => el.say(cmd, a);
    Host.say = { info: () => call('info'), set: (x) => call('set', { set: x }), make: async (text, x) => { const r = await call('say', Object.assign({ text }, x)); r.pcm = ints(r.pcm); return r; }, play: playWeb, stop: stopWeb, outs: async () => [], on: (f) => { subs.push(f); }, pick: () => call('pick'), detach: (w) => call('detach', w), mine: (x) => call('mine', x), tune: () => call('tune'), common: (l) => call('common', l), warm: () => { call('warm').catch(() => {}); } };
  } else if (P && P.say) {
    const LS = 'signaly.light.sayPc', get = () => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; } }, put = (x) => { try { localStorage.setItem(LS, JSON.stringify(x)); } catch (e) { /* память страницы закрыта */ } return x; }; if (Host.say) Host.say.off();
    const ears = P.addListener('say', (x) => { if (x.ev === 'end' && end) { const f = end; end = null; f({ lost: x.lost, dev: x.dev }); } }); let end = null; const b64 = (p) => { const b = new Uint8Array(p.buffer, p.byteOffset, p.byteLength); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); }, raw = (s) => { const t = atob(s), b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i); return new Int16Array(b.buffer); };
    const link = async () => { const i = await P.voice({ cmd: 'info' }); return i.link || {}; }, OFF = 'Ноутбук не на связи: голос считает он. Откройте «Свет» на ноутбуке в той же сети Wi-Fi.';
    async function call(q, ms) { const l = await link(); if (!l.on) throw Object.assign(new Error(OFF), { off: true }); if (!/say/.test(l.can || '')) throw Object.assign(new Error('На ноутбуке нет голоса помощника: подключите там файл «Голос помощника» и поставьте последнюю версию «Света».'), { off: true, pc: l.name }); const r = JSON.parse((await P.voice({ cmd: 'link', q: JSON.stringify({ say: q }), ms: ms || 14000 })).a); if (r.err) throw new Error(r.err); return r; }
    const keep = (i, pc) => { const s = get(); s.info = i; s.pc = pc || s.pc; put(s); return i; }, show = (extra) => { const s = get(), i = s.info || { has: false }; if (s.wait && i.set) i.set = join(i.set, s.wait.set); return Object.assign({}, i, { pc: s.pc || '', wait: !!s.wait }, extra); }, join = (a, b) => Object.assign({}, a, b, { f: Object.assign({}, a.f, b.f), m: Object.assign({}, a.m, b.m) });
    Host.say = {
      // правка без ноутбука не теряется: ждёт его здесь и уходит при первой связи
      async info() { try { const s = get(); if (s.wait) { const w = s.wait, r = await call({ cmd: 'set', set: w.set, ago: Date.now() - w.at }), n = get(); if (n.wait && n.wait.at === w.at) { delete n.wait; put(n); } keep(r); } else keep(await call({ cmd: 'info' })); const l = await link(); const n = get(); n.pc = l.name || n.pc; put(n); return show({ off: false }); } catch (e) { return show({ off: true, why: e.message }); } },
      async set(x) { const s = get(); s.wait = { set: s.wait ? join(s.wait.set, x) : Object.assign({ }, x), at: Date.now() }; put(s); return Host.say.info(); },
      async make(text, x) { if (get().wait) await Host.say.info(); const r = await call(Object.assign({ cmd: 'say', text }, x), 25000); if (r.pcm) r.pcm = raw(r.pcm); return r; },
      async play(a, x) { Host.say.stop(); const done = new Promise((res) => { end = res; }), my = end, r = await P.say({ cmd: 'play', pcm: b64(loud(a.pcm, (x && x.gain) || 1)), sr: a.sr, out: (x && x.out) || 'phone' }); const t = setTimeout(() => { if (end === my) { end = null; my({}); } }, a.pcm.length / a.sr * 1000 + 4000), q = await done; clearTimeout(t); return Object.assign({ dev: r.dev }, q, { lost: !!(r.lost || q.lost) }); },
      stop() { const f = end; end = null; P.say({ cmd: 'stop' }).catch(() => {}); if (f) f({ stopped: true }); },
      async outs() { const r = await P.say({ cmd: 'outs' }), s = get(); return [{ id: 'phone', name: 'Динамик телефона' }, { id: 'bt', name: r.bt ? 'Bluetooth: ' + r.bt : 'Bluetooth-устройство', off: !r.bt }, { id: 'pc', name: 'Ноутбук' + (s.pc ? ' «' + s.pc + '»' : '') }]; },
      on: (f) => { subs.push(f); }, warm() { call({ cmd: 'warm' }).catch(() => {}); }, off() { subs.length = 0; Host.say.stop(); Promise.resolve(ears).then((h) => h && h.remove && h.remove()); },
    };
  }
  root.SayHost = { loud };
})(typeof globalThis !== 'undefined' ? globalThis : this);
