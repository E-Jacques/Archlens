// Architecture des classes d'un module ou d'un système, tirée des types et de leurs liens.
import { uniq } from '../lib/text.ts';
import { types, V, type TypeEdge, type TypeRow } from './data.ts';
import { pname } from './map.ts';
import { membersOf, type Member } from './members.ts';

const DOUBLE_QUOTES = /"/g;
const BRACES_OR_LINE_BREAKS = /[{}\r\n]/g;
const LESS_THAN = /</g;
const GREATER_THAN = />/g;
const HASHES = /#/g;
const SEMICOLONS = /;/g;
const NON_WORDS = /\W+/g;

export const edgesBy = (i: 0 | 1): Map<string, TypeEdge[]> => {
  const m = new Map<string, TypeEdge[]>();

  V.typeEdges.forEach((e) => (m.get(e[i]) ?? m.set(e[i], []).get(e[i])!).push(e));

  return m;
};

export const outE = edgesBy(0);
export const inE = edgesBy(1);
export const VERB: Record<string, [string, string]> = {
  extends: ['hérite de', 'est la base de'],
  implements: ['réalise', 'est réalisé par'],
  holds: ['contient', 'est contenu dans'],
  creates: ['crée', 'est créé par'],
  uses: ['utilise', 'est utilisé par'],
};
export const KIND: Record<string, string> = {
  class: 'classe',
  interface: 'interface',
  enum: 'énumération',
  struct: 'structure',
  trait: 'trait',
  record: 'record',
  alias: 'alias de type',
};
export const typesOf = (() => {
  const m = new Map<string, TypeRow[]>();

  V.types.forEach((t) => (m.get(t.project) ?? m.set(t.project, []).get(t.project)!).push(t));

  return (id: string): TypeRow[] => m.get(id) ?? [];
})();
export const packagesOf = (id: string) => V.packages.filter((p) => p.project === id && p.types);

/** Packages pris dans un même cycle : leurs liens croisés se dessinent en rouge. */
export const inCycle = (a: string, b: string): boolean => {
  const [p, q] = [types.get(a), types.get(b)];

  if (!p || !q || p.package === q.package) return false;
  const [x, y] = [`${p.project}::${p.package}`, `${q.project}::${q.package}`];

  return V.cycles.packages.some((c) => c.includes(x) && c.includes(y));
};

export const safe = (s: string): string =>
  s
    .replace(DOUBLE_QUOTES, "'")
    .replace(BRACES_OR_LINE_BREAKS, ' ')
    .replace(LESS_THAN, '‹')
    .replace(GREATER_THAN, '›')
    .replace(HASHES, '')
    .replace(SEMICOLONS, ',');
export const cutText = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
export const ARROW: Record<TypeEdge[2], string> = {
  extends: '--|>',
  implements: '..|>',
  holds: '-->',
  creates: '..>',
  uses: '..>',
};
export interface Source {
  src: string;
  /** Identifiant Mermaid → type. */ targets: Record<string, string>;
  drawn: TypeRow[];
  hidden: number;
  alone: TypeRow[];
}

/**
 * Source Mermaid. `level` : 0 noms, 1 propriétés, 2 propriétés et méthodes. `max` : au-delà, seules les classes les plus reliées ; `first` : celle qu'on garde toujours, avec ses voisines.
 * Avec `byModule`, chaque module devient un cadre.
 */
export function classSource(
  list: TypeRow[],
  {
    level = 1,
    max = 30,
    byModule = false,
    first,
  }: { level?: number; max?: number; byModule?: boolean; first?: string } = {},
): Source {
  const inside = new Set(list.map((t) => t.id));

  const links = (id: string) =>
    [...(outE.get(id) ?? []), ...(inE.get(id) ?? [])].filter(
      (e) => inside.has(e[0]) && inside.has(e[1]) && e[0] !== e[1],
    );

  const degree = new Map(list.map((t) => [t.id, links(t.id).length]));
  const linked = list.filter((t) => degree.get(t.id)).sort((a, b) => degree.get(b.id)! - degree.get(a.id)!);

  // La classe demandée et ses voisines passent avant les plus reliées.
  if (first) {
    const near = new Set([first, ...links(first).flatMap((e) => [e[0], e[1]])]);

    linked.sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id)));
    max = Math.max(max, near.size);
  }

  const shown = linked.slice(0, max);
  const keep = new Set(shown.map((t) => t.id));
  // Une classe reliée seulement à des classes masquées flotterait seule dans le dessin.
  const drawn = shown.filter((t) => links(t.id).some((e) => keep.has(e[0]) && keep.has(e[1])));
  const ids = new Map<string, string>();
  const used = new Set<string>();
  const targets: Record<string, string> = {};

  for (const t of drawn) {
    const base = `c_${t.name.replace(NON_WORDS, '_') || 'x'}`;
    let id = base;

    for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
    used.add(id);
    ids.set(t.id, id);
    targets[id] = t.id;
  }

  const out = ['classDiagram', `  direction ${byModule || drawn.length > 7 ? 'LR' : 'TB'}`];

  const body = (t: TypeRow, pad: string) => {
    const rows: string[] = [];

    if (t.role) rows.push(`<<${t.role}>>`);
    else if (t.kind !== 'class' || t.abstract)
      rows.push(`<<${t.kind === 'class' ? 'abstraite' : KIND[t.kind]}>>`);

    if (level) {
      // Ce qui change passe devant, et n'est jamais caché.
      const own = membersOf(t);
      const mark: Record<string, string> = { ajouté: '+ ', retiré: '− ', modifié: '~ ' };

      const more = (xs: Member[], k: number) => {
        k = Math.max(k, xs.filter((x) => x.status).length);
        xs.slice(0, k).forEach((x) => rows.push(cutText(`${mark[x.status!] ?? ''}${safe(x.text)}`, 60)));
        if (xs.length > k) rows.push(`… ${xs.length - k} de plus`);
      };

      more(own.fields, 6);
      if (level > 1)
        more(
          own.methods.map((m) => (m.text.includes('(') ? m : { ...m, text: `${m.text}()` })),
          6,
        );
    }

    out.push(
      `${pad}class ${ids.get(t.id)}["${safe(t.name)}"]${rows.length ? ' {' : ''}`,
      ...rows.map((r) => `${pad}  ${r}`),
      ...(rows.length ? [`${pad}}`] : []),
    );
  };

  if (byModule)
    uniq(drawn.map((t) => t.project)).forEach((p, i) => {
      out.push(`  namespace m${i + 1}["${safe(pname(p))}"] {`);
      drawn.filter((t) => t.project === p).forEach((t) => body(t, '    '));
      out.push('  }');
    });
  else drawn.forEach((t) => body(t, '  '));
  // Un seul trait par couple : le lien le plus fort l'emporte.
  const rank = Object.keys(ARROW);
  const pairs = new Map<string, TypeEdge>();

  for (const t of drawn)
    for (const e of outE.get(t.id) ?? [])
      if (ids.has(e[1]) && e[0] !== e[1]) {
        const k = `${e[0]}>${e[1]}`;

        if (!pairs.has(k) || rank.indexOf(e[2]) < rank.indexOf(pairs.get(k)![2])) pairs.set(k, e);
      }

  for (const [a, b, k] of pairs.values())
    out.push(`  ${ids.get(a)} ${ARROW[k]} ${ids.get(b)}${k === 'creates' ? ' : crée' : ''}`);

  return {
    src: out.join('\n'),
    targets,
    drawn,
    hidden: linked.length - drawn.length,
    alone: list.filter((t) => !degree.get(t.id)),
  };
}
