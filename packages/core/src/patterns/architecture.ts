import type { PatternName } from './catalog.ts';
import type {
  FileFacts,
  InterfacePoint,
  LayerViolation,
  SourceLocation,
  PatternInstance,
  PatternRole,
  ProjectLink,
  TypeDeclaration,
  Project,
  Confidence,
} from '../model.ts';
import { head, type Index } from '../analysis/index.ts';
import type { FileEdge } from '../analysis/snapshot.ts';
import { lacking } from './clues.ts';
import { CLUE, confidenceOf, MAX_SCORE, MIN_SCORE, SHOWN, START } from './scale.ts';

/** Rang de la couche technique, la plus loin du métier. */
const TECHNICAL_RANK = 3;
/** Rang d'un fichier hors de toute couche. */
const OUTSIDE_LAYERS = 9;
const MIN_ATOMIC_LEVELS = 3;
const MIN_SERVICES = 3;
/** Au-delà, un exemple de plus ne rend pas plus sûr. */
const MAX_SERVICES_COUNTED = 6;
const MAX_FRONTS_COUNTED = 3;
const MAX_CHANNELS_COUNTED = 5;

const SOURCE_FOLDER = /^(src|main|java|lib)$/;
const RUST_EXTENSION = /\.rs$/;
const NPM_SCOPE = /^@[^/]+\//;
const WORD_SEPARATOR = /[-_]/;
const DASHES = /-/g;
const PARENT_FOLDERS = /^.*?(?=[^/]+\/[^/]+$)/;
const EXTENSION = /\.\w+$/;
const USE_CASE_FOLDER = /^(usecases?|use_cases?|interactors?)$/;
const ADAPTER_FOLDER = /^adapters?$/;
const CONTROLLER_ANNOTATION = /^(Rest)?Controller$/;
const CONTROLLER_NAME = /(Controller|Resource|Resolver)$/;
const REPOSITORY_ANNOTATION = /^Repository$/;
const REPOSITORY_NAME = /(Repository|Repo|Dao)(Impl)?$/;
const REPOSITORY_BASE = /Repository$/;
const SERVICE_ANNOTATION = /^Service$/;
const SERVICE_NAME = /Service(Impl)?$/;
const NEVER = /x^/;
const COMMON_LAYER = /^(app|shared)$/;
const SEGMENT_X_FOLDER = /\/@x\//;
const CONTAINER_FOLDER = /^containers?$/;
const CONTAINER_FILE = /Container\.tsx?$/;
const PRESENTATIONAL_FOLDER = /^(components|presentational|presentation)$/;
const STORE_FACTORY = /^(createSlice|createReducer|combineReducers|configureStore|createStore|defineStore)$/;
const REDUX_FACTORY = /Slice|Reducer|define/;
const FEDERATION_PACKAGE = /module-federation|native-federation|^single-spa/;
const FEDERATION_PLUGIN = /ModuleFederationPlugin/;
const VIEW_MODEL_NAME = /ViewModel$/;
const HANDLER_NAME = /Handler$/;
const COMMAND_NAME = /Command$/;
const COMMAND_HANDLER_NAME = /CommandHandler$/;
const COMMAND_HANDLER_TYPE = /^(I?CommandHandler)$/;
const COMMAND_HANDLER_ANNOTATION = /^CommandHandler$/;
const QUERY_NAME = /Query$/;
const QUERY_HANDLER_NAME = /QueryHandler$/;
const QUERY_HANDLER_TYPE = /^(I?QueryHandler)$/;
const QUERY_HANDLER_ANNOTATION = /^QueryHandler$/;
const EVENT_SOURCING_ANNOTATION = /^(EventSourcingHandler)$/;
const EVENT_STORE_PREFIX = /^EventStore/;
const EVENT_STORE_NAME = /EventStore$/;
const STORE_WORD = /Store/;
const DATA_ACCESS_NAME = /(Repository|Dao)$/;
const SPRING_DATA_BASE = /^(Jpa|Crud|PagingAndSorting|Mongo|ReactiveCrud|List)?\w*Repository$/;
const AGGREGATE_NAME = /(Aggregate|AggregateRoot)$/;
const AGGREGATE_BASE = /(AggregateRoot|Aggregate)\b/;
const AGGREGATE_ANNOTATION = /^Aggregate(Root)?$/;
const VALUE_OBJECT_BASE = /^ValueObject/;
const VALUE_OBJECT_ANNOTATION = /^(ValueObject|Embeddable)$/;
const DOMAIN_EVENT_BASE = /^(Base)?DomainEvent/;
const SPECIFICATION_METHOD = /^(isSatisfiedBy|is_satisfied_by)$/;
const UNIT_OF_WORK_NAME = /UnitOfWork$/;
const UNIT_OF_WORK_METHOD = /^register(New|Dirty|Clean|Removed|Deleted)$/;
const OUTBOX_NAME = /Outbox/;
const SAGA_NAME = /(Saga|ProcessManager)$/;
const SAGA_ANNOTATION = /^(Saga|SagaEventHandler)$/;
const COMPENSATION_METHOD = /compensat|rollback|cancel|refund/i;

const RESILIENCE_ANNOTATION =
  /^(CircuitBreaker|Retry|Retryable|Bulkhead|RateLimiter|TimeLimiter|HystrixCommand)$/;

const RESILIENCE_PACKAGE =
  /^(opossum|cockatiel|p-retry|failsafe|backoff|tower::(retry|timeout|limit)|tokio_retry)/;

const USAGE_LABEL = /usage/;
const BFF_NAME = /\bbff\b|backend-for-frontend/i;

interface Layer {
  name: string;
  /** Plus petit = plus stable. Une couche ne peut dépendre que d'un rang inférieur ou égal. */
  rank: number;
  pattern: RegExp;
}

/** L'ordre donne la priorité de classement : `infrastructure/model` est un adaptateur, pas le domaine. */
const HEXAGONAL: Layer[] = [
  {
    name: 'Adaptateurs',
    rank: 3,
    pattern: /^(adapters?|infra(structure)?|driven|driving|primary|secondary)$/,
  },
  { name: 'Ports', rank: 1, pattern: /^ports?$/ },
  { name: 'Application', rank: 2, pattern: /^(application|usecases?|use_cases?)$/ },
  { name: 'Domaine', rank: 0, pattern: /^(domain|model|models|core|entities)$/ },
];

/** Une fois les ports présents, ces dossiers techniques jouent le rôle d'adaptateurs. */
const TECH =
  /^(persistence|web|rest|http|messaging|kafka|jpa|db|database|repository|repositories|controllers?|api|grpc|clients?|external|gateways?|storage|sql|postgres|mongo)$/;

const CLEAN: Layer[] = [
  {
    name: 'Frameworks et infrastructure',
    rank: 3,
    pattern: /^(infra(structure)?|frameworks?|drivers|persistence|external)$/,
  },
  {
    name: 'Adaptateurs d’interface',
    rank: 2,
    pattern:
      /^(presentation|presenters?|controllers?|interfaces?|interface_adapters?|gateways?|web|api|rest|ui)$/,
  },
  { name: 'Cas d’usage', rank: 1, pattern: /^(usecases?|use_cases?|interactors?|application)$/ },
  { name: 'Entités', rank: 0, pattern: /^(entities|entity|domain|core|model)$/ },
];

