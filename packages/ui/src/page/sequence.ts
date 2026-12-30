// Dessin d'une séquence : ce qui est visible, où, puis le SVG. Une version, ou deux côte à côte.
import type { Frame, LaneView, SequenceView, Step, StepNode } from '@archlens/core/review/sequences.ts';
import { g as svg, h } from '../lib/dom.ts';
import { camera, PHONE, type Camera, type Pad } from '../lib/nav.ts';
import { uniq } from '../lib/text.ts';
import { SIGN, TONE } from './delta.ts';
import { pname, press, textWidth } from './map.ts';
import type { Surface } from './state.ts';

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
  s: Step;
  a: number;
  b: number;
  y: number;
  depth: number;
  end: number;
  hidden: number;
  kids: boolean;
  label: string;
  ret: string;
  /** Hauteur de la flèche de retour : toujours là, même sans rien à rendre. Zéro si l'appel reste sur place. */ back: number;
  from: string;
}
interface Box {
  id: number;
  kind: Frame['frame'];
  status?: string;
  y: number;
  end: number;
  lo: number;
  hi: number;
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
    112,
    Math.min(
      430,
      width(cut(l.name, 48), 15) +
        (l.status && side === 'tout' ? 16 : 0) +
        (l.kind === 'classe' || l.kind === 'fichier' ? 66 : 30),
    ),
  );
}

class SequenceLayout {
  private readonly open: Set<number>;
  private readonly v: SequenceView;
  private readonly seen: Set<string>;
  private at!: Map<string, number>;
  private readonly msgs: Msg[] = [];
  private readonly frames: Box[] = [];
  private y = HEAD + 22;
  private gaps!: number[];

  constructor(v: SequenceView, open: Set<number>) {
    this.open = open;
    this.v = v;
    this.seen = new Set<string>([this.v.from]);
  }

  run(side: Side) {
    const [call] = sideOf([this.v.call], side) as Step[];

    if (call) this.every(call);

    const inside = this.v.lanes.filter(
      (l) => l.project !== undefined && l.kind !== 'dehors' && l.kind !== 'acteur',
    );

    const groups = uniq(inside.map((l) => l.project!))
      .map((p) => ({ project: p, lanes: inside.filter((l) => l.project === p && this.seen.has(l.id)) }))
      .filter((x) => x.lanes.length);

    const lanes: LaneView[] = [
      ...this.v.lanes.filter((l) => l.kind === 'acteur'),
      ...groups.flatMap((x) => x.lanes),
      ...this.v.lanes.filter((l) => l.kind === 'dehors' && this.seen.has(l.id)),
    ];

    this.at = new Map(lanes.map((l, i) => [l.id, i]));

    if (call) this.walk(call, this.v.from, 0);

    const wide = lanes.map((l) => widthOf(l, side));

    this.gaps = lanes
      .slice(1)
      .map((l, i) => (wide[i] + wide[i + 1]) / 2 + (l.project !== lanes[i].project ? 58 : 22));

    this.stretchGaps();
    const x: number[] = [];

    lanes.forEach((_, i) => x.push(i ? x[i - 1] + this.gaps[i - 1] : wide[0] / 2 + 20));

    const boxes = groups.map((q) => this.boxOf(q, x, wide));

    const W =
      Math.max(
        ...lanes.map((_, i) => x[i] + wide[i] / 2),
        ...this.frames.map((f) => x[f.lo] + 60 + width(cut(f.parts[0].label, 74), 13)),
      ) + 34;

    return { lanes, x, wide, msgs: this.msgs, frames: this.frames, boxes, W, H: this.y + 26, empty: !call };
  }

  private boxOf(
    q: { project: string; lanes: LaneView[] },
    x: number[],
    wide: number[],
  ): { name: string; x: number; w: number } {
    const is = q.lanes.map((l) => this.at.get(l.id)!);
    const lo = x[is[0]] - wide[is[0]] / 2 - 14;
    const hi = x[is.at(-1)!] + wide[is.at(-1)!] / 2 + 14;

    return { name: pname(q.project), x: lo, w: hi - lo };
  }

  private readonly every = (n: StepNode): void => {
    if (!isFrame(n)) this.seen.add(n.to);
    if (isFrame(n) || this.open.has(n.id)) bodies(n).forEach(this.every);
  };

