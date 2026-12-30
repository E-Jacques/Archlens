import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitHub } from '@archlens/github/client.ts';
import { publish } from '@archlens/github/remarks.ts';
import {
  linesOf,
  place,
  remarksFile,
  scopeOf,
  type Remark,
  type Target,
} from '../packages/core/src/remarks.ts';

const m = (nom: string, ligne?: number, classe = 'Loans'): Target => ({
  nature: 'méthode',
  nom,
  classe,
  fichier: 'src/loans.ts',
  ligne,
  fin: ligne && ligne + 4,
});

const cls: Target = { nature: 'classe', nom: 'Loans', fichier: 'src/loans.ts', ligne: 3 };
const mod: Target = { nature: 'module', nom: 'web', fichier: 'web/package.json' };
const PATCH = '@@ -8,3 +8,4 @@ class\n a\n-b\n+c\n+d\n e\n@@ -40 +41,2 @@\n x\n+y';

const can = new Map([
  ['src/loans.ts', linesOf(PATCH)],
  ['web/package.json', new Set<number>()],
]);

const go = (...elements: Target[]) =>
  place({ texte: 'À revoir', elements }, can).map((p) =>
    p.sur === 'ligne'
      ? `ligne ${p.fichier}:${p.ligne}`
      : p.sur === 'fichier'
        ? `fichier ${p.fichier}`
        : 'général',
  );

test('remarques : les lignes commentables d’un patch', () => {
  assert.deepEqual([...linesOf(PATCH)], [8, 9, 10, 11, 41, 42]);
  assert.equal(linesOf(undefined).size, 0);
});

test('remarques : chaque portée a sa place, et un repli', () => {
  assert.deepEqual(go(m('add', 9)), ['ligne src/loans.ts:9']);

  assert.deepEqual(go(m('add', 9), { ...m('late', 41), nature: 'propriété' }), [
    'ligne src/loans.ts:9',
    'ligne src/loans.ts:41',
  ]);

  assert.deepEqual(go(cls), ['fichier src/loans.ts']);
  assert.deepEqual(go(mod), ['fichier web/package.json']);
  assert.deepEqual(go(cls, mod), ['général']);
  assert.deepEqual(go(m('add', 9), m('x', 10, 'Other')), ['général']);
  assert.deepEqual(go(cls, { ...cls, nom: 'B' }), ['général']);
  assert.deepEqual(go(m('corps', 5)), ['ligne src/loans.ts:8'], 'la première ligne modifiée de la méthode');
  assert.deepEqual(go(m('loin', 20)), ['fichier src/loans.ts'], 'ligne hors du diff');
  assert.deepEqual(go(m('parti')), ['fichier src/loans.ts'], 'membre retiré');

  assert.deepEqual(
    go({ ...cls, fichier: 'src/ailleurs.ts' }),
    ['général'],
    'fichier hors de la pull request',
  );
});

test('remarques : le fichier remis à un agent se suffit à lui-même', () => {
  const f = JSON.parse(
    remarksFile({ depot: 'shop', branche: 'feature', base: 'main' }, [
      { id: 'r1', texte: 'Trop large', elements: [m('add', 9), m('late', 41)], le: '2026-01-01' },
    ]),
  );

  assert.equal(f.format, 'archlens/remarques/1');
  assert.ok(f.mode_emploi.length > 4);
  assert.equal(f.remarques[0].portee, scopeOf([m('a', 1), m('b', 2)]));
  assert.equal(f.remarques[0].elements[1].ligne, 41);
});

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const reader = gitHub(
  async (p) =>
    /\/files/.test(p)
      ? reply(200, [{ filename: 'src/loans.ts', patch: PATCH }])
      : reply(200, { head: { sha: 'abc' } }),
  () => true,
);

const remark = (id: string, ...elements: Target[]): Remark => ({ id, texte: 'À revoir', elements, le: '' });

test('remarques : publication, avec repli quand GitHub refuse la ligne', async () => {
  const seen: [string, any][] = [];

  const sent = await publish(
    reader,
    async (p, b: any) => {
      seen.push([p, b]);

      return b.line === 41 ? reply(422, {}) : reply(201, { html_url: `u${seen.length}` });
    },
    'moi/shop',
    7,
    [remark('a', m('add', 9), m('late', 41)), remark('b', cls, mod)],
  );

  assert.deepEqual(sent, [
    { id: 'a', urls: ['u1', 'u3'] },
    { id: 'b', urls: ['u4'] },
  ]);

  assert.deepEqual(seen[0], [
    'repos/moi/shop/pulls/7/comments',
    { body: 'À revoir', commit_id: 'abc', path: 'src/loans.ts', line: 9, side: 'RIGHT' },
  ]);

  assert.equal(seen[2][1].subject_type, 'file');
  assert.equal(seen[3][0], 'repos/moi/shop/issues/7/comments');
  assert.match(seen[3][1].body, /`web`/);
});

test('remarques : un jeton sans droit d’écriture se dit clairement', async () => {
  await assert.rejects(
    publish(reader, async () => reply(403, {}), 'moi/shop', 7, [remark('a', cls)]),
    /écriture/,
  );
});