const ATOMIC: Layer[] = [
  { name: 'Pages', rank: 4, pattern: /^pages?$/ },
  { name: 'Gabarits', rank: 3, pattern: /^templates?$/ },
  { name: 'Organismes', rank: 2, pattern: /^organisms?$/ },
  { name: 'Molécules', rank: 1, pattern: /^molecules?$/ },
  { name: 'Atomes', rank: 0, pattern: /^atoms?$/ },
];

const FEATURE_SLICED_DESIGN: Layer[] = [
  { name: 'app', rank: 6, pattern: /^app$/ },
  { name: 'processes', rank: 5, pattern: /^processes$/ },
  { name: 'pages', rank: 4, pattern: /^pages$/ },
  { name: 'widgets', rank: 3, pattern: /^widgets$/ },
  { name: 'features', rank: 2, pattern: /^features$/ },
  { name: 'entities', rank: 1, pattern: /^entities$/ },
  { name: 'shared', rank: 0, pattern: /^shared$/ },
];

const FRAMEWORK: Record<FileFacts['lang'], RegExp> = {
  java: /^(org\.springframework\.(web|data|kafka|amqp|jdbc|http)|(jakarta|javax)\.(persistence|ws|servlet)|org\.hibernate|org\.apache\.kafka|com\.fasterxml)/,
  typescript:
    /^(express|fastify|typeorm|@prisma\/client|sequelize|mongoose|axios|kafkajs|amqplib|pg|react|vue|@angular\/|@nestjs\/(common|typeorm|axios|microservices))/,
  rust: /^(axum|actix_web|rocket|sqlx|diesel|sea_orm|reqwest|rdkafka|lapin|tonic)(::|$)/,
};

export function detectArchitecture(
  index: Index,
  edges: FileEdge[],
  interfaces: InterfacePoint[],
  links: ProjectLink[],
): PatternInstance[] {
  return new ArchitectureDetector(index, edges, interfaces, links).run();
}

interface ReportHexagonalInput {
  scope: { id: string; files: FileFacts[]; group: boolean };
  layerOf: Map<FileFacts, Layer>;
  layers: Layer[];
  count: (name: string) => number;
  inversions: TypeDeclaration[];
  frameworkUse: (layerOf: Map<FileFacts, Layer>, zero: string) => LayerViolation[];
}

interface ReportCleanInput {
  scope: { id: string; files: FileFacts[]; group: boolean };
  layerOf: Map<FileFacts, Layer>;
  hasUse: boolean;
  countAtRank: (rank: number) => number;
  inversions: TypeDeclaration[];
  frameworkUse: (layerOf: Map<FileFacts, Layer>, zero: string) => LayerViolation[];
}

interface Scope {
  id: string;
  files: FileFacts[];
  group: boolean;
}

interface LayerRules {
  allow?: (first: Layer, second: Layer) => boolean;
  why: (first: Layer, second: Layer) => string;
  extra?: LayerViolation[];
  variant?: string;
  strict?: (first: FileFacts, second: FileFacts, layer: Layer) => string | undefined;
}

interface RecordDependencyInput {
  layerOf: Map<FileFacts, Layer>;
  edge: FileEdge;
  rules: LayerRules;
  count: Map<string, { from: string; to: string; count: number; forbidden: boolean }>;
  scope: Scope;
  violations: Map<string, LayerViolation>;
}

interface RecordViolationInput {
  edge: FileEdge;
  scope: Scope;
  violations: Map<string, LayerViolation>;
  source: Layer;
  target: Layer;
  strict: string | undefined;
  rules: LayerRules;
}

class ArchitectureDetector {
  private readonly index: Index;
  private readonly edges: FileEdge[];
  private readonly interfaces: InterfacePoint[];
  private readonly links: ProjectLink[];
  private readonly out: PatternInstance[] = [];
  private segmentsOf!: Map<FileFacts, string[]>;
  /** Portées à examiner : chaque module, puis chaque regroupement de modules. */
  private readonly scopes: Scope[] = [];
  private readonly styled = new Set<string>();

  constructor(index: Index, edges: FileEdge[], interfaces: InterfacePoint[], links: ProjectLink[]) {
    this.index = index;
    this.edges = edges;
    this.interfaces = interfaces;
    this.links = links;
  }

  run(): PatternInstance[] {
    this.segmentsOf = new Map(this.index.files.map((file) => [file, this.segments(file)]));

    this.collectScopes();

    this.detectLayers();
    this.detectFrontends();
    this.detectModules();
    this.detectSystem();

    return this.out.sort(
      (first, second) => second.score - first.score || first.key.localeCompare(second.key),
    );
  }

  private collectScopes(): void {
    for (const project of this.index.projects) {
      const own = this.index.files.filter((file) => file.project === project.id);

      if (own.length) this.scopes.push({ id: project.id, files: own, group: false });
      const descendants = new Set([project.id]);

      for (let grew = true; grew;) {
        grew = false;

        for (const project of this.index.projects)
          if (project.parent && descendants.has(project.parent) && !descendants.has(project.id)) {
            descendants.add(project.id);
            grew = true;
          }
      }

      if (descendants.size > 1 && project.id !== '.')
        this.scopes.push({
          id: project.id,
          files: this.index.files.filter((file) => descendants.has(file.project)),
          group: true,
        });
    }
  }

  private detectLayers(): void {
    for (const scope of this.scopes) {
      this.detectScopeLayers(scope);
    }
  }

  private detectScopeLayers(scope: { id: string; files: FileFacts[]; group: boolean }): void {
    if (this.covered(scope)) return;
    // --- Hexagonale / Clean
    let layers = HEXAGONAL;
    let otherLayerOf = this.classify(scope.files, HEXAGONAL);
    const count = (name: string) => [...otherLayerOf.values()].filter((layer) => layer.name === name).length;
    const segmentsOf = this.local(scope.files);

    if (count('Ports')) {
      layers = HEXAGONAL;
      for (const file of scope.files)
        if (!otherLayerOf.has(file) && segmentsOf.get(file)!.some((segment) => TECH.test(segment)))
          otherLayerOf.set(file, HEXAGONAL[0]);
    }

    const inversions = this.findInversions(otherLayerOf);

    const inner = scope.files.filter((file) => (otherLayerOf.get(file)?.rank ?? OUTSIDE_LAYERS) === 0);

    const frameworkUse = this.frameworkUsesIn(scope);

    const hasUse = scope.files.some((file) =>
      segmentsOf.get(file)!.some((segment) => USE_CASE_FOLDER.test(segment)),
    );

    if (
      inner.length &&
      count('Adaptateurs') &&
      (count('Ports') || inversions.length) &&
      !(
        hasUse &&
        !count('Ports') &&
        !scope.files.some((file) => segmentsOf.get(file)!.some((segment) => ADAPTER_FOLDER.test(segment)))
      )
    ) {
      this.reportHexagonal({ scope, layerOf: otherLayerOf, layers, count, inversions, frameworkUse });

      scope.files.forEach((file) => this.styled.add(file.project));

      return;
    }

    this.detectCleanLayers(scope, hasUse, inversions, frameworkUse);
  }

