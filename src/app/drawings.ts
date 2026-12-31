// The drawings behind the take-off list, kept in this browser so a take-off
// reopens with one click. A database of their own: adding a store to the
// sessions one would need every other open tab closed first. Nothing is
// uploaded; deleting a take-off from the list deletes its drawing here.

const DB_NAME = 'pdf2takeoff-drawings';
const STORE = 'drawings';
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  return (dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null); // private mode / blocked storage
    }
  }));
}

/** Run one request and wait for it to be on disk; null when storage is full or unavailable. */
async function run<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = ask(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result ?? null);
      tx.onerror = tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Keep a drawing (once: the key is made from its bytes). */
export async function keepDrawing(key: string, bytes: Uint8Array): Promise<void> {
  if (await run('readonly', (s) => s.count(key))) return;
  await run('readwrite', (s) => s.put(bytes, key));
}

export const loadDrawing = (key: string): Promise<Uint8Array | null> => run<Uint8Array>('readonly', (s) => s.get(key));

export const deleteDrawing = (key: string): Promise<unknown> => run('readwrite', (s) => s.delete(key));

export async function drawingKeys(): Promise<Set<string>> {
  return new Set(((await run('readonly', (s) => s.getAllKeys())) ?? []).map(String));
}
