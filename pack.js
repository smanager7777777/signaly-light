/*
 * pack.js — пакет сценариев .svetpack: один файл для компьютера и телефона (С-53). Без DOM: переносится целиком.
 * Подключение: после scene.js; window.Pack / require('./pack.js').
 *
 * Внутри — обычный zip:
 *   manifest.json     {format:'signaly-svetpack', v:1, name, saved, app, media:[{key, file, name, type, size}]}
 *   library.svet.json библиотека сценариев (scene.js, libraryFile)
 *   setup.json        {devices:[{name, mac, leds}], plugs:[{name, kind, ch, ip, off, em}], quick:[{name, look, plugs}]}
 *   audio/<ключ>.<расширение>   звук сценариев; сценарий ссылается полем audio.key (отпечаток содержимого)
 *   music.json        «Музыка» (musiclib.js), если есть: {format:'signaly-music-pack', v:1, tracks:[{key, name, len, file?, type?}], presets[], sett{}, common, tune, run, commonAt, lists[], colors[]}
 *   game.json         настройки игрового режима (game.js, packOf), если есть: {format:'signaly-game-pack', v:1, cfg}; ключа и адреса центра в нём нет.
 *   score/<ключ>.json партитуры треков (score.js). Старые версии программы эти файлы не замечают — сценарии открываются как раньше.
 * Пишется без сжатия (звук уже сжат), читается и сжатый zip (если пакет пересобрали архиватором).
 */
