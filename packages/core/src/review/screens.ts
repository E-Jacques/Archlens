import { edgeId, type Screen, type ScreenEdge, type ScreenNode, type Snapshot } from '../model.ts';
import type { Status } from './delta.ts';
import type { Review } from './diff.ts';
import { sequenceViews, type SequenceView } from './sequences.ts';

const NODE_ID = /^([mgh]:)([^|]+)(.*)$/;

/** Une méthode ou une donnée d'un bloc qui change. */
export interface Change {
  status: Status;
  text: string;
}
export interface ScreenNodeView extends Omit<ScreenNode, 'code' | 'parts' | 'of'> {
  status?: Status;
  changes?: Change[];
}
export interface ScreenEdgeView extends ScreenEdge {
  id: string;
  status?: Status;
}
/** Une action ou une chose affichée, et ce qu'elle allume. `sequence` : ce qui se passe, dans l'ordre. */
export interface UseView {
  node: string;
  edges: string[];
  status?: Status;
  sequence?: SequenceView;
}
export interface ScreenView extends Omit<Screen, 'nodes' | 'edges' | 'uses' | 'opens'> {
  status?: Status;
  was?: { path: string; title: string };
  nodes: ScreenNodeView[];
  edges: ScreenEdgeView[];
  uses: UseView[];
  /** Écrans qu'on peut ouvrir d'ici. */
  opens: { to: string; status?: Status }[];
}

const only = (first: boolean, second: boolean): Status | undefined =>
  first && !second ? 'retiré' : second && !first ? 'ajouté' : undefined;

/** Un membre qui ne sert qu'à l'affichage se confond avec la donnée affichée : `groups` n'a pas besoin de deux blocs. */
function fold(nodes: ScreenNodeView[], edges: ScreenEdgeView[], uses: UseView[], raw: ScreenNode[]): void {
  const of = new Map(raw.flatMap((node) => (node.of ? [[node.id, node.of] as const] : [])));

  for (const [newId, oldId] of of) {
    const [shown, own] = [
      nodes.find((node) => node.id === newId),
      nodes.findIndex((node) => node.id === oldId),
    ];

    if (
      !shown ||
      own < 0 ||
      edges.some(
        (edge) => (edge.from === oldId && edge.to !== newId) || (edge.to === oldId && edge.kind === 'action'),
      )
    )
      continue;
    const [node] = nodes.splice(own, 1);
    const newIds = redirectEdges(edges, oldId, newId);

    for (const use of uses)
      if (use.edges.some((edge) => newIds.has(edge)))
        use.edges = [
          ...new Set(use.edges.flatMap((edge) => (newIds.has(edge) ? (newIds.get(edge) ?? []) : [edge]))),
        ];
    if (node.at) shown.at = node.at;
    if (node.changes) shown.changes = node.changes;
    if (node.status && !shown.status) shown.status = 'modifié';
  }
}

function redirectEdges(edges: ScreenEdgeView[], oldId: string, newId: string) {
  const newIds = new Map<string, string | undefined>();

  for (let index = edges.length - 1; index >= 0; index--) {
    const edge = edges[index];

    if (edge.from === oldId) {
      newIds.set(edge.id, undefined);
      edges.splice(index, 1);
      continue;
    }

    if (edge.to === oldId) {
      const id = edgeId({ from: edge.from, to: newId });

      newIds.set(edge.id, id);
      if (edges.some((edge) => edge.id === id)) edges.splice(index, 1);
      else edges[index] = { ...edge, id, to: newId };
    }
  }

  return newIds;
}

/** Tous les écrans, comparés à la base quand il y en a une. Les deux versions sont fondues en une. */
export function screenViews(head: Snapshot, review?: Review): ScreenView[] {
  return new ScreenComparer(head, review).run(head);
}

interface MergeUsesInput {
  baseUses: Map<string, Screen['uses'][number]>;
  headUses: Map<string, Screen['uses'][number]>;
  compared: boolean;
  statuses: Map<string, Status | undefined>;
  edges: Map<string, ScreenEdgeView>;
}

class ScreenComparer {
  private readonly review: Review | undefined;
  private readonly sequences: Map<string, SequenceView>;
  // Une classe renommée ou déplacée reste le même bloc.
  private readonly types: Map<string, string>;
  private left!: Screen[];

