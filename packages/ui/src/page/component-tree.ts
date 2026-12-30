// Le dessin de l'arbre d'un composant, et le rangement des racines par module.
import { COMPONENTS, VIEW, type ComponentRow } from './data.ts';
import { css } from './diagram.ts';
import { projectName } from './map.ts';

const MOST_NODES = 40;
const MOST_DEPTH = 4;
const MOST_USERS = 8;

const UNSAFE = /["<>#;]/g;

export interface ComponentGroup {
  project: string;
  roots: ComponentRow[];
}

/** Les composants que personne n'utilise, module par module : ceux d'un écran d'abord. */
export function rootsByProject(): ComponentGroup[] {
  const used = new Set(
    COMPONENTS.flatMap((component) =>
      [...component.children, ...component.opens].filter((id) => id !== component.id),
    ),
  );

  const shown = new Set(VIEW.screens.map((screen) => screen.type));

  const rank = (component: ComponentRow) => Number(!shown.has(component.id));

  // Deux composants qui ne sont utilisés que l'un par l'autre n'ont pas de racine : on les montre quand même.
  const roots = reachingAll(
    COMPONENTS.filter((component) => !used.has(component.id) || shown.has(component.id)),
  );

  return Object.entries(Object.groupBy(roots, (component) => component.project))
    .map(([project, components]) => ({
      project,
      roots: components!.sort(
        (first, second) => rank(first) - rank(second) || first.name.localeCompare(second.name),
      ),
    }))
    .sort((first, second) => projectName(first.project).localeCompare(projectName(second.project)));
}

function reachingAll(roots: ComponentRow[]): ComponentRow[] {
  const known = new Map(COMPONENTS.map((component) => [component.id, component]));
  const reached = new Set<string>();

  const reach = (component: ComponentRow | undefined) => {
    if (!component || reached.has(component.id)) return;
    reached.add(component.id);
    for (const id of [...component.children, ...component.opens]) reach(known.get(id));
  };

  roots.forEach(reach);

  for (const component of COMPONENTS)
    if (!reached.has(component.id)) {
      roots.push(component);
      reach(component);
    }

  return roots;
}

export interface TreeDrawing {
  source: string;
  targets: Record<string, string>;
  links: number;
  /** Combien de composants n'ont pas trouvé de place. */
  hidden: number;
}

/** L'arbre de ce composant en Mermaid : ceux qui l'utilisent, lui, ce qu'il contient, ce qu'il touche. */
export const componentTree = (
  component: ComponentRow,
  users: ComponentRow[],
  innerOf: (component: ComponentRow) => ComponentRow[],
): TreeDrawing => new TreeWriter(component, innerOf).write(users);

class TreeWriter {
  private readonly component: ComponentRow;
  private readonly innerOf: (component: ComponentRow) => ComponentRow[];
  private readonly names = new Map<string, string>();
  private readonly targets: Record<string, string> = {};
  private readonly nodes: string[] = [];
  private readonly links: string[] = [];
  private readonly hidden = new Set<string>();

  constructor(component: ComponentRow, innerOf: (component: ComponentRow) => ComponentRow[]) {
    this.component = component;
    this.innerOf = innerOf;
  }

  write(users: ComponentRow[]): TreeDrawing {
    this.put(this.component);

    for (const user of users.slice(0, MOST_USERS))
      if (user !== this.component) this.link(user, this.component);
    users.slice(MOST_USERS).forEach((user) => this.hidden.add(user.id));
    this.descend();
    this.writeOutside();

    return {
      source: ['flowchart LR', ...styles(), ...this.nodes, ...this.links].join('\n  '),
      targets: this.targets,
      links: this.links.length,
      hidden: this.hidden.size,
    };
  }

  /** Niveau par niveau : quand la place manque, ce sont les plus lointains qui manquent. */
  private descend(): void {
    const done = new Set<string>();
    let level = [this.component];

    for (let depth = 0; depth < MOST_DEPTH && level.length; depth++) {
      const next: ComponentRow[] = [];

      for (const parent of level) {
        if (done.has(parent.id)) continue;
        done.add(parent.id);

        for (const inner of this.innerOf(parent)) if (this.link(parent, inner)) next.push(inner);
      }

      level = next;
    }
  }

  private writeOutside(): void {
    this.component.outside.forEach((item, index) => {
      this.nodes.push(`o${index}(["${safe(item.name)}"]):::outside`);
      this.links.push(`${this.names.get(this.component.id)} -.-> o${index}`);
    });
  }

  private put(component: ComponentRow): string | undefined {
    const known = this.names.get(component.id);

    if (known) return known;

    if (this.names.size >= MOST_NODES) {
      this.hidden.add(component.id);

      return undefined;
    }

    const name = `c${this.names.size}`;
    const [open, close] = component.kind === 'container' ? ['[', ']'] : ['(', ')'];
    const style = component === this.component ? 'chosen' : component.kind;

    this.names.set(component.id, name);
    this.targets[name] = component.id;
    this.nodes.push(`${name}${open}"${safe(component.name)}"${close}:::${style}`);

    return name;
  }

  private link(parent: ComponentRow, inner: ComponentRow): boolean {
    const [from, to] = [this.put(parent), this.put(inner)];

    if (!from || !to || from === to) return false;
    this.links.push(`${from} ${parent.children.includes(inner.id) ? '-->' : '-.->'} ${to}`);

    return true;
  }
}

const safe = (text: string): string => text.replace(UNSAFE, ' ');

/** Les couleurs du thème, écrites dans la source : Mermaid ne lit pas nos variables CSS. */
const styles = (): string[] => {
  const [ink, soft, box, slab] = ['--ink', '--soft', '--box', '--slab'].map(css);

  return [
    `classDef container fill:${slab},stroke:${ink},color:${ink},stroke-width:3px`,
    `classDef dumb fill:${box},stroke:${soft},color:${ink},stroke-width:1.5px`,
    `classDef chosen fill:${ink},stroke:${ink},color:${box}`,
    `classDef outside fill:${box},stroke:${soft},color:${soft},stroke-dasharray:5 4`,
  ];
};
