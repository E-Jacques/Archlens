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
  /** Quelqu'un ou quelque chose l'a déjà déplacée. */ readonly used: boolean;
}

/**
 * Caméra d'une surface : un point du monde (u, v) s'affiche en (u × k + x, v × k + y).
 * `draw` reçoit la vue. `world` rend l'étendue à ne pas perdre de vue. `free` à faux : la surface vit dans une page qui défile,
 * la molette seule et le doigt vertical restent à la page. `pad` : ce qui recouvre les bords, en pixels.
 */
export function camera(
  el: GlobalEventHandlers & Element,
  { draw, world, min = 0.02, max = 4, free = () => true, pad = () => [0, 0, 0, 0], onempty }: CameraOptions,
): Camera {
  const v: Eye = { x: 0, y: 0, k: 1 };
  let anim: number;
  let moved = false;
  let glided: boolean | undefined;
  const size = (): Point => [el.clientWidth, el.clientHeight];

  const apply = () => {
    // On peut pousser la carte au bord, jamais la perdre.
    const b = world?.();
    const [w, hh] = size();
    const [t, r, bo, l] = pad();
    const m = 70;

    if (b && w) {
      v.x = Math.min(w - r - m - b[0] * v.k, Math.max(l + m - (b[0] + b[2]) * v.k, v.x));
      v.y = Math.min(hh - bo - m - b[1] * v.k, Math.max(t + m - (b[1] + b[3]) * v.k, v.y));
    }

    draw(v);
  };

  const stop = () => cancelAnimationFrame(anim);
  const low = () => (typeof min === 'function' ? min() : min);

  const at = (f: number, cx: number, cy: number): Eye => {
    const k = Math.min(max, Math.max(low(), v.k * f));

    return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
  };

  const set = (to: Partial<Eye>) => {
    stop();
    Object.assign(v, to);
    apply();
  };

  const fly = (to: Eye, ms = 380) => {
    stop();
    glided = true;
    if (STILL.matches || !el.isConnected || !el.clientWidth) return set(to);
    const from = { ...v };
    const t0 = performance.now();
    const [w, hh] = size();
    // Le centre glisse et l'échelle suit une progression géométrique : le mouvement paraît régulier.
    const mid = (c: Eye): Point => [(w / 2 - c.x) / c.k, (hh / 2 - c.y) / c.k];
    const [a, b] = [mid(from), mid(to)];

    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - p) ** 3;
      const k = from.k * (to.k / from.k) ** e;
      const q = Math.abs(to.k - from.k) < 1e-6 ? e : (1 / from.k - 1 / k) / (1 / from.k - 1 / to.k);

      Object.assign(
        v,
        p === 1
          ? to
          : { k, x: w / 2 - (a[0] + (b[0] - a[0]) * q) * k, y: hh / 2 - (a[1] + (b[1] - a[1]) * q) * k },
      );

      apply();
      if (p < 1) anim = requestAnimationFrame(tick);
    };

    anim = requestAnimationFrame(tick);
  };

  const view = (b: Box, top = 1.25): Eye => {
    const [w, hh] = size();
    const [t, r, bo, l] = pad();
    const [iw, ih] = [Math.max(80, w - l - r), Math.max(80, hh - t - bo)];
    const k = Math.min(top, max, iw / b[2], ih / b[3]);

    return { k, x: l + (iw - b[2] * k) / 2 - b[0] * k, y: t + (ih - b[3] * k) / 2 - b[1] * k };
  };

  const zoom = (f: number, cx?: number, cy?: number, ms = 220) => {
    const [w, hh] = size();
    const [t, r, bo, l] = pad();

    fly(at(f, cx ?? (w + l - r) / 2, cy ?? (hh + t - bo) / 2), ms);
  };

  const fingers = new Map<number, Point>();
  let trace: [number, number, number][] = [];
  let tapAt = 0;
  let tapPos: Point = [0, 0];

  const pos = (e: MouseEvent): Point => {
    const r = el.getBoundingClientRect();

    return [e.clientX - r.left, e.clientY - r.top];
  };

  el.addEventListener(
    'wheel',
    (e) => {
      if (!free() && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      moved = true;
      glided = true;
      const d = Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 30 : 1)));

      set(at(Math.exp(-d * (e.ctrlKey ? 0.01 : 0.0022)), ...pos(e)));
    },
    { passive: false },
  );

  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    stop();
    fingers.set(e.pointerId, pos(e));

    if (fingers.size === 1) {
      moved = false;
      trace = [[performance.now(), ...pos(e)]];
    }
  });

  el.addEventListener('pointermove', (e) => {
    const p = fingers.get(e.pointerId);

    if (!p) return;
    const q = pos(e);

    // Sous quelques pixels, c'est un clic qui tremble : capturer le pointeur empêcherait le clic d'atteindre sa cible.
    if (!moved && Math.hypot(q[0] - p[0], q[1] - p[1]) < (e.pointerType === 'mouse' ? 4 : 8)) return;

    if (!moved) {
      moved = true;
      glided = true;
      el.classList.add('drag');
      for (const id of fingers.keys()) el.setPointerCapture(id);
    }

    if (fingers.size === 2) {
      const o = [...fingers].find(([id]) => id !== e.pointerId)![1];

      const c = at(
        Math.hypot(q[0] - o[0], q[1] - o[1]) / Math.max(1, Math.hypot(p[0] - o[0], p[1] - o[1])),
        (p[0] + o[0]) / 2,
        (p[1] + o[1]) / 2,
      );

      set({ k: c.k, x: c.x + (q[0] - p[0]) / 2, y: c.y + (q[1] - p[1]) / 2 });
      trace = [];
    } else if (fingers.size === 1) {
      set({ x: v.x + q[0] - p[0], y: v.y + q[1] - p[1] });
      trace.push([performance.now(), ...q]);
      if (trace.length > 6) trace.shift();
    }

    fingers.set(e.pointerId, q);
  });

  const end = (e: PointerEvent) => {
    if (!fingers.delete(e.pointerId) || fingers.size) {
      trace = [];

      return;
    }

    el.classList.remove('drag');
    const [a, b] = [trace[0], trace.at(-1)];

    if (moved && a && b && b[0] - a[0] > 10 && performance.now() - b[0] < 60 && !STILL.matches) {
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

        v.x += vx * dt;
        v.y += vy * dt;
        vx *= f;
        vy *= f;
        apply();
        if (Math.hypot(vx, vy) > 0.03) anim = requestAnimationFrame(tick);
      };

      if (Math.hypot(vx, vy) > 0.15) anim = requestAnimationFrame(tick);
    }
  };

  for (const t of ['pointerup', 'pointercancel'] as const) el.addEventListener(t, end);

  // Un glissement n'est pas un clic.
  el.addEventListener(
    'click',
    (e) => {
      if (moved && e.detail) {
        e.stopImmediatePropagation();
        e.preventDefault();
        moved = false;
      }
    },
    true,
  );

  el.addEventListener('click', (e) => {
    const p = pos(e);

    if (!e.detail || onempty?.(p) === false) {
      tapAt = 0;

      return;
    }

    const now = performance.now();
    const twice = now - tapAt < 320 && Math.hypot(p[0] - tapPos[0], p[1] - tapPos[1]) < 30;

    tapAt = twice ? 0 : now;
    tapPos = p;
    if (twice) zoom(e.shiftKey ? 0.5 : 2, ...p, 280);
  });

  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target !== el) return;

    const s = (
      { ArrowLeft: [90, 0], ArrowRight: [-90, 0], ArrowUp: [0, 90], ArrowDown: [0, -90] } as Record<
        string,
        Point | undefined
      >
    )[e.key];

    if (s) fly({ k: v.k, x: v.x + s[0], y: v.y + s[1] }, 160);
    else if (e.key === '+' || e.key === '=') zoom(1.4);
    else if (e.key === '-') zoom(1 / 1.4);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  return {
    v,
    set,
    fly,
    zoom,
    view,
    stop,
    apply,
    get used() {
      return !!glided;
    },
  };
}

