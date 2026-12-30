// Diagramme de classes d'une branche : les classes touchées, leurs membres et leurs relations, chacun à sa couleur.
import { KIND } from './classes.ts';
import { byId, D, types, type ClassNode, type Delta, type Relation, type Status } from './data.ts';
import type { Box, Point } from '../lib/nav.ts';
import type { Dagre } from '../lib/dagre.ts';
import { pname, type Rect } from './map.ts';
import {
  alarmed,
  arrange,
  mname,
  SIGN,
  touchedMods,
  touches,
  type Chosen,
  type Focus,
  type Hit,
  type Picked,
  type Pill,
  type Wide,
  type Write,
} from './delta.ts';
import { n } from '../lib/text.ts';

declare const dagre: Dagre;
/** Une ligne de classe. `soft` : un compte, pas un membre. */
interface Line {
  text: string;
  status?: Status;
  soft?: boolean;
}
/** Une classe posée : `sections` empile marques, propriétés, méthodes ; `head`, hauteur de l'en-tête. */
export interface UmlCard extends Rect {
  c: ClassNode;
  id: string;
  sections: Line[][];
  head: number;
  t: Picked;
}
/** Le cadre d'un module. `s` et `on` : où il est à l'écran, et s'il est allumé, au dernier dessin. */
export interface UmlBox extends Rect {
  m: { id: string; name: string; status?: Status };
  cards: UmlCard[];
  least: number;
  on: boolean;
  s?: Box;
}
/** `at` : la place de l'étiquette. `far` : un lien direct entre deux modules, parmi beaucoup. */
export interface UmlLink {
  l: Relation;
  pts: Point[];
  at?: Point;
  far?: boolean;
  alpha: number;
  on: (t: number) => Point;
}
export interface UmlPlan {
  boxes: UmlBox[];
  links: UmlLink[];
  at: Map<string, UmlBox>;
  world: Box;
  cards: Map<string, UmlCard>;
}
/** Un groupe dessiné à part, à sa propre origine (`x0`, `y0`). `arrange` lui donne ensuite sa place. */
interface Drawing extends Rect {
  boxes: UmlBox[];
  links: UmlLink[];
  place: Map<string, Point>;
  x0: number;
  y0: number;
}

export const U: Delta['classes'] = D?.classes ?? { nodes: [], relations: [] };
export const classOf = byId(U.nodes);
export const VERBED: Record<string, string> = {
  extends: 'hérite de',
  implements: 'réalise',
  holds: 'contient',
  creates: 'crée',
  uses: 'utilise',
};
export const WAS: Record<string, string> = {
  extends: 'héritait',
  implements: 'réalisait',
  holds: 'contenait',
  creates: 'créait',
  uses: 'utilisait',
};
export const STEREO = (c: ClassNode): string =>
  c.role
    ? `«${c.role}»`
    : c.abstract && c.kind === 'class'
      ? '«abstraite»'
      : c.kind === 'class'
        ? ''
        : `«${KIND[c.kind] ?? c.kind}»`;
export const relationText = (r: Relation): string =>
  `${SIGN[r.status!]} ${VERBED[r.kind]}${r.was ? ` (${WAS[r.was]})` : ''}`;
/** Classes touchées d'un module, ou de toute la branche. */
export const umlClasses = (only?: string): ClassNode[] =>
  U.nodes.filter((c) => c.status && (!only || c.project === only));