  private detectCleanLayers(
    scope: Scope,
    hasUse: boolean,
    inversions: TypeDeclaration[],
    frameworkUse: ReportCleanInput['frameworkUse'],
  ): void {
    const layerOf = this.classify(scope.files, CLEAN);
    const countAtRank = (rank: number) => [...layerOf.values()].filter((layer) => layer.rank === rank).length;

    if (
      countAtRank(0) &&
      countAtRank(1) &&
      countAtRank(TECHNICAL_RANK) &&
      (hasUse || countAtRank(2) || inversions.length)
    ) {
      this.reportClean({ scope, layerOf, hasUse, countAtRank, inversions, frameworkUse });

      scope.files.forEach((file) => this.styled.add(file.project));

      return;
    }

    this.detectThreeLayers(scope);
  }

  private frameworkUsesIn(scope: {
    id: string;
    files: FileFacts[];
    group: boolean;
  }): (layerOf: Map<FileFacts, Layer>, zero: string) => LayerViolation[] {
    const frameworkUse = (layerOf: Map<FileFacts, Layer>, zero: string): LayerViolation[] =>
      [...layerOf]
        .filter(([, layer]) => layer.rank === 0)
        .flatMap(([file]) => {
          const imported = file.imports.find((imported) =>
            FRAMEWORK[file.lang].test(`${imported.source}${file.lang === 'java' ? `.${imported.name}` : ''}`),
          );

          return imported
            ? [
                {
                  from:
                    this.packageOf(file, scope.group) === file.module
                      ? `${file.module}/${file.path.split('/').pop()}`
                      : `${this.packageOf(file, scope.group)}/${file.path.split('/').pop()}`,
                  to: imported.source,
                  fromLayer: zero,
                  toLayer: 'Framework',
                  message: 'Le cœur métier importe une bibliothèque technique.',
                  locs: [this.fileLocation(file)],
                },
              ]
            : [];
        });

    return frameworkUse;
  }

  private detectThreeLayers(scope: { id: string; files: FileFacts[]; group: boolean }): void {
    // --- Couches classiques, d'après le rôle des classes
    const kind = (type: TypeDeclaration): Layer | undefined => {
      const annotated = (pattern: RegExp) =>
        type.annotations.some((annotation) => pattern.test(annotation.name));

      if (type.kind === 'alias' || type.kind === 'enum') return undefined;
      if (annotated(CONTROLLER_ANNOTATION) || CONTROLLER_NAME.test(type.name)) return rules[0];
      if (
        annotated(REPOSITORY_ANNOTATION) ||
        REPOSITORY_NAME.test(type.name) ||
        type.extends.some((parentName) => REPOSITORY_BASE.test(head(parentName)))
      )
        return rules[2];
      if (annotated(SERVICE_ANNOTATION) || SERVICE_NAME.test(type.name)) return rules[1];

      return undefined;
    };

    const rules: Layer[] = [
      { name: 'Présentation', rank: 2, pattern: NEVER },
      { name: 'Services', rank: 1, pattern: NEVER },
      { name: 'Accès aux données', rank: 0, pattern: NEVER },
    ];

    const layerOf = new Map<FileFacts, Layer>();

    for (const file of scope.files)
      for (const type of file.types) {
        const layer = kind(type);

        if (layer && !layerOf.has(file)) layerOf.set(file, layer);
      }

    const countAtRank = (rank: number) => [...layerOf.values()].filter((layer) => layer.rank === rank).length;

    if (!scope.group && countAtRank(0) && countAtRank(1) && countAtRank(2)) {
      this.reportThreeLayers(layerOf, scope, rules, countAtRank);
    }
  }

  private reportThreeLayers(
    layerOf: Map<FileFacts, Layer>,
    scope: { id: string; files: FileFacts[]; group: boolean },
    rules: Layer[],
    countAtRank: (rank: number) => number,
  ): void {
    const bypass = this.edges.filter(
      (edge) => edge.to && layerOf.get(edge.from)?.rank === 2 && layerOf.get(edge.to)?.rank === 0,
    );

    this.layered(
      'Architecture en couches',
      scope,
      layerOf,
      rules,
      START.good + (Math.min(countAtRank(0), countAtRank(1), countAtRank(2)) > 1 ? CLUE.solid : 0),
      [
        `${countAtRank(2)} contrôleur(s), ${countAtRank(1)} service(s), ${countAtRank(0)} dépôt(s)`,
        ...(bypass.length
          ? [
              `${bypass.length} contrôleur(s) accèdent directement aux données : ${[...new Set(bypass.map((edge) => edge.from.path.split('/').pop()))].slice(0, SHOWN.few).join(', ')}`,
            ]
          : []),
      ],
      this.where(rules, layerOf, {
        Présentation: 'Entrée HTTP, validation de forme',
        Services: 'Règle métier et transaction',
        'Accès aux données': 'Requête et persistance',
      }),
      { why: (first, second) => `La couche « ${first.name} » remonte vers « ${second.name} ».` },
    );
  }

  private reportHexagonal(input: ReportHexagonalInput): void {
    const { scope, layerOf, layers, count, inversions, frameworkUse } = input;

    this.layered(
      'Architecture hexagonale',
      scope,
      layerOf,
      layers,
      START.weak +
        (count('Ports') ? CLUE.heavy : 0) +
        (inversions.length ? CLUE.strong : 0) +
        (count('Application') ? CLUE.faint : 0),
      [
        `${layers
          .filter((layer) => count(layer.name))
          .map((layer) => layer.name.toLowerCase())
          .join(', ')} identifiés par le rangement`,
        ...(inversions.length
          ? [`ports implémentés à l’extérieur : ${quotedNames(inversions, SHOWN.some)}`]
          : []),
      ],
      this.where(layers, layerOf, {
        Domaine: 'Règle métier',
        Ports: 'Besoin externe exprimé par une interface',
        Application: 'Orchestration d’un cas d’usage',
        Adaptateurs: 'Base de données, HTTP, broker',
      }),
      {
        allow: (first, second) => first.rank <= 1 && second.rank <= 1,
        why: (first, second) =>
          `${first.name} ne doit pas connaître ${second.name} : la dépendance pointe vers l’extérieur.`,
        extra: frameworkUse(layerOf, 'Domaine'),
      },
    );
  }

  private reportClean(input: ReportCleanInput): void {
    const { scope, layerOf, hasUse, countAtRank, inversions, frameworkUse } = input;

    this.layered(
      'Clean Architecture',
      scope,
      layerOf,
      CLEAN,
      START.possible +
        (hasUse ? CLUE.solid : 0) +
        (countAtRank(2) ? CLUE.light : 0) +
        (inversions.length ? CLUE.light : 0),
      [
        `cercles identifiés : ${CLEAN.filter((layer) => countAtRank(layer.rank))
          .map((layer) => layer.name.toLowerCase())
          .join(', ')}`,
        ...(inversions.length ? [`inversion par ${quotedNames(inversions, SHOWN.few)}`] : []),
      ],
      this.where(CLEAN, layerOf, {
        Entités: 'Règle valable pour toute l’entreprise',
        'Cas d’usage': 'Règle propre à l’application',
        'Adaptateurs d’interface': 'Contrôleur ou présentation',
        'Frameworks et infrastructure': 'Accès technique',
      }),
      {
        why: (first, second) => `« ${first.name} » ne doit rien savoir de « ${second.name} ».`,
        extra: frameworkUse(layerOf, 'Entités'),
        variant: hasUse ? undefined : 'en oignon',
      },
    );
  }

