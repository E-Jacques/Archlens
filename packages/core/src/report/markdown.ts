import type {
  Finding,
  SourceLocation,
  PatternInstance,
  Snapshot,
  TypeDeclaration,
  EdgeKind,
  Callable,
} from '../model.ts';
import type { Review, FileChange } from '../review/diff.ts';
import { classDiagram, modulesMap, patternDiagram } from '../mermaid/export.ts';
import { CATALOG } from '../patterns/catalog.ts';
import { isSure } from '../patterns/clues.ts';
import { projectName } from '../review/audit.ts';

/** Combien d'éléments le rapport cite avant d'écrire « et N autres ». */
const MAX_NAMES = 8;
const MAX_DETAILS = 3;
const MAX_ENTRIES = 5;
const MAX_FILES = 40;
const MAX_METHODS = 15;
const MAX_NEIGHBOURS = 25;
const MAX_DIAGRAM_CLASSES = 15;
const DIAGRAM_MEMBERS = 3;
/** Au-delà, l'arbre des modules ne descend pas jusqu'aux classes. */
const MAX_TYPES_IN_TREE = 150;

const PIPES = /\|/g;
const NEW_LINES = /\n/g;

const ROLE_ANNOTATION =
  /^(Service|Component|Repository|RestController|Controller|Injectable|ApplicationScoped|Configuration)$/;

const location = (location: SourceLocation) => `\`${location.file}:${location.line}\``;
const cell = (text: string) => text.replace(PIPES, '\\|').replace(NEW_LINES, ' ');

const table = (header: string[], rows: string[][]) => [
  `| ${header.join(' | ')} |`,
  `|${header.map(() => '---').join('|')}|`,
  ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  '',
];

const fence = (diagram: string) => ['```mermaid', diagram, '```', ''];
const plural = (count: number, text: string, path = text + 's') => `${count} ${count > 1 ? path : text}`;

function findingsMarkdown(findings: Finding[]): string[] {
  const out: string[] = [];

  for (const finding of findings)
    out.push(
      `### [${finding.severity}] ${finding.title}`,
      '',
      finding.detail,
      '',
      ...(finding.locs.length ? [`Où : ${finding.locs.map(location).join(', ')}`, ''] : []),
      `Que faire : ${finding.recommendation}`,
      '',
      `<sub>${finding.rule}</sub>`,
      '',
    );

  return out;
}

/** Arbre des modules avec packages et classes. */
export function moduleTree(snapshot: Snapshot, withTypes: boolean): string[] {
  const out: string[] = [];

  const visit = (id: string, depth: number) => {
    const project = snapshot.projects.find((project) => project.id === id)!;
    const pad = '  '.repeat(depth);

    const meta = [
      project.build !== 'aucun' ? project.build : '',
      project.nx && project.build !== 'nx' ? 'nx' : '',
      project.aggregator && !project.files ? 'agrégateur' : plural(project.types, 'type'),
      project.tags.filter((tag) => !tag.startsWith('npm:')).join(', '),
    ].filter(Boolean);

    out.push(`${pad}- **${project.name}** (${meta.join(' · ')}) — \`${project.id}\``);

    for (const module of snapshot.modules.filter((module) => module.project === id)) {
      const types = snapshot.types.filter((type) => type.project === id && type.module === module.name);

      out.push(
        `${pad}  - \`${module.name}\`${withTypes && types.length ? ` : ${types.map((type) => type.name).join(', ')}` : ` : ${plural(types.length, 'type')}`}`,
      );
    }

    snapshot.projects
      .filter((project) => project.parent === id)
      .forEach((project) => visit(project.id, depth + 1));
  };

  snapshot.projects.filter((project) => !project.parent).forEach((project) => visit(project.id, 0));

  return out;
}