/** Hauteurs et lignes d'une classe : en-tête, puis marques, propriétés, méthodes, et ce qui n'a pas bougé. */
export function umlCard(c: ClassNode, wide: Wide): UmlCard {
  const MAX = 24;
  const sections: Line[][] = [];

  for (const rows of [c.marks, c.fields, c.methods])
    if (rows.length) {
      const cutAt = rows.length > MAX + 1 ? MAX : rows.length;

      sections.push([
        ...rows.slice(0, cutAt),
        ...(rows.length > cutAt ? [{ text: `et ${rows.length - cutAt} de plus`, soft: true }] : []),
      ]);
    }

  const s = c.still;

  const rest =
    s &&
    [
      s.fields && n(s.fields, c.kind === 'enum' ? 'valeur' : 'propriété'),
      s.methods && n(s.methods, 'méthode'),
    ].filter(Boolean);

  if (rest?.length) sections.push([{ text: `${rest.join(' et ')} sans changement`, soft: true }]);
  const head = STEREO(c) ? 58 : 42;

  const w = Math.min(
    380,
    Math.max(150, wide(c.name, 700) * 17 + 60, ...sections.flat().map((r) => wide(r.text, 400) * 14 + 48)),
  );

  return {
    c,
    id: c.id,
    sections,
    head,
    w,
    h: head + sections.reduce((t, rows) => t + rows.length * 20 + 14, 0),
  } as UmlCard;
}

