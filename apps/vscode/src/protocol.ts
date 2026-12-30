/** Ce que l'extension demande au processus d'analyse, et ce qu'il répond. */
import type { Remark } from '@archlens/core/remarks.ts';
import type { Folder, Request } from '@archlens/ui/protocol.ts';

export type Ask = { root: string; token?: string } & (
  { kind: 'dossier' } | { kind: 'analyse'; request: Request; boot: string; to: string }
);
export type Answer =
  { detail: string } | { folder: Folder } | { title: string } | { error: string; jeton?: boolean };
/** Ce que la page demande à l'extension. */
export type FromPage =
  | { open: { file: string; line: number } }
  | { save: { name: string; text: string } }
  | { remarks: string; ask: number }
  | { publish: Remark[]; sha?: string; ask: number }
  | { again: true }
  | { home: true };
