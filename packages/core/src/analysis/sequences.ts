import type {
  Argument,
  Call,
  FileFacts,
  Flow,
  Callable,
  InterfacePoint,
  Lane,
  SequenceCall,
  SequenceNode,
  Sequence,
  TypeDeclaration,
} from '../model.ts';
import type { Index } from './index.ts';
import type { Command } from './commands.ts';
import { matchHttp, type PointSite } from './interfaces.ts';
import { isLambda, isReference, Resolver, type Target } from './resolver.ts';

const MAX_WRAPPERS = 4;
const MAX_PARAMETERS_TEXT = 44;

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
const TAKES_CALLBACK =
  /^(then|catch|finally|map|forEach|for_each|flatMap|flat_map|filter|reduce|some|every|find|and_then|tap|pipe)$/;

/** Ne servent qu'à habiller une erreur. */
const WRAPS_ERROR = /^(map_err|ok_or_else|orElseThrow|unwrap_or_else)$/;
const MAX_STEPS = 220;
const MAX_DEPTH = 24;
const bare = (text: string) => text.replace(BLANKS, ' ').trim();
const cutAt = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Rend un champ tel quel, le range, ou construit l'objet : rien à raconter. */
function trivial({ callable, owner, file }: Target): boolean {
  if (file.lang === 'rust' && owner && callable.isStatic && CONSTRUCTOR_NAME.test(callable.name)) return true;
  if (callable.calls.length || !callable.body || !owner) return false;

  const second = bare(callable.body).replace(OUTER_BRACES, '').trim();

  const read = FIELD_READ.exec(second);

  return (
    (!!read && (!!read[1] || owner.fields.some((field) => field.name === read[2]))) ||
    FIELD_WRITE.test(second)
  );
}

type Item = { start: number; end: number; call?: Call; flows?: Flow[]; children: Item[] };

/** Range appels et branches les uns dans les autres, d'après leur place dans le texte. */
function nest(calls: Call[], flows: Flow[], lowest: number, highest: number): Item[] {
  const items: Item[] = calls
    .filter((call) => call.start >= lowest && call.end <= highest)
    .map((call) => ({ start: call.start, end: call.end, call, children: [] }));

  const groups = new Map<string, Flow[]>();

  for (const flow of flows)
    if (flow.start >= lowest && flow.end <= highest && !(flow.start === lowest && flow.end === highest)) {
      const key = `${flow.kind}${flow.group}`;

      (groups.get(key) ?? groups.set(key, []).get(key)!).push(flow);
    }

  for (const flows of groups.values())
    items.push({
      start: flows[0].start,
      end: Math.max(...flows.map((flow) => flow.end)),
      flows,
      children: [],
    });

  items.sort(
    (first, second) =>
      first.start - second.start ||
      second.end - first.end ||
      (first.flows ? -1 : 0) - (second.flows ? -1 : 0),
  );

  const root: Item[] = [];
  const stack: Item[] = [];

  for (const item of items) {
    while (stack.length && (stack.at(-1)!.end < item.end || stack.at(-1)!.end <= item.start)) stack.pop();
    (stack.at(-1)?.children ?? root).push(item);
    stack.push(item);
  }

  return root;
}

const signature = (callable: Callable) =>
  `${callable.name}(${callable.parameters.map((parameter) => (parameter.type ? `${parameter.name}: ${parameter.type}` : parameter.name)).join(', ')})${callable.returnType ? `: ${callable.returnType}` : ''}`;

const LATER =
  /^(?:Promise|PromiseLike|Observable|Mono|Uni|CompletableFuture|CompletionStage|Future|Single|Maybe)<([\s\S]*)>$/;

const MANY = /^(?:Flux|Multi|Flowable)<([\s\S]*)>$/;