  private findInversions(layerOf: Map<FileFacts, Layer>): TypeDeclaration[] {
    /** Preuve de l'inversion : une interface intérieure implémentée à l'extérieur. */
    const inversions = this.index.types.filter((type) => {
      const layer = layerOf.get(this.index.byPath.get(type.file)!);

      return (
        type.isAbstract &&
        layer &&
        layer.rank < TECHNICAL_RANK &&
        this.index
          .allSubtypes(type)
          .some((edgeType) => layerOf.get(this.index.byPath.get(edgeType.file)!)?.rank === TECHNICAL_RANK)
      );
    });

    return inversions;
  }

  private detectFrontends(): void {
    // --- Front-end
    const scopes = this.scopes
      .filter((scope) => !scope.group)
      .map((scope) => ({ ...scope, files: scope.files.filter((file) => file.lang === 'typescript') }))
      .filter((scope) => scope.files.length > 2);

    for (const scope of scopes) {
      this.detectFrontend(scope);
    }
  }

  private detectFrontend(scope: { files: FileFacts[]; id: string; group: boolean }): void {
    const at = this.classify(scope.files, ATOMIC);
    const seen = new Set([...at.values()].map((layer) => layer.name));

    if (
      seen.has('Atomes') &&
      (seen.has('Molécules') || seen.has('Organismes')) &&
      seen.size >= MIN_ATOMIC_LEVELS
    ) {
      this.reportAtomic(scope, at, seen);
    }

    const layerOf = this.classify(scope.files, FEATURE_SLICED_DESIGN);
    const filesSeen = new Set([...layerOf.values()].map((layer) => layer.name));

    if (filesSeen.has('features') && filesSeen.has('shared') && filesSeen.has('entities')) {
      this.reportFeatureSliced(scope, layerOf, filesSeen);
    }

    this.detectFrontendRoles(scope);
  }

  private detectFrontendRoles(scope: { files: FileFacts[]; id: string; group: boolean }): void {
    const segmentsOf = this.local(scope.files);

    const has = (pattern: RegExp) =>
      scope.files.filter((file) => segmentsOf.get(file)!.some((text) => pattern.test(text)));

    this.detectContainers(has, scope);

    this.detectStores(scope);

    this.detectMicroFrontends(scope);
  }

  private detectContainers(
    has: (pattern: RegExp) => FileFacts[],
    scope: { files: FileFacts[]; id: string; group: boolean },
  ): void {
    const containers = [
      ...new Set([...has(CONTAINER_FOLDER), ...scope.files.filter((file) => CONTAINER_FILE.test(file.path))]),
    ];

    const presentational = has(PRESENTATIONAL_FOLDER).filter((file) => file.path.endsWith('.tsx'));

    if (
      containers.length &&
      presentational.length &&
      containers.some((file) => file.path.endsWith('.tsx')) &&
      this.edges.some((edge) => edge.to && containers.includes(edge.from) && presentational.includes(edge.to))
    )
      this.emit('Conteneur / Présentation', scope.id, this.projectLabel(scope.id), START.strong, {
        roles: [
          ...containers
            .slice(0, SHOWN.half)
            .map((file) => ({ role: 'Conteneur', name: base(file), loc: this.fileLocation(file) })),
          ...presentational
            .slice(0, SHOWN.several)
            .map((file) => ({ role: 'Présentation', name: base(file), loc: this.fileLocation(file) })),
        ],
        evidence: [`${containers.length} conteneur(s) utilisent des composants de présentation`],
        usage: ['Accès aux données → conteneur ; affichage → composant recevant des props.'],
      });
  }

  private detectStores(scope: { files: FileFacts[]; id: string; group: boolean }): void {
    const slices = scope.files.flatMap((file) =>
      [file.top, ...file.functions].flatMap((callable) =>
        callable.calls.filter((call) => STORE_FACTORY.test(call.name)).map((call) => ({ file, call })),
      ),
    );

    if (slices.length)
      this.emit('Store unidirectionnel (Flux/Redux)', scope.id, this.projectLabel(scope.id), START.clear, {
        roles: slices.slice(0, SHOWN.dozen).map(({ file, call }) => ({
          role: REDUX_FACTORY.test(call.name) && call.name !== 'combineReducers' ? 'Tranche d’état' : 'Store',
          name: `${base(file)} (${call.name})`,
          loc: this.fileLocation(file, call.line),
        })),
        evidence: [`${slices.length} appel(s) de création de store ou de tranche`],
        usage: ['Nouvel état partagé : créer une tranche, puis l’ajouter au store racine.'],
      });
  }

  private detectMicroFrontends(scope: { files: FileFacts[]; id: string; group: boolean }): void {
    const file = scope.files.find(
      (file) =>
        file.imports.some((imported) => FEDERATION_PACKAGE.test(imported.source)) ||
        file.top.calls.some((call) => FEDERATION_PLUGIN.test(call.name)),
    );

    if (file)
      this.emit('Micro-frontends', scope.id, this.projectLabel(scope.id), START.clear, {
        roles: [{ role: 'Composition', name: base(file), loc: this.fileLocation(file) }],
        evidence: ['fédération de modules ou single-spa configurée'],
        usage: ['Exposer un module par la configuration de fédération, jamais par import direct.'],
      });
  }

  private reportFeatureSliced(
    scope: { files: FileFacts[]; id: string; group: boolean },
    layerOf: Map<FileFacts, Layer>,
    filesSeen: Set<string>,
  ): void {
    const slice = (file: FileFacts, layer: Layer) => {
      const segments = file.path.split('/');

      return segments[segments.findIndex((segment) => layer.pattern.test(segment)) + 1];
    };

    this.layered(
      'Feature-Sliced Design',
      scope,
      layerOf,
      FEATURE_SLICED_DESIGN,
      START.good + filesSeen.size * CLUE.perItem,
      [
        `couches présentes : ${FEATURE_SLICED_DESIGN.filter((layer) => filesSeen.has(layer.name))
          .map((layer) => layer.name)
          .join(', ')}`,
      ],
      this.where([...FEATURE_SLICED_DESIGN].reverse(), layerOf, {
        shared: 'Code sans métier',
        entities: 'Objet métier',
        features: 'Action de l’utilisateur',
        widgets: 'Bloc autonome d’écran',
        pages: 'Écran complet',
      }),
      {
        why: (first, second) =>
          `« ${first.name} » ne peut pas importer « ${second.name} », située au-dessus.`,
        strict: (first, second, layer) =>
          !COMMON_LAYER.test(layer.name) &&
          slice(first, layer) !== slice(second, layer) &&
          !SEGMENT_X_FOLDER.test(second.path)
            ? `Deux tranches de « ${layer.name} » ne doivent pas s’importer.`
            : undefined,
      },
    );
  }

