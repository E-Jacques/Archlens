import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { libraryRepo } from './library.ts';
import { analyze } from '@archlens/core/analysis/snapshot.ts';
import { DiskTree } from '@archlens/node/local.ts';
import { delta, type Delta } from '@archlens/core/review/delta.ts';
import { review } from '@archlens/core/review/diff.ts';
import { plainChanges } from '@archlens/core/review/plain.ts';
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

test('du code exécuté au premier niveau d’un fichier ajouté ou retiré se voit', async () => {
  const kept = { 'package.json': '{"name":"x"}', 'a.ts': 'export const a = 1;' };
  const config = { 'db.config.ts': "export default registerAs('db', () => ({ host: 'x' }));" };
  const start = { 'main.ts': "import { a } from './a';\nstart(a);" };

  const added = await compare(kept, { ...kept, ...config, ...start });

  assert.deepEqual(seen(added), ['ajouté fichier db.config.ts', 'ajouté fichier main.ts']);
  assert.deepEqual(added.quiet, []);
  assert.deepEqual(seen(await compare({ ...kept, ...config }, kept)), ['retiré fichier db.config.ts']);

  const barrel = await compare(kept, {
    ...kept,
    'index.ts':
      "'use strict';\nimport { a } from './a';\nexport * from './a';\nexport { a };\nexport default a;",
  });

  assert.deepEqual(barrel.touches, []);
  assert.deepEqual(barrel.quiet, [{ path: 'index.ts', why: 'imports et réexports seulement' }]);
});

test('Rust : un impl écrit loin de son type se voit dans son fichier', async () => {
  const crate = (body: string, other = '') => ({
    'Cargo.toml': '[package]\nname="x"',
    'src/lib.rs': 'mod a;\npub struct S;',
    'src/a.rs': `use crate::S;\nimpl S { pub fn go(&self) -> u8 { ${body} } }\n${other}`,
  });

  const parts = (delta: Delta) =>
    delta.touches.filter((touch) => touch.file === 'src/a.rs').flatMap((touch) => touch.parts);

  const changed = await compare(crate('1'), crate('2'));

  assert.deepEqual(seen(changed), ['modifié fichier a.rs', 'modifié struct S']);
  assert.deepEqual(parts(changed), [{ status: 'modifié', text: 'implémentation de S' }]);
  assert.deepEqual(changed.quiet, []);

  // Le type vient d'une autre crate : ce fichier est le seul endroit où le changement peut se lire.
  const foreign = (body: string) => crate('1', `impl Go for Vec<u8> { fn go(&self) -> u8 { ${body} } }`);

  assert.deepEqual(parts(await compare(foreign('1'), foreign('2'))), [
    { status: 'modifié', text: 'implémentation de Vec' },
  ]);

  const comment = await compare(crate('1'), crate('/* un */ 1'));

  assert.deepEqual(comment.touches, []);
  assert.deepEqual(comment.quiet, [{ path: 'src/a.rs', why: 'commentaires, imports ou mise en forme' }]);

  const before = { 'Cargo.toml': '[package]\nname="x"', 'src/lib.rs': 'pub struct S;' };

  assert.deepEqual(seen(await compare(before, crate('1'))), ['ajouté fichier a.rs', 'modifié struct S']);
});

test('Rust : les fichiers de tests sont rangés avec les tests, pas une commande « test »', async () => {
  const kept = { 'Cargo.toml': '[package]\nname="x"', 'src/lib.rs': 'pub struct S;' };

  const delta = await compare(kept, {
    ...kept,
    'src/tests.rs': 'fn aide() {}',
    'src/api_tests.rs': 'fn aide() {}',
    'src/api_test.rs': 'fn aide() {}',
    'src/test.rs': 'pub fn run() {}',
  });

  assert.deepEqual(seen(delta), ['ajouté fonction run']);

  assert.deepEqual(
    delta.quiet.map((quiet) => quiet.why),
    ['test', 'test', 'test'],
  );
});

test('première branche d’un dépôt : la base sans code donne une revue où tout est ajouté', () => {
  const repo = folder({ 'README.md': 'x' });

  const git = (...argumentList: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...argumentList], { cwd: repo });

  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature');
  writeFileSync(path.join(repo, 'a.ts'), 'export class A {}');
  git('add', '.');
  git('commit', '-qm', 'code');

  const result = cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json', '--quiet'], repo);

  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen((JSON.parse(result.out) as View).review!.delta), ['ajouté class A']);

  // Rien à lire dans la branche elle-même : l'erreur reste.
  const empty = cli(['review', '--base', 'feature', '--head', 'main', '--direct', '--quiet'], repo);

  assert.notEqual(empty.code, 0);
  assert.match(empty.err, /Aucun fichier TypeScript, Rust ou Java/);
});

