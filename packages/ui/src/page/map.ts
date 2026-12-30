// Carte du dépôt : un bloc par module, un plateau par système. Même plan au sol pour les deux affichages.
import { g } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Pad, type Point } from '../lib/nav.ts';
import { n, uniq } from '../lib/text.ts';
import { byId, nice, projects, R, SEV, V } from './data.ts';

const NAME_SEPARATOR = /::|[./]/;
const QUOTED_NAME = /« ([^»]+) »/;
const WORD_BREAK = /[-/. ]/g;

export const code = V.projects.filter((p) => p.files);
export const nets = V.links.filter((l) => l.kind !== 'library' && l.from !== l.to);
export const systems = byId(V.systems);
export const systemOf = new Map(V.systems.flatMap((s) => s.modules.map((m) => [m, s.id])));
export const pname = (id: string): string => projects.get(id)?.name ?? id;
export const touched = new Set(R ? R.delta.modules.filter((m) => m.status).map((m) => m.id) : []);
export const statusOf = (id: string): string | undefined =>
  R ? (projects.get(id)?.status ?? (touched.has(id) ? 'modifié' : undefined)) : undefined;
export const LARGE = code.length > 14;
export const last = (s: string): string => s.split(NAME_SEPARATOR).filter(Boolean).pop() ?? s;

export const stackOf = (ids: string[]): string => {
  const ps = ids.map((i) => projects.get(i)!);

  return uniq([
    ...ps.flatMap((p) => p.langs),
    ...ps.map((p) => (p.nx ? 'nx' : p.build)).filter((b) => b !== 'aucun'),
  ])
    .map(nice)
    .join(', ');
};

// ---------------------------------------------------------------- Ce que la carte montre
export const REF_RULES: Record<string, string> = {
  'FRONTIERE-NX': 'interdit par Nx',
  'REGLE-INTERDITE': 'interdit',
  'CYCLE-MODULES': 'cycle',
  'REF-NON-DECLAREE': 'non déclarée',
  'REF-INUTILISEE': 'inutile',
  'COUCHE-INVERSEE': 'couche inversée',
  'NOUVELLE-DEPENDANCE': 'nouvelle',
};
/** Un signe posé sur un module (`at`), ou tendu entre deux (`from`, `to`). `f` : rang du constat. */
export type Mark = { f: number; text: string } & (
  | { kind: 'pill' | 'ask' | 'ring'; at: string; from?: undefined; to?: undefined }
  | { kind: 'broken' | 'ref' | 'net'; from: string; to: string; at?: undefined }
);
/** Une interface retirée alors que des modules s'en servent : un lien coupé par module. */
function brokenMarks(i: number, ms: string[]): Mark[] {
  const gone = R!.interfaces.filter(
    (x) => x.status === 'supprimée' && x.breaking && ms.includes(x.projectId),
  );

  const to = gone[0]?.projectId;
  const msg = gone[0]?.kind === 'message';
  const froms = ms.filter((m) => m !== to && gone.some((x) => x.consumers.includes(pname(m))));

  return froms.map((from, j) => ({
    f: i,
    kind: 'broken',
    from: msg ? to! : from,
    to: msg ? from : to!,
    text: j
      ? ''
      : `${gone.length} ${msg ? 'message' : 'route'}${gone.length > 1 ? 's' : ''} ${msg ? 'perdu' : 'coupée'}${gone.length > 1 ? 's' : ''}`,
  }));
}

/** Une référence en faute : un lien par couple de modules. */
function refMarksOf(i: number, ms: string[], label: string): Mark[] {
  const refs = V.refs.filter(
    (r) =>
      r.uses + r.declared.length && r.status !== 'structurelle' && ms.includes(r.from) && ms.includes(r.to),
  );

  return refs.map((r, j) => ({
    f: i,
    kind: 'ref',
    from: r.from,
    to: r.to,
    text: j ? '' : label,
  }));
}

/** Traduit chaque constat en signes posés sur la carte. */
export const marks = V.findings.flatMap((f, i): Mark[] => {
  const ms = f.modules.filter((m) => systemOf.has(m));

  if (!ms.length || SEV.indexOf(f.severity) > 2) return [];
  const pill = (text: string): Mark[] => [{ f: i, kind: 'pill', at: ms[0], text }];

  if (f.rule === 'INTERFACE-SUPPRIMEE') {
    const cuts = brokenMarks(i, ms);

    if (cuts.length) return cuts;
  }

  if (REF_RULES[f.rule]) {
    const refs = refMarksOf(i, ms, REF_RULES[f.rule]);

    if (refs.length) return refs;
  }

  if (f.rule === 'CANAL-SANS-EMETTEUR' || f.rule === 'CANAL-SANS-ABONNE')
    return [{ f: i, kind: 'ask', at: ms[0], text: `${QUOTED_NAME.exec(f.title)?.[1] ?? 'canal'} ?` }];

  if (f.rule === 'CYCLE-PACKAGES') {
    const p = f.title.split(' : ').pop()!.split(' ↔ ').map(last);

    return [
      { f: i, kind: 'ring', at: ms[0], text: p.length > 2 ? `cycle, ${p.length} packages` : p.join(' ↔ ') },
    ];
  }

  if (f.rule === 'DOUBLON') return pill(`${f.title.split(' ')[0]} × 2`);
  if (f.rule === 'CONTRAT-MODIFIE' && ms.length > 1)
    return nets
      .filter((l) => ms.includes(l.from) && ms.includes(l.to))
      .slice(0, 1)
      .map((l): Mark => ({ f: i, kind: 'net', from: l.from, to: l.to, text: 'contrat modifié' }))
      .concat(pill('contrat modifié'))
      .slice(0, 1);

  return pill(f.label);
});
/** Texte d'un échange : sa route, ses verbes sur une même route, ou leur nombre. */
function flowText(kind: string, labels: string[]): string {
  if (labels.length === 1) return labels[0];
  const paths = uniq(labels.map((l) => l.split(' ').slice(1).join(' ')));

  if (kind === 'http' && paths.length === 1)
    return `${labels.map((l) => l.split(' ')[0]).join(', ')} ${paths[0]}`;

  return `${labels.length} ${kind === 'grpc' ? 'appels gRPC' : 'routes'}`;
}

/** Échanges réseau regroupés : une étiquette par route ou canal, plusieurs arrivées possibles. */
export const flows = groupFlows();

