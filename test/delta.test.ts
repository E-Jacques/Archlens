import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { libraryRepo } from './library.ts';
import { analyze } from '@archlens/core/analysis/snapshot.ts';
import { DiskTree } from '@archlens/node/local.ts';
import { delta, type Delta } from '@archlens/core/review/delta.ts';
import { review } from '@archlens/core/review/diff.ts';
import type { View } from '@archlens/core/report/view.ts';
import type { RawChange } from '@archlens/core/source/tree.ts';
import { cli, dir, snap, type Files } from './helpers.ts';

/** Diff entre deux arborescences ; les renommages se déclarent à la main, comme git le ferait. */
async function compare(a: Files, b: Files, moved: Record<string, string> = {}): Promise<Delta> {
  const [x, y] = [dir(a), dir(b)];
  const from = new Set(Object.values(moved));

  const changes = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((f) => a[f] !== b[f] && !from.has(f))
    .map((f): RawChange => ({
      path: f,
      from: moved[f],
      status: moved[f] ? 'déplacé' : !(f in a) ? 'ajouté' : !(f in b) ? 'supprimé' : 'modifié',
      added: 1,
      removed: 1,
    }));

  return delta(review(await analyze(new DiskTree(x)), await analyze(new DiskTree(y)), changes));
}

const seen = (d: Delta) => d.touches.map((t) => `${t.status} ${t.kind} ${t.name}`).sort();

let branch: Delta;

before(() => {
  branch = (
    JSON.parse(
      cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json'], libraryRepo()).out,
    ) as View
  ).review!.delta;
});

test('branche : modules touchés, voisins au bout des liens, rien d’autre', () => {
  assert.deepEqual(
    branch.modules.map((m) => `${m.name} ${m.status ?? 'voisin'}`),
    [
      'alerts ajouté',
      'portal voisin',
      'loans-core modifié',
      'loans-service modifié',
      'fines modifié',
      'reminders voisin',
    ],
  );

  assert.deepEqual(branch.links.map((l) => `${l.status} ${l.kind}${l.broken ? ' rompu' : ''}`).sort(), [
    'ajouté code',
    'ajouté message',
    'retiré http rompu',
  ]);

  assert.match(branch.touches.find((t) => t.name === 'POST /api/loans')!.alert!, /portal/);
});

test('un corps de méthode changé est un changement de fonctionnement, dit par ses appels', () => {
  const t = branch.touches.find((x) => x.name === 'DailyFine')!;

  assert.equal(t.status, 'modifié');
  assert.deepEqual(t.parts[0].notes, ['appelle désormais Math.round']);
});

test('commentaires, mise en forme, imports, tests et documentation ne marquent rien', async () => {
  const d = await compare(
    {
      'package.json': '{"name":"x"}',
      'a.ts':
        "import { b } from './b';\n// avant\nexport class A { run(x: string) { return b( x, 'é  è' ); } }\n",
      'b.ts': 'export const b = (x: string, y: string) => x + y;',
      'README.md': 'a',
      'a.spec.ts': '1',
    },
    {
      'package.json': '{"name":"x"}',
      'a.ts':
        "import { b } from './b';\nimport './b';\n/* après */\nexport class A {\n  run(x: string) {\n    return b(\n      x,\n      \"é  è\",\n    );\n  }\n}\n",
      'b.ts': 'export const b = (x: string, y: string) => x + y;',
      'README.md': 'b',
      'a.spec.ts': '2',
    },
  );

  assert.deepEqual(d.touches, []);
  assert.deepEqual(d.modules, []);

  assert.deepEqual(Object.fromEntries(d.quiet.map((q) => [q.path, q.why])), {
    'README.md': 'documentation',
    'a.spec.ts': 'test',
    'a.ts': 'commentaires, imports ou mise en forme',
  });
});

test('une chaîne différente est un changement', async () => {
  assert.deepEqual(
    seen(
      await compare(
        { 'a.ts': 'export function f() { return "a b"; }' },
        { 'a.ts': 'export function f() { return "a  b"; }' },
      ),
    ),
    ['modifié fonction f'],
  );
});

