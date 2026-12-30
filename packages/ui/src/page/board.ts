// Dessin d'un plan : des blocs, des flèches, des cadres. Sert à la carte des écrans et à la carte d'un écran.
import { g as svg, h } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Eye, type Pad, type Point, type Camera } from '../lib/nav.ts';
import { SIGN, TONE } from './delta.ts';
import { press, textWidth } from './map.ts';
import type { Surface } from './state.ts';

const LEAST_LETTERS = 3;
const ARROW_HALF = 5.5;
/** Une flèche entre deux blocs d'une même colonne s'arrondit sur le côté. */
const BOW = 46;
const TITLE_HEIGHT = 16;
const ZONE_NAME = { size: 14, left: 16, y: 26, hexY: 30, margins: 30, hexMargins: 150 };
const BLOCK = { radius: 8, mostRadius: 26, margins: 22, name: 15, sub: 12.5, nameY: 5, subY: 15 };
const NOTE_TEXT = { size: 13, y: 9 };
const MARGIN = { world: 12, lit: 24, left: 16 };
const ZOOM = { fit: 1.15, near: 0.8, lit: 0.4, litPhone: 0.6 };
const FLY_MS = 320;
/** Un bloc dans le premier tiers se cadre à gauche. */
const BLOCKS_ON_LEFT = 3;

export type { Point };
export interface Block {
  id: string;
  name: string;
  subtitle?: string;
  title?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  round?: boolean;
  outside?: boolean;
  status?: string;
  /** Ce qui y change, ligne par ligne. */ notes?: { status?: string; text: string }[];
}
/** Hauteur d'une ligne de changement. */
export const NOTE = 18;
/** `flat` : la flèche quitte et rejoint les blocs à l'horizontale. */
export interface Arrow {
  id: string;
  points: Point[];
  dashed?: boolean;
  flat?: boolean;
  status?: string;
}
export interface Zone {
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hex?: boolean;
}
export interface Plan {
  blocks: Block[];
  arrows: Arrow[];
  zones: Zone[];
  titles: { text: string; x: number; y: number }[];
}
/** Ce qui reste allumé. */
export interface Lit {
  nodes: Set<string>;
  edges: Set<string>;
  chosen?: string;
}

export const wide = textWidth;

/** Coupe à la largeur donnée. `tail` : garde la fin, plus parlante dans une adresse. */
export function clip(s: string, size: number, room: number, tail = false): string {
  if (wide(s, size) <= room) return s;
  let k = Math.max(LEAST_LETTERS, Math.floor((s.length * room) / wide(s, size)));
  const cut = () => (tail ? `…${s.slice(-k)}` : `${s.slice(0, k)}…`);

  while (k > LEAST_LETTERS && wide(cut(), size) > room) k--;

  return cut();
}

const tone = (s?: string) => (s ? `.${TONE[s]}` : '');
const TIP = 10;
const HEXAGON_SLOPE = 60;

function road({ points: pts, flat }: Arrow): { line: string; tip: string } {
  const z = pts.at(-1)!;
  const y = pts.at(-2)!;
  const bow = flat && pts.length === 2 && y[0] === z[0];
  const an = flat ? (z[0] > y[0] ? 0 : Math.PI) : Math.atan2(z[1] - y[1], z[0] - y[0]);
  const back: Point = [z[0] - Math.cos(an) * TIP, z[1] - Math.sin(an) * TIP];

  const side = (s: number) =>
    `${back[0] - Math.sin(an) * ARROW_HALF * s} ${back[1] + Math.cos(an) * ARROW_HALF * s}`;

  const on = [...pts.slice(0, -1), back];
  let line = `M${on[0].join(' ')}`;

  // L'un sous l'autre : la flèche passe à côté.
  if (bow) line += `C${z[0] + BOW} ${y[1]} ${z[0] + BOW} ${z[1]} ${back.join(' ')}`;
  else if (flat)
    for (let i = 1; i < on.length; i++) {
      const [a, b] = [on[i - 1], on[i]];
      const m = (a[0] + b[0]) / 2;

      line += `C${m} ${a[1]} ${m} ${b[1]} ${b.join(' ')}`;
    }
  else {
    for (let i = 1; i < on.length - 1; i++) {
      const m =
        i === on.length - 2 ? on[i + 1] : [(on[i][0] + on[i + 1][0]) / 2, (on[i][1] + on[i + 1][1]) / 2];

      line += `Q${on[i].join(' ')} ${m.join(' ')}`;
    }

    if (on.length === 2) line += `L${back.join(' ')}`;
  }

  return { line, tip: `M${z.join(' ')}L${side(1)}L${side(-1)}z` };
}

/** Les sommets d'une zone à six côtés. */
function hexagon({ x, y, width: w, height: h }: Zone): string {
  const s = HEXAGON_SLOPE;

  return [
    [x, y + h / 2],
    [x + s, y],
    [x + w - s, y],
    [x + w, y + h / 2],
    [x + w - s, y + h],
    [x + s, y + h],
  ]
    .map((p) => p.join())
    .join(' ');
}

