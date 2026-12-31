/*
 * musiclib.js — «Музыка»: треки, партитуры, наборы реакций, настройки трека и лент; пакет для другого устройства. Без DOM.
 * Подключение: после score.js, fx.js, presets.js, media.js, pack.js; window.MusicLib / require('./musiclib.js').
 *
 * createMusicLib({store {get(k, d), set(k, v)}, media, scores}) — media: звук (media.js, своя база), scores: то же для партитур.
 *   list() → [{key, name, len, at, sum, bad}]; add(File) → {key, name}; audio(key) → Blob|null; score(key) / putScore(s); remove(key)
 *   presets() — готовые + свои; savePreset(p); removePreset(id) → снимок для putBack(снимок); renamePreset(id, имя) → '' или почему нельзя; copyPreset(id, имя)
 *   sett(key) → {preset, simple, palette, colors, rules} — исключение для трека; setSett(key, x|null); presetFor(key) → набор с исключением
 *   lists — плейлисты (С-102): [{id, name, keys[], updated}] поверх общей библиотеки: трек может быть в нескольких, удаление списка треки не трогает;
 *     addList(имя, keys), renameList, removeList, listAdd(id, keys), listDrop(id, key), listMove(id, откуда, куда), keysOf(id) — '' = вся музыка
 *   packPart({keys, list, audio}) → часть пакета (pack.js, o.music); take(часть) → что добавлено
 * createQueue({random}) — что играть дальше (С-103): 'seq' по порядку, 'loop' по кругу, 'shuffle' — каждый трек по разу, потом новый круг.
 *   set(keys, mode), at(key) — играет этот; next() — следующий (не меняется, пока не сыгран), prev()
 */
