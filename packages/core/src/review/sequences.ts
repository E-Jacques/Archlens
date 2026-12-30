import type {
  Lane,
  SourceLocation,
  SequenceCall,
  SequenceFrame,
  SequenceNode,
  Sequence,
  Snapshot,
} from '../model.ts';
import type { Status } from './delta.ts';
import type { Review } from './diff.ts';

/** Un appel, dans les deux versions à la fois. `was` : ce qu'on lisait avant. */
export interface Step {
  id: number;
  to: string;
  text: string;
  sig: string;
  ret?: string;
  async?: boolean;
  /** Ajouté, retiré, ou signature modifiée. */
  status?: Status;
  was?: { text: string; sig: string; ret?: string };
  /** Même appel, mais ce qu'il déclenche se fait autrement. */
  inside?: boolean;
  at: SourceLocation;
  def?: SourceLocation;
  /** La suite : séquence de la route appelée, ou écran ouvert. */
  next?: string;
  body: StepNode[];
}
export interface Frame {
  id: number;
  frame: SequenceFrame['frame'];
  status?: Status;
  parts: { id: number; label: string; was?: string; status?: Status; body: StepNode[] }[];
}
export type StepNode = Step | Frame;
export interface LaneView extends Lane {
  status?: Status;
}
export interface SequenceView {
  key: string;
  label: string;
  was?: string;
  kind: Sequence['kind'];
  tech: string;
  project: string;
  status?: Status;
  lanes: LaneView[];
  from: string;
  call: Step;
  cut?: boolean;
}

const isFrame = (node: SequenceNode): node is SequenceFrame => 'frame' in node;
const callKey = (call: SequenceCall) => `${call.to}|${call.name}`;

/** Appels directement contenus, sans entrer dans ce qu'ils font. */
const reach = (node: SequenceNode): string[] =>
  isFrame(node) ? node.parts.flatMap((part) => part.body.flatMap(reach)) : [callKey(node)];

const common = (first: string[], second: string[]) => {
  const known = new Set(first);

  return second.some((item) => known.has(item));
};

const alike = (first: SequenceNode, second: SequenceNode): boolean => {
  if (isFrame(first) !== isFrame(second)) return false;
  if (!isFrame(first)) return callKey(first) === callKey(second as SequenceCall);
  const frame = second as SequenceFrame;

  return (
    first.frame === frame.frame &&
    (common(reach(first), reach(frame)) ||
      first.parts.some((part) => frame.parts.some((otherPart) => otherPart.label === part.label)))
  );
};

const partner = (part: SequenceFrame['parts'][number], parts: SequenceFrame['parts']) =>
  parts.some(
    (otherPart) =>
      otherPart.label === part.label || common(otherPart.body.flatMap(reach), part.body.flatMap(reach)),
  );

/** Toutes les séquences, comparées à la base quand il y en a une. `pick` : lesquelles. */
export function sequenceViews(
  head: Snapshot,
  review?: Review,
  pick: (snapshot: Snapshot) => Sequence[] = (snapshot) => snapshot.sequences,
): SequenceView[] {
  return new SequenceComparer(head, pick).run(review);
}

interface ComparedLanesInput {
  before: Sequence;
  after: Sequence;
  known: Set<string>;
  hot: Set<string>;
  here: Set<string>;
}

class SequenceComparer {
  private readonly pick: (snapshot: Snapshot) => Sequence[];
  private readonly head: Snapshot;
  private id = 0;
  // ---- Une classe ou un fichier déplacé reste le même participant.
  private types!: Map<string, string>;
  private files!: Map<string, string>;
  private before!: Set<string>;
  private after!: Set<string>;
  private oldCodes!: Map<string, Set<string | undefined>>;
  private newCodes!: Map<string, Set<string | undefined>>;
  private rest!: Map<string, Sequence>;
  private readonly out: SequenceView[] = [];
  private readonly fresh: Sequence[] = [];

  constructor(head: Snapshot, pick: (snapshot: Snapshot) => Sequence[] = (snapshot) => snapshot.sequences) {
    this.pick = pick;
    this.head = head;
  }

