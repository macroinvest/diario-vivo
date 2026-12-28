export interface SavedVideoMeta {
  opId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  screenCount: number;
  savedAt: number;
  /** Optional multi-monitor fields (absent on legacy single-file replays). */
  baseOpId?: string;
  slot?: number;
  slotLabel?: string;
  isPrimary?: boolean;
  resolution?: string;
  fps?: number;
}

export interface SavedVideoRecord extends SavedVideoMeta {
  blob: Blob;
}

export interface SaveSlotVideoInput {
  slot: number;
  slotLabel: string;
  isPrimary: boolean;
  fileName: string;
  blob: Blob;
  resolution?: string;
  fps?: number;
}

const DB_NAME = 'diario_vivo_videos';
const STORE_NAME = 'trade_videos';
const DB_VERSION = 1;
const SLOT_KEY_RE = /^(.+)__T([1-4])$/;

const memoryFallback = new Map<string, SavedVideoRecord>();

export function makeSlotVideoKey(opId: string, slot: number): string {
  const s = Math.max(1, Math.min(4, Math.floor(slot)));
  return `${opId}__T${s}`;
}

export function parseSlotVideoKey(key: string): { baseOpId: string; slot: number } | null {
  const m = SLOT_KEY_RE.exec(key);
  if (!m) return null;
  return { baseOpId: m[1], slot: Number(m[2]) };
}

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

function stripBlob(record: SavedVideoRecord): SavedVideoMeta {
  const { blob: _blob, ...meta } = record;
  return meta;
}

export async function saveTradeVideo(
  opId: string,
  blob: Blob,
  meta: { fileName: string; screenCount: number }
): Promise<SavedVideoMeta | null> {
  if (!opId || !blob || blob.size === 0) return null;
  const record: SavedVideoRecord = {
    opId,
    baseOpId: opId,
    slot: 0,
    blob,
    fileName: meta.fileName,
    mimeType: blob.type || 'video/webm',
    sizeBytes: blob.size,
    screenCount: Math.max(1, meta.screenCount),
    savedAt: Date.now(),
  };

  const db = await openDb();
  if (!db) {
    memoryFallback.set(opId, record);
    return stripBlob(record);
  }
  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  if (ok) {
    memoryFallback.delete(opId);
  } else {
    memoryFallback.set(opId, record);
  }
  return stripBlob(record);
}

/**
 * Saves 1..4 independent per-monitor .webm blobs for a single operation.
 */
export async function saveTradeVideos(
  opId: string,
  items: SaveSlotVideoInput[]
): Promise<SavedVideoMeta[]> {
  const valid = items.filter((item) => item.blob && item.blob.size > 0);
  if (!opId || valid.length === 0) return [];
  const savedAt = Date.now();
  const screenCount = valid.length;
  const records: SavedVideoRecord[] = valid.map((item) => ({
    opId: makeSlotVideoKey(opId, item.slot),
    baseOpId: opId,
    slot: item.slot,
    slotLabel: item.slotLabel,
    isPrimary: item.isPrimary,
    resolution: item.resolution,
    fps: item.fps,
    blob: item.blob,
    fileName: item.fileName,
    mimeType: item.blob.type || 'video/webm',
    sizeBytes: item.blob.size,
    screenCount,
    savedAt,
  }));

  memoryFallback.delete(opId);

  const db = await openDb();
  if (!db) {
    for (const rec of records) memoryFallback.set(rec.opId, rec);
    return records.map(stripBlob);
  }

  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(opId);
      for (const rec of records) {
        store.put(rec);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
  if (ok) {
    for (const rec of records) memoryFallback.delete(rec.opId);
  } else {
    for (const rec of records) memoryFallback.set(rec.opId, rec);
  }
  return records.map(stripBlob);
}

async function getRawRecord(key: string): Promise<SavedVideoRecord | null> {
  if (!key) return null;
  const db = await openDb();
  if (!db) return memoryFallback.get(key) ?? null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const record = req.result as SavedVideoRecord | undefined;
        resolve(record?.blob ? record : memoryFallback.get(key) ?? null);
      };
      req.onerror = () => resolve(memoryFallback.get(key) ?? null);
    } catch {
      resolve(memoryFallback.get(key) ?? null);
    }
  });
}

export async function getTradeVideo(opId: string): Promise<SavedVideoRecord | null> {
  return getRawRecord(opId);
}

/**
 * Loads all saved monitor videos for an operation, sorted by slot (primary first when viewing).
 * Automatically falls back to any legacy single-file record under `opId`.
 */
export async function getTradeVideos(opId: string): Promise<SavedVideoRecord[]> {
  if (!opId) return [];
  const slotKeys = [1, 2, 3, 4].map((slot) => makeSlotVideoKey(opId, slot));
  const slotResults = await Promise.all(slotKeys.map((k) => getRawRecord(k)));
  const found = slotResults.filter((r): r is SavedVideoRecord => Boolean(r?.blob));
  if (found.length > 0) {
    return found.sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99));
  }
  const legacy = await getRawRecord(opId);
  return legacy ? [{ ...legacy, baseOpId: legacy.baseOpId ?? opId, slot: legacy.slot ?? 0 }] : [];
}

export async function listSavedVideoIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  const addKey = (key: string) => {
    const parsed = parseSlotVideoKey(key);
    ids.add(parsed ? parsed.baseOpId : key);
  };
  memoryFallback.forEach((_v, k) => addKey(k));
  const db = await openDb();
  if (!db) return ids;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () => {
        const keys = Array.isArray(req.result) ? req.result : [];
        keys.forEach((k) => {
          if (typeof k === 'string') addKey(k);
        });
        resolve(ids);
      };
      req.onerror = () => resolve(ids);
    } catch {
      resolve(ids);
    }
  });
}

export async function deleteTradeVideo(opId: string): Promise<void> {
  if (!opId) return;
  const keys = [opId, 1, 2, 3, 4].map((x) => (typeof x === 'string' ? x : makeSlotVideoKey(opId, x)));
  keys.forEach((k) => memoryFallback.delete(k));

  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      keys.forEach((k) => store.delete(k));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export interface DirectoryWritableHandle {
  name: string;
  getFileHandle: (
    name: string,
    opts?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export async function pickSaveDirectory(): Promise<DirectoryWritableHandle | null> {
  if (!supportsDirectoryPicker()) return null;
  try {
    const picker = (window as unknown as { showDirectoryPicker: (opts?: { mode?: string }) => Promise<DirectoryWritableHandle> }).showDirectoryPicker;
    return await picker({ mode: 'readwrite' });
  } catch {
    return null;
  }
}

export async function writeVideoToDirectory(
  dir: DirectoryWritableHandle | null,
  fileName: string,
  blob: Blob
): Promise<boolean> {
  if (!dir || !blob || blob.size === 0) return false;
  try {
    const safeName = fileName.replace(/[<>:"/\\|?*]+/g, '_');
    const fh = await dir.getFileHandle(safeName, { create: true });
    const writable = await fh.createWritable();
    await writable.write(blob);
    await writable.close();
    return true;
  } catch {
    return false;
  }
}
