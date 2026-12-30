import type { GitHubFile, Job } from './run.ts';

export const GITHUB_API = 'https://api.github.com/';

/** Ce que GitHub attend de chaque appel, avec le jeton s'il y en a un. */
export const gitHubHeaders = (token?: string): Record<string, string> => ({
  accept: 'application/vnd.github+json',
  'user-agent': 'archlens',
  'x-github-api-version': '2022-11-28',
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

const DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$|\?)/i;
const GITHUB_URL = /github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/pull\/(\d+)|[/?#\s]|$)/;
const SHORT_TARGET = /^\s*([\w.-]+)\/([\w.-]+)(?:#(\d+))?\s*$/;
const NEXT_PAGE = /rel="next"/;

/** Une lecture sur api.github.com. Chaque hôte fournit la sienne et y ajoute le jeton : l'interface ne le voit jamais. */
export type Transport = (path: string, signal?: AbortSignal) => Promise<Response>;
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
  full_name: string;
  name: string;
  private: boolean;
  language?: string | null;
  pushed_at?: string | null;
  default_branch: string;
}
export interface Pull {
  number: number;
  title: string;
  html_url: string;
  draft: boolean;
  merged_at: string | null;
  updated_at: string;
  changed_files: number;
  user: { login: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string; sha: string };
}
/** Ce qu'il y a à lire, avant tout téléchargement. `id` change dès que le résultat peut changer. */
export interface Target {
  repo: string;
  id: string;
  title: string;
  sha: string;
  labels: string[];
  from?: string;
  number?: number;
  total?: number;
  pr?: Job['pr'];
}
/** De quoi lancer `run`, avec les archives en mémoire. */
export type Loaded = Omit<Job, 'head' | 'base'> &
  Record<'head', { archive: Blob; label: string }> & { base?: { archive: Blob; label: string } };

/** Seules ces lectures sont permises, dans toutes les applis. `GitHub.java` porte la même liste. */
const ALLOWED =
  /^(user|user\/repos|repos\/[^/?]+\/[^/?]+(\/(pulls|commits|compare|tarball)(\/[^?]*)?)?)(\?.*)?$/;

export const allowed = (path: string): boolean => ALLOWED.test(path) && !DOT_SEGMENT.test(path.split('?')[0]);

const encodePath = (text: string) => text.split('/').map(encodeURIComponent).join('/');

/** Une adresse GitHub, « propriétaire/dépôt » ou « propriétaire/dépôt#12 », où qu'elle soit dans le texte. */
export function parseTarget(text: string): { repo: string; number?: number } | undefined {
  const match = GITHUB_URL.exec(text) ?? SHORT_TARGET.exec(text);

  return match
    ? { repo: `${match[1]}/${match[2]}`, number: match[3] ? Number(match[3]) : undefined }
    : undefined;
}

const HTTP = { unauthorized: 401, forbidden: 403, notFound: 404 };
/** Réponse de nos relais quand GitHub est injoignable. */
const GATEWAY_FAILURE = 599;
const MILLISECONDS = 1000;

/** Ce qu'il faut dire à l'utilisateur d'une réponse en erreur. */
function refusal(response: Response, known: boolean): Trouble {
  if (response.status === GATEWAY_FAILURE)
    return new Trouble('GitHub ne répond pas. Vérifiez la connexion.', 'réseau');
  if (response.status === HTTP.unauthorized)
    return new Trouble('GitHub refuse ce jeton. Il a peut-être expiré.', 'jeton');

  if (response.headers.get('x-ratelimit-remaining') === '0') {
    const at = new Date(Number(response.headers.get('x-ratelimit-reset')) * MILLISECONDS).toLocaleTimeString(
      'fr',
      {
        hour: '2-digit',
        minute: '2-digit',
      },
    );

    return new Trouble(
      `La limite de lecture de GitHub est atteinte. Elle se lève à ${at}.${known ? '' : ' Avec un compte, elle est bien plus haute.'}`,
      known ? '' : 'jeton',
    );
  }

  if (response.status === HTTP.forbidden)
    return new Trouble('GitHub refuse l’accès. L’organisation doit peut-être approuver ce jeton.', 'jeton');
  if (response.status === HTTP.notFound)
    return new Trouble(
      known
        ? 'Introuvable, ou hors de portée de votre jeton.'
        : 'Introuvable. S’il est privé, connectez-vous.',
      known ? '' : 'jeton',
    );

  return new Trouble(`GitHub a répondu par une erreur (${response.status}).`);
}

export function gitHub(transport: Transport, hasToken: () => boolean) {
  return new GitHubClient(transport, hasToken).run();
}

class GitHubClient {
  private readonly transport: Transport;
  private readonly hasToken: () => boolean;

  constructor(transport: Transport, hasToken: () => boolean) {
    this.transport = transport;
    this.hasToken = hasToken;
  }

  run() {
    return {
      json: this.json,
      list: this.list,
      target: this.target,
      load: this.load,
      user: (signal?: AbortSignal) => this.json<{ login: string }>('user', signal),
      repos: (page: number, signal?: AbortSignal) => this.list<Repo>('user/repos?sort=pushed', page, signal),
      pulls: (repo: string, state: 'open' | 'closed', page: number, signal?: AbortSignal) =>
        this.list<Pull>(
          `repos/${encodePath(repo)}/pulls?state=${state}&sort=updated&direction=desc`,
          page,
          signal,
        ),
    };
  }

  /** Télécharge les archives et la liste des fichiers. */
  private readonly load = async (
    target: Target,
    {
      signal,
      max = Infinity,
      onBytes,
    }: { signal?: AbortSignal; max?: number; onBytes?: (total: number) => void } = {},
  ): Promise<Loaded> => {
    const { at, from, files } = await this.comparedFiles(target, signal);

    const { download, stop } = this.downloader(signal, at, onBytes, max);

    try {
      const [archive, otherArchive] = await Promise.all([
        download(target.sha),
        from ? download(from) : undefined,
      ]);

      return {
        repo: target.repo.split('/')[1],
        head: { archive: archive, label: target.labels[0] },
        base: otherArchive && { archive: otherArchive, label: target.labels[1] },
        files,
        total: target.total,
        pr: target.pr,
      };
    } catch (error) {
      stop.abort();
      throw error;
    }
  };

  private downloader(
    signal: AbortSignal | undefined,
    at: string,
    onBytes: ((total: number) => void) | undefined,
    max: number,
  ) {
    let bytes = 0;
    const stop = new AbortController();
    const both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;

    const download = async (commit: string): Promise<Blob> => {
      const body = (await this.get(`${at}/tarball/${commit}`, both)).body!.getReader();
      const parts: Uint8Array<ArrayBuffer>[] = [];

      for (;;) {
        let response;

        try {
          response = await body.read();
        } catch (error) {
          if (both.aborted) throw error;
          throw new Trouble('Le téléchargement s’est interrompu.', 'réseau');
        }

        if (response.done) return new Blob(parts);
        parts.push(response.value as Uint8Array<ArrayBuffer>);
        bytes += response.value.length;
        onBytes?.(bytes);
        if (bytes > max) throw new Trouble('Ce dépôt est trop gros pour être analysé ici.', 'taille');
      }
    };

    return { download, stop };
  }

  private async comparedFiles(target: Target, signal: AbortSignal | undefined) {
    const at = `repos/${encodePath(target.repo)}`;
    let from: string | undefined;
    let files: GitHubFile[] | undefined;

    if (target.number) {
      from = (
        await this.json<{ merge_base_commit: { sha: string } }>(
          `${at}/compare/${target.from}...${target.sha}?per_page=1`,
          signal,
        )
      ).merge_base_commit.sha;

      files = [];

      for (let page = 1; ; page++) {
        const otherPage = await this.list<GitHubFile>(`${at}/pulls/${target.number}/files`, page, signal);

        files.push(
          ...otherPage.items.map(({ filename, status, previous_filename, additions, deletions }) => ({
            filename,
            status,
            previous_filename,
            additions,
            deletions,
          })),
        );

        if (!otherPage.more) break;
      }
    }

    return { at, from, files };
  }

  /** Repère les commits d'une pull request, ou la tête de la branche principale. `version` : celle d'archlens. */
  private readonly target = async (
    repo: string,
    number: number | undefined,
    version: string,
    signal?: AbortSignal,
  ): Promise<Target> => {
    const at = `repos/${encodePath(repo)}`;

    if (number) {
      const pull = await this.json<Pull>(`${at}/pulls/${number}`, signal);
      const labels = [pull.head.ref, pull.base.ref];

      return {
        repo,
        number,
        id: [version, pull.head.sha, pull.base.sha, ...labels].join(),
        title: pull.title,
        sha: pull.head.sha,
        from: pull.base.sha,
        labels,
        total: pull.changed_files,
        pr: { number: pull.number, title: pull.title, url: pull.html_url, sha: pull.head.sha },
      };
    }

    const otherRepo = await this.json<Repo>(at, signal);

    const { sha } = await this.json<{ sha: string }>(
      `${at}/commits/${encodeURIComponent(otherRepo.default_branch)}`,
      signal,
    );

    return {
      repo,
      id: [version, sha, '', otherRepo.default_branch].join(),
      title: `Architecture de ${otherRepo.name}`,
      sha,
      labels: [otherRepo.default_branch],
    };
  };

  /** Une page de résultats, et s'il en reste. */
  private readonly list = async <T>(
    path: string,
    page: number,
    signal?: AbortSignal,
  ): Promise<{ items: T[]; more: boolean }> => {
    const response = await this.get(
      `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
      signal,
    );

    return {
      items: (await response.json()) as T[],
      more: NEXT_PAGE.test(response.headers.get('link') ?? ''),
    };
  };

  private readonly json = async <T>(path: string, signal?: AbortSignal): Promise<T> =>
    (await this.get(path, signal)).json() as Promise<T>;

  private async get(path: string, signal?: AbortSignal): Promise<Response> {
    let response: Response;

    try {
      response = await this.transport(path, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Trouble('GitHub ne répond pas. Vérifiez la connexion.', 'réseau');
    }

    if (response.ok) return response;
    throw refusal(response, this.hasToken());
  }
}

export type GitHub = ReturnType<typeof gitHub>;

/** Ouvre les archives téléchargées pour `run`. */
export const toJob = (loaded: Loaded): Job => {
  const open = (side: { archive: Blob; label: string }) => ({
    ...side,
    archive: side.archive.stream() as ReadableStream<Uint8Array>,
  });

  return { ...loaded, head: open(loaded.head), base: loaded.base && open(loaded.base) };
};
