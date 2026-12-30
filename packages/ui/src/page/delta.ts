// Carte des changements : seuls les éléments touchés, en vert, rouge ou bleu. Plus on s'approche, plus elle détaille.
import type { TouchedModule, TouchedLink } from '@archlens/core/review/delta.ts';
import { memberKey } from './remarks.tsx';
import { h } from '../lib/dom.ts';
import { type Camera, camera, PHONE, type Box, type Eye, type Pad, type Point } from '../lib/nav.ts';
import { n } from '../lib/text.ts';
import { KIND } from './classes.ts';
import { deltaPaint } from './delta-paint.ts';
import {
  byId,
  D,
  points,
  types,
  type ClassNode,
  type DeltaLink,
  type FindingRow,
  type Relation,
  type Touch,
  type TypeRow,
} from './data.ts';
import { css } from './diagram.ts';
import { pname, type Rect } from './map.ts';
import {
  relationText,
  umlClasses,
  umlPaint,
  umlPlan,
  type UmlBox,
  type UmlCard,
  type UmlPlan,
} from './uml.ts';

import { ALARM, MODULE_NAME, ROW, WEIGHT } from './ink.ts';

/** Ce que coûte une place : un dessin étalé dans un sens, son étendue, l'éloignement de ses voisins. */
const PRICE = { spread: 0.3, distance: 0.35 };
const WORLD_MARGIN = 30;

const CARD = {
  most: 440,
  name: 17,
  margins: 56,
  alarmMargins: 78,
  head: 58,
  linesPad: 8,
  mostLines: 6,
};

/** Un module sans élément : son cadre ne porte que son nom. */
const EMPTY_BOX = { most: 460, height: 74 };
const MOST_COLUMNS = 14;
/** Forme visée pour un module, largeur sur hauteur. */
const COLUMN_ASPECT = { least: 0.6, most: 1.4 };
const NAMED_BOX = { most: 620, margins: 34 };
/** Écart entre deux liens d'un même couple. */
const LINK_SPREAD = 60;
const MOST_LINK_TEXT = 34;
const PILL = { size: 13, height: 25, margins: 16, left: 8, textY: 17, radius: 7, edge: 6 };
const DRAW_ZOOM = { least: 0.05, outside: 0.6 };
/** Le temps que la fiche s'ouvre, avant de cadrer à côté d'elle. */
const SHEET_DELAY = 60;
/** Taille à l'écran à partir de laquelle un membre se lit. */
const MEMBER_TEXT = 14;
const LEAST_READABLE = 7.5;
const MOST_PIXEL_RATIO = 3;
const SHAPE = { least: 0.4, most: 2.6, leastHeight: 120 };
/** Marge de clic autour d'une étiquette, d'un module, d'un lien. */
const REACH = { label: 8, box: 6, link: 16 };
const LINK_STEP = 0.04;
const FRAME_MARGIN = 24;
/** Zoom auquel un élément se lit, celui où l'on s'en approche, et le plus fort que l'on garde. */
const ZOOM = { read: 0.6, near: 0.9, most: 1.4, wholeDiagram: 0.4 };

type Part = Touch['parts'][number];
type Module = NonNullable<typeof D>['modules'][number];

export const TONE: Record<string, string> = { ajouté: 'add', retiré: 'del', modifié: 'chg' };
export const SIGN: Record<string, string> = { ajouté: '+', retiré: '−', modifié: '~' };
export const SEEN: Record<string, [string, string]> = {
  ajouté: ['ajouté', 'ajoutés'],
  retiré: ['retiré', 'retirés'],
  modifié: ['modifié', 'modifiés'],
};
export const touches = byId(D?.touches ?? []);
export const touchedMods = byId(D?.modules ?? []);
export const touchesOf = (() => {
  const m = Object.groupBy(D?.touches ?? [], (t) => t.project);

  return (id: string): Touch[] => m[id] ?? [];
})();

// Une classe dont seul le fonctionnement change est modifiée elle aussi, partout dans la page.
for (const t of D?.touches ?? []) {
  const x = t.hasType && types.get(t.id);

  if (x && !x.status) {
    x.status = 'modifié';
    x.changes = t.parts.map((p) => [p.text, ...(p.notes ?? [])].join(' : '));
  }
}

export const kindLabel = (t: { role?: string; kind: string }): string => t.role ?? KIND[t.kind] ?? t.kind;
export const mname = (id: string): string => touchedMods.get(id)?.name ?? pname(id);