function groupFlows() {
  const m = new Map<
    string,
    { from: string; kind: string; to: Set<string>; labels: Set<string>; key: string }
  >();

  for (const l of nets) {
    const k = l.kind === 'message' ? `m|${l.from}|${l.label}` : `${l.kind}|${l.from}|${l.to}`;

    const x =
      m.get(k) ??
      m
        .set(k, {
          from: l.from,
          kind: l.kind,
          to: new Set(),
          labels: new Set(),
          key: l.kind === 'message' ? `m|${l.label}` : `s|${l.target}`,
        })
        .get(k)!;

    x.to.add(l.to);
    x.labels.add(l.label);
  }

  return [...m.values()].map((x) => {
    const text = flowText(x.kind, [...x.labels]);

    return { ...x, to: [...x.to], text: text.length > 30 ? `${text.slice(0, 29)}…` : text };
  });
}
export const roads = V.refs.filter((r) => r.uses && systemOf.has(r.from) && systemOf.has(r.to));
export const neighbours = (id: string): Set<string> =>
  new Set([
    id,
    ...[...roads, ...nets].flatMap((l) => (l.from === id ? [l.to] : l.to === id ? [l.from] : [])),
    ...marks.filter((m) => m.from === id || m.to === id).flatMap((m) => [m.from!, m.to!]),
  ]);

// ---------------------------------------------------------------- Plan au sol, en cases
/** Hauteur d'un bloc selon ses lignes de code. En racine carrée : un très gros module n'écrase pas tous les autres. */
const [FLAT, PEAK] = [14, 240];
const most = Math.max(1, ...code.map((p) => p.lines));

export const heightOf = (id: string): number =>
  FLAT + (PEAK - FLAT) * Math.sqrt((projects.get(id)?.lines ?? 0) / most);
/**
 * Place les modules sur leur plateau et les plateaux entre eux. Les plus gros vont au fond, pour ne rien cacher ;
 * à profondeur égale, ceux qui se parlent se rapprochent.
 */
type Tie = [string, string, number];
/** Un plateau : ses modules rangés sur `w` × `h` cases. */
interface Tray {
  id: string;
  ids: string[];
  w: number;
  h: number;
  c: number;
  top: number;
}
type Placed = Tray & { u: number; v: number };
/** Où va chaque module, et chaque plateau. */
interface GroundPlan {
  at: Map<string, { u: number; v: number }>;
  plates: Placed[];
}

function groundPlan(): GroundPlan {
  const weight = new Map<string, number>();

  const tie = (a: string, b: string, w: number) => {
    if (a === b || !systemOf.has(a) || !systemOf.has(b)) return;
    const k = a < b ? `${a}\n${b}` : `${b}\n${a}`;

    weight.set(k, (weight.get(k) ?? 0) + w);
  };

  roads.forEach((r) => tie(r.from, r.to, 2));
  nets.forEach((l) => tie(l.from, l.to, 1));
  marks.forEach((m) => m.to && tie(m.from, m.to, 1));
  const ties = [...weight].map(([k, w]) => [...k.split('\n'), w] as Tie);
  const of = new Map<string, Tie[]>();

  ties.forEach((t) => {
    for (const x of [t[0], t[1]]) (of.get(x) ?? of.set(x, []).get(x)!).push(t);
  });

  const at = new Map<string, { u: number; v: number }>();

  const len = (ts: Tie[]) =>
    ts.reduce((s, [a, b, w]) => {
      const [p, q] = [at.get(a), at.get(b)];

      return p && q ? s + w * Math.hypot(p.u - q.u, p.v - q.v) ** 1.3 : s;
    }, 0);

  /** Échange les modules posés à la même profondeur : la taille décide du reste. */
  const swap = (ids: string[]) => {
    for (let round = 0, moved = true; moved && round < 12; round++) {
      moved = false;

      for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++) {
          const [a, b] = [ids[i], ids[j]];

          if (Math.abs(at.get(a)!.u + at.get(a)!.v - at.get(b)!.u - at.get(b)!.v) > 1e-6) continue;
          const ts = [...(of.get(a) ?? []), ...(of.get(b) ?? [])];
          const [p, q, before] = [at.get(a)!, at.get(b)!, len(ts)];

          at.set(a, q);
          at.set(b, p);

          if (len(ts) < before - 1e-6) moved = true;
          else {
            at.set(a, p);
            at.set(b, q);
          }
        }
    }
  };

  const boxes = V.systems.map((s): Tray => {
    const c = s.modules.length;
    const w = c <= 3 ? c : c === 4 ? 2 : Math.ceil(Math.sqrt(c * 1.3));

    return {
      id: s.id,
      ids: s.modules,
      w,
      h: Math.ceil(c / w),
      c,
      top: Math.max(0, ...s.modules.map(heightOf)),
    };
  });

  // Du plus gros au plus petit, sur les cases du fond vers l'avant.
  for (const b of boxes) {
    const deep = (i: number) => (i % b.w) + Math.floor(i / b.w);
    const ids: string[] = [];
    const big = [...b.ids].sort((x, y) => heightOf(y) - heightOf(x));

    b.ids
      .map((_, i) => i)
      .sort((i, j) => deep(i) - deep(j) || i - j)
      .forEach((i, k) => {
        ids[i] = big[k];
      });

    b.ids = ids;
  }

  /** Profondeur moyenne des blocs posés, les plus hauts comptant le plus. */
  const depth = () => {
    let [sum, all] = [0, 0];

    for (const [m, p] of at) {
      const z = heightOf(m) ** 2;

      sum += z * (p.u + p.v);
      all += z;
    }

    return sum / (all || 1);
  };

  const GAP = 0.6;

  const seat = (b: Placed) =>
    b.ids.forEach((m, i) => at.set(m, { u: b.u + (i % b.w) + 0.5, v: b.v + Math.floor(i / b.w) + 0.5 }));

  const lay = (order: Tray[]) => {
    const done: Placed[] = [];

    at.clear();

    for (const o of order) {
      const spots = [
        [0, 0],
        ...done.flatMap((d) => [
          [d.u + d.w + GAP, d.v],
          [d.u, d.v + d.h + GAP],
          [0, d.v + d.h + GAP],
          [d.u + d.w + GAP, 0],
        ]),
      ];

      let best: (Placed & { cost: number }) | undefined;

      for (const [w, h] of o.c > 1 && o.c < 4
        ? [
            [o.w, o.h],
            [o.h, o.w],
          ]
        : [[o.w, o.h]])
        for (const [u, v] of spots) {
          if (
            done.some(
              (d) =>
                u < d.u + d.w + GAP - 1e-6 &&
                d.u < u + w + GAP - 1e-6 &&
                v < d.v + d.h + GAP - 1e-6 &&
                d.v < v + h + GAP - 1e-6,
            )
          )
            continue;
          const b = { ...o, u, v, w, h };

          seat(b);

          const [W, H] = [
            Math.max(u + w, ...done.map((d) => d.u + d.w)),
            Math.max(v + h, ...done.map((d) => d.v + d.h)),
          ];

          const cost = (W + H) * 3 + Math.abs(W - H * 1.25) * 1.5 + len(ties) * 0.35 + depth() * 4;

          if (!best || cost < best.cost - 1e-6) best = { ...b, cost };
        }

      seat(best!);
      done.push(best!);
    }

    return { done, cost: (done.at(-1) as Placed & { cost: number }).cost };
  };

  const perms = (xs: Tray[]): Tray[][] =>
    xs.length < 2
      ? [xs]
      : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

  const orders =
    boxes.length <= 5
      ? perms(boxes)
      : [[...boxes].sort((a, b) => b.c - a.c), [...boxes].sort((a, b) => b.top - a.top)];

  // L'ordre interne se règle d'abord seul, puis avec les voisins une fois les plateaux posés.
  boxes.forEach((b) => {
    seat({ ...b, u: 0, v: 0 });
    swap(b.ids);
    b.ids = [...b.ids].sort((x, y) => at.get(x)!.v - at.get(y)!.v || at.get(x)!.u - at.get(y)!.u);
    at.clear();
  });

  let best: ReturnType<typeof lay> | undefined;

  for (const o of orders) {
    const r = lay(o);

    if (!best || r.cost < best.cost - 1e-6) best = r;
  }

  at.clear();
  best?.done.forEach(seat);
  best?.done.forEach((b) => swap(b.ids));

  return { at, plates: best?.done ?? [] };
}

