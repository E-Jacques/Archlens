import { head as headOf } from '../analysis/index.ts';
import { roleOf } from '../analysis/roles.ts';
import type {
  EdgeKind,
  Field,
  Callable,
  InterfacePoint,
  Snapshot,
  TypeDeclaration,
  FileFacts,
  BuildSystem,
} from '../model.ts';
import { isSource, isTest } from '../extract/index.ts';
import { messageSignature, type Review, type FileChange } from './diff.ts';
import { projectName } from './audit.ts';

const LOOSE_CODE = 'code hors des fonctions et des classes';
const MAX_NAMES = 4;
const MAX_ANNOTATION = 80;
const MAX_LINE = 110;
const MAX_LINES = 3;
const MAX_VALUE = 60;
/** Ordre de lecture : ce dont beaucoup dépendent d'abord, puis les routes et les messages. */
const MAX_DEPENDENTS_WEIGHT = 20;
const CONTRACT_WEIGHT = 5;
const PLAIN_DATA_WEIGHT = 5;

const BLANKS = /\s+/g;
const OUTER_BRACES = /^\{([\s\S]*)\}$/;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const WORD = /[\w"'`]/;
const SELF_PREFIX = /^(this|self)\./;
const SHORT_RECEIVER = /^[\w.]{1,30}$/;
const INHERITANCE_TEXT = /^(hérite de|réalise) /;
const VALUE_PREFIX = /^valeur /;
const TSX_FILE = /\.tsx$/;
const UPPERCASE_START = /^[A-Z]/;
const HOOK_NAME = /^use[A-Z]/;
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

const DOCUMENTATION = /\.(mdx?|txt|rst|adoc)$|(^|\/)(LICENSE|NOTICE|AUTHORS|CODEOWNERS)$/i;
const MEDIA = /\.(png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|mp[34]|pdf)$/i;

const LOCK =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|bun\.lockb?|gradle\.lockfile|Podfile\.lock)$/;

const TOOLING =
  /(^|\/)\.(gitignore|gitattributes|editorconfig|prettierrc[\w.]*|prettierignore|nvmrc|gitkeep)$/;

const whyQuiet = (path: string) =>
  isTest(path)
    ? 'test'
    : DOCUMENTATION.test(path)
      ? 'documentation'
      : MEDIA.test(path)
        ? 'image ou média'
        : LOCK.test(path)
          ? 'versions figées'
          : TOOLING.test(path)
            ? 'réglage d’éditeur ou de git'
            : undefined;

const callName = (call: Callable['calls'][number]) => {
  const receiver = call.receiver?.replace(SELF_PREFIX, '');

  return call.isNew
    ? `new ${call.name}`
    : receiver && SHORT_RECEIVER.test(receiver) && receiver !== 'this' && receiver !== 'self'
      ? `${receiver}.${call.name}`
      : call.name;
};

/** Ce qu'un corps de fonction se met à faire, ou cesse de faire, d'après ses appels. */
function behaviour(first: Callable, second: Callable): string[] {
  const [firstCalls, secondCalls] = [new Set(first.calls.map(callName)), new Set(second.calls.map(callName))];
  const more = [...secondCalls].filter((character) => !firstCalls.has(character));
  const less = [...firstCalls].filter((character) => !secondCalls.has(character));

  const list = (items: string[]) =>
    `${items.slice(0, MAX_NAMES).join(', ')}${items.length > MAX_NAMES ? ` et ${items.length - MAX_NAMES} autres` : ''}`;

  return [
    more.length ? `appelle désormais ${list(more)}` : '',
    less.length ? `n’appelle plus ${list(less)}` : '',
  ].filter(Boolean);
}

const marks = (callable: Callable) =>
  callable.annotations
    .map((annotation) => annotation.text)
    .sort()
    .join('\n');

const same = (first: Callable, second: Callable) =>
  first.code === second.code && marks(first) === marks(second);

type Annotated = { annotations: { text: string }[] };

const label = (callable: Callable) =>
  callable.kind === 'constructor' ? `new ${messageSignature(callable)}` : messageSignature(callable);

