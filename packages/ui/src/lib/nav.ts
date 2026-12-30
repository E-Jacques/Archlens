import { html } from './dom.ts';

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
  draw: (eye: Eye) => void;
  world?: () => Box | undefined;
  min?: number | (() => number);
  max?: number;
  free?: () => boolean;
  padding?: Pad;
  /** Clic hors d'une cible ; `false` : le clic a servi. */ onempty?: (point: Point) => boolean | void;
}
export interface Camera {
  eye: Eye;
  set(to: Partial<Eye>): void;
  fly(to: Eye, milliseconds?: number): void;
  zoom(factor: number, centerX?: number, centerY?: number, milliseconds?: number): void;
  view(box: Box, top?: number): Eye;
  stop(): void;
  apply(): void;
  /** Quelqu'un ou quelque chose l'a déjà déplacée. */ used(): boolean;
}

/**
 * Caméra d'une surface : un point du monde (u, v) s'affiche en (u × k + x, v × k + y).
 * `draw` reçoit la vue. `world` rend l'étendue à ne pas perdre de vue. `free` à faux : la surface vit dans une page qui défile,
 * la molette seule et le doigt vertical restent à la page. `pad` : ce qui recouvre les bords, en pixels.
 */
export function camera(element: GlobalEventHandlers & Element, options: CameraOptions): Camera {
  return new CameraView(element, options).run();
}

class CameraView {
  private readonly element: GlobalEventHandlers & Element;
  private readonly draw: (eye: Eye) => void;
  private readonly world: (() => Box | undefined) | undefined;
  private readonly min: number | (() => number);
  private readonly max: number;
  private readonly free: () => boolean;
  private readonly padding: Pad;
  private readonly onempty: ((point: Point) => boolean | void) | undefined;
  private readonly eye: Eye = { x: 0, y: 0, scale: 1 };
  private animation: number | undefined;
  private moved = false;
  private glided: boolean | undefined;
  private readonly fingers = new Map<number, Point>();
  private trace: [number, number, number][] = [];
  private tapAt = 0;
  private tapPosition: Point = [0, 0];

