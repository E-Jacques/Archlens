// Carte des changements : seuls les éléments touchés, en vert, rouge ou bleu. Plus on s'approche, plus elle détaille.
import { memberKey } from './remarks.tsx';
import { h } from '../lib/dom.ts';
import { camera, PHONE, type Box, type Eye, type Pad, type Point } from '../lib/nav.ts';
import { n } from '../lib/text.ts';
import { KIND } from './classes.ts';
import {
  byId,
  D,
  points,
  types,
  type ClassNode,
  type DeltaLink,
  type FindingRow,
  type Relation,
  type Touch,
  type TypeRow,
} from './data.ts';
import { css } from './diagram.ts';
import { pname, type Rect } from './map.ts';
import {
  relationText,
  umlClasses,
  umlPaint,
  umlPlan,
  type UmlBox,
  type UmlCard,
  type UmlPlan,
} from './uml.ts';

type Part = Touch['parts'][number];
type Module = NonNullable<typeof D>['modules'][number];

export const TONE: Record<string, string> = { ajouté: 'add', retiré: 'del', modifié: 'chg' };
export const SIGN: Record<string, string> = { ajouté: '+', retiré: '−', modifié: '~' };
export const SEEN: Record<string, [string, string]> = {
  ajouté: ['ajouté', 'ajoutés'],
  retiré: ['retiré', 'retirés'],
  modifié: ['modifié', 'modifiés'],
};
export const touches = byId(D?.touches ?? []);
export const touchedMods = byId(D?.modules ?? []);
export const touchesOf = (() => {
  const m = Object.groupBy(D?.touches ?? [], (t) => t.project);

  return (id: string): Touch[] => m[id] ?? [];
})();

// Une classe dont seul le fonctionnement change est modifiée elle aussi, partout dans la page.
for (const t of D?.touches ?? []) {
  const x = t.hasType && types.get(t.id);

  if (x && !x.status) {
    x.status = 'modifié';
    x.changes = t.parts.map((p) => [p.text, ...(p.notes ?? [])].join(' : '));
  }
}

export const kindLabel = (t: { role?: string; kind: string }): string => t.role ?? KIND[t.kind] ?? t.kind;
export const mname = (id: string): string => touchedMods.get(id)?.name ?? pname(id);

/** Ce qu'une carte dit d'un élément : ses changements, sinon ce qu'il contient. */
export const linesOf = (t: Touch): Part[] => {
  if (t.parts.length) return t.parts;
  const x = types.get(t.id);

  if (!x || t.status !== 'ajouté') return t.from ? [{ text: 'déplacé tel quel' }] : [];

  const c = [
    x.methods.length && n(x.methods.length, 'méthode'),
    x.fields.length && n(x.fields.length, 'champ'),
    x.variants.length && n(x.variants.length, 'valeur'),
  ].filter(Boolean);

  return c.length ? [{ text: c.join(', ') }] : [];
};

/** Éléments dont parle un constat : ceux qu'il montre du doigt, sinon tous ceux de ses fichiers (`strict` : seulement s'il n'y en a qu'un). */
export const touchesFor = (f: FindingRow, strict?: boolean): Touch[] => {
  const fs = new Set(f.locs.map((l) => l.file));
  const xs = (D?.touches ?? []).filter((t) => fs.has(t.file));

  const near = xs.filter((t) =>
    f.locs.some((l) => l.file === t.file && l.line >= t.line && l.line <= t.endLine),
  );

  return near.length ? near : strict && xs.length > 1 ? [] : xs;
};

export const alarmed = new Set((D ? points : []).flatMap(({ f }) => touchesFor(f, true).map((t) => t.id)));

export const mid = (b: { w: number; h: number }, x: number, y: number): Point => [x + b.w / 2, y + b.h / 2];

