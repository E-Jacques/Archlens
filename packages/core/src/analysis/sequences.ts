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
function trivial({ fn, owner, file }: Target): boolean {
  if (file.lang === 'rust' && owner && fn.isStatic && CONSTRUCTOR_NAME.test(fn.name)) return true;
  if (fn.calls.length || !fn.body || !owner) return false;

  const b = bare(fn.body).replace(OUTER_BRACES, '').trim();

  const read = FIELD_READ.exec(b);

  return (!!read && (!!read[1] || owner.fields.some((f) => f.name === read[2]))) || FIELD_WRITE.test(b);
}

type Item = { start: number; end: number; call?: Call; flows?: Flow[]; kids: Item[] };

/** Range appels et branches les uns dans les autres, d'après leur place dans le texte. */
function nest(calls: Call[], flows: Flow[], lo: number, hi: number): Item[] {
  const items: Item[] = calls
    .filter((c) => c.start >= lo && c.end <= hi)
    .map((call) => ({ start: call.start, end: call.end, call, kids: [] }));

  const groups = new Map<string, Flow[]>();

  for (const f of flows)
    if (f.start >= lo && f.end <= hi && !(f.start === lo && f.end === hi)) {
      const k = `${f.kind}${f.group}`;

      (groups.get(k) ?? groups.set(k, []).get(k)!).push(f);
    }

  for (const g of groups.values())
    items.push({ start: g[0].start, end: Math.max(...g.map((f) => f.end)), flows: g, kids: [] });
  items.sort((a, b) => a.start - b.start || b.end - a.end || (a.flows ? -1 : 0) - (b.flows ? -1 : 0));
  const root: Item[] = [];
  const stack: Item[] = [];

  for (const x of items) {
    while (stack.length && (stack.at(-1)!.end < x.end || stack.at(-1)!.end <= x.start)) stack.pop();
    (stack.at(-1)?.kids ?? root).push(x);
    stack.push(x);
  }

  return root;
}

const signature = (f: Fn) =>
  `${f.name}(${f.params.map((p) => (p.type ? `${p.name}: ${p.type}` : p.name)).join(', ')})${f.ret ? `: ${f.ret}` : ''}`;

const LATER =
  /^(?:Promise|PromiseLike|Observable|Mono|Uni|CompletableFuture|CompletionStage|Future|Single|Maybe)<([\s\S]*)>$/;

const MANY = /^(?:Flux|Multi|Flowable)<([\s\S]*)>$/;

