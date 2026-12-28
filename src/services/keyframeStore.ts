import type { TradeKeyframe } from '../utils/tradeKeyframes.ts';

const DB_NAME = 'diario_vivo_keyframes';
const STORE_NAME = 'trade_frames';
const DB_VERSION = 1;

const memoryFallback = new Map<string, TradeKeyframe[]>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'opId' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

export async function saveTradeKeyframes(opId: string, frames: TradeKeyframe[]): Promise<void> {
  if (!opId || frames.length === 0) return;
  const tagged = frames.map((f) => ({ ...f, opId }));

  const db = await openDb();
  if (!db) {
    memoryFallback.set(opId, tagged);
    return;
  }
  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ opId, frames: tagged, savedAt: Date.now() });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  if (ok) {
    memoryFallback.delete(opId);
  } else {
    memoryFallback.set(opId, tagged);
  }
}

export async function getTradeKeyframes(opId: string): Promise<TradeKeyframe[]> {
  if (!opId) return [];
  const db = await openDb();
  if (!db) return memoryFallback.get(opId) ?? [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(opId);
      req.onsuccess = () => {
        const record = req.result as { frames?: TradeKeyframe[] } | undefined;
        const frames = Array.isArray(record?.frames) ? record.frames : [];
        resolve(frames.length > 0 ? frames : memoryFallback.get(opId) ?? []);
      };
      req.onerror = () => resolve(memoryFallback.get(opId) ?? []);
    } catch {
      resolve(memoryFallback.get(opId) ?? []);
    }
  });
}

export async function deleteTradeKeyframes(opId: string): Promise<void> {
  if (!opId) return;
  memoryFallback.delete(opId);

  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(opId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
