// Carte du dépôt : un bloc par module, un plateau par système. Même plan au sol pour les deux affichages.
import { g } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Pad, type Point, type Camera } from '../lib/nav.ts';
import { n, uniq } from '../lib/text.ts';
import { byId, nice, projects, R, SEV, V } from './data.ts';
import { router } from './router.ts';

import { BASELINE, EPSILON } from './ink.ts';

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
  blockW: 180,
  blockH: 78,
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

export const code = V.projects.filter((p) => p.files);
export const nets = V.links.filter((l) => l.kind !== 'library' && l.from !== l.to);
export const systems = byId(V.systems);
export const systemOf = new Map(V.systems.flatMap((s) => s.modules.map((m) => [m, s.id])));
export const pname = (id: string): string => projects.get(id)?.name ?? id;
export const touched = new Set(R ? R.delta.modules.filter((m) => m.status).map((m) => m.id) : []);
export const statusOf = (id: string): string | undefined =>
  R ? (projects.get(id)?.status ?? (touched.has(id) ? 'modifié' : undefined)) : undefined;
export const LARGE = code.length > MOST_MODULES;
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
export type Mark = { finding: number; text: string } & (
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
    finding: i,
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
    finding: i,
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
  const pill = (text: string): Mark[] => [{ finding: i, kind: 'pill', at: ms[0], text }];

  if (f.rule === 'INTERFACE-SUPPRIMEE') {
    const cuts = brokenMarks(i, ms);

    if (cuts.length) return cuts;
  }

  if (REF_RULES[f.rule]) {
    const refs = refMarksOf(i, ms, REF_RULES[f.rule]);

    if (refs.length) return refs;
  }

  if (f.rule === 'CANAL-SANS-EMETTEUR' || f.rule === 'CANAL-SANS-ABONNE')
    return [{ finding: i, kind: 'ask', at: ms[0], text: `${QUOTED_NAME.exec(f.title)?.[1] ?? 'canal'} ?` }];

  if (f.rule === 'CYCLE-PACKAGES') {
    const p = f.title.split(' : ').pop()!.split(' ↔ ').map(last);

    return [
      {
        finding: i,
        kind: 'ring',
        at: ms[0],
        text: p.length > 2 ? `cycle, ${p.length} packages` : p.join(' ↔ '),
      },
    ];
  }

  if (f.rule === 'DOUBLON') return pill(`${f.title.split(' ')[0]} × 2`);
  if (f.rule === 'CONTRAT-MODIFIE' && ms.length > 1)
    return nets
      .filter((l) => ms.includes(l.from) && ms.includes(l.to))
      .slice(0, 1)
      .map((l): Mark => ({ finding: i, kind: 'net', from: l.from, to: l.to, text: 'contrat modifié' }))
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

    return {
      ...x,
      to: [...x.to],
      text: text.length > MOST_FLOW_TEXT ? `${text.slice(0, MOST_FLOW_TEXT - 1)}…` : text,
    };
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
  ...done.flatMap((d): Point[] => [
    [d.column + d.width + GAP, d.row],
    [d.column, d.row + d.height + GAP],
    [0, d.row + d.height + GAP],
    [d.column + d.width + GAP, 0],
  ]),
];

/** Un petit plateau peut se poser dans les deux sens. */
const shapesOf = (o: Tray): Point[] =>
  o.size > 1 && o.size < SQUARE
    ? [
        [o.width, o.height],
        [o.height, o.width],
      ]
    : [[o.width, o.height]];

const overlaps = (b: Placed, d: Placed): boolean =>
  b.column < d.column + d.width + GAP - EPSILON &&
  d.column < b.column + b.width + GAP - EPSILON &&
  b.row < d.row + d.height + GAP - EPSILON &&
  d.row < b.row + b.height + GAP - EPSILON;

function groundPlan(): GroundPlan {
  return new GroundPlanner().run();
}

class GroundPlanner {
  private readonly weight = new Map<string, number>();
  private ties!: Tie[];
  private readonly of = new Map<string, Tie[]>();
  private readonly at = new Map<string, { column: number; row: number }>();
  private readonly boxes = V.systems.map((s): Tray => {
    const c = s.modules.length;
    const w = c <= ONE_ROW ? c : c === SQUARE ? 2 : Math.ceil(Math.sqrt(c * TRAY_STRETCH));

    return {
      id: s.id,
      ids: s.modules,
      width: w,
      height: Math.ceil(c / w),
      size: c,
      top: Math.max(0, ...s.modules.map(heightOf)),
    };
  });

  run(): GroundPlan {
    this.weigh();
    this.ties = [...this.weight].map(([k, w]) => [...k.split('\n'), w] as Tie);

    this.ties.forEach((t) => {
      for (const x of [t[0], t[1]]) (this.of.get(x) ?? this.of.set(x, []).get(x)!).push(t);
    });

    this.tallestBehind();

    const orders =
      this.boxes.length <= MOST_ORDERED_TRAYS
        ? this.perms(this.boxes)
        : [[...this.boxes].sort((a, b) => b.size - a.size), [...this.boxes].sort((a, b) => b.top - a.top)];

    this.settleInside();
    let best: ReturnType<typeof this.layOut> | undefined;

    for (const o of orders) {
      const r = this.layOut(o);

      if (!best || r.cost < best.cost - EPSILON) best = r;
    }

    this.at.clear();

    best?.done.forEach(this.seat);

    best?.done.forEach((b) => this.swap(b.ids));

    return { at: this.at, plates: best?.done ?? [] };
  }