/** Ce qu'une carte dit d'un élément : ses changements, sinon ce qu'il contient. */
export const linesOf = (t: Touch): Part[] => {
  if (t.parts.length) return t.parts;
  const x = types.get(t.id);

  if (!x || t.status !== 'ajouté') return t.from ? [{ text: 'déplacé tel quel' }] : [];

  const c = [
    x.methods.length && n(x.methods.length, 'méthode'),
    x.fields.length && n(x.fields.length, 'champ'),
    x.variants.length && n(x.variants.length, 'valeur'),
  ].filter(Boolean);

  return c.length ? [{ text: c.join(', ') }] : [];
};

/** Éléments dont parle un constat : ceux qu'il montre du doigt, sinon tous ceux de ses fichiers (`strict` : seulement s'il n'y en a qu'un). */
export const touchesFor = (f: FindingRow, strict?: boolean): Touch[] => {
  const fs = new Set(f.locs.map((l) => l.file));
  const xs = (D?.touches ?? []).filter((t) => fs.has(t.file));

  const near = xs.filter((t) =>
    f.locs.some((l) => l.file === t.file && l.line >= t.line && l.line <= t.endLine),
  );

  return near.length ? near : strict && xs.length > 1 ? [] : xs;
};

export const alarmed = new Set((D ? points : []).flatMap(({ f }) => touchesFor(f, true).map((t) => t.id)));

export const mid = (b: { width: number; height: number }, x: number, y: number): Point => [
  x + b.width / 2,
  y + b.height / 2,
];

/** Les places à essayer pour `b` : contre chaque rectangle déjà posé. */
const spotsAround = (b: Rect, done: Rect[], far: number): Point[] =>
  done.length
    ? done.flatMap((d): Point[] => [
        [d.x + d.width + far, d.y],
        [d.x, d.y + d.height + far],
        [d.x - b.width - far, d.y],
        [d.x, d.y - b.height - far],
        [d.x + d.width + far, d.y + d.height - b.height],
        [d.x + d.width - b.width, d.y + d.height + far],
      ])
    : [[0, 0]];

/** À moins de `far` l'un de l'autre, à un pixel près. */
const touching = (a: Rect, d: Rect, far: number): boolean =>
  a.x < d.x + d.width + far - 1 &&
  d.x < a.x + a.width + far - 1 &&
  a.y < d.y + d.height + far - 1 &&
  d.y < a.y + a.height + far - 1;

/** Ce que coûte cette place : un dessin étalé, et l'éloignement de ce à quoi le rectangle tient. */
function costOf(spot: Rect, done: Rect[], tied: Rect[], aspect: number): number {
  const all = [...done, spot];
  const W = Math.max(...all.map((d) => d.x + d.width)) - Math.min(...all.map((d) => d.x));
  const H = Math.max(...all.map((d) => d.y + d.height)) - Math.min(...all.map((d) => d.y));
  const c = mid(spot, spot.x, spot.y);

  const pulled = tied.reduce((s, o) => {
    const q = mid(o, o.x, o.y);

    return s + Math.hypot(c[0] - q[0], c[1] - q[1]);
  }, 0);

  return Math.max(W / aspect, H) * 2 + (W / aspect + H) * PRICE.spread + pulled * PRICE.distance;
}

/** Pose des rectangles sans qu'ils se touchent, en épousant la forme de l'écran ; `pull` : couples à rapprocher. */
export function arrange<T extends Rect>(
  boxes: T[],
  aspect: number,
  far: number,
  pull: [string, string][] = [],
  key: (b: T) => string = (b) => b as never,
): Map<string, T> {
  const at = new Map<string, T>();
  const done: T[] = [];
  const order = [...boxes].sort((a, b) => b.width * b.height - a.width * a.height);
  // Les modules reliés se posent à la suite, près de ce à quoi ils tiennent.
  const queue: T[] = [];

  while (order.length) {
    const i = Math.max(
      0,
      order.findIndex((b) =>
        queue.some((q) =>
          pull.some(([f, t]) => (f === key(b) && t === key(q)) || (t === key(b) && f === key(q))),
        ),
      ),
    );

    queue.push(...order.splice(i, 1));
  }

  for (const b of queue) {
    const tied = pull
      .filter(([f, t]) => f === key(b) || t === key(b))
      .map(([f, t]) => at.get(f === key(b) ? t : f))
      .filter(Boolean) as T[];

    let best: { x: number; y: number; cost: number } | undefined;

    for (const [x, y] of spotsAround(b, done, far)) {
      const spot = { x, y, width: b.width, height: b.height };

      if (done.some((d) => touching(spot, d, far))) continue;
      const cost = costOf(spot, done, tied, aspect);

      if (!best || cost < best.cost) best = { x, y, cost };
    }

    Object.assign(b, { x: best!.x, y: best!.y });
    at.set(key(b), b);
    done.push(b);
  }

  return at;
}

