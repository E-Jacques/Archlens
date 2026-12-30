import type { Lane, Loc, SeqCall, SeqFrame, SeqNode, Sequence, Snapshot } from '../model.ts';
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
  at: Loc;
  def?: Loc;
  /** La suite : séquence de la route appelée, ou écran ouvert. */
  next?: string;
  body: StepNode[];
}
export interface Frame {
  id: number;
  frame: SeqFrame['frame'];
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

const isFrame = (n: SeqNode): n is SeqFrame => 'frame' in n;
const callKey = (c: SeqCall) => `${c.to}|${c.name}`;

/** Appels directement contenus, sans entrer dans ce qu'ils font. */
const reach = (n: SeqNode): string[] =>
  isFrame(n) ? n.parts.flatMap((p) => p.body.flatMap(reach)) : [callKey(n)];

const common = (a: string[], b: string[]) => {
  const s = new Set(a);

  return b.some((x) => s.has(x));
};

const alike = (a: SeqNode, b: SeqNode): boolean => {
  if (isFrame(a) !== isFrame(b)) return false;
  if (!isFrame(a)) return callKey(a) === callKey(b as SeqCall);
  const f = b as SeqFrame;

  return (
    a.frame === f.frame &&
    (common(reach(a), reach(f)) || a.parts.some((p) => f.parts.some((q) => q.label === p.label)))
  );
};

const partner = (p: SeqFrame['parts'][number], xs: SeqFrame['parts']) =>
  xs.some((q) => q.label === p.label || common(q.body.flatMap(reach), p.body.flatMap(reach)));

/** Toutes les séquences, comparées à la base quand il y en a une. `pick` : lesquelles. */
export function sequenceViews(
  head: Snapshot,
  r?: Review,
  pick: (s: Snapshot) => Sequence[] = (s) => s.sequences,
): SequenceView[] {
  return new SequenceComparer(head, pick).run(r);
}

interface ComparedLanesInput {
  before: Sequence;
  after: Sequence;
  known: Set<string>;
  hot: Set<string>;
  here: Set<string>;
}

class SequenceComparer {
  private readonly pick: (s: Snapshot) => Sequence[];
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

  constructor(head: Snapshot, pick: (s: Snapshot) => Sequence[] = (s) => s.sequences) {
    this.pick = pick;
    this.head = head;
  }

  run(r?: Review): SequenceView[] {
    if (!r) return this.pick(this.head).map((q) => this.plain(q));

    this.types = new Map(r.types.filter((t) => t.old).map((t) => [t.old!.id, t.type.id]));

    this.files = new Map(r.files.filter((f) => f.from).map((f) => [f.from!, f.path]));

    const old = this.pick(r.base).map((q): Sequence => ({
      ...q,
      lanes: q.lanes.map((l) => ({ ...l, id: this.now(l.id) })),
      call: this.rename(q.call) as SeqCall,
    }));

    [this.before, this.after] = [this.present(r.base, this.now), this.present(this.head, this.same)];

    [this.oldCodes, this.newCodes] = [this.codes(r.base, true), this.codes(this.head, false)];

    this.rest = new Map(old.map((q) => [q.key, q]));

    this.pairSequences();

    return this.out.sort((a, b) => a.project.localeCompare(b.project) || a.label.localeCompare(b.label));
  }

  private readonly same = (l: string): string => l;

  private readonly rename = (n: SeqNode): SeqNode =>
    isFrame(n)
      ? { ...n, parts: n.parts.map((p) => ({ ...p, body: p.body.map(this.rename) })) }
      : {
          ...n,
          to: this.now(n.to),
          decl: n.decl && (this.types.get(n.decl) ?? this.files.get(n.decl) ?? n.decl),
          body: n.body.map(this.rename),
        };

  private readonly now = (l: string): string =>
    l.startsWith('t:')
      ? `t:${this.types.get(l.slice(2)) ?? l.slice(2)}`
      : l.startsWith('f:')
        ? `f:${this.files.get(l.slice(2)) ?? l.slice(2)}`
        : l;