  constructor(head: Snapshot, review?: Review) {
    this.review = review;

    this.sequences = new Map(
      sequenceViews(head, this.review, (snapshot) =>
        snapshot.screens.flatMap((screen) =>
          screen.uses.flatMap((use) => (use.sequence ? [use.sequence] : [])),
        ),
      ).map((sequence) => [sequence.key, sequence]),
    );

    this.types = new Map(
      this.review?.types
        .filter((change) => change.old && change.old.id !== change.type.id)
        .map((change) => [change.old!.id, change.type.id]) ?? [],
    );
  }

  run(head: Snapshot): ScreenView[] {
    if (!this.review) return head.screens.map((screen) => this.merge(undefined, screen));

    this.left = this.review.base.screens.map(this.moved);

    const out: ScreenView[] = [];

    const fresh: Screen[] = [];

    for (const screen of head.screens) {
      const otherScreen = this.take((otherScreen) => otherScreen.key === screen.key);

      if (otherScreen) out.push(this.merge(otherScreen, screen));
      else fresh.push(screen);
    }

    // Un écran qui change d'adresse garde son composant.
    for (const screen of fresh)
      out.push(
        this.merge(
          this.take((otherScreen) => otherScreen.app === screen.app && otherScreen.type === screen.type),
          screen,
        ),
      );

    for (const screen of this.left) out.push(this.merge(screen, undefined));

    return out.sort(
      (first, second) => first.app.localeCompare(second.app) || first.path.localeCompare(second.path),
    );
  }

  private readonly moved = (screen: Screen): Screen =>
    this.types.size
      ? {
          ...screen,
          type: this.types.get(screen.type) ?? screen.type,
          nodes: screen.nodes.map((node) => ({
            ...node,
            id: this.now(node.id),
            type: node.type && (this.types.get(node.type) ?? node.type),
          })),
          edges: screen.edges.map((edge) => ({ ...edge, from: this.now(edge.from), to: this.now(edge.to) })),
          uses: screen.uses.map((use) => ({
            ...use,
            node: this.now(use.node),
            edges: use.edges.map((edge) => {
              const [first, second] = this.cut(edge, screen);

              return edgeId({ from: this.now(first), to: this.now(second) });
            }),
          })),
        }
      : screen;

  private now(id: string): string {
    const match = NODE_ID.exec(id);

    return match ? `${match[1]}${this.types.get(match[2]) ?? match[2]}${match[3]}` : id;
  }

  private cut(event: string, screen: Screen): [string, string] {
    const edge = screen.edges.find((edge) => edgeId(edge) === event)!;

    return [edge.from, edge.to];
  }

  private merge(first: Screen | undefined, second: Screen | undefined): ScreenView {
    const screen = (second ?? first)!;
    const compared = !!this.review;

    const [headNodes, baseNodes] = [first, second].map(
      (screen) => new Map(screen?.nodes.map((node) => [node.id, node]) ?? []),
    );

    const nodes = mergeNodes(baseNodes, headNodes, compared);

    return this.mergedScreen(first, second, compared, nodes, screen);
  }

  private mergedScreen(
    first: Screen | undefined,
    second: Screen | undefined,
    compared: boolean,
    nodes: ScreenNodeView[],
    screen: Screen,
  ) {
    const [headEdges, baseEdges] = [first, second].map(
      (screen) => new Map(screen?.edges.map((edge) => [edgeId(edge), edge]) ?? []),
    );

    const edges = mergeEdges(baseEdges, headEdges, compared);

    const statuses = new Map(nodes.map((node) => [node.id, node.status]));
    const edgesById = new Map(edges.map((edge) => [edge.id, edge]));

    const [headUses, baseUses] = [first, second].map(
      (screen) => new Map(screen?.uses.map((use) => [use.node, use]) ?? []),
    );

    const uses = this.mergeUses({ baseUses, headUses, compared, statuses, edges: edgesById });

    fold(nodes, edges, uses, [...(first?.nodes ?? []), ...(second?.nodes ?? [])]);

    const opens = mergeOpens(first, second, compared);

    const status = compared
      ? (only(!!first, !!second) ??
        (nodes.some((node) => node.status) ||
        edges.some((edge) => edge.status) ||
        uses.some((use) => use.status)
          ? 'modifié'
          : undefined))
      : undefined;

    const { nodes: _, edges: _edges, uses: _uses, opens: _opens, ...rest } = screen;

    return {
      ...rest,
      ...(status ? { status } : {}),
      ...(first && second && (first.path !== second.path || first.title !== second.title)
        ? { was: { path: first.path, title: first.title } }
        : {}),
      nodes,
      edges,
      uses,
      opens,
    };
  }

