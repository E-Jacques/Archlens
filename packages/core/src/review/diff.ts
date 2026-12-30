import { depth } from '../analysis/projects.ts';
import { isSure } from '../patterns/clues.ts';
import type {
  DecisionOption,
  Finding,
  Fn,
  InterfacePoint,
  Loc,
  ModuleRef,
  PatternInstance,
  Project,
  ProjectLink,
  Severity,
  Snapshot,
  TypeDecl,
} from '../model.ts';
import { SEVERITIES } from '../model.ts';
import { matchHttp, messageMatches } from '../analysis/interfaces.ts';
import { head as headOf } from '../analysis/index.ts';
import { DEFAULTS, type Config } from '../config.ts';
import { isSource, isTest } from '../extract/index.ts';
import type { Diagram } from '../mermaid/parse.ts';
import type { RawChange } from '../source/tree.ts';
import { audit, projectName, type KeyedFinding } from './audit.ts';

/** Part de structure commune à partir de laquelle un doublon devient sérieux. */
const CLOSE_COPY = 0.4;
const MIN_COPIED_FIELDS = 4;
/** Part des éléments d'une famille qui doivent vivre au même endroit pour en faire une habitude. */
const HABIT_SHARE = 0.75;
const MIN_FAMILY = 3;
/** Ce que pèse chaque changement dans l'ordre de lecture des fichiers. */
const WEIGHT = { severity: 5, breaking: 10, contract: 5, maxDependents: 10 };
/** Combien d'éléments un constat cite. */
const MAX_DETAILS = 6;
const MAX_PLACES = 5;

/** Les deux façons de faire évoluer une interface que d'autres appellent. */
const MIGRATION_OPTIONS = [
  {
    name: 'Faire coexister les deux versions',
    pros: ['Déploiements indépendants', 'Retour arrière simple'],
    cons: ['Double maintenance jusqu’au retrait'],
  },
  {
    name: 'Migrer tout d’un coup',
    pros: ['Pas de code transitoire'],
    cons: ['Déploiement coordonné', 'Indisponibilité si l’ordre est mauvais'],
  },
];

const MAX_ROUTES = 8;
const MAX_ROUTE_PLACES = 6;
const MAX_EXAMPLES = 3;

const OPTIONAL_TYPE = /\?$|Option|Optional/;
const LAST_WORD = /[A-Z][a-z]+$/;

const BUILD_FILE =
  /(^|\/)(pom\.xml|Cargo\.toml|package\.json|project\.json|nx\.json|(build|settings)\.gradle(\.kts)?|tsconfig[\w.-]*\.json|pnpm-workspace\.yaml|(docker-)?compose[\w.-]*\.ya?ml|archlens\.json|\.?eslint.*)$/;

export interface FileChange extends RawChange {
  project: string;
  /** `structure` : à lire. `interne` : aucun effet visible hors du fichier. */
  impact: 'structure' | 'interne' | 'build' | 'test' | 'autre';
  reasons: string[];
  weight: number;
}

export interface TypeChange {
  type: TypeDecl;
  /** Sa version d'avant, s'il a été déplacé ou modifié. */
  old?: TypeDecl;
  status: 'ajouté' | 'supprimé' | 'déplacé' | 'modifié';
  from?: string;
  details: string[];
  dependents: number;
}

export interface InterfaceChange {
  status: 'ajoutée' | 'supprimée' | 'contrat modifié';
  point: InterfacePoint;
  details: string[];
  breaking: boolean;
  /** Modules consommateurs connus. */
  consumers: string[];
}

export interface Review {
  base: Snapshot;
  head: Snapshot;
  mergeBase?: string;
  files: FileChange[];
  modules: { added: Project[]; removed: Project[]; reparented: { project: Project; from?: string }[] };
  refs: { added: ModuleRef[]; removed: ModuleRef[] };
  links: { added: ProjectLink[]; removed: ProjectLink[] };
  types: TypeChange[];
  interfaces: InterfaceChange[];
  patterns: {
    added: PatternInstance[];
    removed: PatternInstance[];
    changed: { before: PatternInstance; after: PatternInstance; details: string[] }[];
  };
  findings: Finding[];
  /** Constats présents dans la base et disparus. */
  resolved: Finding[];
  /** Constats déjà présents dans la base : non imputables à ce diff. */
  preexisting: number;
  verdict: { level: 'bloquant' | 'à discuter' | 'fluide'; text: string };
}

const uniqLocs = (ls: Loc[]) =>
  ls.filter((l, i) => ls.findIndex((m) => m.file === l.file && m.line === l.line) === i);