/** Ce qu'une méthode rend, sans l'enveloppe qui dit seulement « plus tard ». */
function given(callable: Callable): { ret?: string; async?: boolean } {
  let typeName = callable.returnType?.trim() ?? '';
  let later = !!callable.isAsync;
  const rust = RUST_FUTURE.exec(typeName);

  if (rust) {
    typeName = rust[1];
    later = true;
  }

  for (let index = 0; index < MAX_WRAPPERS; index++) {
    const match = LATER.exec(typeName);
    const otherMatch = MANY.exec(typeName);

    if (!match && !otherMatch) break;
    typeName = match ? match[1].trim() : `${otherMatch![1].trim()}[]`;
    later = true;
  }

  if (EMPTY_RETURN.test(typeName) || callable.kind === 'constructor') typeName = '';
  else if (!typeName && RETURNS_VALUE.test(callable.body)) typeName = 'résultat';

  return { ...(typeName ? { ret: typeName } : {}), ...(later ? { async: true } : {}) };
}

const nameOfFile = (path: string) => path.split('/').pop()!;

/** Un point d'entrée qui n'est ni une route ni un message : une action de l'utilisateur. */
export interface Entry {
  key: string;
  label: string;
  tech: string;
  project: string;
  actor: string;
  text: string;
  type: TypeDeclaration;
  at: SequenceCall['at'];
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
): { calls: Map<Call, InterfacePoint>; declared: Map<Callable, InterfacePoint> } {
  const byKey = new Map(points.map((point) => [point.key, point]));
  const calls = new Map<Call, InterfacePoint>();
  const declared = new Map<Callable, InterfacePoint>();

  for (const site of sites) {
    const point = byKey.get(site.key);

    if (!point || point.kind === 'grpc' || (point.role !== 'client' && point.role !== 'publish')) continue;
    if (site.call) calls.set(site.call, point);
    else if (site.callable.isAbstract) declared.set(site.callable, point);
  }

  return { calls, declared };
}

/** Nom de celui qui répond à un appel sortant, et la route qu'il atteint quand elle est dans le dépôt. */
export function answers(
  index: Index,
  points: InterfacePoint[],
): (point: InterfacePoint) => { name: string; next?: string } {
  const names = new Map(index.projects.map((project) => [project.id, project.name]));
  const memo = new Map<InterfacePoint, { name: string; next?: string }>();

  return (point) => {
    let route = memo.get(point);

    if (!route) {
      if (point.kind === 'message') route = { name: point.tech[0].toUpperCase() + point.tech.slice(1) };
      else {
        const hit = matchHttp(points, index.projects, point);
        const known = [...new Set(hit.map((match) => names.get(match.server.project)!))];

        route = {
          name:
            known.length === 1
              ? known[0]
              : point.host && !LOCAL_HOST.test(point.host)
                ? point.host
                : 'API externe',
          next: hit.length === 1 ? hit[0].server.key : undefined,
        };
      }

      memo.set(point, route);
    }

    return route;
  };
}

/** Une séquence par route exposée et par message écouté. `entry` en trace une autre, à la demande. */
export function sequencer(
  index: Index,
  resolver: Resolver,
  points: InterfacePoint[],
  sites: PointSite[],
  opening: (call: Call, at: Target) => Opening | undefined = () => undefined,
) {
  return new Sequencer(index, resolver, points, sites, opening).run();
}

type Site = SequenceCall['at'];

interface HandlerCallInput {
  point: InterfacePoint;
  otherSite: PointSite;
  call: Call;
  label: string;
  site: Site;
  scope: Target;
  argumentList: Argument[];
}

/** Les arguments où peut se trouver le traitement : on écarte les textes, on ouvre `{ handler }`. */
function handlerArguments(call: Call): Argument[] {
  return call.argumentList.flatMap((argument) =>
    argument.properties?.handler
      ? [argument.properties.handler]
      : argument.string && 'literal' in argument.string[0]
        ? []
        : [argument],
  );
}

class Sequencer {
  readonly resolver: Resolver;
  readonly opening: (call: Call, at: Target) => Opening | undefined;
  private readonly sites: PointSite[];
  private readonly points: InterfacePoint[];
  private readonly byKey: Map<string, InterfacePoint>;
  outgoing!: Map<Call, InterfacePoint>;
  declared!: Map<Callable, InterfacePoint>;
  readonly who: (point: InterfacePoint) => { name: string; next?: string };