  private readonly layOut = (order: Tray[]): { done: Priced[]; cost: number } => {
    const done: Priced[] = [];

    this.at.clear();

    for (const o of order) {
      const best = this.cheapest(o, done);

      this.seat(best);
      done.push(best);
    }

    return { done, cost: done.at(-1)!.cost };
  };

  private readonly seat = (b: Placed): void =>
    b.ids.forEach((m, i) =>
      this.at.set(m, { column: b.column + (i % b.width) + 0.5, row: b.row + Math.floor(i / b.width) + 0.5 }),
    );

  private weigh(): void {
    roads.forEach((r) => this.tie(r.from, r.to, 2));

    nets.forEach((l) => this.tie(l.from, l.to, 1));

    marks.forEach((m) => m.to && this.tie(m.from, m.to, 1));
  }

  private tallestBehind(): void {
    // Du plus gros au plus petit, sur les cases du fond vers l'avant.
    for (const b of this.boxes) {
      const deep = (i: number) => (i % b.width) + Math.floor(i / b.width);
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
  }

  private settleInside(): void {
    // L'ordre interne se règle d'abord seul, puis avec les voisins une fois les plateaux posés.
    this.boxes.forEach((b) => {
      this.seat({ ...b, column: 0, row: 0 });
      this.swap(b.ids);

      b.ids = [...b.ids].sort(
        (x, y) =>
          this.at.get(x)!.row - this.at.get(y)!.row || this.at.get(x)!.column - this.at.get(y)!.column,
      );

      this.at.clear();
    });
  }

  private tie(a: string, b: string, w: number): void {
    if (a === b || !systemOf.has(a) || !systemOf.has(b)) return;
    const k = a < b ? `${a}\n${b}` : `${b}\n${a}`;

    this.weight.set(k, (this.weight.get(k) ?? 0) + w);
  }

  private lengthOf(ts: Tie[]): number {
    return ts.reduce((s, [a, b, w]) => {
      const [p, q] = [this.at.get(a), this.at.get(b)];

      return p && q ? s + w * Math.hypot(p.column - q.column, p.row - q.row) ** LENGTH_POWER : s;
    }, 0);
  }

  /** Échange les modules posés à la même profondeur : la taille décide du reste. */
  private swap(ids: string[]): void {
    for (let round = 0, moved = true; moved && round < MOST_SWAP_ROUNDS; round++) {
      moved = false;

      for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++) {
          const [a, b] = [ids[i], ids[j]];

          if (
            Math.abs(
              this.at.get(a)!.column + this.at.get(a)!.row - this.at.get(b)!.column - this.at.get(b)!.row,
            ) > EPSILON
          )
            continue;
          const ts = [...(this.of.get(a) ?? []), ...(this.of.get(b) ?? [])];
          const [p, q, before] = [this.at.get(a)!, this.at.get(b)!, this.lengthOf(ts)];

          this.at.set(a, q);
          this.at.set(b, p);

          if (this.lengthOf(ts) < before - EPSILON) moved = true;
          else {
            this.at.set(a, p);
            this.at.set(b, q);
          }
        }
    }
  }

  /** Profondeur moyenne des blocs posés, les plus hauts comptant le plus. */
  private depth(): number {
    let [sum, all] = [0, 0];

    for (const [m, p] of this.at) {
      const z = heightOf(m) ** 2;

      sum += z * (p.column + p.row);
      all += z;
    }

    return sum / (all || 1);
  }

  /** Ce que coûte un plateau à cette place : un plan étalé, des liens longs, des tours devant. */
  private priceOf(b: Placed, done: Placed[]): number {
    const W = Math.max(b.column + b.width, ...done.map((d) => d.column + d.width));
    const H = Math.max(b.row + b.height, ...done.map((d) => d.row + d.height));

    return (
      (W + H) * PRICE.extent +
      Math.abs(W - H * PRICE.idealShape) * PRICE.shape +
      this.lengthOf(this.ties) * PRICE.ties +
      this.depth() * PRICE.depth
    );
  }

  private cheapest(o: Tray, done: Placed[]): Priced {
    let best: Priced | undefined;

    for (const [width, height] of shapesOf(o))
      for (const [column, row] of spotsBeside(done)) {
        const b = { ...o, column, row, width, height };

        if (done.some((d) => overlaps(b, d))) continue;
        this.seat(b);
        const cost = this.priceOf(b, done);

        if (!best || cost < best.cost - EPSILON) best = { ...b, cost };
      }

    return best!;
  }