export const msig = (m: Fn) =>
  `${m.name}(${m.parameters.map((p) => p.type || p.name).join(', ')})${m.returnType ? `: ${m.returnType}` : ''}`;
const visible = (t: TypeDecl) => t.methods.filter((m) => m.visibility !== 'private' && m.name !== '<init>');

function typeDetails(a: TypeDecl, b: TypeDecl): string[] {
  const d: string[] = [];

  const cmp = (label: string, x: string[], y: string[]) => {
    const [sx, sy] = [new Set(x), new Set(y)];

    for (const v of sy) if (!sx.has(v)) d.push(`+ ${label} ${v}`);
    for (const v of sx) if (!sy.has(v)) d.push(`− ${label} ${v}`);
  };

  cmp('étend', a.extends, b.extends);
  cmp('implémente', a.implements, b.implements);
  cmp('méthode', visible(a).map(msig), visible(b).map(msig));

  cmp(
    'champ',
    a.fields.map((f) => `${f.name}: ${f.type}`),
    b.fields.map((f) => `${f.name}: ${f.type}`),
  );

  cmp('variante', a.variants, b.variants);
  const ann = (t: TypeDecl) => t.annotations.map((x) => x.text);

  cmp('annotation', ann(a), ann(b));
  if (a.isAbstract !== b.isAbstract) d.push(b.isAbstract ? 'devient abstrait' : 'devient concret');
  if (a.isExported !== b.isExported)
    d.push(b.isExported ? 'devient visible hors du fichier' : 'n’est plus exporté');

  return d;
}

const similar = (a: TypeDecl, b: TypeDecl) => {
  const names = (t: TypeDecl) =>
    new Set([...t.fields.map((f) => f.name), ...t.variants, ...visible(t).map((m) => m.name)]);

  const [x, y] = [names(a), names(b)];

  if (!x.size && !y.size) return 1;
  const inter = [...x].filter((v) => y.has(v)).length;

  return inter / (x.size + y.size - inter);
};

const GENERIC =
  /^(Props|State|Config|Options|Error|Builder|Params|Result|Response|Request|Context|Args|App|Main|Application|Constants|Utils?|Type|Kind|Item|Node|Entry|Key|Inner|Holder)$/;

const refKey = (r: { from: string; to: string }) => `${r.from}>${r.to}`;
const linkKey = (l: ProjectLink) => `${l.kind}|${l.from}>${l.to}|${l.kind === 'library' ? '' : l.label}`;

export function review(
  base: Snapshot,
  head: Snapshot,
  changes: RawChange[],
  config: Config = DEFAULTS,
  reference?: Diagram,
): Review {
  return new Reviewer(base, head, changes, config, reference).run();
}

const bySeverity = (a: Finding, b: Finding): number =>
  SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
  a.rule.localeCompare(b.rule) ||
  a.title.localeCompare(b.title);

class Reviewer {
  private readonly head: Snapshot;
  private readonly base: Snapshot;
  private readonly config: Config;
  private readonly reference: Diagram | undefined;
  private readonly changes: RawChange[];
  private patterns!: Review['patterns'];
  // ---- Organisation du dépôt
  private added!: TypeDecl[];
  private baseFindings!: KeyedFinding[];
  private headFindings!: KeyedFinding[];
  private headKeys!: Set<string>;
  private baseKeys!: Set<string>;
  // ---- Tri des fichiers : à lire / à survoler
  private files!: FileChange[];
  private readonly findings: Finding[] = [];
  private baseProjects!: Map<string, Project>;
  private headProjects!: Map<string, Project>;
  private readonly modules: Review['modules'];
  private refs!: { added: ModuleRef[]; removed: ModuleRef[] };
  // ---- Types
  private readonly types: TypeChange[] = [];
  private readonly baseTypes: Map<string, TypeDecl>;
  private readonly headTypes: Map<string, TypeDecl>;
  // ---- Interfaces
  private readonly interfaces: InterfaceChange[] = [];
  private readonly lostPoints: {
    point: InterfacePoint;
    twin?: InterfacePoint;
    still: InterfacePoint[];
    lost: string[];
  }[] = [];
  private baseInterfaces!: Map<string, InterfacePoint>;
  private headInterfaces!: Map<string, InterfacePoint>;
  private basePatterns!: Map<string, PatternInstance>;

