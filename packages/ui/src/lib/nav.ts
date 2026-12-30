import { h } from './dom.ts';

const EPSILON = 1e-6;
const ZOOM = { least: 0.02, most: 4, step: 1.4 };
/** Un geste vif, relâché encore en mouvement, lance la carte ; elle ralentit, puis s'arrête. */
const FLING = { leastMs: 10, freshMs: 60, frameMs: 40, friction: 0.0055, stop: 0.03, start: 0.15 };
const LEAST_ROOM = 80;
const EASE_POWER = 3;
const WHEEL = { most: 120, line: 30, pinch: 0.01, scroll: 0.0022 };
/** Sous ce déplacement, en pixels, c'est un clic qui tremble. */
const TREMBLE = { mouse: 4, finger: 8 };
const TRACE_LENGTH = 6;
const DOUBLE_TAP = { milliseconds: 320, distance: 30, fly: 280 };
const KEY = { move: 90, milliseconds: 160 };

/** Hauteurs du panneau, en part de l'écran. */
const PANEL = {
  peek: 0.32,
  mostPeek: 0.45,
  half: 0.52,
  close: 0.55,
  cover: 0.55,
  top: 10,
  least: 40,
  air: 14,
};

/** Vitesse du panneau : la dernière mesure compte un peu plus que les précédentes. */
const SPEED = { last: 0.6, before: 0.4, throw: 90 };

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
  scale: number;
}
export interface CameraOptions {
  draw: (v: Eye) => void;
  world?: () => Box | undefined;
  min?: number | (() => number);
  max?: number;
  free?: () => boolean;
  padding?: Pad;
  /** Clic hors d'une cible ; `false` : le clic a servi. */ onempty?: (p: Point) => boolean | void;
}
export interface Camera {
  eye: Eye;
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
  private readonly element: GlobalEventHandlers & Element;
  private readonly draw: (v: Eye) => void;
  private readonly world: (() => Box | undefined) | undefined;
  private readonly min: number | (() => number);
  private readonly max: number;
  private readonly free: () => boolean;
  private readonly padding: Pad;
  private readonly onempty: ((p: Point) => boolean | void) | undefined;
  private readonly eye: Eye = { x: 0, y: 0, scale: 1 };
  private anim: number | undefined;
  private moved = false;
  private glided: boolean | undefined;
  private readonly fingers = new Map<number, Point>();
  private trace: [number, number, number][] = [];
  private tapAt = 0;
  private tapPos: Point = [0, 0];

  constructor(el: GlobalEventHandlers & Element, o: CameraOptions) {
    this.element = el;
    this.draw = o.draw;
    this.world = o.world;
    this.min = o.min ?? ZOOM.least;
    this.max = o.max ?? ZOOM.most;
    this.free = o.free ?? (() => true);
    this.padding = o.padding ?? (() => [0, 0, 0, 0]);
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
      eye: this.eye,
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

    this.element.classList.remove('drag');
    const [a, b] = [this.trace[0], this.trace.at(-1)];

    if (
      this.moved &&
      a &&
      b &&
      b[0] - a[0] > FLING.leastMs &&
      performance.now() - b[0] < FLING.freshMs &&
      !STILL.matches
    ) {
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
      const dt = Math.min(FLING.frameMs, now - last);

      last = now;
      const f = Math.exp(-dt * FLING.friction);

      this.eye.x += vx * dt;
      this.eye.y += vy * dt;
      vx *= f;
      vy *= f;
      this.apply();
      if (Math.hypot(vx, vy) > FLING.stop) this.anim = requestAnimationFrame(tick);
    };

    if (Math.hypot(vx, vy) > FLING.start) this.anim = requestAnimationFrame(tick);
  }

  private readonly zoom = (f: number, cx?: number, cy?: number, ms = 220): void => {
    const [w, hh] = this.size();
    const [t, r, bo, l] = this.padding();

    this.fly(this.at(f, cx ?? (w + l - r) / 2, cy ?? (hh + t - bo) / 2), ms);
  };

