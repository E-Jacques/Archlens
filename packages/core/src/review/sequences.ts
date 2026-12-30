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
  let id = 0;

  const all = (n: SeqNode, status?: Status): StepNode =>
    isFrame(n)
      ? {
          id: id++,
          frame: n.frame,
          status,
          parts: n.parts.map((p) => ({
            id: id++,
            label: p.label,
            status,
            body: p.body.map((x) => all(x, status)),
          })),
        }
      : step(
          n,
          status,
          n.body.map((x) => all(x, status)),
        );

  const step = (
    c: SeqCall,
    status: Status | undefined,
    body: StepNode[],
    was?: Step['was'],
    inside?: boolean,
  ): Step => ({
    id: id++,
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
  });

  /** Aligne deux suites d'appels, puis cherche ce qui a été mis dans une condition ou en est sorti. */
  const merge = (a: SeqNode[], b: SeqNode[]): StepNode[] => {
    const t = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1));

    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        t[i][j] = alike(a[i], b[j]) ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    const out: StepNode[] = [];
    let [i, j] = [0, 0];
    let [x, y]: SeqNode[][] = [[], []];

    const flush = () => {
      if (x.length || y.length) out.push(...gap(x, y));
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

        out.push(pair(o, n, had, has));
      } else if (t[i + 1][j] >= t[i][j + 1]) x.push(a[i++]);
      else y.push(b[j++]);
    }

    x.push(...a.slice(i));
    y.push(...b.slice(j));
    flush();

    return out;
  };

  const gap = (a: SeqNode[], b: SeqNode[]): StepNode[] => {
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

      // Chaque appel d'en face va dans la première branche qui le contient.
      const parts = f.parts.map((p) => {
        const own = p.body.flatMap(reach);
        const taken: SeqNode[] = [];

        for (let q = 0; q < rest.length;)
          if (common(own, reach(rest[q]))) taken.push(...rest.splice(q, 1));
          else q++;

        return { p, taken };
      });

      parts.at(-1)!.taken.push(...rest);
      const join = (x: SeqNode[], y: SeqNode[]) => (status === 'ajouté' ? merge(x, y) : merge(y, x));

      return [
        ...join(other.slice(0, lo), mine.slice(0, k)),
        {
          id: id++,
          frame: f.frame,
          status,
          parts: parts.map(({ p, taken }) => ({
            id: id++,
            label: p.label,
            status,
            body: join(taken, p.body),
          })),
        },
        ...join(other.slice(hi + 1), mine.slice(k + 1)),
      ];
    }

    return [...a.map((n) => all(n, 'retiré')), ...b.map((n) => all(n, 'ajouté'))];
  };

  const pair = (a: SeqNode, b: SeqNode, had: SeqNode[] = [], has: SeqNode[] = []): StepNode => {
    if (!isFrame(a) || !isFrame(b)) return both(a as SeqCall, b as SeqCall);
    const left = [...a.parts];
    const frame: Frame = { id: id++, frame: b.frame, parts: [] };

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
              id: id++,
              label: p.label,
              ...(o.label === p.label ? {} : { was: o.label, status: 'modifié' as const }),
              body: merge(o.body, p.body),
            }
          : { id: id++, label: p.label, status: 'ajouté', body: merge(had.splice(0), p.body) },
      );
    });

    for (const o of left)
      frame.parts.push({ id: id++, label: o.label, status: 'retiré', body: merge(o.body, has.splice(0)) });
    if (frame.parts.some((p) => p.status)) frame.status = 'modifié';

    return frame;
  };

  const both = (a: SeqCall, b: SeqCall): Step => {
    const moved = a.sig !== b.sig || a.text !== b.text || (a.ret ?? '') !== (b.ret ?? '');

    return step(
      b,
      moved ? 'modifié' : undefined,
      merge(a.body, b.body),
      moved ? { text: a.text, sig: a.sig, ret: a.ret } : undefined,
      a.code !== b.code,
    );
  };

  const plain = (q: Sequence, status?: Status): SequenceView => {
    id = 0;

    return {
      key: q.key,
      label: q.label,
      kind: q.kind,
      tech: q.tech,
      project: q.project,
      status,
      lanes: q.lanes.map((l) => ({ ...l })),
      from: q.from,
      call: all(q.call, status) as Step,
      cut: q.cut,
    };
  };

  if (!r) return pick(head).map((q) => plain(q));

  // ---- Une classe ou un fichier déplacé reste le même participant.
  const types = new Map(r.types.filter((t) => t.old).map((t) => [t.old!.id, t.type.id]));
  const files = new Map(r.files.filter((f) => f.from).map((f) => [f.from!, f.path]));

  const now = (l: string) =>
    l.startsWith('t:')
      ? `t:${types.get(l.slice(2)) ?? l.slice(2)}`
      : l.startsWith('f:')
        ? `f:${files.get(l.slice(2)) ?? l.slice(2)}`
        : l;

  const rename = (n: SeqNode): SeqNode =>
    isFrame(n)
      ? { ...n, parts: n.parts.map((p) => ({ ...p, body: p.body.map(rename) })) }
      : {
          ...n,
          to: now(n.to),
          decl: n.decl && (types.get(n.decl) ?? files.get(n.decl) ?? n.decl),
          body: n.body.map(rename),
        };

  const old = pick(r.base).map((q): Sequence => ({
    ...q,
    lanes: q.lanes.map((l) => ({ ...l, id: now(l.id) })),
    call: rename(q.call) as SeqCall,
  }));

  const present = (s: Snapshot, to: (id: string) => string) =>
    new Set([...s.types.map((t) => to(`t:${t.id}`)), ...s.files.map((f) => to(`f:${f.path}`))]);

  const same = (l: string) => l;
  const [before, after] = [present(r.base, now), present(head, same)];

  /** Empreintes de chaque méthode, pour savoir si un appel nouveau vise une méthode nouvelle. */
  const codes = (s: Snapshot, base: boolean) => {
    const m = new Map<string, Set<string | undefined>>();
    const put = (k: string, c?: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(c);

    for (const t of s.types)
      for (const f of t.methods) put(`${base ? (types.get(t.id) ?? t.id) : t.id}|${f.name}`, f.code);
    for (const f of s.files)
      for (const x of f.functions) put(`${base ? (files.get(f.path) ?? f.path) : f.path}|${x.name}`, x.code);

    return m;
  };

  const [oldCodes, newCodes] = [codes(r.base, true), codes(head, false)];

  const compare = (a: Sequence, b: Sequence): SequenceView => {
    id = 0;
    const call = both(a.call, b.call);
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

    scan(b.call, oldCodes);
    scan(a.call, newCodes);

    const inner = (n: StepNode): void => {
      if ('frame' in n) {
        n.parts.forEach((p) => p.body.forEach(inner));

        return;
      }

      if (n.inside) hot.add(n.to);
      n.body.forEach(inner);
    };

    inner(call);
    const known = new Set(b.lanes.map((l) => l.id));
    const here = new Set(a.lanes.map((l) => l.id));

    const lanes = [...b.lanes, ...a.lanes.filter((l) => !known.has(l.id))].map((l): LaneView => {
      const real = l.kind === 'classe' || l.kind === 'fichier';

      const status: Status | undefined = real
        ? !before.has(l.id)
          ? 'ajouté'
          : !after.has(l.id)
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
  };

  /** Une séquence qui n'existe que d'un côté : ses flèches ont une couleur, ses participants gardent la leur. */
  const alone = (q: Sequence, status: 'ajouté' | 'retiré'): SequenceView => {
    const v = plain(q, status);
    const other = status === 'ajouté' ? before : after;
    const others = status === 'ajouté' ? oldCodes : newCodes;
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
  };

  const rest = new Map(old.map((q) => [q.key, q]));
  const out: SequenceView[] = [];
  const fresh: Sequence[] = [];

  for (const q of pick(head)) {
    const o = rest.get(q.key);

    if (o) {
      rest.delete(q.key);
      out.push(compare(o, q));
    } else fresh.push(q);
  }

  // Une route qui change d'adresse garde son gestionnaire : c'est la même séquence.
  for (const q of fresh) {
    const o = [...rest.values()].find(
      (x) => x.kind === q.kind && x.call.name && callKey(x.call) === callKey(q.call),
    );

    if (o) {
      rest.delete(o.key);
      out.push(compare(o, q));
    } else out.push(alone(q, 'ajouté'));
  }

  for (const o of rest.values()) out.push(alone(o, 'retiré'));

  return out.sort((a, b) => a.project.localeCompare(b.project) || a.label.localeCompare(b.label));
}
