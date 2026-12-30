// Diagrammes Mermaid explorables.
import type { Mermaid } from 'mermaid';
import { copy, isDark, save } from '../lib/actions.ts';
import { h } from '../lib/dom.ts';
import { camera } from '../lib/nav.ts';

const STATUS_CLASS = /classDef (ajoute|retire|canal|externe) fill:#\w+,stroke:#\w+,color:#\w+/g;
const ADDED_STROKE = /stroke:#1a7f37/g;
const REMOVED_STROKE = /stroke:#cf222e/g;
const PROJECT_PREFIX = /^p:/;
const EDGE_ID_PREFIX = /^(L|id)_/;
const EDGE_ID_SUFFIX = /_\d+$/;

/** Chargé à part, avant la page. */
declare const mermaid: Mermaid;
export { isDark };
export const css = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function initMermaid(): void {
  const [ink, soft, slab, panel, bg, box] = ['--ink', '--soft', '--slab', '--panel', '--bg', '--box'].map(
    css,
  );

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    maxTextSize: 500000,
    maxEdges: 3000,
    themeVariables: {
      darkMode: isDark(),
      background: panel,
      fontFamily: css('--sans'),
      fontSize: '17px',
      primaryColor: box,
      primaryBorderColor: ink,
      primaryTextColor: ink,
      lineColor: ink,
      textColor: ink,
      secondaryColor: slab,
      tertiaryColor: slab,
      tertiaryBorderColor: slab,
      tertiaryTextColor: ink,
      clusterBkg: slab,
      clusterBorder: slab,
      titleColor: ink,
      edgeLabelBackground: panel,
      classText: ink,
      actorBkg: box,
      actorBorder: ink,
      actorTextColor: ink,
      actorLineColor: soft,
      signalColor: ink,
      signalTextColor: ink,
      noteBkgColor: slab,
      noteTextColor: ink,
      noteBorderColor: bg,
      strokeWidth: '1.6px',
    },
    flowchart: { useMaxWidth: false, nodeSpacing: 30, rankSpacing: 46, wrappingWidth: 320, padding: 12 },
    class: { useMaxWidth: false, hideEmptyMembersBox: true },
    sequence: { useMaxWidth: false },
  });
}

/** Les couleurs écrites dans l'export Mermaid visent un fond clair : on les adapte à l'écran seulement. */
export function skin(src: string): string {
  const pal: Record<string, [string, string]> = {
    ajoute: ['--slab', '--ink'],
    retire: ['--box', '--mal'],
    canal: ['--box', '--msg'],
    externe: ['--slab', '--soft'],
  };

  return src
    .replace(
      STATUS_CLASS,
      (_, k: string) => `classDef ${k} fill:${css(pal[k][0])},stroke:${css(pal[k][1])},color:${css('--ink')}`,
    )
    .replace(ADDED_STROKE, `stroke:${css('--ink')}`)
    .replace(REMOVED_STROKE, `stroke:${css('--mal')}`);
}

let seq = 0;
let queue: Promise<void> = Promise.resolve();

export interface DiagramResult {
  svg?: SVGSVGElement;
  nodes?: number;
  edges?: number;
  error?: Error;
}
export interface DiagramOptions {
  name?: string;
  targets?: Record<string, string>;
  onpick?: (id: string) => void;
  lit?: string[];
  around?: boolean;
  zoomLit?: boolean;
  max?: number;
  legend?: Node;
  decorate?: (el: Element, a: string, b?: string) => void;
  onresult?: (r: DiagramResult) => void;
}
export type DiagramBox = HTMLDivElement & {
  /** Quitte le plein écran. */ shrink(): void;
  light(keys?: string[]): void;
};

/**
 * Diagramme explorable. `targets` : identifiant Mermaid → module, package ou type ; ces nœuds deviennent cliquables.
 * `lit` : clés à mettre en avant (le reste s'estompe) ; avec `around`, leurs voisines aussi. `decorate` : reçoit chaque nœud et chaque lien dessiné.
 */