/** Une carte : un élément touché, les lignes qu'elle montre, et combien elle en cache. */
export interface DeltaCard extends Rect {
  id: string;
  touch: Touch;
  lines: Part[];
  more: number;
  box: DeltaBox;
  sections?: undefined;
}
/** Le cadre d'un module. `s` et `on` : où il est à l'écran, et s'il est allumé, au dernier dessin. */
export interface DeltaBox extends Rect {
  module: Module;
  cards: DeltaCard[];
  on: boolean;
  screenBox?: Box;
}
export interface DeltaPlan {
  boxes: DeltaBox[];
  links: { link: DeltaLink; begin: Point; control: Point; finish: Point; on: (t: number) => Point }[];
  at: Map<string, DeltaBox>;
  world: Box;
  cards: Map<string, DeltaCard>;
}
/** Largeur d'un texte écrit en corps 1, à cette graisse. */
export type Wide = (t: string, bold: number) => number;

/** Largeur minimale d'une carte, écart entre elles, marge du cadre, place de son nom, écart entre deux modules. */
const LEAST = 250;
const GAP = 12;
const PAD = 18;
const HEAD = 58;
const FAR = 130;

/** Range les modules touchés, chacun avec ses éléments en colonnes. `aspect` : largeur sur hauteur de l'écran. */
export function deltaPlan(aspect: number, wide: Wide): DeltaPlan {
  return new DeltaPlanner().run(aspect, wide);
}

class DeltaPlanner {
  run(aspect: number, wide: Wide): DeltaPlan {
    const boxes = D!.modules.map((m) => {
      return moduleBox({ module: m, wide, aspect });
    });

    const at = arrange(
      boxes,
      aspect,
      FAR,
      D!.links.map((l) => [l.from, l.to]),
      (b) => b.module.id,
    );

    for (const b of boxes)
      for (const c of b.cards) {
        c.x += b.x;
        c.y += b.y;
        c.box = b;
      }

    // Un lien part du bord d'une boîte et arrive au bord de l'autre. Plusieurs liens d'un même couple s'écartent.
    const count = new Map<string, number>();

    const links = D!.links.map((l) => {
      return linkOf(at, l, count);
    });

    const xs = boxes.flatMap((b) => [b.x, b.x + b.width]);

    const ys = boxes.flatMap((b) => [b.y, b.y + b.height]);

    const [x0, y0] = [Math.min(...xs) - WORLD_MARGIN, Math.min(...ys) - WORLD_MARGIN];

    return {
      boxes,
      links,
      at,
      world: [x0, y0, Math.max(...xs) + WORLD_MARGIN - x0, Math.max(...ys) + WORLD_MARGIN - y0],
      cards: byId(boxes.flatMap((b) => b.cards.map((c) => Object.assign(c, { id: c.touch.id })))),
    };
  }
}

interface ModuleBoxInput {
  module: TouchedModule;
  wide: Wide;
  aspect: number;
}

/** Largeur commune des cartes d'un module : celle du plus long nom. */
function cardWidth(all: ReturnType<typeof touchesOf>, wide: Wide): number {
  const names = all.map(
    (t) => wide(t.name, WEIGHT.bold) * CARD.name + (alarmed.has(t.id) ? CARD.alarmMargins : CARD.margins),
  );

  return Math.round(Math.min(CARD.most, Math.max(LEAST, ...names)));
}

function moduleBox({ module: m, wide, aspect }: ModuleBoxInput): DeltaBox {
  const all = touchesOf(m.id);

  let CW = cardWidth(all, wide);
  const cards = all.map((t) => cardOf(t, CW));
  const title = wide(m.name, WEIGHT.heavy) * MODULE_NAME.size;

  if (!cards.length)
    return {
      module: m,
      cards,
      width: Math.max(LEAST, Math.min(EMPTY_BOX.most, title + MODULE_NAME.margins)),
      height: EMPTY_BOX.height,
    } as DeltaBox;
  const tall = cards.reduce((s, c) => s + c.height + GAP, 0);

  const shape = Math.min(COLUMN_ASPECT.most, Math.max(COLUMN_ASPECT.least, aspect));
  const cols = Math.max(1, Math.min(MOST_COLUMNS, cards.length, Math.round(Math.sqrt((tall * shape) / CW))));

  // Le nom du module tient en entier, quitte à élargir ses cartes.
  const named = Math.min(NAMED_BOX.most, title + NAMED_BOX.margins);

  CW = Math.max(CW, Math.ceil((named + GAP) / cols) - GAP);

  for (const c of cards) c.width = CW;
  const ys: number[] = Array(cols).fill(0);

  fillColumns({ cards, heights: ys, cardWidth: CW });

  return {
    module: m,
    cards,
    width: 2 * PAD + cols * (CW + GAP) - GAP,
    height: HEAD + Math.max(...ys) - GAP + PAD,
  } as DeltaBox;
}

