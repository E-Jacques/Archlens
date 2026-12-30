// Dessin de la carte des changements : les modules, leurs éléments et les liens qui changent.
import type { Point } from '../lib/nav.ts';
import { D, type DeltaLink, type Touch } from './data.ts';
import {
  alarmed,
  kindLabel,
  linkText,
  SIGN,
  touches,
  type Chosen,
  type DeltaBox,
  type DeltaCard,
  type DeltaPlan,
  type Focus,
  type Hit,
  type Pill,
  type Wide,
  type Write,
} from './delta.ts';
import type { UmlScene } from './uml.ts';

import { ALARM, BASELINE, DASHES, FULL_CIRCLE, ROW, WEIGHT } from './ink.ts';

/** Au-delà, les liens de code s'effacent derrière les échanges. */
const CROWD = 14;
/** Zoom à partir duquel les textes se lisent, et celui où les alertes se voient. */
const WORDS_ZOOM = 0.3;
const ALARM_ZOOM = 0.16;

const ALPHA = {
  filteredLink: 0.12,
  linkBehind: 0.15,
  codeLink: 0.4,
  exchange: 0.9,
  unlitBox: 0.16,
  boxTint: 0.16,
  faintBoxTint: 0.08,
  filteredCard: 0.08,
  unlitCard: 0.2,
  cardTint: 0.2,
  clickable: 0.1,
  unlitName: 0.3,
};

const LINE = { link: 3.5, chosenLink: 6, chosenBox: 4, edge: 2.5 };
const REMOVED_DASHES = [9, 7];
/** Pointe d'une flèche : où le trait s'arrête, l'angle et la longueur de ses ailes. */
const ARROW = { back: 0.8, angle: 0.45, wing: 1.2 };
const EDGE_ARROW = { length: 10, half: 6 };
const RADIUS = { box: 18, card: 9, least: 3 };
/** Plus petit, un élément se clique mal : son module prend le clic. */
const LEAST_TARGET = { w: 44, h: 16 };
/** Taille à l'écran sous laquelle un petit texte ne se lit plus. */
const SMALL_TEXT = 13;
const LEAST_READABLE = 8;
const LEAST_NOTE = 7;

const TITLE = {
  size: 22,
  most: 26,
  least: 12.5,
  left: 18,
  margins: 36,
  y: 30,
  aloneY: 37,
  aboveNoteY: 26,
  noteY: 56,
  noteSize: 14,
};

const CARD = {
  name: 17,
  leastName: 10.5,
  left: 18,
  margins: 30,
  alarm: 20,
  nameY: 27,
  head: 70,
  kindY: 46,
  kindSize: 13.5,
  linesY: 72,
  lineSize: 14,
  signSize: 14.5,
  signWidth: 15,
};

const STRIPE = { width: 7, least: 4 };
const RING = { gap: 3, radius: 10 };
/** Les liens entre classes partent de la ligne du nom, et s'écartent au moins d'autant. */
const EDGE_Y = 29;
const LEAST_BEND = 26;
const LABEL = { most: 170, size: 13, shift: 16 };
/** Un lien plus court n'a pas la place de son étiquette. */
const LEAST_LABELLED = 46;
/** Où poser l'étiquette d'un lien, de la meilleure place à la moins bonne. */
const LABEL_SPOTS = [0.5, 0.35, 0.65, 0.2, 0.8];

export interface DeltaScene extends Omit<UmlScene, 'plan'> {
  plan: DeltaPlan;
  /** Coupe un texte à la largeur donnée. */
  cut: (t: string, max: number, size: number, bold: number) => string;
}

/** Dessin d'une image. */
export function deltaPaint(o: DeltaScene): void {
  return new DeltaPainter(o).run();
}

interface CardTextInput {
  cx: number;
  cw: number;
  t: Touch;
  cy: number;
  ch: number;
  tc: string;
  c: DeltaCard;
}

interface BoxTitleInput {
  sy: number;
  b: DeltaBox;
  st: string | undefined;
  sx: number;
  color: string;
  sw: number;
}

