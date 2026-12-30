// Dessin d'un plan : des blocs, des flèches, des cadres. Sert à la carte des écrans et à la carte d'un écran.
import { g as svg, h } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Eye, type Pad, type Point } from '../lib/nav.ts';
import { SIGN, TONE } from './delta.ts';
import { press, textWidth } from './map.ts';
import type { Surface } from './state.ts';

export type { Point };
export interface Block {
  id: string;
  name: string;
  sub?: string;
  title?: string;
  x: number;
  y: number;
  w: number;
  h: number;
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
  pts: Point[];
  dashed?: boolean;
  flat?: boolean;
  status?: string;
}
export interface Zone {
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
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
  let k = Math.max(3, Math.floor((s.length * room) / wide(s, size)));
  const cut = () => (tail ? `…${s.slice(-k)}` : `${s.slice(0, k)}…`);

  while (k > 3 && wide(cut(), size) > room) k--;

  return cut();
}

const tone = (s?: string) => (s ? `.${TONE[s]}` : '');
const TIP = 10;

function road({ pts, flat }: Arrow): { line: string; tip: string } {
  const z = pts.at(-1)!;
  const y = pts.at(-2)!;
  const bow = flat && pts.length === 2 && y[0] === z[0];
  const an = flat ? (z[0] > y[0] ? 0 : Math.PI) : Math.atan2(z[1] - y[1], z[0] - y[0]);
  const back: Point = [z[0] - Math.cos(an) * TIP, z[1] - Math.sin(an) * TIP];
  const side = (s: number) => `${back[0] - Math.sin(an) * 5.5 * s} ${back[1] + Math.cos(an) * 5.5 * s}`;
  const on = [...pts.slice(0, -1), back];
  let line = `M${on[0].join(' ')}`;

  // L'un sous l'autre : la flèche passe à côté.
  if (bow) line += `C${z[0] + 46} ${y[1]} ${z[0] + 46} ${z[1]} ${back.join(' ')}`;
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

export function board(
  plan: Plan,
  o: {
    pad: Pad;
    label: string;
    onpick: (id: string) => void;
    /** Ce qu'une remarque viserait, par bloc. */ target?: (id: string) => string | undefined;
    onempty: () => void;
    at?: Eye;
    save?: (v: Eye) => void;
  },
): Surface {
  const el = h('div.seq.plan', { tabindex: 0, ariaLabel: o.label });
  const world = svg('g');
  const root = svg('svg', {}, world);

  el.append(root);

  const all: Point[] = [
    ...[...plan.blocks, ...plan.zones].flatMap((b): Point[] => [
      [b.x, b.y],
      [b.x + b.w, b.y + b.h],
    ]),
    ...plan.titles.map((t): Point => [t.x, t.y - 16]),
    ...plan.arrows.flatMap((a) => a.pts),
  ];

  const box = (ps: Point[], m: number): Box => {
    const [xs, ys] = [0, 1].map((i) => ps.map((p) => p[i]));
    const [x, y] = [Math.min(...xs) - m, Math.min(...ys) - m];

    return [x, y, Math.max(...xs) + m - x, Math.max(...ys) + m - y];
  };

  const whole: Box = all.length ? box(all, 12) : [0, 0, 100, 100];

  const cam = camera(el, {
    draw: ({ x, y, k }) => world.setAttribute('transform', `translate(${x} ${y}) scale(${k})`),
    world: () => whole,
    min: 0.08,
    max: 2.5,
    pad: o.pad,
    onempty: (q) => {
      const r = el.getBoundingClientRect();

      if (document.elementFromPoint(q[0] + r.left, q[1] + r.top)?.closest('.pick')) return false;
      o.onempty();

      return true;
    },
  });

  const items = new Map<string, Element>();

  const hold = (k: string, e: Element) => {
    items.set(k, e);

    return e;
  };

  const sign = (s?: string) => (s ? `${SIGN[s]} ` : '');

  world.append(
    ...plan.zones.map((z) =>
      z.hex
        ? svg('polygon.hexa', {
            points: ((s) => [
              [z.x, z.y + z.h / 2],
              [z.x + s, z.y],
              [z.x + z.w - s, z.y],
              [z.x + z.w, z.y + z.h / 2],
              [z.x + z.w - s, z.y + z.h],
              [z.x + s, z.y + z.h],
            ])(60)
              .map((p) => p.join())
              .join(' '),
          })
        : svg('rect.module', { x: z.x, y: z.y, width: z.w, height: z.h, rx: 14 }),
    ),
    ...plan.zones
      .filter((z) => z.name)
      .map((z) =>
        svg(
          'text.titre-module',
          z.hex ? { x: z.x + z.w / 2, y: z.y + 30, 'text-anchor': 'middle' } : { x: z.x + 16, y: z.y + 26 },
          svg('title', {}, z.name!),
          clip(z.name!, 14, z.w - (z.hex ? 150 : 30)),
        ),
      ),
    ...plan.arrows.map((a) => {
      const r = road(a);

      return hold(
        `e${a.id}`,
        svg(
          `g.fleche${tone(a.status)}`,
          {},
          svg(`path.trait${a.dashed ? '.recu' : ''}`, { d: r.line }),
          svg('path.pointe', { d: r.tip }),
        ),
      );
    }),
    ...plan.titles.map((t) => svg('text.titre-module.titre-haut', { x: t.x, y: t.y }, t.text)),
    ...plan.blocks.map((b) => {
      const room = b.w - 22;
      const x = b.x + b.w / 2;
      const own = b.h - (b.notes?.length ?? 0) * NOTE;

      return hold(
        `n${b.id}`,
        svg(
          `g.bloc.pick${b.outside ? '.dehors' : ''}${tone(b.status)}`,
          {
            'data-cible': o.target?.(b.id),
            'aria-label': `${b.name}${b.sub ? `, ${b.sub}` : ''}${b.status ? `, ${b.status}` : ''}`,
            ...press(() => o.onpick(b.id)),
          },
          svg('title', {}, b.title ?? [b.name, b.sub].filter(Boolean).join('\n')),
          ...['fond', 'teinte'].map((c) =>
            svg(`rect.${c}`, {
              x: b.x,
              y: b.y,
              width: b.w,
              height: b.h,
              rx: b.round ? Math.min(b.h / 2, 26) : 8,
            }),
          ),
          svg(
            'text.nom',
            { x, y: b.y + (b.sub ? own / 2 - 2 : own / 2 + 5) },
            clip(sign(b.status) + b.name, 15, room),
          ),
          b.sub
            ? svg('text.sous', { x, y: b.y + own / 2 + 15 }, clip(b.sub, 12.5, room, b.sub[0] === '/'))
            : null,
          ...(b.notes ?? []).map((q, i) =>
            svg(
              `text.note${tone(q.status)}`,
              { x, y: b.y + own + i * NOTE + 9 },
              clip(sign(q.status) + q.text, 13, room),
            ),
          ),
        ),
      );
    }),
  );

  let lit: Lit | undefined;

  const spot = () => {
    const bs = plan.blocks.filter((b) => lit!.nodes.has(b.id));

    return bs.length
      ? box(
          bs.flatMap((b): Point[] => [
            [b.x, b.y],
            [b.x + b.w, b.y + b.h],
          ]),
          24,
        )
      : whole;
  };

  const home = () => {
    const v = cam.view(whole, 1.15);
    const least = 0.5;

    if (v.k >= least) return v;
    // Trop grand pour être lu d'un coup : on part du haut, à gauche.
    const [t, r, , l] = o.pad();
    const room = el.clientWidth - l - r;
    const high = whole[1] + (el.clientHeight - t - o.pad()[2]) / least;
    const left = Math.min(...plan.blocks.filter((b) => b.y < high).map((b) => b.x));
    const fits = whole[2] * least <= room;

    return {
      k: least,
      x: fits ? l + (room - whole[2] * least) / 2 - whole[0] * least : l + 16 - left * least,
      y: t - whole[1] * least,
    };
  };

  /** Rend visible ce qui est allumé, sans bouger s'il l'est déjà. */
  const reveal = () => {
    if (!lit || !el.clientWidth) return;
    const b = spot();
    const [t, r, bo, l] = o.pad();
    const { x, y, k } = cam.v;

    if (
      b[0] * k + x >= l &&
      b[1] * k + y >= t &&
      (b[0] + b[2]) * k + x <= el.clientWidth - r &&
      (b[1] + b[3]) * k + y <= el.clientHeight - bo
    )
      return;
    const v = cam.view(b, Math.max(k, 0.8));
    const least = PHONE.matches ? 0.6 : 0.4;
    const c = plan.blocks.find((q) => q.id === lit!.chosen);

    // Un chemin trop large pour être lu d'un coup : on reste lisible, sur le bloc choisi.
    if (v.k < least && c) {
      const left = c.x < whole[0] + whole[2] / 3;

      cam.fly(
        {
          k: least,
          x: left ? l + 16 - c.x * least : (el.clientWidth - r + l) / 2 - (c.x + c.w / 2) * least,
          y: (el.clientHeight - bo + t) / 2 - (c.y + c.h / 2) * least,
        },
        320,
      );
    } else cam.fly(v, 320);
  };

  let was = 0;

  const seen = new ResizeObserver(() => {
    const w = el.clientWidth;

    if (!w || w === was) return;
    const first = !was;

    was = w;

    if (first && o.at?.k) cam.set({ ...o.at });
    else {
      cam.set(home());
      reveal();
    }
  });

  seen.observe(el);

  return Object.assign(el, {
    zoom: (f: number) => cam.zoom(f),
    fit: () => cam.fly(cam.view(whole, 1.15)),
    shift: () => cam.apply(),
    keep: () => {
      seen.disconnect();
      o.save?.({ ...cam.v });
    },
    light: (to?: unknown) => {
      lit = to as Lit | undefined;
      root.classList.toggle('focus', !!lit);

      for (const [k, e] of items) {
        const on = !!lit && (k[0] === 'n' ? lit.nodes : lit.edges).has(k.slice(1));

        e.classList.toggle('lit', on);
        e.classList.toggle('choisi', !!lit?.chosen && k === `n${lit.chosen}`);
      }

      reveal();
    },
  });
}
