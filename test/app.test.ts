import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { allowed, parseTarget } from '@archlens/github/client.ts';
import { remarksFile } from '@archlens/core/remarks.ts';
import { branches, gitHubRepo } from '@archlens/node/repo.ts';
import type { Folder } from '@archlens/ui/protocol.ts';
import { libraryRepo } from './library.ts';
import { serve, type App } from '../apps/cli/src/server.ts';
import { cli, folder } from './helpers.ts';

let app: App;
let repo: string;
let base: string;
let cookie: string;

before(async () => {
  repo = libraryRepo();
  app = await serve(repo);
  base = new URL(app.url).origin;
  const saved = await fetch(app.url, { redirect: 'manual' });

  cookie = saved.headers.get('set-cookie')!.split(';')[0];
});

after(() => app.close());

const get = (path: string, initial: RequestInit = {}) =>
  fetch(base + path, { redirect: 'manual', ...initial, headers: { cookie, ...initial.headers } });

const analyse = async (body: unknown) =>
  (await (await get('/api/analyse', { method: 'POST', body: JSON.stringify(body) })).text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .at(-1) as { id?: string; error?: string };

const dataOf = async (id: string) =>
  JSON.parse(/id="data">(.*?)<\/script>/s.exec(await (await get(`/vue/${id}`)).text())![1]);

test('application : sans la clé, rien ne sort ; un autre nom d’hôte est refusé', async () => {
  for (const path of ['/', '/api/dossier', '/gh/user', '/?cle=faux'])
    assert.equal((await fetch(base + path, { redirect: 'manual' })).status, 403, path);
  const { port } = new URL(base);

  const status = await new Promise((ok, no) => {
    request(
      { host: '127.0.0.1', port, path: '/api/dossier', headers: { host: `pirate.example:${port}`, cookie } },
      (saved) => {
        saved.resume();
        ok(saved.statusCode);
      },
    )
      .on('error', no)
      .end();
  });

  assert.equal(status, 403);

  assert.match(
    (await fetch(app.url, { redirect: 'manual' })).headers.get('set-cookie')!,
    /HttpOnly; SameSite=Strict/,
  );
});

test('application : le dossier, ses branches et ce qu’il y a à voir', async () => {
  const folder = (await (await get('/api/dossier')).json()) as Folder;

  assert.deepEqual(
    [folder.name, folder.branch, folder.base, folder.request],
    ['library', 'feature', 'main', { kind: 'branche', base: 'main' }],
  );

  assert.deepEqual(folder.branches.map((branch) => `${branch.name}${branch.current ? '*' : ''}`).sort(), [
    'feature*',
    'main',
  ]);
});

test('application : comparer deux branches donne la même revue que la commande', async () => {
  const { id } = await analyse({ kind: 'branche', base: 'main', head: 'feature' });

  assert.deepEqual(
    await dataOf(id!),
    JSON.parse(cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json', '--quiet'], repo).out),
  );

  assert.equal((await dataOf((await analyse({ kind: 'depot', ref: 'main' })).id!)).mode, 'analyze');
});

test('application : relancer relit la copie de travail', async () => {
  const body = { kind: 'branche', base: 'main' };

  const names = async () =>
    (await dataOf((await analyse(body)).id!)).types.map((type: { name: string }) => type.name) as string[];

  assert.ok(!(await names()).includes('ToutNeuf'));
  writeFileSync(path.join(repo, 'libs/fines/src/neuf.ts'), 'export class ToutNeuf {}');
  assert.ok((await names()).includes('ToutNeuf'));
});

test('application : demandes incorrectes, dites clairement', async () => {
  assert.match((await analyse({ kind: 'branche', base: '--output=/tmp/x' })).error!, /Ref git inconnue/);
  assert.equal((await get('/api/analyse', { method: 'POST', body: '{"kind":"autre"}' })).status, 400);
  assert.equal((await get('/api/compte', { method: 'POST', body: '{"token":"a b"}' })).status, 400);
  assert.equal((await get('/vue/0123456789abcdef')).status, 302);
});

test('application : les remarques vont dans un fichier que git ignore', async () => {
  const text = remarksFile({ depot: 'library', branche: 'agent/12 été', base: 'main' }, []);

  const saved = (await (
    await get('/api/remarques', { method: 'POST', body: JSON.stringify({ text }) })
  ).json()) as { path: string };

  assert.equal(saved.path, '.archlens/remarques/agent-12-été.json');
  assert.equal(readFileSync(path.join(repo, saved.path), 'utf8'), text);
  assert.ok(!execFileSync('git', ['status', '--porcelain'], { cwd: repo }).toString().includes('.archlens'));
  assert.equal((await get('/api/remarques', { method: 'POST', body: '{"text":"{}"}' })).status, 400);

  assert.equal(
    (await get('/api/publier', { method: 'POST', body: '{"request":{"kind":"depot"},"remarks":[]}' })).status,
    400,
  );
});

test('GitHub : seules des lectures attendues passent par le relais', async () => {
  for (const path of [
    'user',
    'user/repos?sort=pushed',
    'repos/a/b',
    'repos/a/b/pulls/3/files?page=2',
    'repos/a/b/tarball/abc',
  ])
    assert.ok(allowed(path), path);
  for (const path of [
    'users/x',
    'repos/a/b/keys',
    'repos/a/b/pulls/../keys',
    'repos/a/b/pulls/%2e%2e/keys',
    'user/emails',
    '/user',
    'repos/a',
  ])
    assert.ok(!allowed(path), path);
  assert.equal((await get('/gh/user/emails')).status, 403);
  assert.equal((await get('/gh/user', { method: 'POST' })).status, 404);
});

test('GitHub : adresses reconnues, et distant du dépôt local', () => {
  assert.deepEqual(parseTarget('voir https://github.com/moi/library/pull/12 svp'), {
    repo: 'moi/library',
    number: 12,
  });

  assert.deepEqual(parseTarget('moi/library'), { repo: 'moi/library', number: undefined });
  assert.equal(parseTarget('bonjour'), undefined);
  const otherFolder = folder();
  const git = (...argumentList: string[]) => execFileSync('git', argumentList, { cwd: otherFolder });

  git('init', '-q');
  assert.deepEqual([branches(otherFolder), gitHubRepo(otherFolder)], [[], undefined]);
  git('remote', 'add', 'origin', 'git@github.com:moi/library.git');
  assert.equal(gitHubRepo(otherFolder), 'moi/library');
  git('remote', 'set-url', 'origin', 'https://github.com.pirate.example/moi/library');
  assert.equal(gitHubRepo(otherFolder), undefined);
});
