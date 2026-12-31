/*
 * silero.js — русская речь из текста: Silero TTS v5.6 (snakers4, CC BY-NC-SA 4.0 — некоммерческое использование) на onnxruntime, без Python и интернета.
 * Модели и таблицы — из файла «Голос помощника» (tools/models_say.py): acoustic, dur, pitch, vocoder — сама речь; stress, ngram — ударения (silero-stress, MIT); слова — словарь ударений, омографы и «ё».
 * create({ort, dir, threads}) → {voices, async say(текст, {voice, rate, pitch}) → {pcm: Float32Array, sr: 48000, text (с ударениями), f0 — средняя высота}, dispose()}
 *   rate — во сколько раз быстрее (0,5…2); «+» перед гласной — своё ударение: «з+амок»; **слово** — с нажимом.
 */
'use strict';
const fs = require('fs'), path = require('path');
const VOW = 'аоуыэиеяёю', LET = /[^А-Яа-яёЁ]/g, isUp = (c) => c !== c.toLowerCase(), up = (c) => c[0].toUpperCase() + c.slice(1).toLowerCase();
const TYPE = { st: 0, wh: 1, general: 2, alt: 3, tag: 4, exclam: 5 }, WH = new Set('кто кого кому кем ком что чего чему чем чём чё чо где куда откуда когда почему зачем как почём отчего насколько сколько скольких скольким сколькими какой какая какое какие какого каких какому каким какими каком какую чей чья чьё чье чьи чьего чьей чьих чьему чьим чьими чьём чьем чью который которая которое которые которого которой которых которому которым которыми котором которую каков какова каково каковы'.split(' ')), FILL = new Set('а ну и так вот слышь слушай скажите скажи пожалуйста вообще типа короче'.split(' '));
const TAG = /(?:[,\s]+(правда|верно|да)\s*\?$)|(?:[,\s]+(не\s+так\s+ли|не\s+правда\s+ли|разве\s+не\s+так|ведь\s+так)\s*\?$)|(?:[,\s]+ведь\s*\?$)|(?:[,\s]+а\s*\?$)/i, SENT = /(?<=[.!?])\s+/g;
// вид предложения: у вопроса и восклицания своя мелодия
function kind(s) {
  s = s.trim(); if (/\?[!.]*$/.test(s)) { const q = s.replace(/[!.]+$/, '').replace(/\+/g, '').replace(/ё/g, 'е').replace(/\s+/g, ' '); if (TAG.test(q)) return 'tag'; const w = (q.toLowerCase().match(/[а-яa-z]+/g) || []).slice(0, 8).filter((x) => !FILL.has(x)).slice(0, 4); if (w.some((x) => WH.has(x))) return 'wh'; return /(^|[^а-я])или([^а-я]|$)/i.test(q) ? 'alt' : 'general'; }
  return s.endsWith('!') ? 'exclam' : 'st';
}

