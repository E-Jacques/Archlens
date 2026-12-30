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

    this.crowd = o.plan.links.length > 14;
  }

  run(): void {
    const plan = this.o.plan;

    ({ boxes: this.boxes, links: this.links, cards: this.cards } = plan);

    this.drawLinks();
    this.tiny = this.k < 0.3;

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
          ? 0.12
          : this.loud(q.l)
            ? 1
            : this.home
              ? 0.15
              : q.l.kind === 'code'
                ? 0.4
                : 0.9;

      const an = Math.atan2(b[1] - c[1], b[0] - c[0]);
      const tip = 13;

      this.ctx.strokeStyle = this.ctx.fillStyle = this.tone(q.l.status);
      this.ctx.lineWidth = q.l === this.chosen ? 6 : 3.5;
      this.ctx.setLineDash(q.l.status === 'retiré' ? [9, 7] : []);
      this.ctx.beginPath();
      this.ctx.moveTo(...a);
      this.ctx.quadraticCurveTo(...c, b[0] - Math.cos(an) * tip * 0.8, b[1] - Math.sin(an) * tip * 0.8);
      this.ctx.stroke();
      this.ctx.setLineDash([]);
      this.ctx.beginPath();
      this.ctx.moveTo(...b);
      for (const s of [-1, 1])
        this.ctx.lineTo(
          b[0] - Math.cos(an + s * 0.45) * tip * 1.2,
          b[1] - Math.sin(an + s * 0.45) * tip * 1.2,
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

      this.ctx.globalAlpha = on ? 1 : 0.16;
      b.on = on;
      b.s = [sx, sy, sw, sh];
      if (this.off(sx, sy, sw, sh)) continue;
      const r = Math.min(18, 18 * this.k + 3);

      this.rect(sx, sy, sw, sh, r);
      this.ctx.fillStyle = this.C.bg;
      this.ctx.fill();
      this.ctx.globalAlpha *= st ? 0.16 : 0.08;
      this.ctx.fillStyle = color;
      this.ctx.fill();
      this.ctx.globalAlpha = on ? 1 : 0.16;
      this.ctx.strokeStyle = color;
      this.ctx.lineWidth = b.m.id === this.chosen ? 4 : 2;
      if (!st) this.ctx.setLineDash([6, 5]);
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
      ? 0.08
      : !this.f || this.f.ids.has(t.id) || (this.f.all && b.on)
        ? 1
        : 0.2;

    this.rect(cx, cy, cw, ch, Math.min(9, 9 * this.k + 1));
    const words = this.k >= 0.3;

    this.cardBack({ words, tc, cx, cy, ch, cw });

    if (sel) {
      this.ring(cx, cy, cw, ch);
    }

    if (words) {
      this.cardText({ cx, cw, t, cy, ch, tc, c });
    }

    if (alarmed.has(t.id) && this.k > 0.16) {
      this.alarm(cx, cw, cy);
    }

    if (this.ctx.globalAlpha > 0.1) this.hits.push({ box: [cx, cy, cw, ch], t, small: cw < 44 || ch < 16 });
  }

  private cardText({ cx, cw, t, cy, ch, tc, c }: CardTextInput): void {
    const size = Math.min(17 * Math.max(this.k, 1), Math.max(17 * this.k, 10.5));
    const fine = 13 * this.k >= 8;
    const lx = cx + 18 * this.k;
    const room = cw - 30 * this.k - (alarmed.has(t.id) ? 20 * this.k : 0);
    const ty = fine ? cy + 27 * this.k : cy + Math.min(ch, 70 * this.k) / 2 + size * 0.36;
    const s = `${SIGN[t.status]} `;
    const pw = this.wide(s, 800) * size;

    this.text(s, lx, ty, size, 800, tc);
    this.text(t.name, lx + pw, ty, size, 700, this.C.ink, room - pw);

    if (fine) {
      this.text(
        kindLabel(t) + (t.from ? ', déplacé' : ''),
        lx,
        cy + 46 * this.k,
        13.5 * this.k,
        400,
        this.C.soft,
        room,
      );

      c.lines.forEach((p, i) => {
        const py = cy + (72 + i * 20) * this.k;

        if (p.status) this.text(SIGN[p.status], lx, py, 14.5 * this.k, 800, this.tone(p.status));
        const dx = p.status ? 15 * this.k : 0;

        this.text(p.text, lx + dx, py, 14 * this.k, 400, this.C.ink, cw - 30 * this.k - dx);
      });

      if (c.more)
        this.text(
          `et ${c.more} de plus`,
          lx,
          cy + (72 + c.lines.length * 20) * this.k,
          13.5 * this.k,
          400,
          this.C.soft,
        );
    }
  }

  private boxTitle({ sy, b, st, sx, color, sw }: BoxTitleInput): void {
    const size = Math.min(26, Math.max(22 * this.k, 12.5));
    const base = sy + (b.cards.length ? 30 : 13 * this.k < 7 ? 37 : 26) * this.k + size * 0.36;
    const pre = st ? `${SIGN[st]} ` : '';
    const pw = this.wide(pre, 800) * size;

    this.text(pre, sx + 18 * this.k, base, size, 800, color);
    this.text(b.m.name, sx + 18 * this.k + pw, base, size, 800, this.C.ink, sw - 36 * this.k - pw);
    if (!b.cards.length && 13 * this.k > 7)
      this.text(
        st ? `module ${st}` : 'inchangé, relié à ce qui change',
        sx + 18 * this.k,
        sy + 56 * this.k,
        14 * this.k,
        400,
        this.C.soft,
        sw - 36 * this.k,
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
      this.ctx.fillRect(cx, cy, Math.max(4, 7 * this.k), ch);
      this.ctx.globalAlpha *= 0.2;
      this.ctx.fillRect(cx, cy, cw, ch);
      this.ctx.restore();
    }
  }

  private alarm(cx: number, cw: number, cy: number): void {
    const q = Math.max(7, 10 * this.k);
    const [ox, oy] = [cx + cw - q - 4 * this.k, cy + q + 4 * this.k];

    this.ctx.beginPath();
    this.ctx.arc(ox, oy, q, 0, 7);
    this.ctx.fillStyle = this.C.ink;
    this.ctx.fill();
    this.ctx.textAlign = 'center';
    this.text('!', ox, oy + q * 0.55, q * 1.5, 800, this.C.bg);
    this.ctx.textAlign = 'left';
  }

  private ring(cx: number, cy: number, cw: number, ch: number): void {
    this.rect(cx - 3, cy - 3, cw + 6, ch + 6, 10);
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
          const p = this.S(a.x + (dir ? a.w : 0), a.y + 29);
          const q = this.S(b.x + (a.x === b.x ? (dir ? b.w : 0) : dir ? 0 : b.w), b.y + 29);
          const bend = Math.max(26, Math.abs(q[0] - p[0]) / 2) * (dir ? 1 : -1);
          const inn = a.x === b.x ? bend : -bend;

          this.ctx.globalAlpha = 1;
          this.ctx.strokeStyle = this.ctx.fillStyle = this.tone(e.status);
          this.ctx.lineWidth = 2.5;
          if (e.status === 'retiré') this.ctx.setLineDash([6, 5]);
          this.ctx.beginPath();
          this.ctx.moveTo(...p);
          this.ctx.bezierCurveTo(p[0] + bend, p[1], q[0] + inn, q[1], ...q);
          this.ctx.stroke();
          this.ctx.setLineDash([]);
          const s = Math.sign(-inn);

          this.ctx.beginPath();
          this.ctx.moveTo(...q);
          this.ctx.lineTo(q[0] - s * 10, q[1] - 6);
          this.ctx.lineTo(q[0] - s * 10, q[1] + 6);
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

        this.ctx.globalAlpha = b.on ? 1 : 0.3;
        const st = b.m.status;
        const cx = sx + sw / 2;

        this.pill(
          `${st ? `${SIGN[st]} ` : ''}${this.cut(b.m.name, 170, 13, 700)}`,
          [
            [cx, sy + sh / 2],
            [cx, sy],
            [cx, sy + sh],
            [cx, sy - 16],
            [cx, sy + sh + 16],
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

      if ((long < 46 && !q.l.broken) || (!this.loud(q.l) && (this.home || q.l.kind === 'code'))) continue;
      this.ctx.globalAlpha = 1;

      const box = this.pill(
        linkText(q.l),
        [0.5, 0.35, 0.65, 0.2, 0.8].map((t) => this.S(...q.on(t))),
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
