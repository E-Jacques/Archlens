/** Ce que l'interface et l'appli qui l'héberge se disent. */
import type { Address } from '@archlens/forges/registry.ts';

/** Ce qu'on veut regarder. Sans `head`, une branche est la copie de travail. `forge` : l'instance, « gitlab.com ». */
export type Request =
  | { kind: 'depot'; ref?: string }
  | { kind: 'branche'; base: string; head?: string }
  | ({ kind: 'distant' } & Address);

/** Avancement d'une analyse. `step` : 0 repérage, 1 téléchargement, 2 analyse. */
export type Message =
  | { step: number; detail?: string; bytes?: number; title?: string }
  | { id: string }
  | { error: string; kind: string };

export interface FolderBranch {
  name: string;
  remote: boolean;
  current: boolean;
  at: string;
  subject: string;
}
/** Le dossier ouvert par l'application locale. */
export interface Folder {
  name: string;
  root: string;
  /** Ce que l'ouverture rapide va montrer, en une phrase. */
  why: string;
  branch?: string;
  /** Branche principale, si elle existe. */
  base?: string;
  /** Ce que l'ouverture rapide lance. */
  request: Request;
  branches: FolderBranch[];
  /** Le dépôt distant, s'il est chez une forge connue. */
  remote?: Address;
}

/** Posé dans la page d'analyse par l'application locale. */
export interface LocalHost {
  request: Request;
}
