// Carte du dépôt : un bloc par module, un plateau par système. Même plan au sol pour les deux affichages.
import { svg, type SvgChild } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Pad, type Point, type Camera } from '../lib/nav.ts';
import { counted, unique } from '../lib/text.ts';
import { byId, nice, projects, REVIEW, SEVERITIES, VIEW } from './data.ts';
import { router } from './router.ts';

import { EPSILON } from './ink.ts';

/** Au-delà, les liens ne se tracent qu'à la demande. */
const MOST_MODULES = 14;
const MOST_FLOW_TEXT = 30;
/** Plan au sol : un plateau de trois modules tient sur une ligne ; au-delà, il est un peu plus large que haut. */
const ONE_ROW = 3;
const SQUARE = 4;
const TRAY_STRETCH = 1.3;
/** On essaie tous les ordres de plateaux jusqu'à cinq : cela fait déjà 120 plans. */
const MOST_ORDERED_TRAYS = 5;
const MOST_SWAP_ROUNDS = 12;
/** Un lien deux fois plus long coûte plus du double. */
const LENGTH_POWER = 1.3;
/** Ce que coûte un plan : son étendue, une forme trop haute, des liens longs, des tours devant. */
const PRICE = { extent: 3, shape: 1.5, idealShape: 1.25, ties: 0.35, depth: 4 };
/** Étiquettes : chaque place de repli coûte un peu, et on garde de l'air autour. */
const FALLBACK_COST = 40;
const LABEL_AIR = 5;
/** Angle de la vue en relief : 30°. */
const RELIEF_ANGLE = Math.PI / 6;
/** Le nom d'un bloc vu du dessus : ses tailles, et la marge gardée sur une ou deux lignes. */
const BLOCK_NAME = { size: 21, least: 13, leastTwoLines: 11, margins: 16, twoLinesMargins: 12 };
const DEFAULT_CUT = 20;
/** Mesures de chaque vue : pas de la grille, blocs, plateaux, rues, marge du dessin. */
const RELIEF = { stepX: 190, stepY: 190, block: 87, inset: 6, street: 9.5, margin: 24, trayName: 0.88 };

const ABOVE = {
  stepX: 252,
  stepY: 168,
  blockWidth: 180,
  blockHeight: 78,
  drop: 14,
  inset: 10,
  street: 10,
  margin: 16,
  trayName: 19,
  label: 18,
};

/** Taille des textes : la largeur de la carte divisée par un nombre de signes, dans des bornes. */
const TEXT_SIZE = { least: 21, most: 44, perPhone: 46, perScreen: 58 };
const GROUND = { side: 70, top: 60 };
const LEAST_ZOOM = 0.7;
/** Étiquette posée à côté d'un bloc vu du dessus. */
const BESIDE = { under: 22, over: 14, shift: 50, margins: 27, askGap: 28 };
const FLAT_ASK = { x: 50, foot: 20, head: 4, center: 36, radius: 15, textY: 43 };

/** Point d'interrogation planté sur un toit : sa tige, son disque, la place qu'il prend. */
const ROOF_ASK = {
  stem: 34,
  center: 50,
  radius: 17,
  textY: 43,
  half: 18,
  top: 68,
  width: 40,
  height: 60,
  air: 70,
};

const RING = { left: 34, right: 22, down: 5, up: 13 };
/** Étiquette d'un signe : sa taille en part du texte, ses marges, sa hauteur. */
const LABEL = { size: 0.84, margins: 1.5, signMargins: 1.3, height: 1.85, baseline: 0.35 };
const ASK_LABEL = { side: 24, above: 90 };

const SIGN_SPOTS: Point[] = [
  [0, -46],
  [40, -40],
  [-40, -40],
  [0, -70],
  [90, -10],
  [-90, -10],
];

const NAME_SPOTS: { near: Point[]; far: Point[] } = {
  near: [
    [0, 0],
    [-34, -6],
    [34, -6],
    [0, 10],
  ],
  far: [
    [-60, -16],
    [60, -16],
  ],
};

const NAME_GAP = 8;
/** Hauteur d'un nom, avec ou sans l'état du module en dessous, en part de la taille du texte. */
const NAME = { height: 1.2, withStatus: 1.95, statusY: 1.88, statusSize: 0.78 };
/** Où poser l'étiquette d'une passerelle ou d'une rue : le long du trait, puis au-dessus, dessus, dessous. */
const BRIDGE_STEPS = [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8];
const STREET_STEPS = [0.5, 0.35, 0.65];

const BRIDGE_SPOTS: Point[] = [
  [0, -22],
  [0, 4],
  [0, 26],
];

const STREET_LABEL_GAP = 46;
/** Ce que coûte le fait de cacher un nom, un bloc, une passerelle, une étiquette. */
const HIDING = { name: 5, tower: 2.2, block: 6, bridge: 3, ask: 9, label: 7 };
const TRAY = { thickness: 16, shadow: 8, radius: 14 };

/** Nom d'un plateau : autour de lui en relief, dans son coin vu du dessus. */
const TRAY_NAME = {
  height: 1.3,
  under: 44,
  sideGap: 12,
  side: 40,
  farUnder: 74,
  nearCorner: 0.15,
  cornerY: 34,
  left: 20,
  top: 14,
  padX: 10,
  padY: 6,
};

/** Avec ce facteur, `t × (1 − t)` vaut 1 au milieu de la passerelle. */
const ARCH = 4;
/** Passerelle : sa hauteur grandit avec sa longueur ; les suivantes du même couple passent plus haut. */
const BRIDGE = { rise: 34, perLength: 0.17, next: 42, broken: 1.35, faulty: 0.8, steps: 24 };
const BRIDGE_CLEAR = { from: 0.12, to: 0.88, half: 8 };

/** Une passerelle rompue : ce qu'il en reste, et où tombent ses débris. */
const BROKEN_ENDS = [
  [0, 0.4],
  [0.62, 1],
];

const DEBRIS = { at: 0.51, fall: 52 };
const FRAME = { side: 70, top: 60, bottom: 90, least: 520 };
const TOWER = { shadow: 0.42, mostShadow: 38, slant: 0.1, airX: 14, airY: 10 };

const FLAT_BLOCK = {
  shadow: 4,
  changedShadow: 9,
  nameY: 46,
  nameAboveStatusY: 35,
  twoLinesUp: 9,
  secondY: 55,
  secondAboveStatusY: 42,
  statusY: 58,
  statusUnderTwoY: 64,
  statusSize: 16,
};

const ARROW = { tip: 4, length: 1.5, gap: 6, street: 9, bridge: 10 };
const HALF_TURN = 180;
/** Temps donné au tracé des liens à chaque image, en millisecondes. */
const DRAW_BUDGET = 9;
const HOVER_DELAY = 90;

const NAME_SEPARATOR = /::|[./]/;
const QUOTED_NAME = /« ([^»]+) »/;
const WORD_BREAK = /[-/. ]/g;

export const code = VIEW.projects.filter((project) => project.files);
export const networks = VIEW.links.filter((link) => link.kind !== 'library' && link.from !== link.to);
export const systems = byId(VIEW.systems);
export const systemOf = new Map(
  VIEW.systems.flatMap((system) => system.modules.map((module) => [module, system.id])),
);
export const projectName = (id: string): string => projects.get(id)?.name ?? id;
export const touched = new Set(
  REVIEW ? REVIEW.delta.modules.filter((module) => module.status).map((module) => module.id) : [],
);
export const statusOf = (id: string): string | undefined =>
  REVIEW ? (projects.get(id)?.status ?? (touched.has(id) ? 'modifié' : undefined)) : undefined;
export const LARGE = code.length > MOST_MODULES;
export const last = (text: string): string => text.split(NAME_SEPARATOR).filter(Boolean).pop() ?? text;

export const stackOf = (ids: string[]): string => {
  const foundProjects = ids.map((id) => projects.get(id)!);

  return unique([
    ...foundProjects.flatMap((project) => project.langs),
    ...foundProjects
      .map((project) => (project.nx ? 'nx' : project.build))
      .filter((build) => build !== 'aucun'),
  ])
    .map(nice)
    .join(', ');
};

