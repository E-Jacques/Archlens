// Où placer les blocs : la carte de tous les écrans d'une application, puis la carte d'un écran.
import type { Status } from './data.ts';
import type { ScreenEdgeView, ScreenNodeView, ScreenView } from '@archlens/core/review/screens.ts';
import type { Dagre, DGraph } from '../lib/dagre.ts';
import { uniq } from '../lib/text.ts';
import { NOTE, wide, type Arrow, type Block, type Lit, type Plan, type Point, type Zone } from './board.ts';
import { arrange } from './delta.ts';
import { pname } from './map.ts';

/** Une vue commune à plus de cinq écrans, et à une bonne part d'entre eux, est « partout ». */
const EVERYWHERE = { count: 5, share: 0.4 };
const MAIN_MODULE_SHARE = 0.6;
/** Un écran dans la carte des écrans : ses bornes, ses textes, ce que prend le signe d'un changement. */
const SCREEN = { least: 130, most: 270, height: 50, name: 15, path: 12.5, margins: 30, row: 66 };
const SIGN_WIDTH = 16;
const GROUPS_GAP = 34;
const MOST_DEPTH = 4;
/** Colonnes hors de l'écran : avant lui, puis le global et les sorties. */
const OUTER_COLUMNS = 3;
const COLUMN = { most: 320, sideMost: 380, least: 150, firstLeast: 190 };
const NOTE_TEXT = { size: 13, margins: 22 };
/** Le cadre de l'écran : l'air autour de ses blocs, et sa demi-hauteur au moins. */
const FRAME = { above: 56, below: 34, leastHalf: 130, side: 72 };
const BLOCK_H = { screen: 40, other: 48 };
/** On trie les colonnes par allers et retours, puis on finit sans changer l'ordre. */
const TURNS = 8;
const SORTING_TURNS = 6;
const COLUMN_GAP = { frame: 150, last: 110, inner: 84 };
const PORT = { most: 9, margins: 14 };
const ROW_GAP = { blocks: 16, passing: 10, parts: 10 };

const REQUEST_LABEL = /^([A-Z{}]+) (\S+)$/;

declare const dagre: Dagre;

// ---------------------------------------------------------------- Tous les écrans
/** Écrans qu'on atteint de presque partout (connexion, accueil) : une flèche par écran cacherait le reste. */
export function everywhere(screens: ScreenView[]): Set<string> {
  const from = new Map<string, number>();

  for (const s of screens)
    for (const o of s.opens) if (o.to !== s.key) from.set(o.to, (from.get(o.to) ?? 0) + 1);

  return new Set(
    [...from]
      .filter(([, c]) => c > EVERYWHERE.count && c > screens.length * EVERYWHERE.share)
      .map(([k]) => k),
  );
}

/** Le groupe d'un écran : son module ou, si toute l'application n'en fait qu'un, le début de son adresse. */
function grouper(screens: ScreenView[]): (s: ScreenView) => string {
  const mods = uniq(screens.map((s) => s.project));

  const top = mods.find(
    (m) => screens.filter((s) => s.project === m).length > screens.length * MAIN_MODULE_SHARE,
  );

  if (mods.length > 2 && !top) return (s) => pname(s.project);
  const first = (s: ScreenView) => s.path.split('/').filter((x) => x && x[0] !== ':')[0] ?? '';
  const size = Map.groupBy(screens, first);

  // Le cadre porte tout ce que ses adresses ont en commun.
  const shared = (ss: ScreenView[]) => {
    const ps = ss.map((s) => s.path.split('/'));
    const i = ps[0].findIndex((x, k) => ps.some((p) => p[k] !== x));

    return (i < 0 ? ps[0] : ps[0].slice(0, i)).join('/');
  };

  const name = new Map([...size].map(([k, ss]) => [k, ss.length > 1 && k ? shared(ss) : '']));

  return (s) => name.get(first(s))!;
}

export const linkId = (from: string, to: string): string => `${from}>${to}`;

/** Marges d'un cadre, place de son titre, écart entre deux écrans. */
const PAD = 18;
const HEAD = 42;
const GAP = 16;

