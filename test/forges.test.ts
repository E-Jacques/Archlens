import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Transport } from '@archlens/forges/forge.ts';
import { gitlab, toChange } from '@archlens/forges/gitlab.ts';
import {
  guessInstance,
  instanceAt,
  isToken,
  matchRemote,
  parseAddress,
  parseRemote,
  publicInstances,
} from '@archlens/forges/registry.ts';
import { publish } from '@archlens/forges/remarks.ts';
import { Accounts } from '@archlens/node/accounts.ts';

const [GITHUB, GITLAB] = publicInstances();
const ACME = instanceAt('gitlab', 'git.acme.fr');
const SUBFOLDER = instanceAt('gitlab', 'https://acme.fr/gitlab/');
const ALL = [GITHUB, GITLAB, ACME, SUBFOLDER];

test('forges : l’adresse d’une instance, telle qu’on la tape', () => {
  assert.deepEqual(ACME, { id: 'git.acme.fr', kind: 'gitlab', url: 'https://git.acme.fr' });
  assert.equal(SUBFOLDER.id, 'acme.fr/gitlab');
  assert.equal(instanceAt('gitlab', 'http://localhost:8080').url, 'http://localhost:8080');
  assert.equal(instanceAt('gitlab', 'https://git.acme.fr/a/b/-/merge_requests/3').id, 'git.acme.fr');
  for (const bad of ['', 'ftp://git.acme.fr', 'https://moi:secret@git.acme.fr', 'a b'])
    assert.throws(() => instanceAt('gitlab', bad), /incorrecte/, bad);
});

test('forges : une adresse collée trouve son instance', () => {
  const found = (text: string, here = GITHUB) => {
    const address = parseAddress(text, ALL, here);

    return address && `${address.forge} ${address.repo} ${address.number ?? ''}`.trim();
  };

  assert.equal(found('voir https://github.com/moi/library/pull/12 svp'), 'github.com moi/library 12');
  assert.equal(found('https://gitlab.com/a/b/c/-/merge_requests/12/diffs?x=1#y'), 'gitlab.com a/b/c 12');
  assert.equal(found('https://gitlab.com/a/b.git'), 'gitlab.com a/b');
  assert.equal(found('https://gitlab.com/a/b/-/tree/main/src'), 'gitlab.com a/b');
  assert.equal(found('https://git.acme.fr/a/b/-/merge_requests/3.'), 'git.acme.fr a/b 3');
  assert.equal(found('https://acme.fr/gitlab/a/b'), 'acme.fr/gitlab a/b');
  assert.equal(found('moi/library'), 'github.com moi/library');
  assert.equal(found('moi/library#7'), 'github.com moi/library 7');
  assert.equal(found('a/b/c!7', GITLAB), 'gitlab.com a/b/c 7');

  for (const none of [
    'bonjour',
    'https://gitlab.com/groups/a/b',
    'https://gitlab.com/a',
    'https://github.com.pirate.example/moi/library',
    'https://autre.git.acme.fr/a/b',
  ])
    assert.equal(found(none, GITLAB), undefined, none);

  assert.equal(guessInstance('https://git.neuf.fr/a/b/-/merge_requests/3')?.id, 'git.neuf.fr');
  assert.equal(guessInstance('https://gitlab.neuf.fr/a/b')?.id, 'gitlab.neuf.fr');
  assert.equal(guessInstance('https://example.com/a/b'), undefined);
});

test('forges : le distant git, en https comme en ssh', () => {
  const found = (text: string) => {
    const address = matchRemote(parseRemote(text)!, ALL);

    return address && `${address.forge} ${address.repo}`;
  };

  assert.equal(found('git@github.com:moi/library.git'), 'github.com moi/library');
  assert.equal(found('ssh://git@ssh.github.com:443/moi/library.git'), 'github.com moi/library');
  assert.equal(found('https://jeton@github.com/moi/library'), 'github.com moi/library');
  assert.equal(found('git@gitlab.com:a/b/c.git'), 'gitlab.com a/b/c');
  assert.equal(found('ssh://git@git.acme.fr:2222/a/b.git'), 'git.acme.fr a/b');
  assert.equal(found('https://acme.fr/gitlab/a/b.git'), 'acme.fr/gitlab a/b');
  assert.equal(found('https://github.com.pirate.example/moi/library'), undefined);
  assert.equal(parseRemote('/srv/git/library.git'), undefined);
});

test('GitLab : seules des lectures attendues passent par le relais', () => {
  for (const path of [
    'user',
    'projects?membership=true&page=2',
    'projects/a%2Fb%2Fc',
    'projects/a%2Fb/merge_requests?state=opened',
    'projects/a%2Fb/merge_requests/3/diffs?page=2',
    'projects/a%2Fb/repository/archive.tar.gz?sha=abc',
    'projects/a%2Fb/repository/commits/feature%2Fx',
  ])
    assert.ok(gitlab.allowed(path), path);
  for (const path of [
    'users',
    'personal_access_tokens',
    'projects/a%2Fb/variables',
    'projects/a%2Fb/merge_requests/3/notes',
    'projects/a%2F..%2F..%2Fuser',
    'projects/%2e%2e',
    'projects/a%2Fb/repository/files/x',
    'projects/%',
  ])
    assert.ok(!gitlab.allowed(path), path);
});

