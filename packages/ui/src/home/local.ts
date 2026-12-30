// L'accueil de l'application locale : tout passe par le serveur lancé par `archlens`.
import { gitHub } from '@archlens/github/client.ts';
import { analyse } from '../lib/host.ts';
import type { Folder } from '../protocol.ts';
import { startHome } from './home.tsx';

let account = { connected: false, typed: false };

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

const refresh = async (body?: object) => {
  account = await call('/api/compte', body);
};

await refresh().catch(() => {});

startHome({
  gitHub: gitHub(
    (path, signal) => fetch(`/gh/${path}`, { signal, cache: 'no-store' }),
    () => account.connected,
  ),
  here: 'cet ordinateur',
  connected: () => account.connected,
  canDisconnect: () => account.typed,
  connect: (token) => refresh({ token }),
  disconnect: () => refresh({}),
  tokenNote:
    'Le jeton reste en mémoire tant qu’archlens tourne, et n’est envoyé qu’à GitHub. Pour ne pas le ressaisir, connectez-vous avec « gh auth login ».',
  folder: () => call<Folder>('/api/dossier'),
  open: analyse,
});
