// Architecture des classes d'un module ou d'un système, tirée des types et de leurs liens.
import type { TypeKind, EdgeKind } from '@archlens/core/model.ts';
import { uniq } from '../lib/text.ts';
import { types, V, type TypeEdge, type TypeRow } from './data.ts';
import { pname } from './map.ts';
import { membersOf, type Member } from './members.ts';

const MOST_CLASSES = 30;
/** Au-delà, le diagramme se lit mieux de gauche à droite. */
const MOST_TOP_DOWN = 7;
const MOST_MEMBER_TEXT = 60;
const MOST_MEMBERS = 6;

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
  source: string;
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
  o: { level?: number; max?: number; byModule?: boolean; first?: string } = {},
): Source {
  return new ClassDiagram(list, o).run();
}

class ClassDiagram {
  private readonly list: TypeRow[];
  private readonly options: { level?: number; max?: number; byModule?: boolean; first?: string };
  private readonly level: number;
  private readonly byModule: boolean;
  private readonly inside: Set<string>;
  // Une classe reliée seulement à des classes masquées flotterait seule dans le dessin.
  private drawn!: {
    lines: Record<string, [number, number]>;
    status: 'ajouté' | 'supprimé' | 'déplacé' | 'modifié' | undefined;
    changes: string[] | undefined;
    fields: string[];
    methods: string[];
    fanIn: number;
    fanOut: number;
    id: string;
    name: string;
    kind: TypeKind;
    role: string | undefined;
    abstract: boolean;
    file: string;
    line: number;
    project: string;
    package: string;
    extends: string[];
    implements: string[];
    variants: string[];
  }[];
  private readonly ids = new Map<string, string>();
  private readonly used = new Set<string>();
  private readonly targets: Record<string, string> = {};
  private out!: string[];

  constructor(list: TypeRow[], o: { level?: number; max?: number; byModule?: boolean; first?: string } = {}) {
    this.list = list;
    this.options = o;
    this.level = this.options.level ?? 1;
    this.byModule = this.options.byModule ?? false;
    this.inside = new Set(this.list.map((t) => t.id));
  }

  run(): Source {
    let max = this.options.max ?? MOST_CLASSES;

    const first = this.options.first;

    const degree = new Map(this.list.map((t) => [t.id, this.links(t.id).length]));

    const linked = this.list
      .filter((t) => degree.get(t.id))
      .sort((a, b) => degree.get(b.id)! - degree.get(a.id)!);

    // La classe demandée et ses voisines passent avant les plus reliées.
    if (first) {
      const near = new Set([first, ...this.links(first).flatMap((e) => [e[0], e[1]])]);

      linked.sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id)));
      max = Math.max(max, near.size);
    }

    const shown = linked.slice(0, max);

    const keep = new Set(shown.map((t) => t.id));

    this.drawn = shown.filter((t) => this.links(t.id).some((e) => keep.has(e[0]) && keep.has(e[1])));

    this.nameClasses();

    this.out = [
      'classDiagram',
      `  direction ${this.byModule || this.drawn.length > MOST_TOP_DOWN ? 'LR' : 'TB'}`,
    ];

    this.drawBodies();
    this.drawLinks();

    return {
      source: this.out.join('\n'),
      targets: this.targets,
      drawn: this.drawn,
      hidden: linked.length - this.drawn.length,
      alone: this.list.filter((t) => !degree.get(t.id)),
    };
  }

  private nameClasses(): void {
    for (const t of this.drawn) {
      const base = `c_${t.name.replace(NON_WORDS, '_') || 'x'}`;
      let id = base;

      for (let i = 2; this.used.has(id); i++) id = `${base}_${i}`;
      this.used.add(id);
      this.ids.set(t.id, id);
      this.targets[id] = t.id;
    }
  }

  private drawBodies(): void {
    if (this.byModule)
      uniq(this.drawn.map((t) => t.project)).forEach((p, i) => {
        this.out.push(`  namespace m${i + 1}["${safe(pname(p))}"] {`);
        this.drawn.filter((t) => t.project === p).forEach((t) => this.body(t, '    '));
        this.out.push('  }');
      });
    else this.drawn.forEach((t) => this.body(t, '  '));
  }

  private drawLinks(): void {
    // Un seul trait par couple : le lien le plus fort l'emporte.
    const rank = Object.keys(ARROW);

    const pairs = new Map<string, TypeEdge>();

    for (const t of this.drawn)
      for (const e of outE.get(t.id) ?? [])
        if (this.ids.has(e[1]) && e[0] !== e[1]) {
          const k = `${e[0]}>${e[1]}`;

          if (!pairs.has(k) || rank.indexOf(e[2]) < rank.indexOf(pairs.get(k)![2])) pairs.set(k, e);
        }

    for (const [a, b, k] of pairs.values())
      this.out.push(`  ${this.ids.get(a)} ${ARROW[k]} ${this.ids.get(b)}${k === 'creates' ? ' : crée' : ''}`);
  }

  private links(id: string): (readonly [string, string, EdgeKind])[] {
    return [...(outE.get(id) ?? []), ...(inE.get(id) ?? [])].filter(
      (e) => this.inside.has(e[0]) && this.inside.has(e[1]) && e[0] !== e[1],
    );
  }

  private body(t: TypeRow, pad: string): void {
    const rows: string[] = [];

    if (t.role) rows.push(`<<${t.role}>>`);
    else if (t.kind !== 'class' || t.abstract)
      rows.push(`<<${t.kind === 'class' ? 'abstraite' : KIND[t.kind]}>>`);

    if (this.level) {
      // Ce qui change passe devant, et n'est jamais caché.
      const own = membersOf(t);
      const mark: Record<string, string> = { ajouté: '+ ', retiré: '− ', modifié: '~ ' };

      const more = (xs: Member[], k: number) => {
        k = Math.max(k, xs.filter((x) => x.status).length);

        xs.slice(0, k).forEach((x) =>
          rows.push(cutText(`${mark[x.status!] ?? ''}${safe(x.text)}`, MOST_MEMBER_TEXT)),
        );

        if (xs.length > k) rows.push(`… ${xs.length - k} de plus`);
      };

      more(own.fields, MOST_MEMBERS);
      if (this.level > 1)
        more(
          own.methods.map((m) => (m.text.includes('(') ? m : { ...m, text: `${m.text}()` })),
          MOST_MEMBERS,
        );
    }

    this.out.push(
      `${pad}class ${this.ids.get(t.id)}["${safe(t.name)}"]${rows.length ? ' {' : ''}`,
      ...rows.map((r) => `${pad}  ${r}`),
      ...(rows.length ? [`${pad}}`] : []),
    );
  }
}
