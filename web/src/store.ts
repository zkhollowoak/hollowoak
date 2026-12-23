import type { Store } from '../../sdk/scan.ts';

const open = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('hollowoak', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('scan');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const ask = async <T,>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) => {
  const db = await open();
  try {
    return await new Promise<T>((ok, no) => {
      const r = f(db.transaction('scan', mode).objectStore('scan'));
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  } finally {
    db.close();
  }
};

/** Holds only ciphertext. The key comes from the viewing key. */
export const browserStore: Store = {
  get: (k) => ask('readonly', (s) => s.get(k)),
  set: async (k, v) => void (await ask('readwrite', (s) => s.put(v, k))),
};
export const clearStore = () => ask('readwrite', (s) => s.clear()).catch(() => {});
