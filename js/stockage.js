/* ============================================================================
   stockage.js — stockage de la beta, isolé de l'app actuelle
   - localStorage : toutes les clés commencent par « lwb_ »
   - IndexedDB : base « LWB » (jamais « IRVEDatabase », celle de l'app actuelle)
   ========================================================================== */
(function (global) {
  'use strict';
  const PREFIX = 'lwb_';

  const ls = {
    get(key, fallback) {
      try { const v = localStorage.getItem(PREFIX + key); return v == null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); return true; } catch (e) { return false; }
    },
    remove(key) { try { localStorage.removeItem(PREFIX + key); } catch (e) {} },
  };

  // Petite enveloppe IndexedDB : un seul magasin clé -> valeur
  const DB_NAME = 'LWB', STORE = 'kv';
  let dbPromise = null;
  function db() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in global)) { reject(new Error('IndexedDB indisponible')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }
  function tx(mode, fn) {
    return db().then((d) => new Promise((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r && r.result);
      t.onerror = () => reject(t.error);
    }));
  }
  const idb = {
    get: (key) => tx('readonly', (s) => s.get(key)).catch(() => undefined),
    set: (key, value) => tx('readwrite', (s) => s.put(value, key)).catch(() => undefined),
    remove: (key) => tx('readwrite', (s) => s.delete(key)).catch(() => undefined),
  };

  global.LWB = global.LWB || {};
  global.LWB.ls = ls;
  global.LWB.idb = idb;
})(window);
