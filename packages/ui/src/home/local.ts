// L'accueil de l'application locale : tout passe par le serveur lancé par `archlens`.
import { publicInstances } from '@archlens/forges/registry.ts';
import { analyse } from '../lib/host.ts';
import type { Folder } from '../protocol.ts';
import { startHome, type HomeAccount } from './home.tsx';
import { relayed } from './relay.ts';

let accounts: HomeAccount[] = [];

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(
    path,
    body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) },
  ).catch(() => {
    throw new Error('L’application ne répond plus. Relancez archlens.');
  });

  if (!response.ok)
    throw new Error(
      ((await response.json().catch(() => ({}))) as { error?: string }).error ??
        'L’application a refusé la demande.',
    );

  return response.json() as Promise<T>;
}

const refresh = async (path: string, body?: object) => {
  accounts = await call(path, body);
};

const accountOf = (forge: string) => accounts.find(({ instance }) => instance.id === forge)!;

await refresh('/api/comptes').catch(() => {
  accounts = publicInstances().map((instance) => ({
    instance,
    connected: false,
    typed: false,
    added: false,
  }));
});

startHome({
  accounts: () => accounts,
  client: (forge) => relayed(accountOf(forge).instance, () => accountOf(forge).connected),
  here: 'cet ordinateur',
  setToken: (forge, token) => refresh('/api/comptes', { forge, token }),
  add: ({ kind, url }) => refresh('/api/forges', { kind, url }),
  remove: (forge) => refresh('/api/forges', { remove: forge }),
  tokenNote:
    'Le jeton reste en mémoire tant qu’archlens tourne, et n’est envoyé qu’à cette adresse. Pour ne pas le ressaisir, connectez-vous avec « gh auth login » ou « glab auth login ».',
  folder: async () => {
    const folder = await call<Folder>('/api/dossier');

    // Le distant du dossier a pu faire connaître une instance de plus.
    await refresh('/api/comptes');

    return folder;
  },
  open: analyse,
});