  constructor(
    base: Snapshot,
    head: Snapshot,
    changes: RawChange[],
    config: Config = DEFAULTS,
    reference?: Diagram,
  ) {
    this.head = head;
    this.base = base;
    this.config = config;
    this.reference = reference;
    this.changes = changes;

    this.baseProjects = this.projectsById(this.base);
    this.headProjects = this.projectsById(this.head);

    this.modules = {
      added: this.head.projects.filter((p) => !this.baseProjects.has(p.id)),
      removed: this.base.projects.filter((p) => !this.headProjects.has(p.id)),
      reparented: this.head.projects
        .filter((p) => this.baseProjects.has(p.id) && this.baseProjects.get(p.id)!.parent !== p.parent)
        .map((project) => ({ project, from: this.baseProjects.get(project.id)!.parent })),
    };

    this.baseTypes = new Map(this.base.types.map((t) => [t.id, t]));
    this.headTypes = new Map(this.head.types.map((t) => [t.id, t]));
  }

  run(): Review {
    this.refs = {
      added: this.minus(this.head.refs.filter(this.real), this.base.refs.filter(this.real), refKey),
      removed: this.minus(this.base.refs.filter(this.real), this.head.refs.filter(this.real), refKey),
    };

    const links = {
      added: this.minus(this.head.links, this.base.links, linkKey),
      removed: this.minus(this.base.links, this.head.links, linkKey),
    };

    this.compareTypes();

    this.baseInterfaces = new Map(this.base.interfaces.map((p) => [p.key, p]));

    this.headInterfaces = new Map(this.head.interfaces.map((p) => [p.key, p]));

    this.compareInterfaces();
    this.reportLostPoints();
    this.basePatterns = new Map(this.sure(this.base).map((p) => [this.patternKey(p), p]));

    this.comparePatterns();
    this.reportModules();
    this.reportTechs();
    this.reviewAddedTypes();
    this.addAuditFindings();

    this.findings.sort(bySeverity);
    this.classifyFiles();

    return {
      base: this.base,
      head: this.head,
      files: this.files,
      modules: this.modules,
      refs: this.refs,
      links,
      types: this.types,
      interfaces: this.interfaces,
      patterns: this.patterns,
      findings: this.findings,
      resolved: this.baseFindings.filter((f) => !this.headKeys.has(f.key)).map(this.strip),
      preexisting: this.headFindings.filter((f) => this.baseKeys.has(f.key)).length,
      verdict: this.verdict(),
    };
  }

  private verdict(): Review['verdict'] {
    const level = this.rankOf('critique')
      ? 'bloquant'
      : this.rankOf('haute') || this.rankOf('moyenne')
        ? 'à discuter'
        : 'fluide';

    const text =
      level === 'bloquant'
        ? `${this.rankOf('critique')} rupture${this.rankOf('critique') > 1 ? 's' : ''} à régler avant fusion.`
        : level === 'à discuter'
          ? `${this.rankOf('haute') + this.rankOf('moyenne')} point${this.rankOf('haute') + this.rankOf('moyenne') > 1 ? 's' : ''} d’architecture à trancher.`
          : 'Aucun point d’architecture bloquant détecté.';

    return { level, text };
  }

  private readonly strip = ({ key: _k, ...f }: KeyedFinding): Finding => f;

  private readonly patternKey = (p: PatternInstance): string => `${p.key}|${p.variant ?? ''}`;

  private readonly real = (r: ModuleRef): boolean => r.status !== 'structurelle';

  private compareTypes(): void {
    const gone = this.base.types.filter((t) => !this.headTypes.has(t.id));

    const fresh = this.head.types.filter((t) => !this.baseTypes.has(t.id));

    const moved = new Set<TypeDecl>();

    for (const t of fresh) {
      const old = gone
        .filter((g) => !moved.has(g) && g.name === t.name && g.lang === t.lang && similar(g, t) >= 0.5)
        .sort((a, b) => similar(b, t) - similar(a, t))[0];

      if (old) {
        moved.add(old);
        const here = (x: TypeDecl) => `${this.name(x.project)} › ${x.module}`;

        this.types.push({
          type: t,
          old,
          status: 'déplacé',
          from: here(old) === here(t) ? old.file : here(old),
          details: typeDetails(old, t),
          dependents: this.usedBy(this.head, t),
        });
      } else
        this.types.push({ type: t, status: 'ajouté', details: [], dependents: this.usedBy(this.head, t) });
    }

    for (const t of gone)
      if (!moved.has(t))
        this.types.push({ type: t, status: 'supprimé', details: [], dependents: this.usedBy(this.base, t) });

    for (const t of this.head.types) {
      const o = this.baseTypes.get(t.id);
      const details = o ? typeDetails(o, t) : [];

      if (details.length)
        this.types.push({
          type: t,
          old: o,
          status: 'modifié',
          details,
          dependents: this.usedBy(this.head, t),
        });
    }

    this.types.sort((a, b) => b.dependents - a.dependents || a.type.name.localeCompare(b.type.name));
  }

