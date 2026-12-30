// Diagramme de classes d'une branche : les classes touchées, leurs membres et leurs relations, chacun à sa couleur.
import { KIND } from './classes.ts';
import { byId, DELTA, types, type ClassNode, type Delta, type Relation, type Status } from './data.ts';
import type { Box, Point } from '../lib/nav.ts';
import type { Dagre, LayoutGraph } from '../lib/dagre.ts';
import { projectName, type Rect } from './map.ts';
import {
  alarmed,
  arrange,
  moduleName,
  SIGN,
  touchedModules,
  touches,
  type Chosen,
  type Focus,
  type Hit,
  type Picked,
  type Pill,
  type Wide,
  type Write,
} from './delta.ts';
import { counted } from '../lib/text.ts';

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
  on: (length: number) => Point;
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

export const CLASS_GRAPH: Delta['classes'] = DELTA?.classes ?? { nodes: [], relations: [] };
export const classOf = byId(CLASS_GRAPH.nodes);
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
export const STEREO = (classNode: ClassNode): string =>
  classNode.role
    ? `«${classNode.role}»`
    : classNode.abstract && classNode.kind === 'class'
      ? '«abstraite»'
      : classNode.kind === 'class'
        ? ''
        : `«${KIND[classNode.kind] ?? classNode.kind}»`;
export const relationText = (relation: Relation): string =>
  `${SIGN[relation.status!]} ${VERBED[relation.kind]}${relation.was ? ` (${WAS[relation.was]})` : ''}`;
/** Classes touchées d'un module, ou de toute la branche. */
export const umlClasses = (only?: string): ClassNode[] =>
  CLASS_GRAPH.nodes.filter((classNode) => classNode.status && (!only || classNode.project === only));

