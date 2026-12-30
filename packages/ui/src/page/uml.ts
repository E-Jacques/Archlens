// Diagramme de classes d'une branche : les classes touchées, leurs membres et leurs relations, chacun à sa couleur.
import { KIND } from './classes.ts';
import { byId, D, types, type ClassNode, type Delta, type Relation, type Status } from './data.ts';
import type { Box, Point } from '../lib/nav.ts';
import type { Dagre, DGraph } from '../lib/dagre.ts';
import { pname, type Rect } from './map.ts';
import {
  alarmed,
  arrange,
  mname,
  SIGN,
  touchedMods,
  touches,
  type Chosen,
  type Focus,
  type Hit,
  type Picked,
  type Pill,
  type Wide,
  type Write,
} from './delta.ts';
import { n } from '../lib/text.ts';

import { ALARM, BASELINE, DASHES, FULL_CIRCLE, MODULE_NAME, ROW, WEIGHT } from './ink.ts';

/** En-tête d'une classe, selon qu'elle porte un stéréotype. */
const HEAD_HEIGHT = { stereotype: 58, plain: 42 };

const CARD = {
  least: 150,
  most: 380,
  name: 17,
  leastName: 10.5,
  nameMargins: 60,
  row: 14,
  rowMargins: 48,
  radius: 7,
  border: 2.4,
  plainBorder: 1.4,
  tint: 0.24,
};

const NAME_ROW = { margins: 14, alarm: 26, y: 27, belowStereotypeY: 42, alone: 40 };
const STEREOTYPE = { size: 13, y: 21 };
const PLAIN_DASHES = [5, 4];

const MEMBER = {
  text: 14,
  softText: 13,
  left: 26,
  softLeft: 12,
  margins: 34,
  softMargins: 20,
  baseline: 15,
  signLeft: 10,
  tint: 0.15,
  strikeY: 10.5,
  strike: 1.2,
};

/** Au-delà, chaque module se dessine seul. */
const MOST_TOGETHER = 40;
const GROUPS_GAP = 70;
const MODULES_GAP = 80;
const WORLD_MARGIN = 30;
/** Écart gardé entre deux cadres quand un nom trop long élargit le premier. */
const NAMES_GAP = 14;
const LINK_LABEL = { size: 13, margins: 18, height: 24 };
/** Au-delà, les relations entre modules s'effacent. */
const CROWD = 14;
/** Seuils de zoom : les cadres seuls, les étiquettes, leur texte entier, les alertes. */
const ZOOM = { tiny: 0.17, labelSpots: 0.32, alarm: 0.4 };

const ALPHA = {
  unlitBox: 0.2,
  boxTint: 0.45,
  filtered: 0.1,
  farLink: 0.35,
  plainLink: 0.75,
  unlitLink: 0.18,
  unlitCard: 0.22,
  clickable: 0.15,
  unlitName: 0.3,
};

const BOX = { radius: 16, leastRadius: 3, chosen: 3, border: 1.5 };
const TITLE = { size: 20, least: 11, left: 20, y: 26, margins: 40 };
const LINK = { changed: 2.6, plain: 1.5 };
/** Pointe d'une relation : sa taille, l'angle et la longueur de ses ailes. */
const ARROW = { size: 15, least: 7, angle: 0.48, wing: 1.1 };
const LEAST_TARGET = { width: 30, height: 12 };
const LEAST_READABLE = 7.5;
const RING = { gap: 4, radius: 3 };
const MOST_NAME = 24;
const LABEL_SPOTS = [0.4, 0.6, 0.25];

declare const dagre: Dagre;
/** Une ligne de classe. `soft` : un compte, pas un membre. */
interface Line {
  text: string;
  status?: Status;
  soft?: boolean;
}
/** Une classe posée : `sections` empile marques, propriétés, méthodes ; `head`, hauteur de l'en-tête. */
export interface UmlCard extends Rect {
  classNode: ClassNode;
  id: string;
  sections: Line[][];
  head: number;
  picked: Picked;
}
/** Le cadre d'un module. `s` et `on` : où il est à l'écran, et s'il est allumé, au dernier dessin. */
export interface UmlBox extends Rect {
  module: { id: string; name: string; status?: Status };
  cards: UmlCard[];
  least: number;
  on: boolean;
  screenBox?: Box;
}
/** `at` : la place de l'étiquette. `far` : un lien direct entre deux modules, parmi beaucoup. */
export interface UmlLink {
  link: Relation;
  points: Point[];
  at?: Point;
  far?: boolean;
  alpha: number;
  on: (t: number) => Point;
}
export interface UmlPlan {
  boxes: UmlBox[];
  links: UmlLink[];
  at: Map<string, UmlBox>;
  world: Box;
  cards: Map<string, UmlCard>;
}
/** Un groupe dessiné à part, à sa propre origine (`x0`, `y0`). `arrange` lui donne ensuite sa place. */
interface Drawing extends Rect {
  boxes: UmlBox[];
  links: UmlLink[];
  place: Map<string, Point>;
  originX: number;
  originY: number;
}

