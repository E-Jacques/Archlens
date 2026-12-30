export type Grammar = 'java' | 'rust' | 'typescript' | 'tsx';
export interface Grammars {
  /** Où lire la grammaire : chemin de fichier ou adresse. */
  wasm(g: Grammar): string;
  /** Options d'initialisation de web-tree-sitter. */
  init?: object;
}
let current: Grammars | undefined;

/** Chaque hôte (Node, WebView, extension) dit une fois où sont les grammaires, avant la première analyse. */
export const setGrammars = (g: Grammars): void => {
  current = g;
};

export function grammars(): Grammars {
  if (!current) throw new Error('Grammaires absentes : appelez setGrammars() avant d’analyser.');

  return current;
}