/** Hauteurs et lignes d'une classe : en-tête, puis marques, propriétés, méthodes, et ce qui n'a pas bougé. */
export function umlCard(classNode: ClassNode, wide: Wide): UmlCard {
  const MAX = 24;
  const sections: Line[][] = [];

  for (const rows of [classNode.marks, classNode.fields, classNode.methods])
    if (rows.length) {
      const cutAt = rows.length > MAX + 1 ? MAX : rows.length;

      sections.push([
        ...rows.slice(0, cutAt),
        ...(rows.length > cutAt ? [{ text: `et ${rows.length - cutAt} de plus`, soft: true }] : []),
      ]);
    }

  const still = classNode.still;

  const rest =
    still &&
    [
      still.fields && counted(still.fields, classNode.kind === 'enum' ? 'valeur' : 'propriété'),
      still.methods && counted(still.methods, 'méthode'),
    ].filter(Boolean);

  if (rest?.length) sections.push([{ text: `${rest.join(' et ')} sans changement`, soft: true }]);
  const head = STEREO(classNode) ? HEAD_HEIGHT.stereotype : HEAD_HEIGHT.plain;

  const width = Math.min(
    CARD.most,
    Math.max(
      CARD.least,
      wide(classNode.name, WEIGHT.bold) * CARD.name + CARD.nameMargins,
      ...sections.flat().map((section) => wide(section.text, WEIGHT.regular) * CARD.row + CARD.rowMargins),
    ),
  );

  return {
    classNode: classNode,
    id: classNode.id,
    sections,
    head,
    width: width,
    height: head + sections.reduce((length, rows) => length + rows.length * ROW.height + ROW.sectionPad, 0),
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
    this.own = new Set(umlClasses(only).map((classNode) => classNode.id));
    this.relations = CLASS_GRAPH.relations.filter(
      (relation) => this.own.has(relation.from) || this.own.has(relation.to),
    );
    this.used = new Set([...this.own, ...this.relations.flatMap((relation) => [relation.from, relation.to])]);
    this.cards = CLASS_GRAPH.nodes
      .filter((classNode) => this.used.has(classNode.id))
      .map((classNode) => umlCard(classNode, this.wide));
    this.byCard = byId(this.cards);
    this.lead = new Map(this.cards.map((card) => [card.classNode.project, card.classNode.project]));
  }

  run(): UmlPlan {
    for (const relation of this.relations)
      this.lead.set(
        this.root(this.byCard.get(relation.from)!.classNode.project),
        this.root(this.byCard.get(relation.to)!.classNode.project),
      );

    const groups = Object.values(
      Object.groupBy(this.cards, (card) => this.root(card.classNode.project)),
    ) as UmlCard[][];

    const parts = groups.map((list) => {
      const ids = new Set(list.map((card) => card.id));
      const relations = this.relations.filter((relation) => ids.has(relation.from));

      return (list.length <= MOST_TOGETHER && this.best(list, relations)) || this.spread(list, relations);
    });

    arrange(parts, this.aspect, GROUPS_GAP);

    const boxes: UmlBox[] = [];

    const links: UmlLink[] = [];

    for (const drawing of parts) {
      const [deltaX, deltaY] = [drawing.x - drawing.originX, drawing.y - drawing.originY];

      landBoxes(drawing, deltaX, deltaY, boxes);

      landLinks(drawing, deltaX, deltaY, links);
    }

    const [left, top] = [
      Math.min(
        ...boxes.map((box) => box.x),
        ...links.flatMap((link) => link.points.map((point) => point[0])),
      ) - WORLD_MARGIN,
      Math.min(
        ...boxes.map((box) => box.y),
        ...links.flatMap((link) => link.points.map((point) => point[1])),
      ) - WORLD_MARGIN,
    ];

    const [right, bottom] = [
      Math.max(
        ...boxes.map((box) => box.x + box.width),
        ...links.flatMap((link) => link.points.map((point) => point[0])),
      ) + WORLD_MARGIN,
      Math.max(
        ...boxes.map((box) => box.y + box.height),
        ...links.flatMap((link) => link.points.map((point) => point[1])),
      ) + WORLD_MARGIN,
    ];

    return {
      boxes,
      links,
      at: new Map(boxes.map((box) => [box.module.id, box])),
      cards: this.byCard,
      world: [left, top, right - left, bottom - top],
    };
  }

  private root(path: string): string {
    while (this.lead.get(path) !== path) path = this.lead.get(path)!;

    return path;
  }

  // Un parent se lit au-dessus de ce qui en hérite.
  private up(relation: Relation): boolean {
    return relation.kind === 'extends' || relation.kind === 'implements';
  }

  private draw(list: UmlCard[], folder: string, mine: Relation[]): Drawing {
    const tied = new Set(mine.flatMap((relation) => [relation.from, relation.to]));
    const graph = new dagre.graphlib.Graph({ compound: true });

    graph.setGraph({ rankdir: folder, nodesep: 40, ranksep: 64, edgesep: 24, marginx: 0, marginy: 0 });
    graph.setDefaultEdgeLabel(() => ({}));
    const modules = Object.groupBy(list, (card) => card.classNode.project) as Record<string, UmlCard[]>;
    const grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[] = [];

    this.placeModules(modules, graph, tied, grids);

    this.addRelations(mine, graph);

    dagre.layout(graph);
    const place = positions(list, tied, graph, grids);

    const boxes = this.frames(modules, place);

    const links = mine.map((relation) => {
      return this.linkOf(graph, relation, place);
    });

    return bounded(boxes, links, place);
  }

  private placeModules(
    modules: Record<string, UmlCard[]>,
    graph: LayoutGraph,
    tied: Set<string>,
    grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[],
  ): void {
    for (const [otherModuleName, cards] of Object.entries(modules)) {
      graph.setNode(`m:${otherModuleName}`, {});
      const free = cards
        .filter((card) => !tied.has(card.id))
        .sort((first, second) => second.height - first.height);
      // Le nom du module réserve sa place : sa plus large classe compte pour lui.
      const need =
        this.wide(moduleName(otherModuleName), WEIGHT.heavy) * MODULE_NAME.size +
        MODULE_NAME.margins -
        2 * PAD;
      const big = cards
        .filter((card) => tied.has(card.id))
        .sort((first, second) => second.width - first.width)[0];

      for (const card of cards)
        if (tied.has(card.id)) {
          graph.setNode(card.id, {
            width: card === big ? Math.max(card.width, need) : card.width,
            height: card.height,
          });
          graph.setParent(card.id, `m:${otherModuleName}`);
        }

      if (free.length) {
        this.placeFree(free, otherModuleName, grids, graph);
      }
    }
  }

  private frames(modules: Record<string, UmlCard[]>, place: Map<string, Point>): UmlBox[] {
    const boxes = Object.entries(modules).map(([otherModuleName, cards]) => {
      let left = Math.min(...cards.map((card) => place.get(card.id)![0])) - PAD;
      const top = Math.min(...cards.map((card) => place.get(card.id)![1])) - HEAD;
      const width = Math.max(...cards.map((card) => place.get(card.id)![0] + card.width)) + PAD - left;
      const more =
        this.wide(moduleName(otherModuleName), WEIGHT.heavy) * MODULE_NAME.size + MODULE_NAME.margins - width;
      const tight = left;

      if (more > 0) left -= more / 2;

      return {
        module: touchedModules.get(otherModuleName) ?? {
          id: otherModuleName,
          name: projectName(otherModuleName),
        },
        cards: cards,
        x: left,
        y: top,
        least: width + tight - left,
        width: Math.max(
          width,
          this.wide(moduleName(otherModuleName), WEIGHT.heavy) * MODULE_NAME.size + MODULE_NAME.margins,
        ),
        height: Math.max(...cards.map((card) => place.get(card.id)![1] + card.height)) + PAD - top,
      } as UmlBox;
    });

    // Un nom de module trop long élargit son cadre, jusqu'à celui d'à côté.
    for (const box of boxes)
      for (const otherBox of boxes)
        if (
          otherBox !== box &&
          otherBox.x > box.x &&
          otherBox.y < box.y + box.height &&
          box.y < otherBox.y + otherBox.height
        )
          box.width = Math.max(box.least, Math.min(box.width, otherBox.x - box.x - NAMES_GAP));

    return boxes;
  }

  private placeFree(
    free: UmlCard[],
    moduleName: string,
    grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[],
    graph: LayoutGraph,
  ): void {
    const cardWidth = Math.max(...free.map((card) => card.width));
    const tall = free.reduce((still, card) => still + card.height + GAP, 0);

    const columns = Math.max(
      1,
      Math.min(free.length, Math.round(Math.sqrt((tall * this.aspect) / (cardWidth + GAP)))),
    );

    const values: number[] = Array(columns).fill(0);

    const at = free.map((card): [UmlCard, number, number] => {
      const index = values.indexOf(Math.min(...values));
      const placed: [UmlCard, number, number] = [card, index * (cardWidth + GAP), values[index]];

      values[index] += card.height + GAP;

      return placed;
    });

    const box = {
      id: `g:${moduleName}`,
      at,
      width: columns * (cardWidth + GAP) - GAP,
      height: Math.max(...values) - GAP,
    };

    grids.push(box);
    graph.setNode(box.id, { width: box.width, height: box.height });
    graph.setParent(box.id, `m:${moduleName}`);
  }

  private linkOf(graph: LayoutGraph, relation: Relation, place: Map<string, Point>): UmlLink {
    const route = graph.edge(
      ...((this.up(relation) ? [relation.to, relation.from] : [relation.from, relation.to]) as [
        string,
        string,
      ]),
    );
    const points = route.points.map((position): Point => [position.x, position.y]);

    if (this.up(relation)) points.reverse();

    // La place réservée peut dépasser la classe : le trait va jusqu'à son bord.
    const touch = (id: string, [x, y]: Point): Point => {
      const [otherX, otherY] = place.get(id)!;
      const card = this.byCard.get(id)!;

      return [
        Math.min(otherX + card.width, Math.max(otherX, x)),
        Math.min(otherY + card.height, Math.max(otherY, y)),
      ];
    };

    points[0] = touch(relation.from, points[0]);
    points[points.length - 1] = touch(relation.to, points.at(-1)!);

    return {
      link: relation,
      points: points,
      at: relation.status ? [route.x, route.y] : undefined,
    } as UmlLink;
  }

  private addRelations(mine: Relation[], graph: LayoutGraph): void {
    for (const relation of mine) {
      const width = relation.status
        ? this.wide(relationText(relation), WEIGHT.bold) * LINK_LABEL.size + LINK_LABEL.margins
        : 0;

      graph.setEdge(
        ...((this.up(relation) ? [relation.to, relation.from] : [relation.from, relation.to]) as [
          string,
          string,
        ]),
        {
          width: width,
          height: width ? LINK_LABEL.height : 0,
          labelpos: 'c',
        },
      );
    }
  }

  private fits(drawing: Drawing): number {
    return Math.min(this.aspect / drawing.width, 1 / drawing.height);
  }

  // dagre refuse de rares dessins : on s'en passe alors, sans perdre de relation.
  private best(list: UmlCard[], relations: Relation[]): Drawing | undefined {
    return (relations.length ? ['TB', 'LR'] : ['TB'])
      .flatMap((direction) => {
        try {
          return [this.draw(list, direction, relations)];
        } catch {
          return [];
        }
      })
      .sort((first, second) => this.fits(second) - this.fits(first))[0];
  }

  /** Beaucoup de classes : chaque module se dessine seul, et les relations entre modules vont tout droit. */
  private spread(list: UmlCard[], relations: Relation[]): Drawing {
    const far: Relation[] = [];

    const subtypes = Object.entries(
      Object.groupBy(list, (card) => card.classNode.project) as Record<string, UmlCard[]>,
    ).map(([module, cards]) => {
      const inner = relations.filter(
        (relation) =>
          this.byCard.get(relation.from)!.classNode.project === module &&
          this.byCard.get(relation.to)!.classNode.project === module,
      );

      const drawing = this.best(cards, inner);

      if (!drawing) far.push(...inner);

      return Object.assign(drawing ?? this.draw(cards, 'TB', []), { module });
    });

    const home = (id: string) => this.byCard.get(id)!.classNode.project;

    far.push(...relations.filter((relation) => home(relation.from) !== home(relation.to)));

    arrange(
      subtypes,
      this.aspect,
      MODULES_GAP,
      far.map((relation) => [home(relation.from), home(relation.to)]),
      (drawing) => drawing.module,
    );

    const place = new Map<string, Point>();
    const boxes: UmlBox[] = [];
    const links: UmlLink[] = [];

    shifted(subtypes, place, boxes, links);

    this.straightLinks(place, far, links);

    const [left, top] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];

    return {
      boxes,
      links,
      place,
      originX: left,
      originY: top,
      width: Math.max(...boxes.map((box) => box.x + box.width)) - left,
      height: Math.max(...boxes.map((box) => box.y + box.height)) - top,
    } as Drawing;
  }

  private straightLinks(place: Map<string, Point>, far: Relation[], links: UmlLink[]): void {
    const rim = (card: UmlCard, to: Point): Point => {
      const [x, y] = place.get(card.id)!;
      const [middleX, middleY] = [x + card.width / 2, y + card.height / 2];
      const [directionX, directionY] = [to[0] - middleX, to[1] - middleY];

      const factor = Math.min(
        directionX ? card.width / 2 / Math.abs(directionX) : Infinity,
        directionY ? card.height / 2 / Math.abs(directionY) : Infinity,
        1,
      );

      return [middleX + directionX * factor, middleY + directionY * factor];
    };

    const heart = (card: UmlCard): Point => {
      const [x, y] = place.get(card.id)!;

      return [x + card.width / 2, y + card.height / 2];
    };

    for (const relation of far) {
      const [card, otherCard] = [this.byCard.get(relation.from)!, this.byCard.get(relation.to)!];
      const [point, otherPoint] = [rim(card, heart(otherCard)), rim(otherCard, heart(card))];

      links.push({
        link: relation,
        points: [point, otherPoint],
        at: relation.status ? [(point[0] + otherPoint[0]) / 2, (point[1] + otherPoint[1]) / 2] : undefined,
        far: far.length > CROWD,
      } as UmlLink);
    }
  }
}