export const U: Delta['classes'] = D?.classes ?? { nodes: [], relations: [] };
export const classOf = byId(U.nodes);
export const VERBED: Record<string, string> = {
  extends: 'hérite de',
  implements: 'réalise',
  holds: 'contient',
  creates: 'crée',
  uses: 'utilise',
};
export const WAS: Record<string, string> = {
  extends: 'héritait',
  implements: 'réalisait',
  holds: 'contenait',
  creates: 'créait',
  uses: 'utilisait',
};
export const STEREO = (c: ClassNode): string =>
  c.role
    ? `«${c.role}»`
    : c.abstract && c.kind === 'class'
      ? '«abstraite»'
      : c.kind === 'class'
        ? ''
        : `«${KIND[c.kind] ?? c.kind}»`;
export const relationText = (r: Relation): string =>
  `${SIGN[r.status!]} ${VERBED[r.kind]}${r.was ? ` (${WAS[r.was]})` : ''}`;
/** Classes touchées d'un module, ou de toute la branche. */
export const umlClasses = (only?: string): ClassNode[] =>
  U.nodes.filter((c) => c.status && (!only || c.project === only));

/** Hauteurs et lignes d'une classe : en-tête, puis marques, propriétés, méthodes, et ce qui n'a pas bougé. */
export function umlCard(c: ClassNode, wide: Wide): UmlCard {
  const MAX = 24;
  const sections: Line[][] = [];

  for (const rows of [c.marks, c.fields, c.methods])
    if (rows.length) {
      const cutAt = rows.length > MAX + 1 ? MAX : rows.length;

      sections.push([
        ...rows.slice(0, cutAt),
        ...(rows.length > cutAt ? [{ text: `et ${rows.length - cutAt} de plus`, soft: true }] : []),
      ]);
    }

  const s = c.still;

  const rest =
    s &&
    [
      s.fields && n(s.fields, c.kind === 'enum' ? 'valeur' : 'propriété'),
      s.methods && n(s.methods, 'méthode'),
    ].filter(Boolean);

  if (rest?.length) sections.push([{ text: `${rest.join(' et ')} sans changement`, soft: true }]);
  const head = STEREO(c) ? HEAD_HEIGHT.stereotype : HEAD_HEIGHT.plain;

  const w = Math.min(
    CARD.most,
    Math.max(
      CARD.least,
      wide(c.name, WEIGHT.bold) * CARD.name + CARD.nameMargins,
      ...sections.flat().map((r) => wide(r.text, WEIGHT.regular) * CARD.row + CARD.rowMargins),
    ),
  );

  return {
    classNode: c,
    id: c.id,
    sections,
    head,
    width: w,
    height: head + sections.reduce((t, rows) => t + rows.length * ROW.height + ROW.sectionPad, 0),
  } as UmlCard;
}

/** Marge du cadre d'un module, place de son nom, écart entre ses classes. */
const PAD = 22;
const HEAD = 52;
const GAP = 26;

/** Place les classes : dagre pour celles qui sont reliées, une grille pour les autres, puis les groupes côte à côte. */
export function umlPlan(aspect: number, only: string | undefined, wide: Wide): UmlPlan {
  return new UmlPlanner(aspect, only, wide).run();
}

class UmlPlanner {
  private readonly wide: Wide;
  private readonly aspect: number;
  private readonly own: Set<string>;
  private readonly relations: Relation[];
  private readonly used: Set<string>;
  private readonly cards: UmlCard[];
  private readonly byCard: Map<string, UmlCard>;
  // Les modules que des relations rapprochent forment un même dessin.
  private readonly lead: Map<string, string>;

  constructor(aspect: number, only: string | undefined, wide: Wide) {
    this.wide = wide;
    this.aspect = aspect;
    this.own = new Set(umlClasses(only).map((c) => c.id));
    this.relations = U.relations.filter((r) => this.own.has(r.from) || this.own.has(r.to));
    this.used = new Set([...this.own, ...this.relations.flatMap((r) => [r.from, r.to])]);
    this.cards = U.nodes.filter((c) => this.used.has(c.id)).map((c) => umlCard(c, this.wide));
    this.byCard = byId(this.cards);
    this.lead = new Map(this.cards.map((c) => [c.classNode.project, c.classNode.project]));
  }

  run(): UmlPlan {
    for (const r of this.relations)
      this.lead.set(
        this.root(this.byCard.get(r.from)!.classNode.project),
        this.root(this.byCard.get(r.to)!.classNode.project),
      );

    const groups = Object.values(
      Object.groupBy(this.cards, (c) => this.root(c.classNode.project)),
    ) as UmlCard[][];

    const parts = groups.map((list) => {
      const ids = new Set(list.map((c) => c.id));
      const rels = this.relations.filter((r) => ids.has(r.from));

      return (list.length <= MOST_TOGETHER && this.best(list, rels)) || this.spread(list, rels);
    });

    arrange(parts, this.aspect, GROUPS_GAP);

    const boxes: UmlBox[] = [];

    const links: UmlLink[] = [];

    for (const p of parts) {
      const [dx, dy] = [p.x - p.originX, p.y - p.originY];

      landBoxes(p, dx, dy, boxes);

      landLinks(p, dx, dy, links);
    }

    const [x0, y0] = [
      Math.min(...boxes.map((b) => b.x), ...links.flatMap((q) => q.points.map((p) => p[0]))) - WORLD_MARGIN,
      Math.min(...boxes.map((b) => b.y), ...links.flatMap((q) => q.points.map((p) => p[1]))) - WORLD_MARGIN,
    ];

    const [x1, y1] = [
      Math.max(...boxes.map((b) => b.x + b.width), ...links.flatMap((q) => q.points.map((p) => p[0]))) +
        WORLD_MARGIN,
      Math.max(...boxes.map((b) => b.y + b.height), ...links.flatMap((q) => q.points.map((p) => p[1]))) +
        WORLD_MARGIN,
    ];

    return {
      boxes,
      links,
      at: new Map(boxes.map((b) => [b.module.id, b])),
      cards: this.byCard,
      world: [x0, y0, x1 - x0, y1 - y0],
    };
  }

