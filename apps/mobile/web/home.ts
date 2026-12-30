// L'accueil sur le téléphone : GitHub par le relais natif, l'analyse dans un worker, les revues gardées sur place.
import { gitHub, Trouble, type Loaded } from '@archlens/github/client.ts';
import { startHome } from '@archlens/ui/home/home.tsx';
import type { Request } from '@archlens/ui/protocol.ts';
import { native, syncTheme } from './native.ts';
import { shelf } from './shelf.ts';

const MAX_ARCHIVE = 250e6;

const relay = gitHub(
  (path, signal) => fetch(`/gh/${path}`, { signal, cache: 'no-store' }),
  () => native.hasToken(),
);

const keyOf = (request: Request) => {
  if (request.kind !== 'distant') throw new Trouble('Ce téléphone ne lit que GitHub.');

  return request.number ? `${request.repo}#${request.number}` : request.repo;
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
  gitHub: relay,
  here: 'ce téléphone',
  connected: () => native.hasToken(),
  canDisconnect: () => native.hasToken(),
  connect: async (text) => native.setToken(text),
  disconnect: async () => {
    native.clearToken();
    localStorage.removeItem('archlens:seen');
    await shelf.clear();
  },
  tokenNote: 'Le jeton est chiffré sur ce téléphone et n’est envoyé qu’à GitHub.',
  recents: () => shelf.list(),
  kept: async (request) => {
    const key = keyOf(request);
    const meta = await shelf.meta(key);

    return meta && { at: meta.at, url: pageOf(key) };
  },
  onTheme: syncTheme,
  async open(request, on, signal) {
    const key = keyOf(request);
    const { repo, number } = request as Extract<Request, { kind: 'distant' }>;

    native.busy(true);

    try {
      on({ step: 0 });
      const target = await relay.target(repo, number, native.version(), signal);

      if ((await shelf.meta(key).catch(() => undefined))?.id === target.id) return pageOf(key);
      on({ step: 1, title: target.title });

      const job = await relay.load(target, {
        signal,
        max: MAX_ARCHIVE,
        onBytes: (bytes) => on({ step: 1, bytes }),
      });

      on({ step: 2 });
      const view = await compute(job, signal, (detail) => on({ step: 2, detail }));

      await shelf.put({ key, repo, number, id: target.id, title: target.title, at: Date.now() }, view);

      return pageOf(key);
    } finally {
      native.busy(false);
    }
  },
});