interface CardBackInput {
  words: boolean;
  tc: string;
  cx: number;
  cy: number;
  ch: number;
  cw: number;
}

class DeltaPainter {
  private readonly o: DeltaScene;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly S: (x: number, y: number) => Point;
  private readonly k: number;
  private readonly C: Record<string, string>;
  private readonly tone: (s?: string) => string;
  private readonly off: (x: number, y: number, w: number, h: number) => boolean;
  private readonly text: Write;
  private readonly wide: Wide;
  private readonly rect: (x: number, y: number, w: number, h: number, r: number) => void;
  private readonly pill: Pill;
  private readonly shown: Set<string>;
  private readonly chosen: Chosen;
  private readonly hits: Hit[];
  private readonly f: Focus | undefined;
  private readonly cut: (t: string, max: number, size: number, bold: number) => string;
  private links!: { l: DeltaLink; a: Point; c: Point; b: Point; on: (t: number) => Point }[];
  private boxes!: DeltaBox[];
  private cards!: Map<string, DeltaCard>;
  // Beaucoup de liens de code s'effacent derrière les échanges, sauf ceux du module choisi.
  private readonly home: string | undefined;
  private readonly crowd: boolean;
  // Boîtes et cartes
  private tiny!: boolean;

  constructor(o: DeltaScene) {
    this.o = o;
    this.ctx = this.o.ctx;
    this.S = this.o.S;
    this.k = this.o.k;
    this.C = this.o.C;
    this.tone = this.o.tone;
    this.off = this.o.off;
    this.text = this.o.text;
    this.wide = this.o.wide;
    this.rect = this.o.rect;
    this.pill = this.o.pill;
    this.shown = this.o.shown;
    this.chosen = this.o.chosen;
    this.hits = this.o.hits;
    this.f = this.o.f;
    this.cut = this.o.cut;

    this.home =
      typeof this.chosen === 'string' ? (touches.get(this.chosen)?.project ?? this.chosen) : undefined;

    this.crowd = o.plan.links.length > CROWD;
  }

  run(): void {
    const plan = this.o.plan;

    ({ boxes: this.boxes, links: this.links, cards: this.cards } = plan);

    this.drawLinks();
    this.tiny = this.k < WORDS_ZOOM;

    this.drawBoxes();
    this.drawEdges();
    this.nameBoxes();
    this.nameLinks();
    this.ctx.globalAlpha = 1;
  }

  private drawLinks(): void {
    for (const q of this.links) {
      const [a, c, b] = [this.S(...q.a), this.S(...q.c), this.S(...q.b)];

      this.ctx.globalAlpha =
        !this.lit(q.l) || !this.shown.has(q.l.status)
          ? ALPHA.filteredLink
          : this.loud(q.l)
            ? 1
            : this.home
              ? ALPHA.linkBehind
              : q.l.kind === 'code'
                ? ALPHA.codeLink
                : ALPHA.exchange;

      const an = Math.atan2(b[1] - c[1], b[0] - c[0]);
      const tip = 13;

      this.ctx.strokeStyle = this.ctx.fillStyle = this.tone(q.l.status);
      this.ctx.lineWidth = q.l === this.chosen ? LINE.chosenLink : LINE.link;
      this.ctx.setLineDash(q.l.status === 'retiré' ? REMOVED_DASHES : []);
      this.ctx.beginPath();
      this.ctx.moveTo(...a);

      this.ctx.quadraticCurveTo(
        ...c,
        b[0] - Math.cos(an) * tip * ARROW.back,
        b[1] - Math.sin(an) * tip * ARROW.back,
      );

      this.ctx.stroke();
      this.ctx.setLineDash([]);
      this.ctx.beginPath();
      this.ctx.moveTo(...b);
      for (const s of [-1, 1])
        this.ctx.lineTo(
          b[0] - Math.cos(an + s * ARROW.angle) * tip * ARROW.wing,
          b[1] - Math.sin(an + s * ARROW.angle) * tip * ARROW.wing,
        );
      this.ctx.fill();
    }
  }

