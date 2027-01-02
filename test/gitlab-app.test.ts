// L'application devant un GitLab auto-hébergé, installé dans un sous-dossier : de l'ajout de son adresse à la publication.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { Account } from '@archlens/node/accounts.ts';
import { direct } from '@archlens/node/transport.ts';
import { gitChanges } from '@archlens/node/local.ts';
import { serve, type App } from '../apps/cli/src/server.ts';
import { cli, folder } from './helpers.ts';
import { libraryRepo } from './library.ts';

const TOKEN = 'glpat-secret.01.abc';
const PROJECT = '/gitlab/api/v4/projects/groupe%2Fsous%2Flibrary';

let app: App;
let fake: Server;
let forge: string;
let base: string;
let cookie: string;
const repo = libraryRepo();
const posted: { url: string; body: any }[] = [];
const git = (...argumentList: string[]) => execFileSync('git', argumentList, { cwd: repo, maxBuffer: 1e9 });

/** Un fichier par page, pour vérifier que toutes sont lues. */
function diffs(page: number, response: ServerResponse) {
  const changes = gitChanges(repo, 'main', 'feature');
  const { path, from, status, added, removed } = changes[page - 1];

  if (page < changes.length) response.setHeader('link', '<http://x>; rel="next"');

  return [
    {
      new_path: path,
      old_path: from ?? path,
      new_file: status === 'ajouté',
      deleted_file: status === 'supprimé',
      renamed_file: status === 'déplacé',
      diff: `@@ -1 +1 @@\n${'+x\n'.repeat(added)}${'-x\n'.repeat(removed)}`,
    },
  ];
}

async function answer(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url!, 'http://x');
  const json = (body: unknown) => response.end(JSON.stringify(body));

  if (request.headers.authorization !== `Bearer ${TOKEN}`) return response.writeHead(401).end('{}');

  if (request.method === 'POST') {
    let text = '';

    for await (const chunk of request) text += chunk;
    posted.push({ url: url.pathname, body: JSON.parse(text) });

    return json({ id: 5, notes: [{ id: 5 }] });
  }

  if (url.pathname === '/gitlab/api/v4/user') return json({ username: 'moi' });
  if (url.pathname === `${PROJECT}/merge_requests/7`)
    return json({
      iid: 7,
      title: 'Alertes',
      web_url: `http://${forge}/groupe/sous/library/-/merge_requests/7`,
      source_branch: 'feature',
      target_branch: 'main',
      changes_count: String(gitChanges(repo, 'main', 'feature').length),
      diff_refs: {
        base_sha: git('merge-base', 'main', 'feature').toString().trim(),
        head_sha: git('rev-parse', 'feature').toString().trim(),
        start_sha: git('rev-parse', 'main').toString().trim(),
      },
    });
  if (url.pathname === `${PROJECT}/merge_requests/7/diffs`)
    return json(diffs(Number(url.searchParams.get('page')), response));

  if (url.pathname === `${PROJECT}/repository/archive.tar.gz`) {
    // Comme le vrai GitLab, qui prend cet en-tête de `fetch` pour une page qui pille ses archives.
    if (request.headers['sec-fetch-mode']) return response.writeHead(406).end('{}');

    return response.end(
      git('archive', '--format=tar.gz', '--prefix=library-abc/', url.searchParams.get('sha')!),
    );
  }

  return response.writeHead(404).end('{}');
}

before(async () => {
  fake = createServer((request, response) => void answer(request, response));
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  forge = `127.0.0.1:${(fake.address() as AddressInfo).port}/gitlab`;
  app = await serve(folder());
  base = new URL(app.url).origin;
  cookie = (await fetch(app.url, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
});

after(() => {
  app.close();
  fake.close();
});

const call = (path: string, body?: unknown) =>
  fetch(base + path, {
    headers: { cookie },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });

const analyse = async (request: unknown) =>
  (await (await call('/api/analyse', request)).text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .at(-1) as { id?: string; error?: string; kind?: string };

test('GitLab auto-hébergé : ajout, jeton, revue, publication, retrait', async () => {
  const relayed = `/forge/${encodeURIComponent(forge)}/user`;
  const request = { kind: 'distant', forge, repo: 'groupe/sous/library', number: 7 };

  assert.equal((await call(relayed)).status, 403, 'un hôte inconnu n’est jamais joint');
  assert.equal((await call('/api/forges', { kind: 'github', url: 'https://x.fr' })).status, 400);
  assert.equal((await call('/api/forges', { kind: 'gitlab', url: `http://${forge}` })).status, 200);
  assert.deepEqual([(await analyse(request)).kind, (await call(relayed)).status], ['jeton', 401]);

  const accounts = (await (await call('/api/comptes', { forge, token: TOKEN })).json()) as Account[];

  assert.ok(!JSON.stringify(accounts).includes(TOKEN), 'la page ne voit jamais le jeton');
  assert.deepEqual(await (await call(relayed)).json(), { username: 'moi' });
  assert.equal((await analyse({ ...request, repo: '../x' })).error, 'Demande inconnue.');

  const { id, error } = await analyse(request);

  assert.equal(error, undefined);
  const page = await (await call(`/vue/${id}`)).text();
  const { pr, ...view } = JSON.parse(/id="data">(.*?)<\/script>/s.exec(page)![1]);

  assert.deepEqual([pr.number, pr.forge, pr.title], [7, 'gitlab', 'Alertes']);

  assert.deepEqual(
    view,
    JSON.parse(cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json', '--quiet'], repo).out),
    'la même revue que sur le dépôt local',
  );

  const remarks = [
    { id: 'r', texte: 'À revoir', le: '', elements: [{ nature: 'fichier', nom: 'x', fichier: 'hors.ts' }] },
  ];

  const sent = await (await call('/api/publier', { request, remarks, sha: pr.sha })).json();

  assert.deepEqual(sent, [{ id: 'r', urls: [`${pr.url}#note_5`] }]);
  assert.equal(posted[0].url, `${PROJECT}/merge_requests/7/notes`);

  await call('/api/forges', { remove: forge });
  assert.equal((await call(relayed)).status, 403);
});

test('transport : une redirection garde le jeton chez son hôte', async () => {
  const seen: (string | undefined)[] = [];

  const other = createServer((request, response) => {
    seen.push(request.headers.authorization);
    response.end('"archive"');
  });

  await new Promise<void>((ok) => other.listen(0, '127.0.0.1', ok));
  const away = `http://127.0.0.1:${(other.address() as AddressInfo).port}/ailleurs`;

  const first = createServer((request, response) => {
    seen.push(request.headers.authorization);
    response.writeHead(302, { location: request.url === '/api/v4/a' ? '/api/v4/b' : away }).end();
  });

  await new Promise<void>((ok) => first.listen(0, '127.0.0.1', ok));
  const url = `127.0.0.1:${(first.address() as AddressInfo).port}`;

  const response = await direct({ id: url, kind: 'gitlab', url: `http://${url}` }, () => 'secret').read('a');

  assert.equal(await response.json(), 'archive');
  assert.deepEqual(seen, ['Bearer secret', 'Bearer secret', undefined]);
  first.close();
  other.close();
});
