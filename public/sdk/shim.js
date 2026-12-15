/*
 * Homebase artifact shim. The portal adds this to every artifact page automatically.
 *
 * Artifacts run in a sandbox with an opaque origin, where the browser's real localStorage,
 * sessionStorage, IndexedDB and cookies are unavailable. This replaces localStorage and
 * sessionStorage with working stand-ins:
 *   - localStorage is saved by the Homebase page around the artifact (per artifact, per device).
 *   - sessionStorage lasts until the tab is closed or reloaded.
 * Data arrives synchronously through window.name, so reads work as soon as the page starts.
 * Opened outside Homebase (for example in its own tab), storage still works but is not saved.
 */
(function () {
  'use strict';
  var PREFIX = 'hb-store:';
  var inPortal = window.parent !== window;

  function realStorageWorks(name) {
    try { var s = window[name]; s.setItem('__hb', '1'); s.removeItem('__hb'); return true; } catch (e) { return false; }
  }

  function makeStorage(initial, onChange) {
    var data = Object.create(null);
    Object.keys(initial || {}).forEach(function (k) { data[k] = String(initial[k]); });
    var api = {
      getItem: function (k) { k = String(k); return k in data ? data[k] : null; },
      setItem: function (k, v) { k = String(k); v = String(v); data[k] = v; onChange('set', k, v, data); },
      removeItem: function (k) { k = String(k); if (k in data) { delete data[k]; onChange('remove', k, null, data); } },
      clear: function () { data = Object.create(null); onChange('clear', null, null, data); },
      key: function (i) { var ks = Object.keys(data); return i >= 0 && i < ks.length ? ks[i] : null; },
    };
    Object.defineProperty(api, 'length', { get: function () { return Object.keys(data).length; } });
    // Support localStorage.foo = 'x' and localStorage.foo as well as the methods.
    return new Proxy(api, {
      get: function (t, p) { if (p in t || typeof p === 'symbol') return t[p]; return t.getItem(p); },
      set: function (t, p, v) { if (p in t) return false; t.setItem(p, v); return true; },
      deleteProperty: function (t, p) { t.removeItem(p); return true; },
      has: function (t, p) { return p in t || t.getItem(p) !== null; },
      ownKeys: function () { return Object.keys(data); },
      getOwnPropertyDescriptor: function (t, p) {
        if (typeof p === 'string' && p in data) return { value: data[p], enumerable: true, configurable: true, writable: true };
        return undefined;
      },
    });
  }

  function define(name, value) {
    try { Object.defineProperty(window, name, { configurable: true, enumerable: true, get: function () { return value; } }); }
    catch (e) { /* leave as is */ }
  }

  if (!realStorageWorks('localStorage')) {
    var initial = {};
    if (typeof window.name === 'string' && window.name.indexOf(PREFIX) === 0) {
      try { initial = JSON.parse(window.name.slice(PREFIX.length)) || {}; } catch (e) { initial = {}; }
    }
    var local = makeStorage(initial, function (op, key, value, data) {
      // Keep window.name current so a page change inside the artifact still sees the data.
      try { window.name = PREFIX + JSON.stringify(data); } catch (e) { /* ignore */ }
      if (inPortal) window.parent.postMessage({ __homebase: 1, type: 'storage', op: op, key: key, value: value }, '*');
    });
    define('localStorage', local);
  }

  if (!realStorageWorks('sessionStorage')) {
    define('sessionStorage', makeStorage({}, function () {}));
  }

  window.homebase = Object.freeze({
    inPortal: inPortal,
    version: 1,
    storage: window.localStorage,
  });
})();
