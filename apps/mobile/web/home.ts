// L'accueil sur le téléphone : GitHub et GitLab par le relais natif, l'analyse dans un worker, les revues gardées sur place.
import { Trouble, type ForgeKind, type Loaded } from '@archlens/forges/forge.ts';
import { instanceAt, type Address } from '@archlens/forges/registry.ts';
import { startHome, type HomeAccount } from '@archlens/ui/home/home.tsx';
import { relayed } from '@archlens/ui/home/relay.ts';
import type { Request } from '@archlens/ui/protocol.ts';
import { native, syncTheme } from './native.ts';
import { keyOf, shelf } from './shelf.ts';

const MAX_ARCHIVE = 250e6;

/** Les comptes, tels que l'appli Android les connaît à cet instant. */
const accounts = (): HomeAccount[] =>
  (JSON.parse(native.forges()) as { kind: ForgeKind; url: string; connected: boolean; added: boolean }[]).map(
    ({ kind, url, connected, added }) => ({
      instance: instanceAt(kind, url),
      connected,
      typed: connected,
      added,
    }),
  );

const accountOf = (forge: string) => accounts().find(({ instance }) => instance.id === forge);

const clientOf = (forge: string) => {
  const account = accountOf(forge);

  if (!account) throw new Trouble(`« ${forge} » n’est pas connu sur ce téléphone.`);

  return relayed(account.instance, () => !!accountOf(forge)?.connected);
};

const addressOf = (request: Request): Address => {
  if (request.kind !== 'distant') throw new Trouble('Ce téléphone ne lit que GitHub et GitLab.');

  return request;
};

const forget = async (forge: string) => {
  native.clearToken(forge);
  localStorage.removeItem('archlens:seen');
  await shelf.clear(forge);
};

const pageOf = (key: string) => `revue.html?${encodeURIComponent(key)}`;

const compute = (job: Loaded, signal: AbortSignal, on: (detail: string) => void) =>
  new Promise<string>((ok, no) => {
    const worker = new Worker('engine.js');

    const stop = () => {
      worker.terminate();
      no(new Error('annulé'));
    };

    signal.addEventListener('abort', stop);

    const end = () => {
      signal.removeEventListener('abort', stop);
      worker.terminate();
    };

    worker.onerror = (error) => {
      end();
      no(new Trouble(`L’analyse a échoué : ${error.message || 'moteur introuvable'}`));
    };

    worker.onmessage = ({ data }: MessageEvent<{ view?: string; error?: string; step?: string }>) => {
      if (data.view) {
        end();
        ok(data.view);
      } else if (data.error) {
        end();
        no(new Trouble(data.error));
      } else on(data.step!);
    };

    worker.postMessage(job);
  });

syncTheme();
native.busy(false);

startHome({
  accounts,
  client: clientOf,
  here: 'ce téléphone',
  setToken: async (forge, token) => (token ? native.setToken(forge, token) : forget(forge)),
  add: async (instance) => {
    if (!instance.url.startsWith('https:')) throw new Trouble('Ce téléphone ne se connecte qu’en https.');
    if (!native.addForge(instance.kind, instance.url)) throw new Trouble('L’ajout a été refusé.');
  },
  remove: async (forge) => {
    await forget(forge);
    native.removeForge(forge);
  },
  tokenNote: 'Le jeton est chiffré sur ce téléphone et n’est envoyé qu’à cette adresse.',
  recents: () => shelf.list(),
  kept: async (request) => {
    const key = keyOf(addressOf(request));
    const meta = await shelf.meta(key);

    return meta && { at: meta.at, url: pageOf(key) };
  },
  onTheme: syncTheme,
  async open(request, on, signal) {
    const { forge, repo, number } = addressOf(request);
    const key = keyOf({ forge, repo, number });
    const client = clientOf(forge);

    native.busy(true);

    try {
      on({ step: 0 });
      const target = await client.target(repo, number, native.version(), signal);

      if ((await shelf.meta(key).catch(() => undefined))?.id === target.id) return pageOf(key);
      on({ step: 1, title: target.title });

      const job = await client.load(target, {
        signal,
        max: MAX_ARCHIVE,
        onBytes: (bytes) => on({ step: 1, bytes }),
      });

      on({ step: 2 });
      const view = await compute(job, signal, (detail) => on({ step: 2, detail }));

      await shelf.put({ key, forge, repo, number, id: target.id, title: target.title, at: Date.now() }, view);

      return pageOf(key);
    } finally {
      native.busy(false);
    }
  },
});