  run(review?: Review): SequenceView[] {
    if (!review) return this.pick(this.head).map((sequence) => this.plain(sequence));

    this.types = new Map(
      review.types.filter((change) => change.old).map((change) => [change.old!.id, change.type.id]),
    );

    this.files = new Map(
      review.files.filter((change) => change.from).map((change) => [change.from!, change.path]),
    );

    const old = this.pick(review.base).map((sequence): Sequence => ({
      ...sequence,
      lanes: sequence.lanes.map((lane) => ({ ...lane, id: this.now(lane.id) })),
      call: this.rename(sequence.call) as SequenceCall,
    }));

    [this.before, this.after] = [this.present(review.base, this.now), this.present(this.head, this.same)];

    [this.oldCodes, this.newCodes] = [this.codes(review.base, true), this.codes(this.head, false)];

    this.rest = new Map(old.map((sequence) => [sequence.key, sequence]));

    this.pairSequences();

    return this.out.sort(
      (first, second) =>
        first.project.localeCompare(second.project) || first.label.localeCompare(second.label),
    );
  }

  private readonly same = (label: string): string => label;

  private readonly rename = (node: SequenceNode): SequenceNode =>
    isFrame(node)
      ? { ...node, parts: node.parts.map((part) => ({ ...part, body: part.body.map(this.rename) })) }
      : {
          ...node,
          to: this.now(node.to),
          decl: node.decl && (this.types.get(node.decl) ?? this.files.get(node.decl) ?? node.decl),
          body: node.body.map(this.rename),
        };

  private readonly now = (label: string): string =>
    label.startsWith('t:')
      ? `t:${this.types.get(label.slice(2)) ?? label.slice(2)}`
      : label.startsWith('f:')
        ? `f:${this.files.get(label.slice(2)) ?? label.slice(2)}`
        : label;

  private pairSequences(): void {
    for (const sequence of this.pick(this.head)) {
      const other = this.rest.get(sequence.key);

      if (other) {
        this.rest.delete(sequence.key);
        this.out.push(this.compare(other, sequence));
      } else this.fresh.push(sequence);
    }

    // Une route qui change d'adresse garde son gestionnaire : c'est la même séquence.
    for (const sequence of this.fresh) {
      const other = [...this.rest.values()].find(
        (otherSequence) =>
          otherSequence.kind === sequence.kind &&
          otherSequence.call.name &&
          callKey(otherSequence.call) === callKey(sequence.call),
      );

      if (other) {
        this.rest.delete(other.key);
        this.out.push(this.compare(other, sequence));
      } else this.out.push(this.alone(sequence, 'ajouté'));
    }

    for (const other of this.rest.values()) this.out.push(this.alone(other, 'retiré'));
  }

  private all(node: SequenceNode, status?: Status): StepNode {
    return isFrame(node)
      ? {
          id: this.id++,
          frame: node.frame,
          status,
          parts: node.parts.map((part) => ({
            id: this.id++,
            label: part.label,
            status,
            body: part.body.map((node) => this.all(node, status)),
          })),
        }
      : this.step(
          node,
          status,
          node.body.map((node) => this.all(node, status)),
        );
  }

  private step(
    call: SequenceCall,
    status: Status | undefined,
    body: StepNode[],
    was?: Step['was'],
    inside?: boolean,
  ): Step {
    return {
      id: this.id++,
      to: call.to,
      text: call.text,
      sig: call.sig,
      ret: call.ret,
      ...(call.async ? { async: true } : {}),
      status,
      was,
      inside: inside || undefined,
      at: call.at,
      def: call.def,
      ...(call.next ? { next: call.next } : {}),
      body,
    };
  }

