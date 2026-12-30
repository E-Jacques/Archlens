import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeMarkdown } from '@archlens/core/report/markdown.ts';
import { patternDiagram } from '@archlens/core/mermaid/export.ts';
import { review } from '@archlens/core/review/diff.ts';
import type { Snapshot } from '@archlens/core/model.ts';
import { snapshot } from './helpers.ts';

const get = (analysis: Snapshot, pattern: string) =>
  analysis.patterns.filter((otherPattern) => otherPattern.pattern === pattern);

const roles = (analysis: Snapshot, pattern: string, role: string) =>
  get(analysis, pattern)[0]
    ?.roles.filter((otherRole) => otherRole.role === role)
    .map((role) => role.name)
    .sort();

const TREE = 'export interface Tree { list(): string[] }\n';
const TWO = `${TREE}export class Disk implements Tree { list() { return ['a']; } }\nexport class Git implements Tree { list() { return ['b']; } }\n`;

test('Strategy : une simple fonction suffit comme contexte', async () => {
  const analysis = await snapshot({
    'a.ts': `${TWO}export function count(tree: Tree) { return tree.list().length; }`,
  });

  assert.deepEqual(roles(analysis, 'Strategy', 'Stratégie concrète'), ['Disk', 'Git']);
  assert.deepEqual(roles(analysis, 'Strategy', 'Contexte'), ['count']);
  assert.equal(get(analysis, 'Strategy')[0].missing, undefined);
  assert.match(patternDiagram(analysis, get(analysis, 'Strategy')[0]), /count<br\/>Contexte/);
});

test('Strategy : les variantes peuvent être des objets, seuls ou dans une table', async () => {
  const analysis = await snapshot({
    'a.ts': `${TREE}export const disk: Tree = { list() { return ['a']; } };\nexport const git = { list: () => ['b'] } satisfies Tree;\nexport function count(tree: Tree) { return tree.list().length; }`,
    'b.ts': `export interface Rule { check(x: string): boolean }\nconst RULES: Rule[] = [{ check: (x) => x === 'a' }, { check(x) { return x === 'b'; } }];\nexport const all = (x: string) => { for (const r of RULES) if (!r.check(x)) return false; return true; };`,
  });

  assert.deepEqual(
    get(analysis, 'Strategy')
      .map((pattern) => pattern.subject)
      .sort(),
    ['Rule', 'Tree'],
  );
});

test('Strategy : ni une seule variante, ni un contrat que personne n’appelle, ni de simples données', async () => {
  const analysis = await snapshot({
    'a.ts': `${TREE}export class Disk implements Tree { list() { return ['a']; } }\nexport function count(tree: Tree) { return tree.list().length; }`,
    'b.ts':
      'export interface Job { run(): void }\nexport class A implements Job { run() {} }\nexport class B implements Job { run() {} }',
    'c.ts':
      'export interface Row { id: string; label: string }\nexport const one: Row = { id: "1", label: "a" };\nexport const two: Row = { id: "2", label: "b" };\nexport const show = (r: Row) => r.label;',
  });

  assert.deepEqual(get(analysis, 'Strategy'), []);
});

