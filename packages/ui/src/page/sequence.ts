// Dessin d'une séquence : ce qui est visible, où, puis le SVG. Une version, ou deux côte à côte.
import type { Frame, LaneView, SequenceView, Step, StepNode } from '@archlens/core/review/sequences.ts';
import { svg, html, type SvgChild } from '../lib/dom.ts';
import { camera, PHONE, type Camera, type Pad } from '../lib/nav.ts';
import { unique } from '../lib/text.ts';
import { SIGN, TONE } from './delta.ts';
import { projectName, press, textWidth } from './map.ts';
import type { Surface } from './state.ts';

/** Tailles des textes d'une séquence. */
const TEXT = { lane: 15, message: 14, frame: 13, small: 12.5 };
/** Combien de signes chaque texte garde. */
const MOST = { lane: 48, message: 52, result: 42, condition: 74, under: 32 };
const SIGN_WIDTH = 16;

const LANE = {
  least: 112,
  most: 430,
  margins: 30,
  linkMargins: 66,
  gap: 22,
  modulesGap: 58,
  left: 20,
  top: 8,
  textLeft: 12,
  nameY: 30,
  nameAboveUnderY: 22,
  underY: 39,
};

const WORLD = { right: 34, bottom: 26, frameText: 60, lineEnd: 8 };
const MODULE = { margin: 14, left: 14, right: 24, letter: 8.2, least: 6 };
/** Ce qu'un message demande en largeur entre ses deux participants. */
const MESSAGE_MARGINS = 44;
/** Hauteur sous un appel : avec un résultat, avec un simple retour, sur place. */
const AFTER = { result: 24, back: 16, inPlace: 8 };
const FIRST_MESSAGE = 22;
const ZOOM = { fit: 1.1, most: 1.1, least: 0.7, leastPhone: 0.55 };
const FOLLOW = { side: 40, top: 20, bottom: 30, milliseconds: 260 };
const HEAD_GAP = 12;
/** La flèche s'arrête au bord de la barre de vie. */
const BAR = { edge: 7, half: 5, mostShift: 3, shift: 1.5, least: 12 };
const LABEL = { margin: 18, up: 7, zone: 21 };
const BACK = { length: 9, half: 5, textUp: 5 };
const ARROW_LENGTH = 10;
const LANE_LINK = { right: 32, top: 4, arrowX: 17, arrowY: 11 };
const FOLD = { least: 24, margins: 14, gap: 12, half: 11, textY: 4.5 };
/** Un cadre déborde de ses participants, d'autant plus qu'il en contient d'autres. */
const FRAME = { left: 14, right: 34, nested: 9, tab: 18, tabTop: 6, wordLeft: 9, wordY: 15, textY: 16 };
/** Un bandeau plus grand que tout ce qu'on peut voir, pour cacher ce qui défile sous les têtes. */
const COVER = { side: 4000, top: 3000 };
const HEAD_BAND = 6;
const HALF = { titleHeight: 44, side: 14, titleTop: 6 };

/** `tout` : les deux versions fondues, en couleurs. `avant` et `après` : une seule, sans couleur. */
export type Side = 'tout' | 'avant' | 'après';
const isFrame = (node: StepNode): node is Frame => 'frame' in node;

const bodies = (node: StepNode): StepNode[] =>
  isFrame(node) ? node.parts.flatMap((part) => part.body) : node.body;

export const stepsIn = (nodes: StepNode[]): number =>
  nodes.reduce((sum, node) => sum + (isFrame(node) ? 0 : 1) + stepsIn(bodies(node)), 0);

/** Ce qui existe d'un côté. Une condition absente laisse voir ce qu'elle entoure. */
export function sideOf(nodes: StepNode[], side: Side): StepNode[] {
  if (side === 'tout') return nodes;
  const gone = side === 'avant' ? 'ajouté' : 'retiré';

  return nodes.flatMap((node): StepNode[] => {
    if (!isFrame(node))
      return node.status === gone
        ? []
        : [{ ...node, ...(side === 'avant' ? node.was : {}), body: sideOf(node.body, side) }];
    if (node.status === gone) return node.parts.flatMap((part) => sideOf(part.body, side));

    const parts = node.parts
      .filter((part) => part.status !== gone)
      .map((part) => ({
        ...part,
        label: side === 'avant' ? (part.was ?? part.label) : part.label,
        body: sideOf(part.body, side),
      }))
      .filter((part) => part.body.length);

    return parts.length ? [{ ...node, parts }] : [];
  });
}

