import type { Remark } from '@archlens/core/remarks.ts';
import type { LocalHost, Message, Request } from '../protocol.ts';

/** Ce que l'appli qui héberge la page peut faire pour elle. Rien de tout cela dans une page exportée. */
export interface PageHost {
  /** Nom de l'écran d'où l'on vient, et retour vers lui. */
  from: string;
  home(): void;
  /** Le thème a changé : l'appli adapte ses propres bords. */
  theme?(): void;
  /** Ouvre un fichier à cette ligne, dans un éditeur. */
  open?(at: { file: string; line: number }): void;
  /** Écrit le fichier de remarques, et rend son chemin. */
  remarks?(text: string): Promise<string>;
  /** Publie des remarques sur la pull request ouverte, si elle en est toujours à la version `sha`. */
  publish?(remarks: Remark[], sha?: string): Promise<{ id: string; urls: string[]; error?: string }[]>;
  save?(name: string, type: string, text: string): void;
  share?(text: string): void;
  /** Refait l'analyse, quand la source a pu bouger. */
  refresh?(): Promise<void>;
}

/** Lance une analyse dans l'application locale, et rend l'adresse de sa page. */
export async function analyse(
  request: Request,
  on: (m: Extract<Message, { step: number }>) => void,
  signal?: AbortSignal,
): Promise<string> {
  const r = await fetch('/api/analyse', { method: 'POST', body: JSON.stringify(request), signal });

  if (!r.ok || !r.body)
    throw new Error(
      ((await r.json().catch(() => ({}))) as { error?: string }).error ??
        'L’application ne répond plus. Relancez archlens.',
    );
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';

  for (;;) {
    const { done, value } = await reader.read();
    const lines = (rest + (value ?? '')).split('\n');

    rest = lines.pop()!;

    for (const l of lines) {
      const m = JSON.parse(l) as Message;

      if ('id' in m) return `/vue/${m.id}`;
      if ('error' in m) throw Object.assign(new Error(m.error), { kind: m.kind });
      on(m);
    }

    if (done) throw new Error('L’analyse s’est interrompue.');
  }
}

function local(): PageHost | undefined {
  const at = document.getElementById('local');

  if (!at) return undefined;
  const { request } = JSON.parse(at.textContent!) as LocalHost;

  const post = async <T>(to: string, body: unknown): Promise<T> => {
    const r = await fetch(to, { method: 'POST', body: JSON.stringify(body) });
    const x = (await r.json().catch(() => ({}))) as T & { error?: string };

    if (!r.ok) throw new Error(x.error ?? 'L’application ne répond plus. Relancez archlens.');

    return x;
  };

  const more: Partial<PageHost> =
    request.kind === 'distant'
      ? { publish: (remarks, sha) => post('/api/publier', { request, remarks, sha }) }
      : { remarks: async (text) => (await post<{ path: string }>('/api/remarques', { text })).path };

  return {
    ...more,
    from: 'Accueil',
    home: () => {
      location.href = '/';
    },
    refresh: async () => {
      await analyse(request, () => {});
      location.reload();
    },
  };
}

export const HOST: PageHost | undefined = (globalThis as { archlensHost?: PageHost }).archlensHost ?? local();
