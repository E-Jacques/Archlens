import type { Address } from '@archlens/forges/registry.ts';
import type { Recent } from '@archlens/ui/home/home.tsx';

export interface Meta extends Recent {
  key: string;
  id: string;
}

/** Les revues gardées avant GitLab n'ont pas de forge : elles viennent de GitHub, dont les clés n'ont pas changé. */
const FIRST_FORGE = 'github.com';

/** « moi/library#12 » chez GitHub, « gitlab.com groupe/projet#12 » ailleurs. */
export const keyOf = ({ forge, repo, number }: Address): string =>
  `${forge === FIRST_FORGE ? '' : `${forge} `}${repo}${number ? `#${number}` : ''}`;

export function addressIn(key: string): Address {
  const [forge, rest] = key.includes(' ') ? key.split(' ') : [FIRST_FORGE, key];

  return { forge, repo: rest.split('#')[0] };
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
    (await inTransaction<Meta[]>('readonly', (store) => store.getAll()))
      .map((meta) => ({ ...meta, forge: meta.forge ?? FIRST_FORGE }))
      .sort((first, second) => second.at - first.at),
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
  /** Oublie les revues d'une forge. */
  async clear(forge: string): Promise<void> {
    const old = (await this.list()).filter((meta) => meta.forge === forge);

    await inTransaction('readwrite', (store, otherStore) => {
      old.forEach(({ key }) => {
        store.delete(key);
        otherStore.delete(key);
      });
    });
  },
};