  private drawBoxes(): void {
    for (const b of this.boxes) {
      const [sx, sy] = this.S(b.x, b.y);
      const [sw, sh] = [b.w * this.k, b.h * this.k];
      const st = b.m.status;
      const color = this.tone(st);

      const on =
        (!this.f || this.f.mods.has(b.m.id)) &&
        (!st || !b.cards.length || b.cards.some((c) => this.shown.has(c.t.status)));

      this.ctx.globalAlpha = on ? 1 : ALPHA.unlitBox;
      b.on = on;
      b.s = [sx, sy, sw, sh];
      if (this.off(sx, sy, sw, sh)) continue;
      const r = Math.min(RADIUS.box, RADIUS.box * this.k + RADIUS.least);

      this.rect(sx, sy, sw, sh, r);
      this.ctx.fillStyle = this.C.bg;
      this.ctx.fill();
      this.ctx.globalAlpha *= st ? ALPHA.boxTint : ALPHA.faintBoxTint;
      this.ctx.fillStyle = color;
      this.ctx.fill();
      this.ctx.globalAlpha = on ? 1 : ALPHA.unlitBox;
      this.ctx.strokeStyle = color;
      this.ctx.lineWidth = b.m.id === this.chosen ? LINE.chosenBox : 2;
      if (!st) this.ctx.setLineDash(DASHES);
      this.ctx.stroke();
      this.ctx.setLineDash([]);

      if (!this.tiny) {
        this.boxTitle({ sy, b, st, sx, color, sw });
      }

      for (const c of b.cards) this.drawCard(b, c);
    }
  }

  private drawCard(b: DeltaBox, c: DeltaCard): void {
    const [cx, cy] = this.S(c.x, c.y);
    const [cw, ch] = [c.w * this.k, c.h * this.k];

    if (this.off(cx, cy, cw, ch)) return;
    const t = c.t;
    const tc = this.tone(t.status);
    const sel = t.id === this.chosen;

    this.ctx.globalAlpha = !this.shown.has(t.status)
      ? ALPHA.filteredCard
      : !this.f || this.f.ids.has(t.id) || (this.f.all && b.on)
        ? 1
        : ALPHA.unlitCard;

    this.rect(cx, cy, cw, ch, Math.min(RADIUS.card, RADIUS.card * this.k + 1));
    const words = this.k >= WORDS_ZOOM;

    this.cardBack({ words, tc, cx, cy, ch, cw });

    if (sel) {
      this.ring(cx, cy, cw, ch);
    }

    if (words) {
      this.cardText({ cx, cw, t, cy, ch, tc, c });
    }

    if (alarmed.has(t.id) && this.k > ALARM_ZOOM) {
      this.alarm(cx, cw, cy);
    }

    if (this.ctx.globalAlpha > ALPHA.clickable)
      this.hits.push({ box: [cx, cy, cw, ch], t, small: cw < LEAST_TARGET.w || ch < LEAST_TARGET.h });
  }

  private cardLine(p: DeltaCard['lines'][number], lx: number, py: number, cw: number): void {
    if (p.status)
      this.text(SIGN[p.status], lx, py, CARD.signSize * this.k, WEIGHT.heavy, this.tone(p.status));
    const dx = p.status ? CARD.signWidth * this.k : 0;

    this.text(
      p.text,
      lx + dx,
      py,
      CARD.lineSize * this.k,
      WEIGHT.regular,
      this.C.ink,
      cw - CARD.margins * this.k - dx,
    );
  }