export function patternMarkdown(snapshot: Snapshot, pattern: PatternInstance, diagram = false): string[] {
  const card = CATALOG[pattern.pattern];
  const roles = new Map<string, string[]>();

  pattern.roles.forEach((role) =>
    (roles.get(role.role) ?? roles.set(role.role, []).get(role.role)!).push(`\`${role.name}\``),
  );

  return [
    `### ${pattern.pattern}${pattern.variant ? ` (${pattern.variant})` : ''} — \`${pattern.subject}\``,
    '',
    `${card.intent} Confiance ${pattern.confidence} (${Math.round(pattern.score * 100)} %), module ${projectName(snapshot, pattern.project)}, ${location(pattern.roles[0].loc)}.`,
    '',
    ...[...roles].map(
      ([role, names]) =>
        `- ${role} : ${names.slice(0, MAX_NAMES).join(', ')}${names.length > MAX_NAMES ? ` (+${names.length - MAX_NAMES})` : ''}`,
    ),
    `- Indices : ${pattern.evidence.join(' ; ')}`,
    '',
    '**Utilisation**',
    '',
    ...pattern.usage.map((url) => `- ${url}`),
    ...(pattern.usageSites.length
      ? [
          `- Utilisé dans : ${pattern.usageSites
            .slice(0, MAX_ENTRIES)
            .map((usageSite) => `${usageSite.what} (${location(usageSite)})`)
            .join(' ; ')}`,
        ]
      : ['- Aucun site d’utilisation trouvé hors du pattern.']),
    '',
    `**En revue** : ${card.ask} Points de vigilance : ${card.watch.join(' ; ')}. Alternative : ${card.alternative}`,
    '',
    ...(diagram ? fence(patternDiagram(snapshot, pattern)) : []),
  ];
}

export function analyzeMarkdown(snapshot: Snapshot, findings: Finding[]): string {
  const name = (id: string) => projectName(snapshot, id);
  const code = snapshot.projects.filter((project) => project.files);

  const out = [
    `# Architecture — ${snapshot.label}`,
    '',
    `${plural(code.length, 'module')} avec du code, ${plural(snapshot.types.length, 'type')}, ${plural(snapshot.interfaces.length, 'point')} d’interface, ${plural(snapshot.patterns.filter(isSure).length, 'pattern')}, ${plural(findings.length, 'constat')}.`,
    '',
    '## Carte des modules',
    '',
    ...fence(modulesMap(snapshot, { external: true })),
    '## Organisation',
    '',
    ...moduleTree(snapshot, snapshot.types.length <= MAX_TYPES_IN_TREE),
    '',
  ];

  pushReferences(snapshot, out, name);
  if (findings.length) out.push('## Constats', '', ...findingsMarkdown(findings));
  pushInterfaces(snapshot, out, name);
  pushPatterns(snapshot, out);
  if (snapshot.warnings.length)
    out.push('## Limites de l’analyse', '', ...snapshot.warnings.map((warning) => `- ${warning}`), '');

  return out.join('\n');
}

function pushPatterns(snapshot: Snapshot, out: string[]): void {
  const [sure, hints] = [
    snapshot.patterns.filter(isSure),
    snapshot.patterns.filter((pattern) => !isSure(pattern)),
  ];

  if (sure.length)
    out.push('## Patterns', '', ...sure.flatMap((pattern) => patternMarkdown(snapshot, pattern)));
  if (hints.length)
    out.push(
      '## Pistes',
      '',
      'Ces patterns ressemblent à ce que fait le code, mais il manque un indice.',
      '',
      ...hints.map(
        (pattern) =>
          `- **${pattern.pattern}** : \`${pattern.subject}\` (${location(pattern.roles[0].loc)}). Il manque : ${pattern.missing!.join(' ')}`,
      ),
      '',
    );
}

function pushReferences(snapshot: Snapshot, out: string[], name: (id: string) => string): void {
  const references = snapshot.refs.filter((reference) => reference.status !== 'structurelle');

  if (references.length)
    out.push(
      '## Références entre modules',
      '',
      ...table(
        ['De', 'Vers', 'Déclarée via', 'Usages', 'État'],
        references.map((reference) => [
          name(reference.from),
          name(reference.to),
          [
            ...new Set(reference.declared.map((declaration) => `${declaration.via} (${declaration.scope})`)),
          ].join(', ') || '—',
          String(reference.uses),
          reference.status,
        ]),
      ),
    );
}

function pushInterfaces(snapshot: Snapshot, out: string[], name: (id: string) => string): void {
  if (snapshot.interfaces.length)
    out.push(
      '## Interfaces',
      '',
      ...table(
        ['Module', 'Rôle', 'Interface', 'Techno', 'Relié à', 'Code'],
        snapshot.interfaces.map((point) => [
          name(point.project),
          ROLE[point.role],
          point.label + (point.resolved ? '' : ' (non résolu)'),
          point.tech,
          linked(snapshot, point).join(', ') || '—',
          location(point.loc),
        ]),
      ),
    );
}

export const ROLE = { server: 'expose', client: 'appelle', publish: 'émet', subscribe: 'écoute' } as const;

