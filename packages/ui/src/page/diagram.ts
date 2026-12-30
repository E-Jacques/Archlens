// Diagrammes Mermaid explorables.
import type { Mermaid } from 'mermaid';
import { copy, isDark, save } from '../lib/actions.ts';
import { html } from '../lib/dom.ts';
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
  const [ink, soft, slab, panel, background, box] = [
    '--ink',
    '--soft',
    '--slab',
    '--panel',
    '--bg',
    '--box',
  ].map(css);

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
    noteBorderColor: background,
    strokeWidth: '1.6px',
  };
}

export function startMermaid(): void {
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
export function skin(source: string): string {
  const palette: Record<string, [string, string]> = {
    ajoute: ['--slab', '--ink'],
    retire: ['--box', '--mal'],
    canal: ['--box', '--msg'],
    externe: ['--slab', '--soft'],
  };

  return source
    .replace(
      STATUS_CLASS,
      (_, key: string) =>
        `classDef ${key} fill:${css(palette[key][0])},stroke:${css(palette[key][1])},color:${css('--ink')}`,
    )
    .replace(ADDED_STROKE, `stroke:${css('--ink')}`)
    .replace(REMOVED_STROKE, `stroke:${css('--mal')}`);
}

let drawnCount = 0;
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
  decorate?: (element: Element, first: string, second?: string) => void;
  onresult?: (result: DiagramResult) => void;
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
export function diagram(source: string, options: DiagramOptions = {}): DiagramBox {
  return new DiagramView(source, options).run();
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
  private readonly decorate: ((element: Element, first: string, second?: string) => void) | undefined;
  private readonly onresult: ((result: DiagramResult) => void) | undefined;
  private readonly box = html('div.diagram') as DiagramBox;
  private readonly view = html('div.view', { tabindex: '0' }, html('div.skeleton', 'Dessin du diagramme…'));
  private svg: SVGSVGElement | undefined;
  private held!: string[] | undefined;
  private nodes: { element: SVGElement; id: string }[] = [];
  private edges: DrawnEdge[] = [];
  // Un clic dans le dessin lui donne la molette, jusqu'à ce que la souris en sorte.
  private held2 = false;
  private readonly hint = html('span.consigne', 'Cliquez dans le schéma pour zoomer à la molette');
  private camera!: Camera;
  private full!: HTMLButtonElement;
  private more!: HTMLDetailsElement;

  constructor(source: string, options: DiagramOptions = {}) {
    this.source = source;
    this.options = options;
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

    this.createCamera();

    this.full = html('button.btn', { onclick: () => this.spread(!this.whole()) }, 'Plein écran');

    this.box.shrink = () => this.spread(false);

    this.more = html(
      'details.menu',
      html('summary.btn', 'Exporter'),
      html(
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
    const rectangle = this.svg!.getBoundingClientRect();

    const rectangles = this.nodes
      .filter((node) => (this.around ? node.element.classList.contains('lit') : ids.has(node.id)))
      .map((node) => node.element.getBoundingClientRect());

    const [left, top] = [
      Math.min(...rectangles.map((rectangle) => rectangle.left)),
      Math.min(...rectangles.map((rectangle) => rectangle.top)),
    ];

    const [width, bottom] = [
      Math.max(...rectangles.map((rectangle) => rectangle.right)) - left,
      Math.max(...rectangles.map((rectangle) => rectangle.bottom)) - top,
    ];

    const factor = this.camera.eye.scale;
    const margin = 70;

    this.place(
      (left - rectangle.left) / factor - margin,
      (top - rectangle.top) / factor - margin,
      width / factor + 2 * margin,
      bottom / factor + 2 * margin,
      ZOOM.most,
    );
  };

  private readonly fit = (): void => {
    if (!this.svg) return;
    const rectangle = this.svg.viewBox.baseVal;

    this.place(0, 0, rectangle.width, rectangle.height, ZOOM.most);
  };

  private createCamera() {
    this.catchWheel();

    this.camera = camera(this.view, {
      draw: ({ x, y, scale }) => {
        if (this.svg) this.svg.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
      },
      world: () => {
        const rectangle = this.svg?.viewBox.baseVal;

        return rectangle && [0, 0, rectangle.width, rectangle.height];
      },
      min: 0.05,
      max: 6,
      free: () => this.whole() || this.held2,
      onempty: (point) => {
        const rectangle = this.view.getBoundingClientRect();

        return !document
          .elementFromPoint(point[0] + rectangle.left, point[1] + rectangle.top)
          ?.closest('.pick');
      },
    });
  }

  private catchWheel(): void {
    this.view.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse') this.hold(true);
    });

    this.view.addEventListener('pointerleave', () => this.hold(false));

    this.view.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.held2) {
        event.stopPropagation();
        this.hold(false);
      }
    });
  }

  private addBar(): void {
    this.box.append(
      this.view,
      html(
        'div.bar',
        this.legend,
        this.hint,
        html('span.grow'),
        html('button.btn', { onclick: () => this.camera.zoom(1 / ZOOM.step), ariaLabel: 'Réduire' }, '−'),
        html('button.btn', { onclick: () => this.camera.zoom(ZOOM.step), ariaLabel: 'Agrandir' }, '+'),
        html('button.btn', { onclick: () => this.fit() }, 'Ajuster'),
        this.full,
        this.more,
      ),
    );
  }

  private observe(): void {
    new IntersectionObserver((observers, observer) => {
      if (observers.some((observer) => observer.isIntersecting)) {
        observer.disconnect();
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

  private place(x: number, by: number, width: number, height: number, top: number): void {
    this.camera.set(this.camera.view([x, by, width, height], top));
  }

  /** Sur un petit écran, tout montrer rendrait le texte illisible : on ouvre à une taille lisible, à parcourir du doigt. */
  private small(): number {
    return !this.whole() && this.view.clientWidth < NARROW ? ZOOM.smallScreen : 0;
  }

  private begin(): void {
    this.fit();

    if (this.svg && this.camera.eye.scale < this.small()) {
      const scale = this.small();

      this.camera.set({
        scale,
        x: 8,
        y: Math.max(LEAST_TOP, (this.view.clientHeight - this.svg.viewBox.baseVal.height * scale) / 2),
      });
    }
  }

  // Ce qui touche aux nœuds retenus reste net, le reste s'estompe.
  private focus(ids?: Set<string>, only?: boolean): void {
    if (!this.svg) return;
    this.svg.classList.toggle('focus', !!ids);

    if (!ids) {
      this.svg.querySelectorAll('.lit').forEach((element) => element.classList.remove('lit'));

      return;
    }

    const near = new Set(ids);

    for (const edge of this.edges) {
      const on =
        only && ids.size > 1
          ? ids.has(edge.from) && ids.has(edge.to)
          : ids.has(edge.from) || ids.has(edge.to);

      edge.elements.forEach((element) => element.classList.toggle('lit', on));
      if (on && !only) near.add(edge.from).add(edge.to);
    }

    for (const node of this.nodes) {
      node.element.classList.toggle('lit', near.has(node.id));
      node.element.classList.toggle('main', ids.has(node.id));
    }
  }

  private idsOf(keys: string[]): Set<string> | undefined {
    const nodes = new Set(
      this.nodes
        .filter((node) => keys.includes(this.targets?.[node.id]?.replace(PROJECT_PREFIX, '')!))
        .map((node) => node.id),
    );

    return nodes.size ? nodes : undefined;
  }

  private real(id: string): string | undefined {
    return this.targets?.[id]?.replace(PROJECT_PREFIX, '');
  }

  private wire(): void {
    this.nodes = [...this.svg!.querySelectorAll<SVGElement>('.node')].map((element) => ({
      element,
      id: element.dataset.id ?? '',
    }));

    const known = new Set(this.nodes.map((node) => node.id));
    const at = new Map<string, SVGElement[]>();

    this.svg!.querySelectorAll<SVGElement>('.edge[data-id], .edgeLabel[data-id]').forEach((element) => {
      const id = element.dataset.id!;

      (at.get(id) ?? at.set(id, []).get(id)!).push(element);
    });

    this.edges = [...at]
      .map(([id, elements]) => {
        const key = id.replace(EDGE_ID_PREFIX, '').replace(EDGE_ID_SUFFIX, '');

        const from = [...known].find(
          (character) => key.startsWith(character + '_') && known.has(key.slice(character.length + 1)),
        );

        return from && { from, to: key.slice(from.length + 1), elements };
      })
      .filter(Boolean) as DrawnEdge[];

    if (this.decorate) {
      this.nodes.forEach((node) => this.real(node.id) && this.decorate!(node.element, this.real(node.id)!));

      this.edges.forEach((edge) =>
        edge.elements.forEach((element) =>
          this.decorate!(element, this.real(edge.from)!, this.real(edge.to)),
        ),
      );
    }

    for (const node of this.nodes) {
      this.wireNode(node);
    }
  }

  private wireNode(node: { element: SVGElement; id: string }): void {
    const key = this.targets?.[node.id];

    node.element.addEventListener('mouseenter', () => this.focus(new Set([node.id])));
    node.element.addEventListener('mouseleave', this.rest);
    if (!key || !this.onpick || key.startsWith('c:') || key.startsWith('x:')) return;
    node.element.classList.add('pick');
    node.element.dataset.cible = key.startsWith('p:') ? key : `t:${key}`;
    node.element.setAttribute('tabindex', '0');
    node.element.setAttribute('role', 'button');

    node.element.addEventListener('click', () => {
      this.onpick!(key.replace(PROJECT_PREFIX, ''));
    });

    node.element.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.onpick!(key.replace(PROJECT_PREFIX, ''));
      }
    });

    node.element.addEventListener('focus', () => this.focus(new Set([node.id])));
    node.element.addEventListener('blur', this.rest);
  }

  private spread(on: boolean): void {
    this.box.classList.toggle('plein', on);
    this.full.textContent = on ? 'Quitter le plein écran' : 'Plein écran';
    document.body.classList.toggle('fige', on);
    requestAnimationFrame(() => requestAnimationFrame(on ? this.fit : this.fitLit));
  }

  private saveSvg(): void {
    if (!this.svg) return;
    const element = this.svg.cloneNode(true) as SVGSVGElement;

    element.style.transform = '';
    save(`${this.name}.svg`, new XMLSerializer().serializeToString(element), 'image/svg+xml');
  }

  private item(label: string, action: () => void): HTMLButtonElement {
    return html(
      'button',
      {
        onclick: () => {
          this.more.open = false;
          action();
        },
      },
      label,
    );
  }

  /** Sans personne pour recevoir l'erreur, elle s'affiche à la place du dessin. */
  private showError(error: Error): void {
    if (this.onresult) return this.view.replaceChildren();
    this.view.style.height = 'auto';

    this.view.replaceChildren(
      html('div.err', html('strong', 'Ce diagramme ne se lit pas.'), html('pre', error.message)),
    );
  }

  // Mermaid ne supporte pas les rendus concurrents : on les met en file, et seulement une fois visibles.
  private draw(): void {
    queue = queue.then(async () => {
      if (!this.box.isConnected) return;
      const id = `m${++drawnCount}`;

      try {
        await this.render(id);
      } catch (error) {
        this.onresult?.({ error: error as Error });
        document.getElementById('d' + id)?.remove();
        this.showError(error as Error);
      }
    });
  }

  private async render(id: string): Promise<void> {
    const out = await mermaid.render(id, skin(this.source));

    this.view.innerHTML = out.svg;
    this.svg = this.view.querySelector('svg')!;
    const rectangle = this.svg.viewBox.baseVal;

    // Certains diagrammes ont une origine négative : on ramène le cadre à (0,0) côté affichage.
    this.svg.setAttribute('width', String(rectangle.width));
    this.svg.setAttribute('height', String(rectangle.height));
    this.view.style.height = `${Math.min(this.max, Math.max(HEIGHT.least, rectangle.height * Math.max(this.small(), Math.min(ZOOM.most, this.view.clientWidth / rectangle.width)) + HEIGHT.margins))}px`;
    this.wire();
    this.rest();
    this.fitLit();
    this.onresult?.({ svg: this.svg, nodes: this.nodes.length, edges: this.edges.length });
  }
}
