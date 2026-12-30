// Les écrans d'une application front : ce qu'on y fait, ce qu'on y voit, et tout ce à quoi c'est relié.
// Le déroulé est le même pour tous les frameworks ; ce qui les distingue est dans `ports.ts` et ses adaptateurs.
import { CLOSING, OPENING } from '../text.ts';
import type { Command } from '../analysis/commands.ts';
import { answers, outgoingCalls, sequencer, type Opening, type Entry } from '../analysis/sequences.ts';
import type { Index } from '../analysis/index.ts';
import type { PointSite } from '../analysis/interfaces.ts';
import { isRef, type Resolver, type Target } from '../analysis/resolver.ts';
import {
  edgeId,
  type Arg,
  type Call,
  type Field,
  type FileFacts,
  type Fn,
  type InterfacePoint,
  type Loc,
  type Screen,
  type ScreenEdge,
  type ScreenNode,
  type ScreenUse,
  type TypeDecl,
  type Sequence,
} from '../model.ts';
import * as P from '../posix.ts';
import type { SourceTree } from '../source/tree.ts';
import { angularRouter, joined, written } from './angular/router.ts';
import { angularState } from './angular/state.ts';
import { angularView, component } from './angular/view.ts';
import { address, reactRouter } from './react/router.ts';
import { reactState } from './react/state.ts';
import { reactView } from './react/view.ts';
import type {
  Act,
  Ctx,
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
const STACKS: { used(ix: Index): boolean; stack: Stack }[] = [
  {
    used: (ix) => ix.types.some((t) => component(t)),
    stack: { router: angularRouter, view: angularView, state: angularState },
  },
  {
    used: (ix) => ix.types.some((t) => t.ui),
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

const pour = (into: Source, s: Source) => {
  s.nodes.forEach((n) => into.nodes.add(n));
  s.links.forEach((l, k) => into.links.set(k, l));
};

const tie = (m: Map<string, Link>, from: string, to: string, kind: Link['kind']) => {
  if (from !== to) m.set(edgeId({ from, to }), { from, to, kind });
};

/** Une expression du gabarit, comme si c'était une méthode du composant. */
function handler(name: string, code: string, at: Loc): Fn {
  const calls: Call[] = [];

  for (const m of code.matchAll(THIS_CALL_CHAIN)) {
    const path = m[1].replace(QUESTION_MARKS, '').split('.').filter(Boolean);
    const { args, i } = readArgs(m, code);

    calls.push({
      name: path.at(-1)!,
      recv: ['this', ...path.slice(0, -1)].join('.'),
      args,
      line: at.line,
      start: m.index,
      end: i,
    });
  }

  return {
    name,
    kind: 'method',
    params: [],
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
    refs: [],
    code,
  };
}

function readArgs(m: RegExpExecArray, code: string) {
  const open = m.index + m[0].length;
  let d = 1;
  let q = '';
  let from = open;
  let i = open;
  const args: Arg[] = [];

  const push = (to: number) => {
    const text = code.slice(from, to).trim();

    if (text) args.push({ text, start: from, end: to });
  };

  for (; i < code.length && d; i++) {
    const c = code[i];

    if (q) {
      if (c === q) q = '';
      continue;
    }

    if (ANY_QUOTE.test(c)) q = c;
    else if (OPENING.includes(c)) d++;
    else if (CLOSING.includes(c)) {
      d--;
      if (!d) push(i);
    } else if (c === ',' && d === 1) {
      push(i);
      from = i + 1;
    }
  }

  return { args, i };
}

/** Une lecture : `(this.groups()).lists.length` → `groups`, puis `lists`, `nombre`. `call` : ce qui est appelé avec des arguments. */
interface Access {
  root: string;
  path: string[];
  call?: string;
}

/** Position qui suit la parenthèse fermant celle où l'on est. */
function after(code: string, i: number): number {
  for (let d = 0, q = ''; i < code.length; i++) {
    const c = code[i];

    if (q) {
      if (c === q) q = '';
      continue;
    }

    if (ANY_QUOTE.test(c)) q = c;
    else if (OPENING.includes(c)) d++;
    else if (CLOSING.includes(c)) {
      if (!d) return i + 1;
      d--;
    }
  }

  return code.length;
}

const EMPTY_CALL = '()';

function accesses(code: string): Access[] {
  return [...code.matchAll(THIS_MEMBERS)].map((m) => readAccess(code, m));
}

/** Parenthèses de groupement juste avant : la lecture reprend après elles. */
function openGroups(code: string, at: number): number {
  let open = 0;

  for (let k = at - 1; k >= 0 && CALL_OR_BLANK.test(code[k]); k--)
    if (code[k] === '(') {
      if (EXPRESSION_END.test(code.slice(0, k).trimEnd().at(-1) ?? '')) break;
      open++;
    }

  return open;
}

/** Suit une chaîne d'accès : `this.user()?.address!.city` donne `user`, puis `address`, `city`. */
function readAccess(code: string, m: RegExpExecArray): Access {
  const path: string[] = [];
  let i = m.index + m[0].length;
  let open = openGroups(code, m.index);

  for (;;) {
    const rest = code.slice(i);
    const id = MEMBER_ACCESS.exec(rest);

    if (rest.startsWith(EMPTY_CALL)) i += EMPTY_CALL.length;
    else if (rest[0] === '!' && NON_NULL_ACCESS.test(rest)) i++;
    else if (id) {
      i += id[0].length;

      if (code[i] === '(' && code[i + 1] !== ')') return { root: m[1], path, call: id[1] };
      path.push(id[1] === 'length' ? 'nombre' : id[1]);
    } else if (rest[0] === '[') i = after(code, i + 1);
    else if (open) {
      i = after(code, i);
      open--;
    } else return { root: m[1], path };
  }
}

export function front(
  ix: Index,
  rs: Resolver,
  tree: SourceTree,
  all: string[],
  points: InterfacePoint[],
  sites: PointSite[],
): Screen[] {
  const out: Screen[] = [];

  for (const { used, stack } of STACKS) {
    if (!used(ix)) continue;
    const here = new Set(all);

    const wanted = ix.types.flatMap((t) => {
      const u = component(t)?.props.templateUrl?.text.replace(OUTER_QUOTES, '');
      const p = u && P.normalize(P.join(P.dirname(t.file), u));

      return p && here.has(p) ? [p] : [];
    });

    const texts = tree.readAll([...new Set(wanted)]);

    out.push(...trace({ ix, rs, html: (p) => texts.get(p) }, stack, points, sites));
  }

  return out.sort((a, b) => a.app.localeCompare(b.app) || a.path.localeCompare(b.path));
}

const isScreaming = /(?<![\w$.'"])([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;
const fileOf = (ix: Index, t: TypeDecl): FileFacts => ix.byPath.get(t.file)!;
const slot = (r: Route) => `${r.app}|${r.path}`;

function trace(cx: Ctx, stack: Stack, points: InterfacePoint[], sites: PointSite[]): Screen[] {
  return new ScreenTracer(cx).run(stack, points, sites);
}

class ScreenTracer {
  readonly cx: Ctx;
  ix!: Index;
  rs!: Resolver;
  state!: StateAdapter;
  router!: RouterAdapter;
  view!: ViewAdapter;
  private routing!: Routing;
  outgoing!: Map<Call, InterfacePoint>;
  who!: (q: InterfacePoint) => { name: string; next?: string };
  route!: Route;
  seq!: { all: (commands?: Command[]) => Sequence[]; entry: (e: Entry) => Sequence };
  private readonly reached = new Map<string, Set<InterfacePoint>>();

  constructor(cx: Ctx) {
    this.cx = cx;
  }

  run(stack: Stack, points: InterfacePoint[], sites: PointSite[]): Screen[] {
    ({ ix: this.ix, rs: this.rs } = this.cx);

    ({ router: this.router, view: this.view, state: this.state } = stack);

    this.state.prepare?.(this.cx);

    this.routing = this.router.find(this.cx);

    ({ calls: this.outgoing } = outgoingCalls(points, sites));

    this.who = answers(this.ix, points);

    this.seq = sequencer(this.ix, this.rs, points, sites, (c, at) => {
      const p = this.router.opens(c, at, this.cx);

      return p?.length ? this.goes(p)[0] : undefined;
    });

    return this.routing.routes.map((r) => drawScreen(r, this));
  }

  titleOf(r: Route): string {
    if (r.title) return r.title;

    const n = r.view.name.replace(VIEW_SUFFIX, '').replace(CAMEL_CASE_BOUNDARY, '$1 $2');

    if (!ANONYMOUS_VIEW.test(n)) return n;

    // Un composant sans vrai nom : l'adresse en dit plus.
    const last =
      r.path
        .split('/')
        .filter((x) => x && !PARAMETER_SEGMENT.test(x))
        .at(-1) ?? 'accueil';

    return last[0].toUpperCase() + last.slice(1).replace(DASHES, ' ');
  }

  keyOf(r: Route): string {
    const twins = this.routing.routes.filter((x) => slot(x) === slot(r));

    return twins.length > 1 ? `${slot(r)}|${r.view.name}` : slot(r);
  }

  /** Une adresse vide reste sur le même écran. */
  goes(paths: string[]): Opening[] {
    return paths
      .filter((p) => p && p !== '.' && p !== './')
      .map((p) => {
        const r = findRoute(this.routing, this.route, p);

        return r ? { name: this.titleOf(r), next: this.keyOf(r) } : { name: p };
      });
  }

  lineage(t: TypeDecl): TypeDecl[] {
    return [t, ...this.ix.supers(t), ...this.ix.supers(t).flatMap((s) => this.ix.supers(s))];
  }

  fieldOf(t: TypeDecl, name: string): { f: Field; t: TypeDecl } | undefined {
    for (const x of this.lineage(t)) {
      const f = x.fields.find((y) => y.name === name);

      if (f) return { f, t: x };
    }

    return undefined;
  }

  methodOf(t: TypeDecl, name: string): Target | undefined {
    for (const x of this.lineage(t)) {
      const m = x.methods.find((y) => y.name === name && y.kind === 'method');

      if (m) return { file: this.ix.homeOf(x, m), fn: m, owner: x, self: t };
    }

    return undefined;
  }

  holds(t: TypeDecl): boolean {
    return this.lineage(t).some((x) => x.fields.some((f) => STATE_KIND.test(this.state.member(f).kind)));
  }

  typeOf(f: Field, t: TypeDecl): TypeDecl | undefined {
    return this.rs.type(f.type.replace(OPTIONAL_MARK, ''), t.file)?.t;
  }

  /** Appels écrits dans la valeur d'un champ. */
  initCalls(f: Field, t: TypeDecl): Target | undefined {
    const i = t.methods.find((m) => m.name === '<init>');
    const calls = i?.calls.filter((c) => c.line >= f.line && c.line <= (f.endLine ?? f.line));

    return i && calls?.length
      ? { file: fileOf(this.ix, t), fn: { ...i, calls }, owner: t, self: t }
      : undefined;
  }

  /** Tous les appels sortants que déclenche une méthode, aussi loin qu'on la suive. */
  fetches(t: Target, path: Fn[] = []): Set<InterfacePoint> {
    const key = `${t.file.path}|${t.owner?.id}|${t.self?.id}|${t.fn.name}|${t.fn.line}|${t.fn.calls.length}`;
    const old = this.reached.get(key);

    if (old) return old;
    const r = new Set<InterfacePoint>();

    if (path.length > MAX_CALL_PATH || path.includes(t.fn)) return r;

    for (const c of t.fn.calls) {
      const p = this.outgoing.get(c);

      if (p) {
        r.add(p);
        continue;
      }

      const n = this.rs.call(c, t);

      if (n) this.fetches(n, [...path, t.fn]).forEach((x) => r.add(x));
    }

    if (!path.length) this.reached.set(key, r);

    return r;
  }

  /** Se sert-elle d'une autre classe partagée qui compte ? Alors elle orchestre : ce n'est pas un simple passage vers le serveur. */
  leads(t: Target, own: TypeDecl, path: Fn[] = []): boolean {
    return (
      path.length < MAX_SHORT_PATH &&
      !path.includes(t.fn) &&
      t.fn.calls.some((c) => {
        if (this.outgoing.has(c)) return false;
        const n = this.rs.call(c, t);

        if (!n) return false;
        if (n.self && n.self.id !== own.id && this.state.shared(n.self) && this.holds(n.self)) return true;

        return this.leads(n, own, [...path, t.fn]);
      })
    );
  }

  reads(ps: Iterable<InterfacePoint>): InterfacePoint[] {
    return [...ps].filter((p) => p.kind === 'http' && READ_METHOD.test(p.method!));
  }
}

function drawScreen(r: Route, app: ScreenTracer): Screen {
  return new ScreenBuilder(r, app).run();
}

interface LinkMemberInput {
  s: Source;
  id: string;
  init: string;
  t: TypeDecl;
  x: { f: Field; t: TypeDecl };
  feed: { name: string; does: Target } | undefined;
  kind: string;
}

interface AddMemberInput {
  t: TypeDecl;
  name: string;
  feed: { name: string; does: Target } | undefined;
  note: string;
  kind: string;
  init: string;
  x: { f: Field; t: TypeDecl };
}

interface FollowCallInput {
  c: Call;
  at: Target;
  sink: Map<string, Link>;
  node: string;
  go: (t: Target) => void;
}

interface AddActionInput {
  id: string;
  a: Act;
  within: string | undefined;
  sink: Map<string, ScreenEdge>;
  t: TypeDecl;
  paths: () => string[];
  at: Target;
}

interface ShowMethodInput {
  t: TypeDecl;
  single: string;
  m: Target;
  within: string | undefined;
  direct: ScreenEdge[];
  sink: Map<string, ScreenEdge>;
  id: string;
}

interface CollectShownInput {
  t: TypeDecl;
  root: string;
  path: string[];
  within: string | undefined;
  call: string | undefined;
  seen: Map<string, { name: string; note: string; src: Source; details: Set<string>; at: Loc; of?: string }>;
  s: Show;
}

interface AddShownInput {
  within: string | undefined;
  note: string;
  name: string;
  details: Set<string>;
  at: Loc;
  of: string | undefined;
  src: Source;
}

class ScreenBuilder {
  private readonly app: ScreenTracer;
  private readonly r: Route;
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
  private order!: TypeDecl[];
  private readonly seenViews = new Map<string, View>();
  private readonly start = new Map<string, Link>();
  private readonly open = 'a:|Ouvrir l’écran|ouverture';
  private does!: Target[];

  constructor(r: Route, app: ScreenTracer) {
    this.app = app;
    this.r = r;
  }

  run(): Screen {
    this.app.route = this.r;

    this.inside = new Set<string>([this.r.view.id]);

    this.order = [this.r.view];

    this.readViews();

    this.does = [...this.r.before, ...new Map(this.r.feeds.map((f) => [f.does.fn.line, f.does])).values()];

    this.readOpening();
    this.showOpening();
    this.readActs();
    for (const t of this.order) this.shows(this.seenViews.get(t.id)!.shows, t);

    this.showConstants();
    this.describeNodes();

    const kept = new Set([
      ...this.uses.map((u) => u.node),
      ...[...this.links.values()].flatMap((l) => [l.from, l.to]),
    ]);

    const list = [...this.nodes.values()].filter((n) => kept.has(n.id));

    return {
      key: this.app.keyOf(this.r),
      app: this.r.app,
      path: this.r.path,
      title: this.app.titleOf(this.r),
      tech: this.app.router.tech,
      project: this.r.view.project,
      type: this.r.view.id,
      at: this.r.at,
      nodes: list,
      edges: [...this.links.values()],
      uses: this.uses,
      opens: [...new Set(list.filter((n) => n.side === 'écran' && n.next).map((n) => n.next!))],
    };
  }

  private readViews(): void {
    for (let i = 0; i < this.order.length && i < MAX_NODES; i++) {
      const v = this.app.view.read(this.order[i], this.app.cx);

      this.seenViews.set(this.order[i].id, v);
      for (const c of v.children) if (!this.order.includes(c)) this.order.push(c);
    }

    this.order.length = Math.min(this.order.length, MAX_NODES);

    this.order.forEach((t) => this.inside.add(t.id));
  }

  private readOpening(): void {
    for (const t of this.order) {
      const first = this.app
        .lineage(t)
        .flatMap((x) =>
          x.methods
            .filter((m) => this.app.view.entering.test(m.kind === 'constructor' ? 'constructor' : m.name))
            .map((fn): Target => ({ file: this.app.ix.homeOf(x, fn), fn, owner: x, self: t })),
        );

      for (const e of [...(t === this.r.view ? this.does : []), ...first]) {
        const m = new Map<string, Link>();

        this.follow(e, this.open, m, new Set());
        if (t === this.r.view || this.beyond(m)) m.forEach((l, k) => this.start.set(k, l));
      }

      if (t === this.r.view) this.does.push(...first);

      for (const f of this.app.lineage(t).flatMap((x) => x.fields.map((y) => ({ f: y, x })))) {
        this.openField(f, t);
      }

      if (t === this.r.view)
        for (const f of this.r.feeds)
          if (this.app.fieldOf(t, f.name)) {
            const s = this.member(t, f.name);

            s.links.forEach((l, k) => this.start.set(k, l));
            s.nodes.forEach((n) => tie(this.start, this.open, n, 'action'));
          }
    }
  }

  private openField(f: { f: Field; x: TypeDecl }, t: TypeDecl): void {
    const { kind } = this.app.state.member(f.f);

    if (kind === 'chargement') {
      const s = this.member(t, f.f.name);

      s.links.forEach((l, k) => this.start.set(k, l));
      s.nodes.forEach((n) => tie(this.start, this.open, n, 'action'));
    }

    this.wakeService(kind, f);
  }

  private wakeService(kind: string, f: { f: Field; x: TypeDecl }): void {
    const g = kind === 'service' ? this.app.typeOf(f.f, f.x) : undefined;
    const note = g && this.app.state.shared(g);

    if (g && note && this.app.holds(g))
      for (const o of this.app.lineage(g))
        for (const m of o.methods)
          if (this.app.state.wakes.test(m.kind === 'constructor' ? 'constructor' : m.name))
            for (const p of this.app.reads(
              this.app.fetches({ file: this.app.ix.homeOf(o, m), fn: m, owner: o, self: g }),
            )) {
              const n = this.shared(g, note);

              tie(this.start, this.open, n, 'action');
              tie(this.start, this.outside(p), n, 'donnée');
            }
  }

  private showOpening(): void {
    if (this.start.size) {
      const at = { file: this.r.view.file, line: this.r.view.line };

      this.put({
        id: this.open,
        side: 'agit',
        name: 'Ouvrir l’écran',
        note: 'ouverture',
        code: this.does.map((d) => d.fn.code ?? '').join(),
        at,
      });

      this.commit(
        this.open,
        this.start,
        this.app.seq.entry({
          key: `${this.app.keyOf(this.r)}|${this.open}`,
          label: 'Ouvrir l’écran',
          tech: this.app.router.tech,
          project: this.r.view.project,
          actor: 'Utilisateur',
          text: 'ouvre l’écran',
          type: this.r.view,
          at,
          does: this.does,
        }),
      );
    }
  }

  private readActs(): void {
    for (const t of this.order) {
      const v = this.seenViews.get(t.id)!;

      v.acts.forEach((a) => this.act({ ...a, label: this.buttonOf(a) ?? a.label }, t));
    }
  }

  private showConstants(): void {
    if (this.constants.size) {
      const xs = [...this.constants].sort();

      const id = this.put({
        id: 'v:constantes',
        side: 'voit',
        name: xs.length > 1 ? `${xs.length} constantes` : xs[0],
        note: xs.length > 1 ? 'écrites dans le code' : 'constante du code',
        code: xs.join(),
        shows: xs,
        at: { file: this.r.view.file, line: this.r.view.line },
      });

      this.commit(id, new Map());
    }
  }

  private describeNodes(): void {
    for (const [id, c] of this.codes) {
      const n = this.nodes.get(id);

      if (n) {
        n.parts = Object.fromEntries(c);
        if (n.side === 'global')
          n.code = [...c]
            .map(([k, v]) => k + v)
            .sort()
            .join();
      }
    }
  }

  /** Retient une méthode ou une donnée dont se sert un bloc, pour dire plus tard ce qui y a changé. */
  private mark(node: string, name: string, code = ''): void {
    (this.codes.get(node) ?? this.codes.set(node, new Map()).get(node)!).set(name, code);
  }

  private called(node: string, t: Target): void {
    if (t.fn.name !== '<init>' && t.fn.name !== '<module>')
      this.mark(
        node,
        `${t.self && !this.inside.has(t.self.id) && node !== `g:${t.self.id}` ? `${t.self.name}.` : ''}${t.fn.name}()`,
        t.fn.code ?? '',
      );
  }

  private put(n: ScreenNode): string {
    if (!this.nodes.has(n.id)) this.nodes.set(n.id, n);

    return n.id;
  }

  private outside(q: InterfacePoint): string {
    const w = this.app.who(q);

    return this.put({
      id: `x:${q.kind === 'message' ? q.channel : q.label}`,
      side: 'externe',
      name: q.kind === 'message' ? q.channel! : q.label,
      note: w.name,
      code: q.label,
      at: q.loc,
      next: w.next,
    });
  }

  private shared(t: TypeDecl, note: string): string {
    return this.put({
      id: `g:${t.id}`,
      side: 'global',
      name: t.name,
      note,
      code: '',
      at: { file: t.file, line: t.line },
      type: t.id,
    });
  }

  private screen(o: Opening): string {
    return this.put({
      id: `s:${o.next ?? o.name}`,
      side: 'écran',
      name: o.name,
      note: o.next ? 'écran' : 'adresse',
      code: o.name,
      next: o.next,
    });
  }

  private read(text: string, t: TypeDecl): Source {
    const s = none();

    for (const m of text.matchAll(THIS_READ)) pour(s, this.member(t, m[1], LAST_MEMBER.exec(m[2])?.[1]));
    const f = fileOf(this.app.ix, t);

    for (const [, name] of text.matchAll(isScreaming))
      if (
        f.top.locals[name] ||
        f.imports.some((i) => i.local === name && this.app.ix.resolveTsImport(i.source, f.path)?.file)
      )
        s.nodes.add(
          this.put({
            id: `c:${name}`,
            side: 'dedans',
            name,
            note: 'constante du code',
            code: f.top.locals[name]?.text ?? name,
          }),
        );

    return s;
  }

  private member(t: TypeDecl, name: string, then?: string): Source {
    const key = `${t.id}|${name}|${then ?? ''}`;
    const old = this.known.get(key);

    if (old) return old;
    const s = none();

    this.known.set(key, s);
    const x = this.app.fieldOf(t, name);

    if (!x) {
      const m = this.app.methodOf(t, name);

      if (m) pour(s, this.read(m.fn.body, t));

      return s;
    }

    const { kind, note } = this.app.state.member(x.f);
    const init = x.f.init ?? '';

    if (kind === 'rien') return s;

    if (kind === 'service') {
      const g = this.app.typeOf(x.f, x.t);

      if (g) pour(s, this.service(g, then));
      else if (ACTIVATED_ROUTE.test(x.f.type))
        s.nodes.add(
          this.put({ id: 'url', side: 'global', name: 'Adresse', note: 'paramètres de la route', code: '' }),
        );

      return s;
    }

    if (kind === 'valeur') {
      pour(s, this.read(init, t));
      const c = this.app.initCalls(x.f, x.t);

      if (c)
        for (const p of this.app.reads(this.app.fetches(c))) if (!s.nodes.size) s.nodes.add(this.outside(p));

      return s;
    }

    // L'entrée d'un composant enfant est déjà donnée par son parent.
    if (kind === 'entrée' && t.id !== this.r.view.id) return s;
    const feed = kind === 'entrée' ? this.r.feeds.find((f) => f.name === name) : undefined;

    const id = this.addMember({ t, name, feed, note, kind, init, x });

    this.linkMember({ s, id, init, t, x, feed, kind });

    return s;
  }

  private linkMember({ s, id, init, t, x, feed, kind }: LinkMemberInput): void {
    s.nodes.add(id);
    const up = this.read(init, t);

    for (const c of this.app.initCalls(x.f, x.t)?.fn.calls ?? []) {
      const n = this.app.rs.call(c, {
        file: fileOf(this.app.ix, x.t),
        fn: x.t.methods.find((m) => m.name === '<init>')!,
        owner: x.t,
        self: x.t,
      });

      if (n && !(n.self && this.app.state.shared(n.self))) this.called(id, n);
    }

    const c = feed?.does ?? (kind === 'entrée' ? undefined : this.app.initCalls(x.f, x.t));

    if (c && (feed || kind === 'chargement' || !up.nodes.size))
      for (const p of this.app.reads(this.app.fetches(c))) up.nodes.add(this.outside(p));
    up.links.forEach((l, k) => s.links.set(k, l));
    up.nodes.forEach((n) => tie(s.links, n, id, 'donnée'));
  }

  private addMember({ t, name, feed, note, kind, init, x }: AddMemberInput): string {
    const id = this.put({
      id: `m:${t.id}|${name}`,
      side: 'dedans',
      name,
      note: feed
        ? `${note}, donnée par la route`
        : kind === 'entrée' && this.r.path.split('/').includes(`:${name}`)
          ? 'paramètre de l’adresse'
          : note,
      code: `${init}${feed?.does.fn.body ?? ''}`,
      at: { file: x.t.file, line: x.f.line },
      ...(t.id === this.r.view.id ? {} : { within: t.name }),
    });

    return id;
  }

  /** Ce que lit un écran dans une classe partagée : la classe, et ce qui la remplit. */
  private service(t: TypeDecl, name?: string): Source {
    const s = none();
    const note = this.app.state.shared(t);
    const from = this.originsOf(t, name);
    const g = note && this.app.holds(t) ? this.shared(t, note) : undefined;

    if (g && name) {
      const x = this.app.fieldOf(t, name);
      const m = x ? undefined : this.app.methodOf(t, name);

      if (x) this.mark(g, name, x.f.init ?? '');
      else if (m) this.mark(g, `${name}()`, m.fn.code ?? '');
    }

    for (const p of from.points) {
      const x = this.outside(p);

      if (g) tie(s.links, x, g, 'donnée');
      else s.nodes.add(x);
    }

    for (const [o, n] of from.others) {
      if (o === t || !this.app.state.shared(o) || !this.app.holds(o)) continue;

      const up =
        this.known.get(`${o.id}||${n}`) ?? (this.known.set(`${o.id}||${n}`, none()), this.service(o, n));

      this.known.set(`${o.id}||${n}`, up);
      up.links.forEach((l, k) => s.links.set(k, l));
      up.nodes.forEach((x) => (g ? tie(s.links, x, g, 'donnée') : s.nodes.add(x)));
    }

    if (g) s.nodes.add(g);

    return s;
  }

  private originsOf(
    t: TypeDecl,
    name: string | undefined,
  ): { points: Set<InterfacePoint>; others: [TypeDecl, string | undefined][] } {
    const from = { points: new Set<InterfacePoint>(), others: [] as [TypeDecl, string | undefined][] };

    const dig = (n: string | undefined, seen: Set<string>): void => {
      if (!n || seen.has(n)) return;
      seen.add(n);

      const again = (text: string) => {
        for (const m of text.matchAll(THIS_READ_WITH_MEMBER)) {
          const y = this.app.fieldOf(t, m[1]);

          if (y && this.app.state.member(y.f).kind === 'service') {
            const g = this.app.typeOf(y.f, y.t);

            if (g) from.others.push([g, m[2]]);
          } else dig(m[1], seen);
        }
      };

      const x = this.app.fieldOf(t, n);

      if (x) {
        const c = this.app.initCalls(x.f, x.t);

        if (c) this.app.reads(this.app.fetches(c)).forEach((p) => from.points.add(p));
        again(x.f.init ?? '');
        if (this.app.state.member(x.f).kind === 'état')
          for (const o of this.app.lineage(t))
            for (const m of o.methods)
              if (this.app.state.fills(m.body, n))
                this.app
                  .reads(this.app.fetches({ file: this.app.ix.homeOf(o, m), fn: m, owner: o, self: t }))
                  .forEach((p) => from.points.add(p));

        return;
      }

      const m = this.app.methodOf(t, n);

      if (m) {
        this.app.reads(this.app.fetches(m)).forEach((p) => from.points.add(p));
        again(m.fn.body);
      }
    };

    dig(name, new Set());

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

    const go = (t: Target) => {
      const own = t.self;
      const note = own && this.app.state.shared(own);
      let next = node;
      // Une classe sans mémoire qui ne fait que transmettre au serveur n'est qu'un passage.
      const far = !!own && this.app.fetches(t).size > 0;

      if (
        own &&
        !this.inside.has(own.id) &&
        note &&
        (this.app.holds(own) || !far || this.app.leads(t, own)) &&
        (far || !node.startsWith('g:') || this.orchestrates.has(node))
      ) {
        next = this.shared(own, note);
        tie(sink, node, next, 'action');
        if (far && !this.app.holds(own)) this.orchestrates.add(next);
      }

      // Ce qu'appelle la valeur d'un champ appartient à ce champ, pas à l'ouverture de l'écran.
      const still = next === node && (quiet || at.fn.name === '<init>');

      if (!still) this.called(next, t);
      const k = `${next}|${t.file.path}|${t.fn.line}|${t.fn.name}`;

      if (!seen.has(k)) {
        seen.add(k);
        this.follow(t, next, sink, seen, depth + 1, still);
      }
    };

    for (const c of at.fn.calls) {
      this.followCall({ c, at, sink, node, go });
    }
  }

  private followCall({ c, at, sink, node, go }: FollowCallInput): void {
    const to = this.app.router.opens(c, at, this.app.cx);

    if (to) {
      for (const o of this.app.goes(to)) tie(sink, node, this.screen(o), 'action');

      return;
    }

    const q = this.app.outgoing.get(c);

    if (q) {
      tie(sink, node, this.outside(q), 'action');

      return;
    }

    const w = this.app.state.writes(c);
    const self = at.self;

    if (w && self) {
      const x = this.app.fieldOf(self, w);
      const kind = x && this.app.state.member(x.f).kind;

      if (kind && STATE_KIND.test(kind)) {
        if (this.inside.has(self.id)) {
          const m = this.member(self, w);

          m.nodes.forEach((n) => tie(sink, node, n, 'action'));
          if (kind === 'chargement') m.links.forEach((l, k) => sink.set(k, l));
        }

        return;
      }
    }

    for (const a of c.args)
      if (THIS_PREFIX.test(a.text) && isRef(a.text)) {
        const t = this.app.rs.ref(a.text, at);

        if (t) go(t);
      }

    const t = this.app.rs.call(c, at);

    if (t) go(t);
  }

  private signature(m: Map<string, Link>): string {
    return [...m.keys()].sort().join('|');
  }

  private beyond(m: Map<string, Link>): boolean {
    return [...m.values()].some((l) => OUTSIDE_NODE.test(l.to) || SHARED_NODE.test(l.from));
  }

  private commit(node: string, m: Map<string, Link>, sequence?: ScreenUse['sequence']): void {
    m.forEach((l, k) => {
      if (!this.links.has(k)) this.links.set(k, l);
    });

    this.uses.push({ node, edges: [...m.keys()], ...(sequence ? { sequence } : {}) });
  }

  private unique(id: string): string {
    let k = id;

    for (let i = 2; this.nodes.has(k); i++) k = `${id}#${i}`;

    return k;
  }

  private act(a: Act, t: TypeDecl): void {
    const sink = new Map<string, Link>();
    const within = t.id === this.r.view.id ? undefined : t.name;

    const at: Target = {
      file: fileOf(this.app.ix, t),
      fn: a.does ? { ...a.does, name: a.label, line: a.at.line } : handler(a.label, a.code, a.at),
      owner: t,
      self: t,
    };

    const paths = () =>
      (a.to ? address(a.to, at.file, this.app.cx) : written(a.link!, at)).filter((p) => p !== ':x');

    if (a.link && !a.label) {
      const o = this.app.goes(paths())[0];

      if (o) a = { ...a, label: `Vers ${o.name}` };
    }

    const id = this.unique(`a:${within ?? ''}|${a.label}|${a.event}`);

    if (a.link) for (const o of this.app.goes(paths())) tie(sink, id, this.screen(o), 'action');
    else this.follow(at, id, sink, new Set());

    const emits =
      EMIT_CALL.test(a.code) ||
      at.fn.calls.some((c) => {
        const n = this.app.rs.call(c, at);

        return !!n && THIS_EMIT_CALL.test(n.fn.body);
      });

    // Un composant React réutilisable transmet souvent un geste sans rien en faire : c'est son parent qui agit.
    if (t.ui && !sink.size && (within || (a.link && !a.label))) return;
    if (within && !this.beyond(sink) && (emits || t.project !== this.r.view.project)) return;
    // Une méthode qui fait plusieurs choses se montre ; sinon l'action mène droit à ce qu'elle fait.
    const single = THIS_CALL_ONLY.exec(a.code.trim())?.[1];
    const m = single && this.app.methodOf(t, single);
    const direct = [...sink.values()].filter((l) => l.from === id);

    if (m && direct.length > 1) {
      this.showMethod({ t, single, m, within, direct, sink, id });
    }

    // Deux boutons identiques n'en font qu'un.
    if (this.isShown(a, id, sink)) return;

    this.addAction({ id, a, within, sink, t, paths, at });
  }

  private addAction({ id, a, within, sink, t, paths, at }: AddActionInput): void {
    this.put({
      id,
      side: 'agit',
      name: a.label,
      note: a.event,
      code: a.code || a.link || '',
      at: a.at,
      ...(within ? { within } : {}),
    });

    const quoted = `« ${a.label} »`;

    this.commit(
      id,
      sink,
      this.app.seq.entry({
        key: `${this.app.keyOf(this.r)}|${id}`,
        label: quoted,
        tech: this.app.router.tech,
        project: t.project,
        actor: 'Utilisateur',
        opens: a.link ? this.app.goes(paths()) : [],
        sets: [...sink.values()]
          .filter((l) => l.kind === 'action' && l.to.startsWith('m:'))
          .map((l) => this.nodes.get(l.to)!.name),
        text:
          a.event === 'lien'
            ? `suit ${quoted}`
            : this.verb[a.event]
              ? `${this.verb[a.event]} ${quoted}`
              : `${quoted} (${a.event})`,
        type: t,
        at: a.at,
        does: a.link ? [] : [at],
      }),
    );
  }

  private showMethod({ t, single, m, within, direct, sink, id }: ShowMethodInput): void {
    const h = this.put({
      id: `h:${t.id}|${single}`,
      side: 'dedans',
      name: `${single}()`,
      note: 'méthode',
      code: m.fn.code ?? '',
      at: { file: m.file.path, line: m.fn.line },
      ...(within ? { within } : {}),
    });

    for (const l of direct) {
      sink.delete(edgeId(l));
      tie(sink, h, l.to, l.kind);
    }

    tie(sink, id, h, 'action');
    this.codes.get(id)?.forEach((c, k) => this.mark(h, k, c));
    this.codes.delete(id);

    for (const [, n] of m.fn.body.matchAll(SIGNAL_READ)) {
      const x = this.app.fieldOf(t, n);

      if (x && this.app.state.member(x.f).kind === 'état')
        this.member(t, n).nodes.forEach((s) => {
          if (!sink.has(edgeId({ from: h, to: s }))) tie(sink, s, h, 'donnée');
        });
    }
  }

  private isShown(a: Act, id: string, sink: Map<string, ScreenEdge>): boolean {
    return this.uses.some(
      (u) =>
        this.nodes.get(u.node)!.name === a.label &&
        u.edges
          .map((e) => e.replace(u.node, id))
          .sort()
          .join('|') === this.signature(sink),
    );
  }

  private shows(list: Show[], t: TypeDecl): void {
    const within = t.id === this.r.view.id ? undefined : t.name;

    const seen = new Map<
      string,
      { name: string; note: string; src: Source; details: Set<string>; at: Loc; of?: string }
    >();

    for (const s of list)
      for (const { root, path, call } of accesses(s.code)) {
        this.collectShown({ t, root, path, within, call, seen, s });
      }

    for (const { name, note, src, details, at, of } of seen.values()) {
      this.addShown({ within, note, name, details, at, of, src });
    }
  }

  private collectShown({ t, root, path, within, call, seen, s }: CollectShownInput): void {
    const x = this.app.fieldOf(t, root);
    const { kind, note } = x ? this.app.state.member(x.f) : { kind: 'méthode', note: 'méthode' };
    let name = root;
    let what = note;
    let src: Source;
    let rest = path;
    let of: string | undefined;

    if (kind === 'rien' || (kind === 'entrée' && within)) return;

    if (kind === 'service') {
      const g = this.app.typeOf(x!.f, x!.t);
      const read = path[0] ?? call;

      if (!g || !read) return;
      name = read;
      rest = path.slice(1);
      what = `de ${g.name}`;
      src = this.service(g, read);
    } else {
      src = this.member(t, root);

      if (kind === 'valeur' && ![...src.nodes].some((n) => !n.startsWith('c:'))) {
        if (!within) this.constants.add(root);

        return;
      }

      if (kind === 'méthode') {
        if (!this.app.methodOf(t, root)) return;
        name = `${root}()`;
      } else if (kind !== 'valeur') of = `m:${t.id}|${root}`;
    }

    if (
      !src.nodes.size ||
      (within && ![...src.nodes].some((n) => SHARED_NODE.test(n)) && !this.beyond(src.links))
    )
      return;
    remember({ what, name, seen, src, s, of, rest });
  }

  private addShown({ within, note, name, details, at, of, src }: AddShownInput): void {
    const id = this.unique(
      `v:${within ?? ''}|${note.startsWith('de ') ? `${note.slice(OF_PREFIX.length)}.` : ''}${name}`,
    );

    const all = [...details];
    // `titre.court` dit déjà `titre`.
    const parts = all.filter((d) => !all.some((o) => o !== d && o.startsWith(`${d}.`)));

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

    const m = new Map(src.links);

    src.nodes.forEach((n) => tie(m, n, id, 'donnée'));
    this.commit(id, m);
  }

  /** Le libellé du bouton d'un composant enfant qui émet cet événement. */
  private buttonOf(a: Act, depth = 0): string | undefined {
    const { from } = a;
    const event = a.emits ?? a.event;

    if (!from) return undefined;
    const re = new RegExp(`this\\.${event}\\.emit\\(`);

    const x = this.seenViews.get(from.id)?.acts.find((b) => {
      const m = THIS_CALL.exec(b.code)?.[1];

      return re.test(b.code) || (!!m && re.test(this.app.methodOf(from, m)?.fn.body ?? ''));
    });

    if (!x) return undefined;
    // Le texte du bouton est souvent donné par le parent, ou par la valeur de départ du composant.
    if (x.value)
      return (
        a.given?.[x.value] ?? FIRST_STRING.exec(this.app.fieldOf(from, x.value)?.f.init ?? '')?.[1] ?? x.label
      );

    return (depth < MAX_BUTTON_DEPTH ? this.buttonOf(x, depth + 1) : undefined) ?? x.label;
  }
}

interface RememberInput {
  what: string;
  name: string;
  seen: Map<string, { name: string; note: string; src: Source; details: Set<string>; at: Loc; of?: string }>;
  src: Source;
  s: Show;
  of: string | undefined;
  rest: string[];
}

function remember({ what, name, seen, src, s, of, rest }: RememberInput): void {
  const k = `${what}|${name}`;

  const old = seen.get(k) ?? seen.set(k, { name, note: what, src, details: new Set(), at: s.at, of }).get(k)!;

  const d = rest.filter((p) => p !== 'value').join('.');

  if (d) old.details.add(d);
}

/** Écran qui répond à une adresse, en suivant les redirections. Un segment écrit l'emporte sur un paramètre. */
function findRoute(routing: Routing, from: Route, path: string): Route | undefined {
  let p = path.startsWith('/') ? joined(path) : P.normalize(`${from.path}/${path}`);

  for (let i = 0; i < MAX_LABEL_TURNS; i++) {
    const m = routing.moves.get(`${from.app}|${p}`);

    if (m === undefined) break;
    p = joined(m);
  }

  const want = p.split('/').filter(Boolean);
  let best: { r: Route; score: number } | undefined;

  for (const r of routing.routes) {
    if (r.app !== from.app) continue;
    const have = r.path.split('/').filter(Boolean);

    if (have.length !== want.length) continue;
    let score = 0;

    const ok = have.every((h, i) => {
      const w = want[i];

      if (h === w) {
        score += NAMED_LABEL_SCORE;

        return true;
      }

      if (h[0] === ':') {
        score += w.includes(':x') ? 2 : 1;

        return true;
      }

      return false;
    });

    if (ok && (!best || score > best.score)) best = { r, score };
  }

  return best?.r;
}