test('une méthode qui change sans changer d’appel montre ses lignes', async () => {
  const notes = async (first: string, second: string) =>
    (await compare({ 'a.ts': first }, { 'a.ts': second })).touches[0].parts[0].notes;

  const body = (test: string, extra = '') =>
    `export function f(age: number) {\n  // ${test}\n  if (${test}) return 1;${extra}\n  return 0;\n}`;

  assert.deepEqual(await notes(body('age >= 18'), body('age < 18')), [
    '− if (age >= 18) return 1;',
    '+ if (age < 18) return 1;',
  ]);

  assert.deepEqual(
    await notes(
      body('age > 1'),
      body('age > 1', '\n  age += 1;\n  age += 2;\n  age += 3;\n  age += 4;\n  age += 5;'),
    ),
    ['+ age += 1;', '+ age += 2;', '+ age += 3;', 'et 2 autres lignes'],
  );

  assert.deepEqual(await notes('export const MAX = 5;', 'export const MAX = 500;'), ['5 → 500']);
});

test('décorateurs : nommés sur les méthodes et les champs, même si autre chose change', async () => {
  const entity = (options: string, extra = '') => ({
    'a.ts': `@Entity() export class U { @Column({ ${options} }) mail!: string; ${extra} }`,
  });

  const [touch] = (await compare(entity('nullable: true'), entity('nullable: false', 'age!: number;')))
    .touches;

  assert.deepEqual(touch.parts, [
    {
      status: 'modifié',
      text: 'mail: string',
      notes: ['+ @Column({ nullable: false })', '− @Column({ nullable: true })'],
    },
    { status: 'ajouté', text: 'age: number' },
  ]);
});

test('une garde retirée est signalée ; déplacée sur la classe, non', async () => {
  const controller = (onClass: string, onMethod: string) => ({
    'package.json': '{"name":"x"}',
    'a.ts': `${onClass} @Controller('a') export class C { ${onMethod} @Get('b') b(): string { return 'x'; } }`,
  });

  const rules = async (first: Files, second: Files) =>
    review(await snapshot(first), await snapshot(second), []).findings.map((finding) => finding.rule);

  const guard = '@UseGuards(AdminGuard)';

  assert.deepEqual(await rules(controller('', guard), controller('', '')), ['GARDE-RETIREE']);
  assert.deepEqual(await rules(controller(guard, ''), controller('', '')), ['GARDE-RETIREE']);
  assert.deepEqual(await rules(controller(guard, ''), controller(guard, '@Public()')), ['GARDE-RETIREE']);
  assert.deepEqual(await rules(controller('', guard), controller(guard, '')), []);
  assert.deepEqual(await rules(controller('', ''), controller('', guard)), []);

  // Une garde globale prend le relais, sauf pour ce qu'on ouvre exprès.
  const everywhere = {
    'm.ts':
      "import { APP_GUARD } from '@nestjs/core';\nexport const p = [{ provide: APP_GUARD, useClass: G }];",
  };

  assert.deepEqual(await rules(controller('', guard), { ...controller('', ''), ...everywhere }), []);

  assert.deepEqual(await rules(controller('', guard), { ...controller('', '@Public()'), ...everywhere }), [
    'GARDE-RETIREE',
  ]);
});

test('dépendances, variables et SQL : ce qui change est nommé, sans valeur secrète', () => {
  const before: Files = {
    'package.json': '{"dependencies":{"a":"1","b":"1"},"devDependencies":{"c":"1"}}',
    'Cargo.toml': '[dependencies]\nx = "1"\ny = { version = "1", features = ["f"] }',
    '.env.example': 'HOST=x\nTOKEN=abc',
    'casse/package.json': '{',
  };

  const after: Files = {
    'package.json': '{"dependencies":{"a":"2","d":"1"},"devDependencies":{"c":"1"}}',
    'Cargo.toml': '[dependencies]\nx = "1"\ny = { version = "1", features = ["f", "g"] }',
    '.env.example': 'TOKEN=def\nPORT=1',
    'casse/package.json': '{}',
    'db/1.sql':
      "-- DROP TABLE no;\nCREATE TABLE teams (\n  id int\n);\nINSERT INTO t VALUES ('a; DROP TABLE no');\nALTER TABLE t\n  DROP COLUMN c;\nDELETE FROM t WHERE id = 1;",
    'db/1.down.sql': 'DROP TABLE teams;',
  };

  const changes = Object.keys(after).map((file): RawChange => ({
    path: file,
    status: file in before ? 'modifié' : 'ajouté',
    added: 1,
    removed: 1,
  }));

  const plain = plainChanges(new DiskTree(folder(before)), new DiskTree(folder(after)), changes);
  const reasons = (file: string) => plain.get(file)?.reasons;

  assert.deepEqual(reasons('package.json'), ['+ dépendance d 1', '− dépendance b 1', '~ dépendance a 1 → 2']);
  assert.deepEqual(reasons('Cargo.toml'), ['~ dépendance y 1 [f] → 1 [f, g]']);
  assert.deepEqual(reasons('.env.example'), ['+ variable PORT', '− variable HOST', '~ variable TOKEN']);
  assert.equal(reasons('casse/package.json'), undefined);

  assert.deepEqual(reasons('db/1.sql'), [
    '+ CREATE TABLE teams',
    "+ INSERT INTO t VALUES ('a; DROP TABLE no')",
    '+ ALTER TABLE t DROP COLUMN c',
    '+ DELETE FROM t WHERE id = 1',
  ]);

  assert.deepEqual(plain.get('db/1.sql')!.losses, [{ text: 'ALTER TABLE t DROP COLUMN c', line: 6 }]);
  assert.deepEqual(plain.get('db/1.down.sql')!.losses, []);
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