  private root(p: string): string {
    while (this.lead.get(p) !== p) p = this.lead.get(p)!;

    return p;
  }

  // Un parent se lit au-dessus de ce qui en hérite.
  private up(r: Relation): boolean {
    return r.kind === 'extends' || r.kind === 'implements';
  }

  private draw(list: UmlCard[], dir: string, mine: Relation[]): Drawing {
    const tied = new Set(mine.flatMap((r) => [r.from, r.to]));
    const g = new dagre.graphlib.Graph({ compound: true });

    g.setGraph({ rankdir: dir, nodesep: 40, ranksep: 64, edgesep: 24, marginx: 0, marginy: 0 });
    g.setDefaultEdgeLabel(() => ({}));
    const mods = Object.groupBy(list, (c) => c.classNode.project) as Record<string, UmlCard[]>;
    const grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[] = [];

    this.placeModules(mods, g, tied, grids);

    this.addRelations(mine, g);

    dagre.layout(g);
    const place = positions(list, tied, g, grids);

    const boxes = this.frames(mods, place);

    const links = mine.map((r) => {
      return this.linkOf(g, r, place);
    });

    return bounded(boxes, links, place);
  }

  private placeModules(
    mods: Record<string, UmlCard[]>,
    g: DGraph,
    tied: Set<string>,
    grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[],
  ): void {
    for (const [m, cs] of Object.entries(mods)) {
      g.setNode(`m:${m}`, {});
      const free = cs.filter((c) => !tied.has(c.id)).sort((a, b) => b.height - a.height);
      // Le nom du module réserve sa place : sa plus large classe compte pour lui.
      const need = this.wide(mname(m), WEIGHT.heavy) * MODULE_NAME.size + MODULE_NAME.margins - 2 * PAD;
      const big = cs.filter((c) => tied.has(c.id)).sort((a, b) => b.width - a.width)[0];

      for (const c of cs)
        if (tied.has(c.id)) {
          g.setNode(c.id, { width: c === big ? Math.max(c.width, need) : c.width, height: c.height });
          g.setParent(c.id, `m:${m}`);
        }

      if (free.length) {
        this.placeFree(free, m, grids, g);
      }
    }
  }

  private frames(mods: Record<string, UmlCard[]>, place: Map<string, Point>): UmlBox[] {
    const boxes = Object.entries(mods).map(([m, cs]) => {
      let x0 = Math.min(...cs.map((c) => place.get(c.id)![0])) - PAD;
      const y0 = Math.min(...cs.map((c) => place.get(c.id)![1])) - HEAD;
      const w = Math.max(...cs.map((c) => place.get(c.id)![0] + c.width)) + PAD - x0;
      const more = this.wide(mname(m), WEIGHT.heavy) * MODULE_NAME.size + MODULE_NAME.margins - w;
      const tight = x0;

      if (more > 0) x0 -= more / 2;

      return {
        module: touchedMods.get(m) ?? { id: m, name: pname(m) },
        cards: cs,
        x: x0,
        y: y0,
        least: w + tight - x0,
        width: Math.max(w, this.wide(mname(m), WEIGHT.heavy) * MODULE_NAME.size + MODULE_NAME.margins),
        height: Math.max(...cs.map((c) => place.get(c.id)![1] + c.height)) + PAD - y0,
      } as UmlBox;
    });

    // Un nom de module trop long élargit son cadre, jusqu'à celui d'à côté.
    for (const b of boxes)
      for (const o of boxes)
        if (o !== b && o.x > b.x && o.y < b.y + b.height && b.y < o.y + o.height)
          b.width = Math.max(b.least, Math.min(b.width, o.x - b.x - NAMES_GAP));

    return boxes;
  }

  private placeFree(
    free: UmlCard[],
    m: string,
    grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[],
    g: DGraph,
  ): void {
    const cw = Math.max(...free.map((c) => c.width));
    const tall = free.reduce((s, c) => s + c.height + GAP, 0);

    const cols = Math.max(1, Math.min(free.length, Math.round(Math.sqrt((tall * this.aspect) / (cw + GAP)))));

    const ys: number[] = Array(cols).fill(0);

    const at = free.map((c): [UmlCard, number, number] => {
      const i = ys.indexOf(Math.min(...ys));
      const p: [UmlCard, number, number] = [c, i * (cw + GAP), ys[i]];

      ys[i] += c.height + GAP;

      return p;
    });

    const box = { id: `g:${m}`, at, width: cols * (cw + GAP) - GAP, height: Math.max(...ys) - GAP };

    grids.push(box);
    g.setNode(box.id, { width: box.width, height: box.height });
    g.setParent(box.id, `m:${m}`);
  }