  /** Aligne deux suites d'appels, puis cherche ce qui a été mis dans une condition ou en est sorti. */
  private merge(first: SequenceNode[], second: SequenceNode[]): StepNode[] {
    const lengths = commonLengths(first, second);
    const out: StepNode[] = [];
    let [index, rightIndex] = [0, 0];
    let [firstPart, secondPart]: SequenceNode[][] = [[], []];

    const flush = () => {
      if (firstPart.length || secondPart.length) out.push(...this.gap(firstPart, secondPart));
      firstPart = [];
      secondPart = [];
    };

    while (index < first.length && rightIndex < second.length) {
      if (
        alike(first[index], second[rightIndex]) &&
        lengths[index][rightIndex] === lengths[index + 1][rightIndex + 1] + 1
      ) {
        flush();
        const [node, otherNode] = [first[index++], second[rightIndex++]];
        // Une branche nouvelle peut reprendre ce qui suivait le `if` : ces appels ne changent pas, ils changent de place.
        const [had, has]: SequenceNode[][] = [[], []];

        if (isFrame(node) && isFrame(otherNode)) {
          const fresh = otherNode.parts
            .filter((part) => !partner(part, node.parts))
            .flatMap((part) => part.body.flatMap(reach));

          const lost = node.parts
            .filter((part) => !partner(part, otherNode.parts))
            .flatMap((part) => part.body.flatMap(reach));

          had.push(...movedFrom(first.slice(index), second.slice(rightIndex), fresh));
          index += had.length;
          has.push(...movedFrom(second.slice(rightIndex), first.slice(index), lost));
          rightIndex += has.length;
        }

        out.push(this.pair(node, otherNode, had, has));
      } else if (lengths[index + 1][rightIndex] >= lengths[index][rightIndex + 1])
        firstPart.push(first[index++]);
      else secondPart.push(second[rightIndex++]);
    }

    firstPart.push(...first.slice(index));
    secondPart.push(...second.slice(rightIndex));
    flush();

    return out;
  }

  private gap(first: SequenceNode[], second: SequenceNode[]): StepNode[] {
    for (const [mine, other, status] of [
      [second, first, 'ajouté'],
      [first, second, 'retiré'],
    ] as const) {
      const index = mine.findIndex((node) => isFrame(node) && common(reach(node), other.flatMap(reach)));

      if (index < 0) continue;
      const frame = mine[index] as SequenceFrame;
      const keys = reach(frame);

      const [first, last] = [
        other.findIndex((node) => common(keys, reach(node))),
        other.findLastIndex((node) => common(keys, reach(node))),
      ];

      const rest = other.slice(first, last + 1);

      const parts = shareOut(frame, rest);

      const join = (firstPart: SequenceNode[], secondPart: SequenceNode[]) =>
        status === 'ajouté' ? this.merge(firstPart, secondPart) : this.merge(secondPart, firstPart);

      return [
        ...join(other.slice(0, first), mine.slice(0, index)),
        {
          id: this.id++,
          frame: frame.frame,
          status,
          parts: parts.map(({ part, taken }) => ({
            id: this.id++,
            label: part.label,
            status,
            body: join(taken, part.body),
          })),
        },
        ...join(other.slice(last + 1), mine.slice(index + 1)),
      ];
    }

    return [
      ...first.map((node) => this.all(node, 'retiré')),
      ...second.map((node) => this.all(node, 'ajouté')),
    ];
  }

  private pair(
    first: SequenceNode,
    second: SequenceNode,
    had: SequenceNode[] = [],
    has: SequenceNode[] = [],
  ): StepNode {
    if (!isFrame(first) || !isFrame(second)) return this.both(first as SequenceCall, second as SequenceCall);
    const left = [...first.parts];
    const frame: Frame = { id: this.id++, frame: second.frame, parts: [] };

    const found = pairParts(second, left);

    second.parts.forEach((part, index) => {
      const otherPart = found[index];

      frame.parts.push(
        otherPart
          ? {
              id: this.id++,
              label: part.label,
              ...(otherPart.label === part.label ? {} : { was: otherPart.label, status: 'modifié' as const }),
              body: this.merge(otherPart.body, part.body),
            }
          : {
              id: this.id++,
              label: part.label,
              status: 'ajouté',
              body: this.merge(had.splice(0), part.body),
            },
      );
    });

    for (const part of left)
      frame.parts.push({
        id: this.id++,
        label: part.label,
        status: 'retiré',
        body: this.merge(part.body, has.splice(0)),
      });
    if (frame.parts.some((part) => part.status)) frame.status = 'modifié';

    return frame;
  }

