import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audit } from '@archlens/core/review/audit.ts';
import { sequenceViews, type StepNode } from '@archlens/core/review/sequences.ts';
import { snap } from './helpers.ts';

const pkg = (name: string, more: object = {}) => JSON.stringify({ name, ...more });

const calls = (n: StepNode): string[] =>
  'frame' in n ? n.parts.flatMap((p) => p.body.flatMap(calls)) : [n.text, ...n.body.flatMap(calls)];

test('un serveur Node écrit à la main : ses routes, et ce que fait chacune', async () => {
  const s = await snap({
    'package.json': pkg('root', { workspaces: ['web', 'server'] }),
    'server/package.json': pkg('server'),
    'web/package.json': pkg('web'),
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
    s.interfaces
      .filter((i) => i.role === 'server')
      .map((i) => i.label)
      .sort(),
    ['GET /', 'GET /api/folder', 'GET /files/*', 'GET /view/{}', 'POST /api/notes'],
  );

  assert.deepEqual(
    s.interfaces
      .filter((i) => i.role === 'client')
      .map((i) => i.label)
      .sort(),
    ['GET /api/folder', 'POST /api/notes'],
  );

  assert.deepEqual(
    s.links
      .filter((l) => l.kind === 'http')
      .map((l) => `${l.from}>${l.to} ${l.label}`)
      .sort(),
    ['web>server GET /api/folder', 'web>server POST /api/notes'],
  );

  const of = (label: string) => calls(sequenceViews(s).find((q) => q.label === label)!.call);

  assert.deepEqual(of('GET /api/folder'), ['GET /api/folder', 'load()']);
  assert.deepEqual(of('POST /api/notes'), ['POST /api/notes', 'save(x)']);
});

test('une page et le serveur qui la livre ne forment pas un cycle', async () => {
  const s = await snap({
    'package.json': pkg('root', { workspaces: ['web', 'server'] }),
    'server/package.json': pkg('server', { dependencies: { web: '*' } }),
    'web/package.json': pkg('web'),
    'server/src/main.ts': `import { createServer } from 'node:http';\nimport { page } from 'web/src/page.ts';\ncreateServer((q, r) => { if (q.method === 'GET' && q.url === '/api/folder') r.end(page()); });`,
    'web/src/page.ts': `export const page = () => 'x';\nexport const load = () => fetch('/api/folder');`,
  });

  assert.equal(s.links.filter((l) => l.kind === 'http').length, 1);
  assert.deepEqual(s.projectCycles, []);
});

test('les commandes d’un terminal et de VS Code sont des points d’entrée', async () => {
  const s = await snap({
    'package.json': pkg('root', { workspaces: ['cli', 'ext', 'tool'] }),
    'cli/package.json': pkg('@a/cli', { bin: { lens: 'x.js' } }),
    'tool/package.json': pkg('tool'),
    'ext/package.json': pkg('ext', { contributes: { commands: [{ command: 'lens.read', title: 'Lire' }] } }),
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

  const v = sequenceViews(s).filter((q) => q.kind === 'commande');

  assert.deepEqual(v.map((q) => q.label).sort(), [
    'Lire',
    'lens',
    'lens build',
    'lens.other',
    'lens.write',
    'tool go',
  ]);

  assert.deepEqual(calls(v.find((q) => q.label === 'lens')!.call), ['lens', 'open()']);
  assert.deepEqual(calls(v.find((q) => q.label === 'lens build')!.call), ['lens build', 'build()']);
});

test('src et src/lib : deux dossiers, et pas de cycle dû au seul fichier d’entrée', async () => {
  const s = await snap({
    'package.json': pkg('ui'),
    'src/main.ts': "import { page } from './page/page.ts';\npage();",
    'src/model.ts': 'export interface Row { id: string }',
    'src/page/page.ts':
      "import type { Row } from '../model.ts';\nimport { text } from '../lib/text.ts';\nexport const page = (r?: Row) => text(r);",
    'src/lib/text.ts': 'export const text = (x: unknown) => String(x);',
  });

  assert.deepEqual(s.modules.map((m) => m.name).sort(), ['lib', 'page', 'src']);
  assert.deepEqual(s.moduleCycles, []);
});

test('les lignes d’une classe ne sont comptées qu’une fois', async () => {
  const body = Array.from({ length: 80 }, (_, i) => `  m${i % 5}_${i}() {\n    return ${i};\n  }`).join('\n');

  const s = await snap({
    'package.json': pkg('a'),
    'src/big.ts': `export class Big {\n  readonly seen = new Map<string, number>();\n${body}\n}`,
  });

  assert.equal(s.metrics[s.types[0].id].lines, 243);
  assert.ok(!audit(s).some((f) => f.detail.includes('lignes')));
});