export const plan = groundPlan();

// ---------------------------------------------------------------- Rues : chemins à angles droits qui contournent les blocs
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Un point d'accroche : son côté (`d`), sa case, sa position, et son écart au milieu du côté. */
interface Door {
  d: number;
  i: number;
  j: number;
  x: number;
  y: number;
  off: number;
}

export function router(
  rects: Map<string, Rect>,
  bounds: Rect,
  step: number,
): (from: string, to: string) => Point[] | undefined {
  const [W, H] = [Math.ceil(bounds.w / step) + 1, Math.ceil(bounds.h / step) + 1];

  const cell = (x: number, y: number): Point => [
    Math.round((x - bounds.x) / step),
    Math.round((y - bounds.y) / step),
  ];

  const wall = new Uint8Array(W * H);
  const used = new Float32Array(W * H);
  const ports = new Map<string, number>();

  for (const r of rects.values()) {
    const [a, b] = cell(r.x, r.y);
    const [c, d] = cell(r.x + r.w, r.y + r.h);

    for (let j = Math.max(0, b - 1); j <= Math.min(H - 1, d + 1); j++)
      for (let i = Math.max(0, a - 1); i <= Math.min(W - 1, c + 1); i++)
        wall[j * W + i] = i >= a && i <= c && j >= b && j <= d ? 2 : Math.max(1, wall[j * W + i]);
  }

  const DIR = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];

  /** Points d'accroche sur les quatre côtés, juste hors du bloc. */
  const doors = (r: Rect) => {
    const out: Door[] = [];

    const side = (d: number, x: number, y: number, off: number) => {
      const [i, j] = cell(x, y);

      out.push({ d, i: i + DIR[d][0] * 2, j: j + DIR[d][1] * 2, x, y, off });
    };

    for (const o of [0, -1, 1]) {
      const [ox, oy] = [o * r.w * 0.26, o * r.h * 0.26];

      side(0, r.x + r.w, r.y + r.h / 2 + oy, Math.abs(o));
      side(2, r.x, r.y + r.h / 2 + oy, Math.abs(o));
      side(1, r.x + r.w / 2 + ox, r.y + r.h, Math.abs(o));
      side(3, r.x + r.w / 2 + ox, r.y, Math.abs(o));
    }

    return out.filter((p) => p.i >= 0 && p.j >= 0 && p.i < W && p.j < H);
  };

  // Tableaux réutilisés d'un chemin à l'autre ; `turn` dit quelles cases valent pour le chemin en cours.
  const cost = new Float64Array(W * H * 4);
  const from4 = new Int32Array(W * H * 4);
  const turnOf = new Int32Array(W * H * 4);
  let turn = 0;

  const best = {
    get: (k: number) => (turnOf[k] === turn ? cost[k] : undefined),
    set: (k: number, c: number) => {
      if (turnOf[k] !== turn) {
        turnOf[k] = turn;
        from4[k] = -1;
      }

      cost[k] = c;
    },
  };

  const prev = {
    get: (k: number) => (turnOf[k] === turn && from4[k] >= 0 ? from4[k] : undefined),
    set: (k: number, p: number) => {
      from4[k] = p;
    },
    has: (k: number) => turnOf[k] === turn && from4[k] >= 0,
  };

  return (from, to) => {
    turn++;
    const heap: [number, number][] = [];

    const push = (c: number, k: number) => {
      heap.push([c, k]);
      let i = heap.length - 1;

      while (i) {
        const p = (i - 1) >> 1;

        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };

    const pull = () => {
      const top = heap[0];
      const l = heap.pop()!;

      if (heap.length) {
        heap[0] = l;
        let i = 0;

        for (;;) {
          let c = 2 * i + 1;

          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
          if (heap[i][0] <= heap[c][0]) break;
          [heap[c], heap[i]] = [heap[i], heap[c]];
          i = c;
        }
      }

      return top;
    };

    const pk = (id: string, p: Door) => `${id}|${p.d}|${p.x}|${p.y}`;
    const starts = new Map<number, Door>();
    const ends = new Map<number, Door>();
    const fee = (id: string, p: Door) => p.off * 3 + (ports.get(pk(id, p)) ?? 0) * 60;
    const [ta, tb] = cell(rects.get(to)!.x, rects.get(to)!.y);
    const [tc, td] = cell(rects.get(to)!.x + rects.get(to)!.w, rects.get(to)!.y + rects.get(to)!.h);

    /** Ce qu'il reste au moins à parcourir : on cherche d'abord du côté de l'arrivée. */
    const left = (i: number, j: number) =>
      Math.max(0, ta - 2 - i, i - tc - 2) + Math.max(0, tb - 2 - j, j - td - 2);

    for (const p of doors(rects.get(from)!)) {
      const k = (p.j * W + p.i) * 4 + p.d;
      const c = fee(from, p);

      if (c < (best.get(k) ?? Infinity)) {
        best.set(k, c);
        starts.set(k, p);
        push(c + left(p.i, p.j), k);
      }
    }

    for (const p of doors(rects.get(to)!)) ends.set((p.j * W + p.i) * 4 + ((p.d + 2) % 4), p);
    let goal: { t: number; k: number; end: Door } | undefined;

    while (heap.length) {
      const [sum, k] = pull();

      if (k === -1) break;
      const d = k % 4;
      const n = (k - d) / 4;
      const i = n % W;
      const j = (n - i) / W;
      const c = best.get(k)!;

      if (sum > c + left(i, j) + 1e-6) continue;
      const end = ends.get(k);

      if (end) {
        const t = c + fee(to, end);

        if (t < (goal?.t ?? Infinity)) {
          goal = { t, k, end };
          push(t, -1);
        }
      }

      for (let e = 0; e < 4; e++) {
        if ((e + 2) % 4 === d) continue;
        const [x, y] = [i + DIR[e][0], j + DIR[e][1]];

        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const m = y * W + x;

        if (wall[m] === 2) continue;
        const nc = c + 1 + (e === d ? 0 : 7) + (wall[m] ? 4 : 0) + used[m];
        const nk = m * 4 + e;

        if (nc < (best.get(nk) ?? Infinity)) {
          best.set(nk, nc);
          prev.set(nk, k);
          push(nc + left(x, y), nk);
        }
      }
    }

    if (!goal) return;
    const cells: number[] = [];
    let k: number | undefined = goal.k;

    for (; k !== undefined; k = prev.get(k)) {
      cells.unshift(k);
      if (starts.has(k) && !prev.has(k)) break;
    }

    const s = starts.get(cells[0])!;

    ports.set(pk(from, s), 1 + (ports.get(pk(from, s)) ?? 0));
    ports.set(pk(to, goal.end), 1 + (ports.get(pk(to, goal.end)) ?? 0));

    for (const c of cells) {
      const n = Math.floor(c / 4);

      used[n] += 9;
      for (const o of [1, -1, W, -W]) if (n + o >= 0 && n + o < used.length) used[n + o] += 3;
    }

    const raw = cells.map((c): Point => {
      const n = Math.floor(c / 4);

      return [bounds.x + (n % W) * step, bounds.y + Math.floor(n / W) * step];
    });

    // Le premier et le dernier tronçon s'alignent sur leur porte, au pixel près.
    const pts = raw.filter(
      (p, i) =>
        !i ||
        i === raw.length - 1 ||
        (raw[i - 1][0] === p[0]) !== (raw[i + 1][0] === p[0]) ||
        (raw[i - 1][1] === p[1]) !== (raw[i + 1][1] === p[1]),
    );

    const snap = (i: number, o: number, port: Door) => {
      const ax = port.d % 2 ? 0 : 1;
      const v = ax ? port.y : port.x;
      const was = pts[i][ax];

      for (let q = i; pts[q] && pts[q][ax] === was; q += o) pts[q][ax] = v;
    };

    if (pts.length > 3) {
      snap(0, 1, s);
      snap(pts.length - 1, -1, goal.end);
    } else if (s.d % 2 === goal.end.d % 2) {
      const ax = s.d % 2 ? 0 : 1;
      const v = ax ? s.y : s.x;

      pts.forEach((p) => (p[ax] = v));
      goal.end = { ...goal.end, [ax ? 'y' : 'x']: v };
    } else {
      snap(0, 1, s);
      snap(pts.length - 1, -1, goal.end);
    }

    return ([[s.x, s.y], ...pts, [goal.end.x, goal.end.y]] as Point[]).filter(
      (p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1],
    );
  };
}

