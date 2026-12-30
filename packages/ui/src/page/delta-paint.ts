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
const LEAST_TARGET = { width: 44, height: 16 };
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
  cardX: number;
  cardWidth: number;
  touch: Touch;
  cardY: number;
  cardHeight: number;
  color: string;
  card: DeltaCard;
}

interface BoxTitleInput {
  boxY: number;
  box: DeltaBox;
  status: string | undefined;
  boxX: number;
  color: string;
  boxWidth: number;
}

interface CardBackInput {
  words: boolean;
  color: string;
  cardX: number;
  cardY: number;
  cardHeight: number;
  cardWidth: number;
}

class DeltaPainter {
  private readonly scene: DeltaScene;
  private readonly pen: CanvasRenderingContext2D;
  private readonly toScreen: (x: number, y: number) => Point;
  private readonly scale: number;
  private readonly colors: Record<string, string>;
  private readonly tone: (s?: string) => string;
  private readonly off: (x: number, y: number, w: number, h: number) => boolean;
  private readonly text: Write;
  private readonly wide: Wide;
  private readonly rect: (x: number, y: number, w: number, h: number, r: number) => void;
  private readonly pill: Pill;
  private readonly shown: Set<string>;
  private readonly chosen: Chosen;
  private readonly hits: Hit[];
  private readonly focus: Focus | undefined;
  private readonly cut: (t: string, max: number, size: number, bold: number) => string;
  private links!: {
    link: DeltaLink;
    begin: Point;
    control: Point;
    finish: Point;
    on: (t: number) => Point;
  }[];
  private boxes!: DeltaBox[];
  private cards!: Map<string, DeltaCard>;
  // Beaucoup de liens de code s'effacent derrière les échanges, sauf ceux du module choisi.
  private readonly home: string | undefined;
  private readonly crowd: boolean;
  // Boîtes et cartes
  private tiny!: boolean;

  constructor(o: DeltaScene) {
    this.scene = o;
    this.pen = this.scene.pen;
    this.toScreen = this.scene.toScreen;
    this.scale = this.scene.scale;
    this.colors = this.scene.colors;
    this.tone = this.scene.tone;
    this.off = this.scene.off;
    this.text = this.scene.text;
    this.wide = this.scene.wide;
    this.rect = this.scene.rect;
    this.pill = this.scene.pill;
    this.shown = this.scene.shown;
    this.chosen = this.scene.chosen;
    this.hits = this.scene.hits;
    this.focus = this.scene.focus;
    this.cut = this.scene.cut;

    this.home =
      typeof this.chosen === 'string' ? (touches.get(this.chosen)?.project ?? this.chosen) : undefined;

    this.crowd = o.plan.links.length > CROWD;
  }

  run(): void {
    const plan = this.scene.plan;

    ({ boxes: this.boxes, links: this.links, cards: this.cards } = plan);

    this.drawLinks();
    this.tiny = this.scale < WORDS_ZOOM;

    this.drawBoxes();
    this.drawEdges();
    this.nameBoxes();
    this.nameLinks();
    this.pen.globalAlpha = 1;
  }

  private drawLinks(): void {
    for (const q of this.links) {
      const [a, c, b] = [this.toScreen(...q.begin), this.toScreen(...q.control), this.toScreen(...q.finish)];

      this.pen.globalAlpha =
        !this.lit(q.link) || !this.shown.has(q.link.status)
          ? ALPHA.filteredLink
          : this.loud(q.link)
            ? 1
            : this.home
              ? ALPHA.linkBehind
              : q.link.kind === 'code'
                ? ALPHA.codeLink
                : ALPHA.exchange;

      const an = Math.atan2(b[1] - c[1], b[0] - c[0]);
      const tip = 13;

      this.pen.strokeStyle = this.pen.fillStyle = this.tone(q.link.status);
      this.pen.lineWidth = q.link === this.chosen ? LINE.chosenLink : LINE.link;
      this.pen.setLineDash(q.link.status === 'retiré' ? REMOVED_DASHES : []);
      this.pen.beginPath();
      this.pen.moveTo(...a);

      this.pen.quadraticCurveTo(
        ...c,
        b[0] - Math.cos(an) * tip * ARROW.back,
        b[1] - Math.sin(an) * tip * ARROW.back,
      );

      this.pen.stroke();
      this.pen.setLineDash([]);
      this.pen.beginPath();
      this.pen.moveTo(...b);
      for (const s of [-1, 1])
        this.pen.lineTo(
          b[0] - Math.cos(an + s * ARROW.angle) * tip * ARROW.wing,
          b[1] - Math.sin(an + s * ARROW.angle) * tip * ARROW.wing,
        );
      this.pen.fill();
    }
  }