export function diagram(
  src: string,
  {
    name = 'diagramme',
    targets,
    onpick,
    lit,
    around,
    max = 560,
    legend,
    zoomLit,
    decorate,
    onresult,
  }: DiagramOptions = {},
): DiagramBox {
  const box = h('div.diagram') as DiagramBox;
  const view = h('div.view', { tabindex: '0' }, h('div.skeleton', 'Dessin du diagramme…'));
  let svg: SVGSVGElement | undefined;
  let held = lit;
  let nodes: { el: SVGElement; id: string }[] = [];
  let edges: { a: string; b: string; els: SVGElement[] }[] = [];
  const whole = () => box.classList.contains('plein');
  // Un clic dans le dessin lui donne la molette, jusqu'à ce que la souris en sorte.
  let held2 = false;

  const hold = (on: boolean) => {
    held2 = on;
    view.classList.toggle('actif', on);

    hint.textContent = on
      ? 'La molette zoome dans le schéma'
      : 'Cliquez dans le schéma pour zoomer à la molette';
  };

  view.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') hold(true);
  });

  view.addEventListener('pointerleave', () => hold(false));

  view.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && held2) {
      e.stopPropagation();
      hold(false);
    }
  });

  const hint = h('span.consigne', 'Cliquez dans le schéma pour zoomer à la molette');

  const cam = camera(view, {
    draw: ({ x, y, k }) => {
      if (svg) svg.style.transform = `translate(${x}px,${y}px) scale(${k})`;
    },
    world: () => {
      const b = svg?.viewBox.baseVal;

      return b && [0, 0, b.width, b.height];
    },
    min: 0.05,
    max: 6,
    free: () => whole() || held2,
    onempty: (p) => {
      const r = view.getBoundingClientRect();

      return !document.elementFromPoint(p[0] + r.left, p[1] + r.top)?.closest('.pick');
    },
  });

  const place = (bx: number, by: number, bw: number, bh: number, top: number) =>
    cam.set(cam.view([bx, by, bw, bh], top));

  /** Sur un petit écran, tout montrer rendrait le texte illisible : on ouvre à une taille lisible, à parcourir du doigt. */
  const small = () => (!whole() && view.clientWidth < 600 ? 0.62 : 0);

  const begin = () => {
    fit();

    if (svg && cam.v.k < small()) {
      const k = small();

      cam.set({ k, x: 8, y: Math.max(8, (view.clientHeight - svg.viewBox.baseVal.height * k) / 2) });
    }
  };

  const fit = () => {
    if (!svg) return;
    const b = svg.viewBox.baseVal;

    place(0, 0, b.width, b.height, 1.25);
  };

  // Ce qui touche aux nœuds retenus reste net, le reste s'estompe.
  const focus = (ids?: Set<string>, only?: boolean) => {
    if (!svg) return;
    svg.classList.toggle('focus', !!ids);

    if (!ids) {
      svg.querySelectorAll('.lit').forEach((e) => e.classList.remove('lit'));

      return;
    }

    const near = new Set(ids);

    for (const e of edges) {
      const on = only && ids.size > 1 ? ids.has(e.a) && ids.has(e.b) : ids.has(e.a) || ids.has(e.b);

      e.els.forEach((x) => x.classList.toggle('lit', on));
      if (on && !only) near.add(e.a).add(e.b);
    }

    for (const m of nodes) {
      m.el.classList.toggle('lit', near.has(m.id));
      m.el.classList.toggle('main', ids.has(m.id));
    }
  };

  const idsOf = (keys: string[]) => {
    const s = new Set(
      nodes.filter((m) => keys.includes(targets?.[m.id]?.replace(PROJECT_PREFIX, '')!)).map((m) => m.id),
    );

    return s.size ? s : undefined;
  };

  // Dans un panneau étroit, on cadre sur ce dont on parle plutôt que sur la carte entière.
  const fitLit = () => {
    const ids = zoomLit && held && idsOf(held);

    if (!ids || ids.size === nodes.length) return begin();
    fit();
    const o = svg!.getBoundingClientRect();

    const rs = nodes
      .filter((m) => (around ? m.el.classList.contains('lit') : ids.has(m.id)))
      .map((m) => m.el.getBoundingClientRect());

    const [l, t] = [Math.min(...rs.map((r) => r.left)), Math.min(...rs.map((r) => r.top))];
    const [w, q] = [Math.max(...rs.map((r) => r.right)) - l, Math.max(...rs.map((r) => r.bottom)) - t];
    const f = cam.v.k;
    const m = 70;

    place((l - o.left) / f - m, (t - o.top) / f - m, w / f + 2 * m, q / f + 2 * m, 1.25);
  };

  const rest = () => focus(held && idsOf(held), !around);

  const real = (id: string) => targets?.[id]?.replace(PROJECT_PREFIX, '');

  const wire = () => {
    nodes = [...svg!.querySelectorAll<SVGElement>('.node')].map((el) => ({ el, id: el.dataset.id ?? '' }));
    const known = new Set(nodes.map((m) => m.id));
    const at = new Map<string, SVGElement[]>();

    svg!.querySelectorAll<SVGElement>('.edge[data-id], .edgeLabel[data-id]').forEach((el) => {
      const id = el.dataset.id!;

      (at.get(id) ?? at.set(id, []).get(id)!).push(el);
    });

    edges = [...at]
      .map(([id, els]) => {
        const mid = id.replace(EDGE_ID_PREFIX, '').replace(EDGE_ID_SUFFIX, '');
        const a = [...known].find((c) => mid.startsWith(c + '_') && known.has(mid.slice(c.length + 1)));

        return a && { a, b: mid.slice(a.length + 1), els };
      })
      .filter(Boolean) as typeof edges;

    if (decorate) {
      nodes.forEach((m) => real(m.id) && decorate(m.el, real(m.id)!));
      edges.forEach((e) => e.els.forEach((el) => decorate(el, real(e.a)!, real(e.b))));
    }

    for (const m of nodes) {
      const key = targets?.[m.id];

      m.el.addEventListener('mouseenter', () => focus(new Set([m.id])));
      m.el.addEventListener('mouseleave', rest);
      if (!key || !onpick || key.startsWith('c:') || key.startsWith('x:')) continue;
      m.el.classList.add('pick');
      m.el.dataset.cible = key.startsWith('p:') ? key : `t:${key}`;
      m.el.setAttribute('tabindex', '0');
      m.el.setAttribute('role', 'button');

      m.el.addEventListener('click', () => {
        onpick(key.replace(PROJECT_PREFIX, ''));
      });

      m.el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onpick(key.replace(PROJECT_PREFIX, ''));
        }
      });

      m.el.addEventListener('focus', () => focus(new Set([m.id])));
      m.el.addEventListener('blur', rest);
    }
  };

  const spread = (on: boolean) => {
    box.classList.toggle('plein', on);
    full.textContent = on ? 'Quitter le plein écran' : 'Plein écran';
    document.body.classList.toggle('fige', on);
    requestAnimationFrame(() => requestAnimationFrame(on ? fit : fitLit));
  };

  const full = h('button.btn', { onclick: () => spread(!whole()) }, 'Plein écran');

  box.shrink = () => spread(false);

  const more: HTMLDetailsElement = h(
    'details.menu',
    h('summary.btn', 'Exporter'),
    h(
      'div.menu-list',
      h(
        'button',
        {
          onclick: () => {
            more.open = false;
            copy(src, 'Source Mermaid copiée');
          },
        },
        'Copier la source Mermaid',
      ),
      h(
        'button',
        {
          onclick: () => {
            more.open = false;
            save(`${name}.mmd`, src);
          },
        },
        'Télécharger en .mmd',
      ),
      h(
        'button',
        {
          onclick: () => {
            more.open = false;

            if (svg) {
              const c = svg.cloneNode(true) as SVGSVGElement;

              c.style.transform = '';
              save(`${name}.svg`, new XMLSerializer().serializeToString(c), 'image/svg+xml');
            }
          },
        },
        'Télécharger en .svg',
      ),
    ),
  );

  box.append(
    view,
    h(
      'div.bar',
      legend,
      hint,
      h('span.grow'),
      h('button.btn', { onclick: () => cam.zoom(0.8), ariaLabel: 'Réduire' }, '−'),
      h('button.btn', { onclick: () => cam.zoom(1.25), ariaLabel: 'Agrandir' }, '+'),
      h('button.btn', { onclick: () => fit() }, 'Ajuster'),
      full,
      more,
    ),
  );

  // Mermaid ne supporte pas les rendus concurrents : on les met en file, et seulement une fois visibles.
  const draw = () => {
    queue = queue.then(async () => {
      if (!box.isConnected) return;
      const id = `m${++seq}`;

      try {
        const out = await mermaid.render(id, skin(src));

        view.innerHTML = out.svg;
        svg = view.querySelector('svg')!;
        const b = svg.viewBox.baseVal;

        // Certains diagrammes ont une origine négative : on ramène le cadre à (0,0) côté affichage.
        svg.setAttribute('width', String(b.width));
        svg.setAttribute('height', String(b.height));
        view.style.height = `${Math.min(max, Math.max(170, b.height * Math.max(small(), Math.min(1.25, view.clientWidth / b.width)) + 32))}px`;
        wire();
        rest();
        fitLit();
        onresult?.({ svg, nodes: nodes.length, edges: edges.length });
      } catch (e) {
        if (onresult) {
          onresult({ error: e as Error });
          document.getElementById('d' + id)?.remove();
          view.replaceChildren();

          return;
        }

        document.getElementById('d' + id)?.remove();
        view.style.height = 'auto';

        view.replaceChildren(
          h('div.err', h('strong', 'Ce diagramme ne se lit pas.'), h('pre', (e as Error).message)),
        );
      }
    });
  };

  new IntersectionObserver((es, o) => {
    if (es.some((e) => e.isIntersecting)) {
      o.disconnect();
      draw();
    }
  }).observe(box);

  let was = 0;

  new ResizeObserver(() => {
    if (view.clientWidth !== was || whole()) fitLit();
    was = view.clientWidth;
  }).observe(view);

  box.light = (keys) => {
    held = keys;
    rest();
  };

  return box;
}
