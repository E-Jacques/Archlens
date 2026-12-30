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

const only = (a: boolean, b: boolean): Status | undefined =>
  a && !b ? 'retiré' : b && !a ? 'ajouté' : undefined;

/** Un membre qui ne sert qu'à l'affichage se confond avec la donnée affichée : `groups` n'a pas besoin de deux blocs. */
function fold(nodes: ScreenNodeView[], edges: ScreenEdgeView[], uses: UseView[], raw: ScreenNode[]): void {
  const of = new Map(raw.flatMap((n) => (n.of ? [[n.id, n.of] as const] : [])));

  for (const [v, m] of of) {
    const [shown, own] = [nodes.find((n) => n.id === v), nodes.findIndex((n) => n.id === m)];

    if (
      !shown ||
      own < 0 ||
      edges.some((e) => (e.from === m && e.to !== v) || (e.to === m && e.kind === 'action'))
    )
      continue;
    const [x] = nodes.splice(own, 1);
    const now = new Map<string, string | undefined>();

    for (let i = edges.length - 1; i >= 0; i--) {
      const e = edges[i];

      if (e.from === m) {
        now.set(e.id, undefined);
        edges.splice(i, 1);
        continue;
      }

      if (e.to === m) {
        const id = edgeId({ from: e.from, to: v });

        now.set(e.id, id);
        if (edges.some((o) => o.id === id)) edges.splice(i, 1);
        else edges[i] = { ...e, id, to: v };
      }
    }

    for (const u of uses)
      if (u.edges.some((e) => now.has(e)))
        u.edges = [...new Set(u.edges.flatMap((e) => (now.has(e) ? (now.get(e) ?? []) : [e])))];
    if (x.at) shown.at = x.at;
    if (x.changes) shown.changes = x.changes;
    if (x.status && !shown.status) shown.status = 'modifié';
  }
}