  private reportAtomic(
    scope: { files: FileFacts[]; id: string; group: boolean },
    at: Map<FileFacts, Layer>,
    seen: Set<string>,
  ): void {
    // Une « page » hors de l'arbre des composants reste le niveau le plus haut : même règle.
    this.layered(
      'Atomic Design',
      scope,
      at,
      ATOMIC,
      START.solid + seen.size * CLUE.perItem,
      [
        `niveaux présents : ${ATOMIC.filter((layer) => seen.has(layer.name))
          .map((layer) => layer.name.toLowerCase())
          .reverse()
          .join(', ')}`,
      ],
      this.where([...ATOMIC].reverse(), at, {
        Atomes: 'Élément indivisible (bouton, champ), sans métier',
        Molécules: 'Petit groupe d’atomes avec une seule fonction',
        Organismes: 'Section autonome de l’écran',
        Gabarits: 'Mise en page sans données réelles',
        Pages: 'Gabarit branché sur les données',
      }),
      {
        why: (first, second) =>
          `Un élément de « ${first.name} » ne peut pas utiliser « ${second.name} », plus complexe que lui.`,
      },
    );
  }

  private detectModules(): void {
    for (const project of this.index.projects.filter((project) => project.files)) {
      this.detectModule(project);
    }
  }

  private detectModule(project: Project): void {
    const all = this.by(project.id).filter((type) => type.kind !== 'alias');
    const name = project.name;

    this.detectMvvm(all, project, name);

    this.detectCqrs(all, project, name);

    this.detectRepository(all, project, name);

    this.detectDomainModel(all, project, name);

    this.detectSpecification(all, project);

    this.detectUnitOfWork(all, project);
    this.detectOutbox(all, project, name);

    this.detectSaga(all, project);

    this.detectAntiCorruption(project, all, name);

    this.detectResilience(all, project, name);
  }

  private detectCqrs(all: TypeDeclaration[], project: Project, name: string): void {
    // À défaut du nom du gestionnaire, son paramètre dit ce qu'il traite : execute(c: CreateUserCommand).
    const takes = (type: TypeDeclaration, pattern: RegExp) =>
      HANDLER_NAME.test(type.name) &&
      type.methods.some(
        (callable) => callable.kind === 'method' && pattern.test(callable.parameters[0]?.type ?? ''),
      );

    const types = all.filter(
      (type) =>
        takes(type, COMMAND_NAME) ||
        COMMAND_HANDLER_NAME.test(type.name) ||
        type.implements.some((contractName) => COMMAND_HANDLER_TYPE.test(head(contractName))) ||
        this.hasAnnotation(type, COMMAND_HANDLER_ANNOTATION),
    );

    const otherTypes = all.filter(
      (type) =>
        takes(type, QUERY_NAME) ||
        QUERY_HANDLER_NAME.test(type.name) ||
        type.implements.some((contractName) => QUERY_HANDLER_TYPE.test(head(contractName))) ||
        this.hasAnnotation(type, QUERY_HANDLER_ANNOTATION),
    );

    const innerTypes = all.filter(
      (type) =>
        this.hasAnnotation(type, EVENT_SOURCING_ANNOTATION) ||
        EVENT_STORE_PREFIX.test(type.name) ||
        EVENT_STORE_NAME.test(type.name),
    );

    if (types.length && otherTypes.length)
      this.emit(
        'CQRS',
        project.id,
        name,
        START.clear + (types.length > 1 && otherTypes.length > 1 ? CLUE.light : 0),
        this.cqrsDetails(types, otherTypes),
      );
    this.reportEventSourcing(innerTypes, project, name);
  }

  private cqrsDetails(
    types: TypeDeclaration[],
    otherTypes: TypeDeclaration[],
  ): Partial<PatternInstance> & Pick<PatternInstance, 'roles' | 'evidence' | 'usage'> {
    return {
      roles: [
        ...types.slice(0, SHOWN.many).map((type) => this.role('Écriture', type)),
        ...otherTypes.slice(0, SHOWN.many).map((type) => this.role('Lecture', type)),
      ],
      evidence: [`${types.length} gestionnaire(s) de commande, ${otherTypes.length} de requête`],
      usage: [
        'Modifier l’état : une commande et son gestionnaire.',
        'Lire : une requête, sans effet de bord.',
      ],
    };
  }

  private detectRepository(all: TypeDeclaration[], project: Project, name: string): void {
    const repos = all.filter(
      (type) =>
        DATA_ACCESS_NAME.test(type.name) &&
        !(!type.isAbstract && this.index.supers(type).some((type) => DATA_ACCESS_NAME.test(type.name))) &&
        (type.isAbstract ||
          type.annotations.some((annotation) => annotation.name === 'Repository') ||
          type.extends.some((parentName) => REPOSITORY_BASE.test(head(parentName)))),
    );

    if (repos.length) {
      this.reportRepository(repos, project, name);
    }
  }

  private reportRepository(repos: TypeDeclaration[], project: Project, name: string): void {
    const implementations = repos
      .flatMap((type) => this.index.allSubtypes(type))
      .filter((type) => !repos.includes(type));

    const data = repos.filter((type) =>
      type.extends.some(
        (parentName) =>
          SPRING_DATA_BASE.test(head(parentName)) && !this.index.resolve(head(parentName), type.file),
      ),
    );

    const holders = this.index.types.filter(
      (type) =>
        !repos.includes(type) &&
        !implementations.includes(type) &&
        type.fields.some((field) => {
          const otherType = this.index.typeIn(field.type, type);

          return otherType && repos.includes(otherType);
        }),
    );

    this.emit(
      'Repository',
      project.id,
      name,
      START.solid + (implementations.length || data.length ? CLUE.solid : 0),
      {
        roles: [
          ...repos.slice(0, SHOWN.lots).map((type) => this.role('Dépôt', type)),
          ...implementations.slice(0, SHOWN.many).map((type) => this.role('Implémentation', type)),
        ],
        evidence: [
          `${repos.length} dépôt(s)${data.length ? `, dont ${data.length} généré(s) par Spring Data` : ''}`,
        ],
        usage: repositoryUsage(repos),
        usageSites: holders
          .slice(0, SHOWN.dozen)
          .map((type) => ({ file: type.file, line: type.line, what: `${type.name} détient un dépôt` })),
      },
    );
  }

  private detectDomainModel(all: TypeDeclaration[], project: Project, name: string): void {
    const aggregates = all.filter(
      (type) =>
        AGGREGATE_NAME.test(type.name) ||
        type.extends.some((parentName) => AGGREGATE_BASE.test(parentName)) ||
        this.hasAnnotation(type, AGGREGATE_ANNOTATION),
    );

    const types = all.filter(
      (type) =>
        type.extends.concat(type.implements).some((parentName) => VALUE_OBJECT_BASE.test(head(parentName))) ||
        this.hasAnnotation(type, VALUE_OBJECT_ANNOTATION),
    );

    const otherTypes = all.filter((type) =>
      type.extends.concat(type.implements).some((parentName) => DOMAIN_EVENT_BASE.test(head(parentName))),
    );

    if (aggregates.length && (types.length || otherTypes.length || aggregates.length > 1))
      this.emit(
        'DDD tactique',
        project.id,
        name,
        START.good + (types.length ? CLUE.light : 0) + (otherTypes.length ? CLUE.light : 0),
        {
          roles: [
            ...aggregates.slice(0, SHOWN.several).map((type) => this.role('Agrégat', type)),
            ...types.slice(0, SHOWN.several).map((type) => this.role('Objet-valeur', type)),
            ...otherTypes.slice(0, SHOWN.several).map((type) => this.role('Événement de domaine', type)),
          ],
          evidence: [
            `${aggregates.length} agrégat(s), ${types.length} objet(s)-valeur, ${otherTypes.length} événement(s)`,
          ],
          usage: ['Modifier l’état uniquement par une méthode de l’agrégat, qui vérifie ses invariants.'],
        },
      );
  }