  constructor(
    index: Index,
    resolver: Resolver,
    points: InterfacePoint[],
    sites: PointSite[],
    opening: (call: Call, at: Target) => Opening | undefined = () => undefined,
  ) {
    this.resolver = resolver;
    this.opening = opening;
    this.sites = sites;
    this.points = points;
    this.byKey = new Map(this.points.map((point) => [point.key, point]));
    this.who = answers(index, this.points);
  }

  run() {
    ({ calls: this.outgoing, declared: this.declared } = outgoingCalls(this.points, this.sites));

    return { all: this.all, entry: this.entry };
  }

  private readonly all = (commands: Command[] = []): Sequence[] => {
    const out: Sequence[] = commands.map(this.command);
    const done = new Set<string>();

    for (const site of this.sites) {
      const point = this.byKey.get(site.key);

      if (
        !point ||
        point.kind === 'grpc' ||
        (point.role !== 'server' && point.role !== 'subscribe') ||
        done.has(point.key)
      )
        continue;
      done.add(point.key);
      const sequence = this.build(point, site);

      if (sequence) out.push(sequence);
    }

    return out.sort((first, second) => first.key.localeCompare(second.key));
  };

  private readonly command = (command: Command): Sequence => {
    const { lane, classLane, fileLane, walk, shown, lanes, isCut } = traceOf(this);
    const from = lane({ id: 'a', name: command.actor, kind: 'acteur' });

    const scope: Target = {
      file: command.file,
      callable: command.callable,
      owner: command.type,
      self: command.type,
    };

    const named = command.handler && this.resolver.reference(command.handler, scope);

    const call = named
      ? { ...shown(named, { file: command.file.path, line: command.line }), text: command.label }
      : this.part(command, command.range, command.label, classLane, fileLane, walk, command.line);

    return {
      key: command.key,
      label: command.label,
      kind: 'commande',
      tech: command.tech,
      project: command.file.project,
      lanes: [...lanes.values()],
      from,
      call,
      ...(isCut() ? { cut: true } : {}),
    };
  };

  /** Ce que déclenche une action. Quand rien ne sort de l'écran, on montre ce qui y change. */
  private readonly entry = (entry: Entry): Sequence => {
    const { lane, classLane, walk, opens, lanes, isCut } = traceOf(this);
    const from = lane({ id: 'a', name: entry.actor, kind: 'acteur' });
    const to = classLane(entry.type);
    const codes: string[] = [];

    const body = entry.does.flatMap((target) => {
      codes.push(target.callable.code ?? target.callable.body);

      return walk(target, to, codes, -1, Infinity, target.callable.kind === 'module');
    });

    if (!body.length) {
      for (const opening of entry.opens ?? []) body.push(opens(opening, entry.at));
      pushStateChanges(entry, body, lane);
    }

    return {
      key: entry.key,
      label: entry.label,
      kind: 'action',
      tech: entry.tech,
      project: entry.project,
      lanes: [...lanes.values()],
      from,
      call: {
        to,
        name: entry.text,
        text: entry.text,
        sig: entry.text,
        code: codes.join(),
        at: entry.at,
        def: entry.at,
        body,
      },
      ...(isCut() ? { cut: true } : {}),
    };
  };

  /** Une branche d'une fonction, comme si c'était une fonction à part. */
  private part(
    site: Omit<PointSite, 'key'>,
    [lowest, highest]: [number, number],
    label: string,
    classLane: Tracer['classLane'],
    fileLane: Tracer['fileLane'],
    walk: Tracer['walk'],
    line = site.callable.flows.find((flow) => flow.start === lowest)?.line ?? site.callable.line,
  ): SequenceCall {
    const to = site.type ? classLane(site.type) : fileLane(site.file);
    const at = { file: site.file.path, line };
    const codes: string[] = [];

    const body = walk(
      { file: site.file, callable: site.callable, owner: site.type, self: site.type },
      to,
      codes,
      lowest,
      highest,
    );

    return { to, name: label, text: label, sig: label, code: codes.join(), at, def: at, body };
  }

