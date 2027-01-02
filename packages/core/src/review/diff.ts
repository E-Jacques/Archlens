import { depth } from '../analysis/projects.ts';
import { isSure } from '../patterns/clues.ts';
import type {
  DecisionOption,
  Finding,
  Callable,
  InterfacePoint,
  SourceLocation,
  ModuleReference,
  PatternInstance,
  Project,
  ProjectLink,
  Severity,
  Snapshot,
  TypeDeclaration,
} from '../model.ts';
import { SEVERITIES } from '../model.ts';
import { matchHttp, messageMatches } from '../analysis/interfaces.ts';
import { head as headOf } from '../analysis/index.ts';
import { DEFAULTS, type Config } from '../config.ts';
import { isSource, isTest } from '../extract/index.ts';
import type { Diagram } from '../mermaid/parse.ts';
import type { RawChange } from '../source/tree.ts';
import { guardsEverything, unguarded } from './guards.ts';
import type { PlainChange } from './plain.ts';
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
  /(^|\/)(pom\.xml|Cargo\.toml|package\.json|project\.json|nx\.json|angular\.json|ng-package\.json|(build|settings)\.gradle(\.kts)?|tsconfig[\w.-]*\.json|pnpm-workspace\.yaml|(docker-)?compose[\w.-]*\.ya?ml|archlens\.json|\.?eslint.*)$/;

export interface FileChange extends RawChange {
  project: string;
  /** `structure` : à lire. `interne` : aucun effet visible hors du fichier. */
  impact: 'structure' | 'interne' | 'build' | 'test' | 'autre';
  reasons: string[];
  weight: number;
}

export interface TypeChange {
  type: TypeDeclaration;
  /** Sa version d'avant, s'il a été déplacé ou modifié. */
  old?: TypeDeclaration;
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
  refs: { added: ModuleReference[]; removed: ModuleReference[] };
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

const uniqueLocations = (locations: SourceLocation[]) =>
  locations.filter(
    (location, index) =>
      locations.findIndex(
        (otherLocation) => otherLocation.file === location.file && otherLocation.line === location.line,
      ) === index,
  );

export const messageSignature = (callable: Callable) =>
  `${callable.name}(${callable.parameters.map((parameter) => parameter.type || parameter.name).join(', ')})${callable.returnType ? `: ${callable.returnType}` : ''}`;

const visible = (type: TypeDeclaration) =>
  type.methods.filter((callable) => callable.visibility !== 'private' && callable.name !== '<init>');

function typeDetails(first: TypeDeclaration, second: TypeDeclaration): string[] {
  const details: string[] = [];

  const compare = (label: string, first: string[], second: string[]) => {
    const [firstSet, secondSet] = [new Set(first), new Set(second)];

    for (const value of secondSet) if (!firstSet.has(value)) details.push(`+ ${label} ${value}`);
    for (const value of firstSet) if (!secondSet.has(value)) details.push(`− ${label} ${value}`);
  };

  compare('étend', first.extends, second.extends);
  compare('implémente', first.implements, second.implements);
  compare('méthode', visible(first).map(messageSignature), visible(second).map(messageSignature));

  compare(
    'champ',
    first.fields.map((field) => `${field.name}: ${field.type}`),
    second.fields.map((field) => `${field.name}: ${field.type}`),
  );

  compare('variante', first.variants, second.variants);
  const annotationsOf = (type: TypeDeclaration) => type.annotations.map((annotation) => annotation.text);

  compare('annotation', annotationsOf(first), annotationsOf(second));
  if (first.isAbstract !== second.isAbstract)
    details.push(second.isAbstract ? 'devient abstrait' : 'devient concret');
  if (first.isExported !== second.isExported)
    details.push(second.isExported ? 'devient visible hors du fichier' : 'n’est plus exporté');

  return details;
}

const similar = (first: TypeDeclaration, second: TypeDeclaration) => {
  const names = (type: TypeDeclaration) =>
    new Set([
      ...type.fields.map((field) => field.name),
      ...type.variants,
      ...visible(type).map((callable) => callable.name),
    ]);

  const [firstNames, secondNames] = [names(first), names(second)];

  if (!firstNames.size && !secondNames.size) return 1;
  const inter = [...firstNames].filter((value) => secondNames.has(value)).length;

  return inter / (firstNames.size + secondNames.size - inter);
};

const GENERIC =
  /^(Props|State|Config|Options|Error|Builder|Params|Result|Response|Request|Context|Args|App|Main|Application|Constants|Utils?|Type|Kind|Item|Node|Entry|Key|Inner|Holder)$/;

const referenceKey = (reference: { from: string; to: string }) => `${reference.from}>${reference.to}`;

const linkKey = (link: ProjectLink) =>
  `${link.kind}|${link.from}>${link.to}|${link.kind === 'library' ? '' : link.label}`;

export function review(
  base: Snapshot,
  head: Snapshot,
  changes: RawChange[],
  config: Config = DEFAULTS,
  reference?: Diagram,
  plain: Map<string, PlainChange> = new Map(),
): Review {
  return new Reviewer(base, head, changes, config, reference, plain).run();
}

const bySeverity = (first: Finding, second: Finding): number =>
  SEVERITIES.indexOf(first.severity) - SEVERITIES.indexOf(second.severity) ||
  first.rule.localeCompare(second.rule) ||
  first.title.localeCompare(second.title);

class Reviewer {
  private readonly head: Snapshot;
  private readonly base: Snapshot;
  private readonly config: Config;
  private readonly reference: Diagram | undefined;
  private readonly changes: RawChange[];
  private readonly plain: Map<string, PlainChange>;
  private patterns!: Review['patterns'];
  // ---- Organisation du dépôt
  private added!: TypeDeclaration[];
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
  private refs!: { added: ModuleReference[]; removed: ModuleReference[] };
  // ---- Types
  private readonly types: TypeChange[] = [];
  private readonly baseTypes: Map<string, TypeDeclaration>;
  private readonly headTypes: Map<string, TypeDeclaration>;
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
    plain: Map<string, PlainChange> = new Map(),
  ) {
    this.plain = plain;
    this.head = head;
    this.base = base;
    this.config = config;
    this.reference = reference;
    this.changes = changes;

    this.baseProjects = this.projectsById(this.base);
    this.headProjects = this.projectsById(this.head);

    this.modules = {
      added: this.head.projects.filter((project) => !this.baseProjects.has(project.id)),
      removed: this.base.projects.filter((project) => !this.headProjects.has(project.id)),
      reparented: this.head.projects
        .filter(
          (project) =>
            this.baseProjects.has(project.id) && this.baseProjects.get(project.id)!.parent !== project.parent,
        )
        .map((project) => ({ project, from: this.baseProjects.get(project.id)!.parent })),
    };

    this.baseTypes = new Map(this.base.types.map((type) => [type.id, type]));
    this.headTypes = new Map(this.head.types.map((type) => [type.id, type]));
  }