// ---------------------------------------------------------------- Ce que la carte montre
export const REFERENCE_RULES: Record<string, string> = {
  'FRONTIERE-NX': 'interdit par Nx',
  'REGLE-INTERDITE': 'interdit',
  'CYCLE-MODULES': 'cycle',
  'REF-NON-DECLAREE': 'non déclarée',
  'REF-INUTILISEE': 'inutile',
  'COUCHE-INVERSEE': 'couche inversée',
  'NOUVELLE-DEPENDANCE': 'nouvelle',
};
/** Un signe posé sur un module (`at`), ou tendu entre deux (`from`, `to`). `f` : rang du constat. */
export type Mark = { finding: number; text: string } & (
  | { kind: 'pill' | 'ask' | 'ring'; at: string; from?: undefined; to?: undefined }
  | { kind: 'broken' | 'ref' | 'net'; from: string; to: string; at?: undefined }
);

/** Une interface retirée alors que des modules s'en servent : un lien coupé par module. */
function brokenMarks(index: number, moduleIds: string[]): Mark[] {
  const gone = REVIEW!.interfaces.filter(
    (change) => change.status === 'supprimée' && change.breaking && moduleIds.includes(change.projectId),
  );

  const to = gone[0]?.projectId;
  const message = gone[0]?.kind === 'message';

  const senders = moduleIds.filter(
    (method) => method !== to && gone.some((change) => change.consumers.includes(projectName(method))),
  );

  return senders.map((from, otherIndex) => ({
    finding: index,
    kind: 'broken',
    from: message ? to! : from,
    to: message ? from : to!,
    text: otherIndex
      ? ''
      : `${gone.length} ${message ? 'message' : 'route'}${gone.length > 1 ? 's' : ''} ${message ? 'perdu' : 'coupée'}${gone.length > 1 ? 's' : ''}`,
  }));
}

/** Une référence en faute : un lien par couple de modules. */
function referenceMarksOf(index: number, moduleIds: string[], label: string): Mark[] {
  const references = VIEW.refs.filter(
    (link) =>
      link.uses + link.declared.length &&
      link.status !== 'structurelle' &&
      moduleIds.includes(link.from) &&
      moduleIds.includes(link.to),
  );

  return references.map((link, otherIndex) => ({
    finding: index,
    kind: 'ref',
    from: link.from,
    to: link.to,
    text: otherIndex ? '' : label,
  }));
}

/** Traduit chaque constat en signes posés sur la carte. */
export const marks = VIEW.findings.flatMap((finding, index): Mark[] => {
  const moduleIds = finding.modules.filter((module) => systemOf.has(module));

  if (!moduleIds.length || SEVERITIES.indexOf(finding.severity) > 2) return [];
  const pill = (text: string): Mark[] => [{ finding: index, kind: 'pill', at: moduleIds[0], text }];

  if (finding.rule === 'INTERFACE-SUPPRIMEE') {
    const cuts = brokenMarks(index, moduleIds);

    if (cuts.length) return cuts;
  }

  if (REFERENCE_RULES[finding.rule]) {
    const referenceMarks = referenceMarksOf(index, moduleIds, REFERENCE_RULES[finding.rule]);

    if (referenceMarks.length) return referenceMarks;
  }

  if (finding.rule === 'CANAL-SANS-EMETTEUR' || finding.rule === 'CANAL-SANS-ABONNE')
    return [
      {
        finding: index,
        kind: 'ask',
        at: moduleIds[0],
        text: `${QUOTED_NAME.exec(finding.title)?.[1] ?? 'canal'} ?`,
      },
    ];

  if (finding.rule === 'CYCLE-PACKAGES') {
    const names = finding.title.split(' : ').pop()!.split(' ↔ ').map(last);

    return [
      {
        finding: index,
        kind: 'ring',
        at: moduleIds[0],
        text: names.length > 2 ? `cycle, ${names.length} packages` : names.join(' ↔ '),
      },
    ];
  }

  if (finding.rule === 'DOUBLON') return pill(`${finding.title.split(' ')[0]} × 2`);
  if (finding.rule === 'CONTRAT-MODIFIE' && moduleIds.length > 1)
    return contractMark(moduleIds, index).concat(pill('contrat modifié')).slice(0, 1);

  return pill(finding.label);
});

/** Le lien réseau dont le contrat change, s'il relie deux de ces modules. */
function contractMark(moduleIds: string[], index: number): Mark[] {
  return networks
    .filter((network) => moduleIds.includes(network.from) && moduleIds.includes(network.to))
    .slice(0, 1)
    .map((network): Mark => ({
      finding: index,
      kind: 'net',
      from: network.from,
      to: network.to,
      text: 'contrat modifié',
    }));
}

/** Texte d'un échange : sa route, ses verbes sur une même route, ou leur nombre. */
function flowText(kind: string, labels: string[]): string {
  if (labels.length === 1) return labels[0];
  const paths = unique(labels.map((label) => label.split(' ').slice(1).join(' ')));

  if (kind === 'http' && paths.length === 1)
    return `${labels.map((label) => label.split(' ')[0]).join(', ')} ${paths[0]}`;

  return `${labels.length} ${kind === 'grpc' ? 'appels gRPC' : 'routes'}`;
}

/** Échanges réseau regroupés : une étiquette par route ou canal, plusieurs arrivées possibles. */
export const flows = groupFlows();

function groupFlows() {
  const roads = new Map<
    string,
    { from: string; kind: string; to: Set<string>; labels: Set<string>; key: string }
  >();

  for (const network of networks) {
    const key =
      network.kind === 'message'
        ? `m|${network.from}|${network.label}`
        : `${network.kind}|${network.from}|${network.to}`;

    const road =
      roads.get(key) ??
      roads
        .set(key, {
          from: network.from,
          kind: network.kind,
          to: new Set(),
          labels: new Set(),
          key: network.kind === 'message' ? `m|${network.label}` : `s|${network.target}`,
        })
        .get(key)!;

    road.to.add(network.to);
    road.labels.add(network.label);
  }

  return [...roads.values()].map((road) => {
    const text = flowText(road.kind, [...road.labels]);

    return {
      ...road,
      to: [...road.to],
      text: text.length > MOST_FLOW_TEXT ? `${text.slice(0, MOST_FLOW_TEXT - 1)}…` : text,
    };
  });
}

export const roads = VIEW.refs.filter(
  (link) => link.uses && systemOf.has(link.from) && systemOf.has(link.to),
);
export const neighbours = (id: string): Set<string> =>
  new Set([
    id,
    ...[...roads, ...networks].flatMap((link) =>
      link.from === id ? [link.to] : link.to === id ? [link.from] : [],
    ),
    ...marks.filter((mark) => mark.from === id || mark.to === id).flatMap((mark) => [mark.from!, mark.to!]),
  ]);

// ---------------------------------------------------------------- Plan au sol, en cases
/** Hauteur d'un bloc selon ses lignes de code. En racine carrée : un très gros module n'écrase pas tous les autres. */
const [FLAT, PEAK] = [14, 240];
const most = Math.max(1, ...code.map((project) => project.lines));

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
  width: number;
  height: number;
  size: number;
  top: number;
}
type Placed = Tray & { column: number; row: number };
type Priced = Placed & { cost: number };
/** Où va chaque module, et chaque plateau. */
interface GroundPlan {
  at: Map<string, { column: number; row: number }>;
  plates: Placed[];
}

/** Écart entre deux plateaux, en cases. */
const GAP = 0.6;

/** Les places à essayer : le coin, puis à droite et en dessous de chaque plateau posé. */
const spotsBeside = (done: Placed[]): Point[] => [
  [0, 0],
  ...done.flatMap((placed): Point[] => [
    [placed.column + placed.width + GAP, placed.row],
    [placed.column, placed.row + placed.height + GAP],
    [0, placed.row + placed.height + GAP],
    [placed.column + placed.width + GAP, 0],
  ]),
];

/** Un petit plateau peut se poser dans les deux sens. */
const shapesOf = (tray: Tray): Point[] =>
  tray.size > 1 && tray.size < SQUARE
    ? [
        [tray.width, tray.height],
        [tray.height, tray.width],
      ]
    : [[tray.width, tray.height]];

const overlaps = (otherPlaced: Placed, placed: Placed): boolean =>
  otherPlaced.column < placed.column + placed.width + GAP - EPSILON &&
  placed.column < otherPlaced.column + otherPlaced.width + GAP - EPSILON &&
  otherPlaced.row < placed.row + placed.height + GAP - EPSILON &&
  placed.row < otherPlaced.row + otherPlaced.height + GAP - EPSILON;

function groundPlan(): GroundPlan {
  return new GroundPlanner().run();
}

