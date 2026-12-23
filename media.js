/*
 * media.js — хранилище звука сценариев в приложении: IndexedDB, ключ — отпечаток содержимого (pack.js, hash).
 * Без DOM. Подключение: после pack.js; window.Media / require('./media.js').
 * createStore({db: 'svet-music'}) — своё хранилище (треки «Музыки»: их clean() пульта не трогает).
 * createStore({memory: true}) — в памяти (проверки и браузер без IndexedDB).
 */
(function (root) {
  'use strict';
  const Pack = root.Pack || (typeof require === 'function' ? require('./pack.js') : null);
  const ST = 'files';

  function memory() {
    const m = new Map();
    return { get: async (k) => m.get(k) || null, put: async (r) => { m.set(r.key, r); }, del: async (k) => { m.delete(k); }, all: async () => [...m.values()] };
  }
  function idb(DB) {
    let dbp = null;
    const p = (rq) => new Promise((res, rej) => { rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
    function db() {
      if (!dbp) { const rq = root.indexedDB.open(DB, 1); rq.onupgradeneeded = () => rq.result.createObjectStore(ST, { keyPath: 'key' }); dbp = p(rq); dbp.catch(() => { dbp = null; }); }
      return dbp;
    }
    const st = async (mode) => (await db()).transaction(ST, mode).objectStore(ST);
    return {
      get: async (k) => (await p((await st('readonly')).get(k))) || null,
      put: async (r) => { await p((await st('readwrite')).put(r)); },
      del: async (k) => { await p((await st('readwrite')).delete(k)); },
      all: async () => p((await st('readonly')).getAll()),
    };
  }
  function createStore(o) {
    o = o || {};
    const back = o.memory || !root.indexedDB ? memory() : idb(o.db || 'svet-media');
    return {
      // blob — Blob/File; key — если уже известен (из пакета); → ключ
      async put(blob, name, key) {
        if (!key) key = await Pack.hash(new Uint8Array(await blob.arrayBuffer()));
        const was = await back.get(key);
        if (!was) {
          try { await back.put({ key, name: name || blob.name || 'звук', type: blob.type || Pack.typeOf(name || blob.name), size: blob.size, blob: new Blob([blob], { type: blob.type || Pack.typeOf(name || blob.name) }), at: Date.now() }); }
          catch (e) { throw new Error('звук не сохранён: нет места (' + (e && e.name || e) + ')'); }
        }
        return key;
      },
      // заменить содержимое под тем же ключом (партитура после правки) — одной записью, без промежутка «нет файла»
      async set(blob, name, key) { await back.put({ key, name: name || '', type: blob.type || '', size: blob.size, blob, at: Date.now() }); return key; },
      async get(key) { return key ? back.get(key) : null; },
      async list() { return (await back.all()).map((r) => ({ key: r.key, name: r.name, size: r.size, at: r.at })); },
      remove: (key) => back.del(key),
      // убрать звук, на который не ссылается ни один сценарий; свежий (младше суток) не трогать — отмена правки могла бы его вернуть
      async clean(used, minAgeMs) {
        const keep = new Set(used), age = minAgeMs == null ? 864e5 : minAgeMs;
        let n = 0;
        for (const r of await back.all()) if (!keep.has(r.key) && Date.now() - r.at >= age) { await back.del(r.key); n++; }
        return n;
      },
    };
  }
  const Media = { createStore };
  if (typeof module !== 'undefined' && module.exports) module.exports = Media;
  else root.Media = Media;
})(typeof globalThis !== 'undefined' ? globalThis : this);
