import type {
  FileFacts,
  InterfacePoint,
  LayerViolation,
  Loc,
  PatternInstance,
  PatternRole,
  ProjectLink,
  TypeDecl,
} from '../model.ts';
import { head, type Index } from '../analysis/index.ts';
import type { FileEdge } from '../analysis/snapshot.ts';
import { lacking } from './clues.ts';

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
  re: RegExp;
}

/** L'ordre donne la priorité de classement : `infrastructure/model` est un adaptateur, pas le domaine. */
const HEXA: Layer[] = [
  { name: 'Adaptateurs', rank: 3, re: /^(adapters?|infra(structure)?|driven|driving|primary|secondary)$/ },
  { name: 'Ports', rank: 1, re: /^ports?$/ },
  { name: 'Application', rank: 2, re: /^(application|usecases?|use_cases?)$/ },
  { name: 'Domaine', rank: 0, re: /^(domain|model|models|core|entities)$/ },
];

/** Une fois les ports présents, ces dossiers techniques jouent le rôle d'adaptateurs. */
const TECH =
  /^(persistence|web|rest|http|messaging|kafka|jpa|db|database|repository|repositories|controllers?|api|grpc|clients?|external|gateways?|storage|sql|postgres|mongo)$/;

const CLEAN: Layer[] = [
  {
    name: 'Frameworks et infrastructure',
    rank: 3,
    re: /^(infra(structure)?|frameworks?|drivers|persistence|external)$/,
  },
  {
    name: 'Adaptateurs d’interface',
    rank: 2,
    re: /^(presentation|presenters?|controllers?|interfaces?|interface_adapters?|gateways?|web|api|rest|ui)$/,
  },
  { name: 'Cas d’usage', rank: 1, re: /^(usecases?|use_cases?|interactors?|application)$/ },
  { name: 'Entités', rank: 0, re: /^(entities|entity|domain|core|model)$/ },
];

const ATOMIC: Layer[] = [
  { name: 'Pages', rank: 4, re: /^pages?$/ },
  { name: 'Gabarits', rank: 3, re: /^templates?$/ },
  { name: 'Organismes', rank: 2, re: /^organisms?$/ },
  { name: 'Molécules', rank: 1, re: /^molecules?$/ },
  { name: 'Atomes', rank: 0, re: /^atoms?$/ },
];

