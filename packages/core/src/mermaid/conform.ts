import type { SourceLocation, Snapshot, EdgeKind, TypeDeclaration } from '../model.ts';
import type { Diagram } from './parse.ts';

const MAX_PLACES = 3;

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
  locs: SourceLocation[];
}
export interface Conformity {
  matched: { node: string; element: string }[];
  deviations: Deviation[];
  respected: number;
}

const normalize = (text: string) => text.toLowerCase().replace(NON_ALPHANUMERIC, '');

/** Compare un diagramme d'architecture cible au code réel. */
export function conform(snapshot: Snapshot, diagram: Diagram): Conformity {
  return diagram.type === 'classDiagram' ? classes(snapshot, diagram) : modules(snapshot, diagram);
}

function modules(snapshot: Snapshot, diagram: Diagram): Conformity {
  return new ModuleCheck(snapshot, diagram).run();
}

class ModuleCheck {
  private readonly snapshot: Snapshot;
  private readonly diagram: Diagram;
  private readonly conformity: Conformity = { matched: [], deviations: [], respected: 0 };
  // Un nœud désigne un module (nom, chemin, alias réseau), un package ou un canal.
  private readonly elements = new Map<string, string>();
  private readonly map = new Map<string, string>();
  private readonly label = new Map<string, string>();
  private readonly real = new Map<string, { locs: SourceLocation[]; how: string }>();
  private readonly wanted = new Set<string>();
  private known!: Set<string>;

  constructor(snapshot: Snapshot, diagram: Diagram) {
    this.snapshot = snapshot;
    this.diagram = diagram;
  }

  run(): Conformity {
    this.indexElements();

    this.matchNodes();

    this.readLinks();

    this.checkWanted();
    this.known = new Set(this.map.values());

    this.findUndrawn();

    return this.conformity;
  }

  private indexElements(): void {
    for (const project of this.snapshot.projects)
      if (
        project.files ||
        !this.snapshot.projects.some(
          (otherProject) => otherProject.files && otherProject.name === project.name,
        )
      ) {
        this.put(normalize(project.name), `p:${project.id}`);
        this.put(normalize(project.id), `p:${project.id}`);
      }

    for (const link of this.snapshot.links)
      if (link.channel) {
        this.put(normalize(link.label), `c:${link.channel}`);
        this.put(normalize(link.channel), `c:${link.channel}`);
      }

    for (const point of this.snapshot.interfaces)
      if (point.kind === 'message' && point.resolved)
        this.put(normalize(point.channel!), `c:${point.tech}:${point.channel}`);

    for (const project of this.snapshot.projects)
      project.aliases.forEach((alias) => this.put(normalize(alias), `p:${project.id}`));

    for (const module of this.snapshot.modules) this.put(normalize(module.name), `m:${module.id}`);
  }

  private matchNodes(): void {
    for (const node of [...this.diagram.nodes, ...this.diagram.groups]) {
      const first = node.label.split('\n')[0].replace(MARKUP_TAG, '').trim();

      this.label.set(node.id, first);
      const text = this.elements.get(normalize(first)) ?? this.elements.get(normalize(node.id));

      if (text) {
        this.map.set(node.id, text);
        this.conformity.matched.push({ node: first, element: text });
      }
    }

    for (const node of this.diagram.nodes)
      if (!this.map.has(node.id))
        this.conformity.deviations.push({
          key: `inconnu|${node.id}`,
          kind: 'inconnu',
          title: `« ${this.label.get(node.id)} » du diagramme n’existe pas dans le code`,
          detail: 'Aucun module, package ou canal ne porte ce nom.',
          locs: [],
        });
  }