  private drawBoxes(): void {
    for (const b of this.boxes) {
      const [sx, sy] = this.toScreen(b.x, b.y);
      const [sw, sh] = [b.width * this.scale, b.height * this.scale];
      const st = b.module.status;
      const color = this.tone(st);

      const on =
        (!this.focus || this.focus.modules.has(b.module.id)) &&
        (!st || !b.cards.length || b.cards.some((c) => this.shown.has(c.touch.status)));

      this.pen.globalAlpha = on ? 1 : ALPHA.unlitBox;
      b.on = on;
      b.screenBox = [sx, sy, sw, sh];
      if (this.off(sx, sy, sw, sh)) continue;
      const r = Math.min(RADIUS.box, RADIUS.box * this.scale + RADIUS.least);

      this.rect(sx, sy, sw, sh, r);
      this.pen.fillStyle = this.colors.bg;
      this.pen.fill();
      this.pen.globalAlpha *= st ? ALPHA.boxTint : ALPHA.faintBoxTint;
      this.pen.fillStyle = color;
      this.pen.fill();
      this.pen.globalAlpha = on ? 1 : ALPHA.unlitBox;
      this.pen.strokeStyle = color;
      this.pen.lineWidth = b.module.id === this.chosen ? LINE.chosenBox : 2;
      if (!st) this.pen.setLineDash(DASHES);
      this.pen.stroke();
      this.pen.setLineDash([]);

      if (!this.tiny) {
        this.boxTitle({ boxY: sy, box: b, status: st, boxX: sx, color, boxWidth: sw });
      }

      for (const c of b.cards) this.drawCard(b, c);
    }
  }

  private drawCard(b: DeltaBox, c: DeltaCard): void {
    const [cx, cy] = this.toScreen(c.x, c.y);
    const [cw, ch] = [c.width * this.scale, c.height * this.scale];

    if (this.off(cx, cy, cw, ch)) return;
    const t = c.touch;
    const tc = this.tone(t.status);
    const sel = t.id === this.chosen;

    this.pen.globalAlpha = !this.shown.has(t.status)
      ? ALPHA.filteredCard
      : !this.focus || this.focus.ids.has(t.id) || (this.focus.all && b.on)
        ? 1
        : ALPHA.unlitCard;

    this.rect(cx, cy, cw, ch, Math.min(RADIUS.card, RADIUS.card * this.scale + 1));
    const words = this.scale >= WORDS_ZOOM;

    this.cardBack({ words, color: tc, cardX: cx, cardY: cy, cardHeight: ch, cardWidth: cw });

    if (sel) {
      this.ring(cx, cy, cw, ch);
    }

    if (words) {
      this.cardText({ cardX: cx, cardWidth: cw, touch: t, cardY: cy, cardHeight: ch, color: tc, card: c });
    }

    if (alarmed.has(t.id) && this.scale > ALARM_ZOOM) {
      this.alarm(cx, cw, cy);
    }

    if (this.pen.globalAlpha > ALPHA.clickable)
      this.hits.push({
        box: [cx, cy, cw, ch],
        picked: t,
        small: cw < LEAST_TARGET.width || ch < LEAST_TARGET.height,
      });
  }

  private cardLine(p: DeltaCard['lines'][number], lx: number, py: number, cw: number): void {
    if (p.status)
      this.text(SIGN[p.status], lx, py, CARD.signSize * this.scale, WEIGHT.heavy, this.tone(p.status));
    const dx = p.status ? CARD.signWidth * this.scale : 0;

    this.text(
      p.text,
      lx + dx,
      py,
      CARD.lineSize * this.scale,
      WEIGHT.regular,
      this.colors.ink,
      cw - CARD.margins * this.scale - dx,
    );
  }

