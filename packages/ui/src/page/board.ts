// Dessin d'un plan : des blocs, des flèches, des cadres. Sert à la carte des écrans et à la carte d'un écran.
import { svg, html } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Eye, type Pad, type Point, type Camera } from '../lib/nav.ts';
import { SIGN, TONE } from './delta.ts';
import { press, textWidth } from './map.ts';
import type { Surface } from './state.ts';

const LEAST_LETTERS = 3;
const ARROW_HALF = 5.5;
/** Une flèche entre deux blocs d'une même colonne s'arrondit sur le côté. */
const BOW = 46;
const TITLE_HEIGHT = 16;
const ZONE_NAME = { size: 14, left: 16, y: 26, hexagonY: 30, margins: 30, hexagonMargins: 150 };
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
export function clip(text: string, size: number, room: number, tail = false): string {
  if (wide(text, size) <= room) return text;
  let letters = Math.max(LEAST_LETTERS, Math.floor((text.length * room) / wide(text, size)));
  const cut = () => (tail ? `…${text.slice(-letters)}` : `${text.slice(0, letters)}…`);

  while (letters > LEAST_LETTERS && wide(cut(), size) > room) letters--;

  return cut();
}

const tone = (text?: string) => (text ? `.${TONE[text]}` : '');
const TIP = 10;
const HEXAGON_SLOPE = 60;

function road({ points: points, flat }: Arrow): { line: string; tip: string } {
  const point = points.at(-1)!;
  const beforeLast = points.at(-2)!;
  const bow = flat && points.length === 2 && beforeLast[0] === point[0];
  const angle = flat
    ? point[0] > beforeLast[0]
      ? 0
      : Math.PI
    : Math.atan2(point[1] - beforeLast[1], point[0] - beforeLast[0]);
  const back: Point = [point[0] - Math.cos(angle) * TIP, point[1] - Math.sin(angle) * TIP];

  const side = (side: number) =>
    `${back[0] - Math.sin(angle) * ARROW_HALF * side} ${back[1] + Math.cos(angle) * ARROW_HALF * side}`;

  const on = [...points.slice(0, -1), back];
  let line = `M${on[0].join(' ')}`;

  // L'un sous l'autre : la flèche passe à côté.
  if (bow) line += `C${point[0] + BOW} ${beforeLast[1]} ${point[0] + BOW} ${point[1]} ${back.join(' ')}`;
  else if (flat)
    for (let index = 1; index < on.length; index++) {
      const [point, otherPoint] = [on[index - 1], on[index]];
      const middle = (point[0] + otherPoint[0]) / 2;

      line += `C${middle} ${point[1]} ${middle} ${otherPoint[1]} ${otherPoint.join(' ')}`;
    }
  else {
    for (let index = 1; index < on.length - 1; index++) {
      const middle =
        index === on.length - 2
          ? on[index + 1]
          : [(on[index][0] + on[index + 1][0]) / 2, (on[index][1] + on[index + 1][1]) / 2];

      line += `Q${on[index].join(' ')} ${middle.join(' ')}`;
    }

    if (on.length === 2) line += `L${back.join(' ')}`;
  }

  return { line, tip: `M${point.join(' ')}L${side(1)}L${side(-1)}z` };
}

/** Les sommets d'une zone à six côtés. */
function hexagon({ x, y, width: width, height: height }: Zone): string {
  const sum = HEXAGON_SLOPE;

  return [
    [x, y + height / 2],
    [x + sum, y],
    [x + width - sum, y],
    [x + width, y + height / 2],
    [x + width - sum, y + height],
    [x + sum, y + height],
  ]
    .map((values) => values.join())
    .join(' ');
}

/** Le rectangle qui contient ces points, avec une marge. */
function box(points: Point[], middle: number): Box {
  const [values, otherValues] = [0, 1].map((index) => points.map((point) => point[index]));
  const [x, y] = [Math.min(...values) - middle, Math.min(...otherValues) - middle];

  return [x, y, Math.max(...values) + middle - x, Math.max(...otherValues) + middle - y];
}

/** Les points extrêmes de tout ce qui est dessiné. */
const corners = (plan: Plan): Point[] => [
  ...[...plan.blocks, ...plan.zones].flatMap((block): Point[] => [
    [block.x, block.y],
    [block.x + block.width, block.y + block.height],
  ]),
  ...plan.titles.map((title): Point => [title.x, title.y - TITLE_HEIGHT]),
  ...plan.arrows.flatMap((arrow) => arrow.points),
];

