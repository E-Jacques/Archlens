import { roleOf } from '../analysis/roles.ts';
import type { EdgeKind, Fn, InterfacePoint, Snapshot, TypeDecl, FileFacts, BuildSystem } from '../model.ts';
import { isSource, isTest } from '../extract/index.ts';
import { msig, type Review, type FileChange } from './diff.ts';
import { projectName } from './audit.ts';

const MAX_NAMES = 4;
const MAX_ANNOTATION = 80;
/** Ordre de lecture : ce dont beaucoup dépendent d'abord, puis les routes et les messages. */
const MAX_DEPENDENTS_WEIGHT = 20;
const CONTRACT_WEIGHT = 5;
const PLAIN_DATA_WEIGHT = 5;

const SELF_PREFIX = /^(this|self)\./;
const SHORT_RECEIVER = /^[\w.]{1,30}$/;
const INHERITANCE_TEXT = /^(hérite de|réalise) /;
const VALUE_PREFIX = /^valeur /;
const TSX_FILE = /\.tsx$/;
const UPPERCASE_START = /^[A-Z]/;
const HOOK_NAME = /^use[A-Z]/;
const ADDED_OR_REMOVED_MARK = /^[+−] /;
const CHANGE_MARK = /^[+−~] /;
const INHERITED_TYPE = /^(?:hérite de|réalise) ([\w$.]+)/;

export type Status = 'ajouté' | 'retiré' | 'modifié';
/** Une ligne de changement à l'intérieur d'un élément. */
export interface Part {
  status?: Status;
  text: string;
  notes?: string[];
}
/** Un élément touché : classe, fonction, constante, route, message ou fichier. */
export interface Touch {
  id: string;
  name: string;
  kind: string;
  /** `Component`, `Service`… */
  role?: string;
  status: Status;
  project: string;
  package?: string;
  file: string;
  line: number;
  endLine: number;
  from?: string;
  parts: Part[];
  /** Combien d'autres types s'en servent. */
  dependents: number;
  /** Il a sa propre fiche dans la version de la branche. */
  hasType?: boolean;
  alert?: string;
}
export interface TouchedModule {
  id: string;
  name: string;
  status?: Status;
  build: string;
}
export interface TouchedLink {
  from: string;
  to: string;
  status: Status;
  kind: 'code' | 'http' | 'message' | 'grpc';
  labels: string[];
  broken?: boolean;
}
/** Une ligne de classe : propriété, méthode ou valeur. Sans statut, elle n'a pas changé. */
export interface Row {
  status?: Status;
  text: string;
}
/** Une classe du diagramme : touchée, ou voisine inchangée (sans statut) au bout d'une relation qui change. */
export interface ClassNode {
  id: string;
  name: string;
  kind: string;
  role?: string;
  abstract?: boolean;
  status?: Status;
  project: string;
  package: string;
  fields: Row[];
  methods: Row[];
  /** Ce qui change sur la classe elle-même : annotations, parents hors du dépôt, visibilité. */
  marks: Row[];
  /** Propriétés et méthodes inchangées, comptées sans être listées. */
  still?: { fields: number; methods: number };
}
/** Relation entre deux classes. Sans statut : inchangée, entre deux classes touchées. `was` : ce qu'elle était. */
export interface Relation {
  from: string;
  to: string;
  kind: EdgeKind;
  status?: Status;
  was?: EdgeKind;
}
/** Ce que la branche change, et rien d'autre. */
export interface Delta {
  modules: TouchedModule[];
  touches: Touch[];
  links: TouchedLink[];
  /** Liens apparus ou disparus entre deux éléments touchés. */
  edges: { from: string; to: string; kind: string; status: Status }[];
  /** Le diagramme de classes de la branche. */
  classes: { nodes: ClassNode[]; relations: Relation[] };
  /** Fichiers modifiés sans effet sur le fonctionnement, avec la raison. */
  quiet: { path: string; why: string }[];
}

const DOC = /\.(mdx?|txt|rst|adoc)$|(^|\/)(LICENSE|NOTICE|AUTHORS|CODEOWNERS)$/i;
const MEDIA = /\.(png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|mp[34]|pdf)$/i;

const LOCK =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|bun\.lockb?|gradle\.lockfile|Podfile\.lock)$/;