function linkOf(
  at: Map<string, DeltaBox>,
  l: TouchedLink,
  count: Map<string, number>,
): { link: TouchedLink; begin: Point; control: Point; finish: Point; on: (t: number) => Point } {
  const [a, b] = [at.get(l.from)!, at.get(l.to)!];
  const pair = [l.from, l.to].sort().join('\n');
  const nth = count.get(pair) ?? 0;

  count.set(pair, nth + 1);
  const [p, q] = [mid(a, a.x, a.y), mid(b, b.x, b.y)];
  const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
  const len = Math.hypot(dx, dy) || 1;
  // Le même côté pour tout le couple, quel que soit le sens du lien.
  const s = (l.from < l.to ? 1 : -1) * (nth % 2 ? -1 : 1) * Math.ceil((nth + 1) / 2) * LINK_SPREAD;
  const c: Point = [(p[0] + q[0]) / 2 - (dy / len) * s, (p[1] + q[1]) / 2 + (dx / len) * s];

  const edge = (o: Rect, m: Point, to: Point): Point => {
    const [ux, uy] = [to[0] - m[0], to[1] - m[1]];

    const f = Math.min(
      ux ? o.width / 2 / Math.abs(ux) : Infinity,
      uy ? o.height / 2 / Math.abs(uy) : Infinity,
      1,
    );

    return [m[0] + ux * f, m[1] + uy * f];
  };

  const [e, g2] = [edge(a, p, c), edge(b, q, c)];

  const on = (t: number): Point => [
    (1 - t) ** 2 * e[0] + 2 * t * (1 - t) * c[0] + t * t * g2[0],
    (1 - t) ** 2 * e[1] + 2 * t * (1 - t) * c[1] + t * t * g2[1],
  ];

  return { link: l, begin: e, control: c, finish: g2, on };
}

function cardOf(t: Touch, CW: number): DeltaCard {
  const ls = linesOf(t);
  const shown = ls.slice(0, ls.length > CARD.mostLines ? CARD.mostLines - 1 : CARD.mostLines);

  return {
    touch: t,
    lines: shown,
    more: ls.length - shown.length,
    width: CW,
    height: CARD.head + (ls.length ? CARD.linesPad + Math.min(CARD.mostLines, ls.length) * ROW.height : 0),
  } as DeltaCard;
}

interface FillColumnsInput {
  cards: DeltaCard[];
  heights: number[];
  cardWidth: number;
}

function fillColumns({ cards, heights: ys, cardWidth: CW }: FillColumnsInput): void {
  for (const c of cards) {
    const i = ys.indexOf(Math.min(...ys));

    c.x = PAD + i * (CW + GAP);
    c.y = HEAD + ys[i];
    ys[i] += c.height + GAP;
  }
}

export const linkText = (l: DeltaLink): string => {
  const [a] = l.labels;

  return `${l.broken ? 'Rupture : ' : ''}${a.length > MOST_LINK_TEXT ? `${a.slice(0, MOST_LINK_TEXT - 1)}…` : a}${l.labels.length > 1 ? ` +${l.labels.length - 1}` : ''}`;
};

/** Ce qu'on peut choisir sur la carte : un élément touché, ou une classe voisine du diagramme. */
export type Picked = Touch | TypeRow | ClassNode;
/** Éléments ou modules à cadrer. */
export interface Scope {
  ids?: string[];
  modules?: string[];
}
/** Une zone cliquable du dernier dessin. `small` : trop petite pour être visée. */
export interface Hit {
  box: Box;
  picked?: Picked;
  link?: DeltaLink | Relation;
  small?: boolean;
}
type Aimed = Omit<Hit, 'box'> & { box?: DeltaBox | UmlBox };
/** Ce que la carte met en avant : `all` quand seuls des modules sont demandés. */
export interface Focus {
  ids: Set<string>;
  modules: Set<string | undefined>;
  all: boolean;
}
export type Chosen = string | DeltaLink | Relation | undefined;
export type Pill = (t: string, spots: Point[], fill: string, ink: string, stroke?: string) => Box | undefined;
export type Write = (
  t: string,
  x: number,
  y: number,
  size: number,
  bold: number,
  color: string,
  max?: number,
) => void;
export interface DeltaOptions {
  onpick: (t: Picked) => void;
  onmodule: (id: string) => void;
  onlink?: (l: DeltaLink | Relation) => void;
  padding: Pad;
  frame?: Scope;
  /** Où en était la caméra ; mis à jour à la sortie. */ keep?: Partial<Eye>;
  /** Diagramme de classes au lieu de la carte. */ uml?: boolean;
  /** Diagramme réduit à ce module. */ only?: string;
}
/** Ce qu'une remarque peut viser, et où. */
interface Spot {
  key: string;
  box: Box;
}
export type DeltaMap = HTMLDivElement & {
  frame(t?: Scope): void;
  light(t?: Scope): void;
  select(id?: string): void;
  show(statuses: Set<string>): void;
  zoom(f: number): void;
  fit(): void;
  shift(): void;
  keep?(): void;
  spots(): Spot[];
  probe(): object;
};

