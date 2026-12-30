import { STORED } from './lib/keys.ts';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { View } from '@archlens/core/report/view.ts';
import { UserError } from '@archlens/core/source/tree.ts';
import type { LocalHost } from './protocol.ts';

const SCRIPT_END = /<\/(script)/gi;
const COMMENT_START = /<!--/g;
const LESS_THAN = /</g;
const LINE_SEPARATOR = /\u2028/g;
const PARAGRAPH_SEPARATOR = /\u2029/g;
const MARKUP_CHARACTER = /[<&]/g;

// Dans l'appli publiée, l'interface est à côté du programme ; dans le dépôt, elle est dans packages/ui/dist.
const PAGE_FOLDER = ['./ui/', '../dist/']
  .map((folder) => new URL(folder, import.meta.url))
  .find((url) => existsSync(new URL('page.js', url)));

const cache = new Map<string, string>();

/** Un fichier de l'interface construite : page.js, home.js, mermaid.js, style.css ou home.css. */
export function asset(name: 'page.js' | 'home.js' | 'mermaid.js' | 'style.css' | 'home.css'): string {
  if (!PAGE_FOLDER) throw new UserError('L’interface n’est pas construite. Lancez « npm run build:ui ».');
  let text = cache.get(name);

  if (text === undefined)
    cache.set(name, (text = readFileSync(fileURLToPath(new URL(name, PAGE_FOLDER)), 'utf8')));

  return text;
}

/** Neutralise toute fermeture de balise présente dans du JS ou du JSON incorporé. */
const inScript = (text: string) => text.replace(SCRIPT_END, '<\\/$1').replace(COMMENT_START, '<\\!--');

const inJson = (error: unknown) =>
  JSON.stringify(error)
    .replace(LESS_THAN, '\\u003c')
    .replace(LINE_SEPARATOR, '\\u2028')
    .replace(PARAGRAPH_SEPARATOR, '\\u2029');

const HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">`;
const THEME = `<script>try{var t=localStorage.getItem("${STORED.theme}");if(t)document.documentElement.dataset.theme=t}catch(e){}</script>`;

/** Page autonome : tout est incorporé, aucun accès réseau à l'ouverture. `local` : la page est servie par l'application. */
export function html(
  view: View,
  { local, boot }: { local?: LocalHost; /** Script de l'hôte, exécuté avant la page. */ boot?: string } = {},
): string {
  const title =
    view.mode === 'review'
      ? `Revue ${view.head} → ${view.base} · ${view.repo}`
      : `Architecture · ${view.repo}`;

  return `<!DOCTYPE html>
<html lang="fr"><head>${HEAD}
<title>${title.replace(MARKUP_CHARACTER, (character) => (character === '<' ? '&lt;' : '&amp;'))}</title>
${THEME}
<style>${asset('style.css')}</style></head>
<body><div id="app"></div>
<script type="application/json" id="data">${inJson(view)}</script>${local ? `\n<script type="application/json" id="local">${inJson(local)}</script>` : ''}${boot ? `\n<script>${inScript(boot)}</script>` : ''}
<script>${inScript(asset('mermaid.js'))}</script>
<script>${inScript(asset('page.js'))}</script>
</body></html>
`;
}

/** L'accueil, dont les fichiers sont servis à côté. */
export const homeHtml = (): string => `<!DOCTYPE html>
<html lang="fr"><head>${HEAD}
<title>archlens</title>
${THEME}
<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="home.css"></head>
<body><div id="app"></div><script type="module" src="home.js"></script></body></html>
`;
