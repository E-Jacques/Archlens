// Architecture des classes d'un module ou d'un système, tirée des types et de leurs liens.
import type { TypeKind, EdgeKind } from '@archlens/core/model.ts';
import { unique } from '../lib/text.ts';
import { types, VIEW, type TypeEdge, type TypeRow } from './data.ts';
import { projectName } from './map.ts';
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

export const edgesBy = (side: 0 | 1): Map<string, TypeEdge[]> => {
  const groups = new Map<string, TypeEdge[]>();

  VIEW.typeEdges.forEach((edge) =>
    (groups.get(edge[side]) ?? groups.set(edge[side], []).get(edge[side])!).push(edge),
  );

  return groups;
};

export const outgoingEdges = edgesBy(0);
export const incomingEdges = edgesBy(1);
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
  const groups = new Map<string, TypeRow[]>();

  VIEW.types.forEach((node) =>
    (groups.get(node.project) ?? groups.set(node.project, []).get(node.project)!).push(node),
  );

  return (id: string): TypeRow[] => groups.get(id) ?? [];
})();
export const packagesOf = (id: string) =>
  VIEW.packages.filter((packageView) => packageView.project === id && packageView.types);

/** Packages pris dans un même cycle : leurs liens croisés se dessinent en rouge. */
export const inCycle = (first: string, second: string): boolean => {
  const [node, otherNode] = [types.get(first), types.get(second)];

  if (!node || !otherNode || node.package === otherNode.package) return false;
  const [item, other] = [`${node.project}::${node.package}`, `${otherNode.project}::${otherNode.package}`];

  return VIEW.cycles.packages.some((cycle) => cycle.includes(item) && cycle.includes(other));
};

export const safe = (text: string): string =>
  text
    .replace(DOUBLE_QUOTES, "'")
    .replace(BRACES_OR_LINE_BREAKS, ' ')
    .replace(LESS_THAN, '‹')
    .replace(GREATER_THAN, '›')
    .replace(HASHES, '')
    .replace(SEMICOLONS, ',');
export const cutText = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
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
  options: { level?: number; max?: number; byModule?: boolean; first?: string } = {},
): Source {
  return new ClassDiagram(list, options).run();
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

  constructor(
    list: TypeRow[],
    options: { level?: number; max?: number; byModule?: boolean; first?: string } = {},
  ) {
    this.list = list;
    this.options = options;
    this.level = this.options.level ?? 1;
    this.byModule = this.options.byModule ?? false;
    this.inside = new Set(this.list.map((node) => node.id));
  }

  run(): Source {
    let max = this.options.max ?? MOST_CLASSES;

    const first = this.options.first;

    const degree = new Map(this.list.map((node) => [node.id, this.links(node.id).length]));

    const linked = this.list
      .filter((node) => degree.get(node.id))
      .sort((first, second) => degree.get(second.id)! - degree.get(first.id)!);

    // La classe demandée et ses voisines passent avant les plus reliées.
    if (first) {
      const near = new Set([first, ...this.links(first).flatMap((edge) => [edge[0], edge[1]])]);

      linked.sort((first, second) => Number(near.has(second.id)) - Number(near.has(first.id)));
      max = Math.max(max, near.size);
    }

    const shown = linked.slice(0, max);

    const keep = new Set(shown.map((node) => node.id));

    this.drawn = shown.filter((node) =>
      this.links(node.id).some((edge) => keep.has(edge[0]) && keep.has(edge[1])),
    );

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
      alone: this.list.filter((node) => !degree.get(node.id)),
    };
  }

  private nameClasses(): void {
    for (const node of this.drawn) {
      const base = `c_${node.name.replace(NON_WORDS, '_') || 'x'}`;
      let id = base;

      for (let index = 2; this.used.has(id); index++) id = `${base}_${index}`;
      this.used.add(id);
      this.ids.set(node.id, id);
      this.targets[id] = node.id;
    }
  }

  private drawBodies(): void {
    if (this.byModule)
      unique(this.drawn.map((node) => node.project)).forEach((path, index) => {
        this.out.push(`  namespace m${index + 1}["${safe(projectName(path))}"] {`);
        this.drawn.filter((node) => node.project === path).forEach((node) => this.body(node, '    '));
        this.out.push('  }');
      });
    else this.drawn.forEach((node) => this.body(node, '  '));
  }

  private drawLinks(): void {
    // Un seul trait par couple : le lien le plus fort l'emporte.
    const kinds = Object.keys(ARROW);

    const pairs = new Map<string, TypeEdge>();

    for (const node of this.drawn)
      for (const edge of outgoingEdges.get(node.id) ?? [])
        if (this.ids.has(edge[1]) && edge[0] !== edge[1]) {
          const key = `${edge[0]}>${edge[1]}`;

          if (!pairs.has(key) || kinds.indexOf(edge[2]) < kinds.indexOf(pairs.get(key)![2]))
            pairs.set(key, edge);
        }

    for (const [first, second, kind] of pairs.values())
      this.out.push(
        `  ${this.ids.get(first)} ${ARROW[kind]} ${this.ids.get(second)}${kind === 'creates' ? ' : crée' : ''}`,
      );
  }

  private links(id: string): (readonly [string, string, EdgeKind])[] {
    return [...(outgoingEdges.get(id) ?? []), ...(incomingEdges.get(id) ?? [])].filter(
      (edge) => this.inside.has(edge[0]) && this.inside.has(edge[1]) && edge[0] !== edge[1],
    );
  }

  private body(node: TypeRow, pad: string): void {
    const rows: string[] = [];

    if (node.role) rows.push(`<<${node.role}>>`);
    else if (node.kind !== 'class' || node.abstract)
      rows.push(`<<${node.kind === 'class' ? 'abstraite' : KIND[node.kind]}>>`);

    if (this.level) {
      // Ce qui change passe devant, et n'est jamais caché.
      const own = membersOf(node);
      const mark: Record<string, string> = { ajouté: '+ ', retiré: '− ', modifié: '~ ' };

      const more = (members: Member[], count: number) => {
        count = Math.max(count, members.filter((member) => member.status).length);

        members
          .slice(0, count)
          .forEach((member) =>
            rows.push(cutText(`${mark[member.status!] ?? ''}${safe(member.text)}`, MOST_MEMBER_TEXT)),
          );

        if (members.length > count) rows.push(`… ${members.length - count} de plus`);
      };

      more(own.fields, MOST_MEMBERS);
      if (this.level > 1)
        more(
          own.methods.map((member) =>
            member.text.includes('(') ? member : { ...member, text: `${member.text}()` },
          ),
          MOST_MEMBERS,
        );
    }

    this.out.push(
      `${pad}class ${this.ids.get(node.id)}["${safe(node.name)}"]${rows.length ? ' {' : ''}`,
      ...rows.map((row) => `${pad}  ${row}`),
      ...(rows.length ? [`${pad}}`] : []),
    );
  }
}