function create(o) {
  const { ort, dir } = o, json = (n) => JSON.parse(fs.readFileSync(path.join(dir, n + '.json'), 'utf8')), opt = { executionProviders: ['cpu'], intraOpNumThreads: o.threads || 2, extra: { session: { intra_op: { allow_spinning: '0' } } }, logSeverityLevel: 3 };
  const S = {}, sess = (n) => S[n] || (S[n] = ort.InferenceSession.create(path.join(dir, n + '.onnx'), opt)), I64 = (d, dims) => new ort.Tensor('int64', BigInt64Array.from(d, (x) => BigInt(x)), dims), F32 = (d, dims) => new ort.Tensor('float32', d, dims);
  const sym = json('symbols').symbol_to_id, voices = Object.fromEntries(Object.entries(json('speakers')).map(([k, v]) => [k, v.id[0]])); let tab = null;
  function tables() {
    if (tab) return tab; const homo = new Map(Object.entries(json('homodict'))), ph = new Map(Object.entries(json('phrases')).map(([k, v]) => [k, { src: v.pattern, re: null }])), tk = json('tokenizer');
    return (tab = { homo, ph, vocab: new Map(Object.entries(tk.vocab)), cls: tk.config.cls_token_id, sep: tk.config.sep_token_id, unk: tk.config.unk_token_id, grams: new Map(Object.entries(json('ngrams'))), exc: new Map(Object.entries(json('exceptions'))) });
  }
  // образцы фраз записаны для Python: имена групп (?P<…>) и пробелы с чертой — перевести; (в них только буквы, поэтому \b и \w не встречаются)
  const phrase = (p) => p.re || (p.re = new RegExp(p.src.replace(/\(\?P</g, '(?<').replace(/\\([ !"#%&',:;<=>@_`~-])/g, (m, c) => (c === '-' ? '\\x2d' : c)), 'iu'));
  const tidy = (s, first) => { // контекст омографа — без лишних знаков
    if (!s) return ''; const rep = (x) => x.replace(/([.!?])\1+/g, '$1').replace(/,{2,}/g, ','); s = rep(s.replace(/[^a-zA-Zа-яА-ЯёЁ0-9\s.!?,\-]/g, '').replace(/\s+/g, ' ').replace(/-{2,}/g, ' - ')); s = rep(s.replace(/\s+([.,!?])/g, '$1')).replace(/([.,!?])(?=\S)/g, '$1 ').replace(/\s+/g, ' ').trim();
    if (first) { s = s.replace(/^[ .,!?-]+/, ''); return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : ''; } if (s) { s = s[0] + s.slice(1).toLowerCase(); if (!'.!?'.includes(s[s.length - 1])) s += '.'; } return s;
  };
  function wordpiece(text, t) {
    const out = [t.cls]; for (const w of text.trim().split(/\s+/)) { if (w === '[HOMO]' || w === '[/HOMO]') { out.push(t.vocab.get(w)); continue; } for (const q of w.match(/[\p{P}$+<=>^`|~]|[^\p{P}$+<=>^`|~]+/gu) || []) { const c = [...q]; if (c.length > 100) { out.push(t.unk); continue; } const l = []; let a = 0; while (a < c.length) { let z = c.length, id; for (; z > a; z--) { id = t.vocab.get((a ? '##' : '') + c.slice(a, z).join('')); if (id != null) break; } if (id == null) break; l.push(id); a = z; } if (a < c.length) out.push(t.unk); else out.push(...l); } }
    out.push(t.sep); return out;
  }
  // омографы: «зам+ок» или «з+амок» — по соседним словам
  async function homographs(s) {
    const t = tables(), list = []; for (const m of s.matchAll(/[а-яё+]+/giu)) { const w = m[0], l = w.toLowerCase(); if (!/[а-яё]/.test(l) || l.includes('+') || !(t.homo.has(l) || t.ph.has(l))) continue; const pre = tidy(s.slice(0, m.index), true).slice(-150), post = tidy(s.slice(m.index + w.length), false).slice(0, 150); list.push({ at: m.index, w, l, text: (pre + ' [HOMO] ' + l + ' [/HOMO] ' + post).trim(), ans: null }); }
    if (!list.length) return s;
    const ask = list.filter((q) => { const p = t.ph.get(q.l); if (p) { const m = phrase(p).exec(q.text); if (m) { const g = Object.keys(m.groups || {}).find((k) => m.groups[k] != null); if (g) { const i = [...g].findIndex(isUp); q.ans = i < 0 ? g : g.slice(0, i) + '+' + g.slice(i).toLowerCase(); return false; } } } return t.homo.has(q.l); });
    if (ask.length) {
      const ids = ask.map((q) => wordpiece(q.text, t)), wide = Math.max(...ids.map((x) => x.length)), a = t.vocab.get('[HOMO]'), z = t.vocab.get('[/HOMO]'), all = []; ids.forEach((x) => { for (let i = 0; i < wide; i++) all.push(x[i] || 0); });
      const r = await (await sess('stress')).run({ input_ids: I64(all, [ids.length, wide]), homo_start_ids: I64(ids.map((x) => x.indexOf(a)), [ids.length]), homo_end_ids: I64(ids.map((x) => x.indexOf(z)), [ids.length]) }), d = Object.values(r)[0].data, step = d.length / ids.length; ask.forEach((q, i) => { q.ans = [...t.homo.get(q.l)].sort()[d[i * step] > 0 ? 1 : 0]; });
    }
    let out = '', from = 0; for (const q of list) { if (!q.ans) continue; const k = q.ans.indexOf('+'), bare = q.ans.replace('+', ''); let w = [...bare].map((c, i) => (q.w[i] && isUp(q.w[i]) ? c.toUpperCase() : c)).join(''); if (k >= 0) w = w.slice(0, k) + '+' + w.slice(k); out += s.slice(from, q.at) + w; from = q.at + q.w.length; } return out + s.slice(from);
  }
  // остальные слова: ударение и «ё» — по буквосочетаниям
  async function accents(s) {
    const t = tables(), parts = []; for (const w of s.split(/([\s.,!?;:<>=()/\\]+)/)) { const l = w.split('-'); l.forEach((p, i) => { const tail = i < l.length - 1, raw = tail ? p + '-' : p, c = raw.toLowerCase().replace(LET, ''); parts.push({ raw, c, need: !!c && (tail || l.length === 1 || p !== 'то') }); }); }
    const ids = [], off = []; for (const p of parts) { off.push(ids.length); const q = '<' + p.c + '>'; let hit = 0; for (let n = 1; n <= 4; n++) for (let i = 0; i + n <= q.length; i++) { const g = t.grams.get(q.slice(i, i + n)); if (g != null) { ids.push(g); hit++; } } if (!hit) ids.push(126521); }
    const m = await sess('ngram'), r = await m.run({ ind: I64(ids, [ids.length]), offsets: I64(off, [off.length]) }), [a, b] = m.outputNames.map((k) => r[k]), pick = (x, i) => { const w = x.dims[1], d = x.data; let k = 0, sum = 0, top = -Infinity; for (let j = 0; j < w; j++) if (d[i * w + j] > top) { top = d[i * w + j]; k = j; } for (let j = 0; j < w; j++) sum += Math.exp(d[i * w + j] - top); return [k, 1 / sum]; };
    return parts.map((p, i) => {
      let w = p.raw; if (!p.need) return w; const l = w.toLowerCase(), has = l.includes('+'), yo = l.includes('ё'); if (has) return w; if (yo) return w.replace(/ё/gi, (c) => '+' + c);
      const e = t.exc.get(p.c); if (e) { const [st, y] = e; if (y !== -1) w = w.slice(0, y) + (isUp(w[y]) ? 'Ё' : 'ё') + w.slice(y + 1); return w.slice(0, st) + '+' + w.slice(st); }
      const vow = [...l].map((c, k) => (VOW.includes(c) ? k : -1)).filter((k) => k >= 0), ye = [...l].map((c, k) => (c === 'е' ? k : -1)).filter((k) => k >= 0); if (!vow.length) return w; const [si, sp] = pick(a, i), [yi, yp] = pick(b, i); let at = vow[si];
      if (yi > 0 && yp > 0.5 && ye[yi - 1] != null && ye[yi - 1] === at) w = w.slice(0, at) + (isUp(w[at]) ? 'Ё' : 'ё') + w.slice(at + 1); if (vow.length === 1) at = vow[0]; else if (at == null || sp <= 0.5) return w; return w.slice(0, at) + '+' + w.slice(at);
    }).join('');
  }
  const stress = async (s) => accents(await homographs(s));

  async function say(text, x) {
    x = x || {}; const id = voices[x.voice]; if (id == null) throw new Error('нет такого голоса: ' + x.voice);
    const strong = new Set((text.match(/\*\*([^*\s]+)\*\*/g) || []).map((w) => w.replace(/[^а-яё]/gi, '').toLowerCase())), s = await stress(text.replace(/\*/g, '')), chars = [], ids = [sym['|']]; for (const c of s.toLowerCase().replace(/—/g, '–')) if (sym[c] != null && c !== '|' && c !== '~') { chars.push(c); ids.push(sym[c]); } ids.push(sym['~']); if (chars.length < 2) throw new Error('нечего произносить');
    const n = ids.length, line = chars.join(''), type = new Array(n).fill(0), focus = new Array(n).fill(0); // вид предложения — у каждой буквы; нажим — у выделенных слов
    if (strong.size) for (const m of line.matchAll(/[а-яё+-]+/g)) if (strong.has(m[0].replace(/[^а-яё]/g, ''))) for (let i = 0; i < m[0].length; i++) focus[m.index + i + 1] = 3;
    let from = 0; for (const e of [...line.matchAll(SENT)].map((m) => m.index + m[0].length).concat(line.length)) { const k = TYPE[kind(line.slice(from, e))], em = strong.size && focus.slice(from + 1, e + 1).some(Boolean) ? 6 : 0; for (let i = from; i < e; i++) type[i + 1] = k + em; from = e; } type[0] = type[1]; type[n - 1] = type[n - 2];
    const seq = I64(ids, [1, n]), sp = I64([id], [1]), ti = I64(type, [1, n]), fm = I64(focus, [1, n]), mask = new ort.Tensor('bool', new Uint8Array(n), [1, n]), rate = Math.min(2, Math.max(0.5, x.rate || 1));
    const run = async (name, feeds) => Object.values(await (await sess(name)).run(feeds))[0], dur = await run('dur', { text: seq, speaker_ids: sp, mask, type_ids: ti, focus_mask: fm }), pit = await run('pitch', { text: seq, speaker_ids: sp, mask, type_ids: I64(type.map((v) => v % 6), [1, n]), focus_mask: fm });
    const mel = await run('acoustic', { sequence: seq, speaker_ids: sp, durs_rate: F32(new Float32Array(n).fill(rate), [1, n]), pitch_coefs: F32(new Float32Array(n).fill(1), [1, n]), gt_durs: F32(Float32Array.from(dur.data, (v) => Math.exp(v) - 1), dur.dims), gt_pitch: F32(Float32Array.from(pit.data), pit.dims), type_ids: ti, focus_mask: fm }), wav = await run('vocoder', { mel });
    return { pcm: Float32Array.from(wav.data), sr: 48000, text: s };
  }
  return { voices: Object.keys(voices), say, stress, async dispose() { for (const k in S) { const s = await S[k].catch(() => null); if (s) await s.release().catch(() => {}); delete S[k]; } tab = null; } };
}
module.exports = { create, kind };