test('GitLab : fichiers et jetons', async () => {
  const file = {
    old_path: 'a.ts',
    new_path: 'b.ts',
    new_file: false,
    renamed_file: true,
    deleted_file: false,
    diff: '@@ -1,3 +1,3 @@\n a\n-b\n+c\n+d\n',
  };

  assert.deepEqual(toChange(file), { path: 'b.ts', from: 'a.ts', added: 2, removed: 1, status: 'déplacé' });
  assert.ok(isToken('glpat-AbC_12.01.0a1b2c3'));
  assert.ok(!isToken('a\nb'));

  assert.equal(
    await gitlab.fileUrl('https://gitlab.com/a/b/-/merge_requests/1', 'README.md'),
    'https://gitlab.com/a/b/-/merge_requests/1/diffs#8ec9a00bfd09b3190ac6b22251dbb1aa95a0579d',
  );
});

const COMMITS = { base_sha: 'base', head_sha: 'tete', start_sha: 'depart' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const client = (write: Required<Transport>['write']) =>
  gitlab.client({
    connected: () => true,
    write,
    read: async (path) =>
      path.includes('/diffs')
        ? reply(200, [
            { old_path: 'vieux.ts', new_path: 'src/a.ts', diff: '@@ -8,3 +9,4 @@\n a\n-b\n+c\n+d\n e' },
          ])
        : reply(200, { web_url: 'https://gitlab.com/a/b/-/merge_requests/7', diff_refs: COMMITS }),
  });

const remark = (id: string, ligne: number) => ({
  id,
  texte: 'À revoir',
  le: '',
  elements: [{ nature: 'méthode' as const, nom: 'add', classe: 'Loans', fichier: 'src/a.ts', ligne }],
});

test('GitLab : une remarque se pose sur une ligne ajoutée ou inchangée, avec repli', async () => {
  const seen: [string, any][] = [];

  const sent = await publish(
    gitlab,
    client(async (path, body: any) => {
      seen.push([path, body]);

      // Cette instance ne sait pas commenter un fichier entier.
      return body.position?.position_type === 'file'
        ? reply(400, {})
        : reply(201, body.position ? { notes: [{ id: seen.length }] } : { id: seen.length });
    }),
    'a/b',
    7,
    [remark('ajoutée', 10), remark('inchangée', 12), remark('ailleurs', 50)],
    'tete',
  );

  const url = 'https://gitlab.com/a/b/-/merge_requests/7#note_';

  assert.deepEqual(sent, [
    { id: 'ajoutée', urls: [`${url}1`] },
    { id: 'inchangée', urls: [`${url}2`] },
    { id: 'ailleurs', urls: [`${url}4`] },
  ]);

  const place = { ...COMMITS, position_type: 'text', old_path: 'vieux.ts', new_path: 'src/a.ts' };

  assert.equal(seen[0][0], 'projects/a%2Fb/merge_requests/7/discussions');
  assert.deepEqual(JSON.parse(JSON.stringify(seen[0][1].position)), { ...place, new_line: 10 });
  assert.deepEqual(seen[1][1].position, { ...place, new_line: 12, old_line: 10 });
  assert.equal(seen[3][0], 'projects/a%2Fb/merge_requests/7/notes');
});

test('GitLab : rien ne part si la version a changé, ou si le jeton ne fait que lire', async () => {
  const read = client(async () => reply(403, { error: 'insufficient_scope' }));

  await assert.rejects(
    publish(gitlab, read, 'a/b', 7, [remark('r', 10)], 'ancienne'),
    /merge request a changé/,
  );

  await assert.rejects(publish(gitlab, read, 'a/b', 7, [remark('r', 10)]), /« api »/);
});

test('comptes : le jeton de l’environnement ne va qu’à son instance', () => {
  const before = { ...process.env };

  try {
    // Ni gh ni glab : seul l'environnement compte.
    Object.assign(process.env, { PATH: '', GITLAB_TOKEN: 'glpat-x', GITLAB_HOST: 'https://git.acme.fr' });
    const accounts = new Accounts();

    accounts.add('gitlab', 'gitlab.autre.fr');

    const connected = () =>
      accounts
        .list()
        .filter((account) => account.connected && account.instance.kind === 'gitlab')
        .map((account) => account.instance.id);

    assert.deepEqual(connected(), ['git.acme.fr']);
    accounts.setToken('gitlab.autre.fr', 'saisi');
    assert.deepEqual(connected(), ['git.acme.fr', 'gitlab.autre.fr']);
    accounts.setToken('gitlab.autre.fr', undefined);
    assert.deepEqual(connected(), ['git.acme.fr']);

    assert.deepEqual(accounts.locate('git@gitlab.neuf.fr:a/b.git'), { forge: 'gitlab.neuf.fr', repo: 'a/b' });
    assert.equal(accounts.locate('git@example.com:a/b.git'), undefined);
  } finally {
    for (const name of ['GITLAB_TOKEN', 'GITLAB_HOST', 'PATH'])
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
  }
});
