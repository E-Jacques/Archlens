import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { inspect, type Inspection, type InspectOptions } from '@archlens/core/inspect.ts';
import type { SourceTree } from '@archlens/core/source/tree.ts';
import './grammars.ts';
import { DiskTree, git, gitChanges, GitTree, isGitRepo, mergeBase, resolveReference } from './local.ts';

const SHORT_SHA = 8;
const LOCAL_BRANCH = 'refs/heads/';

const ORIGIN_PREFIX = /^origin\//;
const REFERENCE_PREFIX = /^refs\/(heads|remotes)\//;

const GITHUB_REMOTE =
  /^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)(?:ssh\.)?github\.com(?::\d+)?[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

const out = (root: string, ...argumentList: string[]) => {
  const result = spawnSync('git', argumentList, { cwd: root });

  return result.status === 0 ? result.stdout.toString().trim() : undefined;
};

export interface Situation {
  mode: 'analyze' | 'review';
  root: string;
  base?: string;
  branch?: string;
  why: string;
}

/** Ce que « archlens » sans argument doit montrer : la branche en cours si elle diffère, sinon le dépôt. */
export function situation(folder: string): Situation {
  const root = new DiskTree(folder).root;

  if (!isGitRepo(root) || !out(root, 'rev-parse', '--verify', '-q', 'HEAD'))
    return { mode: 'analyze', root, why: 'dossier sans historique git : vue d’ensemble du code' };
  const branch = out(root, 'symbolic-ref', '--short', '-q', 'HEAD');
  const base = mainBranch(root);
  const dirty = isDirty(root);
  const head = out(root, 'rev-parse', 'HEAD');
  const short = base?.replace(ORIGIN_PREFIX, '');
  const fork = base && branch !== short ? out(root, 'merge-base', base, 'HEAD') : undefined;

  if (fork && (fork !== head || dirty))
    return {
      mode: 'review',
      root,
      base,
      branch,
      why: `branche ${branch ?? head!.slice(0, SHORT_SHA)} comparée à ${base}${dirty ? ', modifications non validées comprises' : ''}`,
    };
  if (dirty)
    return {
      mode: 'review',
      root,
      base: 'HEAD',
      branch,
      why: 'modifications non validées comparées au dernier commit',
    };

  return {
    mode: 'analyze',
    root,
    branch,
    why:
      branch === short
        ? `branche principale (${branch}), rien en cours : vue d’ensemble du dépôt`
        : 'aucune différence avec la branche principale : vue d’ensemble du dépôt',
  };
}

export function mainBranch(root: string): string | undefined {
  const remote = out(root, 'symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD');

  return [remote, 'main', 'master', 'trunk', 'develop', 'origin/main', 'origin/master'].find(
    (second) => second && out(root, 'rev-parse', '--verify', '-q', `${second}^{commit}`),
  );
}

export const isDirty = (root: string): boolean => !!out(root, 'status', '--porcelain', '--', '.');

export interface Branch {
  name: string;
  /** Vrai si la branche n'existe que sur le serveur distant. */
  remote: boolean;
  current: boolean;
  /** Date ISO et titre du dernier commit. */
  at: string;
  subject: string;
}

/** Branches locales, puis celles du distant qui n'ont pas d'équivalent local ; les plus récentes d'abord. */
export function branches(root: string): Branch[] {
  if (!isGitRepo(root)) return [];

  const raw = git(root, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)%00%(HEAD)%00%(committerdate:iso-strict)%00%(contents:subject)%00%(symref)',
    'refs/heads',
    'refs/remotes',
  ]).toString();

  const all = raw
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\0'))
    .filter((columns) => !columns[4]);

  const local = new Set(
    all
      .filter((columns) => columns[0].startsWith('refs/heads/'))
      .map((columns) => columns[0].slice(LOCAL_BRANCH.length)),
  );

  return all.flatMap(([reference, head, at, subject]) => {
    const remote = reference.startsWith('refs/remotes/');
    const name = reference.replace(REFERENCE_PREFIX, '');

    if (remote && local.has(name.slice(name.indexOf('/') + 1))) return [];

    return [{ name, remote, current: head === '*', at, subject }];
  });
}

/** « propriétaire/dépôt » si le distant est chez GitHub. */
export function gitHubRepo(root: string): string | undefined {
  if (!isGitRepo(root)) return undefined;
  const url = out(root, 'remote', 'get-url', 'origin') ?? '';

  return GITHUB_REMOTE.exec(url)?.[1];
}

type Options = Omit<InspectOptions, 'repo'>;

/** Le dossier tel qu'il est, ou l'une de ses refs. */
export function inspectLocal(folder: string, options: Options & { ref?: string } = {}): Promise<Inspection> {
  const tree = options.ref ? new GitTree(folder, options.ref) : new DiskTree(folder);

  return inspect(tree, { ...options, repo: path.basename(tree.root) });
}

/** Une branche comparée à une autre. Sans `head`, c'est la copie de travail ; `label` lui donne alors un nom. */
export function compareLocal(
  root: string,
  options: Options & { base: string; head?: string; label?: string; direct?: boolean },
): Promise<Inspection> {
  const tree: SourceTree = options.head ? new GitTree(root, options.head) : new DiskTree(root);

  if (!options.head && options.label) tree.label = options.label;
  const headSha = tree instanceof GitTree ? tree.sha : undefined;
  const tip = resolveReference(root, options.base);
  const from = options.direct ? tip : mergeBase(root, tip, headSha ?? 'HEAD');
  const base = new GitTree(root, from, options.base === 'HEAD' ? 'dernier commit' : options.base);

  return inspect(
    tree,
    { ...options, repo: path.basename(root) },
    { tree: base, changes: gitChanges(root, from, headSha) },
  );
}