class GroundPlanner {
  private readonly weight = new Map<string, number>();
  private ties!: Tie[];
  private readonly of = new Map<string, Tie[]>();
  private readonly at = new Map<string, { column: number; row: number }>();
  private readonly boxes = VIEW.systems.map((system): Tray => {
    const cost = system.modules.length;
    const width = cost <= ONE_ROW ? cost : cost === SQUARE ? 2 : Math.ceil(Math.sqrt(cost * TRAY_STRETCH));

    return {
      id: system.id,
      ids: system.modules,
      width,
      height: Math.ceil(cost / width),
      size: cost,
      top: Math.max(0, ...system.modules.map(heightOf)),
    };
  });

  run(): GroundPlan {
    this.weigh();
    this.ties = [...this.weight].map(([key, width]) => [...key.split('\n'), width] as Tie);

    this.ties.forEach((tie) => {
      for (const item of [tie[0], tie[1]]) (this.of.get(item) ?? this.of.set(item, []).get(item)!).push(tie);
    });

    this.tallestBehind();

    const orders =
      this.boxes.length <= MOST_ORDERED_TRAYS
        ? this.perms(this.boxes)
        : [
            [...this.boxes].sort((first, box) => box.size - first.size),
            [...this.boxes].sort((first, box) => box.top - first.top),
          ];

    this.settleInside();
    let best: ReturnType<typeof this.layOut> | undefined;

    for (const trays of orders) {
      const layout = this.layOut(trays);

      if (!best || layout.cost < best.cost - EPSILON) best = layout;
    }

    this.at.clear();

    best?.done.forEach(this.seat);

    best?.done.forEach((placed) => this.swap(placed.ids));

    return { at: this.at, plates: best?.done ?? [] };
  }

  private readonly layOut = (order: Tray[]): { done: Priced[]; cost: number } => {
    const done: Priced[] = [];

    this.at.clear();

    for (const tray of order) {
      const best = this.cheapest(tray, done);

      this.seat(best);
      done.push(best);
    }

    return { done, cost: done.at(-1)!.cost };
  };

  private readonly seat = (placed: Placed): void =>
    placed.ids.forEach((moduleId, index) =>
      this.at.set(moduleId, {
        column: placed.column + (index % placed.width) + 0.5,
        row: placed.row + Math.floor(index / placed.width) + 0.5,
      }),
    );

  private weigh(): void {
    roads.forEach((link) => this.tie(link.from, link.to, 2));

    networks.forEach((network) => this.tie(network.from, network.to, 1));

    marks.forEach((mark) => mark.to && this.tie(mark.from, mark.to, 1));
  }

  private tallestBehind(): void {
    // Du plus gros au plus petit, sur les cases du fond vers l'avant.
    for (const box of this.boxes) {
      const deep = (index: number) => (index % box.width) + Math.floor(index / box.width);
      const ids: string[] = [];
      const big = [...box.ids].sort((first, second) => heightOf(second) - heightOf(first));

      box.ids
        .map((_, index) => index)
        .sort((index, otherIndex) => deep(index) - deep(otherIndex) || index - otherIndex)
        .forEach((index, otherIndex) => {
          ids[index] = big[otherIndex];
        });

      box.ids = ids;
    }
  }

  private settleInside(): void {
    // L'ordre interne se règle d'abord seul, puis avec les voisins une fois les plateaux posés.
    this.boxes.forEach((box) => {
      this.seat({ ...box, column: 0, row: 0 });
      this.swap(box.ids);

      box.ids = [...box.ids].sort(
        (first, second) =>
          this.at.get(first)!.row - this.at.get(second)!.row ||
          this.at.get(first)!.column - this.at.get(second)!.column,
      );

      this.at.clear();
    });
  }

  private tie(first: string, second: string, width: number): void {
    if (first === second || !systemOf.has(first) || !systemOf.has(second)) return;
    const key = first < second ? `${first}\n${second}` : `${second}\n${first}`;

    this.weight.set(key, (this.weight.get(key) ?? 0) + width);
  }

  private lengthOf(ties: Tie[]): number {
    return ties.reduce((sum, [first, second, width]) => {
      const [start, end] = [this.at.get(first), this.at.get(second)];

      return start && end
        ? sum + width * Math.hypot(start.column - end.column, start.row - end.row) ** LENGTH_POWER
        : sum;
    }, 0);
  }

  /** Échange les modules posés à la même profondeur : la taille décide du reste. */
  private swap(ids: string[]): void {
    for (let round = 0, moved = true; moved && round < MOST_SWAP_ROUNDS; round++) {
      moved = false;

      for (let index = 0; index < ids.length; index++)
        for (let otherIndex = index + 1; otherIndex < ids.length; otherIndex++) {
          const [first, second] = [ids[index], ids[otherIndex]];

          if (
            Math.abs(
              this.at.get(first)!.column +
                this.at.get(first)!.row -
                this.at.get(second)!.column -
                this.at.get(second)!.row,
            ) > EPSILON
          )
            continue;
          const ties = [...(this.of.get(first) ?? []), ...(this.of.get(second) ?? [])];
          const [start, end, before] = [this.at.get(first)!, this.at.get(second)!, this.lengthOf(ties)];

          this.at.set(first, end);
          this.at.set(second, start);

          if (this.lengthOf(ties) < before - EPSILON) moved = true;
          else {
            this.at.set(first, start);
            this.at.set(second, end);
          }
        }
    }
  }

  /** Profondeur moyenne des blocs posés, les plus hauts comptant le plus. */
  private depth(): number {
    let [sum, all] = [0, 0];

    for (const [moduleName, start] of this.at) {
      const elevation = heightOf(moduleName) ** 2;

      sum += elevation * (start.column + start.row);
      all += elevation;
    }

    return sum / (all || 1);
  }

  /** Ce que coûte un plateau à cette place : un plan étalé, des liens longs, des tours devant. */
  private priceOf(placed: Placed, done: Placed[]): number {
    const width = Math.max(
      placed.column + placed.width,
      ...done.map((placed) => placed.column + placed.width),
    );

    const height = Math.max(placed.row + placed.height, ...done.map((placed) => placed.row + placed.height));

    return (
      (width + height) * PRICE.extent +
      Math.abs(width - height * PRICE.idealShape) * PRICE.shape +
      this.lengthOf(this.ties) * PRICE.ties +
      this.depth() * PRICE.depth
    );
  }

  private cheapest(tray: Tray, done: Placed[]): Priced {
    let best: Priced | undefined;

    for (const [width, height] of shapesOf(tray))
      for (const [column, row] of spotsBeside(done)) {
        const box = { ...tray, column, row, width, height };

        if (done.some((placed) => overlaps(box, placed))) continue;
        this.seat(box);
        const cost = this.priceOf(box, done);

        if (!best || cost < best.cost - EPSILON) best = { ...box, cost };
      }

    return best!;
  }

  private perms(trays: Tray[]): Tray[][] {
    return trays.length < 2
      ? [trays]
      : trays.flatMap((tray, index) =>
          this.perms([...trays.slice(0, index), ...trays.slice(index + 1)]).map((trays) => [tray, ...trays]),
        );
  }
}

export const plan = groundPlan();

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------- Dessin
export let ruler: CanvasRenderingContext2D | undefined;

export const textWidth = (text: string, size: number): number => {
  ruler ??= document.createElement('canvas').getContext('2d')!;
  ruler.font = `700 ${size}px "Albert Sans",sans-serif`;

  return ruler.measureText(text).width;
};

/** Les places autour d'un point, une par décalage. */
const around = (x: number, y: number, shifts: Point[]): Point[] =>
  shifts.map(([deltaX, deltaY]) => [x + deltaX, y + deltaY]);

const between = (first: Point, end: Point, ratio = 0.5): Point => [
  first[0] + (end[0] - first[0]) * ratio,
  first[1] + (end[1] - first[1]) * ratio,
];

/** Où poser le nom d'un plateau en relief : devant son coin bas, puis le long de ses côtés. */
function spotsAround(
  { left: leftCorner, right: rightCorner, bottom: bottomCorner }: Plate,
  width: number,
): Point[] {
  const left = between(leftCorner, bottomCorner);
  const right = between(rightCorner, bottomCorner);
  const corner = between(leftCorner, bottomCorner, TRAY_NAME.nearCorner);

  return [
    [bottomCorner[0], bottomCorner[1] + TRAY_NAME.under],
    [left[0] - width / 2 - TRAY_NAME.sideGap, left[1] + TRAY_NAME.side],
    [right[0] + width / 2 + TRAY_NAME.sideGap, right[1] + TRAY_NAME.side],
    [bottomCorner[0], bottomCorner[1] + TRAY_NAME.farUnder],
    [corner[0] - width / 2, corner[1] + TRAY_NAME.cornerY],
  ];
}

