// Diagrammes Mermaid explorables.
import type { Mermaid } from 'mermaid';
import { copy, isDark, save } from '../lib/actions.ts';
import { h } from '../lib/dom.ts';
import { camera, type Camera } from '../lib/nav.ts';

const HEIGHT = { least: 170, most: 560, margins: 32 };
const ZOOM = { most: 1.25, step: 1.25, smallScreen: 0.62 };
/** Largeur sous laquelle un diagramme entier ne se lirait plus. */
const NARROW = 600;
const LEAST_TOP = 8;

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

/** Les couleurs de la page, sous les noms que Mermaid attend. */
function themeVariables() {
  const [ink, soft, slab, panel, bg, box] = ['--ink', '--soft', '--slab', '--panel', '--bg', '--box'].map(
    css,
  );

  return {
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
  };
}

export function initMermaid(): void {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    maxTextSize: 500000,
    maxEdges: 3000,
    themeVariables: themeVariables(),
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
/** Un lien dessiné : ses deux bouts et les éléments SVG qui le montrent. */
interface DrawnEdge {
  from: string;
  to: string;
  elements: SVGElement[];
}

export type DiagramBox = HTMLDivElement & {
  /** Quitte le plein écran. */ shrink(): void;
  light(keys?: string[]): void;
};

/**
 * Diagramme explorable. `targets` : identifiant Mermaid → module, package ou type ; ces nœuds deviennent cliquables.
 * `lit` : clés à mettre en avant (le reste s'estompe) ; avec `around`, leurs voisines aussi. `decorate` : reçoit chaque nœud et chaque lien dessiné.
 */
export function diagram(src: string, o: DiagramOptions = {}): DiagramBox {
  return new DiagramView(src, o).run();
}

class DiagramView {
  private readonly source: string;
  private readonly options: DiagramOptions;
  private readonly name: string;
  private readonly targets: Record<string, string> | undefined;
  private readonly onpick: ((id: string) => void) | undefined;
  private readonly around: boolean | undefined;
  private readonly max: number;
  private readonly legend: Node | undefined;
  private readonly zoomLit: boolean | undefined;
  private readonly decorate: ((el: Element, a: string, b?: string) => void) | undefined;
  private readonly onresult: ((r: DiagramResult) => void) | undefined;
  private readonly box = h('div.diagram') as DiagramBox;
  private readonly view = h('div.view', { tabindex: '0' }, h('div.skeleton', 'Dessin du diagramme…'));
  private svg: SVGSVGElement | undefined;
  private held!: string[] | undefined;
  private nodes: { element: SVGElement; id: string }[] = [];
  private edges: DrawnEdge[] = [];
  // Un clic dans le dessin lui donne la molette, jusqu'à ce que la souris en sorte.
  private held2 = false;
  private readonly hint = h('span.consigne', 'Cliquez dans le schéma pour zoomer à la molette');
  private camera!: Camera;
  private full!: HTMLButtonElement;
  private more!: HTMLDetailsElement;

  constructor(src: string, o: DiagramOptions = {}) {
    this.source = src;
    this.options = o;
    this.name = this.options.name ?? 'diagramme';
    this.targets = this.options.targets;
    this.onpick = this.options.onpick;
    this.around = this.options.around;
    this.max = this.options.max ?? HEIGHT.most;
    this.legend = this.options.legend;
    this.zoomLit = this.options.zoomLit;
    this.decorate = this.options.decorate;
    this.onresult = this.options.onresult;
  }

  run(): DiagramBox {
    const lit = this.options.lit;

    this.held = lit;

    this.catchWheel();

    this.camera = camera(this.view, {
      draw: ({ x, y, scale: k }) => {
        if (this.svg) this.svg.style.transform = `translate(${x}px,${y}px) scale(${k})`;
      },
      world: () => {
        const b = this.svg?.viewBox.baseVal;

        return b && [0, 0, b.width, b.height];
      },
      min: 0.05,
      max: 6,
      free: () => this.whole() || this.held2,
      onempty: (p) => {
        const r = this.view.getBoundingClientRect();

        return !document.elementFromPoint(p[0] + r.left, p[1] + r.top)?.closest('.pick');
      },
    });

    this.full = h('button.btn', { onclick: () => this.spread(!this.whole()) }, 'Plein écran');

    this.box.shrink = () => this.spread(false);

    this.more = h(
      'details.menu',
      h('summary.btn', 'Exporter'),
      h(
        'div.menu-list',
        this.item('Copier la source Mermaid', () => copy(this.source, 'Source Mermaid copiée')),
        this.item('Télécharger en .mmd', () => save(`${this.name}.mmd`, this.source)),
        this.item('Télécharger en .svg', () => this.saveSvg()),
      ),
    );

    this.addBar();
    this.observe();

    this.box.light = (keys) => {
      this.held = keys;
      this.rest();
    };

    return this.box;
  }

  private readonly rest = (): void => this.focus(this.held && this.idsOf(this.held), !this.around);

  // Dans un panneau étroit, on cadre sur ce dont on parle plutôt que sur la carte entière.
  private readonly fitLit = (): void => {
    const ids = this.zoomLit && this.held && this.idsOf(this.held);

    if (!ids || ids.size === this.nodes.length) return this.begin();
    this.fit();
    const o = this.svg!.getBoundingClientRect();

    const rs = this.nodes
      .filter((m) => (this.around ? m.element.classList.contains('lit') : ids.has(m.id)))
      .map((m) => m.element.getBoundingClientRect());

    const [l, t] = [Math.min(...rs.map((r) => r.left)), Math.min(...rs.map((r) => r.top))];
    const [w, q] = [Math.max(...rs.map((r) => r.right)) - l, Math.max(...rs.map((r) => r.bottom)) - t];
    const f = this.camera.eye.scale;
    const m = 70;

    this.place((l - o.left) / f - m, (t - o.top) / f - m, w / f + 2 * m, q / f + 2 * m, ZOOM.most);
  };

  private readonly fit = (): void => {
    if (!this.svg) return;
    const b = this.svg.viewBox.baseVal;

    this.place(0, 0, b.width, b.height, ZOOM.most);
  };

  private catchWheel(): void {
    this.view.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') this.hold(true);
    });

    this.view.addEventListener('pointerleave', () => this.hold(false));

    this.view.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.held2) {
        e.stopPropagation();
        this.hold(false);
      }
    });
  }

  private addBar(): void {
    this.box.append(
      this.view,
      h(
        'div.bar',
        this.legend,
        this.hint,
        h('span.grow'),
        h('button.btn', { onclick: () => this.camera.zoom(1 / ZOOM.step), ariaLabel: 'Réduire' }, '−'),
        h('button.btn', { onclick: () => this.camera.zoom(ZOOM.step), ariaLabel: 'Agrandir' }, '+'),
        h('button.btn', { onclick: () => this.fit() }, 'Ajuster'),
        this.full,
        this.more,
      ),
    );
  }

  private observe(): void {
    new IntersectionObserver((es, o) => {
      if (es.some((e) => e.isIntersecting)) {
        o.disconnect();
        this.draw();
      }
    }).observe(this.box);

    let was = 0;

    new ResizeObserver(() => {
      if (this.view.clientWidth !== was || this.whole()) this.fitLit();
      was = this.view.clientWidth;
    }).observe(this.view);
  }

  private whole(): boolean {
    return this.box.classList.contains('plein');
  }

  private hold(on: boolean): void {
    this.held2 = on;
    this.view.classList.toggle('actif', on);

    this.hint.textContent = on
      ? 'La molette zoome dans le schéma'
      : 'Cliquez dans le schéma pour zoomer à la molette';
  }

  private place(bx: number, by: number, bw: number, bh: number, top: number): void {
    this.camera.set(this.camera.view([bx, by, bw, bh], top));
  }

  /** Sur un petit écran, tout montrer rendrait le texte illisible : on ouvre à une taille lisible, à parcourir du doigt. */
  private small(): number {
    return !this.whole() && this.view.clientWidth < NARROW ? ZOOM.smallScreen : 0;
  }

  private begin(): void {
    this.fit();

    if (this.svg && this.camera.eye.scale < this.small()) {
      const k = this.small();

      this.camera.set({
        scale: k,
        x: 8,
        y: Math.max(LEAST_TOP, (this.view.clientHeight - this.svg.viewBox.baseVal.height * k) / 2),
      });
    }
  }

  // Ce qui touche aux nœuds retenus reste net, le reste s'estompe.
  private focus(ids?: Set<string>, only?: boolean): void {
    if (!this.svg) return;
    this.svg.classList.toggle('focus', !!ids);

    if (!ids) {
      this.svg.querySelectorAll('.lit').forEach((e) => e.classList.remove('lit'));

      return;
    }

    const near = new Set(ids);

    for (const e of this.edges) {
      const on = only && ids.size > 1 ? ids.has(e.from) && ids.has(e.to) : ids.has(e.from) || ids.has(e.to);

      e.elements.forEach((x) => x.classList.toggle('lit', on));
      if (on && !only) near.add(e.from).add(e.to);
    }

    for (const m of this.nodes) {
      m.element.classList.toggle('lit', near.has(m.id));
      m.element.classList.toggle('main', ids.has(m.id));
    }
  }

  private idsOf(keys: string[]): Set<string> | undefined {
    const s = new Set(
      this.nodes
        .filter((m) => keys.includes(this.targets?.[m.id]?.replace(PROJECT_PREFIX, '')!))
        .map((m) => m.id),
    );

    return s.size ? s : undefined;
  }

  private real(id: string): string | undefined {
    return this.targets?.[id]?.replace(PROJECT_PREFIX, '');
  }

  private wire(): void {
    this.nodes = [...this.svg!.querySelectorAll<SVGElement>('.node')].map((element) => ({
      element,
      id: element.dataset.id ?? '',
    }));

    const known = new Set(this.nodes.map((m) => m.id));
    const at = new Map<string, SVGElement[]>();

    this.svg!.querySelectorAll<SVGElement>('.edge[data-id], .edgeLabel[data-id]').forEach((el) => {
      const id = el.dataset.id!;

      (at.get(id) ?? at.set(id, []).get(id)!).push(el);
    });

    this.edges = [...at]
      .map(([id, elements]) => {
        const mid = id.replace(EDGE_ID_PREFIX, '').replace(EDGE_ID_SUFFIX, '');
        const from = [...known].find((c) => mid.startsWith(c + '_') && known.has(mid.slice(c.length + 1)));

        return from && { from, to: mid.slice(from.length + 1), elements };
      })
      .filter(Boolean) as DrawnEdge[];

    if (this.decorate) {
      this.nodes.forEach((m) => this.real(m.id) && this.decorate!(m.element, this.real(m.id)!));

      this.edges.forEach((e) =>
        e.elements.forEach((el) => this.decorate!(el, this.real(e.from)!, this.real(e.to))),
      );
    }

    for (const m of this.nodes) {
      this.wireNode(m);
    }
  }

  private wireNode(m: { element: SVGElement; id: string }): void {
    const key = this.targets?.[m.id];

    m.element.addEventListener('mouseenter', () => this.focus(new Set([m.id])));
    m.element.addEventListener('mouseleave', this.rest);
    if (!key || !this.onpick || key.startsWith('c:') || key.startsWith('x:')) return;
    m.element.classList.add('pick');
    m.element.dataset.cible = key.startsWith('p:') ? key : `t:${key}`;
    m.element.setAttribute('tabindex', '0');
    m.element.setAttribute('role', 'button');

    m.element.addEventListener('click', () => {
      this.onpick!(key.replace(PROJECT_PREFIX, ''));
    });

    m.element.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.onpick!(key.replace(PROJECT_PREFIX, ''));
      }
    });

    m.element.addEventListener('focus', () => this.focus(new Set([m.id])));
    m.element.addEventListener('blur', this.rest);
  }

  private spread(on: boolean): void {
    this.box.classList.toggle('plein', on);
    this.full.textContent = on ? 'Quitter le plein écran' : 'Plein écran';
    document.body.classList.toggle('fige', on);
    requestAnimationFrame(() => requestAnimationFrame(on ? this.fit : this.fitLit));
  }

  private saveSvg(): void {
    if (!this.svg) return;
    const c = this.svg.cloneNode(true) as SVGSVGElement;

    c.style.transform = '';
    save(`${this.name}.svg`, new XMLSerializer().serializeToString(c), 'image/svg+xml');
  }

  private item(label: string, act: () => void): HTMLButtonElement {
    return h(
      'button',
      {
        onclick: () => {
          this.more.open = false;
          act();
        },
      },
      label,
    );
  }

  /** Sans personne pour recevoir l'erreur, elle s'affiche à la place du dessin. */
  private showError(e: Error): void {
    if (this.onresult) return this.view.replaceChildren();
    this.view.style.height = 'auto';
    this.view.replaceChildren(h('div.err', h('strong', 'Ce diagramme ne se lit pas.'), h('pre', e.message)));
  }

  // Mermaid ne supporte pas les rendus concurrents : on les met en file, et seulement une fois visibles.
  private draw(): void {
    queue = queue.then(async () => {
      if (!this.box.isConnected) return;
      const id = `m${++seq}`;

      try {
        await this.render(id);
      } catch (e) {
        this.onresult?.({ error: e as Error });
        document.getElementById('d' + id)?.remove();
        this.showError(e as Error);
      }
    });
  }

  private async render(id: string): Promise<void> {
    const out = await mermaid.render(id, skin(this.source));

    this.view.innerHTML = out.svg;
    this.svg = this.view.querySelector('svg')!;
    const b = this.svg.viewBox.baseVal;

    // Certains diagrammes ont une origine négative : on ramène le cadre à (0,0) côté affichage.
    this.svg.setAttribute('width', String(b.width));
    this.svg.setAttribute('height', String(b.height));
    this.view.style.height = `${Math.min(this.max, Math.max(HEIGHT.least, b.height * Math.max(this.small(), Math.min(ZOOM.most, this.view.clientWidth / b.width)) + HEIGHT.margins))}px`;
    this.wire();
    this.rest();
    this.fitLit();
    this.onresult?.({ svg: this.svg, nodes: this.nodes.length, edges: this.edges.length });
  }
}
