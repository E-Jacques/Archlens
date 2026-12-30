// Carte des changements : seuls les éléments touchés, en vert, rouge ou bleu. Plus on s'approche, plus elle détaille.
import type { TouchedModule, TouchedLink } from '@archlens/core/review/delta.ts';
import { memberKey } from './remarks.tsx';
import { html } from '../lib/dom.ts';
import { type Camera, camera, PHONE, type Box, type Eye, type Pad, type Point } from '../lib/nav.ts';
import { capital, counted } from '../lib/text.ts';
import { KIND } from './classes.ts';
import { deltaPaint } from './delta-paint.ts';
import {
  byId,
  DELTA,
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
import { projectName, type Rect } from './map.ts';
import {
  relationText,
  umlClasses,
  umlPaint,
  umlPlan,
  type UmlBox,
  type UmlCard,
  type UmlPlan,
} from './uml.ts';

import { MODULE_NAME, ROW, WEIGHT } from './ink.ts';

/** Ce que coûte une place : un dessin étalé dans un sens, son étendue, l'éloignement de ses voisins. */
const PRICE = { spread: 0.3, distance: 0.35 };
const WORLD_MARGIN = 30;

const CARD = {
  most: 440,
  name: 17,
  margins: 56,
  alarmMargins: 78,
  head: 40,
  linesPad: 8,
  mostLines: 6,
};

/** Un module sans élément : son cadre ne porte que son nom. */
const EMPTY_BOX = { most: 460, height: 74 };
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

const FIRST_WORD = /^([^\s]*[^\ss])(?=\s|$)/;

type Part = Touch['parts'][number];
type Module = NonNullable<typeof DELTA>['modules'][number];

export const TONE: Record<string, string> = { ajouté: 'add', retiré: 'del', modifié: 'chg' };
export const SIGN: Record<string, string> = { ajouté: '+', retiré: '−', modifié: '~' };
export const SEEN: Record<string, [string, string]> = {
  ajouté: ['ajouté', 'ajoutés'],
  retiré: ['retiré', 'retirés'],
  modifié: ['modifié', 'modifiés'],
};
export const touches = byId(DELTA?.touches ?? []);
export const touchedModules = byId(DELTA?.modules ?? []);
export const touchesOf = (() => {
  const touchesByProject = Object.groupBy(DELTA?.touches ?? [], (touch) => touch.project);

  return (id: string): Touch[] => touchesByProject[id] ?? [];
})();

// Une classe dont seul le fonctionnement change est modifiée elle aussi, partout dans la page.
for (const touch of DELTA?.touches ?? []) {
  const classNode = touch.hasType && types.get(touch.id);

  if (classNode && !classNode.status) {
    classNode.status = 'modifié';
    classNode.changes = touch.parts.map((part) => [part.text, ...(part.notes ?? [])].join(' : '));
  }
}

export const kindLabel = (touch: { role?: string; kind: string }): string =>
  touch.role ?? KIND[touch.kind] ?? touch.kind;

function plural(label: string, count: number): string {
  const word = count > 1 ? (PLURALS[label] ?? label.replace(FIRST_WORD, '$1s')) : label;

  return capital(word);
}

export const moduleName = (id: string): string => touchedModules.get(id)?.name ?? projectName(id);

/** Première ligne d'un élément qui change aussi de fichier. */
const MOVED = 'déplacé';

/** Ce qu'une carte dit d'un élément : ses changements, sinon ce qu'il contient. */
export const linesOf = (touch: Touch): Part[] => {
  if (touch.parts.length) return touch.parts;
  const node = types.get(touch.id);

  if (!node || touch.status !== 'ajouté') return touch.from ? [{ text: 'déplacé tel quel' }] : [];

  const parts = [
    node.methods.length && counted(node.methods.length, 'méthode'),
    node.fields.length && counted(node.fields.length, 'champ'),
    node.variants.length && counted(node.variants.length, 'valeur'),
  ].filter(Boolean);

  return parts.length ? [{ text: parts.join(', ') }] : [];
};

/** Éléments dont parle un constat : ceux qu'il montre du doigt, sinon tous ceux de ses fichiers (`strict` : seulement s'il n'y en a qu'un). */
export const touchesFor = (finding: FindingRow, strict?: boolean): Touch[] => {
  const files = new Set(finding.locs.map((location) => location.file));
  const touches = (DELTA?.touches ?? []).filter((touch) => files.has(touch.file));

  const near = touches.filter((touch) =>
    finding.locs.some(
      (location) =>
        location.file === touch.file && location.line >= touch.line && location.line <= touch.endLine,
    ),
  );

  return near.length ? near : strict && touches.length > 1 ? [] : touches;
};

export const alarmed = new Set(
  (DELTA ? points : []).flatMap(({ finding }) => touchesFor(finding, true).map((touch) => touch.id)),
);

export const middle = (second: { width: number; height: number }, x: number, y: number): Point => [
  x + second.width / 2,
  y + second.height / 2,
];

/** Les places à essayer pour `b` : contre chaque rectangle déjà posé. */
const spotsAround = (rectangle: Rect, done: Rect[], far: number): Point[] =>
  done.length
    ? done.flatMap((otherRectangle): Point[] => [
        [otherRectangle.x + otherRectangle.width + far, otherRectangle.y],
        [otherRectangle.x, otherRectangle.y + otherRectangle.height + far],
        [otherRectangle.x - rectangle.width - far, otherRectangle.y],
        [otherRectangle.x, otherRectangle.y - rectangle.height - far],
        [
          otherRectangle.x + otherRectangle.width + far,
          otherRectangle.y + otherRectangle.height - rectangle.height,
        ],
        [
          otherRectangle.x + otherRectangle.width - rectangle.width,
          otherRectangle.y + otherRectangle.height + far,
        ],
      ])
    : [[0, 0]];

/** À moins de `far` l'un de l'autre, à un pixel près. */
const touching = (rectangle: Rect, otherRectangle: Rect, far: number): boolean =>
  rectangle.x < otherRectangle.x + otherRectangle.width + far - 1 &&
  otherRectangle.x < rectangle.x + rectangle.width + far - 1 &&
  rectangle.y < otherRectangle.y + otherRectangle.height + far - 1 &&
  otherRectangle.y < rectangle.y + rectangle.height + far - 1;

/** Ce que coûte cette place : un dessin étalé, et l'éloignement de ce à quoi le rectangle tient. */
function costOf(spot: Rect, done: Rect[], tied: Rect[], aspect: number): number {
  const all = [...done, spot];

  const width =
    Math.max(...all.map((rectangle) => rectangle.x + rectangle.width)) -
    Math.min(...all.map((rectangle) => rectangle.x));

  const height =
    Math.max(...all.map((rectangle) => rectangle.y + rectangle.height)) -
    Math.min(...all.map((rectangle) => rectangle.y));

  const control = middle(spot, spot.x, spot.y);

  const pulled = tied.reduce((sum, rectangle) => {
    const point = middle(rectangle, rectangle.x, rectangle.y);

    return sum + Math.hypot(control[0] - point[0], control[1] - point[1]);
  }, 0);

  return (
    Math.max(width / aspect, height) * 2 + (width / aspect + height) * PRICE.spread + pulled * PRICE.distance
  );
}

/** Les plus grandes d'abord ; les boîtes reliées à la suite, près de ce à quoi elles tiennent. */
function byPull<T extends Rect>(boxes: T[], pull: [string, string][], key: (box: T) => string): T[] {
  const order = [...boxes].sort((first, box) => box.width * box.height - first.width * first.height);
  const queue: T[] = [];

  while (order.length) {
    const index = Math.max(
      0,
      order.findIndex((box) =>
        queue.some((otherBox) =>
          pull.some(
            ([file, text]) =>
              (file === key(box) && text === key(otherBox)) || (text === key(box) && file === key(otherBox)),
          ),
        ),
      ),
    );

    queue.push(...order.splice(index, 1));
  }

  return queue;
}

/** Pose des rectangles sans qu'ils se touchent, en épousant la forme de l'écran ; `pull` : couples à rapprocher. */
export function arrange<T extends Rect>(
  boxes: T[],
  aspect: number,
  far: number,
  pull: [string, string][] = [],
  key: (box: T) => string = (box) => box as never,
): Map<string, T> {
  const at = new Map<string, T>();
  const done: T[] = [];

  for (const box of byPull(boxes, pull, key)) {
    const tied = pull
      .filter(([file, text]) => file === key(box) || text === key(box))
      .map(([file, text]) => at.get(file === key(box) ? text : file))
      .filter(Boolean) as T[];

    let best: { x: number; y: number; cost: number } | undefined;

    for (const [x, y] of spotsAround(box, done, far)) {
      const spot = { x, y, width: box.width, height: box.height };

      if (done.some((placed) => touching(spot, placed, far))) continue;
      const cost = costOf(spot, done, tied, aspect);

      if (!best || cost < best.cost) best = { x, y, cost };
    }

    Object.assign(box, { x: best!.x, y: best!.y });
    at.set(key(box), box);
    done.push(box);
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
/** Une nature d'éléments dans le cadre d'un module, placée par rapport à lui. */
export interface DeltaColumn {
  title: string;
  x: number;
  width: number;
  height: number;
}
/** Le cadre d'un module. `s` et `on` : où il est à l'écran, et s'il est allumé, au dernier dessin. */
export interface DeltaBox extends Rect {
  module: Module;
  cards: DeltaCard[];
  columns: DeltaColumn[];
  on: boolean;
  screenBox?: Box;
}
/** Un lien placé : sa courbe, et le point atteint à une fraction de sa longueur. */
export interface DrawnLink {
  link: DeltaLink;
  begin: Point;
  control: Point;
  finish: Point;
  on: (length: number) => Point;
}
export interface DeltaPlan {
  boxes: DeltaBox[];
  links: DrawnLink[];
  at: Map<string, DeltaBox>;
  world: Box;
  cards: Map<string, DeltaCard>;
}
/** Largeur d'un texte écrit en corps 1, à cette graisse. */
export type Wide = (text: string, bold: number) => number;

/** Largeur minimale d'une carte, écart entre elles, marge du cadre, place de son nom, écart entre deux modules. */
const LEAST = 250;
const GAP = 12;
const PAD = 18;
const HEAD = 58;
/** Une colonne par nature d'éléments : la place de son titre, l'écart avec la suivante, sa hauteur sans se replier. */
const COLUMN_HEAD = 34;
const COLUMN_GAP = 26;
const LEAST_COLUMN = 420;
const COLUMN_SLACK = 1.3;

/** L'ordre des colonnes. */
const KIND_ORDER = [
  'composant',
  'class',
  'interface',
  'trait',
  'struct',
  'record',
  'enum',
  'alias',
  'fonction',
  'constante',
  'configuration',
  'fichier',
];

/** Ce qui ne prend pas de « s », ou pas à la fin. */
const PLURALS: Record<string, string> = {
  'alias de type': 'alias de type',
  'message écouté': 'messages écoutés',
  Repository: 'Repositories',
  Entity: 'Entities',
};

const FAR = 130;

/** Range les modules touchés, chacun avec ses éléments en colonnes. `aspect` : largeur sur hauteur de l'écran. */
export function deltaPlan(aspect: number, wide: Wide): DeltaPlan {
  return new DeltaPlanner().run(aspect, wide);
}

class DeltaPlanner {
  run(aspect: number, wide: Wide): DeltaPlan {
    const boxes = DELTA!.modules.map((module) => {
      return moduleBox({ module, wide, aspect });
    });

    const at = arrange(
      boxes,
      aspect,
      FAR,
      DELTA!.links.map((link) => [link.from, link.to]),
      (box) => box.module.id,
    );

    for (const box of boxes)
      for (const card of box.cards) {
        card.x += box.x;
        card.y += box.y;
        card.box = box;
      }

    // Un lien part du bord d'une boîte et arrive au bord de l'autre. Plusieurs liens d'un même couple s'écartent.
    const count = new Map<string, number>();

    const links = DELTA!.links.map((link) => {
      return linkOf(at, link, count);
    });

    const values = boxes.flatMap((box) => [box.x, box.x + box.width]);

    const otherValues = boxes.flatMap((box) => [box.y, box.y + box.height]);

    const [left, top] = [Math.min(...values) - WORLD_MARGIN, Math.min(...otherValues) - WORLD_MARGIN];

    return {
      boxes,
      links,
      at,
      world: [
        left,
        top,
        Math.max(...values) + WORLD_MARGIN - left,
        Math.max(...otherValues) + WORLD_MARGIN - top,
      ],
      cards: byId(
        boxes.flatMap((box) => box.cards.map((card) => Object.assign(card, { id: card.touch.id }))),
      ),
    };
  }
}

interface ModuleBoxInput {
  module: TouchedModule;
  wide: Wide;
  aspect: number;
}

/** Largeur commune des cartes d'une colonne : celle du plus long nom. */
function cardWidth(all: Touch[], wide: Wide): number {
  const names = all.map(
    (touch) =>
      wide(touch.name, WEIGHT.bold) * CARD.name + (alarmed.has(touch.id) ? CARD.alarmMargins : CARD.margins),
  );

  return Math.round(Math.min(CARD.most, Math.max(LEAST, ...names)));
}

/** Les éléments d'un module par nature : ses classes, puis ses fonctions, ses constantes, ses fichiers. */
function byKind(all: Touch[]): [string, Touch[]][] {
  const rank = ([, [first]]: [string, Touch[]]) => {
    const index = KIND_ORDER.indexOf(first.kind);

    // Une route ou un message n'est pas dans la liste : il passe devant.
    return index < 0 ? -1 : index;
  };

  const groups = Object.entries(Object.groupBy(all, kindLabel)) as [string, Touch[]][];

  return groups.sort((first, second) => rank(first) - rank(second) || first[0].localeCompare(second[0]));
}

const heightOf = (cards: DeltaCard[]): number => cards.reduce((sum, card) => sum + card.height + GAP, 0);

/** La hauteur au-delà de laquelle une nature d'éléments continue dans la colonne d'à côté. */
function mostHeight(groups: DeltaCard[][], aspect: number): number {
  const shape = Math.min(COLUMN_ASPECT.most, Math.max(COLUMN_ASPECT.least, aspect));
  const area = groups.reduce((sum, cards) => sum + heightOf(cards) * cards[0].width, 0);

  return Math.max(LEAST_COLUMN, Math.sqrt(area / shape) * COLUMN_SLACK);
}

/** Pose les cartes d'une même nature à partir de `left`, sur une colonne ou plusieurs. */
function columnOf(label: string, cards: DeltaCard[], left: number, most: number): DeltaColumn {
  const { width } = cards[0];
  const heights: number[] = Array(Math.ceil(heightOf(cards) / most)).fill(0);

  for (const card of cards) {
    const index = heights.indexOf(Math.min(...heights));

    card.x = left + index * (width + GAP);
    card.y = HEAD + COLUMN_HEAD + heights[index];
    heights[index] += card.height + GAP;
  }

  return {
    title: `${plural(label, cards.length)} ${cards.length}`,
    x: left,
    width: heights.length * (width + GAP) - GAP,
    height: Math.max(...heights) - GAP,
  };
}

function moduleBox({ module, wide, aspect }: ModuleBoxInput): DeltaBox {
  const groups = byKind(touchesOf(module.id)).map(([label, all]) => {
    const width = cardWidth(all, wide);

    return { label, cards: all.map((touch) => cardOf(touch, width)) };
  });

  const title = wide(module.name, WEIGHT.heavy) * MODULE_NAME.size;

  if (!groups.length)
    return {
      module,
      cards: [],
      columns: [],
      width: Math.max(LEAST, Math.min(EMPTY_BOX.most, title + MODULE_NAME.margins)),
      height: EMPTY_BOX.height,
    } as unknown as DeltaBox;

  const most = mostHeight(
    groups.map((group) => group.cards),
    aspect,
  );

  const columns: DeltaColumn[] = [];
  let left = PAD;

  for (const { label, cards } of groups) {
    const column = columnOf(label, cards, left, most);

    columns.push(column);
    left += column.width + COLUMN_GAP;
  }

  return {
    module,
    cards: groups.flatMap((group) => group.cards),
    columns,
    // Le nom du module tient en entier.
    width: Math.max(left - COLUMN_GAP + PAD, Math.min(NAMED_BOX.most, title + NAMED_BOX.margins + PAD)),
    height: HEAD + COLUMN_HEAD + Math.max(...columns.map((column) => column.height)) + PAD,
  } as DeltaBox;
}

function linkOf(
  at: Map<string, DeltaBox>,
  link: TouchedLink,
  count: Map<string, number>,
): { link: TouchedLink; begin: Point; control: Point; finish: Point; on: (length: number) => Point } {
  const [box, otherBox] = [at.get(link.from)!, at.get(link.to)!];
  const pair = [link.from, link.to].sort().join('\n');
  const nth = count.get(pair) ?? 0;

  count.set(pair, nth + 1);
  const [point, otherPoint] = [middle(box, box.x, box.y), middle(otherBox, otherBox.x, otherBox.y)];
  const [deltaX, deltaY] = [otherPoint[0] - point[0], otherPoint[1] - point[1]];
  const length = Math.hypot(deltaX, deltaY) || 1;
  // Le même côté pour tout le couple, quel que soit le sens du lien.
  const sum = (link.from < link.to ? 1 : -1) * (nth % 2 ? -1 : 1) * Math.ceil((nth + 1) / 2) * LINK_SPREAD;

  const control: Point = [
    (point[0] + otherPoint[0]) / 2 - (deltaY / length) * sum,
    (point[1] + otherPoint[1]) / 2 + (deltaX / length) * sum,
  ];

  const edge = (rectangle: Rect, point: Point, to: Point): Point => {
    const [directionX, directionY] = [to[0] - point[0], to[1] - point[1]];

    const factor = Math.min(
      directionX ? rectangle.width / 2 / Math.abs(directionX) : Infinity,
      directionY ? rectangle.height / 2 / Math.abs(directionY) : Infinity,
      1,
    );

    return [point[0] + directionX * factor, point[1] + directionY * factor];
  };

  const [innerPoint, nestedPoint] = [edge(box, point, control), edge(otherBox, otherPoint, control)];

  const on = (length: number): Point => [
    (1 - length) ** 2 * innerPoint[0] +
      2 * length * (1 - length) * control[0] +
      length * length * nestedPoint[0],
    (1 - length) ** 2 * innerPoint[1] +
      2 * length * (1 - length) * control[1] +
      length * length * nestedPoint[1],
  ];

  return { link, begin: innerPoint, control, finish: nestedPoint, on };
}

function cardOf(touch: Touch, cardWidth: number): DeltaCard {
  const lines = linesOf(touch);
  const parts = touch.from && touch.parts.length ? [{ text: MOVED }, ...lines] : lines;
  const shown = parts.slice(0, parts.length > CARD.mostLines ? CARD.mostLines - 1 : CARD.mostLines);

  return {
    touch,
    lines: shown,
    more: parts.length - shown.length,
    width: cardWidth,
    height:
      CARD.head + (parts.length ? CARD.linesPad + Math.min(CARD.mostLines, parts.length) * ROW.height : 0),
  } as DeltaCard;
}

export const linkText = (link: DeltaLink): string => {
  const [first] = link.labels;

  return `${link.broken ? 'Rupture : ' : ''}${first.length > MOST_LINK_TEXT ? `${first.slice(0, MOST_LINK_TEXT - 1)}…` : first}${link.labels.length > 1 ? ` +${link.labels.length - 1}` : ''}`;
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
export type Pill = (
  text: string,
  spots: Point[],
  fill: string,
  ink: string,
  stroke?: string,
) => Box | undefined;
export type Write = (
  text: string,
  x: number,
  y: number,
  size: number,
  bold: number,
  color: string,
  max?: number,
) => void;
export interface DeltaOptions {
  onpick: (picked: Picked) => void;
  onmodule: (id: string) => void;
  onlink?: (link: DeltaLink | Relation) => void;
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
  frame(scope?: Scope): void;
  light(scope?: Scope): void;
  select(id?: string): void;
  show(statuses: Set<string>): void;
  zoom(factor: number): void;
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
export function deltaMap(options: DeltaOptions): DeltaMap {
  return new ChangeMap(options).run();
}

/** La place de chaque membre d'une classe, dans le repère du dessin. */
function memberSpots(card: DeltaCard | UmlCard): Spot[] {
  if (!card.sections)
    return card.touch.parts.length && types.has(card.id)
      ? card.lines.map((part, index) => ({
          key: memberKey(card.id, part.text),
          box: [
            card.x + CARD.linesPad,
            card.y + CARD.head + index * ROW.height,
            card.width - 2 * CARD.linesPad,
            ROW.height,
          ],
        }))
      : [];

  const spots: Spot[] = [];
  let top = card.y + card.head;

  for (const rows of card.sections) {
    rows.forEach((row, index) => {
      if (!row.soft)
        spots.push({
          key: memberKey(card.id, row.text),
          box: [
            card.x + ROW.inset,
            top + ROW.top + index * ROW.height,
            card.width - 2 * ROW.inset,
            ROW.height,
          ],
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
  private readonly onpick: (picked: Picked) => void;
  private readonly onmodule: (id: string) => void;
  private readonly onlink: ((link: DeltaLink | Relation) => void) | undefined;
  private readonly padding: Pad;
  private readonly frame: Scope | undefined;
  private readonly keep: Partial<Eye> | undefined;
  private readonly uml: boolean | undefined;
  private readonly only: string | undefined;
  private readonly canvas = html('canvas', { tabIndex: 0 });
  private readonly element: DeltaMap;
  private readonly pen: CanvasRenderingContext2D;
  private readonly colors: Record<string, string> = Object.fromEntries(
    ['bg', 'ink', 'soft', 'panel', 'line', 'add', 'del', 'chg', 'slab', 'road'].map((key) => [
      key,
      css(`--${key}`),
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

  constructor(options: DeltaOptions) {
    this.onpick = options.onpick;
    this.onmodule = options.onmodule;
    this.onlink = options.onlink;
    this.padding = options.padding;
    this.frame = options.frame;
    this.keep = options.keep;
    this.uml = options.uml;
    this.only = options.only;
    this.element = html('div.dmap', this.canvas) as DeltaMap;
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
    const pixelRatio = this.canvas.width / this.element.clientWidth;
    const focus = this.near();

    this.hits = [];
    this.taken = [];
    this.pen.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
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
  private readonly pill: Pill = (text, spots, fill, ink, stroke) => {
    const width = this.element.clientWidth;
    const size = PILL.size;
    const otherWidth = this.wide(text, WEIGHT.bold) * size + PILL.margins;
    const height = PILL.height;

    for (const [centerX, centerY] of spots) {
      const box: Box = [
        centerX > 0 && centerX < width && otherWidth < width - 2 * PILL.edge
          ? Math.min(width - otherWidth - PILL.edge, Math.max(PILL.edge, centerX - otherWidth / 2))
          : centerX - otherWidth / 2,
        centerY - height / 2,
        otherWidth,
        height,
      ];

      if (!this.free(box)) continue;
      this.taken.push(box);
      if (this.off(...box)) return;
      this.rect(...box, PILL.radius);
      this.pen.fillStyle = fill;
      this.pen.fill();

      if (stroke) {
        this.pen.strokeStyle = stroke;
        this.pen.lineWidth = 2;
        this.pen.stroke();
      }

      this.text(text, box[0] + PILL.left, box[1] + PILL.textY, size, WEIGHT.bold, ink);

      return box;
    }
  };

  private readonly off = (boxX: number, boxY: number, boxWidth: number, boxHeight: number): boolean =>
    boxX > this.element.clientWidth ||
    boxY > this.element.clientHeight ||
    boxX + boxWidth < 0 ||
    boxY + boxHeight < 0;

  private readonly toScreen = (worldX: number, width: number): Point => [
    worldX * this.camera.eye.scale + this.camera.eye.x,
    width * this.camera.eye.scale + this.camera.eye.y,
  ];

  private readonly rect = (x: number, y: number, width: number, height: number, radius: number): void => {
    this.pen.beginPath();
    this.pen.roundRect(x, y, width, height, radius);
  };

  private readonly text: Write = (text, x, y, size, bold, color, max = Infinity) => {
    this.pen.font = `${bold} ${size}px ${this.FONT}`;
    this.pen.fillStyle = color;
    this.pen.fillText(this.cut(text, max, size, bold), x, y);
  };

  private readonly cut = (text: string, max: number, size: number, bold: number): string => {
    if (this.wide(text, bold) * size <= max) return text;
    let keep = Math.max(1, Math.floor((text.length * max) / (this.wide(text, bold) * size)));

    while (keep > 1 && this.wide(`${text.slice(0, keep)}…`, bold) * size > max) keep--;

    return `${text.slice(0, keep)}…`;
  };

  private readonly wide: Wide = (text, bold) => {
    const key = `${bold}${text}`;
    let width = this.widths.get(key);

    if (width === undefined) {
      this.pen.save();
      this.pen.font = `${bold} 100px ${this.FONT}`;
      width = this.pen.measureText(text).width / 100;
      this.pen.restore();
      this.widths.set(key, width);
    }

    return width;
  };

  private readonly tone = (text?: string): string => this.colors[TONE[text!] ?? 'none'];

  private describe(): void {
    this.canvas.setAttribute('role', 'img');

    this.canvas.setAttribute(
      'aria-label',
      this.uml
        ? `Diagramme des ${counted(umlClasses(this.only).length, 'classe touchée', 'classes touchées')}. La liste est dans le panneau.`
        : `Carte des changements : ${counted(DELTA!.touches.length, 'élément touché', 'éléments touchés')} dans ${counted(DELTA!.modules.filter((module) => module.status).length, 'module')}. La liste complète est dans le panneau.`,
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
      onempty: (point) => {
        const aimed = this.hit(point);

        if (!aimed) {
          if (this.chosen) {
            this.chosen = undefined;
            this.later();
          }

          return true;
        }

        this.clicked(aimed);

        return false;
      },
    });
  }

  private clicked(aimed: Aimed): void {
    if (aimed.picked) {
      this.chosen = aimed.picked.id;
      this.onpick(aimed.picked);
      setTimeout(() => this.reveal(aimed.picked!.id), SHEET_DELAY);
    } else if (aimed.link) {
      this.chosen = aimed.link;
      this.later();
      this.onlink?.(aimed.link);
    } else {
      this.chosen = aimed.box!.module.id;
      this.onmodule(aimed.box!.module.id);
      setTimeout(() => this.camera.fly(this.camera.view(this.boxOf([], [aimed.box!.module.id])!, 1)));
    }
  }

  private exposeMoves(): void {
    this.canvas.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'mouse' && !event.buttons)
        this.canvas.style.cursor = this.hit([event.offsetX, event.offsetY]) ? 'pointer' : 'grab';
    });

    this.element.frame = (scope) => {
      this.held = scope;
      const box = this.plan && this.aim(scope);

      if (this.plan) this.camera.fly(box ? this.camera.view(box, 1) : this.opening());
    };

    this.element.light = (scope) => {
      this.held = scope ?? this.frame;
      this.later();
    };

    this.element.select = (id) => {
      this.chosen = id;
      if (!this.plan) return;
      if (this.plan.cards.has(id!)) this.reveal(id!);
      else if (this.plan.at.has(id!)) this.camera.fly(this.camera.view(this.boxOf([], [id!])!, 1));
    };

    this.element.show = (statuses) => {
      this.shown = statuses;
      this.later();
    };

    this.element.zoom = (x) => this.camera.zoom(x);

    this.element.fit = () => this.camera.fly(this.camera.view(this.plan!.world, 1));

    for (const text of ['pointerdown', 'wheel'])
      this.canvas.addEventListener(
        text,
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
      hits: this.hits.map(({ box, picked, link, small }) => ({
        box,
        name: picked?.name ?? ('labels' in link! ? linkText(link) : relationText(link!)),
        small,
      })),
      boxes: this.plan!.boxes.map((box) => ({ name: box.module.name, screenBox: box.screenBox })),
    });
  }

  /** Ce qu'une remarque peut viser : modules, classes, puis membres quand ils sont lisibles. */
  private spots(): Spot[] {
    if (!this.plan) return [];
    const rectangle = this.element.getBoundingClientRect();
    const { x, y, scale } = this.camera.eye;

    const at = (otherX: number, otherY: number, width: number, height: number): Box => [
      otherX * scale + x + rectangle.left,
      otherY * scale + y + rectangle.top,
      width * scale,
      height * scale,
    ];

    const readable = MEMBER_TEXT * scale >= LEAST_READABLE;

    return this.plan.boxes.flatMap((box) => [
      { key: `p:${box.module.id}`, box: at(box.x, box.y, box.width, box.height) },
      ...(box.cards as (DeltaCard | UmlCard)[]).flatMap((card) => [
        { key: `t:${card.id}`, box: at(card.x, card.y, card.width, card.height) },
        ...(readable ? memberSpots(card).map((spot) => ({ key: spot.key, box: at(...spot.box) })) : []),
      ]),
    ]);
  }

  private watchSize(): void {
    new ResizeObserver(() => {
      const [width, height] = [this.element.clientWidth, this.element.clientHeight];

      if (!width || !height) return;
      const pixelRatio = Math.min(MOST_PIXEL_RATIO, devicePixelRatio || 1);

      this.canvas.width = Math.round(width * pixelRatio);
      this.canvas.height = Math.round(height * pixelRatio);
      this.settle(width, height);

      const keep = this.keep;

      if (keep) {
        Object.assign(keep, this.camera.eye);
        this.element.keep = () => Object.assign(keep, this.touched ? this.camera.eye : { scale: 0 });
      }

      this.paint();
    }).observe(this.element);
  }

  private settle(width: number, height: number): void {
    if (!this.plan) {
      const [top, right, bottom, left] = this.padding();

      const shape = Math.max(
        SHAPE.least,
        Math.min(SHAPE.most, (width - left - right) / Math.max(SHAPE.leastHeight, height - top - bottom)),
      );

      this.plan = this.uml ? umlPlan(shape, this.only, this.wide) : deltaPlan(shape, this.wide);
      const box = this.aim(this.frame);

      if (this.keep?.scale && !this.frame) {
        this.camera.set(this.keep);
        this.touched = true;
      } else this.camera.set(box ? this.camera.view(box, 1) : this.opening());
      if (this.plan.cards.has(this.chosen as string)) this.reveal(this.chosen as string);
    } else if (!this.touched) this.camera.set(this.camera.view(this.aim(this.held) ?? this.plan.world, 1));
  }

  /** Le cadre de ce qu'on demande de montrer : ses éléments, ou à défaut ses modules. */
  private aim(scope?: Scope): Box | undefined {
    return scope && (scope.ids?.length ? this.boxOf(scope.ids) : this.boxOf([], scope.modules));
  }

  private near(): Focus | undefined {
    if (!this.held) return;
    const ids = new Set(this.held.ids ?? []);

    const modules = new Set([
      ...(this.held.modules ?? []),
      ...[...ids].map((id) => touches.get(id)?.project),
    ]);

    return { ids, modules, all: !ids.size };
  }

  private free(box: Box): boolean {
    return !this.taken.some(
      (otherBox) =>
        box[0] < otherBox[0] + otherBox[2] &&
        otherBox[0] < box[0] + box[2] &&
        box[1] < otherBox[1] + otherBox[3] &&
        otherBox[1] < box[1] + box[3],
    );
  }

  private hit([pointerX, pointerY]: Point): Aimed | undefined {
    for (let index = this.hits.length - 1; index >= 0; index--) {
      const {
        box: [x, y, width, height],
        ...what
      } = this.hits[index];

      const margin = what.link ? REACH.label : 0;

      if (
        pointerX >= x - margin &&
        pointerX <= x + width + margin &&
        pointerY >= y - margin &&
        pointerY <= y + height + margin &&
        !what.small
      )
        return what;
    }

    const box = this.plan?.boxes.find(
      (box) =>
        box.screenBox &&
        pointerX >= box.screenBox[0] - REACH.box &&
        pointerX <= box.screenBox[0] + box.screenBox[2] + REACH.box &&
        pointerY >= box.screenBox[1] - REACH.box &&
        pointerY <= box.screenBox[1] + box.screenBox[3] + REACH.box,
    );

    if (box) return { box };
    const { x, y, scale } = this.camera.eye;

    for (const link of this.plan?.links ?? [])
      for (let ratio = 0; ratio <= 1; ratio += LINK_STEP) {
        const [worldX, worldY] = link.on(ratio);

        if (Math.hypot(worldX * scale + x - pointerX, worldY * scale + y - pointerY) < REACH.link)
          return { link: link.link };
      }
  }

  private boxOf(ids: string[] = [], modules: string[] = []): Box | undefined {
    const rectangles = [
      ...ids.map((id) => this.plan!.cards.get(id)),
      ...modules.map((module) => this.plan!.at.get(module)),
    ].filter(Boolean) as Rect[];

    if (!rectangles.length) return;

    const [left, top] = [
      Math.min(...rectangles.map((rectangle) => rectangle.x)),
      Math.min(...rectangles.map((rectangle) => rectangle.y)),
    ];

    return [
      left - FRAME_MARGIN,
      top - FRAME_MARGIN,
      Math.max(...rectangles.map((rectangle) => rectangle.x + rectangle.width)) - left + 2 * FRAME_MARGIN,
      Math.max(...rectangles.map((rectangle) => rectangle.y + rectangle.height)) - top + 2 * FRAME_MARGIN,
    ];
  }

  /** Rapproche un élément s'il est caché ou trop petit pour être lu. */
  private reveal(id: string): void {
    const card = this.plan!.cards.get(id);

    if (!card) return;
    const { x, y, scale } = this.camera.eye;
    const [top, right, bottom, left] = this.padding();

    const [boxX, boxY, boxWidth, boxHeight] = [
      card.x * scale + x,
      card.y * scale + y,
      card.width * scale,
      card.height * scale,
    ];

    if (
      scale >= ZOOM.read &&
      boxX >= left &&
      boxY >= top &&
      boxX + boxWidth <= this.element.clientWidth - right &&
      boxY + boxHeight <= this.element.clientHeight - bottom
    )
      return this.later();
    const eye = this.camera.view(this.boxOf([id])!, Math.max(ZOOM.near, Math.min(scale, ZOOM.most)));

    this.camera.fly(eye);
  }

  /** Vue d'ouverture : tout, sauf si un diagramme de classes devenait illisible ; on commence alors par la classe la plus reliée. */
  private opening(): Eye {
    const all = this.camera.view(this.plan!.world, 1);

    if (!this.uml || !PHONE.matches || all.scale >= ZOOM.wholeDiagram) return all;
    const { cards, links, world } = this.plan as UmlPlan;

    const degree = (card: UmlCard) =>
      links.filter((link) => link.link.status && (link.link.from === card.id || link.link.to === card.id))
        .length + (card.classNode.status ? 0.5 : 0);

    const card = [...cards.values()].sort((first, second) => degree(second) - degree(first))[0];
    const scale = 0.56;
    const [top, right, bottom, left] = this.padding();
    const [width, height] = [this.element.clientWidth, this.element.clientHeight];

    // Au bord du dessin, on ne montre pas de vide.
    const fix = (
      current: number,
      size: number,
      worldStart: number,
      worldSize: number,
      low: number,
      high: number,
    ) => {
      const room = high - low;

      return size * scale <= room
        ? low + (room - size * scale) / 2 - worldStart * scale
        : Math.min(
            low - worldStart * scale,
            Math.max(high - worldSize * scale, low + room / 2 - current * scale),
          );
    };

    const [worldX, worldY, worldWidth, worldHeight] = world;

    return {
      scale,
      x: fix(card.x + card.width / 2, worldWidth, worldX, worldX + worldWidth, left, width - right),
      y: fix(card.y + card.height / 2, worldHeight, worldY, worldY + worldHeight, top, height - bottom),
    };
  }
}