  private readLinks(): void {
    for (const link of this.snapshot.links) {
      if (
        link.kind === 'library' &&
        !this.snapshot.refs.some(
          (reference) => reference.from === link.from && reference.to === link.to && reference.uses,
        )
      )
        continue;

      this.link(
        `p:${link.from}`,
        `p:${link.to}`,
        link.evidence,
        link.kind === 'library' ? 'bibliothèque' : `${link.kind} ${link.label}`,
      );
    }

    for (const point of this.snapshot.interfaces)
      if (point.kind === 'message' && point.resolved) {
        const channelId = `c:${point.tech}:${point.channel}`;

        if (point.role === 'publish') this.link(`p:${point.project}`, channelId, [point.loc], 'émission');
        else this.link(channelId, `p:${point.project}`, [point.loc], 'abonnement');
      }

    for (const edge of this.snapshot.moduleEdges)
      this.link(`m:${edge.from}`, `m:${edge.to}`, [], `${edge.weight} fichier(s)`);
  }

  private checkWanted(): void {
    for (const edge of this.diagram.edges)
      for (const first of this.expand(edge.from))
        for (const second of this.expand(edge.to)) {
          const [item, other] = [this.map.get(first), this.map.get(second)];

          if (!item || !other) continue;
          this.wanted.add(`${item}>${other}`);
          if (this.real.has(`${item}>${other}`)) this.conformity.respected++;
          // Un lien entre groupes autorise sans exiger chaque combinaison.
          else if (first === edge.from && second === edge.to)
            this.conformity.deviations.push({
              key: `manquant|${item}>${other}`,
              kind: 'manquant',
              title: `Lien prévu mais absent : ${this.label.get(first)} → ${this.label.get(second)}`,
              detail: `Présent dans le diagramme${edge.label ? ` (« ${edge.label} »)` : ''}, introuvable dans le code.`,
              locs: [],
            });
        }
  }

  private findUndrawn(): void {
    for (const [key, found] of this.real) {
      const [first, second] = key.split('>');

      if (!this.known.has(first) || !this.known.has(second) || this.wanted.has(key) || first === second)
        continue;
      // Un lien par message direct est couvert si le canal intermédiaire est dessiné.
      if (
        MESSAGE_PREFIX.test(found.how) &&
        !found.how.includes(', ') &&
        this.snapshot.links.some(
          (link) =>
            link.kind === 'message' &&
            `p:${link.from}` === first &&
            `p:${link.to}` === second &&
            this.known.has(`c:${link.channel}`),
        )
      )
        continue;
      const nameOf = (text: string) => [...this.map].find(([, item]) => item === text)?.[0];

      this.conformity.deviations.push({
        key: `imprévu|${key}`,
        kind: 'imprévu',
        title: `Lien non prévu : ${this.label.get(nameOf(first)!)} → ${this.label.get(nameOf(second)!)}`,
        detail: `Présent dans le code (${found.how}), absent du diagramme.`,
        locs: found.locs.slice(0, MAX_PLACES),
      });
    }
  }

  private put(key: string, value: string): void {
    if (key && !this.elements.has(key)) this.elements.set(key, value);
  }

  private link(first: string, second: string, locations: SourceLocation[], how: string): void {
    const key = `${first}>${second}`;
    const found = this.real.get(key);

    if (found) {
      if (!found.how.includes(how)) found.how += `, ${how}`;
    } else this.real.set(key, { locs: locations, how });
  }

  private members(text: string): string[] {
    return [
      ...this.diagram.nodes.filter((node) => node.group === text).map((node) => node.id),
      ...this.diagram.groups
        .filter((group) => group.parent === text)
        .flatMap((group) => this.members(group.id)),
    ];
  }

  private expand(id: string): string[] {
    return this.map.has(id) || !this.diagram.groups.some((group) => group.id === id)
      ? [id]
      : this.members(id);
  }
}

function classes(snapshot: Snapshot, diagram: Diagram): Conformity {
  return new ClassCheck(snapshot, diagram).run();
}