/** Tous les écrans, comparés à la base quand il y en a une. Les deux versions sont fondues en une. */
export function screenViews(head: Snapshot, r?: Review): ScreenView[] {
  const sequences = new Map(
    sequenceViews(head, r, (s) =>
      s.screens.flatMap((x) => x.uses.flatMap((u) => (u.sequence ? [u.sequence] : []))),
    ).map((q) => [q.key, q]),
  );

  // Une classe renommée ou déplacée reste le même bloc.
  const types = new Map(
    r?.types.filter((t) => t.old && t.old.id !== t.type.id).map((t) => [t.old!.id, t.type.id]) ?? [],
  );

  const now = (id: string) => {
    const m = NODE_ID.exec(id);

    return m ? `${m[1]}${types.get(m[2]) ?? m[2]}${m[3]}` : id;
  };

  const moved = (s: Screen): Screen =>
    types.size
      ? {
          ...s,
          type: types.get(s.type) ?? s.type,
          nodes: s.nodes.map((n) => ({ ...n, id: now(n.id), type: n.type && (types.get(n.type) ?? n.type) })),
          edges: s.edges.map((e) => ({ ...e, from: now(e.from), to: now(e.to) })),
          uses: s.uses.map((u) => ({
            ...u,
            node: now(u.node),
            edges: u.edges.map((e) => {
              const [a, b] = cut(e, s);

              return edgeId({ from: now(a), to: now(b) });
            }),
          })),
        }
      : s;

  const cut = (e: string, s: Screen): [string, string] => {
    const x = s.edges.find((y) => edgeId(y) === e)!;

    return [x.from, x.to];
  };

  const merge = (a: Screen | undefined, b: Screen | undefined): ScreenView => {
    const s = (b ?? a)!;
    const compared = !!r;
    const [na, nb] = [a, b].map((x) => new Map(x?.nodes.map((n) => [n.id, n]) ?? []));

    const nodes = [...nb.values(), ...[...na.values()].filter((n) => !nb.has(n.id))].map(
      ({ code, parts, of: _of, ...n }): ScreenNodeView => {
        const o = na.get(n.id);

        const all = (x: { parts?: Record<string, string>; shows?: string[] }) => ({
          ...x.parts,
          ...Object.fromEntries((x.shows ?? []).map((k) => [k, ''])),
        });

        const [was, is] = [o ? all(o) : {}, nb.has(n.id) ? all({ parts, shows: n.shows }) : {}];
        const differs = n.side !== 'global' || !o || o.code !== code;

        const changes =
          !compared || !differs || (n.side === 'voit' && (!o || !nb.has(n.id)))
            ? []
            : [...new Set([...Object.keys(is), ...Object.keys(was)])]
                .filter((k) => k !== n.name)
                .flatMap((k): Change[] => {
                  const st = only(k in was, k in is) ?? (was[k] !== is[k] ? 'modifié' : undefined);

                  return st ? [{ status: st, text: k }] : [];
                });

        const status = compared
          ? (only(!!o, nb.has(n.id)) ??
            (o!.code !== code || o!.name !== n.name || changes.length ? 'modifié' : undefined))
          : undefined;

        return { ...n, ...(status ? { status } : {}), ...(status && changes.length ? { changes } : {}) };
      },
    );

    const [ea, eb] = [a, b].map((x) => new Map(x?.edges.map((e) => [edgeId(e), e]) ?? []));

    const edges = [...eb.entries(), ...[...ea.entries()].filter(([k]) => !eb.has(k))].map(
      ([id, e]): ScreenEdgeView => {
        const status = compared ? only(ea.has(id), eb.has(id)) : undefined;

        return { id, ...e, ...(status ? { status } : {}) };
      },
    );

    const ns = new Map(nodes.map((n) => [n.id, n.status]));
    const es = new Map(edges.map((e) => [e.id, e]));
    const [ua, ub] = [a, b].map((x) => new Map(x?.uses.map((u) => [u.node, u]) ?? []));

    const uses = [...new Set([...ub.keys(), ...ua.keys()])].map((node): UseView => {
      const [o, n] = [ua.get(node), ub.get(node)];
      const mine = new Set(n?.edges);
      const were = new Set(o?.edges);
      const all = [...new Set([...mine, ...were])];
      const sequence = sequences.get((n ?? o)!.sequence?.key ?? '') ?? sequences.get(o?.sequence?.key ?? '');

      const status = compared
        ? (only(!!o, !!n) ??
          (all.some((e) => mine.has(e) !== were.has(e) || ns.get(es.get(e)!.from) || ns.get(es.get(e)!.to)) ||
          ns.get(node) ||
          sequence?.status
            ? 'modifié'
            : undefined))
        : undefined;

      return { node, edges: all, ...(status ? { status } : {}), ...(sequence ? { sequence } : {}) };
    });

    fold(nodes, edges, uses, [...(a?.nodes ?? []), ...(b?.nodes ?? [])]);

    const opens = [...new Set([...(b?.opens ?? []), ...(a?.opens ?? [])])].map((to) => {
      const st = compared ? only(!!a?.opens.includes(to), !!b?.opens.includes(to)) : undefined;

      return { to, ...(st ? { status: st } : {}) };
    });

    const status = compared
      ? (only(!!a, !!b) ??
        (nodes.some((n) => n.status) || edges.some((e) => e.status) || uses.some((u) => u.status)
          ? 'modifié'
          : undefined))
      : undefined;

    const { nodes: _n, edges: _e, uses: _u, opens: _o, ...rest } = s;

    return {
      ...rest,
      ...(status ? { status } : {}),
      ...(a && b && (a.path !== b.path || a.title !== b.title)
        ? { was: { path: a.path, title: a.title } }
        : {}),
      nodes,
      edges,
      uses,
      opens,
    };
  };

  if (!r) return head.screens.map((s) => merge(undefined, s));
  const left = r.base.screens.map(moved);
  const out: ScreenView[] = [];
  const fresh: Screen[] = [];

  const take = (f: (s: Screen) => boolean) => {
    const i = left.findIndex(f);

    return i < 0 ? undefined : left.splice(i, 1)[0];
  };

  for (const s of head.screens) {
    const o = take((x) => x.key === s.key);

    if (o) out.push(merge(o, s));
    else fresh.push(s);
  }

  // Un écran qui change d'adresse garde son composant.
  for (const s of fresh)
    out.push(
      merge(
        take((x) => x.app === s.app && x.type === s.type),
        s,
      ),
    );
  for (const o of left) out.push(merge(o, undefined));

  return out.sort((a, b) => a.app.localeCompare(b.app) || a.path.localeCompare(b.path));
}
