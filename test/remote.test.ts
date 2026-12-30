import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { libraryRepo } from './library.ts';
import { run, type GitHubFile } from '@archlens/github/run.ts';
import { ArchiveTree } from '@archlens/core/source/archive.ts';
import { gitChanges } from '@archlens/node/local.ts';
import { cli, dir } from './helpers.ts';

const repo = libraryRepo();
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, maxBuffer: 1e9 });

/** L'archive d'un commit, comme GitHub la sert, livrée par petits morceaux. */
const stream = (b: Uint8Array, step = 700) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < b.length; i += step) c.enqueue(new Uint8Array(b.subarray(i, i + step)));
      c.close();
    },
  });

const tar = (cwd: string, ref: string) =>
  gzipSync(git(cwd, 'archive', '--format=tar', '--prefix=moi-library-abc123/', ref));

test('une pull request lue depuis les archives GitHub donne la même revue que le dépôt local', async () => {
  const S = { ajouté: 'added', supprimé: 'removed', modifié: 'modified', déplacé: 'renamed' };

  const files: GitHubFile[] = gitChanges(repo, 'main', 'feature').map((c) => ({
    filename: c.path,
    previous_filename: c.from,
    status: S[c.status],
    additions: c.added,
    deletions: c.removed,
  }));

  const pr = { number: 7, title: 'Alertes', url: 'https://github.com/moi/library/pull/7' };

  const v = await run({
    repo: 'library',
    base: { archive: stream(tar(repo, 'main')), label: 'main' },
    head: { archive: stream(tar(repo, 'feature')), label: 'feature' },
    files,
    pr,
  });

  const local = JSON.parse(
    cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json', '--quiet'], repo).out,
  );

  const { pr: got, ...rest } = JSON.parse(JSON.stringify(v));

  assert.deepEqual(got, pr);
  assert.deepEqual(rest, local);
  const alone = await run({ repo: 'library', head: { archive: stream(tar(repo, 'main')), label: 'main' } });

  assert.equal(alone.mode, 'analyze');
  assert.equal(alone.systems.length, 3);
});

test('archive : noms longs et accentués, liens et gros fichiers ignorés, archive coupée signalée', async () => {
  const long = `src/${'tres-long-dossier/'.repeat(14)}Été.ts`;

  const d = dir({
    [long]: 'export class Ete {}',
    'src/a.ts': 'export class A {}',
    'src/gros.ts': `//${'x'.repeat(1_600_000)}`,
    'image.png': 'x',
    '.gitattributes': 'x export-ignore',
  });

  execFileSync('ln', ['-s', 'a.ts', path.join(d, 'src/lien.ts')]);
  git(d, 'init', '-q');
  git(d, 'add', '-A');

  git(
    d,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'x',
  );

  const b = tar(d, 'HEAD');
  const t = await ArchiveTree.read(stream(b, 97), 'r', 'l');

  assert.deepEqual(t.list(), ['.gitattributes', 'image.png', 'src/a.ts', 'src/gros.ts', long].sort());

  assert.deepEqual(
    [...t.readAll(t.list())],
    [
      ['src/a.ts', 'export class A {}'],
      [long, 'export class Ete {}'],
    ],
  );

  assert.equal(t.partial, true);

  await assert.rejects(
    ArchiveTree.read(stream(b.subarray(0, b.length / 2)), 'r', 'l'),
    /illisible ou incomplète/,
  );
});
