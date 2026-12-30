import { roleOf } from '../analysis/roles.ts';
import { depth } from '../analysis/projects.ts';
import { systems } from '../analysis/systems.ts';
import type { Finding, PatternInstance, Snapshot, TypeDecl } from '../model.ts';
import type { Review } from '../review/diff.ts';
import {
  classDiagram,
  interfacesSequence,
  modulesMap,
  packagesMap,
  patternDiagram,
  type Targets,
} from '../mermaid/export.ts';
import { CATALOG } from '../patterns/catalog.ts';
import { delta } from '../review/delta.ts';
import { screenViews } from '../review/screens.ts';
import { sequenceViews } from '../review/sequences.ts';
import { RULES } from '../review/rules.ts';
import { projectName } from '../review/audit.ts';

const SYNTHETIC_METHOD = /^<|\.mutate$/;
const NON_NAME_CHARACTERS = /[^\w@/.-]+/;

/** Ligne de début et de fin de chaque membre, privés compris : une remarque se pose dessus. */
const lines = (t: TypeDecl) =>
  Object.fromEntries([
    ...t.fields.filter((f) => f.name !== '=').map((f) => [f.name, [f.line, f.endLine ?? f.line]]),
    ...t.methods
      .filter((m) => !SYNTHETIC_METHOD.test(m.name))
      .map((m) => [`${m.name}()`, [m.line, m.endLine]]),
  ]) as Record<string, [number, number]>;

const members = (t: TypeDecl) => ({
  fields: t.fields.filter((f) => f.name !== '=').map((f) => `${f.name}: ${f.type || '?'}`),
  methods: t.methods
    .filter((m) => m.name !== '<init>' && m.visibility !== 'private')
    .map(
      (m) =>
        `${m.kind === 'constructor' ? 'new ' : ''}${m.name}(${m.params.map((p) => (p.type ? `${p.name}: ${p.type}` : p.name)).join(', ')})${m.ret ? `: ${m.ret}` : ''}`,
    ),
});

