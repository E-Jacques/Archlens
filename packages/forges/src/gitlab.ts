// GitLab, sur gitlab.com ou installé ailleurs : la même API, à une autre adresse. Il faut GitLab 15.7 ou plus récent.
import { oldLinesOf, type Commentable, type Placement } from '@archlens/core/remarks.ts';
import type { RawChange } from '@archlens/core/source/tree.ts';
import {
  fingerprint,
  ForgeClient,
  liftedAt,
  Trouble,
  within,
  type ChangeRequest,
  type Page,
  type Posted,
  type Provider,
  type Repo,
  type Review,
  type Target,
} from './forge.ts';

const NAME = 'GitLab';

const ALLOWED =
  /^(user|projects|projects\/[^/?]+(\/(merge_requests(\/\d+(\/diffs)?)?|repository\/(archive\.tar\.gz|commits\/[^/?]+)))?)(\?.*)?$/;

const PATH_CHARACTERS = /^[\w./-]+/;
const PATH_END = /(\.git)?[./]*$/;
const REQUEST = /^merge_requests\/(\d+)/;
/** Ces pages ne sont pas des projets. */
const RESERVED = /^(groups|users|explore|dashboard|help)\//;
const SUBGROUP = /^[\w.-]+(\/[\w.-]+)+$/;

export const gitlab: Provider = {
  kind: 'gitlab',
  name: NAME,
  home: 'https://gitlab.com',
  selfHosted: true,
  words: { request: 'merge request', short: 'MR', mark: '!' },
  states: [
    { id: 'opened', label: 'Ouvertes', none: 'Aucune merge request ouverte.' },
    { id: 'merged', label: 'Fusionnées', none: 'Aucune merge request fusionnée.' },
    { id: 'closed', label: 'Fermées', none: 'Aucune merge request fermée sans fusion.' },
  ],
  token: {
    hint: 'glpat-…',
    page: (url) =>
      `${url}/-/user_settings/personal_access_tokens?name=archlens&description=Lecture%20des%20projets%20et%20des%20merge%20requests&scopes=read_api`,
    steps: 'il reste à choisir sa date de fin',
    write: 'api',
  },
  api: (url) => `${url}/api/v4/`,
  // `Authorization` plutôt que `PRIVATE-TOKEN` : c'est l'en-tête que les transports retirent quand une redirection change d'hôte.
  headers: (token) => ({
    accept: '*/*',
    'user-agent': 'archlens',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }),
  allowed: (path) => within(ALLOWED, path),
  parse(path) {
    const [project, page = ''] = (PATH_CHARACTERS.exec(path)?.[0] ?? '').split('/-/');
    const repo = project.replace(PATH_END, '');
    const number = REQUEST.exec(page)?.[1];

    return SUBGROUP.test(repo) && !RESERVED.test(repo)
      ? { repo, number: number ? Number(number) : undefined }
      : undefined;
  },
  recognizes: (url) => url.hostname.includes('gitlab') || url.pathname.includes('/-/'),
  fileUrl: async (request, path) => `${request}/diffs#${await fingerprint('SHA-1', path)}`,
  client: (transport) => new GitLabClient(transport, NAME),
};

interface RawProject {
  name: string;
  path_with_namespace: string;
  visibility?: string;
  last_activity_at?: string;
  default_branch?: string | null;
}
interface RawMergeRequest {
  iid: number;
  title: string;
  web_url: string;
  draft: boolean;
  merged_at: string | null;
  updated_at: string;
  author: { username: string } | null;
  source_branch: string;
  target_branch: string;
  /** « 12 », ou « 1000+ » au-delà de ce que GitLab garde. */
  changes_count?: string | null;
  /** Vide le temps que GitLab calcule le diff. */
  diff_refs?: { base_sha: string; head_sha: string; start_sha: string } | null;
}
/** Fichier d'une merge request, tel que l'API le décrit. */
export interface GitLabFile {
  old_path: string;
  new_path: string;
  new_file: boolean;
  renamed_file: boolean;
  deleted_file: boolean;
  diff?: string;
}

const LINE = /^[+-]/gm;

/** GitLab ne compte pas les lignes : on les lit dans le diff, absent pour un fichier trop gros. */
export function toChange(file: GitLabFile): RawChange {
  const signs = file.diff?.match(LINE) ?? [];

  return {
    path: file.new_path,
    added: signs.filter((sign) => sign === '+').length,
    removed: signs.filter((sign) => sign === '-').length,
    ...(file.renamed_file ? { from: file.old_path } : {}),
    status: file.new_file
      ? 'ajouté'
      : file.deleted_file
        ? 'supprimé'
        : file.renamed_file
          ? 'déplacé'
          : 'modifié',
  };
}

/** L'endroit demandé n'est pas dans le diff, ou cette version de GitLab ne sait pas commenter un fichier entier. */
const BAD_REQUEST = 400;
const TOO_MANY = 429;

/** Un projet se désigne par son chemin entier, barres comprises. */
const at = (repo: string) => `projects/${encodeURIComponent(repo)}`;

/** Nombre de fichiers annoncé. « 1000+ » compte pour un de plus : on sait qu'il en manque. */
const announced = (count: string | null | undefined) =>
  count ? parseInt(count, 10) + Number(count.endsWith('+')) : undefined;

