// Les écrans d'une application front : ce qu'on y fait, ce qu'on y voit, et tout ce à quoi c'est relié.
// Le déroulé est le même pour tous les frameworks ; ce qui les distingue est dans `ports.ts` et ses adaptateurs.
import { CLOSING, OPENING } from '../text.ts';
import type { Command } from '../analysis/commands.ts';
import { answers, outgoingCalls, sequencer, type Opening, type Entry } from '../analysis/sequences.ts';
import type { Index } from '../analysis/index.ts';
import type { PointSite } from '../analysis/interfaces.ts';
import { isReference, type Resolver, type Target } from '../analysis/resolver.ts';
import {
  edgeId,
  type Argument,
  type Call,
  type Field,
  type FileFacts,
  type Callable,
  type InterfacePoint,
  type SourceLocation,
  type Screen,
  type ScreenEdge,
  type ScreenNode,
  type ScreenUse,
  type TypeDeclaration,
  type Sequence,
} from '../model.ts';
import * as posix from '../posix.ts';
import type { SourceTree } from '../source/tree.ts';
import { angularRouter, joined, written } from './angular/router.ts';
import { angularState } from './angular/state.ts';
import { angularView, component } from './angular/view.ts';
import { address, reactRouter } from './react/router.ts';
import { reactState } from './react/state.ts';
import { reactView } from './react/view.ts';
import type {
  Action,
  FrontContext,
  Route,
  Routing,
  Show,
  Stack,
  StateAdapter,
  RouterAdapter,
  ViewAdapter,
  View,
} from './ports.ts';

const MAX_CALL_PATH = 14;
const MAX_SHORT_PATH = 8;
/** Un écran plus gros ne se lit plus : on s'arrête là. */
const MAX_NODES = 200;
const MAX_VIEW_DEPTH = 16;
const OF_PREFIX = 'de ';
const MAX_BUTTON_DEPTH = 4;
const MAX_LABEL_TURNS = 5;
const NAMED_LABEL_SCORE = 3;