/** Un dessin de quelques écrans reliés, avant d'être posé sur la carte. */
interface AppPart {
  at: Map<string, Point>;
  zones: Zone[];
  arrows: Arrow[];
  originX: number;
  originY: number;
  width: number;
  height: number;
  x: number;
  y: number;
}

export function appPlan(screens: ScreenView[], aspect: number): Plan {
  return new AppPlanner(screens, aspect).run();
}

interface PlaceGroupsInput {
  groups: Map<string, ScreenView[]>;
  boxed: boolean;
  graph: DGraph;
  tied: Set<string>;
  grids: { id: string; at: [string, number, number][]; width: number; height: number }[];
}

class AppPlanner {
  private readonly aspect: number;
  private readonly screens: ScreenView[];
  private readonly near: Set<string>;
  private readonly own: Set<string>;
  private readonly size: Map<string, { width: number; height: number }>;
  private readonly links: { from: string; to: string; status: Status | undefined }[];
  private readonly group: (s: ScreenView) => string;
  private readonly home: Map<string, string>;
  // Les groupes reliés entre eux forment un même dessin.
  private readonly lead: Map<string, string>;

  constructor(screens: ScreenView[], aspect: number) {
    this.aspect = aspect;
    this.screens = screens;
    this.near = everywhere(this.screens);
    this.own = new Set(this.screens.map((s) => s.key));

    this.size = new Map(
      this.screens.map((s) => [
        s.key,
        {
          width: Math.max(
            SCREEN.least,
            Math.min(
              SCREEN.most,
              Math.max(wide(s.title, SCREEN.name) + (s.status ? SIGN_WIDTH : 0), wide(s.path, SCREEN.path)) +
                SCREEN.margins,
            ),
          ),
          height: 50,
        },
      ]),
    );

    this.links = this.screens.flatMap((s) =>
      s.opens
        .filter((o) => o.to !== s.key && this.own.has(o.to) && !this.near.has(o.to))
        .map((o) => ({ from: s.key, to: o.to, status: o.status })),
    );

    this.group = grouper(this.screens);
    this.home = new Map(this.screens.map((s) => [s.key, this.group(s) || `seul ${s.key}`]));
    this.lead = new Map([...this.home.values()].map((g) => [g, g]));
  }

  run(): Plan {
    for (const l of this.links)
      this.lead.set(this.root(this.home.get(l.from)!), this.root(this.home.get(l.to)!));

    const parts = [...Map.groupBy(this.screens, (s) => this.root(this.home.get(s.key)!)).values()].map(
      this.best,
    );

    arrange(parts, this.aspect, GROUPS_GAP);

    return this.assemble(parts);
  }

  private assemble(parts: AppPart[]): Plan {
    const plan: Plan = { blocks: [], arrows: [], zones: [], titles: [] };

    const by = new Map(this.screens.map((s) => [s.key, s]));

    for (const p of parts) {
      const [dx, dy] = [p.x - p.originX, p.y - p.originY];

      for (const z of p.zones) plan.zones.push({ ...z, x: z.x + dx, y: z.y + dy });
      for (const a of p.arrows)
        plan.arrows.push({ ...a, points: a.points.map(([x, y]): Point => [x + dx, y + dy]) });

      for (const [k, [x, y]] of p.at) {
        const s = by.get(k)!;

        plan.blocks.push({
          id: k,
          name: s.title,
          subtitle: s.path,
          x: x + dx,
          y: y + dy,
          ...this.size.get(k)!,
          status: s.status,
        });
      }
    }

    return plan;
  }

  private readonly best = (list: ScreenView[]): AppPart => {
    // dagre refuse de rares dessins groupés : on se passe alors des cadres.
    for (const boxed of [true, false]) {
      const tries = ['TB', 'LR'].flatMap((d) => {
        try {
          return [this.draw(list, d, boxed)];
        } catch {
          return [];
        }
      });

      if (tries.length) return tries.sort((a, b) => this.fits(b) - this.fits(a))[0];
    }

    throw new Error('Dessin impossible');
  };

  private root(g: string): string {
    while (this.lead.get(g) !== g) g = this.lead.get(g)!;

    return g;
  }