// ---------------------------------------------------------------- Dessin
export let ruler: CanvasRenderingContext2D | undefined;

export const textWidth = (t: string, size: number): number => {
  ruler ??= document.createElement('canvas').getContext('2d')!;
  ruler.font = `700 ${size}px "Albert Sans",sans-serif`;

  return ruler.measureText(t).width;
};

/** Choisit pour chaque étiquette la place où elle cache le moins de choses. */
export function placer() {
  const taken: (Rect & { k: number })[] = [];

  const hit = (a: Rect) =>
    taken.reduce(
      (s, b) =>
        s +
        b.k *
          Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
          Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)),
      0,
    );

  return {
    block: (x: number, y: number, w: number, h: number, k: number) => taken.push({ x, y, w, h, k }),
    put(spots: Point[], w: number, h: number, k: number) {
      let best!: Rect & { cx: number; cy: number; c: number };

      spots.forEach(([cx, cy], i) => {
        const b = { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy };
        const c = hit(b) + i * 40;

        if (!best || c < best.c) best = { ...b, c };
      });

      taken.push({ x: best.x - 5, y: best.y - 5, w: w + 10, h: h + 10, k });

      return best;
    },
  };
}

export const COS = Math.cos(Math.PI / 6);
export const poly = (pts: Point[], attrs: Record<string, unknown>) =>
  g('polygon', { points: pts.map((p) => p.map((x) => x.toFixed(1)).join()).join(' '), ...attrs });
export const press = (fn: (el: Element) => void) => ({
  tabindex: 0,
  role: 'button',
  onclick: (e: MouseEvent) => {
    e.stopPropagation();
    fn(e.currentTarget as Element);
  },
  onkeydown: (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn(e.currentTarget as Element);
    }
  },
});

type System = (typeof V.systems)[number];
type Flow = (typeof flows)[number];
type Curve = (t: number) => Point;
/** Ce que la carte peut mettre en avant ou cadrer : une seule des trois clés. */
export interface MapTarget {
  module?: string;
  system?: string;
  finding?: number;
}
export interface RepoMapOptions {
  relief?: boolean;
  quiet?: boolean;
  frame?: MapTarget;
  pad?: Pad;
  onmodule?: (id: string) => void;
  onsystem?: (id: string) => void;
  onflow?: (key: string) => void;
  onfinding?: (i: number) => void;
}
export type RepoMap = SVGSVGElement & {
  light(t?: MapTarget): void;
  frame(t?: MapTarget): void;
  zoom(f: number): void;
  fit(): void;
  shift(): void;
  keep(): void;
};
/** Ce que porte un élément dessiné : ses modules, ses constats. */
interface Info {
  mods?: string[];
  f?: number[];
  pair?: boolean;
}
interface Item {
  el: SVGElement;
  kind: 'slab' | 'mod' | 'edge' | 'pill';
  mods: string[];
  f: number[];
  pair?: boolean;
  b?: Box;
}
/** Bords d'un plateau : `B`, `L`, `R` en relief ; `x`, `y`, `w` vu du dessus. */
interface Plate {
  s: System;
  B: Point;
  L: Point;
  R: Point;
  x: number;
  y: number;
  w: number;
}

/**
 * Dessine la carte. `relief` : maquette ou vue du dessus. `quiet` : sans les changements ni les constats de la branche.
 * `el.light(cible)` met en avant un constat ou un module ; `el.frame(cible)` cadre dessus.
 */