class ClassCheck {
  private readonly diagram: Diagram;
  private readonly snapshot: Snapshot;
  private readonly conformity: Conformity = { matched: [], deviations: [], respected: 0 };
  private readonly map = new Map<string, string>();
  private has!: Map<string, EdgeKind>;
  private by!: Map<string, TypeDeclaration>;
  private readonly wanted = new Set<string>();
  private known!: Set<string>;

  constructor(snapshot: Snapshot, diagram: Diagram) {
    this.diagram = diagram;
    this.snapshot = snapshot;
  }

  run(): Conformity {
    this.matchNodes();
    this.has = new Map(this.snapshot.typeEdges.map((edge) => [`${edge.from}>${edge.to}`, edge.kind]));

    this.by = new Map(this.snapshot.types.map((type) => [type.id, type]));

    this.checkEdges();
    this.known = new Set(this.map.values());

    this.findUndrawn();

    return this.conformity;
  }

  private matchNodes(): void {
    for (const node of this.diagram.nodes) {
      const type =
        this.snapshot.types.find((type) => type.name === node.label) ??
        this.snapshot.types.find((type) => type.name === node.id) ??
        this.snapshot.types.find((type) => normalize(type.name) === normalize(node.label));

      if (!type) {
        this.conformity.deviations.push({
          key: `inconnu|${node.id}`,
          kind: 'inconnu',
          title: `Type prévu mais absent : ${node.label}`,
          detail: 'Aucun type du code ne porte ce nom.',
          locs: [],
        });

        continue;
      }

      this.map.set(node.id, type.id);
      this.conformity.matched.push({ node: node.label, element: type.id });

      for (const member of node.members) {
        const name = METHOD_NAME.exec(member)?.[1] ?? LAST_NAME.exec(member.replace(TYPE_SUFFIX, ''))?.[1];

        if (!name || member.startsWith('…') || type.variants.includes(name)) continue;
        if (
          !type.methods.some((callable) => callable.name === name) &&
          !type.fields.some((field) => field.name === name) &&
          !member.includes('…')
        )
          this.conformity.deviations.push({
            key: `membre|${type.id}.${name}`,
            kind: 'manquant',
            title: `Membre prévu mais absent : ${type.name}.${name}`,
            detail: `Déclaré dans le diagramme : \`${member}\`.`,
            locs: [{ file: type.file, line: type.line }],
          });
      }
    }
  }

  private checkEdges(): void {
    for (const edge of this.diagram.edges) {
      const [first, second] = [this.map.get(edge.from), this.map.get(edge.to)];

      if (!first || !second) continue;
      const key = `${first}>${second}`;

      this.wanted.add(key);
      const got = this.has.get(key);
      const inherit = (item?: string) => item === 'extends' || item === 'implements';

      if (got && (!inherit(edge.kind) || inherit(got))) this.conformity.respected++;
      else
        this.conformity.deviations.push({
          key: `manquant|${key}`,
          kind: 'manquant',
          title: `Relation prévue mais absente : ${this.by.get(first)!.name} → ${this.by.get(second)!.name}`,
          detail: `Le diagramme attend « ${edge.kind} »${got ? `, le code a « ${got} »` : ''}.`,
          locs: [{ file: this.by.get(first)!.file, line: this.by.get(first)!.line }],
        });
    }
  }

  private findUndrawn(): void {
    for (const [key, kind] of this.has) {
      const index = key.indexOf('>');
      const [first, second] = [key.slice(0, index), key.slice(index + 1)];

      if (this.known.has(first) && this.known.has(second) && !this.wanted.has(key))
        this.conformity.deviations.push({
          key: `imprévu|${key}`,
          kind: 'imprévu',
          title: `Relation non prévue : ${this.by.get(first)!.name} → ${this.by.get(second)!.name}`,
          detail: `Le code a « ${kind} », absent du diagramme.`,
          locs: [{ file: this.by.get(first)!.file, line: this.by.get(first)!.line }],
        });
    }
  }
}