  private draw(list: ScreenView[], dir: string, boxed: boolean): AppPart {
    const mine = this.links.filter((l) => list.some((s) => s.key === l.from));
    const tied = new Set(mine.flatMap((l) => [l.from, l.to]));
    const g = new dagre.graphlib.Graph({ compound: true });

    g.setGraph({ rankdir: dir, nodesep: 26, ranksep: 70, edgesep: 16 });
    g.setDefaultEdgeLabel(() => ({}));
    const grids: { id: string; at: [string, number, number][]; width: number; height: number }[] = [];
    const groups = Map.groupBy(list, (s) => this.home.get(s.key)!);

    this.placeGroups({ groups, boxed, graph: g, tied, grids });

    for (const l of mine) g.setEdge(l.from, l.to);
    dagre.layout(g);
    const at = this.positions(list, tied, g, grids);

    const zones = this.frames(groups, boxed, at);

    const arrows = mine.map((l): Arrow => ({
      id: linkId(l.from, l.to),
      points: g.edge(l.from, l.to).points.map((p): Point => [p.x, p.y]),
      status: l.status,
    }));

    return this.bounded(zones, at, arrows);
  }

  private placeGroups({ groups, boxed, graph: g, tied, grids }: PlaceGroupsInput): void {
    for (const [name, ss] of groups) {
      if (boxed) g.setNode(`z:${name}`, {});
      const free = ss.filter((s) => !tied.has(s.key));

      for (const s of ss)
        if (tied.has(s.key)) {
          const z = this.size.get(s.key)!;

          g.setNode(s.key, { width: z.width, height: z.height });
          if (boxed) g.setParent(s.key, `z:${name}`);
        }

      if (!free.length) continue;
      const cw = Math.max(...free.map((s) => this.size.get(s.key)!.width));
      const cols = Math.max(1, Math.round(Math.sqrt((free.length * SCREEN.row * this.aspect) / (cw + GAP))));

      const box = {
        id: `g:${name}`,
        at: free.map((s, i): [string, number, number] => [
          s.key,
          (i % cols) * (cw + GAP),
          Math.floor(i / cols) * SCREEN.row,
        ]),
        width: Math.min(cols, free.length) * (cw + GAP) - GAP,
        height: Math.ceil(free.length / cols) * SCREEN.row - GAP,
      };

      grids.push(box);
      g.setNode(box.id, { width: box.width, height: box.height });
      if (boxed) g.setParent(box.id, `z:${name}`);
    }
  }

  private bounded(zones: Zone[], at: Map<string, Point>, arrows: Arrow[]): AppPart {
    const all = [
      ...zones.flatMap((z) => [
        [z.x, z.y],
        [z.x + z.width, z.y + z.height],
      ]),
      ...[...at].flatMap(([k, [x, y]]) => [
        [x, y],
        [x + this.size.get(k)!.width, y + SCREEN.height],
      ]),
      ...arrows.flatMap((a) => a.points),
    ];

    const [x0, y0] = [0, 1].map((i) => Math.min(...all.map((p) => p[i])));

    return {
      at,
      zones,
      arrows,
      originX: x0,
      originY: y0,
      width: Math.max(...all.map((p) => p[0])) - x0,
      height: Math.max(...all.map((p) => p[1])) - y0,
      x: 0,
      y: 0,
    };
  }

  private frames(groups: Map<string, ScreenView[]>, boxed: boolean, at: Map<string, Point>): Zone[] {
    const zones = [...groups]
      .filter(([name]) => boxed && !name.startsWith('seul '))
      .map(([name, ss]): Zone => {
        const xs = ss.map((s) => at.get(s.key)![0]);
        const ys = ss.map((s) => at.get(s.key)![1]);
        const [x, y] = [Math.min(...xs) - PAD, Math.min(...ys) - HEAD];

        return {
          name,
          x,
          y,
          width: Math.max(...ss.map((s, i) => xs[i] + this.size.get(s.key)!.width)) + PAD - x,
          height: Math.max(...ys) + SCREEN.height + PAD - y,
        };
      });

    return zones;
  }

