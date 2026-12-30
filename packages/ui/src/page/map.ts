// Carte du dépôt : un bloc par module, un plateau par système. Même plan au sol pour les deux affichages.
import { g } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Pad, type Point, type Camera } from '../lib/nav.ts';
import { n, uniq } from '../lib/text.ts';
import { byId, nice, projects, R, SEV, V } from './data.ts';
import { router } from './router.ts';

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
export const LARGE = code.length > 14;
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
export type Mark = { f: number; text: string } & (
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
    f: i,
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
    f: i,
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
  const pill = (text: string): Mark[] => [{ f: i, kind: 'pill', at: ms[0], text }];

  if (f.rule === 'INTERFACE-SUPPRIMEE') {
    const cuts = brokenMarks(i, ms);

    if (cuts.length) return cuts;
  }

  if (REF_RULES[f.rule]) {
    const refs = refMarksOf(i, ms, REF_RULES[f.rule]);

    if (refs.length) return refs;
  }

  if (f.rule === 'CANAL-SANS-EMETTEUR' || f.rule === 'CANAL-SANS-ABONNE')
    return [{ f: i, kind: 'ask', at: ms[0], text: `${QUOTED_NAME.exec(f.title)?.[1] ?? 'canal'} ?` }];

  if (f.rule === 'CYCLE-PACKAGES') {
    const p = f.title.split(' : ').pop()!.split(' ↔ ').map(last);

    return [
      { f: i, kind: 'ring', at: ms[0], text: p.length > 2 ? `cycle, ${p.length} packages` : p.join(' ↔ ') },
    ];
  }

  if (f.rule === 'DOUBLON') return pill(`${f.title.split(' ')[0]} × 2`);
  if (f.rule === 'CONTRAT-MODIFIE' && ms.length > 1)
    return nets
      .filter((l) => ms.includes(l.from) && ms.includes(l.to))
      .slice(0, 1)
      .map((l): Mark => ({ f: i, kind: 'net', from: l.from, to: l.to, text: 'contrat modifié' }))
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

    return { ...x, to: [...x.to], text: text.length > 30 ? `${text.slice(0, 29)}…` : text };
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
  w: number;
  h: number;
  c: number;
  top: number;
}
type Placed = Tray & { u: number; v: number };
type Priced = Placed & { cost: number };
/** Où va chaque module, et chaque plateau. */
interface GroundPlan {
  at: Map<string, { u: number; v: number }>;
  plates: Placed[];
}

/** Écart entre deux plateaux, en cases. */
const GAP = 0.6;

/** Les places à essayer : le coin, puis à droite et en dessous de chaque plateau posé. */
const spotsBeside = (done: Placed[]): Point[] => [
  [0, 0],
  ...done.flatMap((d): Point[] => [
    [d.u + d.w + GAP, d.v],
    [d.u, d.v + d.h + GAP],
    [0, d.v + d.h + GAP],
    [d.u + d.w + GAP, 0],
  ]),
];

/** Un petit plateau peut se poser dans les deux sens. */
const shapesOf = (o: Tray): Point[] =>
  o.c > 1 && o.c < 4
    ? [
        [o.w, o.h],
        [o.h, o.w],
      ]
    : [[o.w, o.h]];

const overlaps = (b: Placed, d: Placed): boolean =>
  b.u < d.u + d.w + GAP - 1e-6 &&
  d.u < b.u + b.w + GAP - 1e-6 &&
  b.v < d.v + d.h + GAP - 1e-6 &&
  d.v < b.v + b.h + GAP - 1e-6;

function groundPlan(): GroundPlan {
  return new GroundPlanner().run();
}