/** Choisit pour chaque étiquette la place où elle cache le moins de choses. */
export function placer() {
  const taken: (Rect & { weight: number })[] = [];

  const hit = (rectangle: Rect) =>
    taken.reduce(
      (sum, box) =>
        sum +
        box.weight *
          Math.max(
            0,
            Math.min(rectangle.x + rectangle.width, box.x + box.width) - Math.max(rectangle.x, box.x),
          ) *
          Math.max(
            0,
            Math.min(rectangle.y + rectangle.height, box.y + box.height) - Math.max(rectangle.y, box.y),
          ),
      0,
    );

  return {
    block: (x: number, y: number, width: number, height: number, face: number) =>
      taken.push({ x, y, width, height, weight: face }),
    put(spots: Point[], width: number, height: number, scale: number) {
      let best!: Rect & { centerX: number; centerY: number; cost: number };

      spots.forEach(([centerX, centerY], index) => {
        const box = { x: centerX - width / 2, y: centerY - height / 2, width, height, centerX, centerY };
        const cost = hit(box) + index * FALLBACK_COST;

        if (!best || cost < best.cost) best = { ...box, cost };
      });

      taken.push({
        x: best.x - LABEL_AIR,
        y: best.y - LABEL_AIR,
        width: width + 2 * LABEL_AIR,
        height: height + 2 * LABEL_AIR,
        weight: scale,
      });

      return best;
    },
  };
}

export const RELIEF_COSINE = Math.cos(RELIEF_ANGLE);
export const polygon = (points: Point[], attributes: Record<string, unknown>) =>
  svg('polygon', {
    points: points.map((point) => point.map((x) => x.toFixed(1)).join()).join(' '),
    ...attributes,
  });
export const press = (callable: (element: Element) => void) => ({
  tabindex: 0,
  role: 'button',
  onclick: (event: MouseEvent) => {
    event.stopPropagation();
    callable(event.currentTarget as Element);
  },
  onkeydown: (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      callable(event.currentTarget as Element);
    }
  },
});

type System = (typeof VIEW.systems)[number];
type Flow = (typeof flows)[number];
type ProjectView = (typeof VIEW.projects)[number];
type Curve = (ratio: number) => Point;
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
  padding?: Pad;
  onmodule?: (id: string) => void;
  onsystem?: (id: string) => void;
  onflow?: (key: string) => void;
  onfinding?: (index: number) => void;
}
export type RepoMap = SVGSVGElement & {
  light(mapTarget?: MapTarget): void;
  frame(mapTarget?: MapTarget): void;
  zoom(factor: number): void;
  fit(): void;
  shift(): void;
  keep(): void;
};
/** Ce que porte un élément dessiné : ses modules, ses constats. */
interface Info {
  modules?: string[];
  findings?: number[];
  pair?: boolean;
}
interface Item {
  element: SVGElement;
  kind: 'slab' | 'mod' | 'edge' | 'pill';
  modules: string[];
  findings: number[];
  pair?: boolean;
  bounds?: Box;
}
/** Bords d'un plateau : `B`, `L`, `R` en relief ; `x`, `y`, `w` vu du dessus. */
interface Plate {
  system: System;
  bottom: Point;
  left: Point;
  right: Point;
  x: number;
  y: number;
  width: number;
}

/** Les modules que la cible concerne. */
function nearOf(mapTarget?: MapTarget): Set<string> | undefined {
  if (mapTarget?.module !== undefined) return neighbours(mapTarget.module);
  if (mapTarget?.system !== undefined) return new Set(systems.get(mapTarget.system)?.modules);
  if (mapTarget?.finding !== undefined) return new Set(VIEW.findings[mapTarget.finding].modules);
}

/** Cet élément reste-t-il net ? Sans cible, une grande carte n'allume que ses modules et ses constats. */
function shows(item: Item, mapTarget?: MapTarget, near?: Set<string>): boolean {
  if (!mapTarget) return !LARGE || item.kind === 'slab' || item.kind === 'mod' || item.findings.length > 0;
  if (item.kind === 'slab') return item.modules.some((module) => near!.has(module));
  if (item.kind === 'mod') return near!.has(item.modules[0]);
  if (mapTarget.finding !== undefined) return item.findings.includes(mapTarget.finding);

  return mapTarget.system !== undefined
    ? item.modules.every((module) => near!.has(module))
    : item.modules.includes(mapTarget.module!);
}

/** Le nom d'un bloc et sa taille ; trop long, il se coupe en deux lignes, à un tiret ou une barre. */
function nameLines(name: string, room: number): { one: string; two?: string; size: number } {
  let size = BLOCK_NAME.size;

  while (size > BLOCK_NAME.least && textWidth(name, size) > room - BLOCK_NAME.margins) size--;
  if (textWidth(name, size) <= room - BLOCK_NAME.margins) return { one: name, size };

  const middle = name.length / 2;
  const breaks = [...name.matchAll(WORD_BREAK)].map((match) => match.index + 1);
  const at = breaks.sort((x, y) => Math.abs(x - middle) - Math.abs(y - middle))[0] ?? DEFAULT_CUT;
  const [one, two] = [name.slice(0, at), name.slice(at)];

  while (
    two &&
    size > BLOCK_NAME.leastTwoLines &&
    Math.max(textWidth(one, size), textWidth(two, size)) > room - BLOCK_NAME.twoLinesMargins
  )
    size--;

  return { one, two, size };
}

/**
 * Dessine la carte. `relief` : maquette ou vue du dessus. `quiet` : sans les changements ni les constats de la branche.
 * `el.light(cible)` met en avant un constat ou un module ; `el.frame(cible)` cadre dessus.
 */
export function repoMap(options: RepoMapOptions): RepoMap {
  return new RepoMapView(options).run();
}

class RepoMapView {
  private readonly options: RepoMapOptions;
  private readonly relief: boolean | undefined;
  private readonly quiet: boolean | undefined;
  private readonly frame: MapTarget | undefined;
  private readonly onmodule: ((id: string) => void) | undefined;
  private readonly onsystem: ((id: string) => void) | undefined;
  private readonly onflow: ((key: string) => void) | undefined;
  private readonly onfinding: ((index: number) => void) | undefined;
  private readonly items: Item[] = [];
  private readonly svg = svg('svg.map', {
    role: 'group',
    'aria-label': `Carte du dépôt : ${counted(code.length, 'module')} sur ${counted(VIEW.systems.length, 'plateau', 'plateaux')}. Chaque bloc et chaque plateau ouvre sa fiche.`,
  }) as RepoMap;
  private readonly layer: Record<string, SVGElement> = {};
  private readonly box = { originX: Infinity, originY: Infinity, right: -Infinity, low: -Infinity };
  private signs!: Mark[];
  private readonly free = placer();
  private readonly tops = new Map<string, Point>();
  private readonly rects = new Map<string, Rect>();
  private readonly stepX: number;
  private readonly stepY: number;
  private fontSize!: number;
  // Plateaux
  private readonly plates: Plate[] = [];
  // Blocs, du fond vers l'avant
  private readonly order = [...plan.at].sort(
    (first, second) => first[1].column + first[1].row - second[1].column - second[1].row,
  );
  // Passerelles : échanges réseau et liens fautifs. En relief elles enjambent les blocs.
  private readonly bridges = new Map<string, number>();
  // Les noms et les étiquettes évitent les passerelles en faute et les points d'interrogation.
  private readonly cuts = new Map<Mark, Curve>();
  private trayFontSize!: number;
  private route!: (from: string, to: string) => Point[] | undefined;
  private readonly lazy: { modules: string[]; run: () => void; done?: boolean }[] = [];
  private plainRoads!: typeof roads;
  // ---- Mise en avant, cadrage, déplacement
  private held: MapTarget | undefined;
  private ask: number | undefined;
  // La souris qui traverse la carte ne demande rien : elle doit s'arrêter sur un bloc.
  private soon: number | undefined;
  private whole!: Box;
  private camera!: Camera;

  constructor(options: RepoMapOptions) {
    this.options = options;
    this.relief = this.options.relief;
    this.quiet = this.options.quiet;
    this.frame = this.options.frame;
    this.onmodule = this.options.onmodule;
    this.onsystem = this.options.onsystem;
    this.onflow = this.options.onflow;
    this.onfinding = this.options.onfinding;
    this.stepX = this.relief ? RELIEF.stepX : ABOVE.stepX;
    this.stepY = this.relief ? RELIEF.stepY : ABOVE.stepY;
  }