  private positions(
    list: ScreenView[],
    tied: Set<string>,
    g: DGraph,
    grids: { id: string; at: [string, number, number][]; width: number; height: number }[],
  ): Map<string, Point> {
    const at = new Map<string, Point>();

    for (const s of list)
      if (tied.has(s.key)) {
        const q = g.node(s.key);
        const z = this.size.get(s.key)!;

        at.set(s.key, [q.x - z.width / 2, q.y - z.height / 2]);
      }

    for (const b of grids) {
      const q = g.node(b.id);

      for (const [k, x, y] of b.at) at.set(k, [q.x - b.width / 2 + x, q.y - b.height / 2 + y]);
    }

    return at;
  }

  private fits(p: AppPart): number {
    return Math.min(this.aspect / p.width, 1 / p.height);
  }
}

// ---------------------------------------------------------------- Un écran
export const EVENT: Record<string, string> = {
  click: 'clic',
  submit: 'envoi',
  ouverture: 'à l’arrivée',
  ngsubmit: 'envoi',
};

/** `GET /v1/orders` : la méthode, puis l'adresse. */
export const route = (n: ScreenNodeView): [string, string] | undefined => {
  const m = n.side === 'externe' ? REQUEST_LABEL.exec(n.name) : null;

  return m ? [m[1], m[2]] : undefined;
};

const under = (n: ScreenNodeView): string | undefined => {
  const inside = n.within ? `dans ${n.within}` : undefined;

  if (n.side === 'agit')
    return [EVENT[n.note?.toLowerCase() ?? ''] ?? n.note, inside].filter(Boolean).join(', ');
  if (n.side === 'écran') return undefined;
  if (n.side === 'voit' && n.shows) return n.shows.join(', ');

  return route(n)?.[1] ?? [n.note, inside].filter(Boolean).join(', ');
};

const MOST = 4;

/** Les lignes de changement d'un bloc. */
const notesOf = (n: ScreenNodeView): Block['notes'] => {
  const xs = n.changes ?? [];

  return xs.length
    ? [
        ...xs.slice(0, xs.length > MOST ? MOST - 1 : MOST),
        ...(xs.length > MOST ? [{ text: `${xs.length - MOST + 1} autres changements` }] : []),
      ]
    : undefined;
};

const titleOf = (n: ScreenNodeView) =>
  [
    n.name,
    n.note,
    ...(n.shows ?? []),
    ...(n.changes ?? []).map((c) => `${c.status} : ${c.text}`),
    n.within && `dans ${n.within}`,
  ]
    .filter(Boolean)
    .join('\n');

/** Des places qui respectent l'ordre et l'écart voulus, au plus près de ce qui est souhaité. */
function settle(want: number[], gap: number[]): number[] {
  const off: number[] = [];
  let sum = 0;

  want.forEach((_, i) => {
    sum += i ? gap[i] : 0;
    off.push(sum);
  });

  const runs: { total: number; count: number }[] = [];

  want.forEach((w, i) => {
    runs.push({ total: w - off[i], count: 1 });

    while (
      runs.length > 1 &&
      runs.at(-2)!.total / runs.at(-2)!.count > runs.at(-1)!.total / runs.at(-1)!.count
    ) {
      const b = runs.pop()!;
      const a = runs.at(-1)!;

      a.total += b.total;
      a.count += b.count;
    }
  });

  return runs.flatMap((r) => Array<number>(r.count).fill(r.total / r.count)).map((v, i) => v + off[i]);
}

/** Les actions dont la séquence raconte ce bloc. Pour une donnée affichée : celles qui remplissent ses sources. */
export function tellers(s: ScreenView, id: string): ScreenView['uses'] {
  const own = s.uses.find((u) => u.node === id);

  if (own?.sequence) return [own];
  const lit = reach(s, id);
  const told = s.uses.filter((u) => u.sequence);
  const ends = new Map(s.edges.map((e) => [e.id, e]));
  const near = new Set(lit.nodes);

  near.delete(id);

  const found = own
    ? told.filter((u) =>
        u.edges.some((e) => {
          const x = ends.get(e);

          return !!x && near.has(x.kind === 'action' ? x.to : x.from);
        }),
      )
    : lit.uses.filter((u) => u.sequence);

  return [...found].sort((a, b) => Number(!!b.status) - Number(!!a.status));
}

