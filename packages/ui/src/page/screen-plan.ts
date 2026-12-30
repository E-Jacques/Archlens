// Où placer les blocs : la carte de tous les écrans d'une application, puis la carte d'un écran.
import type { ScreenNodeView, ScreenView } from '@archlens/core/review/screens.ts';
import type { Dagre } from '../lib/dagre.ts';
import { uniq } from '../lib/text.ts';
import { NOTE, wide, type Arrow, type Block, type Lit, type Plan, type Point, type Zone } from './board.ts';
import { arrange } from './delta.ts';
import { pname } from './map.ts';

const REQUEST_LABEL = /^([A-Z{}]+) (\S+)$/;

declare const dagre: Dagre;

// ---------------------------------------------------------------- Tous les écrans
/** Écrans qu'on atteint de presque partout (connexion, accueil) : une flèche par écran cacherait le reste. */
export function everywhere(screens: ScreenView[]): Set<string> {
  const from = new Map<string, number>();

  for (const s of screens)
    for (const o of s.opens) if (o.to !== s.key) from.set(o.to, (from.get(o.to) ?? 0) + 1);

  return new Set([...from].filter(([, c]) => c > 5 && c > screens.length * 0.4).map(([k]) => k));
}

/** Le groupe d'un écran : son module ou, si toute l'application n'en fait qu'un, le début de son adresse. */
function grouper(screens: ScreenView[]): (s: ScreenView) => string {
  const mods = uniq(screens.map((s) => s.project));
  const top = mods.find((m) => screens.filter((s) => s.project === m).length > screens.length * 0.6);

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

export function appPlan(screens: ScreenView[], aspect: number): Plan {
  const [PAD, HEAD, GAP] = [18, 42, 16];
  const near = everywhere(screens);
  const own = new Set(screens.map((s) => s.key));

  const size = new Map(
    screens.map((s) => [
      s.key,
      {
        w: Math.max(
          130,
          Math.min(270, Math.max(wide(s.title, 15) + (s.status ? 16 : 0), wide(s.path, 12.5)) + 30),
        ),
        h: 50,
      },
    ]),
  );

  const links = screens.flatMap((s) =>
    s.opens
      .filter((o) => o.to !== s.key && own.has(o.to) && !near.has(o.to))
      .map((o) => ({ from: s.key, to: o.to, status: o.status })),
  );

  const group = grouper(screens);
  const home = new Map(screens.map((s) => [s.key, group(s) || `seul ${s.key}`]));
  // Les groupes reliés entre eux forment un même dessin.
  const lead = new Map([...home.values()].map((g) => [g, g]));

  const root = (g: string): string => {
    while (lead.get(g) !== g) g = lead.get(g)!;

    return g;
  };

  for (const l of links) lead.set(root(home.get(l.from)!), root(home.get(l.to)!));

  type Part = {
    at: Map<string, Point>;
    zones: Zone[];
    arrows: Arrow[];
    x0: number;
    y0: number;
    w: number;
    h: number;
    x: number;
    y: number;
  };

  const draw = (list: ScreenView[], dir: string, boxed: boolean): Part => {
    const mine = links.filter((l) => list.some((s) => s.key === l.from));
    const tied = new Set(mine.flatMap((l) => [l.from, l.to]));
    const g = new dagre.graphlib.Graph({ compound: true });

    g.setGraph({ rankdir: dir, nodesep: 26, ranksep: 70, edgesep: 16 });
    g.setDefaultEdgeLabel(() => ({}));
    const grids: { id: string; at: [string, number, number][]; w: number; h: number }[] = [];
    const groups = Map.groupBy(list, (s) => home.get(s.key)!);

    for (const [name, ss] of groups) {
      if (boxed) g.setNode(`z:${name}`, {});
      const free = ss.filter((s) => !tied.has(s.key));

      for (const s of ss)
        if (tied.has(s.key)) {
          const z = size.get(s.key)!;

          g.setNode(s.key, { width: z.w, height: z.h });
          if (boxed) g.setParent(s.key, `z:${name}`);
        }

      if (!free.length) continue;
      const cw = Math.max(...free.map((s) => size.get(s.key)!.w));
      const cols = Math.max(1, Math.round(Math.sqrt((free.length * 66 * aspect) / (cw + GAP))));

      const box = {
        id: `g:${name}`,
        at: free.map((s, i): [string, number, number] => [
          s.key,
          (i % cols) * (cw + GAP),
          Math.floor(i / cols) * 66,
        ]),
        w: Math.min(cols, free.length) * (cw + GAP) - GAP,
        h: Math.ceil(free.length / cols) * 66 - GAP,
      };

      grids.push(box);
      g.setNode(box.id, { width: box.w, height: box.h });
      if (boxed) g.setParent(box.id, `z:${name}`);
    }

    for (const l of mine) g.setEdge(l.from, l.to);
    dagre.layout(g);
    const at = new Map<string, Point>();

    for (const s of list)
      if (tied.has(s.key)) {
        const q = g.node(s.key);
        const z = size.get(s.key)!;

        at.set(s.key, [q.x - z.w / 2, q.y - z.h / 2]);
      }

    for (const b of grids) {
      const q = g.node(b.id);

      for (const [k, x, y] of b.at) at.set(k, [q.x - b.w / 2 + x, q.y - b.h / 2 + y]);
    }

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
          w: Math.max(...ss.map((s, i) => xs[i] + size.get(s.key)!.w)) + PAD - x,
          h: Math.max(...ys) + 50 + PAD - y,
        };
      });

    const arrows = mine.map((l): Arrow => ({
      id: linkId(l.from, l.to),
      pts: g.edge(l.from, l.to).points.map((p): Point => [p.x, p.y]),
      status: l.status,
    }));

    const all = [
      ...zones.flatMap((z) => [
        [z.x, z.y],
        [z.x + z.w, z.y + z.h],
      ]),
      ...[...at].flatMap(([k, [x, y]]) => [
        [x, y],
        [x + size.get(k)!.w, y + 50],
      ]),
      ...arrows.flatMap((a) => a.pts),
    ];

    const [x0, y0] = [0, 1].map((i) => Math.min(...all.map((p) => p[i])));

    return {
      at,
      zones,
      arrows,
      x0,
      y0,
      w: Math.max(...all.map((p) => p[0])) - x0,
      h: Math.max(...all.map((p) => p[1])) - y0,
      x: 0,
      y: 0,
    };
  };

  const fits = (p: Part) => Math.min(aspect / p.w, 1 / p.h);

  const parts = [...Map.groupBy(screens, (s) => root(home.get(s.key)!)).values()].map((list) => {
    // dagre refuse de rares dessins groupés : on se passe alors des cadres.
    for (const boxed of [true, false]) {
      const tries = ['TB', 'LR'].flatMap((d) => {
        try {
          return [draw(list, d, boxed)];
        } catch {
          return [];
        }
      });

      if (tries.length) return tries.sort((a, b) => fits(b) - fits(a))[0];
    }

    throw new Error('Dessin impossible');
  });

  arrange(parts, aspect, 34);
  const plan: Plan = { blocks: [], arrows: [], zones: [], titles: [] };
  const by = new Map(screens.map((s) => [s.key, s]));

  for (const p of parts) {
    const [dx, dy] = [p.x - p.x0, p.y - p.y0];

    for (const z of p.zones) plan.zones.push({ ...z, x: z.x + dx, y: z.y + dy });
    for (const a of p.arrows) plan.arrows.push({ ...a, pts: a.pts.map(([x, y]): Point => [x + dx, y + dy]) });

    for (const [k, [x, y]] of p.at) {
      const s = by.get(k)!;

      plan.blocks.push({
        id: k,
        name: s.title,
        sub: s.path,
        x: x + dx,
        y: y + dy,
        ...size.get(k)!,
        status: s.status,
      });
    }
  }

  return plan;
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

  const runs: { total: number; c: number }[] = [];

  want.forEach((w, i) => {
    runs.push({ total: w - off[i], c: 1 });

    while (runs.length > 1 && runs.at(-2)!.total / runs.at(-2)!.c > runs.at(-1)!.total / runs.at(-1)!.c) {
      const b = runs.pop()!;
      const a = runs.at(-1)!;

      a.total += b.total;
      a.c += b.c;
    }
  });

  return runs.flatMap((r) => Array<number>(r.c).fill(r.total / r.c)).map((v, i) => v + off[i]);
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