  private stretchGaps(): void {
    // Un nom de module doit tenir au-dessus de ses participants.
    const spans = this.msgs
      .map((m) => ({
        lo: Math.min(m.a, m.b),
        hi: Math.max(m.a, m.b),
        w: Math.max(width(m.label, 14) + (m.s.status ? 16 : 0), width(m.ret, 12.5)) + 44,
      }))
      .filter((s) => s.hi > s.lo)
      .sort((p, q) => p.hi - p.lo - (q.hi - q.lo));

    for (const s of spans) {
      const have = this.gaps.slice(s.lo, s.hi).reduce((p, q) => p + q, 0);

      if (have < s.w) for (let i = s.lo; i < s.hi; i++) this.gaps[i] += (s.w - have) / (s.hi - s.lo);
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
      s: n,
      from,
      a: this.at.get(from)!,
      b: this.at.get(n.to)!,
      y: this.y,
      depth,
      end: 0,
      hidden: kids && !on ? stepsIn(n.body) : 0,
      kids,
      label: cut((n.async ? 'async ' : '') + n.text, 52),
      ret: n.ret && n.to !== from ? cut(n.ret, 42) : '',
      back: 0,
    };

    this.msgs.push(m);
    this.y += 8;
    if (kids && on) n.body.forEach((x) => this.walk(x, n.to, depth + 1));
    const away = m.a !== m.b;

    this.y += m.ret ? 24 : away ? 16 : 8;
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
      lo: 0,
      hi: 0,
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

    const own = this.msgs.slice(start).flatMap((m) => [m.a, m.b]);

    f.lo = Math.min(...own);
    f.hi = Math.max(...own);
    f.in = Math.max(0, ...this.frames.slice(first).map((q) => q.in + 1));
    this.y += 8;
    f.end = this.y;
    this.y += 8;
  }
}

export interface SequenceOptions {
  pad: Pad;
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
  private readonly pad: Pad;
  private readonly side: Side;
  private readonly tell: (key?: string) => void;
  private readonly o: SequenceOptions;
  private readonly v: SequenceView;
  private readonly refold: (id: number) => void;
  private cam!: Camera;
  private readonly el: HTMLElement;
  private readonly world = svg('g');
  private readonly root: SVGSVGElement;
  private p!: ReturnType<typeof layout>;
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
    this.pad = pad;
    this.side = side;
    this.tell = tell;
    this.o = o;
    this.v = v;
    this.refold = refold;

    this.el = h('div.seq', {
      tabindex: 0,
      ariaLabel: this.side === 'tout' ? 'Diagramme de séquence' : `Diagramme de séquence, ${this.side}`,
    }) as HTMLElement;