  run(): RepoMap {
    for (const key of ['slabs', 'roads', 'blocks', 'names', 'arcs', 'pills'])
      this.svg.append((this.layer[key] = svg(`g.${key}`)));

    this.signs = this.quiet ? [] : marks;

    const referenceMarks = new Set(
      this.signs.filter((mark) => mark.kind === 'ref').map((mark) => `${mark.from}>${mark.to}`),
    );

    this.placeRects();
    this.fontSize = this.textSize();

    this.drawPlates();
    this.drawBlocks();

    this.keepBridgesClear();
    this.nameModules();
    this.trayFontSize = this.relief ? this.fontSize * RELIEF.trayName : ABOVE.trayName;

    this.nameSystems();

    // Liens de code : des rues au sol. Sur une grande carte, seulement à la demande.
    this.route = router(this.rects, this.ground(), this.relief ? RELIEF.street : ABOVE.street);
    this.plainRoads = roads.filter((link) => !referenceMarks.has(`${link.from}>${link.to}`));

    this.drawTies();

    this.exposeFocus();
    this.aimCamera();
    this.exposeMoves();
    this.svg.setAttribute('tabindex', '0');

    this.held = this.frame;
    this.paint(this.held);

    return this.svg;
  }

  /** Où chaque bloc se pose, au sol. */
  private placeRects(): void {
    const blockWidth = this.relief ? RELIEF.block : ABOVE.blockWidth;
    const blockHeight = this.relief ? RELIEF.block : ABOVE.blockHeight;
    const drop = this.relief ? 0 : ABOVE.drop;

    for (const [id, start] of plan.at)
      this.rects.set(id, {
        x: start.column * this.stepX - blockWidth / 2,
        y: start.row * this.stepY - blockHeight / 2 + drop,
        width: blockWidth,
        height: blockHeight,
      });
  }

  /** Taille des textes : constante à l'écran, même quand la carte s'étend. */
  private textSize(): number {
    const wide = this.relief
      ? Math.max(...plan.plates.map((placed) => (placed.column + placed.width) * 1), 1) *
          this.stepX *
          RELIEF_COSINE +
        Math.max(...plan.plates.map((placed) => placed.row + placed.height), 1) * this.stepY * RELIEF_COSINE
      : Math.max(...plan.plates.map((placed) => placed.column + placed.width), 1) * this.stepX;

    return Math.min(
      TEXT_SIZE.most,
      Math.max(TEXT_SIZE.least, wide / (PHONE.matches ? TEXT_SIZE.perPhone : TEXT_SIZE.perScreen)),
    );
  }

  /** Le terrain des rues : tous les blocs, et de quoi en faire le tour. */
  private ground(): Rect {
    const all = {
      x: Math.min(...[...this.rects.values()].map((rectangle) => rectangle.x)) - GROUND.side,
      y: Math.min(...[...this.rects.values()].map((rectangle) => rectangle.y)) - GROUND.top,
    } as Rect;

    all.width =
      Math.max(...[...this.rects.values()].map((rectangle) => rectangle.x + rectangle.width)) +
      GROUND.side -
      all.x;

    all.height =
      Math.max(...[...this.rects.values()].map((rectangle) => rectangle.y + rectangle.height)) +
      GROUND.side -
      all.y;

    return all;
  }

  private aimCamera(): void {
    const margin = this.relief ? RELIEF.margin : ABOVE.margin;

    this.whole = [
      this.box.originX - margin,
      this.box.originY - margin,
      this.box.right - this.box.originX + 2 * margin,
      this.box.low - this.box.originY + 2 * margin,
    ];

    this.camera = camera(this.svg, {
      draw: (eye) =>
        this.svg.setAttribute(
          'viewBox',
          [
            -eye.x / eye.scale,
            -eye.y / eye.scale,
            this.svg.clientWidth / eye.scale,
            this.svg.clientHeight / eye.scale,
          ]
            .map((x) => x.toFixed(1))
            .join(' '),
        ),
      world: () => this.whole,
      max: 3,
      min: () => this.camera.view(this.whole).scale * LEAST_ZOOM,
      padding: this.options.padding,
      onempty: (point) => {
        const rectangle = this.svg.getBoundingClientRect();

        return !document
          .elementFromPoint(point[0] + rectangle.left, point[1] + rectangle.top)
          ?.closest('.mod,.sys,.sysname,.pill');
      },
    });
  }

  private readonly sign = (mark: Mark): void => {
    const info = {
      modules: mark.at ? [mark.at] : [mark.from!, mark.to!],
      findings: [mark.finding],
      pair: true,
    };

    const open = this.onfinding && (() => this.onfinding!(mark.finding));

    if (mark.kind === 'net') {
      if (mark.text && this.relief)
        this.label(mark.text, this.along(this.arc(mark.from, mark.to)), 'bad', info, open);
    } else if (mark.from) (this.relief ? this.signBridge : this.signStreet)(mark, info, open);
    else (this.relief ? this.signAbove : this.signBeside)(mark, info, open);
  };

  private readonly signBeside = (mark: Mark, info: Info, open?: () => void): void => {
    const rectangle = this.rects.get(mark.at!)!;
    const x = rectangle.x + rectangle.width / 2;
    const base = rectangle.y + rectangle.height;
    const width = textWidth(mark.text, ABOVE.label) + BESIDE.margins;

    if (mark.kind === 'ask')
      this.add(
        'pills',
        svg(
          'g.ask',
          {},
          svg('path', { d: `M${x + FLAT_ASK.x} ${base + FLAT_ASK.foot}V${base + FLAT_ASK.head}` }),
          svg('circle', { cx: x + FLAT_ASK.x, cy: base + FLAT_ASK.center, r: FLAT_ASK.radius }),
          svg('text', { x: x + FLAT_ASK.x, y: base + FLAT_ASK.textY, 'font-size': 20 }, '?'),
        ),
        'pill',
        info,
      );

    this.label(
      mark.text,
      mark.kind === 'ask'
        ? [[x + BESIDE.askGap - width / 2, base + FLAT_ASK.center]]
        : [
            [x, base + BESIDE.under],
            [x, rectangle.y - BESIDE.over],
            [x + BESIDE.shift, base + BESIDE.under],
            [x - BESIDE.shift, base + BESIDE.under],
          ],
      'bad',
      info,
      open,
    );
  };

  private readonly signAbove = (mark: Mark, info: Info, open?: () => void): void => {
    const [x, y] = this.tops.get(mark.at!)!;

    if (mark.kind === 'ring')
      this.add(
        'pills',
        svg('path.ring', {
          d: `M${x - RING.left} ${y + RING.down}A36 19 0 1 0 ${x - RING.right} ${y - RING.up}`,
        }),
        'pill',
        info,
      );

    if (mark.kind === 'ask') {
      this.askAbove(x, y, info);
    }

    const width = textWidth(mark.text, this.fontSize * LABEL.size) + this.fontSize * LABEL.signMargins;
    const side = mark.kind === 'ask' ? ASK_LABEL.side : 0;

    this.label(
      mark.text,
      mark.kind === 'ask'
        ? [
            [x - side - width / 2, y - ROOF_ASK.center],
            [x + side + width / 2, y - ROOF_ASK.center],
            [x, y - ASK_LABEL.above],
          ]
        : around(x, y, SIGN_SPOTS),
      'bad',
      info,
      open,
    );
  };

  private readonly signStreet = (mark: Mark, info: Info, open?: () => void): void => {
    const points = this.street(mark.from!, mark.to!, mark.kind === 'broken' ? 'cut' : 'forbid', info);

    if (!points) return;
    const [point, second] = this.longest(points).map((segment) => this.mid(segment));

    if (mark.kind === 'broken')
      this.add(
        'pills',
        svg(
          'g.gap',
          { transform: `translate(${point[0]} ${point[1]})` },
          svg('rect', { x: -30, y: -20, width: 60, height: 40 }),
          svg('path', { d: 'M-15 -15l30 30M15 -15l-30 30' }),
        ),
        'edge',
        info,
      );
    if (mark.text)
      this.label(
        mark.text,
        [
          [point[0], point[1] - STREET_LABEL_GAP],
          [point[0], point[1] + STREET_LABEL_GAP],
          point,
          second ?? point,
        ],
        'bad',
        info,
        open,
      );
  };

  private readonly signBridge = (mark: Mark, info: Info, open?: () => void): void => {
    const curve = this.cuts.get(mark)!;

    this.trace(curve).forEach((point) => this.grow(...point));
    if (mark.kind === 'broken') {
      this.brokenBridge(curve, info);
    } else this.add('arcs', this.ribbon('forbid', this.trace(curve)), 'edge', info);
    if (mark.text) this.label(mark.text, this.along(curve), 'bad', info, open);
  };

