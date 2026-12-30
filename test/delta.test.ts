import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { libraryRepo } from './library.ts';
import { analyze } from '@archlens/core/analysis/snapshot.ts';
import { DiskTree } from '@archlens/node/local.ts';
import { delta, type Delta } from '@archlens/core/review/delta.ts';
import { review } from '@archlens/core/review/diff.ts';
import type { View } from '@archlens/core/report/view.ts';
import type { RawChange } from '@archlens/core/source/tree.ts';
import { cli, folder, snapshot, type Files } from './helpers.ts';

/** Diff entre deux arborescences ; les renommages se déclarent à la main, comme git le ferait. */
async function compare(baseFiles: Files, second: Files, moved: Record<string, string> = {}): Promise<Delta> {
  const [item, other] = [folder(baseFiles), folder(second)];
  const from = new Set(Object.values(moved));

  const changes = [...new Set([...Object.keys(baseFiles), ...Object.keys(second)])]
    .filter((source) => baseFiles[source] !== second[source] && !from.has(source))
    .map((source): RawChange => ({
      path: source,
      from: moved[source],
      status: moved[source]
        ? 'déplacé'
        : !(source in baseFiles)
          ? 'ajouté'
          : !(source in second)
            ? 'supprimé'
            : 'modifié',
      added: 1,
      removed: 1,
    }));

  return delta(review(await analyze(new DiskTree(item)), await analyze(new DiskTree(other)), changes));
}

const seen = (delta: Delta) =>
  delta.touches.map((touch) => `${touch.status} ${touch.kind} ${touch.name}`).sort();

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
    branch.modules.map((module) => `${module.name} ${module.status ?? 'voisin'}`),
    [
      'alerts ajouté',
      'portal voisin',
      'loans-core modifié',
      'loans-service modifié',
      'fines modifié',
      'reminders voisin',
    ],
  );

  assert.deepEqual(
    branch.links.map((link) => `${link.status} ${link.kind}${link.broken ? ' rompu' : ''}`).sort(),
    ['ajouté code', 'ajouté message', 'retiré http rompu'],
  );

  assert.match(branch.touches.find((touch) => touch.name === 'POST /api/loans')!.alert!, /portal/);
});

test('un corps de méthode changé est un changement de fonctionnement, dit par ses appels', () => {
  const touch = branch.touches.find((touch) => touch.name === 'DailyFine')!;

  assert.equal(touch.status, 'modifié');
  assert.deepEqual(touch.parts[0].notes, ['appelle désormais Math.round']);
});