const TOOLING =
  /(^|\/)\.(gitignore|gitattributes|editorconfig|prettierrc[\w.]*|prettierignore|nvmrc|gitkeep)$/;

const whyQuiet = (path: string) =>
  isTest(path)
    ? 'test'
    : DOC.test(path)
      ? 'documentation'
      : MEDIA.test(path)
        ? 'image ou média'
        : LOCK.test(path)
          ? 'versions figées'
          : TOOLING.test(path)
            ? 'réglage d’éditeur ou de git'
            : undefined;

const callName = (c: Fn['calls'][number]) => {
  const recv = c.receiver?.replace(SELF_PREFIX, '');

  return c.isNew
    ? `new ${c.name}`
    : recv && SHORT_RECEIVER.test(recv) && recv !== 'this' && recv !== 'self'
      ? `${recv}.${c.name}`
      : c.name;
};

/** Ce qu'un corps de fonction se met à faire, ou cesse de faire, d'après ses appels. */
function behaviour(a: Fn, b: Fn): string[] {
  const [x, y] = [new Set(a.calls.map(callName)), new Set(b.calls.map(callName))];
  const more = [...y].filter((c) => !x.has(c));
  const less = [...x].filter((c) => !y.has(c));

  const list = (xs: string[]) =>
    `${xs.slice(0, MAX_NAMES).join(', ')}${xs.length > MAX_NAMES ? ` et ${xs.length - MAX_NAMES} autres` : ''}`;

  return [
    more.length ? `appelle désormais ${list(more)}` : '',
    less.length ? `n’appelle plus ${list(less)}` : '',
  ].filter(Boolean);
}

const marks = (f: Fn) =>
  f.annotations
    .map((x) => x.text)
    .sort()
    .join('\n');

const same = (a: Fn, b: Fn) => a.code === b.code && marks(a) === marks(b);
const label = (m: Fn) => (m.kind === 'constructor' ? `new ${msig(m)}` : msig(m));

/** Compare des fonctions par signature, puis rapproche par nom celles dont seule la signature a bougé. */
function functions(a: Fn[], b: Fn[]): { after?: Fn; before?: Fn }[] {
  const old = [...a];
  const out: { after?: Fn; before?: Fn }[] = [];
  const rest: Fn[] = [];

  const take = (ok: (x: Fn) => boolean) => {
    const i = old.findIndex(ok);

    return i < 0 ? undefined : old.splice(i, 1)[0];
  };

  for (const m of b) {
    const o = take((x) => msig(x) === msig(m) && x.kind === m.kind);

    if (o) {
      if (!same(o, m)) out.push({ after: o, before: m });
    } else rest.push(m);
  }

  for (const m of rest) out.push({ after: take((x) => x.name === m.name && x.kind === m.kind), before: m });

  return [...out, ...old.map((o) => ({ after: o }))];
}

function fnPart({ after: a, before: b }: { after?: Fn; before?: Fn }): Part {
  if (!a || !b) return { status: a ? 'retiré' : 'ajouté', text: label((b ?? a)!) };

  return {
    status: 'modifié',
    text: label(b),
    notes: [
      msig(a) !== msig(b) ? `était ${label(a)}` : '',
      ...behaviour(a, b),
      marks(a) !== marks(b) ? 'annotations différentes' : '',
    ].filter(Boolean),
  };
}

const realMethods = (t: TypeDecl) => t.methods.filter((m) => m.name !== '<init>');

const show = (f: TypeDecl['fields'][number]) =>
  f.name === '=' ? f.type : `${f.name}${f.type ? `: ${f.type}` : ''}`;

type TypeParts = { marks: Part[]; methods: Part[]; fields: Part[]; values: Part[] };

const flat = (p: TypeParts) => [
  ...p.marks.filter((x) => INHERITANCE_TEXT.test(x.text)),
  ...p.methods,
  ...p.fields,
  ...p.values,
  ...p.marks.filter((x) => !INHERITANCE_TEXT.test(x.text)),
];