/** Pose des rectangles sans qu'ils se touchent, en épousant la forme de l'écran ; `pull` : couples à rapprocher. */
export function arrange<T extends Rect>(
  boxes: T[],
  aspect: number,
  far: number,
  pull: [string, string][] = [],
  key: (b: T) => string = (b) => b as never,
): Map<string, T> {
  const at = new Map<string, T>();
  const done: T[] = [];
  const order = [...boxes].sort((a, b) => b.w * b.h - a.w * a.h);
  // Les modules reliés se posent à la suite, près de ce à quoi ils tiennent.
  const queue: T[] = [];

  while (order.length) {
    const i = Math.max(
      0,
      order.findIndex((b) =>
        queue.some((q) =>
          pull.some(([f, t]) => (f === key(b) && t === key(q)) || (t === key(b) && f === key(q))),
        ),
      ),
    );

    queue.push(...order.splice(i, 1));
  }

  for (const b of queue) {
    const tied = pull
      .filter(([f, t]) => f === key(b) || t === key(b))
      .map(([f, t]) => at.get(f === key(b) ? t : f))
      .filter(Boolean) as T[];

    const spots = done.length
      ? done.flatMap((d) => [
          [d.x + d.w + far, d.y],
          [d.x, d.y + d.h + far],
          [d.x - b.w - far, d.y],
          [d.x, d.y - b.h - far],
          [d.x + d.w + far, d.y + d.h - b.h],
          [d.x + d.w - b.w, d.y + d.h + far],
        ])
      : [[0, 0]];

    let best: { x: number; y: number; cost: number } | undefined;

    for (const [x, y] of spots) {
      if (
        done.some(
          (d) =>
            x < d.x + d.w + far - 1 &&
            d.x < x + b.w + far - 1 &&
            y < d.y + d.h + far - 1 &&
            d.y < y + b.h + far - 1,
        )
      )
        continue;
      const all = [...done, { ...b, x, y }];
      const W = Math.max(...all.map((d) => d.x + d.w)) - Math.min(...all.map((d) => d.x));
      const H = Math.max(...all.map((d) => d.y + d.h)) - Math.min(...all.map((d) => d.y));
      const c = mid(b, x, y);

      const cost =
        Math.max(W / aspect, H) * 2 +
        (W / aspect + H) * 0.3 +
        tied.reduce((s, o) => {
          const q = mid(o, o.x, o.y);

          return s + Math.hypot(c[0] - q[0], c[1] - q[1]);
        }, 0) *
          0.35;

      if (!best || cost < best.cost) best = { x, y, cost };
    }

    Object.assign(b, { x: best!.x, y: best!.y });
    at.set(key(b), b);
    done.push(b);
  }

  return at;
}

/** Une carte : un élément touché, les lignes qu'elle montre, et combien elle en cache. */
export interface DeltaCard extends Rect {
  id: string;
  t: Touch;
  lines: Part[];
  more: number;
  box: DeltaBox;
  sections?: undefined;
}
/** Le cadre d'un module. `s` et `on` : où il est à l'écran, et s'il est allumé, au dernier dessin. */
export interface DeltaBox extends Rect {
  m: Module;
  cards: DeltaCard[];
  on: boolean;
  s?: Box;
}
export interface DeltaPlan {
  boxes: DeltaBox[];
  links: { l: DeltaLink; a: Point; c: Point; b: Point; on: (t: number) => Point }[];
  at: Map<string, DeltaBox>;
  world: Box;
  cards: Map<string, DeltaCard>;
}
/** Largeur d'un texte écrit en corps 1, à cette graisse. */
export type Wide = (t: string, bold: number) => number;

