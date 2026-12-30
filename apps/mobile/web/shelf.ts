import type { Recent } from '@archlens/ui/home/home.tsx';

export interface Meta extends Recent {
  key: string;
  id: string;
}

/** Revues gardées sur le téléphone : la liste d'un côté, les pages de l'autre, bien plus lourdes. */
const db = () =>
  new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open('archlens', 1);

    r.onupgradeneeded = () => {
      r.result.createObjectStore('meta', { keyPath: 'key' });
      r.result.createObjectStore('views');
    };

    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

async function tx<T>(
  mode: IDBTransactionMode,
  fn: (meta: IDBObjectStore, views: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const d = await db();

  try {
    return await new Promise<T>((ok, no) => {
      const t = d.transaction(['meta', 'views'], mode);
      const r = fn(t.objectStore('meta'), t.objectStore('views'));

      t.oncomplete = () => ok(r?.result as T);
      t.onerror = t.onabort = () => no(t.error);
    });
  } finally {
    d.close();
  }
}

export const shelf = {
  list: async (): Promise<Meta[]> =>
    (await tx<Meta[]>('readonly', (m) => m.getAll())).sort((a, b) => b.at - a.at),
  meta: (k: string) => tx<Meta | undefined>('readonly', (m) => m.get(k)),
  view: (k: string) => tx<string | undefined>('readonly', (_, v) => v.get(k)),
  /** Les douze dernières suffisent ; au-delà on refait l'analyse. */
  async put(meta: Meta, view: string): Promise<void> {
    const old = (await this.list()).filter((x) => x.key !== meta.key).slice(11);

    await tx('readwrite', (m, v) => {
      m.put(meta);
      v.put(view, meta.key);

      old.forEach((x) => {
        m.delete(x.key);
        v.delete(x.key);
      });
    });
  },
  clear: () =>
    tx('readwrite', (m, v) => {
      m.clear();
      v.clear();
    }),
};