/** Appels dépliés au départ : le chemin vers chaque changement, puis les premiers niveaux tant que cela reste lisible. */
const ROOM = 26;

function unfolded(sequence: SequenceView): Set<number> {
  const open = new Set<number>([sequence.call.id]);

  const lead = (node: StepNode, up: number[]): void => {
    if (node.status || (!isFrame(node) && node.inside)) up.forEach((index) => open.add(index));
    // Dans ce qui est entièrement ajouté ou retiré, tout est marqué : ce n'est pas un chemin à suivre.
    if (!isFrame(node) && (node.status === 'ajouté' || node.status === 'retiré')) return;
    bodies(node).forEach((otherNode) => lead(otherNode, isFrame(node) ? up : [...up, node.id]));
  };

  if (sequence.status === 'modifié') lead(sequence.call, []);
  let count = 0;
  let level: Step[] = [sequence.call];

  const inner = (nodes: StepNode[]): Step[] =>
    nodes.flatMap((node) => (isFrame(node) ? inner(bodies(node)) : [node]));

  while (level.length) {
    const next: Step[] = [];

    for (const step of level) {
      const own = inner(step.body);

      if (!own.length) continue;
      if (!open.has(step.id) && count + own.length > ROOM) continue;
      open.add(step.id);
      count += own.length;
      next.push(...own);
    }

    level = next;
  }

  return open;
}

const memory = new Map<string, Set<number>>();

const openOf = (sequence: SequenceView) =>
  memory.get(sequence.key) ?? memory.set(sequence.key, unfolded(sequence)).get(sequence.key)!;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const width = textWidth as (text: string, size: number) => number;

interface MessageRow {
  step: Step;
  sender: number;
  recipient: number;
  y: number;
  depth: number;
  end: number;
  hidden: number;
  hasChildren: boolean;
  label: string;
  result: string;
  /** Hauteur de la flèche de retour : toujours là, même sans rien à rendre. Zéro si l'appel reste sur place. */ back: number;
  from: string;
}
interface Box {
  id: number;
  kind: Frame['frame'];
  status?: string;
  y: number;
  end: number;
  first: number;
  last: number;
  in: number;
  parts: { id: number; label: string; was?: string; status?: string; y: number }[];
}
const HEAD = 92;
const LANE_H = 50;

/** Positions. Les participants d'un même module se suivent ; l'extérieur est à droite. */
function layout(sequence: SequenceView, side: Side, open: Set<number>) {
  return new SequenceLayout(sequence, open).run(side);
}

/** Largeur d'un participant : son nom, dans des bornes. */
function widthOf(lane: LaneView, side: Side): number {
  return Math.max(
    LANE.least,
    Math.min(
      LANE.most,
      width(cut(lane.name, MOST.lane), TEXT.lane) +
        (lane.status && side === 'tout' ? SIGN_WIDTH : 0) +
        (lane.kind === 'classe' || lane.kind === 'fichier' ? LANE.linkMargins : LANE.margins),
    ),
  );
}

class SequenceLayout {
  private readonly open: Set<number>;
  private readonly view: SequenceView;
  private readonly seen: Set<string>;
  private at!: Map<string, number>;
  private readonly messages: MessageRow[] = [];
  private readonly frames: Box[] = [];
  private y = HEAD + FIRST_MESSAGE;
  private gaps!: number[];

  constructor(sequence: SequenceView, open: Set<number>) {
    this.open = open;
    this.view = sequence;
    this.seen = new Set<string>([this.view.from]);
  }

  /** Bord droit du dessin : le dernier participant, ou la condition la plus longue. */
  private rightOf(values: number[], wide: number[]): number {
    const lanes = values.map((at, index) => at + wide[index] / 2);

    const frames = this.frames.map(
      (box) =>
        values[box.first] + WORLD.frameText + width(cut(box.parts[0].label, MOST.condition), TEXT.frame),
    );

    return Math.max(...lanes, ...frames) + WORLD.right;
  }

