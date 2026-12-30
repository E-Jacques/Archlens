import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  ALWAYS_SKIP,
  MAX_FILE,
  UserError,
  type RawChange,
  type SourceTree,
} from '@archlens/core/source/tree.ts';

/** Le plus grand tampon que Node accepte. */
const MAX_BUFFER = 2 ** 31 - 1;
const LINE_FEED = 10;

const BLANKS = /\s+/;
const RENAMED_OR_COPIED = /^[RC]/;

const SKIPPED_FOLDERS = new Set([
  'node_modules',
  '.git',
  'target',
  'dist',
  'build',
  'out',
  '.idea',
  '.gradle',
  '.next',
  'coverage',
]);

export function git(workingFolder: string, argumentList: string[], input?: string): Buffer {
  const result = spawnSync('git', argumentList, { cwd: workingFolder, input, maxBuffer: MAX_BUFFER });

  if (result.error) throw new UserError(`git est introuvable ou a échoué : ${result.error.message}`);
  if (result.status !== 0)
    throw new UserError(`git ${argumentList[0]} a échoué : ${result.stderr.toString().trim()}`);

  return result.stdout;
}

export function isGitRepo(root: string): boolean {
  const result = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root });

  return result.status === 0 && result.stdout.toString().trim() === 'true';
}

const splitOnNull = (bytes: Buffer) => bytes.toString('utf8').split('\0').filter(Boolean);

export class DiskTree implements SourceTree {
  label = 'copie de travail';
  root: string;
  constructor(root: string) {
    if (!existsSync(root) || !statSync(root).isDirectory())
      throw new UserError(`Dossier introuvable : ${root}`);
    this.root = realpathSync(root);
  }

