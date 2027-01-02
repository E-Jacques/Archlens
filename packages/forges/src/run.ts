import { inspect, type InspectOptions } from '@archlens/core/inspect.ts';
import type { View } from '@archlens/core/report/view.ts';
import { ArchiveTree } from '@archlens/core/source/archive.ts';
import type { RawChange } from '@archlens/core/source/tree.ts';

export interface Job {
  repo: string;
  /** Archive du commit à lire, et nom de sa branche. */
  head: { archive: ReadableStream<Uint8Array>; label: string };
  /** Absent : on présente le dépôt, sans comparaison. L'archive est celle de l'ancêtre commun. */
  base?: { archive: ReadableStream<Uint8Array>; label: string };
  files?: RawChange[];
  /** Nombre de fichiers annoncé par la forge, qui ne les détaille pas tous au-delà d'une limite. */
  total?: number;
  pr?: View['pr'];
}

/** Le même calcul que `archlens review`, à partir de ce qu'une forge donne à lire. */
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
      `Seuls ${job.files.length} des fichiers modifiés sont détaillés ici : la liste de lecture est partielle.`,
    );

  const { view } = await inspect(
    head,
    { repo: job.repo, lenient: true, warnings, onProgress },
    base && { tree: base, changes: job.files ?? [] },
  );

  return job.base ? { ...view, pr: job.pr } : view;
}