  private linkOf(g: DGraph, r: Relation, place: Map<string, Point>): UmlLink {
    const e = g.edge(...((this.up(r) ? [r.to, r.from] : [r.from, r.to]) as [string, string]));
    const pts = e.points.map((p): Point => [p.x, p.y]);

    if (this.up(r)) pts.reverse();

    // La place réservée peut dépasser la classe : le trait va jusqu'à son bord.
    const touch = (id: string, [x, y]: Point): Point => {
      const [cx, cy] = place.get(id)!;
      const c = this.byCard.get(id)!;

      return [Math.min(cx + c.width, Math.max(cx, x)), Math.min(cy + c.height, Math.max(cy, y))];
    };

    pts[0] = touch(r.from, pts[0]);
    pts[pts.length - 1] = touch(r.to, pts.at(-1)!);

    return { link: r, points: pts, at: r.status ? [e.x, e.y] : undefined } as UmlLink;
  }

  private addRelations(mine: Relation[], g: DGraph): void {
    for (const r of mine) {
      const w = r.status ? this.wide(relationText(r), WEIGHT.bold) * LINK_LABEL.size + LINK_LABEL.margins : 0;

      g.setEdge(...((this.up(r) ? [r.to, r.from] : [r.from, r.to]) as [string, string]), {
        width: w,
        height: w ? LINK_LABEL.height : 0,
        labelpos: 'c',
      });
    }
  }

  private fits(p: Drawing): number {
    return Math.min(this.aspect / p.width, 1 / p.height);
  }

  // dagre refuse de rares dessins : on s'en passe alors, sans perdre de relation.
  private best(list: UmlCard[], rels: Relation[]): Drawing | undefined {
    return (rels.length ? ['TB', 'LR'] : ['TB'])
      .flatMap((d) => {
        try {
          return [this.draw(list, d, rels)];
        } catch {
          return [];
        }
      })
      .sort((a, b) => this.fits(b) - this.fits(a))[0];
  }

  /** Beaucoup de classes : chaque module se dessine seul, et les relations entre modules vont tout droit. */
  private spread(list: UmlCard[], rels: Relation[]): Drawing {
    const far: Relation[] = [];

    const subs = Object.entries(
      Object.groupBy(list, (c) => c.classNode.project) as Record<string, UmlCard[]>,
    ).map(([module, cs]) => {
      const inner = rels.filter(
        (r) =>
          this.byCard.get(r.from)!.classNode.project === module &&
          this.byCard.get(r.to)!.classNode.project === module,
      );

      const p = this.best(cs, inner);

      if (!p) far.push(...inner);

      return Object.assign(p ?? this.draw(cs, 'TB', []), { module });
    });

    const home = (id: string) => this.byCard.get(id)!.classNode.project;

    far.push(...rels.filter((r) => home(r.from) !== home(r.to)));

    arrange(
      subs,
      this.aspect,
      MODULES_GAP,
      far.map((r) => [home(r.from), home(r.to)]),
      (b) => b.module,
    );

    const place = new Map<string, Point>();
    const boxes: UmlBox[] = [];
    const links: UmlLink[] = [];

    shifted(subs, place, boxes, links);

    this.straightLinks(place, far, links);

    const [x0, y0] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y))];

    return {
      boxes,
      links,
      place,
      originX: x0,
      originY: y0,
      width: Math.max(...boxes.map((b) => b.x + b.width)) - x0,
      height: Math.max(...boxes.map((b) => b.y + b.height)) - y0,
    } as Drawing;
  }

  private straightLinks(place: Map<string, Point>, far: Relation[], links: UmlLink[]): void {
    const rim = (c: UmlCard, to: Point): Point => {
      const [x, y] = place.get(c.id)!;
      const [mx, my] = [x + c.width / 2, y + c.height / 2];
      const [ux, uy] = [to[0] - mx, to[1] - my];

      const f = Math.min(
        ux ? c.width / 2 / Math.abs(ux) : Infinity,
        uy ? c.height / 2 / Math.abs(uy) : Infinity,
        1,
      );

      return [mx + ux * f, my + uy * f];
    };

    const heart = (c: UmlCard): Point => {
      const [x, y] = place.get(c.id)!;

      return [x + c.width / 2, y + c.height / 2];
    };

    for (const r of far) {
      const [a, b] = [this.byCard.get(r.from)!, this.byCard.get(r.to)!];
      const [p, q] = [rim(a, heart(b)), rim(b, heart(a))];

      links.push({
        link: r,
        points: [p, q],
        at: r.status ? [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] : undefined,
        far: far.length > CROWD,
      } as UmlLink);
    }
  }
}