  /** Le premier appel : le traitement que déclenche la route ou le message. */
  private entryCall(
    point: InterfacePoint,
    otherSite: PointSite,
    label: string,
    site: Site,
    tracer: Tracer,
  ): SequenceCall {
    const { classLane, fileLane, walk, shown } = tracer;

    const scope: Target = {
      file: otherSite.file,
      callable: otherSite.callable,
      owner: otherSite.type,
      self: otherSite.type,
    };

    const enter = (target: Target): SequenceCall => ({ ...shown(target, site), text: label });

    if (otherSite.target) return enter(otherSite.target);
    if (otherSite.range) return this.part(otherSite, otherSite.range, label, classLane, fileLane, walk);
    if (!otherSite.call)
      return enter(
        (otherSite.type?.isAbstract &&
          this.resolver.method(
            otherSite.type,
            otherSite.callable.name,
            otherSite.callable.parameters.length,
          )) ||
          scope,
      );

    const argumentList = handlerArguments(otherSite.call);

    const handler = point.kind === 'http' ? this.namedHandler(argumentList, scope) : undefined;

    if (handler) return enter(handler);

    return this.handlerCall(
      { point, otherSite, call: otherSite.call, label, site, scope, argumentList },
      tracer,
    );
  }

  private handlerCall(
    { point, otherSite, call, label, site, scope, argumentList }: HandlerCallInput,
    { classLane, fileLane, walk }: Tracer,
  ): SequenceCall {
    const to = otherSite.type ? classLane(otherSite.type) : fileLane(otherSite.file);

    const codes =
      point.kind === 'http'
        ? argumentList.map((argument) => argument.code ?? argument.text)
        : [
            otherSite.callable.name === '<module>'
              ? (otherSite.file.code ?? '')
              : (otherSite.callable.code ?? ''),
          ];

    // Un abonnement : le traitement suit, dans la même fonction (`consumer.run({ eachMessage })`).
    const body = walk(scope, to, codes, call.start, point.kind === 'http' ? call.end : Infinity, true);

    return {
      to,
      name: otherSite.callable.name === '<module>' ? '' : otherSite.callable.name,
      text: label,
      sig: label,
      code: codes.join(),
      at: site,
      def: site,
      body,
    };
  }

  /** Un gestionnaire donné par son nom, seul ou enveloppé (`asyncHandler(controller.create)`), est le vrai point d'entrée. */
  private namedHandler(argumentList: Argument[], scope: Target): Target | undefined {
    const flat = (argument: Argument): string[] => [
      argument.text,
      ...scope.callable.calls
        .filter(
          (call) => call.start >= argument.start && call.end <= argument.end && !isLambda(argument.text),
        )
        .flatMap((call) => [
          ...call.argumentList.map((argument) => argument.text),
          ...(call.name === 'bind' && call.receiver ? [call.receiver] : []),
        ]),
    ];

    const named = argumentList.map((argument) =>
      flat(argument)
        .map((item) => this.resolver.reference(item, scope))
        .find((target) => target),
    );

    return named.filter(Boolean).length === 1 ? named.at(-1) : undefined;
  }

  private build(point: InterfacePoint, otherSite: PointSite): Sequence | undefined {
    const tracer = traceOf(this);
    const { lane, lanes, isCut } = tracer;

    const from = lane({
      id: 'a',
      name: point.kind === 'http' ? 'Appelant' : point.tech[0].toUpperCase() + point.tech.slice(1),
      kind: 'acteur',
    });

    const label = point.kind === 'http' ? point.label : point.channel!;
    const site = { file: otherSite.file.path, line: otherSite.call?.line ?? otherSite.callable.line };
    const call = this.entryCall(point, otherSite, label, site, tracer);

    return {
      key: point.key,
      label,
      kind: point.kind as 'http' | 'message',
      tech: point.tech,
      project: point.project,
      lanes: [...lanes.values()],
      from,
      call,
      ...(isCut() ? { cut: true } : {}),
    };
  }
}