    this.root = svg('svg', {}, this.world);
  }

  run() {
    this.el.append(this.root);

    this.aimCamera();
    this.paint();

    return {
      el: this.el,
      begin: this.begin,
      again: this.again,
      light: this.light,
      follow: this.follow,
      zoom: (f: number) => this.cam.zoom(f),
      fit: () => this.cam.fly(this.cam.view([0, 0, this.p.W, this.p.H], 1.1)),
      apply: () => this.cam.apply(),
    };
  }

  /** Redessine sans que l'appel replié bouge sous la souris. */
  private readonly again = (id?: number): void => {
    const was = id === undefined ? undefined : this.yOf(id);

    this.paint();
    const now = id === undefined ? undefined : this.yOf(id);

    if (was !== undefined && now !== undefined)
      this.cam.set({ ...this.cam.v, y: this.cam.v.y + (was - now) * this.cam.v.k });
    else this.cam.apply();
  };

  /** Au départ : le haut de la séquence, à une taille lisible. */
  private readonly begin = (): void => {
    if (!this.el.clientWidth) return;
    const [t, r, , l] = this.pad();
    const room = this.el.clientWidth - l - r;
    const k = Math.min(1.1, Math.max(PHONE.matches ? 0.55 : 0.7, room / this.p.W));

    this.cam.set({ k, x: l + Math.max(0, (room - this.p.W * k) / 2), y: t });
  };

  /** Montre l'élément survolé de l'autre côté, en se déplaçant s'il est hors de vue. */
  private readonly follow = (key?: string): void => {
    const e = this.light(key);

    if (!e || !key) return;
    const [r, z] = [(e.querySelector('.nom') ?? e).getBoundingClientRect(), this.el.getBoundingClientRect()];
    const [t, ri, b, l] = this.pad();
    const top = t + HEAD * this.cam.v.k;
    const [cx, cy] = [(r.left + r.right) / 2 - z.left, (r.top + r.bottom) / 2 - z.top];
    const dx = cx < l + 40 || cx > z.width - ri - 40 ? (z.width - ri + l) / 2 - cx : 0;

    const dy =
      key[0] !== 'l' && (cy < top + 20 || cy > z.height - b - 30) ? (z.height - b + top) / 2 - cy : 0;

    if (dx || dy) this.cam.fly({ k: this.cam.v.k, x: this.cam.v.x + dx, y: this.cam.v.y + dy }, 260);
  };

  private readonly light = (key?: string): Element | undefined => {
    const own = key ? this.keys.get(key) : undefined;

    this.root.classList.toggle('focus', !!own);
    this.root.querySelectorAll('.lit').forEach((e) => e.classList.remove('lit'));
    own?.forEach((e) => e.classList.add('lit'));

    return own?.[0];
  };

  private aimCamera(): void {
    this.cam = camera(this.el, {
      draw: ({ x, y, k }) => {
        this.world.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
        this.head?.setAttribute('transform', `translate(0 ${Math.max(0, (this.pad()[0] - 12 - y) / k)})`);
      },
      world: () => this.p && [0, 0, this.p.W, this.p.H],
      min: 0.12,
      max: 2.5,
      pad: this.pad,
      onempty: (q) => {
        const r = this.el.getBoundingClientRect();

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
    return [`s${q.s.id}`, `l${q.s.to}`, `l${q.from}`];
  }

  /** Le retour d'un appel, sous sa flèche. */
  private backShape(m: Msg, from: number, dir: number, len: number): SVGGElement {
    const to = this.p.x[m.b] - 7 * dir;

    return svg(
      'g.retour',
      {},
      svg('title', {}, m.s.ret ? `Rend ${m.s.ret}` : 'Retour, sans valeur'),
      svg('path.trait', { d: `M${to} ${m.back}H${from + 1 * dir}` }),
      svg('path.fuite', { d: `M${from + 9 * dir} ${m.back - 5}L${from} ${m.back}l${9 * dir} 5` }),
      m.ret
        ? svg(
            'text.rend',
            { x: from + dir * Math.min(len / 2, width(m.ret, 12.5) / 2 + 18), y: m.back - 5 },
            m.ret,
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
        ...press(() => this.o.onlink(l)),
      },
      svg('title', {}, l.kind === 'classe' ? 'Voir dans le diagramme de classes' : 'Voir le module'),
      svg('rect', { x: right - 32, y: top + 4, width: 28, height: 28, rx: 6 }),
      svg('path', { d: `M${right - 17} ${top + 11}h6v6m0 -6l-8 8m2 5h-7v-9h3` }),
    );
  }

  private barShape(m: Msg): Element {
    return this.hold(
      svg(
        `rect.barre${this.tone(m.s.status === 'modifié' || !m.s.status ? (m.s.inside ? 'modifié' : undefined) : m.s.status)}`,
        {
          x: this.p.x[m.b] - 5 + Math.min(3, m.depth) * 1.5,
          y: m.y,
          width: 10,
          height: Math.max(12, m.end - m.y),
          rx: 3,
        },
      ),
      `s${m.s.id}`,
      `l${m.s.to}`,
    );
  }

  private messageShape(m: Msg): Element {
    const dir = m.b >= m.a ? 1 : -1;
    const [from, to] = [this.p.x[m.a] + 7 * dir, this.p.x[m.b] - 7 * dir];
    const len = Math.abs(to - from);

    const mid =
      from +
      dir *
        Math.min(len / 2, Math.max(width(this.sign(m.s.status) + m.label, 14), width(m.ret, 12.5)) / 2 + 18);

    const text = m.s.was && this.side === 'tout' ? `${m.s.sig}\nAvant : ${m.s.was.sig}` : m.s.sig;

    const e = svg(
      `g.msg.pick${this.tone(m.s.status)}`,
      {
        'aria-label': `${m.label}${m.s.status && this.side === 'tout' ? `, ${m.s.status}` : ''}`,
        ...press(() => this.o.onstep(m.s, m.from)),
        ...this.hover(`s${m.s.id}`),
      },
      svg('title', {}, text),
      svg('rect.zone', { x: Math.min(from, to), y: m.y - 21, width: Math.abs(to - from), height: 28 }),
      svg('path.trait', { d: `M${from} ${m.y}H${to - 7 * dir}` }),
      svg('path.pointe', { d: `M${to} ${m.y}l${-10 * dir} -5.5v11z` }),
      svg('text.nom', { x: mid, y: m.y - 7 }, this.sign(m.s.status) + m.label),
      m.back ? this.backShape(m, from, dir, len) : null,
    );

    return this.hold(e, ...this.mark(m));
  }

  private foldShape(m: Msg): Element {
    const dir = m.b >= m.a ? 1 : -1;
    const text = m.hidden ? `+ ${m.hidden}` : '−';
    const w = Math.max(24, width(text, 13) + 14);
    const cx = this.p.x[m.b] + (12 + w / 2) * dir;

    return svg(
      `g.pli.pick${m.hidden ? '.plein' : ''}`,
      {
        'aria-label': m.hidden ? `Déplier ${m.hidden} appels` : 'Replier',
        ...press(() => this.refold(m.s.id)),
      },
      svg('title', {}, m.hidden ? `Montrer ${m.hidden} appel${m.hidden > 1 ? 's' : ''}` : 'Replier'),
      svg('rect', { x: cx - w / 2, y: m.y - 11, width: w, height: 22, rx: 11 }),
      svg('text', { x: cx, y: m.y + 4.5 }, text),
    );
  }

  private paint(): void {
    this.p = layout(this.v, this.side, openOf(this.v));
    this.keys = new Map();

    const bottom = this.p.H - 8;

    const boxes = this.p.boxes.map((b) =>
      svg('rect.module', { x: b.x, y: 0, width: b.w, height: bottom, rx: 12 }),
    );

    const lines = this.p.lanes.map((l, i) =>
      this.hold(
        svg(`path.vie${this.tone(l.status)}`, { d: `M${this.p.x[i]} ${HEAD - 8}V${bottom}` }),
        `l${l.id}`,
      ),
    );

    const frames = this.p.frames.map((f) => {
      return this.frameShape(f);
    });

    const bars = this.p.msgs.map((m) => this.barShape(m));
    const msgs = this.p.msgs.map((m) => this.messageShape(m));

    const folds = this.p.msgs
      .filter((m) => m.kids && m.s.id !== this.v.call.id)
      .map((m) => this.foldShape(m));

    const heads = this.p.lanes.map((l, i) => {
      return this.headShape(i, l);
    });

    this.drawHeads(heads);

    this.world.replaceChildren(...boxes, ...lines, ...frames, ...bars, ...msgs, ...folds, this.head);
    const none = this.side === 'avant' ? this.o.names[0] : this.o.names[1];

    this.el.querySelector('.rien')?.remove();

    if (this.p.empty) {
      this.world.replaceChildren();
      this.el.append(h('div.rien', h('b', `N’existe pas sur ${none}`)));
    }
  }

  private headShape(i: number, l: LaneView): Element {
    const w = this.p.wide[i];
    const lx = this.p.x[i] - w / 2;
    const real = l.kind === 'classe' || l.kind === 'fichier';
    const top = HEAD - LANE_H - 8;
    const under = underOf(l);

    const body = [
      svg('title', {}, l.file ?? l.name),
      svg('rect.fond', { x: lx, y: top, width: w, height: LANE_H, rx: 8 }),
      svg('rect.teinte', { x: lx, y: top, width: w, height: LANE_H, rx: 8 }),
      svg(
        'text.nom',
        {
          x: real ? lx + 12 : this.p.x[i],
          y: top + (under ? 22 : 30),
          'text-anchor': real ? 'start' : 'middle',
        },
        this.sign(l.status) + cut(l.name, 48),
      ),
      under
        ? svg(
            'text.sous',
            { x: real ? lx + 12 : this.p.x[i], y: top + 39, 'text-anchor': real ? 'start' : 'middle' },
            cut(under, 32),
          )
        : null,
    ];

    const e = svg(
      `g.tete.${l.kind}${real ? '.pick' : ''}${this.tone(l.status)}`,
      { 'aria-label': l.name, ...(real ? press(() => this.o.onlane(l)) : {}), ...this.hover(`l${l.id}`) },
      ...body,
    );

    const link = real ? this.classLink(l, lx + w, top) : null;

    return this.hold(
      svg('g', {}, e, link),
      `l${l.id}`,
      ...this.p.msgs.filter((m) => m.s.to === l.id || m.from === l.id).map((m) => `s${m.s.id}`),
    );
  }

  private frameShape(f: Box): Element {
    const word = f.kind;
    const w = width(word, 12.5) + 18;
    // L'onglet tient à gauche de la barre ; un cadre en déborde assez pour entourer ceux qu'il contient.
    const lo = this.p.x[f.lo] - 14 - w - f.in * 9;

    const hi = Math.max(
      this.p.x[f.hi] + 34 + f.in * 9,
      this.p.x[f.lo] + 34 + Math.max(...f.parts.map((q) => width(cut(q.label, 74), 13))),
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
              : svg('path.onglet', { d: `M${lo} ${f.y + 6}q0 -6 6 -6h${w}v14l-7 8H${lo}z` }),
            i ? null : svg('text.mot', { x: lo + 9, y: f.y + 15 }, word),
            svg(
              'text',
              { x: this.p.x[f.lo] + 14, y: q.y + 16 },
              svg('title', {}, q.was ? `${q.label}\nAvant : ${q.was}` : q.label),
              this.sign(q.status) + cut(q.label, 74),
            ),
          ),
        ),
      ),
      ...this.p.msgs.filter((m) => m.y > f.y && m.y < f.end).map((m) => `s${m.s.id}`),
    );
  }

  private drawHeads(heads: Element[]): void {
    this.head = svg(
      'g.tetes',
      {},
      svg('rect.cache-haut', { x: -4000, y: -3000, width: this.p.W + 8000, height: 3000 + HEAD - 6 }),
      this.p.boxes.map((b) => [
        svg('path.module', { d: `M${b.x} ${HEAD - 6}V12q0 -12 12 -12h${b.w - 24}q12 0 12 12V${HEAD - 6}z` }),
        svg(
          'text.titre-module',
          { x: b.x + 14, y: 22 },
          svg('title', {}, b.name),
          cut(b.name, Math.max(6, Math.floor((b.w - 24) / 8.2))),
        ),
      ]),
      heads,
    ) as SVGGElement;
  }

  private yOf(id: number): number | undefined {
    return this.p.msgs.find((m) => m.s.id === id)?.y;
  }
}

