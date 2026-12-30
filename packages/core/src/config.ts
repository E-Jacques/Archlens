import { globToRe } from './analysis/projects.ts';
import { UserError, type SourceTree } from './source/tree.ts';

/** `archlens.json`, facultatif, à la racine analysée. */
export interface Config {
  /** Globs de fichiers à ignorer. */
  exclude: string[];
  /** Dépendances interdites entre modules ou packages (`*` accepte tout). */
  forbidden: { from: string; to: string; reason?: string }[];
  /** Diagramme Mermaid décrivant l'architecture cible. */
  reference?: string;
  thresholds: { methods: number; lines: number; fanOut: number };
}

export const DEFAULTS: Config = {
  exclude: [],
  forbidden: [],
  thresholds: { methods: 25, lines: 600, fanOut: 20 },
};

export function loadConfig(tree: SourceTree, file = 'archlens.json'): Config {
  const src = tree.readAll([file]).get(file);

  if (src === undefined) return DEFAULTS;
  let j: any;

  try {
    j = JSON.parse(src);
  } catch (e) {
    throw new UserError(`${file} n'est pas un JSON valide : ${(e as Error).message}`);
  }

  const unknown = Object.keys(j).filter(
    (k) => !['$schema', 'exclude', 'forbidden', 'reference', 'thresholds'].includes(k),
  );

  if (unknown.length) throw new UserError(`${file} : clé(s) inconnue(s) ${unknown.join(', ')}.`);
  for (const r of j.forbidden ?? [])
    if (typeof r.from !== 'string' || typeof r.to !== 'string')
      throw new UserError(`${file} : chaque règle « forbidden » doit avoir « from » et « to ».`);

  return { ...DEFAULTS, ...j, thresholds: { ...DEFAULTS.thresholds, ...j.thresholds } };
}

export const excludes = (c: Config, extra: string[] = []): RegExp[] => [...c.exclude, ...extra].map(globToRe);
