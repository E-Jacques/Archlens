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

const SKIP_DIRS = new Set([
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

export function git(cwd: string, args: string[], input?: string): Buffer {
  const r = spawnSync('git', args, { cwd, input, maxBuffer: MAX_BUFFER });

  if (r.error) throw new UserError(`git est introuvable ou a échoué : ${r.error.message}`);
  if (r.status !== 0) throw new UserError(`git ${args[0]} a échoué : ${r.stderr.toString().trim()}`);

  return r.stdout;
}

export function isGitRepo(root: string): boolean {
  const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root });

  return r.status === 0 && r.stdout.toString().trim() === 'true';
}

const splitZ = (b: Buffer) => b.toString('utf8').split('\0').filter(Boolean);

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
      const files = splitZ(git(this.root, ['ls-files', '-z', '-co', '--exclude-standard'])).filter(
        (f) => !ALWAYS_SKIP.test(f),
      );

      // Un dossier entièrement ignoré par git donnerait une liste vide : on retombe alors sur le parcours disque.
      if (files.length) return [...new Set(files)].sort();
    }

    const out: string[] = [];

    const walk = (rel: string) => {
      for (const e of readdirSync(path.join(this.root, rel), { withFileTypes: true })) {
        const p = rel ? `${rel}/${e.name}` : e.name;

        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) walk(p);
        } else if (e.isFile()) out.push(p);
      }
    };

    walk('');

    return out.sort();
  }

  readAll(paths: string[]): Map<string, string> {
    const m = new Map<string, string>();

    for (const p of paths) {
      const abs = path.join(this.root, p);
      const st = statSync(abs, { throwIfNoEntry: false });

      // ls-files liste aussi les fichiers supprimés mais pas encore indexés.
      if (st?.isFile() && st.size <= MAX_FILE) m.set(p, readFileSync(abs, 'utf8'));
    }

    return m;
  }
}

export class GitTree implements SourceTree {
  label: string;
  root: string;
  readonly sha: string;
  #blobs = new Map<string, string>();

  constructor(root: string, ref: string, label = ref) {
    this.root = realpathSync(root);
    if (!isGitRepo(this.root))
      throw new UserError(`${root} n'est pas dans un dépôt git : impossible de lire la ref « ${ref} ».`);
    this.label = label;
    this.sha = resolveRef(this.root, ref);

    // ls-tree depuis un sous-dossier donne des chemins relatifs à ce sous-dossier.
    for (const line of splitZ(git(this.root, ['ls-tree', '-r', '-z', '-l', this.sha]))) {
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
    const m = new Map<string, string>();
    const wanted = paths.filter((p) => this.#blobs.has(p));

    if (!wanted.length) return m;

    const out = git(
      this.root,
      ['cat-file', '--batch'],
      wanted.map((p) => this.#blobs.get(p)).join('\n') + '\n',
    );

    let pos = 0;

    for (const p of wanted) {
      const nl = out.indexOf(LINE_FEED, pos);
      const size = Number(out.toString('utf8', pos, nl).split(' ')[2]);

      m.set(p, out.toString('utf8', nl + 1, nl + 1 + size));
      pos = nl + 1 + size + 1;
    }

    return m;
  }
}

export function resolveRef(root: string, ref: string): string {
  const r = spawnSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], {
    cwd: root,
  });

  if (r.status === 0) return r.stdout.toString().trim();

  // Une branche jamais extraite localement n'existe que sous origin/.
  const o = spawnSync(
    'git',
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `origin/${ref}^{commit}`],
    { cwd: root },
  );

  if (o.status === 0) return o.stdout.toString().trim();
  throw new UserError(
    `Ref git inconnue : « ${ref} ». Vérifiez avec « git branch -a » (ou lancez « git fetch »).`,
  );
}

export function mergeBase(root: string, a: string, b: string): string {
  const r = spawnSync('git', ['merge-base', a, b], { cwd: root });

  if (r.status !== 0)
    throw new UserError(
      `Aucun ancêtre commun entre les deux refs (clone superficiel ?). Utilisez --direct pour les comparer telles quelles.`,
    );

  return r.stdout.toString().trim();
}

/** Fichiers changés entre deux commits, ou entre un commit et la copie de travail. */
export function gitChanges(root: string, baseSha: string, headSha?: string): RawChange[] {
  const range = headSha ? [baseSha, headSha] : [baseSha];

  const parts = (args: string[]) =>
    git(root, ['diff', '-M', '--relative', '-z', ...args, ...range, '--'])
      .toString()
      .split('\0');

  const out = new Map<string, RawChange>();
  const ns = parts(['--name-status']);

  for (let i = 0; i < ns.length - 1;) {
    const st = ns[i++];

    if (RENAMED_OR_COPIED.test(st)) {
      const from = ns[i++];
      const path = ns[i++];

      out.set(path, { path, from, status: st[0] === 'R' ? 'déplacé' : 'ajouté', added: 0, removed: 0 });
    } else {
      const path = ns[i++];

      out.set(path, {
        path,
        status: st === 'A' ? 'ajouté' : st === 'D' ? 'supprimé' : 'modifié',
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

function countLines(parts: (args: string[]) => string[], out: Map<string, RawChange>): void {
  const num = parts(['--numstat']);

  for (let i = 0; i < num.length - 1; i++) {
    const [a, r, p] = num[i].split('\t');
    let path = p;

    if (!path) {
      path = num[i + 2];
      i += 2;
    }

    const c = out.get(path);

    if (c) [c.added, c.removed] = [Number(a) || 0, Number(r) || 0];
  }
}
