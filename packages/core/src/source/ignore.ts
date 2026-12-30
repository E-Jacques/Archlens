import * as P from '../posix.ts';

/** Règles des `.gitignore` du dépôt (chemin → contenu) : dit si git écarte ce dossier. La dernière règle qui convient l'emporte. */
export function gitignore(files: Map<string, string>): (dir: string) => boolean {
  const rules = [...files]
    .sort((a, b) => a[0].length - b[0].length)
    .flatMap(([file, src]) =>
      src
        .split(/\r?\n/)
        .filter((l) => l.trim() && !l.startsWith('#'))
        .map((l) => {
          let g = l.trim();
          const keep = g.startsWith('!');

          if (keep) g = g.slice(1);
          g = g.replace(/\/$/, '');
          const anchored = g.includes('/');

          g = g.replace(/^\//, '');

          const re = g
            .replace(/[.+^${}()|\\]/g, '\\$&')
            .replace(/\*\*\/|\*\*|\*|\?/g, (m) =>
              m === '**/' ? '(?:.*/)?' : m === '**' ? '.*' : m === '*' ? '[^/]*' : '[^/]',
            );

          let test: RegExp;

          try {
            test = new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}$`);
          } catch {
            test = /^\b$/;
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