const linked = (snapshot: Snapshot, point: Snapshot['interfaces'][number]) => [
  ...new Set(
    snapshot.links
      .filter(
        (link) =>
          link.kind === point.kind &&
          (link.from === point.project || link.to === point.project) &&
          link.evidence.some(
            (location) => location.file === point.loc.file && location.line === point.loc.line,
          ),
      )
      .map((link) => projectName(snapshot, link.from === point.project ? link.to : link.from)),
  ),
];

export function reviewMarkdown(review: Review): string {
  const snapshot = review.head;

  const name = (id: string) =>
    snapshot.projects.some((project) => project.id === id)
      ? projectName(snapshot, id)
      : projectName(review.base, id);

  const read = review.files.filter(
    (change) => change.impact === 'structure' || (change.impact === 'build' && change.reasons.length),
  );

  const skim = review.files.filter((change) => !read.includes(change));

  const out = [
    `# Revue d’architecture : ${review.head.label} → ${review.base.label}`,
    '',
    `**Verdict : ${review.verdict.level}.** ${review.verdict.text}`,
    '',
    `${plural(review.files.length, 'fichier')} modifié${review.files.length > 1 ? 's' : ''}, dont **${read.length} à lire** pour l’architecture. ${skim.length ? `Sans effet structurel détecté : ${skim.length}.` : ''}`,
    '',
  ];

  const facts = listFacts(review, name);

  out.push('## Ce qui change', '', ...(facts.length ? facts : ['Aucun changement de structure.']), '');
  if (facts.length)
    out.push(
      ...fence(modulesMap(snapshot, { review })),
      '<sub>Vert : ajouté. Rouge pointillé : retiré.</sub>',
      '',
    );
  if (review.findings.length) out.push('## Points à examiner', '', ...findingsMarkdown(review.findings));
  pushDecisions(review, out);
  pushReading(read, out, skim);
  pushTypes(review, out, snapshot);
  pushClosing(review, out);
  if (snapshot.warnings.length)
    out.push('## Limites de l’analyse', '', ...snapshot.warnings.map((warning) => `- ${warning}`), '');

  return out.join('\n');
}

function pushClosing(review: Review, out: string[]) {
  if (review.resolved.length)
    out.push('## Réglé par ce changement', '', ...review.resolved.map((finding) => `- ${finding.title}`), '');
  if (review.preexisting)
    out.push(
      `<sub>${plural(review.preexisting, 'constat')} déjà présent${review.preexisting > 1 ? 's' : ''} avant ce changement, non repris ici : \`archlens analyze\`.</sub>`,
      '',
    );
}

function listFacts(review: Review, name: (id: string) => string): string[] {
  const facts: string[] = [];

  const list = (label: string, items: string[]) =>
    items.length &&
    facts.push(
      `- ${label} : ${items.slice(0, MAX_NAMES).join(', ')}${items.length > MAX_NAMES ? ` (+${items.length - MAX_NAMES})` : ''}`,
    );

  listModules(list, review, name);

  for (const status of ['ajoutée', 'supprimée', 'contrat modifié'] as const)
    list(
      `Interfaces ${status === 'contrat modifié' ? 'au contrat modifié' : status + 's'}`,
      review.interfaces
        .filter((change) => change.status === status)
        .map((change) => `${ROLE[change.point.role]} ${change.point.label}`),
    );
  for (const status of ['ajouté', 'supprimé', 'déplacé', 'modifié'] as const)
    list(
      `Types ${status}s`,
      review.types
        .filter((change) => change.status === status)
        .map((change) => `${change.type.name}${change.from ? ` (depuis ${change.from})` : ''}`),
    );

  listPatterns(list, review);

  return facts;
}

function listModules(
  list: (label: string, items: string[]) => number,
  review: Review,
  name: (id: string) => string,
): void {
  list(
    'Modules ajoutés',
    review.modules.added.map((project) => project.name),
  );

  list(
    'Modules supprimés',
    review.modules.removed.map((project) => project.name),
  );

  list(
    'Modules rattachés ailleurs',
    review.modules.reparented.map(
      (move) =>
        `${move.project.name} (${move.from ? name(move.from) : '—'} → ${move.project.parent ? name(move.project.parent) : '—'})`,
    ),
  );

  list(
    'Références ajoutées',
    review.refs.added.map((reference) => `${name(reference.from)} → ${name(reference.to)}`),
  );

  list(
    'Références retirées',
    review.refs.removed.map((reference) => `${name(reference.from)} → ${name(reference.to)}`),
  );
}