/** La surface de l'écran Séquences. */
export function sequenceSurface(v: SequenceView, o: SequenceOptions): Surface {
  return new SequenceBoard(v, o).run();
}

class SequenceBoard {
  private readonly o: SequenceOptions;
  private readonly v: SequenceView;
  private readonly el: HTMLElement;
  private readonly open: Set<number>;
  private readonly panes: ReturnType<typeof pane>[] = [];

  constructor(v: SequenceView, o: SequenceOptions) {
    this.o = o;
    this.v = v;
    this.el = h(`div.seqs${this.o.split ? '.deux' : ''}`) as HTMLElement;
    this.open = openOf(this.v);
  }

  run(): Surface {
    this.addPanes();
    let was = 0;

    const seen = new ResizeObserver(() => {
      const w = this.el.clientWidth;

      if (w && w !== was) {
        was = w;
        this.panes.forEach((p) => p.begin());
      }
    });

    seen.observe(this.el);

    return Object.assign(this.el, {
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

          add(this.v.call);
        } else unfolded(this.v).forEach((i) => this.open.add(i));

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
    if (this.o.split) {
      (['avant', 'après'] as const).forEach((side, i) => {
        this.addHalf(side, i);
      });
    } else {
      const p = pane(this.v, 'tout', this.o, () => {}, this.refold, this.o.pad);

      this.panes.push(p);
      this.el.append(p.el);
    }
  }

  private addHalf(side: Side, i: number): void {
    // Chaque moitié porte le nom de sa branche ; les commandes de l'écran sont au-dessus de la première rangée.
    const p = pane(this.v, side, this.o, this.tell(i), this.refold, () => {
      const [t, r, , l] = this.o.pad();
      const under = !PHONE.matches || i === 0;

      return [(under ? t : 0) + 44, PHONE.matches || i === 1 ? r : 14, this.low(), l];
    });

    const title = h('div.cote', this.o.names[i]);

    title.style.top = `${!PHONE.matches || i === 0 ? this.o.pad()[0] : 6}px`;
    p.el.append(title);
    this.panes.push(p);
    this.el.append(p.el);
  }

  private tell(i: number): (key?: string) => void {
    return (key?: string) =>
      this.panes.forEach((p, j) => {
        if (j !== i) p.follow(key);
      });
  }

  private low(): number {
    return PHONE.matches ? this.o.pad()[2] / 2 : this.o.pad()[2];
  }
}
