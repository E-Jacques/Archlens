// dagre est chargé à part, avant la page. Seulement ce que les dessins en utilisent.
export interface LayoutGraph {
  setGraph(options: object): void;
  setDefaultEdgeLabel(makeLabel: () => object): void;
  setNode(id: string, options: object): void;
  setParent(id: string, to: string): void;
  setEdge(first: string, second: string, options?: object): void;
  node(id: string): { x: number; y: number };
  /** `x`, `y` : la place de l'étiquette, si le lien en réserve une. */ edge(
    first: string,
    second: string,
  ): { points: { x: number; y: number }[]; x: number; y: number };
}
export interface Dagre {
  graphlib: { Graph: new (options: object) => LayoutGraph };
  layout(graph: LayoutGraph): void;
}
