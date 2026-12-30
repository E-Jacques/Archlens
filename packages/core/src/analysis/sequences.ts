import type {
  Arg,
  Call,
  FileFacts,
  Flow,
  Fn,
  InterfacePoint,
  Lane,
  SeqCall,
  SeqNode,
  Sequence,
  TypeDecl,
} from '../model.ts';
import type { Index } from './index.ts';
import type { Command } from './commands.ts';
import { matchHttp, type PointSite } from './interfaces.ts';
import { isLambda, isRef, Resolver, type Target } from './resolver.ts';

const MAX_WRAPPERS = 4;
const MAX_PARAMS_TEXT = 44;

const BLANKS = /\s+/g;
const CONSTRUCTOR_NAME = /^(new|default)$/;
const OUTER_BRACES = /^\{\s*|\s*\}$/g;
const FIELD_READ = /^(?:return )?&?(?:mut )?((?:this|self)\.)?#?(\w+);?$/;
const FIELD_WRITE = /^(this\.|self\.)\w+ = \w+;?( return (this|self);)?$/;
const RUST_FUTURE = /^impl\s+Future<Output\s*=\s*([\s\S]*)>$/;
const EMPTY_RETURN = /^(void|Void|undefined|never|\(\)|Promise|Observable)$/;
const RETURNS_VALUE = /\breturn\s+(?!;|undefined\b|this;)\S/;
const LOCAL_HOST = /^(localhost|\d|\{)/;
const OWNER_AND_MEMBER = /^(.*)(?:\.|::)([#\w$]+)$/;
const RECEIVER_AND_MEMBER = /^(.*)\.([#\w$]+)$/;
const EXTRACTOR_PATTERN = /^\w+\((?:mut )?(\w+)\)$/;

/** Ceux dont un argument peut être une fonction donnée par son nom : `orders.map(toDto)`. */
const TAKES_FN =
  /^(then|catch|finally|map|forEach|for_each|flatMap|flat_map|filter|reduce|some|every|find|and_then|tap|pipe)$/;

/** Ne servent qu'à habiller une erreur. */
const WRAPS_ERROR = /^(map_err|ok_or_else|orElseThrow|unwrap_or_else)$/;
const MAX_STEPS = 220;
const MAX_DEPTH = 24;
const bare = (s: string) => s.replace(BLANKS, ' ').trim();
const cutAt = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Rend un champ tel quel, le range, ou construit l'objet : rien à raconter. */
function trivial({ callable: fn, owner, file }: Target): boolean {
  if (file.lang === 'rust' && owner && fn.isStatic && CONSTRUCTOR_NAME.test(fn.name)) return true;
  if (fn.calls.length || !fn.body || !owner) return false;

  const b = bare(fn.body).replace(OUTER_BRACES, '').trim();

  const read = FIELD_READ.exec(b);

  return (!!read && (!!read[1] || owner.fields.some((f) => f.name === read[2]))) || FIELD_WRITE.test(b);
}

type Item = { start: number; end: number; call?: Call; flows?: Flow[]; children: Item[] };

/** Range appels et branches les uns dans les autres, d'après leur place dans le texte. */
function nest(calls: Call[], flows: Flow[], lo: number, hi: number): Item[] {
  const items: Item[] = calls
    .filter((c) => c.start >= lo && c.end <= hi)
    .map((call) => ({ start: call.start, end: call.end, call, children: [] }));

  const groups = new Map<string, Flow[]>();

  for (const f of flows)
    if (f.start >= lo && f.end <= hi && !(f.start === lo && f.end === hi)) {
      const k = `${f.kind}${f.group}`;

      (groups.get(k) ?? groups.set(k, []).get(k)!).push(f);
    }

  for (const g of groups.values())
    items.push({ start: g[0].start, end: Math.max(...g.map((f) => f.end)), flows: g, children: [] });
  items.sort((a, b) => a.start - b.start || b.end - a.end || (a.flows ? -1 : 0) - (b.flows ? -1 : 0));
  const root: Item[] = [];
  const stack: Item[] = [];

  for (const x of items) {
    while (stack.length && (stack.at(-1)!.end < x.end || stack.at(-1)!.end <= x.start)) stack.pop();
    (stack.at(-1)?.children ?? root).push(x);
    stack.push(x);
  }

  return root;
}

const signature = (f: Fn) =>
  `${f.name}(${f.parameters.map((p) => (p.type ? `${p.name}: ${p.type}` : p.name)).join(', ')})${f.returnType ? `: ${f.returnType}` : ''}`;

const LATER =
  /^(?:Promise|PromiseLike|Observable|Mono|Uni|CompletableFuture|CompletionStage|Future|Single|Maybe)<([\s\S]*)>$/;

const MANY = /^(?:Flux|Multi|Flowable)<([\s\S]*)>$/;

/** Ce qu'une méthode rend, sans l'enveloppe qui dit seulement « plus tard ». */
function given(f: Fn): { ret?: string; async?: boolean } {
  let r = f.returnType?.trim() ?? '';
  let later = !!f.isAsync;
  const rust = RUST_FUTURE.exec(r);

  if (rust) {
    r = rust[1];
    later = true;
  }

  for (let i = 0; i < MAX_WRAPPERS; i++) {
    const m = LATER.exec(r);
    const q = MANY.exec(r);

    if (!m && !q) break;
    r = m ? m[1].trim() : `${q![1].trim()}[]`;
    later = true;
  }

  if (EMPTY_RETURN.test(r) || f.kind === 'constructor') r = '';
  else if (!r && RETURNS_VALUE.test(f.body)) r = 'résultat';

  return { ...(r ? { ret: r } : {}), ...(later ? { async: true } : {}) };
}

const nameOfFile = (p: string) => p.split('/').pop()!;

/** Un point d'entrée qui n'est ni une route ni un message : une action de l'utilisateur. */
export interface Entry {
  key: string;
  label: string;
  tech: string;
  project: string;
  actor: string;
  text: string;
  type: TypeDecl;
  at: SeqCall['at'];
  does: Target[];
  /** Écrans ouverts par un lien, et état de l'écran modifié : à montrer si rien d'autre n'est appelé. */ opens?: Opening[];
  sets?: string[];
}
/** Une navigation reconnue : ce qu'on lit, et l'écran ouvert. */
export interface Opening {
  name: string;
  next?: string;
}

/** Appels sortants, par endroit du code et par méthode déclarative. */
export function outgoingCalls(
  points: InterfacePoint[],
  sites: PointSite[],
): { calls: Map<Call, InterfacePoint>; declared: Map<Fn, InterfacePoint> } {
  const byKey = new Map(points.map((p) => [p.key, p]));
  const calls = new Map<Call, InterfacePoint>();
  const declared = new Map<Fn, InterfacePoint>();

  for (const s of sites) {
    const p = byKey.get(s.key);

    if (!p || p.kind === 'grpc' || (p.role !== 'client' && p.role !== 'publish')) continue;
    if (s.call) calls.set(s.call, p);
    else if (s.callable.isAbstract) declared.set(s.callable, p);
  }

  return { calls, declared };
}

/** Nom de celui qui répond à un appel sortant, et la route qu'il atteint quand elle est dans le dépôt. */
export function answers(
  ix: Index,
  points: InterfacePoint[],
): (q: InterfacePoint) => { name: string; next?: string } {
  const names = new Map(ix.projects.map((p) => [p.id, p.name]));
  const memo = new Map<InterfacePoint, { name: string; next?: string }>();

  return (q) => {
    let r = memo.get(q);

    if (!r) {
      if (q.kind === 'message') r = { name: q.tech[0].toUpperCase() + q.tech.slice(1) };
      else {
        const hit = matchHttp(points, ix.projects, q);
        const known = [...new Set(hit.map((m) => names.get(m.server.project)!))];

        r = {
          name: known.length === 1 ? known[0] : q.host && !LOCAL_HOST.test(q.host) ? q.host : 'API externe',
          next: hit.length === 1 ? hit[0].server.key : undefined,
        };
      }

      memo.set(q, r);
    }

    return r;
  };
}

/** Une séquence par route exposée et par message écouté. `entry` en trace une autre, à la demande. */
export function sequencer(
  ix: Index,
  rs: Resolver,
  points: InterfacePoint[],
  sites: PointSite[],
  opening: (c: Call, at: Target) => Opening | undefined = () => undefined,
) {
  return new Sequencer(ix, rs, points, sites, opening).run();
}

type Site = SeqCall['at'];

class Sequencer {
  readonly resolver: Resolver;
  readonly opening: (c: Call, at: Target) => Opening | undefined;
  private readonly sites: PointSite[];
  private readonly points: InterfacePoint[];
  private readonly byKey: Map<string, InterfacePoint>;
  outgoing!: Map<Call, InterfacePoint>;
  declared!: Map<Fn, InterfacePoint>;
  readonly who: (q: InterfacePoint) => { name: string; next?: string };

  constructor(
    ix: Index,
    rs: Resolver,
    points: InterfacePoint[],
    sites: PointSite[],
    opening: (c: Call, at: Target) => Opening | undefined = () => undefined,
  ) {
    this.resolver = rs;
    this.opening = opening;
    this.sites = sites;
    this.points = points;
    this.byKey = new Map(this.points.map((p) => [p.key, p]));
    this.who = answers(ix, this.points);
  }

  run() {
    ({ calls: this.outgoing, declared: this.declared } = outgoingCalls(this.points, this.sites));

    return { all: this.all, entry: this.entry };
  }

  private readonly all = (commands: Command[] = []): Sequence[] => {
    const out: Sequence[] = commands.map(this.command);
    const done = new Set<string>();

    for (const s of this.sites) {
      const p = this.byKey.get(s.key);

      if (!p || p.kind === 'grpc' || (p.role !== 'server' && p.role !== 'subscribe') || done.has(p.key))
        continue;
      done.add(p.key);
      const q = this.build(p, s);

      if (q) out.push(q);
    }

    return out.sort((a, b) => a.key.localeCompare(b.key));
  };

  private readonly command = (c: Command): Sequence => {
    const { lane, classLane, fileLane, walk, shown, lanes, isCut } = traceOf(this);
    const from = lane({ id: 'a', name: c.actor, kind: 'acteur' });
    const scope: Target = { file: c.file, callable: c.callable, owner: c.type, self: c.type };
    const named = c.handler && this.resolver.reference(c.handler, scope);

    const call = named
      ? { ...shown(named, { file: c.file.path, line: c.line }), text: c.label }
      : this.part(c, c.range, c.label, classLane, fileLane, walk, c.line);

    return {
      key: c.key,
      label: c.label,
      kind: 'commande',
      tech: c.tech,
      project: c.file.project,
      lanes: [...lanes.values()],
      from,
      call,
      ...(isCut() ? { cut: true } : {}),
    };
  };

  /** Ce que déclenche une action. Quand rien ne sort de l'écran, on montre ce qui y change. */
  private readonly entry = (e: Entry): Sequence => {
    const { lane, classLane, walk, opens, lanes, isCut } = traceOf(this);
    const from = lane({ id: 'a', name: e.actor, kind: 'acteur' });
    const to = classLane(e.type);
    const codes: string[] = [];

    const body = e.does.flatMap((t) => {
      codes.push(t.callable.code ?? t.callable.body);

      return walk(t, to, codes, -1, Infinity, t.callable.kind === 'module');
    });

    if (!body.length) {
      for (const o of e.opens ?? []) body.push(opens(o, e.at));
      for (const s of e.sets ?? [])
        body.push({
          to: lane({ id: 'x:état', name: 'État de l’écran', kind: 'dehors' }),
          name: s,
          text: `modifie ${s}`,
          sig: `modifie ${s}`,
          code: '',
          at: e.at,
          body: [],
        });
    }

    return {
      key: e.key,
      label: e.label,
      kind: 'action',
      tech: e.tech,
      project: e.project,
      lanes: [...lanes.values()],
      from,
      call: { to, name: e.text, text: e.text, sig: e.text, code: codes.join(), at: e.at, def: e.at, body },
      ...(isCut() ? { cut: true } : {}),
    };
  };

  /** Une branche d'une fonction, comme si c'était une fonction à part. */
  private part(
    s: Omit<PointSite, 'key'>,
    [lo, hi]: [number, number],
    label: string,
    classLane: Tracer['classLane'],
    fileLane: Tracer['fileLane'],
    walk: Tracer['walk'],
    line = s.callable.flows.find((f) => f.start === lo)?.line ?? s.callable.line,
  ): SeqCall {
    const to = s.type ? classLane(s.type) : fileLane(s.file);
    const at = { file: s.file.path, line };
    const codes: string[] = [];
    const body = walk({ file: s.file, callable: s.callable, owner: s.type, self: s.type }, to, codes, lo, hi);

    return { to, name: label, text: label, sig: label, code: codes.join(), at, def: at, body };
  }

  /** Le premier appel : le traitement que déclenche la route ou le message. */
  private entryCall(p: InterfacePoint, s: PointSite, label: string, site: Site, tracer: Tracer): SeqCall {
    const { classLane, fileLane, walk, shown } = tracer;
    const scope: Target = { file: s.file, callable: s.callable, owner: s.type, self: s.type };
    const enter = (t: Target): SeqCall => ({ ...shown(t, site), text: label });

    if (s.target) return enter(s.target);
    if (s.range) return this.part(s, s.range, label, classLane, fileLane, walk);
    if (!s.call)
      return enter(
        (s.type?.isAbstract && this.resolver.method(s.type, s.callable.name, s.callable.parameters.length)) ||
          scope,
      );

    const args = s.call.argumentList.flatMap((a) =>
      a.properties?.handler ? [a.properties.handler] : a.string && 'literal' in a.string[0] ? [] : [a],
    );

    const handler = p.kind === 'http' ? this.namedHandler(args, scope) : undefined;

    if (handler) return enter(handler);
    const to = s.type ? classLane(s.type) : fileLane(s.file);

    const codes =
      p.kind === 'http'
        ? args.map((a) => a.code ?? a.text)
        : [s.callable.name === '<module>' ? (s.file.code ?? '') : (s.callable.code ?? '')];

    // Un abonnement : le traitement suit, dans la même fonction (`consumer.run({ eachMessage })`).
    const body = walk(scope, to, codes, s.call.start, p.kind === 'http' ? s.call.end : Infinity, true);

    return {
      to,
      name: s.callable.name === '<module>' ? '' : s.callable.name,
      text: label,
      sig: label,
      code: codes.join(),
      at: site,
      def: site,
      body,
    };
  }

  /** Un gestionnaire donné par son nom, seul ou enveloppé (`asyncHandler(controller.create)`), est le vrai point d'entrée. */
  private namedHandler(args: Arg[], scope: Target): Target | undefined {
    const flat = (a: Arg): string[] => [
      a.text,
      ...scope.callable.calls
        .filter((c) => c.start >= a.start && c.end <= a.end && !isLambda(a.text))
        .flatMap((c) => [
          ...c.argumentList.map((x) => x.text),
          ...(c.name === 'bind' && c.receiver ? [c.receiver] : []),
        ]),
    ];

    const named = args.map((a) =>
      flat(a)
        .map((x) => this.resolver.reference(x, scope))
        .find((x) => x),
    );

    return named.filter(Boolean).length === 1 ? named.at(-1) : undefined;
  }

  private build(p: InterfacePoint, s: PointSite): Sequence | undefined {
    const tracer = traceOf(this);
    const { lane, lanes, isCut } = tracer;

    const from = lane({
      id: 'a',
      name: p.kind === 'http' ? 'Appelant' : p.tech[0].toUpperCase() + p.tech.slice(1),
      kind: 'acteur',
    });

    const label = p.kind === 'http' ? p.label : p.channel!;
    const site = { file: s.file.path, line: s.call?.line ?? s.callable.line };
    const call = this.entryCall(p, s, label, site, tracer);

    return {
      key: p.key,
      label,
      kind: p.kind as 'http' | 'message',
      tech: p.tech,
      project: p.project,
      lanes: [...lanes.values()],
      from,
      call,
      ...(isCut() ? { cut: true } : {}),
    };
  }
}

function traceOf(app: Sequencer) {
  return new SequenceTracer(app).run();
}

/** Le morceau de code en cours de lecture. */
interface Walk {
  at: Target;
  here: string;
  codes: string[];
  lowest: number;
  open: boolean;
}

class SequenceTracer {
  private readonly sequencer: Sequencer;
  private readonly lanes = new Map<string, Lane>();
  private steps = 0;
  private cut = false;
  private readonly path: Fn[] = [];
  private readonly inside = new Set<unknown>();

  constructor(app: Sequencer) {
    this.sequencer = app;
  }

  run() {
    return {
      lane: this.lane,
      classLane: this.classLane,
      fileLane: this.fileLane,
      walk: this.walk,
      shown: this.shown,
      opens: this.opens,
      lanes: this.lanes,
      isCut: () => this.cut,
    };
  }

  private readonly shown = (t: Target, at: SeqCall['at']): SeqCall => {
    this.steps++;
    const to = t.self ? this.classLane(t.self, t.via, t.callable.isAbstract) : this.fileLane(t.file);
    const codes = [t.callable.code ?? ''];

    const call: SeqCall = {
      to,
      name: t.callable.name,
      text: `${t.callable.name}(${cutAt(t.callable.parameters.map((q) => EXTRACTOR_PATTERN.exec(q.name)?.[1] ?? (q.name[0] === '{' ? '{…}' : q.name)).join(', '), MAX_PARAMS_TEXT)})`,
      sig: signature(t.callable),
      ...given(t.callable),
      code: '',
      own: t.callable.code,
      decl: t.owner?.id ?? t.file.path,
      at,
      def: { file: t.file.path, line: t.callable.line },
      body: [],
    };

    if (!this.path.includes(t.callable)) {
      this.path.push(t.callable);
      call.body = this.walk(t, to, codes);
      this.path.pop();
      const q = this.sequencer.declared.get(t.callable);

      if (q) call.body.push(this.outside(q, call.def!));
    }

    call.code = codes.join();

    return call;
  };

  /** Ce que fait un morceau de code. `codes` reçoit l'empreinte du code interne traversé. `open` : les fonctions données par leur nom comptent. */
  private readonly walk = (
    at: Target,
    here: string,
    codes: string[],
    first = -1,
    hi = Infinity,
    open = false,
  ): SeqNode[] => {
    if (this.path.length > MAX_DEPTH) {
      this.cut = true;

      return [];
    }

    const input = { at, here, codes, lowest: first, open };
    const refs = this.namedRefs(at, first, hi, open);

    const emit = (items: Item[]): SeqNode[] =>
      items.flatMap((x): SeqNode[] => {
        if (x.flows) return frameOf(x, x.flows, emit);

        const c = x.call!;

        // Les arguments sont calculés avant l'appel ; un lambda s'exécute pendant.
        const late = (k: Item) =>
          c.argumentList.some((a) => isLambda(a.text) && k.start >= a.start && k.end <= a.end);

        return [
          ...emit(x.children.filter((k) => !late(k))),
          ...this.callNodes(c, input),
          ...(WRAPS_ERROR.test(c.name) ? [] : emit(x.children.filter(late))),
        ];
      });

    return emit(nest([...at.callable.calls, ...refs], at.callable.flows, first, hi));
  };

  /** Ce que montre un appel : une interface, un écran, ou ce que fait la méthode appelée. */
  private callNodes(c: Call, { at, here, codes, lowest: lo, open }: Walk): SeqNode[] {
    const loc = { file: at.file.path, line: c.line };
    const q = this.sequencer.outgoing.get(c);

    if (q) return [this.outside(q, loc)];
    const o = this.sequencer.opening(c, at);

    if (o) return [this.opens(o, loc)];

    // Dans une seule branche d'une grande fonction, une fonction locale se lit là où elle est appelée.
    const w =
      lo >= 0 && !open ? at.callable.closures?.[c.receiver ? `${c.receiver}.${c.name}` : c.name] : undefined;

    if (w && (this.inside.has(w) || (c.start >= w.start && c.end <= w.end))) return [];

    if (!w) {
      const t = this.sequencer.resolver.call(c, at);

      return t ? this.visit(t, here, codes, loc) : [];
    }

    this.inside.add(w);
    const body = this.walk(at, here, codes, w.start, w.end);

    this.inside.delete(w);

    return body;
  }

  private namedRefs(at: Target, lo: number, hi: number, open: boolean): Call[] {
    const refs: Call[] = [];

    for (const c of at.callable.calls) {
      if (c.start < lo || c.end > hi) continue;

      const args = open
        ? c.argumentList.flatMap((a) => [a, ...Object.values(a.properties ?? {})])
        : TAKES_FN.test(c.name)
          ? c.argumentList
          : [];

      for (const a of args)
        if (isRef(a.text) && this.sequencer.resolver.reference(a.text, at)) {
          const m = OWNER_AND_MEMBER.exec(a.text);

          refs.push({
            name: m ? m[2] : a.text,
            receiver: m?.[1],
            argumentList: [],
            line: c.line,
            start: a.start,
            end: a.end,
          });
        }

      if (c.name === 'bind' && c.receiver && this.sequencer.resolver.reference(c.receiver, at)) {
        const m = RECEIVER_AND_MEMBER.exec(c.receiver);

        refs.push({
          name: m ? m[2] : c.receiver,
          receiver: m?.[1],
          argumentList: [],
          line: c.line,
          start: c.start,
          end: c.end - 1,
        });
      }
    }

    return refs;
  }

  private readonly opens = (o: Opening, at: SeqCall['at']): SeqCall => ({
    to: this.lane({ id: 'x:écran', name: 'Navigation', kind: 'dehors' }),
    name: o.name,
    text: `ouvre ${o.name}`,
    sig: `ouvre ${o.name}`,
    code: '',
    at,
    body: [],
    ...(o.next ? { next: o.next } : {}),
  });

  private readonly fileLane = (f: FileFacts): string =>
    this.lane({
      id: `f:${f.path}`,
      name: nameOfFile(f.path),
      kind: 'fichier',
      project: f.project,
      file: f.path,
    });

  private readonly classLane = (t: TypeDecl, via?: TypeDecl, open?: boolean): string =>
    this.lane({
      id: `t:${t.id}`,
      name: t.name,
      kind: 'classe',
      project: t.project,
      type: t.id,
      file: t.file,
      ...(via ? { via: via.name } : {}),
      ...(open ? { open } : {}),
    });

  private readonly lane = (l: Lane): string => {
    const old = this.lanes.get(l.id);

    if (old) {
      old.via ??= l.via;

      return l.id;
    }

    this.lanes.set(l.id, l);

    return l.id;
  };

  private outside(q: InterfacePoint, at: SeqCall['at']): SeqCall {
    const { name, next } = this.sequencer.who(q);
    const text = q.kind === 'message' ? `émet ${q.channel}` : q.label;

    return {
      to: this.lane({ id: `x:${q.kind}:${name}`, name, kind: 'dehors' }),
      name: q.label,
      text,
      sig: q.label,
      code: '',
      ...(q.kind === 'http'
        ? {
            ret:
              q.response && q.response !== 'void'
                ? (given({ returnType: q.response, body: '' } as Fn).ret ?? 'réponse')
                : 'réponse',
            async: true,
          }
        : {}),
      at,
      body: [],
      ...(next ? { next } : {}),
    };
  }

  /** Un appel vers une autre classe se montre. Le reste est un détail interne : on n'en garde que ce qu'il appelle. */
  private visit(t: Target, here: string, codes: string[], at: SeqCall['at']): SeqNode[] {
    const id = t.self ? `t:${t.self.id}` : `f:${t.file.path}`;
    const from = this.lanes.get(here);

    const hidden = t.self
      ? !t.self.isExported && t.self.lang === 'typescript' && t.file.path === from?.file
      : t.callable.visibility === 'private' || (from?.kind === 'fichier' && from.file === t.file.path);

    if (id === here || hidden) {
      if (this.path.includes(t.callable)) return [];
      codes.push(t.callable.code ?? '');
      this.path.push(t.callable);
      const body = this.walk(t, here, codes);

      this.path.pop();

      return body;
    }

    if (trivial(t)) return [];

    if (this.steps >= MAX_STEPS) {
      this.cut = true;

      return [];
    }

    return [this.shown(t, at)];
  }
}

function frameOf(x: Item, flows: Flow[], emit: (items: Item[]) => SeqNode[]): SeqNode[] {
  const inside = (k: Item) => flows.findIndex((f) => k.start >= f.start && k.end <= f.end);
  const first = flows.find((f) => f.label);

  const parts = flows.map((f, i) => ({
    label: f.label || (f.kind === 'si' ? 'sinon' : f.kind),
    body: emit(x.children.filter((k) => inside(k) === i)),
  }));

  const shown = parts.filter((q) => q.body.length);

  // Un « sinon » montré seul doit dire de quoi il est le contraire.
  if (shown.length && shown[0] !== parts[0] && shown[0].label === 'sinon' && first)
    shown[0] = { ...shown[0], label: `sinon de : ${first.label}` };

  return [
    ...emit(x.children.filter((k) => inside(k) < 0)),
    ...(shown.length ? [{ frame: flows[0].kind, parts: shown }] : []),
  ];
}

type Tracer = ReturnType<SequenceTracer['run']>;