function typeParts(a: TypeDecl, b: TypeDecl): TypeParts {
  const [out, methods, fields, values]: Part[][] = [[], [], [], []];

  const lists = (verb: string, x: string[], y: string[], out: Part[]) => {
    for (const v of y) if (!x.includes(v)) out.push({ status: 'ajouté', text: `${verb} ${v}`.trim() });
    for (const v of x) if (!y.includes(v)) out.push({ status: 'retiré', text: `${verb} ${v}`.trim() });
  };

  lists('hérite de', a.extends, b.extends, out);
  lists('réalise', a.implements, b.implements, out);
  methods.push(...functions(realMethods(a), realMethods(b)).map(fnPart));
  compareFields(a, b, fields);
  lists('valeur', a.variants, b.variants, values);

  const ann = (t: TypeDecl) =>
    t.annotations.map((x) => (x.text.length > MAX_ANNOTATION ? `${x.name}(…)` : x.text));

  const [x, y] = [a, b].map((t) => t.annotations.map((n) => n.text).join('\n'));
  // L'annotation qui donne son rôle à la classe est déjà dite par ce rôle : on n'en parle que si rien d'autre ne change.
  const role = roleOf(b)?.by;
  const other = (t: TypeDecl) => ann(t).filter((v) => !role || !new RegExp(`^@?${role}\\b`).test(v));

  if (x !== y) {
    const n = out.length;

    lists('annotation', other(a), other(b), out);
    if (out.length === n && !out.length && !methods.length && !fields.length && !values.length)
      out.push({
        status: 'modifié',
        text: role ? `réglages @${role}` : `annotation ${b.annotations.map((n) => n.name).join(', ')}`,
      });
  }

  if (a.isAbstract !== b.isAbstract)
    out.push({ status: 'modifié', text: b.isAbstract ? 'devient abstrait' : 'devient concret' });
  if (a.isExported !== b.isExported)
    out.push({
      status: 'modifié',
      text: b.isExported ? 'devient visible hors du fichier' : 'n’est plus exporté',
    });
  if (!out.length && !methods.length && !fields.length && !values.length && a.code !== b.code)
    out.push({ status: 'modifié', text: 'déclaration' });

  return { marks: out, methods, fields, values };
}

function compareFields(a: TypeDecl, b: TypeDecl, fields: Part[]): void {
  const was = new Map(a.fields.map((f) => [f.name, f]));

  for (const f of b.fields) {
    const o = was.get(f.name);

    was.delete(f.name);
    if (!o) fields.push({ status: 'ajouté', text: show(f) });
    else if (o.type !== f.type)
      fields.push({ status: 'modifié', text: show(f), notes: [`était ${show(o)}`] });
    else if (o.initializer !== f.initializer)
      fields.push({ status: 'modifié', text: show(f), notes: ['valeur initiale différente'] });
  }

  for (const f of was.values()) fields.push({ status: 'retiré', text: show(f) });
}

/** Une classe ajoutée ou retirée montre tout ce qu'elle contient ; une classe modifiée, seulement ce qui bouge. */
function classNode(t: TypeDecl, status?: Status, p?: TypeParts): ClassNode {
  const rows = (xs: Part[]): Row[] =>
    xs.map((x) => ({ status: x.status, text: x.text.replace(VALUE_PREFIX, '') }));

  const whole = status === 'ajouté' || status === 'retiré';
  const [fields, methods] = [[...t.fields.map(show), ...t.variants], realMethods(t).map(label)];
  const kept = (all: number, xs: Part[]) => all - xs.filter((x) => x.status !== 'retiré').length;

  return {
    id: t.id,
    name: t.name,
    kind: t.markup ? 'composant' : t.kind,
    role: roleOf(t)?.role,
    abstract: t.isAbstract || undefined,
    status,
    project: t.project,
    package: t.module,
    fields: whole ? fields.map((text) => ({ status, text })) : p ? rows([...p.fields, ...p.values]) : [],
    methods: whole ? methods.map((text) => ({ status, text })) : p ? rows(p.methods) : [],
    marks: p ? rows(p.marks) : [],
    still: p
      ? { fields: kept(fields.length, [...p.fields, ...p.values]), methods: kept(methods.length, p.methods) }
      : undefined,
  };
}

const kindOf = (f: Fn, path: string) =>
  TSX_FILE.test(path) && UPPERCASE_START.test(f.name)
    ? 'composant'
    : HOOK_NAME.test(f.name)
      ? 'hook'
      : 'fonction';

const POINT = { server: 'route', client: 'appel', publish: 'message émis', subscribe: 'message écouté' };