  private pairSequences(): void {
    for (const q of this.pick(this.head)) {
      const o = this.rest.get(q.key);

      if (o) {
        this.rest.delete(q.key);
        this.out.push(this.compare(o, q));
      } else this.fresh.push(q);
    }

    // Une route qui change d'adresse garde son gestionnaire : c'est la même séquence.
    for (const q of this.fresh) {
      const o = [...this.rest.values()].find(
        (x) => x.kind === q.kind && x.call.name && callKey(x.call) === callKey(q.call),
      );

      if (o) {
        this.rest.delete(o.key);
        this.out.push(this.compare(o, q));
      } else this.out.push(this.alone(q, 'ajouté'));
    }

    for (const o of this.rest.values()) this.out.push(this.alone(o, 'retiré'));
  }

  private all(n: SeqNode, status?: Status): StepNode {
    return isFrame(n)
      ? {
          id: this.id++,
          frame: n.frame,
          status,
          parts: n.parts.map((p) => ({
            id: this.id++,
            label: p.label,
            status,
            body: p.body.map((x) => this.all(x, status)),
          })),
        }
      : this.step(
          n,
          status,
          n.body.map((x) => this.all(x, status)),
        );
  }

  private step(
    c: SeqCall,
    status: Status | undefined,
    body: StepNode[],
    was?: Step['was'],
    inside?: boolean,
  ): Step {
    return {
      id: this.id++,
      to: c.to,
      text: c.text,
      sig: c.sig,
      ret: c.ret,
      ...(c.async ? { async: true } : {}),
      status,
      was,
      inside: inside || undefined,
      at: c.at,
      def: c.def,
      ...(c.next ? { next: c.next } : {}),
      body,
    };
  }

  /** Aligne deux suites d'appels, puis cherche ce qui a été mis dans une condition ou en est sorti. */
  private merge(a: SeqNode[], b: SeqNode[]): StepNode[] {
    const t = commonLengths(a, b);
    const out: StepNode[] = [];
    let [i, j] = [0, 0];
    let [x, y]: SeqNode[][] = [[], []];

    const flush = () => {
      if (x.length || y.length) out.push(...this.gap(x, y));
      x = [];
      y = [];
    };

    while (i < a.length && j < b.length) {
      if (alike(a[i], b[j]) && t[i][j] === t[i + 1][j + 1] + 1) {
        flush();
        const [o, n] = [a[i++], b[j++]];
        // Une branche nouvelle peut reprendre ce qui suivait le `if` : ces appels ne changent pas, ils changent de place.
        const [had, has]: SeqNode[][] = [[], []];

        if (isFrame(o) && isFrame(n)) {
          const fresh = n.parts.filter((p) => !partner(p, o.parts)).flatMap((p) => p.body.flatMap(reach));
          const lost = o.parts.filter((p) => !partner(p, n.parts)).flatMap((p) => p.body.flatMap(reach));

          while (i < a.length && common(fresh, reach(a[i])) && !b.slice(j).some((q) => alike(a[i], q)))
            had.push(a[i++]);
          while (j < b.length && common(lost, reach(b[j])) && !a.slice(i).some((q) => alike(q, b[j])))
            has.push(b[j++]);
        }

        out.push(this.pair(o, n, had, has));
      } else if (t[i + 1][j] >= t[i][j + 1]) x.push(a[i++]);
      else y.push(b[j++]);
    }

    x.push(...a.slice(i));
    y.push(...b.slice(j));
    flush();

    return out;
  }

  private gap(a: SeqNode[], b: SeqNode[]): StepNode[] {
    for (const [mine, other, status] of [
      [b, a, 'ajouté'],
      [a, b, 'retiré'],
    ] as const) {
      const k = mine.findIndex((n) => isFrame(n) && common(reach(n), other.flatMap(reach)));

      if (k < 0) continue;
      const f = mine[k] as SeqFrame;
      const keys = reach(f);

      const [lo, hi] = [
        other.findIndex((n) => common(keys, reach(n))),
        other.findLastIndex((n) => common(keys, reach(n))),
      ];

      const rest = other.slice(lo, hi + 1);

      const parts = shareOut(f, rest);

      const join = (x: SeqNode[], y: SeqNode[]) =>
        status === 'ajouté' ? this.merge(x, y) : this.merge(y, x);

      return [
        ...join(other.slice(0, lo), mine.slice(0, k)),
        {
          id: this.id++,
          frame: f.frame,
          status,
          parts: parts.map(({ part: p, taken }) => ({
            id: this.id++,
            label: p.label,
            status,
            body: join(taken, p.body),
          })),
        },
        ...join(other.slice(hi + 1), mine.slice(k + 1)),
      ];
    }

    return [...a.map((n) => this.all(n, 'retiré')), ...b.map((n) => this.all(n, 'ajouté'))];
  }