  private detectResilience(all: TypeDeclaration[], project: Project, name: string): void {
    const protections = all.flatMap((type) =>
      type.methods.flatMap((method) =>
        method.annotations
          .filter((annotation) => RESILIENCE_ANNOTATION.test(annotation.name))
          .map((annotation) => ({ type, method, argument: annotation.name })),
      ),
    );

    const libraryFiles = this.index.files.filter(
      (file) =>
        file.project === project.id &&
        file.imports.some((imported) => RESILIENCE_PACKAGE.test(imported.source)),
    );

    if (protections.length || libraryFiles.length)
      this.emit('Tolérance aux pannes', project.id, name, START.clear, {
        roles: [
          ...protections.slice(0, SHOWN.dozen).map((handler) => ({
            role: handler.argument,
            name: `${handler.type.name}.${handler.method.name}`,
            typeId: handler.type.id,
            loc: { file: handler.type.file, line: handler.method.line },
          })),
          ...libraryFiles
            .slice(0, SHOWN.several)
            .map((file) => ({ role: 'Politique', name: base(file), loc: this.fileLocation(file) })),
        ],
        evidence: [`${protections.length + libraryFiles.length} appel(s) protégé(s)`],
        usage: ['Protéger tout nouvel appel distant de la même façon, avec un délai maximal.'],
      });
  }

  private detectAntiCorruption(project: Project, all: TypeDeclaration[], name: string): void {
    // Une classe qui parle à l'extérieur derrière une interface interne isole le domaine.
    const outer = new Map(
      this.interfaces
        .filter((point) => point.role === 'client' && point.project === project.id)
        .map((point) => [point.handler.split('.')[0], point]),
    );

    const antiCorruptionTypes = all.filter(
      (type) =>
        outer.has(type.name) && !type.isAbstract && this.index.supers(type).some((type) => type.isAbstract),
    );

    if (antiCorruptionTypes.length)
      this.emit('Couche anti-corruption', project.id, name, START.antiCorruption, {
        roles: antiCorruptionTypes.flatMap((type) => [
          this.role('Traducteur', type),
          ...this.index
            .supers(type)
            .filter((type) => type.isAbstract)
            .map((type) => this.role('Interface interne', type)),
        ]),
        evidence: antiCorruptionTypes
          .slice(0, SHOWN.few)
          .map(
            (type) =>
              `\`${type.name}\` appelle ${outer.get(type.name)!.label} derrière une interface interne`,
          ),
        usage: ['Le reste du code dépend de l’interface interne, jamais des types du système appelé.'],
      });
  }

  private detectSaga(all: TypeDeclaration[], project: Project): void {
    const saga = all.filter((type) => SAGA_NAME.test(type.name) || this.hasAnnotation(type, SAGA_ANNOTATION));

    if (saga.length)
      this.emit(
        'Saga',
        project.id,
        saga[0].name,
        START.solid +
          (saga.some((type) => type.methods.some((callable) => COMPENSATION_METHOD.test(callable.name)))
            ? CLUE.solid
            : 0),
        {
          roles: saga.slice(0, SHOWN.several).map((type) => this.role('Coordinateur', type)),
          evidence: saga.some((type) =>
            type.methods.some((callable) => COMPENSATION_METHOD.test(callable.name)),
          )
            ? ['étapes de compensation présentes']
            : ['aucune étape de compensation repérée par son nom'],
          usage: ['Nouvelle étape : ajouter l’action et sa compensation.'],
        },
      );
  }

  private detectSpecification(all: TypeDeclaration[], project: Project): void {
    const specifications = all.filter((type) =>
      type.methods.some((callable) => SPECIFICATION_METHOD.test(callable.name)),
    );

    const specificationRoot = specifications.find((type) => type.isAbstract);

    if (specificationRoot)
      this.emit('Specification', project.id, specificationRoot.name, START.explicit, {
        roles: [
          this.role('Spécification', specificationRoot),
          ...specifications
            .filter((type) => type !== specificationRoot)
            .slice(0, SHOWN.dozen)
            .map((type) => this.role('Critère', type)),
        ],
        evidence: ['méthode `isSatisfiedBy`'],
        usage: [`Nouveau critère : implémenter \`${specificationRoot.name}\` et combiner avec les autres.`],
      });
  }

  private detectUnitOfWork(all: TypeDeclaration[], project: Project): void {
    const unitsOfWork = all.filter(
      (type) =>
        UNIT_OF_WORK_NAME.test(type.name) ||
        (type.methods.some((callable) => callable.name === 'commit') &&
          type.methods.some((callable) => UNIT_OF_WORK_METHOD.test(callable.name))),
    );

    if (unitsOfWork.length)
      this.emit('Unit of Work', project.id, unitsOfWork[0].name, START.clear, {
        roles: unitsOfWork.slice(0, SHOWN.several).map((type) => this.role('Unité de travail', type)),
        evidence: ['regroupe les écritures avant validation'],
        usage: ['Ouvrir, modifier, puis valider une seule fois en fin de cas d’usage.'],
      });
  }

  private detectOutbox(all: TypeDeclaration[], project: Project, name: string): void {
    const box = all.filter((type) => OUTBOX_NAME.test(type.name));

    if (box.length)
      this.emit('Transactional Outbox', project.id, name, START.good + (box.length > 1 ? CLUE.solid : 0), {
        roles: box.slice(0, SHOWN.several).map((type) => this.role('Boîte d’envoi', type)),
        evidence: [
          box
            .slice(0, SHOWN.some)
            .map((type) => `\`${type.name}\``)
            .join(', '),
        ],
        usage: [
          'Enregistrer l’événement dans la même transaction que les données ; ne pas publier directement.',
        ],
      });
  }