  private compareInterfaces(): void {
    for (const p of this.head.interfaces)
      if (!this.baseInterfaces.has(p.key))
        this.interfaces.push({
          status: 'ajoutée',
          point: p,
          details: [`traité par ${p.handler}`],
          breaking: false,
          consumers: this.names(this.consumers(this.head, p)),
        });

    for (const p of this.base.interfaces) {
      this.compareInterface(p);
    }
  }

  private compareInterface(p: InterfacePoint): void {
    const n = this.headInterfaces.get(p.key);

    if (!n) {
      this.recordRemoved(p);

      return;
    }

    this.compareContract(p, n);
  }

  private compareContract(p: InterfacePoint, n: InterfacePoint): void {
    if (p.role === 'client') return;
    const details: string[] = [];
    let breaking = false;

    for (const [k, v] of Object.entries(p.shape)) {
      if (!(k in n.shape)) {
        details.push(`− ${k}`);
        if (!k.startsWith('requête')) breaking = true;
      } else if (n.shape[k] !== v) {
        details.push(`~ ${k} : ${v} → ${n.shape[k]}`);
        breaking = true;
      }
    }

    for (const [k, v] of Object.entries(n.shape))
      if (!(k in p.shape)) {
        details.push(`+ ${k} : ${v}`);
        if (k.startsWith('requête') && !OPTIONAL_TYPE.test(v)) breaking = true;
      }

    if (!details.length) return;
    const cs = this.consumers(this.head, n);

    this.interfaces.push({
      status: 'contrat modifié',
      point: n,
      details,
      breaking,
      consumers: this.names(cs),
    });

    if (breaking)
      this.findings.push({
        rule: 'CONTRAT-MODIFIE',
        severity: cs.length ? 'haute' : 'moyenne',
        title: `Contrat modifié : ${n.label} (${this.name(n.project)})`,
        detail: `${details.slice(0, MAX_DETAILS).join(' · ')}.${cs.length ? ` Consommé par ${this.names(cs).join(', ')}.` : ''}`,
        locs: [n.loc, ...cs.map((c) => c.loc)].slice(0, MAX_PLACES),
        recommendation:
          'Vérifier que chaque consommateur tolère ce changement ; préférer un ajout optionnel à un retrait.',
      });
  }

  private recordRemoved(p: InterfacePoint): void {
    const provider = p.role === 'server' || p.role === 'publish';

    // Même traitement sous une autre adresse : c'est un renommage.
    const twin = this.head.interfaces.find(
      (x) =>
        x.project === p.project &&
        x.role === p.role &&
        x.kind === p.kind &&
        x.handler === p.handler &&
        !this.baseInterfaces.has(x.key),
    );

    const before = this.consumers(this.base, p);

    // Un consommateur migré dans le même diff n'est plus en danger.
    const still = before.filter(
      (c) =>
        this.headInterfaces.has(c.key) &&
        !(
          p.kind === 'message' &&
          this.head.interfaces.some(
            (x) => x.role === 'publish' && messageMatches(x, this.headInterfaces.get(c.key)!),
          )
        ),
    );

    this.interfaces.push({
      status: 'supprimée',
      point: p,
      details: twin ? [`remplacée par ${twin.label}`] : [],
      breaking: provider && still.length > 0,
      consumers: this.names(still),
    });

    if (!provider) return;
    const lost = twin ? Object.keys(p.shape).filter((k) => !(k in twin.shape)) : [];

    if (lost.length) this.interfaces.at(-1)!.details.push(`champs retirés : ${lost.join(', ')}`);
    this.lostPoints.push({ point: p, twin, still, lost });
  }

  private reportLostPoints(): void {
    // Un seul point par module et par nature : dix routes renommées sont une seule décision.
    for (const kind of ['http', 'grpc', 'message'] as const)
      for (const project of new Set(
        this.lostPoints.filter((x) => x.point.kind === kind).map((x) => x.point.project),
      )) {
        this.reportLostGroup(kind, project);
      }
  }