  private cardText({ cx, cw, t, cy, ch, tc, c }: CardTextInput): void {
    const size = Math.min(CARD.name * Math.max(this.k, 1), Math.max(CARD.name * this.k, CARD.leastName));
    const fine = SMALL_TEXT * this.k >= LEAST_READABLE;
    const lx = cx + CARD.left * this.k;
    const room = cw - CARD.margins * this.k - (alarmed.has(t.id) ? CARD.alarm * this.k : 0);
    const ty = fine ? cy + CARD.nameY * this.k : cy + Math.min(ch, CARD.head * this.k) / 2 + size * BASELINE;
    const s = `${SIGN[t.status]} `;
    const pw = this.wide(s, WEIGHT.heavy) * size;

    this.text(s, lx, ty, size, WEIGHT.heavy, tc);
    this.text(t.name, lx + pw, ty, size, WEIGHT.bold, this.C.ink, room - pw);

    if (fine) {
      this.text(
        kindLabel(t) + (t.from ? ', déplacé' : ''),
        lx,
        cy + CARD.kindY * this.k,
        CARD.kindSize * this.k,
        WEIGHT.regular,
        this.C.soft,
        room,
      );

      c.lines.forEach((p, i) => this.cardLine(p, lx, cy + (CARD.linesY + i * ROW.height) * this.k, cw));

      if (c.more)
        this.text(
          `et ${c.more} de plus`,
          lx,
          cy + (CARD.linesY + c.lines.length * ROW.height) * this.k,
          CARD.kindSize * this.k,
          WEIGHT.regular,
          this.C.soft,
        );
    }
  }

  private boxTitle({ sy, b, st, sx, color, sw }: BoxTitleInput): void {
    const size = Math.min(TITLE.most, Math.max(TITLE.size * this.k, TITLE.least));

    const base =
      sy +
      (b.cards.length ? TITLE.y : SMALL_TEXT * this.k < LEAST_NOTE ? TITLE.aloneY : TITLE.aboveNoteY) *
        this.k +
      size * BASELINE;

    const pre = st ? `${SIGN[st]} ` : '';
    const pw = this.wide(pre, WEIGHT.heavy) * size;

    this.text(pre, sx + TITLE.left * this.k, base, size, WEIGHT.heavy, color);

    this.text(
      b.m.name,
      sx + TITLE.left * this.k + pw,
      base,
      size,
      WEIGHT.heavy,
      this.C.ink,
      sw - TITLE.margins * this.k - pw,
    );

    if (!b.cards.length && SMALL_TEXT * this.k > LEAST_NOTE)
      this.text(
        st ? `module ${st}` : 'inchangé, relié à ce qui change',
        sx + TITLE.left * this.k,
        sy + TITLE.noteY * this.k,
        TITLE.noteSize * this.k,
        WEIGHT.regular,
        this.C.soft,
        sw - TITLE.margins * this.k,
      );
  }

  private cardBack({ words, tc, cx, cy, ch, cw }: CardBackInput): void {
    if (!words) {
      this.ctx.fillStyle = tc;
      this.ctx.fill();
    } else {
      this.ctx.fillStyle = this.C.panel;
      this.ctx.fill();
      this.ctx.save();
      this.ctx.clip();
      this.ctx.fillStyle = tc;
      this.ctx.fillRect(cx, cy, Math.max(STRIPE.least, STRIPE.width * this.k), ch);
      this.ctx.globalAlpha *= ALPHA.cardTint;
      this.ctx.fillRect(cx, cy, cw, ch);
      this.ctx.restore();
    }
  }

  private alarm(cx: number, cw: number, cy: number): void {
    const q = Math.max(ALARM.leastRadius, ALARM.radius * this.k);
    const [ox, oy] = [cx + cw - q - ALARM.gap * this.k, cy + q + ALARM.gap * this.k];

    this.ctx.beginPath();
    this.ctx.arc(ox, oy, q, 0, FULL_CIRCLE);
    this.ctx.fillStyle = this.C.ink;
    this.ctx.fill();
    this.ctx.textAlign = 'center';
    this.text('!', ox, oy + q * ALARM.markY, q * ALARM.markSize, WEIGHT.heavy, this.C.bg);
    this.ctx.textAlign = 'left';
  }

  private ring(cx: number, cy: number, cw: number, ch: number): void {
    this.rect(cx - RING.gap, cy - RING.gap, cw + 2 * RING.gap, ch + 2 * RING.gap, RING.radius);
    this.ctx.strokeStyle = this.C.ink;
    this.ctx.lineWidth = 3;
    this.ctx.stroke();
  }

