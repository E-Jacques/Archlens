import { globToPattern } from './analysis/projects.ts';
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
  const source = tree.readAll([file]).get(file);

  if (source === undefined) return DEFAULTS;
  let settings: any;

  try {
    settings = JSON.parse(source);
  } catch (error) {
    throw new UserError(`${file} n'est pas un JSON valide : ${(error as Error).message}`);
  }

  const unknown = Object.keys(settings).filter(
    (key) => !['$schema', 'exclude', 'forbidden', 'reference', 'thresholds'].includes(key),
  );

  if (unknown.length) throw new UserError(`${file} : clé(s) inconnue(s) ${unknown.join(', ')}.`);
  for (const rule of settings.forbidden ?? [])
    if (typeof rule.from !== 'string' || typeof rule.to !== 'string')
      throw new UserError(`${file} : chaque règle « forbidden » doit avoir « from » et « to ».`);

  return { ...DEFAULTS, ...settings, thresholds: { ...DEFAULTS.thresholds, ...settings.thresholds } };
}

export const excludes = (config: Config, extra: string[] = []): RegExp[] =>
  [...config.exclude, ...extra].map(globToPattern);
