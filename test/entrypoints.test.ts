import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audit } from '@archlens/core/review/audit.ts';
import { sequenceViews, type StepNode } from '@archlens/core/review/sequences.ts';
import { snapshot } from './helpers.ts';

const packageJson = (name: string, more: object = {}) => JSON.stringify({ name, ...more });

const calls = (node: StepNode): string[] =>
  'frame' in node
    ? node.parts.flatMap((part) => part.body.flatMap(calls))
    : [node.text, ...node.body.flatMap(calls)];

test('un serveur Node écrit à la main : ses routes, et ce que fait chacune', async () => {
  const analysis = await snapshot({
    'package.json': packageJson('root', { workspaces: ['web', 'server'] }),
    'server/package.json': packageJson('server'),
    'web/package.json': packageJson('web'),
    'server/src/store.ts':
      'export function load() { return 1; }\nexport function save(x: string) { return x; }',
    'server/src/main.ts': `import { createServer } from 'node:http';
import { load, save } from './store.ts';
export function serve() {
  const folder = () => ({ n: load() });
  async function handle(q, r) {
    const url = new URL(q.url, 'http://localhost');
    const route = \`\${q.method} \${url.pathname}\`;
    if (url.pathname === '/' && url.searchParams.has('key')) return r.end('key');
    if (route === 'GET /') return r.end('home');
    if (route === 'GET /api/folder') return r.end(JSON.stringify(folder()));
    if (route === 'POST /api/notes') { save('x'); return r.end(); }
    const v = /^GET \\/view\\/([0-9a-f]{16})$/.exec(route)?.[1];
    if (v) return r.end(v);
    if (q.method === 'GET' && url.pathname.startsWith('/files/')) return r.end();
    if (route !== 'GET /nope') r.end();
  }
  createServer((q, r) => { handle(q, r); });
}`,
    'web/src/host.ts': `export function local() {
  const post = async <T>(to: string, body: unknown): Promise<T> => { const r = await fetch(to, { method: 'POST', body: JSON.stringify(body) }); return r.json(); };
  return { save: async (text: string) => (await post<{ path: string }>('/api/notes', { text })).path, open: () => fetch('/api/folder') };
}`,
  });

  assert.deepEqual(
    analysis.interfaces
      .filter((point) => point.role === 'server')
      .map((point) => point.label)
      .sort(),
    ['GET /', 'GET /api/folder', 'GET /files/*', 'GET /view/{}', 'POST /api/notes'],
  );

  assert.deepEqual(
    analysis.interfaces
      .filter((point) => point.role === 'client')
      .map((point) => point.label)
      .sort(),
    ['GET /api/folder', 'POST /api/notes'],
  );

  assert.deepEqual(
    analysis.links
      .filter((link) => link.kind === 'http')
      .map((link) => `${link.from}>${link.to} ${link.label}`)
      .sort(),
    ['web>server GET /api/folder', 'web>server POST /api/notes'],
  );

  const of = (label: string) =>
    calls(sequenceViews(analysis).find((sequence) => sequence.label === label)!.call);

  assert.deepEqual(of('GET /api/folder'), ['GET /api/folder', 'load()']);
  assert.deepEqual(of('POST /api/notes'), ['POST /api/notes', 'save(x)']);
});

test('une page et le serveur qui la livre ne forment pas un cycle', async () => {
  const analysis = await snapshot({
    'package.json': packageJson('root', { workspaces: ['web', 'server'] }),
    'server/package.json': packageJson('server', { dependencies: { web: '*' } }),
    'web/package.json': packageJson('web'),
    'server/src/main.ts': `import { createServer } from 'node:http';\nimport { page } from 'web/src/page.ts';\ncreateServer((q, r) => { if (q.method === 'GET' && q.url === '/api/folder') r.end(page()); });`,
    'web/src/page.ts': `export const page = () => 'x';\nexport const load = () => fetch('/api/folder');`,
  });

  assert.equal(analysis.links.filter((link) => link.kind === 'http').length, 1);
  assert.deepEqual(analysis.projectCycles, []);
});

test('les commandes d’un terminal et de VS Code sont des points d’entrée', async () => {
  const analysis = await snapshot({
    'package.json': packageJson('root', { workspaces: ['cli', 'ext', 'tool'] }),
    'cli/package.json': packageJson('@a/cli', { bin: { lens: 'x.js' } }),
    'tool/package.json': packageJson('tool'),
    'ext/package.json': packageJson('ext', {
      contributes: { commands: [{ command: 'lens.read', title: 'Lire' }] },
    }),
    'cli/src/work.ts': 'export function build() { return 1; }\nexport function open() { return 2; }',
    'cli/src/cli.ts': `import { parseArgs } from 'node:util';
import { build, open } from './work.ts';
function main(argv: string[]) {
  const [cmd] = parseArgs({ args: argv }).positionals;
  const start = () => open();
  if (!cmd) return start();
  switch (cmd) { case 'build': return build(); }
}`,
    'tool/src/main.ts': `import { Command } from 'commander';\nfunction run() { return 1; }\nconst program = new Command();\nprogram.command('go <dir>').description('x').action(run);`,
    'ext/src/main.ts': `import * as vscode from 'vscode';
const table = { async read(root: string) { show(root); }, write: (root: string) => show(root) };
export function show(x: string) { return x; }
export function activate() { for (const [name, run] of Object.entries(table)) vscode.commands.registerCommand(\`lens.\${name}\`, () => run('.')); vscode.commands.registerCommand('lens.other', () => show('.')); }`,
  });

  const sequences = sequenceViews(analysis).filter((sequence) => sequence.kind === 'commande');

  assert.deepEqual(sequences.map((sequence) => sequence.label).sort(), [
    'Lire',
    'lens',
    'lens build',
    'lens.other',
    'lens.write',
    'tool go',
  ]);

  assert.deepEqual(calls(sequences.find((sequence) => sequence.label === 'lens')!.call), ['lens', 'open()']);

  assert.deepEqual(calls(sequences.find((sequence) => sequence.label === 'lens build')!.call), [
    'lens build',
    'build()',
  ]);
});

test('src et src/lib : deux dossiers, et pas de cycle dû au seul fichier d’entrée', async () => {
  const analysis = await snapshot({
    'package.json': packageJson('ui'),
    'src/main.ts': "import { page } from './page/page.ts';\npage();",
    'src/model.ts': 'export interface Row { id: string }',
    'src/page/page.ts':
      "import type { Row } from '../model.ts';\nimport { text } from '../lib/text.ts';\nexport const page = (r?: Row) => text(r);",
    'src/lib/text.ts': 'export const text = (x: unknown) => String(x);',
  });

  assert.deepEqual(analysis.modules.map((module) => module.name).sort(), ['lib', 'page', 'src']);
  assert.deepEqual(analysis.moduleCycles, []);
});

test('les lignes d’une classe ne sont comptées qu’une fois', async () => {
  const body = Array.from(
    { length: 80 },
    (_, index) => `  m${index % 5}_${index}() {\n    return ${index};\n  }`,
  ).join('\n');

  const analysis = await snapshot({
    'package.json': packageJson('a'),
    'src/big.ts': `export class Big {\n  readonly seen = new Map<string, number>();\n${body}\n}`,
  });

  assert.equal(analysis.metrics[analysis.types[0].id].lines, 243);
  assert.ok(!audit(analysis).some((finding) => finding.detail.includes('lignes')));
});