function listPatterns(list: (label: string, items: string[]) => number, review: Review): void {
  list(
    'Patterns apparus',
    review.patterns.added.map((pattern) => `${pattern.pattern} (${pattern.subject})`),
  );

  list(
    'Patterns disparus',
    review.patterns.removed.map((pattern) => `${pattern.pattern} (${pattern.subject})`),
  );

  list(
    'Patterns modifiés',
    review.patterns.changed.map(
      (change) =>
        `${change.after.pattern} ${change.after.subject} [${change.details.slice(0, MAX_DETAILS).join(', ')}]`,
    ),
  );
}

function pushReading(read: FileChange[], out: string[], skim: FileChange[]): void {
  if (read.length)
    out.push(
      '## Ordre de lecture conseillé',
      '',
      ...table(
        ['#', 'Fichier', '±', 'Pourquoi'],
        read
          .slice(0, MAX_FILES)
          .map((change, index) => [
            String(index + 1),
            `\`${change.path}\``,
            `+${change.added} −${change.removed}`,
            change.reasons.slice(0, MAX_DETAILS).join(' ; ') || change.status,
          ]),
      ),
      ...(read.length > MAX_FILES ? [`… et ${read.length - MAX_FILES} autres.`, ''] : []),
    );
  if (skim.length)
    out.push(
      '<details><summary>Fichiers sans effet structurel (' + skim.length + ')</summary>',
      '',
      ...skim.map((change) => `- \`${change.path}\` (${change.impact})`),
      '',
      '</details>',
      '',
    );
}

function pushDecisions(review: Review, out: string[]): void {
  const decided = review.findings.filter((finding) => finding.decision);

  if (decided.length)
    out.push(
      '## Décisions à prendre',
      '',
      ...decided.flatMap((finding, index) => [
        `${index + 1}. **${finding.decision!.question}**`,
        ...finding.decision!.options.map(
          (option) =>
            `   - ${option.name} — pour : ${option.pros.join(', ')} ; contre : ${option.cons.join(', ')}`,
        ),
      ]),
      '',
    );
}

function pushTypes(review: Review, out: string[], snapshot: Snapshot): void {
  const changed = review.types.filter((change) => change.status !== 'supprimé');

  if (changed.length)
    out.push(
      '## Types touchés',
      '',
      ...fence(
        classDiagram(
          snapshot,
          changed.map((change) => change.type),
          { max: 20, marks: new Map(changed.map((change) => [change.type.id, change.status])) },
        ),
      ),
    );
}

/** Fiche d'un type : rôle, construction, dépendants, patterns. */
export function explainMarkdown(snapshot: Snapshot, id: string): string {
  const type = snapshot.types.find((type) => type.id === id)!;
  const by = new Map(snapshot.types.map((type) => [type.id, type]));

  const incoming = snapshot.typeEdges
    .filter((edge) => edge.to === id)
    .map((edge) => ({ type: by.get(edge.from)!, kind: edge.kind }));

  const outgoing = snapshot.typeEdges
    .filter((edge) => edge.from === id)
    .map((edge) => ({ type: by.get(edge.to)!, kind: edge.kind }));

  const VERBS = {
    extends: 'étend',
    implements: 'implémente',
    creates: 'crée',
    holds: 'détient',
    uses: 'utilise',
  };

  const signatureOf = (callable: Snapshot['types'][number]['methods'][number]) =>
    `${callable.name}(${callable.parameters.map((parameter) => (parameter.type ? `${parameter.name}: ${parameter.type}` : parameter.name)).join(', ')})${callable.returnType ? `: ${callable.returnType}` : ''}`;

  const out = [
    `# ${type.name}`,
    '',
    `${type.isAbstract ? 'Abstraction' : 'Type concret'} (${type.kind}, ${type.lang}) du module **${projectName(snapshot, type.project)}**, package \`${type.module}\`, ${location(type)}.`,
    '',
  ];

  const constructors = type.methods.filter(
    (callable) =>
      callable.kind === 'constructor' && callable.name !== '<init>' && callable.visibility !== 'private',
  );

  const factories = type.methods.filter(
    (callable) => callable.isStatic && (callable.returnType ?? '').includes(type.name),
  );

  const implementations = incoming.filter(
    (neighbour) => neighbour.kind === 'extends' || neighbour.kind === 'implements',
  );

  pushUsage({ out, type, implementations, constructors, factories, signatureOf });

  pushRoles(snapshot, id, out);
  pushInterfacesOf(snapshot, type, out);

  pushNeighbours({ out, incoming, verbs: VERBS, outgoing, snapshot, type });

  return out.join('\n');
}

