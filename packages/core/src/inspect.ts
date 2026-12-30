import { analyze, type AnalyzeOptions } from './analysis/snapshot.ts';
import { excludes, loadConfig } from './config.ts';
import { parseMermaid, type Diagram } from './mermaid/parse.ts';
import { SEVERITIES, type Finding, type Snapshot } from './model.ts';
import { buildView, type View } from './report/view.ts';
import { audit } from './review/audit.ts';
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
  o: InspectOptions,
  base?: { tree: SourceTree; changes: RawChange[] },
): Promise<Inspection> {
  const c = loadConfig(head);
  const ex = excludes(c, o.exclude);
  const opts: AnalyzeOptions = { includeTests: o.includeTests, exclude: ex, onProgress: o.onProgress };
  let ref = o.reference;
  const missing: string[] = [];

  if (!ref && c.reference) {
    const src = head.readAll([c.reference]).get(c.reference);
    const text = `Diagramme de référence introuvable : ${c.reference} (archlens.json).`;

    if (src !== undefined) ref = parseMermaid(src)[0];
    else if (o.lenient) missing.push(text);
    else throw new UserError(text);
  }

  const b = base && (await analyze(base.tree, opts));
  const h = await analyze(head, opts);

  h.warnings.push(...missing, ...(o.warnings ?? []));

  if (!base || !b) {
    const findings = audit(h, c, ref).sort(
      (x, y) => SEVERITIES.indexOf(x.severity) - SEVERITIES.indexOf(y.severity),
    );

    return { snapshot: h, findings, view: buildView(h, findings, o.repo) };
  }

  const r = review(
    b,
    h,
    base.changes.filter((x) => !ex.some((e) => e.test(x.path))),
    c,
    ref,
  );

  return { snapshot: h, findings: r.findings, review: r, view: buildView(h, r.findings, o.repo, r) };
}