  run(side: Side) {
    const [call] = sideOf([this.view.call], side) as Step[];

    if (call) this.every(call);

    const groups = this.laneGroups();

    const lanes: LaneView[] = [
      ...this.view.lanes.filter((lane) => lane.kind === 'acteur'),
      ...groups.flatMap((group) => group.lanes),
      ...this.view.lanes.filter((lane) => lane.kind === 'dehors' && this.seen.has(lane.id)),
    ];

    this.at = new Map(lanes.map((lane, index) => [lane.id, index]));

    if (call) this.walk(call, this.view.from, 0);

    const wide = lanes.map((lane) => widthOf(lane, side));

    this.gaps = lanes
      .slice(1)
      .map(
        (lane, index) =>
          (wide[index] + wide[index + 1]) / 2 +
          (lane.project !== lanes[index].project ? LANE.modulesGap : LANE.gap),
      );

    this.stretchGaps();
    const values: number[] = [];

    lanes.forEach((_, index) =>
      values.push(index ? values[index - 1] + this.gaps[index - 1] : wide[0] / 2 + LANE.left),
    );

    const boxes = groups.map((group) => this.boxOf(group, values, wide));

    const width = this.rightOf(values, wide);

    return {
      lanes,
      x: values,
      wide,
      messages: this.messages,
      frames: this.frames,
      boxes,
      width,
      height: this.y + WORLD.bottom,
      empty: !call,
    };
  }

  private laneGroups() {
    const inside = this.view.lanes.filter(
      (lane) => lane.project !== undefined && lane.kind !== 'dehors' && lane.kind !== 'acteur',
    );

    return unique(inside.map((lane) => lane.project!))
      .map((path) => ({
        project: path,
        lanes: inside.filter((lane) => lane.project === path && this.seen.has(lane.id)),
      }))
      .filter((group) => group.lanes.length);
  }

  private boxOf(
    group: { project: string; lanes: LaneView[] },
    values: number[],
    wide: number[],
  ): { name: string; x: number; width: number } {
    const is = group.lanes.map((lane) => this.at.get(lane.id)!);
    const left = values[is[0]] - wide[is[0]] / 2 - MODULE.margin;
    const right = values[is.at(-1)!] + wide[is.at(-1)!] / 2 + MODULE.margin;

    return { name: projectName(group.project), x: left, width: right - left };
  }

  private readonly every = (node: StepNode): void => {
    if (!isFrame(node)) this.seen.add(node.to);
    if (isFrame(node) || this.open.has(node.id)) bodies(node).forEach(this.every);
  };

  private stretchGaps(): void {
    // Un nom de module doit tenir au-dessus de ses participants.
    const spans = this.messages
      .map((message) => ({
        first: Math.min(message.sender, message.recipient),
        last: Math.max(message.sender, message.recipient),
        width:
          Math.max(
            width(message.label, TEXT.message) + (message.step.status ? SIGN_WIDTH : 0),
            width(message.result, TEXT.small),
          ) + MESSAGE_MARGINS,
      }))
      .filter((span) => span.last > span.first)
      .sort((span, other) => span.last - span.first - (other.last - other.first));

    for (const span of spans) {
      const have = this.gaps.slice(span.first, span.last).reduce((first, gap) => first + gap, 0);

      if (have < span.width)
        for (let index = span.first; index < span.last; index++)
          this.gaps[index] += (span.width - have) / (span.last - span.first);
    }
  }

  private walk(node: StepNode, from: string, depth: number): void {
    if (isFrame(node)) {
      this.walkFrame(node, from, depth);

      return;
    }

    const hasChildren = node.body.length > 0;
    const on = this.open.has(node.id);

    this.y += 30;

    const message: MessageRow = {
      step: node,
      from,
      sender: this.at.get(from)!,
      recipient: this.at.get(node.to)!,
      y: this.y,
      depth,
      end: 0,
      hidden: hasChildren && !on ? stepsIn(node.body) : 0,
      hasChildren,
      label: cut((node.async ? 'async ' : '') + node.text, MOST.message),
      result: node.ret && node.to !== from ? cut(node.ret, MOST.result) : '',
      back: 0,
    };

    this.messages.push(message);
    this.y += 8;
    if (hasChildren && on) node.body.forEach((otherNode) => this.walk(otherNode, node.to, depth + 1));
    const away = message.sender !== message.recipient;

    this.y += message.result ? AFTER.result : away ? AFTER.back : AFTER.inPlace;
    message.end = this.y;

    if (away) {
      message.back = this.y;
      this.y += 6;
    }
  }