test('commentaires, mise en forme, imports, tests et documentation ne marquent rien', async () => {
  const delta = await compare(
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

  assert.deepEqual(delta.touches, []);
  assert.deepEqual(delta.modules, []);

  assert.deepEqual(Object.fromEntries(delta.quiet.map((quiet) => [quiet.path, quiet.why])), {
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
  const delta = await compare(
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

  assert.deepEqual(seen(delta), [
    'ajouté hook useIt',
    'modifié composant Card',
    'modifié constante MAX',
    'modifié fichier s.css',
    'retiré fonction old',
  ]);
});

test('une classe modifiée détaille méthodes et champs', async () => {
  const delta = await compare(
    { 'a.ts': 'export class A { n = 1; a(x: string) { return x; } b() {} c() { return 1; } }' },
    { 'a.ts': 'export class A { n = 2; a(x: number) { return x; } d() {} c() { return 1; } }' },
  );

  assert.deepEqual(delta.touches[0].parts.map((part) => `${part.status} ${part.text}`).sort(), [
    'ajouté d()',
    'modifié a(number)',
    'modifié n',
    'retiré b()',
  ]);
});

test('un fichier renommé garde ses éléments ; une fonction déménagée n’est ni ajoutée ni retirée', async () => {
  const source = 'export class K { a() { return 1; } b() {} }\nexport function g() { return 1; }';

  const delta = await compare(
    { 'x/a.ts': source, 'z.ts': 'export function h() { return 7; }\nexport const q = 1;' },
    { 'y/a.ts': source, 'z.ts': 'export const q = 1;', 'w.ts': 'export function h() { return 7; }' },
    { 'y/a.ts': 'x/a.ts' },
  );

  assert.deepEqual(seen(delta), ['modifié class K', 'modifié fonction h']);
  assert.ok(delta.touches.every((touch) => touch.from));
});

test('un module retiré reste visible, avec ses classes et ses liens', async () => {
  const baseFiles = {
    'package.json': '{"workspaces":["p/*"]}',
    'p/a/package.json': '{"name":"a","dependencies":{"b":"*"}}',
    'p/a/i.ts': "import { B } from 'b';\nexport class A { b = new B(); }",
    'p/b/package.json': '{"name":"b","main":"i.ts"}',
    'p/b/i.ts': 'export class B { x() {} }',
  };

  const delta = await compare(baseFiles, {
    'package.json': baseFiles['package.json'],
    'p/a/package.json': '{"name":"a"}',
    'p/a/i.ts': 'export class A {}',
  });

  assert.equal(delta.modules.find((module) => module.name === 'b')!.status, 'retiré');
  assert.ok(seen(delta).includes('retiré class B'));
  assert.ok(delta.links.some((link) => link.status === 'retiré' && link.to === 'p/b'));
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

  const rowsText = (count: number, total: number) =>
    `pub struct S;\nimpl S {\n  pub fn a(&self) -> i32 { ${count} }\n}\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn t() { assert_eq!(1, ${total}); }\n}\n`;

  const cargo = { 'Cargo.toml': '[package]\nname="x"' };

  assert.deepEqual(
    seen(
      await compare({ ...cargo, 'src/lib.rs': rowsText(1, 1) }, { ...cargo, 'src/lib.rs': rowsText(2, 1) }),
    ),
    ['modifié struct S'],
  );

  assert.deepEqual(
    seen(
      await compare({ ...cargo, 'src/lib.rs': rowsText(1, 1) }, { ...cargo, 'src/lib.rs': rowsText(1, 2) }),
    ),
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

  assert.deepEqual((await snapshot(app('plugins\n'))).warnings, []);

  assert.deepEqual((await snapshot(app('/app/build\n!plugins\n'))).warnings, [
    '« :plugins » est déclaré dans android/settings.gradle, mais le dossier android/plugins n’est pas dans le dépôt.',
  ]);
});

const rows = (delta: Delta, name: string) => {
  const classNode = delta.classes.nodes.find((classNode) => classNode.name === name)!;

  return [...classNode.marks, ...classNode.fields, ...classNode.methods].map(
    (mark) => `${mark.status} ${mark.text}`,
  );
};

const relations = (delta: Delta) => {
  const nameOf = (id: string) => delta.classes.nodes.find((classNode) => classNode.id === id)!.name;

  return delta.classes.relations
    .map(
      (relation) =>
        `${relation.status ?? 'inchangée'} ${nameOf(relation.from)} ${relation.was ? `${relation.was}>` : ''}${relation.kind} ${nameOf(relation.to)}`,
    )
    .sort();
};

test('diagramme de classes : membres et relations ont leur statut, le reste est compté', async () => {
  const packageJson = { 'package.json': '{"name":"x"}' };

  const delta = await compare(
    {
      ...packageJson,
      'a.ts':
        'export interface Port { go(): void }\nexport class Tool { x = 1; }\nexport class Far { y = 1; }\nexport class Old implements Port { a = 1; go() { return; } }\nexport class Main { n = 1; run(t: Tool) { return t.x; } stay() { return 1; } }',
    },
    {
      ...packageJson,
      'a.ts':
        'export interface Port { go(): void }\nexport class Tool { x = 1; }\nexport class Far { y = 1; }\nexport class Neo implements Port { b = 1; go() { return; } }\nexport class Main { n = 1; tool?: Tool; run() { return this.tool?.x; } stay() { return 1; } }',
    },
  );

  assert.deepEqual(
    delta.classes.nodes.map((classNode) => `${classNode.status ?? 'voisine'} ${classNode.name}`).sort(),
    ['ajouté Neo', 'modifié Main', 'retiré Old', 'voisine Port', 'voisine Tool'],
  );

  assert.deepEqual(relations(delta), [
    'ajouté Neo implements Port',
    'modifié Main uses>holds Tool',
    'retiré Old implements Port',
  ]);

  assert.deepEqual(rows(delta, 'Old'), ['retiré a', 'retiré go()']);
  assert.ok(rows(delta, 'Main').some((row) => /^ajouté tool\??: Tool/.test(row)));
  assert.ok(!rows(delta, 'Main').some((row) => /stay| n:/.test(row)));

  assert.deepEqual(delta.classes.nodes.find((classNode) => classNode.name === 'Main')!.still, {
    fields: 1,
    methods: 1,
  });
});

test('diagramme de classes d’une branche : voisine en gris, relation inchangée entre deux classes touchées', () => {
  assert.deepEqual(
    branch.classes.nodes.filter((classNode) => !classNode.status).map((classNode) => classNode.name),
    ['LoanRepository'],
  );

  assert.deepEqual(relations(branch), [
    'ajouté InMemoryLoanRepository implements LoanRepository',
    'ajouté InMemoryLoanRepository uses Loan',
    'ajouté Loan uses LoanRepository',
    'inchangée LoanController creates LoanView',
  ]);
});