/** Range les modules touchés, chacun avec ses éléments en colonnes. `aspect` : largeur sur hauteur de l'écran. */
export function deltaPlan(aspect: number, wide: Wide): DeltaPlan {
  const [LEAST, GAP, PAD, HEAD, FAR] = [250, 12, 18, 58, 130];

  const boxes = D!.modules.map((m) => {
    const all = touchesOf(m.id);

    let CW = Math.round(
      Math.min(
        440,
        Math.max(LEAST, ...all.map((t) => wide(t.name, 700) * 17 + (alarmed.has(t.id) ? 78 : 56))),
      ),
    );

    const cards = all.map((t) => {
      const ls = linesOf(t);
      const shown = ls.slice(0, ls.length > 6 ? 5 : 6);

      return {
        t,
        lines: shown,
        more: ls.length - shown.length,
        w: CW,
        h: 58 + (ls.length ? 8 + Math.min(6, ls.length) * 20 : 0),
      } as DeltaCard;
    });

    if (!cards.length)
      return { m, cards, w: Math.max(LEAST, Math.min(460, wide(m.name, 800) * 22 + 60)), h: 74 } as DeltaBox;
    const tall = cards.reduce((s, c) => s + c.h + GAP, 0);

    const cols = Math.max(
      1,
      Math.min(14, cards.length, Math.round(Math.sqrt((tall * Math.min(1.4, Math.max(0.6, aspect))) / CW))),
    );

    // Le nom du module tient en entier, quitte à élargir ses cartes.
    CW = Math.max(CW, Math.ceil((Math.min(620, wide(m.name, 800) * 22 + 34) + GAP) / cols) - GAP);
    for (const c of cards) c.w = CW;
    const ys: number[] = Array(cols).fill(0);

    for (const c of cards) {
      const i = ys.indexOf(Math.min(...ys));

      c.x = PAD + i * (CW + GAP);
      c.y = HEAD + ys[i];
      ys[i] += c.h + GAP;
    }

    return {
      m,
      cards,
      w: 2 * PAD + cols * (CW + GAP) - GAP,
      h: HEAD + Math.max(...ys) - GAP + PAD,
    } as DeltaBox;
  });

  const at = arrange(
    boxes,
    aspect,
    FAR,
    D!.links.map((l) => [l.from, l.to]),
    (b) => b.m.id,
  );

  for (const b of boxes)
    for (const c of b.cards) {
      c.x += b.x;
      c.y += b.y;
      c.box = b;
    }

  // Un lien part du bord d'une boîte et arrive au bord de l'autre. Plusieurs liens d'un même couple s'écartent.
  const count = new Map<string, number>();

  const links = D!.links.map((l) => {
    const [a, b] = [at.get(l.from)!, at.get(l.to)!];
    const pair = [l.from, l.to].sort().join('\n');
    const nth = count.get(pair) ?? 0;

    count.set(pair, nth + 1);
    const [p, q] = [mid(a, a.x, a.y), mid(b, b.x, b.y)];
    const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
    const len = Math.hypot(dx, dy) || 1;
    // Le même côté pour tout le couple, quel que soit le sens du lien.
    const s = (l.from < l.to ? 1 : -1) * (nth % 2 ? -1 : 1) * Math.ceil((nth + 1) / 2) * 60;
    const c: Point = [(p[0] + q[0]) / 2 - (dy / len) * s, (p[1] + q[1]) / 2 + (dx / len) * s];

    const edge = (o: Rect, m: Point, to: Point): Point => {
      const [ux, uy] = [to[0] - m[0], to[1] - m[1]];
      const f = Math.min(ux ? o.w / 2 / Math.abs(ux) : Infinity, uy ? o.h / 2 / Math.abs(uy) : Infinity, 1);

      return [m[0] + ux * f, m[1] + uy * f];
    };

    const [e, g2] = [edge(a, p, c), edge(b, q, c)];

    const on = (t: number): Point => [
      (1 - t) ** 2 * e[0] + 2 * t * (1 - t) * c[0] + t * t * g2[0],
      (1 - t) ** 2 * e[1] + 2 * t * (1 - t) * c[1] + t * t * g2[1],
    ];

    return { l, a: e, c, b: g2, on };
  });

  const xs = boxes.flatMap((b) => [b.x, b.x + b.w]);
  const ys = boxes.flatMap((b) => [b.y, b.y + b.h]);
  const [x0, y0] = [Math.min(...xs) - 30, Math.min(...ys) - 30];

  return {
    boxes,
    links,
    at,
    world: [x0, y0, Math.max(...xs) + 30 - x0, Math.max(...ys) + 30 - y0],
    cards: byId(boxes.flatMap((b) => b.cards.map((c) => Object.assign(c, { id: c.t.id })))),
  };
}

export const linkText = (l: DeltaLink): string => {
  const [a] = l.labels;

  return `${l.broken ? 'Rupture : ' : ''}${a.length > 34 ? `${a.slice(0, 33)}…` : a}${l.labels.length > 1 ? ` +${l.labels.length - 1}` : ''}`;
};

/** Ce qu'on peut choisir sur la carte : un élément touché, ou une classe voisine du diagramme. */
export type Picked = Touch | TypeRow | ClassNode;
/** Éléments ou modules à cadrer. */
export interface Scope {
  ids?: string[];
  modules?: string[];
}
/** Une zone cliquable du dernier dessin. `small` : trop petite pour être visée. */
export interface Hit {
  box: Box;
  t?: Picked;
  l?: DeltaLink | Relation;
  small?: boolean;
}
type Aimed = Omit<Hit, 'box'> & { b?: DeltaBox | UmlBox };
/** Ce que la carte met en avant : `all` quand seuls des modules sont demandés. */
export interface Focus {
  ids: Set<string>;
  mods: Set<string | undefined>;
  all: boolean;
}
export type Chosen = string | DeltaLink | Relation | undefined;
export type Pill = (t: string, spots: Point[], fill: string, ink: string, stroke?: string) => Box | undefined;
export type Write = (
  t: string,
  x: number,
  y: number,
  size: number,
  bold: number,
  color: string,
  max?: number,
) => void;
export interface DeltaOptions {
  onpick: (t: Picked) => void;
  onmodule: (id: string) => void;
  onlink?: (l: DeltaLink | Relation) => void;
  pad: Pad;
  frame?: Scope;
  /** Où en était la caméra ; mis à jour à la sortie. */ keep?: Partial<Eye>;
  /** Diagramme de classes au lieu de la carte. */ uml?: boolean;
  /** Diagramme réduit à ce module. */ only?: string;
}
export type DeltaMap = HTMLDivElement & {
  frame(t?: Scope): void;
  light(t?: Scope): void;
  select(id?: string): void;
  show(statuses: Set<string>): void;
  zoom(f: number): void;
  fit(): void;
  shift(): void;
  keep?(): void;
  spots(): { key: string; box: Box }[];
  probe(): object;
};