  private readonly flow = (road: Flow): void => {
    const classId = `net${this.signs.some((mark) => mark.kind === 'net' && mark.from === road.from && road.to.includes(mark.to)) ? '.bad' : ''}`;

    const spots = road.to
      .filter((to) => this.rects.has(to) && this.rects.has(road.from))
      .map((to) => {
        const info = { modules: [road.from, to], pair: true };

        if (!this.relief) {
          const points = this.street(road.from, to, classId, info);

          return points
            ? this.longest(points).flatMap((segment) => STREET_STEPS.map((ratio) => this.mid(segment, ratio)))
            : [];
        }

        const curve = this.arc(road.from, to);
        const points = this.trace(curve);

        points.forEach((point) => this.grow(...point));
        this.add('arcs', this.ribbon(classId, points), 'edge', info);

        return this.along(curve);
      });

    if (spots.flat().length)
      this.label(
        road.text,
        spots.flat(),
        'net',
        { modules: [road.from, ...road.to], pair: true },
        this.onflow && (() => this.onflow!(road.key)),
      );
  };

  private readonly roadOf = (road: { from: string; to: string }): Point[] | undefined =>
    this.street(road.from, road.to, 'road', { modules: [road.from, road.to], pair: true });

  private drawPlates(): void {
    for (const placed of plan.plates) {
      this.drawPlate(placed);
    }
  }

  private drawPlate(placed: Placed): void {
    const system = systems.get(placed.id)!;
    const inset = this.relief ? RELIEF.inset : ABOVE.inset;

    const [left, top, right, bottom] = [
      placed.column * this.stepX + inset,
      placed.row * this.stepY + inset,
      (placed.column + placed.width) * this.stepX - inset,
      (placed.row + placed.height) * this.stepY - inset,
    ];

    const element = svg('g.sys', { onclick: () => this.onsystem?.(system.id) });

    if (this.relief) {
      const [topCorner, rightCorner, bottomCorner, leftCorner] = [
        this.isometric(left, top),
        this.isometric(right, top),
        this.isometric(right, bottom),
        this.isometric(left, bottom),
      ];

      const low = ([x, y]: Point): Point => [x, y + TRAY.thickness];

      element.append(
        polygon([leftCorner, bottomCorner, low(bottomCorner), low(leftCorner)], { class: 'edge' }),
        polygon([rightCorner, bottomCorner, low(bottomCorner), low(rightCorner)], { class: 'edge' }),
        polygon([topCorner, rightCorner, bottomCorner, leftCorner], { class: 'floor' }),
      );

      [topCorner, rightCorner, low(bottomCorner), leftCorner].forEach((point) => this.grow(...point));
      this.plates.push({ system, bottom: bottomCorner, left: leftCorner, right: rightCorner } as Plate);
    } else {
      this.drawFlatPlate(element, left, top, right, bottom);
      this.plates.push({ system, x: left, y: top, width: right - left } as Plate);
    }

    this.add('slabs', element, 'slab', { modules: system.modules });
  }

  private drawFlatPlate(element: SVGGElement, left: number, top: number, right: number, bottom: number) {
    element.append(
      svg('rect.edge', {
        x: left,
        y: top + TRAY.shadow,
        width: right - left,
        height: bottom - top,
        rx: TRAY.radius,
      }),
      svg('rect.floor', { x: left, y: top, width: right - left, height: bottom - top, rx: TRAY.radius }),
    );

    this.grow(left, top);
    this.grow(right, bottom + TRAY.shadow);
  }

  private drawBlocks(): void {
    for (const [id] of this.order) {
      const project = projects.get(id)!;
      const text = this.statusOf(id);
      const rectangle = this.rects.get(id)!;
      const isNew = text === 'ajouté';

      const element = svg(`g.mod${isNew ? '.new' : ''}${text ? '.on' : ''}`, {
        'aria-label': `${project.name}, ${counted(project.lines, 'ligne')}${text ? `, ${text}` : ''}, ouvrir la fiche`,
        'data-id': id,
        'data-cible': `p:${id}`,
        ...press(() => this.onmodule?.(id)),
        onmouseenter: () => this.hover(id),
        onmouseleave: () => this.hover(),
        onfocus: () => this.hover(id),
        onblur: () => this.hover(),
      });

      const box = this.relief
        ? this.raisedBlock(element, project, rectangle)
        : this.flatBlock(element, project, rectangle, text);

      this.grow(box[0], box[1]);
      this.grow(box[2], box[3]);
      this.add('blocks', element, 'mod', { modules: [id] }, box);
    }
  }

  private keepBridgesClear(): void {
    if (this.relief)
      for (const mark of this.signs) {
        if (mark.kind === 'ask') {
          const [x, y] = this.tops.get(mark.at)!;

          this.free.block(
            x - ROOF_ASK.width / 2,
            y - ROOF_ASK.air,
            ROOF_ASK.width,
            ROOF_ASK.height,
            HIDING.ask,
          );
        }

        if (mark.from && mark.kind !== 'net') {
          const curve = this.arc(mark.from, mark.to, mark.kind === 'broken' ? BRIDGE.broken : BRIDGE.faulty);

          this.cuts.set(mark, curve);

          this.trace(curve, BRIDGE_CLEAR.from, BRIDGE_CLEAR.to).forEach(([x, y]) =>
            this.free.block(
              x - BRIDGE_CLEAR.half,
              y - BRIDGE_CLEAR.half,
              2 * BRIDGE_CLEAR.half,
              2 * BRIDGE_CLEAR.half,
              HIDING.bridge,
            ),
          );
        }
      }
  }

  private nameModules(): void {
    // Noms des modules et des systèmes
    if (this.relief)
      for (const [id] of this.order) {
        this.nameModule(id);
      }
  }

  private written(tag: string, text: string, x: number, y: number, size: number): SVGElement {
    return svg(tag, { x, y, 'font-size': size }, text);
  }

  private nameModule(id: string): void {
    const project = projects.get(id)!;
    const text = this.statusOf(id);
    const rectangle = this.rects.get(id)!;
    const loud = !LARGE || text;
    const front = this.isometric(rectangle.x + rectangle.width, rectangle.y + rectangle.height);
    const back = this.isometric(rectangle.x, rectangle.y, heightOf(id));
    const width = textWidth(project.name, this.fontSize);
    const height = this.fontSize * (text ? NAME.withStatus : NAME.height);
    const y = front[1] + NAME_GAP + height / 2;

    const at = this.free.put(
      [
        ...around(front[0], y, NAME_SPOTS.near),
        [back[0], back[1] - NAME_GAP - height / 2],
        ...around(front[0], y, NAME_SPOTS.far),
      ],
      width,
      height,
      loud ? HIDING.name : 0,
    );

    this.add(
      'names',
      svg(
        `g.name${loud ? '' : '.whisper'}`,
        {},
        svg('text', { x: at.centerX, y: at.y + this.fontSize, 'font-size': this.fontSize }, project.name),
        this.statusLine(text, at),
      ),
      'mod',
      { modules: [id] },
    );

    if (loud) {
      this.grow(at.x, at.y);
      this.grow(at.x + width, at.y + height);
    }
  }

  private statusLine(
    text: string | undefined,
    at: Rect & { centerX: number; centerY: number; cost: number },
  ): SvgChild {
    return text
      ? this.written(
          'text.st',
          text,
          at.centerX,
          at.y + this.fontSize * NAME.statusY,
          this.fontSize * NAME.statusSize,
        )
      : null;
  }

  private nameSystems(): void {
    for (const plate of this.plates) {
      this.nameSystem(plate);
    }
  }