/** Marge autour d'un groupe de blocs, et place de son titre. */
const BOX = 16;
const TOP = 38;

/** Un bloc, ou la place gardée par une flèche qui traverse la colonne. `l` et `r` : ce qui lui est relié de chaque côté. */
interface Cell {
  id: string;
  node?: ScreenNodeView;
  height: number;
  y: number;
  part: number;
  lefts: Cell[];
  rights: Cell[];
}

/** Un lien lu depuis l'utilisateur : de `a` vers `b`. */
interface Outward {
  edge: ScreenView['edges'][number];
  from: string;
  to: string;
}

/** Le trajet d'une flèche, colonne par colonne. `flip` : elle va vers la gauche. */
interface Way {
  edge: ScreenView['edges'][number];
  chain: Cell[];
  same: boolean;
  flip: boolean;
}

/** Il agit et il voit à gauche, l'écran au milieu, puis ce que l'application partage, puis l'extérieur. */
export function screenPlan(s: ScreenView, only?: Lit): Plan {
  return new ScreenPlanner(s, only).run();
}

class ScreenPlanner {
  private readonly screen: ScreenView;
  private x!: number[];
  private readonly nodes: ScreenNodeView[];
  private readonly by: Map<string, ScreenNodeView>;
  private readonly edges: ScreenEdgeView[];
  // Une action s'éloigne de l'utilisateur, une donnée s'en rapproche : lues depuis lui, toutes vont vers la droite.
  private readonly outward: { edge: ScreenEdgeView; from: string; to: string }[];
  private readonly next: Map<string, { edge: ScreenEdgeView; from: string; to: string }[]>;
  private readonly depth = new Map<string, number>();
  private readonly state = new Map<string, number>();
  private readonly order: string[] = [];
  private readonly back = new Set<object>();
  private rows!: number;
  private columns!: Cell[][];
  private readonly cell = new Map<string, Cell>();
  private ways!: Way[];
  private last!: number;
  private widths!: number[];
  private colAt!: Map<Cell, number>;
  // Les flèches d'un même côté d'un bloc se répartissent sur sa hauteur.
  private readonly port = new Map<string, number>();

  constructor(s: ScreenView, only?: Lit) {
    this.screen = s;
    this.nodes = this.screen.nodes.filter((n) => !only || only.nodes.has(n.id));
    this.by = new Map(this.nodes.map((n) => [n.id, n]));

    this.edges = this.screen.edges.filter(
      (e) => this.by.has(e.from) && this.by.has(e.to) && e.from !== e.to && (!only || only.edges.has(e.id)),
    );

    this.outward = this.edges.map((edge) => ({
      edge,
      from: edge.kind === 'action' ? edge.from : edge.to,
      to: edge.kind === 'action' ? edge.to : edge.from,
    }));

    this.next = Map.groupBy(this.outward, (o) => o.from);
  }

  run(): Plan {
    this.rank();

    this.rows = Math.max(
      1,
      ...this.nodes
        .filter((n) => n.side === 'dedans')
        .map((n) => Math.min(MOST_DEPTH, this.depth.get(n.id) ?? 1)),
    );

    this.columns = Array.from({ length: this.rows + OUTER_COLUMNS }, () => []);

    this.fillColumns();
    this.ways = this.outward.map(this.thread);

    this.settleFirst();
    this.last = this.columns.length - 1;

    this.settleRows();

    this.widths = this.columns.map((col, i) => this.widthOf(col, i));

    this.measure();
    const flat = this.columns.flat();

    const [hi, lo] = this.limits(flat);

    this.colAt = new Map(this.columns.flatMap((col, i) => col.map((c) => [c, i] as const)));

    this.spreadPorts();
    const arrows = this.ways.map(this.arrowOf);

    const blocks = flat.filter((c) => c.node).map(this.blockOf);

    return { blocks, arrows, zones: this.zones(hi, lo), titles: [] };
  }

