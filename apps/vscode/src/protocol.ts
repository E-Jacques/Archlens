/** Ce que l'extension demande au processus d'analyse, et ce qu'il répond. */
import type { Instance } from '@archlens/forges/forge.ts';
import type { Remark } from '@archlens/core/remarks.ts';
import type { Folder, Request } from '@archlens/ui/protocol.ts';

export type Ask = { root: string; token?: string } & (
  | { kind: 'dossier' }
  | {
      kind: 'analyse';
      request: Request;
      /** La forge à lire, pour un dépôt distant. */ instance?: Instance;
      boot: string;
      to: string;
    }
);
export type Answer =
  | { detail: string }
  | { folder: Folder; /** L'adresse du distant git. */ origin?: string }
  | { title: string }
  | { error: string; jeton?: boolean };
/** Ce que la page demande à l'extension. */
export type FromPage =
  | { open: { file: string; line: number } }
  | { save: { name: string; text: string } }
  | { remarks: string; ask: number }
  | { publish: Remark[]; sha?: string; ask: number }
  | { again: true }
  | { home: true };