class GitLabClient extends ForgeClient {
  protected readonly forbidden = 'Le jeton doit avoir le droit « read_api ».';

  async user(signal?: AbortSignal): Promise<string> {
    return (await this.json<{ username: string }>('user', signal)).username;
  }

  async repos(page: number, signal?: AbortSignal): Promise<Page<Repo>> {
    const { items, more } = await this.list<RawProject>(
      'projects?membership=true&order_by=last_activity_at',
      page,
      signal,
    );

    return {
      more,
      items: items.map((project) => ({
        path: project.path_with_namespace,
        private: project.visibility !== 'public',
        at: project.last_activity_at,
      })),
    };
  }

  async requests(
    repo: string,
    state: string,
    page: number,
    signal?: AbortSignal,
  ): Promise<Page<ChangeRequest>> {
    const { items, more } = await this.list<RawMergeRequest>(
      `${at(repo)}/merge_requests?state=${state}&order_by=updated_at&sort=desc`,
      page,
      signal,
    );

    return {
      more,
      items: items.map((request) => ({
        number: request.iid,
        title: request.title,
        draft: request.draft,
        merged: !!request.merged_at,
        at: request.updated_at,
        author: request.author?.username,
        from: request.source_branch,
        to: request.target_branch,
      })),
    };
  }

  /** La merge request, et les commits de son diff. */
  private async mergeRequest(repo: string, number: number, signal?: AbortSignal) {
    const request = await this.json<RawMergeRequest>(`${at(repo)}/merge_requests/${number}`, signal);
    const { diff_refs: commits } = request;

    if (!commits?.base_sha || !commits.head_sha)
      throw new Trouble('GitLab n’a pas de diff pour cette merge request : elle est vide, ou trop récente.');

    return { request, commits };
  }

  async target(
    repo: string,
    number: number | undefined,
    version: string,
    signal?: AbortSignal,
  ): Promise<Target> {
    if (!number) return this.mainBranch(repo, version, signal);
    const { request, commits } = await this.mergeRequest(repo, number, signal);
    const labels = [request.source_branch, request.target_branch];

    return {
      repo,
      number,
      id: [version, commits.head_sha, commits.base_sha, ...labels].join(),
      title: request.title,
      sha: commits.head_sha,
      from: commits.base_sha,
      labels,
      total: announced(request.changes_count),
      pr: {
        number,
        title: request.title,
        url: request.web_url,
        sha: commits.head_sha,
        forge: 'gitlab',
      },
    };
  }

  private async mainBranch(repo: string, version: string, signal?: AbortSignal): Promise<Target> {
    const { name, default_branch: branch } = await this.json<RawProject>(at(repo), signal);

    if (!branch) throw new Trouble('Ce projet est vide, ou son code n’est pas accessible.');

    const { id: sha } = await this.json<{ id: string }>(
      `${at(repo)}/repository/commits/${encodeURIComponent(branch)}`,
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
    const { request, commits } = await this.mergeRequest(repo, number);
    const files = await this.files(repo, number);
    const oldPaths = new Map(files.map((file) => [file.new_path, file.old_path]));
    const lines = new Map(files.map((file) => [file.new_path, oldLinesOf(file.diff)]));
    const can: Commentable = new Map([...lines].map(([path, known]) => [path, new Set(known.keys())]));

    const post = async (placed: Placement): Promise<Posted> => {
      const to = `${at(repo)}/merge_requests/${number}`;
      const link = (note: { id: number }) => `${request.web_url}#note_${note.id}`;

      if (placed.sur === 'général')
        return this.post(`${to}/notes`, { body: placed.corps }, BAD_REQUEST, link);

      const position = {
        ...commits,
        new_path: placed.fichier,
        old_path: oldPaths.get(placed.fichier) ?? placed.fichier,
        // Une ligne inchangée se désigne par ses deux numéros, une ligne ajoutée par le nouveau seul.
        ...(placed.sur === 'ligne'
          ? {
              position_type: 'text',
              new_line: placed.ligne,
              old_line: lines.get(placed.fichier)?.get(placed.ligne),
            }
          : { position_type: 'file' }),
      };

      return this.post<{ notes: { id: number }[] }>(
        `${to}/discussions`,
        { body: placed.corps, position },
        BAD_REQUEST,
        ({ notes }) => link(notes[0]),
      );
    };

    return { sha: commits.head_sha, can, post };
  }

  private files(repo: string, number: number, signal?: AbortSignal): Promise<GitLabFile[]> {
    return this.all<GitLabFile>(`${at(repo)}/merge_requests/${number}/diffs`, signal);
  }

  /** `diff_refs` donne déjà l'ancêtre commun. */
  protected async changes(target: Target, signal?: AbortSignal) {
    return {
      from: target.from!,
      files: (await this.files(target.repo, target.number!, signal)).map(toChange),
    };
  }

  protected archivePath(repo: string, commit: string): string {
    return `${at(repo)}/repository/archive.tar.gz?sha=${commit}`;
  }

  protected limit({ status, headers }: Response): string | undefined {
    if (status !== TOO_MANY) return undefined;
    const reset = headers.get('ratelimit-reset');

    return reset ? liftedAt(reset) : 'Réessayez dans une minute.';
  }
}