  private pair(a: SeqNode, b: SeqNode, had: SeqNode[] = [], has: SeqNode[] = []): StepNode {
    if (!isFrame(a) || !isFrame(b)) return this.both(a as SeqCall, b as SeqCall);
    const left = [...a.parts];
    const frame: Frame = { id: this.id++, frame: b.frame, parts: [] };

    const found = b.parts.map((p) => {
      const k = left.findIndex((q) => q.label === p.label);

      return k < 0 ? undefined : left.splice(k, 1)[0];
    });

    b.parts.forEach((p, k) => {
      if (!found[k]) {
        const q = left.findIndex((o) => common(o.body.flatMap(reach), p.body.flatMap(reach)));

        if (q >= 0) found[k] = left.splice(q, 1)[0];
      }
    });

    b.parts.forEach((p, k) => {
      const o = found[k];

      frame.parts.push(
        o
          ? {
              id: this.id++,
              label: p.label,
              ...(o.label === p.label ? {} : { was: o.label, status: 'modifié' as const }),
              body: this.merge(o.body, p.body),
            }
          : { id: this.id++, label: p.label, status: 'ajouté', body: this.merge(had.splice(0), p.body) },
      );
    });

    for (const o of left)
      frame.parts.push({
        id: this.id++,
        label: o.label,
        status: 'retiré',
        body: this.merge(o.body, has.splice(0)),
      });
    if (frame.parts.some((p) => p.status)) frame.status = 'modifié';

    return frame;
  }

  private both(a: SeqCall, b: SeqCall): Step {
    const moved = a.sig !== b.sig || a.text !== b.text || (a.ret ?? '') !== (b.ret ?? '');

    return this.step(
      b,
      moved ? 'modifié' : undefined,
      this.merge(a.body, b.body),
      moved ? { text: a.text, sig: a.sig, ret: a.ret } : undefined,
      a.code !== b.code,
    );
  }

  private plain(q: Sequence, status?: Status): SequenceView {
    this.id = 0;

    return {
      key: q.key,
      label: q.label,
      kind: q.kind,
      tech: q.tech,
      project: q.project,
      status,
      lanes: q.lanes.map((l) => ({ ...l })),
      from: q.from,
      call: this.all(q.call, status) as Step,
      cut: q.cut,
    };
  }

  private present(s: Snapshot, to: (id: string) => string): Set<string> {
    return new Set([...s.types.map((t) => to(`t:${t.id}`)), ...s.files.map((f) => to(`f:${f.path}`))]);
  }