/** Ce qu'une méthode rend, sans l'enveloppe qui dit seulement « plus tard ». */
function given(f: Fn): { ret?: string; async?: boolean } {
  let r = f.ret?.trim() ?? '';
  let later = !!f.isAsync;
  const rust = RUST_FUTURE.exec(r);

  if (rust) {
    r = rust[1];
    later = true;
  }

  for (let i = 0; i < 4; i++) {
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
    else if (s.fn.isAbstract) declared.set(s.fn, p);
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
  const byKey = new Map(points.map((p) => [p.key, p]));
  const { calls: outgoing, declared } = outgoingCalls(points, sites);
  const who = answers(ix, points);

  const tracer = () => {
    const lanes = new Map<string, Lane>();

    const lane = (l: Lane) => {
      const old = lanes.get(l.id);

      if (old) {
        old.via ??= l.via;

        return l.id;
      }

      lanes.set(l.id, l);

      return l.id;
    };

    const classLane = (t: TypeDecl, via?: TypeDecl, open?: boolean) =>
      lane({
        id: `t:${t.id}`,
        name: t.name,
        kind: 'classe',
        project: t.project,
        type: t.id,
        file: t.file,
        ...(via ? { via: via.name } : {}),
        ...(open ? { open } : {}),
      });

    const fileLane = (f: FileFacts) =>
      lane({
        id: `f:${f.path}`,
        name: nameOfFile(f.path),
        kind: 'fichier',
        project: f.project,
        file: f.path,
      });

    let steps = 0;
    let cut = false;
    const path: Fn[] = [];
    const inside = new Set<unknown>();

    const outside = (q: InterfacePoint, at: SeqCall['at']): SeqCall => {
      const { name, next } = who(q);
      const text = q.kind === 'message' ? `émet ${q.channel}` : q.label;

      return {
        to: lane({ id: `x:${q.kind}:${name}`, name, kind: 'dehors' }),
        name: q.label,
        text,
        sig: q.label,
        code: '',
        ...(q.kind === 'http'
          ? {
              ret:
                q.response && q.response !== 'void'
                  ? (given({ ret: q.response, body: '' } as Fn).ret ?? 'réponse')
                  : 'réponse',
              async: true,
            }
          : {}),
        at,
        body: [],
        ...(next ? { next } : {}),
      };
    };

    const opens = (o: Opening, at: SeqCall['at']): SeqCall => ({
      to: lane({ id: 'x:écran', name: 'Navigation', kind: 'dehors' }),
      name: o.name,
      text: `ouvre ${o.name}`,
      sig: `ouvre ${o.name}`,
      code: '',
      at,
      body: [],
      ...(o.next ? { next: o.next } : {}),
    });

    /** Ce que fait un morceau de code. `codes` reçoit l'empreinte du code interne traversé. `open` : les fonctions données par leur nom comptent. */
    const walk = (
      at: Target,
      here: string,
      codes: string[],
      lo = -1,
      hi = Infinity,
      open = false,
    ): SeqNode[] => {
      if (path.length > MAX_DEPTH) {
        cut = true;

        return [];
      }

      const refs: Call[] = [];

      for (const c of at.fn.calls) {
        if (c.start < lo || c.end > hi) continue;

        const args = open
          ? c.args.flatMap((a) => [a, ...Object.values(a.props ?? {})])
          : TAKES_FN.test(c.name)
            ? c.args
            : [];

        for (const a of args)
          if (isRef(a.text) && rs.ref(a.text, at)) {
            const m = OWNER_AND_MEMBER.exec(a.text);

            refs.push({
              name: m ? m[2] : a.text,
              recv: m?.[1],
              args: [],
              line: c.line,
              start: a.start,
              end: a.end,
            });
          }

        if (c.name === 'bind' && c.recv && rs.ref(c.recv, at)) {
          const m = RECEIVER_AND_MEMBER.exec(c.recv);

          refs.push({
            name: m ? m[2] : c.recv,
            recv: m?.[1],
            args: [],
            line: c.line,
            start: c.start,
            end: c.end - 1,
          });
        }
      }

      const emit = (items: Item[]): SeqNode[] =>
        items.flatMap((x): SeqNode[] => {
          if (x.flows) {
            const inside = (k: Item) => x.flows!.findIndex((f) => k.start >= f.start && k.end <= f.end);
            const first = x.flows.find((f) => f.label);

            const parts = x.flows.map((f, i) => ({
              label: f.label || (f.kind === 'si' ? 'sinon' : f.kind),
              body: emit(x.kids.filter((k) => inside(k) === i)),
            }));

            const shown = parts.filter((q) => q.body.length);

            // Un « sinon » montré seul doit dire de quoi il est le contraire.
            if (shown.length && shown[0] !== parts[0] && shown[0].label === 'sinon' && first)
              shown[0] = { ...shown[0], label: `sinon de : ${first.label}` };

            return [
              ...emit(x.kids.filter((k) => inside(k) < 0)),
              ...(shown.length ? [{ frame: x.flows[0].kind, parts: shown }] : []),
            ];
          }

          const c = x.call!;

          // Les arguments sont calculés avant l'appel ; un lambda s'exécute pendant.
          const late = (k: Item) =>
            c.args.some((a) => isLambda(a.text) && k.start >= a.start && k.end <= a.end);

          return [
            ...emit(x.kids.filter((k) => !late(k))),
            ...one(c),
            ...(WRAPS_ERROR.test(c.name) ? [] : emit(x.kids.filter(late))),
          ];
        });

      const one = (c: Call): SeqNode[] => {
        const loc = { file: at.file.path, line: c.line };
        const q = outgoing.get(c);

        if (q) return [outside(q, loc)];
        const o = opening(c, at);

        if (o) return [opens(o, loc)];
        // Dans une seule branche d'une grande fonction, une fonction locale se lit là où elle est appelée.
        const w = lo >= 0 && !open ? at.fn.closures?.[c.recv ? `${c.recv}.${c.name}` : c.name] : undefined;

        if (w && (inside.has(w) || (c.start >= w.start && c.end <= w.end))) return [];

        if (!w) {
          const t = rs.call(c, at);

          return t ? visit(t, here, codes, loc) : [];
        }

        inside.add(w);
        const body = walk(at, here, codes, w.start, w.end);

        inside.delete(w);

        return body;
      };

      return emit(nest([...at.fn.calls, ...refs], at.fn.flows, lo, hi));
    };

    /** Un appel vers une autre classe se montre. Le reste est un détail interne : on n'en garde que ce qu'il appelle. */
    const visit = (t: Target, here: string, codes: string[], at: SeqCall['at']): SeqNode[] => {
      const id = t.self ? `t:${t.self.id}` : `f:${t.file.path}`;
      const from = lanes.get(here);

      const hidden = t.self
        ? !t.self.isExported && t.self.lang === 'typescript' && t.file.path === from?.file
        : t.fn.visibility === 'private' || (from?.kind === 'fichier' && from.file === t.file.path);

      if (id === here || hidden) {
        if (path.includes(t.fn)) return [];
        codes.push(t.fn.code ?? '');
        path.push(t.fn);
        const body = walk(t, here, codes);

        path.pop();

        return body;
      }

      if (trivial(t)) return [];

      if (steps >= MAX_STEPS) {
        cut = true;

        return [];
      }

      return [shown(t, at)];
    };

    const shown = (t: Target, at: SeqCall['at']): SeqCall => {
      steps++;
      const to = t.self ? classLane(t.self, t.via, t.fn.isAbstract) : fileLane(t.file);
      const codes = [t.fn.code ?? ''];

      const call: SeqCall = {
        to,
        name: t.fn.name,
        text: `${t.fn.name}(${cutAt(t.fn.params.map((q) => EXTRACTOR_PATTERN.exec(q.name)?.[1] ?? (q.name[0] === '{' ? '{…}' : q.name)).join(', '), 44)})`,
        sig: signature(t.fn),
        ...given(t.fn),
        code: '',
        own: t.fn.code,
        decl: t.owner?.id ?? t.file.path,
        at,
        def: { file: t.file.path, line: t.fn.line },
        body: [],
      };

      if (!path.includes(t.fn)) {
        path.push(t.fn);
        call.body = walk(t, to, codes);
        path.pop();
        const q = declared.get(t.fn);

        if (q) call.body.push(outside(q, call.def!));
      }

      call.code = codes.join();

      return call;
    };

    return { lane, classLane, fileLane, walk, shown, opens, lanes, isCut: () => cut };
  };

  /** Une branche d'une fonction, comme si c'était une fonction à part. */
  const part = (
    s: Omit<PointSite, 'key'>,
    [lo, hi]: [number, number],
    label: string,
    classLane: Tracer['classLane'],
    fileLane: Tracer['fileLane'],
    walk: Tracer['walk'],
    line = s.fn.flows.find((f) => f.start === lo)?.line ?? s.fn.line,
  ): SeqCall => {
    const to = s.type ? classLane(s.type) : fileLane(s.file);
    const at = { file: s.file.path, line };
    const codes: string[] = [];
    const body = walk({ file: s.file, fn: s.fn, owner: s.type, self: s.type }, to, codes, lo, hi);

    return { to, name: label, text: label, sig: label, code: codes.join(), at, def: at, body };
  };

  type Tracer = ReturnType<typeof tracer>;

  const build = (p: InterfacePoint, s: PointSite): Sequence | undefined => {
    const { lane, classLane, fileLane, walk, shown, lanes, isCut } = tracer();

    const from = lane({
      id: 'a',
      name: p.kind === 'http' ? 'Appelant' : p.tech[0].toUpperCase() + p.tech.slice(1),
      kind: 'acteur',
    });

    const label = p.kind === 'http' ? p.label : p.channel!;
    const site = { file: s.file.path, line: s.call?.line ?? s.fn.line };
    const scope: Target = { file: s.file, fn: s.fn, owner: s.type, self: s.type };
    const enter = (t: Target): SeqCall => ({ ...shown(t, site), text: label });
    let call: SeqCall;

    if (s.target) call = enter(s.target);
    else if (s.range) call = part(s, s.range, label, classLane, fileLane, walk);
    else if (!s.call)
      call = enter((s.type?.isAbstract && rs.method(s.type, s.fn.name, s.fn.params.length)) || scope);
    else {
      // Un gestionnaire donné par son nom, seul ou enveloppé (`asyncHandler(controller.create)`), est le vrai point d'entrée.
      const flat = (a: Arg): string[] => [
        a.text,
        ...s.fn.calls
          .filter((c) => c.start >= a.start && c.end <= a.end && !isLambda(a.text))
          .flatMap((c) => [...c.args.map((x) => x.text), ...(c.name === 'bind' && c.recv ? [c.recv] : [])]),
      ];

      const args = s.call.args.flatMap((a) =>
        a.props?.handler ? [a.props.handler] : a.str && 'lit' in a.str[0] ? [] : [a],
      );

      const named =
        p.kind === 'http'
          ? args.map((a) =>
              flat(a)
                .map((x) => rs.ref(x, scope))
                .find((x) => x),
            )
          : [];

      const last = named.at(-1);

      if (last && named.filter(Boolean).length === 1) call = enter(last);
      else {
        const to = s.type ? classLane(s.type) : fileLane(s.file);

        const codes =
          p.kind === 'http'
            ? args.map((a) => a.code ?? a.text)
            : [s.fn.name === '<module>' ? (s.file.code ?? '') : (s.fn.code ?? '')];

        // Un abonnement : le traitement suit, dans la même fonction (`consumer.run({ eachMessage })`).
        const body = walk(scope, to, codes, s.call.start, p.kind === 'http' ? s.call.end : Infinity, true);

        call = {
          to,
          name: s.fn.name === '<module>' ? '' : s.fn.name,
          text: label,
          sig: label,
          code: codes.join(),
          at: site,
          def: site,
          body,
        };
      }
    }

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
  };

  /** Ce que déclenche une action. Quand rien ne sort de l'écran, on montre ce qui y change. */
  const entry = (e: Entry): Sequence => {
    const { lane, classLane, walk, opens, lanes, isCut } = tracer();
    const from = lane({ id: 'a', name: e.actor, kind: 'acteur' });
    const to = classLane(e.type);
    const codes: string[] = [];

    const body = e.does.flatMap((t) => {
      codes.push(t.fn.code ?? t.fn.body);

      return walk(t, to, codes, -1, Infinity, t.fn.kind === 'module');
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

  const command = (c: Command): Sequence => {
    const { lane, classLane, fileLane, walk, shown, lanes, isCut } = tracer();
    const from = lane({ id: 'a', name: c.actor, kind: 'acteur' });
    const scope: Target = { file: c.file, fn: c.fn, owner: c.type, self: c.type };
    const named = c.handler && rs.ref(c.handler, scope);

    const call = named
      ? { ...shown(named, { file: c.file.path, line: c.line }), text: c.label }
      : part(c, c.range, c.label, classLane, fileLane, walk, c.line);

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

  const all = (commands: Command[] = []): Sequence[] => {
    const out: Sequence[] = commands.map(command);
    const done = new Set<string>();

    for (const s of sites) {
      const p = byKey.get(s.key);

      if (!p || p.kind === 'grpc' || (p.role !== 'server' && p.role !== 'subscribe') || done.has(p.key))
        continue;
      done.add(p.key);
      const q = build(p, s);

      if (q) out.push(q);
    }

    return out.sort((a, b) => a.key.localeCompare(b.key));
  };

  return { all, entry };
}