function landLinks(p: Drawing, dx: number, dy: number, links: UmlLink[]): void {
  for (const q of p.links) {
    q.points = q.points.map(([x, y]): Point => [x + dx, y + dy]);
    if (q.at) q.at = [q.at[0] + dx, q.at[1] + dy];
    const len = q.points.slice(1).map((b, i) => Math.hypot(b[0] - q.points[i][0], b[1] - q.points[i][1]));
    const sum = len.reduce((a, b) => a + b, 0);

    q.on = (t: number) => {
      let d = t * sum;
      let i = 0;

      while (i < len.length - 1 && d > len[i]) d -= len[i++];
      const [a, b] = [q.points[i], q.points[i + 1]];
      const f = len[i] ? Math.min(1, d / len[i]) : 0;

      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    };

    links.push(q);
  }
}

function shifted(
  subs: (Drawing & { module: string })[],
  place: Map<string, Point>,
  boxes: UmlBox[],
  links: UmlLink[],
): void {
  for (const s of subs) {
    const [dx, dy] = [s.x - s.originX, s.y - s.originY];

    for (const [id, [x, y]] of s.place) place.set(id, [x + dx, y + dy]);
    for (const b of s.boxes) boxes.push(Object.assign(b, { x: b.x + dx, y: b.y + dy }));
    for (const q of s.links)
      links.push({
        ...q,
        points: q.points.map(([x, y]): Point => [x + dx, y + dy]),
        at: q.at && [q.at[0] + dx, q.at[1] + dy],
      });
  }
}

function bounded(boxes: UmlBox[], links: UmlLink[], place: Map<string, Point>): Drawing {
  const all = [
    ...boxes.flatMap((b) => [
      [b.x, b.y],
      [b.x + b.width, b.y + b.height],
    ]),
    ...links.flatMap((q) => q.points),
  ];

  const [x, y] = [0, 1].map((i) => Math.min(...all.map((p) => p[i])));

  return {
    boxes,
    links,
    place,
    originX: x,
    originY: y,
    width: Math.max(...all.map((p) => p[0])) - x,
    height: Math.max(...all.map((p) => p[1])) - y,
  } as Drawing;
}

function positions(
  list: UmlCard[],
  tied: Set<string>,
  g: DGraph,
  grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[],
): Map<string, Point> {
  const place = new Map<string, Point>();

  for (const c of list)
    if (tied.has(c.id)) {
      const q = g.node(c.id);

      place.set(c.id, [q.x - c.width / 2, q.y - c.height / 2]);
    }

  for (const b of grids) {
    const q = g.node(b.id);

    for (const [c, x, y] of b.at) place.set(c.id, [q.x - b.width / 2 + x, q.y - b.height / 2 + y]);
  }

  return place;
}

function landBoxes(p: Drawing, dx: number, dy: number, boxes: UmlBox[]): void {
  for (const b of p.boxes) {
    b.x += dx;
    b.y += dy;

    for (const c of b.cards) {
      const [x, y] = p.place.get(c.id)!;

      c.x = x + dx;
      c.y = y + dy;
      c.picked = touches.get(c.id) ?? types.get(c.id) ?? c.classNode;
    }

    boxes.push(b);
  }
}

/** La surface, ses outils et son état du moment (voir deltaMap). */
export interface UmlScene {
  pen: CanvasRenderingContext2D;
  toScreen: (x: number, y: number) => Point;
  scale: number;
  colors: Record<string, string>;
  tone: (s?: string) => string;
  off: (x: number, y: number, w: number, h: number) => boolean;
  text: Write;
  wide: Wide;
  rect: (x: number, y: number, w: number, h: number, r: number) => void;
  pill: Pill;
  plan: UmlPlan;
  shown: Set<string>;
  chosen: Chosen;
  hits: Hit[];
  focus?: Focus;
}

/** Dessin d'une image. */
export function umlPaint(o: UmlScene): void {
  return new UmlPainter(o).run();
}

interface BoxTitleInput {
  status: Status | undefined;
  boxX: number;
  boxY: number;
  box: UmlBox;
  boxWidth: number;
}

interface CardBodyInput {
  status: Status | undefined;
  alpha: number;
  color: string;
  cardX: number;
  cardY: number;
  cardWidth: number;
  card: UmlCard;
  cardHeight: number;
  radius: number;
}

interface SectionsInput {
  cardY: number;
  card: UmlCard;
  cardX: number;
  cardWidth: number;
  alpha: number;
}

interface MemberRowInput {
  y: number;
  index: number;
  row: Line;
  alpha: number;
  cardX: number;
  cardWidth: number;
}

interface HeadbandInput {
  alpha: number;
  color: string;
  cardX: number;
  cardY: number;
  cardWidth: number;
  card: UmlCard;
}

interface RingInput {
  cardX: number;
  cardY: number;
  cardWidth: number;
  cardHeight: number;
  radius: number;
}

class UmlPainter {
  private readonly pen: CanvasRenderingContext2D;
  private readonly toScreen: (x: number, y: number) => Point;
  private readonly scale: number;
  private readonly colors: Record<string, string>;
  private readonly tone: (s?: string) => string;
  private readonly off: (x: number, y: number, w: number, h: number) => boolean;
  private readonly text: Write;
  private readonly wide: Wide;
  private readonly rect: (x: number, y: number, w: number, h: number, r: number) => void;
  private readonly pill: Pill;
  private readonly plan: UmlPlan;
  private readonly shown: Set<string>;
  private readonly chosen: Chosen;
  private readonly hits: Hit[];
  private readonly focus: Focus | undefined;
  private readonly tiny: boolean;

