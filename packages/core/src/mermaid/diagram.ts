export interface LayoutNode {
  id: string;
  label: string;
  shape: string;
  /** Sous-graphe ou namespace contenant le nœud. */
  group?: string;
  stereotype?: string;
  members: string[];
}

export interface LayoutEdge {
  from: string;
  to: string;
  label: string;
  /** `flux` pour un flowchart ; relation UML pour un classDiagram. */
  kind: 'flux' | 'extends' | 'implements' | 'holds' | 'uses';
  dotted: boolean;
}

export interface Diagram {
  type: 'flowchart' | 'classDiagram';
  direction: string;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  groups: { id: string; label: string; parent?: string }[];
}

export const DEFAULT_DIRECTION = 'TB';

export const emptyDiagram = (type: Diagram['type'], direction = DEFAULT_DIRECTION): Diagram => ({
  type,
  direction,
  nodes: [],
  edges: [],
  groups: [],
});

/** Les nœuds d'un diagramme, créés à leur première mention. */
export class NodeRegistry {
  private readonly byId = new Map<string, LayoutNode>();
  private readonly diagram: Diagram;
  private readonly shape: string;

  constructor(diagram: Diagram, shape: string) {
    this.diagram = diagram;
    this.shape = shape;
  }

  /** Le nœud `id`, rangé dans `group` s'il n'a pas encore de groupe. */
  get(id: string, group?: string): LayoutNode {
    const node = this.byId.get(id) ?? this.create(id);

    if (group) node.group ??= group;

    return node;
  }

  private create(id: string): LayoutNode {
    const node: LayoutNode = { id, label: id, shape: this.shape, members: [] };

    this.byId.set(id, node);
    this.diagram.nodes.push(node);

    return node;
  }
}