/** Place les classes : dagre pour celles qui sont reliées, une grille pour les autres, puis les groupes côte à côte. */
export function umlPlan(aspect: number, only: string | undefined, wide: Wide): UmlPlan {
  const own = new Set(umlClasses(only).map((c) => c.id));
  const relations = U.relations.filter((r) => own.has(r.from) || own.has(r.to));
  const used = new Set([...own, ...relations.flatMap((r) => [r.from, r.to])]);
  const cards = U.nodes.filter((c) => used.has(c.id)).map((c) => umlCard(c, wide));
  const byCard = byId(cards);
  const [PAD, HEAD, GAP] = [22, 52, 26];
  // Les modules que des relations rapprochent forment un même dessin.
  const lead = new Map(cards.map((c) => [c.c.project, c.c.project]));

  const root = (p: string) => {
    while (lead.get(p) !== p) p = lead.get(p)!;

    return p;
  };

  for (const r of relations) lead.set(root(byCard.get(r.from)!.c.project), root(byCard.get(r.to)!.c.project));
  const groups = Object.values(Object.groupBy(cards, (c) => root(c.c.project))) as UmlCard[][];

  // Un parent se lit au-dessus de ce qui en hérite.
  const up = (r: Relation) => r.kind === 'extends' || r.kind === 'implements';

  const draw = (list: UmlCard[], dir: string, mine: Relation[]): Drawing => {
    const tied = new Set(mine.flatMap((r) => [r.from, r.to]));
    const g = new dagre.graphlib.Graph({ compound: true });

    g.setGraph({ rankdir: dir, nodesep: 40, ranksep: 64, edgesep: 24, marginx: 0, marginy: 0 });
    g.setDefaultEdgeLabel(() => ({}));
    const mods = Object.groupBy(list, (c) => c.c.project) as Record<string, UmlCard[]>;
    const grids: { id: string; at: [UmlCard, number, number][]; w: number; h: number }[] = [];

    for (const [m, cs] of Object.entries(mods)) {
      g.setNode(`m:${m}`, {});
      const free = cs.filter((c) => !tied.has(c.id)).sort((a, b) => b.h - a.h);
      // Le nom du module réserve sa place : sa plus large classe compte pour lui.
      const need = wide(mname(m), 800) * 22 + 60 - 2 * PAD;
      const big = cs.filter((c) => tied.has(c.id)).sort((a, b) => b.w - a.w)[0];

      for (const c of cs)
        if (tied.has(c.id)) {
          g.setNode(c.id, { width: c === big ? Math.max(c.w, need) : c.w, height: c.h });
          g.setParent(c.id, `m:${m}`);
        }

      if (free.length) {
        const cw = Math.max(...free.map((c) => c.w));
        const tall = free.reduce((s, c) => s + c.h + GAP, 0);
        const cols = Math.max(1, Math.min(free.length, Math.round(Math.sqrt((tall * aspect) / (cw + GAP)))));
        const ys: number[] = Array(cols).fill(0);

        const at = free.map((c): [UmlCard, number, number] => {
          const i = ys.indexOf(Math.min(...ys));
          const p: [UmlCard, number, number] = [c, i * (cw + GAP), ys[i]];

          ys[i] += c.h + GAP;

          return p;
        });

        const box = { id: `g:${m}`, at, w: cols * (cw + GAP) - GAP, h: Math.max(...ys) - GAP };

        grids.push(box);
        g.setNode(box.id, { width: box.w, height: box.h });
        g.setParent(box.id, `m:${m}`);
      }
    }

    for (const r of mine) {
      const w = r.status ? wide(relationText(r), 700) * 13 + 18 : 0;

      g.setEdge(...((up(r) ? [r.to, r.from] : [r.from, r.to]) as [string, string]), {
        width: w,
        height: w ? 24 : 0,
        labelpos: 'c',
      });
    }

    dagre.layout(g);
    const place = new Map<string, Point>();

    for (const c of list)
      if (tied.has(c.id)) {
        const q = g.node(c.id);

        place.set(c.id, [q.x - c.w / 2, q.y - c.h / 2]);
      }

    for (const b of grids) {
      const q = g.node(b.id);

      for (const [c, x, y] of b.at) place.set(c.id, [q.x - b.w / 2 + x, q.y - b.h / 2 + y]);
    }

    const boxes = Object.entries(mods).map(([m, cs]) => {
      let x0 = Math.min(...cs.map((c) => place.get(c.id)![0])) - PAD;
      const y0 = Math.min(...cs.map((c) => place.get(c.id)![1])) - HEAD;
      const w = Math.max(...cs.map((c) => place.get(c.id)![0] + c.w)) + PAD - x0;
      const more = wide(mname(m), 800) * 22 + 60 - w;
      const tight = x0;

      if (more > 0) x0 -= more / 2;

      return {
        m: touchedMods.get(m) ?? { id: m, name: pname(m) },
        cards: cs,
        x: x0,
        y: y0,
        least: w + tight - x0,
        w: Math.max(w, wide(mname(m), 800) * 22 + 60),
        h: Math.max(...cs.map((c) => place.get(c.id)![1] + c.h)) + PAD - y0,
      } as UmlBox;
    });

    // Un nom de module trop long élargit son cadre, jusqu'à celui d'à côté.
    for (const b of boxes)
      for (const o of boxes)
        if (o !== b && o.x > b.x && o.y < b.y + b.h && b.y < o.y + o.h)
          b.w = Math.max(b.least, Math.min(b.w, o.x - b.x - 14));

    const links = mine.map((r) => {
      const e = g.edge(...((up(r) ? [r.to, r.from] : [r.from, r.to]) as [string, string]));
      const pts = e.points.map((p): Point => [p.x, p.y]);

      if (up(r)) pts.reverse();

      // La place réservée peut dépasser la classe : le trait va jusqu'à son bord.
      const touch = (id: string, [x, y]: Point): Point => {
        const [cx, cy] = place.get(id)!;
        const c = byCard.get(id)!;

        return [Math.min(cx + c.w, Math.max(cx, x)), Math.min(cy + c.h, Math.max(cy, y))];
      };

      pts[0] = touch(r.from, pts[0]);
      pts[pts.length - 1] = touch(r.to, pts.at(-1)!);

      return { l: r, pts, at: r.status ? [e.x, e.y] : undefined } as UmlLink;
    });

    const all = [
      ...boxes.flatMap((b) => [
        [b.x, b.y],
        [b.x + b.w, b.y + b.h],
      ]),
      ...links.flatMap((q) => q.pts),
    ];

    const [x, y] = [0, 1].map((i) => Math.min(...all.map((p) => p[i])));

    return {
      boxes,
      links,
      place,
      x0: x,
      y0: y,
      w: Math.max(...all.map((p) => p[0])) - x,
      h: Math.max(...all.map((p) => p[1])) - y,
    } as Drawing;
  };

  const fits = (p: Drawing) => Math.min(aspect / p.w, 1 / p.h);

  // dagre refuse de rares dessins : on s'en passe alors, sans perdre de relation.
  const best = (list: UmlCard[], rels: Relation[]): Drawing | undefined =>
    (rels.length ? ['TB', 'LR'] : ['TB'])
      .flatMap((d) => {
        try {
          return [draw(list, d, rels)];
        } catch {
          return [];
        }
      })
      .sort((a, b) => fits(b) - fits(a))[0];

  /** Beaucoup de classes : chaque module se dessine seul, et les relations entre modules vont tout droit. */
  const spread = (list: UmlCard[], rels: Relation[]): Drawing => {
    const far: Relation[] = [];

    const subs = Object.entries(Object.groupBy(list, (c) => c.c.project) as Record<string, UmlCard[]>).map(
      ([m, cs]) => {
        const inner = rels.filter(
          (r) => byCard.get(r.from)!.c.project === m && byCard.get(r.to)!.c.project === m,
        );

        const p = best(cs, inner);

        if (!p) far.push(...inner);

        return Object.assign(p ?? draw(cs, 'TB', []), { m });
      },
    );

    const home = (id: string) => byCard.get(id)!.c.project;

    far.push(...rels.filter((r) => home(r.from) !== home(r.to)));

    arrange(
      subs,
      aspect,
      80,
      far.map((r) => [home(r.from), home(r.to)]),
      (b) => b.m,
    );

    const place = new Map<string, Point>();
    const boxes: UmlBox[] = [];
    const links: UmlLink[] = [];

    for (const s of subs) {
      const [dx, dy] = [s.x - s.x0, s.y - s.y0];

      for (const [id, [x, y]] of s.place) place.set(id, [x + dx, y + dy]);
      for (const b of s.boxes) boxes.push(Object.assign(b, { x: b.x + dx, y: b.y + dy }));
      for (const q of s.links)
        links.push({
          ...q,
          pts: q.pts.map(([x, y]): Point => [x + dx, y + dy]),
          at: q.at && [q.at[0] + dx, q.at[1] + dy],
        });
    }

    const rim = (c: UmlCard, to: Point): Point => {
      const [x, y] = place.get(c.id)!;
      const [mx, my] = [x + c.w / 2, y + c.h / 2];
      const [ux, uy] = [to[0] - mx, to[1] - my];
      const f = Math.min(ux ? c.w / 2 / Math.abs(ux) : Infinity, uy ? c.h / 2 / Math.abs(uy) : Infinity, 1);

      return [mx + ux * f, my + uy * f];
    };

    const heart = (c: UmlCard): Point => {
      const [x, y] = place.get(c.id)!;

      return [x + c.w / 2, y + c.h / 2];
    };

    for (const r of far) {
      const [a, b] = [byCard.get(r.from)!, byCard.get(r.to)!];
      const [p, q] = [rim(a, heart(b)), rim(b, heart(a))];

      links.push({
        l: r,
        pts: [p, q],
        at: r.status ? [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] : undefined,
        far: far.length > 14,
      } as UmlLink);
    }

    const [x0, y0] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y))];

    return {
      boxes,
      links,
      place,
      x0,
      y0,
      w: Math.max(...boxes.map((b) => b.x + b.w)) - x0,
      h: Math.max(...boxes.map((b) => b.y + b.h)) - y0,
    } as Drawing;
  };

  const parts = groups.map((list) => {
    const ids = new Set(list.map((c) => c.id));
    const rels = relations.filter((r) => ids.has(r.from));

    return (list.length <= 40 && best(list, rels)) || spread(list, rels);
  });

  arrange(parts, aspect, 70);
  const boxes: UmlBox[] = [];
  const links: UmlLink[] = [];

  for (const p of parts) {
    const [dx, dy] = [p.x - p.x0, p.y - p.y0];

    for (const b of p.boxes) {
      b.x += dx;
      b.y += dy;

      for (const c of b.cards) {
        const [x, y] = p.place.get(c.id)!;

        c.x = x + dx;
        c.y = y + dy;
        c.t = touches.get(c.id) ?? types.get(c.id) ?? c.c;
      }

      boxes.push(b);
    }

    for (const q of p.links) {
      q.pts = q.pts.map(([x, y]): Point => [x + dx, y + dy]);
      if (q.at) q.at = [q.at[0] + dx, q.at[1] + dy];
      const len = q.pts.slice(1).map((b, i) => Math.hypot(b[0] - q.pts[i][0], b[1] - q.pts[i][1]));
      const sum = len.reduce((a, b) => a + b, 0);

      q.on = (t: number) => {
        let d = t * sum;
        let i = 0;

        while (i < len.length - 1 && d > len[i]) d -= len[i++];
        const [a, b] = [q.pts[i], q.pts[i + 1]];
        const f = len[i] ? Math.min(1, d / len[i]) : 0;

        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      };

      links.push(q);
    }
  }

  const [x0, y0] = [
    Math.min(...boxes.map((b) => b.x), ...links.flatMap((q) => q.pts.map((p) => p[0]))) - 30,
    Math.min(...boxes.map((b) => b.y), ...links.flatMap((q) => q.pts.map((p) => p[1]))) - 30,
  ];

  const [x1, y1] = [
    Math.max(...boxes.map((b) => b.x + b.w), ...links.flatMap((q) => q.pts.map((p) => p[0]))) + 30,
    Math.max(...boxes.map((b) => b.y + b.h), ...links.flatMap((q) => q.pts.map((p) => p[1]))) + 30,
  ];

  return {
    boxes,
    links,
    at: new Map(boxes.map((b) => [b.m.id, b])),
    cards: byCard,
    world: [x0, y0, x1 - x0, y1 - y0],
  };
}

