const DB_NAME = 'pjs-closet-media-v1';
const STORE_NAME = 'blobs';

const objectUrlMemo = new Map<string, string>();
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
  return dbPromise;
}

function base64ToBlob(base64: string, mimeType = 'image/webp'): Blob {
  const clean = base64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export async function getCachedImageUrl(fileId: string): Promise<string | null> {
  if (!fileId) return null;
  const memo = objectUrlMemo.get(fileId);
  if (memo) return memo;
  if (typeof indexedDB === 'undefined') return null;

  try {
    const db = await openDb();
    const blob = await new Promise<Blob | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(fileId);
      req.onsuccess = () => resolve(req.result as Blob | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    objectUrlMemo.set(fileId, url);
    return url;
  } catch {
    return null;
  }
}

export async function putCachedImageBase64(
  fileId: string,
  base64: string,
  mimeType = 'image/webp',
): Promise<string> {
  const blob = base64ToBlob(base64, mimeType);
  const url = URL.createObjectURL(blob);
  const prev = objectUrlMemo.get(fileId);
  if (prev && prev !== url) URL.revokeObjectURL(prev);
  objectUrlMemo.set(fileId, url);

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(blob, fileId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Fall back to in-memory object URL if IndexedDB is blocked
    }
  }
  return url;
}

export async function clearImageCache(): Promise<void> {
  for (const url of objectUrlMemo.values()) {
    URL.revokeObjectURL(url);
  }
  objectUrlMemo.clear();
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}
