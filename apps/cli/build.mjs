// Construit la commande `archlens` : un fichier, et l'interface à côté.
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { buildUi, DIST } from '../../packages/ui/build.mjs';

const here = import.meta.dirname;
const out = path.join(here, 'dist');

rmSync(out, { recursive: true, force: true });
await buildUi();

// Le code du dépôt est assemblé ; les paquets npm restent des dépendances ordinaires.
const inside = {
  name: 'paquets',
  setup: (b) =>
    b.onResolve({ filter: /^[^./]/ }, (a) =>
      a.kind === 'entry-point' || a.path.startsWith('@archlens/')
        ? undefined
        : { path: a.path, external: true },
    ),
};

await build({
  entryPoints: [path.join(here, 'src/cli.ts')],
  outfile: path.join(out, 'cli.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
  plugins: [inside],
});

cpSync(DIST, path.join(out, 'ui'), { recursive: true });
