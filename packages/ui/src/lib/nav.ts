import { h } from './dom.ts';

// Se déplacer dans une carte comme dans une carte routière : glisser, pincer, molette, double clic, élan, clavier.
export const STILL = matchMedia('(prefers-reduced-motion:reduce)');
export type Point = [number, number];
/** Abscisse, ordonnée, largeur, hauteur. */
export type Box = [number, number, number, number];
/** Ce qui recouvre une surface, en pixels : haut, droite, bas, gauche. */
export type Pad = () => [number, number, number, number];
/** Où regarde la caméra. */
export interface Eye {
  x: number;
  y: number;
  k: number;
}
export interface CameraOptions {
  draw: (v: Eye) => void;
  world?: () => Box | undefined;
  min?: number | (() => number);
  max?: number;
  free?: () => boolean;
  pad?: Pad;
  /** Clic hors d'une cible ; `false` : le clic a servi. */ onempty?: (p: Point) => boolean | void;
}
export interface Camera {
  v: Eye;
  set(to: Partial<Eye>): void;
  fly(to: Eye, ms?: number): void;
  zoom(f: number, cx?: number, cy?: number, ms?: number): void;
  view(b: Box, top?: number): Eye;
  stop(): void;
  apply(): void;
  /** Quelqu'un ou quelque chose l'a déjà déplacée. */ used(): boolean;
}

/**
 * Caméra d'une surface : un point du monde (u, v) s'affiche en (u × k + x, v × k + y).
 * `draw` reçoit la vue. `world` rend l'étendue à ne pas perdre de vue. `free` à faux : la surface vit dans une page qui défile,
 * la molette seule et le doigt vertical restent à la page. `pad` : ce qui recouvre les bords, en pixels.
 */
export function camera(el: GlobalEventHandlers & Element, o: CameraOptions): Camera {
  return new CameraView(el, o).run();
}

class CameraView {
  private readonly el: GlobalEventHandlers & Element;
  private readonly draw: (v: Eye) => void;
  private readonly world: (() => Box | undefined) | undefined;
  private readonly min: number | (() => number);
  private readonly max: number;
  private readonly free: () => boolean;
  private readonly pad: Pad;
  private readonly onempty: ((p: Point) => boolean | void) | undefined;
  private readonly v: Eye = { x: 0, y: 0, k: 1 };
  private anim: number | undefined;
  private moved = false;
  private glided: boolean | undefined;
  private readonly fingers = new Map<number, Point>();
  private trace: [number, number, number][] = [];
  private tapAt = 0;
  private tapPos: Point = [0, 0];

  constructor(el: GlobalEventHandlers & Element, o: CameraOptions) {
    this.el = el;
    this.draw = o.draw;
    this.world = o.world;
    this.min = o.min ?? 0.02;
    this.max = o.max ?? 4;
    this.free = o.free ?? (() => true);
    this.pad = o.pad ?? (() => [0, 0, 0, 0]);
    this.onempty = o.onempty;
  }

  run(): Camera {
    this.onWheel();
    this.onPress();
    this.onMove();
    this.onRelease();
    this.onClicks();
    this.onKeys();

    return {
      v: this.v,
      set: this.set,
      fly: this.fly,
      zoom: this.zoom,
      view: this.view,
      stop: this.stop,
      apply: this.apply,
      used: () => !!this.glided,
    };
  }

  private readonly end = (e: PointerEvent): void => {
    if (!this.fingers.delete(e.pointerId) || this.fingers.size) {
      this.trace = [];

      return;
    }

    this.el.classList.remove('drag');
    const [a, b] = [this.trace[0], this.trace.at(-1)];

    if (this.moved && a && b && b[0] - a[0] > 10 && performance.now() - b[0] < 60 && !STILL.matches) {
      this.fling(b, a);
    }
  };

  private fling(b: [number, number, number], a: [number, number, number]): void {
    let [vx, vy] = [(b[1] - a[1]) / (b[0] - a[0]), (b[2] - a[2]) / (b[0] - a[0])];
    const fast = Math.hypot(vx, vy);

    if (fast > 2) {
      vx *= 2 / fast;
      vy *= 2 / fast;
    }

    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(40, now - last);

      last = now;
      const f = Math.exp(-dt * 0.0055);

      this.v.x += vx * dt;
      this.v.y += vy * dt;
      vx *= f;
      vy *= f;
      this.apply();
      if (Math.hypot(vx, vy) > 0.03) this.anim = requestAnimationFrame(tick);
    };

