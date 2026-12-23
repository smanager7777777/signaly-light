/*
 * library.js — библиотека сценариев: в браузере (localStorage) и общим файлом в памяти контроллера,
 * экспорт и импорт файлов. Без DOM: хранилище передаётся снаружи (localStorage или заглушка).
 * Подключение: после scene.js; window.Library / require('./library.js').
 *
 * Общий файл на контроллере — FILE (/sgl-lib.json, формат «библиотека» scene.js): так сценарий,
 * сделанный в редакторе на ПК, виден пульту на телефоне. Слияние — по id сценария, новее (updated)
 * выигрывает; удалённые помнятся (deleted: [{id, at}]), чтобы не воскресали при слиянии.
 * Запись файла WLED делает во флеш-память и на время записи может «дёрнуть» эффекты —
 * писать не во время показа.
 */
(function (root) {
  'use strict';
  const Scene = root.Scene || (typeof require === 'function' ? require('./scene.js') : null);
  const FILE = 'sgl-lib.json';
  const KEEP_DELETED_DAYS = 120;
  const MAX_DELETED = 300;
  const ms = (iso) => { const v = Date.parse(iso || ''); return isFinite(v) ? v : 0; };
  const nowIso = () => new Date().toISOString();

  // слияние двух библиотек {scenarios, deleted} → новая (исходные не меняются)
  function merge(a, b) {
    const del = {};
    [].concat(a.deleted || [], b.deleted || []).forEach((d) => { if (!del[d.id] || ms(d.at) > ms(del[d.id])) del[d.id] = d.at; });
    const by = {};
    [].concat(a.scenarios || [], b.scenarios || []).forEach((s) => {
      const cur = by[s.id];
      if (!cur || ms(s.updated) > ms(cur.updated)) by[s.id] = s;
    });
    const scenarios = Object.keys(by).map((id) => by[id]).filter((s) => !(del[s.id] && ms(del[s.id]) >= ms(s.updated)));
    const cutoff = Date.now() - KEEP_DELETED_DAYS * 864e5;
    const deleted = Object.keys(del).filter((id) => !by[id] || ms(del[id]) >= ms(by[id].updated))
      .map((id) => ({ id, at: del[id] })).filter((d) => ms(d.at) >= cutoff)
      .sort((x, y) => ms(y.at) - ms(x.at)).slice(0, MAX_DELETED);
    return { scenarios, deleted };
  }
  // подпись содержимого: одинаковая — синхронизировать нечего
  function sig(lib) {
    return lib.scenarios.map((s) => s.id + '@' + s.updated).sort().join('|') + '#' + lib.deleted.map((d) => d.id).sort().join('|');
  }

  function createLibrary(o) {
    o = o || {};
    const store = o.storage || null;
    const key = o.key || 'signaly-light.lib';
    let lib = { scenarios: [], deleted: [] };
    const listeners = [];
    const emit = (why) => listeners.slice().forEach((fn) => { try { fn(why); } catch (e) { /* чужая ошибка */ } });

    function load() {
      lib = { scenarios: [], deleted: [] };
      if (!store) return { ok: true };
      let text = null;
      try { text = store.getItem(key); } catch (e) { text = null; }
      if (!text) return { ok: true };
      const r = Scene.parseFile(text);
      if (!r.ok && r.errors.length) {
        try { store.setItem(key + '.bad', text); } catch (e) { /* нет места */ }
        return { ok: false, errors: r.errors };
      }
      lib = { scenarios: r.scenarios, deleted: r.deleted };
      return { ok: true, warnings: r.warnings };
    }
    function save() {
      if (!store) return;
      try { store.setItem(key, Scene.libraryFile(lib.scenarios, { deleted: lib.deleted })); }
      catch (e) { throw new Error(e && e.name !== 'QuotaExceededError' && e.message ? 'библиотека не записана: ' + e.message : 'память переполнена — экспортируйте и удалите лишние сценарии'); }
    }
    function sortName(a, b) { return a.name.localeCompare(b.name, 'ru', { numeric: true }); }

    const api = {
      FILE,
      load() { const r = load(); emit('load'); return r; },
      on(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
      list() { return lib.scenarios.slice().sort(sortName); },
      get(id) { return lib.scenarios.find((s) => s.id === id) || null; },
      get deleted() { return lib.deleted.slice(); },
      // записать сценарий (проверенный); keepTime — не трогать updated (слияние, импорт)
      put(s, keepTime) {
        const r = Scene.validate(s);
        if (!r.ok) throw new Error(r.errors.join('; '));
        const v = r.scenario;
        if (!keepTime) v.updated = nowIso();
        const i = lib.scenarios.findIndex((x) => x.id === v.id);
        if (i >= 0) lib.scenarios[i] = v; else lib.scenarios.push(v);
        lib.deleted = lib.deleted.filter((d) => d.id !== v.id);
        save(); emit('put');
        return v;
      },
      remove(id) {
        const had = lib.scenarios.some((s) => s.id === id);
        lib.scenarios = lib.scenarios.filter((s) => s.id !== id);
        lib.deleted = [{ id, at: nowIso() }].concat(lib.deleted.filter((d) => d.id !== id)).slice(0, MAX_DELETED);
        save(); emit('remove');
        return had;
      },
      // импорт файла: тот же id — заменяется, только если в файле новее; asCopy — всегда новой копией
      importText(text, opt) {
        opt = opt || {};
        const r = Scene.parseFile(text);
        const out = { ok: r.ok, added: [], updated: [], skipped: [], errors: r.errors, warnings: r.warnings };
        if (!r.ok) return out;
        r.scenarios.forEach((s) => {
          const cur = api.get(s.id);
          if (opt.asCopy && cur) { const c = Scene.ops.copy(s); c.name = s.name; lib.scenarios.push(c); out.added.push(c); return; }
          if (!cur) { lib.scenarios.push(s); lib.deleted = lib.deleted.filter((d) => d.id !== s.id); out.added.push(s); return; }
          if (ms(s.updated) > ms(cur.updated)) { lib.scenarios[lib.scenarios.indexOf(cur)] = s; out.updated.push(s); }
          else out.skipped.push(s);
        });
        save(); emit('import');
        return out;
      },
      exportAll() { return Scene.libraryFile(api.list()); },
      exportOne(id) { const s = api.get(id); return s ? Scene.scenarioFile(s) : null; },
      // слить с общим файлом контроллера: client — wled.js; push — записать слитое обратно
      // → {changed, pushed, remoteCount, error?}
      async sync(client, opt) {
        opt = opt || {};
        let text;
        try { text = await client.readFile(FILE); } catch (e) { return { error: 'нет связи с контроллером (' + (e.message || e) + ')' }; }
        let remote = { scenarios: [], deleted: [] }, bad = false;
        if (text) {
          const r = Scene.parseFile(text);
          if (r.ok) remote = { scenarios: r.scenarios, deleted: r.deleted }; else bad = true;
        }
        const before = sig(lib);
        const m = merge(lib, remote);
        const changed = sig(m) !== before;
        lib = m;
        if (changed) { save(); emit('sync'); }
        let pushed = false;
        if (opt.push && (bad || sig(m) !== sig(remote))) {
          try { await client.uploadFile(FILE, Scene.libraryFile(m.scenarios, { deleted: m.deleted })); pushed = true; }
          catch (e) {
            return { changed, pushed: false, remoteCount: remote.scenarios.length,
              error: e.status === 401 ? 'контроллер закрыт PIN-кодом (WLED: Config → Security & Updates)' : 'файл на контроллер не записан (' + (e.message || e) + ')' };
          }
        }
        return { changed, pushed, remoteCount: remote.scenarios.length, bad };
      },
    };
    load();
    return api;
  }

  // хранилище в памяти (проверки и браузеры без localStorage)
  function memoryStorage() {
    const m = {};
    return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
  }

  const Library = { createLibrary, merge, memoryStorage, FILE };
  if (typeof module !== 'undefined' && module.exports) module.exports = Library;
  else root.Library = Library;
})(typeof globalThis !== 'undefined' ? globalThis : this);
