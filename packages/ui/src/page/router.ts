// Rues de la carte : des chemins à angles droits qui contournent les blocs.
import type { Point } from '../lib/nav.ts';
import type { Rect } from './map.ts';

/** Un point d'accroche : son côté (`d`), sa case, sa position, et son écart au milieu du côté. */
interface Door {
  direction: number;
  column: number;
  row: number;
  x: number;
  y: number;
  off: number;
}
/** L'arrivée trouvée : son coût, sa case orientée, sa porte. */
interface Goal {
  cost: number;
  cell: number;
  end: Door;
}
/** Cases du bloc visé : gauche, haut, droite, bas. */
type Target = [number, number, number, number];

/** Droite, bas, gauche, haut. Une case se note avec sa direction : `case * 4 + direction`. */
const DIR = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

const SIDES = DIR.length;
const [RIGHT, DOWN, LEFT, UP] = [0, 1, 2, 3];
const opposite = (d: number): number => (d + 2) % SIDES;

/** Ce que vaut une case : libre, au bord d'un bloc, ou dans un bloc. */
const BESIDE = 1;
const INSIDE = 2;

/** Ce que coûte un pas, en plus de sa longueur. */
const TURN_COST = 7;
const BESIDE_COST = 4;
/** Une rue déjà tracée repousse les suivantes, elle et ses voisines. */
const USED_COST = 9;
const NEAR_USED_COST = 3;
/** Une porte loin du milieu de son côté, ou déjà prise, coûte plus cher. */
const OFF_CENTER_COST = 3;
const BUSY_DOOR_COST = 60;

/** Écart des portes au milieu du côté, en part de sa longueur. */
const DOOR_SPREAD = 0.26;
/** Une porte et le chemin se tiennent à deux cases du bloc. */
const CLEARANCE = 2;
/** Dans la file : le meilleur chemin est connu. */
const FOUND = -1;
const EPSILON = 1e-6;
/** En dessous, un chemin n'a pas de tronçon du milieu : ses deux bouts se touchent. */
const SHORT_PATH = 3;

const doorKey = (id: string, p: Door): string => `${id}|${p.direction}|${p.x}|${p.y}`;

/** File de priorité : le plus petit coût sort d'abord. */
class Heap {
  private readonly items: [number, number][] = [];

  get length(): number {
    return this.items.length;
  }

  push(cost: number, k: number): void {
    this.items.push([cost, k]);
    let i = this.items.length - 1;

    while (i) {
      const parent = (i - 1) >> 1;

      if (this.items[parent][0] <= this.items[i][0]) break;
      this.swap(parent, i);
      i = parent;
    }
  }

  pull(): [number, number] {
    const top = this.items[0];
    const last = this.items.pop()!;

    if (this.items.length) {
      this.items[0] = last;
      this.sink();
    }

    return top;
  }

  private sink(): void {
    const { items } = this;
    let i = 0;

    for (;;) {
      let child = 2 * i + 1;

      if (child >= items.length) break;
      if (child + 1 < items.length && items[child + 1][0] < items[child][0]) child++;
      if (items[i][0] <= items[child][0]) break;
      this.swap(child, i);
      i = child;
    }
  }

  private swap(a: number, b: number): void {
    [this.items[a], this.items[b]] = [this.items[b], this.items[a]];
  }
}

/** Le meilleur coût de chaque case, et d'où l'on y vient. Les tableaux servent d'un chemin à l'autre : `turn` dit lesquelles valent. */
class Steps {
  private readonly cost: Float64Array;
  private readonly from: Int32Array;
  private readonly turnOf: Int32Array;
  private turn = 0;

  constructor(size: number) {
    this.cost = new Float64Array(size);
    this.from = new Int32Array(size);
    this.turnOf = new Int32Array(size);
  }

  restart(): void {
    this.turn++;
  }

  costOf(k: number): number {
    return this.turnOf[k] === this.turn ? this.cost[k] : Infinity;
  }

  reach(k: number, cost: number): void {
    if (this.turnOf[k] !== this.turn) {
      this.turnOf[k] = this.turn;
      this.from[k] = -1;
    }

    this.cost[k] = cost;
  }

  comeFrom(k: number, previous: number): void {
    this.from[k] = previous;
  }

  before(k: number): number | undefined {
    return this.turnOf[k] === this.turn && this.from[k] >= 0 ? this.from[k] : undefined;
  }
}