  private both(first: SequenceCall, second: SequenceCall): Step {
    const moved =
      first.sig !== second.sig || first.text !== second.text || (first.ret ?? '') !== (second.ret ?? '');

    return this.step(
      second,
      moved ? 'modifié' : undefined,
      this.merge(first.body, second.body),
      moved ? { text: first.text, sig: first.sig, ret: first.ret } : undefined,
      first.code !== second.code,
    );
  }

  private plain(sequence: Sequence, status?: Status): SequenceView {
    this.id = 0;

    return {
      key: sequence.key,
      label: sequence.label,
      kind: sequence.kind,
      tech: sequence.tech,
      project: sequence.project,
      status,
      lanes: sequence.lanes.map((lane) => ({ ...lane })),
      from: sequence.from,
      call: this.all(sequence.call, status) as Step,
      cut: sequence.cut,
    };
  }

  private present(snapshot: Snapshot, to: (id: string) => string): Set<string> {
    return new Set([
      ...snapshot.types.map((type) => to(`t:${type.id}`)),
      ...snapshot.files.map((file) => to(`f:${file.path}`)),
    ]);
  }

  /** Empreintes de chaque méthode, pour savoir si un appel nouveau vise une méthode nouvelle. */
  private codes(snapshot: Snapshot, base: boolean): Map<string, Set<string | undefined>> {
    const statuses = new Map<string, Set<string | undefined>>();

    const put = (key: string, part?: string) =>
      (statuses.get(key) ?? statuses.set(key, new Set()).get(key)!).add(part);

    for (const type of snapshot.types)
      for (const callable of type.methods)
        put(`${base ? (this.types.get(type.id) ?? type.id) : type.id}|${callable.name}`, callable.code);
    for (const file of snapshot.files)
      for (const callable of file.functions)
        put(`${base ? (this.files.get(file.path) ?? file.path) : file.path}|${callable.name}`, callable.code);

    return statuses;
  }

  private compare(first: Sequence, second: Sequence): SequenceView {
    this.id = 0;
    const call = this.both(first.call, second.call);
    const hot = this.changedLanes(second, first, call);
    const known = new Set(second.lanes.map((lane) => lane.id));
    const here = new Set(first.lanes.map((lane) => lane.id));

    const lanes = this.comparedLanes({ before: second, after: first, known, hot, here });

    const touched = (node: StepNode): boolean =>
      !!node.status ||
      ('frame' in node
        ? node.parts.some((part) => !!part.status || part.body.some(touched))
        : !!node.inside || node.body.some(touched));

    return {
      key: second.key,
      label: second.label,
      was: first.label === second.label ? undefined : first.label,
      kind: second.kind,
      tech: second.tech,
      project: second.project,
      status: touched(call) ? 'modifié' : undefined,
      lanes,
      from: second.from,
      call,
      cut: first.cut || second.cut,
    };
  }

  private changedLanes(second: Sequence, first: Sequence, call: Step): Set<string> {
    // Un participant est modifié si une méthode qui joue ici a changé, pas si sa classe a bougé ailleurs.
    const hot = new Set<string>();

    const scan = (node: SequenceNode, others: Map<string, Set<string | undefined>>): void => {
      if (isFrame(node)) {
        node.parts.forEach((part) => part.body.forEach((node) => scan(node, others)));

        return;
      }

      if (node.decl && !others.get(`${node.decl}|${node.name}`)?.has(node.own)) hot.add(node.to);
      node.body.forEach((node) => scan(node, others));
    };

    scan(second.call, this.oldCodes);
    scan(first.call, this.newCodes);

    const inner = (node: StepNode): void => {
      if ('frame' in node) {
        node.parts.forEach((part) => part.body.forEach(inner));

        return;
      }

      if (node.inside) hot.add(node.to);
      node.body.forEach(inner);
    };

    inner(call);

    return hot;
  }

