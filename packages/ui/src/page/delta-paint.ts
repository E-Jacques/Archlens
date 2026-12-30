// Dessin de la carte des changements : les modules, leurs éléments et les liens qui changent.
import type { Point } from '../lib/nav.ts';
import { DELTA, type DeltaLink, type Touch } from './data.ts';
import {
  type DrawnLink,
  alarmed,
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
  head: 52,
  noteSize: 13.5,
  linesY: 54,
  lineSize: 14,
  signSize: 14.5,
  signWidth: 15,
};

/** Titre d'une colonne. En dessous de `leastZoom`, il toucherait le nom du module. */
const COLUMN = { size: 15.5, least: 10, titleY: 77, lineGap: 7, leastZoom: 0.38 };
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
  cut: (text: string, max: number, size: number, bold: number) => string;
}

/** Dessin d'une image. */
export function deltaPaint(scene: DeltaScene): void {
  return new DeltaPainter(scene).run();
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
  private readonly tone: (text?: string) => string;
  private readonly off: (x: number, y: number, width: number, height: number) => boolean;
  private readonly text: Write;
  private readonly wide: Wide;
  private readonly rect: (x: number, y: number, width: number, height: number, radius: number) => void;
  private readonly pill: Pill;
  private readonly shown: Set<string>;
  private readonly chosen: Chosen;
  private readonly hits: Hit[];
  private readonly focus: Focus | undefined;
  private readonly cut: (text: string, max: number, size: number, bold: number) => string;
  private links!: DrawnLink[];
  private boxes!: DeltaBox[];
  private cards!: Map<string, DeltaCard>;
  // Beaucoup de liens de code s'effacent derrière les échanges, sauf ceux du module choisi.
  private readonly home: string | undefined;
  private readonly crowd: boolean;
  // Boîtes et cartes
  private tiny!: boolean;

  constructor(scene: DeltaScene) {
    this.scene = scene;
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

    this.crowd = scene.plan.links.length > CROWD;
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
    for (const link of this.links) {
      const [point, control, otherPoint] = [
        this.toScreen(...link.begin),
        this.toScreen(...link.control),
        this.toScreen(...link.finish),
      ];

      this.setLinkAlpha(link);

      const angle = Math.atan2(otherPoint[1] - control[1], otherPoint[0] - control[0]);
      const tip = 13;

      this.pen.strokeStyle = this.pen.fillStyle = this.tone(link.link.status);
      this.pen.lineWidth = link.link === this.chosen ? LINE.chosenLink : LINE.link;
      this.pen.setLineDash(link.link.status === 'retiré' ? REMOVED_DASHES : []);
      this.pen.beginPath();
      this.pen.moveTo(...point);

      this.pen.quadraticCurveTo(
        ...control,
        otherPoint[0] - Math.cos(angle) * tip * ARROW.back,
        otherPoint[1] - Math.sin(angle) * tip * ARROW.back,
      );

      this.pen.stroke();
      this.pen.setLineDash([]);
      this.pen.beginPath();
      this.pen.moveTo(...otherPoint);
      for (const side of [-1, 1])
        this.pen.lineTo(
          otherPoint[0] - Math.cos(angle + side * ARROW.angle) * tip * ARROW.wing,
          otherPoint[1] - Math.sin(angle + side * ARROW.angle) * tip * ARROW.wing,
        );
      this.pen.fill();
    }
  }

  private setLinkAlpha(link: DrawnLink) {
    this.pen.globalAlpha =
      !this.lit(link.link) || !this.shown.has(link.link.status)
        ? ALPHA.filteredLink
        : this.loud(link.link)
          ? 1
          : this.home
            ? ALPHA.linkBehind
            : link.link.kind === 'code'
              ? ALPHA.codeLink
              : ALPHA.exchange;
  }

  private drawBoxes(): void {
    for (const box of this.boxes) {
      const [boxX, boxY] = this.toScreen(box.x, box.y);
      const [boxWidth, boxHeight] = [box.width * this.scale, box.height * this.scale];
      const status = box.module.status;
      const color = this.tone(status);

      const on =
        (!this.focus || this.focus.modules.has(box.module.id)) &&
        (!status || !box.cards.length || box.cards.some((card) => this.shown.has(card.touch.status)));

      this.pen.globalAlpha = on ? 1 : ALPHA.unlitBox;
      box.on = on;
      box.screenBox = [boxX, boxY, boxWidth, boxHeight];
      if (this.off(boxX, boxY, boxWidth, boxHeight)) continue;
      const radius = Math.min(RADIUS.box, RADIUS.box * this.scale + RADIUS.least);

      this.rect(boxX, boxY, boxWidth, boxHeight, radius);
      this.pen.fillStyle = this.colors.bg;
      this.pen.fill();
      this.pen.globalAlpha *= status ? ALPHA.boxTint : ALPHA.faintBoxTint;
      this.pen.fillStyle = color;
      this.pen.fill();
      this.pen.globalAlpha = on ? 1 : ALPHA.unlitBox;
      this.pen.strokeStyle = color;
      this.pen.lineWidth = box.module.id === this.chosen ? LINE.chosenBox : 2;
      if (!status) this.pen.setLineDash(DASHES);
      this.pen.stroke();
      this.pen.setLineDash([]);

      if (!this.tiny) {
        this.boxTitle({ boxY, box, status, boxX, color, boxWidth });
      }

      if (this.scale >= COLUMN.leastZoom) this.columnTitles(box);
      for (const card of box.cards) this.drawCard(box, card);
    }
  }

  /** Le titre de chaque colonne : la nature de ses éléments, et combien il y en a. */
  private columnTitles(box: DeltaBox): void {
    for (const column of box.columns) {
      const [left, baseline] = this.toScreen(box.x + column.x, box.y + COLUMN.titleY);
      const width = column.width * this.scale;

      this.text(
        column.title,
        left,
        baseline,
        Math.max(COLUMN.least, COLUMN.size * this.scale),
        WEIGHT.bold,
        this.colors.ink,
        width,
      );

      this.pen.fillStyle = this.colors.soft;
      this.pen.fillRect(left, baseline + COLUMN.lineGap * this.scale, width, 1);
    }
  }

  private drawCard(box: DeltaBox, card: DeltaCard): void {
    const [cardX, cardY] = this.toScreen(card.x, card.y);
    const [cardWidth, cardHeight] = [card.width * this.scale, card.height * this.scale];

    if (this.off(cardX, cardY, cardWidth, cardHeight)) return;
    const touch = card.touch;
    const color = this.tone(touch.status);
    const isChosen = touch.id === this.chosen;

    this.pen.globalAlpha = !this.shown.has(touch.status)
      ? ALPHA.filteredCard
      : !this.focus || this.focus.ids.has(touch.id) || (this.focus.all && box.on)
        ? 1
        : ALPHA.unlitCard;

    this.rect(cardX, cardY, cardWidth, cardHeight, Math.min(RADIUS.card, RADIUS.card * this.scale + 1));
    const words = this.scale >= WORDS_ZOOM;

    this.cardBack({ words, color, cardX, cardY, cardHeight, cardWidth });

    if (isChosen) {
      this.ring(cardX, cardY, cardWidth, cardHeight);
    }

    if (words) {
      this.cardText({ cardX, cardWidth, touch, cardY, cardHeight, color, card });
    }

    if (alarmed.has(touch.id) && this.scale > ALARM_ZOOM) {
      this.alarm(cardX, cardWidth, cardY);
    }

    if (this.pen.globalAlpha > ALPHA.clickable)
      this.hits.push({
        box: [cardX, cardY, cardWidth, cardHeight],
        picked: touch,
        small: cardWidth < LEAST_TARGET.width || cardHeight < LEAST_TARGET.height,
      });
  }

  private cardLine(
    part: DeltaCard['lines'][number],
    left: number,
    baseline: number,
    cardWidth: number,
  ): void {
    if (part.status)
      this.text(
        SIGN[part.status],
        left,
        baseline,
        CARD.signSize * this.scale,
        WEIGHT.heavy,
        this.tone(part.status),
      );
    const indent = part.status ? CARD.signWidth * this.scale : 0;

    this.text(
      part.text,
      left + indent,
      baseline,
      CARD.lineSize * this.scale,
      WEIGHT.regular,
      this.colors.ink,
      cardWidth - CARD.margins * this.scale - indent,
    );
  }

  private cardText({ cardX, cardWidth, touch, cardY, cardHeight, color, card }: CardTextInput): void {
    const size = Math.min(
      CARD.name * Math.max(this.scale, 1),
      Math.max(CARD.name * this.scale, CARD.leastName),
    );

    const fine = SMALL_TEXT * this.scale >= LEAST_READABLE;
    const left = cardX + CARD.left * this.scale;

    const room =
      cardWidth - CARD.margins * this.scale - (alarmed.has(touch.id) ? CARD.alarm * this.scale : 0);

    const baseline = fine
      ? cardY + CARD.nameY * this.scale
      : cardY + Math.min(cardHeight, CARD.head * this.scale) / 2 + size * BASELINE;

    const text = `${SIGN[touch.status]} `;
    const prefixWidth = this.wide(text, WEIGHT.heavy) * size;

    this.text(text, left, baseline, size, WEIGHT.heavy, color);

    this.text(
      touch.name,
      left + prefixWidth,
      baseline,
      size,
      WEIGHT.bold,
      this.colors.ink,
      room - prefixWidth,
    );

    if (fine) {
      this.drawCardLines(card, left, cardY, cardWidth);
    }
  }

  private drawCardLines(card: DeltaCard, left: number, cardY: number, cardWidth: number) {
    card.lines.forEach((part, index) =>
      this.cardLine(part, left, cardY + (CARD.linesY + index * ROW.height) * this.scale, cardWidth),
    );

    if (card.more)
      this.text(
        `et ${card.more} de plus`,
        left,
        cardY + (CARD.linesY + card.lines.length * ROW.height) * this.scale,
        CARD.noteSize * this.scale,
        WEIGHT.regular,
        this.colors.soft,
      );
  }

  private boxTitle({ boxY, box, status, boxX, color, boxWidth }: BoxTitleInput): void {
    const size = Math.min(TITLE.most, Math.max(TITLE.size * this.scale, TITLE.least));

    const base =
      boxY +
      (box.cards.length ? TITLE.y : SMALL_TEXT * this.scale < LEAST_NOTE ? TITLE.aloneY : TITLE.aboveNoteY) *
        this.scale +
      size * BASELINE;

    const prefix = status ? `${SIGN[status]} ` : '';
    const prefixWidth = this.wide(prefix, WEIGHT.heavy) * size;

    this.text(prefix, boxX + TITLE.left * this.scale, base, size, WEIGHT.heavy, color);

    this.text(
      box.module.name,
      boxX + TITLE.left * this.scale + prefixWidth,
      base,
      size,
      WEIGHT.heavy,
      this.colors.ink,
      boxWidth - TITLE.margins * this.scale - prefixWidth,
    );

    if (!box.cards.length && SMALL_TEXT * this.scale > LEAST_NOTE)
      this.text(
        status ? `module ${status}` : 'inchangé, relié à ce qui change',
        boxX + TITLE.left * this.scale,
        boxY + TITLE.noteY * this.scale,
        TITLE.noteSize * this.scale,
        WEIGHT.regular,
        this.colors.soft,
        boxWidth - TITLE.margins * this.scale,
      );
  }

  private cardBack({ words, color, cardX, cardY, cardHeight, cardWidth }: CardBackInput): void {
    if (!words) {
      this.pen.fillStyle = color;
      this.pen.fill();
    } else {
      this.pen.fillStyle = this.colors.panel;
      this.pen.fill();
      this.pen.save();
      this.pen.clip();
      this.pen.fillStyle = color;
      this.pen.fillRect(cardX, cardY, Math.max(STRIPE.least, STRIPE.width * this.scale), cardHeight);
      this.pen.globalAlpha *= ALPHA.cardTint;
      this.pen.fillRect(cardX, cardY, cardWidth, cardHeight);
      this.pen.restore();
    }
  }

  private alarm(centerX: number, cardWidth: number, centerY: number): void {
    const radius = Math.max(ALARM.leastRadius, ALARM.radius * this.scale);

    const [alarmX, alarmY] = [
      centerX + cardWidth - radius - ALARM.gap * this.scale,
      centerY + radius + ALARM.gap * this.scale,
    ];

    this.pen.beginPath();
    this.pen.arc(alarmX, alarmY, radius, 0, FULL_CIRCLE);
    this.pen.fillStyle = this.colors.ink;
    this.pen.fill();
    this.pen.textAlign = 'center';

    this.text(
      '!',
      alarmX,
      alarmY + radius * ALARM.markY,
      radius * ALARM.markSize,
      WEIGHT.heavy,
      this.colors.bg,
    );

    this.pen.textAlign = 'left';
  }

  private ring(centerX: number, centerY: number, cardWidth: number, cardHeight: number): void {
    this.rect(
      centerX - RING.gap,
      centerY - RING.gap,
      cardWidth + 2 * RING.gap,
      cardHeight + 2 * RING.gap,
      RING.radius,
    );

    this.pen.strokeStyle = this.colors.ink;
    this.pen.lineWidth = 3;
    this.pen.stroke();
  }

  private drawEdges(): void {
    // Liens entre classes : seulement ceux de l'élément choisi, sinon tout se croise.
    if (typeof this.chosen === 'string' && this.cards.has(this.chosen))
      for (const edge of DELTA!.edges)
        if (edge.from === this.chosen || edge.to === this.chosen) {
          const [card, otherCard] = [this.cards.get(edge.from), this.cards.get(edge.to)];

          if (!card || !otherCard) continue;
          const toRight = otherCard.x + otherCard.width / 2 >= card.x + card.width / 2;
          const point = this.toScreen(card.x + (toRight ? card.width : 0), card.y + EDGE_Y);

          const otherPoint = this.toScreen(
            otherCard.x +
              (card.x === otherCard.x ? (toRight ? otherCard.width : 0) : toRight ? 0 : otherCard.width),
            otherCard.y + EDGE_Y,
          );

          const bend = Math.max(LEAST_BEND, Math.abs(otherPoint[0] - point[0]) / 2) * (toRight ? 1 : -1);
          const inwardBend = card.x === otherCard.x ? bend : -bend;

          this.pen.globalAlpha = 1;
          this.pen.strokeStyle = this.pen.fillStyle = this.tone(edge.status);
          this.pen.lineWidth = LINE.edge;
          if (edge.status === 'retiré') this.pen.setLineDash(DASHES);
          this.pen.beginPath();
          this.pen.moveTo(...point);

          this.pen.bezierCurveTo(
            point[0] + bend,
            point[1],
            otherPoint[0] + inwardBend,
            otherPoint[1],
            ...otherPoint,
          );

          this.pen.stroke();
          this.pen.setLineDash([]);
          const side = Math.sign(-inwardBend);

          this.pen.beginPath();
          this.pen.moveTo(...otherPoint);
          this.pen.lineTo(otherPoint[0] - side * EDGE_ARROW.length, otherPoint[1] - EDGE_ARROW.half);
          this.pen.lineTo(otherPoint[0] - side * EDGE_ARROW.length, otherPoint[1] + EDGE_ARROW.half);
          this.pen.fill();
        }
  }

  private nameBoxes(): void {
    // Noms de modules quand les boîtes sont trop petites pour les porter, puis étiquettes des liens
    if (this.tiny)
      for (const box of [...this.boxes].sort(
        (box, nextBox) => Number(nextBox.on) - Number(box.on) || nextBox.cards.length - box.cards.length,
      )) {
        const [boxX, boxY, boxWidth, boxHeight] = box.screenBox!;

        this.pen.globalAlpha = box.on ? 1 : ALPHA.unlitName;
        const status = box.module.status;
        const cardX = boxX + boxWidth / 2;

        this.pill(
          `${status ? `${SIGN[status]} ` : ''}${this.cut(box.module.name, LABEL.most, LABEL.size, WEIGHT.bold)}`,
          [
            [cardX, boxY + boxHeight / 2],
            [cardX, boxY],
            [cardX, boxY + boxHeight],
            [cardX, boxY - LABEL.shift],
            [cardX, boxY + boxHeight + LABEL.shift],
          ],
          this.colors.panel,
          this.colors.ink,
          this.tone(status),
        );
      }
  }

  private nameLinks(): void {
    for (const link of [...this.links].sort(
      (first, second) => Number(!!second.link.broken) - Number(!!first.link.broken),
    )) {
      if (!this.lit(link.link) || !this.shown.has(link.link.status)) continue;
      const [point, otherPoint] = [this.toScreen(...link.begin), this.toScreen(...link.finish)];
      const long = Math.hypot(point[0] - otherPoint[0], point[1] - otherPoint[1]);

      if (
        (long < LEAST_LABELLED && !link.link.broken) ||
        (!this.loud(link.link) && (this.home || link.link.kind === 'code'))
      )
        continue;
      this.pen.globalAlpha = 1;

      const box = this.pill(
        linkText(link.link),
        LABEL_SPOTS.map((ratio) => this.toScreen(...link.on(ratio))),
        this.tone(link.link.status),
        this.colors.bg,
      );

      if (box) this.hits.push({ box, link: link.link });
    }
  }

  private lit(link: DeltaLink): boolean {
    return (
      !this.focus ||
      (this.focus.modules.has(link.from) && this.focus.modules.has(link.to)) ||
      (this.focus.modules.size === 1 &&
        (this.focus.modules.has(link.from) || this.focus.modules.has(link.to)))
    );
  }

  private mine(link: DeltaLink): boolean | '' | undefined {
    return this.home && (link.from === this.home || link.to === this.home);
  }

  private loud(link: DeltaLink): boolean {
    return this.mine(link) || link === this.chosen || !!this.focus || link.broken || !this.crowd;
  }
}