/** Il agit et il voit à gauche, l'écran au milieu, puis ce que l'application partage, puis l'extérieur. */
export function screenPlan(s: ScreenView, only?: Lit): Plan {
  const nodes = s.nodes.filter((n) => !only || only.nodes.has(n.id));
  const by = new Map(nodes.map((n) => [n.id, n]));

  const edges = s.edges.filter(
    (e) => by.has(e.from) && by.has(e.to) && e.from !== e.to && (!only || only.edges.has(e.id)),
  );

  // Une action s'éloigne de l'utilisateur, une donnée s'en rapproche : lues depuis lui, toutes vont vers la droite.
  const outward = edges.map((e) => ({
    e,
    a: e.kind === 'action' ? e.from : e.to,
    b: e.kind === 'action' ? e.to : e.from,
  }));

  const next = Map.groupBy(outward, (o) => o.a);
  const depth = new Map<string, number>();
  const state = new Map<string, number>();
  const order: string[] = [];
  const back = new Set<object>();

  const visit = (id: string): void => {
    state.set(id, 1);

    for (const o of next.get(id) ?? []) {
      if (state.get(o.b) === 1) back.add(o);
      else if (!state.has(o.b)) visit(o.b);
    }

    state.set(id, 2);
    order.unshift(id);
  };

  for (const n of nodes) if (!state.has(n.id) && (n.side === 'agit' || n.side === 'voit')) visit(n.id);
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);
  for (const id of order)
    for (const o of next.get(id) ?? [])
      if (!back.has(o) && by.get(o.b)!.side === 'dedans')
        depth.set(
          o.b,
          Math.max(depth.get(o.b) ?? 1, by.get(id)!.side === 'dedans' ? (depth.get(id) ?? 1) + 1 : 1),
        );

  const rows = Math.max(
    1,
    ...nodes.filter((n) => n.side === 'dedans').map((n) => Math.min(4, depth.get(n.id) ?? 1)),
  );

  const colOf = (n: ScreenNodeView) =>
    n.side === 'agit' || n.side === 'voit'
      ? 0
      : n.side === 'dedans'
        ? Math.min(4, depth.get(n.id) ?? 1)
        : n.side === 'global'
          ? rows + 1
          : rows + 2;

  interface Cell {
    id: string;
    n?: ScreenNodeView;
    h: number;
    y: number;
    part: number;
    l: Cell[];
    r: Cell[];
  }
  const cols: Cell[][] = Array.from({ length: rows + 3 }, () => []);
  const cell = new Map<string, Cell>();
  const [BOX, TOP] = [16, 38];
  const partOf = (n: ScreenNodeView) => (n.side === 'voit' || n.side === 'externe' ? 1 : 0);

  for (const n of nodes) {
    const c: Cell = {
      id: n.id,
      n,
      h: (n.side === 'écran' ? 40 : 48) + (notesOf(n)?.length ?? 0) * NOTE,
      y: 0,
      part: partOf(n),
      l: [],
      r: [],
    };

    cell.set(n.id, c);
    cols[colOf(n)].push(c);
  }

  // Une flèche qui saute une colonne y garde une place, pour ne passer derrière aucun bloc.
  const ways = outward.map(({ e, a, b }) => {
    let [p, q] = [cell.get(a)!, cell.get(b)!];
    const [ca, cb] = [colOf(by.get(a)!), colOf(by.get(b)!)];
    const flip = ca > cb;

    if (flip) [p, q] = [q, p];
    const chain = [p];

    for (let c = Math.min(ca, cb) + 1; c < Math.max(ca, cb); c++) {
      const d: Cell = {
        id: `${e.id}@${c}`,
        h: 6,
        y: 0,
        part: c === rows + 1 ? (by.get(a)!.side === 'écran' || by.get(b)!.side === 'écran' ? -1 : 1) : 0,
        l: [],
        r: [],
      };

      cols[c].push(d);
      chain.push(d);
    }

    chain.push(q);
    if (ca !== cb)
      chain.slice(1).forEach((c, i) => {
        chain[i].r.push(c);
        c.l.push(chain[i]);
      });

    return { e, chain, same: ca === cb, flip };
  });

  const mean = (cs: Cell[], c: Cell) => (cs.length ? cs.reduce((t, x) => t + x.y, 0) / cs.length : c.y);

  const gaps = (col: Cell[]) =>
    col.map((c, i) =>
      i
        ? (col[i - 1].h + c.h) / 2 +
          (col[i - 1].n && c.n ? 16 : 10) +
          (col[i - 1].part !== c.part ? BOX * 2 + TOP + 10 : 0)
        : 0,
    );

  const put = (col: Cell[], want: number[]) =>
    settle(want, gaps(col)).forEach((y, i) => {
      col[i].y = y;
    });

  cols[0].sort((a, b) => a.part - b.part);
  let y0 = 0;

  cols[0].forEach((c, i) => {
    y0 += i ? gaps(cols[0])[i] : 0;
    c.y = y0;
  });

  const last = cols.length - 1;

  for (let turn = 0; turn < 8; turn++) {
    const right = turn % 2 === 0;

    for (let i = 1; i <= last; i++) {
      const col = cols[right ? i : last - i + 1];

      if (!col.length) continue;
      const want = new Map(col.map((c) => [c, mean(right || !c.r.length ? c.l : c.r, c)]));

      if (turn < 6) {
        col.sort(
          (a, b) =>
            (col === cols[last] || col === cols[rows + 1] ? a.part - b.part : 0) ||
            want.get(a)! - want.get(b)!,
        );

        put(
          col,
          col.map((c) => want.get(c)!),
        );
      } else
        put(
          col,
          col.map((c) => mean([...c.l, ...c.r], c)),
        );
    }
  }

  const label = (n: ScreenNodeView) => route(n)?.[0] ?? n.name;

  const w = cols.map((col, i) =>
    Math.min(
      i === 0 || i === last ? 380 : 320,
      Math.max(
        i === 0 ? 190 : 150,
        ...col
          .filter((c) => c.n)
          .map(
            (c) =>
              Math.max(
                wide(label(c.n!), 15) + (c.n!.status ? 16 : 0),
                wide(under(c.n!) ?? '', 12.5),
                ...(notesOf(c.n!) ?? []).map((q) => wide(q.text, 13) + 22),
              ) + 30,
          ),
      ),
    ),
  );

  const x: number[] = [];

  cols.forEach((_, i) =>
    x.push(i ? x[i - 1] + w[i - 1] + (i === 1 || i === rows + 1 ? 150 : i === last ? 110 : 84) : 0),
  );

  const flat = cols.flat();
  const top = Math.min(...flat.map((c) => c.y - c.h / 2));
  const low = Math.max(...flat.map((c) => c.y + c.h / 2));
  const inner = cols.slice(1, rows + 1).flat();

  const mid = inner.length
    ? [Math.min(...inner.map((c) => c.y - c.h / 2)), Math.max(...inner.map((c) => c.y + c.h / 2))]
    : [top, low];

  const hi = Math.min(mid[0] - 56, (mid[0] + mid[1]) / 2 - 130);
  const lo = Math.max(mid[1] + 34, (mid[0] + mid[1]) / 2 + 130);
  const colAt = new Map(cols.flatMap((col, i) => col.map((c) => [c, i] as const)));

  // Les flèches d'un même côté d'un bloc se répartissent sur sa hauteur.
  const port = new Map<string, number>();

  const ends = ways.flatMap((q) =>
    q.same
      ? [
          { c: q.chain[0], side: 'r', to: q.chain[1], q, i: 0 },
          { c: q.chain[1], side: 'r', to: q.chain[0], q, i: 1 },
        ]
      : [
          { c: q.chain[0], side: 'r', to: q.chain[1], q, i: 0 },
          { c: q.chain.at(-1)!, side: 'l', to: q.chain.at(-2)!, q, i: 1 },
        ],
  );

  for (const group of Map.groupBy(ends, (p) => `${p.side}${p.c.id}`).values()) {
    group.sort((a, b) => a.to.y - b.to.y);
    const step = Math.min(9, (group[0].c.h - 14) / group.length);

    group.forEach((p, i) => port.set(`${p.q.e.id}|${p.i}`, p.c.y + (i - (group.length - 1) / 2) * step));
  }

  const arrows = ways.map(({ e, chain, same, flip }): Arrow => {
    const [ya, yb] = [port.get(`${e.id}|0`)!, port.get(`${e.id}|1`)!];
    const ca = colAt.get(chain[0])!;
    let pts: Point[];

    if (same) {
      const rx = x[ca] + w[ca];

      pts = [
        [rx, ya],
        [rx, yb],
      ];
    } else
      pts = [
        [x[ca] + w[ca], ya],
        ...chain.slice(1, -1).flatMap((c): Point[] => {
          const i = colAt.get(c)!;

          return [
            [x[i], c.y],
            [x[i] + w[i], c.y],
          ];
        }),
        [x[colAt.get(chain.at(-1)!)!], yb],
      ];
    // `flip` et le sens de lecture : la pointe va toujours du côté de `to`.
    if ((e.kind === 'donnée') !== flip) pts.reverse();

    return { id: e.id, pts, dashed: e.kind === 'donnée', flat: true, status: e.status };
  });

  const blocks = flat
    .filter((c) => c.n)
    .map((c): Block => {
      const i = colAt.get(c)!;
      const n = c.n!;

      return {
        id: n.id,
        name: label(n),
        sub: under(n),
        title: titleOf(n),
        x: x[i],
        y: c.y - c.h / 2,
        w: w[i],
        h: c.h,
        round: n.side === 'agit',
        outside: n.side === 'externe' || n.side === 'écran',
        status: n.status,
        notes: notesOf(n),
      };
    });

  // Un cadre par groupe ; celui de l'écran est l'hexagone.
  const groups = (
    [
      [0, 0, 'Il agit'],
      [0, 1, 'Il voit'],
      [rows + 1, 0, 'Global'],
      [last, 0, 'Navigation'],
      [last, 1, 'Externe'],
    ] as const
  ).flatMap(([c, part, name]): Zone[] => {
    const own = cols[c].filter((q) => q.n && q.part === part);

    if (!own.length) return [];
    const y = Math.min(...own.map((q) => q.y - q.h / 2)) - TOP;

    return [
      { name, x: x[c] - BOX, y, w: w[c] + BOX * 2, h: Math.max(...own.map((q) => q.y + q.h / 2)) + BOX - y },
    ];
  });

  const zones: Zone[] = [
    ...groups,
    { name: s.title, hex: true, x: x[1] - 72, y: hi, w: x[rows] + w[rows] + 72 - (x[1] - 72), h: lo - hi },
  ];

  return { blocks, arrows, zones, titles: [] };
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