test('fonctions, composants, constantes, fichiers : ajoutés, retirés, modifiés', async () => {
  const d = await compare(
    {
      'v.tsx':
        'export function Card() { return <p>a</p>; }\nexport const MAX = 3;\nexport function old() { return 1; }\nexport function kept() { return 1; }',
      's.css': 'a',
    },
    {
      'v.tsx':
        'export function Card() { return <p>b</p>; }\nexport const MAX = 4;\nexport function useIt() { return 2; }\nexport function kept() { return 1; }',
      's.css': 'b',
    },
  );

  assert.deepEqual(seen(d), [
    'ajouté hook useIt',
    'modifié composant Card',
    'modifié constante MAX',
    'modifié fichier s.css',
    'retiré fonction old',
  ]);
});

test('une classe modifiée détaille méthodes et champs', async () => {
  const d = await compare(
    { 'a.ts': 'export class A { n = 1; a(x: string) { return x; } b() {} c() { return 1; } }' },
    { 'a.ts': 'export class A { n = 2; a(x: number) { return x; } d() {} c() { return 1; } }' },
  );

  assert.deepEqual(d.touches[0].parts.map((p) => `${p.status} ${p.text}`).sort(), [
    'ajouté d()',
    'modifié a(number)',
    'modifié n',
    'retiré b()',
  ]);
});

test('un fichier renommé garde ses éléments ; une fonction déménagée n’est ni ajoutée ni retirée', async () => {
  const f = 'export class K { a() { return 1; } b() {} }\nexport function g() { return 1; }';

  const d = await compare(
    { 'x/a.ts': f, 'z.ts': 'export function h() { return 7; }\nexport const q = 1;' },
    { 'y/a.ts': f, 'z.ts': 'export const q = 1;', 'w.ts': 'export function h() { return 7; }' },
    { 'y/a.ts': 'x/a.ts' },
  );

  assert.deepEqual(seen(d), ['modifié class K', 'modifié fonction h']);
  assert.ok(d.touches.every((t) => t.from));
});

test('un module retiré reste visible, avec ses classes et ses liens', async () => {
  const a = {
    'package.json': '{"workspaces":["p/*"]}',
    'p/a/package.json': '{"name":"a","dependencies":{"b":"*"}}',
    'p/a/i.ts': "import { B } from 'b';\nexport class A { b = new B(); }",
    'p/b/package.json': '{"name":"b","main":"i.ts"}',
    'p/b/i.ts': 'export class B { x() {} }',
  };

  const d = await compare(a, {
    'package.json': a['package.json'],
    'p/a/package.json': '{"name":"a"}',
    'p/a/i.ts': 'export class A {}',
  });

  assert.equal(d.modules.find((m) => m.name === 'b')!.status, 'retiré');
  assert.ok(seen(d).includes('retiré class B'));
  assert.ok(d.links.some((l) => l.status === 'retiré' && l.to === 'p/b'));
});

test('Java et Rust : corps changé, tests internes ignorés', async () => {
  assert.deepEqual(
    seen(
      await compare(
        {
          'pom.xml': '<project><artifactId>x</artifactId></project>',
          'src/main/java/A.java': 'class A { int a() { return 1; } int b() { return 1; } }',
        },
        {
          'pom.xml': '<project><artifactId>x</artifactId></project>',
          'src/main/java/A.java': 'class A { int a() { return 2; } int b() { return 1; } }',
        },
      ),
    ),
    ['modifié class A'],
  );

  const rs = (n: number, t: number) =>
    `pub struct S;\nimpl S {\n  pub fn a(&self) -> i32 { ${n} }\n}\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn t() { assert_eq!(1, ${t}); }\n}\n`;

  const cargo = { 'Cargo.toml': '[package]\nname="x"' };

  assert.deepEqual(
    seen(await compare({ ...cargo, 'src/lib.rs': rs(1, 1) }, { ...cargo, 'src/lib.rs': rs(2, 1) })),
    ['modifié struct S'],
  );

  assert.deepEqual(
    seen(await compare({ ...cargo, 'src/lib.rs': rs(1, 1) }, { ...cargo, 'src/lib.rs': rs(1, 2) })),
    [],
  );
});