(function (root) {
  'use strict';
  const req = typeof require === 'function' ? require : null;
  const Score = root.Score || (req ? req('./score.js') : null), Fx = root.Fx || (req ? req('./fx.js') : null), Presets = root.Presets || (req ? req('./presets.js') : null), Pack = root.Pack || (req ? req('./pack.js') : null);
  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

  function normSett(x) {
    if (!isObj(x)) return null;
    const o = {};
    if (typeof x.preset === 'string') o.preset = x.preset.slice(0, 40);
    if (isObj(x.simple)) o.simple = Fx.normPreset({ simple: Object.assign({}, Fx.DEF_SIMPLE, x.simple) }).simple;
    if (typeof x.palette === 'string') { const p = Fx.normPreset({ palette: x.palette, colors: x.colors, pid: x.pid }); o.palette = p.palette; if (p.colors) o.colors = p.colors; if (p.pid) o.pid = p.pid; }
    if (Array.isArray(x.rules)) o.rules = Fx.normPreset({ rules: x.rules }).rules;
    if (isFinite(x.seed)) o.seed = x.seed | 0; // «Другой вариант» режиссёра
    if (x.auto) o.auto = true;
    if (isFinite(x.updated)) o.updated = +x.updated;
    return Object.keys(o).length ? o : null;
  }

  const normList = (x) => (isObj(x) && /^[\w-]{1,40}$/.test(String(x.id || '')) ? { id: String(x.id), name: String(x.name || 'Плейлист').trim().slice(0, 60) || 'Плейлист', keys: [...new Set((Array.isArray(x.keys) ? x.keys : []).filter((k) => typeof k === 'string' && k.length < 80))].slice(0, 5000), updated: isFinite(x.updated) ? +x.updated : 0 } : null);

  function createQueue(o) {
    const rnd = (o && o.random) || Math.random; let mode = 'seq', keys = [], cur = null, seen = new Set(), hist = [], up = null;
    return {
      set(k, m) { if (m !== mode) { mode = m; seen = new Set(cur == null ? [] : [cur]); hist = []; up = null; } if (keys.length && !k.some((x) => keys.includes(x))) { seen = new Set(); hist = []; up = null; } keys = k.slice(); if (up != null && (!keys.includes(up) || mode !== 'shuffle')) up = null; },
      at(key) { if (key === cur) { up = null; return; } if (cur != null && keys.includes(cur)) { hist.push(cur); if (hist.length > 300) hist.shift(); } cur = key; seen.add(key); up = null; },
      next() {
        if (!keys.length) return null; const i = keys.indexOf(cur);
        if (mode !== 'shuffle') return i < 0 ? keys[0] : i + 1 < keys.length ? keys[i + 1] : mode === 'loop' ? keys[0] : null;
        if (up == null) { let rest = keys.filter((k) => !seen.has(k)); if (!rest.length) { seen = new Set(); rest = keys.length > 1 ? keys.filter((k) => k !== cur) : keys; } up = rest[Math.min(rest.length - 1, Math.floor(rnd() * rest.length))]; }
        return up;
      },
      prev() { if (mode !== 'shuffle') { const i = keys.indexOf(cur); return i > 0 ? keys[i - 1] : i === 0 && mode === 'loop' ? keys[keys.length - 1] : null; } while (hist.length) { const k = hist.pop(); if (keys.includes(k)) { cur = k; up = null; return k; } } return null; },
    };
  }

  function createMusicLib(o) {
    const colors = o.colors || null; // свои наборы цветов (colors.js) едут в пакете вместе с музыкой
    const st = o.store, media = o.media, scores = o.scores, now = o.now || (() => Date.now());
    const subs = [], emit = (t, k) => subs.slice().forEach((f) => { try { f(t, k); } catch (e) { /* чужая ошибка */ } });
    const get = (k, d) => { const v = st.get('music.' + k, d); return v == null ? d : v; }, set = (k, v) => st.set('music.' + k, v);
    let tracks = get('tracks', []); if (!Array.isArray(tracks)) tracks = [];
    tracks = tracks.filter((t) => isObj(t) && typeof t.key === 'string');
    const reload = () => { const l = get('tracks', []); if (Array.isArray(l)) tracks = l.filter((t) => isObj(t) && typeof t.key === 'string'); };
    const saveTracks = () => set('tracks', tracks), track = (key) => tracks.find((t) => t.key === key) || null;
    const own = () => { const l = get('presets', []); return Array.isArray(l) ? l.map(Fx.normPreset) : []; };
    const text = (s) => new Blob([s], { type: 'application/json' });
    const lists = () => { const l = get('lists', []); return (Array.isArray(l) ? l : []).map(normList).filter(Boolean); };
    const patchList = (id, fn) => { const l = lists(), x = l.find((q) => q.id === id); if (!x) return null; fn(x); x.keys = [...new Set(x.keys)]; x.updated = now(); set('lists', l); emit('lists', id); return x; };
    async function putScore(s, keepEdits) {
      const r = Score.validate(s); if (!r.ok) throw new Error(r.error);
      if (keepEdits) { const old = await api.score(r.score.key); if (old) Score.carry(r.score, old); }
      await scores.set(text(Score.toText(r.score)), 'score', r.score.key);
      const t = track(r.score.key); if (t) { t.len = r.score.len; t.sum = Score.summary(r.score); t.engine = r.score.engine; t.ev = r.score.ev; delete t.bad; saveTracks(); }
      emit('score', r.score.key); return r.score;
    }
    const api = {
      reload() { reload(); emit('tracks', ''); }, on(f) { subs.push(f); }, get tracks() { return tracks; }, track,
      async add(file) {
        const key = await Pack.hash(new Uint8Array(await file.arrayBuffer()));
        await media.put(file, file.name, key);
        let t = track(key); if (!t) { t = { key, name: String(file.name || 'звук').slice(0, 200), len: 0, at: now(), size: file.size }; tracks.push(t); } delete t.gone;
        saveTracks(); emit('tracks', key); return t;
      },
      mark(key, patch) { const t = track(key); if (t) { Object.assign(t, patch); saveTracks(); emit('tracks', key); } },
      // ---------- плейлисты ----------
      get lists() { return lists(); }, list: (id) => lists().find((x) => x.id === id) || null,
      keysOf(id) { const x = id ? api.list(id) : null; return x ? x.keys.filter((k) => track(k)) : tracks.map((t) => t.key); },
      addList(name, keys) { const l = lists(); let nm = String(name || '').trim(); if (!nm) { let k = 1; while (l.some((x) => x.name === 'Плейлист ' + k)) k++; nm = 'Плейлист ' + k; } const x = normList({ id: 'pl-' + now().toString(36) + Math.floor(Math.random() * 1296).toString(36), name: nm, keys: keys || [], updated: now() }); l.push(x); set('lists', l); emit('lists', x.id); return x; },
      renameList: (id, name) => (String(name || '').trim() ? patchList(id, (x) => { x.name = String(name).trim().slice(0, 60); }) : null),
      removeList(id) { set('lists', lists().filter((x) => x.id !== id)); emit('lists', id); },
      listAdd: (id, keys) => patchList(id, (x) => { x.keys = x.keys.concat(keys); }), listDrop: (id, key) => patchList(id, (x) => { x.keys = x.keys.filter((k) => k !== key); }),
      // место в списке: '' — общая библиотека
      listMove(id, from, to) { const mv = (a) => { if (from < 0 || from >= a.length || to < 0 || to >= a.length) return a; const x = a.splice(from, 1)[0]; a.splice(to, 0, x); return a; }; if (!id) { mv(tracks); saveTracks(); emit('tracks', ''); return true; } return patchList(id, (x) => { x.keys = mv(x.keys.filter((k) => track(k))); }); },
      move(key, d) { const i = tracks.findIndex((t) => t.key === key), j = i + d; if (i < 0 || j < 0 || j >= tracks.length) return; const x = tracks[i]; tracks[i] = tracks[j]; tracks[j] = x; saveTracks(); emit('tracks', key); },
      async remove(key) { tracks = tracks.filter((t) => t.key !== key); saveTracks(); { const l = lists(); if (l.some((x) => x.keys.includes(key))) { l.forEach((x) => { x.keys = x.keys.filter((k) => k !== key); }); set('lists', l); } } await media.remove(key); await scores.remove(key); const s = get('sett', {}); delete s[key]; set('sett', s); emit('tracks', key); },
      async audio(key) { const m = await media.get(key).catch(() => null); return m ? m.blob : null; },
      async score(key) { const m = await scores.get(key).catch(() => null); if (!m) return null; const r = Score.parse(await m.blob.text()); return r.ok ? r.score : null; },
      putScore,
      presets: () => Presets.LIST.map((p) => Object.assign({ ready: true }, p)).concat(own()),
      preset: (id) => own().find((p) => p.id === id) || Presets.get(id) || null,
      savePreset(p) { const n = Fx.normPreset(p); if (Presets.get(n.id)) { n.id = 'my-' + now().toString(36); } n.updated = now(); const l = own(), i = l.findIndex((x) => x.id === n.id); if (i >= 0) l[i] = n; else l.push(n); set('presets', l); emit('presets', n.id); return n; },
      copyPreset(id, name) { const p = api.preset(id); if (!p) return null; return api.savePreset(Object.assign({}, JSON.parse(JSON.stringify(p)), { id: 'my-' + now().toString(36) + Math.floor(Math.random() * 1296).toString(36), name: name || p.name + ' — копия' })); },
      // у треков, где он выбран, запись остаётся: пока режима нет, они играют общим, вернули — снова им
      removePreset(id) { const l = own(), i = l.findIndex((p) => p.id === id); if (i < 0) return null; const p = l[i]; l.splice(i, 1); set('presets', l); emit('presets', id); return { p, i }; },
      putBack(q) { if (!q || !q.p) return; const l = own(); if (l.some((x) => x.id === q.p.id)) return; l.splice(Math.min(q.i, l.length), 0, q.p); set('presets', l); emit('presets', q.p.id); },
      renamePreset(id, name) { const l = own(), p = l.find((x) => x.id === id), n = String(name || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60); if (!p) return 'Готовый режим переименовать нельзя.'; if (!n) return 'Напишите новое название.'; p.name = n; p.updated = now(); set('presets', l); emit('presets', id); return ''; },
      sett(key) { return normSett((get('sett', {}) || {})[key]) || null; },
      setSett(key, x) { const s = get('sett', {}) || {}; const n = normSett(x); if (n) { n.updated = now(); s[key] = n; } else delete s[key]; set('sett', s); emit('sett', key); },
      get common() { return get('common', 'auto'); }, set common(id) { set('common', id); set('commonAt', now()); emit('sett', ''); },
      // набор для трека: общий (или свой) + исключения. 'auto' — решает режиссёр (director.js), сюда приходит готовый base
      presetFor(key, base) {
        const s = api.sett(key) || {}, p = JSON.parse(JSON.stringify(base || api.preset(s.preset) /* удалён — общий */ || api.preset(api.common === 'auto' ? Presets.DEFAULT : api.common) || Presets.get(Presets.DEFAULT)));
        if (s.rules) p.rules = s.rules; if (s.simple) p.simple = s.simple; if (s.palette) { p.palette = s.palette; p.colors = s.colors || null; }
        return Fx.normPreset(p);
      },
      // ---------- пакет ----------
      async packPart(q) {
        q = q || {}; const keys = q.keys || api.keysOf(q.list), mine = q.list ? lists().filter((x) => x.id === q.list) : q.keys ? [] : lists(), out = { tracks: [], scores: {}, presets: own(), sett: {}, common: api.common, tune: get('commonTune', null), commonAt: get('commonAt', 0), lists: mine, colors: colors ? colors.own() : [], media: [], missing: [] }, s = get('sett', {}) || {};
        for (const k of keys) {
          const t = track(k); if (!t) continue;
          out.tracks.push({ key: k, name: t.name, len: t.len });
          const sc = await api.score(k); if (sc) out.scores[k] = sc;
          if (s[k]) out.sett[k] = normSett(s[k]);
          if (q.audio) { const m = await media.get(k).catch(() => null); if (m) out.media.push({ key: k, name: t.name, type: m.type, data: new Uint8Array(await m.blob.arrayBuffer()) }); else out.missing.push(t.name); }
        }
        return out;
      },
      // новое добавляется, своё не удаляется; партитура заменяется более полной (нейросеть) или с правками
      async take(m) {
        const r = { tracks: 0, scores: 0, presets: 0, lists: 0, colors: colors ? colors.take(m.colors) : 0 }; reload();
        for (const x of m.media || []) await media.put(new Blob([x.data], { type: x.type }), x.name, x.key);
        for (const t of m.tracks || []) if (!track(t.key)) { tracks.push({ key: t.key, name: t.name, len: t.len, at: now() }); r.tracks++; }
        saveTracks();
        for (const k of Object.keys(m.scores || {})) { const s = m.scores[k], old = await api.score(k); if (old && (old.engine === 'ai' && s.engine !== 'ai')) continue; if (old && !s.edits.length && old.edits.length) Score.carry(s, old); if (!old || Score.toText(old) !== Score.toText(s)) { s.key = k; await putScore(s); r.scores++; } }
        const l = own(); (m.presets || []).forEach((p) => { if (Presets.get(p.id)) return; const i = l.findIndex((x) => x.id === p.id); if (i < 0) { l.push(p); r.presets++; } else if ((p.updated || 0) > (l[i].updated || 0)) { l[i] = p; r.presets++; } }); set('presets', l);
        const s = get('sett', {}) || {}; Object.keys(m.sett || {}).forEach((k) => { const n = normSett(m.sett[k]); if (n && (!s[k] || (n.updated || 0) >= (s[k].updated || 0))) s[k] = n; }); set('sett', s);
        { const ls = lists(); (m.lists || []).map(normList).filter(Boolean).forEach((x) => { const i = ls.findIndex((q) => q.id === x.id); if (i < 0) { ls.push(x); r.lists++; } else if (x.updated > ls[i].updated && JSON.stringify([x.name, x.keys]) !== JSON.stringify([ls[i].name, ls[i].keys])) { ls[i] = x; r.lists++; } }); set('lists', ls); }
        // общие настройки (режим, ползунки, палитра) — у кого меняли позже
        if (typeof m.common === 'string' && (st.get('music.common', null) == null || (m.commonAt || 0) > (get('commonAt', 0) || 0))) { set('common', m.common); set('commonAt', m.commonAt || 0); if (isObj(m.tune)) { const q = Fx.normPreset({ simple: Object.assign({}, Fx.DEF_SIMPLE, m.tune.simple), palette: m.tune.palette, colors: m.tune.colors, pid: m.tune.pid }); set('commonTune', Object.assign(isObj(m.tune.simple) ? { simple: Object.keys(m.tune.simple).reduce((o2, k) => (k in q.simple ? Object.assign(o2, { [k]: q.simple[k] }) : o2), {}) } : {}, m.tune.palette ? { palette: q.palette, colors: q.colors, pid: q.pid } : {})); } }
        emit('tracks', ''); emit('presets', ''); return r;
      },
      // набор отдельным файлом
      presetFile: (p) => JSON.stringify(p, null, 1),
      takePreset(t) { let x; try { x = JSON.parse(t); } catch (e) { throw new Error('это не набор реакций'); } if (!isObj(x) || x.format !== Fx.FORMAT) throw new Error('это не набор реакций'); if (x.v > Fx.VERSION) throw new Error('набор из более новой версии программы'); const p = Fx.normPreset(x); if (Presets.get(p.id)) p.id = 'my-' + now().toString(36); return api.savePreset(p); },
    };
    return api;
  }

  // место на лентах: одинаковая картинка на каждой или одна длинная на все подряд
  // strips: [{ip, n, a, b (доля 0…1 — рабочая часть), rev, loop}] ; mode: 'same' | 'chain'
  const MusicLib = { createMusicLib, createQueue, normSett, normList };
  if (typeof module !== 'undefined' && module.exports) module.exports = MusicLib;
  else root.MusicLib = MusicLib;
})(typeof globalThis !== 'undefined' ? globalThis : this);
