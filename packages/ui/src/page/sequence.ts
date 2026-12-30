// Dessin d'une séquence : ce qui est visible, où, puis le SVG. Une version, ou deux côte à côte.
import type { Frame, LaneView, SequenceView, Step, StepNode } from '@archlens/core/review/sequences.ts';
import { g as svg, h } from '../lib/dom.ts';
import { camera, PHONE, type Camera, type Pad } from '../lib/nav.ts';
import { uniq } from '../lib/text.ts';
import { SIGN, TONE } from './delta.ts';
import { pname, press, textWidth } from './map.ts';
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
const isFrame = (n: StepNode): n is Frame => 'frame' in n;
const bodies = (n: StepNode): StepNode[] => (isFrame(n) ? n.parts.flatMap((p) => p.body) : n.body);

export const stepsIn = (ns: StepNode[]): number =>
  ns.reduce((s, n) => s + (isFrame(n) ? 0 : 1) + stepsIn(bodies(n)), 0);

/** Ce qui existe d'un côté. Une condition absente laisse voir ce qu'elle entoure. */
export function sideOf(ns: StepNode[], side: Side): StepNode[] {
  if (side === 'tout') return ns;
  const gone = side === 'avant' ? 'ajouté' : 'retiré';

  return ns.flatMap((n): StepNode[] => {
    if (!isFrame(n))
      return n.status === gone
        ? []
        : [{ ...n, ...(side === 'avant' ? n.was : {}), body: sideOf(n.body, side) }];
    if (n.status === gone) return n.parts.flatMap((p) => sideOf(p.body, side));

    const parts = n.parts
      .filter((p) => p.status !== gone)
      .map((p) => ({
        ...p,
        label: side === 'avant' ? (p.was ?? p.label) : p.label,
        body: sideOf(p.body, side),
      }))
      .filter((p) => p.body.length);

    return parts.length ? [{ ...n, parts }] : [];
  });
}

/** Appels dépliés au départ : le chemin vers chaque changement, puis les premiers niveaux tant que cela reste lisible. */
const ROOM = 26;

function unfolded(v: SequenceView): Set<number> {
  const open = new Set<number>([v.call.id]);

  const lead = (n: StepNode, up: number[]): void => {
    if (n.status || (!isFrame(n) && n.inside)) up.forEach((i) => open.add(i));
    // Dans ce qui est entièrement ajouté ou retiré, tout est marqué : ce n'est pas un chemin à suivre.
    if (!isFrame(n) && (n.status === 'ajouté' || n.status === 'retiré')) return;
    bodies(n).forEach((x) => lead(x, isFrame(n) ? up : [...up, n.id]));
  };

  if (v.status === 'modifié') lead(v.call, []);
  let count = 0;
  let level: Step[] = [v.call];
  const inner = (ns: StepNode[]): Step[] => ns.flatMap((n) => (isFrame(n) ? inner(bodies(n)) : [n]));

  while (level.length) {
    const next: Step[] = [];

    for (const s of level) {
      const own = inner(s.body);

      if (!own.length) continue;
      if (!open.has(s.id) && count + own.length > ROOM) continue;
      open.add(s.id);
      count += own.length;
      next.push(...own);
    }

    level = next;
  }

  return open;
}

const memory = new Map<string, Set<number>>();
const openOf = (v: SequenceView) => memory.get(v.key) ?? memory.set(v.key, unfolded(v)).get(v.key)!;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const width = textWidth as (t: string, size: number) => number;

interface Msg {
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
function layout(v: SequenceView, side: Side, open: Set<number>) {
  return new SequenceLayout(v, open).run(side);
}

/** Largeur d'un participant : son nom, dans des bornes. */
function widthOf(l: LaneView, side: Side): number {
  return Math.max(
    LANE.least,
    Math.min(
      LANE.most,
      width(cut(l.name, MOST.lane), TEXT.lane) +
        (l.status && side === 'tout' ? SIGN_WIDTH : 0) +
        (l.kind === 'classe' || l.kind === 'fichier' ? LANE.linkMargins : LANE.margins),
    ),
  );
}

class SequenceLayout {
  private readonly open: Set<number>;
  private readonly view: SequenceView;
  private readonly seen: Set<string>;
  private at!: Map<string, number>;
  private readonly msgs: Msg[] = [];
  private readonly frames: Box[] = [];
  private y = HEAD + FIRST_MESSAGE;
  private gaps!: number[];