function landLinks(drawing: Drawing, deltaX: number, deltaY: number, links: UmlLink[]): void {
  for (const link of drawing.links) {
    link.points = link.points.map(([x, y]): Point => [x + deltaX, y + deltaY]);
    if (link.at) link.at = [link.at[0] + deltaX, link.at[1] + deltaY];
    const length = link.points
      .slice(1)
      .map((point, index) => Math.hypot(point[0] - link.points[index][0], point[1] - link.points[index][1]));
    const sum = length.reduce((total, length) => total + length, 0);

    link.on = (ratio: number) => {
      let distance = ratio * sum;
      let index = 0;

      while (index < length.length - 1 && distance > length[index]) distance -= length[index++];
      const [point, otherPoint] = [link.points[index], link.points[index + 1]];
      const factor = length[index] ? Math.min(1, distance / length[index]) : 0;

      return [point[0] + (otherPoint[0] - point[0]) * factor, point[1] + (otherPoint[1] - point[1]) * factor];
    };

    links.push(link);
  }
}

function shifted(
  subtypes: (Drawing & { module: string })[],
  place: Map<string, Point>,
  boxes: UmlBox[],
  links: UmlLink[],
): void {
  for (const still of subtypes) {
    const [deltaX, deltaY] = [still.x - still.originX, still.y - still.originY];

    for (const [id, [x, y]] of still.place) place.set(id, [x + deltaX, y + deltaY]);
    for (const box of still.boxes) boxes.push(Object.assign(box, { x: box.x + deltaX, y: box.y + deltaY }));
    for (const link of still.links)
      links.push({
        ...link,
        points: link.points.map(([x, y]): Point => [x + deltaX, y + deltaY]),
        at: link.at && [link.at[0] + deltaX, link.at[1] + deltaY],
      });
  }
}

