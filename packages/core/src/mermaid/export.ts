import type {
  InterfacePoint,
  PatternInstance,
  ProjectLink,
  Snapshot,
  TypeDeclaration,
  Project,
} from '../model.ts';
import type { Review } from '../review/diff.ts';
import { projectName } from '../review/audit.ts';
import type { Diagram } from './parse.ts';

const MAX_LINK_LABELS = 3;
const MAX_MEMBER_TEXT = 48;
const MAX_CLASSES = 40;
const MAX_MEMBERS = 5;
const MAX_PACKAGES = 4;
const MAX_LINKED_ROLES = 24;
const MAX_ROLES = 20;
const MAX_LINKS = 40;

const HASHES = /#/g;
const DOUBLE_QUOTES = /"/g;
const LESS_THAN = /</g;
const GREATER_THAN = />/g;
const LINE_BREAKS = /[\r\n]+/g;
const NON_ALPHANUMERIC = /[^A-Za-z0-9]+/g;
const OUTER_UNDERSCORES = /^_|_$/g;
const BRACES = /[{}]/g;
const BLANKS = /\s+/g;
const RUST_TYPE_NOISE = /&mut |&|'\w+ |dyn |\bimpl /g;
const ANGLE_BRACKETS = /[<>]/g;
const NON_WORD = /[^\w]/g;
const SEPARATORS = /[;#]/g;

const escaped = (text: string) =>
  text
    .replace(HASHES, '#35;')
    .replace(DOUBLE_QUOTES, '#quot;')
    .replace(LESS_THAN, '#lt;')
    .replace(GREATER_THAN, '#gt;')
    .replace(LINE_BREAKS, ' ');

/** Identifiants stables et valides : préfixés, sans mot réservé possible. */
class Ids {
  #names = new Map<string, string>();
  #used = new Set<string>();
  get(key: string, hint = key): string {
    let id = this.#names.get(key);

    if (!id) {
      const base = 'n_' + (hint.replace(NON_ALPHANUMERIC, '_').replace(OUTER_UNDERSCORES, '') || 'x');

      id = base;
      for (let index = 2; this.#used.has(id); index++) id = `${base}_${index}`;
      this.#used.add(id);
      this.#names.set(key, id);
    }

    return id;
  }
  /** Identifiant Mermaid → clé d'origine, pour rendre les nœuds cliquables. */
  into(targets?: Targets): void {
    if (targets) for (const [key, value] of this.#names) targets[value] = key;
  }
}
export type Targets = Record<string, string>;

const CLASSES = [
  'classDef ajoute fill:#d7f5df,stroke:#1a7f37,color:#0b3d1a,stroke-width:2px',
  'classDef retire fill:#ffe0de,stroke:#cf222e,color:#5c0f14,stroke-dasharray:5 4',
  'classDef canal fill:#fff3cf,stroke:#9a6700,color:#4d3400',
  'classDef externe fill:#eef0f3,stroke:#8c959f,color:#424a53,stroke-dasharray:3 3',
].map((label) => '  ' + label);

const LANG_LABEL: Record<string, string> = { typescript: 'TS', java: 'Java', rust: 'Rust' };

const BUILD_LABEL: Record<string, string> = {
  maven: 'Maven',
  gradle: 'Gradle',
  cargo: 'Cargo',
  npm: 'npm',
  nx: 'Nx',
  aucun: '',
};

interface MapOptions {
  review?: Review;
  kinds?: ProjectLink['kind'][];
  external?: boolean;
  targets?: Targets;
}

/** Carte des modules et de leurs liens : bibliothèques, HTTP, gRPC, canaux de messages. */
export function modulesMap(snapshot: Snapshot, options: MapOptions = {}): string {
  return new ModulesMap(snapshot, options).run();
}

class ModulesMap {
  private readonly options: MapOptions;
  private readonly snapshot: Snapshot;
  private readonly ids = new Ids();
  private readonly out = ['flowchart LR'];
  private readonly review: Review | undefined;
  private readonly extra: Project[];
  private readonly all: Project[];
  private readonly addedP: Set<string>;
  private readonly goneP: Set<string>;
  private readonly kept: ProjectLink[];
  private readonly linked: Set<string>;
  private readonly shown: Project[];
  private readonly classLines: string[] = [];
  // Liens regroupés par couple et par nature, pour rester lisible.
  private readonly lines: { text: string; mark?: 'ajoute' | 'retire' }[] = [];
  private added!: Set<string>;
  private removed!: ProjectLink[];
  private readonly pairs = new Map<
    string,
    { link: ProjectLink; labels: Set<string>; mark?: 'ajoute' | 'retire' }
  >();
  private readonly channels = new Map<string, Set<string>>();

  constructor(snapshot: Snapshot, options: MapOptions = {}) {
    this.options = options;
    this.snapshot = snapshot;
    this.review = this.options.review;
    this.extra = this.review ? this.review.modules.removed : [];
    this.all = [...this.snapshot.projects, ...this.extra];
    this.addedP = new Set(this.review?.modules.added.map((project) => project.id));
    this.goneP = new Set(this.extra.map((project) => project.id));

    this.kept = this.options.kinds
      ? this.snapshot.links.filter((link) => this.options.kinds!.includes(link.kind))
      : this.snapshot.links;

    this.linked = new Set(this.kept.flatMap((link) => [link.from, link.to]));
    this.shown = this.all.filter((project) => project.files > 0 || this.linked.has(project.id));
  }

  run(): string {
    this.all
      .filter(
        (project) => !project.parent || !this.all.some((otherProject) => otherProject.id === project.parent),
      )
      .forEach((project) => this.visit(project.id, '  '));

    this.added = new Set(this.review?.links.added.map(this.key));

    this.removed = (this.review?.links.removed ?? []).filter(
      (link) => !this.options.kinds || this.options.kinds.includes(link.kind),
    );

    this.pairLinks();
    this.writeLinks();
    this.writeExternal();
    this.styleLinks();
    if (this.classLines.length) this.out.push(...CLASSES, ...this.classLines);

    this.ids.into(this.options.targets);

    return this.out.join('\n');
  }

  private readonly key = (link: ProjectLink): string =>
    `${link.kind}|${link.from}>${link.to}|${link.kind === 'library' ? '' : link.label}`;

  private pairLinks(): void {
    for (const [links, base] of [
      [this.kept, undefined],
      [this.removed, 'retire'],
    ] as const)
      for (const link of links) {
        const mark = base ?? (this.added.has(this.key(link)) ? 'ajoute' : undefined);

        if (link.kind === 'message') {
          const channelId = this.ids.get(`c:${link.channel}`, link.label);

          if (!this.channels.has(link.channel!)) {
            this.channels.set(link.channel!, new Set());
            this.out.push(`  ${channelId}(["${escaped(link.label)}<br/>${escaped(link.tech)}"])`);
            this.classLines.push(`  class ${channelId} canal`);
          }

          // Un demi-lien n'est nouveau (ou retiré) que si aucun autre échange ne l'empruntait.
          const half = (side: 'from' | 'to', targets: string) => {
            if (this.channels.get(link.channel!)!.has(targets)) return;
            this.channels.get(link.channel!)!.add(targets);

            const other =
              this.review &&
              (mark === 'ajoute' ? this.review.base.links : mark === 'retire' ? this.review.head.links : []);

            this.lines.push({
              text: targets,
              mark: other?.some(
                (otherLink) => otherLink.channel === link.channel && otherLink[side] === link[side],
              )
                ? undefined
                : mark,
            });
          };

          half('from', `${this.ids.get(`p:${link.from}`)} -.-> ${channelId}`);
          half('to', `${channelId} -.-> ${this.ids.get(`p:${link.to}`)}`);
        } else this.push(link, mark);
      }
  }

  private writeLinks(): void {
    for (const { link: link, labels, mark } of this.pairs.values()) {
      const [first, second] = [this.ids.get(`p:${link.from}`), this.ids.get(`p:${link.to}`)];
      const otherLabels = [...labels];

      const label =
        otherLabels.slice(0, MAX_LINK_LABELS).join('<br/>') +
        (otherLabels.length > MAX_LINK_LABELS ? `<br/>+${otherLabels.length - MAX_LINK_LABELS}` : '');

      this.lines.push({
        text:
          link.kind === 'library'
            ? `${first} --> ${second}`
            : `${first} ==>|"${link.kind === 'grpc' ? 'gRPC ' : ''}${label.split('<br/>').map(escaped).join('<br/>')}"| ${second}`,
        mark,
      });
    }
  }

  private writeExternal(): void {
    if (this.options.external)
      for (const [host, points] of groupBy(
        this.snapshot.interfaces.filter(
          (point) =>
            point.kind === 'http' &&
            point.role === 'client' &&
            point.host &&
            !this.snapshot.links.some(
              (link) =>
                link.kind === 'http' &&
                link.from === point.project &&
                link.evidence.some(
                  (location) => location.file === point.loc.file && location.line === point.loc.line,
                ),
            ),
        ),
        (point) => point.host!,
      )) {
        const name = this.ids.get(`x:${host}`, host);

        this.out.push(`  ${name}{{"${escaped(host)}"}}`);
        this.classLines.push(`  class ${name} externe`);
        for (const path of new Set(points.map((point) => point.project)))
          this.lines.push({ text: `${this.ids.get(`p:${path}`)} ==> ${name}` });
      }
  }

  private styleLinks(): void {
    this.out.push(...this.lines.map((line) => '  ' + line.text));

    const styled = { ajoute: [] as number[], retire: [] as number[] };

    this.lines.forEach((line, index) => line.mark && styled[line.mark].push(index));

    if (styled.ajoute.length)
      this.out.push(`  linkStyle ${styled.ajoute.join(',')} stroke:#1a7f37,stroke-width:3px`);

    if (styled.retire.length)
      this.out.push(
        `  linkStyle ${styled.retire.join(',')} stroke:#cf222e,stroke-width:2px,stroke-dasharray:5 4`,
      );
  }

  private childrenOf(id: string | undefined): Project[] {
    return this.all.filter((project) => project.parent === id && project.id !== id);
  }

  private declareModule(id: string, pad: string): void {
    const project = this.all.find((project) => project.id === id)!;
    const name = this.ids.get(`p:${project.id}`, project.name);

    this.out.push(
      `${pad}${name}["${escaped(project.name)}<br/>${[project.langs.map((language) => LANG_LABEL[language] ?? language).join('/') || BUILD_LABEL[project.build], project.types ? `${project.types} type${project.types > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')}"]`,
    );

    if (this.addedP.has(project.id)) this.classLines.push(`  class ${name} ajoute`);
    if (this.goneP.has(project.id)) this.classLines.push(`  class ${name} retire`);
  }

  private visit(id: string, pad: string): void {
    const project = this.all.find((project) => project.id === id)!;
    const projects = this.childrenOf(id);

    const visible = (quote: string): boolean =>
      this.shown.some((project) => project.id === quote) ||
      this.childrenOf(quote).some((project) => visible(project.id));

    const inner = projects.filter((project) => visible(project.id));

    // La racine n'apporte pas de regroupement utile : on ne l'encadre pas.
    if (id === '.' || !inner.length) {
      if (this.shown.includes(project)) this.declareModule(id, pad);
      inner.forEach((project) => this.visit(project.id, pad));

      return;
    }

    this.out.push(
      `${pad}subgraph ${this.ids.get(`g:${id}`, 'g ' + project.name)}["${escaped(project.name)}"]`,
    );
    if (this.shown.includes(project)) this.declareModule(id, pad + '  ');
    inner.forEach((project) => this.visit(project.id, pad + '  '));
    this.out.push(`${pad}end`);
  }

  private push(link: ProjectLink, mark?: 'ajoute' | 'retire'): void {
    const key = `${link.kind}|${link.from}|${link.to}|${mark ?? ''}`;
    const pair =
      this.pairs.get(key) ?? this.pairs.set(key, { link: link, labels: new Set(), mark }).get(key)!;

    if (link.kind !== 'library') pair.labels.add(link.label);
  }
}

const groupBy = <T>(items: T[], keyOf: (item: T) => string) => {
  const groups = new Map<string, T[]>();

  items.forEach((item) =>
    (groups.get(keyOf(item)) ?? groups.set(keyOf(item), []).get(keyOf(item))!).push(item),
  );

  return groups;
};

/** Packages d'un module et leurs dépendances. */
export function packagesMap(snapshot: Snapshot, project: string, targets?: Targets): string {
  const ids = new Ids();
  const modules = snapshot.modules.filter((module) => module.project === project);
  const inCycle = new Set(snapshot.moduleCycles.flat());
  const out = ['flowchart TB'];

  for (const module of modules)
    out.push(
      `  ${ids.get(module.id, module.name)}["${escaped(module.name)}<br/>${module.types} type${module.types > 1 ? 's' : ''}"]`,
    );

  const edges = snapshot.moduleEdges.filter(
    (edge) => edge.from.startsWith(project + '::') && edge.to.startsWith(project + '::'),
  );

  for (const edge of edges)
    out.push(`  ${ids.get(edge.from)} -->${edge.weight > 1 ? `|${edge.weight}|` : ''} ${ids.get(edge.to)}`);
  const cycles = modules.filter((module) => inCycle.has(module.id));

  if (cycles.length)
    out.push(...CLASSES, `  class ${cycles.map((module) => ids.get(module.id)).join(',')} retire`);
  ids.into(targets);

  return out.join('\n');
}

const generic = (text: string) => {
  // Mermaid note les génériques ~T~ et ne gère pas bien l'imbrication avec virgules.
  const targets = text.replace(BRACES, ' ').replace(BLANKS, ' ').replace(RUST_TYPE_NOISE, '').trim();

  return targets
    .replace(LESS_THAN, '~')
    .replace(GREATER_THAN, '~')
    .replace(DOUBLE_QUOTES, "'")
    .slice(0, MAX_MEMBER_TEXT);
};

const VISIBILITY_SIGNS = { public: '+', protected: '#', package: '~', private: '-' } as const;

export interface ClassOptions {
  max?: number;
  members?: number;
  marks?: Map<string, string>;
  targets?: Targets;
}

export function classDiagram(
  snapshot: Snapshot,
  types: TypeDeclaration[],
  options: ClassOptions = {},
): string {
  const max = options.max ?? MAX_CLASSES;

  const list =
    types.length > max
      ? [...types].sort((first, second) => degree(snapshot, second) - degree(snapshot, first)).slice(0, max)
      : types;

  const ids = new Ids();
  const set = new Set(list.map((targets) => targets.id));
  const out = ['classDiagram', '  direction LR'];

  if (types.length > list.length)
    out.push(`  %% ${types.length - list.length} type(s) masqué(s) : seuls les plus connectés sont affichés`);
  const maxMembers = options.members ?? MAX_MEMBERS;

  for (const targets of list) {
    pushClass({ ids, type: targets, options: options, maxMembers: maxMembers, out });
  }

  const ARROW = { extends: '--|>', implements: '..|>', holds: '-->', creates: '..>', uses: '..>' };

  for (const edge of snapshot.typeEdges)
    if (set.has(edge.from) && set.has(edge.to))
      out.push(
        `  ${ids.get(edge.from)} ${ARROW[edge.kind]} ${ids.get(edge.to)}${edge.kind === 'creates' ? ' : crée' : ''}`,
      );
  ids.into(options.targets);

  return out.join('\n');
}

interface PushClassInput {
  ids: Ids;
  type: TypeDeclaration;
  options: ClassOptions;
  maxMembers: number;
  out: string[];
}

function pushClass({
  ids,
  type: targets,
  options: options,
  maxMembers: maxMembers,
  out,
}: PushClassInput): void {
  const id = ids.get(targets.id, targets.name);
  const body: string[] = [];

  const mark =
    options.marks?.get(targets.id) ??
    (targets.kind === 'class'
      ? targets.isAbstract
        ? 'abstract'
        : ''
      : targets.kind === 'alias'
        ? 'type'
        : targets.kind);

  if (mark) body.push(`<<${mark.replace(ANGLE_BRACKETS, '')}>>`);
  const fields = targets.fields.filter((field) => field.name !== '=');

  const callables = targets.methods
    .filter((callable) => callable.name !== '<init>' && callable.kind !== 'constructor')
    .sort(
      (first, second) =>
        Object.keys(VISIBILITY_SIGNS).indexOf(first.visibility) -
        Object.keys(VISIBILITY_SIGNS).indexOf(second.visibility),
    );

  for (const variant of targets.variants.slice(0, maxMembers)) body.push(variant);
  if (targets.kind !== 'enum')
    for (const field of fields.slice(0, maxMembers))
      body.push(
        `${VISIBILITY_SIGNS[field.visibility]}${generic(field.type) || 'any'} ${field.name.replace(NON_WORD, '')}`,
      );
  for (const callable of callables.slice(0, maxMembers))
    body.push(
      `${VISIBILITY_SIGNS[callable.visibility]}${callable.name.replace(NON_WORD, '') || 'iterator'}(${callable.parameters.map((parameter) => generic(parameter.type || parameter.name)).join(', ')})${callable.isAbstract ? '*' : callable.isStatic ? '$' : ''} ${callable.returnType ? generic(callable.returnType) : ''}`.trimEnd(),
    );
  const more = Math.max(0, fields.length - maxMembers) + Math.max(0, callables.length - maxMembers);

  if (more && targets.kind !== 'enum') body.push(`… ${more} autres`);

  out.push(
    `  class ${id}["${escaped(targets.name)}"]${body.length ? ' {' : ''}`,
    ...body.map((second) => '    ' + second),
    ...(body.length ? ['  }'] : []),
  );
}

const degree = (snapshot: Snapshot, targets: TypeDeclaration) =>
  snapshot.metrics[targets.id].fanIn + snapshot.metrics[targets.id].fanOut;

/** Couches d'un style d'architecture : liens réels comptés, dépendances interdites en rouge. */
function layersDiagram(pattern: PatternInstance): string {
  const ids = new Ids();
  const links = pattern.layers!;
  const out = ['flowchart TB'];

  for (const link of links)
    out.push(
      `  ${ids.get(link.name)}["${escaped(link.name)}<br/>${[...link.packages.slice(0, MAX_PACKAGES).map(escaped), ...(link.packages.length > MAX_PACKAGES ? [`+${link.packages.length - MAX_PACKAGES}`] : [])].join('<br/>')}<br/>${link.files} fichier${link.files > 1 ? 's' : ''}"]`,
    );
  const bad: number[] = [];

  pattern.layerEdges!.forEach((edge, index) => {
    out.push(
      `  ${ids.get(edge.from)} ${edge.forbidden ? '==>' : '-->'}|${edge.forbidden ? `interdit : ${edge.count}` : edge.count}| ${ids.get(edge.to)}`,
    );

    if (edge.forbidden) bad.push(index);
  });

  if (bad.length) out.push(`  linkStyle ${bad.join(',')} stroke:#cf222e,stroke-width:3px`);

  return out.join('\n');
}

export function patternDiagram(snapshot: Snapshot, pattern: PatternInstance, targets?: Targets): string {
  if (pattern.layers) return layersDiagram(pattern);

  if (pattern.relations) {
    return relationsDiagram(pattern, pattern.relations, targets);
  }

  if (!pattern.roles.some((role) => role.typeId)) {
    return rolesDiagram(pattern, snapshot);
  }

  const marks = new Map<string, string>();

  for (const role of pattern.roles)
    if (role.typeId && !marks.has(role.typeId)) marks.set(role.typeId, role.role);

  const base = classDiagram(
    snapshot,
    snapshot.types.filter((targets) => marks.has(targets.id)),
    { marks, members: 4, max: 14, targets },
  );

  const free = pattern.roles.filter((role) => !role.typeId);

  return (
    base +
    free
      .map((role, index) => `\n  class libre${index}["${escaped(role.name)}"] {\n    <<${role.role}>>\n  }`)
      .join('')
  );
}

function relationsDiagram(
  pattern: PatternInstance,
  relations: NonNullable<PatternInstance['relations']>,
  targets: Targets | undefined,
): string {
  const ids = new Ids();
  const linked = new Set(relations.flatMap((edge) => [edge.from, edge.to]));
  const seen = new Map<string, PatternInstance['roles'][number]>();

  for (const role of pattern.roles)
    if (linked.has(role.name) && !seen.has(role.name) && seen.size < MAX_LINKED_ROLES)
      seen.set(role.name, role);

  const id = (name: string) => {
    const role = seen.get(name)!;
    const key = ids.get(role.typeId ?? name, name);

    if (role.typeId && targets) targets[key] = role.typeId;

    return key;
  };

  const ARROW = { utilise: '-->', réalise: '-.->', contient: '---' };

  return [
    'flowchart LR',
    ...[...seen.values()].map(
      (role) => `  ${id(role.name)}["${escaped(role.name)}<br/>${escaped(role.role)}"]`,
    ),
    ...relations
      .filter((edge) => seen.has(edge.from) && seen.has(edge.to))
      .map((edge) => `  ${id(edge.from)} ${ARROW[edge.kind]}|${edge.kind}| ${id(edge.to)}`),
  ].join('\n');
}

function rolesDiagram(pattern: PatternInstance, snapshot: Snapshot): string {
  const ids = new Ids();

  return [
    'flowchart LR',
    ...pattern.roles
      .slice(0, MAX_ROLES)
      .map((role) => `  ${ids.get(role.name)}["${escaped(role.name)}<br/>${escaped(role.role)}"]`),
    ...snapshot.links
      .filter(
        (link) =>
          pattern.roles.some((role) => role.projectId === link.from) &&
          pattern.roles.some((role) => role.projectId === link.to),
      )
      .map(
        (link) =>
          `  ${ids.get(projectName(snapshot, link.from))} ${link.kind === 'message' ? '-.->' : link.kind === 'library' ? '-->' : '==>'}${link.kind === 'library' ? '' : `|"${escaped(link.label)}"|`} ${ids.get(projectName(snapshot, link.to))}`,
      ),
  ].join('\n');
}

/** Échanges d'un point d'entrée HTTP jusqu'aux autres modules. */
export function interfacesSequence(snapshot: Snapshot): string {
  const ids = new Ids();
  const links = snapshot.links.filter((link) => link.kind !== 'library').slice(0, MAX_LINKS);

  const parts = new Set(
    links.flatMap((link) =>
      link.kind === 'message'
        ? [`p:${link.from}`, `c:${link.channel}`, `p:${link.to}`]
        : [`p:${link.from}`, `p:${link.to}`],
    ),
  );

  const out = ['sequenceDiagram'];

  for (const part of parts)
    out.push(
      `  participant ${ids.get(part)} as ${part.startsWith('p:') ? projectName(snapshot, part.slice(2)) : part.slice(2).replace(':', ' ')}`,
    );
  const seen = new Set<string>();

  const add = (label: string) => {
    if (!seen.has(label)) {
      seen.add(label);
      out.push('  ' + label);
    }
  };

  for (const link of links) {
    if (link.kind === 'message') {
      add(`${ids.get(`p:${link.from}`)}-)${ids.get(`c:${link.channel}`)}: émet`);
      add(`${ids.get(`c:${link.channel}`)}-)${ids.get(`p:${link.to}`)}: reçoit`);
    } else
      add(
        `${ids.get(`p:${link.from}`)}->>${ids.get(`p:${link.to}`)}: ${link.label.replace(SEPARATORS, ' ')}`,
      );
  }

  return out.join('\n');
}

/** Réécrit un diagramme importé, normalisé. */
export function renderDiagram(diagram: Diagram): string {
  const ids = new Ids();
  const out: string[] = [];

  if (diagram.type === 'flowchart') {
    renderFlowchart(out, diagram, ids);
  } else {
    renderClasses(out, diagram, ids);
  }

  return out.join('\n');
}

function renderFlowchart(out: string[], diagram: Diagram, ids: Ids): void {
  out.push(`flowchart ${diagram.direction}`);

  const BRACKETS: Record<string, [string, string]> = {
    stadium: ['([', '])'],
    round: ['(', ')'],
    cylinder: ['[(', ')]'],
    circle: ['((', '))'],
    diamond: ['{', '}'],
    hexagon: ['{{', '}}'],
    subroutine: ['[[', ']]'],
  };

  const label = (text: string) => text.split('\n').map(escaped).join('<br/>');

  const emit = (group: string | undefined, pad: string) => {
    for (const node of diagram.nodes.filter((node) => node.group === group)) {
      const [first, second] = BRACKETS[node.shape] ?? ['[', ']'];

      out.push(`${pad}${ids.get(node.id)}${first}"${label(node.label)}"${second}`);
    }

    for (const otherGroup of diagram.groups.filter((otherGroup) => otherGroup.parent === group)) {
      out.push(`${pad}subgraph ${ids.get(otherGroup.id)}["${label(otherGroup.label)}"]`);
      emit(otherGroup.id, pad + '  ');
      out.push(`${pad}end`);
    }
  };

  emit(undefined, '  ');
  for (const edge of diagram.edges)
    out.push(
      `  ${ids.get(edge.from)} ${edge.dotted ? '-.->' : '-->'}${edge.label ? `|"${label(edge.label)}"|` : ''} ${ids.get(edge.to)}`,
    );
}

function renderClasses(out: string[], diagram: Diagram, ids: Ids): void {
  out.push('classDiagram', `  direction ${diagram.direction}`);

  for (const node of diagram.nodes) {
    const body = [
      ...(node.stereotype ? [`<<${node.stereotype}>>`] : []),
      ...node.members.map((member) => member.replace(LESS_THAN, '~').replace(GREATER_THAN, '~')),
    ];

    out.push(
      `  class ${ids.get(node.id)}["${escaped(node.label)}"]${body.length ? ' {' : ''}`,
      ...body.map((member) => '    ' + member),
      ...(body.length ? ['  }'] : []),
    );
  }

  const ARROWS = { extends: '--|>', implements: '..|>', holds: '-->', uses: '..>', flux: '-->' };

  for (const edge of diagram.edges)
    out.push(
      `  ${ids.get(edge.from)} ${ARROWS[edge.kind]} ${ids.get(edge.to)}${edge.label ? ` : ${escaped(edge.label)}` : ''}`,
    );
}

export type { InterfacePoint };