  private reportLostGroup(kind: 'http' | 'message' | 'grpc', project: string): void {
    const g = this.lostPoints.filter((x) => x.point.kind === kind && x.point.project === project);
    const broken = g.filter((x) => x.still.length);
    const still = broken.flatMap((x) => x.still);
    const what = kind === 'http' ? 'route' : kind === 'grpc' ? 'service gRPC' : 'canal';

    const plural =
      g.length > 1 ? (kind === 'message' ? 'canaux' : kind === 'grpc' ? 'services gRPC' : 'routes') : what;

    const renamed = g.every((x) => x.twin);
    const lost = [...new Set(g.flatMap((x) => x.lost))];

    this.findings.push({
      rule: 'INTERFACE-SUPPRIMEE',
      severity: still.length ? 'critique' : kind === 'message' ? 'moyenne' : 'haute',
      title: `${this.name(project)} ${renamed ? 'déplace' : 'retire'} ${g.length} ${plural}${still.length ? ` encore utilisée${broken.length > 1 ? 's' : ''} par ${this.names(still).join(', ')}`.replace('utilisée', kind === 'http' ? 'utilisée' : 'utilisé') : ''}`,
      detail: `${g
        .slice(0, MAX_ROUTES)
        .map((x) => `${x.point.label}${x.twin ? ` → ${x.twin.label}` : ''}`)
        .join(
          ' ; ',
        )}${g.length > MAX_ROUTES ? ` (+${g.length - MAX_ROUTES})` : ''}.${lost.length ? ` Champs également retirés : ${lost.join(', ')}.` : ''} ${still.length ? `Appels restants : ${[...new Set(still.map((c) => `\`${c.handler}\``))].slice(0, MAX_PLACES).join(', ')}.` : 'Aucun consommateur restant dans ce dépôt ; des clients externes restent possibles.'}`,
      locs: uniqLocs([...still.map((c) => c.loc), ...g.map((x) => x.twin?.loc ?? x.point.loc)]).slice(
        0,
        MAX_ROUTE_PLACES,
      ),
      recommendation: still.length
        ? 'Migrer les consommateurs dans la même livraison, ou garder les deux versions le temps de la transition.'
        : 'Vérifier les journaux d’accès avant de retirer.',
      decision: {
        question: `Comment faire évoluer l’interface de ${this.name(project)} sans casser ses clients ?`,
        options: MIGRATION_OPTIONS,
      },
    });
  }

  private comparePatterns(): void {
    this.patterns = {
      added: this.minus(this.sure(this.head), this.sure(this.base), this.patternKey),
      removed: this.minus(this.sure(this.base), this.sure(this.head), this.patternKey),
      changed: [],
    };

    for (const after of this.sure(this.head)) {
      const before = this.basePatterns.get(this.patternKey(after));

      if (!before) continue;
      const r = (p: PatternInstance) => new Set(p.roles.map((x) => `${x.role} ${x.name}`));
      const [x, y] = [r(before), r(after)];

      const details = [
        ...[...y].filter((v) => !x.has(v)).map((v) => `+ ${v}`),
        ...[...x].filter((v) => !y.has(v)).map((v) => `− ${v}`),
      ];

      if (details.length) this.patterns.changed.push({ before, after, details });
    }
  }

  private reportModules(): void {
    for (const p of this.modules.added.filter((x) => x.files > 0))
      this.findings.push({
        rule: 'NOUVEAU-MODULE',
        severity: 'info',
        title: `Nouveau module ${p.build} : ${p.name}`,
        detail: `${p.id} — ${p.files} fichier(s), ${p.types} type(s)${p.parent ? `, rattaché à ${this.name(p.parent)}` : ''}.`,
        locs: p.manifest ? [{ file: p.manifest, line: 1 }] : [],
        recommendation:
          'Vérifier que son périmètre tient en une phrase et ne recoupe pas un module existant.',
        decision: {
          question: `${p.name} justifie-t-il un module à part ?`,
          options: [
            this.option(
              'Module dédié',
              ['Frontière explicite', 'Cycle de vie propre'],
              ['Configuration et livraison supplémentaires'],
            ),
            this.option(
              'Package dans un module existant',
              ['Moins de structure'],
              ['Frontière plus facile à franchir'],
            ),
          ],
        },
      });

    for (const r of this.refs.added.filter(
      (x) => this.baseProjects.has(x.from) && this.baseProjects.has(x.to) && x.uses,
    ))
      this.findings.push({
        rule: 'NOUVELLE-DEPENDANCE',
        severity: 'faible',
        title: `Nouvelle dépendance : ${this.name(r.from)} → ${this.name(r.to)}`,
        detail: `${r.uses} fichier(s) concerné(s), ${r.declared.length ? `déclarée via ${[...new Set(r.declared.map((d) => d.via))].join(', ')}` : 'non déclarée'}.`,
        locs: r.declared.map((d) => ({ file: d.file, line: 1 })),
        recommendation: 'S’assurer que le sens de la dépendance suit l’architecture voulue.',
      });
  }

  private reportTechs(): void {
    for (const t of this.techs(this.head))
      if (!this.techs(this.base).has(t)) {
        this.reportTech(t);
      }
  }