    if (Math.hypot(vx, vy) > 0.15) this.anim = requestAnimationFrame(tick);
  }

  private readonly zoom = (f: number, cx?: number, cy?: number, ms = 220): void => {
    const [w, hh] = this.size();
    const [t, r, bo, l] = this.pad();

    this.fly(this.at(f, cx ?? (w + l - r) / 2, cy ?? (hh + t - bo) / 2), ms);
  };

  private readonly view = (b: Box, top = 1.25): Eye => {
    const [w, hh] = this.size();
    const [t, r, bo, l] = this.pad();
    const [iw, ih] = [Math.max(80, w - l - r), Math.max(80, hh - t - bo)];
    const k = Math.min(top, this.max, iw / b[2], ih / b[3]);

    return { k, x: l + (iw - b[2] * k) / 2 - b[0] * k, y: t + (ih - b[3] * k) / 2 - b[1] * k };
  };

  private readonly fly = (to: Eye, ms = 380): void => {
    this.stop();
    this.glided = true;
    if (STILL.matches || !this.el.isConnected || !this.el.clientWidth) return this.set(to);
    const from = { ...this.v };
    const t0 = performance.now();
    const [w, hh] = this.size();
    // Le centre glisse et l'échelle suit une progression géométrique : le mouvement paraît régulier.
    const mid = (c: Eye): Point => [(w / 2 - c.x) / c.k, (hh / 2 - c.y) / c.k];
    const [a, b] = [mid(from), mid(to)];

    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - p) ** 3;
      const k = from.k * (to.k / from.k) ** e;
      const q = Math.abs(to.k - from.k) < 1e-6 ? e : (1 / from.k - 1 / k) / (1 / from.k - 1 / to.k);

      Object.assign(
        this.v,
        p === 1
          ? to
          : { k, x: w / 2 - (a[0] + (b[0] - a[0]) * q) * k, y: hh / 2 - (a[1] + (b[1] - a[1]) * q) * k },
      );

      this.apply();
      if (p < 1) this.anim = requestAnimationFrame(tick);
    };

    this.anim = requestAnimationFrame(tick);
  };

  private readonly set = (to: Partial<Eye>): void => {
    this.stop();
    Object.assign(this.v, to);
    this.apply();
  };

  private readonly stop = (): void => cancelAnimationFrame(this.anim!);

  private readonly apply = (): void => {
    // On peut pousser la carte au bord, jamais la perdre.
    const b = this.world?.();
    const [w, hh] = this.size();
    const [t, r, bo, l] = this.pad();
    const m = 70;

    if (b && w) {
      this.v.x = Math.min(w - r - m - b[0] * this.v.k, Math.max(l + m - (b[0] + b[2]) * this.v.k, this.v.x));

      this.v.y = Math.min(
        hh - bo - m - b[1] * this.v.k,
        Math.max(t + m - (b[1] + b[3]) * this.v.k, this.v.y),
      );
    }

    this.draw(this.v);
  };

  private onWheel(): void {
    this.el.addEventListener(
      'wheel',
      (e) => {
        if (!this.free() && !e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        this.moved = true;
        this.glided = true;
        const d = Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 30 : 1)));

        this.set(this.at(Math.exp(-d * (e.ctrlKey ? 0.01 : 0.0022)), ...this.pos(e)));
      },
      { passive: false },
    );
  }

  private onPress(): void {
    this.el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      this.stop();
      this.fingers.set(e.pointerId, this.pos(e));

      if (this.fingers.size === 1) {
        this.moved = false;
        this.trace = [[performance.now(), ...this.pos(e)]];
      }
    });
  }

  private onMove(): void {
    this.el.addEventListener('pointermove', (e) => {
      const p = this.fingers.get(e.pointerId);

      if (!p) return;
      const q = this.pos(e);

      // Sous quelques pixels, c'est un clic qui tremble : capturer le pointeur empêcherait le clic d'atteindre sa cible.
      if (!this.moved && Math.hypot(q[0] - p[0], q[1] - p[1]) < (e.pointerType === 'mouse' ? 4 : 8)) return;

      if (!this.moved) {
        this.moved = true;
        this.glided = true;
        this.el.classList.add('drag');
        for (const id of this.fingers.keys()) this.el.setPointerCapture(id);
      }

      if (this.fingers.size === 2) {
        this.pinch(e, q, p);
      } else if (this.fingers.size === 1) {
        this.set({ x: this.v.x + q[0] - p[0], y: this.v.y + q[1] - p[1] });
        this.trace.push([performance.now(), ...q]);
        if (this.trace.length > 6) this.trace.shift();
      }

      this.fingers.set(e.pointerId, q);
    });
  }

  private pinch(e: PointerEvent, q: Point, p: Point): void {
    const o = [...this.fingers].find(([id]) => id !== e.pointerId)![1];

    const c = this.at(
      Math.hypot(q[0] - o[0], q[1] - o[1]) / Math.max(1, Math.hypot(p[0] - o[0], p[1] - o[1])),
      (p[0] + o[0]) / 2,
      (p[1] + o[1]) / 2,
    );

    this.set({ k: c.k, x: c.x + (q[0] - p[0]) / 2, y: c.y + (q[1] - p[1]) / 2 });
    this.trace = [];
  }

  private onRelease(): void {
    for (const t of ['pointerup', 'pointercancel'] as const) this.el.addEventListener(t, this.end);
  }

  private onClicks(): void {
    // Un glissement n'est pas un clic.
    this.el.addEventListener(
      'click',
      (e) => {
        if (this.moved && e.detail) {
          e.stopImmediatePropagation();
          e.preventDefault();
          this.moved = false;
        }
      },
      true,
    );

    this.el.addEventListener('click', (e) => {
      const p = this.pos(e);

      if (!e.detail || this.onempty?.(p) === false) {
        this.tapAt = 0;

        return;
      }

      const now = performance.now();
      const twice = now - this.tapAt < 320 && Math.hypot(p[0] - this.tapPos[0], p[1] - this.tapPos[1]) < 30;

      this.tapAt = twice ? 0 : now;
      this.tapPos = p;
      if (twice) this.zoom(e.shiftKey ? 0.5 : 2, ...p, 280);
    });
  }

  private onKeys(): void {
    this.el.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target !== this.el) return;

      const s = (
        { ArrowLeft: [90, 0], ArrowRight: [-90, 0], ArrowUp: [0, 90], ArrowDown: [0, -90] } as Record<
          string,
          Point | undefined
        >
      )[e.key];

      if (s) this.fly({ k: this.v.k, x: this.v.x + s[0], y: this.v.y + s[1] }, 160);
      else if (e.key === '+' || e.key === '=') this.zoom(1.4);
      else if (e.key === '-') this.zoom(1 / 1.4);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  private size(): Point {
    return [this.el.clientWidth, this.el.clientHeight];
  }

  private low(): number {
    return typeof this.min === 'function' ? this.min() : this.min;
  }

  private at(f: number, cx: number, cy: number): Eye {
    const k = Math.min(this.max, Math.max(this.low(), this.v.k * f));

    return { k, x: cx - ((cx - this.v.x) * k) / this.v.k, y: cy - ((cy - this.v.y) * k) / this.v.k };
  }

  private pos(e: MouseEvent): Point {
    const r = this.el.getBoundingClientRect();

    return [e.clientX - r.left, e.clientY - r.top];
  }
}

