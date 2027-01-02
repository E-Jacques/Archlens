// Le contrat d'une forge. Le reste d'archlens ne connaît que ce fichier et `registry.ts` ; ce qui est propre à GitHub ou à GitLab reste dans leur adaptateur.
import type { Commentable, Placement } from '@archlens/core/remarks.ts';
import type { RawChange } from '@archlens/core/source/tree.ts';
import type { Job } from './run.ts';

export type ForgeKind = 'github' | 'gitlab';

/** Une forge à une adresse donnée : github.com, gitlab.com, ou le GitLab d'une entreprise. */
export interface Instance {
  /** L'adresse sans `https://` : « gitlab.com », « git.acme.fr:8443 », « acme.fr/gitlab ». */
  id: string;
  kind: ForgeKind;
  /** L'adresse complète, sans barre finale. */
  url: string;
  /** Adresse de l'API, si elle n'est pas celle d'usage. */
  api?: string;
}

/** Comment joindre l'API d'une instance. Chaque appli fournit le sien et y ajoute le jeton : l'interface ne le voit jamais. */
export interface Transport {
  /** Vrai si un jeton accompagne les appels. */
  connected(): boolean;
  read(path: string, signal?: AbortSignal): Promise<Response>;
  /** Un `POST`. Absent là où archlens ne fait que lire. */
  write?(path: string, body: unknown): Promise<Response>;
}

export type TroubleKind = 'réseau' | 'jeton' | 'taille' | '';

/** Un souci qui se dit à l'utilisateur ; `kind` indique ce qu'il peut faire. */
export class Trouble extends Error {
  kind: TroubleKind;
  constructor(message: string, kind: TroubleKind = '') {
    super(message);
    this.kind = kind;
  }
}

export interface Repo {
  /** Chemin complet : « propriétaire/dépôt », ou « groupe/sous-groupe/projet ». */
  path: string;
  private: boolean;
  language?: string;
  /** Dernière activité. */
  at?: string;
}

/** Une pull request GitHub ou une merge request GitLab. */
export interface ChangeRequest {
  number: number;
  title: string;
  draft: boolean;
  merged: boolean;
  at: string;
  author?: string;
  from: string;
  to: string;
}

/** Ce qu'il y a à lire, avant tout téléchargement. `id` change dès que le résultat peut changer. */
export interface Target {
  repo: string;
  id: string;
  title: string;
  sha: string;
  labels: string[];
  /** Le commit de départ, tel que la forge le donne ; `changes` en tire l'ancêtre commun. */
  from?: string;
  number?: number;
  total?: number;
  pr?: Job['pr'];
}

/** De quoi lancer `run`, avec les archives en mémoire. */
export type Loaded = Omit<Job, 'head' | 'base'> &
  Record<'head', { archive: Blob; label: string }> & { base?: { archive: Blob; label: string } };

/** Le sort d'un commentaire : publié, ou refusé. `place` : c'est l'endroit qui ne convient pas. */
export type Posted = { url: string } | { status: number; place: boolean };

/** Une demande de fusion prête à recevoir des commentaires, à la version `sha`. */
export interface Review {
  sha: string;
  can: Commentable;
  post(placed: Placement): Promise<Posted>;
}

export interface Page<T> {
  items: T[];
  more: boolean;
}

/** Ce qu'il faut savoir d'une forge sans la joindre : son vocabulaire, ses adresses, ses règles d'accès. */
export interface Provider {
  kind: ForgeKind;
  name: string;
  /** Adresse de l'instance publique. */
  home: string;
  /** Vrai si archlens sait lire une instance installée ailleurs. */
  selfHosted: boolean;
  words: { request: string; short: string; /** Devant le numéro : « # » ou « ! ». */ mark: string };
  /** Les listes proposées ; `id` est rendu tel quel à `requests`. */
  states: readonly { id: string; label: string; none: string }[];
  token: {
    hint: string;
    /** Page où créer un jeton de lecture, droits déjà choisis. */
    page(url: string): string;
    /** Ce qui reste à faire sur cette page. */
    steps: string;
    /** Le droit qu'il faut pour commenter. */
    write: string;
  };
  api(url: string): string;
  headers(token?: string): Record<string, string>;
  /** Seules ces lectures sont permises, dans toutes les applis. `Forges.java` porte la même liste. */
  allowed(path: string): boolean;
  /** Lit ce qui suit l'adresse de l'instance : « moi/library/pull/12 ». */
  parse(path: string): { repo: string; number?: number } | undefined;
  /** Vrai si cette adresse, d'une instance inconnue, est sans doute la sienne. */
  recognizes(url: URL): boolean;
  /** Adresse d'un fichier dans une demande de fusion. */
  fileUrl(request: string, path: string): Promise<string>;
  client(transport: Transport): ForgeClient;
}