  private walkFrame(frame: Frame, from: string, depth: number): void {
    this.y += 12;
    const start = this.messages.length;

    const box: Box = {
      id: frame.id,
      kind: frame.frame,
      status: frame.status,
      y: this.y,
      end: 0,
      first: 0,
      last: 0,
      in: 0,
      parts: [],
    };

    this.frames.push(box);
    const first = this.frames.length;

    frame.parts.forEach((part, index) => {
      if (index) this.y += 10;
      box.parts.push({ id: part.id, label: part.label, was: part.was, status: part.status, y: this.y });
      this.y += 30;
      part.body.forEach((node) => this.walk(node, from, depth));
    });

    const own = this.messages.slice(start).flatMap((message) => [message.sender, message.recipient]);

    box.first = Math.min(...own);
    box.last = Math.max(...own);
    box.in = Math.max(0, ...this.frames.slice(first).map((box) => box.in + 1));
    this.y += 8;
    box.end = this.y;
    this.y += 8;
  }
}

export interface SequenceOptions {
  padding: Pad;
  split: boolean;
  names: [string, string];
  onstep: (step: Step, from: string) => void;
  onlane: (lane: LaneView) => void;
  onlink: (lane: LaneView) => void;
}

/** Ce qui s'écrit sous le nom d'un participant. */
function underOf(lane: LaneView): string {
  if (lane.via) return `par ${lane.via}`;
  if (lane.open) return 'interface';
  if (lane.kind === 'fichier') return 'fonctions';

  return lane.kind === 'dehors' ? 'extérieur' : '';
}

/** Une version de la séquence dans son cadre. `tell` : ce que la souris survole, pour l'autre version. */
function pane(
  sequence: SequenceView,
  side: Side,
  options: SequenceOptions,
  tell: (key?: string) => void,
  refold: (id: number) => void,
  pad: Pad,
) {
  return new Pane(sequence, side, options, tell, refold, pad).run();
}

class Pane {
  private readonly padding: Pad;
  private readonly side: Side;
  private readonly tell: (key?: string) => void;
  private readonly options: SequenceOptions;
  private readonly view: SequenceView;
  private readonly refold: (id: number) => void;
  private camera!: Camera;
  private readonly element: HTMLElement;
  private readonly world = svg('g');
  private readonly root: SVGSVGElement;
  private plan!: ReturnType<typeof layout>;
  private head!: SVGGElement;
  private keys = new Map<string, Element[]>();

  constructor(
    sequence: SequenceView,
    side: Side,
    options: SequenceOptions,
    tell: (key?: string) => void,
    refold: (id: number) => void,
    pad: Pad,
  ) {
    this.padding = pad;
    this.side = side;
    this.tell = tell;
    this.options = options;
    this.view = sequence;
    this.refold = refold;

    this.element = html('div.seq', {
      tabindex: 0,
      ariaLabel: this.side === 'tout' ? 'Diagramme de séquence' : `Diagramme de séquence, ${this.side}`,
    }) as HTMLElement;

    this.root = svg('svg', {}, this.world);
  }

  run() {
    this.element.append(this.root);

    this.aimCamera();
    this.paint();

    return {
      element: this.element,
      begin: this.begin,
      again: this.again,
      light: this.light,
      follow: this.follow,
      zoom: (factor: number) => this.camera.zoom(factor),
      fit: () => this.camera.fly(this.camera.view([0, 0, this.plan.width, this.plan.height], ZOOM.fit)),
      apply: () => this.camera.apply(),
    };
  }

  /** Redessine sans que l'appel replié bouge sous la souris. */
  private readonly again = (id?: number): void => {
    const was = id === undefined ? undefined : this.yOf(id);

    this.paint();
    const now = id === undefined ? undefined : this.yOf(id);

    if (was !== undefined && now !== undefined)
      this.camera.set({ ...this.camera.eye, y: this.camera.eye.y + (was - now) * this.camera.eye.scale });
    else this.camera.apply();
  };

  /** Au départ : le haut de la séquence, à une taille lisible. */
  private readonly begin = (): void => {
    if (!this.element.clientWidth) return;
    const [top, right, , left] = this.padding();
    const room = this.element.clientWidth - left - right;

    const scale = Math.min(
      ZOOM.most,
      Math.max(PHONE.matches ? ZOOM.leastPhone : ZOOM.least, room / this.plan.width),
    );

    this.camera.set({ scale, x: left + Math.max(0, (room - this.plan.width * scale) / 2), y: top });
  };