export const PHONE = matchMedia('(max-width:760px)');
export type Stage = 'aperçu' | 'moitié' | 'plein';
export interface Drawer {
  knob: HTMLElement;
  to(stage: Stage): void;
  settle(): void;
  stage(): Stage;
  cover(): number;
}

/**
 * Panneau qui monte du bas de l'écran sur un téléphone. Il s'arrête à trois hauteurs : aperçu, moitié, presque tout.
 * Sur un grand écran, il ne fait rien : le même élément est un panneau latéral.
 */
export function drawer(
  el: HTMLElement,
  o: { at?: Stage; onchange?: () => void; onclose?: () => void } = {},
): Drawer {
  return new DrawerPanel(el, o).run();
}

class DrawerPanel {
  private readonly el: HTMLElement;
  private readonly o: { at?: Stage; onchange?: () => void; onclose?: () => void };
  private readonly onchange: (() => void) | undefined;
  private readonly onclose: (() => void) | undefined;
  private stage: Stage;
  private height = 0;
  private grab: { id: number; y: number; h: number; t: number; last: number; v: number } | undefined;
  private slid = false;
  private knob!: HTMLButtonElement;

  constructor(el: HTMLElement, o: { at?: Stage; onchange?: () => void; onclose?: () => void } = {}) {
    this.el = el;
    this.o = o;
    this.onchange = this.o.onchange;
    this.onclose = this.o.onclose;
    this.stage = this.o.at ?? 'aperçu';
  }