test('Capacitor : un module généré, écarté de git, n’est pas un manque', async () => {
  const app = (ignore: string): Files => ({
    'i.ts': 'export class A {}',
    'android/settings.gradle':
      "include ':app'\ninclude ':plugins'\nproject(':plugins').projectDir = new File('./plugins/')\ninclude ':capacitor-cordova-android-plugins'",
    'android/app/build.gradle': '',
    'android/.gitignore': ignore,
  });

  assert.deepEqual((await snap(app('plugins\n'))).warnings, []);

  assert.deepEqual((await snap(app('/app/build\n!plugins\n'))).warnings, [
    '« :plugins » est déclaré dans android/settings.gradle, mais le dossier android/plugins n’est pas dans le dépôt.',
  ]);
});

const rows = (d: Delta, name: string) => {
  const c = d.classes.nodes.find((x) => x.name === name)!;

  return [...c.marks, ...c.fields, ...c.methods].map((r) => `${r.status} ${r.text}`);
};

const rels = (d: Delta) => {
  const nm = (id: string) => d.classes.nodes.find((c) => c.id === id)!.name;

  return d.classes.relations
    .map((r) => `${r.status ?? 'inchangée'} ${nm(r.from)} ${r.was ? `${r.was}>` : ''}${r.kind} ${nm(r.to)}`)
    .sort();
};

test('diagramme de classes : membres et relations ont leur statut, le reste est compté', async () => {
  const pkg = { 'package.json': '{"name":"x"}' };

  const d = await compare(
    {
      ...pkg,
      'a.ts':
        'export interface Port { go(): void }\nexport class Tool { x = 1; }\nexport class Far { y = 1; }\nexport class Old implements Port { a = 1; go() { return; } }\nexport class Main { n = 1; run(t: Tool) { return t.x; } stay() { return 1; } }',
    },
    {
      ...pkg,
      'a.ts':
        'export interface Port { go(): void }\nexport class Tool { x = 1; }\nexport class Far { y = 1; }\nexport class Neo implements Port { b = 1; go() { return; } }\nexport class Main { n = 1; tool?: Tool; run() { return this.tool?.x; } stay() { return 1; } }',
    },
  );

  assert.deepEqual(d.classes.nodes.map((c) => `${c.status ?? 'voisine'} ${c.name}`).sort(), [
    'ajouté Neo',
    'modifié Main',
    'retiré Old',
    'voisine Port',
    'voisine Tool',
  ]);

  assert.deepEqual(rels(d), [
    'ajouté Neo implements Port',
    'modifié Main uses>holds Tool',
    'retiré Old implements Port',
  ]);

  assert.deepEqual(rows(d, 'Old'), ['retiré a', 'retiré go()']);
  assert.ok(rows(d, 'Main').some((r) => /^ajouté tool\??: Tool/.test(r)));
  assert.ok(!rows(d, 'Main').some((r) => /stay| n:/.test(r)));
  assert.deepEqual(d.classes.nodes.find((c) => c.name === 'Main')!.still, { fields: 1, methods: 1 });
});

test('diagramme de classes d’une branche : voisine en gris, relation inchangée entre deux classes touchées', () => {
  assert.deepEqual(
    branch.classes.nodes.filter((c) => !c.status).map((c) => c.name),
    ['LoanRepository'],
  );

  assert.deepEqual(rels(branch), [
    'ajouté InMemoryLoanRepository implements LoanRepository',
    'ajouté InMemoryLoanRepository uses Loan',
    'ajouté Loan uses LoanRepository',
    'inchangée LoanController creates LoanView',
  ]);
});