  constructor(v: SequenceView, open: Set<number>) {
    this.open = open;
    this.view = v;
    this.seen = new Set<string>([this.view.from]);
  }

  /** Bord droit du dessin : le dernier participant, ou la condition la plus longue. */
  private rightOf(x: number[], wide: number[]): number {
    const lanes = x.map((at, i) => at + wide[i] / 2);

    const frames = this.frames.map(
      (f) => x[f.first] + WORLD.frameText + width(cut(f.parts[0].label, MOST.condition), TEXT.frame),
    );

    return Math.max(...lanes, ...frames) + WORLD.right;
  }

  run(side: Side) {
    const [call] = sideOf([this.view.call], side) as Step[];

    if (call) this.every(call);

    const inside = this.view.lanes.filter(
      (l) => l.project !== undefined && l.kind !== 'dehors' && l.kind !== 'acteur',
    );

    const groups = uniq(inside.map((l) => l.project!))
      .map((p) => ({ project: p, lanes: inside.filter((l) => l.project === p && this.seen.has(l.id)) }))
      .filter((x) => x.lanes.length);

    const lanes: LaneView[] = [
      ...this.view.lanes.filter((l) => l.kind === 'acteur'),
      ...groups.flatMap((x) => x.lanes),
      ...this.view.lanes.filter((l) => l.kind === 'dehors' && this.seen.has(l.id)),
    ];

    this.at = new Map(lanes.map((l, i) => [l.id, i]));

    if (call) this.walk(call, this.view.from, 0);

    const wide = lanes.map((l) => widthOf(l, side));

    this.gaps = lanes
      .slice(1)
      .map(
        (l, i) => (wide[i] + wide[i + 1]) / 2 + (l.project !== lanes[i].project ? LANE.modulesGap : LANE.gap),
      );

    this.stretchGaps();
    const x: number[] = [];

    lanes.forEach((_, i) => x.push(i ? x[i - 1] + this.gaps[i - 1] : wide[0] / 2 + LANE.left));

    const boxes = groups.map((q) => this.boxOf(q, x, wide));

    const width = this.rightOf(x, wide);

    return {
      lanes,
      x,
      wide,
      msgs: this.msgs,
      frames: this.frames,
      boxes,
      W: width,
      height: this.y + WORLD.bottom,
      empty: !call,
    };
  }

  private boxOf(
    q: { project: string; lanes: LaneView[] },
    x: number[],
    wide: number[],
  ): { name: string; x: number; width: number } {
    const is = q.lanes.map((l) => this.at.get(l.id)!);
    const lo = x[is[0]] - wide[is[0]] / 2 - MODULE.margin;
    const hi = x[is.at(-1)!] + wide[is.at(-1)!] / 2 + MODULE.margin;

    return { name: pname(q.project), x: lo, width: hi - lo };
  }

  private readonly every = (n: StepNode): void => {
    if (!isFrame(n)) this.seen.add(n.to);
    if (isFrame(n) || this.open.has(n.id)) bodies(n).forEach(this.every);
  };

  private stretchGaps(): void {
    // Un nom de module doit tenir au-dessus de ses participants.
    const spans = this.msgs
      .map((m) => ({
        first: Math.min(m.sender, m.recipient),
        last: Math.max(m.sender, m.recipient),
        width:
          Math.max(
            width(m.label, TEXT.message) + (m.step.status ? SIGN_WIDTH : 0),
            width(m.result, TEXT.small),
          ) + MESSAGE_MARGINS,
      }))
      .filter((s) => s.last > s.first)
      .sort((p, q) => p.last - p.first - (q.last - q.first));

    for (const s of spans) {
      const have = this.gaps.slice(s.first, s.last).reduce((p, q) => p + q, 0);

      if (have < s.width)
        for (let i = s.first; i < s.last; i++) this.gaps[i] += (s.width - have) / (s.last - s.first);
    }
  }

