import type { PatternName } from './catalog.ts';
import type {
  FileFacts,
  InterfacePoint,
  LayerViolation,
  Loc,
  PatternInstance,
  PatternRole,
  ProjectLink,
  TypeDecl,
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
const HEXA: Layer[] = [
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

const FSD: Layer[] = [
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
  ix: Index,
  edges: FileEdge[],
  interfaces: InterfacePoint[],
  links: ProjectLink[],
): PatternInstance[] {
  return new ArchitectureDetector(ix, edges, interfaces, links).run();
}

interface ReportHexagonalInput {
  scope: { id: string; files: FileFacts[]; group: boolean };
  layerOf: Map<FileFacts, Layer>;
  layers: Layer[];
  count: (n: string) => number;
  inversions: TypeDecl[];
  frameworkUse: (cl: Map<FileFacts, Layer>, zero: string) => LayerViolation[];
}

interface ReportCleanInput {
  scope: { id: string; files: FileFacts[]; group: boolean };
  layerOf: Map<FileFacts, Layer>;
  hasUse: boolean;
  countAtRank: (r: number) => number;
  inversions: TypeDecl[];
  frameworkUse: (cl: Map<FileFacts, Layer>, zero: string) => LayerViolation[];
}

interface Scope {
  id: string;
  files: FileFacts[];
  group: boolean;
}

interface LayerRules {
  allow?: (a: Layer, b: Layer) => boolean;
  why: (a: Layer, b: Layer) => string;
  extra?: LayerViolation[];
  variant?: string;
  strict?: (a: FileFacts, b: FileFacts, l: Layer) => string | undefined;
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

  constructor(ix: Index, edges: FileEdge[], interfaces: InterfacePoint[], links: ProjectLink[]) {
    this.index = ix;
    this.edges = edges;
    this.interfaces = interfaces;
    this.links = links;
  }

  run(): PatternInstance[] {
    this.segmentsOf = new Map(this.index.files.map((f) => [f, this.segments(f)]));

    this.collectScopes();

    this.detectLayers();
    this.detectFrontends();
    this.detectModules();
    this.detectSystem();

    return this.out.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  }

  private collectScopes(): void {
    for (const p of this.index.projects) {
      const own = this.index.files.filter((f) => f.project === p.id);

      if (own.length) this.scopes.push({ id: p.id, files: own, group: false });
      const desc = new Set([p.id]);

      for (let grew = true; grew;) {
        grew = false;

        for (const q of this.index.projects)
          if (q.parent && desc.has(q.parent) && !desc.has(q.id)) {
            desc.add(q.id);
            grew = true;
          }
      }

      if (desc.size > 1 && p.id !== '.')
        this.scopes.push({
          id: p.id,
          files: this.index.files.filter((f) => desc.has(f.project)),
          group: true,
        });
    }
  }

  private detectLayers(): void {
    for (const s of this.scopes) {
      this.detectScopeLayers(s);
    }
  }

  private detectScopeLayers(s: { id: string; files: FileFacts[]; group: boolean }): void {
    if (this.covered(s)) return;
    // --- Hexagonale / Clean
    let layers = HEXA;
    let cls = this.classify(s.files, HEXA);
    const count = (n: string) => [...cls.values()].filter((l) => l.name === n).length;
    const loc = this.local(s.files);

    if (count('Ports')) {
      layers = HEXA;
      for (const f of s.files) if (!cls.has(f) && loc.get(f)!.some((d) => TECH.test(d))) cls.set(f, HEXA[0]);
    }

    const inversions = this.findInversions(cls);

    const inner = s.files.filter((f) => (cls.get(f)?.rank ?? OUTSIDE_LAYERS) === 0);

    const frameworkUse = this.frameworkUsesIn(s);

    const hasUse = s.files.some((f) => loc.get(f)!.some((d) => USE_CASE_FOLDER.test(d)));

    if (
      inner.length &&
      count('Adaptateurs') &&
      (count('Ports') || inversions.length) &&
      !(hasUse && !count('Ports') && !s.files.some((f) => loc.get(f)!.some((d) => ADAPTER_FOLDER.test(d))))
    ) {
      this.reportHexagonal({ scope: s, layerOf: cls, layers, count, inversions, frameworkUse });

      s.files.forEach((f) => this.styled.add(f.project));

      return;
    }

    const cc = this.classify(s.files, CLEAN);
    const cn = (r: number) => [...cc.values()].filter((l) => l.rank === r).length;

    if (cn(0) && cn(1) && cn(TECHNICAL_RANK) && (hasUse || cn(2) || inversions.length)) {
      this.reportClean({ scope: s, layerOf: cc, hasUse, countAtRank: cn, inversions, frameworkUse });

      s.files.forEach((f) => this.styled.add(f.project));

      return;
    }

    this.detectThreeLayers(s);
  }

  private frameworkUsesIn(s: {
    id: string;
    files: FileFacts[];
    group: boolean;
  }): (cl: Map<FileFacts, Layer>, zero: string) => LayerViolation[] {
    const frameworkUse = (cl: Map<FileFacts, Layer>, zero: string): LayerViolation[] =>
      [...cl]
        .filter(([, l]) => l.rank === 0)
        .flatMap(([f]) => {
          const i = f.imports.find((x) =>
            FRAMEWORK[f.lang].test(`${x.source}${f.lang === 'java' ? `.${x.name}` : ''}`),
          );

          return i
            ? [
                {
                  from:
                    this.packageOf(f, s.group) === f.module
                      ? `${f.module}/${f.path.split('/').pop()}`
                      : `${this.packageOf(f, s.group)}/${f.path.split('/').pop()}`,
                  to: i.source,
                  fromLayer: zero,
                  toLayer: 'Framework',
                  message: 'Le cœur métier importe une bibliothèque technique.',
                  locs: [this.fileLoc(f)],
                },
              ]
            : [];
        });

    return frameworkUse;
  }

  private detectThreeLayers(s: { id: string; files: FileFacts[]; group: boolean }): void {
    // --- Couches classiques, d'après le rôle des classes
    const kind = (t: TypeDecl): Layer | undefined => {
      const an = (re: RegExp) => t.annotations.some((a) => re.test(a.name));

      if (t.kind === 'alias' || t.kind === 'enum') return undefined;
      if (an(CONTROLLER_ANNOTATION) || CONTROLLER_NAME.test(t.name)) return L[0];
      if (
        an(REPOSITORY_ANNOTATION) ||
        REPOSITORY_NAME.test(t.name) ||
        t.extends.some((e) => REPOSITORY_BASE.test(head(e)))
      )
        return L[2];
      if (an(SERVICE_ANNOTATION) || SERVICE_NAME.test(t.name)) return L[1];

      return undefined;
    };

    const L: Layer[] = [
      { name: 'Présentation', rank: 2, pattern: NEVER },
      { name: 'Services', rank: 1, pattern: NEVER },
      { name: 'Accès aux données', rank: 0, pattern: NEVER },
    ];

    const lc = new Map<FileFacts, Layer>();

    for (const f of s.files)
      for (const t of f.types) {
        const k = kind(t);

        if (k && !lc.has(f)) lc.set(f, k);
      }

    const ln = (r: number) => [...lc.values()].filter((l) => l.rank === r).length;

    if (!s.group && ln(0) && ln(1) && ln(2)) {
      this.reportThreeLayers(lc, s, L, ln);
    }
  }

  private reportThreeLayers(
    lc: Map<FileFacts, Layer>,
    s: { id: string; files: FileFacts[]; group: boolean },
    L: Layer[],
    ln: (r: number) => number,
  ): void {
    const bypass = this.edges.filter((e) => e.to && lc.get(e.from)?.rank === 2 && lc.get(e.to)?.rank === 0);

    this.layered(
      'Architecture en couches',
      s,
      lc,
      L,
      START.good + (Math.min(ln(0), ln(1), ln(2)) > 1 ? CLUE.solid : 0),
      [
        `${ln(2)} contrôleur(s), ${ln(1)} service(s), ${ln(0)} dépôt(s)`,
        ...(bypass.length
          ? [
              `${bypass.length} contrôleur(s) accèdent directement aux données : ${[...new Set(bypass.map((e) => e.from.path.split('/').pop()))].slice(0, SHOWN.few).join(', ')}`,
            ]
          : []),
      ],
      this.where(L, lc, {
        Présentation: 'Entrée HTTP, validation de forme',
        Services: 'Règle métier et transaction',
        'Accès aux données': 'Requête et persistance',
      }),
      { why: (a, b) => `La couche « ${a.name} » remonte vers « ${b.name} ».` },
    );
  }

  private reportHexagonal({
    scope: s,
    layerOf: cls,
    layers,
    count,
    inversions,
    frameworkUse,
  }: ReportHexagonalInput): void {
    this.layered(
      'Architecture hexagonale',
      s,
      cls,
      layers,
      START.weak +
        (count('Ports') ? CLUE.heavy : 0) +
        (inversions.length ? CLUE.strong : 0) +
        (count('Application') ? CLUE.faint : 0),
      [
        `${layers
          .filter((l) => count(l.name))
          .map((l) => l.name.toLowerCase())
          .join(', ')} identifiés par le rangement`,
        ...(inversions.length
          ? [
              `ports implémentés à l’extérieur : ${inversions
                .slice(0, SHOWN.some)
                .map((t) => `\`${t.name}\``)
                .join(', ')}`,
            ]
          : []),
      ],
      this.where(layers, cls, {
        Domaine: 'Règle métier',
        Ports: 'Besoin externe exprimé par une interface',
        Application: 'Orchestration d’un cas d’usage',
        Adaptateurs: 'Base de données, HTTP, broker',
      }),
      {
        allow: (a, b) => a.rank <= 1 && b.rank <= 1,
        why: (a, b) => `${a.name} ne doit pas connaître ${b.name} : la dépendance pointe vers l’extérieur.`,
        extra: frameworkUse(cls, 'Domaine'),
      },
    );
  }

  private reportClean({
    scope: s,
    layerOf: cc,
    hasUse,
    countAtRank: cn,
    inversions,
    frameworkUse,
  }: ReportCleanInput): void {
    this.layered(
      'Clean Architecture',
      s,
      cc,
      CLEAN,
      START.possible +
        (hasUse ? CLUE.solid : 0) +
        (cn(2) ? CLUE.light : 0) +
        (inversions.length ? CLUE.light : 0),
      [
        `cercles identifiés : ${CLEAN.filter((l) => cn(l.rank))
          .map((l) => l.name.toLowerCase())
          .join(', ')}`,
        ...(inversions.length
          ? [
              `inversion par ${inversions
                .slice(0, SHOWN.few)
                .map((t) => `\`${t.name}\``)
                .join(', ')}`,
            ]
          : []),
      ],
      this.where(CLEAN, cc, {
        Entités: 'Règle valable pour toute l’entreprise',
        'Cas d’usage': 'Règle propre à l’application',
        'Adaptateurs d’interface': 'Contrôleur ou présentation',
        'Frameworks et infrastructure': 'Accès technique',
      }),
      {
        why: (a, b) => `« ${a.name} » ne doit rien savoir de « ${b.name} ».`,
        extra: frameworkUse(cc, 'Entités'),
        variant: hasUse ? undefined : 'en oignon',
      },
    );
  }

  private findInversions(cls: Map<FileFacts, Layer>): TypeDecl[] {
    /** Preuve de l'inversion : une interface intérieure implémentée à l'extérieur. */
    const inversions = this.index.types.filter((t) => {
      const l = cls.get(this.index.byPath.get(t.file)!);

      return (
        t.isAbstract &&
        l &&
        l.rank < TECHNICAL_RANK &&
        this.index.allSubs(t).some((x) => cls.get(this.index.byPath.get(x.file)!)?.rank === TECHNICAL_RANK)
      );
    });

    return inversions;
  }

  private detectFrontends(): void {
    // --- Front-end
    const ts = this.scopes
      .filter((s) => !s.group)
      .map((s) => ({ ...s, files: s.files.filter((f) => f.lang === 'typescript') }))
      .filter((s) => s.files.length > 2);

    for (const s of ts) {
      this.detectFrontend(s);
    }
  }

  private detectFrontend(s: { files: FileFacts[]; id: string; group: boolean }): void {
    const at = this.classify(s.files, ATOMIC);
    const seen = new Set([...at.values()].map((l) => l.name));

    if (
      seen.has('Atomes') &&
      (seen.has('Molécules') || seen.has('Organismes')) &&
      seen.size >= MIN_ATOMIC_LEVELS
    ) {
      this.reportAtomic(s, at, seen);
    }

    const fs = this.classify(s.files, FSD);
    const fseen = new Set([...fs.values()].map((l) => l.name));

    if (fseen.has('features') && fseen.has('shared') && fseen.has('entities')) {
      this.reportFeatureSliced(s, fs, fseen);
    }

    this.detectFrontendRoles(s);
  }

  private detectFrontendRoles(s: { files: FileFacts[]; id: string; group: boolean }): void {
    const l = this.local(s.files);
    const has = (re: RegExp) => s.files.filter((f) => l.get(f)!.some((d) => re.test(d)));

    this.detectContainers(has, s);

    this.detectStores(s);

    this.detectMicroFrontends(s);
  }

  private detectContainers(
    has: (re: RegExp) => FileFacts[],
    s: { files: FileFacts[]; id: string; group: boolean },
  ): void {
    const cont = [
      ...new Set([...has(CONTAINER_FOLDER), ...s.files.filter((f) => CONTAINER_FILE.test(f.path))]),
    ];

    const pres = has(PRESENTATIONAL_FOLDER).filter((f) => f.path.endsWith('.tsx'));

    if (
      cont.length &&
      pres.length &&
      cont.some((f) => f.path.endsWith('.tsx')) &&
      this.edges.some((e) => e.to && cont.includes(e.from) && pres.includes(e.to))
    )
      this.emit('Conteneur / Présentation', s.id, this.pname(s.id), START.strong, {
        roles: [
          ...cont
            .slice(0, SHOWN.half)
            .map((f) => ({ role: 'Conteneur', name: base(f), loc: this.fileLoc(f) })),
          ...pres
            .slice(0, SHOWN.several)
            .map((f) => ({ role: 'Présentation', name: base(f), loc: this.fileLoc(f) })),
        ],
        evidence: [`${cont.length} conteneur(s) utilisent des composants de présentation`],
        usage: ['Accès aux données → conteneur ; affichage → composant recevant des props.'],
      });
  }

  private detectStores(s: { files: FileFacts[]; id: string; group: boolean }): void {
    const slices = s.files.flatMap((file) =>
      [file.top, ...file.functions].flatMap((u) =>
        u.calls.filter((c) => STORE_FACTORY.test(c.name)).map((call) => ({ f: file, c: call })),
      ),
    );

    if (slices.length)
      this.emit('Store unidirectionnel (Flux/Redux)', s.id, this.pname(s.id), START.clear, {
        roles: slices.slice(0, SHOWN.dozen).map(({ f, c }) => ({
          role: REDUX_FACTORY.test(c.name) && c.name !== 'combineReducers' ? 'Tranche d’état' : 'Store',
          name: `${base(f)} (${c.name})`,
          loc: this.fileLoc(f, c.line),
        })),
        evidence: [`${slices.length} appel(s) de création de store ou de tranche`],
        usage: ['Nouvel état partagé : créer une tranche, puis l’ajouter au store racine.'],
      });
  }

  private detectMicroFrontends(s: { files: FileFacts[]; id: string; group: boolean }): void {
    const mf = s.files.find(
      (f) =>
        f.imports.some((i) => FEDERATION_PACKAGE.test(i.source)) ||
        f.top.calls.some((c) => FEDERATION_PLUGIN.test(c.name)),
    );

    if (mf)
      this.emit('Micro-frontends', s.id, this.pname(s.id), START.clear, {
        roles: [{ role: 'Composition', name: base(mf), loc: this.fileLoc(mf) }],
        evidence: ['fédération de modules ou single-spa configurée'],
        usage: ['Exposer un module par la configuration de fédération, jamais par import direct.'],
      });
  }

  private reportFeatureSliced(
    s: { files: FileFacts[]; id: string; group: boolean },
    fs: Map<FileFacts, Layer>,
    fseen: Set<string>,
  ): void {
    const slice = (f: FileFacts, l: Layer) => {
      const p = f.path.split('/');

      return p[p.findIndex((x) => l.pattern.test(x)) + 1];
    };

    this.layered(
      'Feature-Sliced Design',
      s,
      fs,
      FSD,
      START.good + fseen.size * CLUE.perItem,
      [
        `couches présentes : ${FSD.filter((l) => fseen.has(l.name))
          .map((l) => l.name)
          .join(', ')}`,
      ],
      this.where([...FSD].reverse(), fs, {
        shared: 'Code sans métier',
        entities: 'Objet métier',
        features: 'Action de l’utilisateur',
        widgets: 'Bloc autonome d’écran',
        pages: 'Écran complet',
      }),
      {
        why: (a, b) => `« ${a.name} » ne peut pas importer « ${b.name} », située au-dessus.`,
        strict: (a, b, l) =>
          !COMMON_LAYER.test(l.name) && slice(a, l) !== slice(b, l) && !SEGMENT_X_FOLDER.test(b.path)
            ? `Deux tranches de « ${l.name} » ne doivent pas s’importer.`
            : undefined,
      },
    );
  }

  private reportAtomic(
    s: { files: FileFacts[]; id: string; group: boolean },
    at: Map<FileFacts, Layer>,
    seen: Set<string>,
  ): void {
    // Une « page » hors de l'arbre des composants reste le niveau le plus haut : même règle.
    this.layered(
      'Atomic Design',
      s,
      at,
      ATOMIC,
      START.solid + seen.size * CLUE.perItem,
      [
        `niveaux présents : ${ATOMIC.filter((l) => seen.has(l.name))
          .map((l) => l.name.toLowerCase())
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
        why: (a, b) =>
          `Un élément de « ${a.name} » ne peut pas utiliser « ${b.name} », plus complexe que lui.`,
      },
    );
  }

  private detectModules(): void {
    for (const p of this.index.projects.filter((x) => x.files)) {
      this.detectModule(p);
    }
  }

  private detectModule(p: Project): void {
    const all = this.by(p.id).filter((t) => t.kind !== 'alias');
    const name = p.name;

    this.detectMvvm(all, p, name);

    this.detectCqrs(all, p, name);

    this.detectRepository(all, p, name);

    this.detectDomainModel(all, p, name);

    this.detectSpecification(all, p);

    this.detectUnitOfWork(all, p);
    this.detectOutbox(all, p, name);

    this.detectSaga(all, p);

    this.detectAntiCorruption(p, all, name);

    this.detectResilience(all, p, name);
  }

  private detectCqrs(all: TypeDecl[], p: Project, name: string): void {
    // À défaut du nom du gestionnaire, son paramètre dit ce qu'il traite : execute(c: CreateUserCommand).
    const takes = (t: TypeDecl, re: RegExp) =>
      HANDLER_NAME.test(t.name) &&
      t.methods.some((m) => m.kind === 'method' && re.test(m.parameters[0]?.type ?? ''));

    const ch = all.filter(
      (t) =>
        takes(t, COMMAND_NAME) ||
        COMMAND_HANDLER_NAME.test(t.name) ||
        t.implements.some((i) => COMMAND_HANDLER_TYPE.test(head(i))) ||
        this.hasAnnotation(t, COMMAND_HANDLER_ANNOTATION),
    );

    const qh = all.filter(
      (t) =>
        takes(t, QUERY_NAME) ||
        QUERY_HANDLER_NAME.test(t.name) ||
        t.implements.some((i) => QUERY_HANDLER_TYPE.test(head(i))) ||
        this.hasAnnotation(t, QUERY_HANDLER_ANNOTATION),
    );

    const eh = all.filter(
      (t) =>
        this.hasAnnotation(t, EVENT_SOURCING_ANNOTATION) ||
        EVENT_STORE_PREFIX.test(t.name) ||
        EVENT_STORE_NAME.test(t.name),
    );

    if (ch.length && qh.length)
      this.emit('CQRS', p.id, name, START.clear + (ch.length > 1 && qh.length > 1 ? CLUE.light : 0), {
        roles: [
          ...ch.slice(0, SHOWN.many).map((t) => this.role('Écriture', t)),
          ...qh.slice(0, SHOWN.many).map((t) => this.role('Lecture', t)),
        ],
        evidence: [`${ch.length} gestionnaire(s) de commande, ${qh.length} de requête`],
        usage: [
          'Modifier l’état : une commande et son gestionnaire.',
          'Lire : une requête, sans effet de bord.',
        ],
      });
    this.reportEventSourcing(eh, p, name);
  }

  private detectRepository(all: TypeDecl[], p: Project, name: string): void {
    const repos = all.filter(
      (t) =>
        DATA_ACCESS_NAME.test(t.name) &&
        !(!t.isAbstract && this.index.supers(t).some((s) => DATA_ACCESS_NAME.test(s.name))) &&
        (t.isAbstract ||
          t.annotations.some((a) => a.name === 'Repository') ||
          t.extends.some((e) => REPOSITORY_BASE.test(head(e)))),
    );

    if (repos.length) {
      this.reportRepository(repos, p, name);
    }
  }

  private reportRepository(repos: TypeDecl[], p: Project, name: string): void {
    const impl = repos.flatMap((r) => this.index.allSubs(r)).filter((t) => !repos.includes(t));

    const data = repos.filter((t) =>
      t.extends.some((e) => SPRING_DATA_BASE.test(head(e)) && !this.index.resolve(head(e), t.file)),
    );

    const holders = this.index.types.filter(
      (t) =>
        !repos.includes(t) &&
        !impl.includes(t) &&
        t.fields.some((f) => {
          const r = this.index.typeIn(f.type, t);

          return r && repos.includes(r);
        }),
    );

    this.emit('Repository', p.id, name, START.solid + (impl.length || data.length ? CLUE.solid : 0), {
      roles: [
        ...repos.slice(0, SHOWN.lots).map((t) => this.role('Dépôt', t)),
        ...impl.slice(0, SHOWN.many).map((t) => this.role('Implémentation', t)),
      ],
      evidence: [
        `${repos.length} dépôt(s)${data.length ? `, dont ${data.length} généré(s) par Spring Data` : ''}`,
      ],
      usage: [
        `Injecter le dépôt par son interface (${repos
          .slice(0, SHOWN.few)
          .map((r) => `\`${r.name}\``)
          .join(', ')}).`,
        'Nouvelle requête : une méthode au vocabulaire métier, pas une requête exposée.',
      ],
      usageSites: holders
        .slice(0, SHOWN.dozen)
        .map((t) => ({ file: t.file, line: t.line, what: `${t.name} détient un dépôt` })),
    });
  }

  private detectDomainModel(all: TypeDecl[], p: Project, name: string): void {
    const agg = all.filter(
      (t) =>
        AGGREGATE_NAME.test(t.name) ||
        t.extends.some((e) => AGGREGATE_BASE.test(e)) ||
        this.hasAnnotation(t, AGGREGATE_ANNOTATION),
    );

    const vo = all.filter(
      (t) =>
        t.extends.concat(t.implements).some((e) => VALUE_OBJECT_BASE.test(head(e))) ||
        this.hasAnnotation(t, VALUE_OBJECT_ANNOTATION),
    );

    const de = all.filter((t) => t.extends.concat(t.implements).some((e) => DOMAIN_EVENT_BASE.test(head(e))));

    if (agg.length && (vo.length || de.length || agg.length > 1))
      this.emit(
        'DDD tactique',
        p.id,
        name,
        START.good + (vo.length ? CLUE.light : 0) + (de.length ? CLUE.light : 0),
        {
          roles: [
            ...agg.slice(0, SHOWN.several).map((t) => this.role('Agrégat', t)),
            ...vo.slice(0, SHOWN.several).map((t) => this.role('Objet-valeur', t)),
            ...de.slice(0, SHOWN.several).map((t) => this.role('Événement de domaine', t)),
          ],
          evidence: [`${agg.length} agrégat(s), ${vo.length} objet(s)-valeur, ${de.length} événement(s)`],
          usage: ['Modifier l’état uniquement par une méthode de l’agrégat, qui vérifie ses invariants.'],
        },
      );
  }

  private detectResilience(all: TypeDecl[], p: Project, name: string): void {
    const res = all.flatMap((type) =>
      type.methods.flatMap((method) =>
        method.annotations
          .filter((a) => RESILIENCE_ANNOTATION.test(a.name))
          .map((a) => ({ t: type, m: method, argument: a.name })),
      ),
    );

    const lib = this.index.files.filter(
      (f) => f.project === p.id && f.imports.some((i) => RESILIENCE_PACKAGE.test(i.source)),
    );

    if (res.length || lib.length)
      this.emit('Tolérance aux pannes', p.id, name, START.clear, {
        roles: [
          ...res.slice(0, SHOWN.dozen).map((r) => ({
            role: r.argument,
            name: `${r.t.name}.${r.m.name}`,
            typeId: r.t.id,
            loc: { file: r.t.file, line: r.m.line },
          })),
          ...lib
            .slice(0, SHOWN.several)
            .map((f) => ({ role: 'Politique', name: base(f), loc: this.fileLoc(f) })),
        ],
        evidence: [`${res.length + lib.length} appel(s) protégé(s)`],
        usage: ['Protéger tout nouvel appel distant de la même façon, avec un délai maximal.'],
      });
  }

  private detectAntiCorruption(p: Project, all: TypeDecl[], name: string): void {
    // Une classe qui parle à l'extérieur derrière une interface interne isole le domaine.
    const outer = new Map(
      this.interfaces
        .filter((i) => i.role === 'client' && i.project === p.id)
        .map((i) => [i.handler.split('.')[0], i]),
    );

    const acl = all.filter(
      (t) => outer.has(t.name) && !t.isAbstract && this.index.supers(t).some((s) => s.isAbstract),
    );

    if (acl.length)
      this.emit('Couche anti-corruption', p.id, name, START.antiCorruption, {
        roles: acl.flatMap((t) => [
          this.role('Traducteur', t),
          ...this.index
            .supers(t)
            .filter((s) => s.isAbstract)
            .map((s) => this.role('Interface interne', s)),
        ]),
        evidence: acl
          .slice(0, SHOWN.few)
          .map((t) => `\`${t.name}\` appelle ${outer.get(t.name)!.label} derrière une interface interne`),
        usage: ['Le reste du code dépend de l’interface interne, jamais des types du système appelé.'],
      });
  }

  private detectSaga(all: TypeDecl[], p: Project): void {
    const saga = all.filter((t) => SAGA_NAME.test(t.name) || this.hasAnnotation(t, SAGA_ANNOTATION));

    if (saga.length)
      this.emit(
        'Saga',
        p.id,
        saga[0].name,
        START.solid +
          (saga.some((t) => t.methods.some((m) => COMPENSATION_METHOD.test(m.name))) ? CLUE.solid : 0),
        {
          roles: saga.slice(0, SHOWN.several).map((t) => this.role('Coordinateur', t)),
          evidence: saga.some((t) => t.methods.some((m) => COMPENSATION_METHOD.test(m.name)))
            ? ['étapes de compensation présentes']
            : ['aucune étape de compensation repérée par son nom'],
          usage: ['Nouvelle étape : ajouter l’action et sa compensation.'],
        },
      );
  }

  private detectSpecification(all: TypeDecl[], p: Project): void {
    const spec = all.filter((t) => t.methods.some((m) => SPECIFICATION_METHOD.test(m.name)));
    const specRoot = spec.find((t) => t.isAbstract);

    if (specRoot)
      this.emit('Specification', p.id, specRoot.name, START.explicit, {
        roles: [
          this.role('Spécification', specRoot),
          ...spec
            .filter((t) => t !== specRoot)
            .slice(0, SHOWN.dozen)
            .map((t) => this.role('Critère', t)),
        ],
        evidence: ['méthode `isSatisfiedBy`'],
        usage: [`Nouveau critère : implémenter \`${specRoot.name}\` et combiner avec les autres.`],
      });
  }

  private detectUnitOfWork(all: TypeDecl[], p: Project): void {
    const uow = all.filter(
      (t) =>
        UNIT_OF_WORK_NAME.test(t.name) ||
        (t.methods.some((m) => m.name === 'commit') &&
          t.methods.some((m) => UNIT_OF_WORK_METHOD.test(m.name))),
    );

    if (uow.length)
      this.emit('Unit of Work', p.id, uow[0].name, START.clear, {
        roles: uow.slice(0, SHOWN.several).map((t) => this.role('Unité de travail', t)),
        evidence: ['regroupe les écritures avant validation'],
        usage: ['Ouvrir, modifier, puis valider une seule fois en fin de cas d’usage.'],
      });
  }

  private detectOutbox(all: TypeDecl[], p: Project, name: string): void {
    const box = all.filter((t) => OUTBOX_NAME.test(t.name));

    if (box.length)
      this.emit('Transactional Outbox', p.id, name, START.good + (box.length > 1 ? CLUE.solid : 0), {
        roles: box.slice(0, SHOWN.several).map((t) => this.role('Boîte d’envoi', t)),
        evidence: [
          box
            .slice(0, SHOWN.some)
            .map((t) => `\`${t.name}\``)
            .join(', '),
        ],
        usage: [
          'Enregistrer l’événement dans la même transaction que les données ; ne pas publier directement.',
        ],
      });
  }

  private reportEventSourcing(eh: TypeDecl[], p: Project, name: string): void {
    if (eh.length)
      this.emit('Event Sourcing', p.id, name, START.strong, {
        roles: eh
          .slice(0, SHOWN.many)
          .map((t) => this.role(STORE_WORD.test(t.name) ? 'Journal d’événements' : 'Agrégat rejouable', t)),
        evidence: [
          `${eh
            .map((t) => `\`${t.name}\``)
            .slice(0, SHOWN.some)
            .join(', ')}`,
        ],
        usage: ['Ajouter un événement et son rejeu ; ne jamais modifier un événement déjà stocké.'],
      });
  }

  private detectMvvm(all: TypeDecl[], p: Project, name: string): void {
    const vm = all.filter((t) => VIEW_MODEL_NAME.test(t.name) && t.kind === 'class');

    if (vm.length)
      this.emit('MVVM', p.id, name, START.good + (vm.length > 1 ? CLUE.light : 0), {
        roles: vm.slice(0, SHOWN.dozen).map((t) => this.role('ViewModel', t)),
        evidence: [`${vm.length} ViewModel`],
        usage: ['Logique d’écran → ViewModel ; la vue ne fait que s’y lier.'],
      });
  }

  private detectSystem(): void {
    const net = this.links.filter((l) => l.kind !== 'library' && l.confidence !== 'faible');

    const deploy = [...new Set(this.interfaces.filter((i) => i.role !== 'client').map((i) => i.project))];

    const talking = deploy.filter((d) => net.some((l) => l.from === d || l.to === d));

    const root = '.';

    if (talking.length >= MIN_SERVICES)
      this.emit(
        'Microservices',
        root,
        this.pname(root),
        START.good + Math.min(talking.length, MAX_SERVICES_COUNTED) * CLUE.perItem,
        {
          roles: talking.map((d) => this.prole('Service', d)),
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
    for (const d of deploy.filter((x) =>
      this.interfaces.some((i) => i.project === x && i.kind === 'http' && i.role === 'server'),
    )) {
      const back = [...new Set(net.filter((l) => l.from === d && l.kind !== 'message').map((l) => l.to))];
      const p = this.index.projects.find((x) => x.id === d)!;
      const named = BFF_NAME.test(p.name);

      if (
        !back.length ||
        (!named && !(p.langs.includes('typescript') && !net.some((l) => l.to === d && l.kind !== 'message')))
      )
        continue;

      this.emit(
        'Backend for Frontend',
        d,
        p.name,
        START.weak + (named ? CLUE.name : 0) + Math.min(back.length, MAX_FRONTS_COUNTED) * CLUE.light,
        {
          roles: [this.prole('BFF', d), ...back.map((b) => this.prole('Service agrégé', b))],
          evidence: [
            `expose du HTTP et appelle ${back.length} service(s) ; aucun module interne ne l’appelle`,
          ],
          usage: [
            'Y placer l’agrégation et l’adaptation à l’écran ; laisser les règles métier dans les services.',
          ],
        },
      );
    }
  }

  private detectEventDriven(net: ProjectLink[], root: '.'): void {
    const msg = net.filter((l) => l.kind === 'message');

    if (msg.length)
      this.emit(
        'Architecture événementielle',
        root,
        this.pname(root),
        START.good + Math.min(new Set(msg.map((l) => l.channel)).size, MAX_CHANNELS_COUNTED) * CLUE.faint,
        {
          roles: [...new Set(msg.flatMap((l) => [l.from, l.to]))].map((id) =>
            this.prole(
              msg.some((l) => l.from === id)
                ? msg.some((l) => l.to === id)
                  ? 'Émetteur et abonné'
                  : 'Émetteur'
                : 'Abonné',
              id,
            ),
          ),
          evidence: [
            ...new Set(
              msg.map((l) => `${this.pname(l.from)} → \`${l.label}\` → ${this.pname(l.to)} (${l.tech})`),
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
    const code = this.index.projects.filter((p) => p.files);
    const libs = this.links.filter((l) => l.kind === 'library' && USAGE_LABEL.test(l.label));

    if (code.length >= MIN_SERVICES && libs.length >= 2 && deploy.length <= 1 && !net.length)
      this.emit(
        'Monolithe modulaire',
        root,
        this.pname(root),
        START.possible + (deploy.length === 1 ? CLUE.solid : 0),
        {
          roles: code
            .slice(0, SHOWN.most)
            .map((p) => this.prole(p.id === deploy[0] ? 'Point de déploiement' : 'Module', p.id)),
          evidence: [
            `${code.length} modules reliés par ${libs.length} dépendance(s) de code, ${deploy.length ? 'une seule entrée réseau' : 'aucune entrée réseau'}`,
          ],
          usage: [
            'Nouveau besoin entre modules : passer par l’API publique du module, déclarée dans son manifeste.',
          ],
        },
      );
  }

  private pname(id: string): string {
    return this.index.projects.find((p) => p.id === id)!.name;
  }

  private confidenceFor(s: number): Confidence {
    return confidenceOf(s);
  }

  private fileLoc(f: FileFacts, line = 1): Loc {
    return { file: f.path, line };
  }

  private role(r: string, t: TypeDecl): PatternRole {
    return {
      role: r,
      typeId: t.id,
      name: t.name,
      loc: { file: t.file, line: t.line },
    };
  }

  private emit(
    pattern: PatternName,
    project: string,
    subject: string,
    score: number,
    x: Partial<PatternInstance> & Pick<PatternInstance, 'roles' | 'evidence' | 'usage'>,
  ): void {
    const s = Math.round(Math.min(score, MAX_SCORE) * 100) / 100;

    if (s >= MIN_SCORE && x.roles.length)
      this.out.push({
        key: `${pattern}|${project}|${subject}`,
        pattern,
        project,
        subject,
        score: s,
        confidence: this.confidenceFor(s),
        usageSites: [],
        ...x,
        ...lacking(pattern, s, x.missing),
      });
  }

  // ================================================================ Styles en couches

  /** Segments de rangement d'un fichier, nom de module compris (`compte-domain` range autant que `domain/`). */
  private segments(f: FileFacts): string[] {
    const p = this.index.projects.find((x) => x.id === f.project)!;
    const rel = p.id === '.' ? f.path : f.path.slice(p.id.length + 1);

    const dirs = rel
      .split('/')
      .slice(0, -1)
      .filter((d) => !SOURCE_FOLDER.test(d));

    const file = f.lang === 'rust' ? [rel.split('/').pop()!.replace(RUST_EXTENSION, '')] : [];
    const chain: string[] = [];

    for (
      let q: typeof p | undefined = p;
      q && q.id !== '.';
      q = this.index.projects.find((x) => x.id === q!.parent)
    )
      chain.unshift(...q.name.replace(NPM_SCOPE, '').split(WORD_SEPARATOR));

    return [...chain, ...dirs, ...file].map((s) => s.toLowerCase().replace(DASHES, '_'));
  }

  /** Retire le préfixe commun : `com.acme.api…` ne range rien si tout le monde le porte. */
  private local(files: FileFacts[]): Map<FileFacts, string[]> {
    const all = files.map((f) => this.segmentsOf.get(f)!);
    let n = 0;

    while (all.length > 1 && all.every((s) => s.length > n + 1 && s[n] === all[0][n])) n++;

    return new Map(files.map((f, i) => [f, all[i].slice(n)]));
  }

  private classify(files: FileFacts[], layers: Layer[]): Map<FileFacts, Layer> {
    const l = this.local(files);
    const m = new Map<FileFacts, Layer>();

    for (const f of files) {
      const s = l.get(f)!;
      const hit = layers.find((x) => s.some((d) => x.pattern.test(d)));

      if (hit) m.set(f, hit);
    }

    return m;
  }

  private packageOf(f: FileFacts, group: boolean): string {
    return group ? `${this.pname(f.project)} › ${f.module}` : f.module;
  }

  private layered(
    pattern: PatternName,
    scope: Scope,
    cls: Map<FileFacts, Layer>,
    layers: Layer[],
    score: number,
    evidence: string[],
    usage: string[],
    o: LayerRules,
  ): void {
    const filesOf = (l: Layer) => [...cls].filter(([, x]) => x.name === l.name).map(([f]) => f);
    const present = [...layers].sort((a, b) => b.rank - a.rank).filter((l) => filesOf(l).length);
    const count = new Map<string, { from: string; to: string; count: number; forbidden: boolean }>();
    const vio = new Map<string, LayerViolation>();

    for (const e of this.edges) {
      this.recordDependency({ layerOf: cls, edge: e, rules: o, count, scope, violations: vio });
    }

    const violations = [...vio.values(), ...(o.extra ?? [])];

    this.emit(pattern, scope.id, this.pname(scope.id), score, {
      variant: o.variant,
      evidence: [
        ...evidence,
        violations.length
          ? `${violations.length} dépendance(s) contraire(s) au style`
          : 'sens des dépendances respecté',
      ],
      usage,
      roles: present.map((l) => ({ role: 'Couche', name: l.name, loc: this.fileLoc(filesOf(l)[0]) })),
      layers: present.map((l) => {
        const fs = filesOf(l);

        return {
          name: l.name,
          packages: [...new Set(fs.map((f) => this.packageOf(f, scope.group)))],
          files: fs.length,
        };
      }),
      layerEdges: [...count.values()],
      violations,
    });
  }

  private recordDependency({
    layerOf: cls,
    edge: e,
    rules: o,
    count,
    scope,
    violations: vio,
  }: RecordDependencyInput): void {
    const [a, b] = [cls.get(e.from), e.to && cls.get(e.to)];

    if (!a || !b) return;
    const strict = a.name === b.name ? o.strict?.(e.from, e.to!, a) : undefined;
    const bad = a.name !== b.name && b.rank > a.rank && !o.allow?.(a, b);

    if (a.name !== b.name) {
      const k = `${a.name}>${b.name}`;

      const c = count.get(k) ?? count.set(k, { from: a.name, to: b.name, count: 0, forbidden: bad }).get(k)!;

      c.count++;
    }

    if (!bad && !strict) return;
    this.recordViolation({ edge: e, scope, violations: vio, source: a, target: b, strict, rules: o });
  }

  private recordViolation({
    edge: e,
    scope,
    violations: vio,
    source: a,
    target: b,
    strict,
    rules: o,
  }: RecordViolationInput): void {
    const [from, to] = [this.packageOf(e.from, scope.group), this.packageOf(e.to!, scope.group)];

    // Dans le front, le composant est plus parlant que son dossier.
    const label = (f: FileFacts, p: string) =>
      f.lang === 'typescript' ? f.path.replace(PARENT_FOLDERS, '').replace(EXTENSION, '') : p;

    const [fl, tl] = [label(e.from, from), label(e.to!, to)];

    const v =
      vio.get(`${fl}>${tl}`) ??
      vio
        .set(`${fl}>${tl}`, {
          from: fl,
          to: tl,
          fromLayer: a.name,
          toLayer: b.name,
          message: strict ?? o.why(a, b),
          locs: [],
        })
        .get(`${fl}>${tl}`)!;

    if (v.locs.length < SHOWN.few) v.locs.push(this.fileLoc(e.from, this.importLine(e)));
  }

  private importLine(e: FileEdge): number {
    for (const t of e.from.types)
      if (
        e.to!.types.some(
          (x) =>
            t.methods.some((m) => m.references.includes(x.name)) ||
            t.fields.some((f) => f.type.includes(x.name)),
        )
      )
        return t.line;

    return 1;
  }

  private covered(s: Scope): boolean {
    return s.group && s.files.some((f) => this.styled.has(f.project));
  }

  private where(layers: Layer[], cls: Map<FileFacts, Layer>, tips: Record<string, string>): string[] {
    return layers
      .filter((l) => tips[l.name])
      .map((l) => {
        const f = [...cls].find(([, x]) => x.name === l.name)?.[0];

        return f
          ? `${tips[l.name]} → \`${f.module}\`${this.index.projects.length > 1 ? ` (${this.pname(f.project)})` : ''}.`
          : '';
      })
      .filter(Boolean);
  }

  // ================================================================ Patterns de domaine et d'intégration

  private by(p: string): TypeDecl[] {
    return this.index.types.filter((t) => t.project === p);
  }

  private hasAnnotation(t: TypeDecl, re: RegExp): boolean {
    return (
      t.annotations.some((a) => re.test(a.name)) ||
      t.methods.some((m) => m.annotations.some((a) => re.test(a.name)))
    );
  }

  // ================================================================ Échelle du dépôt

  private prole(r: string, id: string): PatternRole {
    return {
      role: r,
      projectId: id,
      name: this.pname(id),
      loc: {
        file:
          this.index.projects.find((p) => p.id === id)!.manifest ||
          this.index.files.find((f) => f.project === id)!.path,
        line: 1,
      },
    };
  }
}

const base = (f: FileFacts) => f.path.split('/').pop()!.replace(EXTENSION, '');