  constructor(o: UmlScene) {
    this.pen = o.pen;
    this.toScreen = o.toScreen;
    this.scale = o.scale;
    this.colors = o.colors;
    this.tone = o.tone;
    this.off = o.off;
    this.text = o.text;
    this.wide = o.wide;
    this.rect = o.rect;
    this.pill = o.pill;
    this.plan = o.plan;
    this.shown = o.shown;
    this.chosen = o.chosen;
    this.hits = o.hits;
    this.focus = o.focus;
    this.tiny = this.scale < ZOOM.tiny;
  }

  run(): void {
    this.drawBoxes();
    this.drawLinks();
    this.drawCards();
    this.drawLabels();
    this.pen.globalAlpha = 1;
  }

  private drawBoxes(): void {
    for (const b of this.plan.boxes) {
      const [sx, sy] = this.toScreen(b.x, b.y);
      const [sw, sh] = [b.width * this.scale, b.height * this.scale];

      b.screenBox = [sx, sy, sw, sh];

      b.on =
        (!this.focus || this.focus.modules.has(b.module.id)) &&
        b.cards.some((c) => this.seen(c.classNode.status));

      if (this.off(sx, sy, sw, sh)) continue;
      const st = b.module.status;

      this.pen.globalAlpha = b.on ? 1 : ALPHA.unlitBox;
      this.rect(sx, sy, sw, sh, Math.min(BOX.radius, BOX.radius * this.scale + BOX.leastRadius));
      this.pen.fillStyle = this.colors.bg;
      this.pen.fill();
      this.pen.globalAlpha *= ALPHA.boxTint;
      this.pen.fillStyle = this.colors.panel;
      this.pen.fill();
      this.pen.globalAlpha = b.on ? 1 : ALPHA.unlitBox;
      this.pen.strokeStyle = b.module.id === this.chosen ? this.colors.ink : this.colors.road;
      this.pen.lineWidth = b.module.id === this.chosen ? BOX.chosen : BOX.border;
      this.pen.stroke();

      if (!this.tiny) {
        this.boxTitle({ status: st, boxX: sx, boxY: sy, box: b, boxWidth: sw });
      }
    }
  }

  private boxTitle({ status: st, boxX: sx, boxY: sy, box: b, boxWidth: sw }: BoxTitleInput): void {
    const size = Math.max(TITLE.size * this.scale, TITLE.least);
    const pre = st && st !== 'modifié' ? `${SIGN[st]} ` : '';
    const pw = this.wide(pre, WEIGHT.heavy) * size;

    this.text(
      pre,
      sx + TITLE.left * this.scale,
      sy + TITLE.y * this.scale + size * BASELINE,
      size,
      WEIGHT.heavy,
      this.tone(st),
    );

    this.text(
      b.module.name,
      sx + TITLE.left * this.scale + pw,
      sy + TITLE.y * this.scale + size * BASELINE,
      size,
      WEIGHT.bold,
      this.colors.soft,
      sw - TITLE.margins * this.scale - pw,
    );
  }

  private drawLinks(): void {
    // Traits : les relations de la classe choisie ressortent, les autres s'estompent.
    const one = typeof this.chosen === 'string' && this.plan.cards.has(this.chosen) ? this.chosen : undefined;

    for (const q of this.plan.links) {
      const r = q.link;
      const mine = !one || r.from === one || r.to === one;

      const lit =
        !this.focus || !this.focus.ids.size || (this.focus.ids.has(r.from) && this.focus.ids.has(r.to));

      q.alpha = !this.seen(r.status)
        ? ALPHA.filtered
        : mine && lit
          ? q.far && !one && !this.focus
            ? ALPHA.farLink
            : r.status
              ? 1
              : ALPHA.plainLink
          : ALPHA.unlitLink;

      this.pen.globalAlpha = q.alpha;
      const p = q.points.map((v) => this.toScreen(...v));

      if (
        this.off(
          Math.min(...p.map((v) => v[0])),
          Math.min(...p.map((v) => v[1])),
          Math.max(...p.map((v) => v[0])) - Math.min(...p.map((v) => v[0])) + 1,
          Math.max(...p.map((v) => v[1])) - Math.min(...p.map((v) => v[1])) + 1,
        )
      )
        continue;
      const [z, y] = [p.at(-1)!, p.at(-2)!];
      const an = Math.atan2(z[1] - y[1], z[0] - y[0]);
      const tip = Math.max(ARROW.least, ARROW.size * Math.min(1, this.scale));
      const up = r.kind === 'extends' || r.kind === 'implements';
      const back: Point = up ? [z[0] - Math.cos(an) * tip, z[1] - Math.sin(an) * tip] : z;

      this.pen.strokeStyle = r.status ? this.tone(r.status) : this.colors.soft;
      this.pen.lineWidth = (r.status ? LINK.changed : LINK.plain) + (r === this.chosen ? 2 : 0);
      this.pen.setLineDash(r.kind === 'extends' || r.kind === 'holds' ? [] : DASHES);
      this.trace(p, back);
      this.pen.setLineDash([]);

      this.arrowHead(z, an, tip, up);
    }
  }

