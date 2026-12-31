/* ============================================================
   progress.js — IndexedDB-backed reading progress store.
   This is the single integration point for cross-device sync.
   When backend (D1/KV) is ready, only this file needs to change:
   the public API (get / set / getAll) stays the same.
   ============================================================ */

const DB_NAME = 'ebook-library';
const DB_VERSION = 1;
const STORE = 'progress';
const BACKUP_PREFIX = 'ebook-pending:';

function newerRecord(id, stored) {
  try {
    const pending = JSON.parse(localStorage.getItem(BACKUP_PREFIX + id));
    if (pending?.id === id && pending.updatedAt >= (stored?.updatedAt || 0)) return pending;
  } catch { /* Storage may be blocked. */ }
  return stored;
}

/**
 * ProgressStore — minimal async wrapper around IndexedDB.
 * Stored shape: { id: <bookId>, cfi, percentage, pageOffset?, chapter?, updatedAt }
 */
class ProgressStore {
  static async open() {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const _db = e.target.result;
        if (!_db.objectStoreNames.contains(STORE)) {
          _db.createObjectStore(STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve(null);
    }).catch(() => null);
    return new ProgressStore(db);
  }

  constructor(db) { this.db = db; }

  _tx(mode) {
    return this.db.transaction(STORE, mode).objectStore(STORE);
  }

  /** Get progress for a single book. Returns null if none. */
  async get(id) {
    const stored = this.db && await new Promise((resolve, reject) => {
      const req = this._tx('readonly').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
    return newerRecord(id, stored);
  }

  /** Persist progress for a book. */
  async set(id, { cfi, percentage, pageOffset, chapter }, departing = false) {
    const record = { id, cfi, percentage, pageOffset, chapter, updatedAt: Date.now() };
    const key = BACKUP_PREFIX + id;
    // pagehide can terminate the page before an IndexedDB transaction commits.
    if (departing || !this.db) {
      try { localStorage.setItem(key, JSON.stringify(record)); } catch { /* best effort */ }
    }
    if (!this.db) return record;
    try {
      await new Promise((resolve, reject) => {
        const tx = this.db.transaction(STORE, 'readwrite');
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        tx.objectStore(STORE).put(record);
      });
    } catch (error) {
      if (newerRecord(id, record) === record) localStorage.setItem(key, JSON.stringify(record));
      throw error;
    }
    try {
      const pending = JSON.parse(localStorage.getItem(key));
      if (pending && pending.updatedAt <= record.updatedAt) localStorage.removeItem(key);
    } catch { /* best effort */ }
    return record;
  }

  /** Get all progress records as a map keyed by bookId. */
  async getAll() {
    const out = Object.create(null);
    if (this.db) await new Promise((resolve, reject) => {
      const req = this._tx('readonly').openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          out[cursor.value.id] = cursor.value;
          cursor.continue();
        } else {
          resolve(out);
        }
      };
      req.onerror = () => reject(req.error);
    }).catch(() => {});
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(BACKUP_PREFIX)) continue;
        const id = key.slice(BACKUP_PREFIX.length);
        out[id] = newerRecord(id, out[id]);
      }
    } catch { /* IndexedDB records are still usable. */ }
    return out;
  }
}

// ---- Optional backend sync (TODO) ------------------------------------------
// When you wire up Cloudflare D1 / KV for cross-device progress sync:
//   1. POST /api/progress  body: { id, cfi, percentage }
//   2. GET  /api/progress?ids=a,b,c   ->  { a: {cfi,percentage,updatedAt}, ... }
//
// Until then, this module is a pure local cache. The reader.js call sites
// already use the ProgressStore public API, so swapping is straightforward.

async function syncToBackend(id, payload) {
  // TODO: replace with real fetch when API is wired up.
  // Example (commented out):
  //
  // try {
  //   await fetch('/api/progress', {
  //     method: 'POST',
  //     headers: { 'content-type': 'application/json' },
  //     body: JSON.stringify({ id, ...payload }),
  //   });
  // } catch (e) {
  //   console.warn('progress sync failed', e);
  // }
}

async function fetchFromBackend(ids) {
  // TODO: see syncToBackend.
  return {};
}

// Expose globally so both app.js and reader.js can use the same instance.
window.ProgressStore = ProgressStore;
window.progressSync = { syncToBackend, fetchFromBackend };