export interface BoardOptions {
  padding: Pad;
  label: string;
  onpick: (id: string) => void;
  /** Ce qu'une remarque viserait, par bloc. */ target?: (id: string) => string | undefined;
  onempty: () => void;
  at?: Eye;
  save?: (eye: Eye) => void;
}

const sign = (text?: string) => (text ? `${SIGN[text]} ` : '');

const zoneShape = (zone: Zone) =>
  zone.hex
    ? svg('polygon.hexa', {
        points: hexagon(zone),
      })
    : svg('rect.module', { x: zone.x, y: zone.y, width: zone.width, height: zone.height, rx: 14 });

const zoneName = (zone: Zone) =>
  svg(
    'text.titre-module',
    zone.hex
      ? { x: zone.x + zone.width / 2, y: zone.y + ZONE_NAME.hexagonY, 'text-anchor': 'middle' }
      : { x: zone.x + ZONE_NAME.left, y: zone.y + ZONE_NAME.y },
    svg('title', {}, zone.name!),
    clip(zone.name!, ZONE_NAME.size, zone.width - (zone.hex ? ZONE_NAME.hexagonMargins : ZONE_NAME.margins)),
  );

function arrowShape(arrow: Arrow) {
  const path = road(arrow);

  return svg(
    `g.fleche${tone(arrow.status)}`,
    {},
    svg(`path.trait${arrow.dashed ? '.recu' : ''}`, { d: path.line }),
    svg('path.pointe', { d: path.tip }),
  );
}

const background = (block: Block) =>
  ['fond', 'teinte'].map((tone) =>
    svg(`rect.${tone}`, {
      x: block.x,
      y: block.y,
      width: block.width,
      height: block.height,
      rx: block.round ? Math.min(block.height / 2, BLOCK.mostRadius) : BLOCK.radius,
    }),
  );

/** Les précisions sous un bloc. `own` : la hauteur du bloc sans elles. */
function notes(block: Block, own: number) {
  const room = block.width - BLOCK.margins;
  const x = block.x + block.width / 2;

  return (block.notes ?? []).map((note, index) =>
    svg(
      `text.note${tone(note.status)}`,
      { x, y: block.y + own + index * NOTE + NOTE_TEXT.y },
      clip(sign(note.status) + note.text, NOTE_TEXT.size, room),
    ),
  );
}

function blockShape(block: Block, options: BoardOptions) {
  const room = block.width - BLOCK.margins;
  const x = block.x + block.width / 2;
  const own = block.height - (block.notes?.length ?? 0) * NOTE;

  return svg(
    `g.bloc.pick${block.outside ? '.dehors' : ''}${tone(block.status)}`,
    {
      'data-cible': options.target?.(block.id),
      'aria-label': `${block.name}${block.subtitle ? `, ${block.subtitle}` : ''}${block.status ? `, ${block.status}` : ''}`,
      ...press(() => options.onpick(block.id)),
    },
    svg('title', {}, block.title ?? [block.name, block.subtitle].filter(Boolean).join('\n')),
    ...background(block),
    svg(
      'text.nom',
      { x, y: block.y + (block.subtitle ? own / 2 - 2 : own / 2 + BLOCK.nameY) },
      clip(sign(block.status) + block.name, BLOCK.name, room),
    ),
    block.subtitle
      ? svg(
          'text.sous',
          { x, y: block.y + own / 2 + BLOCK.subY },
          clip(block.subtitle, BLOCK.sub, room, block.subtitle[0] === '/'),
        )
      : null,
    ...notes(block, own),
  );
}

export function board(plan: Plan, options: BoardOptions): Surface {
  return new PlanBoard(plan, options).run();
}

class PlanBoard {
  private readonly plan: Plan;
  private readonly options: BoardOptions;
  private readonly element: HTMLDivElement;
  private whole!: Box;
  private camera!: Camera;
  private readonly items = new Map<string, Element>();
  private lit: Lit | undefined;

  constructor(plan: Plan, options: BoardOptions) {
    this.plan = plan;
    this.options = options;
    this.element = html('div.seq.plan', { tabindex: 0, ariaLabel: this.options.label });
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
      ...this.plan.zones.filter((zone) => zone.name).map(zoneName),
      ...this.plan.arrows.map((arrow) => this.hold(`e${arrow.id}`, arrowShape(arrow))),
      ...this.plan.titles.map((title) =>
        svg('text.titre-module.titre-haut', { x: title.x, y: title.y }, title.text),
      ),
      ...this.plan.blocks.map((block) => this.hold(`n${block.id}`, blockShape(block, this.options))),
    );

