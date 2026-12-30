// Construit l'extension : l'hôte (extension.cjs), l'analyse dans son propre processus (worker.mjs), l'interface et les grammaires.
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { buildUi, DIST } from '../../packages/ui/build.mjs';

const here = import.meta.dirname;
const out = path.join(here, 'dist');
const require = createRequire(path.join(here, '../../packages/node/src/grammars.ts'));

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, 'grammaires'), { recursive: true });
await buildUi();
cpSync(DIST, path.join(out, 'ui'), { recursive: true });
for (const [pack, g] of [
  ['java', 'java'],
  ['rust', 'rust'],
  ['typescript', 'typescript'],
  ['typescript', 'tsx'],
])
  copyFileSync(
    require.resolve(`tree-sitter-${pack}/tree-sitter-${g}.wasm`),
    path.join(out, 'grammaires', `${g}.wasm`),
  );

copyFileSync(
  createRequire(path.join(here, '../../packages/core/src/index.ts')).resolve(
    'web-tree-sitter/web-tree-sitter.wasm',
  ),
  path.join(out, 'grammaires', 'web-tree-sitter.wasm'),
);

const node = { bundle: true, platform: 'node', target: 'node22', logLevel: 'warning', minify: true };

await build({
  ...node,
  entryPoints: [path.join(here, 'src/extension.ts')],
  outfile: path.join(out, 'extension.cjs'),
  format: 'cjs',
  external: ['vscode'],
});

await build({
  ...node,
  entryPoints: [path.join(here, 'src/worker.ts')],
  outfile: path.join(out, 'worker.mjs'),
  format: 'esm',
  banner: { js: "import{createRequire as __r}from'node:module';const require=__r(import.meta.url);" },
});
