/* ============================================================
   progress.js — IndexedDB-backed reading progress store.
   This is the single integration point for cross-device sync.
   When backend (D1/KV) is ready, only this file needs to change:
   the public API (get / set / getAll) stays the same.
   ============================================================ */

const DB_NAME = 'ebook-library';
const DB_VERSION = 1;
const STORE = 'progress';

/**
 * ProgressStore — minimal async wrapper around IndexedDB.
 * Stored shape: { id: <bookId>, cfi, percentage, pageOffset?, updatedAt }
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
    });
    return new ProgressStore(db);
  }

  constructor(db) { this.db = db; }

  _tx(mode) {
    return this.db.transaction(STORE, mode).objectStore(STORE);
  }

  /** Get progress for a single book. Returns null if none. */
  async get(id) {
    return new Promise((resolve, reject) => {
      const req = this._tx('readonly').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  /** Persist progress for a book. */
  async set(id, { cfi, percentage, pageOffset }) {
    const record = { id, cfi, percentage, pageOffset, updatedAt: Date.now() };
    return new Promise((resolve, reject) => {
      const req = this._tx('readwrite').put(record);
      req.onsuccess = () => resolve(record);
      req.onerror = () => reject(req.error);
    });
  }

  /** Get all progress records as a map keyed by bookId. */
  async getAll() {
    return new Promise((resolve, reject) => {
      const out = {};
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
    });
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
