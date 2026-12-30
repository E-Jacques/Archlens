import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FORMAT } from '@archlens/core/remarks.ts';
import { UserError } from '@archlens/core/source/tree.ts';

const NON_FILE_NAME = /[^\p{L}\d._-]+/gu;
const OUTER_DOTS_OR_DASHES = /^[.-]+|[.-]+$/g;

/** Écrit les remarques dans `.archlens/remarques/<branche>.json`, un dossier que git ignore. Rend le chemin depuis la racine. */
export function saveRemarks(root: string, text: string): string {
  let remarksFile: { format?: string; branche?: string } | undefined;

  try {
    remarksFile = JSON.parse(text);
  } catch {
    /* dit juste après */
  }

  if (remarksFile?.format !== FORMAT) throw new UserError('Ce ne sont pas des remarques d’archlens.');

  const name =
    (remarksFile.branche ?? '').replace(NON_FILE_NAME, '-').replace(OUTER_DOTS_OR_DASHES, '').slice(0, 100) ||
    'depot';

  const folder = path.join(root, '.archlens');

  mkdirSync(path.join(folder, 'remarques'), { recursive: true });
  if (!existsSync(path.join(folder, '.gitignore'))) writeFileSync(path.join(folder, '.gitignore'), '*\n');
  writeFileSync(path.join(folder, 'remarques', `${name}.json`), text);

  return `.archlens/remarques/${name}.json`;
}
