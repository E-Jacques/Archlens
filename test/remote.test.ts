import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { libraryRepo } from './library.ts';
import { toChange, type GitHubFile } from '@archlens/forges/github.ts';
import { run } from '@archlens/forges/run.ts';
import { ArchiveTree } from '@archlens/core/source/archive.ts';
import { gitChanges } from '@archlens/node/local.ts';
import { cli, folder } from './helpers.ts';

const repo = libraryRepo();

const git = (workingFolder: string, ...argumentList: string[]) =>
  execFileSync('git', argumentList, { cwd: workingFolder, maxBuffer: 1e9 });

/** L'archive d'un commit, comme GitHub la sert, livrée par petits morceaux. */
const stream = (bytes: Uint8Array, step = 700) =>
  new ReadableStream<Uint8Array>({
    start(archive) {
      for (let index = 0; index < bytes.length; index += step)
        archive.enqueue(new Uint8Array(bytes.subarray(index, index + step)));
      archive.close();
    },
  });

const tar = (workingFolder: string, reference: string) =>
  gzipSync(git(workingFolder, 'archive', '--format=tar', '--prefix=moi-library-abc123/', reference));

test('une pull request lue depuis les archives GitHub donne la même revue que le dépôt local', async () => {
  const Selector = { ajouté: 'added', supprimé: 'removed', modifié: 'modified', déplacé: 'renamed' };

  const files: GitHubFile[] = gitChanges(repo, 'main', 'feature').map((change) => ({
    filename: change.path,
    previous_filename: change.from,
    status: Selector[change.status],
    additions: change.added,
    deletions: change.removed,
  }));

  const pullRequest = { number: 7, title: 'Alertes', url: 'https://github.com/moi/library/pull/7' };

  const view = await run({
    repo: 'library',
    base: { archive: stream(tar(repo, 'main')), label: 'main' },
    head: { archive: stream(tar(repo, 'feature')), label: 'feature' },
    files: files.map(toChange),
    pr: pullRequest,
  });

  const local = JSON.parse(
    cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json', '--quiet'], repo).out,
  );

  const { pr: got, ...rest } = JSON.parse(JSON.stringify(view));

  assert.deepEqual(got, pullRequest);
  assert.deepEqual(rest, local);
  const alone = await run({ repo: 'library', head: { archive: stream(tar(repo, 'main')), label: 'main' } });

  assert.equal(alone.mode, 'analyze');
  assert.equal(alone.systems.length, 3);
});

test('archive : noms longs et accentués, liens et gros fichiers ignorés, archive coupée signalée', async () => {
  const long = `src/${'tres-long-dossier/'.repeat(14)}Été.ts`;

  const otherFolder = folder({
    [long]: 'export class Ete {}',
    'src/a.ts': 'export class A {}',
    'src/gros.ts': `//${'x'.repeat(1_600_000)}`,
    'image.png': 'x',
    '.gitattributes': 'x export-ignore',
  });

  execFileSync('ln', ['-s', 'a.ts', path.join(otherFolder, 'src/lien.ts')]);
  git(otherFolder, 'init', '-q');
  git(otherFolder, 'add', '-A');

  git(
    otherFolder,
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

  const bytes = tar(otherFolder, 'HEAD');
  const tree = await ArchiveTree.read(stream(bytes, 97), 'r', 'l');

  assert.deepEqual(tree.list(), ['.gitattributes', 'image.png', 'src/a.ts', 'src/gros.ts', long].sort());

  assert.deepEqual(
    [...tree.readAll(tree.list())],
    [
      ['src/a.ts', 'export class A {}'],
      [long, 'export class Ete {}'],
    ],
  );

  assert.equal(tree.partial, true);

  await assert.rejects(
    ArchiveTree.read(stream(bytes.subarray(0, bytes.length / 2)), 'r', 'l'),
    /illisible ou incomplète/,
  );
});