  private nameSystem(plate: Plate): void {
    const extra = ` ${stackOf(plate.system.modules)}`;
    const width = textWidth(plate.system.name + extra, this.trayFontSize);
    const height = this.trayFontSize * TRAY_NAME.height;

    const at = this.relief
      ? this.free.put(spotsAround(plate, width), width, height, HIDING.name)
      : {
          centerX: plate.x + TRAY_NAME.left + width / 2,
          x: plate.x + TRAY_NAME.left,
          y: plate.y + TRAY_NAME.top,
          width,
          height,
        };

    if (!this.relief) this.free.block(at.x, at.y, width, height, HIDING.name);

    const element = svg(
      'g.sysname',
      {
        'aria-label': `Système ${plate.system.name}, ${counted(plate.system.modules.length, 'module')}, ouvrir la fiche`,
        ...press(() => this.onsystem?.(plate.system.id)),
      },
      svg('rect.zone', {
        x: at.x - TRAY_NAME.padX,
        y: at.y - TRAY_NAME.padY,
        width: width + 2 * TRAY_NAME.padX,
        height: height + 2 * TRAY_NAME.padY,
        rx: 6,
      }),
      svg(
        'text',
        { x: at.x, y: at.y + this.trayFontSize, 'font-size': this.trayFontSize },
        plate.system.name,
        svg('tspan', {}, extra),
      ),
    );

    this.add('names', element, 'slab', { modules: plate.system.modules });
    this.grow(at.x - TRAY_NAME.padX, at.y);
    this.grow(at.x + width + TRAY_NAME.padX, at.y + height);
  }

  private drawTies(): void {
    // Les constats d'abord : ils prennent les meilleures places.
    this.signs
      .filter((mark) => this.relief || mark.from)
      .sort((first, second) => Number(!!first.from) - Number(!!second.from))
      .forEach(this.sign);

    if (!LARGE) this.plainRoads.forEach(this.roadOf);
    else
      this.lazy.push(
        ...this.plainRoads.map((link) => ({ modules: [link.from, link.to], run: () => this.roadOf(link) })),
      );

    if (!LARGE) flows.forEach(this.flow);
    else
      this.lazy.push(
        ...flows.map((road) => ({ modules: [road.from, ...road.to], run: () => this.flow(road) })),
      );

    if (!this.relief) this.signs.filter((mark) => !mark.from).forEach(this.sign);

    if (this.relief)
      this.items
        .filter((item) => item.kind === 'pill')
        .forEach((item) => this.layer.pills.append(item.element));
  }

  private exposeFocus(): void {
    this.svg.light = (mapTarget) => {
      this.held = mapTarget;
      this.paint(mapTarget);
    };

    this.svg.frame = (mapTarget) => {
      const near =
        mapTarget &&
        new Set(
          mapTarget.finding !== undefined
            ? VIEW.findings[mapTarget.finding].modules
            : mapTarget.system !== undefined
              ? systems.get(mapTarget.system)!.modules
              : [mapTarget.module!],
        );

      const boxes = mapTarget
        ? this.items
            .filter(
              (item) =>
                item.bounds &&
                (item.kind === 'mod'
                  ? near!.has(item.modules[0])
                  : item.findings.includes(mapTarget.finding!)),
            )
            .map((item) => item.bounds!)
        : [];

      let to = this.whole;

      if (boxes.length) {
        const [left, top, right, bottom] = [
          Math.min(...boxes.map((box) => box[0])) - FRAME.side,
          Math.min(...boxes.map((box) => box[1])) - FRAME.top,
          Math.max(...boxes.map((box) => box[2])) + FRAME.side,
          Math.max(...boxes.map((box) => box[3])) + FRAME.bottom,
        ];

        const width = Math.max(Math.min(this.whole[2], FRAME.least), right - left);

        to = [left - (width - (right - left)) / 2, top, width, bottom - top];
      }

      if (this.svg.clientWidth) this.camera.fly(this.camera.view(to, 2));
    };
  }

  private exposeMoves(): void {
    this.svg.zoom = (value) => this.camera.zoom(value);

    this.svg.fit = () => this.camera.fly(this.camera.view(this.whole, 2));

    let moved = false;

    for (const text of ['pointerdown', 'wheel'])
      this.svg.addEventListener(
        text,
        () => {
          moved = true;
        },
        { passive: true },
      );

    this.svg.shift = () => {
      if (!moved) this.svg.frame(this.held);
    };

    new ResizeObserver(() => {
      if (!this.svg.clientWidth) return;
      if (moved) return this.camera.apply();
      this.camera.set(this.camera.view(this.whole, 2));
      if (this.frame) this.svg.frame(this.frame);
    }).observe(this.svg);

    this.svg.keep = () => {
      clearTimeout(this.soon);
      cancelAnimationFrame(this.ask!);
    };
  }

  private grow(x: number, y: number): void {
    this.box.originX = Math.min(this.box.originX, x);
    this.box.originY = Math.min(this.box.originY, y);
    this.box.right = Math.max(this.box.right, x);
    this.box.low = Math.max(this.box.low, y);
  }

  private add(where: string, element: SVGElement, kind: Item['kind'], info: Info, box?: Box): SVGElement {
    this.layer[where].append(element);
    this.items.push({ element, kind, modules: [], findings: [], ...info, bounds: box });

    return element;
  }

  private statusOf(id: string): string | undefined {
    return this.quiet ? undefined : statusOf(id);
  }

  private isometric(x: number, y: number, elevation = 0): Point {
    return this.relief ? [(x - y) * RELIEF_COSINE, (x + y) / 2 - elevation] : [x, y];
  }

  /** Un bloc en relief ; rend la place qu'il prend. */
  private raisedBlock(element: SVGElement, project: ProjectView, rectangle: Rect): Box {
    const elevation = heightOf(project.id);

    const [left, top, right, bottom] = [
      rectangle.x,
      rectangle.y,
      rectangle.x + rectangle.width,
      rectangle.y + rectangle.height,
    ];

    const [topCorner, rightCorner, bottomCorner, leftCorner] = [
      this.isometric(left, top, elevation),
      this.isometric(right, top, elevation),
      this.isometric(right, bottom, elevation),
      this.isometric(left, bottom, elevation),
    ];

    const down = ([x, y]: Point): Point => [x, y + elevation];
    const shadow = Math.min(TOWER.mostShadow, elevation * TOWER.shadow);

    element.append(
      svg('title', {}, `${project.name}, ${counted(project.lines, 'ligne')}`),
      polygon(
        [
          down(rightCorner),
          this.isometric(right + shadow, top + shadow * TOWER.slant),
          this.isometric(right + shadow, bottom + shadow * TOWER.slant),
          down(bottomCorner),
        ],
        {
          class: 'shade',
        },
      ),
      polygon([leftCorner, bottomCorner, down(bottomCorner), down(leftCorner)], { class: 'l' }),
      polygon([rightCorner, bottomCorner, down(bottomCorner), down(rightCorner)], { class: 'r' }),
      polygon([topCorner, rightCorner, bottomCorner, leftCorner], { class: 't' }),
    );

    this.tops.set(
      project.id,
      this.isometric(rectangle.x + rectangle.width / 2, rectangle.y + rectangle.height / 2, elevation),
    );

    return this.reserveTower(leftCorner, topCorner, rightCorner, bottomCorner, elevation);
  }

  private reserveTower(
    leftCorner: Point,
    topCorner: Point,
    rightCorner: Point,
    bottomCorner: Point,
    elevation: number,
  ): Box {
    this.free.block(
      leftCorner[0] + TOWER.airX,
      topCorner[1] + TOWER.airY,
      rightCorner[0] - leftCorner[0] - 2 * TOWER.airX,
      bottomCorner[1] + elevation - topCorner[1] - 2 * TOWER.airY,
      HIDING.tower,
    );

    return [leftCorner[0], topCorner[1], rightCorner[0], bottomCorner[1] + elevation];
  }

  /** Un bloc vu du dessus, son nom écrit dessus ; rend la place qu'il prend. */
  private flatBlock(element: SVGElement, project: ProjectView, rectangle: Rect, text?: string): Box {
    const offset = text ? FLAT_BLOCK.changedShadow : FLAT_BLOCK.shadow;

    element.append(
      svg('rect.shade', {
        x: rectangle.x + offset,
        y: rectangle.y + offset,
        width: rectangle.width,
        height: rectangle.height,
        rx: 8,
      }),
      svg('rect.t', {
        x: rectangle.x,
        y: rectangle.y,
        width: rectangle.width,
        height: rectangle.height,
        rx: 8,
      }),
    );

    const { one, two, size } = nameLines(project.name, rectangle.width);
    const x = rectangle.x + rectangle.width / 2;
    const nameY = rectangle.y + (text ? FLAT_BLOCK.nameAboveStatusY : FLAT_BLOCK.nameY);
    const secondY = rectangle.y + (text ? FLAT_BLOCK.secondAboveStatusY : FLAT_BLOCK.secondY);
    const statusY = rectangle.y + (two ? FLAT_BLOCK.statusUnderTwoY : FLAT_BLOCK.statusY);

    element.append(
      svg('title', {}, `${project.name}, ${counted(project.lines, 'ligne')}`),
      this.written('text', one, x, nameY - (two ? FLAT_BLOCK.twoLinesUp : 0), size),
      ...(two ? [this.written('text', two, x, secondY, size)] : []),
      ...(text ? [this.written('text.st', text, x, statusY, FLAT_BLOCK.statusSize)] : []),
    );

    this.free.block(rectangle.x, rectangle.y, rectangle.width, rectangle.height, HIDING.block);

    return [rectangle.x, rectangle.y, rectangle.x + rectangle.width, rectangle.y + rectangle.height];
  }