export const PHONE = matchMedia('(max-width:760px)');
export type Stage = 'aperçu' | 'moitié' | 'plein';
export interface Drawer {
  knob: HTMLElement;
  to(stage: Stage): void;
  settle(): void;
  readonly stage: Stage;
  cover(): number;
}

/**
 * Panneau qui monte du bas de l'écran sur un téléphone. Il s'arrête à trois hauteurs : aperçu, moitié, presque tout.
 * Sur un grand écran, il ne fait rien : le même élément est un panneau latéral.
 */
export function drawer(
  el: HTMLElement,
  { at = 'aperçu', onchange, onclose }: { at?: Stage; onchange?: () => void; onclose?: () => void } = {},
): Drawer {
  let stage = at;
  let height = 0;
  let grab: { id: number; y: number; h: number; t: number; last: number; v: number } | undefined;
  let slid = false;

  const room = () =>
    el.offsetParent?.clientHeight || innerHeight - (parseFloat(getComputedStyle(el).bottom) || 0);

  const heights = (): Record<Stage, number> => {
    const r = room();
    const top = el.querySelector<HTMLElement>('[data-apercu]');
    const peek = top ? Math.min(r * 0.45, top.offsetTop + top.offsetHeight + 14) : r * 0.32;

    return { aperçu: peek, moitié: Math.max(peek, r * 0.52), plein: r - 10 };
  };

  const put = (px: number) => {
    height = px;
    el.style.height = `${px}px`;
  };

  const reach = () => {
    el.style.touchAction = stage !== 'plein' ? 'none' : el.scrollTop <= 0 ? 'pan-down' : 'pan-y';
  };

  const settle = () => {
    if (!PHONE.matches) {
      el.style.height = el.style.touchAction = '';
      el.classList.remove('leve');

      return;
    }

    el.classList.add('leve');
    if (stage !== 'plein') el.scrollTop = 0;
    put(heights()[stage]);
    el.dataset.at = stage;
    knob.setAttribute('aria-expanded', String(stage === 'plein'));
    reach();
  };

  const to = (s: Stage) => {
    stage = s;
    settle();
    onchange?.();
  };

  const knob = h('button.poignee', {
    ariaLabel: 'Agrandir ou réduire le panneau',
    onclick: () =>
      to(stage === 'plein' ? (onclose ? 'moitié' : 'aperçu') : stage === 'moitié' ? 'plein' : 'moitié'),
  });

  el.addEventListener('scroll', reach, { passive: true });

  el.addEventListener('pointerdown', (e) => {
    if (!PHONE.matches || e.button || (e.target as Element).closest('input,textarea,select,.diagram,.segs'))
      return;
    grab = { id: e.pointerId, y: e.clientY, h: height, t: performance.now(), last: e.clientY, v: 0 };
    slid = false;
  });

  el.addEventListener('pointermove', (e) => {
    if (!grab || grab.id !== e.pointerId) return;
    const d = grab.y - e.clientY;

    if (!slid) {
      if (Math.abs(d) < 8) return;

      if (stage === 'plein' && (el.scrollTop > 0 || d > 0) && !(e.target as Element).closest('.poignee')) {
        grab = undefined;

        return;
      }

      slid = true;
      el.setPointerCapture(e.pointerId);
      el.classList.add('glisse');
    }

    const now = performance.now();

    grab.v = 0.6 * ((grab.last - e.clientY) / Math.max(1, now - grab.t)) + 0.4 * grab.v;
    grab.last = e.clientY;
    grab.t = now;
    put(Math.max(40, Math.min(room() - 10, grab.h + d)));
  });

  const drop = () => {
    if (!grab) return;
    const { v } = grab;

    grab = undefined;
    el.classList.remove('glisse');
    if (!slid) return;
    const hs = heights();
    const aim = height + v * 90;

    if (onclose && aim < hs.moitié * 0.55) return onclose();
    const keys: Stage[] = onclose ? ['moitié', 'plein'] : ['aperçu', 'moitié', 'plein'];

    to(keys.sort((a, b) => Math.abs(hs[a] - aim) - Math.abs(hs[b] - aim))[0]);
  };

  el.addEventListener('pointerup', drop);
  el.addEventListener('pointercancel', drop);

  el.addEventListener(
    'click',
    (e) => {
      if (slid) {
        slid = false;
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );

  new ResizeObserver(() => {
    if (!grab && !el.hidden) settle();
  }).observe(document.documentElement);

  return {
    knob,
    to,
    settle,
    get stage() {
      return stage;
    },
    /** Hauteur de carte que le panneau cache. */ cover: () =>
      PHONE.matches && !el.hidden ? Math.min(height, room() * 0.55) : 0,
  };
}
