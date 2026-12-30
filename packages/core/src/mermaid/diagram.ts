export interface DNode {
  id: string;
  label: string;
  shape: string;
  /** Sous-graphe ou namespace contenant le nœud. */
  group?: string;
  stereotype?: string;
  members: string[];
}

export interface DEdge {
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
  nodes: DNode[];
  edges: DEdge[];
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
  private readonly byId = new Map<string, DNode>();
  private readonly diagram: Diagram;
  private readonly shape: string;

  constructor(diagram: Diagram, shape: string) {
    this.diagram = diagram;
    this.shape = shape;
  }

  /** Le nœud `id`, rangé dans `group` s'il n'a pas encore de groupe. */
  get(id: string, group?: string): DNode {
    const node = this.byId.get(id) ?? this.create(id);

    if (group) node.group ??= group;

    return node;
  }

  private create(id: string): DNode {
    const node: DNode = { id, label: id, shape: this.shape, members: [] };

    this.byId.set(id, node);
    this.diagram.nodes.push(node);

    return node;
  }
}