/** Le rectangle qui contient ces points, avec une marge. */
function box(ps: Point[], m: number): Box {
  const [xs, ys] = [0, 1].map((i) => ps.map((p) => p[i]));
  const [x, y] = [Math.min(...xs) - m, Math.min(...ys) - m];

  return [x, y, Math.max(...xs) + m - x, Math.max(...ys) + m - y];
}

/** Les points extrêmes de tout ce qui est dessiné. */
const corners = (plan: Plan): Point[] => [
  ...[...plan.blocks, ...plan.zones].flatMap((b): Point[] => [
    [b.x, b.y],
    [b.x + b.width, b.y + b.height],
  ]),
  ...plan.titles.map((t): Point => [t.x, t.y - TITLE_HEIGHT]),
  ...plan.arrows.flatMap((a) => a.points),
];

export interface BoardOptions {
  padding: Pad;
  label: string;
  onpick: (id: string) => void;
  /** Ce qu'une remarque viserait, par bloc. */ target?: (id: string) => string | undefined;
  onempty: () => void;
  at?: Eye;
  save?: (v: Eye) => void;
}

const sign = (s?: string) => (s ? `${SIGN[s]} ` : '');

const zoneShape = (z: Zone) =>
  z.hex
    ? svg('polygon.hexa', {
        points: hexagon(z),
      })
    : svg('rect.module', { x: z.x, y: z.y, width: z.width, height: z.height, rx: 14 });

const zoneName = (z: Zone) =>
  svg(
    'text.titre-module',
    z.hex
      ? { x: z.x + z.width / 2, y: z.y + ZONE_NAME.hexY, 'text-anchor': 'middle' }
      : { x: z.x + ZONE_NAME.left, y: z.y + ZONE_NAME.y },
    svg('title', {}, z.name!),
    clip(z.name!, ZONE_NAME.size, z.width - (z.hex ? ZONE_NAME.hexMargins : ZONE_NAME.margins)),
  );

function arrowShape(a: Arrow) {
  const r = road(a);

  return svg(
    `g.fleche${tone(a.status)}`,
    {},
    svg(`path.trait${a.dashed ? '.recu' : ''}`, { d: r.line }),
    svg('path.pointe', { d: r.tip }),
  );
}

const background = (b: Block) =>
  ['fond', 'teinte'].map((c) =>
    svg(`rect.${c}`, {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      rx: b.round ? Math.min(b.height / 2, BLOCK.mostRadius) : BLOCK.radius,
    }),
  );

/** Les précisions sous un bloc. `own` : la hauteur du bloc sans elles. */
function notes(b: Block, own: number) {
  const room = b.width - BLOCK.margins;
  const x = b.x + b.width / 2;

  return (b.notes ?? []).map((q, i) =>
    svg(
      `text.note${tone(q.status)}`,
      { x, y: b.y + own + i * NOTE + NOTE_TEXT.y },
      clip(sign(q.status) + q.text, NOTE_TEXT.size, room),
    ),
  );
}

function blockShape(b: Block, o: BoardOptions) {
  const room = b.width - BLOCK.margins;
  const x = b.x + b.width / 2;
  const own = b.height - (b.notes?.length ?? 0) * NOTE;

  return svg(
    `g.bloc.pick${b.outside ? '.dehors' : ''}${tone(b.status)}`,
    {
      'data-cible': o.target?.(b.id),
      'aria-label': `${b.name}${b.subtitle ? `, ${b.subtitle}` : ''}${b.status ? `, ${b.status}` : ''}`,
      ...press(() => o.onpick(b.id)),
    },
    svg('title', {}, b.title ?? [b.name, b.subtitle].filter(Boolean).join('\n')),
    ...background(b),
    svg(
      'text.nom',
      { x, y: b.y + (b.subtitle ? own / 2 - 2 : own / 2 + BLOCK.nameY) },
      clip(sign(b.status) + b.name, BLOCK.name, room),
    ),
    b.subtitle
      ? svg(
          'text.sous',
          { x, y: b.y + own / 2 + BLOCK.subY },
          clip(b.subtitle, BLOCK.sub, room, b.subtitle[0] === '/'),
        )
      : null,
    ...notes(b, own),
  );
}

export function board(plan: Plan, o: BoardOptions): Surface {
  return new PlanBoard(plan, o).run();
}

class PlanBoard {
  private readonly plan: Plan;
  private readonly options: BoardOptions;
  private readonly element: HTMLDivElement;
  private whole!: Box;
  private camera!: Camera;
  private readonly items = new Map<string, Element>();
  private lit: Lit | undefined;

  constructor(plan: Plan, o: BoardOptions) {
    this.plan = plan;
    this.options = o;
    this.element = h('div.seq.plan', { tabindex: 0, ariaLabel: this.options.label });
  }

