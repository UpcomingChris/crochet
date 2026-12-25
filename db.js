// Local storage on this device (IndexedDB). OneDrive sync will sit on top of this.
// Every record carries `updated` (ms) so sync can tell which copy is newer.
// Deleting patterns/items/sellers leaves a small "deleted" marker so the delete can sync too.
const DB_NAME = 'crochet-tracker';
const DB_VER = 1;
const STORES = ['patterns', 'items', 'sellers', 'files', 'meta'];
let _db;

// tells other open windows of the app that something was saved
const channel = 'BroadcastChannel' in self ? new BroadcastChannel('crochet-tracker') : null;
export const onOtherWindowSaved = fn => { if (channel) channel.onmessage = fn; };

function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' });
    };
    r.onsuccess = () => {
      _db = r.result;
      _db.onclose = () => { _db = null; }; // the browser closed it: open again next time
      res(_db);
    };
    r.onerror = () => rej(r.error);
  });
}

// All the changes in one call are saved together, or not at all.
async function tx(stores, mode, fn, quiet) {
  try {
    const d = await openDB();
    const out = await new Promise((res, rej) => {
      const t = d.transaction(stores, mode);
      let val;
      t.oncomplete = () => res(val);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new DOMException('Save was stopped', 'AbortError'));
      try {
        const rq = fn(t);
        if (rq) rq.onsuccess = () => { val = rq.result; };
      } catch (e) { rej(e); try { t.abort(); } catch { /* already finished */ } }
    });
    if (mode === 'readwrite') { channel?.postMessage('saved'); if (!quiet) window.dispatchEvent(new Event('db-saved')); }
    return out;
  } catch (e) {
    if (mode === 'readwrite' && !quiet) window.dispatchEvent(new CustomEvent('save-failed', { detail: e }));
    throw e;
  }
}
const stamp = (store, v) => { if (store !== 'files') v.updated = Date.now(); return v; };

export const db = {
  async get(store, id) {
    const v = await tx(store, 'readonly', t => t.objectStore(store).get(id));
    return v && !v.deleted ? v : null;
  },
  async all(store) {
    const vs = await tx(store, 'readonly', t => t.objectStore(store).getAll());
    return vs.filter(v => !v.deleted);
  },
  async put(store, v) {
    await tx(store, 'readwrite', t => { t.objectStore(store).put(stamp(store, v)); });
    return v;
  },
  putMany: (store, list) => tx(store, 'readwrite', t => { for (const v of list) t.objectStore(store).put(stamp(store, v)); }),
  del(store, id) {
    return tx(store, 'readwrite', t => {
      if (store === 'files' || store === 'meta') t.objectStore(store).delete(id);
      else t.objectStore(store).put({ id, deleted: true, updated: Date.now() });
    });
  },
  // used by sync: keeps the times as they are, and doesn't count as a change made here
  quietPut: (store, list) => tx(store, 'readwrite', t => { for (const v of list) t.objectStore(store).put(v); }, true),
  keys: store => tx(store, 'readonly', t => t.objectStore(store).getAllKeys()),
  rawAll: store => tx(store, 'readonly', t => t.objectStore(store).getAll()),
  clearAll: () => tx(STORES, 'readwrite', t => { for (const s of STORES) t.objectStore(s).clear(); }),
  // swap in a backup: nothing is removed unless everything in the backup saves
  restore: ({ patterns, items, sellers, files, settings }) => tx(STORES, 'readwrite', t => {
    for (const [s, list] of Object.entries({ patterns, items, sellers })) {
      t.objectStore(s).clear();
      for (const v of list) t.objectStore(s).put(stamp(s, v));
    }
    for (const f of files) t.objectStore('files').put(f);
    if (settings) t.objectStore('meta').put(stamp('meta', { ...settings, id: 'settings' }));
  }),
};