  private drawEdges(): void {
    // Liens entre classes : seulement ceux de l'élément choisi, sinon tout se croise.
    if (typeof this.chosen === 'string' && this.cards.has(this.chosen))
      for (const e of D!.edges)
        if (e.from === this.chosen || e.to === this.chosen) {
          const [a, b] = [this.cards.get(e.from), this.cards.get(e.to)];

          if (!a || !b) continue;
          const dir = b.x + b.w / 2 >= a.x + a.w / 2;
          const p = this.S(a.x + (dir ? a.w : 0), a.y + EDGE_Y);
          const q = this.S(b.x + (a.x === b.x ? (dir ? b.w : 0) : dir ? 0 : b.w), b.y + EDGE_Y);
          const bend = Math.max(LEAST_BEND, Math.abs(q[0] - p[0]) / 2) * (dir ? 1 : -1);
          const inn = a.x === b.x ? bend : -bend;

          this.ctx.globalAlpha = 1;
          this.ctx.strokeStyle = this.ctx.fillStyle = this.tone(e.status);
          this.ctx.lineWidth = LINE.edge;
          if (e.status === 'retiré') this.ctx.setLineDash(DASHES);
          this.ctx.beginPath();
          this.ctx.moveTo(...p);
          this.ctx.bezierCurveTo(p[0] + bend, p[1], q[0] + inn, q[1], ...q);
          this.ctx.stroke();
          this.ctx.setLineDash([]);
          const s = Math.sign(-inn);

          this.ctx.beginPath();
          this.ctx.moveTo(...q);
          this.ctx.lineTo(q[0] - s * EDGE_ARROW.length, q[1] - EDGE_ARROW.half);
          this.ctx.lineTo(q[0] - s * EDGE_ARROW.length, q[1] + EDGE_ARROW.half);
          this.ctx.fill();
        }
  }

  private nameBoxes(): void {
    // Noms de modules quand les boîtes sont trop petites pour les porter, puis étiquettes des liens
    if (this.tiny)
      for (const b of [...this.boxes].sort(
        (a, c) => Number(c.on) - Number(a.on) || c.cards.length - a.cards.length,
      )) {
        const [sx, sy, sw, sh] = b.s!;

        this.ctx.globalAlpha = b.on ? 1 : ALPHA.unlitName;
        const st = b.m.status;
        const cx = sx + sw / 2;

        this.pill(
          `${st ? `${SIGN[st]} ` : ''}${this.cut(b.m.name, LABEL.most, LABEL.size, WEIGHT.bold)}`,
          [
            [cx, sy + sh / 2],
            [cx, sy],
            [cx, sy + sh],
            [cx, sy - LABEL.shift],
            [cx, sy + sh + LABEL.shift],
          ],
          this.C.panel,
          this.C.ink,
          this.tone(st),
        );
      }
  }

  private nameLinks(): void {
    for (const q of [...this.links].sort((a, b) => Number(!!b.l.broken) - Number(!!a.l.broken))) {
      if (!this.lit(q.l) || !this.shown.has(q.l.status)) continue;
      const [a, b] = [this.S(...q.a), this.S(...q.b)];
      const long = Math.hypot(a[0] - b[0], a[1] - b[1]);

      if ((long < LEAST_LABELLED && !q.l.broken) || (!this.loud(q.l) && (this.home || q.l.kind === 'code')))
        continue;
      this.ctx.globalAlpha = 1;

      const box = this.pill(
        linkText(q.l),
        LABEL_SPOTS.map((t) => this.S(...q.on(t))),
        this.tone(q.l.status),
        this.C.bg,
      );

      if (box) this.hits.push({ box, l: q.l });
    }
  }

  private lit(l: DeltaLink): boolean {
    return (
      !this.f ||
      (this.f.mods.has(l.from) && this.f.mods.has(l.to)) ||
      (this.f.mods.size === 1 && (this.f.mods.has(l.from) || this.f.mods.has(l.to)))
    );
  }

  private mine(l: DeltaLink): boolean | '' | undefined {
    return this.home && (l.from === this.home || l.to === this.home);
  }

  private loud(l: DeltaLink): boolean {
    return this.mine(l) || l === this.chosen || !!this.f || l.broken || !this.crowd;
  }
}
