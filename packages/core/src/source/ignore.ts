import { escapeAll } from '../text.ts';
import * as P from '../posix.ts';

const NEW_LINE = /\r?\n/;
const TRAILING_SLASH = /\/$/;
const LEADING_SLASH = /^\//;
const GLOB_SPECIAL = /[.+^${}()|\\]/g;
const GLOB_WILDCARD = /\*\*\/|\*\*|\*|\?/g;
const NEVER = /^\b$/;

/** Règles des `.gitignore` du dépôt (chemin → contenu) : dit si git écarte ce dossier. La dernière règle qui convient l'emporte. */
export function gitignore(files: Map<string, string>): (dir: string) => boolean {
  const rules = [...files]
    .sort((a, b) => a[0].length - b[0].length)
    .flatMap(([file, src]) =>
      src
        .split(NEW_LINE)
        .filter((l) => l.trim() && !l.startsWith('#'))
        .map((l) => {
          let g = l.trim();
          const keep = g.startsWith('!');

          if (keep) g = g.slice(1);
          g = g.replace(TRAILING_SLASH, '');
          const anchored = g.includes('/');

          g = g.replace(LEADING_SLASH, '');

          const re = escapeAll(g, GLOB_SPECIAL).replace(GLOB_WILDCARD, (m) =>
            m === '**/' ? '(?:.*/)?' : m === '**' ? '.*' : m === '*' ? '[^/]*' : '[^/]',
          );

          let test: RegExp;

          try {
            test = new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}$`);
          } catch {
            test = NEVER;
          }

          return { at: P.dirname(file), keep, test };
        }),
    );

  const hit = (p: string) =>
    rules.reduce((on, r) => {
      const rel = r.at === '.' ? p : p.startsWith(`${r.at}/`) ? p.slice(r.at.length + 1) : undefined;

      return rel !== undefined && r.test.test(rel) ? !r.keep : on;
    }, false);

  // Un dossier écarté emporte tout ce qu'il contient.
  return (dir) => dir.split('/').some((_, i, s) => hit(s.slice(0, i + 1).join('/')));
}