  list(): string[] {
    if (isGitRepo(this.root)) {
      const files = splitOnNull(git(this.root, ['ls-files', '-z', '-co', '--exclude-standard'])).filter(
        (file) => !ALWAYS_SKIP.test(file),
      );

      // Un dossier entièrement ignoré par git donnerait une liste vide : on retombe alors sur le parcours disque.
      if (files.length) return [...new Set(files)].sort();
    }

    const out: string[] = [];

    const walk = (relative: string) => {
      for (const entry of readdirSync(path.join(this.root, relative), { withFileTypes: true })) {
        const path = relative ? `${relative}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          if (!SKIPPED_FOLDERS.has(entry.name)) walk(path);
        } else if (entry.isFile()) out.push(path);
      }
    };

    walk('');

    return out.sort();
  }

  readAll(paths: string[]): Map<string, string> {
    const statuses = new Map<string, string>();

    for (const otherPath of paths) {
      const absolute = path.join(this.root, otherPath);
      const status = statSync(absolute, { throwIfNoEntry: false });

      // ls-files liste aussi les fichiers supprimés mais pas encore indexés.
      if (status?.isFile() && status.size <= MAX_FILE)
        statuses.set(otherPath, readFileSync(absolute, 'utf8'));
    }

    return statuses;
  }
}

export class GitTree implements SourceTree {
  label: string;
  root: string;
  readonly sha: string;
  #blobs = new Map<string, string>();

  constructor(root: string, reference: string, label = reference) {
    this.root = realpathSync(root);
    if (!isGitRepo(this.root))
      throw new UserError(
        `${root} n'est pas dans un dépôt git : impossible de lire la ref « ${reference} ».`,
      );
    this.label = label;
    this.sha = resolveReference(this.root, reference);

    // ls-tree depuis un sous-dossier donne des chemins relatifs à ce sous-dossier.
    for (const line of splitOnNull(git(this.root, ['ls-tree', '-r', '-z', '-l', this.sha]))) {
      const tab = line.indexOf('\t');
      const [mode, type, sha, size] = line.slice(0, tab).split(BLANKS);
      const file = line.slice(tab + 1);

      if (type !== 'blob' || mode === '120000' || Number(size) > MAX_FILE || ALWAYS_SKIP.test(file)) continue;
      this.#blobs.set(file, sha);
    }
  }

  list(): string[] {
    return [...this.#blobs.keys()].sort();
  }

  readAll(paths: string[]): Map<string, string> {
    const statuses = new Map<string, string>();
    const wanted = paths.filter((path) => this.#blobs.has(path));

    if (!wanted.length) return statuses;

    const out = git(
      this.root,
      ['cat-file', '--batch'],
      wanted.map((path) => this.#blobs.get(path)).join('\n') + '\n',
    );

    let position = 0;

    for (const path of wanted) {
      const lineEnd = out.indexOf(LINE_FEED, position);
      const size = Number(out.toString('utf8', position, lineEnd).split(' ')[2]);

      statuses.set(path, out.toString('utf8', lineEnd + 1, lineEnd + 1 + size));
      position = lineEnd + 1 + size + 1;
    }

    return statuses;
  }
}

export function resolveReference(root: string, reference: string): string {
  const result = spawnSync(
    'git',
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `${reference}^{commit}`],
    {
      cwd: root,
    },
  );

  if (result.status === 0) return result.stdout.toString().trim();

  // Une branche jamais extraite localement n'existe que sous origin/.
  const otherResult = spawnSync(
    'git',
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `origin/${reference}^{commit}`],
    { cwd: root },
  );

  if (otherResult.status === 0) return otherResult.stdout.toString().trim();
  throw new UserError(
    `Ref git inconnue : « ${reference} ». Vérifiez avec « git branch -a » (ou lancez « git fetch »).`,
  );
}

export function mergeBase(root: string, first: string, second: string): string {
  const result = spawnSync('git', ['merge-base', first, second], { cwd: root });

  if (result.status !== 0)
    throw new UserError(
      `Aucun ancêtre commun entre les deux refs (clone superficiel ?). Utilisez --direct pour les comparer telles quelles.`,
    );

  return result.stdout.toString().trim();
}

/** Fichiers changés entre deux commits, ou entre un commit et la copie de travail. */
export function gitChanges(root: string, baseSha: string, headSha?: string): RawChange[] {
  const range = headSha ? [baseSha, headSha] : [baseSha];

  const parts = (argumentList: string[]) =>
    git(root, ['diff', '-M', '--relative', '-z', ...argumentList, ...range, '--'])
      .toString()
      .split('\0');

  const out = new Map<string, RawChange>();
  const otherParts = parts(['--name-status']);

  for (let index = 0; index < otherParts.length - 1;) {
    const status = otherParts[index++];

    if (RENAMED_OR_COPIED.test(status)) {
      const from = otherParts[index++];
      const path = otherParts[index++];

      out.set(path, { path, from, status: status[0] === 'R' ? 'déplacé' : 'ajouté', added: 0, removed: 0 });
    } else {
      const path = otherParts[index++];

      out.set(path, {
        path,
        status: status === 'A' ? 'ajouté' : status === 'D' ? 'supprimé' : 'modifié',
        added: 0,
        removed: 0,
      });
    }
  }

  countLines(parts, out);

  if (!headSha)
    for (const path of git(root, ['ls-files', '-z', '-o', '--exclude-standard'])
      .toString()
      .split('\0')
      .filter(Boolean))
      out.set(path, { path, status: 'ajouté', added: 0, removed: 0 });

  return [...out.values()];
}

function countLines(parts: (argumentList: string[]) => string[], out: Map<string, RawChange>): void {
  const lineCounts = parts(['--numstat']);

  for (let index = 0; index < lineCounts.length - 1; index++) {
    const [first, text, otherPath] = lineCounts[index].split('\t');
    let path = otherPath;

    if (!path) {
      path = lineCounts[index + 2];
      index += 2;
    }

    const change = out.get(path);

    if (change) [change.added, change.removed] = [Number(first) || 0, Number(text) || 0];
  }
}