class GroundPlanner {
  private readonly weight = new Map<string, number>();
  private ties!: Tie[];
  private readonly of = new Map<string, Tie[]>();
  private readonly at = new Map<string, { u: number; v: number }>();
  private readonly boxes = V.systems.map((s): Tray => {
    const c = s.modules.length;
    const w = c <= 3 ? c : c === 4 ? 2 : Math.ceil(Math.sqrt(c * 1.3));

    return {
      id: s.id,
      ids: s.modules,
      w,
      h: Math.ceil(c / w),
      c,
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
      this.boxes.length <= 5
        ? this.perms(this.boxes)
        : [[...this.boxes].sort((a, b) => b.c - a.c), [...this.boxes].sort((a, b) => b.top - a.top)];

    this.settleInside();
    let best: ReturnType<typeof this.lay> | undefined;

    for (const o of orders) {
      const r = this.lay(o);

      if (!best || r.cost < best.cost - 1e-6) best = r;
    }

    this.at.clear();

    best?.done.forEach(this.seat);

    best?.done.forEach((b) => this.swap(b.ids));

    return { at: this.at, plates: best?.done ?? [] };
  }

  private readonly lay = (order: Tray[]): { done: Priced[]; cost: number } => {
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
    b.ids.forEach((m, i) => this.at.set(m, { u: b.u + (i % b.w) + 0.5, v: b.v + Math.floor(i / b.w) + 0.5 }));

  private weigh(): void {
    roads.forEach((r) => this.tie(r.from, r.to, 2));

    nets.forEach((l) => this.tie(l.from, l.to, 1));

    marks.forEach((m) => m.to && this.tie(m.from, m.to, 1));
  }

  private tallestBehind(): void {
    // Du plus gros au plus petit, sur les cases du fond vers l'avant.
    for (const b of this.boxes) {
      const deep = (i: number) => (i % b.w) + Math.floor(i / b.w);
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
      this.seat({ ...b, u: 0, v: 0 });
      this.swap(b.ids);

      b.ids = [...b.ids].sort(
        (x, y) => this.at.get(x)!.v - this.at.get(y)!.v || this.at.get(x)!.u - this.at.get(y)!.u,
      );

      this.at.clear();
    });
  }

  private tie(a: string, b: string, w: number): void {
    if (a === b || !systemOf.has(a) || !systemOf.has(b)) return;
    const k = a < b ? `${a}\n${b}` : `${b}\n${a}`;

    this.weight.set(k, (this.weight.get(k) ?? 0) + w);
  }

  private len(ts: Tie[]): number {
    return ts.reduce((s, [a, b, w]) => {
      const [p, q] = [this.at.get(a), this.at.get(b)];

      return p && q ? s + w * Math.hypot(p.u - q.u, p.v - q.v) ** 1.3 : s;
    }, 0);
  }

  /** Échange les modules posés à la même profondeur : la taille décide du reste. */
  private swap(ids: string[]): void {
    for (let round = 0, moved = true; moved && round < 12; round++) {
      moved = false;

      for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++) {
          const [a, b] = [ids[i], ids[j]];

          if (Math.abs(this.at.get(a)!.u + this.at.get(a)!.v - this.at.get(b)!.u - this.at.get(b)!.v) > 1e-6)
            continue;
          const ts = [...(this.of.get(a) ?? []), ...(this.of.get(b) ?? [])];
          const [p, q, before] = [this.at.get(a)!, this.at.get(b)!, this.len(ts)];

          this.at.set(a, q);
          this.at.set(b, p);

          if (this.len(ts) < before - 1e-6) moved = true;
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

      sum += z * (p.u + p.v);
      all += z;
    }

    return sum / (all || 1);
  }

  /** Ce que coûte un plateau à cette place : un plan étalé, des liens longs, des tours devant. */
  private priceOf(b: Placed, done: Placed[]): number {
    const W = Math.max(b.u + b.w, ...done.map((d) => d.u + d.w));
    const H = Math.max(b.v + b.h, ...done.map((d) => d.v + d.h));

    return (W + H) * 3 + Math.abs(W - H * 1.25) * 1.5 + this.len(this.ties) * 0.35 + this.depth() * 4;
  }

  private cheapest(o: Tray, done: Placed[]): Priced {
    let best: Priced | undefined;

    for (const [w, h] of shapesOf(o))
      for (const [u, v] of spotsBeside(done)) {
        const b = { ...o, u, v, w, h };

        if (done.some((d) => overlaps(b, d))) continue;
        this.seat(b);
        const cost = this.priceOf(b, done);

        if (!best || cost < best.cost - 1e-6) best = { ...b, cost };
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
  w: number;
  h: number;
}

// ---------------------------------------------------------------- Dessin
export let ruler: CanvasRenderingContext2D | undefined;

export const textWidth = (t: string, size: number): number => {
  ruler ??= document.createElement('canvas').getContext('2d')!;
  ruler.font = `700 ${size}px "Albert Sans",sans-serif`;

  return ruler.measureText(t).width;
};

/** Choisit pour chaque étiquette la place où elle cache le moins de choses. */
export function placer() {
  const taken: (Rect & { k: number })[] = [];

  const hit = (a: Rect) =>
    taken.reduce(
      (s, b) =>
        s +
        b.k *
          Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
          Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)),
      0,
    );

  return {
    block: (x: number, y: number, w: number, h: number, k: number) => taken.push({ x, y, w, h, k }),
    put(spots: Point[], w: number, h: number, k: number) {
      let best!: Rect & { cx: number; cy: number; c: number };

      spots.forEach(([cx, cy], i) => {
        const b = { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy };
        const c = hit(b) + i * 40;

        if (!best || c < best.c) best = { ...b, c };
      });

      taken.push({ x: best.x - 5, y: best.y - 5, w: w + 10, h: h + 10, k });

      return best;
    },
  };
}

export const COS = Math.cos(Math.PI / 6);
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
  pad?: Pad;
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
  mods?: string[];
  f?: number[];
  pair?: boolean;
}
interface Item {
  el: SVGElement;
  kind: 'slab' | 'mod' | 'edge' | 'pill';
  mods: string[];
  f: number[];
  pair?: boolean;
  b?: Box;
}
/** Bords d'un plateau : `B`, `L`, `R` en relief ; `x`, `y`, `w` vu du dessus. */
interface Plate {
  s: System;
  B: Point;
  L: Point;
  R: Point;
  x: number;
  y: number;
  w: number;
}

/** Les modules que la cible concerne. */
function nearOf(t?: MapTarget): Set<string> | undefined {
  if (t?.module !== undefined) return neighbours(t.module);
  if (t?.system !== undefined) return new Set(systems.get(t.system)?.modules);
  if (t?.finding !== undefined) return new Set(V.findings[t.finding].modules);
}

/** Cet élément reste-t-il net ? Sans cible, une grande carte n'allume que ses modules et ses constats. */
function shows(i: Item, t?: MapTarget, near?: Set<string>): boolean {
  if (!t) return !LARGE || i.kind === 'slab' || i.kind === 'mod' || i.f.length > 0;
  if (i.kind === 'slab') return i.mods.some((m) => near!.has(m));
  if (i.kind === 'mod') return near!.has(i.mods[0]);
  if (t.finding !== undefined) return i.f.includes(t.finding);

  return t.system !== undefined ? i.mods.every((m) => near!.has(m)) : i.mods.includes(t.module!);
}

/** Le nom d'un bloc et sa taille ; trop long, il se coupe en deux lignes, à un tiret ou une barre. */
function nameLines(name: string, room: number): { one: string; two?: string; size: number } {
  let size = 21;

  while (size > 13 && textWidth(name, size) > room - 16) size--;
  if (textWidth(name, size) <= room - 16) return { one: name, size };

  const middle = name.length / 2;
  const breaks = [...name.matchAll(WORD_BREAK)].map((q) => q.index + 1);
  const at = breaks.sort((x, y) => Math.abs(x - middle) - Math.abs(y - middle))[0] ?? 20;
  const [one, two] = [name.slice(0, at), name.slice(at)];

  while (two && size > 11 && Math.max(textWidth(one, size), textWidth(two, size)) > room - 12) size--;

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
  private readonly o: RepoMapOptions;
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
  private readonly box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  private signs!: Mark[];
  private readonly free = placer();
  private readonly tops = new Map<string, Point>();
  private readonly rects = new Map<string, Rect>();
  private readonly SX: number;
  private readonly SY: number;
  private FS!: number;
  // Plateaux
  private readonly plates: Plate[] = [];
  // Blocs, du fond vers l'avant
  private readonly order = [...plan.at].sort((x, y) => x[1].u + x[1].v - y[1].u - y[1].v);
  // Passerelles : échanges réseau et liens fautifs. En relief elles enjambent les blocs.
  private readonly bridges = new Map<string, number>();
  // Les noms et les étiquettes évitent les passerelles en faute et les points d'interrogation.
  private readonly cuts = new Map<Mark, Curve>();
  private FL!: number;
  private route!: (from: string, to: string) => Point[] | undefined;
  private readonly lazy: { mods: string[]; run: () => void; done?: boolean }[] = [];
  private plainRoads!: typeof roads;
  // ---- Mise en avant, cadrage, déplacement
  private held: MapTarget | undefined;
  private ask: number | undefined;
  // La souris qui traverse la carte ne demande rien : elle doit s'arrêter sur un bloc.
  private soon: number | undefined;
  private whole!: Box;
  private cam!: Camera;

  constructor(o: RepoMapOptions) {
    this.o = o;
    this.relief = this.o.relief;
    this.quiet = this.o.quiet;
    this.frame = this.o.frame;
    this.onmodule = this.o.onmodule;
    this.onsystem = this.o.onsystem;
    this.onflow = this.o.onflow;
    this.onfinding = this.o.onfinding;
    this.SX = this.relief ? 190 : 252;
    this.SY = this.relief ? 190 : 168;
  }

  run(): RepoMap {
    for (const k of ['slabs', 'roads', 'blocks', 'names', 'arcs', 'pills'])
      this.svg.append((this.layer[k] = g(`g.${k}`)));

    this.signs = this.quiet ? [] : marks;

    const refMarks = new Set(this.signs.filter((m) => m.kind === 'ref').map((m) => `${m.from}>${m.to}`));

    this.placeRects();
    this.FS = this.textSize();

    this.drawPlates();
    this.drawBlocks();

    this.keepBridgesClear();
    this.nameModules();
    this.FL = this.relief ? this.FS * 0.88 : 19;

    this.nameSystems();

    // Liens de code : des rues au sol. Sur une grande carte, seulement à la demande.
    this.route = router(this.rects, this.ground(), this.relief ? 9.5 : 10);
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
    const BW = this.relief ? 87 : 180;
    const BH = this.relief ? 87 : 78;
    const drop = this.relief ? 0 : 14;

    for (const [id, p] of plan.at)
      this.rects.set(id, { x: p.u * this.SX - BW / 2, y: p.v * this.SY - BH / 2 + drop, w: BW, h: BH });
  }

  /** Taille des textes : constante à l'écran, même quand la carte s'étend. */
  private textSize(): number {
    const wide = this.relief
      ? Math.max(...plan.plates.map((p) => (p.u + p.w) * 1), 1) * this.SX * COS +
        Math.max(...plan.plates.map((p) => p.v + p.h), 1) * this.SY * COS
      : Math.max(...plan.plates.map((p) => p.u + p.w), 1) * this.SX;

    return Math.min(44, Math.max(21, wide / (PHONE.matches ? 46 : 58)));
  }

  /** Le terrain des rues : tous les blocs, et de quoi en faire le tour. */
  private ground(): Rect {
    const all = {
      x: Math.min(...[...this.rects.values()].map((r) => r.x)) - 70,
      y: Math.min(...[...this.rects.values()].map((r) => r.y)) - 60,
    } as Rect;

    all.w = Math.max(...[...this.rects.values()].map((r) => r.x + r.w)) + 70 - all.x;
    all.h = Math.max(...[...this.rects.values()].map((r) => r.y + r.h)) + 70 - all.y;

    return all;
  }

  private aimCamera(): void {
    const margin = this.relief ? 24 : 16;

    this.whole = [
      this.box.x0 - margin,
      this.box.y0 - margin,
      this.box.x1 - this.box.x0 + 2 * margin,
      this.box.y1 - this.box.y0 + 2 * margin,
    ];

    this.cam = camera(this.svg, {
      draw: (v) =>
        this.svg.setAttribute(
          'viewBox',
          [-v.x / v.k, -v.y / v.k, this.svg.clientWidth / v.k, this.svg.clientHeight / v.k]
            .map((x) => x.toFixed(1))
            .join(' '),
        ),
      world: () => this.whole,
      max: 3,
      min: () => this.cam.view(this.whole).k * 0.7,
      pad: this.o.pad,
      onempty: (p) => {
        const r = this.svg.getBoundingClientRect();

        return !document.elementFromPoint(p[0] + r.left, p[1] + r.top)?.closest('.mod,.sys,.sysname,.pill');
      },
    });
  }

  private readonly sign = (m: Mark): void => {
    const info = { mods: m.at ? [m.at] : [m.from!, m.to!], f: [m.f], pair: true };
    const open = this.onfinding && (() => this.onfinding!(m.f));

    if (m.kind === 'net') {
      if (m.text && this.relief) this.label(m.text, this.along(this.arc(m.from, m.to)), 'bad', info, open);
    } else if (m.from) (this.relief ? this.signBridge : this.signStreet)(m, info, open);
    else (this.relief ? this.signAbove : this.signBeside)(m, info, open);
  };

  private readonly signBeside = (m: Mark, info: Info, open?: () => void): void => {
    const r = this.rects.get(m.at!)!;
    const x = r.x + r.w / 2;
    const base = r.y + r.h;
    const w = textWidth(m.text, 18) + 27;

    if (m.kind === 'ask')
      this.add(
        'pills',
        g(
          'g.ask',
          {},
          g('path', { d: `M${x + 50} ${base + 20}V${base + 4}` }),
          g('circle', { cx: x + 50, cy: base + 36, r: 15 }),
          g('text', { x: x + 50, y: base + 43, 'font-size': 20 }, '?'),
        ),
        'pill',
        info,
      );

    this.label(
      m.text,
      m.kind === 'ask'
        ? [[x + 28 - w / 2, base + 36]]
        : [
            [x, base + 22],
            [x, r.y - 14],
            [x + 50, base + 22],
            [x - 50, base + 22],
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
        g('path.ring', { d: `M${x - 34} ${y + 5}A36 19 0 1 0 ${x - 22} ${y - 13}` }),
        'pill',
        info,
      );

    if (m.kind === 'ask') {
      this.askAbove(x, y, info);
    }

    const w = textWidth(m.text, this.FS * 0.84) + this.FS * 1.3;
    const side = m.kind === 'ask' ? 24 : 0;

    this.label(
      m.text,
      m.kind === 'ask'
        ? [
            [x - side - w / 2, y - 50],
            [x + side + w / 2, y - 50],
            [x, y - 90],
          ]
        : [
            [x, y - 46],
            [x + 40, y - 40],
            [x - 40, y - 40],
            [x, y - 70],
            [x + 90, y - 10],
            [x - 90, y - 10],
          ],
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
    if (m.text) this.label(m.text, [[c[0], c[1] - 46], [c[0], c[1] + 46], c, second ?? c], 'bad', info, open);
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
        const info = { mods: [x.from, to], pair: true };

        if (!this.relief) {
          const pts = this.street(x.from, to, cls, info);

          return pts ? this.longest(pts).flatMap((s) => [0.5, 0.35, 0.65].map((t) => this.mid(s, t))) : [];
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
        { mods: [x.from, ...x.to], pair: true },
        this.onflow && (() => this.onflow!(x.key)),
      );
  };

  private readonly roadOf = (r: { from: string; to: string }): Point[] | undefined =>
    this.street(r.from, r.to, 'road', { mods: [r.from, r.to], pair: true });

  private drawPlates(): void {
    for (const p of plan.plates) {
      this.drawPlate(p);
    }
  }

  private drawPlate(p: Placed): void {
    const s = systems.get(p.id)!;
    const inset = this.relief ? 6 : 10;

    const [a, b, c, d] = [
      p.u * this.SX + inset,
      p.v * this.SY + inset,
      (p.u + p.w) * this.SX - inset,
      (p.v + p.h) * this.SY - inset,
    ];

    const el = g('g.sys', { onclick: () => this.onsystem?.(s.id) });

    if (this.relief) {
      const [T, Rr, B, L] = [this.iso(a, b), this.iso(c, b), this.iso(c, d), this.iso(a, d)];
      const low = ([x, y]: Point): Point => [x, y + 16];

      el.append(
        poly([L, B, low(B), low(L)], { class: 'edge' }),
        poly([Rr, B, low(B), low(Rr)], { class: 'edge' }),
        poly([T, Rr, B, L], { class: 'floor' }),
      );

      [T, Rr, low(B), L].forEach((q) => this.grow(...q));
      this.plates.push({ s, B, L, R: Rr } as Plate);
    } else {
      el.append(
        g('rect.edge', { x: a, y: b + 8, width: c - a, height: d - b, rx: 14 }),
        g('rect.floor', { x: a, y: b, width: c - a, height: d - b, rx: 14 }),
      );

      this.grow(a, b);
      this.grow(c, d + 8);
      this.plates.push({ s, x: a, y: b, w: c - a } as Plate);
    }

    this.add('slabs', el, 'slab', { mods: s.modules });
  }

  private drawBlocks(): void {
    for (const [id] of this.order) {
      const p = projects.get(id)!;
      const s = this.st(id);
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
      this.add('blocks', el, 'mod', { mods: [id] }, b);
    }
  }

  private keepBridgesClear(): void {
    if (this.relief)
      for (const m of this.signs) {
        if (m.kind === 'ask') {
          const [x, y] = this.tops.get(m.at)!;

          this.free.block(x - 20, y - 70, 40, 60, 9);
        }

        if (m.from && m.kind !== 'net') {
          const fn = this.arc(m.from, m.to, m.kind === 'broken' ? 1.35 : 0.8);

          this.cuts.set(m, fn);
          this.trace(fn, 0.12, 0.88).forEach(([x, y]) => this.free.block(x - 8, y - 8, 16, 16, 3));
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

  private nameModule(id: string): void {
    const p = projects.get(id)!;
    const s = this.st(id);
    const r = this.rects.get(id)!;
    const loud = !LARGE || s;
    const front = this.iso(r.x + r.w, r.y + r.h);
    const back = this.iso(r.x, r.y, heightOf(id));
    const w = textWidth(p.name, this.FS);
    const hh = this.FS * (s ? 1.95 : 1.2);
    const y = front[1] + 8 + hh / 2;

    const at = this.free.put(
      [
        [front[0], y],
        [front[0] - 34, y - 6],
        [front[0] + 34, y - 6],
        [front[0], y + 10],
        [back[0], back[1] - 8 - hh / 2],
        [front[0] - 60, y - 16],
        [front[0] + 60, y - 16],
      ],
      w,
      hh,
      loud ? 5 : 0,
    );

    this.add(
      'names',
      g(
        `g.name${loud ? '' : '.whisper'}`,
        {},
        g('text', { x: at.cx, y: at.y + this.FS, 'font-size': this.FS }, p.name),
        s ? g('text.st', { x: at.cx, y: at.y + this.FS * 1.88, 'font-size': this.FS * 0.78 }, s) : null,
      ),
      'mod',
      { mods: [id] },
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
    const extra = ` ${stackOf(p.s.modules)}`;
    const w = textWidth(p.s.name + extra, this.FL);
    const h = this.FL * 1.3;

    const between = (a: Point, b: Point, t = 0.5): Point => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
    ];

    const at = this.relief
      ? this.free.put(
          [
            [p.B[0], p.B[1] + 44],
            [between(p.L, p.B)[0] - w / 2 - 12, between(p.L, p.B)[1] + 40],
            [between(p.R, p.B)[0] + w / 2 + 12, between(p.R, p.B)[1] + 40],
            [p.B[0], p.B[1] + 74],
            [between(p.L, p.B, 0.15)[0] - w / 2, between(p.L, p.B, 0.15)[1] + 34],
          ],
          w,
          h,
          5,
        )
      : { cx: p.x + 20 + w / 2, x: p.x + 20, y: p.y + 14, w, h };

    if (!this.relief) this.free.block(at.x, at.y, w, h, 5);

    const el = g(
      'g.sysname',
      {
        'aria-label': `Système ${p.s.name}, ${n(p.s.modules.length, 'module')}, ouvrir la fiche`,
        ...press(() => this.onsystem?.(p.s.id)),
      },
      g('rect.zone', { x: at.x - 10, y: at.y - 6, width: w + 20, height: h + 12, rx: 6 }),
      g('text', { x: at.x, y: at.y + this.FL, 'font-size': this.FL }, p.s.name, g('tspan', {}, extra)),
    );

    this.add('names', el, 'slab', { mods: p.s.modules });
    this.grow(at.x - 10, at.y);
    this.grow(at.x + w + 10, at.y + h);
  }

  private drawTies(): void {
    // Les constats d'abord : ils prennent les meilleures places.
    this.signs
      .filter((m) => this.relief || m.from)
      .sort((a, b) => Number(!!a.from) - Number(!!b.from))
      .forEach(this.sign);

    if (!LARGE) this.plainRoads.forEach(this.roadOf);
    else this.lazy.push(...this.plainRoads.map((r) => ({ mods: [r.from, r.to], run: () => this.roadOf(r) })));

    if (!LARGE) flows.forEach(this.flow);
    else this.lazy.push(...flows.map((x) => ({ mods: [x.from, ...x.to], run: () => this.flow(x) })));

    if (!this.relief) this.signs.filter((m) => !m.from).forEach(this.sign);

    if (this.relief)
      this.items.filter((i) => i.kind === 'pill').forEach((i) => this.layer.pills.append(i.el));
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
            .filter((i) => i.b && (i.kind === 'mod' ? near!.has(i.mods[0]) : i.f.includes(t.finding!)))
            .map((i) => i.b!)
        : [];

      let to = this.whole;

      if (bs.length) {
        const [x0, y0, x1, y1] = [
          Math.min(...bs.map((b) => b[0])) - 70,
          Math.min(...bs.map((b) => b[1])) - 60,
          Math.max(...bs.map((b) => b[2])) + 70,
          Math.max(...bs.map((b) => b[3])) + 90,
        ];

        const w = Math.max(Math.min(this.whole[2], 520), x1 - x0);

        to = [x0 - (w - (x1 - x0)) / 2, y0, w, y1 - y0];
      }

      if (this.svg.clientWidth) this.cam.fly(this.cam.view(to, 2));
    };
  }

  private exposeMoves(): void {
    this.svg.zoom = (f) => this.cam.zoom(f);

    this.svg.fit = () => this.cam.fly(this.cam.view(this.whole, 2));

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
      if (moved) return this.cam.apply();
      this.cam.set(this.cam.view(this.whole, 2));
      if (this.frame) this.svg.frame(this.frame);
    }).observe(this.svg);

    this.svg.keep = () => {
      clearTimeout(this.soon);
      cancelAnimationFrame(this.ask!);
    };
  }

  private grow(x: number, y: number): void {
    this.box.x0 = Math.min(this.box.x0, x);
    this.box.y0 = Math.min(this.box.y0, y);
    this.box.x1 = Math.max(this.box.x1, x);
    this.box.y1 = Math.max(this.box.y1, y);
  }

  private add(where: string, el: SVGElement, kind: Item['kind'], info: Info, b?: Box): SVGElement {
    this.layer[where].append(el);
    this.items.push({ el, kind, mods: [], f: [], ...info, b });

    return el;
  }

  private st(id: string): string | undefined {
    return this.quiet ? undefined : statusOf(id);
  }

  private iso(x: number, y: number, z = 0): Point {
    return this.relief ? [(x - y) * COS, (x + y) / 2 - z] : [x, y];
  }

  /** Un bloc en relief ; rend la place qu'il prend. */
  private raisedBlock(el: SVGElement, p: ProjectView, r: Rect): Box {
    const z = heightOf(p.id);
    const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h];

    const [T, Rr, B, L] = [
      this.iso(x0, y0, z),
      this.iso(x1, y0, z),
      this.iso(x1, y1, z),
      this.iso(x0, y1, z),
    ];

    const down = ([x, y]: Point): Point => [x, y + z];
    const sh = Math.min(38, z * 0.42);

    el.append(
      g('title', {}, `${p.name}, ${n(p.lines, 'ligne')}`),
      poly([down(Rr), this.iso(x1 + sh, y0 + sh * 0.1), this.iso(x1 + sh, y1 + sh * 0.1), down(B)], {
        class: 'shade',
      }),
      poly([L, B, down(B), down(L)], { class: 'l' }),
      poly([Rr, B, down(B), down(Rr)], { class: 'r' }),
      poly([T, Rr, B, L], { class: 't' }),
    );

    this.tops.set(p.id, this.iso(r.x + r.w / 2, r.y + r.h / 2, z));
    this.free.block(L[0] + 14, T[1] + 10, Rr[0] - L[0] - 28, B[1] + z - T[1] - 20, 2.2);

    return [L[0], T[1], Rr[0], B[1] + z];
  }

  /** Un bloc vu du dessus, son nom écrit dessus ; rend la place qu'il prend. */
  private flatBlock(el: SVGElement, p: ProjectView, r: Rect, s?: string): Box {
    const o = s ? 9 : 4;

    el.append(
      g('rect.shade', { x: r.x + o, y: r.y + o, width: r.w, height: r.h, rx: 8 }),
      g('rect.t', { x: r.x, y: r.y, width: r.w, height: r.h, rx: 8 }),
    );

    const { one, two, size } = nameLines(p.name, r.w);

    el.append(
      g('title', {}, `${p.name}, ${n(p.lines, 'ligne')}`),
      g('text', { x: r.x + r.w / 2, y: r.y + (s ? 35 : 46) - (two ? 9 : 0), 'font-size': size }, one),
      ...(two ? [g('text', { x: r.x + r.w / 2, y: r.y + (s ? 42 : 55), 'font-size': size }, two)] : []),
      ...(s ? [g('text.st', { x: r.x + r.w / 2, y: r.y + (two ? 64 : 58), 'font-size': 16 }, s)] : []),
    );

    this.free.block(r.x, r.y, r.w, r.h, 6);

    return [r.x, r.y, r.x + r.w, r.y + r.h];
  }

  private arc(from: string, to: string, up?: number): Curve {
    const [a, b] = [this.tops.get(from)!, this.tops.get(to)!];
    const k = [from, to].sort().join();
    const nth = this.bridges.get(k) ?? 0;

    this.bridges.set(k, nth + 1);
    const lift = (34 + 0.17 * Math.hypot(b[0] - a[0], b[1] - a[1]) + nth * 42) * (up ?? 1);

    return (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * lift * t * (1 - t)];
  }

  private trace(fn: Curve, t0 = 0, t1 = 1): Point[] {
    return Array.from({ length: 25 }, (_, i) => fn(t0 + ((t1 - t0) * i) / 24));
  }

  private line(pts: Point[]): string {
    return `M${pts.map((p) => p.map((x) => x.toFixed(1)).join(' ')).join('L')}`;
  }

  private head(pts: Point[], size: number): SVGPathElement {
    const [b, a] = [pts.at(-1)!, pts.at(-2)!];

    return g('path.head', {
      d: `M4 0L${-size * 1.5} ${-size}V${size}Z`,
      transform: `translate(${b[0].toFixed(1)} ${b[1].toFixed(1)}) rotate(${((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI).toFixed(1)})`,
    });
  }

  private street(from: string, to: string, cls: string, info: Info): Point[] | undefined {
    const pts = this.route(from, to);

    if (!pts) return;
    const q = this.relief ? pts.map((p) => this.iso(...p)) : pts;

    const tip: Point[] = this.relief
      ? q
      : [
          ...q.slice(0, -1),
          [
            q.at(-1)![0] - 6 * Math.sign(q.at(-1)![0] - q.at(-2)![0]),
            q.at(-1)![1] - 6 * Math.sign(q.at(-1)![1] - q.at(-2)![1]),
          ],
        ];

    this.add(
      'roads',
      g(`g.link.${cls}`, {}, g('path.ln', { d: this.line(tip) }), this.relief ? null : this.head(tip, 9)),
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
      arrow ? this.head(pts, 10) : null,
    );
  }

  private label(text: string, spots: Point[], cls: string, info: Info, fn?: () => void): SVGElement {
    const F = this.relief ? this.FS * 0.84 : 18;
    const w = textWidth(text, F) + F * 1.5;
    const h = F * 1.85;
    const at = this.free.put(spots, w, h, 7);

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
        g('text', { x: at.cx, y: at.cy + F * 0.35, 'font-size': F }, text),
      ),
      'pill',
      info,
      [at.x, at.y, at.x + w, at.y + h],
    );
  }