  run(): Review {
    this.refs = {
      added: this.minus(this.head.refs.filter(this.real), this.base.refs.filter(this.real), referenceKey),
      removed: this.minus(this.base.refs.filter(this.real), this.head.refs.filter(this.real), referenceKey),
    };

    const links = {
      added: this.minus(this.head.links, this.base.links, linkKey),
      removed: this.minus(this.base.links, this.head.links, linkKey),
    };

    this.compareTypes();

    this.baseInterfaces = new Map(this.base.interfaces.map((point) => [point.key, point]));

    this.headInterfaces = new Map(this.head.interfaces.map((point) => [point.key, point]));

    this.compareInterfaces();
    this.reportLostPoints();
    this.basePatterns = new Map(this.sure(this.base).map((pattern) => [this.patternKey(pattern), pattern]));

    this.comparePatterns();
    this.reportModules();
    this.reportTechs();
    this.reportUnguarded();
    this.reportLosses();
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
      resolved: this.baseFindings.filter((finding) => !this.headKeys.has(finding.key)).map(this.strip),
      preexisting: this.headFindings.filter((finding) => this.baseKeys.has(finding.key)).length,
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
          : 'Aucune alerte relevée.';

    return { level, text };
  }

  private readonly strip = ({ key: _, ...finding }: KeyedFinding): Finding => finding;

  private readonly patternKey = (pattern: PatternInstance): string =>
    `${pattern.key}|${pattern.variant ?? ''}`;

  private readonly real = (reference: ModuleReference): boolean => reference.status !== 'structurelle';