  private comparedLanes({
    before: sequence,
    after: otherSequence,
    known,
    hot,
    here,
  }: ComparedLanesInput): LaneView[] {
    const lanes = [...sequence.lanes, ...otherSequence.lanes.filter((lane) => !known.has(lane.id))].map(
      (lane): LaneView => {
        const real = lane.kind === 'classe' || lane.kind === 'fichier';

        const status: Status | undefined = real
          ? !this.before.has(lane.id)
            ? 'ajouté'
            : !this.after.has(lane.id)
              ? 'retiré'
              : hot.has(lane.id)
                ? 'modifié'
                : undefined
          : lane.kind === 'acteur'
            ? undefined
            : !here.has(lane.id)
              ? 'ajouté'
              : !known.has(lane.id)
                ? 'retiré'
                : undefined;

        return { ...lane, status };
      },
    );

    return lanes;
  }

  /** Une séquence qui n'existe que d'un côté : ses flèches ont une couleur, ses participants gardent la leur. */
  private alone(sequence: Sequence, status: 'ajouté' | 'retiré'): SequenceView {
    const otherSequence = this.plain(sequence, status);
    const other = status === 'ajouté' ? this.before : this.after;
    const others = status === 'ajouté' ? this.oldCodes : this.newCodes;
    const hot = new Set<string>();

    const scan = (node: SequenceNode): void => {
      if (isFrame(node)) {
        node.parts.forEach((part) => part.body.forEach(scan));

        return;
      }

      if (node.decl && !others.get(`${node.decl}|${node.name}`)?.has(node.own)) hot.add(node.to);
      node.body.forEach(scan);
    };

    scan(sequence.call);
    for (const lane of otherSequence.lanes)
      lane.status =
        lane.kind === 'acteur'
          ? undefined
          : lane.kind === 'dehors' || !other.has(lane.id)
            ? status
            : hot.has(lane.id)
              ? 'modifié'
              : undefined;

    return otherSequence;
  }
}

function pairParts(second: SequenceFrame, left: { label: string; body: SequenceNode[] }[]) {
  const found = second.parts.map((part) => {
    const index = left.findIndex((otherPart) => otherPart.label === part.label);

    return index < 0 ? undefined : left.splice(index, 1)[0];
  });

  second.parts.forEach((part, index) => {
    if (!found[index]) {
      const otherIndex = left.findIndex((otherPart) =>
        common(otherPart.body.flatMap(reach), part.body.flatMap(reach)),
      );

      if (otherIndex >= 0) found[index] = left.splice(otherIndex, 1)[0];
    }
  });

  return found;
}

function shareOut(
  frame: SequenceFrame,
  rest: SequenceNode[],
): { part: { label: string; body: SequenceNode[] }; taken: SequenceNode[] }[] {
  // Chaque appel d'en face va dans la première branche qui le contient.
  const parts = frame.parts.map((part) => {
    const own = part.body.flatMap(reach);
    const taken: SequenceNode[] = [];

    for (let value = 0; value < rest.length;)
      if (common(own, reach(rest[value]))) taken.push(...rest.splice(value, 1));
      else value++;

    return { part, taken };
  });

  parts.at(-1)!.taken.push(...rest);

  return parts;
}

function commonLengths(first: SequenceNode[], second: SequenceNode[]): Int32Array<ArrayBuffer>[] {
  const lengths = Array.from({ length: first.length + 1 }, () => new Int32Array(second.length + 1));

  for (let index = first.length - 1; index >= 0; index--)
    for (let rightIndex = second.length - 1; rightIndex >= 0; rightIndex--)
      lengths[index][rightIndex] = alike(first[index], second[rightIndex])
        ? lengths[index + 1][rightIndex + 1] + 1
        : Math.max(lengths[index + 1][rightIndex], lengths[index][rightIndex + 1]);

  return lengths;
}

/** Les appels qui suivaient le `if` et que l'autre version range dans une branche. */
function movedFrom(nodes: SequenceNode[], others: SequenceNode[], known: string[]): SequenceNode[] {
  const end = nodes.findIndex(
    (node) => !common(known, reach(node)) || others.some((other) => alike(node, other)),
  );

  return end < 0 ? nodes : nodes.slice(0, end);
}