const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/;
const NEXT_PAGE = /rel="next"/;
const HEXADECIMAL = 16;

/** Vrai si le chemin est dans la liste et n'en sort pas par « .. », même codé. */
export function within(list: RegExp, path: string): boolean {
  try {
    return list.test(path) && !DOT_SEGMENT.test(decodeURIComponent(path.split('?')[0]));
  } catch {
    return false;
  }
}

/** L'empreinte d'un chemin, dont les forges se servent pour pointer un fichier. */
export async function fingerprint(algorithm: 'SHA-1' | 'SHA-256', text: string): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest(algorithm, new TextEncoder().encode(text));

  return [...new Uint8Array(bytes)].map((byte) => byte.toString(HEXADECIMAL).padStart(2, '0')).join('');
}

const HTTP = { unauthorized: 401, forbidden: 403, notFound: 404 };
/** Réponse de nos relais quand la forge est injoignable. */
const GATEWAY_FAILURE = 599;

export interface LoadOptions {
  signal?: AbortSignal;
  max?: number;
  onBytes?: (total: number) => void;
}

/** La lecture d'une forge. Ce qui est commun est ici : appels, pages, erreurs, téléchargement. Un adaptateur dit où lire, et traduit les réponses. */
export abstract class ForgeClient {
  protected readonly transport: Transport;
  private readonly name: string;

  constructor(transport: Transport, name: string) {
    this.transport = transport;
    this.name = name;
  }

  /** Le nom du compte connecté. */
  abstract user(signal?: AbortSignal): Promise<string>;
  /** Les dépôts du compte, les plus actifs d'abord. */
  abstract repos(page: number, signal?: AbortSignal): Promise<Page<Repo>>;
  abstract requests(
    repo: string,
    state: string,
    page: number,
    signal?: AbortSignal,
  ): Promise<Page<ChangeRequest>>;
  /** Repère les commits d'une demande de fusion, ou la tête de la branche principale. `version` : celle d'archlens. */
  abstract target(
    repo: string,
    number: number | undefined,
    version: string,
    signal?: AbortSignal,
  ): Promise<Target>;
  /** De quoi commenter une demande de fusion. */
  abstract review(repo: string, number: number): Promise<Review>;

  /** L'ancêtre commun et les fichiers touchés par une demande de fusion. */
  protected abstract changes(
    target: Target,
    signal?: AbortSignal,
  ): Promise<{ from: string; files: RawChange[] }>;
  protected abstract archivePath(repo: string, commit: string): string;
  /** Quand la limite de lecture est atteinte : ce qu'il faut attendre. */
  protected abstract limit(response: Response): string | undefined;
  /** Pourquoi un accès est refusé à un jeton valable. */
  protected abstract readonly forbidden: string;

  /** Télécharge les archives et la liste des fichiers. */
  async load(target: Target, { signal, max = Infinity, onBytes }: LoadOptions = {}): Promise<Loaded> {
    const { from, files } = target.number
      ? await this.changes(target, signal)
      : { from: undefined, files: undefined };

    const stop = new AbortController();
    const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let bytes = 0;

    const count = (size: number) => {
      bytes += size;
      onBytes?.(bytes);
      if (bytes > max) throw new Trouble('Ce dépôt est trop gros pour être analysé ici.', 'taille');
    };

    const download = (commit: string) => this.download(this.archivePath(target.repo, commit), count, both);

    try {
      const [archive, otherArchive] = await Promise.all([
        download(target.sha),
        from ? download(from) : undefined,
      ]);

      return {
        repo: target.repo.split('/').at(-1)!,
        head: { archive, label: target.labels[0] },
        base: otherArchive && { archive: otherArchive, label: target.labels[1] },
        files,
        total: target.total,
        pr: target.pr,
      };
    } catch (error) {
      stop.abort();
      throw error;
    }
  }

