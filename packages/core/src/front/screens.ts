// Les écrans d'une application front : ce qu'on y fait, ce qu'on y voit, et tout ce à quoi c'est relié.
// Le déroulé est le même pour tous les frameworks ; ce qui les distingue est dans `ports.ts` et ses adaptateurs.
import { answers, outgoingCalls, sequencer, type Opening } from '../analysis/sequences.ts';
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
} from '../model.ts';
import * as P from '../posix.ts';
import type { SourceTree } from '../source/tree.ts';
import { angularRouter, joined, written } from './angular/router.ts';
import { angularState } from './angular/state.ts';
import { angularView, component } from './angular/view.ts';
import { address, reactRouter } from './react/router.ts';
import { reactState } from './react/state.ts';
import { reactView } from './react/view.ts';
import type { Act, Ctx, Route, Routing, Show, Stack } from './ports.ts';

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
      else if ('([{'.includes(c)) d++;
      else if (')]}'.includes(c)) {
        d--;
        if (!d) push(i);
      } else if (c === ',' && d === 1) {
        push(i);
        from = i + 1;
      }
    }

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
    else if ('([{'.includes(c)) d++;
    else if (')]}'.includes(c)) {
      if (!d) return i + 1;
      d--;
    }
  }

  return code.length;
}

function accesses(code: string): Access[] {
  return [...code.matchAll(THIS_MEMBERS)].map((m): Access => {
    let i = m.index + m[0].length;
    const path: string[] = [];
    let open = 0;
    let call: string | undefined;

    // Parenthèses de groupement juste avant : la lecture reprend après elles.
    for (let k = m.index - 1; k >= 0 && CALL_OR_BLANK.test(code[k]); k--)
      if (code[k] === '(') {
        if (EXPRESSION_END.test(code.slice(0, k).trimEnd().at(-1) ?? '')) break;
        open++;
      }

    for (;;) {
      const rest = code.slice(i);

      if (rest.startsWith('()')) {
        i += 2;
        continue;
      }

      if (rest[0] === '!' && NON_NULL_ACCESS.test(rest)) {
        i++;
        continue;
      }

      const id = MEMBER_ACCESS.exec(rest);

      if (id) {
        i += id[0].length;

        if (code[i] === '(' && code[i + 1] !== ')') {
          call = id[1];
          break;
        }

        path.push(id[1] === 'length' ? 'nombre' : id[1]);
        continue;
      }

      if (rest[0] === '[') {
        i = after(code, i + 1);
        continue;
      }

      if (open) {
        i = after(code, i);
        open--;
        continue;
      }

      break;
    }

    return { root: m[1], path, ...(call ? { call } : {}) };
  });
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

function trace(
  cx: Ctx,
  { router, view, state }: Stack,
  points: InterfacePoint[],
  sites: PointSite[],
): Screen[] {
  const { ix, rs } = cx;

  state.prepare?.(cx);
  const routing = router.find(cx);
  const { calls: outgoing } = outgoingCalls(points, sites);
  const who = answers(ix, points);
  let route!: Route;

  const titleOf = (r: Route) => {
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
  };

  const keyOf = (r: Route) => {
    const twins = routing.routes.filter((x) => slot(x) === slot(r));

    return twins.length > 1 ? `${slot(r)}|${r.view.name}` : slot(r);
  };

  /** Une adresse vide reste sur le même écran. */
  const goes = (paths: string[]): Opening[] =>
    paths
      .filter((p) => p && p !== '.' && p !== './')
      .map((p) => {
        const r = findRoute(routing, route, p);

        return r ? { name: titleOf(r), next: keyOf(r) } : { name: p };
      });

  const seq = sequencer(ix, rs, points, sites, (c, at) => {
    const p = router.opens(c, at, cx);

    return p?.length ? goes(p)[0] : undefined;
  });

  // ---- Ce qui est vrai quel que soit l'écran
  const lineage = (t: TypeDecl) => [t, ...ix.supers(t), ...ix.supers(t).flatMap((s) => ix.supers(s))];

  const fieldOf = (t: TypeDecl, name: string): { f: Field; t: TypeDecl } | undefined => {
    for (const x of lineage(t)) {
      const f = x.fields.find((y) => y.name === name);

      if (f) return { f, t: x };
    }

    return undefined;
  };

  const methodOf = (t: TypeDecl, name: string): Target | undefined => {
    for (const x of lineage(t)) {
      const m = x.methods.find((y) => y.name === name && y.kind === 'method');

      if (m) return { file: ix.homeOf(x, m), fn: m, owner: x, self: t };
    }

    return undefined;
  };

  const holds = (t: TypeDecl) =>
    lineage(t).some((x) => x.fields.some((f) => STATE_KIND.test(state.member(f).kind)));

  const typeOf = (f: Field, t: TypeDecl) => rs.type(f.type.replace(OPTIONAL_MARK, ''), t.file)?.t;

  /** Appels écrits dans la valeur d'un champ. */
  const initCalls = (f: Field, t: TypeDecl): Target | undefined => {
    const i = t.methods.find((m) => m.name === '<init>');
    const calls = i?.calls.filter((c) => c.line >= f.line && c.line <= (f.endLine ?? f.line));

    return i && calls?.length ? { file: fileOf(ix, t), fn: { ...i, calls }, owner: t, self: t } : undefined;
  };

  const reached = new Map<string, Set<InterfacePoint>>();

  /** Tous les appels sortants que déclenche une méthode, aussi loin qu'on la suive. */
  const fetches = (t: Target, path: Fn[] = []): Set<InterfacePoint> => {
    const key = `${t.file.path}|${t.owner?.id}|${t.self?.id}|${t.fn.name}|${t.fn.line}|${t.fn.calls.length}`;
    const old = reached.get(key);

    if (old) return old;
    const r = new Set<InterfacePoint>();

    if (path.length > 14 || path.includes(t.fn)) return r;

    for (const c of t.fn.calls) {
      const p = outgoing.get(c);

      if (p) {
        r.add(p);
        continue;
      }

      const n = rs.call(c, t);

      if (n) fetches(n, [...path, t.fn]).forEach((x) => r.add(x));
    }

    if (!path.length) reached.set(key, r);

    return r;
  };

  /** Se sert-elle d'une autre classe partagée qui compte ? Alors elle orchestre : ce n'est pas un simple passage vers le serveur. */
  const leads = (t: Target, own: TypeDecl, path: Fn[] = []): boolean =>
    path.length < 8 &&
    !path.includes(t.fn) &&
    t.fn.calls.some((c) => {
      if (outgoing.has(c)) return false;
      const n = rs.call(c, t);

      if (!n) return false;
      if (n.self && n.self.id !== own.id && state.shared(n.self) && holds(n.self)) return true;

      return leads(n, own, [...path, t.fn]);
    });

  const reads = (ps: Iterable<InterfacePoint>) =>
    [...ps].filter((p) => p.kind === 'http' && READ_METHOD.test(p.method!));

  const screens = routing.routes.map((r): Screen => {
    route = r;
    const nodes = new Map<string, ScreenNode>();
    const links = new Map<string, Link>();
    const uses: ScreenUse[] = [];
    const codes = new Map<string, Map<string, string>>();

    /** Retient une méthode ou une donnée dont se sert un bloc, pour dire plus tard ce qui y a changé. */
    const mark = (node: string, name: string, code = '') => {
      (codes.get(node) ?? codes.set(node, new Map()).get(node)!).set(name, code);
    };

    const called = (node: string, t: Target) => {
      if (t.fn.name !== '<init>' && t.fn.name !== '<module>')
        mark(
          node,
          `${t.self && !inside.has(t.self.id) && node !== `g:${t.self.id}` ? `${t.self.name}.` : ''}${t.fn.name}()`,
          t.fn.code ?? '',
        );
    };

    const put = (n: ScreenNode) => {
      if (!nodes.has(n.id)) nodes.set(n.id, n);

      return n.id;
    };

    const outside = (q: InterfacePoint) => {
      const w = who(q);

      return put({
        id: `x:${q.kind === 'message' ? q.channel : q.label}`,
        side: 'externe',
        name: q.kind === 'message' ? q.channel! : q.label,
        note: w.name,
        code: q.label,
        at: q.loc,
        next: w.next,
      });
    };

    const shared = (t: TypeDecl, note: string) =>
      put({
        id: `g:${t.id}`,
        side: 'global',
        name: t.name,
        note,
        code: '',
        at: { file: t.file, line: t.line },
        type: t.id,
      });

    const screen = (o: Opening) =>
      put({
        id: `s:${o.next ?? o.name}`,
        side: 'écran',
        name: o.name,
        note: o.next ? 'écran' : 'adresse',
        code: o.name,
        next: o.next,
      });

    const inside = new Set<string>([r.view.id]);
    const orchestrates = new Set<string>();

    // ---- D'où vient une valeur
    const known = new Map<string, Source>();

    const read = (text: string, t: TypeDecl): Source => {
      const s = none();

      for (const m of text.matchAll(THIS_READ)) pour(s, member(t, m[1], LAST_MEMBER.exec(m[2])?.[1]));
      const f = fileOf(ix, t);

      for (const [, name] of text.matchAll(isScreaming))
        if (
          f.top.locals[name] ||
          f.imports.some((i) => i.local === name && ix.resolveTsImport(i.source, f.path)?.file)
        )
          s.nodes.add(
            put({
              id: `c:${name}`,
              side: 'dedans',
              name,
              note: 'constante du code',
              code: f.top.locals[name]?.text ?? name,
            }),
          );

      return s;
    };

    const member = (t: TypeDecl, name: string, then?: string): Source => {
      const key = `${t.id}|${name}|${then ?? ''}`;
      const old = known.get(key);

      if (old) return old;
      const s = none();

      known.set(key, s);
      const x = fieldOf(t, name);

      if (!x) {
        const m = methodOf(t, name);

        if (m) pour(s, read(m.fn.body, t));

        return s;
      }

      const { kind, note } = state.member(x.f);
      const init = x.f.init ?? '';

      if (kind === 'rien') return s;

      if (kind === 'service') {
        const g = typeOf(x.f, x.t);

        if (g) pour(s, service(g, then));
        else if (ACTIVATED_ROUTE.test(x.f.type))
          s.nodes.add(
            put({ id: 'url', side: 'global', name: 'Adresse', note: 'paramètres de la route', code: '' }),
          );

        return s;
      }

      if (kind === 'valeur') {
        pour(s, read(init, t));
        const c = initCalls(x.f, x.t);

        if (c) for (const p of reads(fetches(c))) if (!s.nodes.size) s.nodes.add(outside(p));

        return s;
      }

      // L'entrée d'un composant enfant est déjà donnée par son parent.
      if (kind === 'entrée' && t.id !== r.view.id) return s;
      const feed = kind === 'entrée' ? r.feeds.find((f) => f.name === name) : undefined;

      const id = put({
        id: `m:${t.id}|${name}`,
        side: 'dedans',
        name,
        note: feed
          ? `${note}, donnée par la route`
          : kind === 'entrée' && r.path.split('/').includes(`:${name}`)
            ? 'paramètre de l’adresse'
            : note,
        code: `${init}${feed?.does.fn.body ?? ''}`,
        at: { file: x.t.file, line: x.f.line },
        ...(t.id === r.view.id ? {} : { within: t.name }),
      });

      s.nodes.add(id);
      const up = read(init, t);

      for (const c of initCalls(x.f, x.t)?.fn.calls ?? []) {
        const n = rs.call(c, {
          file: fileOf(ix, x.t),
          fn: x.t.methods.find((m) => m.name === '<init>')!,
          owner: x.t,
          self: x.t,
        });

        if (n && !(n.self && state.shared(n.self))) called(id, n);
      }

      const c = feed?.does ?? (kind === 'entrée' ? undefined : initCalls(x.f, x.t));

      if (c && (feed || kind === 'chargement' || !up.nodes.size))
        for (const p of reads(fetches(c))) up.nodes.add(outside(p));
      up.links.forEach((l, k) => s.links.set(k, l));
      up.nodes.forEach((n) => tie(s.links, n, id, 'donnée'));

      return s;
    };

    /** Ce que lit un écran dans une classe partagée : la classe, et ce qui la remplit. */
    const service = (t: TypeDecl, name?: string): Source => {
      const s = none();
      const note = state.shared(t);
      const from = { points: new Set<InterfacePoint>(), others: [] as [TypeDecl, string | undefined][] };

      const dig = (n: string | undefined, seen: Set<string>): void => {
        if (!n || seen.has(n)) return;
        seen.add(n);

        const again = (text: string) => {
          for (const m of text.matchAll(THIS_READ_WITH_MEMBER)) {
            const y = fieldOf(t, m[1]);

            if (y && state.member(y.f).kind === 'service') {
              const g = typeOf(y.f, y.t);

              if (g) from.others.push([g, m[2]]);
            } else dig(m[1], seen);
          }
        };

        const x = fieldOf(t, n);

        if (x) {
          const c = initCalls(x.f, x.t);

          if (c) reads(fetches(c)).forEach((p) => from.points.add(p));
          again(x.f.init ?? '');
          if (state.member(x.f).kind === 'état')
            for (const o of lineage(t))
              for (const m of o.methods)
                if (state.fills(m.body, n))
                  reads(fetches({ file: ix.homeOf(o, m), fn: m, owner: o, self: t })).forEach((p) =>
                    from.points.add(p),
                  );

          return;
        }

        const m = methodOf(t, n);

        if (m) {
          reads(fetches(m)).forEach((p) => from.points.add(p));
          again(m.fn.body);
        }
      };

      dig(name, new Set());
      const g = note && holds(t) ? shared(t, note) : undefined;

      if (g && name) {
        const x = fieldOf(t, name);
        const m = x ? undefined : methodOf(t, name);

        if (x) mark(g, name, x.f.init ?? '');
        else if (m) mark(g, `${name}()`, m.fn.code ?? '');
      }

      for (const p of from.points) {
        const x = outside(p);

        if (g) tie(s.links, x, g, 'donnée');
        else s.nodes.add(x);
      }

      for (const [o, n] of from.others) {
        if (o === t || !state.shared(o) || !holds(o)) continue;
        const up = known.get(`${o.id}||${n}`) ?? (known.set(`${o.id}||${n}`, none()), service(o, n));

        known.set(`${o.id}||${n}`, up);
        up.links.forEach((l, k) => s.links.set(k, l));
        up.nodes.forEach((x) => (g ? tie(s.links, x, g, 'donnée') : s.nodes.add(x)));
      }

      if (g) s.nodes.add(g);

      return s;
    };

    // ---- Ce que déclenche une action
    const run = (
      at: Target,
      node: string,
      sink: Map<string, Link>,
      seen: Set<string>,
      depth = 0,
      quiet = false,
    ): void => {
      if (depth > 16) return;

      const go = (t: Target) => {
        const own = t.self;
        const note = own && state.shared(own);
        let next = node;
        // Une classe sans mémoire qui ne fait que transmettre au serveur n'est qu'un passage.
        const far = !!own && fetches(t).size > 0;

        if (
          own &&
          !inside.has(own.id) &&
          note &&
          (holds(own) || !far || leads(t, own)) &&
          (far || !node.startsWith('g:') || orchestrates.has(node))
        ) {
          next = shared(own, note);
          tie(sink, node, next, 'action');
          if (far && !holds(own)) orchestrates.add(next);
        }

        // Ce qu'appelle la valeur d'un champ appartient à ce champ, pas à l'ouverture de l'écran.
        const still = next === node && (quiet || at.fn.name === '<init>');

        if (!still) called(next, t);
        const k = `${next}|${t.file.path}|${t.fn.line}|${t.fn.name}`;

        if (!seen.has(k)) {
          seen.add(k);
          run(t, next, sink, seen, depth + 1, still);
        }
      };

      for (const c of at.fn.calls) {
        const to = router.opens(c, at, cx);

        if (to) {
          for (const o of goes(to)) tie(sink, node, screen(o), 'action');
          continue;
        }

        const q = outgoing.get(c);

        if (q) {
          tie(sink, node, outside(q), 'action');
          continue;
        }

        const w = state.writes(c);
        const self = at.self;

        if (w && self) {
          const x = fieldOf(self, w);
          const kind = x && state.member(x.f).kind;

          if (kind && STATE_KIND.test(kind)) {
            if (inside.has(self.id)) {
              const m = member(self, w);

              m.nodes.forEach((n) => tie(sink, node, n, 'action'));
              if (kind === 'chargement') m.links.forEach((l, k) => sink.set(k, l));
            }

            continue;
          }
        }

        for (const a of c.args)
          if (THIS_PREFIX.test(a.text) && isRef(a.text)) {
            const t = rs.ref(a.text, at);

            if (t) go(t);
          }

        const t = rs.call(c, at);

        if (t) go(t);
      }
    };

    const signature = (m: Map<string, Link>) => [...m.keys()].sort().join('|');

    const beyond = (m: Map<string, Link>) =>
      [...m.values()].some((l) => OUTSIDE_NODE.test(l.to) || SHARED_NODE.test(l.from));

    const commit = (node: string, m: Map<string, Link>, sequence?: ScreenUse['sequence']) => {
      m.forEach((l, k) => {
        if (!links.has(k)) links.set(k, l);
      });

      uses.push({ node, edges: [...m.keys()], ...(sequence ? { sequence } : {}) });
    };

    const unique = (id: string) => {
      let k = id;

      for (let i = 2; nodes.has(k); i++) k = `${id}#${i}`;

      return k;
    };

    const verb: Record<string, string> = { click: 'touche', submit: 'valide', ngSubmit: 'valide' };

    const act = (a: Act, t: TypeDecl): void => {
      const sink = new Map<string, Link>();
      const within = t.id === r.view.id ? undefined : t.name;

      const at: Target = {
        file: fileOf(ix, t),
        fn: a.does ? { ...a.does, name: a.label, line: a.at.line } : handler(a.label, a.code, a.at),
        owner: t,
        self: t,
      };

      const paths = () =>
        (a.to ? address(a.to, at.file, cx) : written(a.link!, at)).filter((p) => p !== ':x');

      if (a.link && !a.label) {
        const o = goes(paths())[0];

        if (o) a = { ...a, label: `Vers ${o.name}` };
      }

      const id = unique(`a:${within ?? ''}|${a.label}|${a.event}`);

      if (a.link) for (const o of goes(paths())) tie(sink, id, screen(o), 'action');
      else run(at, id, sink, new Set());

      const emits =
        EMIT_CALL.test(a.code) ||
        at.fn.calls.some((c) => {
          const n = rs.call(c, at);

          return !!n && THIS_EMIT_CALL.test(n.fn.body);
        });

      // Un composant React réutilisable transmet souvent un geste sans rien en faire : c'est son parent qui agit.
      if (t.ui && !sink.size && (within || (a.link && !a.label))) return;
      if (within && !beyond(sink) && (emits || t.project !== r.view.project)) return;
      // Une méthode qui fait plusieurs choses se montre ; sinon l'action mène droit à ce qu'elle fait.
      const single = THIS_CALL_ONLY.exec(a.code.trim())?.[1];
      const m = single && methodOf(t, single);
      const direct = [...sink.values()].filter((l) => l.from === id);

      if (m && direct.length > 1) {
        const h = put({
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
        codes.get(id)?.forEach((c, k) => mark(h, k, c));
        codes.delete(id);

        for (const [, n] of m.fn.body.matchAll(SIGNAL_READ)) {
          const x = fieldOf(t, n);

          if (x && state.member(x.f).kind === 'état')
            member(t, n).nodes.forEach((s) => {
              if (!sink.has(edgeId({ from: h, to: s }))) tie(sink, s, h, 'donnée');
            });
        }
      }

      // Deux boutons identiques n'en font qu'un.
      if (
        uses.some(
          (u) =>
            nodes.get(u.node)!.name === a.label &&
            u.edges
              .map((e) => e.replace(u.node, id))
              .sort()
              .join('|') === signature(sink),
        )
      )
        return;

      put({
        id,
        side: 'agit',
        name: a.label,
        note: a.event,
        code: a.code || a.link || '',
        at: a.at,
        ...(within ? { within } : {}),
      });

      const quoted = `« ${a.label} »`;

      commit(
        id,
        sink,
        seq.entry({
          key: `${keyOf(r)}|${id}`,
          label: quoted,
          tech: router.tech,
          project: t.project,
          actor: 'Utilisateur',
          opens: a.link ? goes(paths()) : [],
          sets: [...sink.values()]
            .filter((l) => l.kind === 'action' && l.to.startsWith('m:'))
            .map((l) => nodes.get(l.to)!.name),
          text:
            a.event === 'lien'
              ? `suit ${quoted}`
              : verb[a.event]
                ? `${verb[a.event]} ${quoted}`
                : `${quoted} (${a.event})`,
          type: t,
          at: a.at,
          does: a.link ? [] : [at],
        }),
      );
    };

    /** Ce qu'on voit : une ligne par donnée lue dans le gabarit, avec ce qu'on en montre. */
    const constants = new Set<string>();

    const shows = (list: Show[], t: TypeDecl): void => {
      const within = t.id === r.view.id ? undefined : t.name;

      const seen = new Map<
        string,
        { name: string; note: string; src: Source; details: Set<string>; at: Loc; of?: string }
      >();

      for (const s of list)
        for (const { root, path, call } of accesses(s.code)) {
          const x = fieldOf(t, root);
          const { kind, note } = x ? state.member(x.f) : { kind: 'méthode', note: 'méthode' };
          let name = root;
          let what = note;
          let src: Source;
          let rest = path;
          let of: string | undefined;

          if (kind === 'rien' || (kind === 'entrée' && within)) continue;

          if (kind === 'service') {
            const g = typeOf(x!.f, x!.t);
            const read = path[0] ?? call;

            if (!g || !read) continue;
            name = read;
            rest = path.slice(1);
            what = `de ${g.name}`;
            src = service(g, read);
          } else {
            src = member(t, root);

            if (kind === 'valeur' && ![...src.nodes].some((n) => !n.startsWith('c:'))) {
              if (!within) constants.add(root);
              continue;
            }

            if (kind === 'méthode') {
              if (!methodOf(t, root)) continue;
              name = `${root}()`;
            } else if (kind !== 'valeur') of = `m:${t.id}|${root}`;
          }

          if (
            !src.nodes.size ||
            (within && ![...src.nodes].some((n) => SHARED_NODE.test(n)) && !beyond(src.links))
          )
            continue;
          const k = `${what}|${name}`;

          const old =
            seen.get(k) ?? seen.set(k, { name, note: what, src, details: new Set(), at: s.at, of }).get(k)!;

          const d = rest.filter((p) => p !== 'value').join('.');

          if (d) old.details.add(d);
        }

      for (const { name, note, src, details, at, of } of seen.values()) {
        const id = unique(`v:${within ?? ''}|${note.startsWith('de ') ? `${note.slice(3)}.` : ''}${name}`);
        const all = [...details];
        // `titre.court` dit déjà `titre`.
        const parts = all.filter((d) => !all.some((o) => o !== d && o.startsWith(`${d}.`)));

        put({
          id,
          side: 'voit',
          name,
          note,
          code: [...parts].sort().join(),
          at,
          ...(parts.length ? { shows: parts } : {}),
          ...(of && nodes.has(of) ? { of } : {}),
          ...(within ? { within } : {}),
        });

        const m = new Map(src.links);

        src.nodes.forEach((n) => tie(m, n, id, 'donnée'));
        commit(id, m);
      }
    };

    // ---- L'écran, puis les composants qu'il contient
    const order: TypeDecl[] = [r.view];
    const seenViews = new Map<string, ReturnType<typeof view.read>>();

    for (let i = 0; i < order.length && i < 200; i++) {
      const v = view.read(order[i], cx);

      seenViews.set(order[i].id, v);
      for (const c of v.children) if (!order.includes(c)) order.push(c);
    }

    order.length = Math.min(order.length, 200);
    order.forEach((t) => inside.add(t.id));

    const start = new Map<string, Link>();
    const open = 'a:|Ouvrir l’écran|ouverture';
    const does: Target[] = [...r.before, ...new Map(r.feeds.map((f) => [f.does.fn.line, f.does])).values()];

    for (const t of order) {
      const first = lineage(t).flatMap((x) =>
        x.methods
          .filter((m) => view.entering.test(m.kind === 'constructor' ? 'constructor' : m.name))
          .map((fn): Target => ({ file: ix.homeOf(x, fn), fn, owner: x, self: t })),
      );

      for (const e of [...(t === r.view ? does : []), ...first]) {
        const m = new Map<string, Link>();

        run(e, open, m, new Set());
        if (t === r.view || beyond(m)) m.forEach((l, k) => start.set(k, l));
      }

      if (t === r.view) does.push(...first);

      for (const f of lineage(t).flatMap((x) => x.fields.map((y) => ({ f: y, x })))) {
        const { kind } = state.member(f.f);

        if (kind === 'chargement') {
          const s = member(t, f.f.name);

          s.links.forEach((l, k) => start.set(k, l));
          s.nodes.forEach((n) => tie(start, open, n, 'action'));
        }

        const g = kind === 'service' ? typeOf(f.f, f.x) : undefined;
        const note = g && state.shared(g);

        if (g && note && holds(g))
          for (const o of lineage(g))
            for (const m of o.methods)
              if (state.wakes.test(m.kind === 'constructor' ? 'constructor' : m.name))
                for (const p of reads(fetches({ file: ix.homeOf(o, m), fn: m, owner: o, self: g }))) {
                  const n = shared(g, note);

                  tie(start, open, n, 'action');
                  tie(start, outside(p), n, 'donnée');
                }
      }

      if (t === r.view)
        for (const f of r.feeds)
          if (fieldOf(t, f.name)) {
            const s = member(t, f.name);

            s.links.forEach((l, k) => start.set(k, l));
            s.nodes.forEach((n) => tie(start, open, n, 'action'));
          }
    }

    if (start.size) {
      const at = { file: r.view.file, line: r.view.line };

      put({
        id: open,
        side: 'agit',
        name: 'Ouvrir l’écran',
        note: 'ouverture',
        code: does.map((d) => d.fn.code ?? '').join(),
        at,
      });

      commit(
        open,
        start,
        seq.entry({
          key: `${keyOf(r)}|${open}`,
          label: 'Ouvrir l’écran',
          tech: router.tech,
          project: r.view.project,
          actor: 'Utilisateur',
          text: 'ouvre l’écran',
          type: r.view,
          at,
          does,
        }),
      );
    }

    /** Le libellé du bouton d'un composant enfant qui émet cet événement. */
    const buttonOf = (a: Act, depth = 0): string | undefined => {
      const { from } = a;
      const event = a.emits ?? a.event;

      if (!from) return undefined;
      const re = new RegExp(`this\\.${event}\\.emit\\(`);

      const x = seenViews.get(from.id)?.acts.find((b) => {
        const m = THIS_CALL.exec(b.code)?.[1];

        return re.test(b.code) || (!!m && re.test(methodOf(from, m)?.fn.body ?? ''));
      });

      if (!x) return undefined;
      // Le texte du bouton est souvent donné par le parent, ou par la valeur de départ du composant.
      if (x.value)
        return a.given?.[x.value] ?? FIRST_STRING.exec(fieldOf(from, x.value)?.f.init ?? '')?.[1] ?? x.label;

      return (depth < 4 ? buttonOf(x, depth + 1) : undefined) ?? x.label;
    };

    for (const t of order) {
      const v = seenViews.get(t.id)!;

      v.acts.forEach((a) => act({ ...a, label: buttonOf(a) ?? a.label }, t));
    }

    for (const t of order) shows(seenViews.get(t.id)!.shows, t);

    if (constants.size) {
      const xs = [...constants].sort();

      const id = put({
        id: 'v:constantes',
        side: 'voit',
        name: xs.length > 1 ? `${xs.length} constantes` : xs[0],
        note: xs.length > 1 ? 'écrites dans le code' : 'constante du code',
        code: xs.join(),
        shows: xs,
        at: { file: r.view.file, line: r.view.line },
      });

      commit(id, new Map());
    }

    for (const [id, c] of codes) {
      const n = nodes.get(id);

      if (n) {
        n.parts = Object.fromEntries(c);
        if (n.side === 'global')
          n.code = [...c]
            .map(([k, v]) => k + v)
            .sort()
            .join();
      }
    }

    const kept = new Set([...uses.map((u) => u.node), ...[...links.values()].flatMap((l) => [l.from, l.to])]);
    const list = [...nodes.values()].filter((n) => kept.has(n.id));

    return {
      key: keyOf(r),
      app: r.app,
      path: r.path,
      title: titleOf(r),
      tech: router.tech,
      project: r.view.project,
      type: r.view.id,
      at: r.at,
      nodes: list,
      edges: [...links.values()],
      uses,
      opens: [...new Set(list.filter((n) => n.side === 'écran' && n.next).map((n) => n.next!))],
    };
  });

  return screens;
}

/** Écran qui répond à une adresse, en suivant les redirections. Un segment écrit l'emporte sur un paramètre. */
function findRoute(routing: Routing, from: Route, path: string): Route | undefined {
  let p = path.startsWith('/') ? joined(path) : P.normalize(`${from.path}/${path}`);

  for (let i = 0; i < 5; i++) {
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
        score += 3;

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