  /** Largeur d'une colonne : son plus long texte, dans des bornes. */
  private widthOf(col: Cell[], i: number): number {
    return Math.min(
      i === 0 || i === this.last ? COLUMN.sideMost : COLUMN.most,
      Math.max(
        i === 0 ? COLUMN.firstLeast : COLUMN.least,
        ...col
          .filter((c) => c.node)
          .map(
            (c) =>
              Math.max(
                wide(this.label(c.node!), SCREEN.name) + (c.node!.status ? SIGN_WIDTH : 0),
                wide(under(c.node!) ?? '', SCREEN.path),
                ...(notesOf(c.node!) ?? []).map((q) => wide(q.text, NOTE_TEXT.size) + NOTE_TEXT.margins),
              ) + SCREEN.margins,
          ),
      ),
    );
  }

  /** Haut et bas du cadre de l'écran, autour de ses blocs. */
  private limits(flat: Cell[]): [number, number] {
    const top = Math.min(...flat.map((c) => c.y - c.height / 2));
    const low = Math.max(...flat.map((c) => c.y + c.height / 2));
    const inner = this.columns.slice(1, this.rows + 1).flat();

    const mid = inner.length
      ? [Math.min(...inner.map((c) => c.y - c.height / 2)), Math.max(...inner.map((c) => c.y + c.height / 2))]
      : [top, low];

    const hi = Math.min(mid[0] - FRAME.above, (mid[0] + mid[1]) / 2 - FRAME.leastHalf);
    const lo = Math.max(mid[1] + FRAME.below, (mid[0] + mid[1]) / 2 + FRAME.leastHalf);

    return [hi, lo];
  }

  private zones(hi: number, lo: number): Zone[] {
    // Un cadre par groupe ; celui de l'écran est l'hexagone.
    const groups = (
      [
        [0, 0, 'Il agit'],
        [0, 1, 'Il voit'],
        [this.rows + 1, 0, 'Global'],
        [this.last, 0, 'Navigation'],
        [this.last, 1, 'Externe'],
      ] as const
    ).flatMap(([c, part, name]) => this.groupZone(c, part, name));

    return [
      ...groups,
      {
        name: this.screen.title,
        hex: true,
        x: this.x[1] - FRAME.side,
        y: hi,
        width: this.x[this.rows] + this.widths[this.rows] + FRAME.side - (this.x[1] - FRAME.side),
        height: lo - hi,
      },
    ];
  }

  private readonly blockOf = (c: Cell): Block => {
    const i = this.colAt.get(c)!;
    const n = c.node!;

    return {
      id: n.id,
      name: this.label(n),
      subtitle: under(n),
      title: titleOf(n),
      x: this.x[i],
      y: c.y - c.height / 2,
      width: this.widths[i],
      height: c.height,
      round: n.side === 'agit',
      outside: n.side === 'externe' || n.side === 'écran',
      status: n.status,
      notes: notesOf(n),
    };
  };

  private readonly arrowOf = ({ edge: e, chain, same, flip }: Way): Arrow => {
    const [ya, yb] = [this.port.get(`${e.id}|0`)!, this.port.get(`${e.id}|1`)!];
    const ca = this.colAt.get(chain[0])!;
    let pts: Point[];

    if (same) {
      const rx = this.x[ca] + this.widths[ca];

      pts = [
        [rx, ya],
        [rx, yb],
      ];
    } else
      pts = [
        [this.x[ca] + this.widths[ca], ya],
        ...chain.slice(1, -1).flatMap((c): Point[] => {
          const i = this.colAt.get(c)!;

          return [
            [this.x[i], c.y],
            [this.x[i] + this.widths[i], c.y],
          ];
        }),
        [this.x[this.colAt.get(chain.at(-1)!)!], yb],
      ];
    // `flip` et le sens de lecture : la pointe va toujours du côté de `to`.
    if ((e.kind === 'donnée') !== flip) pts.reverse();

    return { id: e.id, points: pts, dashed: e.kind === 'donnée', flat: true, status: e.status };
  };