export function repoMap(o: RepoMapOptions): RepoMap {
  const relief = o.relief;
  const quiet = o.quiet;
  const frame = o.frame;
  const pad = o.pad;
  const onmodule = o.onmodule;
  const onsystem = o.onsystem;
  const onflow = o.onflow;
  const onfinding = o.onfinding;

  const items: Item[] = [];

  const svg = g('svg.map', {
    role: 'group',
    'aria-label': `Carte du dépôt : ${n(code.length, 'module')} sur ${n(V.systems.length, 'plateau', 'plateaux')}. Chaque bloc et chaque plateau ouvre sa fiche.`,
  }) as RepoMap;

  const layer: Record<string, SVGElement> = {};

  for (const k of ['slabs', 'roads', 'blocks', 'names', 'arcs', 'pills'])
    svg.append((layer[k] = g(`g.${k}`)));
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };

  const grow = (x: number, y: number) => {
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x);
    box.y1 = Math.max(box.y1, y);
  };

  const add = (where: string, el: SVGElement, kind: Item['kind'], info: Info, b?: Box) => {
    layer[where].append(el);
    items.push({ el, kind, mods: [], f: [], ...info, b });

    return el;
  };

  const st = (id: string) => (quiet ? undefined : statusOf(id));
  const signs = quiet ? [] : marks;
  const refMarks = new Set(signs.filter((m) => m.kind === 'ref').map((m) => `${m.from}>${m.to}`));
  const free = placer();
  const tops = new Map<string, Point>();
  const rects = new Map<string, Rect>();
  const [SX, SY, BW, BH] = relief ? [190, 190, 87, 87] : [252, 168, 180, 78];
  const drop = relief ? 0 : 14;

  for (const [id, p] of plan.at)
    rects.set(id, { x: p.u * SX - BW / 2, y: p.v * SY - BH / 2 + drop, w: BW, h: BH });
  const iso = (x: number, y: number, z = 0): Point => (relief ? [(x - y) * COS, (x + y) / 2 - z] : [x, y]);

  // Taille des textes : constante à l'écran, même quand la carte s'étend.
  const wide = relief
    ? Math.max(...plan.plates.map((p) => (p.u + p.w) * 1), 1) * SX * COS +
      Math.max(...plan.plates.map((p) => p.v + p.h), 1) * SY * COS
    : Math.max(...plan.plates.map((p) => p.u + p.w), 1) * SX;

  const FS = Math.min(44, Math.max(21, wide / (PHONE.matches ? 46 : 58)));

  // Plateaux
  const plates: Plate[] = [];

  for (const p of plan.plates) {
    const s = systems.get(p.id)!;
    const inset = relief ? 6 : 10;

    const [a, b, c, d] = [
      p.u * SX + inset,
      p.v * SY + inset,
      (p.u + p.w) * SX - inset,
      (p.v + p.h) * SY - inset,
    ];

    const el = g('g.sys', { onclick: () => onsystem?.(s.id) });

    if (relief) {
      const [T, Rr, B, L] = [iso(a, b), iso(c, b), iso(c, d), iso(a, d)];
      const low = ([x, y]: Point): Point => [x, y + 16];

      el.append(
        poly([L, B, low(B), low(L)], { class: 'edge' }),
        poly([Rr, B, low(B), low(Rr)], { class: 'edge' }),
        poly([T, Rr, B, L], { class: 'floor' }),
      );

      [T, Rr, low(B), L].forEach((q) => grow(...q));
      plates.push({ s, B, L, R: Rr } as Plate);
    } else {
      el.append(
        g('rect.edge', { x: a, y: b + 8, width: c - a, height: d - b, rx: 14 }),
        g('rect.floor', { x: a, y: b, width: c - a, height: d - b, rx: 14 }),
      );

      grow(a, b);
      grow(c, d + 8);
      plates.push({ s, x: a, y: b, w: c - a } as Plate);
    }

    add('slabs', el, 'slab', { mods: s.modules });
  }

  // Blocs, du fond vers l'avant
  const order = [...plan.at].sort((x, y) => x[1].u + x[1].v - y[1].u - y[1].v);

  for (const [id] of order) {
    const p = projects.get(id)!;
    const s = st(id);
    const r = rects.get(id)!;
    const isNew = s === 'ajouté';

    const el = g(`g.mod${isNew ? '.new' : ''}${s ? '.on' : ''}`, {
      'aria-label': `${p.name}, ${n(p.lines, 'ligne')}${s ? `, ${s}` : ''}, ouvrir la fiche`,
      'data-id': id,
      'data-cible': `p:${id}`,
      ...press(() => onmodule?.(id)),
      onmouseenter: () => hover(id),
      onmouseleave: () => hover(),
      onfocus: () => hover(id),
      onblur: () => hover(),
    });

    let b: Box;

    if (relief) {
      const z = heightOf(id);
      const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h];
      const [T, Rr, B, L] = [iso(x0, y0, z), iso(x1, y0, z), iso(x1, y1, z), iso(x0, y1, z)];
      const down = ([x, y]: Point): Point => [x, y + z];
      const sh = Math.min(38, z * 0.42);

      el.append(
        g('title', {}, `${p.name}, ${n(p.lines, 'ligne')}`),
        poly([down(Rr), iso(x1 + sh, y0 + sh * 0.1), iso(x1 + sh, y1 + sh * 0.1), down(B)], {
          class: 'shade',
        }),
        poly([L, B, down(B), down(L)], { class: 'l' }),
        poly([Rr, B, down(B), down(Rr)], { class: 'r' }),
        poly([T, Rr, B, L], { class: 't' }),
      );

      tops.set(id, iso(r.x + r.w / 2, r.y + r.h / 2, z));
      b = [L[0], T[1], Rr[0], B[1] + z];
      free.block(L[0] + 14, T[1] + 10, Rr[0] - L[0] - 28, B[1] + z - T[1] - 20, 2.2);
    } else {
      const o = s ? 9 : 4;

      el.append(
        g('rect.shade', { x: r.x + o, y: r.y + o, width: r.w, height: r.h, rx: 8 }),
        g('rect.t', { x: r.x, y: r.y, width: r.w, height: r.h, rx: 8 }),
      );

      let size = 21;

      while (size > 13 && textWidth(p.name, size) > r.w - 16) size--;

      // Un nom trop long se coupe en deux lignes, à un tiret ou une barre.
      const [one, two] = (() => {
        if (textWidth(p.name, size) <= r.w - 16) return [p.name];
        const cuts = [...p.name.matchAll(WORD_BREAK)].map((q) => q.index + 1);

        const at =
          cuts.sort((x, y) => Math.abs(x - p.name.length / 2) - Math.abs(y - p.name.length / 2))[0] ?? 20;

        return [p.name.slice(0, at), p.name.slice(at)];
      })();

      while (two && size > 11 && Math.max(textWidth(one, size), textWidth(two, size)) > r.w - 12) size--;

      el.append(
        g('title', {}, `${p.name}, ${n(p.lines, 'ligne')}`),
        g('text', { x: r.x + r.w / 2, y: r.y + (s ? 35 : 46) - (two ? 9 : 0), 'font-size': size }, one),
        ...(two ? [g('text', { x: r.x + r.w / 2, y: r.y + (s ? 42 : 55), 'font-size': size }, two)] : []),
        ...(s ? [g('text.st', { x: r.x + r.w / 2, y: r.y + (two ? 64 : 58), 'font-size': 16 }, s)] : []),
      );

      b = [r.x, r.y, r.x + r.w, r.y + r.h];
      free.block(r.x, r.y, r.w, r.h, 6);
    }

    grow(b[0], b[1]);
    grow(b[2], b[3]);
    add('blocks', el, 'mod', { mods: [id] }, b);
  }

  // Passerelles : échanges réseau et liens fautifs. En relief elles enjambent les blocs.
  const bridges = new Map<string, number>();

  const arc = (from: string, to: string, up?: number): Curve => {
    const [a, b] = [tops.get(from)!, tops.get(to)!];
    const k = [from, to].sort().join();
    const nth = bridges.get(k) ?? 0;

    bridges.set(k, nth + 1);
    const lift = (34 + 0.17 * Math.hypot(b[0] - a[0], b[1] - a[1]) + nth * 42) * (up ?? 1);

    return (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * lift * t * (1 - t)];
  };

  const trace = (fn: Curve, t0 = 0, t1 = 1) =>
    Array.from({ length: 25 }, (_, i) => fn(t0 + ((t1 - t0) * i) / 24));

  // Les noms et les étiquettes évitent les passerelles en faute et les points d'interrogation.
  const cuts = new Map<Mark, Curve>();

  if (relief)
    for (const m of signs) {
      if (m.kind === 'ask') {
        const [x, y] = tops.get(m.at)!;

        free.block(x - 20, y - 70, 40, 60, 9);
      }

      if (m.from && m.kind !== 'net') {
        const fn = arc(m.from, m.to, m.kind === 'broken' ? 1.35 : 0.8);

        cuts.set(m, fn);
        trace(fn, 0.12, 0.88).forEach(([x, y]) => free.block(x - 8, y - 8, 16, 16, 3));
      }
    }

  // Noms des modules et des systèmes
  if (relief)
    for (const [id] of order) {
      const p = projects.get(id)!;
      const s = st(id);
      const r = rects.get(id)!;
      const loud = !LARGE || s;
      const front = iso(r.x + r.w, r.y + r.h);
      const back = iso(r.x, r.y, heightOf(id));
      const w = textWidth(p.name, FS);
      const hh = FS * (s ? 1.95 : 1.2);
      const y = front[1] + 8 + hh / 2;

      const at = free.put(
        [
          [front[0], y],
          [front[0] - 34, y - 6],
          [front[0] + 34, y - 6],
          [front[0], y + 10],
          [back[0], back[1] - 8 - hh / 2],
          [front[0] - 60, y - 16],
          [front[0] + 60, y - 16],
        ],
        w,
        hh,
        loud ? 5 : 0,
      );

      add(
        'names',
        g(
          `g.name${loud ? '' : '.whisper'}`,
          {},
          g('text', { x: at.cx, y: at.y + FS, 'font-size': FS }, p.name),
          s ? g('text.st', { x: at.cx, y: at.y + FS * 1.88, 'font-size': FS * 0.78 }, s) : null,
        ),
        'mod',
        { mods: [id] },
      );

      if (loud) {
        grow(at.x, at.y);
        grow(at.x + w, at.y + hh);
      }
    }

  const FL = relief ? FS * 0.88 : 19;

  for (const p of plates) {
    const extra = ` ${stackOf(p.s.modules)}`;
    const w = textWidth(p.s.name + extra, FL);
    const h = FL * 1.3;

    const between = (a: Point, b: Point, t = 0.5): Point => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
    ];

    const at = relief
      ? free.put(
          [
            [p.B[0], p.B[1] + 44],
            [between(p.L, p.B)[0] - w / 2 - 12, between(p.L, p.B)[1] + 40],
            [between(p.R, p.B)[0] + w / 2 + 12, between(p.R, p.B)[1] + 40],
            [p.B[0], p.B[1] + 74],
            [between(p.L, p.B, 0.15)[0] - w / 2, between(p.L, p.B, 0.15)[1] + 34],
          ],
          w,
          h,
          5,
        )
      : { cx: p.x + 20 + w / 2, x: p.x + 20, y: p.y + 14, w, h };

    if (!relief) free.block(at.x, at.y, w, h, 5);

    const el = g(
      'g.sysname',
      {
        'aria-label': `Système ${p.s.name}, ${n(p.s.modules.length, 'module')}, ouvrir la fiche`,
        ...press(() => onsystem?.(p.s.id)),
      },
      g('rect.zone', { x: at.x - 10, y: at.y - 6, width: w + 20, height: h + 12, rx: 6 }),
      g('text', { x: at.x, y: at.y + FL, 'font-size': FL }, p.s.name, g('tspan', {}, extra)),
    );

    add('names', el, 'slab', { mods: p.s.modules });
    grow(at.x - 10, at.y);
    grow(at.x + w + 10, at.y + h);
  }

  // Liens de code : des rues au sol. Sur une grande carte, seulement à la demande.
  const all = {
    x: Math.min(...[...rects.values()].map((r) => r.x)) - 70,
    y: Math.min(...[...rects.values()].map((r) => r.y)) - 60,
  } as Rect;

  all.w = Math.max(...[...rects.values()].map((r) => r.x + r.w)) + 70 - all.x;
  all.h = Math.max(...[...rects.values()].map((r) => r.y + r.h)) + 70 - all.y;
  const route = router(rects, all, relief ? 9.5 : 10);
  const line = (pts: Point[]) => `M${pts.map((p) => p.map((x) => x.toFixed(1)).join(' ')).join('L')}`;

  const head = (pts: Point[], size: number) => {
    const [b, a] = [pts.at(-1)!, pts.at(-2)!];

    return g('path.head', {
      d: `M4 0L${-size * 1.5} ${-size}V${size}Z`,
      transform: `translate(${b[0].toFixed(1)} ${b[1].toFixed(1)}) rotate(${((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI).toFixed(1)})`,
    });
  };

  const street = (from: string, to: string, cls: string, info: Info) => {
    const pts = route(from, to);

    if (!pts) return;
    const q = relief ? pts.map((p) => iso(...p)) : pts;

    const tip: Point[] = relief
      ? q
      : [
          ...q.slice(0, -1),
          [
            q.at(-1)![0] - 6 * Math.sign(q.at(-1)![0] - q.at(-2)![0]),
            q.at(-1)![1] - 6 * Math.sign(q.at(-1)![1] - q.at(-2)![1]),
          ],
        ];

    add(
      'roads',
      g(`g.link.${cls}`, {}, g('path.ln', { d: line(tip) }), relief ? null : head(tip, 9)),
      'edge',
      info,
    );

    return q;
  };

  const longest = (pts: Point[]) =>
    pts
      .slice(1)
      .map((p, i): [number, Point, Point] => [Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), pts[i], p])
      .sort((a, b) => b[0] - a[0])
      .map(([, a, b]): [Point, Point] => [a, b]);

  const mid = ([a, b]: [Point, Point], t = 0.5): Point => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
  ];

  const lazy: { mods: string[]; run: () => void; done?: boolean }[] = [];

  const roadOf = (r: { from: string; to: string }) =>
    street(r.from, r.to, 'road', { mods: [r.from, r.to], pair: true });

  const plainRoads = roads.filter((r) => !refMarks.has(`${r.from}>${r.to}`));

  const ribbon = (cls: string, pts: Point[], arrow = true) =>
    g(
      `g.link.${cls}`,
      {},
      g('path.halo', { d: line(pts) }),
      g('path.ln', { d: line(pts) }),
      arrow ? head(pts, 10) : null,
    );

  const label = (text: string, spots: Point[], cls: string, info: Info, fn?: () => void) => {
    const F = relief ? FS * 0.84 : 18;
    const w = textWidth(text, F) + F * 1.5;
    const h = F * 1.85;
    const at = free.put(spots, w, h, 7);

    grow(at.x, at.y);
    grow(at.x + w, at.y + h);

    return add(
      'pills',
      g(
        `g.pill.${cls}`,
        fn
          ? {
              onclick: (e: MouseEvent) => {
                e.stopPropagation();
                fn();
              },
            }
          : {},
        g('rect', { x: at.x, y: at.y, width: w, height: h, rx: 6 }),
        g('text', { x: at.cx, y: at.cy + F * 0.35, 'font-size': F }, text),
      ),
      'pill',
      info,
      [at.x, at.y, at.x + w, at.y + h],
    );
  };

  const along = (fn: Curve) =>
    [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8].flatMap((t): Point[] => {
      const [x, y] = fn(t);

      return [
        [x, y - 22],
        [x, y + 4],
        [x, y + 26],
      ];
    });

  const flow = (x: Flow) => {
    const cls = `net${signs.some((m) => m.kind === 'net' && m.from === x.from && x.to.includes(m.to)) ? '.bad' : ''}`;

    const spots = x.to
      .filter((to) => rects.has(to) && rects.has(x.from))
      .map((to) => {
        const info = { mods: [x.from, to], pair: true };

        if (!relief) {
          const pts = street(x.from, to, cls, info);

          return pts ? longest(pts).flatMap((s) => [0.5, 0.35, 0.65].map((t) => mid(s, t))) : [];
        }

        const fn = arc(x.from, to);
        const pts = trace(fn);

        pts.forEach((p) => grow(...p));
        add('arcs', ribbon(cls, pts), 'edge', info);

        return along(fn);
      });

    if (spots.flat().length)
      label(
        x.text,
        spots.flat(),
        'net',
        { mods: [x.from, ...x.to], pair: true },
        onflow && (() => onflow(x.key)),
      );
  };

  const sign = (m: Mark) => {
    const info = { mods: m.at ? [m.at] : [m.from!, m.to!], f: [m.f], pair: true };
    const open = onfinding && (() => onfinding(m.f));

    if (m.kind === 'net') {
      if (m.text) {
        const l = arc(m.from, m.to);

        if (relief) label(m.text, along(l), 'bad', info, open);
      }

      return;
    }

    if (m.from) {
      if (relief) {
        const fn = cuts.get(m)!;

        trace(fn).forEach((p) => grow(...p));
        if (m.kind === 'broken') {
          const [x, y] = fn(0.51);

          add(
            'arcs',
            g(
              'g.link.cut',
              {},
              [
                [0, 0.4],
                [0.62, 1],
              ].map(([a, b]) => {
                const pts = trace(fn, a, b);

                return [g('path.halo', { d: line(pts) }), g('path.ln', { d: line(pts) })];
              }),
              g(
                'g.debris',
                { transform: `translate(${x.toFixed(1)} ${(y + 52).toFixed(1)})` },
                g('rect', { x: -26, y: -8, width: 34, height: 11, transform: 'rotate(38)' }),
                g('rect', { x: 12, y: 24, width: 24, height: 11, transform: 'rotate(-24)' }),
              ),
            ),
            'edge',
            info,
          );
        } else add('arcs', ribbon('forbid', trace(fn)), 'edge', info);
        if (m.text) label(m.text, along(fn), 'bad', info, open);
      } else {
        const pts = street(m.from, m.to, m.kind === 'broken' ? 'cut' : 'forbid', info);

        if (!pts) return;
        const [c, second] = longest(pts).map((s) => mid(s));

        if (m.kind === 'broken')
          add(
            'pills',
            g(
              'g.gap',
              { transform: `translate(${c[0]} ${c[1]})` },
              g('rect', { x: -30, y: -20, width: 60, height: 40 }),
              g('path', { d: 'M-15 -15l30 30M15 -15l-30 30' }),
            ),
            'edge',
            info,
          );
        if (m.text) label(m.text, [[c[0], c[1] - 46], [c[0], c[1] + 46], c, second ?? c], 'bad', info, open);
      }

      return;
    }

    const r = rects.get(m.at!)!;
    const [x, y] = relief ? tops.get(m.at!)! : [r.x + r.w / 2, r.y + r.h];

    if (relief) {
      if (m.kind === 'ring')
        add(
          'pills',
          g('path.ring', { d: `M${x - 34} ${y + 5}A36 19 0 1 0 ${x - 22} ${y - 13}` }),
          'pill',
          info,
        );

      if (m.kind === 'ask') {
        add(
          'pills',
          g(
            'g.ask',
            {},
            g('path', { d: `M${x} ${y}V${y - 34}` }),
            g('circle', { cx: x, cy: y - 50, r: 17 }),
            g('text', { x, y: y - 43, 'font-size': 21 }, '?'),
          ),
          'pill',
          info,
          [x - 18, y - 68, x + 18, y],
        );

        grow(x, y - 70);
      }

      const w = textWidth(m.text, FS * 0.84) + FS * 1.3;
      const side = m.kind === 'ask' ? 24 : 0;

      label(
        m.text,
        m.kind === 'ask'
          ? [
              [x - side - w / 2, y - 50],
              [x + side + w / 2, y - 50],
              [x, y - 90],
            ]
          : [
              [x, y - 46],
              [x + 40, y - 40],
              [x - 40, y - 40],
              [x, y - 70],
              [x + 90, y - 10],
              [x - 90, y - 10],
            ],
        'bad',
        info,
        open,
      );
    } else {
      const base = r.y + r.h;
      const w = textWidth(m.text, 18) + 27;

      if (m.kind === 'ask')
        add(
          'pills',
          g(
            'g.ask',
            {},
            g('path', { d: `M${x + 50} ${base + 20}V${base + 4}` }),
            g('circle', { cx: x + 50, cy: base + 36, r: 15 }),
            g('text', { x: x + 50, y: base + 43, 'font-size': 20 }, '?'),
          ),
          'pill',
          info,
        );

      label(
        m.text,
        m.kind === 'ask'
          ? [[x + 28 - w / 2, base + 36]]
          : [
              [x, base + 22],
              [x, r.y - 14],
              [x + 50, base + 22],
              [x - 50, base + 22],
            ],
        'bad',
        info,
        open,
      );
    }
  };

  // Les constats d'abord : ils prennent les meilleures places.
  signs
    .filter((m) => relief || m.from)
    .sort((a, b) => Number(!!a.from) - Number(!!b.from))
    .forEach(sign);

  if (!LARGE) plainRoads.forEach(roadOf);
  else lazy.push(...plainRoads.map((r) => ({ mods: [r.from, r.to], run: () => roadOf(r) })));
  if (!LARGE) flows.forEach(flow);
  else lazy.push(...flows.map((x) => ({ mods: [x.from, ...x.to], run: () => flow(x) })));
  if (!relief) signs.filter((m) => !m.from).forEach(sign);
  if (relief) items.filter((i) => i.kind === 'pill').forEach((i) => layer.pills.append(i.el));

  // ---- Mise en avant, cadrage, déplacement
  let held: MapTarget | undefined;
  let ask: number;

  /** Trace les liens demandés par petits bouts, pour que la page réponde toujours. */
  const drawLinks = (wanted: typeof lazy, then: () => void) => {
    cancelAnimationFrame(ask);

    const step = () => {
      const end = performance.now() + 9;

      while (wanted.length && performance.now() < end) {
        const l = wanted.shift()!;

        if (!l.done) {
          l.done = true;
          l.run();
        }
      }

      then();
      if (wanted.length) ask = requestAnimationFrame(step);
    };

    if (wanted.length) ask = requestAnimationFrame(step);
  };

  const paint = (t?: MapTarget) => {
    const near =
      t?.module !== undefined
        ? neighbours(t.module)
        : t?.system !== undefined
          ? new Set(systems.get(t.system)?.modules)
          : t?.finding !== undefined
            ? new Set(V.findings[t.finding].modules)
            : undefined;

    let from = 0;

    svg.classList.toggle('focus', !!t);

    const dress = () => {
      for (const i of from ? items.slice(from) : items) {
        let on = true;

        if (t) {
          if (i.kind === 'slab') on = i.mods.some((m) => near!.has(m));
          else if (i.kind === 'mod') on = near!.has(i.mods[0]);
          else if (t.finding !== undefined) on = i.f.includes(t.finding);
          else if (t.system !== undefined) on = i.mods.every((m) => near!.has(m));
          else on = i.mods.includes(t.module!);
        } else if (LARGE) on = i.kind === 'slab' || i.kind === 'mod' || i.f.length > 0;
        i.el.classList.toggle('lit', !!t && on);
        i.el.classList.toggle('dim', !on);
        i.el.classList.toggle('off', LARGE && !on && (i.kind === 'edge' || i.kind === 'pill'));
      }

      from = items.length;
    };

    dress();
    if (LARGE)
      drawLinks(
        t
          ? lazy.filter(
              (l) =>
                !l.done &&
                (t.module !== undefined ? l.mods.includes(t.module) : l.mods.every((m) => near!.has(m))),
            )
          : [],
        dress,
      );
  };

  // La souris qui traverse la carte ne demande rien : elle doit s'arrêter sur un bloc.
  let soon: number | undefined;

  const hover = (id?: string) => {
    clearTimeout(soon);

    soon = setTimeout(
      () => {
        if (!svg.classList.contains('drag')) paint(id === undefined ? held : { module: id });
      },
      LARGE ? 90 : 0,
    );
  };

  svg.light = (t) => {
    held = t;
    paint(t);
  };

  svg.frame = (t) => {
    const near =
      t &&
      new Set(
        t.finding !== undefined
          ? V.findings[t.finding].modules
          : t.system !== undefined
            ? systems.get(t.system)!.modules
            : [t.module!],
      );

    const bs = t
      ? items
          .filter((i) => i.b && (i.kind === 'mod' ? near!.has(i.mods[0]) : i.f.includes(t.finding!)))
          .map((i) => i.b!)
      : [];

    let to = whole;

    if (bs.length) {
      const [x0, y0, x1, y1] = [
        Math.min(...bs.map((b) => b[0])) - 70,
        Math.min(...bs.map((b) => b[1])) - 60,
        Math.max(...bs.map((b) => b[2])) + 70,
        Math.max(...bs.map((b) => b[3])) + 90,
      ];

      const w = Math.max(Math.min(whole[2], 520), x1 - x0);

      to = [x0 - (w - (x1 - x0)) / 2, y0, w, y1 - y0];
    }

    if (svg.clientWidth) cam.fly(cam.view(to, 2));
  };

  const margin = relief ? 24 : 16;

  const whole: Box = [
    box.x0 - margin,
    box.y0 - margin,
    box.x1 - box.x0 + 2 * margin,
    box.y1 - box.y0 + 2 * margin,
  ];

  const cam = camera(svg, {
    draw: (v) =>
      svg.setAttribute(
        'viewBox',
        [-v.x / v.k, -v.y / v.k, svg.clientWidth / v.k, svg.clientHeight / v.k]
          .map((x) => x.toFixed(1))
          .join(' '),
      ),
    world: () => whole,
    max: 3,
    min: () => cam.view(whole).k * 0.7,
    pad,
    onempty: (p) => {
      const r = svg.getBoundingClientRect();

      return !document.elementFromPoint(p[0] + r.left, p[1] + r.top)?.closest('.mod,.sys,.sysname,.pill');
    },
  });

  svg.zoom = (f) => cam.zoom(f);
  svg.fit = () => cam.fly(cam.view(whole, 2));
  let moved = false;

  for (const t of ['pointerdown', 'wheel'])
    svg.addEventListener(
      t,
      () => {
        moved = true;
      },
      { passive: true },
    );

  svg.shift = () => {
    if (!moved) svg.frame(held);
  };

  new ResizeObserver(() => {
    if (!svg.clientWidth) return;
    if (moved) return cam.apply();
    cam.set(cam.view(whole, 2));
    if (frame) svg.frame(frame);
  }).observe(svg);

  svg.keep = () => {
    clearTimeout(soon);
    cancelAnimationFrame(ask);
  };

  svg.setAttribute('tabindex', '0');
  paint((held = frame));

  return svg;
}