  private reportTech(t: string): void {
    const at = this.head.interfaces.filter(
      (i) => (i.kind === 'message' ? i.tech : i.kind === 'grpc' ? 'gRPC' : '') === t,
    );

    this.findings.push({
      rule: 'NOUVELLE-TECHNO',
      severity: 'moyenne',
      title: `Nouveau moyen de communication : ${t}`,
      detail: `Introduit par ${this.names(at).join(', ')} (${at
        .slice(0, MAX_EXAMPLES)
        .map((i) => i.label)
        .join(', ')}).`,
      locs: at.slice(0, MAX_EXAMPLES).map((i) => i.loc),
      recommendation:
        'Confirmer que les moyens déjà en place ne suffisent pas : une techno de plus à exploiter et surveiller.',
      decision: {
        question: `Adopter ${t} ?`,
        options: [
          this.option(
            `Adopter ${t}`,
            ['Répond au besoin exprimé'],
            ['Exploitation, supervision et compétences à prévoir'],
          ),
          this.option(
            'Réutiliser l’existant',
            ['Rien de nouveau à exploiter'],
            ['Compromis fonctionnels possibles'],
          ),
        ],
      },
    });
  }

  private reviewAddedTypes(): void {
    this.added = this.types.filter((t) => t.status === 'ajouté').map((t) => t.type);

    for (const t of this.added) {
      this.reviewAddedType(t);
    }
  }

  private reviewAddedType(t: TypeDecl): void {
    const nested = t.id.split('#')[1].includes('.') || t.id.includes('::');

    if (!GENERIC.test(t.name) && !nested) {
      this.reportDuplicate(t);
    }

    this.placement(t);

    this.reportOrphan(t);
  }

  private reportDuplicate(t: TypeDecl): void {
    const twins = this.head.types.filter(
      (o) => o !== t && o.lang === t.lang && o.name === t.name && !(this.added.includes(o) && o.id < t.id),
    );

    const same = twins
      .map((observer) => ({ o: observer, score: similar(observer, t) }))
      .sort((a, b) => b.score - a.score)[0];

    if (same)
      this.findings.push({
        rule: 'DOUBLON',
        severity: same.score >= CLOSE_COPY ? 'moyenne' : 'faible',
        title: `${t.name} existe déjà dans ${this.name(same.o.project)}`,
        detail: `Même nom, structure commune à ${Math.round(same.score * 100)} % : ${this.name(t.project)} › ${t.module} et ${this.name(same.o.project)} › ${same.o.module}.`,
        locs: [
          { file: t.file, line: t.line },
          { file: same.o.file, line: same.o.line },
        ],
        recommendation: 'Réutiliser le type existant, ou renommer si les concepts diffèrent.',
        decision: {
          question: `Un seul ${t.name} ou deux ?`,
          options: [
            this.option(
              'Réutiliser l’existant',
              ['Une seule définition à faire évoluer'],
              ['Dépendance vers son module'],
            ),
            this.option(
              'Garder deux types distincts',
              ['Contextes indépendants'],
              ['Conversions, et confusion si le nom reste identique'],
            ),
          ],
        },
      });
    else {
      this.reportCopy(t);
    }
  }

  private reportOrphan(t: TypeDecl): void {
    const used =
      this.usedBy(this.head, t) > 0 ||
      this.head.files.some(
        (f) =>
          f.path !== t.file &&
          [...f.functions, f.top, ...f.types.flatMap((x) => x.methods)].some(
            (fn) => fn.references.includes(t.name) || fn.parameters.some((p) => p.type.includes(t.name)),
          ),
      ) ||
      this.head.files
        .find((f) => f.path === t.file)!
        .functions.some(
          (fn) =>
            fn.references.includes(t.name) ||
            (fn.returnType ?? '').includes(t.name) ||
            fn.parameters.some((p) => p.type.includes(t.name)),
        );

    const wired =
      t.annotations.some((a) => a.name !== 'derive') ||
      t.methods.some((m) => m.name === 'main' || m.annotations.some((a) => a.name !== 'Override')) ||
      t.implements.length + t.extends.length > 0 ||
      t.kind === 'alias';

    if (!used && !wired && t.isExported)
      this.findings.push({
        rule: 'TYPE-ORPHELIN',
        severity: 'faible',
        title: `${t.name} n’est utilisé nulle part`,
        detail: `Ajouté dans ${this.name(t.project)} › ${t.module}, sans référence hors tests.`,
        locs: [{ file: t.file, line: t.line }],
        recommendation: 'Le brancher dans cette revue ou le retirer.',
      });
  }

