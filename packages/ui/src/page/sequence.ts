// Dessin d'une séquence : ce qui est visible, où, puis le SVG. Une version, ou deux côte à côte.
import type { Frame, LaneView, SequenceView, Step, StepNode } from '@archlens/core/review/sequences.ts';
import { g as svg, h } from '../lib/dom.ts';
import { camera, PHONE, type Pad } from '../lib/nav.ts';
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
  const [call] = sideOf([v.call], side) as Step[];
  const seen = new Set<string>([v.from]);

  const every = (n: StepNode): void => {
    if (!isFrame(n)) seen.add(n.to);
    if (isFrame(n) || open.has(n.id)) bodies(n).forEach(every);
  };

  if (call) every(call);
  const inside = v.lanes.filter((l) => l.project !== undefined && l.kind !== 'dehors' && l.kind !== 'acteur');

  const groups = uniq(inside.map((l) => l.project!))
    .map((p) => ({ project: p, lanes: inside.filter((l) => l.project === p && seen.has(l.id)) }))
    .filter((x) => x.lanes.length);

  const lanes: LaneView[] = [
    ...v.lanes.filter((l) => l.kind === 'acteur'),
    ...groups.flatMap((x) => x.lanes),
    ...v.lanes.filter((l) => l.kind === 'dehors' && seen.has(l.id)),
  ];

  const at = new Map(lanes.map((l, i) => [l.id, i]));

  const msgs: Msg[] = [];
  const frames: Box[] = [];
  let y = HEAD + 22;

  const walk = (n: StepNode, from: string, depth: number): void => {
    if (isFrame(n)) {
      y += 12;
      const start = msgs.length;
      const f: Box = { id: n.id, kind: n.frame, status: n.status, y, end: 0, lo: 0, hi: 0, in: 0, parts: [] };

      frames.push(f);
      const first = frames.length;

      n.parts.forEach((p, i) => {
        if (i) y += 10;
        f.parts.push({ id: p.id, label: p.label, was: p.was, status: p.status, y });
        y += 30;
        p.body.forEach((x) => walk(x, from, depth));
      });

      const own = msgs.slice(start).flatMap((m) => [m.a, m.b]);

      f.lo = Math.min(...own);
      f.hi = Math.max(...own);
      f.in = Math.max(0, ...frames.slice(first).map((q) => q.in + 1));
      y += 8;
      f.end = y;
      y += 8;

      return;
    }

    const kids = n.body.length > 0;
    const on = open.has(n.id);

    y += 30;

    const m: Msg = {
      s: n,
      from,
      a: at.get(from)!,
      b: at.get(n.to)!,
      y,
      depth,
      end: 0,
      hidden: kids && !on ? stepsIn(n.body) : 0,
      kids,
      label: cut((n.async ? 'async ' : '') + n.text, 52),
      ret: n.ret && n.to !== from ? cut(n.ret, 42) : '',
      back: 0,
    };

    msgs.push(m);
    y += 8;
    if (kids && on) n.body.forEach((x) => walk(x, n.to, depth + 1));
    const away = m.a !== m.b;

    y += m.ret ? 24 : away ? 16 : 8;
    m.end = y;

    if (away) {
      m.back = y;
      y += 6;
    }
  };

  if (call) walk(call, v.from, 0);

  const wide = lanes.map((l) =>
    Math.max(
      112,
      Math.min(
        430,
        width(cut(l.name, 48), 15) +
          (l.status && side === 'tout' ? 16 : 0) +
          (l.kind === 'classe' || l.kind === 'fichier' ? 66 : 30),
      ),
    ),
  );

  const gaps = lanes
    .slice(1)
    .map((l, i) => (wide[i] + wide[i + 1]) / 2 + (l.project !== lanes[i].project ? 58 : 22));

  // Un nom de module doit tenir au-dessus de ses participants.
  const spans = msgs
    .map((m) => ({
      lo: Math.min(m.a, m.b),
      hi: Math.max(m.a, m.b),
      w: Math.max(width(m.label, 14) + (m.s.status ? 16 : 0), width(m.ret, 12.5)) + 44,
    }))
    .filter((s) => s.hi > s.lo)
    .sort((p, q) => p.hi - p.lo - (q.hi - q.lo));

  for (const s of spans) {
    const have = gaps.slice(s.lo, s.hi).reduce((p, q) => p + q, 0);

    if (have < s.w) for (let i = s.lo; i < s.hi; i++) gaps[i] += (s.w - have) / (s.hi - s.lo);
  }

  const x: number[] = [];

  lanes.forEach((_, i) => x.push(i ? x[i - 1] + gaps[i - 1] : wide[0] / 2 + 20));

  const boxes = groups.map((q) => {
    const is = q.lanes.map((l) => at.get(l.id)!);
    const lo = x[is[0]] - wide[is[0]] / 2 - 14;
    const hi = x[is.at(-1)!] + wide[is.at(-1)!] / 2 + 14;

    return { name: pname(q.project), x: lo, w: hi - lo };
  });

  const W =
    Math.max(
      ...lanes.map((_, i) => x[i] + wide[i] / 2),
      ...frames.map((f) => x[f.lo] + 60 + width(cut(f.parts[0].label, 74), 13)),
    ) + 34;

  return { lanes, x, wide, msgs, frames, boxes, W, H: y + 26, empty: !call };
}