  private readonly view = (b: Box, top = 1.25): Eye => {
    const [w, hh] = this.size();
    const [t, r, bo, l] = this.padding();
    const [iw, ih] = [Math.max(LEAST_ROOM, w - l - r), Math.max(LEAST_ROOM, hh - t - bo)];
    const k = Math.min(top, this.max, iw / b[2], ih / b[3]);

    return { scale: k, x: l + (iw - b[2] * k) / 2 - b[0] * k, y: t + (ih - b[3] * k) / 2 - b[1] * k };
  };

  private readonly fly = (to: Eye, ms = 380): void => {
    this.stop();
    this.glided = true;
    if (STILL.matches || !this.element.isConnected || !this.element.clientWidth) return this.set(to);
    const from = { ...this.eye };
    const t0 = performance.now();
    const [w, hh] = this.size();
    // Le centre glisse et l'échelle suit une progression géométrique : le mouvement paraît régulier.
    const mid = (c: Eye): Point => [(w / 2 - c.x) / c.scale, (hh / 2 - c.y) / c.scale];
    const [a, b] = [mid(from), mid(to)];

    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - p) ** EASE_POWER;
      const k = from.scale * (to.scale / from.scale) ** e;

      const q =
        Math.abs(to.scale - from.scale) < EPSILON
          ? e
          : (1 / from.scale - 1 / k) / (1 / from.scale - 1 / to.scale);

      Object.assign(
        this.eye,
        p === 1
          ? to
          : {
              scale: k,
              x: w / 2 - (a[0] + (b[0] - a[0]) * q) * k,
              y: hh / 2 - (a[1] + (b[1] - a[1]) * q) * k,
            },
      );