/**
 * `onpick(élément)`, `onmodule(id)`, `onlink(lien)`. `pad` : bords cachés par ce qui flotte au-dessus. `frame` : éléments ou modules à cadrer.
 * `el.select(id)`, `el.frame({ ids, modules })`, `el.light(…)`, `el.show(statuts)`, `el.zoom(f)`, `el.fit()`.
 */
export function deltaMap(o: DeltaOptions): DeltaMap {
  return new ChangeMap(o).run();
}

/** La place de chaque membre d'une classe, dans le repère du dessin. */
function memberSpots(c: DeltaCard | UmlCard): Spot[] {
  if (!c.sections)
    return c.touch.parts.length && types.has(c.id)
      ? c.lines.map((p, i) => ({
          key: memberKey(c.id, p.text),
          box: [
            c.x + CARD.linesPad,
            c.y + CARD.head + i * ROW.height,
            c.width - 2 * CARD.linesPad,
            ROW.height,
          ],
        }))
      : [];

  const spots: Spot[] = [];
  let top = c.y + c.head;

  for (const rows of c.sections) {
    rows.forEach((row, i) => {
      if (!row.soft)
        spots.push({
          key: memberKey(c.id, row.text),
          box: [c.x + ROW.inset, top + ROW.top + i * ROW.height, c.width - 2 * ROW.inset, ROW.height],
        });
    });

    top += rows.length * ROW.height + ROW.sectionPad;
  }

  return spots;
}

class ChangeMap {
  private camera!: Camera;
  /** Ce que le panneau recouvre a changé : on recadre tant que personne n'a bougé la carte. */
  private touched = false;
  private readonly onpick: (t: Picked) => void;
  private readonly onmodule: (id: string) => void;
  private readonly onlink: ((l: DeltaLink | Relation) => void) | undefined;
  private readonly padding: Pad;
  private readonly frame: Scope | undefined;
  private readonly keep: Partial<Eye> | undefined;
  private readonly uml: boolean | undefined;
  private readonly only: string | undefined;
  private readonly canvas = h('canvas', { tabIndex: 0 });
  private readonly element: DeltaMap;
  private readonly pen: CanvasRenderingContext2D;
  private readonly colors: Record<string, string> = Object.fromEntries(
    ['bg', 'ink', 'soft', 'panel', 'line', 'add', 'del', 'chg', 'slab', 'road'].map((k) => [
      k,
      css(`--${k}`),
    ]),
  );
  private plan: DeltaPlan | UmlPlan | undefined;
  private held!: Scope | undefined;
  private chosen: Chosen | undefined;
  private shown = new Set(Object.keys(TONE));
  private hits: Hit[] = [];
  private taken: Box[] = [];
  private ask: number | undefined;
  private readonly FONT = css('--sans');
  private readonly widths = new Map<string, number>();

  constructor(o: DeltaOptions) {
    this.onpick = o.onpick;
    this.onmodule = o.onmodule;
    this.onlink = o.onlink;
    this.padding = o.padding;
    this.frame = o.frame;
    this.keep = o.keep;
    this.uml = o.uml;
    this.only = o.only;
    this.element = h('div.dmap', this.canvas) as DeltaMap;
    this.pen = this.canvas.getContext('2d')!;
  }

  run(): DeltaMap {
    this.describe();

    this.colors.none = this.colors.road;

    this.held = this.frame;

    this.aimCamera();
    this.exposeMoves();
    this.exposeSpots();
    this.watchSize();

    return this.element;
  }

  private readonly later = (): void => {
    this.ask ??= requestAnimationFrame(this.paint);
  };

  private readonly paint = (): void => {
    this.ask = undefined;
    if (!this.plan || !this.canvas.width) return;
    const { scale } = this.camera.eye;
    const dpr = this.canvas.width / this.element.clientWidth;
    const focus = this.near();

    this.hits = [];
    this.taken = [];
    this.pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.pen.clearRect(0, 0, this.element.clientWidth, this.element.clientHeight);
    this.pen.lineJoin = 'round';
    this.pen.textBaseline = 'alphabetic';

    const scene = {
      pen: this.pen,
      toScreen: this.toScreen,
      scale,
      colors: this.colors,
      tone: this.tone,
      off: this.off,
      text: this.text,
      wide: this.wide,
      rect: this.rect,
      pill: this.pill,
      shown: this.shown,
      chosen: this.chosen,
      hits: this.hits,
      focus,
    };

    if (this.uml) return umlPaint({ ...scene, plan: this.plan as UmlPlan });
    deltaPaint({ ...scene, plan: this.plan as DeltaPlan, cut: this.cut });
  };