  private arrowHead(z: Point, an: number, tip: number, up: boolean): void {
    const wing = (s: number): Point => [
      z[0] - Math.cos(an + s * ARROW.angle) * tip * ARROW.wing,
      z[1] - Math.sin(an + s * ARROW.angle) * tip * ARROW.wing,
    ];

    this.pen.beginPath();
    this.pen.moveTo(...wing(-1));
    this.pen.lineTo(...z);
    this.pen.lineTo(...wing(1));

    if (up) {
      this.pen.closePath();
      this.pen.fillStyle = this.colors.bg;
      this.pen.fill();
    }

    this.pen.stroke();
  }

  private trace(p: Point[], back: Point): void {
    this.pen.beginPath();
    this.pen.moveTo(...p[0]);

    for (let i = 1; i < p.length - 1; i++) {
      const m: Point = i === p.length - 2 ? back : [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2];

      this.pen.quadraticCurveTo(...p[i], ...m);
    }

    if (p.length === 2) this.pen.lineTo(...back);
    this.pen.stroke();
  }

  private drawCards(): void {
    for (const b of this.plan.boxes)
      for (const c of b.cards) {
        const [cx, cy] = this.toScreen(c.x, c.y);
        const [cw, ch] = [c.width * this.scale, c.height * this.scale];

        if (this.off(cx, cy, cw, ch)) continue;
        const st = c.classNode.status;
        const color = st ? this.tone(st) : this.colors.soft;

        this.pen.globalAlpha = !this.seen(st)
          ? ALPHA.filtered
          : !this.focus || this.focus.ids.has(c.id) || (this.focus.all && b.on)
            ? 1
            : ALPHA.unlitCard;

        const alpha = this.pen.globalAlpha;
        const r = Math.min(CARD.radius, CARD.radius * this.scale + 1);

        this.rect(cx, cy, cw, ch, r);
        this.pen.fillStyle = this.tiny && st ? color : this.colors.panel;
        this.pen.fill();

        if (!this.tiny) {
          this.cardBody({
            status: st,
            alpha,
            color,
            cardX: cx,
            cardY: cy,
            cardWidth: cw,
            card: c,
            cardHeight: ch,
            radius: r,
          });
        }

        if (c.id === this.chosen) {
          this.ring({ cardX: cx, cardY: cy, cardWidth: cw, cardHeight: ch, radius: r });
        }

        if (alarmed.has(c.id) && this.scale > ZOOM.alarm) {
          this.alarm(cx, cw, cy);
        }

        if (alpha > ALPHA.clickable)
          this.hits.push({
            box: [cx, cy, cw, ch],
            picked: c.picked,
            small: cw < LEAST_TARGET.width || ch < LEAST_TARGET.height,
          });
      }
  }

  private cardBody({
    status: st,
    alpha,
    color,
    cardX: cx,
    cardY: cy,
    cardWidth: cw,
    card: c,
    cardHeight: ch,
    radius: r,
  }: CardBodyInput): void {
    if (st) {
      this.headband({ alpha, color, cardX: cx, cardY: cy, cardWidth: cw, card: c });
    }

    this.rect(cx, cy, cw, ch, r);
    this.pen.strokeStyle = color;
    this.pen.lineWidth = st ? CARD.border : CARD.plainBorder;
    if (!st) this.pen.setLineDash(PLAIN_DASHES);
    this.pen.stroke();
    this.pen.setLineDash([]);
    const fine = MEMBER.text * this.scale >= LEAST_READABLE;
    const size = Math.max(CARD.name * this.scale, CARD.leastName);
    const st2 = STEREO(c.classNode);
    const s = st ? `${SIGN[st]} ` : '';
    const pw = this.wide(s, WEIGHT.heavy) * size;

    const room =
      cw - NAME_ROW.margins * this.scale - (alarmed.has(c.id) && fine ? NAME_ROW.alarm * this.scale : 0);

    const nw = Math.min(room, pw + this.wide(c.classNode.name, WEIGHT.bold) * size);
    const x = cx + (cw - nw) / 2;

    const base = fine
      ? cy + (st2 ? NAME_ROW.belowStereotypeY : NAME_ROW.y) * this.scale
      : cy + Math.min(ch / 2, NAME_ROW.alone * this.scale) + size * BASELINE;

    if (fine && st2)
      this.text(
        st2,
        cx + (cw - this.wide(st2, WEIGHT.regular) * STEREOTYPE.size * this.scale) / 2,
        cy + STEREOTYPE.y * this.scale,
        STEREOTYPE.size * this.scale,
        WEIGHT.regular,
        this.colors.soft,
      );
    this.text(s, x, base, size, WEIGHT.heavy, color);

    this.text(
      c.classNode.name,
      x + pw,
      base,
      size,
      WEIGHT.bold,
      st ? this.colors.ink : this.colors.soft,
      nw - pw + 1,
    );

    if (fine) {
      this.sections({ cardY: cy, card: c, cardX: cx, cardWidth: cw, alpha });
    }
  }

