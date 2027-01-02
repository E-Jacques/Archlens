import { roleOf } from '../analysis/roles.ts';
import { depth } from '../analysis/projects.ts';
import { systems } from '../analysis/systems.ts';
import type { Finding, PatternInstance, Snapshot, TypeDeclaration } from '../model.ts';
import type { Review, TypeChange } from '../review/diff.ts';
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
const lines = (type: TypeDeclaration) =>
  Object.fromEntries([
    ...type.fields
      .filter((field) => field.name !== '=')
      .map((field) => [field.name, [field.line, field.endLine ?? field.line]]),
    ...type.methods
      .filter((callable) => !SYNTHETIC_METHOD.test(callable.name))
      .map((callable) => [`${callable.name}()`, [callable.line, callable.endLine]]),
  ]) as Record<string, [number, number]>;

const members = (type: TypeDeclaration) => ({
  fields: type.fields
    .filter((field) => field.name !== '=')
    .map((field) => `${field.name}: ${field.type || '?'}`),
  methods: type.methods
    .filter((callable) => callable.name !== '<init>' && callable.visibility !== 'private')
    .map(
      (callable) =>
        `${callable.kind === 'constructor' ? 'new ' : ''}${callable.name}(${callable.parameters.map((parameter) => (parameter.type ? `${parameter.name}: ${parameter.type}` : parameter.name)).join(', ')})${callable.returnType ? `: ${callable.returnType}` : ''}`,
    ),
});

/** Vue sérialisable : sert de JSON public (agents, CI) et de données à la page HTML. */
export function buildView(snapshot: Snapshot, findings: Finding[], repo = '', review?: Review) {
  const name = (id: string) =>
    snapshot.projects.some((project) => project.id === id) || !review
      ? projectName(snapshot, id)
      : projectName(review.base, id);

  const changes = new Map(
    review?.types
      .filter((change) => change.status !== 'supprimé')
      .map((change) => [change.type.id, change]) ?? [],
  );

  // Cibles cliquables de chaque diagramme : identifiant Mermaid → module, package ou type.
  const targets: Record<string, Targets> = {};
  const targetsFor = (key: string) => (targets[key] = {});

  const withCard = cardReader(name, snapshot, targetsFor);

  return {
    schema: 'archlens/1',
    mode: review ? ('review' as const) : ('analyze' as const),
    repo,
    label: snapshot.label,
    base: review?.base.label,
    head: review?.head.label,
    projects: projectsView(snapshot, review, targetsFor),
    systems: systems(snapshot.projects),
    refs: referencesView(snapshot, name, review),
    packages: packagesView(snapshot, targetsFor),
    types: typesView(snapshot, changes),
    interfaces: interfacesView(snapshot, name),
    links: snapshot.links.map((link) => ({ ...link, fromName: name(link.from), toName: name(link.to) })),
    patterns: snapshot.patterns.map(withCard),
    sequences: sequenceViews(snapshot, review),
    screens: screenViews(snapshot, review),
    components: snapshot.components,
    findings: findingsView(snapshot, findings, review),
    typeEdges: snapshot.typeEdges.map((edge) => [edge.from, edge.to, edge.kind] as const),
    targets,
    cycles: { modules: snapshot.projectCycles, packages: snapshot.moduleCycles },
    warnings: snapshot.warnings,
    diagrams: diagramsView(snapshot, review, targetsFor),
    review: review && reviewView(review, name),
  };
}

function cardReader(name: (id: string) => string, snapshot: Snapshot, targetsFor: (key: string) => {}) {
  return (pattern: PatternInstance) => ({
    ...pattern,
    projectName: name(pattern.project),
    card: CATALOG[pattern.pattern],
    diagram: patternDiagram(snapshot, pattern, targetsFor(pattern.key)),
  });
}

function diagramsView(
  snapshot: Snapshot,
  review: Review | undefined,
  targetsFor: (key: string) => {},
): { carte: string; sequence: string | undefined } {
  return {
    carte: modulesMap(snapshot, { review, external: true, targets: targetsFor('carte') }),
    sequence: snapshot.links.some((link) => link.kind !== 'library')
      ? interfacesSequence(snapshot)
      : undefined,
  };
}

function findingsView(snapshot: Snapshot, findings: Finding[], review: Review | undefined) {
  const home = new Map(
    [...(review?.base.files ?? []), ...snapshot.files].map((file) => [file.path, file.project]),
  );

  const holder = (file: string) =>
    home.get(file) ??
    snapshot.projects
      .filter((project) => project.id === '.' || file.startsWith(project.id + '/'))
      .sort((first, second) => depth(second.id) - depth(first.id))[0]?.id;

  // Un constat porte sur les modules de ses fichiers, et sur ceux que son titre nomme.
  const named = (text: string) =>
    snapshot.projects
      .filter(
        (project) =>
          project.files && project.name.length > 2 && text.split(NON_NAME_CHARACTERS).includes(project.name),
      )
      .map((project) => project.id);

  return findings.map((finding) => ({
    ...finding,
    label: RULES[finding.rule]?.label ?? finding.rule,
    why: RULES[finding.rule]?.why,
    ask: finding.decision?.question ?? RULES[finding.rule]?.ask,
    modules: [
      ...new Set([
        ...finding.locs.map((location) => holder(location.file)).filter((item) => item !== undefined),
        ...named(finding.title),
      ]),
    ],
  }));
}