  private along(fn: Curve): Point[] {
    return [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8].flatMap((t): Point[] => {
      const [x, y] = fn(t);

      return [
        [x, y - 22],
        [x, y + 4],
        [x, y + 26],
      ];
    });
  }

  /** Une passerelle rompue : deux bouts, et des débris au milieu. */
  private brokenBridge(fn: Curve, info: Info): void {
    const [x, y] = fn(0.51);

    this.add(
      'arcs',
      g(
        'g.link.cut',
        {},
        [
          [0, 0.4],
          [0.62, 1],
        ].map(([a, b]) => {
          const pts = this.trace(fn, a, b);

          return [g('path.halo', { d: this.line(pts) }), g('path.ln', { d: this.line(pts) })];
        }),
        g(
          'g.debris',
          { transform: `translate(${x.toFixed(1)} ${(y + 52).toFixed(1)})` },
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
        g('path', { d: `M${x} ${y}V${y - 34}` }),
        g('circle', { cx: x, cy: y - 50, r: 17 }),
        g('text', { x, y: y - 43, 'font-size': 21 }, '?'),
      ),
      'pill',
      info,
      [x - 18, y - 68, x + 18, y],
    );

    this.grow(x, y - 70);
  }

  /** Trace les liens demandés par petits bouts, pour que la page réponde toujours. */
  private drawLinks(wanted: typeof this.lazy, then: () => void): void {
    cancelAnimationFrame(this.ask!);

    const step = () => {
      const end = performance.now() + 9;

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

        i.el.classList.toggle('lit', !!t && on);
        i.el.classList.toggle('dim', !on);
        i.el.classList.toggle('off', LARGE && !on && (i.kind === 'edge' || i.kind === 'pill'));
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
                (t.module !== undefined ? l.mods.includes(t.module) : l.mods.every((m) => near!.has(m))),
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
      LARGE ? 90 : 0,
    );
  }
}