export interface SequenceOptions {
  pad: Pad;
  split: boolean;
  names: [string, string];
  onstep: (s: Step, from: string) => void;
  onlane: (l: LaneView) => void;
  onlink: (l: LaneView) => void;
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
  const el = h('div.seq', {
    tabindex: 0,
    ariaLabel: side === 'tout' ? 'Diagramme de séquence' : `Diagramme de séquence, ${side}`,
  }) as HTMLElement;

  const world = svg('g');
  const root = svg('svg', {}, world);

  el.append(root);
  let p: ReturnType<typeof layout>;
  let head: SVGGElement;
  let keys = new Map<string, Element[]>();

  const cam = camera(el, {
    draw: ({ x, y, k }) => {
      world.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
      head?.setAttribute('transform', `translate(0 ${Math.max(0, (pad()[0] - 12 - y) / k)})`);
    },
    world: () => p && [0, 0, p.W, p.H],
    min: 0.12,
    max: 2.5,
    pad,
    onempty: (q) => {
      const r = el.getBoundingClientRect();

      return !document.elementFromPoint(q[0] + r.left, q[1] + r.top)?.closest('.pick');
    },
  });

  const tone = (s?: string) => (side === 'tout' && s ? `.${TONE[s]}` : '');
  const sign = (s?: string) => (side === 'tout' && s ? `${SIGN[s]} ` : '');

  const light = (key?: string) => {
    const own = key ? keys.get(key) : undefined;

    root.classList.toggle('focus', !!own);
    root.querySelectorAll('.lit').forEach((e) => e.classList.remove('lit'));
    own?.forEach((e) => e.classList.add('lit'));

    return own?.[0];
  };

  /** Montre l'élément survolé de l'autre côté, en se déplaçant s'il est hors de vue. */
  const follow = (key?: string) => {
    const e = light(key);

    if (!e || !key) return;
    const [r, z] = [(e.querySelector('.nom') ?? e).getBoundingClientRect(), el.getBoundingClientRect()];
    const [t, ri, b, l] = pad();
    const top = t + HEAD * cam.v.k;
    const [cx, cy] = [(r.left + r.right) / 2 - z.left, (r.top + r.bottom) / 2 - z.top];
    const dx = cx < l + 40 || cx > z.width - ri - 40 ? (z.width - ri + l) / 2 - cx : 0;

    const dy =
      key[0] !== 'l' && (cy < top + 20 || cy > z.height - b - 30) ? (z.height - b + top) / 2 - cy : 0;

    if (dx || dy) cam.fly({ k: cam.v.k, x: cam.v.x + dx, y: cam.v.y + dy }, 260);
  };