function pushStateChanges(entry: Entry, body: SequenceNode[], lane: (lane: Lane) => string) {
  for (const setter of entry.sets ?? [])
    body.push({
      to: lane({ id: 'x:état', name: 'État de l’écran', kind: 'dehors' }),
      name: setter,
      text: `modifie ${setter}`,
      sig: `modifie ${setter}`,
      code: '',
      at: entry.at,
      body: [],
    });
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
  private readonly path: Callable[] = [];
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

  private readonly shown = (target: Target, at: SequenceCall['at']): SequenceCall => {
    this.steps++;

    const to = target.self
      ? this.classLane(target.self, target.via, target.callable.isAbstract)
      : this.fileLane(target.file);

    const codes = [target.callable.code ?? ''];

    const call: SequenceCall = {
      to,
      name: target.callable.name,
      text: `${target.callable.name}(${cutAt(target.callable.parameters.map((parameter) => EXTRACTOR_PATTERN.exec(parameter.name)?.[1] ?? (parameter.name[0] === '{' ? '{…}' : parameter.name)).join(', '), MAX_PARAMETERS_TEXT)})`,
      sig: signature(target.callable),
      ...given(target.callable),
      code: '',
      own: target.callable.code,
      decl: target.owner?.id ?? target.file.path,
      at,
      def: { file: target.file.path, line: target.callable.line },
      body: [],
    };

    if (!this.path.includes(target.callable)) {
      this.path.push(target.callable);
      call.body = this.walk(target, to, codes);
      this.path.pop();
      const point = this.sequencer.declared.get(target.callable);

      if (point) call.body.push(this.outside(point, call.def!));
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
    highest = Infinity,
    open = false,
  ): SequenceNode[] => {
    if (this.path.length > MAX_DEPTH) {
      this.cut = true;

      return [];
    }

    const input = { at, here, codes, lowest: first, open };
    const references = this.namedReferences(at, first, highest, open);

    const emit = (items: Item[]): SequenceNode[] =>
      items.flatMap((item): SequenceNode[] => {
        if (item.flows) return frameOf(item, item.flows, emit);

        const call = item.call!;

        // Les arguments sont calculés avant l'appel ; un lambda s'exécute pendant.
        const late = (item: Item) =>
          call.argumentList.some(
            (argument) => isLambda(argument.text) && item.start >= argument.start && item.end <= argument.end,
          );

        return [
          ...emit(item.children.filter((item) => !late(item))),
          ...this.callNodes(call, input),
          ...(WRAPS_ERROR.test(call.name) ? [] : emit(item.children.filter(late))),
        ];
      });

    return emit(nest([...at.callable.calls, ...references], at.callable.flows, first, highest));
  };

  /** Ce que montre un appel : une interface, un écran, ou ce que fait la méthode appelée. */
  private callNodes(call: Call, { at, here, codes, lowest, open }: Walk): SequenceNode[] {
    const location = { file: at.file.path, line: call.line };
    const point = this.sequencer.outgoing.get(call);

    if (point) return [this.outside(point, location)];
    const opening = this.sequencer.opening(call, at);

    if (opening) return [this.opens(opening, location)];

    // Dans une seule branche d'une grande fonction, une fonction locale se lit là où elle est appelée.
    const closure =
      lowest >= 0 && !open
        ? at.callable.closures?.[call.receiver ? `${call.receiver}.${call.name}` : call.name]
        : undefined;

    if (closure && (this.inside.has(closure) || (call.start >= closure.start && call.end <= closure.end)))
      return [];

    if (!closure) {
      const target = this.sequencer.resolver.call(call, at);

      return target ? this.visit(target, here, codes, location) : [];
    }

    this.inside.add(closure);
    const body = this.walk(at, here, codes, closure.start, closure.end);

    this.inside.delete(closure);

    return body;
  }

  private namedReferences(at: Target, lowest: number, highest: number, open: boolean): Call[] {
    const references: Call[] = [];

    for (const call of at.callable.calls) {
      if (call.start < lowest || call.end > highest) continue;

      const argumentList = open
        ? call.argumentList.flatMap((argument) => [argument, ...Object.values(argument.properties ?? {})])
        : TAKES_CALLBACK.test(call.name)
          ? call.argumentList
          : [];

      for (const argument of argumentList)
        if (isReference(argument.text) && this.sequencer.resolver.reference(argument.text, at)) {
          const match = OWNER_AND_MEMBER.exec(argument.text);

          references.push({
            name: match ? match[2] : argument.text,
            receiver: match?.[1],
            argumentList: [],
            line: call.line,
            start: argument.start,
            end: argument.end,
          });
        }

      if (call.name === 'bind' && call.receiver && this.sequencer.resolver.reference(call.receiver, at)) {
        const match = RECEIVER_AND_MEMBER.exec(call.receiver);

        references.push({
          name: match ? match[2] : call.receiver,
          receiver: match?.[1],
          argumentList: [],
          line: call.line,
          start: call.start,
          end: call.end - 1,
        });
      }
    }

    return references;
  }

  private readonly opens = (opening: Opening, at: SequenceCall['at']): SequenceCall => ({
    to: this.lane({ id: 'x:écran', name: 'Navigation', kind: 'dehors' }),
    name: opening.name,
    text: `ouvre ${opening.name}`,
    sig: `ouvre ${opening.name}`,
    code: '',
    at,
    body: [],
    ...(opening.next ? { next: opening.next } : {}),
  });

  private readonly fileLane = (file: FileFacts): string =>
    this.lane({
      id: `f:${file.path}`,
      name: nameOfFile(file.path),
      kind: 'fichier',
      project: file.project,
      file: file.path,
    });

  private readonly classLane = (type: TypeDeclaration, via?: TypeDeclaration, open?: boolean): string =>
    this.lane({
      id: `t:${type.id}`,
      name: type.name,
      kind: 'classe',
      project: type.project,
      type: type.id,
      file: type.file,
      ...(via ? { via: via.name } : {}),
      ...(open ? { open } : {}),
    });

  private readonly lane = (lane: Lane): string => {
    const old = this.lanes.get(lane.id);

    if (old) {
      old.via ??= lane.via;

      return lane.id;
    }

    this.lanes.set(lane.id, lane);

    return lane.id;
  };

  private outside(point: InterfacePoint, at: SequenceCall['at']): SequenceCall {
    const { name, next } = this.sequencer.who(point);
    const text = point.kind === 'message' ? `émet ${point.channel}` : point.label;

    return {
      to: this.lane({ id: `x:${point.kind}:${name}`, name, kind: 'dehors' }),
      name: point.label,
      text,
      sig: point.label,
      code: '',
      ...(point.kind === 'http'
        ? {
            ret:
              point.response && point.response !== 'void'
                ? (given({ returnType: point.response, body: '' } as Callable).ret ?? 'réponse')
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
  private visit(target: Target, here: string, codes: string[], at: SequenceCall['at']): SequenceNode[] {
    const id = target.self ? `t:${target.self.id}` : `f:${target.file.path}`;
    const from = this.lanes.get(here);

    const hidden = target.self
      ? !target.self.isExported && target.self.lang === 'typescript' && target.file.path === from?.file
      : target.callable.visibility === 'private' ||
        (from?.kind === 'fichier' && from.file === target.file.path);

    if (id === here || hidden) {
      if (this.path.includes(target.callable)) return [];
      codes.push(target.callable.code ?? '');
      this.path.push(target.callable);
      const body = this.walk(target, here, codes);

      this.path.pop();

      return body;
    }

    if (trivial(target)) return [];

    if (this.steps >= MAX_STEPS) {
      this.cut = true;

      return [];
    }

    return [this.shown(target, at)];
  }
}

function frameOf(item: Item, flows: Flow[], emit: (items: Item[]) => SequenceNode[]): SequenceNode[] {
  const inside = (item: Item) => flows.findIndex((flow) => item.start >= flow.start && item.end <= flow.end);
  const first = flows.find((flow) => flow.label);

  const parts = flows.map((flow, index) => ({
    label: flow.label || (flow.kind === 'si' ? 'sinon' : flow.kind),
    body: emit(item.children.filter((item) => inside(item) === index)),
  }));

  const shown = parts.filter((part) => part.body.length);

  // Un « sinon » montré seul doit dire de quoi il est le contraire.
  if (shown.length && shown[0] !== parts[0] && shown[0].label === 'sinon' && first)
    shown[0] = { ...shown[0], label: `sinon de : ${first.label}` };

  return [
    ...emit(item.children.filter((item) => inside(item) < 0)),
    ...(shown.length ? [{ frame: flows[0].kind, parts: shown }] : []),
  ];
}

type Tracer = ReturnType<SequenceTracer['run']>;