  private sections({ cardY: cy, card: c, cardX: cx, cardWidth: cw, alpha }: SectionsInput): void {
    let y = cy + c.head * this.scale;

    for (const rows of c.sections) {
      this.pen.beginPath();
      this.pen.moveTo(cx, y);
      this.pen.lineTo(cx + cw, y);
      this.pen.strokeStyle = this.colors.line;
      this.pen.lineWidth = 1;
      this.pen.stroke();

      rows.forEach((row, i) => {
        this.memberRow({ y, index: i, row, alpha, cardX: cx, cardWidth: cw });
      });

      y += (rows.length * ROW.height + ROW.sectionPad) * this.scale;
    }
  }

  private memberRow({ y, index: i, row, alpha, cardX: cx, cardWidth: cw }: MemberRowInput): void {
    const by = y + (ROW.top + i * ROW.height) * this.scale;

    if (row.status) {
      this.pen.globalAlpha = alpha * MEMBER.tint;
      this.pen.fillStyle = this.tone(row.status);
      this.pen.fillRect(cx + ROW.inset, by, cw - 2 * ROW.inset, ROW.height * this.scale);
      this.pen.globalAlpha = alpha;

      this.text(
        SIGN[row.status],
        cx + MEMBER.signLeft * this.scale,
        by + MEMBER.baseline * this.scale,
        MEMBER.baseline * this.scale,
        WEIGHT.heavy,
        this.tone(row.status),
      );
    }

    this.text(
      row.text,
      cx + (row.soft ? MEMBER.softLeft : MEMBER.left) * this.scale,
      by + MEMBER.baseline * this.scale,
      (row.soft ? MEMBER.softText : MEMBER.text) * this.scale,
      WEIGHT.regular,
      row.soft ? this.colors.soft : this.colors.ink,
      cw - (row.soft ? MEMBER.softMargins : MEMBER.margins) * this.scale,
    );

    if (row.status === 'retiré') {
      this.pen.fillStyle = this.tone('retiré');

      this.pen.fillRect(
        cx + MEMBER.left * this.scale,
        by + MEMBER.strikeY * this.scale,
        Math.min(
          cw - MEMBER.margins * this.scale,
          this.wide(row.text, WEIGHT.regular) * MEMBER.text * this.scale,
        ),
        Math.max(1, MEMBER.strike * this.scale),
      );
    }
  }

  private alarm(cx: number, cw: number, cy: number): void {
    const q = Math.max(ALARM.leastRadius, ALARM.radius * this.scale);
    const [ox, oy] = [cx + cw - q - ALARM.gap * this.scale, cy + q + ALARM.gap * this.scale];

    this.pen.beginPath();
    this.pen.arc(ox, oy, q, 0, FULL_CIRCLE);
    this.pen.fillStyle = this.colors.ink;
    this.pen.fill();
    this.pen.textAlign = 'center';
    this.text('!', ox, oy + q * ALARM.markY, q * ALARM.markSize, WEIGHT.heavy, this.colors.bg);
    this.pen.textAlign = 'left';
  }

  private headband({ alpha, color, cardX: cx, cardY: cy, cardWidth: cw, card: c }: HeadbandInput): void {
    this.pen.save();
    this.pen.clip();
    this.pen.globalAlpha = alpha * CARD.tint;
    this.pen.fillStyle = color;
    this.pen.fillRect(cx, cy, cw, c.head * this.scale);
    this.pen.restore();
    this.pen.globalAlpha = alpha;
  }

  private ring({ cardX: cx, cardY: cy, cardWidth: cw, cardHeight: ch, radius: r }: RingInput): void {
    this.rect(cx - RING.gap, cy - RING.gap, cw + 2 * RING.gap, ch + 2 * RING.gap, r + RING.radius);
    this.pen.strokeStyle = this.colors.ink;
    this.pen.lineWidth = 3;
    this.pen.stroke();
  }

  private drawLabels(): void {
    if (this.tiny)
      for (const b of this.plan.boxes.length < 2
        ? []
        : [...this.plan.boxes].sort(
            (a, c) => Number(c.on) - Number(a.on) || c.cards.length - a.cards.length,
          )) {
        const [sx, sy, sw, sh] = b.screenBox!;

        this.pen.globalAlpha = b.on ? 1 : ALPHA.unlitName;
        const cx = sx + sw / 2;

        this.pill(
          b.module.name.length > MOST_NAME ? `${b.module.name.slice(0, MOST_NAME - 1)}…` : b.module.name,
          [
            [cx, sy + sh / 2],
            [cx, sy],
            [cx, sy + sh],
          ],
          this.colors.panel,
          this.colors.ink,
          b.module.status ? this.tone(b.module.status) : this.colors.road,
        );
      }
    else
      for (const q of this.plan.links) {
        if (!q.at || q.alpha < 0.5) continue;
        const p = this.toScreen(...q.at);

        this.pen.globalAlpha = 1;

        const box = this.pill(
          this.scale > 0.5 ? relationText(q.link) : SIGN[q.link.status!],
          this.scale < ZOOM.labelSpots ? [] : [p, ...LABEL_SPOTS.map((t) => this.toScreen(...q.on(t)))],
          this.tone(q.link.status),
          this.colors.bg,
        );

        if (box) this.hits.push({ box, link: q.link });
      }
  }

  private seen(s?: string): boolean {
    return !s || this.shown.has(s);
  }
}