function bounded(boxes: UmlBox[], links: UmlLink[], place: Map<string, Point>): Drawing {
  const all = [
    ...boxes.flatMap((box) => [
      [box.x, box.y],
      [box.x + box.width, box.y + box.height],
    ]),
    ...links.flatMap((link) => link.points),
  ];

  const [x, y] = [0, 1].map((index) => Math.min(...all.map((values) => values[index])));

  return {
    boxes,
    links,
    place,
    originX: x,
    originY: y,
    width: Math.max(...all.map((values) => values[0])) - x,
    height: Math.max(...all.map((values) => values[1])) - y,
  } as Drawing;
}

function positions(
  list: UmlCard[],
  tied: Set<string>,
  graph: LayoutGraph,
  grids: { id: string; at: [UmlCard, number, number][]; width: number; height: number }[],
): Map<string, Point> {
  const place = new Map<string, Point>();

  for (const card of list)
    if (tied.has(card.id)) {
      const position = graph.node(card.id);

      place.set(card.id, [position.x - card.width / 2, position.y - card.height / 2]);
    }

  for (const grid of grids) {
    const position = graph.node(grid.id);

    for (const [card, x, y] of grid.at)
      place.set(card.id, [position.x - grid.width / 2 + x, position.y - grid.height / 2 + y]);
  }

  return place;
}