  /** Montre l'élément survolé de l'autre côté, en se déplaçant s'il est hors de vue. */
  private readonly follow = (key?: string): void => {
    const element = this.light(key);

    if (!element || !key) return;

    const [rectangle, otherRectangle] = [
      (element.querySelector('.nom') ?? element).getBoundingClientRect(),
      this.element.getBoundingClientRect(),
    ];

    const [otherTop, right, bottom, left] = this.padding();
    const top = otherTop + HEAD * this.camera.eye.scale;

    const [centerX, centerY] = [
      (rectangle.left + rectangle.right) / 2 - otherRectangle.left,
      (rectangle.top + rectangle.bottom) / 2 - otherRectangle.top,
    ];

    const deltaX =
      centerX < left + FOLLOW.side || centerX > otherRectangle.width - right - FOLLOW.side
        ? (otherRectangle.width - right + left) / 2 - centerX
        : 0;

    const deltaY =
      key[0] !== 'l' &&
      (centerY < top + FOLLOW.top || centerY > otherRectangle.height - bottom - FOLLOW.bottom)
        ? (otherRectangle.height - bottom + top) / 2 - centerY
        : 0;

    if (deltaX || deltaY)
      this.camera.fly(
        { scale: this.camera.eye.scale, x: this.camera.eye.x + deltaX, y: this.camera.eye.y + deltaY },
        FOLLOW.milliseconds,
      );
  };

  private readonly light = (key?: string): Element | undefined => {
    const own = key ? this.keys.get(key) : undefined;

    this.root.classList.toggle('focus', !!own);
    this.root.querySelectorAll('.lit').forEach((element) => element.classList.remove('lit'));
    own?.forEach((element) => element.classList.add('lit'));

    return own?.[0];
  };