  private reportCopy(t: TypeDecl): void {
    const shape = (x: TypeDecl) =>
      x.fields
        .map((f) => `${f.name}:${f.type}`)
        .sort()
        .join();

    const copy =
      t.fields.length >= MIN_COPIED_FIELDS &&
      this.head.types.find(
        (o) => o !== t && o.lang === t.lang && !this.added.includes(o) && shape(o) === shape(t),
      );

    if (copy)
      this.findings.push({
        rule: 'DOUBLON',
        severity: 'faible',
        title: `${t.name} a exactement les champs de ${copy.name}`,
        detail: `${t.fields.length} champs identiques.`,
        locs: [
          { file: t.file, line: t.line },
          { file: copy.file, line: copy.line },
        ],
        recommendation: 'Vérifier s’il s’agit du même concept.',
      });
  }

  private addAuditFindings(): void {
    [this.baseFindings, this.headFindings] = [
      audit(this.base, this.config, this.reference),
      audit(this.head, this.config, this.reference),
    ];

    [this.baseKeys, this.headKeys] = [
      new Set(this.baseFindings.map((f) => f.key)),
      new Set(this.headFindings.map((f) => f.key)),
    ];

    // L'appel cassé par un retrait de route est déjà couvert par INTERFACE-SUPPRIMEE.
    const covered = new Set(
      this.findings
        .filter((f) => f.rule === 'INTERFACE-SUPPRIMEE')
        .flatMap((f) => f.locs.map((l) => `${l.file}:${l.line}`)),
    );

    this.findings.push(
      ...this.headFindings
        .filter(
          (f) =>
            !this.baseKeys.has(f.key) &&
            !(f.rule === 'APPEL-SANS-ROUTE' && covered.has(`${f.locs[0].file}:${f.locs[0].line}`)),
        )
        .map(this.strip),
    );
  }

