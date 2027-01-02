import { linesOf, type Commentable, type Placement } from '@archlens/core/remarks.ts';
import type { RawChange } from '@archlens/core/source/tree.ts';
import {
  fingerprint,
  ForgeClient,
  liftedAt,
  within,
  type ChangeRequest,
  type Page,
  type Posted,
  type Provider,
  type Repo,
  type Review,
  type Target,
} from './forge.ts';

const NAME = 'GitHub';

const ALLOWED =
  /^(user|user\/repos|repos\/[^/?]+\/[^/?]+(\/(pulls|commits|compare|tarball)(\/[^?]*)?)?)(\?.*)?$/;

const PATH = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/pull\/(\d+)|[/?#\s]|$)/;

export const github: Provider = {
  kind: 'github',
  name: NAME,
  home: 'https://github.com',
  selfHosted: false,
  words: { request: 'pull request', short: 'PR', mark: '#' },
  states: [
    { id: 'open', label: 'Ouvertes', none: 'Aucune pull request ouverte.' },
    { id: 'closed', label: 'Fermées', none: 'Aucune pull request fermée.' },
  ],
  token: {
    hint: 'github_pat_…',
    page: (url) =>
      `${url}/settings/personal-access-tokens/new?name=archlens&description=Lecture%20des%20d%C3%A9p%C3%B4ts%20et%20des%20pull%20requests&expires_in=90&contents=read&pull_requests=read`,
    steps: 'il reste à indiquer les dépôts',
    write: 'Pull requests : écriture',
  },
  api: () => 'https://api.github.com/',
  headers: (token) => ({
    accept: 'application/vnd.github+json',
    'user-agent': 'archlens',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }),
  allowed: (path) => within(ALLOWED, path),
  parse(path) {
    const match = PATH.exec(path);

    return match
      ? { repo: `${match[1]}/${match[2]}`, number: match[3] ? Number(match[3]) : undefined }
      : undefined;
  },
  recognizes: () => false,
  fileUrl: async (request, path) => `${request}/files#diff-${await fingerprint('SHA-256', path)}`,
  client: (transport) => new GitHubClient(transport, NAME),
};

interface RawRepo {
  full_name: string;
  name: string;
  private: boolean;
  language?: string | null;
  pushed_at?: string | null;
  default_branch: string;
}
interface RawPull {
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
/** Fichier d'une pull request, tel que l'API le décrit. */
export interface GitHubFile {
  filename: string;
  status: string;
  previous_filename?: string;
  additions: number;
  deletions: number;
  patch?: string;
}

const STATUS: Record<string, RawChange['status'] | undefined> = {
  added: 'ajouté',
  copied: 'ajouté',
  removed: 'supprimé',
  renamed: 'déplacé',
};

export const toChange = (file: GitHubFile): RawChange => ({
  path: file.filename,
  added: file.additions,
  removed: file.deletions,
  ...(file.status === 'renamed' ? { from: file.previous_filename } : {}),
  status: STATUS[file.status] ?? 'modifié',
});

/** L'endroit demandé n'est pas dans le diff. */
const UNPROCESSABLE = 422;

const at = (repo: string) => `repos/${repo.split('/').map(encodeURIComponent).join('/')}`;

class GitHubClient extends ForgeClient {
  protected readonly forbidden = 'L’organisation doit peut-être approuver ce jeton.';

  async user(signal?: AbortSignal): Promise<string> {
    return (await this.json<{ login: string }>('user', signal)).login;
  }

  async repos(page: number, signal?: AbortSignal): Promise<Page<Repo>> {
    const { items, more } = await this.list<RawRepo>('user/repos?sort=pushed', page, signal);

    return {
      more,
      items: items.map((repo) => ({
        path: repo.full_name,
        private: repo.private,
        language: repo.language ?? undefined,
        at: repo.pushed_at ?? undefined,
      })),
    };
  }

  async requests(
    repo: string,
    state: string,
    page: number,
    signal?: AbortSignal,
  ): Promise<Page<ChangeRequest>> {
    const { items, more } = await this.list<RawPull>(
      `${at(repo)}/pulls?state=${state}&sort=updated&direction=desc`,
      page,
      signal,
    );

    return {
      more,
      items: items.map((pull) => ({
        number: pull.number,
        title: pull.title,
        draft: pull.draft,
        merged: !!pull.merged_at,
        at: pull.updated_at,
        author: pull.user?.login,
        from: pull.head.ref,
        to: pull.base.ref,
      })),
    };
  }

  async target(
    repo: string,
    number: number | undefined,
    version: string,
    signal?: AbortSignal,
  ): Promise<Target> {
    if (!number) return this.mainBranch(repo, version, signal);
    const pull = await this.json<RawPull>(`${at(repo)}/pulls/${number}`, signal);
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
      pr: {
        number: pull.number,
        title: pull.title,
        url: pull.html_url,
        sha: pull.head.sha,
        forge: 'github',
      },
    };
  }

  private async mainBranch(repo: string, version: string, signal?: AbortSignal): Promise<Target> {
    const { name, default_branch: branch } = await this.json<RawRepo>(at(repo), signal);

    const { sha } = await this.json<{ sha: string }>(
      `${at(repo)}/commits/${encodeURIComponent(branch)}`,
      signal,
    );

    return {
      repo,
      id: [version, sha, '', branch].join(),
      title: `Architecture de ${name}`,
      sha,
      labels: [branch],
    };
  }

  async review(repo: string, number: number): Promise<Review> {
    const { head } = await this.json<RawPull>(`${at(repo)}/pulls/${number}`);

    const can: Commentable = new Map(
      (await this.files(repo, number)).map((file) => [file.filename, linesOf(file.patch)]),
    );

    return { sha: head.sha, can, post: (placed) => this.comment(repo, number, head.sha, placed) };
  }

  private comment(repo: string, number: number, sha: string, placed: Placement): Promise<Posted> {
    const urlOf = (comment: { html_url: string }) => comment.html_url;

    return placed.sur === 'général'
      ? this.post(`${at(repo)}/issues/${number}/comments`, { body: placed.corps }, UNPROCESSABLE, urlOf)
      : this.post(
          `${at(repo)}/pulls/${number}/comments`,
          {
            body: placed.corps,
            commit_id: sha,
            path: placed.fichier,
            ...(placed.sur === 'ligne' ? { line: placed.ligne, side: 'RIGHT' } : { subject_type: 'file' }),
          },
          UNPROCESSABLE,
          urlOf,
        );
  }

  private files(repo: string, number: number, signal?: AbortSignal): Promise<GitHubFile[]> {
    return this.all<GitHubFile>(`${at(repo)}/pulls/${number}/files`, signal);
  }

  protected async changes(target: Target, signal?: AbortSignal) {
    const compared = await this.json<{ merge_base_commit: { sha: string } }>(
      `${at(target.repo)}/compare/${target.from}...${target.sha}?per_page=1`,
      signal,
    );

    return {
      from: compared.merge_base_commit.sha,
      files: (await this.files(target.repo, target.number!, signal)).map(toChange),
    };
  }

  protected archivePath(repo: string, commit: string): string {
    return `${at(repo)}/tarball/${commit}`;
  }

  protected limit({ headers }: Response): string | undefined {
    return headers.get('x-ratelimit-remaining') === '0'
      ? liftedAt(headers.get('x-ratelimit-reset'))
      : undefined;
  }
}