  private mergeUses({ baseUses, headUses, compared, statuses, edges }: MergeUsesInput): UseView[] {
    const uses = [...new Set([...baseUses.keys(), ...headUses.keys()])].map((node): UseView => {
      const [before, after] = [headUses.get(node), baseUses.get(node)];
      const mine = new Set(after?.edges);
      const were = new Set(before?.edges);
      const all = [...new Set([...mine, ...were])];

      const sequence =
        this.sequences.get((after ?? before)!.sequence?.key ?? '') ??
        this.sequences.get(before?.sequence?.key ?? '');

      const status = compared
        ? (only(!!before, !!after) ??
          (all.some(
            (text) =>
              mine.has(text) !== were.has(text) ||
              statuses.get(edges.get(text)!.from) ||
              statuses.get(edges.get(text)!.to),
          ) ||
          statuses.get(node) ||
          sequence?.status
            ? 'modifié'
            : undefined))
        : undefined;

      return { node, edges: all, ...(status ? { status } : {}), ...(sequence ? { sequence } : {}) };
    });

    return uses;
  }

  private take(matches: (screen: Screen) => boolean): Screen | undefined {
    const index = this.left.findIndex(matches);

    return index < 0 ? undefined : this.left.splice(index, 1)[0];
  }
}

function mergeNodes(
  baseNodes: Map<string, ScreenNode>,
  headNodes: Map<string, ScreenNode>,
  compared: boolean,
): ScreenNodeView[] {
  const nodes = [
    ...baseNodes.values(),
    ...[...headNodes.values()].filter((node) => !baseNodes.has(node.id)),
  ].map(({ code, parts, of: _of, ...node }): ScreenNodeView => {
    const before = headNodes.get(node.id);

    const all = (show: { parts?: Record<string, string>; shows?: string[] }) => ({
      ...show.parts,
      ...Object.fromEntries((show.shows ?? []).map((shownKey) => [shownKey, ''])),
    });

    const [was, is] = [
      before ? all(before) : {},
      baseNodes.has(node.id) ? all({ parts, shows: node.shows }) : {},
    ];

    const differs = node.side !== 'global' || !before || before.code !== code;

    const changes =
      !compared || !differs || (node.side === 'voit' && (!before || !baseNodes.has(node.id)))
        ? []
        : [...new Set([...Object.keys(is), ...Object.keys(was)])]
            .filter((key) => key !== node.name)
            .flatMap((key): Change[] => {
              const status = only(key in was, key in is) ?? (was[key] !== is[key] ? 'modifié' : undefined);

              return status ? [{ status, text: key }] : [];
            });

    const status = compared
      ? (only(!!before, baseNodes.has(node.id)) ??
        (before!.code !== code || before!.name !== node.name || changes.length ? 'modifié' : undefined))
      : undefined;

    return { ...node, ...(status ? { status } : {}), ...(status && changes.length ? { changes } : {}) };
  });

  return nodes;
}

function mergeEdges(
  baseEdges: Map<string, ScreenEdge>,
  headEdges: Map<string, ScreenEdge>,
  compared: boolean,
): ScreenEdgeView[] {
  const edges = [
    ...baseEdges.entries(),
    ...[...headEdges.entries()].filter(([key]) => !baseEdges.has(key)),
  ].map(([id, edge]): ScreenEdgeView => {
    const status = compared ? only(headEdges.has(id), baseEdges.has(id)) : undefined;

    return { id, ...edge, ...(status ? { status } : {}) };
  });

  return edges;
}

function mergeOpens(
  first: Screen | undefined,
  second: Screen | undefined,
  compared: boolean,
): ScreenView['opens'] {
  return [...new Set([...(second?.opens ?? []), ...(first?.opens ?? [])])].map((to) => {
    const status = compared ? only(!!first?.opens.includes(to), !!second?.opens.includes(to)) : undefined;

    return { to, ...(status ? { status } : {}) };
  });
}
