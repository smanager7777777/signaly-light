/*
 * gpu.js — видеокарта для точного разбора (Свет-14): какие карты и какие способы считают верно, что из них быстрее, и сам счёт разделения.
 * Разделение — шесть файлов подряд (ai-core.js, SEP): сжатие, четыре обхода, обратно. Каждый проверяется отдельно, вход — от процессора:
 * видно, какой файл расходится первым; неверный или медленный остаётся на процессоре, остальные — на видеокарте.
 *
 * Способы: dml — DirectML; dml0 — DirectML без упрощений модели (пробуется, если обычный не подошёл);
 *          web — WebGPU, свой счёт без DirectML; карту выбирает Windows — «самую быструю» (на ноутбуке с двумя — отдельную).
 * DirectML — всегда без слияния слоёв в один граф (ep.dml.disable_graph_fusion): слитый граф и считал неверно — первый файл на 272 %, последний на 14965 %,
 *   одинаково при любой оптимизации, тогда как каждый слой отдельно верен (мера на программной карте Windows, tests/gpu/warp.cpp, движок 1.31.1).
 * Верно — расхождение с процессором меньше 3 % (GOOD) у каждого файла и ещё раз у всей цепочки. На треке первый кусок сверяется снова.
 *
 * createGpu({ort, files: [6], read(имя) → Buffer (правленый, onnx-fix.js), cards: [{id, name, vendor}], saved, skip, note(шаг), done(итог)})
 *   → {pick(spec, cpu, tick) → цепочка|null, check(spec, cpu, tick) → итог, run(цепочка, spec, cpu, step), drop(цепочка), body(имя, проба) → сессия|null, state}
 * Итог (хранит программа, main.js): {v, at, cpu: [мс × 6], rows: [{card, name, way, a, b, c: {ms, off, err}, err}], plan: {card, name, ways: [6], ms, cpu, off}|null, whys: [{name, why}], seg}
 * skip: {'карта:способ': причина} — этот способ уже подвёл (остановил программу, сбился на треке): не пробовать до новой проверки.
 */
'use strict';
const GOOD = 0.03, V = 1, WAYS = { dml: 'DirectML', dml0: 'DirectML без упрощений', web: 'WebGPU' }, PART = ['a', 'b', 'b', 'b', 'b', 'c'], TRY = [0, 1, 5]; // обходы одинаковы по устройству: пробуется первый, все вместе — в цепочке
const off = (a, b) => { let d = 0, m = 1e-9; if (a.length !== b.length) return Infinity; for (let i = 0; i < a.length; i += 7) { d += Math.abs(a[i] - b[i]); m += Math.abs(b[i]); } return d / m; };
const word = (e) => { const s = String((e && e.message) || e), c = (s.match(/\b(?:0x)?(8[0-9A-Fa-f]{7})\b/) || [])[1]; return (c ? '0x' + c.toUpperCase() + ' ' : '') + s.split('\n')[0].replace(/[A-Z]:\\[^\s:]*\\/g, '').replace(/^.*?\btid\(\w+\)\s*/, '').trim().slice(0, 180); };
const pc = (e) => (e === Infinity || !(e < 1e6) ? 'не числа' : (100 * e < 1 ? (100 * e).toFixed(2) : (100 * e).toFixed(0)) + ' %');
const rank = (c) => (c.vendor === 0x10de ? 0 : c.vendor === 0x1002 ? 1 : 2); // сначала NVIDIA, потом AMD, встроенная Intel — последней