  private walk(n: StepNode, from: string, depth: number): void {
    if (isFrame(n)) {
      this.walkFrame(n, from, depth);

      return;
    }

    const kids = n.body.length > 0;
    const on = this.open.has(n.id);

    this.y += 30;

    const m: Msg = {
      step: n,
      from,
      sender: this.at.get(from)!,
      recipient: this.at.get(n.to)!,
      y: this.y,
      depth,
      end: 0,
      hidden: kids && !on ? stepsIn(n.body) : 0,
      hasChildren: kids,
      label: cut((n.async ? 'async ' : '') + n.text, MOST.message),
      result: n.ret && n.to !== from ? cut(n.ret, MOST.result) : '',
      back: 0,
    };

    this.msgs.push(m);
    this.y += 8;
    if (kids && on) n.body.forEach((x) => this.walk(x, n.to, depth + 1));
    const away = m.sender !== m.recipient;

    this.y += m.result ? AFTER.result : away ? AFTER.back : AFTER.inPlace;
    m.end = this.y;

    if (away) {
      m.back = this.y;
      this.y += 6;
    }
  }

  private walkFrame(n: Frame, from: string, depth: number): void {
    this.y += 12;
    const start = this.msgs.length;

    const f: Box = {
      id: n.id,
      kind: n.frame,
      status: n.status,
      y: this.y,
      end: 0,
      first: 0,
      last: 0,
      in: 0,
      parts: [],
    };

    this.frames.push(f);
    const first = this.frames.length;

    n.parts.forEach((p, i) => {
      if (i) this.y += 10;
      f.parts.push({ id: p.id, label: p.label, was: p.was, status: p.status, y: this.y });
      this.y += 30;
      p.body.forEach((x) => this.walk(x, from, depth));
    });

    const own = this.msgs.slice(start).flatMap((m) => [m.sender, m.recipient]);

    f.first = Math.min(...own);
    f.last = Math.max(...own);
    f.in = Math.max(0, ...this.frames.slice(first).map((q) => q.in + 1));
    this.y += 8;
    f.end = this.y;
    this.y += 8;
  }
}

export interface SequenceOptions {
  padding: Pad;
  split: boolean;
  names: [string, string];
  onstep: (s: Step, from: string) => void;
  onlane: (l: LaneView) => void;
  onlink: (l: LaneView) => void;
}

/** Ce qui s'écrit sous le nom d'un participant. */
function underOf(l: LaneView): string {
  if (l.via) return `par ${l.via}`;
  if (l.open) return 'interface';
  if (l.kind === 'fichier') return 'fonctions';

  return l.kind === 'dehors' ? 'extérieur' : '';
}

/** Une version de la séquence dans son cadre. `tell` : ce que la souris survole, pour l'autre version. */
function pane(
  v: SequenceView,
  side: Side,
  o: SequenceOptions,
  tell: (key?: string) => void,
  refold: (id: number) => void,
  pad: Pad,
) {
  return new Pane(v, side, o, tell, refold, pad).run();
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
    v: SequenceView,
    side: Side,
    o: SequenceOptions,
    tell: (key?: string) => void,
    refold: (id: number) => void,
    pad: Pad,
  ) {
    this.padding = pad;
    this.side = side;
    this.tell = tell;
    this.options = o;
    this.view = v;
    this.refold = refold;

    this.element = h('div.seq', {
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
      zoom: (f: number) => this.camera.zoom(f),
      fit: () => this.camera.fly(this.camera.view([0, 0, this.plan.W, this.plan.height], ZOOM.fit)),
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
    const [t, r, , l] = this.padding();
    const room = this.element.clientWidth - l - r;
    const k = Math.min(ZOOM.most, Math.max(PHONE.matches ? ZOOM.leastPhone : ZOOM.least, room / this.plan.W));

    this.camera.set({ scale: k, x: l + Math.max(0, (room - this.plan.W * k) / 2), y: t });
  };

  /** Montre l'élément survolé de l'autre côté, en se déplaçant s'il est hors de vue. */
  private readonly follow = (key?: string): void => {
    const e = this.light(key);

    if (!e || !key) return;

    const [r, z] = [
      (e.querySelector('.nom') ?? e).getBoundingClientRect(),
      this.element.getBoundingClientRect(),
    ];

    const [t, ri, b, l] = this.padding();
    const top = t + HEAD * this.camera.eye.scale;
    const [cx, cy] = [(r.left + r.right) / 2 - z.left, (r.top + r.bottom) / 2 - z.top];
    const dx = cx < l + FOLLOW.side || cx > z.width - ri - FOLLOW.side ? (z.width - ri + l) / 2 - cx : 0;

    const dy =
      key[0] !== 'l' && (cy < top + FOLLOW.top || cy > z.height - b - FOLLOW.bottom)
        ? (z.height - b + top) / 2 - cy
        : 0;

    if (dx || dy)
      this.camera.fly(
        { scale: this.camera.eye.scale, x: this.camera.eye.x + dx, y: this.camera.eye.y + dy },
        FOLLOW.milliseconds,
      );
  };

  private readonly light = (key?: string): Element | undefined => {
    const own = key ? this.keys.get(key) : undefined;

    this.root.classList.toggle('focus', !!own);
    this.root.querySelectorAll('.lit').forEach((e) => e.classList.remove('lit'));
    own?.forEach((e) => e.classList.add('lit'));

    return own?.[0];
  };

  private aimCamera(): void {
    this.camera = camera(this.element, {
      draw: ({ x, y, scale: k }) => {
        this.world.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);

        this.head?.setAttribute(
          'transform',
          `translate(0 ${Math.max(0, (this.padding()[0] - HEAD_GAP - y) / k)})`,
        );
      },
      world: () => this.plan && [0, 0, this.plan.W, this.plan.height],
      min: 0.12,
      max: 2.5,
      padding: this.padding,
      onempty: (q) => {
        const r = this.element.getBoundingClientRect();

        return !document.elementFromPoint(q[0] + r.left, q[1] + r.top)?.closest('.pick');
      },
    });
  }

  private tone(s?: string): string {
    return this.side === 'tout' && s ? `.${TONE[s]}` : '';
  }

  private sign(s?: string): string {
    return this.side === 'tout' && s ? `${SIGN[s]} ` : '';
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

  private hold(e: Element, ...ks: string[]): Element {
    ks.forEach((k) => (this.keys.get(k) ?? this.keys.set(k, []).get(k)!).push(e));

    return e;
  }

  private mark(q: Msg): string[] {
    return [`s${q.step.id}`, `l${q.step.to}`, `l${q.from}`];
  }

  /** Le retour d'un appel, sous sa flèche. */
  private backShape(m: Msg, from: number, dir: number, len: number): SVGGElement {
    const to = this.plan.x[m.recipient] - BAR.edge * dir;

    return svg(
      'g.retour',
      {},
      svg('title', {}, m.step.ret ? `Rend ${m.step.ret}` : 'Retour, sans valeur'),
      svg('path.trait', { d: `M${to} ${m.back}H${from + 1 * dir}` }),
      svg('path.fuite', {
        d: `M${from + BACK.length * dir} ${m.back - BACK.half}L${from} ${m.back}l${BACK.length * dir} 5`,
      }),
      m.result
        ? svg(
            'text.rend',
            {
              x: from + dir * Math.min(len / 2, width(m.result, TEXT.small) / 2 + LABEL.margin),
              y: m.back - BACK.textUp,
            },
            m.result,
          )
        : null,
    );
  }

  /** Le bouton qui mène d'un participant à son diagramme de classes, ou à son module. */
  private classLink(l: LaneView, right: number, top: number): SVGGElement {
    return svg(
      'g.lien-classe.pick',
      {
        'aria-label':
          l.kind === 'classe' ? `Voir ${l.name} dans le diagramme de classes` : `Voir le module de ${l.name}`,
        ...press(() => this.options.onlink(l)),
      },
      svg('title', {}, l.kind === 'classe' ? 'Voir dans le diagramme de classes' : 'Voir le module'),
      svg('rect', { x: right - LANE_LINK.right, y: top + LANE_LINK.top, width: 28, height: 28, rx: 6 }),
      svg('path', { d: `M${right - LANE_LINK.arrowX} ${top + LANE_LINK.arrowY}h6v6m0 -6l-8 8m2 5h-7v-9h3` }),
    );
  }

  private barShape(m: Msg): Element {
    return this.hold(
      svg(
        `rect.barre${this.tone(m.step.status === 'modifié' || !m.step.status ? (m.step.inside ? 'modifié' : undefined) : m.step.status)}`,
        {
          x: this.plan.x[m.recipient] - BAR.half + Math.min(BAR.mostShift, m.depth) * BAR.shift,
          y: m.y,
          width: 10,
          height: Math.max(BAR.least, m.end - m.y),
          rx: 3,
        },
      ),
      `s${m.step.id}`,
      `l${m.step.to}`,
    );
  }

  private messageShape(m: Msg): Element {
    const dir = m.recipient >= m.sender ? 1 : -1;
    const [from, to] = [this.plan.x[m.sender] + BAR.edge * dir, this.plan.x[m.recipient] - BAR.edge * dir];
    const len = Math.abs(to - from);

    const mid =
      from +
      dir *
        Math.min(
          len / 2,
          Math.max(width(this.sign(m.step.status) + m.label, TEXT.message), width(m.result, TEXT.small)) / 2 +
            LABEL.margin,
        );

    const text = m.step.was && this.side === 'tout' ? `${m.step.sig}\nAvant : ${m.step.was.sig}` : m.step.sig;

    const e = svg(
      `g.msg.pick${this.tone(m.step.status)}`,
      {
        'aria-label': `${m.label}${m.step.status && this.side === 'tout' ? `, ${m.step.status}` : ''}`,
        ...press(() => this.options.onstep(m.step, m.from)),
        ...this.hover(`s${m.step.id}`),
      },
      svg('title', {}, text),
      svg('rect.zone', {
        x: Math.min(from, to),
        y: m.y - LABEL.zone,
        width: Math.abs(to - from),
        height: 28,
      }),
      svg('path.trait', { d: `M${from} ${m.y}H${to - BAR.edge * dir}` }),
      svg('path.pointe', { d: `M${to} ${m.y}l${-ARROW_LENGTH * dir} -5.5v11z` }),
      svg('text.nom', { x: mid, y: m.y - LABEL.up }, this.sign(m.step.status) + m.label),
      m.back ? this.backShape(m, from, dir, len) : null,
    );

    return this.hold(e, ...this.mark(m));
  }

  private foldShape(m: Msg): Element {
    const dir = m.recipient >= m.sender ? 1 : -1;
    const text = m.hidden ? `+ ${m.hidden}` : '−';
    const w = Math.max(FOLD.least, width(text, TEXT.frame) + FOLD.margins);
    const cx = this.plan.x[m.recipient] + (FOLD.gap + w / 2) * dir;

    return svg(
      `g.pli.pick${m.hidden ? '.plein' : ''}`,
      {
        'aria-label': m.hidden ? `Déplier ${m.hidden} appels` : 'Replier',
        ...press(() => this.refold(m.step.id)),
      },
      svg('title', {}, m.hidden ? `Montrer ${m.hidden} appel${m.hidden > 1 ? 's' : ''}` : 'Replier'),
      svg('rect', { x: cx - w / 2, y: m.y - FOLD.half, width: w, height: 22, rx: 11 }),
      svg('text', { x: cx, y: m.y + FOLD.textY }, text),
    );
  }

  private paint(): void {
    this.plan = layout(this.view, this.side, openOf(this.view));
    this.keys = new Map();

    const bottom = this.plan.height - WORLD.lineEnd;

    const boxes = this.plan.boxes.map((b) =>
      svg('rect.module', { x: b.x, y: 0, width: b.width, height: bottom, rx: 12 }),
    );

    const lines = this.plan.lanes.map((l, i) =>
      this.hold(
        svg(`path.vie${this.tone(l.status)}`, { d: `M${this.plan.x[i]} ${HEAD - LANE.top}V${bottom}` }),
        `l${l.id}`,
      ),
    );

    const frames = this.plan.frames.map((f) => {
      return this.frameShape(f);
    });

    const bars = this.plan.msgs.map((m) => this.barShape(m));
    const msgs = this.plan.msgs.map((m) => this.messageShape(m));

    const folds = this.plan.msgs
      .filter((m) => m.hasChildren && m.step.id !== this.view.call.id)
      .map((m) => this.foldShape(m));

    const heads = this.plan.lanes.map((l, i) => {
      return this.headShape(i, l);
    });

    this.drawHeads(heads);

    this.world.replaceChildren(...boxes, ...lines, ...frames, ...bars, ...msgs, ...folds, this.head);
    const none = this.side === 'avant' ? this.options.names[0] : this.options.names[1];

    this.element.querySelector('.rien')?.remove();

    if (this.plan.empty) {
      this.world.replaceChildren();
      this.element.append(h('div.rien', h('b', `N’existe pas sur ${none}`)));
    }
  }

  private headShape(i: number, l: LaneView): Element {
    const w = this.plan.wide[i];
    const lx = this.plan.x[i] - w / 2;
    const real = l.kind === 'classe' || l.kind === 'fichier';
    const top = HEAD - LANE_H - LANE.top;
    const under = underOf(l);
    const x = real ? lx + LANE.textLeft : this.plan.x[i];
    const anchor = real ? 'start' : 'middle';

    const body = [
      svg('title', {}, l.file ?? l.name),
      svg('rect.fond', { x: lx, y: top, width: w, height: LANE_H, rx: 8 }),
      svg('rect.teinte', { x: lx, y: top, width: w, height: LANE_H, rx: 8 }),
      svg(
        'text.nom',
        { x, y: top + (under ? LANE.nameAboveUnderY : LANE.nameY), 'text-anchor': anchor },
        this.sign(l.status) + cut(l.name, MOST.lane),
      ),
      under
        ? svg('text.sous', { x, y: top + LANE.underY, 'text-anchor': anchor }, cut(under, MOST.under))
        : null,
    ];

    const e = svg(
      `g.tete.${l.kind}${real ? '.pick' : ''}${this.tone(l.status)}`,
      {
        'aria-label': l.name,
        ...(real ? press(() => this.options.onlane(l)) : {}),
        ...this.hover(`l${l.id}`),
      },
      ...body,
    );

    const link = real ? this.classLink(l, lx + w, top) : null;

    return this.hold(
      svg('g', {}, e, link),
      `l${l.id}`,
      ...this.plan.msgs.filter((m) => m.step.to === l.id || m.from === l.id).map((m) => `s${m.step.id}`),
    );
  }

  private frameShape(f: Box): Element {
    const word = f.kind;
    const w = width(word, TEXT.small) + FRAME.tab;
    // L'onglet tient à gauche de la barre ; un cadre en déborde assez pour entourer ceux qu'il contient.
    const lo = this.plan.x[f.first] - FRAME.left - w - f.in * FRAME.nested;

    const hi = Math.max(
      this.plan.x[f.last] + FRAME.right + f.in * FRAME.nested,
      this.plan.x[f.first] +
        FRAME.right +
        Math.max(...f.parts.map((q) => width(cut(q.label, MOST.condition), TEXT.frame))),
    );

    return this.hold(
      svg(
        'g.cadre',
        {},
        svg(`rect.bord${this.tone(f.status)}`, { x: lo, y: f.y, width: hi - lo, height: f.end - f.y, rx: 6 }),
        f.parts.map((q, i) =>
          svg(
            `g.branche${this.tone(q.status)}`,
            {},
            i
              ? svg('path.sep', { d: `M${lo} ${q.y}H${hi}` })
              : svg('path.onglet', { d: `M${lo} ${f.y + FRAME.tabTop}q0 -6 6 -6h${w}v14l-7 8H${lo}z` }),
            i ? null : svg('text.mot', { x: lo + FRAME.wordLeft, y: f.y + FRAME.wordY }, word),
            svg(
              'text',
              { x: this.plan.x[f.first] + FRAME.left, y: q.y + FRAME.textY },
              svg('title', {}, q.was ? `${q.label}\nAvant : ${q.was}` : q.label),
              this.sign(q.status) + cut(q.label, MOST.condition),
            ),
          ),
        ),
      ),
      ...this.plan.msgs.filter((m) => m.y > f.y && m.y < f.end).map((m) => `s${m.step.id}`),
    );
  }

  private drawHeads(heads: Element[]): void {
    this.head = svg(
      'g.tetes',
      {},
      svg('rect.cache-haut', {
        x: -COVER.side,
        y: -COVER.top,
        width: this.plan.W + 2 * COVER.side,
        height: COVER.top + HEAD - HEAD_BAND,
      }),
      this.plan.boxes.map((b) => [
        svg('path.module', {
          d: `M${b.x} ${HEAD - HEAD_BAND}V12q0 -12 12 -12h${b.width - MODULE.right}q12 0 12 12V${HEAD - HEAD_BAND}z`,
        }),
        svg(
          'text.titre-module',
          { x: b.x + MODULE.left, y: 22 },
          svg('title', {}, b.name),
          cut(b.name, Math.max(MODULE.least, Math.floor((b.width - MODULE.right) / MODULE.letter))),
        ),
      ]),
      heads,
    ) as SVGGElement;
  }

  private yOf(id: number): number | undefined {
    return this.plan.msgs.find((m) => m.step.id === id)?.y;
  }
}

/** La surface de l'écran Séquences. */
export function sequenceSurface(v: SequenceView, o: SequenceOptions): Surface {
  return new SequenceBoard(v, o).run();
}

class SequenceBoard {
  private readonly options: SequenceOptions;
  private readonly view: SequenceView;
  private readonly element: HTMLElement;
  private readonly open: Set<number>;
  private readonly panes: ReturnType<typeof pane>[] = [];

  constructor(v: SequenceView, o: SequenceOptions) {
    this.options = o;
    this.view = v;
    this.element = h(`div.seqs${this.options.split ? '.deux' : ''}`) as HTMLElement;
    this.open = openOf(this.view);
  }

  run(): Surface {
    this.addPanes();
    let was = 0;

    const seen = new ResizeObserver(() => {
      const w = this.element.clientWidth;

      if (w && w !== was) {
        was = w;
        this.panes.forEach((p) => p.begin());
      }
    });

    seen.observe(this.element);

    return Object.assign(this.element, {
      zoom: (f: number) => this.panes.forEach((p) => p.zoom(f)),
      fit: () => this.panes.forEach((p) => p.fit()),
      light: () => this.panes.forEach((p) => p.light()),
      shift: () => this.panes.forEach((p) => p.apply()),
      keep: () => seen.disconnect(),
      unfold: (all: boolean) => {
        this.open.clear();
        if (all) {
          const add = (n: StepNode): void => {
            if (!isFrame(n)) this.open.add(n.id);
            bodies(n).forEach(add);
          };

          add(this.view.call);
        } else unfolded(this.view).forEach((i) => this.open.add(i));

        this.panes.forEach((p) => {
          p.again();
          p.begin();
        });
      },
    });
  }

  private readonly refold = (id: number): void => {
    if (this.open.has(id)) this.open.delete(id);
    else this.open.add(id);
    this.panes.forEach((p) => p.again(id));
  };

  private addPanes(): void {
    if (this.options.split) {
      (['avant', 'après'] as const).forEach((side, i) => {
        this.addHalf(side, i);
      });
    } else {
      const p = pane(this.view, 'tout', this.options, () => {}, this.refold, this.options.padding);

      this.panes.push(p);
      this.element.append(p.element);
    }
  }

  private addHalf(side: Side, i: number): void {
    // Chaque moitié porte le nom de sa branche ; les commandes de l'écran sont au-dessus de la première rangée.
    const p = pane(this.view, side, this.options, this.tell(i), this.refold, () => {
      const [t, r, , l] = this.options.padding();
      const under = !PHONE.matches || i === 0;

      return [(under ? t : 0) + HALF.titleHeight, PHONE.matches || i === 1 ? r : HALF.side, this.low(), l];
    });

    const title = h('div.cote', this.options.names[i]);

    title.style.top = `${!PHONE.matches || i === 0 ? this.options.padding()[0] : HALF.titleTop}px`;
    p.element.append(title);
    this.panes.push(p);
    this.element.append(p.element);
  }

  private tell(i: number): (key?: string) => void {
    return (key?: string) =>
      this.panes.forEach((p, j) => {
        if (j !== i) p.follow(key);
      });
  }

  private low(): number {
    return PHONE.matches ? this.options.padding()[2] / 2 : this.options.padding()[2];
  }
}
