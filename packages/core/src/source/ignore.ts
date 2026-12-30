import { escapeAll } from '../text.ts';
import * as posix from '../posix.ts';

const NEW_LINE = /\r?\n/;
const TRAILING_SLASH = /\/$/;
const LEADING_SLASH = /^\//;
const GLOB_SPECIAL = /[.+^${}()|\\]/g;
const GLOB_WILDCARD = /\*\*\/|\*\*|\*|\?/g;
const NEVER = /^\b$/;

/** Règles des `.gitignore` du dépôt (chemin → contenu) : dit si git écarte ce dossier. La dernière règle qui convient l'emporte. */
export function gitignore(files: Map<string, string>): (folder: string) => boolean {
  const rules = [...files]
    .sort((first, second) => first[0].length - second[0].length)
    .flatMap(([file, source]) =>
      source
        .split(NEW_LINE)
        .filter((line) => line.trim() && !line.startsWith('#'))
        .map((line) => {
          let text = line.trim();
          const keep = text.startsWith('!');

          if (keep) text = text.slice(1);
          text = text.replace(TRAILING_SLASH, '');
          const anchored = text.includes('/');

          text = text.replace(LEADING_SLASH, '');

          const pattern = escapeAll(text, GLOB_SPECIAL).replace(GLOB_WILDCARD, (moduleName) =>
            moduleName === '**/'
              ? '(?:.*/)?'
              : moduleName === '**'
                ? '.*'
                : moduleName === '*'
                  ? '[^/]*'
                  : '[^/]',
          );

          let test: RegExp;

          try {
            test = new RegExp(`^${anchored ? '' : '(?:.*/)?'}${pattern}$`);
          } catch {
            test = NEVER;
          }

          return { at: posix.dirname(file), keep, test };
        }),
    );

  return ignoredBy(rules);
}

function ignoredBy(rules: { at: string; keep: boolean; test: RegExp }[]): (folder: string) => boolean {
  const hit = (path: string) =>
    rules.reduce((on, rule) => {
      const relative =
        rule.at === '.' ? path : path.startsWith(`${rule.at}/`) ? path.slice(rule.at.length + 1) : undefined;

      return relative !== undefined && rule.test.test(relative) ? !rule.keep : on;
    }, false);

  // Un dossier écarté emporte tout ce qu'il contient.
  return (folder) =>
    folder.split('/').some((_, index, segments) => hit(segments.slice(0, index + 1).join('/')));
}