  private classifyFiles(): void {
    this.files = this.changes.map((c): FileChange => this.classify(c));

    this.files.sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path));
  }

  private name(id: string): string {
    return this.head.projects.some((p) => p.id === id)
      ? projectName(this.head, id)
      : projectName(this.base, id);
  }

  private projectsById(s: Snapshot): Map<string, Project> {
    return new Map(s.projects.map((p) => [p.id, p]));
  }

  private minus<T>(a: T[], b: T[], k: (x: T) => string): T[] {
    const s = new Set(b.map(k));
    const seen = new Set<string>();

    return a.filter((x) => !s.has(k(x)) && !seen.has(k(x)) && seen.add(k(x)));
  }

  private usedBy(s: Snapshot, t: TypeDecl): number {
    return s.metrics[t.id]?.fanIn ?? 0;
  }

  private consumers(s: Snapshot, p: InterfacePoint): InterfacePoint[] {
    return p.role === 'server'
      ? s.interfaces.filter(
          (c) =>
            c.role === 'client' &&
            c.kind === p.kind &&
            c.project !== p.project &&
            (p.kind === 'grpc'
              ? c.label === p.label
              : matchHttp(s.interfaces, s.projects, c).some((m) => m.server.key === p.key)),
        )
      : p.role === 'publish'
        ? s.interfaces.filter(
            (c) => c.role === 'subscribe' && c.project !== p.project && messageMatches(p, c),
          )
        : [];
  }

  private names(ps: InterfacePoint[]): string[] {
    return [...new Set(ps.map((p) => this.name(p.project)))];
  }

  // Une piste n'est pas un pattern apparu ou disparu.
  private sure(s: Snapshot): PatternInstance[] {
    return s.patterns.filter(isSure);
  }

  private option(n: string, pros: string[], cons: string[]): DecisionOption {
    return { name: n, pros, cons };
  }

  private techs(s: Snapshot): Set<string> {
    return new Set(
      s.interfaces.filter((i) => i.kind !== 'http').map((i) => (i.kind === 'message' ? i.tech : 'gRPC')),
    );
  }

  private placement(t: TypeDecl): void {
    const mates = this.head.types.filter(
      (o) => o.project === t.project && o !== t && !this.added.includes(o) && !o.isAbstract,
    );

    const abs = [...t.implements, ...t.extends].map((x) => headOf(x));

    const sib = mates.filter((o) =>
      [...o.implements, ...o.extends].some(
        (x) => abs.includes(headOf(x)) && this.head.types.some((a) => a.name === headOf(x)),
      ),
    );

    const suffix = LAST_WORD.exec(t.name)?.[0];

    const fam =
      suffix && suffix !== t.name ? mates.filter((o) => o.name.endsWith(suffix) && o.name !== suffix) : [];

    const home = (g: TypeDecl[], min: number) => {
      const c = new Map<string, number>();

      g.forEach((o) => c.set(o.module, (c.get(o.module) ?? 0) + 1));
      const [m, n] = [...c].sort((a, b) => b[1] - a[1])[0] ?? [];

      return m && n! >= min && n! / g.length >= HABIT_SHARE && m !== t.module ? m : undefined;
    };

    const target = home(sib, 1) ?? home(fam, MIN_FAMILY);

    if (target)
      this.findings.push({
        rule: 'RANGEMENT',
        severity: 'faible',
        title: `${t.name} semble mal rangé`,
        detail: `Placé dans \`${t.module}\`, alors que ses semblables (${(home(sib, 1) ? sib : fam)
          .slice(0, MIN_FAMILY)
          .map((o) => o.name)
          .join(', ')}) sont dans \`${target}\`.`,
        locs: [{ file: t.file, line: t.line }],
        recommendation: `Déplacer vers \`${target}\`, ou expliquer l’exception.`,
      });
  }

  private classify(c: RawChange[][number]): FileChange {
    const proj = [...this.head.projects, ...this.base.projects]
      .sort((a, b) => depth(b.id) - depth(a.id))
      .find((p) => p.id === '.' || c.path.startsWith(p.id + '/'))!;

    const f: FileChange = { ...c, project: proj.id, impact: 'autre', reasons: [], weight: 0 };

    if (!isSource(c.path)) {
      if (BUILD_FILE.test(c.path)) {
        f.impact = 'build';
        f.weight = 3;

        const mine = [
          ...this.refs.added.map((r) => ['+', r] as const),
          ...this.refs.removed.map((r) => ['−', r] as const),
        ].filter(([, r]) => r.from === proj.id);

        f.reasons = mine.map(([s, r]) => `${s} référence vers ${this.name(r.to)}`);
        if (this.modules.added.some((m) => m.manifest === c.path))
          f.reasons.push('déclare un nouveau module');
        f.weight += f.reasons.length;
      }

      return f;
    }

    if (isTest(c.path)) return { ...f, impact: 'test' };
    const at = (p: string) => p === c.path || p === c.from;

    this.explainContent(at, f);

    this.explainFunctions(c, f);

    this.explainImports(c, f);

    for (const x of this.findings)
      if (x.severity !== 'info' && x.locs.some((l) => l.file === c.path))
        f.weight += WEIGHT.severity - SEVERITIES.indexOf(x.severity);
    f.impact = f.reasons.length || c.status !== 'modifié' ? 'structure' : 'interne';

    return f;
  }

  private explainFunctions(c: RawChange[][number], f: FileChange): void {
    const fn = (s: Snapshot, p: string) =>
      new Set(
        s.files
          .find((x) => x.path === p)
          ?.functions.filter((x) => x.visibility === 'public')
          .map(msig) ?? [],
      );

    const [fa, fb] = [fn(this.base, c.from ?? c.path), fn(this.head, c.path)];

    for (const x of fb)
      if (!fa.has(x)) {
        f.reasons.push(`+ fonction exportée ${x}`);
        f.weight += 1;
      }

    for (const x of fa)
      if (!fb.has(x)) {
        f.reasons.push(`− fonction exportée ${x}`);
        f.weight += 1;
      }
  }

  private explainContent(at: (p: string) => boolean, f: FileChange): void {
    for (const i of this.interfaces)
      if (at(i.point.loc.file)) {
        f.reasons.push(`interface ${i.status} : ${i.point.label}`);
        f.weight += i.breaking ? WEIGHT.breaking : WEIGHT.contract;
      }

    for (const t of this.types)
      if (at(t.type.file)) {
        f.reasons.push(
          `${t.type.kind} ${t.type.name} ${t.status}${t.details.length ? ` (${t.details.slice(0, MAX_EXAMPLES).join(', ')}${t.details.length > MAX_EXAMPLES ? '…' : ''})` : ''}`,
        );

        f.weight += 2 + Math.min(t.dependents, WEIGHT.maxDependents) / 2;
      }
  }

  private explainImports(c: RawChange[][number], f: FileChange): void {
    const deps = (s: Snapshot, p: string) =>
      new Set(s.files.find((x) => x.path === p)?.imports.map((i) => i.source) ?? []);

    const [da, db] = [deps(this.base, c.from ?? c.path), deps(this.head, c.path)];
    const nd = c.status === 'ajouté' ? [] : [...db].filter((x) => !da.has(x));

    if (nd.length) {
      f.reasons.push(
        `nouveaux imports : ${nd.slice(0, MAX_EXAMPLES).join(', ')}${nd.length > MAX_EXAMPLES ? '…' : ''}`,
      );

      f.weight += 1;
    }
  }

  private rankOf(s: Severity): number {
    return this.findings.filter((f) => f.severity === s).length;
  }
}