  constructor(element: GlobalEventHandlers & Element, options: CameraOptions) {
    this.element = element;
    this.draw = options.draw;
    this.world = options.world;
    this.min = options.min ?? ZOOM.least;
    this.max = options.max ?? ZOOM.most;
    this.free = options.free ?? (() => true);
    this.padding = options.padding ?? (() => [0, 0, 0, 0]);
    this.onempty = options.onempty;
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

  private readonly end = (event: PointerEvent): void => {
    if (!this.fingers.delete(event.pointerId) || this.fingers.size) {
      this.trace = [];

      return;
    }

    this.element.classList.remove('drag');
    const [oldest, newest] = [this.trace[0], this.trace.at(-1)];

    if (
      this.moved &&
      oldest &&
      newest &&
      newest[0] - oldest[0] > FLING.leastMs &&
      performance.now() - newest[0] < FLING.freshMs &&
      !STILL.matches
    ) {
      this.fling(newest, oldest);
    }
  };

  private fling(newest: [number, number, number], oldest: [number, number, number]): void {
    let [speedX, speedY] = [
      (newest[1] - oldest[1]) / (newest[0] - oldest[0]),
      (newest[2] - oldest[2]) / (newest[0] - oldest[0]),
    ];
    const fast = Math.hypot(speedX, speedY);

    if (fast > 2) {
      speedX *= 2 / fast;
      speedY *= 2 / fast;
    }

    let last = performance.now();

    const tick = (now: number) => {
      const elapsed = Math.min(FLING.frameMs, now - last);

      last = now;
      const factor = Math.exp(-elapsed * FLING.friction);

      this.eye.x += speedX * elapsed;
      this.eye.y += speedY * elapsed;
      speedX *= factor;
      speedY *= factor;
      this.apply();
      if (Math.hypot(speedX, speedY) > FLING.stop) this.animation = requestAnimationFrame(tick);
    };

    if (Math.hypot(speedX, speedY) > FLING.start) this.animation = requestAnimationFrame(tick);
  }

  private readonly zoom = (factor: number, centerX?: number, centerY?: number, milliseconds = 220): void => {
    const [width, viewHeight] = this.size();
    const [eventName, right, bottom, left] = this.padding();

    this.fly(
      this.at(
        factor,
        centerX ?? (width + left - right) / 2,
        centerY ?? (viewHeight + eventName - bottom) / 2,
      ),
      milliseconds,
    );
  };

  private readonly view = (box: Box, top = 1.25): Eye => {
    const [width, viewHeight] = this.size();
    const [eventName, right, bottom, left] = this.padding();
    const [roomWidth, roomHeight] = [
      Math.max(LEAST_ROOM, width - left - right),
      Math.max(LEAST_ROOM, viewHeight - eventName - bottom),
    ];
    const scale = Math.min(top, this.max, roomWidth / box[2], roomHeight / box[3]);

    return {
      scale: scale,
      x: left + (roomWidth - box[2] * scale) / 2 - box[0] * scale,
      y: eventName + (roomHeight - box[3] * scale) / 2 - box[1] * scale,
    };
  };

  private readonly fly = (to: Eye, milliseconds = 380): void => {
    this.stop();
    this.glided = true;
    if (STILL.matches || !this.element.isConnected || !this.element.clientWidth) return this.set(to);
    const from = { ...this.eye };
    const startedAt = performance.now();
    const [width, viewHeight] = this.size();
    // Le centre glisse et l'échelle suit une progression géométrique : le mouvement paraît régulier.
    const middle = (eye: Eye): Point => [
      (width / 2 - eye.x) / eye.scale,
      (viewHeight / 2 - eye.y) / eye.scale,
    ];
    const [point, otherPoint] = [middle(from), middle(to)];

    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / milliseconds);
      const eased = 1 - (1 - progress) ** EASE_POWER;
      const scale = from.scale * (to.scale / from.scale) ** eased;

      const ratio =
        Math.abs(to.scale - from.scale) < EPSILON
          ? eased
          : (1 / from.scale - 1 / scale) / (1 / from.scale - 1 / to.scale);

      Object.assign(
        this.eye,
        progress === 1
          ? to
          : {
              scale: scale,
              x: width / 2 - (point[0] + (otherPoint[0] - point[0]) * ratio) * scale,
              y: viewHeight / 2 - (point[1] + (otherPoint[1] - point[1]) * ratio) * scale,
            },
      );

      this.apply();
      if (progress < 1) this.animation = requestAnimationFrame(tick);
    };

