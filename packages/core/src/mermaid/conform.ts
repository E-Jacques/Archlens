import type { Loc, Snapshot, EdgeKind, TypeDecl } from '../model.ts';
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
  return new ModuleCheck(s, d).run();
}

class ModuleCheck {
  private readonly snapshot: Snapshot;
  private readonly diagram: Diagram;
  private readonly conformity: Conformity = { matched: [], deviations: [], respected: 0 };
  // Un nœud désigne un module (nom, chemin, alias réseau), un package ou un canal.
  private readonly elements = new Map<string, string>();
  private readonly map = new Map<string, string>();
  private readonly label = new Map<string, string>();
  private readonly real = new Map<string, { locs: Loc[]; how: string }>();
  private readonly wanted = new Set<string>();
  private known!: Set<string>;

  constructor(s: Snapshot, d: Diagram) {
    this.snapshot = s;
    this.diagram = d;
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
    for (const p of this.snapshot.projects)
      if (p.files || !this.snapshot.projects.some((q) => q.files && q.name === p.name)) {
        this.put(norm(p.name), `p:${p.id}`);
        this.put(norm(p.id), `p:${p.id}`);
      }

    for (const l of this.snapshot.links)
      if (l.channel) {
        this.put(norm(l.label), `c:${l.channel}`);
        this.put(norm(l.channel), `c:${l.channel}`);
      }

    for (const i of this.snapshot.interfaces)
      if (i.kind === 'message' && i.resolved) this.put(norm(i.channel!), `c:${i.tech}:${i.channel}`);

    for (const p of this.snapshot.projects) p.aliases.forEach((a) => this.put(norm(a), `p:${p.id}`));

    for (const m of this.snapshot.modules) this.put(norm(m.name), `m:${m.id}`);
  }

  private matchNodes(): void {
    for (const n of [...this.diagram.nodes, ...this.diagram.groups]) {
      const first = n.label.split('\n')[0].replace(MARKUP_TAG, '').trim();

      this.label.set(n.id, first);
      const e = this.elements.get(norm(first)) ?? this.elements.get(norm(n.id));

      if (e) {
        this.map.set(n.id, e);
        this.conformity.matched.push({ node: first, element: e });
      }
    }

    for (const n of this.diagram.nodes)
      if (!this.map.has(n.id))
        this.conformity.deviations.push({
          key: `inconnu|${n.id}`,
          kind: 'inconnu',
          title: `« ${this.label.get(n.id)} » du diagramme n’existe pas dans le code`,
          detail: 'Aucun module, package ou canal ne porte ce nom.',
          locs: [],
        });
  }

  private readLinks(): void {
    for (const l of this.snapshot.links) {
      if (
        l.kind === 'library' &&
        !this.snapshot.refs.some((r) => r.from === l.from && r.to === l.to && r.uses)
      )
        continue;

      this.link(
        `p:${l.from}`,
        `p:${l.to}`,
        l.evidence,
        l.kind === 'library' ? 'bibliothèque' : `${l.kind} ${l.label}`,
      );
    }

    for (const i of this.snapshot.interfaces)
      if (i.kind === 'message' && i.resolved) {
        const c = `c:${i.tech}:${i.channel}`;

        if (i.role === 'publish') this.link(`p:${i.project}`, c, [i.loc], 'émission');
        else this.link(c, `p:${i.project}`, [i.loc], 'abonnement');
      }

    for (const e of this.snapshot.moduleEdges)
      this.link(`m:${e.from}`, `m:${e.to}`, [], `${e.weight} fichier(s)`);
  }

  private checkWanted(): void {
    for (const e of this.diagram.edges)
      for (const a of this.expand(e.from))
        for (const b of this.expand(e.to)) {
          const [x, y] = [this.map.get(a), this.map.get(b)];

          if (!x || !y) continue;
          this.wanted.add(`${x}>${y}`);
          if (this.real.has(`${x}>${y}`)) this.conformity.respected++;
          // Un lien entre groupes autorise sans exiger chaque combinaison.
          else if (a === e.from && b === e.to)
            this.conformity.deviations.push({
              key: `manquant|${x}>${y}`,
              kind: 'manquant',
              title: `Lien prévu mais absent : ${this.label.get(a)} → ${this.label.get(b)}`,
              detail: `Présent dans le diagramme${e.label ? ` (« ${e.label} »)` : ''}, introuvable dans le code.`,
              locs: [],
            });
        }
  }

  private findUndrawn(): void {
    for (const [k, v] of this.real) {
      const [a, b] = k.split('>');

      if (!this.known.has(a) || !this.known.has(b) || this.wanted.has(k) || a === b) continue;
      // Un lien par message direct est couvert si le canal intermédiaire est dessiné.
      if (
        MESSAGE_PREFIX.test(v.how) &&
        !v.how.includes(', ') &&
        this.snapshot.links.some(
          (l) =>
            l.kind === 'message' &&
            `p:${l.from}` === a &&
            `p:${l.to}` === b &&
            this.known.has(`c:${l.channel}`),
        )
      )
        continue;
      const nm = (e: string) => [...this.map].find(([, x]) => x === e)?.[0];

      this.conformity.deviations.push({
        key: `imprévu|${k}`,
        kind: 'imprévu',
        title: `Lien non prévu : ${this.label.get(nm(a)!)} → ${this.label.get(nm(b)!)}`,
        detail: `Présent dans le code (${v.how}), absent du diagramme.`,
        locs: v.locs.slice(0, MAX_PLACES),
      });
    }
  }

