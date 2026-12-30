// Assemble la partie web de l'app : l'accueil, la page d'archlens et le moteur d'analyse.
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { browser, buildUi, DIST } from '../../packages/ui/build.mjs';

const here = import.meta.dirname;
const out = path.join(here, 'www');
const require = createRequire(import.meta.url);
const web = (f) => path.join(here, 'web', f);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await buildUi();
for (const f of ['page.js', 'mermaid.js', 'style.css', 'home.css'])
  copyFileSync(path.join(DIST, f), path.join(out, f));
for (const f of ['index.html', 'revue.html', 'theme.js']) copyFileSync(web(f), path.join(out, f));
await build({ ...browser, entryPoints: [web('home.ts'), web('open.ts')], outdir: out, format: 'esm' });

await build({
  ...browser,
  entryPoints: [web('engine.ts')],
  outfile: path.join(out, 'engine.js'),
  format: 'iife',
  keepNames: true,
  external: ['fs/promises', 'module'],
  define: { 'import.meta.url': '""' },
  logOverride: { 'empty-import-meta': 'silent' },
});

copyFileSync(require.resolve('web-tree-sitter/web-tree-sitter.wasm'), path.join(out, 'web-tree-sitter.wasm'));
for (const [pkg, g] of [
  ['java', 'java'],
  ['rust', 'rust'],
  ['typescript', 'typescript'],
  ['typescript', 'tsx'],
])
  copyFileSync(
    require.resolve(`tree-sitter-${pkg}/tree-sitter-${g}.wasm`),
    path.join(out, `tree-sitter-${g}.wasm`),
  );

const assets = path.join(here, 'android/app/src/main/assets');

rmSync(assets, { recursive: true, force: true });
cpSync(out, assets, { recursive: true });
