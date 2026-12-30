// Construit l'interface : page.js (l'analyse), home.js (l'accueil local), mermaid.js et style.css.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const here = import.meta.dirname;
const require = createRequire(import.meta.url);

export const DIST = path.join(here, 'dist');
/** Réglages communs à tout ce qui tourne dans une page, repris par l'app mobile. */
export const browser = {
  bundle: true,
  minify: true,
  platform: 'browser',
  target: 'chrome116',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  logLevel: 'warning',
};

const font = () => {
  const data = readFileSync(
    require.resolve('@fontsource-variable/albert-sans/files/albert-sans-latin-wght-normal.woff2'),
  ).toString('base64');

  return `/* Albert Sans, Copyright 2021 The Albert Sans Project Authors (https://github.com/usted/Albert-Sans), SIL Open Font License 1.1, https://openfontlicense.org */
@font-face{font-family:"Albert Sans";font-weight:100 900;font-display:block;src:url(data:font/woff2;base64,${data}) format("woff2")}
`;
};

/** Mermaid, et dagre (MIT) qui place le diagramme de classes d'une branche. */
const mermaid = () =>
  `${readFileSync(require.resolve('mermaid/dist/mermaid.min.js'), 'utf8')}\n;/* dagre, Copyright (c) 2012-2014 Chris Pettitt, MIT License, https://opensource.org/license/mit */\n${readFileSync(path.join(path.dirname(require.resolve('@dagrejs/dagre')), 'dagre.min.js'), 'utf8').replace(/\/\/# sourceMappingURL.*/, '')}`;

export async function buildUi() {
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  const src = (f) => path.join(here, 'src', f);

  await build({
    ...browser,
    entryPoints: [src('page/main.tsx')],
    outfile: path.join(DIST, 'page.js'),
    format: 'iife',
  });

  await build({
    ...browser,
    entryPoints: [src('home/local.ts')],
    outfile: path.join(DIST, 'home.js'),
    format: 'esm',
  });

  writeFileSync(path.join(DIST, 'mermaid.js'), mermaid());
  // Les règles de l'accueil ne valent que pour lui : la page d'analyse a les mêmes noms de classes.
  writeFileSync(path.join(DIST, 'style.css'), font() + readFileSync(src('style.css'), 'utf8'));
  writeFileSync(path.join(DIST, 'home.css'), readFileSync(src('home.css'), 'utf8'));
}

if (process.argv[1] === import.meta.filename) await buildUi();