function landBoxes(drawing: Drawing, deltaX: number, deltaY: number, boxes: UmlBox[]): void {
  for (const box of drawing.boxes) {
    box.x += deltaX;
    box.y += deltaY;

    for (const card of box.cards) {
      const [x, y] = drawing.place.get(card.id)!;

      card.x = x + deltaX;
      card.y = y + deltaY;
      card.picked = touches.get(card.id) ?? types.get(card.id) ?? card.classNode;
    }

    boxes.push(box);
  }
}

/** La surface, ses outils et son état du moment (voir deltaMap). */
export interface UmlScene {
  pen: CanvasRenderingContext2D;
  toScreen: (x: number, y: number) => Point;
  scale: number;
  colors: Record<string, string>;
  tone: (still?: string) => string;
  off: (x: number, y: number, width: number, height: number) => boolean;
  text: Write;
  wide: Wide;
  rect: (x: number, y: number, width: number, height: number, radius: number) => void;
  pill: Pill;
  plan: UmlPlan;
  shown: Set<string>;
  chosen: Chosen;
  hits: Hit[];
  focus?: Focus;
}

/** Dessin d'une image. */
export function umlPaint(scene: UmlScene): void {
  return new UmlPainter(scene).run();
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
  private readonly tone: (still?: string) => string;
  private readonly off: (x: number, y: number, width: number, height: number) => boolean;
  private readonly text: Write;
  private readonly wide: Wide;
  private readonly rect: (x: number, y: number, width: number, height: number, radius: number) => void;
  private readonly pill: Pill;
  private readonly plan: UmlPlan;
  private readonly shown: Set<string>;
  private readonly chosen: Chosen;
  private readonly hits: Hit[];
  private readonly focus: Focus | undefined;
  private readonly tiny: boolean;

  constructor(scene: UmlScene) {
    this.pen = scene.pen;
    this.toScreen = scene.toScreen;
    this.scale = scene.scale;
    this.colors = scene.colors;
    this.tone = scene.tone;
    this.off = scene.off;
    this.text = scene.text;
    this.wide = scene.wide;
    this.rect = scene.rect;
    this.pill = scene.pill;
    this.plan = scene.plan;
    this.shown = scene.shown;
    this.chosen = scene.chosen;
    this.hits = scene.hits;
    this.focus = scene.focus;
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
    for (const box of this.plan.boxes) {
      const [boxX, boxY] = this.toScreen(box.x, box.y);
      const [boxWidth, boxHeight] = [box.width * this.scale, box.height * this.scale];

      box.screenBox = [boxX, boxY, boxWidth, boxHeight];

      box.on =
        (!this.focus || this.focus.modules.has(box.module.id)) &&
        box.cards.some((card) => this.seen(card.classNode.status));

      if (this.off(boxX, boxY, boxWidth, boxHeight)) continue;
      const status = box.module.status;

      this.pen.globalAlpha = box.on ? 1 : ALPHA.unlitBox;
      this.rect(
        boxX,
        boxY,
        boxWidth,
        boxHeight,
        Math.min(BOX.radius, BOX.radius * this.scale + BOX.leastRadius),
      );
      this.pen.fillStyle = this.colors.bg;
      this.pen.fill();
      this.pen.globalAlpha *= ALPHA.boxTint;
      this.pen.fillStyle = this.colors.panel;
      this.pen.fill();
      this.pen.globalAlpha = box.on ? 1 : ALPHA.unlitBox;
      this.pen.strokeStyle = box.module.id === this.chosen ? this.colors.ink : this.colors.road;
      this.pen.lineWidth = box.module.id === this.chosen ? BOX.chosen : BOX.border;
      this.pen.stroke();

      if (!this.tiny) {
        this.boxTitle({ status: status, boxX: boxX, boxY: boxY, box: box, boxWidth: boxWidth });
      }
    }
  }

  private boxTitle({
    status: status,
    boxX: boxX,
    boxY: boxY,
    box: box,
    boxWidth: boxWidth,
  }: BoxTitleInput): void {
    const size = Math.max(TITLE.size * this.scale, TITLE.least);
    const prefix = status && status !== 'modifié' ? `${SIGN[status]} ` : '';
    const prefixWidth = this.wide(prefix, WEIGHT.heavy) * size;

    this.text(
      prefix,
      boxX + TITLE.left * this.scale,
      boxY + TITLE.y * this.scale + size * BASELINE,
      size,
      WEIGHT.heavy,
      this.tone(status),
    );

    this.text(
      box.module.name,
      boxX + TITLE.left * this.scale + prefixWidth,
      boxY + TITLE.y * this.scale + size * BASELINE,
      size,
      WEIGHT.bold,
      this.colors.soft,
      boxWidth - TITLE.margins * this.scale - prefixWidth,
    );
  }

  private drawLinks(): void {
    // Traits : les relations de la classe choisie ressortent, les autres s'estompent.
    const one = typeof this.chosen === 'string' && this.plan.cards.has(this.chosen) ? this.chosen : undefined;

    for (const link of this.plan.links) {
      const relation = link.link;
      const mine = !one || relation.from === one || relation.to === one;

      const lit =
        !this.focus ||
        !this.focus.ids.size ||
        (this.focus.ids.has(relation.from) && this.focus.ids.has(relation.to));

      link.alpha = !this.seen(relation.status)
        ? ALPHA.filtered
        : mine && lit
          ? link.far && !one && !this.focus
            ? ALPHA.farLink
            : relation.status
              ? 1
              : ALPHA.plainLink
          : ALPHA.unlitLink;

      this.pen.globalAlpha = link.alpha;
      const points = link.points.map((point) => this.toScreen(...point));

      if (
        this.off(
          Math.min(...points.map((point) => point[0])),
          Math.min(...points.map((point) => point[1])),
          Math.max(...points.map((point) => point[0])) - Math.min(...points.map((point) => point[0])) + 1,
          Math.max(...points.map((point) => point[1])) - Math.min(...points.map((point) => point[1])) + 1,
        )
      )
        continue;
      const [point, beforeLast] = [points.at(-1)!, points.at(-2)!];
      const angle = Math.atan2(point[1] - beforeLast[1], point[0] - beforeLast[0]);
      const tip = Math.max(ARROW.least, ARROW.size * Math.min(1, this.scale));
      const up = relation.kind === 'extends' || relation.kind === 'implements';
      const back: Point = up ? [point[0] - Math.cos(angle) * tip, point[1] - Math.sin(angle) * tip] : point;

      this.pen.strokeStyle = relation.status ? this.tone(relation.status) : this.colors.soft;
      this.pen.lineWidth = (relation.status ? LINK.changed : LINK.plain) + (relation === this.chosen ? 2 : 0);
      this.pen.setLineDash(relation.kind === 'extends' || relation.kind === 'holds' ? [] : DASHES);
      this.trace(points, back);
      this.pen.setLineDash([]);

      this.arrowHead(point, angle, tip, up);
    }
  }

  private arrowHead(point: Point, angle: number, tip: number, up: boolean): void {
    const wing = (still: number): Point => [
      point[0] - Math.cos(angle + still * ARROW.angle) * tip * ARROW.wing,
      point[1] - Math.sin(angle + still * ARROW.angle) * tip * ARROW.wing,
    ];

    this.pen.beginPath();
    this.pen.moveTo(...wing(-1));
    this.pen.lineTo(...point);
    this.pen.lineTo(...wing(1));

    if (up) {
      this.pen.closePath();
      this.pen.fillStyle = this.colors.bg;
      this.pen.fill();
    }

    this.pen.stroke();
  }

  private trace(points: Point[], back: Point): void {
    this.pen.beginPath();
    this.pen.moveTo(...points[0]);

    for (let index = 1; index < points.length - 1; index++) {
      const point: Point =
        index === points.length - 2
          ? back
          : [(points[index][0] + points[index + 1][0]) / 2, (points[index][1] + points[index + 1][1]) / 2];

      this.pen.quadraticCurveTo(...points[index], ...point);
    }

    if (points.length === 2) this.pen.lineTo(...back);
    this.pen.stroke();
  }

  private drawCards(): void {
    for (const box of this.plan.boxes)
      for (const card of box.cards) {
        const [cardX, cardY] = this.toScreen(card.x, card.y);
        const [cardWidth, cardHeight] = [card.width * this.scale, card.height * this.scale];

        if (this.off(cardX, cardY, cardWidth, cardHeight)) continue;
        const status = card.classNode.status;
        const color = status ? this.tone(status) : this.colors.soft;

        this.pen.globalAlpha = !this.seen(status)
          ? ALPHA.filtered
          : !this.focus || this.focus.ids.has(card.id) || (this.focus.all && box.on)
            ? 1
            : ALPHA.unlitCard;

        const alpha = this.pen.globalAlpha;
        const rank = Math.min(CARD.radius, CARD.radius * this.scale + 1);

        this.rect(cardX, cardY, cardWidth, cardHeight, rank);
        this.pen.fillStyle = this.tiny && status ? color : this.colors.panel;
        this.pen.fill();

        if (!this.tiny) {
          this.cardBody({
            status: status,
            alpha,
            color,
            cardX: cardX,
            cardY: cardY,
            cardWidth: cardWidth,
            card: card,
            cardHeight: cardHeight,
            radius: rank,
          });
        }

        if (card.id === this.chosen) {
          this.ring({
            cardX: cardX,
            cardY: cardY,
            cardWidth: cardWidth,
            cardHeight: cardHeight,
            radius: rank,
          });
        }

        if (alarmed.has(card.id) && this.scale > ZOOM.alarm) {
          this.alarm(cardX, cardWidth, cardY);
        }

        if (alpha > ALPHA.clickable)
          this.hits.push({
            box: [cardX, cardY, cardWidth, cardHeight],
            picked: card.picked,
            small: cardWidth < LEAST_TARGET.width || cardHeight < LEAST_TARGET.height,
          });
      }
  }

  private cardBody({
    status: status,
    alpha,
    color,
    cardX: cardX,
    cardY: cardY,
    cardWidth: cardWidth,
    card: card,
    cardHeight: cardHeight,
    radius: rank,
  }: CardBodyInput): void {
    if (status) {
      this.headband({ alpha, color, cardX: cardX, cardY: cardY, cardWidth: cardWidth, card: card });
    }

    this.rect(cardX, cardY, cardWidth, cardHeight, rank);
    this.pen.strokeStyle = color;
    this.pen.lineWidth = status ? CARD.border : CARD.plainBorder;
    if (!status) this.pen.setLineDash(PLAIN_DASHES);
    this.pen.stroke();
    this.pen.setLineDash([]);
    const fine = MEMBER.text * this.scale >= LEAST_READABLE;
    const size = Math.max(CARD.name * this.scale, CARD.leastName);
    const secondStereotype = STEREO(card.classNode);
    const still = status ? `${SIGN[status]} ` : '';
    const prefixWidth = this.wide(still, WEIGHT.heavy) * size;

    const room =
      cardWidth -
      NAME_ROW.margins * this.scale -
      (alarmed.has(card.id) && fine ? NAME_ROW.alarm * this.scale : 0);

    const nameWidth = Math.min(room, prefixWidth + this.wide(card.classNode.name, WEIGHT.bold) * size);
    const x = cardX + (cardWidth - nameWidth) / 2;

    const base = fine
      ? cardY + (secondStereotype ? NAME_ROW.belowStereotypeY : NAME_ROW.y) * this.scale
      : cardY + Math.min(cardHeight / 2, NAME_ROW.alone * this.scale) + size * BASELINE;

    if (fine && secondStereotype)
      this.text(
        secondStereotype,
        cardX + (cardWidth - this.wide(secondStereotype, WEIGHT.regular) * STEREOTYPE.size * this.scale) / 2,
        cardY + STEREOTYPE.y * this.scale,
        STEREOTYPE.size * this.scale,
        WEIGHT.regular,
        this.colors.soft,
      );
    this.text(still, x, base, size, WEIGHT.heavy, color);

    this.text(
      card.classNode.name,
      x + prefixWidth,
      base,
      size,
      WEIGHT.bold,
      status ? this.colors.ink : this.colors.soft,
      nameWidth - prefixWidth + 1,
    );

    if (fine) {
      this.sections({ cardY: cardY, card: card, cardX: cardX, cardWidth: cardWidth, alpha });
    }
  }

  private sections({
    cardY: cardY,
    card: card,
    cardX: cardX,
    cardWidth: cardWidth,
    alpha,
  }: SectionsInput): void {
    let y = cardY + card.head * this.scale;

    for (const rows of card.sections) {
      this.pen.beginPath();
      this.pen.moveTo(cardX, y);
      this.pen.lineTo(cardX + cardWidth, y);
      this.pen.strokeStyle = this.colors.line;
      this.pen.lineWidth = 1;
      this.pen.stroke();

      rows.forEach((row, index) => {
        this.memberRow({ y, index: index, row, alpha, cardX: cardX, cardWidth: cardWidth });
      });

      y += (rows.length * ROW.height + ROW.sectionPad) * this.scale;
    }
  }

  private memberRow({
    y,
    index: index,
    row,
    alpha,
    cardX: cardX,
    cardWidth: cardWidth,
  }: MemberRowInput): void {
    const by = y + (ROW.top + index * ROW.height) * this.scale;

    if (row.status) {
      this.pen.globalAlpha = alpha * MEMBER.tint;
      this.pen.fillStyle = this.tone(row.status);
      this.pen.fillRect(cardX + ROW.inset, by, cardWidth - 2 * ROW.inset, ROW.height * this.scale);
      this.pen.globalAlpha = alpha;

      this.text(
        SIGN[row.status],
        cardX + MEMBER.signLeft * this.scale,
        by + MEMBER.baseline * this.scale,
        MEMBER.baseline * this.scale,
        WEIGHT.heavy,
        this.tone(row.status),
      );
    }

    this.text(
      row.text,
      cardX + (row.soft ? MEMBER.softLeft : MEMBER.left) * this.scale,
      by + MEMBER.baseline * this.scale,
      (row.soft ? MEMBER.softText : MEMBER.text) * this.scale,
      WEIGHT.regular,
      row.soft ? this.colors.soft : this.colors.ink,
      cardWidth - (row.soft ? MEMBER.softMargins : MEMBER.margins) * this.scale,
    );

    if (row.status === 'retiré') {
      this.pen.fillStyle = this.tone('retiré');

      this.pen.fillRect(
        cardX + MEMBER.left * this.scale,
        by + MEMBER.strikeY * this.scale,
        Math.min(
          cardWidth - MEMBER.margins * this.scale,
          this.wide(row.text, WEIGHT.regular) * MEMBER.text * this.scale,
        ),
        Math.max(1, MEMBER.strike * this.scale),
      );
    }
  }

  private alarm(centerX: number, cardWidth: number, centerY: number): void {
    const radius = Math.max(ALARM.leastRadius, ALARM.radius * this.scale);
    const [alarmX, alarmY] = [
      centerX + cardWidth - radius - ALARM.gap * this.scale,
      centerY + radius + ALARM.gap * this.scale,
    ];

    this.pen.beginPath();
    this.pen.arc(alarmX, alarmY, radius, 0, FULL_CIRCLE);
    this.pen.fillStyle = this.colors.ink;
    this.pen.fill();
    this.pen.textAlign = 'center';
    this.text(
      '!',
      alarmX,
      alarmY + radius * ALARM.markY,
      radius * ALARM.markSize,
      WEIGHT.heavy,
      this.colors.bg,
    );
    this.pen.textAlign = 'left';
  }

  private headband({
    alpha,
    color,
    cardX: cardX,
    cardY: cardY,
    cardWidth: cardWidth,
    card: card,
  }: HeadbandInput): void {
    this.pen.save();
    this.pen.clip();
    this.pen.globalAlpha = alpha * CARD.tint;
    this.pen.fillStyle = color;
    this.pen.fillRect(cardX, cardY, cardWidth, card.head * this.scale);
    this.pen.restore();
    this.pen.globalAlpha = alpha;
  }

  private ring({
    cardX: cardX,
    cardY: cardY,
    cardWidth: cardWidth,
    cardHeight: cardHeight,
    radius: rank,
  }: RingInput): void {
    this.rect(
      cardX - RING.gap,
      cardY - RING.gap,
      cardWidth + 2 * RING.gap,
      cardHeight + 2 * RING.gap,
      rank + RING.radius,
    );
    this.pen.strokeStyle = this.colors.ink;
    this.pen.lineWidth = 3;
    this.pen.stroke();
  }

  private drawLabels(): void {
    if (this.tiny)
      for (const box of this.plan.boxes.length < 2
        ? []
        : [...this.plan.boxes].sort(
            (box, otherBox) =>
              Number(otherBox.on) - Number(box.on) || otherBox.cards.length - box.cards.length,
          )) {
        const [boxX, boxY, boxWidth, boxHeight] = box.screenBox!;

        this.pen.globalAlpha = box.on ? 1 : ALPHA.unlitName;
        const cardX = boxX + boxWidth / 2;

        this.pill(
          box.module.name.length > MOST_NAME
            ? `${box.module.name.slice(0, MOST_NAME - 1)}…`
            : box.module.name,
          [
            [cardX, boxY + boxHeight / 2],
            [cardX, boxY],
            [cardX, boxY + boxHeight],
          ],
          this.colors.panel,
          this.colors.ink,
          box.module.status ? this.tone(box.module.status) : this.colors.road,
        );
      }
    else
      for (const link of this.plan.links) {
        if (!link.at || link.alpha < 0.5) continue;
        const point = this.toScreen(...link.at);

        this.pen.globalAlpha = 1;

        const box = this.pill(
          this.scale > 0.5 ? relationText(link.link) : SIGN[link.link.status!],
          this.scale < ZOOM.labelSpots
            ? []
            : [point, ...LABEL_SPOTS.map((ratio) => this.toScreen(...link.on(ratio)))],
          this.tone(link.link.status),
          this.colors.bg,
        );

        if (box) this.hits.push({ box, link: link.link });
      }
  }

  private seen(still?: string): boolean {
    return !still || this.shown.has(still);
  }
}
