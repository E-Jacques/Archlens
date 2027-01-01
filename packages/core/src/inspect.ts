import { analyze, type AnalyzeOptions } from './analysis/snapshot.ts';
import { excludes, loadConfig } from './config.ts';
import { parseMermaid, type Diagram } from './mermaid/parse.ts';
import { SEVERITIES, type Finding, type Snapshot } from './model.ts';
import { buildView, type View } from './report/view.ts';
import { audit } from './review/audit.ts';
import { plainChanges } from './review/plain.ts';
import { review, type Review } from './review/diff.ts';
import { UserError, type RawChange, type SourceTree } from './source/tree.ts';

export interface InspectOptions {
  /** Nom du dépôt, affiché dans la page. */
  repo: string;
  exclude?: string[];
  includeTests?: boolean;
  /** Diagramme cible ; sinon celui que désigne archlens.json. */
  reference?: Diagram;
  /** Un diagramme de référence introuvable devient un avertissement, plutôt qu'une erreur. */
  lenient?: boolean;
  /** Avertissements propres à la source, montrés avec ceux de l'analyse. */
  warnings?: string[];
  onProgress?: AnalyzeOptions['onProgress'];
}
export interface Inspection {
  snapshot: Snapshot;
  findings: Finding[];
  review?: Review;
  view: View;
}

/** Le calcul commun à toutes les applis : un dépôt seul, ou comparé à `base`. */
export async function inspect(
  head: SourceTree,
  options: InspectOptions,
  base?: { tree: SourceTree; changes: RawChange[] },
): Promise<Inspection> {
  const config = loadConfig(head);
  const patterns = excludes(config, options.exclude);

  const otherOptions: AnalyzeOptions = {
    includeTests: options.includeTests,
    exclude: patterns,
    onProgress: options.onProgress,
  };

  let reference = options.reference;
  const missing: string[] = [];

  if (!reference && config.reference) {
    const source = head.readAll([config.reference]).get(config.reference);
    const text = `Diagramme de référence introuvable : ${config.reference} (archlens.json).`;

    if (source !== undefined) reference = parseMermaid(source)[0];
    else if (options.lenient) missing.push(text);
    else throw new UserError(text);
  }

  const snapshot = base && (await analyze(base.tree, { ...otherOptions, allowEmpty: true }));
  const otherSnapshot = await analyze(head, otherOptions);

  otherSnapshot.warnings.push(...missing, ...(options.warnings ?? []));

  if (!base || !snapshot) {
    const findings = audit(otherSnapshot, config, reference).sort(
      (first, second) => SEVERITIES.indexOf(first.severity) - SEVERITIES.indexOf(second.severity),
    );

    return { snapshot: otherSnapshot, findings, view: buildView(otherSnapshot, findings, options.repo) };
  }

  const changes = base.changes.filter((change) => !patterns.some((pattern) => pattern.test(change.path)));
  const plain = plainChanges(base.tree, head, changes);
  const otherReview = review(snapshot, otherSnapshot, changes, config, reference, plain);

  return inspectionOf(otherSnapshot, otherReview, options);
}

function inspectionOf(
  otherSnapshot: Snapshot,
  otherReview: Review,
  options: InspectOptions,
): Inspection | PromiseLike<Inspection> {
  return {
    snapshot: otherSnapshot,
    findings: otherReview.findings,
    review: otherReview,
    view: buildView(otherSnapshot, otherReview.findings, options.repo, otherReview),
  };
}