  run(): Drawer {
    this.knob = h('button.poignee', {
      ariaLabel: 'Agrandir ou réduire le panneau',
      onclick: () =>
        this.to(
          this.stage === 'plein'
            ? this.onclose
              ? 'moitié'
              : 'aperçu'
            : this.stage === 'moitié'
              ? 'plein'
              : 'moitié',
        ),
    });

    this.onGrab();
    this.onRelease();

    new ResizeObserver(() => {
      if (!this.grab && !this.el.hidden) this.settle();
    }).observe(document.documentElement);

    return {
      knob: this.knob,
      to: this.to,
      settle: this.settle,
      stage: () => this.stage,
      /** Hauteur de carte que le panneau cache. */ cover: () =>
        PHONE.matches && !this.el.hidden ? Math.min(this.height, this.room() * 0.55) : 0,
    };
  }

  private readonly drop = (): void => {
    if (!this.grab) return;
    const { v } = this.grab;

    this.grab = undefined;
    this.el.classList.remove('glisse');
    if (!this.slid) return;
    const hs = this.heights();
    const aim = this.height + v * 90;

    if (this.onclose && aim < hs.moitié * 0.55) return this.onclose();
    const keys: Stage[] = this.onclose ? ['moitié', 'plein'] : ['aperçu', 'moitié', 'plein'];

    this.to(keys.sort((a, b) => Math.abs(hs[a] - aim) - Math.abs(hs[b] - aim))[0]);
  };

  private readonly to = (s: Stage): void => {
    this.stage = s;
    this.settle();
    this.onchange?.();
  };

  private readonly settle = (): void => {
    if (!PHONE.matches) {
      this.el.style.height = this.el.style.touchAction = '';
      this.el.classList.remove('leve');

      return;
    }

    this.el.classList.add('leve');
    if (this.stage !== 'plein') this.el.scrollTop = 0;
    this.put(this.heights()[this.stage]);
    this.el.dataset.at = this.stage;
    this.knob.setAttribute('aria-expanded', String(this.stage === 'plein'));
    this.reach();
  };

  private readonly reach = (): void => {
    this.el.style.touchAction =
      this.stage !== 'plein' ? 'none' : this.el.scrollTop <= 0 ? 'pan-down' : 'pan-y';
  };

  private onGrab(): void {
    this.el.addEventListener('scroll', this.reach, { passive: true });

    this.el.addEventListener('pointerdown', (e) => {
      if (!PHONE.matches || e.button || (e.target as Element).closest('input,textarea,select,.diagram,.segs'))
        return;

      this.grab = {
        id: e.pointerId,
        y: e.clientY,
        h: this.height,
        t: performance.now(),
        last: e.clientY,
        v: 0,
      };

      this.slid = false;
    });

    this.el.addEventListener('pointermove', (e) => {
      if (!this.grab || this.grab.id !== e.pointerId) return;
      const d = this.grab.y - e.clientY;

      if (!this.slid) {
        if (Math.abs(d) < 8) return;

        if (
          this.stage === 'plein' &&
          (this.el.scrollTop > 0 || d > 0) &&
          !(e.target as Element).closest('.poignee')
        ) {
          this.grab = undefined;

          return;
        }

        this.slid = true;
        this.el.setPointerCapture(e.pointerId);
        this.el.classList.add('glisse');
      }

      const now = performance.now();

      this.grab.v = 0.6 * ((this.grab.last - e.clientY) / Math.max(1, now - this.grab.t)) + 0.4 * this.grab.v;
      this.grab.last = e.clientY;
      this.grab.t = now;
      this.put(Math.max(40, Math.min(this.room() - 10, this.grab.h + d)));
    });
  }

  private onRelease(): void {
    this.el.addEventListener('pointerup', this.drop);

    this.el.addEventListener('pointercancel', this.drop);

    this.el.addEventListener(
      'click',
      (e) => {
        if (this.slid) {
          this.slid = false;
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true,
    );
  }

  private room(): number {
    return (
      this.el.offsetParent?.clientHeight || innerHeight - (parseFloat(getComputedStyle(this.el).bottom) || 0)
    );
  }

  private heights(): Record<Stage, number> {
    const r = this.room();
    const top = this.el.querySelector<HTMLElement>('[data-apercu]');
    const peek = top ? Math.min(r * 0.45, top.offsetTop + top.offsetHeight + 14) : r * 0.32;

    return { aperçu: peek, moitié: Math.max(peek, r * 0.52), plein: r - 10 };
  }

  private put(px: number): void {
    this.height = px;
    this.el.style.height = `${px}px`;
  }
}