class Router {
  private readonly columns: number;
  private readonly rows: number;
  private readonly wall: Uint8Array;
  private readonly used: Float32Array;
  private readonly busy = new Map<string, number>();
  private readonly steps: Steps;
  private heap = new Heap();
  private starts = new Map<number, Door>();

  private readonly rects: Map<string, Rect>;
  private readonly bounds: Rect;
  private readonly step: number;

  constructor(rects: Map<string, Rect>, bounds: Rect, step: number) {
    this.rects = rects;
    this.bounds = bounds;
    this.step = step;
    this.columns = Math.ceil(bounds.width / step) + 1;
    this.rows = Math.ceil(bounds.height / step) + 1;
    this.wall = new Uint8Array(this.columns * this.rows);
    this.used = new Float32Array(this.columns * this.rows);
    this.steps = new Steps(this.columns * this.rows * SIDES);
    for (const r of rects.values()) this.build(r);
  }

  readonly route = (from: string, to: string): Point[] | undefined => {
    const goal = this.search(from, to);

    if (!goal) return;
    const cells = this.wayTo(goal.cell);
    const start = this.starts.get(cells[0])!;

    this.occupy(from, start);
    this.occupy(to, goal.end);
    this.wear(cells);

    return joined(this.corners(cells), start, goal.end);
  };

  private build(r: Rect): void {
    const [a, b, c, d] = this.cellsOf(r);

    for (let j = Math.max(0, b - 1); j <= Math.min(this.rows - 1, d + 1); j++)
      for (let i = Math.max(0, a - 1); i <= Math.min(this.columns - 1, c + 1); i++) {
        const inside = i >= a && i <= c && j >= b && j <= d;
        const at = j * this.columns + i;

        this.wall[at] = inside ? INSIDE : Math.max(BESIDE, this.wall[at]);
      }
  }

  private cell(x: number, y: number): Point {
    return [Math.round((x - this.bounds.x) / this.step), Math.round((y - this.bounds.y) / this.step)];
  }

  private cellsOf(r: Rect): Target {
    return [...this.cell(r.x, r.y), ...this.cell(r.x + r.width, r.y + r.height)];
  }

  /** Points d'accroche sur les quatre côtés, juste hors du bloc. */
  private doors(r: Rect): Door[] {
    const out: Door[] = [];

    const side = (d: number, x: number, y: number, off: number) => {
      const [i, j] = this.cell(x, y);

      out.push({
        direction: d,
        column: i + DIR[d][0] * CLEARANCE,
        row: j + DIR[d][1] * CLEARANCE,
        x,
        y,
        off,
      });
    };

    for (const o of [0, -1, 1]) {
      const [ox, oy] = [o * r.width * DOOR_SPREAD, o * r.height * DOOR_SPREAD];

      side(RIGHT, r.x + r.width, r.y + r.height / 2 + oy, Math.abs(o));
      side(LEFT, r.x, r.y + r.height / 2 + oy, Math.abs(o));
      side(DOWN, r.x + r.width / 2 + ox, r.y + r.height, Math.abs(o));
      side(UP, r.x + r.width / 2 + ox, r.y, Math.abs(o));
    }

    return out.filter((p) => p.column >= 0 && p.row >= 0 && p.column < this.columns && p.row < this.rows);
  }

  private fee(id: string, p: Door): number {
    return p.off * OFF_CENTER_COST + (this.busy.get(doorKey(id, p)) ?? 0) * BUSY_DOOR_COST;
  }

  private occupy(id: string, p: Door): void {
    const key = doorKey(id, p);

    this.busy.set(key, 1 + (this.busy.get(key) ?? 0));
  }

  private search(from: string, to: string): Goal | undefined {
    this.steps.restart();
    this.heap = new Heap();
    const target = this.cellsOf(this.rects.get(to)!);

    this.leave(from, target);

    const ends = new Map(
      this.doors(this.rects.get(to)!).map((p) => [
        (p.row * this.columns + p.column) * SIDES + opposite(p.direction),
        p,
      ]),
    );

    let goal: Goal | undefined;

    while (this.heap.length) {
      const [sum, k] = this.heap.pull();

      if (k === FOUND) break;
      const c = this.steps.costOf(k);

      if (sum > c + this.left(k, target) + EPSILON) continue;
      const end = ends.get(k);

      if (end) {
        const t = c + this.fee(to, end);

        if (t < (goal?.cost ?? Infinity)) {
          goal = { cost: t, cell: k, end };
          this.heap.push(t, FOUND);
        }
      }

      this.advance(k, c, target);
    }

    return goal;
  }