  private async download(path: string, count: (size: number) => void, signal: AbortSignal): Promise<Blob> {
    const body = (await this.get(path, signal)).body!.getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];

    for (;;) {
      let chunk;

      try {
        chunk = await body.read();
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Trouble('Le téléchargement s’est interrompu.', 'réseau');
      }

      if (chunk.done) return new Blob(parts);
      parts.push(chunk.value as Uint8Array<ArrayBuffer>);
      count(chunk.value.length);
    }
  }

  protected async json<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.decode<T>(await this.get(path, signal));
  }

  /** Une page de résultats, et s'il en reste. */
  protected async list<T>(path: string, page: number, signal?: AbortSignal): Promise<Page<T>> {
    const response = await this.get(
      `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
      signal,
    );

    return {
      items: await this.decode<T[]>(response),
      more: NEXT_PAGE.test(response.headers.get('link') ?? ''),
    };
  }

  /** Toutes les pages, à la suite. */
  protected async all<T>(path: string, signal?: AbortSignal): Promise<T[]> {
    const items: T[] = [];

    for (let page = 1; ; page++) {
      const loaded = await this.list<T>(path, page, signal);

      items.push(...loaded.items);
      if (!loaded.more) return items;
    }
  }

  /** Publie un commentaire. `badPlace` : le code par lequel la forge refuse l'endroit demandé. */
  protected async post<T>(
    path: string,
    body: unknown,
    badPlace: number,
    urlOf: (payload: T) => string,
  ): Promise<Posted> {
    const response = await this.transport.write!(path, body);

    return response.ok
      ? { url: urlOf((await response.json()) as T) }
      : { status: response.status, place: response.status === badPlace };
  }

  private async decode<T>(response: Response): Promise<T> {
    try {
      return (await response.json()) as T;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Une page de connexion, ou un tout autre site.
      throw new Trouble(`Cette adresse ne répond pas comme ${this.name}. Vérifiez-la.`);
    }
  }

  private async get(path: string, signal?: AbortSignal): Promise<Response> {
    let response: Response;

    try {
      response = await this.transport.read(path, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw this.silent();
    }

    if (response.ok) return response;
    throw this.refusal(response);
  }

  private silent(): Trouble {
    return new Trouble(`${this.name} ne répond pas. Vérifiez la connexion.`, 'réseau');
  }

  /** Ce qu'il faut dire à l'utilisateur d'une réponse en erreur. */
  private refusal(response: Response): Trouble {
    const known = this.transport.connected();

    if (response.status === GATEWAY_FAILURE) return this.silent();
    if (response.status === HTTP.unauthorized)
      return known
        ? new Trouble(`${this.name} refuse ce jeton. Il a peut-être expiré.`, 'jeton')
        : new Trouble(`${this.name} demande un compte pour lire ceci.`, 'jeton');
    const limit = this.limit(response);

    if (limit)
      return new Trouble(
        `La limite de lecture de ${this.name} est atteinte. ${limit}${known ? '' : ' Avec un compte, elle est bien plus haute.'}`,
        known ? '' : 'jeton',
      );
    if (response.status === HTTP.forbidden)
      return new Trouble(`${this.name} refuse l’accès. ${this.forbidden}`, 'jeton');
    if (response.status === HTTP.notFound)
      return new Trouble(
        known
          ? 'Introuvable, ou hors de portée de votre jeton.'
          : 'Introuvable. S’il est privé, connectez-vous.',
        known ? '' : 'jeton',
      );

    return new Trouble(`${this.name} a répondu par une erreur (${response.status}).`);
  }
}

const MILLISECONDS = 1000;

/** « Elle se lève à 14:05. », à partir d'une date en secondes. */
export const liftedAt = (seconds: string | null): string =>
  `Elle se lève à ${new Date(Number(seconds) * MILLISECONDS).toLocaleTimeString('fr', { hour: '2-digit', minute: '2-digit' })}.`;

/** Ouvre les archives téléchargées pour `run`. */
export const toJob = (loaded: Loaded): Job => {
  const open = (side: { archive: Blob; label: string }) => ({
    ...side,
    archive: side.archive.stream() as ReadableStream<Uint8Array>,
  });

  return { ...loaded, head: open(loaded.head), base: loaded.base && open(loaded.base) };
};