  private aimCamera(): void {
    this.camera = camera(this.element, {
      draw: ({ x, y, scale }) => {
        this.world.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);

        this.head?.setAttribute(
          'transform',
          `translate(0 ${Math.max(0, (this.padding()[0] - HEAD_GAP - y) / scale)})`,
        );
      },
      world: () => this.plan && [0, 0, this.plan.width, this.plan.height],
      min: 0.12,
      max: 2.5,
      padding: this.padding,
      onempty: (point) => {
        const rectangle = this.element.getBoundingClientRect();

        return !document
          .elementFromPoint(point[0] + rectangle.left, point[1] + rectangle.top)
          ?.closest('.pick');
      },
    });
  }

  private tone(text?: string): string {
    return this.side === 'tout' && text ? `.${TONE[text]}` : '';
  }

  private sign(text?: string): string {
    return this.side === 'tout' && text ? `${SIGN[text]} ` : '';
  }

  private hover(key: string) {
    return {
      onmouseenter: () => {
        this.light(key);
        this.tell(key);
      },
      onmouseleave: () => {
        this.light();
        this.tell();
      },
      onfocus: () => {
        this.light(key);
        this.tell(key);
      },
      onblur: () => {
        this.light();
        this.tell();
      },
    };
  }

  private hold(element: Element, ...keys: string[]): Element {
    keys.forEach((key) => (this.keys.get(key) ?? this.keys.set(key, []).get(key)!).push(element));

    return element;
  }

  private mark(message: MessageRow): string[] {
    return [`s${message.step.id}`, `l${message.step.to}`, `l${message.from}`];
  }

  /** Le retour d'un appel, sous sa flèche. */
  private backShape(message: MessageRow, from: number, direction: number, length: number): SVGGElement {
    const to = this.plan.x[message.recipient] - BAR.edge * direction;

    return svg(
      'g.retour',
      {},
      svg('title', {}, message.step.ret ? `Rend ${message.step.ret}` : 'Retour, sans valeur'),
      svg('path.trait', { d: `M${to} ${message.back}H${from + 1 * direction}` }),
      svg('path.fuite', {
        d: `M${from + BACK.length * direction} ${message.back - BACK.half}L${from} ${message.back}l${BACK.length * direction} 5`,
      }),
      message.result
        ? svg(
            'text.rend',
            {
              x:
                from + direction * Math.min(length / 2, width(message.result, TEXT.small) / 2 + LABEL.margin),
              y: message.back - BACK.textUp,
            },
            message.result,
          )
        : null,
    );
  }

  /** Le bouton qui mène d'un participant à son diagramme de classes, ou à son module. */
  private classLink(lane: LaneView, right: number, top: number): SVGGElement {
    return svg(
      'g.lien-classe.pick',
      {
        'aria-label':
          lane.kind === 'classe'
            ? `Voir ${lane.name} dans le diagramme de classes`
            : `Voir le module de ${lane.name}`,
        ...press(() => this.options.onlink(lane)),
      },
      svg('title', {}, lane.kind === 'classe' ? 'Voir dans le diagramme de classes' : 'Voir le module'),
      svg('rect', { x: right - LANE_LINK.right, y: top + LANE_LINK.top, width: 28, height: 28, rx: 6 }),
      svg('path', { d: `M${right - LANE_LINK.arrowX} ${top + LANE_LINK.arrowY}h6v6m0 -6l-8 8m2 5h-7v-9h3` }),
    );
  }

  private barShape(message: MessageRow): Element {
    return this.hold(
      svg(
        `rect.barre${this.tone(message.step.status === 'modifié' || !message.step.status ? (message.step.inside ? 'modifié' : undefined) : message.step.status)}`,
        {
          x: this.plan.x[message.recipient] - BAR.half + Math.min(BAR.mostShift, message.depth) * BAR.shift,
          y: message.y,
          width: 10,
          height: Math.max(BAR.least, message.end - message.y),
          rx: 3,
        },
      ),
      `s${message.step.id}`,
      `l${message.step.to}`,
    );
  }

  private messageShape(message: MessageRow): Element {
    const direction = message.recipient >= message.sender ? 1 : -1;

    const [from, to] = [
      this.plan.x[message.sender] + BAR.edge * direction,
      this.plan.x[message.recipient] - BAR.edge * direction,
    ];

    const length = Math.abs(to - from);

    const middle = from + direction * this.halfLabelWidth(length, message);

    const text =
      message.step.was && this.side === 'tout'
        ? `${message.step.sig}\nAvant : ${message.step.was.sig}`
        : message.step.sig;

    const element = svg(
      `g.msg.pick${this.tone(message.step.status)}`,
      {
        'aria-label': `${message.label}${message.step.status && this.side === 'tout' ? `, ${message.step.status}` : ''}`,
        ...press(() => this.options.onstep(message.step, message.from)),
        ...this.hover(`s${message.step.id}`),
      },
      svg('title', {}, text),
      svg('rect.zone', {
        x: Math.min(from, to),
        y: message.y - LABEL.zone,
        width: Math.abs(to - from),
        height: 28,
      }),
      svg('path.trait', { d: `M${from} ${message.y}H${to - BAR.edge * direction}` }),
      svg('path.pointe', { d: `M${to} ${message.y}l${-ARROW_LENGTH * direction} -5.5v11z` }),
      svg('text.nom', { x: middle, y: message.y - LABEL.up }, this.sign(message.step.status) + message.label),
      message.back ? this.backShape(message, from, direction, length) : null,
    );

    return this.hold(element, ...this.mark(message));
  }

  private halfLabelWidth(length: number, message: MessageRow) {
    return Math.min(
      length / 2,
      Math.max(
        width(this.sign(message.step.status) + message.label, TEXT.message),
        width(message.result, TEXT.small),
      ) /
        2 +
        LABEL.margin,
    );
  }

  private foldShape(message: MessageRow): Element {
    const direction = message.recipient >= message.sender ? 1 : -1;
    const text = message.hidden ? `+ ${message.hidden}` : '−';
    const otherWidth = Math.max(FOLD.least, width(text, TEXT.frame) + FOLD.margins);
    const centerX = this.plan.x[message.recipient] + (FOLD.gap + otherWidth / 2) * direction;

    return svg(
      `g.pli.pick${message.hidden ? '.plein' : ''}`,
      {
        'aria-label': message.hidden ? `Déplier ${message.hidden} appels` : 'Replier',
        ...press(() => this.refold(message.step.id)),
      },
      svg(
        'title',
        {},
        message.hidden ? `Montrer ${message.hidden} appel${message.hidden > 1 ? 's' : ''}` : 'Replier',
      ),
      svg('rect', {
        x: centerX - otherWidth / 2,
        y: message.y - FOLD.half,
        width: otherWidth,
        height: 22,
        rx: 11,
      }),
      svg('text', { x: centerX, y: message.y + FOLD.textY }, text),
    );
  }

  private paint(): void {
    this.plan = layout(this.view, this.side, openOf(this.view));
    this.keys = new Map();

    const bottom = this.plan.height - WORLD.lineEnd;

    const boxes = this.plan.boxes.map((box) =>
      svg('rect.module', { x: box.x, y: 0, width: box.width, height: bottom, rx: 12 }),
    );

    const lines = this.plan.lanes.map((lane, index) =>
      this.hold(
        svg(`path.vie${this.tone(lane.status)}`, {
          d: `M${this.plan.x[index]} ${HEAD - LANE.top}V${bottom}`,
        }),
        `l${lane.id}`,
      ),
    );

    const frames = this.plan.frames.map((box) => {
      return this.frameShape(box);
    });

    const bars = this.plan.messages.map((message) => this.barShape(message));
    const messages = this.plan.messages.map((message) => this.messageShape(message));

    const folds = this.plan.messages
      .filter((message) => message.hasChildren && message.step.id !== this.view.call.id)
      .map((message) => this.foldShape(message));

    const heads = this.plan.lanes.map((lane, index) => {
      return this.headShape(index, lane);
    });

    this.drawHeads(heads);

    this.world.replaceChildren(...boxes, ...lines, ...frames, ...bars, ...messages, ...folds, this.head);
    const none = this.side === 'avant' ? this.options.names[0] : this.options.names[1];

    this.element.querySelector('.rien')?.remove();

    if (this.plan.empty) {
      this.world.replaceChildren();
      this.element.append(html('div.rien', html('b', `N’existe pas sur ${none}`)));
    }
  }

  private headShape(index: number, lane: LaneView): Element {
    const width = this.plan.wide[index];
    const left = this.plan.x[index] - width / 2;
    const real = lane.kind === 'classe' || lane.kind === 'fichier';
    const top = HEAD - LANE_H - LANE.top;
    const under = underOf(lane);
    const x = real ? left + LANE.textLeft : this.plan.x[index];
    const anchor = real ? 'start' : 'middle';

    const body = [
      svg('title', {}, lane.file ?? lane.name),
      svg('rect.fond', { x: left, y: top, width, height: LANE_H, rx: 8 }),
      svg('rect.teinte', { x: left, y: top, width, height: LANE_H, rx: 8 }),
      svg(
        'text.nom',
        { x, y: top + (under ? LANE.nameAboveUnderY : LANE.nameY), 'text-anchor': anchor },
        this.sign(lane.status) + cut(lane.name, MOST.lane),
      ),
      under
        ? svg('text.sous', { x, y: top + LANE.underY, 'text-anchor': anchor }, cut(under, MOST.under))
        : null,
    ];

    const element = svg(
      `g.tete.${lane.kind}${real ? '.pick' : ''}${this.tone(lane.status)}`,
      {
        'aria-label': lane.name,
        ...(real ? press(() => this.options.onlane(lane)) : {}),
        ...this.hover(`l${lane.id}`),
      },
      ...body,
    );

    const link = real ? this.classLink(lane, left + width, top) : null;

    return this.hold(
      svg('g', {}, element, link),
      `l${lane.id}`,
      ...this.plan.messages
        .filter((message) => message.step.to === lane.id || message.from === lane.id)
        .map((message) => `s${message.step.id}`),
    );
  }

  private frameShape(box: Box): Element {
    const word = box.kind;
    const otherWidth = width(word, TEXT.small) + FRAME.tab;
    // L'onglet tient à gauche de la barre ; un cadre en déborde assez pour entourer ceux qu'il contient.
    const left = this.plan.x[box.first] - FRAME.left - otherWidth - box.in * FRAME.nested;

    const right = Math.max(
      this.plan.x[box.last] + FRAME.right + box.in * FRAME.nested,
      this.plan.x[box.first] +
        FRAME.right +
        Math.max(...box.parts.map((part) => width(cut(part.label, MOST.condition), TEXT.frame))),
    );

    return this.hold(
      svg(
        'g.cadre',
        {},
        this.frameBorder(box, left, right),
        box.parts.map((part, index) =>
          svg(
            `g.branche${this.tone(part.status)}`,
            {},
            index
              ? svg('path.sep', { d: `M${left} ${part.y}H${right}` })
              : svg('path.onglet', {
                  d: `M${left} ${box.y + FRAME.tabTop}q0 -6 6 -6h${otherWidth}v14l-7 8H${left}z`,
                }),
            index ? null : svg('text.mot', { x: left + FRAME.wordLeft, y: box.y + FRAME.wordY }, word),
            svg(
              'text',
              { x: this.plan.x[box.first] + FRAME.left, y: part.y + FRAME.textY },
              svg('title', {}, part.was ? `${part.label}\nAvant : ${part.was}` : part.label),
              this.sign(part.status) + cut(part.label, MOST.condition),
            ),
          ),
        ),
      ),
      ...this.plan.messages
        .filter((message) => message.y > box.y && message.y < box.end)
        .map((message) => `s${message.step.id}`),
    );
  }

  private frameBorder(box: Box, left: number, right: number): SvgChild {
    return svg(`rect.bord${this.tone(box.status)}`, {
      x: left,
      y: box.y,
      width: right - left,
      height: box.end - box.y,
      rx: 6,
    });
  }

  private drawHeads(heads: Element[]): void {
    this.head = svg(
      'g.tetes',
      {},
      svg('rect.cache-haut', {
        x: -COVER.side,
        y: -COVER.top,
        width: this.plan.width + 2 * COVER.side,
        height: COVER.top + HEAD - HEAD_BAND,
      }),
      this.plan.boxes.map((box) => [
        svg('path.module', {
          d: `M${box.x} ${HEAD - HEAD_BAND}V12q0 -12 12 -12h${box.width - MODULE.right}q12 0 12 12V${HEAD - HEAD_BAND}z`,
        }),
        svg(
          'text.titre-module',
          { x: box.x + MODULE.left, y: 22 },
          svg('title', {}, box.name),
          cut(box.name, Math.max(MODULE.least, Math.floor((box.width - MODULE.right) / MODULE.letter))),
        ),
      ]),
      heads,
    ) as SVGGElement;
  }

  private yOf(id: number): number | undefined {
    return this.plan.messages.find((message) => message.step.id === id)?.y;
  }
}