const THIS_CALL_CHAIN = /(?<![\w$.])this((?:\??\.[#\w$]+)+)\(/g;
const QUESTION_MARKS = /\?/g;
const ANY_QUOTE = /['"`]/;
const THIS_MEMBERS = /(?<![\w$.])this\.(#?[\w$]+)/g;
const CALL_OR_BLANK = /[(\s]/;
const EXPRESSION_END = /[\w$)\]]/;
const NON_NULL_ACCESS = /^!\s*[.[()]/;
const MEMBER_ACCESS = /^\s*\??\.\s*([#\w$]+)/;
const OUTER_QUOTES = /^['"`]|['"`]$/g;
const VIEW_SUFFIX = /(Component|Page|Screen|(?<=.)Route)$/;
const CAMEL_CASE_BOUNDARY = /([a-z\d])([A-Z])/g;
const ANONYMOUS_VIEW = /^(Route|default|)$/;
const PARAMETER_SEGMENT = /^[:*]/;
const DASHES = /-/g;
const STATE_KIND = /^(état|chargement)$/;
const OPTIONAL_MARK = /\?$/;
const READ_METHOD = /^(GET|ANY)$/;
const THIS_READ = /(?<![\w$.])this\.(#?[\w$]+)((?:\(\))?(?:[?!]?\.[#\w$]+)?)/g;
const LAST_MEMBER = /\.([#\w$]+)$/;
const ACTIVATED_ROUTE = /ActivatedRoute/;
const THIS_READ_WITH_MEMBER = /(?<![\w$.])this\.(#?[\w$]+)(?:\(\))?(?:[?!]?\.([#\w$]+))?/g;
const THIS_PREFIX = /^this\./;
const OUTSIDE_NODE = /^[gxs]:/;
const SHARED_NODE = /^[gx]:/;
const EMIT_CALL = /\.emit\(/;
const THIS_EMIT_CALL = /this\.\w+\.emit\(/;
const THIS_CALL_ONLY = /^this\.([\w$#]+)\([^;]*\)$/;
const SIGNAL_READ = /(?<![\w$.])this\.(#?[\w$]+)\(\)/g;
const THIS_CALL = /this\.([\w$#]+)\(/;
const FIRST_STRING = /^[^'"`]*['"`]([^'"`]+)['"`]/;

/** Une combinaison d'outils, et ce qui la signale dans un dépôt. */
const STACKS: { used(index: Index): boolean; stack: Stack }[] = [
  {
    used: (index) => index.types.some((type) => component(type)),
    stack: { router: angularRouter, view: angularView, state: angularState },
  },
  {
    used: (index) => index.types.some((type) => type.markup),
    stack: { router: reactRouter, view: reactView, state: reactState },
  },
];

type Link = ScreenEdge;
/** Ce dont dépend une valeur : ses sources directes, et tous les liens qui y mènent. */
interface Source {
  nodes: Set<string>;
  links: Map<string, Link>;
}
const none = (): Source => ({ nodes: new Set(), links: new Map() });

const pour = (into: Source, source: Source) => {
  source.nodes.forEach((node) => into.nodes.add(node));
  source.links.forEach((edge, index) => into.links.set(index, edge));
};

const tie = (edges: Map<string, Link>, from: string, to: string, kind: Link['kind']) => {
  if (from !== to) edges.set(edgeId({ from, to }), { from, to, kind });
};

/** Une expression du gabarit, comme si c'était une méthode du composant. */
function handler(name: string, code: string, at: SourceLocation): Callable {
  const calls: Call[] = [];

  for (const match of code.matchAll(THIS_CALL_CHAIN)) {
    const path = match[1].replace(QUESTION_MARKS, '').split('.').filter(Boolean);
    const { args: argumentList, i: index } = readArgumentList(match, code);

    calls.push({
      name: path.at(-1)!,
      receiver: ['this', ...path.slice(0, -1)].join('.'),
      argumentList: argumentList,
      line: at.line,
      start: match.index,
      end: index,
    });
  }

  return {
    name,
    kind: 'method',
    parameters: [],
    annotations: [],
    visibility: 'public',
    isStatic: false,
    isAbstract: false,
    line: at.line,
    endLine: at.line,
    body: code,
    calls,
    loops: [],
    flows: [],
    locals: Object.create(null),
    assigns: [],
    references: [],
    code,
  };
}

function readArgumentList(match: RegExpExecArray, code: string) {
  const open = match.index + match[0].length;
  let depth = 1;
  let quote = '';
  let from = open;
  let position = open;
  const argumentList: Argument[] = [];

  const push = (to: number) => {
    const text = code.slice(from, to).trim();

    if (text) argumentList.push({ text, start: from, end: to });
  };

  for (; position < code.length && depth; position++) {
    const character = code[position];

    if (quote) {
      if (character === quote) quote = '';
      continue;
    }

    if (ANY_QUOTE.test(character)) quote = character;
    else if (OPENING.includes(character)) depth++;
    else if (CLOSING.includes(character)) {
      depth--;
      if (!depth) push(position);
    } else if (character === ',' && depth === 1) {
      push(position);
      from = position + 1;
    }
  }

  return { args: argumentList, i: position };
}

/** Une lecture : `(this.groups()).lists.length` → `groups`, puis `lists`, `nombre`. `call` : ce qui est appelé avec des arguments. */
interface Access {
  root: string;
  path: string[];
  call?: string;
}

/** Position qui suit la parenthèse fermant celle où l'on est. */
function after(code: string, index: number): number {
  for (let depth = 0, quote = ''; index < code.length; index++) {
    const character = code[index];

    if (quote) {
      if (character === quote) quote = '';
      continue;
    }

    if (ANY_QUOTE.test(character)) quote = character;
    else if (OPENING.includes(character)) depth++;
    else if (CLOSING.includes(character)) {
      if (!depth) return index + 1;
      depth--;
    }
  }

  return code.length;
}

const EMPTY_CALL = '()';

function accesses(code: string): Access[] {
  return [...code.matchAll(THIS_MEMBERS)].map((match) => readAccess(code, match));
}

/** Parenthèses de groupement juste avant : la lecture reprend après elles. */
function openGroups(code: string, at: number): number {
  let open = 0;

  for (let scale = at - 1; scale >= 0 && CALL_OR_BLANK.test(code[scale]); scale--)
    if (code[scale] === '(') {
      if (EXPRESSION_END.test(code.slice(0, scale).trimEnd().at(-1) ?? '')) break;
      open++;
    }

  return open;
}

/** Suit une chaîne d'accès : `this.user()?.address!.city` donne `user`, puis `address`, `city`. */
function readAccess(code: string, match: RegExpExecArray): Access {
  const path: string[] = [];
  let index = match.index + match[0].length;
  let open = openGroups(code, match.index);

  for (;;) {
    const rest = code.slice(index);
    const id = MEMBER_ACCESS.exec(rest);

    if (rest.startsWith(EMPTY_CALL)) index += EMPTY_CALL.length;
    else if (rest[0] === '!' && NON_NULL_ACCESS.test(rest)) index++;
    else if (id) {
      index += id[0].length;

      if (code[index] === '(' && code[index + 1] !== ')') return { root: match[1], path, call: id[1] };
      path.push(id[1] === 'length' ? 'nombre' : id[1]);
    } else if (rest[0] === '[') index = after(code, index + 1);
    else if (open) {
      index = after(code, index);
      open--;
    } else return { root: match[1], path };
  }
}

export function front(
  index: Index,
  resolver: Resolver,
  tree: SourceTree,
  all: string[],
  points: InterfacePoint[],
  sites: PointSite[],
): Screen[] {
  const out: Screen[] = [];

  for (const { used, stack } of STACKS) {
    if (!used(index)) continue;
    const here = new Set(all);

    const wanted = index.types.flatMap((type) => {
      const url = component(type)?.properties.templateUrl?.text.replace(OUTER_QUOTES, '');
      const path = url && posix.normalize(posix.join(posix.dirname(type.file), url));

      return path && here.has(path) ? [path] : [];
    });

    const texts = tree.readAll([...new Set(wanted)]);

    out.push(
      ...trace({ index: index, resolver: resolver, html: (path) => texts.get(path) }, stack, points, sites),
    );
  }

  return out.sort(
    (first, second) => first.app.localeCompare(second.app) || first.path.localeCompare(second.path),
  );
}

const isScreaming = /(?<![\w$.'"])([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;
const fileOf = (index: Index, type: TypeDeclaration): FileFacts => index.byPath.get(type.file)!;
const slot = (route: Route) => `${route.app}|${route.path}`;

function trace(context: FrontContext, stack: Stack, points: InterfacePoint[], sites: PointSite[]): Screen[] {
  return new ScreenTracer(context).run(stack, points, sites);
}

class ScreenTracer {
  readonly context: FrontContext;
  index!: Index;
  resolver!: Resolver;
  state!: StateAdapter;
  router!: RouterAdapter;
  view!: ViewAdapter;
  private routing!: Routing;
  outgoing!: Map<Call, InterfacePoint>;
  who!: (point: InterfacePoint) => { name: string; next?: string };
  route!: Route;
  sequences!: { all: (commands?: Command[]) => Sequence[]; entry: (entry: Entry) => Sequence };
  private readonly reached = new Map<string, Set<InterfacePoint>>();

  constructor(context: FrontContext) {
    this.context = context;
  }

  run(stack: Stack, points: InterfacePoint[], sites: PointSite[]): Screen[] {
    ({ index: this.index, resolver: this.resolver } = this.context);

    ({ router: this.router, view: this.view, state: this.state } = stack);

    this.state.prepare?.(this.context);

    this.routing = this.router.find(this.context);

    ({ calls: this.outgoing } = outgoingCalls(points, sites));

    this.who = answers(this.index, points);

    this.sequences = sequencer(this.index, this.resolver, points, sites, (call, at) => {
      const paths = this.router.opens(call, at, this.context);

      return paths?.length ? this.goes(paths)[0] : undefined;
    });

    return this.routing.routes.map((route) => drawScreen(route, this));
  }

  titleOf(route: Route): string {
    if (route.title) return route.title;

    const name = route.view.name.replace(VIEW_SUFFIX, '').replace(CAMEL_CASE_BOUNDARY, '$1 $2');

    if (!ANONYMOUS_VIEW.test(name)) return name;

    // Un composant sans vrai nom : l'adresse en dit plus.
    const last =
      route.path
        .split('/')
        .filter((segment) => segment && !PARAMETER_SEGMENT.test(segment))
        .at(-1) ?? 'accueil';

    return last[0].toUpperCase() + last.slice(1).replace(DASHES, ' ');
  }

  keyOf(route: Route): string {
    const twins = this.routing.routes.filter((otherRoute) => slot(otherRoute) === slot(route));

    return twins.length > 1 ? `${slot(route)}|${route.view.name}` : slot(route);
  }

  /** Une adresse vide reste sur le même écran. */
  goes(paths: string[]): Opening[] {
    return paths
      .filter((path) => path && path !== '.' && path !== './')
      .map((path) => {
        const route = findRoute(this.routing, this.route, path);

        return route ? { name: this.titleOf(route), next: this.keyOf(route) } : { name: path };
      });
  }

  lineage(type: TypeDeclaration): TypeDeclaration[] {
    return [
      type,
      ...this.index.supers(type),
      ...this.index.supers(type).flatMap((type) => this.index.supers(type)),
    ];
  }

  fieldOf(type: TypeDeclaration, name: string): { field: Field; type: TypeDeclaration } | undefined {
    for (const ancestor of this.lineage(type)) {
      const field = ancestor.fields.find((field) => field.name === name);

      if (field) return { field: field, type: ancestor };
    }

    return undefined;
  }

  methodOf(type: TypeDeclaration, name: string): Target | undefined {
    for (const ancestor of this.lineage(type)) {
      const callable = ancestor.methods.find(
        (callable) => callable.name === name && callable.kind === 'method',
      );

      if (callable)
        return {
          file: this.index.homeOf(ancestor, callable),
          callable: callable,
          owner: ancestor,
          self: type,
        };
    }

    return undefined;
  }

  holds(type: TypeDeclaration): boolean {
    return this.lineage(type).some((ancestor) =>
      ancestor.fields.some((field) => STATE_KIND.test(this.state.member(field).kind)),
    );
  }

  typeOf(field: Field, type: TypeDeclaration): TypeDeclaration | undefined {
    return this.resolver.type(field.type.replace(OPTIONAL_MARK, ''), type.file)?.type;
  }

  /** Appels écrits dans la valeur d'un champ. */
  initCalls(field: Field, type: TypeDeclaration): Target | undefined {
    const callable = type.methods.find((callable) => callable.name === '<init>');
    const calls = callable?.calls.filter(
      (call) => call.line >= field.line && call.line <= (field.endLine ?? field.line),
    );

    return callable && calls?.length
      ? { file: fileOf(this.index, type), callable: { ...callable, calls }, owner: type, self: type }
      : undefined;
  }

  /** Tous les appels sortants que déclenche une méthode, aussi loin qu'on la suive. */
  fetches(target: Target, path: Callable[] = []): Set<InterfacePoint> {
    const key = `${target.file.path}|${target.owner?.id}|${target.self?.id}|${target.callable.name}|${target.callable.line}|${target.callable.calls.length}`;
    const old = this.reached.get(key);

    if (old) return old;
    const points = new Set<InterfacePoint>();

    if (path.length > MAX_CALL_PATH || path.includes(target.callable)) return points;

    for (const call of target.callable.calls) {
      const point = this.outgoing.get(call);

      if (point) {
        points.add(point);
        continue;
      }

      const otherTarget = this.resolver.call(call, target);

      if (otherTarget)
        this.fetches(otherTarget, [...path, target.callable]).forEach((point) => points.add(point));
    }

    if (!path.length) this.reached.set(key, points);

    return points;
  }

  /** Se sert-elle d'une autre classe partagée qui compte ? Alors elle orchestre : ce n'est pas un simple passage vers le serveur. */
  leads(target: Target, own: TypeDeclaration, path: Callable[] = []): boolean {
    return (
      path.length < MAX_SHORT_PATH &&
      !path.includes(target.callable) &&
      target.callable.calls.some((call) => {
        if (this.outgoing.has(call)) return false;
        const otherTarget = this.resolver.call(call, target);

        if (!otherTarget) return false;
        if (
          otherTarget.self &&
          otherTarget.self.id !== own.id &&
          this.state.shared(otherTarget.self) &&
          this.holds(otherTarget.self)
        )
          return true;

        return this.leads(otherTarget, own, [...path, target.callable]);
      })
    );
  }

  reads(points: Iterable<InterfacePoint>): InterfacePoint[] {
    return [...points].filter((point) => point.kind === 'http' && READ_METHOD.test(point.method!));
  }
}

function drawScreen(route: Route, app: ScreenTracer): Screen {
  return new ScreenBuilder(route, app).run();
}

interface LinkMemberInput {
  source: Source;
  id: string;
  initializer: string;
  type: TypeDeclaration;
  x: { field: Field; type: TypeDeclaration };
  feed: { name: string; does: Target } | undefined;
  kind: string;
}

interface AddMemberInput {
  type: TypeDeclaration;
  name: string;
  feed: { name: string; does: Target } | undefined;
  note: string;
  kind: string;
  initializer: string;
  x: { field: Field; type: TypeDeclaration };
}

interface FollowCallInput {
  call: Call;
  at: Target;
  sink: Map<string, Link>;
  node: string;
  go: (target: Target) => void;
}

interface AddActionInput {
  id: string;
  action: Action;
  within: string | undefined;
  sink: Map<string, ScreenEdge>;
  type: TypeDeclaration;
  paths: () => string[];
  at: Target;
}

interface ShowMethodInput {
  type: TypeDeclaration;
  single: string;
  method: Target;
  within: string | undefined;
  direct: ScreenEdge[];
  sink: Map<string, ScreenEdge>;
  id: string;
}

interface CollectShownInput {
  type: TypeDeclaration;
  root: string;
  path: string[];
  within: string | undefined;
  call: string | undefined;
  seen: Map<
    string,
    { name: string; note: string; source: Source; details: Set<string>; at: SourceLocation; of?: string }
  >;
  shown: Show;
}

interface AddShownInput {
  within: string | undefined;
  note: string;
  name: string;
  details: Set<string>;
  at: SourceLocation;
  of: string | undefined;
  source: Source;
}

class ScreenBuilder {
  private readonly tracer: ScreenTracer;
  private readonly route: Route;
  private readonly nodes = new Map<string, ScreenNode>();
  private readonly links = new Map<string, Link>();
  private readonly uses: ScreenUse[] = [];
  private readonly codes = new Map<string, Map<string, string>>();
  private inside!: Set<string>;
  private readonly orchestrates = new Set<string>();
  // ---- D'où vient une valeur
  private readonly known = new Map<string, Source>();
  private readonly verb: Record<string, string> = { click: 'touche', submit: 'valide', ngSubmit: 'valide' };
  /** Ce qu'on voit : une ligne par donnée lue dans le gabarit, avec ce qu'on en montre. */
  private readonly constants = new Set<string>();
  // ---- L'écran, puis les composants qu'il contient
  private order!: TypeDeclaration[];
  private readonly seenViews = new Map<string, View>();
  private readonly start = new Map<string, Link>();
  private readonly open = 'a:|Ouvrir l’écran|ouverture';
  private does!: Target[];

  constructor(route: Route, app: ScreenTracer) {
    this.tracer = app;
    this.route = route;
  }

  run(): Screen {
    this.tracer.route = this.route;

    this.inside = new Set<string>([this.route.view.id]);

    this.order = [this.route.view];

    this.readViews();

    this.does = [
      ...this.route.before,
      ...new Map(this.route.feeds.map((feed) => [feed.does.callable.line, feed.does])).values(),
    ];

    this.readOpening();
    this.showOpening();
    this.readActions();
    for (const type of this.order) this.shows(this.seenViews.get(type.id)!.shows, type);

    this.showConstants();
    this.describeNodes();

    const kept = new Set([
      ...this.uses.map((use) => use.node),
      ...[...this.links.values()].flatMap((edge) => [edge.from, edge.to]),
    ]);

    const list = [...this.nodes.values()].filter((node) => kept.has(node.id));

    return {
      key: this.tracer.keyOf(this.route),
      app: this.route.app,
      path: this.route.path,
      title: this.tracer.titleOf(this.route),
      tech: this.tracer.router.tech,
      project: this.route.view.project,
      type: this.route.view.id,
      at: this.route.at,
      nodes: list,
      edges: [...this.links.values()],
      uses: this.uses,
      opens: [
        ...new Set(list.filter((node) => node.side === 'écran' && node.next).map((node) => node.next!)),
      ],
    };
  }

  private readViews(): void {
    for (let index = 0; index < this.order.length && index < MAX_NODES; index++) {
      const view = this.tracer.view.read(this.order[index], this.tracer.context);

      this.seenViews.set(this.order[index].id, view);
      for (const type of view.children) if (!this.order.includes(type)) this.order.push(type);
    }

    this.order.length = Math.min(this.order.length, MAX_NODES);

    this.order.forEach((type) => this.inside.add(type.id));
  }

  private readOpening(): void {
    for (const type of this.order) {
      const first = this.tracer.lineage(type).flatMap((ancestor) =>
        ancestor.methods
          .filter((callable) =>
            this.tracer.view.entering.test(callable.kind === 'constructor' ? 'constructor' : callable.name),
          )
          .map((callable): Target => ({
            file: this.tracer.index.homeOf(ancestor, callable),
            callable: callable,
            owner: ancestor,
            self: type,
          })),
      );

      for (const target of [...(type === this.route.view ? this.does : []), ...first]) {
        const edges = new Map<string, Link>();

        this.follow(target, this.open, edges, new Set());
        if (type === this.route.view || this.beyond(edges))
          edges.forEach((edge, index) => this.start.set(index, edge));
      }

      if (type === this.route.view) this.does.push(...first);

      for (const member of this.tracer
        .lineage(type)
        .flatMap((ancestor) => ancestor.fields.map((field) => ({ field: field, x: ancestor })))) {
        this.openField(member, type);
      }

      if (type === this.route.view)
        for (const feed of this.route.feeds)
          if (this.tracer.fieldOf(type, feed.name)) {
            const source = this.member(type, feed.name);

            source.links.forEach((edge, index) => this.start.set(index, edge));
            source.nodes.forEach((node) => tie(this.start, this.open, node, 'action'));
          }
    }
  }

  private openField(member: { field: Field; x: TypeDeclaration }, type: TypeDeclaration): void {
    const { kind } = this.tracer.state.member(member.field);

    if (kind === 'chargement') {
      const source = this.member(type, member.field.name);

      source.links.forEach((edge, index) => this.start.set(index, edge));
      source.nodes.forEach((node) => tie(this.start, this.open, node, 'action'));
    }

    this.wakeService(kind, member);
  }

  private wakeService(kind: string, member: { field: Field; x: TypeDeclaration }): void {
    const type = kind === 'service' ? this.tracer.typeOf(member.field, member.x) : undefined;
    const note = type && this.tracer.state.shared(type);

    if (type && note && this.tracer.holds(type))
      for (const otherType of this.tracer.lineage(type))
        for (const callable of otherType.methods)
          if (this.tracer.state.wakes.test(callable.kind === 'constructor' ? 'constructor' : callable.name))
            for (const point of this.tracer.reads(
              this.tracer.fetches({
                file: this.tracer.index.homeOf(otherType, callable),
                callable: callable,
                owner: otherType,
                self: type,
              }),
            )) {
              const name = this.shared(type, note);

              tie(this.start, this.open, name, 'action');
              tie(this.start, this.outside(point), name, 'donnée');
            }
  }

  private showOpening(): void {
    if (this.start.size) {
      const at = { file: this.route.view.file, line: this.route.view.line };

      this.put({
        id: this.open,
        side: 'agit',
        name: 'Ouvrir l’écran',
        note: 'ouverture',
        code: this.does.map((target) => target.callable.code ?? '').join(),
        at,
      });

      this.commit(
        this.open,
        this.start,
        this.tracer.sequences.entry({
          key: `${this.tracer.keyOf(this.route)}|${this.open}`,
          label: 'Ouvrir l’écran',
          tech: this.tracer.router.tech,
          project: this.route.view.project,
          actor: 'Utilisateur',
          text: 'ouvre l’écran',
          type: this.route.view,
          at,
          does: this.does,
        }),
      );
    }
  }

  private readActions(): void {
    for (const type of this.order) {
      const view = this.seenViews.get(type.id)!;

      view.actions.forEach((action) =>
        this.act({ ...action, label: this.buttonOf(action) ?? action.label }, type),
      );
    }
  }

  private showConstants(): void {
    if (this.constants.size) {
      const constants = [...this.constants].sort();

      const id = this.put({
        id: 'v:constantes',
        side: 'voit',
        name: constants.length > 1 ? `${constants.length} constantes` : constants[0],
        note: constants.length > 1 ? 'écrites dans le code' : 'constante du code',
        code: constants.join(),
        shows: constants,
        at: { file: this.route.view.file, line: this.route.view.line },
      });

      this.commit(id, new Map());
    }
  }

  private describeNodes(): void {
    for (const [id, codes] of this.codes) {
      const node = this.nodes.get(id);

      if (node) {
        node.parts = Object.fromEntries(codes);
        if (node.side === 'global')
          node.code = [...codes]
            .map(([key, value]) => key + value)
            .sort()
            .join();
      }
    }
  }

  /** Retient une méthode ou une donnée dont se sert un bloc, pour dire plus tard ce qui y a changé. */
  private mark(node: string, name: string, code = ''): void {
    (this.codes.get(node) ?? this.codes.set(node, new Map()).get(node)!).set(name, code);
  }

  private called(node: string, target: Target): void {
    if (target.callable.name !== '<init>' && target.callable.name !== '<module>')
      this.mark(
        node,
        `${target.self && !this.inside.has(target.self.id) && node !== `g:${target.self.id}` ? `${target.self.name}.` : ''}${target.callable.name}()`,
        target.callable.code ?? '',
      );
  }

  private put(node: ScreenNode): string {
    if (!this.nodes.has(node.id)) this.nodes.set(node.id, node);

    return node.id;
  }

  private outside(point: InterfacePoint): string {
    const called = this.tracer.who(point);

    return this.put({
      id: `x:${point.kind === 'message' ? point.channel : point.label}`,
      side: 'externe',
      name: point.kind === 'message' ? point.channel! : point.label,
      note: called.name,
      code: point.label,
      at: point.loc,
      next: called.next,
    });
  }

  private shared(type: TypeDeclaration, note: string): string {
    return this.put({
      id: `g:${type.id}`,
      side: 'global',
      name: type.name,
      note,
      code: '',
      at: { file: type.file, line: type.line },
      type: type.id,
    });
  }

  private screen(opening: Opening): string {
    return this.put({
      id: `s:${opening.next ?? opening.name}`,
      side: 'écran',
      name: opening.name,
      note: opening.next ? 'écran' : 'adresse',
      code: opening.name,
      next: opening.next,
    });
  }

  private read(text: string, type: TypeDeclaration): Source {
    const source = none();

    for (const match of text.matchAll(THIS_READ))
      pour(source, this.member(type, match[1], LAST_MEMBER.exec(match[2])?.[1]));
    const file = fileOf(this.tracer.index, type);

    for (const [, name] of text.matchAll(isScreaming))
      if (
        file.top.locals[name] ||
        file.imports.some(
          (imported) =>
            imported.local === name && this.tracer.index.resolveTsImport(imported.source, file.path)?.file,
        )
      )
        source.nodes.add(
          this.put({
            id: `c:${name}`,
            side: 'dedans',
            name,
            note: 'constante du code',
            code: file.top.locals[name]?.text ?? name,
          }),
        );

    return source;
  }

  private member(type: TypeDeclaration, name: string, then?: string): Source {
    const key = `${type.id}|${name}|${then ?? ''}`;
    const old = this.known.get(key);

    if (old) return old;
    const source = none();

    this.known.set(key, source);
    const member = this.tracer.fieldOf(type, name);

    if (!member) {
      const method = this.tracer.methodOf(type, name);

      if (method) pour(source, this.read(method.callable.body, type));

      return source;
    }

    const { kind, note } = this.tracer.state.member(member.field);
    const initial = member.field.initializer ?? '';

    if (kind === 'rien') return source;

    if (kind === 'service') {
      const type = this.tracer.typeOf(member.field, member.type);

      if (type) pour(source, this.service(type, then));
      else if (ACTIVATED_ROUTE.test(member.field.type))
        source.nodes.add(
          this.put({ id: 'url', side: 'global', name: 'Adresse', note: 'paramètres de la route', code: '' }),
        );

      return source;
    }

    if (kind === 'valeur') {
      pour(source, this.read(initial, type));
      const target = this.tracer.initCalls(member.field, member.type);

      if (target)
        for (const point of this.tracer.reads(this.tracer.fetches(target)))
          if (!source.nodes.size) source.nodes.add(this.outside(point));

      return source;
    }

    // L'entrée d'un composant enfant est déjà donnée par son parent.
    if (kind === 'entrée' && type.id !== this.route.view.id) return source;
    const feed = kind === 'entrée' ? this.route.feeds.find((feed) => feed.name === name) : undefined;

    const id = this.addMember({ type: type, name, feed, note, kind, initializer: initial, x: member });

    this.linkMember({ source: source, id, initializer: initial, type: type, x: member, feed, kind });

    return source;
  }

  private linkMember({
    source: source,
    id,
    initializer: initial,
    type: type,
    x: member,
    feed,
    kind,
  }: LinkMemberInput): void {
    source.nodes.add(id);
    const up = this.read(initial, type);

    for (const call of this.tracer.initCalls(member.field, member.type)?.callable.calls ?? []) {
      const target = this.tracer.resolver.call(call, {
        file: fileOf(this.tracer.index, member.type),
        callable: member.type.methods.find((callable) => callable.name === '<init>')!,
        owner: member.type,
        self: member.type,
      });

      if (target && !(target.self && this.tracer.state.shared(target.self))) this.called(id, target);
    }

    const target =
      feed?.does ?? (kind === 'entrée' ? undefined : this.tracer.initCalls(member.field, member.type));

    if (target && (feed || kind === 'chargement' || !up.nodes.size))
      for (const point of this.tracer.reads(this.tracer.fetches(target))) up.nodes.add(this.outside(point));
    up.links.forEach((edge, index) => source.links.set(index, edge));
    up.nodes.forEach((node) => tie(source.links, node, id, 'donnée'));
  }

  private addMember({
    type: type,
    name,
    feed,
    note,
    kind,
    initializer: initial,
    x: member,
  }: AddMemberInput): string {
    const id = this.put({
      id: `m:${type.id}|${name}`,
      side: 'dedans',
      name,
      note: feed
        ? `${note}, donnée par la route`
        : kind === 'entrée' && this.route.path.split('/').includes(`:${name}`)
          ? 'paramètre de l’adresse'
          : note,
      code: `${initial}${feed?.does.callable.body ?? ''}`,
      at: { file: member.type.file, line: member.field.line },
      ...(type.id === this.route.view.id ? {} : { within: type.name }),
    });

    return id;
  }

  /** Ce que lit un écran dans une classe partagée : la classe, et ce qui la remplit. */
  private service(type: TypeDeclaration, name?: string): Source {
    const source = none();
    const note = this.tracer.state.shared(type);
    const from = this.originsOf(type, name);
    const text = note && this.tracer.holds(type) ? this.shared(type, note) : undefined;

    if (text && name) {
      const member = this.tracer.fieldOf(type, name);
      const method = member ? undefined : this.tracer.methodOf(type, name);

      if (member) this.mark(text, name, member.field.initializer ?? '');
      else if (method) this.mark(text, `${name}()`, method.callable.code ?? '');
    }

    for (const point of from.points) {
      const item = this.outside(point);

      if (text) tie(source.links, item, text, 'donnée');
      else source.nodes.add(item);
    }

    for (const [otherType, name] of from.others) {
      if (otherType === type || !this.tracer.state.shared(otherType) || !this.tracer.holds(otherType))
        continue;

      const up =
        this.known.get(`${otherType.id}||${name}`) ??
        (this.known.set(`${otherType.id}||${name}`, none()), this.service(otherType, name));

      this.known.set(`${otherType.id}||${name}`, up);
      up.links.forEach((edge, index) => source.links.set(index, edge));
      up.nodes.forEach((node) => (text ? tie(source.links, node, text, 'donnée') : source.nodes.add(node)));
    }

    if (text) source.nodes.add(text);

    return source;
  }

  private originsOf(
    type: TypeDeclaration,
    name: string | undefined,
  ): { points: Set<InterfacePoint>; others: [TypeDeclaration, string | undefined][] } {
    const from = { points: new Set<InterfacePoint>(), others: [] as [TypeDeclaration, string | undefined][] };

    const digest = (name: string | undefined, seen: Set<string>): void => {
      if (!name || seen.has(name)) return;
      seen.add(name);

      const again = (text: string) => {
        for (const match of text.matchAll(THIS_READ_WITH_MEMBER)) {
          const innerMember = this.tracer.fieldOf(type, match[1]);

          if (innerMember && this.tracer.state.member(innerMember.field).kind === 'service') {
            const type = this.tracer.typeOf(innerMember.field, innerMember.type);

            if (type) from.others.push([type, match[2]]);
          } else digest(match[1], seen);
        }
      };

      const member = this.tracer.fieldOf(type, name);

      if (member) {
        const target = this.tracer.initCalls(member.field, member.type);

        if (target) this.tracer.reads(this.tracer.fetches(target)).forEach((point) => from.points.add(point));
        again(member.field.initializer ?? '');
        if (this.tracer.state.member(member.field).kind === 'état')
          for (const otherType of this.tracer.lineage(type))
            for (const callable of otherType.methods)
              if (this.tracer.state.fills(callable.body, name))
                this.tracer
                  .reads(
                    this.tracer.fetches({
                      file: this.tracer.index.homeOf(otherType, callable),
                      callable: callable,
                      owner: otherType,
                      self: type,
                    }),
                  )
                  .forEach((point) => from.points.add(point));

        return;
      }

      const method = this.tracer.methodOf(type, name);

      if (method) {
        this.tracer.reads(this.tracer.fetches(method)).forEach((point) => from.points.add(point));
        again(method.callable.body);
      }
    };

    digest(name, new Set());

    return from;
  }

  private follow(
    at: Target,
    node: string,
    sink: Map<string, Link>,
    seen: Set<string>,
    depth = 0,
    quiet = false,
  ): void {
    if (depth > MAX_VIEW_DEPTH) return;

    const go = (target: Target) => {
      const own = target.self;
      const note = own && this.tracer.state.shared(own);
      let next = node;
      // Une classe sans mémoire qui ne fait que transmettre au serveur n'est qu'un passage.
      const far = !!own && this.tracer.fetches(target).size > 0;

      if (
        own &&
        !this.inside.has(own.id) &&
        note &&
        (this.tracer.holds(own) || !far || this.tracer.leads(target, own)) &&
        (far || !node.startsWith('g:') || this.orchestrates.has(node))
      ) {
        next = this.shared(own, note);
        tie(sink, node, next, 'action');
        if (far && !this.tracer.holds(own)) this.orchestrates.add(next);
      }

      // Ce qu'appelle la valeur d'un champ appartient à ce champ, pas à l'ouverture de l'écran.
      const still = next === node && (quiet || at.callable.name === '<init>');

      if (!still) this.called(next, target);
      const key = `${next}|${target.file.path}|${target.callable.line}|${target.callable.name}`;

      if (!seen.has(key)) {
        seen.add(key);
        this.follow(target, next, sink, seen, depth + 1, still);
      }
    };

    for (const call of at.callable.calls) {
      this.followCall({ call: call, at, sink, node, go });
    }
  }

  private followCall({ call: call, at, sink, node, go }: FollowCallInput): void {
    const to = this.tracer.router.opens(call, at, this.tracer.context);

    if (to) {
      for (const opening of this.tracer.goes(to)) tie(sink, node, this.screen(opening), 'action');

      return;
    }

    const point = this.tracer.outgoing.get(call);

    if (point) {
      tie(sink, node, this.outside(point), 'action');

      return;
    }

    const word = this.tracer.state.writes(call);
    const self = at.self;

    if (word && self) {
      const member = this.tracer.fieldOf(self, word);
      const kind = member && this.tracer.state.member(member.field).kind;

      if (kind && STATE_KIND.test(kind)) {
        if (this.inside.has(self.id)) {
          const source = this.member(self, word);

          source.nodes.forEach((otherNode) => tie(sink, node, otherNode, 'action'));
          if (kind === 'chargement') source.links.forEach((edge, index) => sink.set(index, edge));
        }

        return;
      }
    }

    for (const argument of call.argumentList)
      if (THIS_PREFIX.test(argument.text) && isReference(argument.text)) {
        const target = this.tracer.resolver.reference(argument.text, at);

        if (target) go(target);
      }

    const target = this.tracer.resolver.call(call, at);

    if (target) go(target);
  }

  private signature(edges: Map<string, Link>): string {
    return [...edges.keys()].sort().join('|');
  }

  private beyond(edges: Map<string, Link>): boolean {
    return [...edges.values()].some((edge) => OUTSIDE_NODE.test(edge.to) || SHARED_NODE.test(edge.from));
  }

  private commit(node: string, edges: Map<string, Link>, sequence?: ScreenUse['sequence']): void {
    edges.forEach((edge, index) => {
      if (!this.links.has(index)) this.links.set(index, edge);
    });

    this.uses.push({ node, edges: [...edges.keys()], ...(sequence ? { sequence } : {}) });
  }

  private unique(id: string): string {
    let key = id;

    for (let index = 2; this.nodes.has(key); index++) key = `${id}#${index}`;

    return key;
  }

  private act(action: Action, type: TypeDeclaration): void {
    const sink = new Map<string, Link>();
    const within = type.id === this.route.view.id ? undefined : type.name;

    const at: Target = {
      file: fileOf(this.tracer.index, type),
      callable: action.does
        ? { ...action.does, name: action.label, line: action.at.line }
        : handler(action.label, action.code, action.at),
      owner: type,
      self: type,
    };

    const paths = () =>
      (action.to ? address(action.to, at.file, this.tracer.context) : written(action.link!, at)).filter(
        (path) => path !== ':x',
      );

    if (action.link && !action.label) {
      const opening = this.tracer.goes(paths())[0];

      if (opening) action = { ...action, label: `Vers ${opening.name}` };
    }

    const id = this.unique(`a:${within ?? ''}|${action.label}|${action.event}`);

    if (action.link)
      for (const opening of this.tracer.goes(paths())) tie(sink, id, this.screen(opening), 'action');
    else this.follow(at, id, sink, new Set());

    const emits =
      EMIT_CALL.test(action.code) ||
      at.callable.calls.some((call) => {
        const target = this.tracer.resolver.call(call, at);

        return !!target && THIS_EMIT_CALL.test(target.callable.body);
      });

    // Un composant React réutilisable transmet souvent un geste sans rien en faire : c'est son parent qui agit.
    if (type.markup && !sink.size && (within || (action.link && !action.label))) return;
    if (within && !this.beyond(sink) && (emits || type.project !== this.route.view.project)) return;
    // Une méthode qui fait plusieurs choses se montre ; sinon l'action mène droit à ce qu'elle fait.
    const single = THIS_CALL_ONLY.exec(action.code.trim())?.[1];
    const method = single && this.tracer.methodOf(type, single);
    const direct = [...sink.values()].filter((edge) => edge.from === id);

    if (method && direct.length > 1) {
      this.showMethod({ type: type, single, method: method, within, direct, sink, id });
    }

    // Deux boutons identiques n'en font qu'un.
    if (this.isShown(action, id, sink)) return;

    this.addAction({ id, action: action, within, sink, type: type, paths, at });
  }

  private addAction({ id, action: action, within, sink, type: type, paths, at }: AddActionInput): void {
    this.put({
      id,
      side: 'agit',
      name: action.label,
      note: action.event,
      code: action.code || action.link || '',
      at: action.at,
      ...(within ? { within } : {}),
    });

    const quoted = `« ${action.label} »`;

    this.commit(
      id,
      sink,
      this.tracer.sequences.entry({
        key: `${this.tracer.keyOf(this.route)}|${id}`,
        label: quoted,
        tech: this.tracer.router.tech,
        project: type.project,
        actor: 'Utilisateur',
        opens: action.link ? this.tracer.goes(paths()) : [],
        sets: [...sink.values()]
          .filter((edge) => edge.kind === 'action' && edge.to.startsWith('m:'))
          .map((edge) => this.nodes.get(edge.to)!.name),
        text:
          action.event === 'lien'
            ? `suit ${quoted}`
            : this.verb[action.event]
              ? `${this.verb[action.event]} ${quoted}`
              : `${quoted} (${action.event})`,
        type: type,
        at: action.at,
        does: action.link ? [] : [at],
      }),
    );
  }

  private showMethod({
    type: type,
    single,
    method: method,
    within,
    direct,
    sink,
    id,
  }: ShowMethodInput): void {
    const host = this.put({
      id: `h:${type.id}|${single}`,
      side: 'dedans',
      name: `${single}()`,
      note: 'méthode',
      code: method.callable.code ?? '',
      at: { file: method.file.path, line: method.callable.line },
      ...(within ? { within } : {}),
    });

    for (const edge of direct) {
      sink.delete(edgeId(edge));
      tie(sink, host, edge.to, edge.kind);
    }

    tie(sink, id, host, 'action');
    this.codes.get(id)?.forEach((character, index) => this.mark(host, index, character));
    this.codes.delete(id);

    for (const [, name] of method.callable.body.matchAll(SIGNAL_READ)) {
      const member = this.tracer.fieldOf(type, name);

      if (member && this.tracer.state.member(member.field).kind === 'état')
        this.member(type, name).nodes.forEach((node) => {
          if (!sink.has(edgeId({ from: host, to: node }))) tie(sink, node, host, 'donnée');
        });
    }
  }

  private isShown(action: Action, id: string, sink: Map<string, ScreenEdge>): boolean {
    return this.uses.some(
      (use) =>
        this.nodes.get(use.node)!.name === action.label &&
        use.edges
          .map((edge) => edge.replace(use.node, id))
          .sort()
          .join('|') === this.signature(sink),
    );
  }

  private shows(list: Show[], type: TypeDeclaration): void {
    const within = type.id === this.route.view.id ? undefined : type.name;

    const seen = new Map<
      string,
      { name: string; note: string; source: Source; details: Set<string>; at: SourceLocation; of?: string }
    >();

    for (const shown of list)
      for (const { root, path, call } of accesses(shown.code)) {
        this.collectShown({ type: type, root, path, within, call, seen, shown: shown });
      }

    for (const { name, note, source: source, details, at, of } of seen.values()) {
      this.addShown({ within, note, name, details, at, of, source: source });
    }
  }

  private collectShown({
    type: type,
    root,
    path,
    within,
    call,
    seen,
    shown: shown,
  }: CollectShownInput): void {
    const member = this.tracer.fieldOf(type, root);
    const { kind, note } = member
      ? this.tracer.state.member(member.field)
      : { kind: 'méthode', note: 'méthode' };
    let name = root;
    let what = note;
    let source: Source;
    let rest = path;
    let of: string | undefined;

    if (kind === 'rien' || (kind === 'entrée' && within)) return;

    if (kind === 'service') {
      const type = this.tracer.typeOf(member!.field, member!.type);
      const read = path[0] ?? call;

      if (!type || !read) return;
      name = read;
      rest = path.slice(1);
      what = `de ${type.name}`;
      source = this.service(type, read);
    } else {
      source = this.member(type, root);

      if (kind === 'valeur' && ![...source.nodes].some((node) => !node.startsWith('c:'))) {
        if (!within) this.constants.add(root);

        return;
      }

      if (kind === 'méthode') {
        if (!this.tracer.methodOf(type, root)) return;
        name = `${root}()`;
      } else if (kind !== 'valeur') of = `m:${type.id}|${root}`;
    }

    if (
      !source.nodes.size ||
      (within && ![...source.nodes].some((node) => SHARED_NODE.test(node)) && !this.beyond(source.links))
    )
      return;
    remember({ what, name, seen, source: source, shown: shown, of, rest });
  }

  private addShown({ within, note, name, details, at, of, source: source }: AddShownInput): void {
    const id = this.unique(
      `v:${within ?? ''}|${note.startsWith('de ') ? `${note.slice(OF_PREFIX.length)}.` : ''}${name}`,
    );

    const all = [...details];
    // `titre.court` dit déjà `titre`.
    const parts = all.filter((path) => !all.some((text) => text !== path && text.startsWith(`${path}.`)));

    this.put({
      id,
      side: 'voit',
      name,
      note,
      code: [...parts].sort().join(),
      at,
      ...(parts.length ? { shows: parts } : {}),
      ...(of && this.nodes.has(of) ? { of } : {}),
      ...(within ? { within } : {}),
    });

    const edges = new Map(source.links);

    source.nodes.forEach((node) => tie(edges, node, id, 'donnée'));
    this.commit(id, edges);
  }

  /** Le libellé du bouton d'un composant enfant qui émet cet événement. */
  private buttonOf(action: Action, depth = 0): string | undefined {
    const { from } = action;
    const event = action.emits ?? action.event;

    if (!from) return undefined;
    const pattern = new RegExp(`this\\.${event}\\.emit\\(`);

    const foundAction = this.seenViews.get(from.id)?.actions.find((action) => {
      const method = THIS_CALL.exec(action.code)?.[1];

      return (
        pattern.test(action.code) ||
        (!!method && pattern.test(this.tracer.methodOf(from, method)?.callable.body ?? ''))
      );
    });

    if (!foundAction) return undefined;
    // Le texte du bouton est souvent donné par le parent, ou par la valeur de départ du composant.
    if (foundAction.value)
      return (
        action.given?.[foundAction.value] ??
        FIRST_STRING.exec(this.tracer.fieldOf(from, foundAction.value)?.field.initializer ?? '')?.[1] ??
        foundAction.label
      );

    return (
      (depth < MAX_BUTTON_DEPTH ? this.buttonOf(foundAction, depth + 1) : undefined) ?? foundAction.label
    );
  }
}

interface RememberInput {
  what: string;
  name: string;
  seen: Map<
    string,
    { name: string; note: string; source: Source; details: Set<string>; at: SourceLocation; of?: string }
  >;
  source: Source;
  shown: Show;
  of: string | undefined;
  rest: string[];
}

function remember({ what, name, seen, source: source, shown: shown, of, rest }: RememberInput): void {
  const key = `${what}|${name}`;

  const old =
    seen.get(key) ??
    seen.set(key, { name, note: what, source: source, details: new Set(), at: shown.at, of }).get(key)!;

  const path = rest.filter((path) => path !== 'value').join('.');

  if (path) old.details.add(path);
}

/** Écran qui répond à une adresse, en suivant les redirections. Un segment écrit l'emporte sur un paramètre. */
function findRoute(routing: Routing, from: Route, path: string): Route | undefined {
  let otherPath = path.startsWith('/') ? joined(path) : posix.normalize(`${from.path}/${path}`);

  for (let index = 0; index < MAX_LABEL_TURNS; index++) {
    const method = routing.moves.get(`${from.app}|${otherPath}`);

    if (method === undefined) break;
    otherPath = joined(method);
  }

  const want = otherPath.split('/').filter(Boolean);
  let best: { route: Route; score: number } | undefined;

  for (const route of routing.routes) {
    if (route.app !== from.app) continue;
    const have = route.path.split('/').filter(Boolean);

    if (have.length !== want.length) continue;
    let score = 0;

    const ok = have.every((host, index) => {
      const word = want[index];

      if (host === word) {
        score += NAMED_LABEL_SCORE;

        return true;
      }

      if (host[0] === ':') {
        score += word.includes(':x') ? 2 : 1;

        return true;
      }

      return false;
    });

    if (ok && (!best || score > best.score)) best = { route: route, score };
  }

  return best?.route;
}