(function (root) {
  'use strict';
  const Scene = root.Scene || (typeof require === 'function' ? require('./scene.js') : null);
  const Score = root.Score || (typeof require === 'function' ? require('./score.js') : null), Fx = root.Fx || (typeof require === 'function' ? require('./fx.js') : null); // нет (упрощённый редактор) — «Музыка» пакета не читается
  const MUSIC = 'signaly-music-pack', GAME = 'signaly-game-pack';
  const FORMAT = 'signaly-svetpack', VERSION = 1, EXT = '.svetpack', MIME = 'application/zip';
  const LIMITS = { bytes: 1024 * 1024 * 1024, files: 1000, json: 64 * 1024 * 1024 };
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8');

  // ---------- CRC-32 и zip ----------
  let table = null;
  function crc32(b) {
    if (!table) { table = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  // files: [{name, data: Uint8Array}] → Uint8Array
  function zip(files, date) {
    const d = date || new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const day = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const items = files.map((f) => ({ name: enc.encode(f.name), data: f.data, crc: crc32(f.data) }));
    let size = 22;
    items.forEach((x) => { size += 30 + x.name.length + x.data.length + 46 + x.name.length; });
    const out = new Uint8Array(size), v = new DataView(out.buffer);
    let p = 0;
    const u16 = (x) => { v.setUint16(p, x, true); p += 2; }, u32 = (x) => { v.setUint32(p, x, true); p += 4; }, put = (b) => { out.set(b, p); p += b.length; };
    const common = (x) => { u16(20); u16(0x0800); u16(0); u16(time); u16(day); u32(x.crc); u32(x.data.length); u32(x.data.length); u16(x.name.length); u16(0); };
    items.forEach((x) => { x.at = p; u32(0x04034b50); common(x); put(x.name); put(x.data); });
    const cd = p;
    items.forEach((x) => { u32(0x02014b50); u16(20); common(x); u16(0); u16(0); u16(0); u32(0); u32(x.at); put(x.name); });
    const cdLen = p - cd;
    u32(0x06054b50); u16(0); u16(0); u16(items.length); u16(items.length); u32(cdLen); u32(cd); u16(0);
    return out;
  }
  async function inflate(b, want) {
    const DS = root.DecompressionStream;
    if (!DS) throw new Error('пакет сжат, а эта версия не умеет распаковывать — экспортируйте его заново из программы');
    const rd = new Blob([b]).stream().pipeThrough(new DS('deflate-raw')).getReader();
    const out = new Uint8Array(want);
    let n = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      if (n + value.length > want) { rd.cancel().catch(() => {}); throw new Error('пакет повреждён: файл внутри больше заявленного'); }
      out.set(value, n); n += value.length;
    }
    if (n !== want) throw new Error('пакет повреждён: файл внутри короче заявленного');
    return out;
  }
  // → {имя: async () => Uint8Array}
  function unzip(b) {
    const bad = (m) => new Error('пакет повреждён: ' + m);
    if (!(b instanceof Uint8Array)) b = new Uint8Array(b);
    if (b.length > LIMITS.bytes) throw new Error('пакет больше 1 ГБ');
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let e = -1;
    for (let i = b.length - 22; i >= 0 && i >= b.length - 22 - 65535; i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('это не пакет .svetpack (не zip или файл скачан не до конца)');
    const n = v.getUint16(e + 10, true);
    let p = v.getUint32(e + 16, true), total = 0;
    if (n > LIMITS.files) throw new Error('в пакете больше ' + LIMITS.files + ' файлов');
    const out = Object.create(null);
    for (let k = 0; k < n; k++) {
      if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) throw bad('оглавление');
      const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true);
      const cs = v.getUint32(p + 20, true), us = v.getUint32(p + 24, true), nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), at = v.getUint32(p + 42, true);
      const name = dec.decode(b.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + xl + cl;
      if (name.endsWith('/')) continue;
      if (flags & 1) throw new Error('пакет закрыт паролем');
      total += us;
      if (total > LIMITS.bytes) throw new Error('пакет больше 1 ГБ');
      out[name] = async () => {
        if (at + 30 > b.length || v.getUint32(at, true) !== 0x04034b50) throw bad(name);
        const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
        if (from + cs > b.length) throw bad(name);
        const raw = b.subarray(from, from + cs);
        if (method !== 0 && method !== 8) throw new Error('пакет сжат неизвестным способом');
        const data = method === 0 ? raw : await inflate(raw, us);
        if (data.length !== us || crc32(data) !== crc) throw bad('«' + name + '» не сошёлся');
        return data;
      };
    }
    return out;
  }

  // отпечаток содержимого (ключ звука): одинаковый файл — один ключ на всех устройствах
  async function hash(b) {
    const c = root.crypto && root.crypto.subtle;
    if (c) { const h = new Uint8Array(await c.digest('SHA-256', b)); return [...h.slice(0, 10)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
    return 'c' + crc32(b).toString(16).padStart(8, '0') + b.length.toString(16);
  }

  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const EXTS = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/flac': 'flac', 'audio/aac': 'aac', 'audio/webm': 'webm' };
  function extOf(name, type) { const m = /\.([a-z0-9]{1,5})$/i.exec(name || ''); return m ? m[1].toLowerCase() : EXTS[type] || 'bin'; }
  const typeOf = (name) => { const e = extOf(name); return Object.keys(EXTS).find((t) => EXTS[t] === e) || 'application/octet-stream'; };

  const cleanDevice = (d) => ({ name: str(d.name, 32), mac: str(d.mac, 20).toLowerCase(), leds: d.leds | 0 });
  const cleanPlug = (p) => ({ name: str(p.name, 40), kind: str(p.kind, 12) || 'auto', ch: Math.max(0, Math.min(7, p.ch | 0)), ip: str(p.ip, 64), off: p.off !== false, em: !!p.em });
  const cleanQuick = (q) => { const o = { name: str(q.name, 24) || 'Сцена', look: Scene.normLook(q.look) }; if (q.plugs === 'on' || q.plugs === 'off') o.plugs = q.plugs; return o; };

  // o: {name, app, scenarios[], devices[], plugs[], quick[], media:[{key, name, type, data: Uint8Array}]}
  function build(o) {
    const media = (o.media || []).map((m) => ({ key: m.key, file: 'audio/' + m.key + '.' + extOf(m.name, m.type), name: m.name, type: m.type || typeOf(m.name), size: m.data.length }));
    const man = { format: FORMAT, v: VERSION, name: str(o.name, 80) || 'Пакет света', saved: new Date().toISOString(), app: o.app || '', media };
    const js = (x) => enc.encode(JSON.stringify(x, null, 1));
    // звук «Музыки»: файл, который уже есть у сценария, второй раз не кладётся
    const mu = o.music, extra = [];
    if (mu) {
      const at = {}; media.forEach((m) => { at[m.key] = m; });
      (mu.media || []).forEach((m) => { if (at[m.key]) return; const x = { file: 'audio/' + m.key + '.' + extOf(m.name, m.type), type: m.type || typeOf(m.name) }; at[m.key] = x; extra.push({ name: x.file, data: m.data }); });
      const has = new Set((mu.media || []).map((m) => m.key));
      extra.push({ name: 'music.json', data: js({ format: MUSIC, v: 1, tracks: (mu.tracks || []).map((t) => Object.assign({ key: t.key, name: t.name, len: t.len }, has.has(t.key) ? { file: at[t.key].file, type: at[t.key].type } : {})), presets: mu.presets || [], sett: mu.sett || {}, common: mu.common || '', tune: mu.tune || null, run: mu.run || null, commonAt: mu.commonAt || 0, lists: mu.lists || [], colors: mu.colors || [] }) });
      Object.keys(mu.scores || {}).forEach((k) => { if (/^[a-z0-9]{4,64}$/i.test(k)) extra.push({ name: 'score/' + k + '.json', data: enc.encode(Score.toText(mu.scores[k])) }); });
    }
    if (o.game) { const cfg = Object.assign({}, o.game); delete cfg.door; extra.push({ name: 'game.json', data: js({ format: GAME, v: 1, cfg }) }); }
    return zip([
      { name: 'manifest.json', data: js(man) },
      { name: 'library.svet.json', data: enc.encode(Scene.libraryFile(o.scenarios || [])) },
      { name: 'setup.json', data: js({ devices: (o.devices || []).map(cleanDevice), plugs: (o.plugs || []).map(cleanPlug), quick: (o.quick || []).map(cleanQuick) }) },
    ].concat((o.media || []).map((m, i) => ({ name: media[i].file, data: m.data })), extra));
  }
  const isPack = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4B && b[2] === 3 && b[3] === 4;

  // → {name, saved, app, scenarios, devices, plugs, quick, media:[{key,name,type,data}], warnings}; испорчен — исключение с понятным текстом
  async function parse(bytes) {
    const files = unzip(bytes), warnings = [];
    const text = async (n) => { const b = await files[n](); if (b.length > LIMITS.json) throw new Error('«' + n + '» в пакете слишком большой'); return dec.decode(b); };
    if (!files['manifest.json']) throw new Error('это не пакет света: внутри нет manifest.json');
    let man;
    try { man = JSON.parse(await text('manifest.json')); } catch (e) { throw new Error('пакет повреждён: manifest.json'); }
    if (!isObj(man) || man.format !== FORMAT) throw new Error('это не пакет света');
    if (man.v > VERSION) throw new Error('пакет из более новой версии программы — обновите эту');
    if (!files['library.svet.json']) throw new Error('пакет повреждён: нет сценариев');
    const lib = Scene.parseFile(await text('library.svet.json'));
    if (!lib.ok) throw new Error('сценарии в пакете: ' + lib.errors.join('; '));
    warnings.push(...lib.warnings);
    let setup = {};
    if (files['setup.json']) { try { setup = JSON.parse(await text('setup.json')); } catch (e) { warnings.push('настройки в пакете не прочитаны'); } }
    const list = (k) => (isObj(setup) && Array.isArray(setup[k]) ? setup[k].filter(isObj).slice(0, 100) : []);
    const media = [];
    for (const m of (Array.isArray(man.media) ? man.media : []).filter(isObj)) {
      if (!files[m.file]) { warnings.push('в пакете нет звука «' + (m.name || m.file) + '»'); continue; }
      try { const data = await files[m.file](); media.push({ key: await hash(data) === m.key ? m.key : str(m.key, 40), name: str(m.name, 200) || 'звук', type: str(m.type, 60) || typeOf(m.name), data }); }
      catch (e) { warnings.push('звук «' + (m.name || m.file) + '»: ' + e.message); }
    }
    let music = null;
    if (files['music.json'] && Score && Fx) {
      try {
        const m = JSON.parse(await text('music.json'));
        if (!isObj(m) || m.format !== MUSIC) throw new Error('не тот формат');
        if (m.v > 1) throw new Error('из более новой версии программы');
        music = { tracks: [], scores: {}, presets: (Array.isArray(m.presets) ? m.presets : []).filter(isObj).slice(0, 200).map(Fx.normPreset), sett: isObj(m.sett) ? m.sett : {}, common: str(m.common, 40), tune: isObj(m.tune) ? m.tune : null, run: isObj(m.run) ? m.run : null, commonAt: isFinite(m.commonAt) ? +m.commonAt : 0, lists: (Array.isArray(m.lists) ? m.lists : []).filter(isObj).slice(0, 500), colors: (Array.isArray(m.colors) ? m.colors : []).filter(isObj).slice(0, 300), media: [] };
        for (const t of (Array.isArray(m.tracks) ? m.tracks : []).filter((x) => isObj(x) && /^[a-z0-9]{4,64}$/i.test(String(x.key || ''))).slice(0, 900)) {
          music.tracks.push({ key: t.key, name: str(t.name, 200) || 'звук', len: Math.max(0, t.len | 0) });
          if (t.file && files[t.file]) { try { music.media.push({ key: t.key, name: str(t.name, 200) || 'звук', type: str(t.type, 60) || typeOf(t.name), data: await files[t.file]() }); } catch (e) { warnings.push('трек «' + t.name + '»: ' + e.message); } }
          const f = 'score/' + t.key + '.json';
          if (files[f]) { const r = Score.parse(await text(f)); if (r.ok) music.scores[t.key] = r.score; else warnings.push('партитура «' + t.name + '»: ' + r.error); }
        }
      } catch (e) { warnings.push('«Музыка» в пакете не прочитана: ' + e.message); music = null; }
    }
    let game = null;
    if (files['game.json']) { try { const g = JSON.parse(await text('game.json')); if (!isObj(g) || g.format !== GAME || !isObj(g.cfg)) throw new Error('не тот формат'); if (g.v > 1) throw new Error('из более новой версии программы'); game = g.cfg; delete game.door; } catch (e) { warnings.push('настройки игры в пакете не прочитаны: ' + e.message); } }
    return { music, game, name: str(man.name, 80), saved: str(man.saved, 40), app: str(man.app, 40), scenarios: lib.scenarios, devices: list('devices').map(cleanDevice), plugs: list('plugs').map(cleanPlug), quick: list('quick').map(cleanQuick), media, warnings };
  }
  function fileName(name) { return Scene.fileName(name || 'Свет', EXT); }

  // ---------- что взять в пакет и куда положить (общее для пульта и редактора) ----------
  // o: {lib, media, plugs?, fleet?, quick: {get, set}?, app}
  function createPacks(o) {
    const { lib, media } = o;
    async function make(list, name, music, game) {
      const keys = [...new Set(list.map((s) => s.audio && s.audio.key).filter(Boolean))];
      const files = [], missing = [];
      for (const key of keys) {
        const m = await media.get(key).catch(() => null);
        if (m) files.push({ key, name: m.name, type: m.type, data: new Uint8Array(await m.blob.arrayBuffer()) });
        else missing.push((list.find((s) => s.audio && s.audio.key === key).audio || {}).name || key);
      }
      const bytes = build({
        music, game: game || null, name, app: o.app || '', scenarios: list, media: files, quick: o.quick ? o.quick.get() : [], plugs: o.plugs ? o.plugs.list : [],
        devices: o.fleet ? o.fleet.devices.map((d) => ({ name: o.fleet.name(d), mac: d.mac || '', leds: (d.client && d.client.count) || 0 })) : [],
      });
      return { bytes, name: fileName(name), scenarios: list.length, sounds: files.length, missing: missing.concat((music && music.missing) || []), tracks: music ? music.tracks.length : 0 };
    }
    return {
      // всё: «Музыка» — партитуры, наборы и настройки (сами треки — пакетом из окна «Музыка»)
      async all(name) { return make(lib.list(), name || 'Свет — всё ' + new Date().toISOString().slice(0, 10), o.music ? await o.music.packPart({}) : null, o.game ? o.game.get() : null); },
      // игра: настройки и сценарии, которые в них названы
      game(cfg, name) { const ids = new Set((cfg.moments || []).map((m) => m.scn).filter(Boolean)); return make(lib.list().filter((s) => ids.has(s.id)), name || 'Свет игры', null, cfg); },
      // keys — отпечатки треков, {list} — плейлист, null — вся музыка
      async music(keys, name) { return make([], name || 'Музыка', await o.music.packPart(Object.assign({ audio: true }, Array.isArray(keys) ? { keys } : keys))); },
      one(id) { const s = lib.get(id); if (!s) throw new Error('нет такого сценария'); return make([s], s.name); },
      // положить пакет (или файл .svet.json) в программу: новее — заменяет, своё не удаляется
      async open(bytes, fname) {
        if (!isPack(bytes)) {
          const r = lib.importText(dec.decode(bytes));
          if (!r.ok) throw new Error((fname ? '«' + fname + '»: ' : '') + r.errors.join('; '));
          return { name: fname || '', added: r.added, updated: r.updated, skipped: r.skipped, sounds: 0, plugs: 0, quick: 0, warnings: r.warnings };
        }
        const p = await parse(bytes);
        for (const m of p.media) await media.put(new Blob([m.data], { type: m.type }), m.name, m.key); // звук — раньше сценариев: сценарий без звука не появится
        const r = lib.importText(Scene.libraryFile(p.scenarios));
        let plugs = 0, quick = 0; const mus = p.music && o.music ? await o.music.take(p.music) : null;
        if (o.plugs) p.plugs.forEach((x) => { if (x.ip && !o.plugs.list.some((q) => q.ip === x.ip)) { o.plugs.add(x.ip, x); plugs++; } });
        if (o.quick && p.quick.length) {
          const cur = o.quick.get(), fresh = p.quick.filter((q) => !cur.some((c) => c.name === q.name));
          if (fresh.length) { o.quick.set(cur.concat(fresh)); quick = fresh.length; }
        }
        const game = p.game && o.game ? await o.game.take(p.game) : '';
        return { name: p.name, game, added: r.added, updated: r.updated, skipped: r.skipped, sounds: p.media.length, plugs, quick, music: mus, warnings: p.warnings.concat(r.warnings) };
      },
    };
  }
  // итог открытия — одной строкой
  function summary(r) {
    const a = [];
    if (r.added.length) a.push('новых сценариев ' + r.added.length);
    if (r.updated.length) a.push('обновлено ' + r.updated.length);
    if (r.skipped.length) a.push('уже были ' + r.skipped.length);
    if (r.sounds) a.push('звуков ' + r.sounds);
    if (r.plugs) a.push('розеток ' + r.plugs);
    if (r.quick) a.push('быстрых сцен ' + r.quick);
    if (r.music) { if (r.music.tracks) a.push('треков ' + r.music.tracks); if (r.music.scores) a.push('партитур ' + r.music.scores); if (r.music.presets) a.push('наборов реакций ' + r.music.presets); if (r.music.lists) a.push('плейлистов ' + r.music.lists); if (r.music.colors) a.push('наборов цветов ' + r.music.colors); }
    if (r.game) a.push(r.game);
    if (r.warnings.length) a.push('исправлено: ' + r.warnings.length);
    return (r.name ? '«' + r.name + '»: ' : '') + (a.join(', ') || (r.music ? 'всё это уже есть' : 'сценариев нет'));
  }

  const Pack = { FORMAT, VERSION, EXT, MIME, crc32, zip, unzip, hash, build, parse, isPack, fileName, typeOf, createPacks, summary };
  if (typeof module !== 'undefined' && module.exports) module.exports = Pack;
  else root.Pack = Pack;
})(typeof globalThis !== 'undefined' ? globalThis : this);