const clip = (text: string) => (text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text);

const annotationNotes = (first: Annotated, second: Annotated): string[] => {
  const [was, is] = [first, second].map((item) =>
    item.annotations.map((annotation) => annotation.text.replace(BLANKS, ' ')).filter(Boolean),
  );

  return [
    ...is.filter((text) => !was.includes(text)).map((text) => `+ ${clip(text)}`),
    ...was.filter((text) => !is.includes(text)).map((text) => `− ${clip(text)}`),
  ];
};

/** Les lignes qui diffèrent entre deux corps, sans commentaires ni ponctuation seule. */
function lineNotes(first: string, second: string): string[] {
  const linesOf = (body: string) =>
    body
      .replace(OUTER_BRACES, '$1')
      .replace(BLOCK_COMMENT, '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => WORD.test(line) && !line.startsWith('//'));

  const minus = (lines: string[], others: string[]) => {
    const rest = [...others];

    return lines.filter((line) => {
      const index = rest.indexOf(line);

      if (index >= 0) rest.splice(index, 1);

      return index < 0;
    });
  };

  const [was, is] = [linesOf(first), linesOf(second)];
  const [less, more] = [minus(was, is), minus(is, was)];

  if (!less.length && !more.length)
    return was.join('\n') === is.join('\n') ? [] : ['mêmes lignes, dans un autre ordre'];

  const rest = Math.max(0, less.length - MAX_LINES) + Math.max(0, more.length - MAX_LINES);

  return [
    ...less.slice(0, MAX_LINES).map((line) => `− ${clip(line)}`),
    ...more.slice(0, MAX_LINES).map((line) => `+ ${clip(line)}`),
    rest ? `et ${rest} autre${rest > 1 ? 's' : ''} ligne${rest > 1 ? 's' : ''}` : '',
  ];
}

/** « 5 → 500 », quand les deux valeurs tiennent sur une ligne. */
const valueNote = (was: string | undefined, is: string | undefined): string | undefined =>
  was && is && was !== is && was.length <= MAX_VALUE && is.length <= MAX_VALUE ? `${was} → ${is}` : undefined;

/** Compare des fonctions par signature, puis rapproche par nom celles dont seule la signature a bougé. */
function functions(first: Callable[], second: Callable[]): { after?: Callable; before?: Callable }[] {
  const old = [...first];
  const out: { after?: Callable; before?: Callable }[] = [];
  const rest: Callable[] = [];

  const take = (ok: (callable: Callable) => boolean) => {
    const index = old.findIndex(ok);

    return index < 0 ? undefined : old.splice(index, 1)[0];
  };

  for (const callable of second) {
    const otherCallable = take(
      (otherCallable) =>
        messageSignature(otherCallable) === messageSignature(callable) &&
        otherCallable.kind === callable.kind,
    );

    if (otherCallable) {
      if (!same(otherCallable, callable)) out.push({ after: otherCallable, before: callable });
    } else rest.push(callable);
  }

  for (const callable of rest)
    out.push({
      after: take(
        (otherCallable) => otherCallable.name === callable.name && otherCallable.kind === callable.kind,
      ),
      before: callable,
    });

  return [...out, ...old.map((callable) => ({ after: callable }))];
}

function functionPart({
  after: callable,
  before: otherCallable,
}: {
  after?: Callable;
  before?: Callable;
}): Part {
  if (!callable || !otherCallable)
    return { status: callable ? 'retiré' : 'ajouté', text: label((otherCallable ?? callable)!) };

  const calls = behaviour(callable, otherCallable);

  const notes = [
    ...calls,
    ...annotationNotes(callable, otherCallable),
    callable.visibility !== otherCallable.visibility
      ? `visibilité : ${callable.visibility} → ${otherCallable.visibility}`
      : '',
    // Les appels ne disent rien : on montre les lignes.
    ...(calls.length ? [] : lineNotes(callable.body, otherCallable.body)),
  ].filter(Boolean);

  return {
    status: 'modifié',
    text: label(otherCallable),
    notes: [
      messageSignature(callable) !== messageSignature(otherCallable) ? `était ${label(callable)}` : '',
      ...(notes.length || messageSignature(callable) !== messageSignature(otherCallable)
        ? notes
        : ['déclaration différente']),
    ].filter(Boolean),
  };
}

const realMethods = (type: TypeDeclaration) => type.methods.filter((callable) => callable.name !== '<init>');

const show = (field: TypeDeclaration['fields'][number]) =>
  field.name === '=' ? field.type : `${field.name}${field.type ? `: ${field.type}` : ''}`;

type TypeParts = { marks: Part[]; methods: Part[]; fields: Part[]; values: Part[] };

const flat = (parts: TypeParts) => [
  ...parts.marks.filter((part) => INHERITANCE_TEXT.test(part.text)),
  ...parts.methods,
  ...parts.fields,
  ...parts.values,
  ...parts.marks.filter((part) => !INHERITANCE_TEXT.test(part.text)),
];

function typeParts(first: TypeDeclaration, second: TypeDeclaration): TypeParts {
  const [out, methods, fields, values]: Part[][] = [[], [], [], []];

  const lists = (verb: string, firstTexts: string[], secondTexts: string[], out: Part[]) => {
    for (const value of secondTexts)
      if (!firstTexts.includes(value)) out.push({ status: 'ajouté', text: `${verb} ${value}`.trim() });
    for (const value of firstTexts)
      if (!secondTexts.includes(value)) out.push({ status: 'retiré', text: `${verb} ${value}`.trim() });
  };

  lists('hérite de', first.extends, second.extends, out);
  lists('réalise', first.implements, second.implements, out);
  methods.push(...functions(realMethods(first), realMethods(second)).map(functionPart));
  compareFields(first, second, fields);
  lists('valeur', first.variants, second.variants, values);

  const annotation = (type: TypeDeclaration) =>
    type.annotations.map((annotation) =>
      annotation.text.length > MAX_ANNOTATION ? `${annotation.name}(…)` : annotation.text,
    );

  const [firstText, secondText] = [first, second].map((type) =>
    type.annotations.map((annotation) => annotation.text).join('\n'),
  );

  // L'annotation qui donne son rôle à la classe est déjà dite par ce rôle : on n'en parle que si rien d'autre ne change.
  const role = roleOf(second)?.by;

  const other = (type: TypeDeclaration) =>
    annotation(type).filter((value) => !role || !new RegExp(`^@?${role}\\b`).test(value));

  if (firstText !== secondText) {
    const count = out.length;

    lists('annotation', other(first), other(second), out);
    if (out.length === count && !out.length && !methods.length && !fields.length && !values.length)
      out.push({
        status: 'modifié',
        text: role
          ? `réglages @${role}`
          : `annotation ${second.annotations.map((annotation) => annotation.name).join(', ')}`,
      });
  }

  pushTypeFlags(first, second, out);
  if (!out.length && !methods.length && !fields.length && !values.length && first.code !== second.code)
    out.push({ status: 'modifié', text: 'déclaration' });

  return { marks: out, methods, fields, values };
}

function pushTypeFlags(first: TypeDeclaration, second: TypeDeclaration, out: Part[]) {
  if (first.isAbstract !== second.isAbstract)
    out.push({ status: 'modifié', text: second.isAbstract ? 'devient abstrait' : 'devient concret' });
  if (first.isExported !== second.isExported)
    out.push({
      status: 'modifié',
      text: second.isExported ? 'devient visible hors du fichier' : 'n’est plus exporté',
    });
}

function compareFields(first: TypeDeclaration, second: TypeDeclaration, fields: Part[]): void {
  const was = new Map(first.fields.map((field) => [field.name, field]));

  for (const field of second.fields) {
    const foundField = was.get(field.name);

    was.delete(field.name);

    if (!foundField) {
      fields.push({ status: 'ajouté', text: show(field) });
      continue;
    }

    const notes = [
      foundField.type !== field.type ? `était ${show(foundField)}` : '',
      foundField.type === field.type && foundField.initializer !== field.initializer
        ? (valueNote(foundField.initializer, field.initializer) ?? 'valeur initiale différente')
        : '',
      ...annotationNotes(foundField, field),
    ].filter(Boolean);

    if (notes.length) fields.push({ status: 'modifié', text: show(field), notes });
  }

  for (const field of was.values()) fields.push({ status: 'retiré', text: show(field) });
}

/** Une classe ajoutée ou retirée montre tout ce qu'elle contient ; une classe modifiée, seulement ce qui bouge. */
function classNode(type: TypeDeclaration, status?: Status, parts?: TypeParts): ClassNode {
  const rows = (parts: Part[]): Row[] =>
    parts.map((part) => ({ status: part.status, text: part.text.replace(VALUE_PREFIX, '') }));

  const whole = status === 'ajouté' || status === 'retiré';
  const [fields, methods] = [[...type.fields.map(show), ...type.variants], realMethods(type).map(label)];
  const kept = (all: number, parts: Part[]) => all - parts.filter((part) => part.status !== 'retiré').length;

  return {
    id: type.id,
    name: type.name,
    kind: type.markup ? 'composant' : type.kind,
    role: roleOf(type)?.role,
    abstract: type.isAbstract || undefined,
    status,
    project: type.project,
    package: type.module,
    fields: whole
      ? fields.map((text) => ({ status, text }))
      : parts
        ? rows([...parts.fields, ...parts.values])
        : [],
    methods: whole ? methods.map((text) => ({ status, text })) : parts ? rows(parts.methods) : [],
    marks: parts ? rows(parts.marks) : [],
    still: parts
      ? {
          fields: kept(fields.length, [...parts.fields, ...parts.values]),
          methods: kept(methods.length, parts.methods),
        }
      : undefined,
  };
}

const kindOf = (callable: Callable, path: string) =>
  TSX_FILE.test(path) && UPPERCASE_START.test(callable.name)
    ? 'composant'
    : HOOK_NAME.test(callable.name)
      ? 'hook'
      : 'fonction';

const constantNotes = (first: Field, second: Field): string[] | undefined => {
  const note = valueNote(first.initializer, second.initializer);

  return note ? [note] : undefined;
};

/** Un fichier de code dont rien n'est à montrer : dit pourquoi. */
const whyNothing = (change: FileChange, first: FileFacts | undefined, second: FileFacts | undefined) =>
  !first && !second
    ? 'non analysé'
    : change.status === 'déplacé'
      ? 'déplacé tel quel'
      : change.status === 'modifié'
        ? 'commentaires, imports ou mise en forme'
        : 'imports et réexports seulement';

/** Les `impl` Rust d'un type déclaré ailleurs, par type : ce que ce fichier lui apporte. */
function distantImplementations(file: FileFacts | undefined): Map<string, string> {
  const here = new Set(file?.types.map((type) => type.name));
  const out = new Map<string, string>();

  for (const implementation of file?.implementations ?? []) {
    const name = headOf(implementation.type);

    if (here.has(name)) continue;

    const text = [
      implementation.trait ?? '',
      ...implementation.methods.map(
        (callable) => `${messageSignature(callable)} ${callable.code} ${marks(callable)}`,
      ),
    ].join('\n');

    out.set(name, `${out.get(name) ?? ''}\n${text}`);
  }

  return out;
}

const POINT = { server: 'route', client: 'appel', publish: 'message émis', subscribe: 'message écouté' };

export function delta(review: Review): Delta {
  return new DeltaBuilder(review).run();
}

class DeltaBuilder {
  private readonly review: Review;
  private baseTypes!: Map<string, TypeDeclaration>;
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

  constructor(review: Review) {
    this.review = review;
  }

  run(): Delta {
    ({ head: this.head, base: this.base } = this.review);

    [this.baseFiles, this.headFiles] = [this.base, this.head].map(
      (snapshot) => new Map(snapshot.files.map((file) => [file.path, file])),
    );

    this.readTypes();

    this.files = this.review.files.filter((change) => {
      const why = whyQuiet(change.path);

      if (why) this.quiet.push({ path: change.path, why });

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
    const added = new Set(this.review.modules.added.map((project) => project.id));

    const removed = new Set(this.review.modules.removed.map((project) => project.id));

    const touched = new Set([
      ...this.touches.map((touch) => touch.project),
      ...this.review.modules.added.filter((project) => project.files).map((project) => project.id),
      ...this.review.modules.removed.filter((project) => project.files).map((project) => project.id),
    ]);

    const all = new Set([...touched, ...[...this.links.values()].flatMap((link) => [link.from, link.to])]);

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
      .sort((first, second) => first.id.localeCompare(second.id));
  }

  private readonly key = (edge: { from: string; to: string; kind: string }): string =>
    `${this.now(edge.from)}\n${this.now(edge.to)}\n${edge.kind}`;

  private readTypes(): void {
    for (const change of this.review.types) {
      if (change.status === 'ajouté') this.type(change.type, 'ajouté');
      else if (change.status === 'supprimé') this.type(change.type, 'retiré');
      else {
        this.moved.set(change.old!.id, change.type.id);
        this.type(change.type, 'modifié', typeParts(change.old!, change.type), change.from);
      }
    }

    this.baseTypes = new Map(this.base.types.map((type) => [type.id, type]));

    for (const type of this.head.types) {
      const foundType = this.baseTypes.get(type.id);

      if (foundType && !this.known.has(type.id)) {
        const parts = typeParts(foundType, type);

        if (flat(parts).length) this.type(type, 'modifié', parts);
      }
    }
  }

  private readFiles(): void {
    for (const change of this.files) {
      this.readFile(change);
    }
  }

  private readFile(change: FileChange): void {
    if (!isSource(change.path) && !(change.from && isSource(change.from))) {
      this.recordPlainFile(change);

      return;
    }

    const before = this.touches.length + this.lost.length + this.fresh.length;

    const [file, otherFile] = [
      this.baseFiles.get(change.from ?? change.path),
      this.headFiles.get(change.path),
    ];

    for (const pair of functions(file?.functions ?? [], otherFile?.functions ?? [])) {
      if (pair.after && pair.before) {
        const part = functionPart(pair);

        this.put(change.path, this.head, pair.before, kindOf(pair.before, change.path), 'modifié', [
          { ...part, notes: part.notes?.length ? part.notes : undefined },
        ]);
      } else if (pair.after) this.lost.push({ callable: pair.after, path: file!.path });
      else this.fresh.push({ callable: pair.before!, path: otherFile!.path });
    }

    this.readStatics(file, otherFile, change);

    this.recordRest(change, file, otherFile, before);
  }

  private recordRest(
    change: FileChange,
    first: FileFacts | undefined,
    second: FileFacts | undefined,
    before: number,
  ): void {
    const annotated = this.touches.some(
      (touch) => touch.file === change.path && touch.parts.some((part) => part.text.startsWith('annotation')),
    );

    const nothing = () =>
      this.touches.length + this.lost.length + this.fresh.length === before &&
      !this.touches.some((touch) => touch.file === change.path || touch.file === change.from);

    const implementations = this.implementationParts(first, second);

    if (first && second && first.code !== second.code && !annotated)
      this.put(
        change.path,
        this.head,
        { name: change.path.split('/').pop()!, line: 1, endLine: 0 },
        'fichier',
        'modifié',
        [{ status: 'modifié', text: LOOSE_CODE }, ...implementations],
      );
    else if (implementations.length || (!first !== !second && nothing() && (first ?? second)!.runsAtTop)) {
      const status = !first ? 'ajouté' : !second ? 'retiré' : 'modifié';

      this.put(
        (second ?? first)!.path,
        second ? this.head : this.base,
        { name: change.path.split('/').pop()!, line: 1, endLine: 0 },
        'fichier',
        status,
        implementations.length ? implementations : [{ status, text: LOOSE_CODE }],
      );
    }

    if (nothing()) this.quiet.push({ path: change.path, why: whyNothing(change, first, second) });
  }

  /** Le détail se lit sur le type ; ici, on dit que ce fichier y participe. */
  private implementationParts(first: FileFacts | undefined, second: FileFacts | undefined): Part[] {
    const [was, is] = [distantImplementations(first), distantImplementations(second)];

    return [...new Set([...is.keys(), ...was.keys()])]
      .filter((name) => was.get(name) !== is.get(name))
      .map((name) => ({
        status: !was.has(name) ? 'ajouté' : !is.has(name) ? 'retiré' : 'modifié',
        text: `implémentation de ${name}`,
      }));
  }

  private recordPlainFile(change: FileChange): void {
    const status: Status =
      change.status === 'ajouté' ? 'ajouté' : change.status === 'supprimé' ? 'retiré' : 'modifié';

    if (change.status === 'déplacé' && !change.added && !change.removed) {
      this.quiet.push({ path: change.path, why: 'déplacé tel quel' });

      return;
    }

    this.touches.push({
      id: `${change.path}#fichier`,
      name: change.path.split('/').pop()!,
      kind: change.impact === 'build' ? 'configuration' : 'fichier',
      status,
      project: change.project,
      file: change.path,
      line: 1,
      endLine: 1,
      from: change.from,
      parts: change.reasons.map((firstText) => ({
        status: firstText.startsWith('+')
          ? 'ajouté'
          : firstText.startsWith('−')
            ? 'retiré'
            : firstText.startsWith('~')
              ? 'modifié'
              : undefined,
        text: firstText.replace(CHANGE_MARK, ''),
      })),
      dependents: 0,
    });
  }

  private readStatics(first: FileFacts | undefined, second: FileFacts | undefined, change: FileChange): void {
    const was = new Map((first?.statics ?? []).map((field) => [field.name, field]));

    for (const field of second?.statics ?? []) {
      const foundField = was.get(field.name);

      was.delete(field.name);
      if (!foundField) this.put(change.path, this.head, field, 'constante', 'ajouté', []);
      else if (foundField.code !== field.code)
        this.put(change.path, this.head, field, 'constante', 'modifié', [
          { status: 'modifié', text: 'valeur', notes: constantNotes(foundField, field) },
        ]);
    }

    for (const field of was.values()) this.put(first!.path, this.base, field, 'constante', 'retiré', []);
  }

  private matchMoved(): void {
    // Une fonction de même nom et de même code, ailleurs : elle a déménagé.
    for (const { callable, path } of this.fresh) {
      const index = this.lost.findIndex(
        (bit) =>
          bit.callable.name === callable.name &&
          (bit.callable.code === callable.code ||
            messageSignature(bit.callable) === messageSignature(callable)) &&
          callable.name !== 'default',
      );

      if (index < 0) {
        this.put(path, this.head, callable, kindOf(callable, path), 'ajouté', []);
        continue;
      }

      const [old] = this.lost.splice(index, 1);

      this.put(
        path,
        this.head,
        callable,
        kindOf(callable, path),
        'modifié',
        old.callable.code === callable.code ? [] : [functionPart({ after: old.callable, before: callable })],
        old.path,
      );
    }

    for (const { callable, path } of this.lost)
      this.put(path, this.base, callable, kindOf(callable, path), 'retiré', []);
  }

  private readInterfaces(): void {
    for (const change of this.review.interfaces) {
      const point = change.point;
      const gone = change.status === 'supprimée';

      // Un appel vers un module du dépôt se voit déjà comme un lien.
      if (point.role === 'client' && this.linked(point, gone ? this.base : this.head)) continue;

      const parts = change.details.map((detail): Part => ({
        status: detail.startsWith('+')
          ? 'ajouté'
          : detail.startsWith('−')
            ? 'retiré'
            : detail.startsWith('~')
              ? 'modifié'
              : undefined,
        text: detail.replace(CHANGE_MARK, ''),
      }));

      this.touches.push({
        id: `${point.key}${gone ? ':retiré' : ''}`,
        name: point.label,
        kind: POINT[point.role],
        status: gone ? 'retiré' : change.status === 'ajoutée' ? 'ajouté' : 'modifié',
        project: point.project,
        file: point.loc.file,
        line: point.loc.line,
        endLine: point.loc.line,
        parts,
        dependents: change.consumers.length,
        alert:
          change.breaking && change.consumers.length
            ? `Encore utilisé par ${change.consumers.join(', ')}`
            : undefined,
      });
    }
  }

  private readLinks(): void {
    for (const reference of this.review.refs.added)
      this.link(reference.from, reference.to, 'ajouté', 'code', reference.uses ? 'utilise' : 'déclare');

    for (const reference of this.review.refs.removed)
      this.link(reference.from, reference.to, 'retiré', 'code', reference.uses ? 'utilisait' : 'déclarait');

    const cut = new Set(
      this.review.interfaces
        .filter((change) => change.status === 'supprimée' && change.breaking)
        .map((change) => change.point.key),
    );

    for (const link of this.review.links.added)
      if (link.kind !== 'library') this.link(link.from, link.to, 'ajouté', link.kind, link.label);

    for (const link of this.review.links.removed)
      if (link.kind !== 'library')
        this.link(
          link.from,
          link.to,
          'retiré',
          link.kind,
          link.label,
          cut.has(link.target ?? '') ||
            (link.kind === 'message' &&
              this.review.interfaces.some(
                (change) =>
                  change.breaking &&
                  change.status === 'supprimée' &&
                  change.point.role === 'publish' &&
                  change.point.project === link.from &&
                  change.point.label === link.label,
              )),
        );

    const contracts = new Set(
      this.review.interfaces
        .filter((change) => change.status === 'contrat modifié')
        .map((change) => change.point.key),
    );

    for (const link of this.head.links)
      if (link.kind !== 'library' && contracts.has(link.target ?? ''))
        this.link(link.from, link.to, 'modifié', link.kind, link.label);
  }

  private compareEdges(): void {
    // ---- Liens entre éléments touchés
    const ids = new Set(this.touches.map((touch) => touch.id));

    const [baseEdges, headEdges] = [
      new Set(this.base.typeEdges.map(this.key)),
      new Set(this.head.typeEdges.map(this.key)),
    ];

    this.edges = [
      ...[...headEdges].filter((key) => !baseEdges.has(key)).map((key) => [key, 'ajouté'] as const),
      ...[...baseEdges].filter((key) => !headEdges.has(key)).map((key) => [key, 'retiré'] as const),
    ]
      .map(([key, status]) => {
        const [from, to, kind] = key.split('\n');

        return { from, to, kind, status };
      })
      .filter((edge) => edge.from !== edge.to && ids.has(edge.from) && ids.has(edge.to));
  }

  private drawRelations(): void {
    const [baseRelations, headRelations] = [this.byPair(this.base), this.byPair(this.head)];

    const headTypes = new Map(this.head.types.map((type) => [type.id, type]));

    const relations: Relation[] = [];

    for (const key of new Set([...headRelations.keys(), ...baseRelations.keys()])) {
      const [from, to] = key.split('\n');
      const [was, is] = [baseRelations.get(key), headRelations.get(key)];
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
        const type = headTypes.get(id) ?? this.baseTypes.get(id);

        if (type && !this.nodes.has(id)) this.nodes.set(id, classNode(type));
      }
    }

    this.dropDrawnParents(relations);

    this.classes = {
      nodes: [...this.nodes.values()],
      relations: relations.filter((relation) => this.nodes.has(relation.from) && this.nodes.has(relation.to)),
    };
  }

  /** Un parent du dépôt se lit déjà sur le trait. */
  private dropDrawnParents(relations: Relation[]): void {
    const drawn = new Set(
      relations
        .filter(
          (relation) =>
            relation.status &&
            (relation.kind === 'extends' ||
              relation.kind === 'implements' ||
              relation.was === 'extends' ||
              relation.was === 'implements'),
        )
        .map((relation) => `${relation.from}\n${this.nodes.get(relation.to)?.name}`),
    );

    for (const classNode of this.nodes.values())
      classNode.marks = classNode.marks.filter((mark) => {
        const path = INHERITED_TYPE.exec(mark.text)?.[1].split('.').pop();

        return !path || !drawn.has(`${classNode.id}\n${path}`);
      });
  }

  private sortTouches(): void {
    this.touches.sort(
      (first, second) =>
        first.project.localeCompare(second.project) ||
        this.weight(second) - this.weight(first) ||
        first.name.localeCompare(second.name),
    );
  }

  private name(id: string): string {
    return projectName(this.head.projects.some((project) => project.id === id) ? this.head : this.base, id);
  }

  private fan(snapshot: Snapshot, type: TypeDeclaration): number {
    return snapshot.metrics[type.id]?.fanIn ?? 0;
  }

  private type(type: TypeDeclaration, status: Status, otherParts?: TypeParts, from?: string): void {
    const parts = otherParts ? flat(otherParts) : [];

    this.known.add(type.id);
    this.nodes.set(type.id, classNode(type, status, otherParts));

    this.touches.push({
      id: type.id,
      name: type.name,
      kind: type.markup ? 'composant' : type.kind,
      role: roleOf(type)?.role,
      status,
      project: type.project,
      package: type.module,
      file: type.file,
      line: type.line,
      endLine: type.endLine,
      from,
      parts,
      dependents: this.fan(status === 'retiré' ? this.base : this.head, type),
      hasType: status !== 'retiré' || undefined,
    });
  }

  private module(path: string, side: Snapshot): FileFacts | undefined {
    return side.files.find((file) => file.path === path);
  }

  private put(
    path: string,
    side: Snapshot,
    place: { name: string; line: number; endLine?: number },
    kind: string,
    status: Status,
    parts: Part[],
    from?: string,
  ): void {
    const file = this.module(path, side);

    this.touches.push({
      id: `${path}#${kind}:${place.name}${status === 'retiré' ? ':retiré' : ''}`,
      name: place.name,
      kind,
      status,
      project: file!.project,
      package: file!.module,
      file: path,
      line: place.line,
      endLine: place.endLine ?? place.line,
      from,
      parts,
      dependents: 0,
    });
  }

  private linked(point: InterfacePoint, snapshot: Snapshot): boolean {
    return snapshot.links.some(
      (link) =>
        link.from === point.project &&
        link.kind === point.kind &&
        link.evidence.some(
          (location) => location.file === point.loc.file && location.line === point.loc.line,
        ),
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
    const key = [from, to, status, kind].join('\n');
    const link = this.links.get(key) ?? this.links.set(key, { from, to, status, kind, labels: [] }).get(key)!;

    if (!link.labels.includes(text)) link.labels.push(text);
    if (broken) link.broken = true;
  }

  private now(id: string): string {
    return this.moved.get(id) ?? id;
  }

  private byPair(snapshot: Snapshot): Map<string, EdgeKind> {
    return new Map(
      snapshot.typeEdges
        .filter((edge) => edge.from !== edge.to)
        .map((edge) => [`${this.now(edge.from)}\n${this.now(edge.to)}`, edge.kind]),
    );
  }

  private build(id: string): BuildSystem {
    return (this.head.projects.find((project) => project.id === id) ??
      this.base.projects.find((project) => project.id === id))!.build;
  }

  private weight(touch: Touch): number {
    return (
      (touch.alert ? 100 : 0) +
      Math.min(touch.dependents, MAX_DEPENDENTS_WEIGHT) +
      (touch.kind === 'route' || touch.kind.startsWith('message') ? CONTRACT_WEIGHT : 0) -
      (touch.kind === 'constante' || touch.kind === 'fichier' || touch.kind === 'configuration'
        ? PLAIN_DATA_WEIGHT
        : 0)
    );
  }
}

interface Bit {
  callable: Callable;
  path: string;
}
