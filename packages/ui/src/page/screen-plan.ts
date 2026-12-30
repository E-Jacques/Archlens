// Où placer les blocs : la carte de tous les écrans d'une application, puis la carte d'un écran.
import type { Status } from './data.ts';
import type { ScreenEdgeView, ScreenNodeView, ScreenView } from '@archlens/core/review/screens.ts';
import type { Dagre, LayoutGraph } from '../lib/dagre.ts';
import { unique } from '../lib/text.ts';
import { NOTE, wide, type Arrow, type Block, type Lit, type Plan, type Point, type Zone } from './board.ts';
import { arrange } from './delta.ts';
import { projectName } from './map.ts';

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

  for (const screen of screens)
    for (const open of screen.opens)
      if (open.to !== screen.key) from.set(open.to, (from.get(open.to) ?? 0) + 1);

  return new Set(
    [...from]
      .filter(([, column]) => column > EVERYWHERE.count && column > screens.length * EVERYWHERE.share)
      .map(([key]) => key),
  );
}

/** Le groupe d'un écran : son module ou, si toute l'application n'en fait qu'un, le début de son adresse. */
function grouper(screens: ScreenView[]): (screen: ScreenView) => string {
  const modules = unique(screens.map((screen) => screen.project));

  const top = modules.find(
    (module) =>
      screens.filter((screen) => screen.project === module).length > screens.length * MAIN_MODULE_SHARE,
  );

  if (modules.length > 2 && !top) return (screen) => projectName(screen.project);

  const first = (screen: ScreenView) =>
    screen.path.split('/').filter((segment) => segment && segment[0] !== ':')[0] ?? '';

  const bySegment = Map.groupBy(screens, first);

  // Le cadre porte tout ce que ses adresses ont en commun.
  const shared = (screens: ScreenView[]) => {
    const paths = screens.map((screen) => screen.path.split('/'));
    const index = paths[0].findIndex((item, index) => paths.some((segments) => segments[index] !== item));

    return (index < 0 ? paths[0] : paths[0].slice(0, index)).join('/');
  };

  const nameOf = new Map(
    [...bySegment].map(([key, screens]) => [key, screens.length > 1 && key ? shared(screens) : '']),
  );

  return (screen) => nameOf.get(first(screen))!;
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
  graph: LayoutGraph;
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
  private readonly group: (screen: ScreenView) => string;
  private readonly home: Map<string, string>;
  // Les groupes reliés entre eux forment un même dessin.
  private readonly lead: Map<string, string>;

  constructor(screens: ScreenView[], aspect: number) {
    this.aspect = aspect;
    this.screens = screens;
    this.near = everywhere(this.screens);
    this.own = new Set(this.screens.map((screen) => screen.key));

    this.size = new Map(
      this.screens.map((screen) => [
        screen.key,
        {
          width: Math.max(
            SCREEN.least,
            Math.min(
              SCREEN.most,
              Math.max(
                wide(screen.title, SCREEN.name) + (screen.status ? SIGN_WIDTH : 0),
                wide(screen.path, SCREEN.path),
              ) + SCREEN.margins,
            ),
          ),
          height: 50,
        },
      ]),
    );

    this.links = this.screens.flatMap((screen) =>
      screen.opens
        .filter((open) => open.to !== screen.key && this.own.has(open.to) && !this.near.has(open.to))
        .map((open) => ({ from: screen.key, to: open.to, status: open.status })),
    );

    this.group = grouper(this.screens);

    this.home = new Map(
      this.screens.map((screen) => [screen.key, this.group(screen) || `seul ${screen.key}`]),
    );

    this.lead = new Map([...this.home.values()].map((text) => [text, text]));
  }

  run(): Plan {
    for (const opening of this.links)
      this.lead.set(this.root(this.home.get(opening.from)!), this.root(this.home.get(opening.to)!));

    const parts = [
      ...Map.groupBy(this.screens, (screen) => this.root(this.home.get(screen.key)!)).values(),
    ].map(this.best);

    arrange(parts, this.aspect, GROUPS_GAP);

    return this.assemble(parts);
  }

  private assemble(parts: AppPart[]): Plan {
    const plan: Plan = { blocks: [], arrows: [], zones: [], titles: [] };

    const by = new Map(this.screens.map((screen) => [screen.key, screen]));

    for (const part of parts) {
      const [deltaX, deltaY] = [part.x - part.originX, part.y - part.originY];

      for (const zone of part.zones) plan.zones.push({ ...zone, x: zone.x + deltaX, y: zone.y + deltaY });
      for (const arrow of part.arrows)
        plan.arrows.push({ ...arrow, points: arrow.points.map(([x, y]): Point => [x + deltaX, y + deltaY]) });

      for (const [key, [x, y]] of part.at) {
        const screen = by.get(key)!;

        plan.blocks.push({
          id: key,
          name: screen.title,
          subtitle: screen.path,
          x: x + deltaX,
          y: y + deltaY,
          ...this.size.get(key)!,
          status: screen.status,
        });
      }
    }

    return plan;
  }

  private readonly best = (list: ScreenView[]): AppPart => {
    // dagre refuse de rares dessins groupés : on se passe alors des cadres.
    for (const boxed of [true, false]) {
      const tries = ['TB', 'LR'].flatMap((direction) => {
        try {
          return [this.draw(list, direction, boxed)];
        } catch {
          return [];
        }
      });

      if (tries.length) return tries.sort((first, second) => this.fits(second) - this.fits(first))[0];
    }

    throw new Error('Dessin impossible');
  };

  private root(text: string): string {
    while (this.lead.get(text) !== text) text = this.lead.get(text)!;

    return text;
  }

  private draw(list: ScreenView[], folder: string, boxed: boolean): AppPart {
    const mine = this.links.filter((opening) => list.some((screen) => screen.key === opening.from));
    const tied = new Set(mine.flatMap((opening) => [opening.from, opening.to]));
    const graph = new dagre.graphlib.Graph({ compound: true });

    graph.setGraph({ rankdir: folder, nodesep: 26, ranksep: 70, edgesep: 16 });
    graph.setDefaultEdgeLabel(() => ({}));
    const grids: { id: string; at: [string, number, number][]; width: number; height: number }[] = [];
    const groups = Map.groupBy(list, (screen) => this.home.get(screen.key)!);

    this.placeGroups({ groups, boxed, graph, tied, grids });

    for (const opening of mine) graph.setEdge(opening.from, opening.to);
    dagre.layout(graph);
    const at = this.positions(list, tied, graph, grids);

    const zones = this.frames(groups, boxed, at);

    const arrows = mine.map((opening): Arrow => ({
      id: linkId(opening.from, opening.to),
      points: graph.edge(opening.from, opening.to).points.map((position): Point => [position.x, position.y]),
      status: opening.status,
    }));

    return this.bounded(zones, at, arrows);
  }

  private placeGroups({ groups, boxed, graph, tied, grids }: PlaceGroupsInput): void {
    for (const [name, screens] of groups) {
      if (boxed) graph.setNode(`z:${name}`, {});
      const free = screens.filter((screen) => !tied.has(screen.key));

      for (const screen of screens)
        if (tied.has(screen.key)) {
          const size = this.size.get(screen.key)!;

          graph.setNode(screen.key, { width: size.width, height: size.height });
          if (boxed) graph.setParent(screen.key, `z:${name}`);
        }

      if (!free.length) continue;
      const cellWidth = Math.max(...free.map((screen) => this.size.get(screen.key)!.width));

      const columns = Math.max(
        1,
        Math.round(Math.sqrt((free.length * SCREEN.row * this.aspect) / (cellWidth + GAP))),
      );

      const box = {
        id: `g:${name}`,
        at: free.map((screen, index): [string, number, number] => [
          screen.key,
          (index % columns) * (cellWidth + GAP),
          Math.floor(index / columns) * SCREEN.row,
        ]),
        width: Math.min(columns, free.length) * (cellWidth + GAP) - GAP,
        height: Math.ceil(free.length / columns) * SCREEN.row - GAP,
      };

      grids.push(box);
      graph.setNode(box.id, { width: box.width, height: box.height });
      if (boxed) graph.setParent(box.id, `z:${name}`);
    }
  }

  private bounded(zones: Zone[], at: Map<string, Point>, arrows: Arrow[]): AppPart {
    const all = [
      ...zones.flatMap((zone) => [
        [zone.x, zone.y],
        [zone.x + zone.width, zone.y + zone.height],
      ]),
      ...[...at].flatMap(([key, [x, y]]) => [
        [x, y],
        [x + this.size.get(key)!.width, y + SCREEN.height],
      ]),
      ...arrows.flatMap((arrow) => arrow.points),
    ];

    const [left, top] = [0, 1].map((index) => Math.min(...all.map((values) => values[index])));

    return {
      at,
      zones,
      arrows,
      originX: left,
      originY: top,
      width: Math.max(...all.map((values) => values[0])) - left,
      height: Math.max(...all.map((values) => values[1])) - top,
      x: 0,
      y: 0,
    };
  }

  private frames(groups: Map<string, ScreenView[]>, boxed: boolean, at: Map<string, Point>): Zone[] {
    const zones = [...groups]
      .filter(([name]) => boxed && !name.startsWith('seul '))
      .map(([name, screens]): Zone => {
        const values = screens.map((screen) => at.get(screen.key)![0]);
        const foundValues = screens.map((screen) => at.get(screen.key)![1]);
        const [x, y] = [Math.min(...values) - PAD, Math.min(...foundValues) - HEAD];

        return {
          name,
          x,
          y,
          width:
            Math.max(...screens.map((screen, index) => values[index] + this.size.get(screen.key)!.width)) +
            PAD -
            x,
          height: Math.max(...foundValues) + SCREEN.height + PAD - y,
        };
      });

    return zones;
  }

  private positions(
    list: ScreenView[],
    tied: Set<string>,
    graph: LayoutGraph,
    grids: { id: string; at: [string, number, number][]; width: number; height: number }[],
  ): Map<string, Point> {
    const at = new Map<string, Point>();

    for (const screen of list)
      if (tied.has(screen.key)) {
        const position = graph.node(screen.key);
        const size = this.size.get(screen.key)!;

        at.set(screen.key, [position.x - size.width / 2, position.y - size.height / 2]);
      }

    for (const grid of grids) {
      const position = graph.node(grid.id);

      for (const [key, x, y] of grid.at)
        at.set(key, [position.x - grid.width / 2 + x, position.y - grid.height / 2 + y]);
    }

    return at;
  }

  private fits(part: AppPart): number {
    return Math.min(this.aspect / part.width, 1 / part.height);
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
export const route = (node: ScreenNodeView): [string, string] | undefined => {
  const match = node.side === 'externe' ? REQUEST_LABEL.exec(node.name) : null;

  return match ? [match[1], match[2]] : undefined;
};

const under = (node: ScreenNodeView): string | undefined => {
  const inside = node.within ? `dans ${node.within}` : undefined;

  if (node.side === 'agit')
    return [EVENT[node.note?.toLowerCase() ?? ''] ?? node.note, inside].filter(Boolean).join(', ');
  if (node.side === 'écran') return undefined;
  if (node.side === 'voit' && node.shows) return node.shows.join(', ');

  return route(node)?.[1] ?? [node.note, inside].filter(Boolean).join(', ');
};

const MOST = 4;

/** Les lignes de changement d'un bloc. */
const notesOf = (node: ScreenNodeView): Block['notes'] => {
  const items = node.changes ?? [];

  return items.length
    ? [
        ...items.slice(0, items.length > MOST ? MOST - 1 : MOST),
        ...(items.length > MOST ? [{ text: `${items.length - MOST + 1} autres changements` }] : []),
      ]
    : undefined;
};

const titleOf = (node: ScreenNodeView) =>
  [
    node.name,
    node.note,
    ...(node.shows ?? []),
    ...(node.changes ?? []).map((change) => `${change.status} : ${change.text}`),
    node.within && `dans ${node.within}`,
  ]
    .filter(Boolean)
    .join('\n');

/** Des places qui respectent l'ordre et l'écart voulus, au plus près de ce qui est souhaité. */
function settle(want: number[], gap: number[]): number[] {
  const off: number[] = [];
  let sum = 0;

  want.forEach((_, index) => {
    sum += index ? gap[index] : 0;
    off.push(sum);
  });

  const runs: { total: number; count: number }[] = [];

  want.forEach((width, index) => {
    runs.push({ total: width - off[index], count: 1 });

    while (
      runs.length > 1 &&
      runs.at(-2)!.total / runs.at(-2)!.count > runs.at(-1)!.total / runs.at(-1)!.count
    ) {
      const last = runs.pop()!;
      const previous = runs.at(-1)!;

      previous.total += last.total;
      previous.count += last.count;
    }
  });

  return runs
    .flatMap((run) => Array<number>(run.count).fill(run.total / run.count))
    .map((row, index) => row + off[index]);
}

/** Les actions dont la séquence raconte ce bloc. Pour une donnée affichée : celles qui remplissent ses sources. */
export function tellers(screen: ScreenView, id: string): ScreenView['uses'] {
  const own = screen.uses.find((use) => use.node === id);

  if (own?.sequence) return [own];
  const lit = reach(screen, id);
  const told = screen.uses.filter((use) => use.sequence);
  const ends = new Map(screen.edges.map((edge) => [edge.id, edge]));
  const near = new Set(lit.nodes);

  near.delete(id);

  const found = own
    ? told.filter((use) =>
        use.edges.some((edge) => {
          const foundEdge = ends.get(edge);

          return !!foundEdge && near.has(foundEdge.kind === 'action' ? foundEdge.to : foundEdge.from);
        }),
      )
    : lit.uses.filter((use) => use.sequence);

  return [...found].sort((first, second) => Number(!!second.status) - Number(!!first.status));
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
export function screenPlan(screen: ScreenView, only?: Lit): Plan {
  return new ScreenPlanner(screen, only).run();
}

class ScreenPlanner {
  private readonly screen: ScreenView;
  private columnLefts!: number[];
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
  private columnAt!: Map<Cell, number>;
  // Les flèches d'un même côté d'un bloc se répartissent sur sa hauteur.
  private readonly port = new Map<string, number>();

  constructor(screen: ScreenView, only?: Lit) {
    this.screen = screen;
    this.nodes = this.screen.nodes.filter((node) => !only || only.nodes.has(node.id));
    this.by = new Map(this.nodes.map((node) => [node.id, node]));

    this.edges = this.screen.edges.filter(
      (edge) =>
        this.by.has(edge.from) &&
        this.by.has(edge.to) &&
        edge.from !== edge.to &&
        (!only || only.edges.has(edge.id)),
    );

    this.outward = this.edges.map((edge) => ({
      edge,
      from: edge.kind === 'action' ? edge.from : edge.to,
      to: edge.kind === 'action' ? edge.to : edge.from,
    }));

    this.next = Map.groupBy(this.outward, (outward) => outward.from);
  }

  run(): Plan {
    this.rank();

    this.rows = Math.max(
      1,
      ...this.nodes
        .filter((node) => node.side === 'dedans')
        .map((node) => Math.min(MOST_DEPTH, this.depth.get(node.id) ?? 1)),
    );

    this.columns = Array.from({ length: this.rows + OUTER_COLUMNS }, () => []);

    this.fillColumns();
    this.ways = this.outward.map(this.thread);

    this.settleFirst();
    this.last = this.columns.length - 1;

    this.settleRows();

    this.widths = this.columns.map((column, index) => this.widthOf(column, index));

    this.measure();
    const flat = this.columns.flat();

    const [top, bottom] = this.limits(flat);

    this.columnAt = new Map(
      this.columns.flatMap((column, index) => column.map((cell) => [cell, index] as const)),
    );

    this.spreadPorts();
    const arrows = this.ways.map(this.arrowOf);

    const blocks = flat.filter((cell) => cell.node).map(this.blockOf);

    return { blocks, arrows, zones: this.zones(top, bottom), titles: [] };
  }

  /** Largeur d'une colonne : son plus long texte, dans des bornes. */
  private widthOf(column: Cell[], index: number): number {
    return Math.min(
      index === 0 || index === this.last ? COLUMN.sideMost : COLUMN.most,
      Math.max(
        index === 0 ? COLUMN.firstLeast : COLUMN.least,
        ...column
          .filter((cell) => cell.node)
          .map(
            (cell) =>
              Math.max(
                wide(this.label(cell.node!), SCREEN.name) + (cell.node!.status ? SIGN_WIDTH : 0),
                wide(under(cell.node!) ?? '', SCREEN.path),
                ...(notesOf(cell.node!) ?? []).map(
                  (note) => wide(note.text, NOTE_TEXT.size) + NOTE_TEXT.margins,
                ),
              ) + SCREEN.margins,
          ),
      ),
    );
  }

  /** Haut et bas du cadre de l'écran, autour de ses blocs. */
  private limits(flat: Cell[]): [number, number] {
    const top = Math.min(...flat.map((cell) => cell.y - cell.height / 2));
    const low = Math.max(...flat.map((cell) => cell.y + cell.height / 2));
    const inner = this.columns.slice(1, this.rows + 1).flat();

    const middle = inner.length
      ? [
          Math.min(...inner.map((cell) => cell.y - cell.height / 2)),
          Math.max(...inner.map((cell) => cell.y + cell.height / 2)),
        ]
      : [top, low];

    const otherTop = Math.min(middle[0] - FRAME.above, (middle[0] + middle[1]) / 2 - FRAME.leastHalf);
    const bottom = Math.max(middle[1] + FRAME.below, (middle[0] + middle[1]) / 2 + FRAME.leastHalf);

    return [otherTop, bottom];
  }

  private zones(top: number, bottom: number): Zone[] {
    // Un cadre par groupe ; celui de l'écran est l'hexagone.
    const groups = (
      [
        [0, 0, 'Il agit'],
        [0, 1, 'Il voit'],
        [this.rows + 1, 0, 'Global'],
        [this.last, 0, 'Navigation'],
        [this.last, 1, 'Externe'],
      ] as const
    ).flatMap(([column, part, name]) => this.groupZone(column, part, name));

    return [
      ...groups,
      {
        name: this.screen.title,
        hex: true,
        x: this.columnLefts[1] - FRAME.side,
        y: top,
        width:
          this.columnLefts[this.rows] +
          this.widths[this.rows] +
          FRAME.side -
          (this.columnLefts[1] - FRAME.side),
        height: bottom - top,
      },
    ];
  }

  private readonly blockOf = (cell: Cell): Block => {
    const index = this.columnAt.get(cell)!;
    const node = cell.node!;

    return {
      id: node.id,
      name: this.label(node),
      subtitle: under(node),
      title: titleOf(node),
      x: this.columnLefts[index],
      y: cell.y - cell.height / 2,
      width: this.widths[index],
      height: cell.height,
      round: node.side === 'agit',
      outside: node.side === 'externe' || node.side === 'écran',
      status: node.status,
      notes: notesOf(node),
    };
  };

  private readonly arrowOf = ({ edge, chain, same, flip }: Way): Arrow => {
    const [startY, endY] = [this.port.get(`${edge.id}|0`)!, this.port.get(`${edge.id}|1`)!];
    const startColumn = this.columnAt.get(chain[0])!;
    let points: Point[];

    if (same) {
      const rightEdge = this.columnLefts[startColumn] + this.widths[startColumn];

      points = [
        [rightEdge, startY],
        [rightEdge, endY],
      ];
    } else
      points = [
        [this.columnLefts[startColumn] + this.widths[startColumn], startY],
        ...chain.slice(1, -1).flatMap((cell): Point[] => {
          const index = this.columnAt.get(cell)!;

          return [
            [this.columnLefts[index], cell.y],
            [this.columnLefts[index] + this.widths[index], cell.y],
          ];
        }),
        [this.columnLefts[this.columnAt.get(chain.at(-1)!)!], endY],
      ];
    // `flip` et le sens de lecture : la pointe va toujours du côté de `to`.
    if ((edge.kind === 'donnée') !== flip) points.reverse();

    return { id: edge.id, points, dashed: edge.kind === 'donnée', flat: true, status: edge.status };
  };

  // Une flèche qui saute une colonne y garde une place, pour ne passer derrière aucun bloc.
  private readonly thread = ({ edge, from: first, to: second }: Outward): Way => {
    let [cell, otherCell] = [this.cell.get(first)!, this.cell.get(second)!];

    const [startColumn, endColumn] = [
      this.columnOf(this.by.get(first)!),
      this.columnOf(this.by.get(second)!),
    ];

    const flip = startColumn > endColumn;

    if (flip) [cell, otherCell] = [otherCell, cell];
    const chain = [cell];

    for (
      let column = Math.min(startColumn, endColumn) + 1;
      column < Math.max(startColumn, endColumn);
      column++
    ) {
      const cell: Cell = {
        id: `${edge.id}@${column}`,
        height: 6,
        y: 0,
        part:
          column === this.rows + 1
            ? this.by.get(first)!.side === 'écran' || this.by.get(second)!.side === 'écran'
              ? -1
              : 1
            : 0,
        lefts: [],
        rights: [],
      };

      this.columns[column].push(cell);
      chain.push(cell);
    }

    chain.push(otherCell);
    if (startColumn !== endColumn)
      chain.slice(1).forEach((cell, index) => {
        chain[index].rights.push(cell);
        cell.lefts.push(chain[index]);
      });

    return { edge, chain, same: startColumn === endColumn, flip };
  };

  private rank(): void {
    for (const node of this.nodes)
      if (!this.state.has(node.id) && (node.side === 'agit' || node.side === 'voit')) this.visit(node.id);

    for (const node of this.nodes) if (!this.state.has(node.id)) this.visit(node.id);

    for (const id of this.order)
      for (const outward of this.next.get(id) ?? [])
        if (!this.back.has(outward) && this.by.get(outward.to)!.side === 'dedans')
          this.depth.set(
            outward.to,
            Math.max(
              this.depth.get(outward.to) ?? 1,
              this.by.get(id)!.side === 'dedans' ? (this.depth.get(id) ?? 1) + 1 : 1,
            ),
          );
  }

  private fillColumns(): void {
    for (const node of this.nodes) {
      const cell: Cell = {
        id: node.id,
        node,
        height:
          (node.side === 'écran' ? BLOCK_H.screen : BLOCK_H.other) + (notesOf(node)?.length ?? 0) * NOTE,
        y: 0,
        part: this.partOf(node),
        lefts: [],
        rights: [],
      };

      this.cell.set(node.id, cell);
      this.columns[this.columnOf(node)].push(cell);
    }
  }

  private settleFirst(): void {
    this.columns[0].sort((first, second) => first.part - second.part);

    let top = 0;

    this.columns[0].forEach((cell, index) => {
      top += index ? this.gaps(this.columns[0])[index] : 0;
      cell.y = top;
    });
  }

  private settleRows(): void {
    for (let turn = 0; turn < TURNS; turn++) {
      const right = turn % 2 === 0;

      for (let index = 1; index <= this.last; index++) {
        const column = this.columns[right ? index : this.last - index + 1];

        if (!column.length) continue;

        const want = new Map(
          column.map((cell) => [
            cell,
            this.mean(right || !cell.rights.length ? cell.lefts : cell.rights, cell),
          ]),
        );

        if (turn < SORTING_TURNS) {
          column.sort(
            (first, second) =>
              (column === this.columns[this.last] || column === this.columns[this.rows + 1]
                ? first.part - second.part
                : 0) || want.get(first)! - want.get(second)!,
          );

          this.put(
            column,
            column.map((cell) => want.get(cell)!),
          );
        } else
          this.put(
            column,
            column.map((cell) => this.mean([...cell.lefts, ...cell.rights], cell)),
          );
      }
    }
  }

  private measure(): void {
    this.columnLefts = [];

    this.columns.forEach((_, index) =>
      this.columnLefts.push(
        index
          ? this.columnLefts[index - 1] +
              this.widths[index - 1] +
              (index === 1 || index === this.rows + 1
                ? COLUMN_GAP.frame
                : index === this.last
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
            { cell: way.chain[0], side: 'r', to: way.chain[1], way, end: 0 },
            { cell: way.chain[1], side: 'r', to: way.chain[0], way, end: 1 },
          ]
        : [
            { cell: way.chain[0], side: 'r', to: way.chain[1], way, end: 0 },
            { cell: way.chain.at(-1)!, side: 'l', to: way.chain.at(-2)!, way, end: 1 },
          ],
    );

    for (const group of Map.groupBy(ends, (port) => `${port.side}${port.cell.id}`).values()) {
      group.sort((first, second) => first.to.y - second.to.y);
      const step = Math.min(PORT.most, (group[0].cell.height - PORT.margins) / group.length);

      group.forEach((port, index) =>
        this.port.set(
          `${port.way.edge.id}|${port.end}`,
          port.cell.y + (index - (group.length - 1) / 2) * step,
        ),
      );
    }
  }

  private visit(id: string): void {
    this.state.set(id, 1);

    for (const outward of this.next.get(id) ?? []) {
      if (this.state.get(outward.to) === 1) this.back.add(outward);
      else if (!this.state.has(outward.to)) this.visit(outward.to);
    }

    this.state.set(id, 2);
    this.order.unshift(id);
  }

  private columnOf(node: ScreenNodeView): number {
    return node.side === 'agit' || node.side === 'voit'
      ? 0
      : node.side === 'dedans'
        ? Math.min(MOST_DEPTH, this.depth.get(node.id) ?? 1)
        : node.side === 'global'
          ? this.rows + 1
          : this.rows + 2;
  }

  private partOf(node: ScreenNodeView): 1 | 0 {
    return node.side === 'voit' || node.side === 'externe' ? 1 : 0;
  }

  private mean(cells: Cell[], cell: Cell): number {
    return cells.length ? cells.reduce((total, cell) => total + cell.y, 0) / cells.length : cell.y;
  }

  private gaps(column: Cell[]): number[] {
    return column.map((cell, index) =>
      index
        ? (column[index - 1].height + cell.height) / 2 +
          (column[index - 1].node && cell.node ? ROW_GAP.blocks : ROW_GAP.passing) +
          (column[index - 1].part !== cell.part ? BOX * 2 + TOP + ROW_GAP.parts : 0)
        : 0,
    );
  }

  private put(column: Cell[], want: number[]): void {
    settle(want, this.gaps(column)).forEach((y, index) => {
      column[index].y = y;
    });
  }

  private label(node: ScreenNodeView): string {
    return route(node)?.[0] ?? node.name;
  }

  private groupZone(column: number, part: number, name: string): Zone[] {
    const own = this.columns[column].filter((cell) => cell.node && cell.part === part);

    if (!own.length) return [];
    const y = Math.min(...own.map((cell) => cell.y - cell.height / 2)) - TOP;

    return [
      {
        name,
        x: this.columnLefts[column] - BOX,
        y,
        width: this.widths[column] + BOX * 2,
        height: Math.max(...own.map((cell) => cell.y + cell.height / 2)) + BOX - y,
      },
    ];
  }
}

// ---------------------------------------------------------------- Ce qui s'allume
/** Tout ce qui est relié à un bloc, jusqu'au bout de la chaîne, dans chacun des usages qui passent par lui. */
export function reach(screen: ScreenView, id: string): Lit & { uses: ScreenView['uses'] } {
  const by = new Map(screen.edges.map((edge) => [edge.id, edge]));
  const nodes = new Set([id]);
  const edges = new Set<string>();
  const self = screen.uses.find((use) => use.node === id);
  const uses = self ? [self] : [];

  for (const use of self ? [self] : screen.uses) {
    const own = use.edges.map((edge) => by.get(edge)!).filter(Boolean);

    if (!self && !own.some((edge) => edge.from === id || edge.to === id)) continue;

    if (self) {
      for (const edge of own) edges.add(edge.id);
      continue;
    }

    uses.push(use);

    for (const ahead of [true, false]) {
      const queue = [id];
      const seen = new Set(queue);

      for (let current = queue.shift(); current !== undefined; current = queue.shift())
        for (const edge of own)
          if ((ahead ? edge.from : edge.to) === current) {
            edges.add(edge.id);
            const to = ahead ? edge.to : edge.from;

            if (!seen.has(to)) {
              seen.add(to);
              queue.push(to);
            }
          }
    }
  }

  for (const edge of edges) {
    nodes.add(by.get(edge)!.from);
    nodes.add(by.get(edge)!.to);
  }

  return { nodes, edges, chosen: id, uses };
}