    const seen = this.watchSize();

    return Object.assign(this.element, {
      zoom: (factor: number) => this.camera.zoom(factor),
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
      draw: ({ x, y, scale: letters }) =>
        world.setAttribute('transform', `translate(${x} ${y}) scale(${letters})`),
      world: () => this.whole,
      min: 0.08,
      max: 2.5,
      padding: this.options.padding,
      onempty: (point) => {
        const rectangle = this.element.getBoundingClientRect();

        if (document.elementFromPoint(point[0] + rectangle.left, point[1] + rectangle.top)?.closest('.pick'))
          return false;
        this.options.onempty();

        return true;
      },
    });
  }

  /** Au premier affichage, la vue gardée ou celle d'ouverture ; ensuite, on recadre à chaque largeur. */
  private watchSize(): ResizeObserver {
    let was = 0;

    const seen = new ResizeObserver(() => {
      const width = this.element.clientWidth;

      if (!width || width === was) return;
      const first = !was;

      was = width;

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

    for (const [key, element] of this.items) {
      const on = !!to && (key[0] === 'n' ? to.nodes : to.edges).has(key.slice(1));

      element.classList.toggle('lit', on);
      element.classList.toggle('choisi', !!to?.chosen && key === `n${to.chosen}`);
    }

    this.reveal();
  }

  private hold(key: string, element: Element): Element {
    this.items.set(key, element);

    return element;
  }

  private spot(): Box {
    const blocks = this.plan.blocks.filter((block) => this.lit!.nodes.has(block.id));

    return blocks.length
      ? box(
          blocks.flatMap((block): Point[] => [
            [block.x, block.y],
            [block.x + block.width, block.y + block.height],
          ]),
          MARGIN.lit,
        )
      : this.whole;
  }

  private home(): Eye {
    const eye = this.camera.view(this.whole, ZOOM.fit);
    const least = 0.5;

    if (eye.scale >= least) return eye;
    // Trop grand pour être lu d'un coup : on part du haut, à gauche.
    const [top, right, , otherLeft] = this.options.padding();
    const room = this.element.clientWidth - otherLeft - right;
    const high = this.whole[1] + (this.element.clientHeight - top - this.options.padding()[2]) / least;
    const left = Math.min(...this.plan.blocks.filter((block) => block.y < high).map((block) => block.x));
    const fits = this.whole[2] * least <= room;

    return {
      scale: least,
      x: fits
        ? otherLeft + (room - this.whole[2] * least) / 2 - this.whole[0] * least
        : otherLeft + MARGIN.left - left * least,
      y: top - this.whole[1] * least,
    };
  }

  /** Rend visible ce qui est allumé, sans bouger s'il l'est déjà. */
  private reveal(): void {
    if (!this.lit || !this.element.clientWidth) return;
    const box = this.spot();
    const [top, right, bottom, otherLeft] = this.options.padding();
    const { x, y, scale: letters } = this.camera.eye;

    if (
      box[0] * letters + x >= otherLeft &&
      box[1] * letters + y >= top &&
      (box[0] + box[2]) * letters + x <= this.element.clientWidth - right &&
      (box[1] + box[3]) * letters + y <= this.element.clientHeight - bottom
    )
      return;
    const eye = this.camera.view(box, Math.max(letters, ZOOM.near));
    const least = PHONE.matches ? ZOOM.litPhone : ZOOM.lit;
    const block = this.plan.blocks.find((block) => block.id === this.lit!.chosen);

    // Un chemin trop large pour être lu d'un coup : on reste lisible, sur le bloc choisi.
    if (eye.scale < least && block) {
      const left = block.x < this.whole[0] + this.whole[2] / BLOCKS_ON_LEFT;

      this.camera.fly(
        {
          scale: least,
          x: left
            ? otherLeft + MARGIN.left - block.x * least
            : (this.element.clientWidth - right + otherLeft) / 2 - (block.x + block.width / 2) * least,
          y: (this.element.clientHeight - bottom + top) / 2 - (block.y + block.height / 2) * least,
        },
        FLY_MS,
      );
    } else this.camera.fly(eye, FLY_MS);
  }
}