  /** Une étiquette, à la première place libre ; rend cette place. */
  private readonly pill: Pill = (t, spots, fill, ink, stroke) => {
    const W = this.element.clientWidth;
    const size = PILL.size;
    const w = this.wide(t, WEIGHT.bold) * size + PILL.margins;
    const hh = PILL.height;

    for (const [cx, cy] of spots) {
      const b: Box = [
        cx > 0 && cx < W && w < W - 2 * PILL.edge
          ? Math.min(W - w - PILL.edge, Math.max(PILL.edge, cx - w / 2))
          : cx - w / 2,
        cy - hh / 2,
        w,
        hh,
      ];

      if (!this.free(b)) continue;
      this.taken.push(b);
      if (this.off(...b)) return;
      this.rect(...b, PILL.radius);
      this.pen.fillStyle = fill;
      this.pen.fill();

      if (stroke) {
        this.pen.strokeStyle = stroke;
        this.pen.lineWidth = 2;
        this.pen.stroke();
      }

      this.text(t, b[0] + PILL.left, b[1] + PILL.textY, size, WEIGHT.bold, ink);

      return b;
    }
  };

  private readonly off = (sx: number, sy: number, sw: number, sh: number): boolean =>
    sx > this.element.clientWidth || sy > this.element.clientHeight || sx + sw < 0 || sy + sh < 0;

  private readonly toScreen = (u: number, w: number): Point => [
    u * this.camera.eye.scale + this.camera.eye.x,
    w * this.camera.eye.scale + this.camera.eye.y,
  ];

  private readonly rect = (x: number, y: number, w: number, hh: number, r: number): void => {
    this.pen.beginPath();
    this.pen.roundRect(x, y, w, hh, r);
  };

  private readonly text: Write = (t, x, y, size, bold, color, max = Infinity) => {
    this.pen.font = `${bold} ${size}px ${this.FONT}`;
    this.pen.fillStyle = color;
    this.pen.fillText(this.cut(t, max, size, bold), x, y);
  };

  private readonly cut = (t: string, max: number, size: number, bold: number): string => {
    if (this.wide(t, bold) * size <= max) return t;
    let keep = Math.max(1, Math.floor((t.length * max) / (this.wide(t, bold) * size)));

    while (keep > 1 && this.wide(`${t.slice(0, keep)}…`, bold) * size > max) keep--;

    return `${t.slice(0, keep)}…`;
  };

  private readonly wide: Wide = (t, bold) => {
    const k = `${bold}${t}`;
    let w = this.widths.get(k);

    if (w === undefined) {
      this.pen.save();
      this.pen.font = `${bold} 100px ${this.FONT}`;
      w = this.pen.measureText(t).width / 100;
      this.pen.restore();
      this.widths.set(k, w);
    }

    return w;
  };

  private readonly tone = (s?: string): string => this.colors[TONE[s!] ?? 'none'];

  private describe(): void {
    this.canvas.setAttribute('role', 'img');

    this.canvas.setAttribute(
      'aria-label',
      this.uml
        ? `Diagramme des ${n(umlClasses(this.only).length, 'classe touchée', 'classes touchées')}. La liste est dans le panneau.`
        : `Carte des changements : ${n(D!.touches.length, 'élément touché', 'éléments touchés')} dans ${n(D!.modules.filter((m) => m.status).length, 'module')}. La liste complète est dans le panneau.`,
    );
  }

  private aimCamera(): void {
    this.camera = camera(this.canvas, {
      draw: this.later,
      world: () => this.plan?.world,
      max: 3,
      min: () =>
        this.plan
          ? Math.min(0.5, this.camera.view(this.plan.world).scale * DRAW_ZOOM.outside)
          : DRAW_ZOOM.least,
      padding: this.padding,
      onempty: (p) => {
        const x = this.hit(p);

        if (!x) {
          if (this.chosen) {
            this.chosen = undefined;
            this.later();
          }

          return true;
        }

        this.clicked(x);

        return false;
      },
    });
  }