const FSD: Layer[] = [
  { name: 'app', rank: 6, re: /^app$/ },
  { name: 'processes', rank: 5, re: /^processes$/ },
  { name: 'pages', rank: 4, re: /^pages$/ },
  { name: 'widgets', rank: 3, re: /^widgets$/ },
  { name: 'features', rank: 2, re: /^features$/ },
  { name: 'entities', rank: 1, re: /^entities$/ },
  { name: 'shared', rank: 0, re: /^shared$/ },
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
  const out: PatternInstance[] = [];
  const pname = (id: string) => ix.projects.find((p) => p.id === id)!.name;

  const conf = (s: number) =>
    (s >= 0.8 ? 'haute' : s >= 0.65 ? 'moyenne' : 'faible') as PatternInstance['confidence'];

  const fileLoc = (f: FileFacts, line = 1): Loc => ({ file: f.path, line });

  const role = (r: string, t: TypeDecl): PatternRole => ({
    role: r,
    typeId: t.id,
    name: t.name,
    loc: { file: t.file, line: t.line },
  });

  const emit = (
    pattern: string,
    project: string,
    subject: string,
    score: number,
    x: Partial<PatternInstance> & Pick<PatternInstance, 'roles' | 'evidence' | 'usage'>,
  ) => {
    const s = Math.round(Math.min(score, 0.98) * 100) / 100;

    if (s >= 0.5 && x.roles.length)
      out.push({
        key: `${pattern}|${project}|${subject}`,
        pattern,
        project,
        subject,
        score: s,
        confidence: conf(s),
        usageSites: [],
        ...x,
        ...lacking(pattern, s, x.missing),
      });
  };

  // ================================================================ Styles en couches

  /** Segments de rangement d'un fichier, nom de module compris (`compte-domain` range autant que `domain/`). */
  const segments = (f: FileFacts): string[] => {
    const p = ix.projects.find((x) => x.id === f.project)!;
    const rel = p.id === '.' ? f.path : f.path.slice(p.id.length + 1);

    const dirs = rel
      .split('/')
      .slice(0, -1)
      .filter((d) => !SOURCE_FOLDER.test(d));

    const file = f.lang === 'rust' ? [rel.split('/').pop()!.replace(RUST_EXTENSION, '')] : [];
    const chain: string[] = [];

    for (let q: typeof p | undefined = p; q && q.id !== '.'; q = ix.projects.find((x) => x.id === q!.parent))
      chain.unshift(...q.name.replace(NPM_SCOPE, '').split(WORD_SEPARATOR));

    return [...chain, ...dirs, ...file].map((s) => s.toLowerCase().replace(DASHES, '_'));
  };

  const segs = new Map(ix.files.map((f) => [f, segments(f)]));

  /** Portées à examiner : chaque module, puis chaque regroupement de modules. */
  const scopes: { id: string; files: FileFacts[]; group: boolean }[] = [];

  for (const p of ix.projects) {
    const own = ix.files.filter((f) => f.project === p.id);

    if (own.length) scopes.push({ id: p.id, files: own, group: false });
    const desc = new Set([p.id]);

    for (let grew = true; grew;) {
      grew = false;

      for (const q of ix.projects)
        if (q.parent && desc.has(q.parent) && !desc.has(q.id)) {
          desc.add(q.id);
          grew = true;
        }
    }

    if (desc.size > 1 && p.id !== '.')
      scopes.push({ id: p.id, files: ix.files.filter((f) => desc.has(f.project)), group: true });
  }

  /** Retire le préfixe commun : `com.acme.api…` ne range rien si tout le monde le porte. */
  const local = (files: FileFacts[]) => {
    const all = files.map((f) => segs.get(f)!);
    let n = 0;

    while (all.length > 1 && all.every((s) => s.length > n + 1 && s[n] === all[0][n])) n++;

    return new Map(files.map((f, i) => [f, all[i].slice(n)]));
  };

  const classify = (files: FileFacts[], layers: Layer[]) => {
    const l = local(files);
    const m = new Map<FileFacts, Layer>();

    for (const f of files) {
      const s = l.get(f)!;
      const hit = layers.find((x) => s.some((d) => x.re.test(d)));

      if (hit) m.set(f, hit);
    }

    return m;
  };

  const pkg = (f: FileFacts, group: boolean) => (group ? `${pname(f.project)} › ${f.module}` : f.module);

  const layered = (
    pattern: string,
    scope: (typeof scopes)[number],
    cls: Map<FileFacts, Layer>,
    layers: Layer[],
    score: number,
    evidence: string[],
    usage: string[],
    o: {
      allow?: (a: Layer, b: Layer) => boolean;
      why: (a: Layer, b: Layer) => string;
      extra?: LayerViolation[];
      variant?: string;
      strict?: (a: FileFacts, b: FileFacts, l: Layer) => string | undefined;
    },
  ) => {
    const present = [...layers]
      .sort((a, b) => b.rank - a.rank)
      .filter((l) => [...cls.values()].some((x) => x.name === l.name));

    const count = new Map<string, { from: string; to: string; count: number; forbidden: boolean }>();
    const vio = new Map<string, LayerViolation>();

    for (const e of edges) {
      const [a, b] = [cls.get(e.from), e.to && cls.get(e.to)];

      if (!a || !b) continue;
      const strict = a.name === b.name ? o.strict?.(e.from, e.to!, a) : undefined;
      const bad = a.name !== b.name && b.rank > a.rank && !o.allow?.(a, b);

      if (a.name !== b.name) {
        const k = `${a.name}>${b.name}`;

        const c =
          count.get(k) ?? count.set(k, { from: a.name, to: b.name, count: 0, forbidden: bad }).get(k)!;

        c.count++;
      }

      if (!bad && !strict) continue;
      const [from, to] = [pkg(e.from, scope.group), pkg(e.to!, scope.group)];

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

      if (v.locs.length < 3) v.locs.push(fileLoc(e.from, importLine(e)));
    }

    const violations = [...vio.values(), ...(o.extra ?? [])];

    emit(pattern, scope.id, pname(scope.id), score, {
      variant: o.variant,
      evidence: [
        ...evidence,
        violations.length
          ? `${violations.length} dépendance(s) contraire(s) au style`
          : 'sens des dépendances respecté',
      ],
      usage,
      roles: present.map((l) => {
        const fs = [...cls].filter(([, x]) => x.name === l.name).map(([f]) => f);

        return { role: 'Couche', name: l.name, loc: fileLoc(fs[0]) };
      }),
      layers: present.map((l) => {
        const fs = [...cls].filter(([, x]) => x.name === l.name).map(([f]) => f);

        return { name: l.name, packages: [...new Set(fs.map((f) => pkg(f, scope.group)))], files: fs.length };
      }),
      layerEdges: [...count.values()],
      violations,
    });
  };

  const importLine = (e: FileEdge): number => {
    for (const t of e.from.types)
      if (
        e.to!.types.some(
          (x) =>
            t.methods.some((m) => m.refs.includes(x.name)) || t.fields.some((f) => f.type.includes(x.name)),
        )
      )
        return t.line;

    return 1;
  };

  const styled = new Set<string>();
  const covered = (s: (typeof scopes)[number]) => s.group && s.files.some((f) => styled.has(f.project));

  const where = (layers: Layer[], cls: Map<FileFacts, Layer>, tips: Record<string, string>) =>
    layers
      .filter((l) => tips[l.name])
      .map((l) => {
        const f = [...cls].find(([, x]) => x.name === l.name)?.[0];

        return f
          ? `${tips[l.name]} → \`${f.module}\`${ix.projects.length > 1 ? ` (${pname(f.project)})` : ''}.`
          : '';
      })
      .filter(Boolean);

  for (const s of scopes) {
    if (covered(s)) continue;
    // --- Hexagonale / Clean
    let layers = HEXA;
    let cls = classify(s.files, HEXA);
    const count = (n: string) => [...cls.values()].filter((l) => l.name === n).length;
    const loc = local(s.files);

    if (count('Ports')) {
      layers = HEXA;
      for (const f of s.files) if (!cls.has(f) && loc.get(f)!.some((d) => TECH.test(d))) cls.set(f, HEXA[0]);
    }

    /** Preuve de l'inversion : une interface intérieure implémentée à l'extérieur. */
    const inversions = ix.types.filter((t) => {
      const l = cls.get(ix.byPath.get(t.file)!);

      return (
        t.isAbstract &&
        l &&
        l.rank < 3 &&
        ix.allSubs(t).some((x) => cls.get(ix.byPath.get(x.file)!)?.rank === 3)
      );
    });

    const inner = s.files.filter((f) => (cls.get(f)?.rank ?? 9) === 0);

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
                    pkg(f, s.group) === f.module
                      ? `${f.module}/${f.path.split('/').pop()}`
                      : `${pkg(f, s.group)}/${f.path.split('/').pop()}`,
                  to: i.source,
                  fromLayer: zero,
                  toLayer: 'Framework',
                  message: 'Le cœur métier importe une bibliothèque technique.',
                  locs: [fileLoc(f)],
                },
              ]
            : [];
        });

    const hasUse = s.files.some((f) => loc.get(f)!.some((d) => USE_CASE_FOLDER.test(d)));

    if (
      inner.length &&
      count('Adaptateurs') &&
      (count('Ports') || inversions.length) &&
      !(hasUse && !count('Ports') && !s.files.some((f) => loc.get(f)!.some((d) => ADAPTER_FOLDER.test(d))))
    ) {
      layered(
        'Architecture hexagonale',
        s,
        cls,
        layers,
        0.45 +
          (count('Ports') ? 0.25 : 0) +
          (inversions.length ? 0.2 : 0) +
          (count('Application') ? 0.05 : 0),
        [
          `${layers
            .filter((l) => count(l.name))
            .map((l) => l.name.toLowerCase())
            .join(', ')} identifiés par le rangement`,
          ...(inversions.length
            ? [
                `ports implémentés à l’extérieur : ${inversions
                  .slice(0, 4)
                  .map((t) => `\`${t.name}\``)
                  .join(', ')}`,
              ]
            : []),
        ],
        where(layers, cls, {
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

      s.files.forEach((f) => styled.add(f.project));
      continue;
    }

    const cc = classify(s.files, CLEAN);
    const cn = (r: number) => [...cc.values()].filter((l) => l.rank === r).length;

    if (cn(0) && cn(1) && cn(3) && (hasUse || cn(2) || inversions.length)) {
      layered(
        'Clean Architecture',
        s,
        cc,
        CLEAN,
        0.6 + (hasUse ? 0.15 : 0) + (cn(2) ? 0.1 : 0) + (inversions.length ? 0.1 : 0),
        [
          `cercles identifiés : ${CLEAN.filter((l) => cn(l.rank))
            .map((l) => l.name.toLowerCase())
            .join(', ')}`,
          ...(inversions.length
            ? [
                `inversion par ${inversions
                  .slice(0, 3)
                  .map((t) => `\`${t.name}\``)
                  .join(', ')}`,
              ]
            : []),
        ],
        where(CLEAN, cc, {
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

      s.files.forEach((f) => styled.add(f.project));
      continue;
    }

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
      { name: 'Présentation', rank: 2, re: NEVER },
      { name: 'Services', rank: 1, re: NEVER },
      { name: 'Accès aux données', rank: 0, re: NEVER },
    ];

    const lc = new Map<FileFacts, Layer>();

    for (const f of s.files)
      for (const t of f.types) {
        const k = kind(t);

        if (k && !lc.has(f)) lc.set(f, k);
      }

    const ln = (r: number) => [...lc.values()].filter((l) => l.rank === r).length;

    if (!s.group && ln(0) && ln(1) && ln(2)) {
      const bypass = edges.filter((e) => e.to && lc.get(e.from)?.rank === 2 && lc.get(e.to)?.rank === 0);

      layered(
        'Architecture en couches',
        s,
        lc,
        L,
        0.7 + (Math.min(ln(0), ln(1), ln(2)) > 1 ? 0.15 : 0),
        [
          `${ln(2)} contrôleur(s), ${ln(1)} service(s), ${ln(0)} dépôt(s)`,
          ...(bypass.length
            ? [
                `${bypass.length} contrôleur(s) accèdent directement aux données : ${[...new Set(bypass.map((e) => e.from.path.split('/').pop()))].slice(0, 3).join(', ')}`,
              ]
            : []),
        ],
        where(L, lc, {
          Présentation: 'Entrée HTTP, validation de forme',
          Services: 'Règle métier et transaction',
          'Accès aux données': 'Requête et persistance',
        }),
        { why: (a, b) => `La couche « ${a.name} » remonte vers « ${b.name} ».` },
      );
    }
  }

  // --- Front-end
  const ts = scopes
    .filter((s) => !s.group)
    .map((s) => ({ ...s, files: s.files.filter((f) => f.lang === 'typescript') }))
    .filter((s) => s.files.length > 2);

  for (const s of ts) {
    const at = classify(s.files, ATOMIC);
    const seen = new Set([...at.values()].map((l) => l.name));

    if (seen.has('Atomes') && (seen.has('Molécules') || seen.has('Organismes')) && seen.size >= 3) {
      // Une « page » hors de l'arbre des composants reste le niveau le plus haut : même règle.
      layered(
        'Atomic Design',
        s,
        at,
        ATOMIC,
        0.75 + seen.size * 0.04,
        [
          `niveaux présents : ${ATOMIC.filter((l) => seen.has(l.name))
            .map((l) => l.name.toLowerCase())
            .reverse()
            .join(', ')}`,
        ],
        where([...ATOMIC].reverse(), at, {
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

    const fs = classify(s.files, FSD);
    const fseen = new Set([...fs.values()].map((l) => l.name));

    if (fseen.has('features') && fseen.has('shared') && fseen.has('entities')) {
      const slice = (f: FileFacts, l: Layer) => {
        const p = f.path.split('/');

        return p[p.findIndex((x) => l.re.test(x)) + 1];
      };

      layered(
        'Feature-Sliced Design',
        s,
        fs,
        FSD,
        0.7 + fseen.size * 0.04,
        [
          `couches présentes : ${FSD.filter((l) => fseen.has(l.name))
            .map((l) => l.name)
            .join(', ')}`,
        ],
        where([...FSD].reverse(), fs, {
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

    const l = local(s.files);
    const has = (re: RegExp) => s.files.filter((f) => l.get(f)!.some((d) => re.test(d)));

    const cont = [
      ...new Set([...has(CONTAINER_FOLDER), ...s.files.filter((f) => CONTAINER_FILE.test(f.path))]),
    ];

    const pres = has(PRESENTATIONAL_FOLDER).filter((f) => f.path.endsWith('.tsx'));

    if (
      cont.length &&
      pres.length &&
      cont.some((f) => f.path.endsWith('.tsx')) &&
      edges.some((e) => e.to && cont.includes(e.from) && pres.includes(e.to))
    )
      emit('Conteneur / Présentation', s.id, pname(s.id), 0.8, {
        roles: [
          ...cont.slice(0, 6).map((f) => ({ role: 'Conteneur', name: base(f), loc: fileLoc(f) })),
          ...pres.slice(0, 8).map((f) => ({ role: 'Présentation', name: base(f), loc: fileLoc(f) })),
        ],
        evidence: [`${cont.length} conteneur(s) utilisent des composants de présentation`],
        usage: ['Accès aux données → conteneur ; affichage → composant recevant des props.'],
      });

    const slices = s.files.flatMap((f) =>
      [f.top, ...f.functions].flatMap((u) =>
        u.calls.filter((c) => STORE_FACTORY.test(c.name)).map((c) => ({ f, c })),
      ),
    );

    if (slices.length)
      emit('Store unidirectionnel (Flux/Redux)', s.id, pname(s.id), 0.85, {
        roles: slices.slice(0, 12).map(({ f, c }) => ({
          role: REDUX_FACTORY.test(c.name) && c.name !== 'combineReducers' ? 'Tranche d’état' : 'Store',
          name: `${base(f)} (${c.name})`,
          loc: fileLoc(f, c.line),
        })),
        evidence: [`${slices.length} appel(s) de création de store ou de tranche`],
        usage: ['Nouvel état partagé : créer une tranche, puis l’ajouter au store racine.'],
      });

    const mf = s.files.find(
      (f) =>
        f.imports.some((i) => FEDERATION_PACKAGE.test(i.source)) ||
        f.top.calls.some((c) => FEDERATION_PLUGIN.test(c.name)),
    );

    if (mf)
      emit('Micro-frontends', s.id, pname(s.id), 0.85, {
        roles: [{ role: 'Composition', name: base(mf), loc: fileLoc(mf) }],
        evidence: ['fédération de modules ou single-spa configurée'],
        usage: ['Exposer un module par la configuration de fédération, jamais par import direct.'],
      });
  }

  // ================================================================ Patterns de domaine et d'intégration

  const by = (p: string) => ix.types.filter((t) => t.project === p);

  const anno = (t: TypeDecl, re: RegExp) =>
    t.annotations.some((a) => re.test(a.name)) ||
    t.methods.some((m) => m.annotations.some((a) => re.test(a.name)));

  for (const p of ix.projects.filter((x) => x.files)) {
    const all = by(p.id).filter((t) => t.kind !== 'alias');
    const name = p.name;

    const vm = all.filter((t) => VIEW_MODEL_NAME.test(t.name) && t.kind === 'class');

    if (vm.length)
      emit('MVVM', p.id, name, 0.7 + (vm.length > 1 ? 0.1 : 0), {
        roles: vm.slice(0, 12).map((t) => role('ViewModel', t)),
        evidence: [`${vm.length} ViewModel`],
        usage: ['Logique d’écran → ViewModel ; la vue ne fait que s’y lier.'],
      });

    // À défaut du nom du gestionnaire, son paramètre dit ce qu'il traite : execute(c: CreateUserCommand).
    const takes = (t: TypeDecl, re: RegExp) =>
      HANDLER_NAME.test(t.name) &&
      t.methods.some((m) => m.kind === 'method' && re.test(m.params[0]?.type ?? ''));

    const ch = all.filter(
      (t) =>
        takes(t, COMMAND_NAME) ||
        COMMAND_HANDLER_NAME.test(t.name) ||
        t.implements.some((i) => COMMAND_HANDLER_TYPE.test(head(i))) ||
        anno(t, COMMAND_HANDLER_ANNOTATION),
    );

    const qh = all.filter(
      (t) =>
        takes(t, QUERY_NAME) ||
        QUERY_HANDLER_NAME.test(t.name) ||
        t.implements.some((i) => QUERY_HANDLER_TYPE.test(head(i))) ||
        anno(t, QUERY_HANDLER_ANNOTATION),
    );

    const eh = all.filter(
      (t) =>
        anno(t, EVENT_SOURCING_ANNOTATION) ||
        EVENT_STORE_PREFIX.test(t.name) ||
        EVENT_STORE_NAME.test(t.name),
    );

    if (ch.length && qh.length)
      emit('CQRS', p.id, name, 0.85 + (ch.length > 1 && qh.length > 1 ? 0.1 : 0), {
        roles: [
          ...ch.slice(0, 10).map((t) => role('Écriture', t)),
          ...qh.slice(0, 10).map((t) => role('Lecture', t)),
        ],
        evidence: [`${ch.length} gestionnaire(s) de commande, ${qh.length} de requête`],
        usage: [
          'Modifier l’état : une commande et son gestionnaire.',
          'Lire : une requête, sans effet de bord.',
        ],
      });
    if (eh.length)
      emit('Event Sourcing', p.id, name, 0.8, {
        roles: eh
          .slice(0, 10)
          .map((t) => role(STORE_WORD.test(t.name) ? 'Journal d’événements' : 'Agrégat rejouable', t)),
        evidence: [
          `${eh
            .map((t) => `\`${t.name}\``)
            .slice(0, 4)
            .join(', ')}`,
        ],
        usage: ['Ajouter un événement et son rejeu ; ne jamais modifier un événement déjà stocké.'],
      });

    const repos = all.filter(
      (t) =>
        DATA_ACCESS_NAME.test(t.name) &&
        !(!t.isAbstract && ix.supers(t).some((s) => DATA_ACCESS_NAME.test(s.name))) &&
        (t.isAbstract ||
          t.annotations.some((a) => a.name === 'Repository') ||
          t.extends.some((e) => REPOSITORY_BASE.test(head(e)))),
    );

    if (repos.length) {
      const impl = repos.flatMap((r) => ix.allSubs(r)).filter((t) => !repos.includes(t));

      const data = repos.filter((t) =>
        t.extends.some((e) => SPRING_DATA_BASE.test(head(e)) && !ix.resolve(head(e), t.file)),
      );

      const holders = ix.types.filter(
        (t) =>
          !repos.includes(t) &&
          !impl.includes(t) &&
          t.fields.some((f) => {
            const r = ix.typeIn(f.type, t);

            return r && repos.includes(r);
          }),
      );

      emit('Repository', p.id, name, 0.75 + (impl.length || data.length ? 0.15 : 0), {
        roles: [
          ...repos.slice(0, 15).map((t) => role('Dépôt', t)),
          ...impl.slice(0, 10).map((t) => role('Implémentation', t)),
        ],
        evidence: [
          `${repos.length} dépôt(s)${data.length ? `, dont ${data.length} généré(s) par Spring Data` : ''}`,
        ],
        usage: [
          `Injecter le dépôt par son interface (${repos
            .slice(0, 3)
            .map((r) => `\`${r.name}\``)
            .join(', ')}).`,
          'Nouvelle requête : une méthode au vocabulaire métier, pas une requête exposée.',
        ],
        usageSites: holders
          .slice(0, 12)
          .map((t) => ({ file: t.file, line: t.line, what: `${t.name} détient un dépôt` })),
      });
    }

    const agg = all.filter(
      (t) =>
        AGGREGATE_NAME.test(t.name) ||
        t.extends.some((e) => AGGREGATE_BASE.test(e)) ||
        anno(t, AGGREGATE_ANNOTATION),
    );

    const vo = all.filter(
      (t) =>
        t.extends.concat(t.implements).some((e) => VALUE_OBJECT_BASE.test(head(e))) ||
        anno(t, VALUE_OBJECT_ANNOTATION),
    );

    const de = all.filter((t) => t.extends.concat(t.implements).some((e) => DOMAIN_EVENT_BASE.test(head(e))));

    if (agg.length && (vo.length || de.length || agg.length > 1))
      emit('DDD tactique', p.id, name, 0.7 + (vo.length ? 0.1 : 0) + (de.length ? 0.1 : 0), {
        roles: [
          ...agg.slice(0, 8).map((t) => role('Agrégat', t)),
          ...vo.slice(0, 8).map((t) => role('Objet-valeur', t)),
          ...de.slice(0, 8).map((t) => role('Événement de domaine', t)),
        ],
        evidence: [`${agg.length} agrégat(s), ${vo.length} objet(s)-valeur, ${de.length} événement(s)`],
        usage: ['Modifier l’état uniquement par une méthode de l’agrégat, qui vérifie ses invariants.'],
      });

    const spec = all.filter((t) => t.methods.some((m) => SPECIFICATION_METHOD.test(m.name)));
    const specRoot = spec.find((t) => t.isAbstract);

    if (specRoot)
      emit('Specification', p.id, specRoot.name, 0.92, {
        roles: [
          role('Spécification', specRoot),
          ...spec
            .filter((t) => t !== specRoot)
            .slice(0, 12)
            .map((t) => role('Critère', t)),
        ],
        evidence: ['méthode `isSatisfiedBy`'],
        usage: [`Nouveau critère : implémenter \`${specRoot.name}\` et combiner avec les autres.`],
      });

    const uow = all.filter(
      (t) =>
        UNIT_OF_WORK_NAME.test(t.name) ||
        (t.methods.some((m) => m.name === 'commit') &&
          t.methods.some((m) => UNIT_OF_WORK_METHOD.test(m.name))),
    );

    if (uow.length)
      emit('Unit of Work', p.id, uow[0].name, 0.85, {
        roles: uow.slice(0, 8).map((t) => role('Unité de travail', t)),
        evidence: ['regroupe les écritures avant validation'],
        usage: ['Ouvrir, modifier, puis valider une seule fois en fin de cas d’usage.'],
      });
    const box = all.filter((t) => OUTBOX_NAME.test(t.name));

    if (box.length)
      emit('Transactional Outbox', p.id, name, 0.7 + (box.length > 1 ? 0.15 : 0), {
        roles: box.slice(0, 8).map((t) => role('Boîte d’envoi', t)),
        evidence: [
          box
            .slice(0, 4)
            .map((t) => `\`${t.name}\``)
            .join(', '),
        ],
        usage: [
          'Enregistrer l’événement dans la même transaction que les données ; ne pas publier directement.',
        ],
      });

    const saga = all.filter((t) => SAGA_NAME.test(t.name) || anno(t, SAGA_ANNOTATION));

    if (saga.length)
      emit(
        'Saga',
        p.id,
        saga[0].name,
        0.75 + (saga.some((t) => t.methods.some((m) => COMPENSATION_METHOD.test(m.name))) ? 0.15 : 0),
        {
          roles: saga.slice(0, 8).map((t) => role('Coordinateur', t)),
          evidence: saga.some((t) => t.methods.some((m) => COMPENSATION_METHOD.test(m.name)))
            ? ['étapes de compensation présentes']
            : ['aucune étape de compensation repérée par son nom'],
          usage: ['Nouvelle étape : ajouter l’action et sa compensation.'],
        },
      );

    // Une classe qui parle à l'extérieur derrière une interface interne isole le domaine.
    const outer = new Map(
      interfaces
        .filter((i) => i.role === 'client' && i.project === p.id)
        .map((i) => [i.handler.split('.')[0], i]),
    );

    const acl = all.filter(
      (t) => outer.has(t.name) && !t.isAbstract && ix.supers(t).some((s) => s.isAbstract),
    );

    if (acl.length)
      emit('Couche anti-corruption', p.id, name, 0.72, {
        roles: acl.flatMap((t) => [
          role('Traducteur', t),
          ...ix
            .supers(t)
            .filter((s) => s.isAbstract)
            .map((s) => role('Interface interne', s)),
        ]),
        evidence: acl
          .slice(0, 3)
          .map((t) => `\`${t.name}\` appelle ${outer.get(t.name)!.label} derrière une interface interne`),
        usage: ['Le reste du code dépend de l’interface interne, jamais des types du système appelé.'],
      });

    const res = all.flatMap((t) =>
      t.methods.flatMap((m) =>
        m.annotations.filter((a) => RESILIENCE_ANNOTATION.test(a.name)).map((a) => ({ t, m, a: a.name })),
      ),
    );

    const lib = ix.files.filter(
      (f) => f.project === p.id && f.imports.some((i) => RESILIENCE_PACKAGE.test(i.source)),
    );

    if (res.length || lib.length)
      emit('Tolérance aux pannes', p.id, name, 0.85, {
        roles: [
          ...res.slice(0, 12).map((r) => ({
            role: r.a,
            name: `${r.t.name}.${r.m.name}`,
            typeId: r.t.id,
            loc: { file: r.t.file, line: r.m.line },
          })),
          ...lib.slice(0, 8).map((f) => ({ role: 'Politique', name: base(f), loc: fileLoc(f) })),
        ],
        evidence: [`${res.length + lib.length} appel(s) protégé(s)`],
        usage: ['Protéger tout nouvel appel distant de la même façon, avec un délai maximal.'],
      });
  }

  // ================================================================ Échelle du dépôt

  const prole = (r: string, id: string): PatternRole => ({
    role: r,
    projectId: id,
    name: pname(id),
    loc: {
      file: ix.projects.find((p) => p.id === id)!.manifest || ix.files.find((f) => f.project === id)!.path,
      line: 1,
    },
  });

  const net = links.filter((l) => l.kind !== 'library' && l.confidence !== 'faible');
  const deploy = [...new Set(interfaces.filter((i) => i.role !== 'client').map((i) => i.project))];
  const talking = deploy.filter((d) => net.some((l) => l.from === d || l.to === d));
  const root = '.';

  if (talking.length >= 3)
    emit('Microservices', root, pname(root), 0.7 + Math.min(talking.length, 6) * 0.04, {
      roles: talking.map((d) => prole('Service', d)),
      evidence: [
        `${talking.length} modules exposent une interface et échangent par le réseau (${net.length} lien(s))`,
      ],
      usage: [
        'Nouveau besoin entre services : passer par un contrat (route, canal, RPC), jamais par le code interne d’un autre service.',
      ],
    });
  else {
    const code = ix.projects.filter((p) => p.files);
    const libs = links.filter((l) => l.kind === 'library' && USAGE_LABEL.test(l.label));

    if (code.length >= 3 && libs.length >= 2 && deploy.length <= 1 && !net.length)
      emit('Monolithe modulaire', root, pname(root), 0.6 + (deploy.length === 1 ? 0.15 : 0), {
        roles: code
          .slice(0, 20)
          .map((p) => prole(p.id === deploy[0] ? 'Point de déploiement' : 'Module', p.id)),
        evidence: [
          `${code.length} modules reliés par ${libs.length} dépendance(s) de code, ${deploy.length ? 'une seule entrée réseau' : 'aucune entrée réseau'}`,
        ],
        usage: [
          'Nouveau besoin entre modules : passer par l’API publique du module, déclarée dans son manifeste.',
        ],
      });
  }

  const msg = net.filter((l) => l.kind === 'message');

  if (msg.length)
    emit(
      'Architecture événementielle',
      root,
      pname(root),
      0.7 + Math.min(new Set(msg.map((l) => l.channel)).size, 5) * 0.05,
      {
        roles: [...new Set(msg.flatMap((l) => [l.from, l.to]))].map((id) =>
          prole(
            msg.some((l) => l.from === id)
              ? msg.some((l) => l.to === id)
                ? 'Émetteur et abonné'
                : 'Émetteur'
              : 'Abonné',
            id,
          ),
        ),
        evidence: [
          ...new Set(msg.map((l) => `${pname(l.from)} → \`${l.label}\` → ${pname(l.to)} (${l.tech})`)),
        ].slice(0, 6),
        usage: [
          'Nouveau consommateur : s’abonner au canal existant, sans modifier l’émetteur.',
          'Changer un message : ajouter des champs facultatifs, ne pas en retirer.',
        ],
      },
    );

  for (const d of deploy.filter((x) =>
    interfaces.some((i) => i.project === x && i.kind === 'http' && i.role === 'server'),
  )) {
    const back = [...new Set(net.filter((l) => l.from === d && l.kind !== 'message').map((l) => l.to))];
    const p = ix.projects.find((x) => x.id === d)!;
    const named = BFF_NAME.test(p.name);

    if (
      !back.length ||
      (!named && !(p.langs.includes('typescript') && !net.some((l) => l.to === d && l.kind !== 'message')))
    )
      continue;

    emit('Backend for Frontend', d, p.name, 0.45 + (named ? 0.35 : 0) + Math.min(back.length, 3) * 0.1, {
      roles: [prole('BFF', d), ...back.map((b) => prole('Service agrégé', b))],
      evidence: [`expose du HTTP et appelle ${back.length} service(s) ; aucun module interne ne l’appelle`],
      usage: [
        'Y placer l’agrégation et l’adaptation à l’écran ; laisser les règles métier dans les services.',
      ],
    });
  }

  return out.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}

const base = (f: FileFacts) => f.path.split('/').pop()!.replace(EXTENSION, '');