/** La surface de l'écran Séquences. */
export function sequenceSurface(sequence: SequenceView, options: SequenceOptions): Surface {
  return new SequenceBoard(sequence, options).run();
}

class SequenceBoard {
  private readonly options: SequenceOptions;
  private readonly view: SequenceView;
  private readonly element: HTMLElement;
  private readonly open: Set<number>;
  private readonly panes: ReturnType<typeof pane>[] = [];

  constructor(sequence: SequenceView, options: SequenceOptions) {
    this.options = options;
    this.view = sequence;
    this.element = html(`div.seqs${this.options.split ? '.deux' : ''}`) as HTMLElement;
    this.open = openOf(this.view);
  }

  run(): Surface {
    this.addPanes();
    let was = 0;

    const seen = new ResizeObserver(() => {
      const width = this.element.clientWidth;

      if (width && width !== was) {
        was = width;
        this.panes.forEach((pane) => pane.begin());
      }
    });

    seen.observe(this.element);

    return Object.assign(this.element, {
      zoom: (factor: number) => this.panes.forEach((pane) => pane.zoom(factor)),
      fit: () => this.panes.forEach((pane) => pane.fit()),
      light: () => this.panes.forEach((pane) => pane.light()),
      shift: () => this.panes.forEach((pane) => pane.apply()),
      keep: () => seen.disconnect(),
      unfold: (all: boolean) => {
        this.open.clear();
        if (all) {
          const add = (node: StepNode): void => {
            if (!isFrame(node)) this.open.add(node.id);
            bodies(node).forEach(add);
          };

          add(this.view.call);
        } else unfolded(this.view).forEach((index) => this.open.add(index));

        this.panes.forEach((pane) => {
          pane.again();
          pane.begin();
        });
      },
    });
  }

