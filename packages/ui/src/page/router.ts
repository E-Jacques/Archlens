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
const DIRECTIONS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

const SIDES = DIRECTIONS.length;
const [RIGHT, DOWN, LEFT, UP] = [0, 1, 2, 3];
const opposite = (direction: number): number => (direction + 2) % SIDES;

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

const doorKey = (id: string, door: Door): string => `${id}|${door.direction}|${door.x}|${door.y}`;

/** File de priorité : le plus petit coût sort d'abord. */
class Heap {
  private readonly items: [number, number][] = [];

  get length(): number {
    return this.items.length;
  }

  push(cost: number, node: number): void {
    this.items.push([cost, node]);
    let index = this.items.length - 1;

    while (index) {
      const parent = (index - 1) >> 1;

      if (this.items[parent][0] <= this.items[index][0]) break;
      this.swap(parent, index);
      index = parent;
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
    let index = 0;

    for (;;) {
      let child = 2 * index + 1;

      if (child >= items.length) break;
      if (child + 1 < items.length && items[child + 1][0] < items[child][0]) child++;
      if (items[index][0] <= items[child][0]) break;
      this.swap(child, index);
      index = child;
    }
  }

  private swap(first: number, second: number): void {
    [this.items[first], this.items[second]] = [this.items[second], this.items[first]];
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

  costOf(node: number): number {
    return this.turnOf[node] === this.turn ? this.cost[node] : Infinity;
  }

  reach(node: number, cost: number): void {
    if (this.turnOf[node] !== this.turn) {
      this.turnOf[node] = this.turn;
      this.from[node] = -1;
    }

    this.cost[node] = cost;
  }

  comeFrom(node: number, previous: number): void {
    this.from[node] = previous;
  }

  before(node: number): number | undefined {
    return this.turnOf[node] === this.turn && this.from[node] >= 0 ? this.from[node] : undefined;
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
    for (const rectangle of rects.values()) this.build(rectangle);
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

  private build(rectangle: Rect): void {
    const [first, second, cost, direction] = this.cellsOf(rectangle);

    for (
      let otherIndex = Math.max(0, second - 1);
      otherIndex <= Math.min(this.rows - 1, direction + 1);
      otherIndex++
    )
      for (let index = Math.max(0, first - 1); index <= Math.min(this.columns - 1, cost + 1); index++) {
        const inside = index >= first && index <= cost && otherIndex >= second && otherIndex <= direction;
        const at = otherIndex * this.columns + index;

        this.wall[at] = inside ? INSIDE : Math.max(BESIDE, this.wall[at]);
      }
  }

  private cell(x: number, y: number): Point {
    return [Math.round((x - this.bounds.x) / this.step), Math.round((y - this.bounds.y) / this.step)];
  }

  private cellsOf(rectangle: Rect): Target {
    return [
      ...this.cell(rectangle.x, rectangle.y),
      ...this.cell(rectangle.x + rectangle.width, rectangle.y + rectangle.height),
    ];
  }

  /** Points d'accroche sur les quatre côtés, juste hors du bloc. */
  private doors(rectangle: Rect): Door[] {
    const out: Door[] = [];

    const side = (direction: number, x: number, y: number, off: number) => {
      const [index, otherIndex] = this.cell(x, y);

      out.push({
        direction,
        column: index + DIRECTIONS[direction][0] * CLEARANCE,
        row: otherIndex + DIRECTIONS[direction][1] * CLEARANCE,
        x,
        y,
        off,
      });
    };

    for (const offset of [0, -1, 1]) {
      const [offsetX, offsetY] = [
        offset * rectangle.width * DOOR_SPREAD,
        offset * rectangle.height * DOOR_SPREAD,
      ];

      side(
        RIGHT,
        rectangle.x + rectangle.width,
        rectangle.y + rectangle.height / 2 + offsetY,
        Math.abs(offset),
      );

      side(LEFT, rectangle.x, rectangle.y + rectangle.height / 2 + offsetY, Math.abs(offset));

      side(
        DOWN,
        rectangle.x + rectangle.width / 2 + offsetX,
        rectangle.y + rectangle.height,
        Math.abs(offset),
      );

      side(UP, rectangle.x + rectangle.width / 2 + offsetX, rectangle.y, Math.abs(offset));
    }

    return out.filter(
      (door) => door.column >= 0 && door.row >= 0 && door.column < this.columns && door.row < this.rows,
    );
  }

  private fee(id: string, door: Door): number {
    return door.off * OFF_CENTER_COST + (this.busy.get(doorKey(id, door)) ?? 0) * BUSY_DOOR_COST;
  }

  private occupy(id: string, door: Door): void {
    const key = doorKey(id, door);

    this.busy.set(key, 1 + (this.busy.get(key) ?? 0));
  }

  private search(from: string, to: string): Goal | undefined {
    this.steps.restart();
    this.heap = new Heap();
    const target = this.cellsOf(this.rects.get(to)!);

    this.leave(from, target);

    const ends = new Map(
      this.doors(this.rects.get(to)!).map((door) => [
        (door.row * this.columns + door.column) * SIDES + opposite(door.direction),
        door,
      ]),
    );

    let goal: Goal | undefined;

    while (this.heap.length) {
      const [sum, node] = this.heap.pull();

      if (node === FOUND) break;
      const cost = this.steps.costOf(node);

      if (sum > cost + this.left(node, target) + EPSILON) continue;
      const end = ends.get(node);

      if (end) {
        const total = cost + this.fee(to, end);

        if (total < (goal?.cost ?? Infinity)) {
          goal = { cost: total, cell: node, end };
          this.heap.push(total, FOUND);
        }
      }

      this.advance(node, cost, target);
    }

    return goal;
  }

  /** Part de chaque porte du bloc de départ. */
  private leave(from: string, target: Target): void {
    this.starts = new Map();

    for (const door of this.doors(this.rects.get(from)!)) {
      const node = (door.row * this.columns + door.column) * SIDES + door.direction;
      const cost = this.fee(from, door);

      if (cost < this.steps.costOf(node)) {
        this.steps.reach(node, cost);
        this.starts.set(node, door);
        this.heap.push(cost + this.left(node, target), node);
      }
    }
  }

  /** Ce qu'il reste au moins à parcourir : on cherche d'abord du côté de l'arrivée. */
  private left(node: number, [first, second, cost, direction]: Target): number {
    const count = Math.floor(node / SIDES);
    const index = count % this.columns;
    const otherIndex = (count - index) / this.columns;

    return (
      Math.max(0, first - CLEARANCE - index, index - cost - CLEARANCE) +
      Math.max(0, second - CLEARANCE - otherIndex, otherIndex - direction - CLEARANCE)
    );
  }

  /** Un pas dans chaque direction, sauf en arrière. */
  private advance(node: number, otherCost: number, target: Target): void {
    const direction = node % SIDES;
    const count = (node - direction) / SIDES;
    const index = count % this.columns;
    const otherIndex = (count - index) / this.columns;

    for (let entered = 0; entered < SIDES; entered++) {
      if (opposite(entered) === direction) continue;
      const [x, y] = [index + DIRECTIONS[entered][0], otherIndex + DIRECTIONS[entered][1]];

      if (x < 0 || y < 0 || x >= this.columns || y >= this.rows) continue;
      const cell = y * this.columns + x;

      if (this.wall[cell] === INSIDE) continue;

      const cost =
        otherCost +
        1 +
        (entered === direction ? 0 : TURN_COST) +
        (this.wall[cell] ? BESIDE_COST : 0) +
        this.used[cell];

      const next = cell * SIDES + entered;

      if (cost < this.steps.costOf(next)) {
        this.steps.reach(next, cost);
        this.steps.comeFrom(next, node);
        this.heap.push(cost + this.left(next, target), next);
      }
    }
  }

  private wayTo(goal: number): number[] {
    const cells: number[] = [];
    let node: number | undefined = goal;

    for (; node !== undefined; node = this.steps.before(node)) {
      cells.unshift(node);
      if (this.starts.has(node) && this.steps.before(node) === undefined) break;
    }

    return cells;
  }

  private wear(cells: number[]): void {
    for (const cost of cells) {
      const count = Math.floor(cost / SIDES);

      this.used[count] += USED_COST;
      for (const offset of [1, -1, this.columns, -this.columns])
        if (count + offset >= 0 && count + offset < this.used.length)
          this.used[count + offset] += NEAR_USED_COST;
    }
  }

  /** Les bouts du chemin et ses tournants, sans les points du milieu d'une ligne droite. */
  private corners(cells: number[]): Point[] {
    const raw = cells.map((cost): Point => {
      const count = Math.floor(cost / SIDES);

      return [
        this.bounds.x + (count % this.columns) * this.step,
        this.bounds.y + Math.floor(count / this.columns) * this.step,
      ];
    });

    return raw.filter(
      (point, index) =>
        !index ||
        index === raw.length - 1 ||
        (raw[index - 1][0] === point[0]) !== (raw[index + 1][0] === point[0]) ||
        (raw[index - 1][1] === point[1]) !== (raw[index + 1][1] === point[1]),
    );
  }
}

/** Aligne le tronçon qui part de `i` sur sa porte, au pixel près. */
function snapToDoor(points: Point[], index: number, offset: number, door: Door): void {
  const axis = door.direction % 2 ? 0 : 1;
  const along = axis ? door.y : door.x;
  const was = points[index][axis];

  for (let target = index; points[target] && points[target][axis] === was; target += offset)
    points[target][axis] = along;
}

/** Le chemin complet, de porte à porte. */
function joined(points: Point[], start: Door, goal: Door): Point[] {
  let end = goal;

  if (points.length <= SHORT_PATH && start.direction % 2 === goal.direction % 2) {
    const axis = start.direction % 2 ? 0 : 1;
    const along = axis ? start.y : start.x;

    points.forEach((point) => (point[axis] = along));
    end = { ...goal, [axis ? 'y' : 'x']: along };
  } else {
    snapToDoor(points, 0, 1, start);
    snapToDoor(points, points.length - 1, -1, goal);
  }

  return ([[start.x, start.y], ...points, [end.x, end.y]] as Point[]).filter(
    (point, index, points) =>
      !index || point[0] !== points[index - 1][0] || point[1] !== points[index - 1][1],
  );
}

export function router(
  rects: Map<string, Rect>,
  bounds: Rect,
  step: number,
): (from: string, to: string) => Point[] | undefined {
  return new Router(rects, bounds, step).route;
}
