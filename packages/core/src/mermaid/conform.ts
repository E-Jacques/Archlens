import type { Loc, Snapshot } from '../model.ts';
import type { Diagram } from './parse.ts';

const NON_ALPHANUMERIC = /[^a-z0-9]/g;
const MARKUP_TAG = /<[^>]*>/g;
const MESSAGE_PREFIX = /^message /;
const METHOD_NAME = /([\w$]+)\s*\(/;
const LAST_NAME = /([\w$]+)\s*$/;
const TYPE_SUFFIX = /:.*$/;

export interface Deviation {
  key: string;
  kind: 'imprévu' | 'manquant' | 'inconnu';
  title: string;
  detail: string;
  locs: Loc[];
}
export interface Conformity {
  matched: { node: string; element: string }[];
  deviations: Deviation[];
  respected: number;
}

const norm = (s: string) => s.toLowerCase().replace(NON_ALPHANUMERIC, '');

/** Compare un diagramme d'architecture cible au code réel. */
export function conform(s: Snapshot, d: Diagram): Conformity {
  return d.type === 'classDiagram' ? classes(s, d) : modules(s, d);
}

function modules(s: Snapshot, d: Diagram): Conformity {
  const res: Conformity = { matched: [], deviations: [], respected: 0 };
  // Un nœud désigne un module (nom, chemin, alias réseau), un package ou un canal.
  const elements = new Map<string, string>();

  const put = (k: string, v: string) => {
    if (k && !elements.has(k)) elements.set(k, v);
  };

  for (const p of s.projects)
    if (p.files || !s.projects.some((q) => q.files && q.name === p.name)) {
      put(norm(p.name), `p:${p.id}`);
      put(norm(p.id), `p:${p.id}`);
    }

  for (const l of s.links)
    if (l.channel) {
      put(norm(l.label), `c:${l.channel}`);
      put(norm(l.channel), `c:${l.channel}`);
    }

  for (const i of s.interfaces)
    if (i.kind === 'message' && i.resolved) put(norm(i.channel!), `c:${i.tech}:${i.channel}`);
  for (const p of s.projects) p.aliases.forEach((a) => put(norm(a), `p:${p.id}`));
  for (const m of s.modules) put(norm(m.name), `m:${m.id}`);

  const map = new Map<string, string>();
  const label = new Map<string, string>();

  for (const n of [...d.nodes, ...d.groups]) {
    const first = n.label.split('\n')[0].replace(MARKUP_TAG, '').trim();

    label.set(n.id, first);
    const e = elements.get(norm(first)) ?? elements.get(norm(n.id));

    if (e) {
      map.set(n.id, e);
      res.matched.push({ node: first, element: e });
    }
  }

  for (const n of d.nodes)
    if (!map.has(n.id))
      res.deviations.push({
        key: `inconnu|${n.id}`,
        kind: 'inconnu',
        title: `« ${label.get(n.id)} » du diagramme n’existe pas dans le code`,
        detail: 'Aucun module, package ou canal ne porte ce nom.',
        locs: [],
      });

  const real = new Map<string, { locs: Loc[]; how: string }>();

  const link = (a: string, b: string, locs: Loc[], how: string) => {
    const k = `${a}>${b}`;
    const o = real.get(k);

    if (o) {
      if (!o.how.includes(how)) o.how += `, ${how}`;
    } else real.set(k, { locs, how });
  };

  for (const l of s.links) {
    if (l.kind === 'library' && !s.refs.some((r) => r.from === l.from && r.to === l.to && r.uses)) continue;

    link(
      `p:${l.from}`,
      `p:${l.to}`,
      l.evidence,
      l.kind === 'library' ? 'bibliothèque' : `${l.kind} ${l.label}`,
    );
  }

  for (const i of s.interfaces)
    if (i.kind === 'message' && i.resolved) {
      const c = `c:${i.tech}:${i.channel}`;

      if (i.role === 'publish') link(`p:${i.project}`, c, [i.loc], 'émission');
      else link(c, `p:${i.project}`, [i.loc], 'abonnement');
    }

  for (const e of s.moduleEdges) link(`m:${e.from}`, `m:${e.to}`, [], `${e.weight} fichier(s)`);

  const members = (g: string): string[] => [
    ...d.nodes.filter((n) => n.group === g).map((n) => n.id),
    ...d.groups.filter((x) => x.parent === g).flatMap((x) => members(x.id)),
  ];

  const expand = (id: string) => (map.has(id) || !d.groups.some((g) => g.id === id) ? [id] : members(id));
  const wanted = new Set<string>();

  for (const e of d.edges)
    for (const a of expand(e.from))
      for (const b of expand(e.to)) {
        const [x, y] = [map.get(a), map.get(b)];

        if (!x || !y) continue;
        wanted.add(`${x}>${y}`);
        if (real.has(`${x}>${y}`)) res.respected++;
        // Un lien entre groupes autorise sans exiger chaque combinaison.
        else if (a === e.from && b === e.to)
          res.deviations.push({
            key: `manquant|${x}>${y}`,
            kind: 'manquant',
            title: `Lien prévu mais absent : ${label.get(a)} → ${label.get(b)}`,
            detail: `Présent dans le diagramme${e.label ? ` (« ${e.label} »)` : ''}, introuvable dans le code.`,
            locs: [],
          });
      }

  const known = new Set(map.values());

  for (const [k, v] of real) {
    const [a, b] = k.split('>');

    if (!known.has(a) || !known.has(b) || wanted.has(k) || a === b) continue;
    // Un lien par message direct est couvert si le canal intermédiaire est dessiné.
    if (
      MESSAGE_PREFIX.test(v.how) &&
      !v.how.includes(', ') &&
      s.links.some(
        (l) =>
          l.kind === 'message' && `p:${l.from}` === a && `p:${l.to}` === b && known.has(`c:${l.channel}`),
      )
    )
      continue;
    const nm = (e: string) => [...map].find(([, x]) => x === e)?.[0];

    res.deviations.push({
      key: `imprévu|${k}`,
      kind: 'imprévu',
      title: `Lien non prévu : ${label.get(nm(a)!)} → ${label.get(nm(b)!)}`,
      detail: `Présent dans le code (${v.how}), absent du diagramme.`,
      locs: v.locs.slice(0, 3),
    });
  }

  return res;
}

function classes(s: Snapshot, d: Diagram): Conformity {
  const res: Conformity = { matched: [], deviations: [], respected: 0 };
  const map = new Map<string, string>();

  for (const n of d.nodes) {
    const t =
      s.types.find((x) => x.name === n.label) ??
      s.types.find((x) => x.name === n.id) ??
      s.types.find((x) => norm(x.name) === norm(n.label));

    if (!t) {
      res.deviations.push({
        key: `inconnu|${n.id}`,
        kind: 'inconnu',
        title: `Type prévu mais absent : ${n.label}`,
        detail: 'Aucun type du code ne porte ce nom.',
        locs: [],
      });

      continue;
    }

    map.set(n.id, t.id);
    res.matched.push({ node: n.label, element: t.id });

    for (const m of n.members) {
      const name = METHOD_NAME.exec(m)?.[1] ?? LAST_NAME.exec(m.replace(TYPE_SUFFIX, ''))?.[1];

      if (!name || m.startsWith('…') || t.variants.includes(name)) continue;
      if (
        !t.methods.some((x) => x.name === name) &&
        !t.fields.some((x) => x.name === name) &&
        !m.includes('…')
      )
        res.deviations.push({
          key: `membre|${t.id}.${name}`,
          kind: 'manquant',
          title: `Membre prévu mais absent : ${t.name}.${name}`,
          detail: `Déclaré dans le diagramme : \`${m}\`.`,
          locs: [{ file: t.file, line: t.line }],
        });
    }
  }

  const has = new Map(s.typeEdges.map((e) => [`${e.from}>${e.to}`, e.kind]));
  const by = new Map(s.types.map((t) => [t.id, t]));
  const wanted = new Set<string>();

  for (const e of d.edges) {
    const [a, b] = [map.get(e.from), map.get(e.to)];

    if (!a || !b) continue;
    const k = `${a}>${b}`;

    wanted.add(k);
    const got = has.get(k);
    const inherit = (x?: string) => x === 'extends' || x === 'implements';

    if (got && (!inherit(e.kind) || inherit(got))) res.respected++;
    else
      res.deviations.push({
        key: `manquant|${k}`,
        kind: 'manquant',
        title: `Relation prévue mais absente : ${by.get(a)!.name} → ${by.get(b)!.name}`,
        detail: `Le diagramme attend « ${e.kind} »${got ? `, le code a « ${got} »` : ''}.`,
        locs: [{ file: by.get(a)!.file, line: by.get(a)!.line }],
      });
  }

  const known = new Set(map.values());

  for (const [k, kind] of has) {
    const i = k.indexOf('>');
    const [a, b] = [k.slice(0, i), k.slice(i + 1)];

    if (known.has(a) && known.has(b) && !wanted.has(k))
      res.deviations.push({
        key: `imprévu|${k}`,
        kind: 'imprévu',
        title: `Relation non prévue : ${by.get(a)!.name} → ${by.get(b)!.name}`,
        detail: `Le code a « ${kind} », absent du diagramme.`,
        locs: [{ file: by.get(a)!.file, line: by.get(a)!.line }],
      });
  }

  return res;
}
