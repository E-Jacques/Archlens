// dagre est chargé à part, avant la page. Seulement ce que les dessins en utilisent.
export interface DGraph {
  setGraph(o: object): void;
  setDefaultEdgeLabel(f: () => object): void;
  setNode(id: string, o: object): void;
  setParent(id: string, to: string): void;
  setEdge(a: string, b: string, o?: object): void;
  node(id: string): { x: number; y: number };
  /** `x`, `y` : la place de l'étiquette, si le lien en réserve une. */ edge(
    a: string,
    b: string,
  ): { points: { x: number; y: number }[]; x: number; y: number };
}
export interface Dagre {
  graphlib: { Graph: new (o: object) => DGraph };
  layout(g: DGraph): void;
}