  private compareTypes(): void {
    const gone = this.base.types.filter((type) => !this.headTypes.has(type.id));

    const moved = this.compareNewTypes(gone);

    for (const type of gone)
      if (!moved.has(type))
        this.types.push({
          type,
          status: 'supprimé',
          details: [],
          dependents: this.usedBy(this.base, type),
        });

    for (const type of this.head.types) {
      const foundType = this.baseTypes.get(type.id);
      const details = foundType ? typeDetails(foundType, type) : [];

      if (details.length)
        this.types.push({
          type,
          old: foundType,
          status: 'modifié',
          details,
          dependents: this.usedBy(this.head, type),
        });
    }

    this.types.sort(
      (first, second) =>
        second.dependents - first.dependents || first.type.name.localeCompare(second.type.name),
    );
  }

  private compareNewTypes(gone: TypeDeclaration[]) {
    const fresh = this.head.types.filter((type) => !this.baseTypes.has(type.id));

    const moved = new Set<TypeDeclaration>();

    for (const type of fresh) {
      const old = gone
        .filter(
          (otherType) =>
            !moved.has(otherType) &&
            otherType.name === type.name &&
            otherType.lang === type.lang &&
            similar(otherType, type) >= 0.5,
        )
        .sort((first, second) => similar(second, type) - similar(first, type))[0];

      if (old) {
        moved.add(old);
        const here = (type: TypeDeclaration) => `${this.name(type.project)} › ${type.module}`;

        this.types.push({
          type,
          old,
          status: 'déplacé',
          from: here(old) === here(type) ? old.file : here(old),
          details: typeDetails(old, type),
          dependents: this.usedBy(this.head, type),
        });
      } else
        this.types.push({
          type,
          status: 'ajouté',
          details: [],
          dependents: this.usedBy(this.head, type),
        });
    }

    return moved;
  }

  private compareInterfaces(): void {
    for (const point of this.head.interfaces)
      if (!this.baseInterfaces.has(point.key))
        this.interfaces.push({
          status: 'ajoutée',
          point,
          details: [`traité par ${point.handler}`],
          breaking: false,
          consumers: this.names(this.consumers(this.head, point)),
        });

    for (const point of this.base.interfaces) {
      this.compareInterface(point);
    }
  }

  private compareInterface(point: InterfacePoint): void {
    const foundPoint = this.headInterfaces.get(point.key);

    if (!foundPoint) {
      this.recordRemoved(point);

      return;
    }

    this.compareContract(point, foundPoint);
  }

  private compareContract(point: InterfacePoint, otherPoint: InterfacePoint): void {
    if (point.role === 'client') return;
    const details: string[] = [];
    let breaking = false;

    for (const [key, value] of Object.entries(point.shape)) {
      if (!(key in otherPoint.shape)) {
        details.push(`− ${key}`);
        if (!key.startsWith('requête')) breaking = true;
      } else if (otherPoint.shape[key] !== value) {
        details.push(`~ ${key} : ${value} → ${otherPoint.shape[key]}`);
        breaking = true;
      }
    }

    for (const [key, value] of Object.entries(otherPoint.shape))
      if (!(key in point.shape)) {
        details.push(`+ ${key} : ${value}`);
        if (key.startsWith('requête') && !OPTIONAL_TYPE.test(value)) breaking = true;
      }

    if (!details.length) return;
    const points = this.consumers(this.head, otherPoint);

    this.interfaces.push({
      status: 'contrat modifié',
      point: otherPoint,
      details,
      breaking,
      consumers: this.names(points),
    });

    if (breaking)
      this.findings.push({
        rule: 'CONTRAT-MODIFIE',
        severity: points.length ? 'haute' : 'moyenne',
        title: `Contrat modifié : ${otherPoint.label} (${this.name(otherPoint.project)})`,
        detail: `${details.slice(0, MAX_DETAILS).join(' · ')}.${points.length ? ` Consommé par ${this.names(points).join(', ')}.` : ''}`,
        locs: [otherPoint.loc, ...points.map((point) => point.loc)].slice(0, MAX_PLACES),
        recommendation:
          'Vérifier que chaque consommateur tolère ce changement ; préférer un ajout optionnel à un retrait.',
      });
  }