/** La surface, ses outils et son état du moment (voir deltaMap). */
export interface UmlScene {
  ctx: CanvasRenderingContext2D;
  S: (x: number, y: number) => Point;
  k: number;
  C: Record<string, string>;
  tone: (s?: string) => string;
  off: (x: number, y: number, w: number, h: number) => boolean;
  text: Write;
  wide: Wide;
  rect: (x: number, y: number, w: number, h: number, r: number) => void;
  pill: Pill;
  plan: UmlPlan;
  shown: Set<string>;
  chosen: Chosen;
  hits: Hit[];
  f?: Focus;
}

/** Dessin d'une image. */
export function umlPaint({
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
  plan,
  shown,
  chosen,
  hits,
  f,
}: UmlScene): void {
  const tiny = k < 0.17;
  const seen = (s?: string) => !s || shown.has(s);

  for (const b of plan.boxes) {
    const [sx, sy] = S(b.x, b.y);
    const [sw, sh] = [b.w * k, b.h * k];

    b.s = [sx, sy, sw, sh];
    b.on = (!f || f.mods.has(b.m.id)) && b.cards.some((c) => seen(c.c.status));
    if (off(sx, sy, sw, sh)) continue;
    const st = b.m.status;

    ctx.globalAlpha = b.on ? 1 : 0.2;
    rect(sx, sy, sw, sh, Math.min(16, 16 * k + 3));
    ctx.fillStyle = C.bg;
    ctx.fill();
    ctx.globalAlpha *= 0.45;
    ctx.fillStyle = C.panel;
    ctx.fill();
    ctx.globalAlpha = b.on ? 1 : 0.2;
    ctx.strokeStyle = b.m.id === chosen ? C.ink : C.road;
    ctx.lineWidth = b.m.id === chosen ? 3 : 1.5;
    ctx.stroke();

    if (!tiny) {
      const size = Math.max(20 * k, 11);
      const pre = st && st !== 'modifié' ? `${SIGN[st]} ` : '';
      const pw = wide(pre, 800) * size;

      text(pre, sx + 20 * k, sy + 26 * k + size * 0.36, size, 800, tone(st));
      text(b.m.name, sx + 20 * k + pw, sy + 26 * k + size * 0.36, size, 700, C.soft, sw - 40 * k - pw);
    }
  }

  // Traits : les relations de la classe choisie ressortent, les autres s'estompent.
  const one = typeof chosen === 'string' && plan.cards.has(chosen) ? chosen : undefined;

  for (const q of plan.links) {
    const r = q.l;
    const mine = !one || r.from === one || r.to === one;
    const lit = !f || !f.ids.size || (f.ids.has(r.from) && f.ids.has(r.to));

    q.alpha = !seen(r.status) ? 0.1 : mine && lit ? (q.far && !one && !f ? 0.35 : r.status ? 1 : 0.75) : 0.18;
    ctx.globalAlpha = q.alpha;
    const p = q.pts.map((v) => S(...v));

    if (
      off(
        Math.min(...p.map((v) => v[0])),
        Math.min(...p.map((v) => v[1])),
        Math.max(...p.map((v) => v[0])) - Math.min(...p.map((v) => v[0])) + 1,
        Math.max(...p.map((v) => v[1])) - Math.min(...p.map((v) => v[1])) + 1,
      )
    )
      continue;
    const [z, y] = [p.at(-1)!, p.at(-2)!];
    const an = Math.atan2(z[1] - y[1], z[0] - y[0]);
    const tip = Math.max(7, 15 * Math.min(1, k));
    const up = r.kind === 'extends' || r.kind === 'implements';
    const back: Point = up ? [z[0] - Math.cos(an) * tip, z[1] - Math.sin(an) * tip] : z;

    ctx.strokeStyle = r.status ? tone(r.status) : C.soft;
    ctx.lineWidth = (r.status ? 2.6 : 1.5) + (r === chosen ? 2 : 0);
    ctx.setLineDash(r.kind === 'extends' || r.kind === 'holds' ? [] : [6, 5]);
    ctx.beginPath();
    ctx.moveTo(...p[0]);

    for (let i = 1; i < p.length - 1; i++) {
      const m: Point = i === p.length - 2 ? back : [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2];

      ctx.quadraticCurveTo(...p[i], ...m);
    }

    if (p.length === 2) ctx.lineTo(...back);
    ctx.stroke();
    ctx.setLineDash([]);

    const wing = (s: number): Point => [
      z[0] - Math.cos(an + s * 0.48) * tip * 1.1,
      z[1] - Math.sin(an + s * 0.48) * tip * 1.1,
    ];

    ctx.beginPath();
    ctx.moveTo(...wing(-1));
    ctx.lineTo(...z);
    ctx.lineTo(...wing(1));

    if (up) {
      ctx.closePath();
      ctx.fillStyle = C.bg;
      ctx.fill();
    }

    ctx.stroke();
  }

  for (const b of plan.boxes)
    for (const c of b.cards) {
      const [cx, cy] = S(c.x, c.y);
      const [cw, ch] = [c.w * k, c.h * k];

      if (off(cx, cy, cw, ch)) continue;
      const st = c.c.status;
      const color = st ? tone(st) : C.soft;

      ctx.globalAlpha = !seen(st) ? 0.1 : !f || f.ids.has(c.id) || (f.all && b.on) ? 1 : 0.22;
      const alpha = ctx.globalAlpha;
      const r = Math.min(7, 7 * k + 1);

      rect(cx, cy, cw, ch, r);
      ctx.fillStyle = tiny && st ? color : C.panel;
      ctx.fill();

      if (!tiny) {
        if (st) {
          ctx.save();
          ctx.clip();
          ctx.globalAlpha = alpha * 0.24;
          ctx.fillStyle = color;
          ctx.fillRect(cx, cy, cw, c.head * k);
          ctx.restore();
          ctx.globalAlpha = alpha;
        }

        rect(cx, cy, cw, ch, r);
        ctx.strokeStyle = color;
        ctx.lineWidth = st ? 2.4 : 1.4;
        if (!st) ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        const fine = 14 * k >= 7.5;
        const size = Math.max(17 * k, 10.5);
        const st2 = STEREO(c.c);
        const s = st ? `${SIGN[st]} ` : '';
        const pw = wide(s, 800) * size;
        const room = cw - 14 * k - (alarmed.has(c.id) && fine ? 26 * k : 0);
        const nw = Math.min(room, pw + wide(c.c.name, 700) * size);
        const x = cx + (cw - nw) / 2;
        const base = fine ? cy + (st2 ? 42 : 27) * k : cy + Math.min(ch / 2, 40 * k) + size * 0.36;

        if (fine && st2) text(st2, cx + (cw - wide(st2, 400) * 13 * k) / 2, cy + 21 * k, 13 * k, 400, C.soft);
        text(s, x, base, size, 800, color);
        text(c.c.name, x + pw, base, size, 700, st ? C.ink : C.soft, nw - pw + 1);

        if (fine) {
          let y = cy + c.head * k;

          for (const rows of c.sections) {
            ctx.beginPath();
            ctx.moveTo(cx, y);
            ctx.lineTo(cx + cw, y);
            ctx.strokeStyle = C.line;
            ctx.lineWidth = 1;
            ctx.stroke();

            rows.forEach((row, i) => {
              const by = y + (7 + i * 20) * k;

              if (row.status) {
                ctx.globalAlpha = alpha * 0.15;
                ctx.fillStyle = tone(row.status);
                ctx.fillRect(cx + 2, by, cw - 4, 20 * k);
                ctx.globalAlpha = alpha;
                text(SIGN[row.status], cx + 10 * k, by + 15 * k, 15 * k, 800, tone(row.status));
              }

              text(
                row.text,
                cx + (row.soft ? 12 : 26) * k,
                by + 15 * k,
                (row.soft ? 13 : 14) * k,
                400,
                row.soft ? C.soft : C.ink,
                cw - (row.soft ? 20 : 34) * k,
              );

              if (row.status === 'retiré') {
                ctx.fillStyle = tone('retiré');

                ctx.fillRect(
                  cx + 26 * k,
                  by + 10.5 * k,
                  Math.min(cw - 34 * k, wide(row.text, 400) * 14 * k),
                  Math.max(1, 1.2 * k),
                );
              }
            });

            y += (rows.length * 20 + 14) * k;
          }
        }
      }

      if (c.id === chosen) {
        rect(cx - 4, cy - 4, cw + 8, ch + 8, r + 3);
        ctx.strokeStyle = C.ink;
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      if (alarmed.has(c.id) && k > 0.4) {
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

      if (alpha > 0.15) hits.push({ box: [cx, cy, cw, ch], t: c.t, small: cw < 30 || ch < 12 });
    }

  if (tiny)
    for (const b of plan.boxes.length < 2
      ? []
      : [...plan.boxes].sort((a, c) => Number(c.on) - Number(a.on) || c.cards.length - a.cards.length)) {
      const [sx, sy, sw, sh] = b.s!;

      ctx.globalAlpha = b.on ? 1 : 0.3;
      const cx = sx + sw / 2;

      pill(
        b.m.name.length > 24 ? `${b.m.name.slice(0, 23)}…` : b.m.name,
        [
          [cx, sy + sh / 2],
          [cx, sy],
          [cx, sy + sh],
        ],
        C.panel,
        C.ink,
        b.m.status ? tone(b.m.status) : C.road,
      );
    }
  else
    for (const q of plan.links) {
      if (!q.at || q.alpha < 0.5) continue;
      const p = S(...q.at);

      ctx.globalAlpha = 1;

      const box = pill(
        k > 0.5 ? relationText(q.l) : SIGN[q.l.status!],
        k < 0.32 ? [] : [p, ...[0.4, 0.6, 0.25].map((t) => S(...q.on(t)))],
        tone(q.l.status),
        C.bg,
      );

      if (box) hits.push({ box, l: q.l });
    }

  ctx.globalAlpha = 1;
}
