import { inspect, type InspectOptions } from '@archlens/core/inspect.ts';
import type { View } from '@archlens/core/report/view.ts';
import { ArchiveTree } from '@archlens/core/source/archive.ts';
import type { RawChange } from '@archlens/core/source/tree.ts';

/** Fichier d'une pull request, tel que l'API GitHub le décrit. */
export interface GitHubFile {
  filename: string;
  status: string;
  previous_filename?: string;
  additions: number;
  deletions: number;
}

export interface Job {
  repo: string;
  /** Archive du commit à lire, et nom de sa branche. */
  head: { archive: ReadableStream<Uint8Array>; label: string };
  /** Absent : on présente le dépôt, sans comparaison. L'archive est celle de l'ancêtre commun. */
  base?: { archive: ReadableStream<Uint8Array>; label: string };
  files?: GitHubFile[];
  /** Nombre de fichiers annoncé par GitHub, qui n'en détaille que 3000. */
  total?: number;
  pr?: View['pr'];
}

export const toChanges = (files: GitHubFile[]): RawChange[] =>
  files.map((file) => ({
    path: file.filename,
    added: file.additions,
    removed: file.deletions,
    ...(file.status === 'renamed'
      ? { from: file.previous_filename, status: 'déplacé' as const }
      : {
          status:
            file.status === 'added' || file.status === 'copied'
              ? ('ajouté' as const)
              : file.status === 'removed'
                ? ('supprimé' as const)
                : ('modifié' as const),
        }),
  }));

/** Le même calcul que `archlens review`, à partir de ce que GitHub donne à lire. */
export async function run(job: Job, onProgress?: InspectOptions['onProgress']): Promise<View> {
  const [base, head] = await Promise.all([
    job.base && ArchiveTree.read(job.base.archive, job.repo, job.base.label),
    ArchiveTree.read(job.head.archive, job.repo, job.head.label),
  ]);

  const warnings: string[] = [];

  if (head.partial)
    warnings.push(
      'Ce dépôt écarte des fichiers de ses archives (export-ignore dans .gitattributes) : ils ne sont pas analysés ici.',
    );
  if (job.total && job.files && job.total > job.files.length)
    warnings.push(
      `GitHub ne détaille que ${job.files.length} des ${job.total} fichiers modifiés : la liste de lecture est partielle.`,
    );

  const { view } = await inspect(
    head,
    { repo: job.repo, lenient: true, warnings, onProgress },
    base && { tree: base, changes: toChanges(job.files ?? []) },
  );

  return job.base ? { ...view, pr: job.pr } : view;
}