  private recordRemoved(point: InterfacePoint): void {
    const provider = point.role === 'server' || point.role === 'publish';

    // Même traitement sous une autre adresse : c'est un renommage.
    const twin = this.head.interfaces.find(
      (otherPoint) =>
        otherPoint.project === point.project &&
        otherPoint.role === point.role &&
        otherPoint.kind === point.kind &&
        otherPoint.handler === point.handler &&
        !this.baseInterfaces.has(otherPoint.key),
    );

    const before = this.consumers(this.base, point);

    // Un consommateur migré dans le même diff n'est plus en danger.
    const still = before.filter(
      (otherPoint) =>
        this.headInterfaces.has(otherPoint.key) &&
        !(
          point.kind === 'message' &&
          this.head.interfaces.some(
            (point) =>
              point.role === 'publish' && messageMatches(point, this.headInterfaces.get(otherPoint.key)!),
          )
        ),
    );

    this.interfaces.push({
      status: 'supprimée',
      point,
      details: twin ? [`remplacée par ${twin.label}`] : [],
      breaking: provider && still.length > 0,
      consumers: this.names(still),
    });

    if (!provider) return;
    const lost = twin ? Object.keys(point.shape).filter((key) => !(key in twin.shape)) : [];

    if (lost.length) this.interfaces.at(-1)!.details.push(`champs retirés : ${lost.join(', ')}`);
    this.lostPoints.push({ point, twin, still, lost });
  }

  private reportLostPoints(): void {
    // Un seul point par module et par nature : dix routes renommées sont une seule décision.
    for (const kind of ['http', 'grpc', 'message'] as const)
      for (const project of new Set(
        this.lostPoints.filter((entry) => entry.point.kind === kind).map((entry) => entry.point.project),
      )) {
        this.reportLostGroup(kind, project);
      }
  }

