import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FORMAT } from '@archlens/core/remarks.ts';
import { UserError } from '@archlens/core/source/tree.ts';

const NON_FILE_NAME = /[^\p{L}\d._-]+/gu;
const OUTER_DOTS_OR_DASHES = /^[.-]+|[.-]+$/g;

/** Écrit les remarques dans `.archlens/remarques/<branche>.json`, un dossier que git ignore. Rend le chemin depuis la racine. */
export function saveRemarks(root: string, text: string): string {
  let x: { format?: string; branche?: string } | undefined;

  try {
    x = JSON.parse(text);
  } catch {
    /* dit juste après */
  }

  if (x?.format !== FORMAT) throw new UserError('Ce ne sont pas des remarques d’archlens.');

  const name =
    (x.branche ?? '').replace(NON_FILE_NAME, '-').replace(OUTER_DOTS_OR_DASHES, '').slice(0, 100) || 'depot';

  const dir = path.join(root, '.archlens');

  mkdirSync(path.join(dir, 'remarques'), { recursive: true });
  if (!existsSync(path.join(dir, '.gitignore'))) writeFileSync(path.join(dir, '.gitignore'), '*\n');
  writeFileSync(path.join(dir, 'remarques', `${name}.json`), text);

  return `.archlens/remarques/${name}.json`;
}