  private reportEventSourcing(types: TypeDeclaration[], project: Project, name: string): void {
    if (types.length)
      this.emit('Event Sourcing', project.id, name, START.strong, {
        roles: types
          .slice(0, SHOWN.many)
          .map((type) =>
            this.role(STORE_WORD.test(type.name) ? 'Journal d’événements' : 'Agrégat rejouable', type),
          ),
        evidence: [
          `${types
            .map((type) => `\`${type.name}\``)
            .slice(0, SHOWN.some)
            .join(', ')}`,
        ],
        usage: ['Ajouter un événement et son rejeu ; ne jamais modifier un événement déjà stocké.'],
      });
  }

  private detectMvvm(all: TypeDeclaration[], project: Project, name: string): void {
    const types = all.filter((type) => VIEW_MODEL_NAME.test(type.name) && type.kind === 'class');

    if (types.length)
      this.emit('MVVM', project.id, name, START.good + (types.length > 1 ? CLUE.light : 0), {
        roles: types.slice(0, SHOWN.dozen).map((type) => this.role('ViewModel', type)),
        evidence: [`${types.length} ViewModel`],
        usage: ['Logique d’écran → ViewModel ; la vue ne fait que s’y lier.'],
      });
  }

  private detectSystem(): void {
    const net = this.links.filter((link) => link.kind !== 'library' && link.confidence !== 'faible');

    const deploy = [
      ...new Set(this.interfaces.filter((point) => point.role !== 'client').map((point) => point.project)),
    ];

    const talking = deploy.filter((text) => net.some((link) => link.from === text || link.to === text));

    const root = '.';

    if (talking.length >= MIN_SERVICES)
      this.emit(
        'Microservices',
        root,
        this.projectLabel(root),
        START.good + Math.min(talking.length, MAX_SERVICES_COUNTED) * CLUE.perItem,
        {
          roles: talking.map((text) => this.projectRole('Service', text)),
          evidence: [
            `${talking.length} modules exposent une interface et échangent par le réseau (${net.length} lien(s))`,
          ],
          usage: [
            'Nouveau besoin entre services : passer par un contrat (route, canal, RPC), jamais par le code interne d’un autre service.',
          ],
        },
      );
    else {
      this.reportModularMonolith(deploy, net, root);
    }

    this.detectEventDriven(net, root);

    this.detectBackendForFrontend(deploy, net);
  }

  private detectBackendForFrontend(deploy: string[], net: ProjectLink[]): void {
    for (const text of deploy.filter((item) =>
      this.interfaces.some(
        (point) => point.project === item && point.kind === 'http' && point.role === 'server',
      ),
    )) {
      const back = [
        ...new Set(
          net.filter((link) => link.from === text && link.kind !== 'message').map((link) => link.to),
        ),
      ];

      const project = this.index.projects.find((project) => project.id === text)!;
      const named = BFF_NAME.test(project.name);

      if (
        !back.length ||
        (!named &&
          !(
            project.langs.includes('typescript') &&
            !net.some((link) => link.to === text && link.kind !== 'message')
          ))
      )
        continue;

      this.emit(
        'Backend for Frontend',
        text,
        project.name,
        START.weak + (named ? CLUE.name : 0) + Math.min(back.length, MAX_FRONTS_COUNTED) * CLUE.light,
        this.backendForFrontendDetails(text, back),
      );
    }
  }

  private backendForFrontendDetails(
    text: string,
    back: string[],
  ): Partial<PatternInstance> & Pick<PatternInstance, 'roles' | 'evidence' | 'usage'> {
    return {
      roles: [
        this.projectRole('BFF', text),
        ...back.map((second) => this.projectRole('Service agrégé', second)),
      ],
      evidence: [`expose du HTTP et appelle ${back.length} service(s) ; aucun module interne ne l’appelle`],
      usage: [
        'Y placer l’agrégation et l’adaptation à l’écran ; laisser les règles métier dans les services.',
      ],
    };
  }

  private detectEventDriven(net: ProjectLink[], root: '.'): void {
    const messageLinks = net.filter((link) => link.kind === 'message');

    if (messageLinks.length)
      this.emit(
        'Architecture événementielle',
        root,
        this.projectLabel(root),
        START.good +
          Math.min(new Set(messageLinks.map((link) => link.channel)).size, MAX_CHANNELS_COUNTED) * CLUE.faint,
        {
          roles: [...new Set(messageLinks.flatMap((link) => [link.from, link.to]))].map((id) =>
            this.projectRole(
              messageLinks.some((link) => link.from === id)
                ? messageLinks.some((link) => link.to === id)
                  ? 'Émetteur et abonné'
                  : 'Émetteur'
                : 'Abonné',
              id,
            ),
          ),
          evidence: [
            ...new Set(
              messageLinks.map(
                (link) =>
                  `${this.projectLabel(link.from)} → \`${link.label}\` → ${this.projectLabel(link.to)} (${link.tech})`,
              ),
            ),
          ].slice(0, SHOWN.half),
          usage: [
            'Nouveau consommateur : s’abonner au canal existant, sans modifier l’émetteur.',
            'Changer un message : ajouter des champs facultatifs, ne pas en retirer.',
          ],
        },
      );
  }

  private reportModularMonolith(deploy: string[], net: ProjectLink[], root: '.'): void {
    const code = this.index.projects.filter((project) => project.files);
    const libraries = this.links.filter((link) => link.kind === 'library' && USAGE_LABEL.test(link.label));

    if (code.length >= MIN_SERVICES && libraries.length >= 2 && deploy.length <= 1 && !net.length)
      this.emit(
        'Monolithe modulaire',
        root,
        this.projectLabel(root),
        START.possible + (deploy.length === 1 ? CLUE.solid : 0),
        {
          roles: code
            .slice(0, SHOWN.most)
            .map((project) =>
              this.projectRole(project.id === deploy[0] ? 'Point de déploiement' : 'Module', project.id),
            ),
          evidence: [
            `${code.length} modules reliés par ${libraries.length} dépendance(s) de code, ${deploy.length ? 'une seule entrée réseau' : 'aucune entrée réseau'}`,
          ],
          usage: [
            'Nouveau besoin entre modules : passer par l’API publique du module, déclarée dans son manifeste.',
          ],
        },
      );
  }

  private projectLabel(id: string): string {
    return this.index.projects.find((project) => project.id === id)!.name;
  }

  private confidenceFor(score: number): Confidence {
    return confidenceOf(score);
  }

  private fileLocation(file: FileFacts, line = 1): SourceLocation {
    return { file: file.path, line };
  }

  private role(roleName: string, type: TypeDeclaration): PatternRole {
    return {
      role: roleName,
      typeId: type.id,
      name: type.name,
      loc: { file: type.file, line: type.line },
    };
  }

  private emit(
    pattern: PatternName,
    project: string,
    subject: string,
    score: number,
    details: Partial<PatternInstance> & Pick<PatternInstance, 'roles' | 'evidence' | 'usage'>,
  ): void {
    const otherScore = Math.round(Math.min(score, MAX_SCORE) * 100) / 100;

    if (otherScore >= MIN_SCORE && details.roles.length)
      this.out.push({
        key: `${pattern}|${project}|${subject}`,
        pattern,
        project,
        subject,
        score: otherScore,
        confidence: this.confidenceFor(otherScore),
        usageSites: [],
        ...details,
        ...lacking(pattern, otherScore, details.missing),
      });
  }

  // ================================================================ Styles en couches

  /** Segments de rangement d'un fichier, nom de module compris (`compte-domain` range autant que `domain/`). */
  private segments(otherFile: FileFacts): string[] {
    const project = this.index.projects.find((project) => project.id === otherFile.project)!;
    const relative = project.id === '.' ? otherFile.path : otherFile.path.slice(project.id.length + 1);

    const folders = relative
      .split('/')
      .slice(0, -1)
      .filter((segment) => !SOURCE_FOLDER.test(segment));

    const ownSegment =
      otherFile.lang === 'rust' ? [relative.split('/').pop()!.replace(RUST_EXTENSION, '')] : [];

    const chain: string[] = [];

    for (
      let otherProject: typeof project | undefined = project;
      otherProject && otherProject.id !== '.';
      otherProject = this.index.projects.find((project) => project.id === otherProject!.parent)
    )
      chain.unshift(...otherProject.name.replace(NPM_SCOPE, '').split(WORD_SEPARATOR));

    return [...chain, ...folders, ...ownSegment].map((text) => text.toLowerCase().replace(DASHES, '_'));
  }

  /** Retire le préfixe commun : `com.acme.api…` ne range rien si tout le monde le porte. */
  private local(files: FileFacts[]): Map<FileFacts, string[]> {
    const all = files.map((file) => this.segmentsOf.get(file)!);
    let count = 0;

    while (
      all.length > 1 &&
      all.every((segments) => segments.length > count + 1 && segments[count] === all[0][count])
    )
      count++;

    return new Map(files.map((file, index) => [file, all[index].slice(count)]));
  }

  private classify(files: FileFacts[], layers: Layer[]): Map<FileFacts, Layer> {
    const segmentsOf = this.local(files);
    const layerOf = new Map<FileFacts, Layer>();

    for (const file of files) {
      const segments = segmentsOf.get(file)!;
      const hit = layers.find((layer) => segments.some((text) => layer.pattern.test(text)));

      if (hit) layerOf.set(file, hit);
    }

    return layerOf;
  }

  private packageOf(file: FileFacts, group: boolean): string {
    return group ? `${this.projectLabel(file.project)} › ${file.module}` : file.module;
  }

  private layerSummary(layer: Layer, files: FileFacts[], scope: Scope) {
    return {
      name: layer.name,
      packages: [...new Set(files.map((file) => this.packageOf(file, scope.group)))],
      files: files.length,
    };
  }

  private layered(
    pattern: PatternName,
    scope: Scope,
    layerOf: Map<FileFacts, Layer>,
    layers: Layer[],
    score: number,
    evidence: string[],
    usage: string[],
    rules: LayerRules,
  ): void {
    const filesOf = (layer: Layer) =>
      [...layerOf].filter(([, otherLayer]) => otherLayer.name === layer.name).map(([file]) => file);

    const present = [...layers]
      .sort((first, second) => second.rank - first.rank)
      .filter((layer) => filesOf(layer).length);

    const count = new Map<string, { from: string; to: string; count: number; forbidden: boolean }>();
    const otherViolations = new Map<string, LayerViolation>();

    for (const edge of this.edges) {
      this.recordDependency({ layerOf, edge, rules, count, scope, violations: otherViolations });
    }

    const violations = [...otherViolations.values(), ...(rules.extra ?? [])];

    this.emit(pattern, scope.id, this.projectLabel(scope.id), score, {
      variant: rules.variant,
      evidence: [
        ...evidence,
        violations.length
          ? `${violations.length} dépendance(s) contraire(s) au style`
          : 'sens des dépendances respecté',
      ],
      usage,
      roles: present.map((layer) => ({
        role: 'Couche',
        name: layer.name,
        loc: this.fileLocation(filesOf(layer)[0]),
      })),
      layers: present.map((layer) => this.layerSummary(layer, filesOf(layer), scope)),
      layerEdges: [...count.values()],
      violations,
    });
  }

  private recordDependency({ layerOf, edge, rules, count, scope, violations }: RecordDependencyInput): void {
    const [layer, otherLayer] = [layerOf.get(edge.from), edge.to && layerOf.get(edge.to)];

    if (!layer || !otherLayer) return;
    const strict = layer.name === otherLayer.name ? rules.strict?.(edge.from, edge.to!, layer) : undefined;

    const bad =
      layer.name !== otherLayer.name && otherLayer.rank > layer.rank && !rules.allow?.(layer, otherLayer);

    if (layer.name !== otherLayer.name) {
      const key = `${layer.name}>${otherLayer.name}`;

      const flow =
        count.get(key) ??
        count.set(key, { from: layer.name, to: otherLayer.name, count: 0, forbidden: bad }).get(key)!;

      flow.count++;
    }

    if (!bad && !strict) return;

    this.recordViolation({ edge, scope, violations, source: layer, target: otherLayer, strict, rules });
  }

  private recordViolation({
    edge,
    scope,
    violations,
    source: layer,
    target: otherLayer,
    strict,
    rules,
  }: RecordViolationInput): void {
    const [from, to] = [this.packageOf(edge.from, scope.group), this.packageOf(edge.to!, scope.group)];

    // Dans le front, le composant est plus parlant que son dossier.
    const label = (file: FileFacts, path: string) =>
      file.lang === 'typescript' ? file.path.replace(PARENT_FOLDERS, '').replace(EXTENSION, '') : path;

    const [fromLabel, toLabel] = [label(edge.from, from), label(edge.to!, to)];

    const violation =
      violations.get(`${fromLabel}>${toLabel}`) ??
      violations
        .set(`${fromLabel}>${toLabel}`, {
          from: fromLabel,
          to: toLabel,
          fromLayer: layer.name,
          toLayer: otherLayer.name,
          message: strict ?? rules.why(layer, otherLayer),
          locs: [],
        })
        .get(`${fromLabel}>${toLabel}`)!;

    if (violation.locs.length < SHOWN.few)
      violation.locs.push(this.fileLocation(edge.from, this.importLine(edge)));
  }

  private importLine(edge: FileEdge): number {
    for (const type of edge.from.types)
      if (
        edge.to!.types.some(
          (edgeType) =>
            type.methods.some((callable) => callable.references.includes(edgeType.name)) ||
            type.fields.some((field) => field.type.includes(edgeType.name)),
        )
      )
        return type.line;

    return 1;
  }

  private covered(scope: Scope): boolean {
    return scope.group && scope.files.some((file) => this.styled.has(file.project));
  }

  private where(layers: Layer[], layerOf: Map<FileFacts, Layer>, tips: Record<string, string>): string[] {
    return layers
      .filter((layer) => tips[layer.name])
      .map((layer) => {
        const file = [...layerOf].find(([, otherLayer]) => otherLayer.name === layer.name)?.[0];

        return file
          ? `${tips[layer.name]} → \`${file.module}\`${this.index.projects.length > 1 ? ` (${this.projectLabel(file.project)})` : ''}.`
          : '';
      })
      .filter(Boolean);
  }

  // ================================================================ Patterns de domaine et d'intégration

  private by(path: string): TypeDeclaration[] {
    return this.index.types.filter((type) => type.project === path);
  }

  private hasAnnotation(type: TypeDeclaration, pattern: RegExp): boolean {
    return (
      type.annotations.some((annotation) => pattern.test(annotation.name)) ||
      type.methods.some((callable) =>
        callable.annotations.some((annotation) => pattern.test(annotation.name)),
      )
    );
  }

  // ================================================================ Échelle du dépôt

  private projectRole(roleName: string, id: string): PatternRole {
    return {
      role: roleName,
      projectId: id,
      name: this.projectLabel(id),
      loc: {
        file:
          this.index.projects.find((project) => project.id === id)!.manifest ||
          this.index.files.find((file) => file.project === id)!.path,
        line: 1,
      },
    };
  }
}

const base = (file: FileFacts) => file.path.split('/').pop()!.replace(EXTENSION, '');

function repositoryUsage(repos: TypeDeclaration[]): string[] {
  return [
    `Injecter le dépôt par son interface (${repos
      .slice(0, SHOWN.few)
      .map((type) => `\`${type.name}\``)
      .join(', ')}).`,
    'Nouvelle requête : une méthode au vocabulaire métier, pas une requête exposée.',
  ];
}

const quotedNames = (types: TypeDeclaration[], count: number): string =>
  types
    .slice(0, count)
    .map((type) => `\`${type.name}\``)
    .join(', ');
