/** Arborescence de fichiers en lecture seule : disque, ref git ou archive, sans jamais toucher au checkout. */
export interface SourceTree {
  label: string;
  root: string;
  list(): string[];
  /** Contenus des chemins demandés ; les fichiers illisibles sont absents de la Map. */
  readAll(paths: string[]): Map<string, string>;
}

export class UserError extends Error {}

export const MAX_FILE = 1_500_000;
export const ALWAYS_SKIP = /(^|\/)(node_modules|\.git|target|dist)(\/|$)/;

/** Un fichier changé entre deux versions, tel que git ou une forge le rapporte. */
export interface RawChange {
  path: string;
  from?: string;
  status: 'ajouté' | 'supprimé' | 'modifié' | 'déplacé';
  added: number;
  removed: number;
}