  private perms(xs: Tray[]): Tray[][] {
    return xs.length < 2
      ? [xs]
      : xs.flatMap((x, i) => this.perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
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

export const textWidth = (t: string, size: number): number => {
  ruler ??= document.createElement('canvas').getContext('2d')!;
  ruler.font = `700 ${size}px "Albert Sans",sans-serif`;

  return ruler.measureText(t).width;
};

/** Les places autour d'un point, une par décalage. */
const around = (x: number, y: number, shifts: Point[]): Point[] => shifts.map(([dx, dy]) => [x + dx, y + dy]);

const between = (a: Point, b: Point, t = 0.5): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Où poser le nom d'un plateau en relief : devant son coin bas, puis le long de ses côtés. */
function spotsAround({ left: L, right: R, bottom: B }: Plate, w: number): Point[] {
  const left = between(L, B);
  const right = between(R, B);
  const corner = between(L, B, TRAY_NAME.nearCorner);

  return [
    [B[0], B[1] + TRAY_NAME.under],
    [left[0] - w / 2 - TRAY_NAME.sideGap, left[1] + TRAY_NAME.side],
    [right[0] + w / 2 + TRAY_NAME.sideGap, right[1] + TRAY_NAME.side],
    [B[0], B[1] + TRAY_NAME.farUnder],
    [corner[0] - w / 2, corner[1] + TRAY_NAME.cornerY],
  ];
}

/** Choisit pour chaque étiquette la place où elle cache le moins de choses. */
export function placer() {
  const taken: (Rect & { weight: number })[] = [];

  const hit = (a: Rect) =>
    taken.reduce(
      (s, b) =>
        s +
        b.weight *
          Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
          Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
      0,
    );

  return {
    block: (x: number, y: number, w: number, h: number, k: number) =>
      taken.push({ x, y, width: w, height: h, weight: k }),
    put(spots: Point[], width: number, height: number, k: number) {
      let best!: Rect & { centerX: number; centerY: number; cost: number };

      spots.forEach(([centerX, centerY], i) => {
        const b = { x: centerX - width / 2, y: centerY - height / 2, width, height, centerX, centerY };
        const c = hit(b) + i * FALLBACK_COST;

        if (!best || c < best.cost) best = { ...b, cost: c };
      });

      taken.push({
        x: best.x - LABEL_AIR,
        y: best.y - LABEL_AIR,
        width: width + 2 * LABEL_AIR,
        height: height + 2 * LABEL_AIR,
        weight: k,
      });

      return best;
    },
  };
}

export const COS = Math.cos(RELIEF_ANGLE);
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
type ProjectView = (typeof V.projects)[number];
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
  padding?: Pad;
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
function nearOf(t?: MapTarget): Set<string> | undefined {
  if (t?.module !== undefined) return neighbours(t.module);
  if (t?.system !== undefined) return new Set(systems.get(t.system)?.modules);
  if (t?.finding !== undefined) return new Set(V.findings[t.finding].modules);
}

/** Cet élément reste-t-il net ? Sans cible, une grande carte n'allume que ses modules et ses constats. */
function shows(i: Item, t?: MapTarget, near?: Set<string>): boolean {
  if (!t) return !LARGE || i.kind === 'slab' || i.kind === 'mod' || i.findings.length > 0;
  if (i.kind === 'slab') return i.modules.some((m) => near!.has(m));
  if (i.kind === 'mod') return near!.has(i.modules[0]);
  if (t.finding !== undefined) return i.findings.includes(t.finding);

  return t.system !== undefined ? i.modules.every((m) => near!.has(m)) : i.modules.includes(t.module!);
}

/** Le nom d'un bloc et sa taille ; trop long, il se coupe en deux lignes, à un tiret ou une barre. */
function nameLines(name: string, room: number): { one: string; two?: string; size: number } {
  let size = BLOCK_NAME.size;

  while (size > BLOCK_NAME.least && textWidth(name, size) > room - BLOCK_NAME.margins) size--;
  if (textWidth(name, size) <= room - BLOCK_NAME.margins) return { one: name, size };

  const middle = name.length / 2;
  const breaks = [...name.matchAll(WORD_BREAK)].map((q) => q.index + 1);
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
export function repoMap(o: RepoMapOptions): RepoMap {
  return new RepoMapView(o).run();
}

class RepoMapView {
  private readonly options: RepoMapOptions;
  private readonly relief: boolean | undefined;
  private readonly quiet: boolean | undefined;
  private readonly frame: MapTarget | undefined;
  private readonly onmodule: ((id: string) => void) | undefined;
  private readonly onsystem: ((id: string) => void) | undefined;
  private readonly onflow: ((key: string) => void) | undefined;
  private readonly onfinding: ((i: number) => void) | undefined;
  private readonly items: Item[] = [];
  private readonly svg = g('svg.map', {
    role: 'group',
    'aria-label': `Carte du dépôt : ${n(code.length, 'module')} sur ${n(V.systems.length, 'plateau', 'plateaux')}. Chaque bloc et chaque plateau ouvre sa fiche.`,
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
  private readonly order = [...plan.at].sort((x, y) => x[1].column + x[1].row - y[1].column - y[1].row);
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

  constructor(o: RepoMapOptions) {
    this.options = o;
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
    for (const k of ['slabs', 'roads', 'blocks', 'names', 'arcs', 'pills'])
      this.svg.append((this.layer[k] = g(`g.${k}`)));

    this.signs = this.quiet ? [] : marks;

    const refMarks = new Set(this.signs.filter((m) => m.kind === 'ref').map((m) => `${m.from}>${m.to}`));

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
    this.plainRoads = roads.filter((r) => !refMarks.has(`${r.from}>${r.to}`));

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
    const BW = this.relief ? RELIEF.block : ABOVE.blockW;
    const BH = this.relief ? RELIEF.block : ABOVE.blockH;
    const drop = this.relief ? 0 : ABOVE.drop;

    for (const [id, p] of plan.at)
      this.rects.set(id, {
        x: p.column * this.stepX - BW / 2,
        y: p.row * this.stepY - BH / 2 + drop,
        width: BW,
        height: BH,
      });
  }

  /** Taille des textes : constante à l'écran, même quand la carte s'étend. */
  private textSize(): number {
    const wide = this.relief
      ? Math.max(...plan.plates.map((p) => (p.column + p.width) * 1), 1) * this.stepX * COS +
        Math.max(...plan.plates.map((p) => p.row + p.height), 1) * this.stepY * COS
      : Math.max(...plan.plates.map((p) => p.column + p.width), 1) * this.stepX;

    return Math.min(
      TEXT_SIZE.most,
      Math.max(TEXT_SIZE.least, wide / (PHONE.matches ? TEXT_SIZE.perPhone : TEXT_SIZE.perScreen)),
    );
  }

  /** Le terrain des rues : tous les blocs, et de quoi en faire le tour. */
  private ground(): Rect {
    const all = {
      x: Math.min(...[...this.rects.values()].map((r) => r.x)) - GROUND.side,
      y: Math.min(...[...this.rects.values()].map((r) => r.y)) - GROUND.top,
    } as Rect;

    all.width = Math.max(...[...this.rects.values()].map((r) => r.x + r.width)) + GROUND.side - all.x;
    all.height = Math.max(...[...this.rects.values()].map((r) => r.y + r.height)) + GROUND.side - all.y;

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
      draw: (v) =>
        this.svg.setAttribute(
          'viewBox',
          [-v.x / v.scale, -v.y / v.scale, this.svg.clientWidth / v.scale, this.svg.clientHeight / v.scale]
            .map((x) => x.toFixed(1))
            .join(' '),
        ),
      world: () => this.whole,
      max: 3,
      min: () => this.camera.view(this.whole).scale * LEAST_ZOOM,
      padding: this.options.padding,
      onempty: (p) => {
        const r = this.svg.getBoundingClientRect();

        return !document.elementFromPoint(p[0] + r.left, p[1] + r.top)?.closest('.mod,.sys,.sysname,.pill');
      },
    });
  }

  private readonly sign = (m: Mark): void => {
    const info = { modules: m.at ? [m.at] : [m.from!, m.to!], findings: [m.finding], pair: true };
    const open = this.onfinding && (() => this.onfinding!(m.finding));

    if (m.kind === 'net') {
      if (m.text && this.relief) this.label(m.text, this.along(this.arc(m.from, m.to)), 'bad', info, open);
    } else if (m.from) (this.relief ? this.signBridge : this.signStreet)(m, info, open);
    else (this.relief ? this.signAbove : this.signBeside)(m, info, open);
  };

  private readonly signBeside = (m: Mark, info: Info, open?: () => void): void => {
    const r = this.rects.get(m.at!)!;
    const x = r.x + r.width / 2;
    const base = r.y + r.height;
    const w = textWidth(m.text, ABOVE.label) + BESIDE.margins;

    if (m.kind === 'ask')
      this.add(
        'pills',
        g(
          'g.ask',
          {},
          g('path', { d: `M${x + FLAT_ASK.x} ${base + FLAT_ASK.foot}V${base + FLAT_ASK.head}` }),
          g('circle', { cx: x + FLAT_ASK.x, cy: base + FLAT_ASK.center, r: FLAT_ASK.radius }),
          g('text', { x: x + FLAT_ASK.x, y: base + FLAT_ASK.textY, 'font-size': 20 }, '?'),
        ),
        'pill',
        info,
      );

    this.label(
      m.text,
      m.kind === 'ask'
        ? [[x + BESIDE.askGap - w / 2, base + FLAT_ASK.center]]
        : [
            [x, base + BESIDE.under],
            [x, r.y - BESIDE.over],
            [x + BESIDE.shift, base + BESIDE.under],
            [x - BESIDE.shift, base + BESIDE.under],
          ],
      'bad',
      info,
      open,
    );
  };

  private readonly signAbove = (m: Mark, info: Info, open?: () => void): void => {
    const [x, y] = this.tops.get(m.at!)!;

    if (m.kind === 'ring')
      this.add(
        'pills',
        g('path.ring', {
          d: `M${x - RING.left} ${y + RING.down}A36 19 0 1 0 ${x - RING.right} ${y - RING.up}`,
        }),
        'pill',
        info,
      );

    if (m.kind === 'ask') {
      this.askAbove(x, y, info);
    }

    const w = textWidth(m.text, this.fontSize * LABEL.size) + this.fontSize * LABEL.signMargins;
    const side = m.kind === 'ask' ? ASK_LABEL.side : 0;

    this.label(
      m.text,
      m.kind === 'ask'
        ? [
            [x - side - w / 2, y - ROOF_ASK.center],
            [x + side + w / 2, y - ROOF_ASK.center],
            [x, y - ASK_LABEL.above],
          ]
        : around(x, y, SIGN_SPOTS),
      'bad',
      info,
      open,
    );
  };

  private readonly signStreet = (m: Mark, info: Info, open?: () => void): void => {
    const pts = this.street(m.from!, m.to!, m.kind === 'broken' ? 'cut' : 'forbid', info);

    if (!pts) return;
    const [c, second] = this.longest(pts).map((s) => this.mid(s));

    if (m.kind === 'broken')
      this.add(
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
    if (m.text)
      this.label(
        m.text,
        [[c[0], c[1] - STREET_LABEL_GAP], [c[0], c[1] + STREET_LABEL_GAP], c, second ?? c],
        'bad',
        info,
        open,
      );
  };

  private readonly signBridge = (m: Mark, info: Info, open?: () => void): void => {
    const fn = this.cuts.get(m)!;

    this.trace(fn).forEach((p) => this.grow(...p));
    if (m.kind === 'broken') {
      this.brokenBridge(fn, info);
    } else this.add('arcs', this.ribbon('forbid', this.trace(fn)), 'edge', info);
    if (m.text) this.label(m.text, this.along(fn), 'bad', info, open);
  };

  private readonly flow = (x: Flow): void => {
    const cls = `net${this.signs.some((m) => m.kind === 'net' && m.from === x.from && x.to.includes(m.to)) ? '.bad' : ''}`;

    const spots = x.to
      .filter((to) => this.rects.has(to) && this.rects.has(x.from))
      .map((to) => {
        const info = { modules: [x.from, to], pair: true };

        if (!this.relief) {
          const pts = this.street(x.from, to, cls, info);

          return pts ? this.longest(pts).flatMap((s) => STREET_STEPS.map((t) => this.mid(s, t))) : [];
        }

        const fn = this.arc(x.from, to);
        const pts = this.trace(fn);

        pts.forEach((p) => this.grow(...p));
        this.add('arcs', this.ribbon(cls, pts), 'edge', info);

        return this.along(fn);
      });

    if (spots.flat().length)
      this.label(
        x.text,
        spots.flat(),
        'net',
        { modules: [x.from, ...x.to], pair: true },
        this.onflow && (() => this.onflow!(x.key)),
      );
  };

  private readonly roadOf = (r: { from: string; to: string }): Point[] | undefined =>
    this.street(r.from, r.to, 'road', { modules: [r.from, r.to], pair: true });

  private drawPlates(): void {
    for (const p of plan.plates) {
      this.drawPlate(p);
    }
  }

  private drawPlate(p: Placed): void {
    const s = systems.get(p.id)!;
    const inset = this.relief ? RELIEF.inset : ABOVE.inset;

    const [a, b, c, d] = [
      p.column * this.stepX + inset,
      p.row * this.stepY + inset,
      (p.column + p.width) * this.stepX - inset,
      (p.row + p.height) * this.stepY - inset,
    ];

    const el = g('g.sys', { onclick: () => this.onsystem?.(s.id) });

    if (this.relief) {
      const [T, Rr, B, L] = [
        this.isometric(a, b),
        this.isometric(c, b),
        this.isometric(c, d),
        this.isometric(a, d),
      ];

      const low = ([x, y]: Point): Point => [x, y + TRAY.thickness];

      el.append(
        poly([L, B, low(B), low(L)], { class: 'edge' }),
        poly([Rr, B, low(B), low(Rr)], { class: 'edge' }),
        poly([T, Rr, B, L], { class: 'floor' }),
      );

      [T, Rr, low(B), L].forEach((q) => this.grow(...q));
      this.plates.push({ system: s, bottom: B, left: L, right: Rr } as Plate);
    } else {
      el.append(
        g('rect.edge', { x: a, y: b + TRAY.shadow, width: c - a, height: d - b, rx: TRAY.radius }),
        g('rect.floor', { x: a, y: b, width: c - a, height: d - b, rx: TRAY.radius }),
      );

      this.grow(a, b);
      this.grow(c, d + TRAY.shadow);
      this.plates.push({ system: s, x: a, y: b, width: c - a } as Plate);
    }

    this.add('slabs', el, 'slab', { modules: s.modules });
  }

  private drawBlocks(): void {
    for (const [id] of this.order) {
      const p = projects.get(id)!;
      const s = this.statusOf(id);
      const r = this.rects.get(id)!;
      const isNew = s === 'ajouté';

      const el = g(`g.mod${isNew ? '.new' : ''}${s ? '.on' : ''}`, {
        'aria-label': `${p.name}, ${n(p.lines, 'ligne')}${s ? `, ${s}` : ''}, ouvrir la fiche`,
        'data-id': id,
        'data-cible': `p:${id}`,
        ...press(() => this.onmodule?.(id)),
        onmouseenter: () => this.hover(id),
        onmouseleave: () => this.hover(),
        onfocus: () => this.hover(id),
        onblur: () => this.hover(),
      });

      const b = this.relief ? this.raisedBlock(el, p, r) : this.flatBlock(el, p, r, s);

      this.grow(b[0], b[1]);
      this.grow(b[2], b[3]);
      this.add('blocks', el, 'mod', { modules: [id] }, b);
    }
  }

  private keepBridgesClear(): void {
    if (this.relief)
      for (const m of this.signs) {
        if (m.kind === 'ask') {
          const [x, y] = this.tops.get(m.at)!;

          this.free.block(
            x - ROOF_ASK.width / 2,
            y - ROOF_ASK.air,
            ROOF_ASK.width,
            ROOF_ASK.height,
            HIDING.ask,
          );
        }

        if (m.from && m.kind !== 'net') {
          const fn = this.arc(m.from, m.to, m.kind === 'broken' ? BRIDGE.broken : BRIDGE.faulty);

          this.cuts.set(m, fn);

          this.trace(fn, BRIDGE_CLEAR.from, BRIDGE_CLEAR.to).forEach(([x, y]) =>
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
    return g(tag, { x, y, 'font-size': size }, text);
  }

  private nameModule(id: string): void {
    const p = projects.get(id)!;
    const s = this.statusOf(id);
    const r = this.rects.get(id)!;
    const loud = !LARGE || s;
    const front = this.isometric(r.x + r.width, r.y + r.height);
    const back = this.isometric(r.x, r.y, heightOf(id));
    const w = textWidth(p.name, this.fontSize);
    const hh = this.fontSize * (s ? NAME.withStatus : NAME.height);
    const y = front[1] + NAME_GAP + hh / 2;

    const at = this.free.put(
      [
        ...around(front[0], y, NAME_SPOTS.near),
        [back[0], back[1] - NAME_GAP - hh / 2],
        ...around(front[0], y, NAME_SPOTS.far),
      ],
      w,
      hh,
      loud ? HIDING.name : 0,
    );

    this.add(
      'names',
      g(
        `g.name${loud ? '' : '.whisper'}`,
        {},
        g('text', { x: at.centerX, y: at.y + this.fontSize, 'font-size': this.fontSize }, p.name),
        s
          ? this.written(
              'text.st',
              s,
              at.centerX,
              at.y + this.fontSize * NAME.statusY,
              this.fontSize * NAME.statusSize,
            )
          : null,
      ),
      'mod',
      { modules: [id] },
    );

    if (loud) {
      this.grow(at.x, at.y);
      this.grow(at.x + w, at.y + hh);
    }
  }

  private nameSystems(): void {
    for (const p of this.plates) {
      this.nameSystem(p);
    }
  }

  private nameSystem(p: Plate): void {
    const extra = ` ${stackOf(p.system.modules)}`;
    const width = textWidth(p.system.name + extra, this.trayFontSize);
    const height = this.trayFontSize * TRAY_NAME.height;

    const at = this.relief
      ? this.free.put(spotsAround(p, width), width, height, HIDING.name)
      : {
          centerX: p.x + TRAY_NAME.left + width / 2,
          x: p.x + TRAY_NAME.left,
          y: p.y + TRAY_NAME.top,
          w: width,
          h: height,
        };

    if (!this.relief) this.free.block(at.x, at.y, width, height, HIDING.name);

    const el = g(
      'g.sysname',
      {
        'aria-label': `Système ${p.system.name}, ${n(p.system.modules.length, 'module')}, ouvrir la fiche`,
        ...press(() => this.onsystem?.(p.system.id)),
      },
      g('rect.zone', {
        x: at.x - TRAY_NAME.padX,
        y: at.y - TRAY_NAME.padY,
        width: width + 2 * TRAY_NAME.padX,
        height: height + 2 * TRAY_NAME.padY,
        rx: 6,
      }),
      g(
        'text',
        { x: at.x, y: at.y + this.trayFontSize, 'font-size': this.trayFontSize },
        p.system.name,
        g('tspan', {}, extra),
      ),
    );

    this.add('names', el, 'slab', { modules: p.system.modules });
    this.grow(at.x - TRAY_NAME.padX, at.y);
    this.grow(at.x + width + TRAY_NAME.padX, at.y + height);
  }

  private drawTies(): void {
    // Les constats d'abord : ils prennent les meilleures places.
    this.signs
      .filter((m) => this.relief || m.from)
      .sort((a, b) => Number(!!a.from) - Number(!!b.from))
      .forEach(this.sign);

    if (!LARGE) this.plainRoads.forEach(this.roadOf);
    else
      this.lazy.push(...this.plainRoads.map((r) => ({ modules: [r.from, r.to], run: () => this.roadOf(r) })));

    if (!LARGE) flows.forEach(this.flow);
    else this.lazy.push(...flows.map((x) => ({ modules: [x.from, ...x.to], run: () => this.flow(x) })));

    if (!this.relief) this.signs.filter((m) => !m.from).forEach(this.sign);

    if (this.relief)
      this.items.filter((i) => i.kind === 'pill').forEach((i) => this.layer.pills.append(i.element));
  }

  private exposeFocus(): void {
    this.svg.light = (t) => {
      this.held = t;
      this.paint(t);
    };

    this.svg.frame = (t) => {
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
        ? this.items
            .filter(
              (i) =>
                i.bounds && (i.kind === 'mod' ? near!.has(i.modules[0]) : i.findings.includes(t.finding!)),
            )
            .map((i) => i.bounds!)
        : [];

      let to = this.whole;

      if (bs.length) {
        const [x0, y0, x1, y1] = [
          Math.min(...bs.map((b) => b[0])) - FRAME.side,
          Math.min(...bs.map((b) => b[1])) - FRAME.top,
          Math.max(...bs.map((b) => b[2])) + FRAME.side,
          Math.max(...bs.map((b) => b[3])) + FRAME.bottom,
        ];

        const w = Math.max(Math.min(this.whole[2], FRAME.least), x1 - x0);

        to = [x0 - (w - (x1 - x0)) / 2, y0, w, y1 - y0];
      }

      if (this.svg.clientWidth) this.camera.fly(this.camera.view(to, 2));
    };
  }

  private exposeMoves(): void {
    this.svg.zoom = (f) => this.camera.zoom(f);

    this.svg.fit = () => this.camera.fly(this.camera.view(this.whole, 2));

    let moved = false;

    for (const t of ['pointerdown', 'wheel'])
      this.svg.addEventListener(
        t,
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

  private add(where: string, el: SVGElement, kind: Item['kind'], info: Info, b?: Box): SVGElement {
    this.layer[where].append(el);
    this.items.push({ element: el, kind, modules: [], findings: [], ...info, bounds: b });

    return el;
  }

  private statusOf(id: string): string | undefined {
    return this.quiet ? undefined : statusOf(id);
  }

  private isometric(x: number, y: number, z = 0): Point {
    return this.relief ? [(x - y) * COS, (x + y) / 2 - z] : [x, y];
  }

  /** Un bloc en relief ; rend la place qu'il prend. */
  private raisedBlock(el: SVGElement, p: ProjectView, r: Rect): Box {
    const z = heightOf(p.id);
    const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.width, r.y + r.height];

    const [T, Rr, B, L] = [
      this.isometric(x0, y0, z),
      this.isometric(x1, y0, z),
      this.isometric(x1, y1, z),
      this.isometric(x0, y1, z),
    ];

    const down = ([x, y]: Point): Point => [x, y + z];
    const sh = Math.min(TOWER.mostShadow, z * TOWER.shadow);

    el.append(
      g('title', {}, `${p.name}, ${n(p.lines, 'ligne')}`),
      poly(
        [
          down(Rr),
          this.isometric(x1 + sh, y0 + sh * TOWER.slant),
          this.isometric(x1 + sh, y1 + sh * TOWER.slant),
          down(B),
        ],
        {
          class: 'shade',
        },
      ),
      poly([L, B, down(B), down(L)], { class: 'l' }),
      poly([Rr, B, down(B), down(Rr)], { class: 'r' }),
      poly([T, Rr, B, L], { class: 't' }),
    );

    this.tops.set(p.id, this.isometric(r.x + r.width / 2, r.y + r.height / 2, z));

    this.free.block(
      L[0] + TOWER.airX,
      T[1] + TOWER.airY,
      Rr[0] - L[0] - 2 * TOWER.airX,
      B[1] + z - T[1] - 2 * TOWER.airY,
      HIDING.tower,
    );

    return [L[0], T[1], Rr[0], B[1] + z];
  }

  /** Un bloc vu du dessus, son nom écrit dessus ; rend la place qu'il prend. */
  private flatBlock(el: SVGElement, p: ProjectView, r: Rect, s?: string): Box {
    const o = s ? FLAT_BLOCK.changedShadow : FLAT_BLOCK.shadow;

    el.append(
      g('rect.shade', { x: r.x + o, y: r.y + o, width: r.width, height: r.height, rx: 8 }),
      g('rect.t', { x: r.x, y: r.y, width: r.width, height: r.height, rx: 8 }),
    );

    const { one, two, size } = nameLines(p.name, r.width);
    const x = r.x + r.width / 2;
    const nameY = r.y + (s ? FLAT_BLOCK.nameAboveStatusY : FLAT_BLOCK.nameY);
    const secondY = r.y + (s ? FLAT_BLOCK.secondAboveStatusY : FLAT_BLOCK.secondY);
    const statusY = r.y + (two ? FLAT_BLOCK.statusUnderTwoY : FLAT_BLOCK.statusY);

    el.append(
      g('title', {}, `${p.name}, ${n(p.lines, 'ligne')}`),
      this.written('text', one, x, nameY - (two ? FLAT_BLOCK.twoLinesUp : 0), size),
      ...(two ? [this.written('text', two, x, secondY, size)] : []),
      ...(s ? [this.written('text.st', s, x, statusY, FLAT_BLOCK.statusSize)] : []),
    );

    this.free.block(r.x, r.y, r.width, r.height, HIDING.block);

    return [r.x, r.y, r.x + r.width, r.y + r.height];
  }

  private arc(from: string, to: string, up?: number): Curve {
    const [a, b] = [this.tops.get(from)!, this.tops.get(to)!];
    const k = [from, to].sort().join();
    const nth = this.bridges.get(k) ?? 0;

    this.bridges.set(k, nth + 1);

    const lift =
      (BRIDGE.rise + BRIDGE.perLength * Math.hypot(b[0] - a[0], b[1] - a[1]) + nth * BRIDGE.next) * (up ?? 1);

    return (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - ARCH * lift * t * (1 - t)];
  }

  private trace(fn: Curve, t0 = 0, t1 = 1): Point[] {
    return Array.from({ length: BRIDGE.steps + 1 }, (_, i) => fn(t0 + ((t1 - t0) * i) / BRIDGE.steps));
  }

  private line(pts: Point[]): string {
    return `M${pts.map((p) => p.map((x) => x.toFixed(1)).join(' ')).join('L')}`;
  }

  private head(pts: Point[], size: number): SVGPathElement {
    const [b, a] = [pts.at(-1)!, pts.at(-2)!];

    return g('path.head', {
      d: `M${ARROW.tip} 0L${-size * ARROW.length} ${-size}V${size}Z`,
      transform: `translate(${b[0].toFixed(1)} ${b[1].toFixed(1)}) rotate(${((Math.atan2(b[1] - a[1], b[0] - a[0]) * HALF_TURN) / Math.PI).toFixed(1)})`,
    });
  }

  private street(from: string, to: string, cls: string, info: Info): Point[] | undefined {
    const pts = this.route(from, to);

    if (!pts) return;
    const q = this.relief ? pts.map((p) => this.isometric(...p)) : pts;

    const tip: Point[] = this.relief
      ? q
      : [
          ...q.slice(0, -1),
          [
            q.at(-1)![0] - ARROW.gap * Math.sign(q.at(-1)![0] - q.at(-2)![0]),
            q.at(-1)![1] - ARROW.gap * Math.sign(q.at(-1)![1] - q.at(-2)![1]),
          ],
        ];

    this.add(
      'roads',
      g(
        `g.link.${cls}`,
        {},
        g('path.ln', { d: this.line(tip) }),
        this.relief ? null : this.head(tip, ARROW.street),
      ),
      'edge',
      info,
    );

    return q;
  }

  private longest(pts: Point[]): [Point, Point][] {
    return pts
      .slice(1)
      .map((p, i): [number, Point, Point] => [Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), pts[i], p])
      .sort((a, b) => b[0] - a[0])
      .map(([, a, b]): [Point, Point] => [a, b]);
  }

  private mid([a, b]: [Point, Point], t = 0.5): Point {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  private ribbon(cls: string, pts: Point[], arrow = true): SVGGElement {
    return g(
      `g.link.${cls}`,
      {},
      g('path.halo', { d: this.line(pts) }),
      g('path.ln', { d: this.line(pts) }),
      arrow ? this.head(pts, ARROW.bridge) : null,
    );
  }

  private label(text: string, spots: Point[], cls: string, info: Info, fn?: () => void): SVGElement {
    const F = this.relief ? this.fontSize * LABEL.size : ABOVE.label;
    const w = textWidth(text, F) + F * LABEL.margins;
    const h = F * LABEL.height;
    const at = this.free.put(spots, w, h, HIDING.label);

    this.grow(at.x, at.y);
    this.grow(at.x + w, at.y + h);

    return this.add(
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
        g('text', { x: at.centerX, y: at.centerY + F * LABEL.baseline, 'font-size': F }, text),
      ),
      'pill',
      info,
      [at.x, at.y, at.x + w, at.y + h],
    );
  }

  private along(fn: Curve): Point[] {
    return BRIDGE_STEPS.flatMap((t): Point[] => {
      const [x, y] = fn(t);

      return around(x, y, BRIDGE_SPOTS);
    });
  }

  /** Une passerelle rompue : deux bouts, et des débris au milieu. */
  private brokenBridge(fn: Curve, info: Info): void {
    const [x, y] = fn(DEBRIS.at);

    this.add(
      'arcs',
      g(
        'g.link.cut',
        {},
        BROKEN_ENDS.map(([a, b]) => {
          const pts = this.trace(fn, a, b);

          return [g('path.halo', { d: this.line(pts) }), g('path.ln', { d: this.line(pts) })];
        }),
        g(
          'g.debris',
          { transform: `translate(${x.toFixed(1)} ${(y + DEBRIS.fall).toFixed(1)})` },
          g('rect', { x: -26, y: -8, width: 34, height: 11, transform: 'rotate(38)' }),
          g('rect', { x: 12, y: 24, width: 24, height: 11, transform: 'rotate(-24)' }),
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
      g(
        'g.ask',
        {},
        g('path', { d: `M${x} ${y}V${y - ROOF_ASK.stem}` }),
        g('circle', { cx: x, cy: y - ROOF_ASK.center, r: ROOF_ASK.radius }),
        g('text', { x, y: y - ROOF_ASK.textY, 'font-size': 21 }, '?'),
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
        const l = wanted.shift()!;

        if (!l.done) {
          l.done = true;
          l.run();
        }
      }

      then();
      if (wanted.length) this.ask = requestAnimationFrame(step);
    };

    if (wanted.length) this.ask = requestAnimationFrame(step);
  }

  private paint(t?: MapTarget): void {
    const near = nearOf(t);
    let from = 0;

    this.svg.classList.toggle('focus', !!t);

    const dress = () => {
      for (const i of from ? this.items.slice(from) : this.items) {
        const on = shows(i, t, near);

        i.element.classList.toggle('lit', !!t && on);
        i.element.classList.toggle('dim', !on);
        i.element.classList.toggle('off', LARGE && !on && (i.kind === 'edge' || i.kind === 'pill'));
      }

      from = this.items.length;
    };

    dress();
    if (LARGE)
      this.drawLinks(
        t
          ? this.lazy.filter(
              (l) =>
                !l.done &&
                (t.module !== undefined
                  ? l.modules.includes(t.module)
                  : l.modules.every((m) => near!.has(m))),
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
