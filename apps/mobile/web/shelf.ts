import type { Recent } from '@archlens/ui/home/home.tsx';

export interface Meta extends Recent {
  key: string;
  id: string;
}

/** Revues gardées sur le téléphone : la liste d'un côté, les pages de l'autre, bien plus lourdes. */
const database = () =>
  new Promise<IDBDatabase>((ok, no) => {
    const request = indexedDB.open('archlens', 1);

    request.onupgradeneeded = () => {
      request.result.createObjectStore('meta', { keyPath: 'key' });
      request.result.createObjectStore('views');
    };

    request.onsuccess = () => ok(request.result);
    request.onerror = () => no(request.error);
  });

async function inTransaction<T>(
  mode: IDBTransactionMode,
  callable: (meta: IDBObjectStore, views: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const otherDatabase = await database();

  try {
    return await new Promise<T>((ok, no) => {
      const transaction = otherDatabase.transaction(['meta', 'views'], mode);
      const result = callable(transaction.objectStore('meta'), transaction.objectStore('views'));

      transaction.oncomplete = () => ok(result?.result as T);
      transaction.onerror = transaction.onabort = () => no(transaction.error);
    });
  } finally {
    otherDatabase.close();
  }
}

export const shelf = {
  list: async (): Promise<Meta[]> =>
    (await inTransaction<Meta[]>('readonly', (store) => store.getAll())).sort(
      (first, second) => second.at - first.at,
    ),
  meta: (key: string) => inTransaction<Meta | undefined>('readonly', (store) => store.get(key)),
  view: (key: string) => inTransaction<string | undefined>('readonly', (_, store) => store.get(key)),
  /** Les douze dernières suffisent ; au-delà on refait l'analyse. */
  async put(meta: Meta, view: string): Promise<void> {
    const old = (await this.list()).filter((otherMeta) => otherMeta.key !== meta.key).slice(11);

    await inTransaction('readwrite', (store, otherStore) => {
      store.put(meta);
      otherStore.put(view, meta.key);

      old.forEach((meta) => {
        store.delete(meta.key);
        otherStore.delete(meta.key);
      });
    });
  },
  clear: () =>
    inTransaction('readwrite', (store, otherStore) => {
      store.clear();
      otherStore.clear();
    }),
};