  private reportLostGroup(kind: 'http' | 'message' | 'grpc', project: string): void {
    const group = this.lostPoints.filter(
      (entry) => entry.point.kind === kind && entry.point.project === project,
    );

    const broken = group.filter((entry) => entry.still.length);
    const still = broken.flatMap((entry) => entry.still);
    const what = kind === 'http' ? 'route' : kind === 'grpc' ? 'service gRPC' : 'canal';

    const plural =
      group.length > 1
        ? kind === 'message'
          ? 'canaux'
          : kind === 'grpc'
            ? 'services gRPC'
            : 'routes'
        : what;

    const renamed = group.every((entry) => entry.twin);
    const lost = [...new Set(group.flatMap((entry) => entry.lost))];

    this.findings.push({
      rule: 'INTERFACE-SUPPRIMEE',
      severity: still.length ? 'critique' : kind === 'message' ? 'moyenne' : 'haute',
      title: `${this.name(project)} ${renamed ? 'déplace' : 'retire'} ${group.length} ${plural}${still.length ? ` encore utilisée${broken.length > 1 ? 's' : ''} par ${this.names(still).join(', ')}`.replace('utilisée', kind === 'http' ? 'utilisée' : 'utilisé') : ''}`,
      detail: `${group
        .slice(0, MAX_ROUTES)
        .map((entry) => `${entry.point.label}${entry.twin ? ` → ${entry.twin.label}` : ''}`)
        .join(
          ' ; ',
        )}${group.length > MAX_ROUTES ? ` (+${group.length - MAX_ROUTES})` : ''}.${lost.length ? ` Champs également retirés : ${lost.join(', ')}.` : ''} ${still.length ? `Appels restants : ${[...new Set(still.map((point) => `\`${point.handler}\``))].slice(0, MAX_PLACES).join(', ')}.` : 'Aucun consommateur restant dans ce dépôt ; des clients externes restent possibles.'}`,
      locs: uniqueLocations([
        ...still.map((point) => point.loc),
        ...group.map((entry) => entry.twin?.loc ?? entry.point.loc),
      ]).slice(0, MAX_ROUTE_PLACES),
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

      const roles = (pattern: PatternInstance) =>
        new Set(pattern.roles.map((role) => `${role.role} ${role.name}`));

      const [rolesBefore, rolesAfter] = [roles(before), roles(after)];

      const details = [
        ...[...rolesAfter].filter((value) => !rolesBefore.has(value)).map((value) => `+ ${value}`),
        ...[...rolesBefore].filter((value) => !rolesAfter.has(value)).map((value) => `− ${value}`),
      ];

      if (details.length) this.patterns.changed.push({ before, after, details });
    }
  }

  private reportModules(): void {
    for (const project of this.modules.added.filter((project) => project.files > 0))
      this.findings.push({
        rule: 'NOUVEAU-MODULE',
        severity: 'info',
        title: `Nouveau module ${project.build} : ${project.name}`,
        detail: `${project.id} — ${project.files} fichier(s), ${project.types} type(s)${project.parent ? `, rattaché à ${this.name(project.parent)}` : ''}.`,
        locs: project.manifest ? [{ file: project.manifest, line: 1 }] : [],
        recommendation:
          'Vérifier que son périmètre tient en une phrase et ne recoupe pas un module existant.',
        decision: {
          question: `${project.name} justifie-t-il un module à part ?`,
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

    for (const reference of this.refs.added.filter(
      (reference) =>
        this.baseProjects.has(reference.from) && this.baseProjects.has(reference.to) && reference.uses,
    ))
      this.findings.push({
        rule: 'NOUVELLE-DEPENDANCE',
        severity: 'faible',
        title: `Nouvelle dépendance : ${this.name(reference.from)} → ${this.name(reference.to)}`,
        detail: `${reference.uses} fichier(s) concerné(s), ${reference.declared.length ? `déclarée via ${[...new Set(reference.declared.map((declaration) => declaration.via))].join(', ')}` : 'non déclarée'}.`,
        locs: reference.declared.map((declaration) => ({ file: declaration.file, line: 1 })),
        recommendation: 'S’assurer que le sens de la dépendance suit l’architecture voulue.',
      });
  }

  private reportTechs(): void {
    for (const tech of this.techs(this.head))
      if (!this.techs(this.base).has(tech)) {
        this.reportTech(tech);
      }
  }

  private reportTech(text: string): void {
    const at = this.head.interfaces.filter(
      (point) => (point.kind === 'message' ? point.tech : point.kind === 'grpc' ? 'gRPC' : '') === text,
    );

    this.findings.push({
      rule: 'NOUVELLE-TECHNO',
      severity: 'moyenne',
      title: `Nouveau moyen de communication : ${text}`,
      detail: `Introduit par ${this.names(at).join(', ')} (${at
        .slice(0, MAX_EXAMPLES)
        .map((point) => point.label)
        .join(', ')}).`,
      locs: at.slice(0, MAX_EXAMPLES).map((point) => point.loc),
      recommendation:
        'Confirmer que les moyens déjà en place ne suffisent pas : une techno de plus à exploiter et surveiller.',
      decision: {
        question: `Adopter ${text} ?`,
        options: [
          this.option(
            `Adopter ${text}`,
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

  private reportUnguarded(): void {
    const moved = new Map(this.types.flatMap((change) => (change.old ? [[change.type.id, change.old]] : [])));

    const everywhere = guardsEverything(this.head.files);

    for (const type of this.head.types) {
      const old = moved.get(type.id) ?? this.baseTypes.get(type.id);

      for (const { name, at } of old ? unguarded(old, type, everywhere) : [])
        this.findings.push({
          rule: 'GARDE-RETIREE',
          severity: 'haute',
          title: `${name} n’est plus gardé`,
          detail: 'La garde posée sur la méthode ou sur sa classe a disparu.',
          locs: [at],
          recommendation:
            'Vérifier qu’une garde globale protège encore cet accès, ou qu’il doit être public.',
        });
    }
  }

  private reportLosses(): void {
    for (const [file, { losses }] of this.plain)
      if (losses.length)
        this.findings.push({
          rule: 'DONNEES-SUPPRIMEES',
          severity: 'haute',
          title: `${file.split('/').pop()} supprime des données`,
          detail: `${losses
            .slice(0, MAX_DETAILS)
            .map((loss) => loss.text)
            .join(' ; ')}.`,
          locs: losses.slice(0, MAX_PLACES).map((loss) => ({ file, line: loss.line })),
          recommendation:
            'Vérifier que plus rien ne lit ces données, version encore en service comprise, et qu’une sauvegarde existe.',
        });
  }

  private reviewAddedTypes(): void {
    this.added = this.types.filter((change) => change.status === 'ajouté').map((change) => change.type);

    for (const type of this.added) {
      this.reviewAddedType(type);
    }
  }

  private reviewAddedType(type: TypeDeclaration): void {
    const nested = type.id.split('#')[1].includes('.') || type.id.includes('::');

    if (!GENERIC.test(type.name) && !nested) {
      this.reportDuplicate(type);
    }

    this.placement(type);

    this.reportOrphan(type);
  }

  private reportDuplicate(type: TypeDeclaration): void {
    const twins = this.head.types.filter(
      (otherType) =>
        otherType !== type &&
        otherType.lang === type.lang &&
        otherType.name === type.name &&
        !(this.added.includes(otherType) && otherType.id < type.id),
    );

    const same = twins
      .map((observer) => ({ twin: observer, score: similar(observer, type) }))
      .sort((first, second) => second.score - first.score)[0];

    if (same)
      this.findings.push({
        rule: 'DOUBLON',
        severity: same.score >= CLOSE_COPY ? 'moyenne' : 'faible',
        title: `${type.name} existe déjà dans ${this.name(same.twin.project)}`,
        detail: `Même nom, structure commune à ${Math.round(same.score * 100)} % : ${this.name(type.project)} › ${type.module} et ${this.name(same.twin.project)} › ${same.twin.module}.`,
        locs: [
          { file: type.file, line: type.line },
          { file: same.twin.file, line: same.twin.line },
        ],
        recommendation: 'Réutiliser le type existant, ou renommer si les concepts diffèrent.',
        decision: {
          question: `Un seul ${type.name} ou deux ?`,
          options: this.duplicateOptions(),
        },
      });
    else {
      this.reportCopy(type);
    }
  }

  private duplicateOptions(): DecisionOption[] {
    return [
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
    ];
  }

  private reportOrphan(type: TypeDeclaration): void {
    const used =
      this.usedBy(this.head, type) > 0 ||
      this.head.files.some(
        (file) =>
          file.path !== type.file &&
          [...file.functions, file.top, ...file.types.flatMap((type) => type.methods)].some(
            (callable) =>
              callable.references.includes(type.name) ||
              callable.parameters.some((parameter) => parameter.type.includes(type.name)),
          ),
      ) ||
      this.head.files
        .find((file) => file.path === type.file)!
        .functions.some(
          (callable) =>
            callable.references.includes(type.name) ||
            (callable.returnType ?? '').includes(type.name) ||
            callable.parameters.some((parameter) => parameter.type.includes(type.name)),
        );

    const wired =
      type.annotations.some((annotation) => annotation.name !== 'derive') ||
      type.methods.some(
        (callable) =>
          callable.name === 'main' ||
          callable.annotations.some((annotation) => annotation.name !== 'Override'),
      ) ||
      type.implements.length + type.extends.length > 0 ||
      type.kind === 'alias';

    if (!used && !wired && type.isExported)
      this.findings.push({
        rule: 'TYPE-ORPHELIN',
        severity: 'faible',
        title: `${type.name} n’est utilisé nulle part`,
        detail: `Ajouté dans ${this.name(type.project)} › ${type.module}, sans référence hors tests.`,
        locs: [{ file: type.file, line: type.line }],
        recommendation: 'Le brancher dans cette revue ou le retirer.',
      });
  }

  private reportCopy(type: TypeDeclaration): void {
    const shape = (type: TypeDeclaration) =>
      type.fields
        .map((field) => `${field.name}:${field.type}`)
        .sort()
        .join();

    const copy =
      type.fields.length >= MIN_COPIED_FIELDS &&
      this.head.types.find(
        (otherType) =>
          otherType !== type &&
          otherType.lang === type.lang &&
          !this.added.includes(otherType) &&
          shape(otherType) === shape(type),
      );

    if (copy)
      this.findings.push({
        rule: 'DOUBLON',
        severity: 'faible',
        title: `${type.name} a exactement les champs de ${copy.name}`,
        detail: `${type.fields.length} champs identiques.`,
        locs: [
          { file: type.file, line: type.line },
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
      new Set(this.baseFindings.map((finding) => finding.key)),
      new Set(this.headFindings.map((finding) => finding.key)),
    ];

    // L'appel cassé par un retrait de route est déjà couvert par INTERFACE-SUPPRIMEE.
    const covered = new Set(
      this.findings
        .filter((finding) => finding.rule === 'INTERFACE-SUPPRIMEE')
        .flatMap((finding) => finding.locs.map((location) => `${location.file}:${location.line}`)),
    );

    this.findings.push(
      ...this.headFindings
        .filter(
          (finding) =>
            !this.baseKeys.has(finding.key) &&
            !(
              finding.rule === 'APPEL-SANS-ROUTE' &&
              covered.has(`${finding.locs[0].file}:${finding.locs[0].line}`)
            ),
        )
        .map(this.strip),
    );
  }

  private classifyFiles(): void {
    this.files = this.changes.map((change): FileChange => this.classify(change));

    this.files.sort((first, second) => second.weight - first.weight || first.path.localeCompare(second.path));
  }

  private name(id: string): string {
    return this.head.projects.some((project) => project.id === id)
      ? projectName(this.head, id)
      : projectName(this.base, id);
  }

  private projectsById(snapshot: Snapshot): Map<string, Project> {
    return new Map(snapshot.projects.map((project) => [project.id, project]));
  }

  private minus<T>(first: T[], second: T[], keyOf: (item: T) => string): T[] {
    const known = new Set(second.map(keyOf));
    const seen = new Set<string>();

    return first.filter((item) => !known.has(keyOf(item)) && !seen.has(keyOf(item)) && seen.add(keyOf(item)));
  }

  private usedBy(snapshot: Snapshot, type: TypeDeclaration): number {
    return snapshot.metrics[type.id]?.fanIn ?? 0;
  }

  private consumers(snapshot: Snapshot, point: InterfacePoint): InterfacePoint[] {
    return point.role === 'server'
      ? snapshot.interfaces.filter(
          (otherPoint) =>
            otherPoint.role === 'client' &&
            otherPoint.kind === point.kind &&
            otherPoint.project !== point.project &&
            (point.kind === 'grpc'
              ? otherPoint.label === point.label
              : matchHttp(snapshot.interfaces, snapshot.projects, otherPoint).some(
                  (match) => match.server.key === point.key,
                )),
        )
      : point.role === 'publish'
        ? snapshot.interfaces.filter(
            (otherPoint) =>
              otherPoint.role === 'subscribe' &&
              otherPoint.project !== point.project &&
              messageMatches(point, otherPoint),
          )
        : [];
  }

  private names(points: InterfacePoint[]): string[] {
    return [...new Set(points.map((point) => this.name(point.project)))];
  }

  // Une piste n'est pas un pattern apparu ou disparu.
  private sure(snapshot: Snapshot): PatternInstance[] {
    return snapshot.patterns.filter(isSure);
  }

  private option(name: string, pros: string[], cons: string[]): DecisionOption {
    return { name, pros, cons };
  }

  private techs(snapshot: Snapshot): Set<string> {
    return new Set(
      snapshot.interfaces
        .filter((point) => point.kind !== 'http')
        .map((point) => (point.kind === 'message' ? point.tech : 'gRPC')),
    );
  }

  private placement(type: TypeDeclaration): void {
    const mates = this.head.types.filter(
      (otherType) =>
        otherType.project === type.project &&
        otherType !== type &&
        !this.added.includes(otherType) &&
        !otherType.isAbstract,
    );

    const parentNames = [...type.implements, ...type.extends].map((contractName) => headOf(contractName));

    const siblings = mates.filter((type) =>
      [...type.implements, ...type.extends].some(
        (contractName) =>
          parentNames.includes(headOf(contractName)) &&
          this.head.types.some((type) => type.name === headOf(contractName)),
      ),
    );

    const suffix = LAST_WORD.exec(type.name)?.[0];

    const family =
      suffix && suffix !== type.name
        ? mates.filter((type) => type.name.endsWith(suffix) && type.name !== suffix)
        : [];

    const home = habitReader(type);

    const target = home(siblings, 1) ?? home(family, MIN_FAMILY);

    if (target)
      this.findings.push({
        rule: 'RANGEMENT',
        severity: 'faible',
        title: `${type.name} semble mal rangé`,
        detail: `Placé dans \`${type.module}\`, alors que ses semblables (${(home(siblings, 1)
          ? siblings
          : family
        )
          .slice(0, MIN_FAMILY)
          .map((type) => type.name)
          .join(', ')}) sont dans \`${target}\`.`,
        locs: [{ file: type.file, line: type.line }],
        recommendation: `Déplacer vers \`${target}\`, ou expliquer l’exception.`,
      });
  }

  private classify(change: RawChange[][number]): FileChange {
    const project = [...this.head.projects, ...this.base.projects]
      .sort((first, second) => depth(second.id) - depth(first.id))
      .find((project) => project.id === '.' || change.path.startsWith(project.id + '/'))!;

    const otherChange: FileChange = {
      ...change,
      project: project.id,
      impact: 'autre',
      reasons: [],
      weight: 0,
    };

    if (!isSource(change.path)) {
      if (BUILD_FILE.test(change.path)) {
        otherChange.impact = 'build';
        otherChange.weight = 3;

        const mine = [
          ...this.refs.added.map((reference) => ['+', reference] as const),
          ...this.refs.removed.map((reference) => ['−', reference] as const),
        ].filter(([, reference]) => reference.from === project.id);

        otherChange.reasons = mine.map(
          ([sign, reference]) => `${sign} référence vers ${this.name(reference.to)}`,
        );

        if (this.modules.added.some((project) => project.manifest === change.path))
          otherChange.reasons.push('déclare un nouveau module');
        otherChange.weight += otherChange.reasons.length;
      }

      otherChange.reasons.push(...this.plainReasons(change.path));

      return otherChange;
    }

    if (isTest(change.path)) return { ...otherChange, impact: 'test' };
    const at = (path: string) => path === change.path || path === change.from;

    this.explainContent(at, otherChange);

    this.explainFunctions(change, otherChange);

    this.explainImports(change, otherChange);

    for (const finding of this.findings)
      if (finding.severity !== 'info' && finding.locs.some((location) => location.file === change.path))
        otherChange.weight += WEIGHT.severity - SEVERITIES.indexOf(finding.severity);
    otherChange.impact = otherChange.reasons.length || change.status !== 'modifié' ? 'structure' : 'interne';

    return otherChange;
  }

  /** Une dépendance vers un module du dépôt est déjà dite comme une référence. */
  private plainReasons(path: string): string[] {
    const mine = new Set([...this.head.projects, ...this.base.projects].map((project) => project.name));

    return (this.plain.get(path)?.reasons ?? []).filter((reason) => {
      const [, kind, name] = reason.split(' ');

      return kind !== 'dépendance' || !mine.has(name);
    });
  }

  private explainFunctions(change: RawChange[][number], otherChange: FileChange): void {
    const callable = (snapshot: Snapshot, path: string) =>
      new Set(
        snapshot.files
          .find((file) => file.path === path)
          ?.functions.filter((callable) => callable.visibility === 'public')
          .map(messageSignature) ?? [],
      );

    const [functionsBefore, functionsAfter] = [
      callable(this.base, change.from ?? change.path),
      callable(this.head, change.path),
    ];

    for (const item of functionsAfter)
      if (!functionsBefore.has(item)) {
        otherChange.reasons.push(`+ fonction exportée ${item}`);
        otherChange.weight += 1;
      }

    for (const item of functionsBefore)
      if (!functionsAfter.has(item)) {
        otherChange.reasons.push(`− fonction exportée ${item}`);
        otherChange.weight += 1;
      }
  }

  private explainContent(at: (path: string) => boolean, change: FileChange): void {
    for (const otherChange of this.interfaces)
      if (at(otherChange.point.loc.file)) {
        change.reasons.push(`interface ${otherChange.status} : ${otherChange.point.label}`);
        change.weight += otherChange.breaking ? WEIGHT.breaking : WEIGHT.contract;
      }

    for (const otherChange of this.types)
      if (at(otherChange.type.file)) {
        change.reasons.push(
          `${otherChange.type.kind} ${otherChange.type.name} ${otherChange.status}${otherChange.details.length ? ` (${otherChange.details.slice(0, MAX_EXAMPLES).join(', ')}${otherChange.details.length > MAX_EXAMPLES ? '…' : ''})` : ''}`,
        );

        change.weight += 2 + Math.min(otherChange.dependents, WEIGHT.maxDependents) / 2;
      }
  }

  private explainImports(change: RawChange[][number], otherChange: FileChange): void {
    const dependencies = (snapshot: Snapshot, path: string) =>
      new Set(
        snapshot.files.find((file) => file.path === path)?.imports.map((imported) => imported.source) ?? [],
      );

    const [dependenciesBefore, dependenciesAfter] = [
      dependencies(this.base, change.from ?? change.path),
      dependencies(this.head, change.path),
    ];

    const newDependencies =
      change.status === 'ajouté'
        ? []
        : [...dependenciesAfter].filter((item) => !dependenciesBefore.has(item));

    if (newDependencies.length) {
      otherChange.reasons.push(
        `nouveaux imports : ${newDependencies.slice(0, MAX_EXAMPLES).join(', ')}${newDependencies.length > MAX_EXAMPLES ? '…' : ''}`,
      );

      otherChange.weight += 1;
    }
  }

  private rankOf(severity: Severity): number {
    return this.findings.filter((finding) => finding.severity === severity).length;
  }
}

function habitReader(type: TypeDeclaration) {
  return (group: TypeDeclaration[], min: number) => {
    const counts = new Map<string, number>();

    group.forEach((type) => counts.set(type.module, (counts.get(type.module) ?? 0) + 1));
    const [moduleName, count] = [...counts].sort((first, second) => second[1] - first[1])[0] ?? [];

    return moduleName && count! >= min && count! / group.length >= HABIT_SHARE && moduleName !== type.module
      ? moduleName
      : undefined;
  };
}