function createGpu(o) {
  const ort = o.ort, F = o.files, cards = o.cards.slice().sort((a, b) => rank(a) - rank(b)), T3 = (t) => new ort.Tensor('float32', t.data, t.dims);
  const st = { on: false, last: false, ok: false, ms: 0, cpuMs: 0, why: '', res: o.saved || null, skip: Object.assign({}, o.skip) }; if (st.res) show();
  function show() { const p = st.res.plan; st.ok = !!p; st.ms = p ? p.ms : 0; st.cpuMs = p ? p.cpu : st.res.cpu.reduce((s, x) => s + x, 0); st.why = p ? '' : st.res.whys.map((w) => w.name + ': ' + w.why).join('; '); }
  const say = () => { show(); if (o.done) o.done(st.res, st.skip); };
  const list = () => { const l = []; cards.forEach((c, i) => { l.push({ card: c.id, name: c.name, way: 'dml' }); if (!i) l.push({ card: c.id, name: c.name, way: 'web' }); l.push({ card: c.id, name: c.name, way: 'dml0' }); }); return l; };
  const id = (r) => r.card + ':' + r.way, sleepy = { enableMemPattern: false, enableCpuMemArena: false, executionMode: 'sequential' };
  const open = (r, f) => ort.InferenceSession.create(o.read(f), Object.assign({}, sleepy, r.way === 'web' ? { executionProviders: [{ name: 'webgpu', storageBufferCacheMode: 'simple' }], graphOptimizationLevel: 'all' } : { executionProviders: [{ name: 'dml', deviceId: r.card }], graphOptimizationLevel: r.way === 'dml0' ? 'disabled' : 'all', extra: { ep: { dml: { disable_graph_fusion: '1' } } } }));
  const shut = async (s) => { if (s) try { await s.release(); } catch (e) { /* уже закрыта */ } };
  const feed = (i, x) => (i === 0 ? { spec: T3(x.x) } : i === 5 ? { x: T3(x.x), s0: T3(x.s0), s1: T3(x.s1), s2: T3(x.s2) } : { x: T3(x.x) }); // вход файла i; x — что посчитано до него
  const next = (i, x, r) => (i === 0 ? { x: r.x, s0: r.s0, s1: r.s1, s2: r.s2 } : i === 5 ? { x: r.stems } : Object.assign({}, x, { x: r.y }));
  const diff = (i, a, b) => (i === 0 ? Math.max(...['x', 's0', 's1', 's2'].map((k) => off(a[k].data, b[k].data))) : off(a.x.data, b.x.data));

  // l — шесть сессий (null — этот файл считает процессор: cpu(i)); step(доля) — ход и отмена между файлами
  async function run(l, spec, cpu, step, keep) { let x = { x: spec }; if (keep) keep.push(x); for (let i = 0; i < 6; i++) { if (step) await step(i / 6); const t = Date.now(), r = await (l[i] || await cpu(i)).run(feed(i, x)); x = next(i, x, r); if (keep) { keep.push(x); keep.ms.push(Date.now() - t); } } return x.x.data; }
  async function chain(plan) { const l = []; try { for (let i = 0; i < 6; i++) l.push(plan.ways[i] ? await open({ card: plan.card, way: plan.ways[i] }, F[i]) : null); return l; } catch (e) { for (const s of l) await shut(s); throw e; } }
  const drop = async (l) => { for (const s of l || []) await shut(s); }, uses = (p) => [...new Set(p.ways.filter(Boolean))].map((w) => p.card + ':' + w);
  const step = (keys, name) => { if (o.note) o.note(keys.length ? { keys, name } : null); }; // если процесс упадёт, программа будет знать, на чём

  // ---------- проверка: все карты, все способы, по файлам ----------
  async function test(r, ref, tick, until) {
    const row = Object.assign({}, r), key = id(r); if (st.skip[key]) { row.err = st.skip[key]; return row; } step([key], r.name + ', ' + WAYS[r.way]);
    for (const i of TRY) {
      const q = row[PART[i]] = {}; let s = null; await tick();
      try { let t = Date.now(); s = await open(r, F[i]); q.open = Date.now() - t; const ms = ref.ms[i]; let y = null; for (let k = 0; k < 2; k++) { t = Date.now(); y = await s.run(feed(i, ref[i])); q.ms = Date.now() - t; if (q.ms > 2 * ms + 500) break; } /* первый раз готовятся программы для карты; безнадёжно медленно — второй не нужен */ q.off = diff(i, next(i, ref[i], y), ref[i + 1]); if (!isFinite(q.off)) q.off = 1e9; } catch (e) { q.err = word(e); }
      await shut(s); if (q.err && i === 0) { row.err = q.err; break; } if (Date.now() > until) { row.late = i !== 5; break; }
    }
    step([]); return row;
  }
  const fits = (q, ms) => !!q && !q.err && q.off < GOOD && q.ms < ms;
  function plans(rows, ms) { // варианты от быстрого к медленному: один способ (неподходящие файлы — процессор) или смесь способов одной карты
    const all = ms.reduce((s, x) => s + x, 0), l = [], add = (r, ways, cost, k) => { if (ways.some(Boolean) && cost < all * 0.9) l.push({ card: r.card, name: r.name, ways, est: cost * k }); };
    const one = (set) => { let cost = 0; const ways = PART.map((p, i) => { let w = '', best = ms[i]; set.forEach((r) => { if (fits(r[p], w ? best * 0.9 : best)) { best = r[p].ms; w = r.way; } }); cost += best; return w; }); return { ways, cost }; };
    rows.forEach((r) => { const q = one([r]); add(r, q.ways, q.cost, r.way === 'web' ? 1.1 : 1); }); /* при равной скорости — DirectML: он ближе к процессору */ cards.forEach((c) => { const set = rows.filter((r) => r.card === c.id), q = one(set); if (new Set(q.ways.filter(Boolean)).size > 1) add(set[0], q.ways, q.cost, 1.2); }); return l.sort((a, b) => a.est - b.est);
  }
  const NAME = { a: 'сжатие', b: 'обход', c: 'обратно' };
  function whyRow(r, ms) { if (r.err) return r.err; const m = { a: ms[0], b: ms[1], c: ms[5] }; for (const k of ['a', 'b', 'c']) { const q = r[k]; if (!q) continue; if (q.err) return NAME[k] + ' — ' + q.err; if (!(q.off < GOOD)) return NAME[k] + ' — считает неверно (' + pc(q.off) + ')'; } if (r.late) return 'не успела за минуту'; const g = TRY.reduce((s, i) => s + r[PART[i]].ms, 0), c = m.a + m.b + m.c; return g > c * 0.9 ? 'медленнее процессора (' + (g / 1000).toFixed(1) + ' с против ' + (c / 1000).toFixed(1) + ')' : r.whole || 'не подошла'; }
  async function check(spec, cpu, tick) {
    const t0 = Date.now(), n = list(); let k = 0; const say2 = (w) => tick(Math.min(0.99, (k++) / (n.length + 3)), w);
    await say2('Считаю пробный кусок на процессоре'); const ref = []; ref.ms = []; await run([], spec, cpu, null, ref); const ms = ref.ms, want = ref[6].x.data, all = ms.reduce((s, x) => s + x, 0), rows = []; let plan = null;
    for (const r of n) {
      const dml = rows.find((x) => x.card === r.card && x.way === 'dml'); if (r.way === 'dml0' && dml && !dml.err && TRY.every((i) => dml[PART[i]] && !dml[PART[i]].err && dml[PART[i]].off < GOOD)) continue; // обычный считает верно — упрощённый не нужен
      if (Date.now() - t0 > 90000 + all && rows.some((x) => x.card === r.card)) { rows.push(Object.assign({}, r, { err: 'не успела за минуту' })); continue; }
      await say2(r.name + ' — ' + WAYS[r.way]); rows.push(await test(r, ref, () => tick(Math.min(0.99, k / (n.length + 3)), r.name + ' — ' + WAYS[r.way]), t0 + all + 120000));
    }
    for (const p of plans(rows, ms).slice(0, 3)) { // лучший — ещё раз целиком: все шесть файлов сразу в памяти карты
      await say2(p.name + ' — всё вместе'); let l = null; step(uses(p), p.name); const mine = rows.find((r) => r.card === p.card && p.ways.includes(r.way));
      try { l = await chain(p); await run(l, spec, cpu); const t = Date.now(), y = await run(l, spec, cpu); p.ms = Date.now() - t; p.off = off(y, want); p.cpu = all; if (!(p.off < GOOD)) mine.whole = 'всё вместе — считает неверно (' + pc(p.off) + ')'; else if (p.ms > all * 0.9) mine.whole = 'всё вместе — медленнее процессора'; else { delete p.est; plan = p; } } catch (e) { mine.whole = 'всё вместе — ' + word(e); }
      await drop(l); step([]); if (plan) break;
    }
    const whys = cards.filter((c) => !plan || c.id !== plan.card).map((c) => { const l = rows.filter((r) => r.card === c.id && !(r.way === 'dml0' && rows.some((x) => x.card === c.id && x.way === 'dml' && x.err === r.err))); return { name: c.name, why: l.map((r) => WAYS[r.way] + ' — ' + whyRow(r, ms)).join(', ') || 'не проверялась' }; });
    if (!cards.length) whys.push({ name: 'Windows', why: 'видеокарт не нашлось' });
    st.res = { v: V, at: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16), cpu: ms, rows, plan, whys, sec: Math.round((Date.now() - t0) / 1000) }; say(); return st.res;
  }

  // ---------- перед треком: по проверенному плану; первый кусок в каждом запуске программы сверяется с процессором ----------
  let sure = false;
  async function pick(spec, cpu, tick) {
    for (let k = 0; k < 4; k++) {
      if (!st.res) await check(spec, cpu, tick); const p = st.res.plan; if (!p) return null; let l = null; step(uses(p), p.name);
      try { l = await chain(p); if (sure) { st.on = true; return l; } const ref = []; ref.ms = []; await run([], spec, cpu, null, ref); await run(l, spec, cpu); const t = Date.now(), y = await run(l, spec, cpu), ms = Date.now() - t, e = off(y, ref[6].x.data), c = ref.ms.reduce((s, x) => s + x, 0); if (!(e < GOOD)) throw new Error('на треке считает неверно (' + pc(e) + ')'); if (ms > c * 0.9) { await drop(l); step([]); st.why = 'сейчас медленнее процессора'; return null; } p.ms = ms; p.cpu = c; p.off = e; sure = true; st.on = true; say(); return l; } catch (e) { if (e.cancelled) { await drop(l); step([]); throw e; } await drop(l); fail(p, e); }
    }
    return null;
  }
  function fail(p, e) { uses(p).forEach((k) => { st.skip[k] = word(e); }); st.res = null; sure = false; st.on = st.ok = false; st.why = p.name + ': ' + word(e); step([]); if (o.done) o.done(null, st.skip); } // этот способ подвёл — в следующий раз искать среди остальных
  const rest = async (l) => { await drop(l); st.last = st.on; st.on = false; step([]); };

  // ---------- вторая сеть частей: на той же карте тем способом, который сходится с процессором; probe(сессия) → ответ, want — ответ процессора ----------
  async function body(f, probe, want, cpuMs) {
    const p = st.res && st.res.plan; if (!p) return null; const g = st.res.seg, ways = g ? (g.way ? [g.way] : []) : [...new Set(p.ways.filter(Boolean).concat('dml', 'web'))].filter((w) => !st.skip[p.card + ':' + w] && (w !== 'web' || cards[0].id === p.card)), log = []; 
    for (const w of ways) { let s = null; step([p.card + ':' + w], p.name); try { s = await open({ card: p.card, way: w }, f); await probe(s); const t = Date.now(), e = off(await probe(s), want), ms = Date.now() - t; if (e < GOOD && ms < cpuMs) { st.res.seg = { way: w, ms, cpu: cpuMs, off: e }; say(); step([]); return s; } log.push(WAYS[w] + ' — ' + (e < GOOD ? 'медленнее процессора' : 'считает неверно (' + pc(e) + ')')); } catch (e) { log.push(WAYS[w] + ' — ' + word(e)); } await shut(s); step([]); }
    st.res.seg = { way: '', why: log.join(', ') || (g && g.why) || '' }; say(); return null;
  }
  return { pick, check, run, rest, fail, body, plans, state: st };
}
module.exports = { createGpu, word, WAYS, GOOD, V, off };