  // Une flèche qui saute une colonne y garde une place, pour ne passer derrière aucun bloc.
  private readonly thread = ({ edge: e, from: a, to: b }: Outward): Way => {
    let [p, q] = [this.cell.get(a)!, this.cell.get(b)!];
    const [ca, cb] = [this.colOf(this.by.get(a)!), this.colOf(this.by.get(b)!)];
    const flip = ca > cb;

    if (flip) [p, q] = [q, p];
    const chain = [p];

    for (let c = Math.min(ca, cb) + 1; c < Math.max(ca, cb); c++) {
      const d: Cell = {
        id: `${e.id}@${c}`,
        height: 6,
        y: 0,
        part:
          c === this.rows + 1
            ? this.by.get(a)!.side === 'écran' || this.by.get(b)!.side === 'écran'
              ? -1
              : 1
            : 0,
        lefts: [],
        rights: [],
      };

      this.columns[c].push(d);
      chain.push(d);
    }

    chain.push(q);
    if (ca !== cb)
      chain.slice(1).forEach((c, i) => {
        chain[i].rights.push(c);
        c.lefts.push(chain[i]);
      });

    return { edge: e, chain, same: ca === cb, flip };
  };

  private rank(): void {
    for (const n of this.nodes)
      if (!this.state.has(n.id) && (n.side === 'agit' || n.side === 'voit')) this.visit(n.id);

    for (const n of this.nodes) if (!this.state.has(n.id)) this.visit(n.id);

    for (const id of this.order)
      for (const o of this.next.get(id) ?? [])
        if (!this.back.has(o) && this.by.get(o.to)!.side === 'dedans')
          this.depth.set(
            o.to,
            Math.max(
              this.depth.get(o.to) ?? 1,
              this.by.get(id)!.side === 'dedans' ? (this.depth.get(id) ?? 1) + 1 : 1,
            ),
          );
  }

  private fillColumns(): void {
    for (const n of this.nodes) {
      const c: Cell = {
        id: n.id,
        node: n,
        height: (n.side === 'écran' ? BLOCK_H.screen : BLOCK_H.other) + (notesOf(n)?.length ?? 0) * NOTE,
        y: 0,
        part: this.partOf(n),
        lefts: [],
        rights: [],
      };

      this.cell.set(n.id, c);
      this.columns[this.colOf(n)].push(c);
    }
  }

  private settleFirst(): void {
    this.columns[0].sort((a, b) => a.part - b.part);

    let y0 = 0;

    this.columns[0].forEach((c, i) => {
      y0 += i ? this.gaps(this.columns[0])[i] : 0;
      c.y = y0;
    });
  }

  private settleRows(): void {
    for (let turn = 0; turn < TURNS; turn++) {
      const right = turn % 2 === 0;

      for (let i = 1; i <= this.last; i++) {
        const col = this.columns[right ? i : this.last - i + 1];

        if (!col.length) continue;

        const want = new Map(
          col.map((c) => [c, this.mean(right || !c.rights.length ? c.lefts : c.rights, c)]),
        );

        if (turn < SORTING_TURNS) {
          col.sort(
            (a, b) =>
              (col === this.columns[this.last] || col === this.columns[this.rows + 1]
                ? a.part - b.part
                : 0) || want.get(a)! - want.get(b)!,
          );

          this.put(
            col,
            col.map((c) => want.get(c)!),
          );
        } else
          this.put(
            col,
            col.map((c) => this.mean([...c.lefts, ...c.rights], c)),
          );
      }
    }
  }

  private measure(): void {
    this.x = [];

    this.columns.forEach((_, i) =>
      this.x.push(
        i
          ? this.x[i - 1] +
              this.widths[i - 1] +
              (i === 1 || i === this.rows + 1
                ? COLUMN_GAP.frame
                : i === this.last
                  ? COLUMN_GAP.last
                  : COLUMN_GAP.inner)
          : 0,
      ),
    );
  }