interface PushUsageInput {
  out: string[];
  type: TypeDeclaration;
  implementations: { type: TypeDeclaration; kind: EdgeKind }[];
  constructors: Callable[];
  factories: Callable[];
  signatureOf: (callable: Snapshot['types'][number]['methods'][number]) => string;
}

function pushUsage({
  out,
  type,
  implementations,
  constructors,
  factories,
  signatureOf,
}: PushUsageInput): void {
  out.push('## Comment l’utiliser', '');
  if (type.isAbstract)
    out.push(
      implementations.length
        ? `- Implémentations : ${implementations.map((neighbour) => `\`${neighbour.type.name}\` (${location(neighbour.type)})`).join(', ')}`
        : '- Aucune implémentation interne trouvée.',
    );
  else if (constructors.length + factories.length)
    out.push(
      ...constructors.map((callable) => `- Construire : \`new ${signatureOf(callable)}\``),
      ...factories.map(
        (callable) =>
          `- Construire : \`${type.name}${type.lang === 'rust' ? '::' : '.'}${signatureOf(callable)}\``,
      ),
    );
  if (!type.markup && type.annotations.some((annotation) => ROLE_ANNOTATION.test(annotation.name)))
    out.push('- Instance gérée par le conteneur d’injection : à recevoir par constructeur.');

  const publicMethods = type.methods.filter(
    (callable) =>
      callable.kind === 'method' && callable.visibility === 'public' && !factories.includes(callable),
  );

  out.push(...publicMethods.slice(0, MAX_METHODS).map((callable) => `- \`${signatureOf(callable)}\``), '');
}

interface PushNeighboursInput {
  out: string[];
  incoming: { type: TypeDeclaration; kind: EdgeKind }[];
  verbs: { extends: string; implements: string; creates: string; holds: string; uses: string };
  outgoing: { type: TypeDeclaration; kind: EdgeKind }[];
  snapshot: Snapshot;
  type: TypeDeclaration;
}

function pushNeighbours({
  out,
  incoming,
  verbs: VERBS,
  outgoing,
  snapshot,
  type,
}: PushNeighboursInput): void {
  pushNeighbourRows(out, incoming, VERBS, outgoing);

  out.push(
    '## Voisinage',
    '',
    ...fence(
      classDiagram(
        snapshot,
        [type, ...new Set([...incoming, ...outgoing].map((neighbour) => neighbour.type))].slice(
          0,
          MAX_DIAGRAM_CLASSES,
        ),
        { members: DIAGRAM_MEMBERS },
      ),
    ),
  );
}

function pushNeighbourRows(
  out: string[],
  incoming: { type: TypeDeclaration; kind: EdgeKind }[],
  VERBS: { extends: string; implements: string; creates: string; holds: string; uses: string },
  outgoing: { type: TypeDeclaration; kind: EdgeKind }[],
) {
  out.push(
    `## Utilisé par (${incoming.length})`,
    '',
    ...incoming
      .slice(0, MAX_NEIGHBOURS)
      .map(
        (neighbour) => `- \`${neighbour.type.name}\` ${VERBS[neighbour.kind]} — ${location(neighbour.type)}`,
      ),
    '',
    `## Dépend de (${outgoing.length})`,
    '',
    ...outgoing
      .slice(0, MAX_NEIGHBOURS)
      .map(
        (neighbour) => `- ${VERBS[neighbour.kind]} \`${neighbour.type.name}\` — ${location(neighbour.type)}`,
      ),
    '',
  );
}

function pushRoles(snapshot: Snapshot, id: string, out: string[]): void {
  const patterns = snapshot.patterns.filter(
    (pattern) => isSure(pattern) && pattern.roles.some((role) => role.typeId === id),
  );

  if (patterns.length)
    out.push(
      '## Rôle dans les patterns',
      '',
      ...patterns.flatMap((pattern) => [
        `Ici : **${[...new Set(pattern.roles.filter((role) => role.typeId === id).map((role) => role.role))].join(', ')}**.`,
        '',
        ...patternMarkdown(snapshot, pattern),
      ]),
    );
}

function pushInterfacesOf(snapshot: Snapshot, type: TypeDeclaration, out: string[]): void {
  const points = snapshot.interfaces.filter(
    (point) => point.handler.split('.')[0] === type.name && point.loc.file === type.file,
  );

  if (points.length)
    out.push(
      '## Interfaces',
      '',
      ...points.map(
        (point) =>
          `- ${ROLE[point.role]} ${point.label} (${point.tech})${linked(snapshot, point).length ? `, relié à ${linked(snapshot, point).join(', ')}` : ''}`,
      ),
      '',
    );
}