  private clicked(x: Aimed): void {
    if (x.picked) {
      this.chosen = x.picked.id;
      this.onpick(x.picked);
      setTimeout(() => this.reveal(x.picked!.id), SHEET_DELAY);
    } else if (x.link) {
      this.chosen = x.link;
      this.later();
      this.onlink?.(x.link);
    } else {
      this.chosen = x.box!.module.id;
      this.onmodule(x.box!.module.id);
      setTimeout(() => this.camera.fly(this.camera.view(this.boxOf([], [x.box!.module.id])!, 1)));
    }
  }

  private exposeMoves(): void {
    this.canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && !e.buttons)
        this.canvas.style.cursor = this.hit([e.offsetX, e.offsetY]) ? 'pointer' : 'grab';
    });

    this.element.frame = (t) => {
      this.held = t;
      const b = this.plan && this.aim(t);

      if (this.plan) this.camera.fly(b ? this.camera.view(b, 1) : this.opening());
    };

    this.element.light = (t) => {
      this.held = t ?? this.frame;
      this.later();
    };

    this.element.select = (id) => {
      this.chosen = id;
      if (!this.plan) return;
      if (this.plan.cards.has(id!)) this.reveal(id!);
      else if (this.plan.at.has(id!)) this.camera.fly(this.camera.view(this.boxOf([], [id!])!, 1));
    };

    this.element.show = (s) => {
      this.shown = s;
      this.later();
    };

    this.element.zoom = (x) => this.camera.zoom(x);

    this.element.fit = () => this.camera.fly(this.camera.view(this.plan!.world, 1));

    for (const t of ['pointerdown', 'wheel'])
      this.canvas.addEventListener(
        t,
        () => {
          this.touched = true;
        },
        { passive: true },
      );

    this.element.shift = () => {
      if (!this.touched && this.plan) this.element.frame(this.held);
    };
  }

  private exposeSpots(): void {
    this.element.spots = () => this.spots();

    this.element.probe = () => ({
      ...this.camera.eye,
      hits: this.hits.map(({ box, picked: t, link: l, small }) => ({
        box,
        name: t?.name ?? ('labels' in l! ? linkText(l) : relationText(l!)),
        small,
      })),
      boxes: this.plan!.boxes.map((b) => ({ name: b.module.name, screenBox: b.screenBox })),
    });
  }

  /** Ce qu'une remarque peut viser : modules, classes, puis membres quand ils sont lisibles. */
  private spots(): Spot[] {
    if (!this.plan) return [];
    const r = this.element.getBoundingClientRect();
    const { x, y, scale: k } = this.camera.eye;

    const at = (a: number, b: number, w: number, hh: number): Box => [
      a * k + x + r.left,
      b * k + y + r.top,
      w * k,
      hh * k,
    ];

    const readable = MEMBER_TEXT * k >= LEAST_READABLE;

    return this.plan.boxes.flatMap((b) => [
      { key: `p:${b.module.id}`, box: at(b.x, b.y, b.width, b.height) },
      ...(b.cards as (DeltaCard | UmlCard)[]).flatMap((c) => [
        { key: `t:${c.id}`, box: at(c.x, c.y, c.width, c.height) },
        ...(readable ? memberSpots(c).map((q) => ({ key: q.key, box: at(...q.box) })) : []),
      ]),
    ]);
  }

  private watchSize(): void {
    new ResizeObserver(() => {
      const [w, hh] = [this.element.clientWidth, this.element.clientHeight];

      if (!w || !hh) return;
      const dpr = Math.min(MOST_PIXEL_RATIO, devicePixelRatio || 1);

      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(hh * dpr);
      this.settle(w, hh);

      const keep = this.keep;

      if (keep) {
        Object.assign(keep, this.camera.eye);
        this.element.keep = () => Object.assign(keep, this.touched ? this.camera.eye : { scale: 0 });
      }

      this.paint();
    }).observe(this.element);
  }

  private settle(w: number, hh: number): void {
    if (!this.plan) {
      const [t, r, b, l] = this.padding();

      const shape = Math.max(
        SHAPE.least,
        Math.min(SHAPE.most, (w - l - r) / Math.max(SHAPE.leastHeight, hh - t - b)),
      );

      this.plan = this.uml ? umlPlan(shape, this.only, this.wide) : deltaPlan(shape, this.wide);
      const b0 = this.aim(this.frame);

      if (this.keep?.scale && !this.frame) {
        this.camera.set(this.keep);
        this.touched = true;
      } else this.camera.set(b0 ? this.camera.view(b0, 1) : this.opening());
      if (this.plan.cards.has(this.chosen as string)) this.reveal(this.chosen as string);
    } else if (!this.touched) this.camera.set(this.camera.view(this.aim(this.held) ?? this.plan.world, 1));
  }

  /** Le cadre de ce qu'on demande de montrer : ses éléments, ou à défaut ses modules. */
  private aim(t?: Scope): Box | undefined {
    return t && (t.ids?.length ? this.boxOf(t.ids) : this.boxOf([], t.modules));
  }

  private near(): Focus | undefined {
    if (!this.held) return;
    const ids = new Set(this.held.ids ?? []);
    const mods = new Set([...(this.held.modules ?? []), ...[...ids].map((i) => touches.get(i)?.project)]);

    return { ids, modules: mods, all: !ids.size };
  }

  private free(b: Box): boolean {
    return !this.taken.some(
      (o) => b[0] < o[0] + o[2] && o[0] < b[0] + b[2] && b[1] < o[1] + o[3] && o[1] < b[1] + b[3],
    );
  }

  private hit([px, py]: Point): Aimed | undefined {
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const {
        box: [x, y, w, hh],
        ...what
      } = this.hits[i];

      const m = what.link ? REACH.label : 0;

      if (px >= x - m && px <= x + w + m && py >= y - m && py <= y + hh + m && !what.small) return what;
    }

    const b = this.plan?.boxes.find(
      (q) =>
        q.screenBox &&
        px >= q.screenBox[0] - REACH.box &&
        px <= q.screenBox[0] + q.screenBox[2] + REACH.box &&
        py >= q.screenBox[1] - REACH.box &&
        py <= q.screenBox[1] + q.screenBox[3] + REACH.box,
    );

    if (b) return { box: b };
    const { x, y, scale: k } = this.camera.eye;

    for (const q of this.plan?.links ?? [])
      for (let t = 0; t <= 1; t += LINK_STEP) {
        const [u, v] = q.on(t);

        if (Math.hypot(u * k + x - px, v * k + y - py) < REACH.link) return { link: q.link };
      }
  }

  private boxOf(ids: string[] = [], mods: string[] = []): Box | undefined {
    const bs = [...ids.map((i) => this.plan!.cards.get(i)), ...mods.map((m) => this.plan!.at.get(m))].filter(
      Boolean,
    ) as Rect[];

    if (!bs.length) return;
    const [x0, y0] = [Math.min(...bs.map((b) => b.x)), Math.min(...bs.map((b) => b.y))];

    return [
      x0 - FRAME_MARGIN,
      y0 - FRAME_MARGIN,
      Math.max(...bs.map((b) => b.x + b.width)) - x0 + 2 * FRAME_MARGIN,
      Math.max(...bs.map((b) => b.y + b.height)) - y0 + 2 * FRAME_MARGIN,
    ];
  }

  /** Rapproche un élément s'il est caché ou trop petit pour être lu. */
  private reveal(id: string): void {
    const c = this.plan!.cards.get(id);

    if (!c) return;
    const { x, y, scale: k } = this.camera.eye;
    const [t, r, b, l] = this.padding();
    const [sx, sy, sw, sh] = [c.x * k + x, c.y * k + y, c.width * k, c.height * k];

    if (
      k >= ZOOM.read &&
      sx >= l &&
      sy >= t &&
      sx + sw <= this.element.clientWidth - r &&
      sy + sh <= this.element.clientHeight - b
    )
      return this.later();
    const q = this.camera.view(this.boxOf([id])!, Math.max(ZOOM.near, Math.min(k, ZOOM.most)));

    this.camera.fly(q);
  }

  /** Vue d'ouverture : tout, sauf si un diagramme de classes devenait illisible ; on commence alors par la classe la plus reliée. */
  private opening(): Eye {
    const all = this.camera.view(this.plan!.world, 1);

    if (!this.uml || !PHONE.matches || all.scale >= ZOOM.wholeDiagram) return all;
    const { cards, links, world } = this.plan as UmlPlan;

    const deg = (c: UmlCard) =>
      links.filter((q) => q.link.status && (q.link.from === c.id || q.link.to === c.id)).length +
      (c.classNode.status ? 0.5 : 0);

    const c = [...cards.values()].sort((a, b) => deg(b) - deg(a))[0];
    const k = 0.56;
    const [t, r, b, l] = this.padding();
    const [w, hh] = [this.element.clientWidth, this.element.clientHeight];

    // Au bord du dessin, on ne montre pas de vide.
    const fix = (c0: number, size: number, w0: number, w1: number, lo: number, hi: number) => {
      const room = hi - lo;

      return size * k <= room
        ? lo + (room - size * k) / 2 - w0 * k
        : Math.min(lo - w0 * k, Math.max(hi - w1 * k, lo + room / 2 - c0 * k));
    };

    const [wx, wy, ww, wh] = world;

    return {
      scale: k,
      x: fix(c.x + c.width / 2, ww, wx, wx + ww, l, w - r),
      y: fix(c.y + c.height / 2, wh, wy, wy + wh, t, hh - b),
    };
  }
}
