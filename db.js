/**
 * Local persistence.
 *
 * IndexedDB, not localStorage: catch photos and a multi-year log will exceed
 * the 5 MB localStorage ceiling, and localStorage is synchronous, which blocks
 * the UI on a phone that is already busy holding a GPS fix.
 *
 * Everything is local-first. Nothing leaves the device. Sync is a later
 * concern and must stay opt-in.
 */

const DB_NAME = 'aotea-log';
const DB_VERSION = 1;

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('sessions')) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('startTime', 'startTime');
      }
      if (!db.objectStoreNames.contains('catches')) {
        const c = db.createObjectStore('catches', { keyPath: 'id' });
        c.createIndex('sessionId', 'sessionId');
        c.createIndex('time', 'time');
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  });
}

export const putSession = (s) => tx('sessions', 'readwrite', (st) => st.put(s));
export const putCatch = (c) => tx('catches', 'readwrite', (st) => st.put(c));

export const getSession = (id) => tx('sessions', 'readonly', (st) => st.get(id));

export async function allSessions() {
  const rows = await tx('sessions', 'readonly', (st) => st.getAll());
  return (rows || []).sort((a, b) => b.startTime - a.startTime);
}

export async function catchesFor(sessionId) {
  const rows = await tx('catches', 'readonly', (st) =>
    st.index('sessionId').getAll(sessionId),
  );
  return (rows || []).sort((a, b) => a.time - b.time);
}

export const allCatches = () => tx('catches', 'readonly', (st) => st.getAll());

export const setMeta = (key, value) =>
  tx('meta', 'readwrite', (st) => st.put({ key, value }));

export async function getMeta(key) {
  const row = await tx('meta', 'readonly', (st) => st.get(key));
  return row?.value;
}

/**
 * Full export. Your data, portable, no lock-in — and the only backup that
 * exists until sync is built, so it is prominent in the UI rather than buried.
 */
export async function exportAll() {
  const [sessions, catches] = await Promise.all([allSessions(), allCatches()]);
  return {
    format: 'aotea-fishing-log',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    sessionCount: sessions.length,
    catchCount: (catches || []).length,
    sessions,
    catches: catches || [],
  };
}

export async function importAll(payload) {
  if (payload?.format !== 'aotea-fishing-log') {
    throw new Error('Not an Aotea fishing log export');
  }
  for (const s of payload.sessions || []) await putSession(s);
  for (const c of payload.catches || []) await putCatch(c);
  return {
    sessions: (payload.sessions || []).length,
    catches: (payload.catches || []).length,
  };
}
