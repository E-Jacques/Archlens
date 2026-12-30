import type { InterfacePoint, PatternInstance, ProjectLink, Snapshot, TypeDecl, Project } from '../model.ts';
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

const esc = (s: string) =>
  s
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
      for (let i = 2; this.#used.has(id); i++) id = `${base}_${i}`;
      this.#used.add(id);
      this.#names.set(key, id);
    }

    return id;
  }
  /** Identifiant Mermaid → clé d'origine, pour rendre les nœuds cliquables. */
  into(t?: Targets): void {
    if (t) for (const [k, v] of this.#names) t[v] = k;
  }
}
export type Targets = Record<string, string>;

const CLASSES = [
  'classDef ajoute fill:#d7f5df,stroke:#1a7f37,color:#0b3d1a,stroke-width:2px',
  'classDef retire fill:#ffe0de,stroke:#cf222e,color:#5c0f14,stroke-dasharray:5 4',
  'classDef canal fill:#fff3cf,stroke:#9a6700,color:#4d3400',
  'classDef externe fill:#eef0f3,stroke:#8c959f,color:#424a53,stroke-dasharray:3 3',
].map((l) => '  ' + l);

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
export function modulesMap(s: Snapshot, o: MapOptions = {}): string {
  return new ModulesMap(s, o).run();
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

  constructor(s: Snapshot, o: MapOptions = {}) {
    this.options = o;
    this.snapshot = s;
    this.review = this.options.review;
    this.extra = this.review ? this.review.modules.removed : [];
    this.all = [...this.snapshot.projects, ...this.extra];
    this.addedP = new Set(this.review?.modules.added.map((p) => p.id));
    this.goneP = new Set(this.extra.map((p) => p.id));

    this.kept = this.options.kinds
      ? this.snapshot.links.filter((l) => this.options.kinds!.includes(l.kind))
      : this.snapshot.links;

    this.linked = new Set(this.kept.flatMap((l) => [l.from, l.to]));
    this.shown = this.all.filter((p) => p.files > 0 || this.linked.has(p.id));
  }

  run(): string {
    this.all
      .filter((p) => !p.parent || !this.all.some((q) => q.id === p.parent))
      .forEach((p) => this.visit(p.id, '  '));

    this.added = new Set(this.review?.links.added.map(this.key));

    this.removed = (this.review?.links.removed ?? []).filter(
      (l) => !this.options.kinds || this.options.kinds.includes(l.kind),
    );

    this.pairLinks();
    this.writeLinks();
    this.writeExternal();
    this.styleLinks();
    if (this.classLines.length) this.out.push(...CLASSES, ...this.classLines);

    this.ids.into(this.options.targets);

    return this.out.join('\n');
  }

  private readonly key = (l: ProjectLink): string =>
    `${l.kind}|${l.from}>${l.to}|${l.kind === 'library' ? '' : l.label}`;

  private pairLinks(): void {
    for (const [ls, base] of [
      [this.kept, undefined],
      [this.removed, 'retire'],
    ] as const)
      for (const l of ls) {
        const mark = base ?? (this.added.has(this.key(l)) ? 'ajoute' : undefined);

        if (l.kind === 'message') {
          const c = this.ids.get(`c:${l.channel}`, l.label);

          if (!this.channels.has(l.channel!)) {
            this.channels.set(l.channel!, new Set());
            this.out.push(`  ${c}(["${esc(l.label)}<br/>${esc(l.tech)}"])`);
            this.classLines.push(`  class ${c} canal`);
          }

          // Un demi-lien n'est nouveau (ou retiré) que si aucun autre échange ne l'empruntait.
          const half = (side: 'from' | 'to', t: string) => {
            if (this.channels.get(l.channel!)!.has(t)) return;
            this.channels.get(l.channel!)!.add(t);

            const other =
              this.review &&
              (mark === 'ajoute' ? this.review.base.links : mark === 'retire' ? this.review.head.links : []);

            this.lines.push({
              text: t,
              mark: other?.some((x) => x.channel === l.channel && x[side] === l[side]) ? undefined : mark,
            });
          };

          half('from', `${this.ids.get(`p:${l.from}`)} -.-> ${c}`);
          half('to', `${c} -.-> ${this.ids.get(`p:${l.to}`)}`);
        } else this.push(l, mark);
      }
  }

  private writeLinks(): void {
    for (const { link: l, labels, mark } of this.pairs.values()) {
      const [a, b] = [this.ids.get(`p:${l.from}`), this.ids.get(`p:${l.to}`)];
      const ls = [...labels];

      const label =
        ls.slice(0, MAX_LINK_LABELS).join('<br/>') +
        (ls.length > MAX_LINK_LABELS ? `<br/>+${ls.length - MAX_LINK_LABELS}` : '');

      this.lines.push({
        text:
          l.kind === 'library'
            ? `${a} --> ${b}`
            : `${a} ==>|"${l.kind === 'grpc' ? 'gRPC ' : ''}${label.split('<br/>').map(esc).join('<br/>')}"| ${b}`,
        mark,
      });
    }
  }

  private writeExternal(): void {
    if (this.options.external)
      for (const [host, ps] of groupBy(
        this.snapshot.interfaces.filter(
          (i) =>
            i.kind === 'http' &&
            i.role === 'client' &&
            i.host &&
            !this.snapshot.links.some(
              (l) =>
                l.kind === 'http' &&
                l.from === i.project &&
                l.evidence.some((e) => e.file === i.loc.file && e.line === i.loc.line),
            ),
        ),
        (i) => i.host!,
      )) {
        const n = this.ids.get(`x:${host}`, host);

        this.out.push(`  ${n}{{"${esc(host)}"}}`);
        this.classLines.push(`  class ${n} externe`);
        for (const p of new Set(ps.map((i) => i.project)))
          this.lines.push({ text: `${this.ids.get(`p:${p}`)} ==> ${n}` });
      }
  }

  private styleLinks(): void {
    this.out.push(...this.lines.map((l) => '  ' + l.text));

    const styled = { ajoute: [] as number[], retire: [] as number[] };

    this.lines.forEach((l, i) => l.mark && styled[l.mark].push(i));

    if (styled.ajoute.length)
      this.out.push(`  linkStyle ${styled.ajoute.join(',')} stroke:#1a7f37,stroke-width:3px`);

    if (styled.retire.length)
      this.out.push(
        `  linkStyle ${styled.retire.join(',')} stroke:#cf222e,stroke-width:2px,stroke-dasharray:5 4`,
      );
  }

  private childrenOf(id: string | undefined): Project[] {
    return this.all.filter((p) => p.parent === id && p.id !== id);
  }

  private declareModule(id: string, pad: string): void {
    const p = this.all.find((x) => x.id === id)!;
    const n = this.ids.get(`p:${p.id}`, p.name);

    this.out.push(
      `${pad}${n}["${esc(p.name)}<br/>${[p.langs.map((l) => LANG_LABEL[l] ?? l).join('/') || BUILD_LABEL[p.build], p.types ? `${p.types} type${p.types > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')}"]`,
    );

    if (this.addedP.has(p.id)) this.classLines.push(`  class ${n} ajoute`);
    if (this.goneP.has(p.id)) this.classLines.push(`  class ${n} retire`);
  }

  private visit(id: string, pad: string): void {
    const p = this.all.find((x) => x.id === id)!;
    const ch = this.childrenOf(id);

    const visible = (q: string): boolean =>
      this.shown.some((x) => x.id === q) || this.childrenOf(q).some((c) => visible(c.id));

    const inner = ch.filter((c) => visible(c.id));

    // La racine n'apporte pas de regroupement utile : on ne l'encadre pas.
    if (id === '.' || !inner.length) {
      if (this.shown.includes(p)) this.declareModule(id, pad);
      inner.forEach((c) => this.visit(c.id, pad));

      return;
    }

    this.out.push(`${pad}subgraph ${this.ids.get(`g:${id}`, 'g ' + p.name)}["${esc(p.name)}"]`);
    if (this.shown.includes(p)) this.declareModule(id, pad + '  ');
    inner.forEach((c) => this.visit(c.id, pad + '  '));
    this.out.push(`${pad}end`);
  }

  private push(l: ProjectLink, mark?: 'ajoute' | 'retire'): void {
    const k = `${l.kind}|${l.from}|${l.to}|${mark ?? ''}`;
    const e = this.pairs.get(k) ?? this.pairs.set(k, { link: l, labels: new Set(), mark }).get(k)!;

    if (l.kind !== 'library') e.labels.add(l.label);
  }
}

const groupBy = <T>(a: T[], k: (x: T) => string) => {
  const m = new Map<string, T[]>();

  a.forEach((x) => (m.get(k(x)) ?? m.set(k(x), []).get(k(x))!).push(x));

  return m;
};

/** Packages d'un module et leurs dépendances. */
export function packagesMap(s: Snapshot, project: string, targets?: Targets): string {
  const ids = new Ids();
  const mods = s.modules.filter((m) => m.project === project);
  const inCycle = new Set(s.moduleCycles.flat());
  const out = ['flowchart TB'];

  for (const m of mods)
    out.push(`  ${ids.get(m.id, m.name)}["${esc(m.name)}<br/>${m.types} type${m.types > 1 ? 's' : ''}"]`);

  const edges = s.moduleEdges.filter(
    (e) => e.from.startsWith(project + '::') && e.to.startsWith(project + '::'),
  );

  for (const e of edges)
    out.push(`  ${ids.get(e.from)} -->${e.weight > 1 ? `|${e.weight}|` : ''} ${ids.get(e.to)}`);
  const cyc = mods.filter((m) => inCycle.has(m.id));

  if (cyc.length) out.push(...CLASSES, `  class ${cyc.map((m) => ids.get(m.id)).join(',')} retire`);
  ids.into(targets);

  return out.join('\n');
}

const generic = (s: string) => {
  // Mermaid note les génériques ~T~ et ne gère pas bien l'imbrication avec virgules.
  const t = s.replace(BRACES, ' ').replace(BLANKS, ' ').replace(RUST_TYPE_NOISE, '').trim();

  return t
    .replace(LESS_THAN, '~')
    .replace(GREATER_THAN, '~')
    .replace(DOUBLE_QUOTES, "'")
    .slice(0, MAX_MEMBER_TEXT);
};

const VIS = { public: '+', protected: '#', package: '~', private: '-' } as const;

export interface ClassOptions {
  max?: number;
  members?: number;
  marks?: Map<string, string>;
  targets?: Targets;
}

export function classDiagram(s: Snapshot, types: TypeDecl[], o: ClassOptions = {}): string {
  const max = o.max ?? MAX_CLASSES;

  const list =
    types.length > max ? [...types].sort((a, b) => degree(s, b) - degree(s, a)).slice(0, max) : types;

  const ids = new Ids();
  const set = new Set(list.map((t) => t.id));
  const out = ['classDiagram', '  direction LR'];

  if (types.length > list.length)
    out.push(`  %% ${types.length - list.length} type(s) masqué(s) : seuls les plus connectés sont affichés`);
  const nm = o.members ?? MAX_MEMBERS;

  for (const t of list) {
    pushClass({ ids, type: t, options: o, maxMembers: nm, out });
  }

  const ARROW = { extends: '--|>', implements: '..|>', holds: '-->', creates: '..>', uses: '..>' };

  for (const e of s.typeEdges)
    if (set.has(e.from) && set.has(e.to))
      out.push(
        `  ${ids.get(e.from)} ${ARROW[e.kind]} ${ids.get(e.to)}${e.kind === 'creates' ? ' : crée' : ''}`,
      );
  ids.into(o.targets);

  return out.join('\n');
}

interface PushClassInput {
  ids: Ids;
  type: TypeDecl;
  options: ClassOptions;
  maxMembers: number;
  out: string[];
}

function pushClass({ ids, type: t, options: o, maxMembers: nm, out }: PushClassInput): void {
  const id = ids.get(t.id, t.name);
  const body: string[] = [];

  const st =
    o.marks?.get(t.id) ??
    (t.kind === 'class' ? (t.isAbstract ? 'abstract' : '') : t.kind === 'alias' ? 'type' : t.kind);

  if (st) body.push(`<<${st.replace(ANGLE_BRACKETS, '')}>>`);
  const fs = t.fields.filter((f) => f.name !== '=');

  const ms = t.methods
    .filter((m) => m.name !== '<init>' && m.kind !== 'constructor')
    .sort((a, b) => Object.keys(VIS).indexOf(a.visibility) - Object.keys(VIS).indexOf(b.visibility));

  for (const v of t.variants.slice(0, nm)) body.push(v);
  if (t.kind !== 'enum')
    for (const f of fs.slice(0, nm))
      body.push(`${VIS[f.visibility]}${generic(f.type) || 'any'} ${f.name.replace(NON_WORD, '')}`);
  for (const m of ms.slice(0, nm))
    body.push(
      `${VIS[m.visibility]}${m.name.replace(NON_WORD, '') || 'iterator'}(${m.parameters.map((p) => generic(p.type || p.name)).join(', ')})${m.isAbstract ? '*' : m.isStatic ? '$' : ''} ${m.returnType ? generic(m.returnType) : ''}`.trimEnd(),
    );
  const more = Math.max(0, fs.length - nm) + Math.max(0, ms.length - nm);

  if (more && t.kind !== 'enum') body.push(`… ${more} autres`);

  out.push(
    `  class ${id}["${esc(t.name)}"]${body.length ? ' {' : ''}`,
    ...body.map((b) => '    ' + b),
    ...(body.length ? ['  }'] : []),
  );
}

const degree = (s: Snapshot, t: TypeDecl) => s.metrics[t.id].fanIn + s.metrics[t.id].fanOut;

/** Couches d'un style d'architecture : liens réels comptés, dépendances interdites en rouge. */
function layersDiagram(p: PatternInstance): string {
  const ids = new Ids();
  const ls = p.layers!;
  const out = ['flowchart TB'];

  for (const l of ls)
    out.push(
      `  ${ids.get(l.name)}["${esc(l.name)}<br/>${[...l.packages.slice(0, MAX_PACKAGES).map(esc), ...(l.packages.length > MAX_PACKAGES ? [`+${l.packages.length - MAX_PACKAGES}`] : [])].join('<br/>')}<br/>${l.files} fichier${l.files > 1 ? 's' : ''}"]`,
    );
  const bad: number[] = [];

  p.layerEdges!.forEach((e, i) => {
    out.push(
      `  ${ids.get(e.from)} ${e.forbidden ? '==>' : '-->'}|${e.forbidden ? `interdit : ${e.count}` : e.count}| ${ids.get(e.to)}`,
    );

    if (e.forbidden) bad.push(i);
  });

  if (bad.length) out.push(`  linkStyle ${bad.join(',')} stroke:#cf222e,stroke-width:3px`);

  return out.join('\n');
}

export function patternDiagram(s: Snapshot, p: PatternInstance, targets?: Targets): string {
  if (p.layers) return layersDiagram(p);

  if (p.relations) {
    return relationsDiagram(p, p.relations, targets);
  }

  if (!p.roles.some((r) => r.typeId)) {
    return rolesDiagram(p, s);
  }

  const marks = new Map<string, string>();

  for (const r of p.roles) if (r.typeId && !marks.has(r.typeId)) marks.set(r.typeId, r.role);

  const base = classDiagram(
    s,
    s.types.filter((t) => marks.has(t.id)),
    { marks, members: 4, max: 14, targets },
  );

  const free = p.roles.filter((r) => !r.typeId);

  return (
    base + free.map((r, i) => `\n  class libre${i}["${esc(r.name)}"] {\n    <<${r.role}>>\n  }`).join('')
  );
}

function relationsDiagram(
  p: PatternInstance,
  relations: NonNullable<PatternInstance['relations']>,
  targets: Targets | undefined,
): string {
  const ids = new Ids();
  const linked = new Set(relations.flatMap((r) => [r.from, r.to]));
  const seen = new Map<string, PatternInstance['roles'][number]>();

  for (const r of p.roles)
    if (linked.has(r.name) && !seen.has(r.name) && seen.size < MAX_LINKED_ROLES) seen.set(r.name, r);

  const id = (name: string) => {
    const r = seen.get(name)!;
    const k = ids.get(r.typeId ?? name, name);

    if (r.typeId && targets) targets[k] = r.typeId;

    return k;
  };

  const ARROW = { utilise: '-->', réalise: '-.->', contient: '---' };

  return [
    'flowchart LR',
    ...[...seen.values()].map((r) => `  ${id(r.name)}["${esc(r.name)}<br/>${esc(r.role)}"]`),
    ...relations
      .filter((r) => seen.has(r.from) && seen.has(r.to))
      .map((r) => `  ${id(r.from)} ${ARROW[r.kind]}|${r.kind}| ${id(r.to)}`),
  ].join('\n');
}

function rolesDiagram(p: PatternInstance, s: Snapshot): string {
  const ids = new Ids();

  return [
    'flowchart LR',
    ...p.roles.slice(0, MAX_ROLES).map((r) => `  ${ids.get(r.name)}["${esc(r.name)}<br/>${esc(r.role)}"]`),
    ...s.links
      .filter((l) => p.roles.some((r) => r.projectId === l.from) && p.roles.some((r) => r.projectId === l.to))
      .map(
        (l) =>
          `  ${ids.get(projectName(s, l.from))} ${l.kind === 'message' ? '-.->' : l.kind === 'library' ? '-->' : '==>'}${l.kind === 'library' ? '' : `|"${esc(l.label)}"|`} ${ids.get(projectName(s, l.to))}`,
      ),
  ].join('\n');
}

/** Échanges d'un point d'entrée HTTP jusqu'aux autres modules. */
export function interfacesSequence(s: Snapshot): string {
  const ids = new Ids();
  const ls = s.links.filter((l) => l.kind !== 'library').slice(0, MAX_LINKS);

  const parts = new Set(
    ls.flatMap((l) =>
      l.kind === 'message' ? [`p:${l.from}`, `c:${l.channel}`, `p:${l.to}`] : [`p:${l.from}`, `p:${l.to}`],
    ),
  );

  const out = ['sequenceDiagram'];

  for (const p of parts)
    out.push(
      `  participant ${ids.get(p)} as ${p.startsWith('p:') ? projectName(s, p.slice(2)) : p.slice(2).replace(':', ' ')}`,
    );
  const seen = new Set<string>();

  const add = (l: string) => {
    if (!seen.has(l)) {
      seen.add(l);
      out.push('  ' + l);
    }
  };

  for (const l of ls) {
    if (l.kind === 'message') {
      add(`${ids.get(`p:${l.from}`)}-)${ids.get(`c:${l.channel}`)}: émet`);
      add(`${ids.get(`c:${l.channel}`)}-)${ids.get(`p:${l.to}`)}: reçoit`);
    } else add(`${ids.get(`p:${l.from}`)}->>${ids.get(`p:${l.to}`)}: ${l.label.replace(SEPARATORS, ' ')}`);
  }

  return out.join('\n');
}

/** Réécrit un diagramme importé, normalisé. */
export function renderDiagram(d: Diagram): string {
  const ids = new Ids();
  const out: string[] = [];

  if (d.type === 'flowchart') {
    renderFlowchart(out, d, ids);
  } else {
    renderClasses(out, d, ids);
  }

  return out.join('\n');
}

function renderFlowchart(out: string[], d: Diagram, ids: Ids): void {
  out.push(`flowchart ${d.direction}`);

  const B: Record<string, [string, string]> = {
    stadium: ['([', '])'],
    round: ['(', ')'],
    cylinder: ['[(', ')]'],
    circle: ['((', '))'],
    diamond: ['{', '}'],
    hexagon: ['{{', '}}'],
    subroutine: ['[[', ']]'],
  };

  const label = (s: string) => s.split('\n').map(esc).join('<br/>');

  const emit = (group: string | undefined, pad: string) => {
    for (const n of d.nodes.filter((x) => x.group === group)) {
      const [a, b] = B[n.shape] ?? ['[', ']'];

      out.push(`${pad}${ids.get(n.id)}${a}"${label(n.label)}"${b}`);
    }

    for (const g of d.groups.filter((x) => x.parent === group)) {
      out.push(`${pad}subgraph ${ids.get(g.id)}["${label(g.label)}"]`);
      emit(g.id, pad + '  ');
      out.push(`${pad}end`);
    }
  };

  emit(undefined, '  ');
  for (const e of d.edges)
    out.push(
      `  ${ids.get(e.from)} ${e.dotted ? '-.->' : '-->'}${e.label ? `|"${label(e.label)}"|` : ''} ${ids.get(e.to)}`,
    );
}

function renderClasses(out: string[], d: Diagram, ids: Ids): void {
  out.push('classDiagram', `  direction ${d.direction}`);

  for (const n of d.nodes) {
    const b = [
      ...(n.stereotype ? [`<<${n.stereotype}>>`] : []),
      ...n.members.map((m) => m.replace(LESS_THAN, '~').replace(GREATER_THAN, '~')),
    ];

    out.push(
      `  class ${ids.get(n.id)}["${esc(n.label)}"]${b.length ? ' {' : ''}`,
      ...b.map((m) => '    ' + m),
      ...(b.length ? ['  }'] : []),
    );
  }

  const A = { extends: '--|>', implements: '..|>', holds: '-->', uses: '..>', flux: '-->' };

  for (const e of d.edges)
    out.push(`  ${ids.get(e.from)} ${A[e.kind]} ${ids.get(e.to)}${e.label ? ` : ${esc(e.label)}` : ''}`);
}

export type { InterfacePoint };
