import type { TradeKeyframe } from '../utils/tradeKeyframes.ts';

const DB_NAME = 'diario_vivo_keyframes';
const STORE_NAME = 'trade_frames';
const DB_VERSION = 1;

const memoryFallback = new Map<string, TradeKeyframe[]>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'opId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveTradeKeyframes(opId: string, frames: TradeKeyframe[]): Promise<void> {
  if (!opId || frames.length === 0) return;
  const tagged = frames.map((f) => ({ ...f, opId }));
  memoryFallback.set(opId, tagged);

  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ opId, frames: tagged, savedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getTradeKeyframes(opId: string): Promise<TradeKeyframe[]> {
  if (!opId) return [];
  const mem = memoryFallback.get(opId);
  if (mem && mem.length > 0) return mem;

  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(opId);
      req.onsuccess = () => {
        const record = req.result as { frames?: TradeKeyframe[] } | undefined;
        const frames = Array.isArray(record?.frames) ? record.frames : [];
        if (frames.length > 0) memoryFallback.set(opId, frames);
        resolve(frames);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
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