  /** Empreintes de chaque méthode, pour savoir si un appel nouveau vise une méthode nouvelle. */
  private codes(s: Snapshot, base: boolean): Map<string, Set<string | undefined>> {
    const m = new Map<string, Set<string | undefined>>();
    const put = (k: string, c?: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(c);

    for (const t of s.types)
      for (const f of t.methods) put(`${base ? (this.types.get(t.id) ?? t.id) : t.id}|${f.name}`, f.code);
    for (const f of s.files)
      for (const x of f.functions)
        put(`${base ? (this.files.get(f.path) ?? f.path) : f.path}|${x.name}`, x.code);

    return m;
  }

  private compare(a: Sequence, b: Sequence): SequenceView {
    this.id = 0;
    const call = this.both(a.call, b.call);
    const hot = this.changedLanes(b, a, call);
    const known = new Set(b.lanes.map((l) => l.id));
    const here = new Set(a.lanes.map((l) => l.id));

    const lanes = this.comparedLanes({ before: b, after: a, known, hot, here });

    const touched = (n: StepNode): boolean =>
      !!n.status ||
      ('frame' in n
        ? n.parts.some((p) => !!p.status || p.body.some(touched))
        : !!n.inside || n.body.some(touched));

    return {
      key: b.key,
      label: b.label,
      was: a.label === b.label ? undefined : a.label,
      kind: b.kind,
      tech: b.tech,
      project: b.project,
      status: touched(call) ? 'modifié' : undefined,
      lanes,
      from: b.from,
      call,
      cut: a.cut || b.cut,
    };
  }

  private changedLanes(b: Sequence, a: Sequence, call: Step): Set<string> {
    // Un participant est modifié si une méthode qui joue ici a changé, pas si sa classe a bougé ailleurs.
    const hot = new Set<string>();

    const scan = (n: SeqNode, others: Map<string, Set<string | undefined>>): void => {
      if (isFrame(n)) {
        n.parts.forEach((p) => p.body.forEach((x) => scan(x, others)));

        return;
      }

      if (n.decl && !others.get(`${n.decl}|${n.name}`)?.has(n.own)) hot.add(n.to);
      n.body.forEach((x) => scan(x, others));
    };

    scan(b.call, this.oldCodes);
    scan(a.call, this.newCodes);

    const inner = (n: StepNode): void => {
      if ('frame' in n) {
        n.parts.forEach((p) => p.body.forEach(inner));

        return;
      }

      if (n.inside) hot.add(n.to);
      n.body.forEach(inner);
    };

    inner(call);

    return hot;
  }

  private comparedLanes({ before: b, after: a, known, hot, here }: ComparedLanesInput): LaneView[] {
    const lanes = [...b.lanes, ...a.lanes.filter((l) => !known.has(l.id))].map((l): LaneView => {
      const real = l.kind === 'classe' || l.kind === 'fichier';

      const status: Status | undefined = real
        ? !this.before.has(l.id)
          ? 'ajouté'
          : !this.after.has(l.id)
            ? 'retiré'
            : hot.has(l.id)
              ? 'modifié'
              : undefined
        : l.kind === 'acteur'
          ? undefined
          : !here.has(l.id)
            ? 'ajouté'
            : !known.has(l.id)
              ? 'retiré'
              : undefined;

      return { ...l, status };
    });

    return lanes;
  }

  /** Une séquence qui n'existe que d'un côté : ses flèches ont une couleur, ses participants gardent la leur. */
  private alone(q: Sequence, status: 'ajouté' | 'retiré'): SequenceView {
    const v = this.plain(q, status);
    const other = status === 'ajouté' ? this.before : this.after;
    const others = status === 'ajouté' ? this.oldCodes : this.newCodes;
    const hot = new Set<string>();

    const scan = (n: SeqNode): void => {
      if (isFrame(n)) {
        n.parts.forEach((p) => p.body.forEach(scan));

        return;
      }

      if (n.decl && !others.get(`${n.decl}|${n.name}`)?.has(n.own)) hot.add(n.to);
      n.body.forEach(scan);
    };

    scan(q.call);
    for (const l of v.lanes)
      l.status =
        l.kind === 'acteur'
          ? undefined
          : l.kind === 'dehors' || !other.has(l.id)
            ? status
            : hot.has(l.id)
              ? 'modifié'
              : undefined;

    return v;
  }
}

function shareOut(
  f: SeqFrame,
  rest: SeqNode[],
): { part: { label: string; body: SeqNode[] }; taken: SeqNode[] }[] {
  // Chaque appel d'en face va dans la première branche qui le contient.
  const parts = f.parts.map((part) => {
    const own = part.body.flatMap(reach);
    const taken: SeqNode[] = [];

    for (let q = 0; q < rest.length;)
      if (common(own, reach(rest[q]))) taken.push(...rest.splice(q, 1));
      else q++;

    return { part, taken };
  });

  parts.at(-1)!.taken.push(...rest);

  return parts;
}

function commonLengths(a: SeqNode[], b: SeqNode[]): Int32Array<ArrayBuffer>[] {
  const t = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1));

  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      t[i][j] = alike(a[i], b[j]) ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);

  return t;
}