export function delta(r: Review): Delta {
  return new DeltaBuilder(r).run();
}

class DeltaBuilder {
  private readonly review: Review;
  private baseTypes!: Map<string, TypeDecl>;
  private edges!: { from: string; to: string; kind: string; status: 'ajouté' | 'retiré' }[];
  private classes!: { nodes: ClassNode[]; relations: Relation[] };
  private head!: Snapshot;
  private base!: Snapshot;
  private readonly touches: Touch[] = [];
  private readonly quiet: Delta['quiet'] = [];
  private baseFiles!: Map<string, FileFacts>;
  private headFiles!: Map<string, FileFacts>;
  // ---- Types : les ajouts, retraits et déplacements viennent de la revue ; les autres se comparent ici, corps compris.
  private readonly moved = new Map<string, string>();
  private readonly known = new Set<string>();
  private readonly nodes = new Map<string, ClassNode>();
  // ---- Fonctions, constantes et fichiers
  private readonly lost: Bit[] = [];
  private readonly fresh: Bit[] = [];
  private files!: FileChange[];
  // ---- Liens entre modules
  private readonly links = new Map<string, TouchedLink>();

  constructor(r: Review) {
    this.review = r;
  }

  run(): Delta {
    ({ head: this.head, base: this.base } = this.review);

    [this.baseFiles, this.headFiles] = [this.base, this.head].map(
      (s) => new Map(s.files.map((f) => [f.path, f])),
    );

    this.readTypes();

    this.files = this.review.files.filter((c) => {
      const why = whyQuiet(c.path);

      if (why) this.quiet.push({ path: c.path, why });

      return !why;
    });

    this.readFiles();
    this.matchMoved();
    this.readInterfaces();

    this.readLinks();
    this.compareEdges();
    this.drawRelations();
    const modules = this.touchedModules();

    this.sortTouches();

    return {
      modules,
      touches: this.touches,
      links: [...this.links.values()],
      edges: this.edges,
      classes: this.classes,
      quiet: this.quiet,
    };
  }