  private cardText({
    cardX: cx,
    cardWidth: cw,
    touch: t,
    cardY: cy,
    cardHeight: ch,
    color: tc,
    card: c,
  }: CardTextInput): void {
    const size = Math.min(
      CARD.name * Math.max(this.scale, 1),
      Math.max(CARD.name * this.scale, CARD.leastName),
    );

    const fine = SMALL_TEXT * this.scale >= LEAST_READABLE;
    const lx = cx + CARD.left * this.scale;
    const room = cw - CARD.margins * this.scale - (alarmed.has(t.id) ? CARD.alarm * this.scale : 0);

    const ty = fine
      ? cy + CARD.nameY * this.scale
      : cy + Math.min(ch, CARD.head * this.scale) / 2 + size * BASELINE;

    const s = `${SIGN[t.status]} `;
    const pw = this.wide(s, WEIGHT.heavy) * size;

    this.text(s, lx, ty, size, WEIGHT.heavy, tc);
    this.text(t.name, lx + pw, ty, size, WEIGHT.bold, this.colors.ink, room - pw);

    if (fine) {
      this.text(
        kindLabel(t) + (t.from ? ', déplacé' : ''),
        lx,
        cy + CARD.kindY * this.scale,
        CARD.kindSize * this.scale,
        WEIGHT.regular,
        this.colors.soft,
        room,
      );

      c.lines.forEach((p, i) => this.cardLine(p, lx, cy + (CARD.linesY + i * ROW.height) * this.scale, cw));

      if (c.more)
        this.text(
          `et ${c.more} de plus`,
          lx,
          cy + (CARD.linesY + c.lines.length * ROW.height) * this.scale,
          CARD.kindSize * this.scale,
          WEIGHT.regular,
          this.colors.soft,
        );
    }
  }

  private boxTitle({ boxY: sy, box: b, status: st, boxX: sx, color, boxWidth: sw }: BoxTitleInput): void {
    const size = Math.min(TITLE.most, Math.max(TITLE.size * this.scale, TITLE.least));

    const base =
      sy +
      (b.cards.length ? TITLE.y : SMALL_TEXT * this.scale < LEAST_NOTE ? TITLE.aloneY : TITLE.aboveNoteY) *
        this.scale +
      size * BASELINE;

    const pre = st ? `${SIGN[st]} ` : '';
    const pw = this.wide(pre, WEIGHT.heavy) * size;

    this.text(pre, sx + TITLE.left * this.scale, base, size, WEIGHT.heavy, color);

    this.text(
      b.module.name,
      sx + TITLE.left * this.scale + pw,
      base,
      size,
      WEIGHT.heavy,
      this.colors.ink,
      sw - TITLE.margins * this.scale - pw,
    );

    if (!b.cards.length && SMALL_TEXT * this.scale > LEAST_NOTE)
      this.text(
        st ? `module ${st}` : 'inchangé, relié à ce qui change',
        sx + TITLE.left * this.scale,
        sy + TITLE.noteY * this.scale,
        TITLE.noteSize * this.scale,
        WEIGHT.regular,
        this.colors.soft,
        sw - TITLE.margins * this.scale,
      );
  }

  private cardBack({
    words,
    color: tc,
    cardX: cx,
    cardY: cy,
    cardHeight: ch,
    cardWidth: cw,
  }: CardBackInput): void {
    if (!words) {
      this.pen.fillStyle = tc;
      this.pen.fill();
    } else {
      this.pen.fillStyle = this.colors.panel;
      this.pen.fill();
      this.pen.save();
      this.pen.clip();
      this.pen.fillStyle = tc;
      this.pen.fillRect(cx, cy, Math.max(STRIPE.least, STRIPE.width * this.scale), ch);
      this.pen.globalAlpha *= ALPHA.cardTint;
      this.pen.fillRect(cx, cy, cw, ch);
      this.pen.restore();
    }
  }

  private alarm(cx: number, cw: number, cy: number): void {
    const q = Math.max(ALARM.leastRadius, ALARM.radius * this.scale);
    const [ox, oy] = [cx + cw - q - ALARM.gap * this.scale, cy + q + ALARM.gap * this.scale];

    this.pen.beginPath();
    this.pen.arc(ox, oy, q, 0, FULL_CIRCLE);
    this.pen.fillStyle = this.colors.ink;
    this.pen.fill();
    this.pen.textAlign = 'center';
    this.text('!', ox, oy + q * ALARM.markY, q * ALARM.markSize, WEIGHT.heavy, this.colors.bg);
    this.pen.textAlign = 'left';
  }

  private ring(cx: number, cy: number, cw: number, ch: number): void {
    this.rect(cx - RING.gap, cy - RING.gap, cw + 2 * RING.gap, ch + 2 * RING.gap, RING.radius);
    this.pen.strokeStyle = this.colors.ink;
    this.pen.lineWidth = 3;
    this.pen.stroke();
  }