    this.animation = requestAnimationFrame(tick);
  };

  private readonly set = (to: Partial<Eye>): void => {
    this.stop();
    Object.assign(this.eye, to);
    this.apply();
  };

  private readonly stop = (): void => cancelAnimationFrame(this.animation!);

  private readonly apply = (): void => {
    // On peut pousser la carte au bord, jamais la perdre.
    const box = this.world?.();
    const [width, viewHeight] = this.size();
    const [eventName, right, bottom, left] = this.padding();
    const middle = 70;

    if (box && width) {
      this.eye.x = Math.min(
        width - right - middle - box[0] * this.eye.scale,
        Math.max(left + middle - (box[0] + box[2]) * this.eye.scale, this.eye.x),
      );

      this.eye.y = Math.min(
        viewHeight - bottom - middle - box[1] * this.eye.scale,
        Math.max(eventName + middle - (box[1] + box[3]) * this.eye.scale, this.eye.y),
      );
    }

    this.draw(this.eye);
  };

  private onWheel(): void {
    this.element.addEventListener(
      'wheel',
      (event) => {
        if (!this.free() && !event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        this.moved = true;
        this.glided = true;
        const delta = Math.max(
          -WHEEL.most,
          Math.min(WHEEL.most, event.deltaY * (event.deltaMode ? WHEEL.line : 1)),
        );

        this.set(
          this.at(Math.exp(-delta * (event.ctrlKey ? WHEEL.pinch : WHEEL.scroll)), ...this.positionOf(event)),
        );
      },
      { passive: false },
    );
  }

  private onPress(): void {
    this.element.addEventListener('pointerdown', (event) => {
      if (event.button) return;
      this.stop();
      this.fingers.set(event.pointerId, this.positionOf(event));

      if (this.fingers.size === 1) {
        this.moved = false;
        this.trace = [[performance.now(), ...this.positionOf(event)]];
      }
    });
  }

  private onMove(): void {
    this.element.addEventListener('pointermove', (event) => {
      const point = this.fingers.get(event.pointerId);

      if (!point) return;
      const otherPoint = this.positionOf(event);

      // Sous quelques pixels, c'est un clic qui tremble : capturer le pointeur empêcherait le clic d'atteindre sa cible.
      if (
        !this.moved &&
        Math.hypot(otherPoint[0] - point[0], otherPoint[1] - point[1]) <
          (event.pointerType === 'mouse' ? TREMBLE.mouse : TREMBLE.finger)
      )
        return;

      if (!this.moved) {
        this.moved = true;
        this.glided = true;
        this.element.classList.add('drag');
        for (const id of this.fingers.keys()) this.element.setPointerCapture(id);
      }

      if (this.fingers.size === 2) {
        this.pinch(event, otherPoint, point);
      } else if (this.fingers.size === 1) {
        this.set({ x: this.eye.x + otherPoint[0] - point[0], y: this.eye.y + otherPoint[1] - point[1] });
        this.trace.push([performance.now(), ...otherPoint]);
        if (this.trace.length > TRACE_LENGTH) this.trace.shift();
      }

      this.fingers.set(event.pointerId, otherPoint);
    });
  }

  private pinch(event: PointerEvent, point: Point, otherPoint: Point): void {
    const foundPoint = [...this.fingers].find(([id]) => id !== event.pointerId)![1];

    const eye = this.at(
      Math.hypot(point[0] - foundPoint[0], point[1] - foundPoint[1]) /
        Math.max(1, Math.hypot(otherPoint[0] - foundPoint[0], otherPoint[1] - foundPoint[1])),
      (otherPoint[0] + foundPoint[0]) / 2,
      (otherPoint[1] + foundPoint[1]) / 2,
    );

    this.set({
      scale: eye.scale,
      x: eye.x + (point[0] - otherPoint[0]) / 2,
      y: eye.y + (point[1] - otherPoint[1]) / 2,
    });
    this.trace = [];
  }

  private onRelease(): void {
    for (const eventName of ['pointerup', 'pointercancel'] as const)
      this.element.addEventListener(eventName, this.end);
  }

  private onClicks(): void {
    // Un glissement n'est pas un clic.
    this.element.addEventListener(
      'click',
      (event) => {
        if (this.moved && event.detail) {
          event.stopImmediatePropagation();
          event.preventDefault();
          this.moved = false;
        }
      },
      true,
    );

    this.element.addEventListener('click', (event) => {
      const point = this.positionOf(event);

      if (!event.detail || this.onempty?.(point) === false) {
        this.tapAt = 0;

        return;
      }

      const now = performance.now();

      const twice =
        now - this.tapAt < DOUBLE_TAP.milliseconds &&
        Math.hypot(point[0] - this.tapPosition[0], point[1] - this.tapPosition[1]) < DOUBLE_TAP.distance;

      this.tapAt = twice ? 0 : now;
      this.tapPosition = point;
      if (twice) this.zoom(event.shiftKey ? 0.5 : 2, ...point, DOUBLE_TAP.fly);
    });
  }

  private onKeys(): void {
    this.element.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.target !== this.element) return;

      const point = (
        {
          ArrowLeft: [KEY.move, 0],
          ArrowRight: [-KEY.move, 0],
          ArrowUp: [0, KEY.move],
          ArrowDown: [0, -KEY.move],
        } as Record<string, Point | undefined>
      )[event.key];

      if (point)
        this.fly(
          { scale: this.eye.scale, x: this.eye.x + point[0], y: this.eye.y + point[1] },
          KEY.milliseconds,
        );
      else if (event.key === '+' || event.key === '=') this.zoom(ZOOM.step);
      else if (event.key === '-') this.zoom(1 / ZOOM.step);
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }

  private size(): Point {
    return [this.element.clientWidth, this.element.clientHeight];
  }

  private low(): number {
    return typeof this.min === 'function' ? this.min() : this.min;
  }

  private at(factor: number, centerX: number, centerY: number): Eye {
    const scale = Math.min(this.max, Math.max(this.low(), this.eye.scale * factor));

    return {
      scale: scale,
      x: centerX - ((centerX - this.eye.x) * scale) / this.eye.scale,
      y: centerY - ((centerY - this.eye.y) * scale) / this.eye.scale,
    };
  }

  private positionOf(event: MouseEvent): Point {
    const rectangle = this.element.getBoundingClientRect();

    return [event.clientX - rectangle.left, event.clientY - rectangle.top];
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
  element: HTMLElement,
  options: { at?: Stage; onchange?: () => void; onclose?: () => void } = {},
): Drawer {
  return new DrawerPanel(element, options).run();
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

  constructor(
    element: HTMLElement,
    options: { at?: Stage; onchange?: () => void; onclose?: () => void } = {},
  ) {
    this.element = element;
    this.options = options;
    this.onchange = this.options.onchange;
    this.onclose = this.options.onclose;
    this.stage = this.options.at ?? 'aperçu';
  }

  run(): Drawer {
    this.knob = html('button.poignee', {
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
    const { speed: speed } = this.grab;

    this.grab = undefined;
    this.element.classList.remove('glisse');
    if (!this.slid) return;
    const heights = this.heights();
    const aim = this.height + speed * SPEED.throw;

    if (this.onclose && aim < heights.moitié * PANEL.close) return this.onclose();
    const keys: Stage[] = this.onclose ? ['moitié', 'plein'] : ['aperçu', 'moitié', 'plein'];

    this.to(
      keys.sort((first, second) => Math.abs(heights[first] - aim) - Math.abs(heights[second] - aim))[0],
    );
  };

  private readonly to = (stage: Stage): void => {
    this.stage = stage;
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
  private scrolls(event: PointerEvent, delta: number): boolean {
    return (
      this.stage === 'plein' &&
      (this.element.scrollTop > 0 || delta > 0) &&
      !(event.target as Element).closest('.poignee')
    );
  }

  private onGrab(): void {
    this.element.addEventListener('scroll', this.reach, { passive: true });

    this.element.addEventListener('pointerdown', (event) => {
      if (
        !PHONE.matches ||
        event.button ||
        (event.target as Element).closest('input,textarea,select,.diagram,.segs')
      )
        return;

      this.grab = {
        id: event.pointerId,
        y: event.clientY,
        height: this.height,
        time: performance.now(),
        last: event.clientY,
        speed: 0,
      };

      this.slid = false;
    });

    this.element.addEventListener('pointermove', (event) => {
      if (!this.grab || this.grab.id !== event.pointerId) return;
      const delta = this.grab.y - event.clientY;

      if (!this.slid) {
        if (Math.abs(delta) < TREMBLE.finger) return;

        if (this.scrolls(event, delta)) {
          this.grab = undefined;

          return;
        }

        this.slid = true;
        this.element.setPointerCapture(event.pointerId);
        this.element.classList.add('glisse');
      }

      const now = performance.now();

      this.grab.speed =
        SPEED.last * ((this.grab.last - event.clientY) / Math.max(1, now - this.grab.time)) +
        SPEED.before * this.grab.speed;

      this.grab.last = event.clientY;
      this.grab.time = now;
      this.put(Math.max(PANEL.least, Math.min(this.room() - PANEL.top, this.grab.height + delta)));
    });
  }

  private onRelease(): void {
    this.element.addEventListener('pointerup', this.drop);

    this.element.addEventListener('pointercancel', this.drop);

    this.element.addEventListener(
      'click',
      (event) => {
        if (this.slid) {
          this.slid = false;
          event.stopPropagation();
          event.preventDefault();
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
    const rank = this.room();
    const top = this.element.querySelector<HTMLElement>('[data-apercu]');

    const peek = top
      ? Math.min(rank * PANEL.mostPeek, top.offsetTop + top.offsetHeight + PANEL.air)
      : rank * PANEL.peek;

    return { aperçu: peek, moitié: Math.max(peek, rank * PANEL.half), plein: rank - PANEL.top };
  }

  private put(height: number): void {
    this.height = height;
    this.element.style.height = `${height}px`;
  }
}