      this.apply();
      if (p < 1) this.anim = requestAnimationFrame(tick);
    };

    this.anim = requestAnimationFrame(tick);
  };

  private readonly set = (to: Partial<Eye>): void => {
    this.stop();
    Object.assign(this.eye, to);
    this.apply();
  };

  private readonly stop = (): void => cancelAnimationFrame(this.anim!);

  private readonly apply = (): void => {
    // On peut pousser la carte au bord, jamais la perdre.
    const b = this.world?.();
    const [w, hh] = this.size();
    const [t, r, bo, l] = this.padding();
    const m = 70;

    if (b && w) {
      this.eye.x = Math.min(
        w - r - m - b[0] * this.eye.scale,
        Math.max(l + m - (b[0] + b[2]) * this.eye.scale, this.eye.x),
      );

      this.eye.y = Math.min(
        hh - bo - m - b[1] * this.eye.scale,
        Math.max(t + m - (b[1] + b[3]) * this.eye.scale, this.eye.y),
      );
    }

    this.draw(this.eye);
  };

  private onWheel(): void {
    this.element.addEventListener(
      'wheel',
      (e) => {
        if (!this.free() && !e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        this.moved = true;
        this.glided = true;
        const d = Math.max(-WHEEL.most, Math.min(WHEEL.most, e.deltaY * (e.deltaMode ? WHEEL.line : 1)));

        this.set(this.at(Math.exp(-d * (e.ctrlKey ? WHEEL.pinch : WHEEL.scroll)), ...this.positionOf(e)));
      },
      { passive: false },
    );
  }

  private onPress(): void {
    this.element.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      this.stop();
      this.fingers.set(e.pointerId, this.positionOf(e));

      if (this.fingers.size === 1) {
        this.moved = false;
        this.trace = [[performance.now(), ...this.positionOf(e)]];
      }
    });
  }

  private onMove(): void {
    this.element.addEventListener('pointermove', (e) => {
      const p = this.fingers.get(e.pointerId);

      if (!p) return;
      const q = this.positionOf(e);

      // Sous quelques pixels, c'est un clic qui tremble : capturer le pointeur empêcherait le clic d'atteindre sa cible.
      if (
        !this.moved &&
        Math.hypot(q[0] - p[0], q[1] - p[1]) < (e.pointerType === 'mouse' ? TREMBLE.mouse : TREMBLE.finger)
      )
        return;

      if (!this.moved) {
        this.moved = true;
        this.glided = true;
        this.element.classList.add('drag');
        for (const id of this.fingers.keys()) this.element.setPointerCapture(id);
      }

      if (this.fingers.size === 2) {
        this.pinch(e, q, p);
      } else if (this.fingers.size === 1) {
        this.set({ x: this.eye.x + q[0] - p[0], y: this.eye.y + q[1] - p[1] });
        this.trace.push([performance.now(), ...q]);
        if (this.trace.length > TRACE_LENGTH) this.trace.shift();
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

    this.set({ scale: c.scale, x: c.x + (q[0] - p[0]) / 2, y: c.y + (q[1] - p[1]) / 2 });
    this.trace = [];
  }

  private onRelease(): void {
    for (const t of ['pointerup', 'pointercancel'] as const) this.element.addEventListener(t, this.end);
  }

  private onClicks(): void {
    // Un glissement n'est pas un clic.
    this.element.addEventListener(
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

    this.element.addEventListener('click', (e) => {
      const p = this.positionOf(e);

      if (!e.detail || this.onempty?.(p) === false) {
        this.tapAt = 0;

        return;
      }

      const now = performance.now();

      const twice =
        now - this.tapAt < DOUBLE_TAP.milliseconds &&
        Math.hypot(p[0] - this.tapPos[0], p[1] - this.tapPos[1]) < DOUBLE_TAP.distance;

      this.tapAt = twice ? 0 : now;
      this.tapPos = p;
      if (twice) this.zoom(e.shiftKey ? 0.5 : 2, ...p, DOUBLE_TAP.fly);
    });
  }

  private onKeys(): void {
    this.element.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target !== this.element) return;

      const s = (
        {
          ArrowLeft: [KEY.move, 0],
          ArrowRight: [-KEY.move, 0],
          ArrowUp: [0, KEY.move],
          ArrowDown: [0, -KEY.move],
        } as Record<string, Point | undefined>
      )[e.key];

      if (s)
        this.fly({ scale: this.eye.scale, x: this.eye.x + s[0], y: this.eye.y + s[1] }, KEY.milliseconds);
      else if (e.key === '+' || e.key === '=') this.zoom(ZOOM.step);
      else if (e.key === '-') this.zoom(1 / ZOOM.step);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  private size(): Point {
    return [this.element.clientWidth, this.element.clientHeight];
  }

  private low(): number {
    return typeof this.min === 'function' ? this.min() : this.min;
  }

  private at(f: number, cx: number, cy: number): Eye {
    const k = Math.min(this.max, Math.max(this.low(), this.eye.scale * f));

    return {
      scale: k,
      x: cx - ((cx - this.eye.x) * k) / this.eye.scale,
      y: cy - ((cy - this.eye.y) * k) / this.eye.scale,
    };
  }

  private positionOf(e: MouseEvent): Point {
    const r = this.element.getBoundingClientRect();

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
  private readonly element: HTMLElement;
  private readonly options: { at?: Stage; onchange?: () => void; onclose?: () => void };
  private readonly onchange: (() => void) | undefined;
  private readonly onclose: (() => void) | undefined;
  private stage: Stage;
  private height = 0;
  private grab:
    { id: number; y: number; height: number; time: number; last: number; speed: number } | undefined;
  private slid = false;
  private knob!: HTMLButtonElement;

  constructor(el: HTMLElement, o: { at?: Stage; onchange?: () => void; onclose?: () => void } = {}) {
    this.element = el;
    this.options = o;
    this.onchange = this.options.onchange;
    this.onclose = this.options.onclose;
    this.stage = this.options.at ?? 'aperçu';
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
      if (!this.grab && !this.element.hidden) this.settle();
    }).observe(document.documentElement);

    return {
      knob: this.knob,
      to: this.to,
      settle: this.settle,
      stage: () => this.stage,
      /** Hauteur de carte que le panneau cache. */ cover: () =>
        PHONE.matches && !this.element.hidden ? Math.min(this.height, this.room() * PANEL.cover) : 0,
    };
  }

  private readonly drop = (): void => {
    if (!this.grab) return;
    const { speed: v } = this.grab;

    this.grab = undefined;
    this.element.classList.remove('glisse');
    if (!this.slid) return;
    const hs = this.heights();
    const aim = this.height + v * SPEED.throw;

    if (this.onclose && aim < hs.moitié * PANEL.close) return this.onclose();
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
      this.element.style.height = this.element.style.touchAction = '';
      this.element.classList.remove('leve');

      return;
    }

    this.element.classList.add('leve');
    if (this.stage !== 'plein') this.element.scrollTop = 0;
    this.put(this.heights()[this.stage]);
    this.element.dataset.at = this.stage;
    this.knob.setAttribute('aria-expanded', String(this.stage === 'plein'));
    this.reach();
  };

  private readonly reach = (): void => {
    this.element.style.touchAction =
      this.stage !== 'plein' ? 'none' : this.element.scrollTop <= 0 ? 'pan-down' : 'pan-y';
  };

  /** Panneau plein : le geste fait défiler son contenu, sauf sur la poignée. */
  private scrolls(e: PointerEvent, d: number): boolean {
    return (
      this.stage === 'plein' &&
      (this.element.scrollTop > 0 || d > 0) &&
      !(e.target as Element).closest('.poignee')
    );
  }

  private onGrab(): void {
    this.element.addEventListener('scroll', this.reach, { passive: true });

    this.element.addEventListener('pointerdown', (e) => {
      if (!PHONE.matches || e.button || (e.target as Element).closest('input,textarea,select,.diagram,.segs'))
        return;

      this.grab = {
        id: e.pointerId,
        y: e.clientY,
        height: this.height,
        time: performance.now(),
        last: e.clientY,
        speed: 0,
      };

      this.slid = false;
    });

    this.element.addEventListener('pointermove', (e) => {
      if (!this.grab || this.grab.id !== e.pointerId) return;
      const d = this.grab.y - e.clientY;

      if (!this.slid) {
        if (Math.abs(d) < TREMBLE.finger) return;

        if (this.scrolls(e, d)) {
          this.grab = undefined;

          return;
        }

        this.slid = true;
        this.element.setPointerCapture(e.pointerId);
        this.element.classList.add('glisse');
      }

      const now = performance.now();

      this.grab.speed =
        SPEED.last * ((this.grab.last - e.clientY) / Math.max(1, now - this.grab.time)) +
        SPEED.before * this.grab.speed;

      this.grab.last = e.clientY;
      this.grab.time = now;
      this.put(Math.max(PANEL.least, Math.min(this.room() - PANEL.top, this.grab.height + d)));
    });
  }

  private onRelease(): void {
    this.element.addEventListener('pointerup', this.drop);

    this.element.addEventListener('pointercancel', this.drop);

    this.element.addEventListener(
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
      this.element.offsetParent?.clientHeight ||
      innerHeight - (parseFloat(getComputedStyle(this.element).bottom) || 0)
    );
  }

  private heights(): Record<Stage, number> {
    const r = this.room();
    const top = this.element.querySelector<HTMLElement>('[data-apercu]');

    const peek = top
      ? Math.min(r * PANEL.mostPeek, top.offsetTop + top.offsetHeight + PANEL.air)
      : r * PANEL.peek;

    return { aperçu: peek, moitié: Math.max(peek, r * PANEL.half), plein: r - PANEL.top };
  }

  private put(px: number): void {
    this.height = px;
    this.element.style.height = `${px}px`;
  }
}