  const hover = (key: string) => ({
    onmouseenter: () => {
      light(key);
      tell(key);
    },
    onmouseleave: () => {
      light();
      tell();
    },
    onfocus: () => {
      light(key);
      tell(key);
    },
    onblur: () => {
      light();
      tell();
    },
  });

  const paint = () => {
    p = layout(v, side, openOf(v));
    keys = new Map();

    const hold = (e: Element, ...ks: string[]) => {
      ks.forEach((k) => (keys.get(k) ?? keys.set(k, []).get(k)!).push(e));

      return e;
    };

    const { x } = p;
    const bottom = p.H - 8;
    const mark = (q: Msg) => [`s${q.s.id}`, `l${q.s.to}`, `l${q.from}`];

    const boxes = p.boxes.map((b) =>
      svg('rect.module', { x: b.x, y: 0, width: b.w, height: bottom, rx: 12 }),
    );

    const lines = p.lanes.map((l, i) =>
      hold(svg(`path.vie${tone(l.status)}`, { d: `M${x[i]} ${HEAD - 8}V${bottom}` }), `l${l.id}`),
    );

    const frames = p.frames.map((f) => {
      const word = f.kind;
      const w = width(word, 12.5) + 18;
      // L'onglet tient à gauche de la barre ; un cadre en déborde assez pour entourer ceux qu'il contient.
      const lo = x[f.lo] - 14 - w - f.in * 9;

      const hi = Math.max(
        x[f.hi] + 34 + f.in * 9,
        x[f.lo] + 34 + Math.max(...f.parts.map((q) => width(cut(q.label, 74), 13))),
      );

      return hold(
        svg(
          'g.cadre',
          {},
          svg(`rect.bord${tone(f.status)}`, { x: lo, y: f.y, width: hi - lo, height: f.end - f.y, rx: 6 }),
          f.parts.map((q, i) =>
            svg(
              `g.branche${tone(q.status)}`,
              {},
              i
                ? svg('path.sep', { d: `M${lo} ${q.y}H${hi}` })
                : svg('path.onglet', { d: `M${lo} ${f.y + 6}q0 -6 6 -6h${w}v14l-7 8H${lo}z` }),
              i ? null : svg('text.mot', { x: lo + 9, y: f.y + 15 }, word),
              svg(
                'text',
                { x: x[f.lo] + 14, y: q.y + 16 },
                svg('title', {}, q.was ? `${q.label}\nAvant : ${q.was}` : q.label),
                sign(q.status) + cut(q.label, 74),
              ),
            ),
          ),
        ),
        ...p.msgs.filter((m) => m.y > f.y && m.y < f.end).map((m) => `s${m.s.id}`),
      );
    });

    const bars = p.msgs.map((m) =>
      hold(
        svg(
          `rect.barre${tone(m.s.status === 'modifié' || !m.s.status ? (m.s.inside ? 'modifié' : undefined) : m.s.status)}`,
          {
            x: x[m.b] - 5 + Math.min(3, m.depth) * 1.5,
            y: m.y,
            width: 10,
            height: Math.max(12, m.end - m.y),
            rx: 3,
          },
        ),
        `s${m.s.id}`,
        `l${m.s.to}`,
      ),
    );

    const msgs = p.msgs.map((m) => {
      const dir = m.b >= m.a ? 1 : -1;
      const [from, to] = [x[m.a] + 7 * dir, x[m.b] - 7 * dir];
      const len = Math.abs(to - from);

      const mid =
        from +
        dir * Math.min(len / 2, Math.max(width(sign(m.s.status) + m.label, 14), width(m.ret, 12.5)) / 2 + 18);

      const text = m.s.was && side === 'tout' ? `${m.s.sig}\nAvant : ${m.s.was.sig}` : m.s.sig;

      const e = svg(
        `g.msg.pick${tone(m.s.status)}`,
        {
          'aria-label': `${m.label}${m.s.status && side === 'tout' ? `, ${m.s.status}` : ''}`,
          ...press(() => o.onstep(m.s, m.from)),
          ...hover(`s${m.s.id}`),
        },
        svg('title', {}, text),
        svg('rect.zone', { x: Math.min(from, to), y: m.y - 21, width: Math.abs(to - from), height: 28 }),
        svg('path.trait', { d: `M${from} ${m.y}H${to - 7 * dir}` }),
        svg('path.pointe', { d: `M${to} ${m.y}l${-10 * dir} -5.5v11z` }),
        svg('text.nom', { x: mid, y: m.y - 7 }, sign(m.s.status) + m.label),
        m.back
          ? svg(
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
            )
          : null,
      );

      return hold(e, ...mark(m));
    });

    const folds = p.msgs
      .filter((m) => m.kids && m.s.id !== v.call.id)
      .map((m) => {
        const dir = m.b >= m.a ? 1 : -1;
        const text = m.hidden ? `+ ${m.hidden}` : '−';
        const w = Math.max(24, width(text, 13) + 14);
        const cx = x[m.b] + (12 + w / 2) * dir;

        return svg(
          `g.pli.pick${m.hidden ? '.plein' : ''}`,
          {
            'aria-label': m.hidden ? `Déplier ${m.hidden} appels` : 'Replier',
            ...press(() => refold(m.s.id)),
          },
          svg('title', {}, m.hidden ? `Montrer ${m.hidden} appel${m.hidden > 1 ? 's' : ''}` : 'Replier'),
          svg('rect', { x: cx - w / 2, y: m.y - 11, width: w, height: 22, rx: 11 }),
          svg('text', { x: cx, y: m.y + 4.5 }, text),
        );
      });

    const heads = p.lanes.map((l, i) => {
      const w = p.wide[i];
      const lx = x[i] - w / 2;
      const real = l.kind === 'classe' || l.kind === 'fichier';
      const top = HEAD - LANE_H - 8;

      const under = l.via
        ? `par ${l.via}`
        : l.open
          ? 'interface'
          : l.kind === 'fichier'
            ? 'fonctions'
            : l.kind === 'dehors'
              ? 'extérieur'
              : '';

      const body = [
        svg('title', {}, l.file ?? l.name),
        svg('rect.fond', { x: lx, y: top, width: w, height: LANE_H, rx: 8 }),
        svg('rect.teinte', { x: lx, y: top, width: w, height: LANE_H, rx: 8 }),
        svg(
          'text.nom',
          { x: real ? lx + 12 : x[i], y: top + (under ? 22 : 30), 'text-anchor': real ? 'start' : 'middle' },
          sign(l.status) + cut(l.name, 48),
        ),
        under
          ? svg(
              'text.sous',
              { x: real ? lx + 12 : x[i], y: top + 39, 'text-anchor': real ? 'start' : 'middle' },
              cut(under, 32),
            )
          : null,
      ];

      const e = svg(
        `g.tete.${l.kind}${real ? '.pick' : ''}${tone(l.status)}`,
        { 'aria-label': l.name, ...(real ? press(() => o.onlane(l)) : {}), ...hover(`l${l.id}`) },
        ...body,
      );

      const link = real
        ? svg(
            'g.lien-classe.pick',
            {
              'aria-label':
                l.kind === 'classe'
                  ? `Voir ${l.name} dans le diagramme de classes`
                  : `Voir le module de ${l.name}`,
              ...press(() => o.onlink(l)),
            },
            svg('title', {}, l.kind === 'classe' ? 'Voir dans le diagramme de classes' : 'Voir le module'),
            svg('rect', { x: lx + w - 32, y: top + 4, width: 28, height: 28, rx: 6 }),
            svg('path', { d: `M${lx + w - 17} ${top + 11}h6v6m0 -6l-8 8m2 5h-7v-9h3` }),
          )
        : null;

      return hold(
        svg('g', {}, e, link),
        `l${l.id}`,
        ...p.msgs.filter((m) => m.s.to === l.id || m.from === l.id).map((m) => `s${m.s.id}`),
      );
    });

    head = svg(
      'g.tetes',
      {},
      svg('rect.cache-haut', { x: -4000, y: -3000, width: p.W + 8000, height: 3000 + HEAD - 6 }),
      p.boxes.map((b) => [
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

    world.replaceChildren(...boxes, ...lines, ...frames, ...bars, ...msgs, ...folds, head);
    const none = side === 'avant' ? o.names[0] : o.names[1];

    el.querySelector('.rien')?.remove();

    if (p.empty) {
      world.replaceChildren();
      el.append(h('div.rien', h('b', `N’existe pas sur ${none}`)));
    }
  };

  /** Au départ : le haut de la séquence, à une taille lisible. */
  const begin = () => {
    if (!el.clientWidth) return;
    const [t, r, , l] = pad();
    const room = el.clientWidth - l - r;
    const k = Math.min(1.1, Math.max(PHONE.matches ? 0.55 : 0.7, room / p.W));

    cam.set({ k, x: l + Math.max(0, (room - p.W * k) / 2), y: t });
  };

  const yOf = (id: number) => p.msgs.find((m) => m.s.id === id)?.y;

  /** Redessine sans que l'appel replié bouge sous la souris. */
  const again = (id?: number) => {
    const was = id === undefined ? undefined : yOf(id);

    paint();
    const now = id === undefined ? undefined : yOf(id);

    if (was !== undefined && now !== undefined) cam.set({ ...cam.v, y: cam.v.y + (was - now) * cam.v.k });
    else cam.apply();
  };

  paint();

  return {
    el,
    begin,
    again,
    light,
    follow,
    zoom: (f: number) => cam.zoom(f),
    fit: () => cam.fly(cam.view([0, 0, p.W, p.H], 1.1)),
    apply: () => cam.apply(),
  };
}

/** La surface de l'écran Séquences. */
export function sequenceSurface(v: SequenceView, o: SequenceOptions): Surface {
  const el = h(`div.seqs${o.split ? '.deux' : ''}`) as HTMLElement;
  const open = openOf(v);
  const panes: ReturnType<typeof pane>[] = [];

  const refold = (id: number) => {
    if (open.has(id)) open.delete(id);
    else open.add(id);
    panes.forEach((p) => p.again(id));
  };

  const tell = (i: number) => (key?: string) =>
    panes.forEach((p, j) => {
      if (j !== i) p.follow(key);
    });

  const low = (): number => (PHONE.matches ? o.pad()[2] / 2 : o.pad()[2]);

  if (o.split) {
    (['avant', 'après'] as const).forEach((side, i) => {
      // Chaque moitié porte le nom de sa branche ; les commandes de l'écran sont au-dessus de la première rangée.
      const p = pane(v, side, o, tell(i), refold, () => {
        const [t, r, , l] = o.pad();
        const under = !PHONE.matches || i === 0;

        return [(under ? t : 0) + 44, PHONE.matches || i === 1 ? r : 14, low(), l];
      });

      const title = h('div.cote', o.names[i]);

      title.style.top = `${!PHONE.matches || i === 0 ? o.pad()[0] : 6}px`;
      p.el.append(title);
      panes.push(p);
      el.append(p.el);
    });
  } else {
    const p = pane(v, 'tout', o, () => {}, refold, o.pad);

    panes.push(p);
    el.append(p.el);
  }

  let was = 0;

  const seen = new ResizeObserver(() => {
    const w = el.clientWidth;

    if (w && w !== was) {
      was = w;
      panes.forEach((p) => p.begin());
    }
  });

  seen.observe(el);

  return Object.assign(el, {
    zoom: (f: number) => panes.forEach((p) => p.zoom(f)),
    fit: () => panes.forEach((p) => p.fit()),
    light: () => panes.forEach((p) => p.light()),
    shift: () => panes.forEach((p) => p.apply()),
    keep: () => seen.disconnect(),
    unfold: (all: boolean) => {
      open.clear();
      if (all) {
        const add = (n: StepNode): void => {
          if (!isFrame(n)) open.add(n.id);
          bodies(n).forEach(add);
        };

        add(v.call);
      } else unfolded(v).forEach((i) => open.add(i));

      panes.forEach((p) => {
        p.again();
        p.begin();
      });
    },
  });
}