/**
 * `onpick(élément)`, `onmodule(id)`, `onlink(lien)`. `pad` : bords cachés par ce qui flotte au-dessus. `frame` : éléments ou modules à cadrer.
 * `el.select(id)`, `el.frame({ ids, modules })`, `el.light(…)`, `el.show(statuts)`, `el.zoom(f)`, `el.fit()`.
 */
export function deltaMap({ onpick, onmodule, onlink, pad, frame, keep, uml, only }: DeltaOptions): DeltaMap {
  const canvas = h('canvas', { tabIndex: 0 });
  const el = h('div.dmap', canvas) as DeltaMap;
  const ctx = canvas.getContext('2d')!;

  canvas.setAttribute('role', 'img');

  canvas.setAttribute(
    'aria-label',
    uml
      ? `Diagramme des ${n(umlClasses(only).length, 'classe touchée', 'classes touchées')}. La liste est dans le panneau.`
      : `Carte des changements : ${n(D!.touches.length, 'élément touché', 'éléments touchés')} dans ${n(D!.modules.filter((m) => m.status).length, 'module')}. La liste complète est dans le panneau.`,
  );

  const C: Record<string, string> = Object.fromEntries(
    ['bg', 'ink', 'soft', 'panel', 'line', 'add', 'del', 'chg', 'slab', 'road'].map((k) => [
      k,
      css(`--${k}`),
    ]),
  );

  C.none = C.road;
  const tone = (s?: string) => C[TONE[s!] ?? 'none'];
  let plan: DeltaPlan | UmlPlan | undefined;
  let held = frame;
  let chosen: Chosen;
  let shown = new Set(Object.keys(TONE));
  let hits: Hit[] = [];
  let ask: number | undefined;
  const FONT = css('--sans');
  const widths = new Map<string, number>();

  const wide: Wide = (t, bold) => {
    const k = `${bold}${t}`;
    let w = widths.get(k);

    if (w === undefined) {
      ctx.save();
      ctx.font = `${bold} 100px ${FONT}`;
      w = ctx.measureText(t).width / 100;
      ctx.restore();
      widths.set(k, w);
    }

    return w;
  };

  const cut = (t: string, max: number, size: number, bold: number) => {
    if (wide(t, bold) * size <= max) return t;
    let keep = Math.max(1, Math.floor((t.length * max) / (wide(t, bold) * size)));

    while (keep > 1 && wide(`${t.slice(0, keep)}…`, bold) * size > max) keep--;

    return `${t.slice(0, keep)}…`;
  };

  const text: Write = (t, x, y, size, bold, color, max = Infinity) => {
    ctx.font = `${bold} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.fillText(cut(t, max, size, bold), x, y);
  };

  const rect = (x: number, y: number, w: number, hh: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, hh, r);
  };

  const near = (): Focus | undefined => {
    if (!held) return;
    const ids = new Set(held.ids ?? []);
    const mods = new Set([...(held.modules ?? []), ...[...ids].map((i) => touches.get(i)?.project)]);

    return { ids, mods, all: !ids.size };
  };

  const paint = () => {
    ask = undefined;
    if (!plan || !canvas.width) return;
    const { x, y, k } = cam.v;
    const dpr = canvas.width / el.clientWidth;
    const [W, H] = [el.clientWidth, el.clientHeight];
    const f = near();

    hits = [];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.lineJoin = 'round';
    ctx.textBaseline = 'alphabetic';
    const S = (u: number, w: number): Point => [u * k + x, w * k + y];

    const off = (sx: number, sy: number, sw: number, sh: number) =>
      sx > W || sy > H || sx + sw < 0 || sy + sh < 0;

    const taken: Box[] = [];

    const free = (b: Box) =>
      !taken.some(
        (o) => b[0] < o[0] + o[2] && o[0] < b[0] + b[2] && b[1] < o[1] + o[3] && o[1] < b[1] + b[3],
      );

    const pill: Pill = (t, spots, fill, ink, stroke) => {
      const size = 13;
      const w = wide(t, 700) * size + 16;
      const hh = 25;

      for (const [cx, cy] of spots) {
        const b: Box = [
          cx > 0 && cx < W && w < W - 12 ? Math.min(W - w - 6, Math.max(6, cx - w / 2)) : cx - w / 2,
          cy - hh / 2,
          w,
          hh,
        ];

        if (!free(b)) continue;
        taken.push(b);
        if (off(...b)) return;
        rect(...b, 7);
        ctx.fillStyle = fill;
        ctx.fill();

        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        text(t, b[0] + 8, b[1] + 17, size, 700, ink);

        return b;
      }
    };

    if (uml)
      return umlPaint({
        ctx,
        S,
        k,
        C,
        tone,
        off,
        text,
        wide,
        rect,
        pill,
        plan: plan as UmlPlan,
        shown,
        chosen,
        hits,
        f,
      });
    // Liens entre modules, sous les boîtes
    const { boxes, links, cards } = plan as DeltaPlan;

    const lit = (l: DeltaLink) =>
      !f ||
      (f.mods.has(l.from) && f.mods.has(l.to)) ||
      (f.mods.size === 1 && (f.mods.has(l.from) || f.mods.has(l.to)));

    // Beaucoup de liens de code s'effacent derrière les échanges, sauf ceux du module choisi.
    const home = typeof chosen === 'string' ? (touches.get(chosen)?.project ?? chosen) : undefined;
    const crowd = links.length > 14;
    const mine = (l: DeltaLink) => home && (l.from === home || l.to === home);
    const loud = (l: DeltaLink) => mine(l) || l === chosen || !!f || l.broken || !crowd;

    for (const q of links) {
      const [a, c, b] = [S(...q.a), S(...q.c), S(...q.b)];

      ctx.globalAlpha =
        !lit(q.l) || !shown.has(q.l.status)
          ? 0.12
          : loud(q.l)
            ? 1
            : home
              ? 0.15
              : q.l.kind === 'code'
                ? 0.4
                : 0.9;

      const an = Math.atan2(b[1] - c[1], b[0] - c[0]);
      const tip = 13;

      ctx.strokeStyle = ctx.fillStyle = tone(q.l.status);
      ctx.lineWidth = q.l === chosen ? 6 : 3.5;
      ctx.setLineDash(q.l.status === 'retiré' ? [9, 7] : []);
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.quadraticCurveTo(...c, b[0] - Math.cos(an) * tip * 0.8, b[1] - Math.sin(an) * tip * 0.8);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(...b);
      for (const s of [-1, 1])
        ctx.lineTo(b[0] - Math.cos(an + s * 0.45) * tip * 1.2, b[1] - Math.sin(an + s * 0.45) * tip * 1.2);
      ctx.fill();
    }

    // Boîtes et cartes
    const tiny = k < 0.3;

    for (const b of boxes) {
      const [sx, sy] = S(b.x, b.y);
      const [sw, sh] = [b.w * k, b.h * k];
      const st = b.m.status;
      const color = tone(st);

      const on =
        (!f || f.mods.has(b.m.id)) && (!st || !b.cards.length || b.cards.some((c) => shown.has(c.t.status)));

      ctx.globalAlpha = on ? 1 : 0.16;
      b.on = on;
      b.s = [sx, sy, sw, sh];
      if (off(sx, sy, sw, sh)) continue;
      const r = Math.min(18, 18 * k + 3);

      rect(sx, sy, sw, sh, r);
      ctx.fillStyle = C.bg;
      ctx.fill();
      ctx.globalAlpha *= st ? 0.16 : 0.08;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = on ? 1 : 0.16;
      ctx.strokeStyle = color;
      ctx.lineWidth = b.m.id === chosen ? 4 : 2;
      if (!st) ctx.setLineDash([6, 5]);
      ctx.stroke();
      ctx.setLineDash([]);

      if (!tiny) {
        const size = Math.min(26, Math.max(22 * k, 12.5));
        const base = sy + (b.cards.length ? 30 : 13 * k < 7 ? 37 : 26) * k + size * 0.36;
        const pre = st ? `${SIGN[st]} ` : '';
        const pw = wide(pre, 800) * size;

        text(pre, sx + 18 * k, base, size, 800, color);
        text(b.m.name, sx + 18 * k + pw, base, size, 800, C.ink, sw - 36 * k - pw);
        if (!b.cards.length && 13 * k > 7)
          text(
            st ? `module ${st}` : 'inchangé, relié à ce qui change',
            sx + 18 * k,
            sy + 56 * k,
            14 * k,
            400,
            C.soft,
            sw - 36 * k,
          );
      }

      for (const c of b.cards) {
        const [cx, cy] = S(c.x, c.y);
        const [cw, ch] = [c.w * k, c.h * k];

        if (off(cx, cy, cw, ch)) continue;
        const t = c.t;
        const tc = tone(t.status);
        const sel = t.id === chosen;

        ctx.globalAlpha = !shown.has(t.status) ? 0.08 : !f || f.ids.has(t.id) || (f.all && on) ? 1 : 0.2;
        rect(cx, cy, cw, ch, Math.min(9, 9 * k + 1));
        const words = k >= 0.3;

        if (!words) {
          ctx.fillStyle = tc;
          ctx.fill();
        } else {
          ctx.fillStyle = C.panel;
          ctx.fill();
          ctx.save();
          ctx.clip();
          ctx.fillStyle = tc;
          ctx.fillRect(cx, cy, Math.max(4, 7 * k), ch);
          ctx.globalAlpha *= 0.2;
          ctx.fillRect(cx, cy, cw, ch);
          ctx.restore();
        }

        if (sel) {
          rect(cx - 3, cy - 3, cw + 6, ch + 6, 10);
          ctx.strokeStyle = C.ink;
          ctx.lineWidth = 3;
          ctx.stroke();
        }

        if (words) {
          const size = Math.min(17 * Math.max(k, 1), Math.max(17 * k, 10.5));
          const fine = 13 * k >= 8;
          const lx = cx + 18 * k;
          const room = cw - 30 * k - (alarmed.has(t.id) ? 20 * k : 0);
          const ty = fine ? cy + 27 * k : cy + Math.min(ch, 70 * k) / 2 + size * 0.36;
          const s = `${SIGN[t.status]} `;
          const pw = wide(s, 800) * size;

          text(s, lx, ty, size, 800, tc);
          text(t.name, lx + pw, ty, size, 700, C.ink, room - pw);

          if (fine) {
            text(kindLabel(t) + (t.from ? ', déplacé' : ''), lx, cy + 46 * k, 13.5 * k, 400, C.soft, room);

            c.lines.forEach((p, i) => {
              const py = cy + (72 + i * 20) * k;

              if (p.status) text(SIGN[p.status], lx, py, 14.5 * k, 800, tone(p.status));
              const dx = p.status ? 15 * k : 0;

              text(p.text, lx + dx, py, 14 * k, 400, C.ink, cw - 30 * k - dx);
            });

            if (c.more)
              text(`et ${c.more} de plus`, lx, cy + (72 + c.lines.length * 20) * k, 13.5 * k, 400, C.soft);
          }
        }

        if (alarmed.has(t.id) && k > 0.16) {
          const q = Math.max(7, 10 * k);
          const [ox, oy] = [cx + cw - q - 4 * k, cy + q + 4 * k];

          ctx.beginPath();
          ctx.arc(ox, oy, q, 0, 7);
          ctx.fillStyle = C.ink;
          ctx.fill();
          ctx.textAlign = 'center';
          text('!', ox, oy + q * 0.55, q * 1.5, 800, C.bg);
          ctx.textAlign = 'left';
        }

        if (ctx.globalAlpha > 0.1) hits.push({ box: [cx, cy, cw, ch], t, small: cw < 44 || ch < 16 });
      }
    }

    // Liens entre classes : seulement ceux de l'élément choisi, sinon tout se croise.
    if (typeof chosen === 'string' && cards.has(chosen))
      for (const e of D!.edges)
        if (e.from === chosen || e.to === chosen) {
          const [a, b] = [cards.get(e.from), cards.get(e.to)];

          if (!a || !b) continue;
          const dir = b.x + b.w / 2 >= a.x + a.w / 2;
          const p = S(a.x + (dir ? a.w : 0), a.y + 29);
          const q = S(b.x + (a.x === b.x ? (dir ? b.w : 0) : dir ? 0 : b.w), b.y + 29);
          const bend = Math.max(26, Math.abs(q[0] - p[0]) / 2) * (dir ? 1 : -1);
          const inn = a.x === b.x ? bend : -bend;

          ctx.globalAlpha = 1;
          ctx.strokeStyle = ctx.fillStyle = tone(e.status);
          ctx.lineWidth = 2.5;
          if (e.status === 'retiré') ctx.setLineDash([6, 5]);
          ctx.beginPath();
          ctx.moveTo(...p);
          ctx.bezierCurveTo(p[0] + bend, p[1], q[0] + inn, q[1], ...q);
          ctx.stroke();
          ctx.setLineDash([]);
          const s = Math.sign(-inn);

          ctx.beginPath();
          ctx.moveTo(...q);
          ctx.lineTo(q[0] - s * 10, q[1] - 6);
          ctx.lineTo(q[0] - s * 10, q[1] + 6);
          ctx.fill();
        }

    // Noms de modules quand les boîtes sont trop petites pour les porter, puis étiquettes des liens
    if (tiny)
      for (const b of [...boxes].sort(
        (a, c) => Number(c.on) - Number(a.on) || c.cards.length - a.cards.length,
      )) {
        const [sx, sy, sw, sh] = b.s!;

        ctx.globalAlpha = b.on ? 1 : 0.3;
        const st = b.m.status;
        const cx = sx + sw / 2;

        pill(
          `${st ? `${SIGN[st]} ` : ''}${cut(b.m.name, 170, 13, 700)}`,
          [
            [cx, sy + sh / 2],
            [cx, sy],
            [cx, sy + sh],
            [cx, sy - 16],
            [cx, sy + sh + 16],
          ],
          C.panel,
          C.ink,
          tone(st),
        );
      }

    for (const q of [...links].sort((a, b) => Number(!!b.l.broken) - Number(!!a.l.broken))) {
      if (!lit(q.l) || !shown.has(q.l.status)) continue;
      const [a, b] = [S(...q.a), S(...q.b)];
      const long = Math.hypot(a[0] - b[0], a[1] - b[1]);

      if ((long < 46 && !q.l.broken) || (!loud(q.l) && (home || q.l.kind === 'code'))) continue;
      ctx.globalAlpha = 1;

      const box = pill(
        linkText(q.l),
        [0.5, 0.35, 0.65, 0.2, 0.8].map((t) => S(...q.on(t))),
        tone(q.l.status),
        C.bg,
      );

      if (box) hits.push({ box, l: q.l });
    }

    ctx.globalAlpha = 1;
  };

  const later = () => {
    ask ??= requestAnimationFrame(paint);
  };

  const hit = ([px, py]: Point): Aimed | undefined => {
    for (let i = hits.length - 1; i >= 0; i--) {
      const {
        box: [x, y, w, hh],
        ...what
      } = hits[i];

      const m = what.l ? 8 : 0;

      if (px >= x - m && px <= x + w + m && py >= y - m && py <= y + hh + m && !what.small) return what;
    }

    const b = plan?.boxes.find(
      (q) =>
        q.s && px >= q.s[0] - 6 && px <= q.s[0] + q.s[2] + 6 && py >= q.s[1] - 6 && py <= q.s[1] + q.s[3] + 6,
    );

    if (b) return { b };
    const { x, y, k } = cam.v;

    for (const q of plan?.links ?? [])
      for (let t = 0; t <= 1; t += 0.04) {
        const [u, v] = q.on(t);

        if (Math.hypot(u * k + x - px, v * k + y - py) < 16) return { l: q.l };
      }
  };

  const boxOf = (ids: string[] = [], mods: string[] = []): Box | undefined => {
    const bs = [...ids.map((i) => plan!.cards.get(i)), ...mods.map((m) => plan!.at.get(m))].filter(
      Boolean,
    ) as Rect[];

    if (!bs.length) return;
    const [x0, y0] = [Math.min(...bs.map((b) => b.x)), Math.min(...bs.map((b) => b.y))];

    return [
      x0 - 24,
      y0 - 24,
      Math.max(...bs.map((b) => b.x + b.w)) - x0 + 48,
      Math.max(...bs.map((b) => b.y + b.h)) - y0 + 48,
    ];
  };

  /** Rapproche un élément s'il est caché ou trop petit pour être lu. */
  const reveal = (id: string) => {
    const c = plan!.cards.get(id);

    if (!c) return;
    const { x, y, k } = cam.v;
    const [t, r, b, l] = pad();
    const [sx, sy, sw, sh] = [c.x * k + x, c.y * k + y, c.w * k, c.h * k];

    if (k >= 0.6 && sx >= l && sy >= t && sx + sw <= el.clientWidth - r && sy + sh <= el.clientHeight - b)
      return later();
    const q = cam.view(boxOf([id])!, Math.max(0.9, Math.min(k, 1.4)));

    cam.fly(q);
  };

  /** Vue d'ouverture : tout, sauf si un diagramme de classes devenait illisible ; on commence alors par la classe la plus reliée. */
  const opening = () => {
    const all = cam.view(plan!.world, 1);

    if (!uml || !PHONE.matches || all.k >= 0.4) return all;
    const { cards, links, world } = plan as UmlPlan;

    const deg = (c: UmlCard) =>
      links.filter((q) => q.l.status && (q.l.from === c.id || q.l.to === c.id)).length +
      (c.c.status ? 0.5 : 0);

    const c = [...cards.values()].sort((a, b) => deg(b) - deg(a))[0];
    const k = 0.56;
    const [t, r, b, l] = pad();
    const [w, hh] = [el.clientWidth, el.clientHeight];

    // Au bord du dessin, on ne montre pas de vide.
    const fix = (c0: number, size: number, w0: number, w1: number, lo: number, hi: number) => {
      const room = hi - lo;

      return size * k <= room
        ? lo + (room - size * k) / 2 - w0 * k
        : Math.min(lo - w0 * k, Math.max(hi - w1 * k, lo + room / 2 - c0 * k));
    };

    const [wx, wy, ww, wh] = world;

    return {
      k,
      x: fix(c.x + c.w / 2, ww, wx, wx + ww, l, w - r),
      y: fix(c.y + c.h / 2, wh, wy, wy + wh, t, hh - b),
    };
  };

  const cam = camera(canvas, {
    draw: later,
    world: () => plan?.world,
    max: 3,
    min: () => (plan ? Math.min(0.5, cam.view(plan.world).k * 0.6) : 0.05),
    pad,
    onempty: (p) => {
      const x = hit(p);

      if (!x) {
        if (chosen) {
          chosen = undefined;
          later();
        }

        return true;
      }

      if (x.t) {
        chosen = x.t.id;
        onpick(x.t);
        setTimeout(() => reveal(x.t!.id), 60);
      } else if (x.l) {
        chosen = x.l;
        later();
        onlink?.(x.l);
      } else {
        chosen = x.b!.m.id;
        onmodule(x.b!.m.id);
        setTimeout(() => cam.fly(cam.view(boxOf([], [x.b!.m.id])!, 1)));
      }

      return false;
    },
  });

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' && !e.buttons)
      canvas.style.cursor = hit([e.offsetX, e.offsetY]) ? 'pointer' : 'grab';
  });

  el.frame = (t) => {
    held = t;
    const b = t && plan && boxOf(t.ids?.length ? t.ids : [], t.ids?.length ? [] : t.modules);

    if (plan) cam.fly(b ? cam.view(b, 1) : opening());
  };

  el.light = (t) => {
    held = t ?? frame;
    later();
  };

  el.select = (id) => {
    chosen = id;
    if (!plan) return;
    if (plan.cards.has(id!)) reveal(id!);
    else if (plan.at.has(id!)) cam.fly(cam.view(boxOf([], [id!])!, 1));
  };

  el.show = (s) => {
    shown = s;
    later();
  };

  el.zoom = (x) => cam.zoom(x);
  el.fit = () => cam.fly(cam.view(plan!.world, 1));
  /** Ce que le panneau recouvre a changé : on recadre tant que personne n'a bougé la carte. */
  let touched = false;

  for (const t of ['pointerdown', 'wheel'])
    canvas.addEventListener(
      t,
      () => {
        touched = true;
      },
      { passive: true },
    );

  el.shift = () => {
    if (!touched && plan) el.frame(held);
  };

  /** Ce qu'une remarque peut viser : modules, classes, puis membres quand ils sont lisibles. */
  el.spots = () => {
    if (!plan) return [];
    const r = el.getBoundingClientRect();
    const { x, y, k } = cam.v;

    const at = (a: number, b: number, w: number, hh: number): Box => [
      a * k + x + r.left,
      b * k + y + r.top,
      w * k,
      hh * k,
    ];

    return plan.boxes.flatMap((b) => [
      { key: `p:${b.m.id}`, box: at(b.x, b.y, b.w, b.h) },
      ...(b.cards as (DeltaCard | UmlCard)[]).flatMap((c) => {
        const id = c.id;
        const own = [{ key: `t:${id}`, box: at(c.x, c.y, c.w, c.h) }];

        if (14 * k < 7.5) return own;
        if (c.sections) {
          let top = c.y + c.head;

          for (const rows of c.sections) {
            rows.forEach((row, i) => {
              if (!row.soft)
                own.push({ key: memberKey(id, row.text), box: at(c.x + 2, top + 7 + i * 20, c.w - 4, 20) });
            });

            top += rows.length * 20 + 14;
          }
        } else if (c.t.parts.length && types.has(id))
          c.lines.forEach((p, i) =>
            own.push({ key: memberKey(id, p.text), box: at(c.x + 8, c.y + 58 + i * 20, c.w - 16, 20) }),
          );

        return own;
      }),
    ]);
  };

  el.probe = () => ({
    ...cam.v,
    hits: hits.map(({ box, t, l, small }) => ({
      box,
      name: t?.name ?? ('labels' in l! ? linkText(l) : relationText(l!)),
      small,
    })),
    boxes: plan!.boxes.map((b) => ({ name: b.m.name, s: b.s })),
  });

  new ResizeObserver(() => {
    const [w, hh] = [el.clientWidth, el.clientHeight];

    if (!w || !hh) return;
    const dpr = Math.min(3, devicePixelRatio || 1);

    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hh * dpr);
    if (!plan) {
      const [t, r, b, l] = pad();
      const shape = Math.max(0.4, Math.min(2.6, (w - l - r) / Math.max(120, hh - t - b)));

      plan = uml ? umlPlan(shape, only, wide) : deltaPlan(shape, wide);
      const b0 = frame && boxOf(frame.ids?.length ? frame.ids : [], frame.ids?.length ? [] : frame.modules);

      if (keep?.k && !frame) {
        cam.set(keep);
        touched = true;
      } else cam.set(b0 ? cam.view(b0, 1) : opening());
      if (plan.cards.has(chosen as string)) reveal(chosen as string);
    } else if (!touched)
      cam.set(
        cam.view(
          (held && boxOf(held.ids?.length ? held.ids : [], held.ids?.length ? [] : held.modules)) ??
            plan.world,
          1,
        ),
      );

    if (keep) {
      Object.assign(keep, cam.v);
      el.keep = () => Object.assign(keep, touched ? cam.v : { k: 0 });
    }

    paint();
  }).observe(el);

  return el;
}