  /** Part de chaque porte du bloc de départ. */
  private leave(from: string, target: Target): void {
    this.starts = new Map();

    for (const p of this.doors(this.rects.get(from)!)) {
      const k = (p.row * this.columns + p.column) * SIDES + p.direction;
      const c = this.fee(from, p);

      if (c < this.steps.costOf(k)) {
        this.steps.reach(k, c);
        this.starts.set(k, p);
        this.heap.push(c + this.left(k, target), k);
      }
    }
  }

  /** Ce qu'il reste au moins à parcourir : on cherche d'abord du côté de l'arrivée. */
  private left(k: number, [a, b, c, d]: Target): number {
    const n = Math.floor(k / SIDES);
    const i = n % this.columns;
    const j = (n - i) / this.columns;

    return (
      Math.max(0, a - CLEARANCE - i, i - c - CLEARANCE) + Math.max(0, b - CLEARANCE - j, j - d - CLEARANCE)
    );
  }

  /** Un pas dans chaque direction, sauf en arrière. */
  private advance(k: number, c: number, target: Target): void {
    const d = k % SIDES;
    const n = (k - d) / SIDES;
    const i = n % this.columns;
    const j = (n - i) / this.columns;

    for (let e = 0; e < SIDES; e++) {
      if (opposite(e) === d) continue;
      const [x, y] = [i + DIR[e][0], j + DIR[e][1]];

      if (x < 0 || y < 0 || x >= this.columns || y >= this.rows) continue;
      const m = y * this.columns + x;

      if (this.wall[m] === INSIDE) continue;
      const cost = c + 1 + (e === d ? 0 : TURN_COST) + (this.wall[m] ? BESIDE_COST : 0) + this.used[m];
      const next = m * SIDES + e;

      if (cost < this.steps.costOf(next)) {
        this.steps.reach(next, cost);
        this.steps.comeFrom(next, k);
        this.heap.push(cost + this.left(next, target), next);
      }
    }
  }

  private wayTo(goal: number): number[] {
    const cells: number[] = [];
    let k: number | undefined = goal;

    for (; k !== undefined; k = this.steps.before(k)) {
      cells.unshift(k);
      if (this.starts.has(k) && this.steps.before(k) === undefined) break;
    }

    return cells;
  }

  private wear(cells: number[]): void {
    for (const c of cells) {
      const n = Math.floor(c / SIDES);

      this.used[n] += USED_COST;
      for (const o of [1, -1, this.columns, -this.columns])
        if (n + o >= 0 && n + o < this.used.length) this.used[n + o] += NEAR_USED_COST;
    }
  }

  /** Les bouts du chemin et ses tournants, sans les points du milieu d'une ligne droite. */
  private corners(cells: number[]): Point[] {
    const raw = cells.map((c): Point => {
      const n = Math.floor(c / SIDES);

      return [
        this.bounds.x + (n % this.columns) * this.step,
        this.bounds.y + Math.floor(n / this.columns) * this.step,
      ];
    });

    return raw.filter(
      (p, i) =>
        !i ||
        i === raw.length - 1 ||
        (raw[i - 1][0] === p[0]) !== (raw[i + 1][0] === p[0]) ||
        (raw[i - 1][1] === p[1]) !== (raw[i + 1][1] === p[1]),
    );
  }
}

/** Aligne le tronçon qui part de `i` sur sa porte, au pixel près. */
function snap(pts: Point[], i: number, o: number, door: Door): void {
  const ax = door.direction % 2 ? 0 : 1;
  const v = ax ? door.y : door.x;
  const was = pts[i][ax];

  for (let q = i; pts[q] && pts[q][ax] === was; q += o) pts[q][ax] = v;
}

/** Le chemin complet, de porte à porte. */
function joined(pts: Point[], start: Door, goal: Door): Point[] {
  let end = goal;

  if (pts.length <= SHORT_PATH && start.direction % 2 === goal.direction % 2) {
    const ax = start.direction % 2 ? 0 : 1;
    const v = ax ? start.y : start.x;

    pts.forEach((p) => (p[ax] = v));
    end = { ...goal, [ax ? 'y' : 'x']: v };
  } else {
    snap(pts, 0, 1, start);
    snap(pts, pts.length - 1, -1, goal);
  }

  return ([[start.x, start.y], ...pts, [end.x, end.y]] as Point[]).filter(
    (p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1],
  );
}

export function router(
  rects: Map<string, Rect>,
  bounds: Rect,
  step: number,
): (from: string, to: string) => Point[] | undefined {
  return new Router(rects, bounds, step).route;
}