  private readonly refold = (id: number): void => {
    if (this.open.has(id)) this.open.delete(id);
    else this.open.add(id);
    this.panes.forEach((pane) => pane.again(id));
  };

  private addPanes(): void {
    if (this.options.split) {
      (['avant', 'après'] as const).forEach((side, index) => {
        this.addHalf(side, index);
      });
    } else {
      const otherPane = pane(this.view, 'tout', this.options, () => {}, this.refold, this.options.padding);

      this.panes.push(otherPane);
      this.element.append(otherPane.element);
    }
  }

  private addHalf(side: Side, index: number): void {
    // Chaque moitié porte le nom de sa branche ; les commandes de l'écran sont au-dessus de la première rangée.
    const otherPane = pane(this.view, side, this.options, this.tell(index), this.refold, () => {
      const [top, right, , left] = this.options.padding();
      const under = !PHONE.matches || index === 0;

      return [
        (under ? top : 0) + HALF.titleHeight,
        PHONE.matches || index === 1 ? right : HALF.side,
        this.low(),
        left,
      ];
    });

    const title = html('div.cote', this.options.names[index]);

    title.style.top = `${!PHONE.matches || index === 0 ? this.options.padding()[0] : HALF.titleTop}px`;
    otherPane.element.append(title);
    this.panes.push(otherPane);
    this.element.append(otherPane.element);
  }

  private tell(index: number): (key?: string) => void {
    return (key?: string) =>
      this.panes.forEach((pane, otherIndex) => {
        if (otherIndex !== index) pane.follow(key);
      });
  }

  private low(): number {
    return PHONE.matches ? this.options.padding()[2] / 2 : this.options.padding()[2];
  }
}