function typesView(snapshot: Snapshot, changes: Map<string, TypeChange>) {
  return snapshot.types.map((type) => ({
    id: type.id,
    name: type.name,
    kind: type.kind,
    role: roleOf(type)?.role,
    abstract: type.isAbstract,
    file: type.file,
    line: type.line,
    project: type.project,
    package: type.module,
    extends: type.extends,
    implements: type.implements,
    variants: type.variants,
    ...snapshot.metrics[type.id],
    ...members(type),
    lines: lines(type),
    status: changes.get(type.id)?.status,
    changes: changes.get(type.id)?.details,
  }));
}

function interfacesView(snapshot: Snapshot, name: (id: string) => string) {
  return snapshot.interfaces.map((point) => ({
    ...point,
    projectName: name(point.project),
    links: snapshot.links
      .filter(
        (link) =>
          link.evidence.some(
            (location) => location.file === point.loc.file && location.line === point.loc.line,
          ) && link.kind === point.kind,
      )
      .map((link) => ({
        project: name(link.from === point.project ? link.to : link.from),
        confidence: link.confidence,
        label: link.label,
      })),
  }));
}

function packagesView(snapshot: Snapshot, targetsFor: (key: string) => {}) {
  return snapshot.modules.map((module) => ({
    ...module,
    diagram: module.types
      ? classDiagram(
          snapshot,
          snapshot.types.filter((type) => type.project === module.project && type.module === module.name),
          { max: 25, targets: targetsFor(module.id) },
        )
      : undefined,
  }));
}

function projectsView(snapshot: Snapshot, review: Review | undefined, targetsFor: (key: string) => {}) {
  return snapshot.projects.map(({ config: _, ...project }) => ({
    ...project,
    status: review?.modules.added.some((otherProject) => otherProject.id === project.id)
      ? 'ajouté'
      : undefined,
    diagram: project.files ? packagesMap(snapshot, project.id, targetsFor(project.id)) : undefined,
  }));
}

function referencesView(snapshot: Snapshot, name: (id: string) => string, review: Review | undefined) {
  return snapshot.refs.map((reference) => ({
    ...reference,
    fromName: name(reference.from),
    toName: name(reference.to),
    isNew:
      review?.refs.added.some(
        (otherReference) => otherReference.from === reference.from && otherReference.to === reference.to,
      ) || undefined,
  }));
}

/** `pr` : la pull request d'où vient la revue, quand on la connaît. */
/** Ce que la page dit de la revue. */
function reviewView(review: Review, name: (id: string) => string) {
  return {
    verdict: review.verdict,
    delta: delta(review),
    files: review.files.map((change) => ({ ...change, projectName: name(change.project) })),
    modulesAdded: review.modules.added.map((project) => project.name),
    modulesRemoved: review.modules.removed.map((project) => project.name),
    refsAdded: review.refs.added.map((reference) => ({
      from: name(reference.from),
      to: name(reference.to),
      status: reference.status,
    })),
    refsRemoved: review.refs.removed.map((reference) => ({
      from: name(reference.from),
      to: name(reference.to),
    })),
    types: changedTypes(review, name),
    interfaces: changedInterfaces(review, name),
    patterns: {
      added: review.patterns.added.map((pattern) => `${pattern.pattern} : ${pattern.subject}`),
      removed: review.patterns.removed.map((pattern) => `${pattern.pattern} : ${pattern.subject}`),
      changed: review.patterns.changed.map((change) => ({
        name: `${change.after.pattern} : ${change.after.subject}`,
        details: change.details,
      })),
    },
    resolved: review.resolved,
    preexisting: review.preexisting,
  };
}

function changedInterfaces(review: Review, name: (id: string) => string) {
  return review.interfaces.map((change) => ({
    status: change.status,
    label: change.point.label,
    kind: change.point.kind,
    role: change.point.role,
    project: name(change.point.project),
    projectId: change.point.project,
    channel: change.point.channel,
    handler: change.point.handler,
    loc: change.point.loc,
    details: change.details,
    breaking: change.breaking,
    consumers: change.consumers,
  }));
}

function changedTypes(review: Review, name: (id: string) => string) {
  return review.types.map((change) => ({
    name: change.type.name,
    kind: change.type.kind,
    file: change.type.file,
    line: change.type.line,
    project: name(change.type.project),
    package: change.type.module,
    status: change.status,
    from: change.from,
    details: change.details,
    dependents: change.dependents,
  }));
}

export type View = ReturnType<typeof buildView> & {
  pr?: {
    number: number;
    title: string;
    url: string;
    /** Version relue. */ sha?: string;
    /** Ce qui l'héberge ; GitHub si rien n'est dit. */ forge?: string;
  };
};