  private put(k: string, v: string): void {
    if (k && !this.elements.has(k)) this.elements.set(k, v);
  }

  private link(a: string, b: string, locs: Loc[], how: string): void {
    const k = `${a}>${b}`;
    const o = this.real.get(k);

    if (o) {
      if (!o.how.includes(how)) o.how += `, ${how}`;
    } else this.real.set(k, { locs, how });
  }

  private members(g: string): string[] {
    return [
      ...this.diagram.nodes.filter((n) => n.group === g).map((n) => n.id),
      ...this.diagram.groups.filter((x) => x.parent === g).flatMap((x) => this.members(x.id)),
    ];
  }

  private expand(id: string): string[] {
    return this.map.has(id) || !this.diagram.groups.some((g) => g.id === id) ? [id] : this.members(id);
  }
}

function classes(s: Snapshot, d: Diagram): Conformity {
  return new ClassCheck(s, d).run();
}

class ClassCheck {
  private readonly diagram: Diagram;
  private readonly snapshot: Snapshot;
  private readonly conformity: Conformity = { matched: [], deviations: [], respected: 0 };
  private readonly map = new Map<string, string>();
  private has!: Map<string, EdgeKind>;
  private by!: Map<string, TypeDecl>;
  private readonly wanted = new Set<string>();
  private known!: Set<string>;

  constructor(s: Snapshot, d: Diagram) {
    this.diagram = d;
    this.snapshot = s;
  }

  run(): Conformity {
    this.matchNodes();
    this.has = new Map(this.snapshot.typeEdges.map((e) => [`${e.from}>${e.to}`, e.kind]));

    this.by = new Map(this.snapshot.types.map((t) => [t.id, t]));

    this.checkEdges();
    this.known = new Set(this.map.values());

    this.findUndrawn();

    return this.conformity;
  }

  private matchNodes(): void {
    for (const n of this.diagram.nodes) {
      const t =
        this.snapshot.types.find((x) => x.name === n.label) ??
        this.snapshot.types.find((x) => x.name === n.id) ??
        this.snapshot.types.find((x) => norm(x.name) === norm(n.label));

      if (!t) {
        this.conformity.deviations.push({
          key: `inconnu|${n.id}`,
          kind: 'inconnu',
          title: `Type prévu mais absent : ${n.label}`,
          detail: 'Aucun type du code ne porte ce nom.',
          locs: [],
        });

        continue;
      }

      this.map.set(n.id, t.id);
      this.conformity.matched.push({ node: n.label, element: t.id });

      for (const m of n.members) {
        const name = METHOD_NAME.exec(m)?.[1] ?? LAST_NAME.exec(m.replace(TYPE_SUFFIX, ''))?.[1];

        if (!name || m.startsWith('…') || t.variants.includes(name)) continue;
        if (
          !t.methods.some((x) => x.name === name) &&
          !t.fields.some((x) => x.name === name) &&
          !m.includes('…')
        )
          this.conformity.deviations.push({
            key: `membre|${t.id}.${name}`,
            kind: 'manquant',
            title: `Membre prévu mais absent : ${t.name}.${name}`,
            detail: `Déclaré dans le diagramme : \`${m}\`.`,
            locs: [{ file: t.file, line: t.line }],
          });
      }
    }
  }

  private checkEdges(): void {
    for (const e of this.diagram.edges) {
      const [a, b] = [this.map.get(e.from), this.map.get(e.to)];

      if (!a || !b) continue;
      const k = `${a}>${b}`;

      this.wanted.add(k);
      const got = this.has.get(k);
      const inherit = (x?: string) => x === 'extends' || x === 'implements';

      if (got && (!inherit(e.kind) || inherit(got))) this.conformity.respected++;
      else
        this.conformity.deviations.push({
          key: `manquant|${k}`,
          kind: 'manquant',
          title: `Relation prévue mais absente : ${this.by.get(a)!.name} → ${this.by.get(b)!.name}`,
          detail: `Le diagramme attend « ${e.kind} »${got ? `, le code a « ${got} »` : ''}.`,
          locs: [{ file: this.by.get(a)!.file, line: this.by.get(a)!.line }],
        });
    }
  }

  private findUndrawn(): void {
    for (const [k, kind] of this.has) {
      const i = k.indexOf('>');
      const [a, b] = [k.slice(0, i), k.slice(i + 1)];

      if (this.known.has(a) && this.known.has(b) && !this.wanted.has(k))
        this.conformity.deviations.push({
          key: `imprévu|${k}`,
          kind: 'imprévu',
          title: `Relation non prévue : ${this.by.get(a)!.name} → ${this.by.get(b)!.name}`,
          detail: `Le code a « ${kind} », absent du diagramme.`,
          locs: [{ file: this.by.get(a)!.file, line: this.by.get(a)!.line }],
        });
    }
  }
}