  run(): Surface {
    const world = svg('g');

    const root = svg('svg', {}, world);

    this.element.append(root);

    const all = corners(this.plan);

    this.whole = all.length ? box(all, MARGIN.world) : [0, 0, 100, 100];

    this.aimCamera(world);

    world.append(
      ...this.plan.zones.map(zoneShape),
      ...this.plan.zones.filter((z) => z.name).map(zoneName),
      ...this.plan.arrows.map((a) => this.hold(`e${a.id}`, arrowShape(a))),
      ...this.plan.titles.map((t) => svg('text.titre-module.titre-haut', { x: t.x, y: t.y }, t.text)),
      ...this.plan.blocks.map((b) => this.hold(`n${b.id}`, blockShape(b, this.options))),
    );

    const seen = this.watchSize();

    return Object.assign(this.element, {
      zoom: (f: number) => this.camera.zoom(f),
      fit: () => this.camera.fly(this.camera.view(this.whole, ZOOM.fit)),
      shift: () => this.camera.apply(),
      keep: () => {
        seen.disconnect();
        this.options.save?.({ ...this.camera.eye });
      },
      light: (to?: unknown) => this.light(root, to as Lit | undefined),
    });
  }

  private aimCamera(world: Element): void {
    this.camera = camera(this.element, {
      draw: ({ x, y, scale: k }) => world.setAttribute('transform', `translate(${x} ${y}) scale(${k})`),
      world: () => this.whole,
      min: 0.08,
      max: 2.5,
      padding: this.options.padding,
      onempty: (q) => {
        const r = this.element.getBoundingClientRect();

        if (document.elementFromPoint(q[0] + r.left, q[1] + r.top)?.closest('.pick')) return false;
        this.options.onempty();

        return true;
      },
    });
  }

  /** Au premier affichage, la vue gardée ou celle d'ouverture ; ensuite, on recadre à chaque largeur. */
  private watchSize(): ResizeObserver {
    let was = 0;

    const seen = new ResizeObserver(() => {
      const w = this.element.clientWidth;

      if (!w || w === was) return;
      const first = !was;

      was = w;

      if (first && this.options.at?.scale) this.camera.set({ ...this.options.at });
      else {
        this.camera.set(this.home());
        this.reveal();
      }
    });

    seen.observe(this.element);

    return seen;
  }

  private light(root: Element, to?: Lit): void {
    this.lit = to;
    root.classList.toggle('focus', !!to);

    for (const [k, e] of this.items) {
      const on = !!to && (k[0] === 'n' ? to.nodes : to.edges).has(k.slice(1));

      e.classList.toggle('lit', on);
      e.classList.toggle('choisi', !!to?.chosen && k === `n${to.chosen}`);
    }

    this.reveal();
  }

  private hold(k: string, e: Element): Element {
    this.items.set(k, e);

    return e;
  }

  private spot(): Box {
    const bs = this.plan.blocks.filter((b) => this.lit!.nodes.has(b.id));

    return bs.length
      ? box(
          bs.flatMap((b): Point[] => [
            [b.x, b.y],
            [b.x + b.width, b.y + b.height],
          ]),
          MARGIN.lit,
        )
      : this.whole;
  }

  private home(): Eye {
    const v = this.camera.view(this.whole, ZOOM.fit);
    const least = 0.5;

    if (v.scale >= least) return v;
    // Trop grand pour être lu d'un coup : on part du haut, à gauche.
    const [t, r, , l] = this.options.padding();
    const room = this.element.clientWidth - l - r;
    const high = this.whole[1] + (this.element.clientHeight - t - this.options.padding()[2]) / least;
    const left = Math.min(...this.plan.blocks.filter((b) => b.y < high).map((b) => b.x));
    const fits = this.whole[2] * least <= room;

    return {
      scale: least,
      x: fits
        ? l + (room - this.whole[2] * least) / 2 - this.whole[0] * least
        : l + MARGIN.left - left * least,
      y: t - this.whole[1] * least,
    };
  }

  /** Rend visible ce qui est allumé, sans bouger s'il l'est déjà. */
  private reveal(): void {
    if (!this.lit || !this.element.clientWidth) return;
    const b = this.spot();
    const [t, r, bo, l] = this.options.padding();
    const { x, y, scale: k } = this.camera.eye;

    if (
      b[0] * k + x >= l &&
      b[1] * k + y >= t &&
      (b[0] + b[2]) * k + x <= this.element.clientWidth - r &&
      (b[1] + b[3]) * k + y <= this.element.clientHeight - bo
    )
      return;
    const v = this.camera.view(b, Math.max(k, ZOOM.near));
    const least = PHONE.matches ? ZOOM.litPhone : ZOOM.lit;
    const c = this.plan.blocks.find((q) => q.id === this.lit!.chosen);

    // Un chemin trop large pour être lu d'un coup : on reste lisible, sur le bloc choisi.
    if (v.scale < least && c) {
      const left = c.x < this.whole[0] + this.whole[2] / BLOCKS_ON_LEFT;

      this.camera.fly(
        {
          scale: least,
          x: left
            ? l + MARGIN.left - c.x * least
            : (this.element.clientWidth - r + l) / 2 - (c.x + c.width / 2) * least,
          y: (this.element.clientHeight - bo + t) / 2 - (c.y + c.height / 2) * least,
        },
        FLY_MS,
      );
    } else this.camera.fly(v, FLY_MS);
  }
}