/** Vue sérialisable : sert de JSON public (agents, CI) et de données à la page HTML. */
export function buildView(s: Snapshot, findings: Finding[], repo = '', r?: Review) {
  const name = (id: string) =>
    s.projects.some((p) => p.id === id) || !r ? projectName(s, id) : projectName(r.base, id);

  const status = new Map(r?.types.filter((t) => t.status !== 'supprimé').map((t) => [t.type.id, t]) ?? []);
  // Cibles cliquables de chaque diagramme : identifiant Mermaid → module, package ou type.
  const targets: Record<string, Targets> = {};
  const T = (k: string) => (targets[k] = {});
  const home = new Map([...(r?.base.files ?? []), ...s.files].map((f) => [f.path, f.project]));

  const holder = (file: string) =>
    home.get(file) ??
    s.projects
      .filter((p) => p.id === '.' || file.startsWith(p.id + '/'))
      .sort((a, b) => depth(b.id) - depth(a.id))[0]?.id;

  // Un constat porte sur les modules de ses fichiers, et sur ceux que son titre nomme.
  const named = (t: string) =>
    s.projects
      .filter((p) => p.files && p.name.length > 2 && t.split(NON_NAME_CHARACTERS).includes(p.name))
      .map((p) => p.id);

  const enrich = (f: Finding) => ({
    ...f,
    label: RULES[f.rule]?.label ?? f.rule,
    why: RULES[f.rule]?.why,
    ask: f.decision?.question ?? RULES[f.rule]?.ask,
    modules: [
      ...new Set([...f.locs.map((l) => holder(l.file)).filter((x) => x !== undefined), ...named(f.title)]),
    ],
  });

  const pat = (p: PatternInstance) => ({
    ...p,
    projectName: name(p.project),
    card: CATALOG[p.pattern],
    diagram: patternDiagram(s, p, T(p.key)),
  });

  return {
    schema: 'archlens/1',
    mode: r ? ('review' as const) : ('analyze' as const),
    repo,
    label: s.label,
    base: r?.base.label,
    head: r?.head.label,
    projects: s.projects.map(({ config: _c, ...p }) => ({
      ...p,
      status: r?.modules.added.some((m) => m.id === p.id) ? 'ajouté' : undefined,
      diagram: p.files ? packagesMap(s, p.id, T(p.id)) : undefined,
    })),
    systems: systems(s.projects),
    refs: s.refs.map((x) => ({
      ...x,
      fromName: name(x.from),
      toName: name(x.to),
      isNew: r?.refs.added.some((y) => y.from === x.from && y.to === x.to) || undefined,
    })),
    packages: s.modules.map((m) => ({
      ...m,
      diagram: m.types
        ? classDiagram(
            s,
            s.types.filter((t) => t.project === m.project && t.module === m.name),
            { max: 25, targets: T(m.id) },
          )
        : undefined,
    })),
    types: s.types.map((t) => ({
      id: t.id,
      name: t.name,
      kind: t.kind,
      role: roleOf(t)?.role,
      abstract: t.isAbstract,
      file: t.file,
      line: t.line,
      project: t.project,
      package: t.module,
      extends: t.extends,
      implements: t.implements,
      variants: t.variants,
      ...s.metrics[t.id],
      ...members(t),
      lines: lines(t),
      status: status.get(t.id)?.status,
      changes: status.get(t.id)?.details,
    })),
    interfaces: s.interfaces.map((i) => ({
      ...i,
      projectName: name(i.project),
      links: s.links
        .filter(
          (l) => l.evidence.some((e) => e.file === i.loc.file && e.line === i.loc.line) && l.kind === i.kind,
        )
        .map((l) => ({
          project: name(l.from === i.project ? l.to : l.from),
          confidence: l.confidence,
          label: l.label,
        })),
    })),
    links: s.links.map((l) => ({ ...l, fromName: name(l.from), toName: name(l.to) })),
    patterns: s.patterns.map(pat),
    sequences: sequenceViews(s, r),
    screens: screenViews(s, r),
    findings: findings.map(enrich),
    typeEdges: s.typeEdges.map((e) => [e.from, e.to, e.kind] as const),
    targets,
    cycles: { modules: s.projectCycles, packages: s.moduleCycles },
    warnings: s.warnings,
    diagrams: {
      carte: modulesMap(s, { review: r, external: true, targets: T('carte') }),
      sequence: s.links.some((l) => l.kind !== 'library') ? interfacesSequence(s) : undefined,
    },
    review: r && {
      verdict: r.verdict,
      delta: delta(r),
      files: r.files.map((f) => ({ ...f, projectName: name(f.project) })),
      modulesAdded: r.modules.added.map((p) => p.name),
      modulesRemoved: r.modules.removed.map((p) => p.name),
      refsAdded: r.refs.added.map((x) => ({ from: name(x.from), to: name(x.to), status: x.status })),
      refsRemoved: r.refs.removed.map((x) => ({ from: name(x.from), to: name(x.to) })),
      types: r.types.map((t) => ({
        name: t.type.name,
        kind: t.type.kind,
        file: t.type.file,
        line: t.type.line,
        project: name(t.type.project),
        package: t.type.module,
        status: t.status,
        from: t.from,
        details: t.details,
        dependents: t.dependents,
      })),
      interfaces: r.interfaces.map((i) => ({
        status: i.status,
        label: i.point.label,
        kind: i.point.kind,
        role: i.point.role,
        project: name(i.point.project),
        projectId: i.point.project,
        channel: i.point.channel,
        handler: i.point.handler,
        loc: i.point.loc,
        details: i.details,
        breaking: i.breaking,
        consumers: i.consumers,
      })),
      patterns: {
        added: r.patterns.added.map((p) => `${p.pattern} : ${p.subject}`),
        removed: r.patterns.removed.map((p) => `${p.pattern} : ${p.subject}`),
        changed: r.patterns.changed.map((p) => ({
          name: `${p.after.pattern} : ${p.after.subject}`,
          details: p.details,
        })),
      },
      resolved: r.resolved,
      preexisting: r.preexisting,
    },
  };
}

/** `pr` : la pull request d'où vient la revue, quand on la connaît. */
export type View = ReturnType<typeof buildView> & {
  pr?: { number: number; title: string; url: string; /** Version relue. */ sha?: string };
};