  private drawEdges(): void {
    // Liens entre classes : seulement ceux de l'élément choisi, sinon tout se croise.
    if (typeof this.chosen === 'string' && this.cards.has(this.chosen))
      for (const e of D!.edges)
        if (e.from === this.chosen || e.to === this.chosen) {
          const [a, b] = [this.cards.get(e.from), this.cards.get(e.to)];

          if (!a || !b) continue;
          const dir = b.x + b.width / 2 >= a.x + a.width / 2;
          const p = this.toScreen(a.x + (dir ? a.width : 0), a.y + EDGE_Y);

          const q = this.toScreen(
            b.x + (a.x === b.x ? (dir ? b.width : 0) : dir ? 0 : b.width),
            b.y + EDGE_Y,
          );

          const bend = Math.max(LEAST_BEND, Math.abs(q[0] - p[0]) / 2) * (dir ? 1 : -1);
          const inn = a.x === b.x ? bend : -bend;

          this.pen.globalAlpha = 1;
          this.pen.strokeStyle = this.pen.fillStyle = this.tone(e.status);
          this.pen.lineWidth = LINE.edge;
          if (e.status === 'retiré') this.pen.setLineDash(DASHES);
          this.pen.beginPath();
          this.pen.moveTo(...p);
          this.pen.bezierCurveTo(p[0] + bend, p[1], q[0] + inn, q[1], ...q);
          this.pen.stroke();
          this.pen.setLineDash([]);
          const s = Math.sign(-inn);

          this.pen.beginPath();
          this.pen.moveTo(...q);
          this.pen.lineTo(q[0] - s * EDGE_ARROW.length, q[1] - EDGE_ARROW.half);
          this.pen.lineTo(q[0] - s * EDGE_ARROW.length, q[1] + EDGE_ARROW.half);
          this.pen.fill();
        }
  }

  private nameBoxes(): void {
    // Noms de modules quand les boîtes sont trop petites pour les porter, puis étiquettes des liens
    if (this.tiny)
      for (const b of [...this.boxes].sort(
        (a, c) => Number(c.on) - Number(a.on) || c.cards.length - a.cards.length,
      )) {
        const [sx, sy, sw, sh] = b.screenBox!;

        this.pen.globalAlpha = b.on ? 1 : ALPHA.unlitName;
        const st = b.module.status;
        const cx = sx + sw / 2;

        this.pill(
          `${st ? `${SIGN[st]} ` : ''}${this.cut(b.module.name, LABEL.most, LABEL.size, WEIGHT.bold)}`,
          [
            [cx, sy + sh / 2],
            [cx, sy],
            [cx, sy + sh],
            [cx, sy - LABEL.shift],
            [cx, sy + sh + LABEL.shift],
          ],
          this.colors.panel,
          this.colors.ink,
          this.tone(st),
        );
      }
  }

  private nameLinks(): void {
    for (const q of [...this.links].sort((a, b) => Number(!!b.link.broken) - Number(!!a.link.broken))) {
      if (!this.lit(q.link) || !this.shown.has(q.link.status)) continue;
      const [a, b] = [this.toScreen(...q.begin), this.toScreen(...q.finish)];
      const long = Math.hypot(a[0] - b[0], a[1] - b[1]);

      if (
        (long < LEAST_LABELLED && !q.link.broken) ||
        (!this.loud(q.link) && (this.home || q.link.kind === 'code'))
      )
        continue;
      this.pen.globalAlpha = 1;

      const box = this.pill(
        linkText(q.link),
        LABEL_SPOTS.map((t) => this.toScreen(...q.on(t))),
        this.tone(q.link.status),
        this.colors.bg,
      );

      if (box) this.hits.push({ box, link: q.link });
    }
  }

  private lit(l: DeltaLink): boolean {
    return (
      !this.focus ||
      (this.focus.modules.has(l.from) && this.focus.modules.has(l.to)) ||
      (this.focus.modules.size === 1 && (this.focus.modules.has(l.from) || this.focus.modules.has(l.to)))
    );
  }

  private mine(l: DeltaLink): boolean | '' | undefined {
    return this.home && (l.from === this.home || l.to === this.home);
  }

  private loud(l: DeltaLink): boolean {
    return this.mine(l) || l === this.chosen || !!this.focus || l.broken || !this.crowd;
  }
}