  private touchedModules(): TouchedModule[] {
    // ---- Modules : ceux qui portent un élément touché, et les bouts de liens qui changent
    const added = new Set(this.review.modules.added.map((p) => p.id));

    const removed = new Set(this.review.modules.removed.map((p) => p.id));

    const touched = new Set([
      ...this.touches.map((t) => t.project),
      ...this.review.modules.added.filter((p) => p.files).map((p) => p.id),
      ...this.review.modules.removed.filter((p) => p.files).map((p) => p.id),
    ]);

    const all = new Set([...touched, ...[...this.links.values()].flatMap((l) => [l.from, l.to])]);

    return [...all]
      .map((id): TouchedModule => ({
        id,
        name: this.name(id),
        build: this.build(id),
        status: added.has(id)
          ? 'ajouté'
          : removed.has(id)
            ? 'retiré'
            : touched.has(id)
              ? 'modifié'
              : undefined,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  private readonly key = (e: { from: string; to: string; kind: string }): string =>
    `${this.now(e.from)}\n${this.now(e.to)}\n${e.kind}`;

  private readTypes(): void {
    for (const c of this.review.types) {
      if (c.status === 'ajouté') this.type(c.type, 'ajouté');
      else if (c.status === 'supprimé') this.type(c.type, 'retiré');
      else {
        this.moved.set(c.old!.id, c.type.id);
        this.type(c.type, 'modifié', typeParts(c.old!, c.type), c.from);
      }
    }

    this.baseTypes = new Map(this.base.types.map((t) => [t.id, t]));

    for (const t of this.head.types) {
      const o = this.baseTypes.get(t.id);

      if (o && !this.known.has(t.id)) {
        const parts = typeParts(o, t);

        if (flat(parts).length) this.type(t, 'modifié', parts);
      }
    }
  }

  private readFiles(): void {
    for (const c of this.files) {
      this.readFile(c);
    }
  }

  private readFile(c: FileChange): void {
    if (!isSource(c.path) && !(c.from && isSource(c.from))) {
      this.recordPlainFile(c);

      return;
    }

    const before = this.touches.length + this.lost.length + this.fresh.length;
    const [a, b] = [this.baseFiles.get(c.from ?? c.path), this.headFiles.get(c.path)];

    for (const p of functions(a?.functions ?? [], b?.functions ?? [])) {
      if (p.after && p.before) {
        const part = fnPart(p);

        this.put(c.path, this.head, p.before, kindOf(p.before, c.path), 'modifié', [
          { ...part, notes: part.notes?.length ? part.notes : undefined },
        ]);
      } else if (p.after) this.lost.push({ callable: p.after, path: a!.path });
      else this.fresh.push({ callable: p.before!, path: b!.path });
    }

    this.readStatics(a, b, c);

    this.recordRest(c, a, b, before);
  }

  private recordRest(c: FileChange, a: any, b: any, before: number): void {
    const annotated = this.touches.some(
      (t) => t.file === c.path && t.parts.some((p) => p.text.startsWith('annotation')),
    );

    if (a && b && a.code !== b.code && !annotated)
      this.put(
        c.path,
        this.head,
        { name: c.path.split('/').pop()!, line: 1, endLine: 0 },
        'fichier',
        'modifié',
        [{ status: 'modifié', text: 'code hors des fonctions et des classes' }],
      );
    if (
      this.touches.length + this.lost.length + this.fresh.length === before &&
      !this.touches.some((t) => t.file === c.path || t.file === c.from)
    )
      this.quiet.push({
        path: c.path,
        why:
          !a && !b
            ? 'non analysé'
            : c.status === 'déplacé'
              ? 'déplacé tel quel'
              : c.status === 'modifié'
                ? 'commentaires, imports ou mise en forme'
                : 'imports et réexports seulement',
      });
  }

  private recordPlainFile(c: FileChange): void {
    const status: Status = c.status === 'ajouté' ? 'ajouté' : c.status === 'supprimé' ? 'retiré' : 'modifié';

    if (c.status === 'déplacé' && !c.added && !c.removed) {
      this.quiet.push({ path: c.path, why: 'déplacé tel quel' });

      return;
    }

    this.touches.push({
      id: `${c.path}#fichier`,
      name: c.path.split('/').pop()!,
      kind: c.impact === 'build' ? 'configuration' : 'fichier',
      status,
      project: c.project,
      file: c.path,
      line: 1,
      endLine: 1,
      from: c.from,
      parts: c.reasons.map((x) => ({
        status: x.startsWith('+') ? 'ajouté' : x.startsWith('−') ? 'retiré' : undefined,
        text: x.replace(ADDED_OR_REMOVED_MARK, ''),
      })),
      dependents: 0,
    });
  }

  private readStatics(a: FileFacts | undefined, b: FileFacts | undefined, c: FileChange): void {
    const was = new Map((a?.statics ?? []).map((s) => [s.name, s]));

    for (const s of b?.statics ?? []) {
      const o = was.get(s.name);

      was.delete(s.name);
      if (!o) this.put(c.path, this.head, s, 'constante', 'ajouté', []);
      else if (o.code !== s.code)
        this.put(c.path, this.head, s, 'constante', 'modifié', [{ status: 'modifié', text: 'valeur' }]);
    }

    for (const s of was.values()) this.put(a!.path, this.base, s, 'constante', 'retiré', []);
  }

  private matchMoved(): void {
    // Une fonction de même nom et de même code, ailleurs : elle a déménagé.
    for (const { callable: fn, path } of this.fresh) {
      const i = this.lost.findIndex(
        (l) =>
          l.callable.name === fn.name &&
          (l.callable.code === fn.code || msig(l.callable) === msig(fn)) &&
          fn.name !== 'default',
      );

      if (i < 0) {
        this.put(path, this.head, fn, kindOf(fn, path), 'ajouté', []);
        continue;
      }

      const [old] = this.lost.splice(i, 1);

      this.put(
        path,
        this.head,
        fn,
        kindOf(fn, path),
        'modifié',
        old.callable.code === fn.code ? [] : [fnPart({ after: old.callable, before: fn })],
        old.path,
      );
    }

    for (const { callable: fn, path } of this.lost)
      this.put(path, this.base, fn, kindOf(fn, path), 'retiré', []);
  }

  private readInterfaces(): void {
    for (const i of this.review.interfaces) {
      const p = i.point;
      const gone = i.status === 'supprimée';

      // Un appel vers un module du dépôt se voit déjà comme un lien.
      if (p.role === 'client' && this.linked(p, gone ? this.base : this.head)) continue;

      const text = i.details.map((d): Part => ({
        status: d.startsWith('+')
          ? 'ajouté'
          : d.startsWith('−')
            ? 'retiré'
            : d.startsWith('~')
              ? 'modifié'
              : undefined,
        text: d.replace(CHANGE_MARK, ''),
      }));

      this.touches.push({
        id: `${p.key}${gone ? ':retiré' : ''}`,
        name: p.label,
        kind: POINT[p.role],
        status: gone ? 'retiré' : i.status === 'ajoutée' ? 'ajouté' : 'modifié',
        project: p.project,
        file: p.loc.file,
        line: p.loc.line,
        endLine: p.loc.line,
        parts: text,
        dependents: i.consumers.length,
        alert: i.breaking && i.consumers.length ? `Encore utilisé par ${i.consumers.join(', ')}` : undefined,
      });
    }
  }

  private readLinks(): void {
    for (const x of this.review.refs.added)
      this.link(x.from, x.to, 'ajouté', 'code', x.uses ? 'utilise' : 'déclare');

    for (const x of this.review.refs.removed)
      this.link(x.from, x.to, 'retiré', 'code', x.uses ? 'utilisait' : 'déclarait');

    const cut = new Set(
      this.review.interfaces.filter((i) => i.status === 'supprimée' && i.breaking).map((i) => i.point.key),
    );

    for (const l of this.review.links.added)
      if (l.kind !== 'library') this.link(l.from, l.to, 'ajouté', l.kind, l.label);

    for (const l of this.review.links.removed)
      if (l.kind !== 'library')
        this.link(
          l.from,
          l.to,
          'retiré',
          l.kind,
          l.label,
          cut.has(l.target ?? '') ||
            (l.kind === 'message' &&
              this.review.interfaces.some(
                (i) =>
                  i.breaking &&
                  i.status === 'supprimée' &&
                  i.point.role === 'publish' &&
                  i.point.project === l.from &&
                  i.point.label === l.label,
              )),
        );

    const contracts = new Set(
      this.review.interfaces.filter((i) => i.status === 'contrat modifié').map((i) => i.point.key),
    );

    for (const l of this.head.links)
      if (l.kind !== 'library' && contracts.has(l.target ?? ''))
        this.link(l.from, l.to, 'modifié', l.kind, l.label);
  }

  private compareEdges(): void {
    // ---- Liens entre éléments touchés
    const ids = new Set(this.touches.map((t) => t.id));

    const [be, he] = [new Set(this.base.typeEdges.map(this.key)), new Set(this.head.typeEdges.map(this.key))];

    this.edges = [
      ...[...he].filter((k) => !be.has(k)).map((k) => [k, 'ajouté'] as const),
      ...[...be].filter((k) => !he.has(k)).map((k) => [k, 'retiré'] as const),
    ]
      .map(([k, status]) => {
        const [from, to, kind] = k.split('\n');

        return { from, to, kind, status };
      })
      .filter((e) => e.from !== e.to && ids.has(e.from) && ids.has(e.to));
  }

  private drawRelations(): void {
    const [br, hr] = [this.byPair(this.base), this.byPair(this.head)];

    const ht = new Map(this.head.types.map((t) => [t.id, t]));

    const relations: Relation[] = [];

    for (const k of new Set([...hr.keys(), ...br.keys()])) {
      const [from, to] = k.split('\n');
      const [was, is] = [br.get(k), hr.get(k)];
      const both = this.nodes.get(from)?.status && this.nodes.get(to)?.status;

      if (was === is ? !both : !this.nodes.get(from)?.status && !this.nodes.get(to)?.status) continue;

      relations.push({
        from,
        to,
        kind: (is ?? was)!,
        status: was === is ? undefined : !was ? 'ajouté' : !is ? 'retiré' : 'modifié',
        was: was && is && was !== is ? was : undefined,
      });

      for (const id of [from, to]) {
        const t = ht.get(id) ?? this.baseTypes.get(id);

        if (t && !this.nodes.has(id)) this.nodes.set(id, classNode(t));
      }
    }

    this.dropDrawnParents(relations);

    this.classes = {
      nodes: [...this.nodes.values()],
      relations: relations.filter((x) => this.nodes.has(x.from) && this.nodes.has(x.to)),
    };
  }

  /** Un parent du dépôt se lit déjà sur le trait. */
  private dropDrawnParents(relations: Relation[]): void {
    const drawn = new Set(
      relations
        .filter(
          (x) =>
            x.status &&
            (x.kind === 'extends' ||
              x.kind === 'implements' ||
              x.was === 'extends' ||
              x.was === 'implements'),
        )
        .map((x) => `${x.from}\n${this.nodes.get(x.to)?.name}`),
    );

    for (const c of this.nodes.values())
      c.marks = c.marks.filter((m) => {
        const p = INHERITED_TYPE.exec(m.text)?.[1].split('.').pop();

        return !p || !drawn.has(`${c.id}\n${p}`);
      });
  }

  private sortTouches(): void {
    this.touches.sort(
      (a, b) =>
        a.project.localeCompare(b.project) || this.weight(b) - this.weight(a) || a.name.localeCompare(b.name),
    );
  }

  private name(id: string): string {
    return projectName(this.head.projects.some((p) => p.id === id) ? this.head : this.base, id);
  }

  private fan(s: Snapshot, t: TypeDecl): number {
    return s.metrics[t.id]?.fanIn ?? 0;
  }

  private type(t: TypeDecl, status: Status, p?: TypeParts, from?: string): void {
    const parts = p ? flat(p) : [];

    this.known.add(t.id);
    this.nodes.set(t.id, classNode(t, status, p));

    this.touches.push({
      id: t.id,
      name: t.name,
      kind: t.markup ? 'composant' : t.kind,
      role: roleOf(t)?.role,
      status,
      project: t.project,
      package: t.module,
      file: t.file,
      line: t.line,
      endLine: t.endLine,
      from,
      parts,
      dependents: this.fan(status === 'retiré' ? this.base : this.head, t),
      hasType: status !== 'retiré' || undefined,
    });
  }

  private module(path: string, side: Snapshot): FileFacts | undefined {
    return side.files.find((f) => f.path === path);
  }

  private put(
    path: string,
    side: Snapshot,
    x: { name: string; line: number; endLine?: number },
    kind: string,
    status: Status,
    parts: Part[],
    from?: string,
  ): void {
    const f = this.module(path, side);

    this.touches.push({
      id: `${path}#${kind}:${x.name}${status === 'retiré' ? ':retiré' : ''}`,
      name: x.name,
      kind,
      status,
      project: f!.project,
      package: f!.module,
      file: path,
      line: x.line,
      endLine: x.endLine ?? x.line,
      from,
      parts,
      dependents: 0,
    });
  }

  private linked(p: InterfacePoint, s: Snapshot): boolean {
    return s.links.some(
      (l) =>
        l.from === p.project &&
        l.kind === p.kind &&
        l.evidence.some((e) => e.file === p.loc.file && e.line === p.loc.line),
    );
  }

  private link(
    from: string,
    to: string,
    status: Status,
    kind: TouchedLink['kind'],
    text: string,
    broken = false,
  ): void {
    if (from === to) return;
    const k = [from, to, status, kind].join('\n');
    const l = this.links.get(k) ?? this.links.set(k, { from, to, status, kind, labels: [] }).get(k)!;

    if (!l.labels.includes(text)) l.labels.push(text);
    if (broken) l.broken = true;
  }

  private now(id: string): string {
    return this.moved.get(id) ?? id;
  }

  private byPair(s: Snapshot): Map<string, EdgeKind> {
    return new Map(
      s.typeEdges
        .filter((e) => e.from !== e.to)
        .map((e) => [`${this.now(e.from)}\n${this.now(e.to)}`, e.kind]),
    );
  }

  private build(id: string): BuildSystem {
    return (this.head.projects.find((p) => p.id === id) ?? this.base.projects.find((p) => p.id === id))!
      .build;
  }

  private weight(t: Touch): number {
    return (
      (t.alert ? 100 : 0) +
      Math.min(t.dependents, MAX_DEPENDENTS_WEIGHT) +
      (t.kind === 'route' || t.kind.startsWith('message') ? CONTRACT_WEIGHT : 0) -
      (t.kind === 'constante' || t.kind === 'fichier' || t.kind === 'configuration' ? PLAIN_DATA_WEIGHT : 0)
    );
  }
}

interface Bit {
  callable: Fn;
  path: string;
}