test('un double de test ne compte pas : c’est une piste, avec ce qui manque', async () => {
  const analysis = await snapshot({
    'a.ts': `${TREE}export class Disk implements Tree { list() { return ['a']; } }\nexport class FakeTree implements Tree { list() { return []; } }\nexport function count(tree: Tree) { return tree.list().length; }`,
  });

  const [pattern] = get(analysis, 'Strategy');

  assert.equal(pattern.confidence, 'faible');
  assert.match(pattern.missing!.join(), /deuxième vraie variante.*FakeTree/);
  const markdown = analyzeMarkdown(analysis, []);

  assert.match(markdown, /## Pistes/);
  assert.doesNotMatch(markdown, /## Patterns/);
  // Une piste ne compte pas comme un pattern apparu.
  assert.deepEqual(review(await snapshot({ 'a.ts': TREE }), analysis, []).patterns.added, []);
});

const KIT = (choose: string) => ({
  'ports.ts':
    'export interface Router { find(): string }\nexport interface View { read(): string }\nexport interface Kit { router: Router; view: View }',
  'red.ts':
    "import type { Router, View } from './ports.ts';\nexport const redRouter: Router = { find: () => 'r' };\nexport const redView: View = { read: () => 'r' };",
  'blue.ts':
    "import type { Router, View } from './ports.ts';\nexport const blueRouter: Router = { find: () => 'b' };\nexport const blueView: View = { read: () => 'b' };",
  'main.ts': `import type { Kit } from './ports.ts';\nimport { redRouter, redView } from './red.ts';\nimport { blueRouter, blueView } from './blue.ts';\nconst KITS: { on: boolean; kit: Kit }[] = [{ on: true, kit: { router: redRouter, view: redView } }, { on: false, kit: { router: blueRouter, view: blueView } }];\n${choose}`,
});

test('Abstract Factory : deux familles d’objets, et l’endroit qui choisit', async () => {
  const analysis = await snapshot(
    KIT(
      'export function start() { for (const { on, kit } of KITS) { if (!on) continue; draw(kit); } }\nfunction draw({ router, view }: Kit) { return router.find() + view.read(); }',
    ),
  );

  assert.equal(get(analysis, 'Abstract Factory')[0].subject, 'Kit');
  assert.deepEqual(roles(analysis, 'Abstract Factory', 'Famille'), ['blue', 'red']);
  assert.deepEqual(roles(analysis, 'Abstract Factory', 'Choix de la famille'), ['start']);
  assert.equal(get(analysis, 'Abstract Factory')[0].missing, undefined);
  assert.deepEqual(get(analysis, 'Strategy'), [], 'ses pièces ne sont pas répétées en Strategy');
});

test('Abstract Factory : sans endroit qui choisit, une piste', async () => {
  const analysis = await snapshot(KIT(''));

  assert.match(get(analysis, 'Abstract Factory')[0].missing!.join(), /choisit la famille/);
});

const FRONT = (caller: string) => ({
  'package.json': JSON.stringify({ name: 'root', workspaces: ['lib', 'app'] }),
  'lib/package.json': JSON.stringify({ name: 'lib' }),
  'app/package.json': JSON.stringify({ name: 'app', dependencies: { lib: '*' } }),
  'lib/src/read/a.ts': 'export function read() { return 1; }',
  'lib/src/check/b.ts': 'export function check(x: number) { return x; }',
  'lib/src/write/c.ts': 'export function write(x: number) { return x; }',
  'lib/src/all.ts':
    "import { read } from './read/a.ts';\nimport { check } from './check/b.ts';\nimport { write } from './write/c.ts';\nexport function all() { const x = read(); check(x); return write(x); }",
  'app/src/main.ts': caller,
});

test('Facade : trois dossiers coordonnés, appelée par un autre module', async () => {
  const analysis = await snapshot(
    FRONT("import { all } from 'lib/src/all.ts';\nexport function main() { all(); }"),
  );

  const [pattern] = get(analysis, 'Facade');

  assert.equal(pattern.subject, 'all');
  assert.equal(pattern.missing, undefined);
  assert.deepEqual(roles(analysis, 'Facade', 'Sous-système'), ['check', 'read', 'write']);
});

test('Facade : contournée, c’est une piste ; sans appelant extérieur, rien', async () => {
  const analysis = await snapshot(
    FRONT(
      "import { all } from 'lib/src/all.ts';\nimport { read } from 'lib/src/read/a.ts';\nexport function main() { read(); all(); }",
    ),
  );

  assert.match(get(analysis, 'Facade')[0].missing!.join(), /directement par read/);
  assert.deepEqual(get(await snapshot(FRONT('export const x = 1;')), 'Facade'), []);
});

test('Proxy : il faut un contrôle ajouté', async () => {
  const base =
    'export interface Store { get(k: string): string }\nexport class DiskStore implements Store { get(k: string) { return k; } }\n';

  const analysis = await snapshot({
    'a.ts': `${base}export class Kept implements Store { private seen = new Map<string, string>(); constructor(private inner: DiskStore) {} get(k: string) { const x = this.seen.get(k); if (x) return x; const v = this.inner.get(k); this.seen.set(k, v); return v; } }`,
  });

  assert.equal(get(analysis, 'Proxy')[0].variant, 'cache');
  assert.equal(get(analysis, 'Proxy')[0].missing, undefined);

  const otherAnalysis = await snapshot({
    'a.ts': `${base}export class Relay implements Store { constructor(private inner: DiskStore) {} get(k: string) { return this.inner.get(k); } }`,
  });

  assert.match(get(otherAnalysis, 'Proxy')[0].missing!.join(), /contrôle ajouté/);
});