  private arc(from: string, to: string, up?: number): Curve {
    const [point, end] = [this.tops.get(from)!, this.tops.get(to)!];
    const key = [from, to].sort().join();
    const nth = this.bridges.get(key) ?? 0;

    this.bridges.set(key, nth + 1);

    const lift =
      (BRIDGE.rise +
        BRIDGE.perLength * Math.hypot(end[0] - point[0], end[1] - point[1]) +
        nth * BRIDGE.next) *
      (up ?? 1);

    return (ratio) => [
      point[0] + (end[0] - point[0]) * ratio,
      point[1] + (end[1] - point[1]) * ratio - ARCH * lift * ratio * (1 - ratio),
    ];
  }

  private trace(curve: Curve, start = 0, end = 1): Point[] {
    return Array.from({ length: BRIDGE.steps + 1 }, (_, index) =>
      curve(start + ((end - start) * index) / BRIDGE.steps),
    );
  }

  private line(points: Point[]): string {
    return `M${points.map((point) => point.map((x) => x.toFixed(1)).join(' ')).join('L')}`;
  }

  private head(points: Point[], size: number): SVGPathElement {
    const [end, point] = [points.at(-1)!, points.at(-2)!];

    return svg('path.head', {
      d: `M${ARROW.tip} 0L${-size * ARROW.length} ${-size}V${size}Z`,
      transform: `translate(${end[0].toFixed(1)} ${end[1].toFixed(1)}) rotate(${((Math.atan2(end[1] - point[1], end[0] - point[0]) * HALF_TURN) / Math.PI).toFixed(1)})`,
    });
  }

  private street(from: string, to: string, classId: string, info: Info): Point[] | undefined {
    const points = this.route(from, to);

    if (!points) return;
    const otherPoints = this.relief ? points.map((point) => this.isometric(...point)) : points;

    const tip: Point[] = this.relief
      ? otherPoints
      : [
          ...otherPoints.slice(0, -1),
          [
            otherPoints.at(-1)![0] - ARROW.gap * Math.sign(otherPoints.at(-1)![0] - otherPoints.at(-2)![0]),
            otherPoints.at(-1)![1] - ARROW.gap * Math.sign(otherPoints.at(-1)![1] - otherPoints.at(-2)![1]),
          ],
        ];

    this.add(
      'roads',
      svg(
        `g.link.${classId}`,
        {},
        svg('path.ln', { d: this.line(tip) }),
        this.relief ? null : this.head(tip, ARROW.street),
      ),
      'edge',
      info,
    );

    return otherPoints;
  }

  private longest(points: Point[]): [Point, Point][] {
    return points
      .slice(1)
      .map((point, index): [number, Point, Point] => [
        Math.hypot(point[0] - points[index][0], point[1] - points[index][1]),
        points[index],
        point,
      ])
      .sort((first, second) => second[0] - first[0])
      .map(([, point, end]): [Point, Point] => [point, end]);
  }

  private mid([point, end]: [Point, Point], ratio = 0.5): Point {
    return [point[0] + (end[0] - point[0]) * ratio, point[1] + (end[1] - point[1]) * ratio];
  }

  private ribbon(classId: string, points: Point[], arrow = true): SVGGElement {
    return svg(
      `g.link.${classId}`,
      {},
      svg('path.halo', { d: this.line(points) }),
      svg('path.ln', { d: this.line(points) }),
      arrow ? this.head(points, ARROW.bridge) : null,
    );
  }

  private label(
    text: string,
    spots: Point[],
    classId: string,
    info: Info,
    callable?: () => void,
  ): SVGElement {
    const fontSize = this.relief ? this.fontSize * LABEL.size : ABOVE.label;
    const width = textWidth(text, fontSize) + fontSize * LABEL.margins;
    const height = fontSize * LABEL.height;
    const at = this.free.put(spots, width, height, HIDING.label);

    this.grow(at.x, at.y);
    this.grow(at.x + width, at.y + height);

    return this.add(
      'pills',
      svg(
        `g.pill.${classId}`,
        callable
          ? {
              onclick: (event: MouseEvent) => {
                event.stopPropagation();
                callable();
              },
            }
          : {},
        svg('rect', { x: at.x, y: at.y, width, height, rx: 6 }),
        svg(
          'text',
          { x: at.centerX, y: at.centerY + fontSize * LABEL.baseline, 'font-size': fontSize },
          text,
        ),
      ),
      'pill',
      info,
      [at.x, at.y, at.x + width, at.y + height],
    );
  }

  private along(curve: Curve): Point[] {
    return BRIDGE_STEPS.flatMap((ratio): Point[] => {
      const [x, y] = curve(ratio);

      return around(x, y, BRIDGE_SPOTS);
    });
  }

  /** Une passerelle rompue : deux bouts, et des débris au milieu. */
  private brokenBridge(curve: Curve, info: Info): void {
    const [x, y] = curve(DEBRIS.at);

    this.add(
      'arcs',
      svg(
        'g.link.cut',
        {},
        BROKEN_ENDS.map(([left, top]) => {
          const points = this.trace(curve, left, top);

          return [svg('path.halo', { d: this.line(points) }), svg('path.ln', { d: this.line(points) })];
        }),
        svg(
          'g.debris',
          { transform: `translate(${x.toFixed(1)} ${(y + DEBRIS.fall).toFixed(1)})` },
          svg('rect', { x: -26, y: -8, width: 34, height: 11, transform: 'rotate(38)' }),
          svg('rect', { x: 12, y: 24, width: 24, height: 11, transform: 'rotate(-24)' }),
        ),
      ),
      'edge',
      info,
    );
  }

  /** Un point d'interrogation planté sur le toit. */
  private askAbove(x: number, y: number, info: Info): void {
    this.add(
      'pills',
      svg(
        'g.ask',
        {},
        svg('path', { d: `M${x} ${y}V${y - ROOF_ASK.stem}` }),
        svg('circle', { cx: x, cy: y - ROOF_ASK.center, r: ROOF_ASK.radius }),
        svg('text', { x, y: y - ROOF_ASK.textY, 'font-size': 21 }, '?'),
      ),
      'pill',
      info,
      [x - ROOF_ASK.half, y - ROOF_ASK.top, x + ROOF_ASK.half, y],
    );

    this.grow(x, y - ROOF_ASK.air);
  }

  /** Trace les liens demandés par petits bouts, pour que la page réponde toujours. */
  private drawLinks(wanted: typeof this.lazy, then: () => void): void {
    cancelAnimationFrame(this.ask!);

    const step = () => {
      const end = performance.now() + DRAW_BUDGET;

      while (wanted.length && performance.now() < end) {
        const task = wanted.shift()!;

        if (!task.done) {
          task.done = true;
          task.run();
        }
      }

      then();
      if (wanted.length) this.ask = requestAnimationFrame(step);
    };

    if (wanted.length) this.ask = requestAnimationFrame(step);
  }

  private paint(mapTarget?: MapTarget): void {
    const near = nearOf(mapTarget);
    let from = 0;

    this.svg.classList.toggle('focus', !!mapTarget);

    const dress = () => {
      for (const item of from ? this.items.slice(from) : this.items) {
        const on = shows(item, mapTarget, near);

        item.element.classList.toggle('lit', !!mapTarget && on);
        item.element.classList.toggle('dim', !on);
        item.element.classList.toggle('off', LARGE && !on && (item.kind === 'edge' || item.kind === 'pill'));
      }

      from = this.items.length;
    };

    dress();
    if (LARGE)
      this.drawLinks(
        mapTarget
          ? this.lazy.filter(
              (task) =>
                !task.done &&
                (mapTarget.module !== undefined
                  ? task.modules.includes(mapTarget.module)
                  : task.modules.every((module) => near!.has(module))),
            )
          : [],
        dress,
      );
  }

  private hover(id?: string): void {
    clearTimeout(this.soon);

    this.soon = setTimeout(
      () => {
        if (!this.svg.classList.contains('drag')) this.paint(id === undefined ? this.held : { module: id });
      },
      LARGE ? HOVER_DELAY : 0,
    );
  }
}