  private spreadPorts(): void {
    const ends = this.ways.flatMap((way) =>
      way.same
        ? [
            { cell: way.chain[0], side: 'r', to: way.chain[1], q: way, end: 0 },
            { cell: way.chain[1], side: 'r', to: way.chain[0], q: way, end: 1 },
          ]
        : [
            { cell: way.chain[0], side: 'r', to: way.chain[1], q: way, end: 0 },
            { cell: way.chain.at(-1)!, side: 'l', to: way.chain.at(-2)!, q: way, end: 1 },
          ],
    );

    for (const group of Map.groupBy(ends, (p) => `${p.side}${p.cell.id}`).values()) {
      group.sort((a, b) => a.to.y - b.to.y);
      const step = Math.min(PORT.most, (group[0].cell.height - PORT.margins) / group.length);

      group.forEach((p, i) =>
        this.port.set(`${p.q.edge.id}|${p.end}`, p.cell.y + (i - (group.length - 1) / 2) * step),
      );
    }
  }

  private visit(id: string): void {
    this.state.set(id, 1);

    for (const o of this.next.get(id) ?? []) {
      if (this.state.get(o.to) === 1) this.back.add(o);
      else if (!this.state.has(o.to)) this.visit(o.to);
    }

    this.state.set(id, 2);
    this.order.unshift(id);
  }

  private colOf(n: ScreenNodeView): number {
    return n.side === 'agit' || n.side === 'voit'
      ? 0
      : n.side === 'dedans'
        ? Math.min(MOST_DEPTH, this.depth.get(n.id) ?? 1)
        : n.side === 'global'
          ? this.rows + 1
          : this.rows + 2;
  }

  private partOf(n: ScreenNodeView): 1 | 0 {
    return n.side === 'voit' || n.side === 'externe' ? 1 : 0;
  }

  private mean(cs: Cell[], c: Cell): number {
    return cs.length ? cs.reduce((t, x) => t + x.y, 0) / cs.length : c.y;
  }

  private gaps(col: Cell[]): number[] {
    return col.map((c, i) =>
      i
        ? (col[i - 1].height + c.height) / 2 +
          (col[i - 1].node && c.node ? ROW_GAP.blocks : ROW_GAP.passing) +
          (col[i - 1].part !== c.part ? BOX * 2 + TOP + ROW_GAP.parts : 0)
        : 0,
    );
  }

  private put(col: Cell[], want: number[]): void {
    settle(want, this.gaps(col)).forEach((y, i) => {
      col[i].y = y;
    });
  }

  private label(n: ScreenNodeView): string {
    return route(n)?.[0] ?? n.name;
  }

  private groupZone(c: number, part: number, name: string): Zone[] {
    const own = this.columns[c].filter((q) => q.node && q.part === part);

    if (!own.length) return [];
    const y = Math.min(...own.map((q) => q.y - q.height / 2)) - TOP;

    return [
      {
        name,
        x: this.x[c] - BOX,
        y,
        width: this.widths[c] + BOX * 2,
        height: Math.max(...own.map((q) => q.y + q.height / 2)) + BOX - y,
      },
    ];
  }
}

// ---------------------------------------------------------------- Ce qui s'allume
/** Tout ce qui est relié à un bloc, jusqu'au bout de la chaîne, dans chacun des usages qui passent par lui. */
export function reach(s: ScreenView, id: string): Lit & { uses: ScreenView['uses'] } {
  const by = new Map(s.edges.map((e) => [e.id, e]));
  const nodes = new Set([id]);
  const edges = new Set<string>();
  const self = s.uses.find((u) => u.node === id);
  const uses = self ? [self] : [];

  for (const u of self ? [self] : s.uses) {
    const own = u.edges.map((e) => by.get(e)!).filter(Boolean);

    if (!self && !own.some((e) => e.from === id || e.to === id)) continue;

    if (self) {
      for (const e of own) edges.add(e.id);
      continue;
    }

    uses.push(u);

    for (const ahead of [true, false]) {
      const queue = [id];
      const seen = new Set(queue);

      for (let q = queue.shift(); q !== undefined; q = queue.shift())
        for (const e of own)
          if ((ahead ? e.from : e.to) === q) {
            edges.add(e.id);
            const to = ahead ? e.to : e.from;

            if (!seen.has(to)) {
              seen.add(to);
              queue.push(to);
            }
          }
    }
  }

  for (const k of edges) {
    nodes.add(by.get(k)!.from);
    nodes.add(by.get(k)!.to);
  }

  return { nodes, edges, chosen: id, uses };
}
