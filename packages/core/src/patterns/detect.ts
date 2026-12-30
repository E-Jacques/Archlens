import type { PatternName } from './catalog.ts';
import type {
  Call,
  Field,
  Callable,
  SourceLocation,
  PatternInstance,
  PatternRole,
  TypeDeclaration,
  TypeEdge,
  FileFacts,
} from '../model.ts';
import { head, identifiers, type Index } from '../analysis/index.ts';
import { isDouble } from '../analysis/resolver.ts';
import { lacking } from './clues.ts';
import { Shapes, type Kit, type Variant, type User, type Front } from './shapes.ts';
import { CLUE, confidenceOf, MAX_INCOMPLETE_SCORE, MAX_SCORE, MIN_SCORE, SHOWN, START } from './scale.ts';

const MAX_COMPONENT_METHODS = 5;
/** Une méthode plus longue ne se contente pas de traduire un appel. */
const THIN_METHOD_LINES = 12;
const MIN_FOLDERS = 3;
/** Sans le nom pour le dire, il faut coordonner au moins autant de types. */
const MIN_UNNAMED_PARTS = 4;
const MAX_CHAIN_DEPTH = 4;

const WRAPPED_VALUE = /^(?:Some|Ok|Rc::clone|Arc::clone)\(/;
const REFERENCE_SIGILS = /^[(&*!]+(mut\s+)?/;
const OWN_FIELD = /^(?:this|self)\.(#?\w+)/;
const LEADING_IDENTIFIER = /^[A-Za-z_$][\w$]*/;
const EMPTY_RETURN = /^(void|\(\))$/;
const INSTANCE_CONSTANT = /^INSTANCE$/i;
const LAZY_INITIALIZATION = /if\s*\(|\?\?=|\|\|=/;
const SYNCHRONIZED_OR_VOLATILE = /synchronized|volatile/;
const SYNCHRONIZED = /synchronized/;
const RUST_LAZY_CELL = /\b(OnceLock|OnceCell|Lazy|LazyLock|LazyStatic)\s*<([\s\S]*)>/;
const BUILDER_WORD = /\bBuilder\b/;
const RETURNS_THIS = /return this\b/;
const BUILD_METHOD = /^(build|create|finish|toQuery|getResult|construct|make)\w*$/;
const NO_RETURN = /^(void|\(\)|)$/;
const BUILDER_NAME = /Builder$/;
const VALIDATION = /throw |Err\(|requireNonNull|ok_or|Result</;
const CLONE_METHOD = /^(clone|copy|clone_box|box_clone|duplicate)$/;
const CLONEABLE = /^Cloneable$/;

const ITERATOR_TYPE =
  /^(Iterator|Iterable|IterableIterator|AsyncIterator|AsyncIterable|ListIterator|Generator|IntoIterator|DoubleEndedIterator|Stream)$/;

const ITERATOR_SYMBOL = /Symbol\.(async)?[iI]terator/;
const TYPE_ARGUMENT = /<([\s\S]+)>/;
const ITERABLE_TYPE = /Iterable|IntoIterator/;
const VISIT_METHOD = /^(visit|on|enter)([A-Z_]\w*)?$/;
const ACCEPT_METHOD = /^(accept|visit|walk)/;
const INTERPRET_METHOD = /^(interpret|evaluate|eval|solve)$/;
const CACHE_HINT = /cach/i;
const LAZY_HINT = /lazy/i;
const REMOTE_HINT = /remote/i;
const NEXT_FIELD = /^_?(next|successor|nextHandler|suivant|next_handler)/i;
const PROXY_NAME = /(Proxy|Cach(ing|ed)|Lazy|Remote|Secured?|Protected|Guard|Authoriz)/i;
const DECORATOR_NAME = /Decorator|Logging|Metric|Retry|With/i;
const SUCCESSOR_NAME = /next|successor|suivant/i;
const SET_NEXT_METHOD = /^set_?next/i;
const COMMAND_METHOD = /^(execute|run|undo|redo|call|perform|apply|invoke)$/;
const UNDO_METHOD = /^(undo|unexecute|rollback|revert)$/;
const COMMAND_NAME = /(Command|Action|Task|Job|Operation)$/;
const UNDO_WORD = /undo/;
const ADD_METHOD = /^(add|push|set|append|insert|push_back|addLast|computeIfAbsent|offer|entry)$/;
const SPREAD = /\.\.\./;
const CALLBACK_CALL = /^(accept|run|apply|call|handle)$/;
const OPENING_PARENTHESIS = /^\(/;
const REMOVE_METHOD = /^(un|remove|detach|off|dispose)/i;
const RETURNS_FUNCTION = /\breturn\s*(\(\)|function)/;
const OBSERVER_NAME = /(Listener|Observer|Subscriber|Handler|Callback|Sink|Watcher)/i;
const NOTIFY_METHOD = /^(notify|emit|publish|fire|dispatch|broadcast)/i;
const SUBSCRIBE_METHOD = /^(subscribe|on|attach|register|listen)/i;
const EVENT_EMITTER = /^EventEmitter2?$/;
const EVENT_LISTENER_ANNOTATION = /^(Transactional)?EventListener$/;
const RESTORE_METHOD = /restore|rollback|load/i;
const MEMENTO_NAME = /(Memento|Snapshot|SavedState|Checkpoint)/i;
const SAVE_METHOD = /^(save|snapshot|createMemento|checkpoint|capture)/i;
const ROLLBACK_METHOD = /^(restore|rollback|undo)/i;
const MEDIATOR_NAME = /(Mediator|ChatRoom|Coordinator|Hub|Dialog)/i;
const CREATOR_NAME = /Factory|Creator/;
const BRANCHING = /\b(if|switch|match|case|\?)\b|\?/;
const FACTORY_CALL = /Factory|create|make|^from|^for|^of/i;
const TRANSITION_CALL = /set_?state|transition|change_?state|goTo/i;
const STATE_NAME_OR_STATUS = /State|Status|Phase|Etat/;
const STATE_NAME = /State|Etat|Phase/;

const STRATEGY_NAME =
  /(Strategy|Policy|Algorithm|Calculator|Comparator|Rule|Provider|Formatter|Parser|Encoder|Serializer|Validator|Matcher)$/i;

const PORT_NAME = /(Repository|Dao|Store|Gateway|Port|Service|Client|Factory|Listener|Handler)$/i;
const SELF_WORD = /^(this|self)$/;

const VALUE_TYPE =
  /^(string|number|boolean|String|Integer|Long|Double|BigDecimal|Boolean|int|long|double|float|char|byte|short|bool|str|u\d+|i\d+|f\d+|usize|isize|Date|Instant|Duration|UUID|Logger|any|unknown|Clock|PhantomData|Object|Uuid|DateTime|LocalDate|LocalDateTime|AtomicU64|AtomicUsize)$/;

const ADAPTER_NAME = /(Adapter|Adaptor|Wrapper|Bridge)$/;
const CONTROLLER_ANNOTATION = /^(Rest)?Controller$/;
const FACADE_NAME = /(Facade|Orchestrator|Gateway)$/;
const CACHE_LOOKUP = /^(get|has|containsKey|contains_key|computeIfAbsent|entry|putIfAbsent)$/;
const SETTER = /^set[A-Z_]/;
const FLYWEIGHT_NAME = /(Factory|Pool|Cache|Registry|Flyweight)/;

const MANY =
  /\[\]|\b(List|ArrayList|LinkedList|Set|HashSet|Map|HashMap|BTreeMap|Vec|VecDeque|Array|ReadonlyArray|Collection|Queue|Deque|Iterable|CopyOnWriteArrayList|ConcurrentHashMap|Stack|EnumMap|TreeMap|DashMap)\b/;

const KEYED = /\b(Map|HashMap|BTreeMap|ConcurrentHashMap|WeakMap|Record|DashMap|TreeMap|EnumMap)\b/;

const CALLBACK =
  /=>|\bFn(Mut|Once)?\s*\(|\b(Function|Consumer|BiConsumer|Runnable|Callback|EventHandler|Listener)\b/;

interface ResolvedField {
  field: Field;
  type?: TypeDeclaration;
  many: boolean;
}
interface Origin {
  field?: string;
  param?: string;
  each: boolean;
}

export function detectPatterns(index: Index, edges: TypeEdge[]): PatternInstance[] {
  return new PatternDetector(index, edges).run();
}

interface EmitCompositeInput {
  subject: TypeDeclaration;
  composite: TypeDeclaration;
  childrenField: ResolvedField;
  recursive: Callable[];
  add: Callable | undefined;
}

interface EmitObserverInput {
  subject: TypeDeclaration;
  hasEvents: boolean;
  observers: TypeDeclaration[];
  observer: TypeDeclaration | undefined;
  notifiers: Callable[];
  field: ResolvedField;
  adders: Callable[];
  off: Callable | undefined;
  usesCallbacks: boolean;
}

interface DetectAbstractFactoryInput {
  subtypes: TypeDeclaration[];
  type: TypeDeclaration;
  products: TypeDeclaration[];
  concreteTypes: TypeDeclaration[];
  slots: { method: Callable; product: TypeDeclaration | undefined; by: TypeDeclaration[] }[];
}

interface EmitAbstractFactoryInput {
  subtypes: TypeDeclaration[];
  type: TypeDeclaration;
  chooser: { file: FileFacts; callable: Callable; type?: TypeDeclaration } | undefined;
  products: TypeDeclaration[];
  concreteTypes: TypeDeclaration[];
  slots: { method: Callable; product: TypeDeclaration | undefined; by: TypeDeclaration[] }[];
}

interface EmitAlternativesInput {
  subject: TypeDeclaration;
  contexts: {
    type: TypeDeclaration;
    field?: ResolvedField;
    call?: string;
    reassign?: Callable;
    hasSubtypes: boolean;
  }[];
  implementations: TypeDeclaration[];
  objects: Variant[];
  users: User[];
}

interface EmitStrategyInput {
  contexts: {
    type: TypeDeclaration;
    field?: ResolvedField;
    call?: string;
    reassign?: Callable;
    hasSubtypes: boolean;
  }[];
  users: User[];
  objects: Variant[];
  subject: TypeDeclaration;
  isAlgorithm: boolean;
  real: (TypeDeclaration | Variant)[];
  implementations: TypeDeclaration[];
  registry:
    | {
        type: TypeDeclaration;
        field?: ResolvedField;
        call?: string;
        reassign?: Callable;
        hasSubtypes: boolean;
      }
    | undefined;
}

interface StrategyDetailsInput {
  real: (TypeDeclaration | Variant)[];
  implementations: TypeDeclaration[];
  mixed: number | boolean;
  uses: PatternRole[];
  subject: TypeDeclaration;
  objects: Variant[];
}

interface EmitAdapterInput {
  target: TypeDeclaration;
  adapter: TypeDeclaration;
  candidate: { field: ResolvedField; methods: Callable[]; renamed: boolean }[];
  named: boolean;
  isExternal: boolean;
  thin: boolean;
}

class PatternDetector {
  private readonly index: Index;
  private readonly edges: TypeEdge[];
  private readonly out: PatternInstance[] = [];
  private readonly shapes: Shapes;
  /** Types déjà expliqués par un pattern plus spécifique (évite de tout appeler Strategy). */
  private readonly taken = new Map<string, string>();
  private readonly types: TypeDeclaration[];
  private readonly creations = new Map<string, (SourceLocation & { what: string; owner?: string })[]>();
  private readonly fieldCache = new Map<string, ResolvedField[]>();
  private readonly wrap = new Map<
    TypeDeclaration,
    {
      decorators: TypeDeclaration[];
      proxy: { type: TypeDeclaration; why: string; control?: string }[];
      evidence: string[];
    }
  >();
  private readonly VALUE_TYPE = VALUE_TYPE;

  constructor(index: Index, edges: TypeEdge[]) {
    this.index = index;
    this.edges = edges;
    this.shapes = new Shapes(this.index);
    this.types = this.index.types.filter((type) => type.kind !== 'alias' || type.methods.length);
  }

  run(): PatternInstance[] {
    this.collectCreations();

    this.detectSingletons();
    this.detectHolderSingletons();
    this.detectRustSingletons();
    this.detectBuilders();
    this.detectPrototypes();
    this.detectIterators();
    this.detectVisitors();
    this.detectInterpreters();

    this.detectWrappers();
    this.reportWrappers();
    this.detectAbstractChains();
    this.detectCommands();
    this.detectObservers();
    this.detectSpringEvents();
    this.detectMementos();
    this.detectMediators();
    this.detectFactories();
    this.detectParameterizedFactories();
    this.detectObjectFamilies();
    this.detectAlternatives();
    this.detectTemplateMethods();

    this.detectAdapters();
    this.detectFacades();
    this.detectFlyweights();
    // Une même abstraction peut ressortir par deux chemins : on garde la détection la plus sûre.
    const best = new Map<string, PatternInstance>();

    for (const pattern of this.out) {
      const key = `${pattern.key}|${pattern.variant ?? ''}`;

      if (!best.has(key) || best.get(key)!.score < pattern.score) best.set(key, pattern);
    }

    return [...best.values()].sort(
      (first, second) => second.score - first.score || first.key.localeCompare(second.key),
    );
  }

  private collectCreations(): void {
    for (const unit of this.index.units())
      for (const create of this.index.creates(unit.callable, unit.file.path))
        (
          this.creations.get(create.type.id) ?? this.creations.set(create.type.id, []).get(create.type.id)!
        ).push({
          file: unit.file.path,
          line: create.line,
          owner: unit.type?.id,
          what: `${unit.type ? `${unit.type.name}.` : ''}${unit.callable.name === '<init>' ? 'initialisation' : unit.callable.name} crée ${create.type.name}`,
        });
  }

  private detectSingletons(): void {
    // ================================================================ Création

    for (const type of this.types) {
      if (
        type.kind === 'enum' &&
        type.lang === 'java' &&
        type.variants.length === 1 &&
        INSTANCE_CONSTANT.test(type.variants[0])
      )
        this.emit(
          'Singleton',
          type,
          START.certain,
          [this.role('Singleton', type)],
          ['enum à constante unique INSTANCE'],
          [`Accès : \`${type.name}.${type.variants[0]}\`.`],
          'enum',
        );
      this.emitStaticSingleton(type);
    }
  }

  private emitStaticSingleton(type: TypeDeclaration): void {
    const fields = type.fields.filter((field) => field.isStatic && head(field.type) === type.name);

    if (type.kind !== 'class' || fields.length !== 1) return;
    const constructors = type.methods.filter(
      (callable) => callable.kind === 'constructor' && callable.name !== '<init>',
    );
    const locked =
      constructors.length > 0 && constructors.every((callable) => callable.visibility === 'private');

    const access = findAccess(type, fields);

    if (!access && !(fields[0].visibility === 'public' && fields[0].readonly)) return;
    const lazy = access && LAZY_INITIALIZATION.test(access.body);

    const sync =
      type.lang !== 'java' ||
      !lazy ||
      SYNCHRONIZED_OR_VOLATILE.test(access!.body + fields[0].type) ||
      SYNCHRONIZED.test(access!.body);

    this.emit(
      'Singleton',
      type,
      (locked ? START.solid : START.unlockedSingleton) + (access ? CLUE.strong : CLUE.light),
      [this.role('Singleton', type), ...(access ? [this.role("point d'accès", type, access)] : [])],
      [
        `champ statique \`${fields[0].name}\` de type ${type.name}`,
        ...(locked
          ? ['constructeur privé']
          : ['constructeur non privé : rien n’empêche une seconde instance']),
        ...(lazy ? ['initialisation paresseuse'] : []),
      ],
      [
        `Accès : \`${type.name}.${access ? `${access.name}()` : fields[0].name}\`.`,
        ...(sync
          ? []
          : [
              'Initialisation paresseuse sans synchronisation apparente : à vérifier si plusieurs threads y accèdent.',
            ]),
      ],
    );
  }

  private detectHolderSingletons(): void {
    // Classe interne « Holder » (Java)
    for (const type of this.types.filter((type) => type.lang === 'java' && type.kind === 'class')) {
      const holder = this.index.byPath
        .get(type.file)!
        .types.find(
          (otherType) =>
            otherType !== type &&
            otherType.line > type.line &&
            otherType.endLine < type.endLine &&
            otherType.fields.some((field) => field.isStatic && head(field.type) === type.name),
        );

      const accessor =
        holder &&
        type.methods.find((callable) => callable.isStatic && callable.body.includes(`${holder.name}.`));

      if (holder && accessor)
        this.emit(
          'Singleton',
          type,
          START.sure,
          [
            this.role('Singleton', type),
            this.role('holder', holder),
            this.role("point d'accès", type, accessor),
          ],
          ['instance portée par une classe interne chargée à la demande'],
          [`Accès : \`${type.name}.${accessor.name}()\`. Paresseux et sûr entre threads.`],
          'holder',
        );
    }
  }

  private detectRustSingletons(): void {
    for (const file of this.index.files.filter((file) => file.lang === 'rust'))
      for (const field of file.statics) {
        const match = RUST_LAZY_CELL.exec(field.type);
        const type = match && this.index.typeIn(match[2], { file: file.path });

        if (type)
          this.emit(
            'Singleton',
            type,
            START.strong,
            [
              this.role('Singleton', type),
              { role: "point d'accès", name: field.name, loc: { file: file.path, line: field.line } },
            ],
            [`static \`${field.name}: ${field.type}\``],
            [
              `Accès par le static \`${field.name}\`. Le constructeur reste appelable ailleurs : l’unicité est une convention.`,
            ],
            match![1],
          );
      }
  }

  private detectBuilders(): void {
    for (const type of this.types) {
      this.detectBuilder(type);
    }
  }

  private detectBuilder(type: TypeDeclaration): void {
    if (type.kind === 'interface' && type.lang === 'typescript') return;

    this.detectGeneratedBuilder(type);

    const fluent = this.own(type).filter((callable) => {
      const text = head(callable.returnType ?? '');

      return (
        callable.parameters.length > 0 &&
        (text === type.name ||
          callable.returnType === 'this' ||
          (type.lang === 'typescript' && !callable.returnType && RETURNS_THIS.test(callable.body)))
      );
    });

    const make = this.own(type).filter(
      (callable) =>
        BUILD_METHOD.test(callable.name) &&
        !fluent.includes(callable) &&
        !NO_RETURN.test(callable.returnType ?? (type.lang === 'typescript' ? '?' : '')),
    );

    if (fluent.length < 2 || !make.length) return;
    this.emitBuilder(type, make, fluent);

    this.take('Builder', type);
  }

  private emitBuilder(type: TypeDeclaration, make: Callable[], fluent: Callable[]): void {
    const named = BUILDER_NAME.test(type.name);

    const product =
      this.index.typeIn(make[0].returnType, type) ??
      this.index.creates(make[0], type.file).map((create) => create.type)[0];

    const checks = VALIDATION.test(make[0].body + (make[0].returnType ?? ''));

    this.emit(
      'Builder',
      type,
      START.likely + (named ? CLUE.heavy : 0) + (product ? CLUE.faint : 0),
      [
        this.role('Builder', type),
        ...(product && product !== type ? [this.role('Produit', product)] : []),
        this.role('construction', type, make[0]),
      ],
      [
        `${fluent.length} étapes fluides (${fluent
          .slice(0, SHOWN.some)
          .map((callable) => callable.name)
          .join(', ')})`,
        `méthode terminale \`${this.signatureOf(make[0])}\``,
      ],
      [
        `Enchaîner ${fluent
          .slice(0, SHOWN.few)
          .map((callable) => `\`.${callable.name}(…)\``)
          .join('')} puis \`.${make[0].name}()\`.`,
        checks
          ? '`' + make[0].name + '()` valide les champs et peut échouer.'
          : 'Aucune validation visible dans `' + make[0].name + '()` : un champ oublié passera inaperçu.',
      ],
    );
  }

  private detectGeneratedBuilder(type: TypeDeclaration): void {
    const lombok = type.annotations.find(
      (annotation) =>
        annotation.name === 'Builder' ||
        annotation.name === 'SuperBuilder' ||
        (annotation.name === 'derive' && BUILDER_WORD.test(annotation.text)),
    );

    if (lombok)
      this.emit(
        'Builder',
        type,
        START.sure,
        [this.role('Produit', type)],
        [`généré par \`${lombok.text}\``],
        [`\`${type.name}.builder()…build()\`.`],
        'généré',
      );
  }

  private detectPrototypes(): void {
    for (const type of this.types) {
      const callable = this.own(type).find(
        (callable) => CLONE_METHOD.test(callable.name) && callable.parameters.length === 0,
      );

      if (!callable) continue;
      const cloneable = type.implements.some((contractName) => CLONEABLE.test(head(contractName)));
      const subtypes = this.index
        .allSubtypes(type)
        .filter((type) => this.own(type).some((otherCallable) => otherCallable.name === callable.name));

      if (
        this.supers(type).some((type) =>
          this.own(type).some((otherCallable) => otherCallable.name === callable.name),
        )
      )
        continue;
      if (!cloneable && !(type.isAbstract && subtypes.length)) continue;

      this.emit(
        'Prototype',
        type,
        START.likely + (subtypes.length ? CLUE.strong : 0),
        [this.role('Prototype', type), ...subtypes.map((type) => this.role('Prototype concret', type))],
        [
          `\`${this.signatureOf(callable)}\` renvoie une copie`,
          ...(cloneable ? ['implémente Cloneable'] : []),
        ],
        [`Copier avec \`.${callable.name}()\` plutôt que de reconstruire.`],
      );

      this.take('Prototype', type);
    }
  }

  private detectIterators(): void {
    // ================================================================ Comportements à signature forte

    const iterables: { type: TypeDeclaration; role: string; evidence: string; use: string }[] = [];

    this.collectIterables(iterables);

    // Une bibliothèque en contient des dizaines : une seule fiche par module au-delà de deux.
    for (const project of new Set(iterables.map((iterable) => iterable.type.project))) {
      const group = iterables.filter((iterable) => iterable.type.project === project);

      if (group.length > 2)
        this.emit(
          'Iterator',
          group[0].type,
          START.sure,
          group.map((iterable) => this.role(iterable.role, iterable.type)),
          [
            `${group.length} types parcourables`,
            ...group.slice(0, SHOWN.few).map((iterable) => iterable.evidence),
          ],
          [group[0].use],
          `${group.length} types`,
        );
      else
        for (const iterable of group)
          this.emit(
            'Iterator',
            iterable.type,
            START.sure,
            [this.role(iterable.role, iterable.type)],
            [iterable.evidence],
            [iterable.use],
          );
    }
  }

  private collectIterables(
    iterables: { type: TypeDeclaration; role: string; evidence: string; use: string }[],
  ): void {
    for (const type of this.types) {
      const it = [...type.implements, ...type.extends].find((contractName) =>
        ITERATOR_TYPE.test(head(contractName)),
      );

      const symbol = type.methods.find((callable) => ITERATOR_SYMBOL.test(callable.name));

      if (!it && !symbol) continue;
      if (it && head(it) === 'Stream' && type.lang !== 'rust') continue;
      const item = it ? TYPE_ARGUMENT.exec(it)?.[1] : undefined;

      iterables.push({
        type: type,
        role: ITERABLE_TYPE.test(it ?? '') || symbol ? 'Agrégat' : 'Itérateur',
        evidence: it ? `\`${type.name}\` implémente \`${it}\`` : `\`${type.name}\` définit [Symbol.iterator]`,
        use:
          type.lang === 'java'
            ? `\`for (${item ?? 'var'} x : …)\`.`
            : type.lang === 'rust'
              ? '`for x in …` et adaptateurs (map, filter…).'
              : '`for (const x of …)` ou `[...x]`.',
      });

      this.take('Iterator', type);
    }
  }

  private detectVisitors(): void {
    for (const type of this.types.filter((type) => type.isAbstract || this.index.subtypesOf(type).length)) {
      this.detectVisitor(type);
    }
  }

  private detectVisitor(type: TypeDeclaration): void {
    const visits = this.publicMethods(type).filter(
      (callable) => VISIT_METHOD.test(callable.name) && callable.parameters.length > 0,
    );

    if (visits.length < 2) return;

    const elements = this.types.filter(
      (otherType) =>
        otherType !== type &&
        this.publicMethods(otherType).some(
          (callable) =>
            ACCEPT_METHOD.test(callable.name) &&
            callable.parameters.some((parameter) => this.index.typeIn(parameter.type, otherType) === type),
        ),
    );

    const concreteTypes = elements.filter((type) => !type.isAbstract);

    if (!concreteTypes.length) return;
    const root = elements.find((type) => type.isAbstract);
    const types = this.concrete(type);

    this.emit(
      'Visitor',
      type,
      START.strong + (types.length ? CLUE.solid : 0),
      [
        this.role('Visiteur', type),
        ...types.map((type) => this.role('Visiteur concret', type)),
        ...(root ? [this.role('Élément', root)] : []),
        ...concreteTypes.map((type) => this.role('Élément concret', type)),
      ],
      [
        `${visits.length} méthodes visit* (${visits
          .slice(0, SHOWN.few)
          .map((callable) => callable.name)
          .join(', ')})`,
        `double dispatch par accept() dans ${this.names(concreteTypes)}`,
      ],
      [
        `Nouvelle opération : ${this.implVerb(type)} \`${type.name}\`, puis \`element.accept(visiteur)\`.`,
        `Nouvel élément : ajouter une méthode à \`${type.name}\` et l’implémenter dans ${types.length} visiteur(s).`,
      ],
    );

    this.take('Visitor', type, ...elements, ...types);
  }

  private detectInterpreters(): void {
    for (const type of this.types.filter((type) => type.isAbstract)) {
      const callable = this.publicMethods(type).find((callable) => INTERPRET_METHOD.test(callable.name));

      if (!callable) continue;
      const subtypes = this.concrete(type);

      const non = subtypes.filter((otherType) =>
        this.fieldsOf(otherType).some(
          (field) =>
            field.type === type &&
            otherType.methods.some(
              (otherCallable) =>
                otherCallable.name === callable.name &&
                this.callsOn(otherCallable, otherType, field.field.name).some(
                  (call) => call.name === callable.name,
                ),
            ),
        ),
      );

      if (!non.length || non.length === subtypes.length) continue;

      this.emit(
        'Interpreter',
        type,
        START.clear,
        [
          this.role('Expression', type),
          ...non.map((type) => this.role('Expression composée', type)),
          ...subtypes
            .filter((type) => !non.includes(type))
            .map((type) => this.role('Expression terminale', type)),
        ],
        [`\`${callable.name}()\` récursif dans ${this.names(non)}`],
        [
          `Assembler l’arbre d’expressions puis appeler \`${callable.name}(…)\` à la racine.`,
          `Nouvelle règle : ${this.implVerb(type)} \`${type.name}\`.`,
        ],
      );

      this.take('Interpreter', type, ...subtypes);
    }
  }

  private detectWrappers(): void {
    for (const type of this.types) {
      for (const otherType of this.supers(type)) {
        this.detectWrapper(otherType, type);
      }
    }
  }

  private detectWrapper(type: TypeDeclaration, otherType: TypeDeclaration): void {
    if (!this.own(type).length || this.taken.get(type.id) === 'Interpreter') return;

    const same = this.fieldsOf(otherType).filter(
      (resolved) =>
        resolved.type &&
        (resolved.type === type ||
          (this.index.isSubtype(resolved.type, type) && resolved.type !== otherType)),
    );

    if (!same.length) return;
    // Composite : collection d'enfants du même type
    const childrenField = same.find((resolved) => resolved.many && resolved.type === type);

    if (childrenField) {
      this.detectComposite(otherType, type, childrenField);

      return;
    }

    const one = same.find((resolved) => !resolved.many);

    if (!one) return;

    const delegated = this.publicMethods(otherType).filter(this.isDelegated(type, otherType, one));

    if (!delegated.length) return;

    if (NEXT_FIELD.test(one.field.name)) {
      this.chain(type, otherType, one.field.name, delegated[0]);

      return;
    }

    this.recordWrapper(type, otherType, one, delegated);
  }

  private recordWrapper(
    type: TypeDeclaration,
    otherType: TypeDeclaration,
    one: ResolvedField,
    delegated: Callable[],
  ): void {
    const wrapper =
      this.wrap.get(type) ?? this.wrap.set(type, { decorators: [], proxy: [], evidence: [] }).get(type)!;

    const creates = otherType.methods.some((callable) =>
      this.index
        .creates(callable, otherType.file)
        .some(
          (create) =>
            create.type !== otherType &&
            (create.type === one.type || this.index.isSubtype(create.type, type)),
        ),
    );

    const hint = PROXY_NAME.exec(otherType.name)?.[1];

    if (hint || creates || (!one.type!.isAbstract && one.type !== type))
      wrapper.proxy.push({
        type: otherType,
        control: this.controls(otherType, delegated, one.field.name, hint, creates),
        why: hint
          ? `nom « ${otherType.name} »`
          : creates
            ? 'instancie lui-même le sujet'
            : `cible le type concret ${one.type!.name}`,
      });
    else wrapper.decorators.push(otherType);
    wrapper.evidence.push(
      `\`${otherType.name}.${delegated[0].name}()\` délègue à \`${one.field.name}\` (${one.type!.name})`,
    );
  }

  private detectComposite(
    type: TypeDeclaration,
    otherType: TypeDeclaration,
    childrenField: ResolvedField,
  ): void {
    const recursive = this.publicMethods(type).filter(
      (callable) =>
        this.own(otherType).some((otherCallable) => otherCallable.name === callable.name) &&
        this.callsOn(callable, type, childrenField.field.name).some(
          (call) =>
            call.name === callable.name && this.origin(call.receiver ?? '', callable, type)?.each !== false,
        ),
    );

    const add = type.methods.find(
      (callable) =>
        callable.kind === 'method' &&
        callable.parameters.some((parameter) => this.index.typeIn(parameter.type, type) === otherType),
    );

    if (recursive.length) {
      this.emitComposite({
        subject: otherType,
        composite: type,
        childrenField: childrenField,
        recursive: recursive,
        add,
      });
    }
  }

  private emitComposite({
    subject: type,
    composite: otherType,
    childrenField: childrenField,
    recursive: recursive,
    add,
  }: EmitCompositeInput): void {
    const leaves = this.concrete(type).filter((type) => type !== otherType);

    this.emit(
      'Composite',
      type,
      START.clear + (leaves.length ? CLUE.light : 0),
      [
        this.role('Composant', type),
        this.role('Composite', otherType),
        ...leaves.map((type) => this.role('Feuille', type)),
      ],
      [
        `\`${otherType.name}.${childrenField.field.name}\` : collection de ${type.name}`,
        `\`${recursive[0].name}()\` délègue à chaque enfant`,
      ],
      [
        ...(add
          ? [`Composer l’arbre avec \`${otherType.name}.${add.name}(…)\`.`]
          : [`Fournir les enfants à la construction de \`${otherType.name}\`.`]),
        `Appeler \`${recursive[0].name}()\` à la racine : feuille et groupe s’utilisent de la même façon.`,
      ],
    );

    this.take('Composite', type, otherType);
  }

  private isDelegated(
    type: TypeDeclaration,
    otherType: TypeDeclaration,
    one: ResolvedField,
  ): (callable: Callable) => boolean {
    return (callable) =>
      this.own(type).some((otherCallable) => otherCallable.name === callable.name) &&
      this.callsOn(callable, otherType, one.field.name).some((call) => call.name === callable.name);
  }

  private reportWrappers(): void {
    for (const [type, wrapper] of this.wrap) {
      const subjects = this.concrete(type).filter(
        (otherType) =>
          !wrapper.decorators.includes(otherType) &&
          !wrapper.proxy.some((proxy) => proxy.type === otherType) &&
          !wrapper.decorators.some((type) => this.index.isSubtype(otherType, type)),
      );

      if (wrapper.decorators.length) {
        this.reportDecorator(wrapper, type, subjects);
      }

      if (wrapper.proxy.length) {
        this.reportProxy(type, wrapper, subjects);
      }
    }
  }

  private reportProxy(
    type: TypeDeclaration,
    wrapper: {
      decorators: TypeDeclaration[];
      proxy: { type: TypeDeclaration; why: string; control?: string }[];
      evidence: string[];
    },
    subjects: TypeDeclaration[],
  ): void {
    this.emit(
      'Proxy',
      type,
      START.good + (wrapper.proxy.some((proxy) => proxy.why.startsWith('nom')) ? CLUE.strong : 0),
      [
        this.role('Sujet', type),
        ...subjects.map((type) => this.role('Sujet réel', type)),
        ...wrapper.proxy.map((proxy) => this.role('Proxy', proxy.type)),
      ],
      [
        ...wrapper.proxy.map((proxy) => `${proxy.type.name} : ${proxy.control ?? proxy.why}`),
        ...wrapper.evidence.slice(0, 2),
      ],
      [
        `Injecter \`${wrapper.proxy[0].type.name}\` partout où \`${type.name}\` est attendu.`,
        'Le contrôle (cache, droits, chargement) est invisible pour l’appelant.',
      ],
      wrapper.proxy.some((proxy) => proxy.control === 'cache') ? 'cache' : undefined,
      wrapper.proxy.some((proxy) => proxy.control)
        ? {}
        : {
            missing: [
              `Un contrôle ajouté (droits, cache, chargement à la demande) : ${this.names(wrapper.proxy.map((proxy) => proxy.type))} ne fait que transmettre.`,
            ],
          },
    );

    this.take('Proxy', type, ...wrapper.proxy.map((proxy) => proxy.type));
  }

  private reportDecorator(
    wrapper: {
      decorators: TypeDeclaration[];
      proxy: { type: TypeDeclaration; why: string; control?: string }[];
      evidence: string[];
    },
    type: TypeDeclaration,
    subjects: TypeDeclaration[],
  ): void {
    const all = [...new Set(wrapper.decorators.flatMap((type) => [type, ...this.index.allSubtypes(type)]))];

    this.emit(
      'Decorator',
      type,
      START.solid +
        (subjects.length ? CLUE.light : 0) +
        (all.length > 1 || all.some((type) => DECORATOR_NAME.test(type.name)) ? CLUE.light : 0),
      [
        this.role('Composant', type),
        ...subjects.map((type) => this.role('Composant concret', type)),
        ...all.map((type) => this.role(type.isAbstract ? 'Décorateur abstrait' : 'Décorateur', type)),
      ],
      wrapper.evidence.slice(0, SHOWN.some),
      [
        `Envelopper à la construction : \`${all.find((type) => !type.isAbstract)?.name ?? all[0].name}(${subjects[0]?.name ?? type.name})\` ; le résultat reste un \`${type.name}\`.`,
        `Nouveau décorateur : ${this.implVerb(type)} \`${type.name}\`, garder une référence et déléguer ${this.signatures(type, 2)}.`,
      ],
    );

    this.take('Decorator', type, ...all);
  }

  /** Variante classique : le champ « suivant » est dans la classe abstraite elle-même. */
  private detectAbstractChains(): void {
    // Variante classique : le champ « suivant » est dans la classe abstraite elle-même.
    for (const type of this.types.filter((type) => this.index.subtypesOf(type).length)) {
      const field = this.fieldsOf(type).find((field) => field.type === type && !field.many);

      if (!field || this.taken.has(type.id)) continue;

      const found = [type, ...this.index.allSubtypes(type)]
        .flatMap((type) => this.publicMethods(type).map((callable) => ({ x: type, fn: callable })))
        .find(
          ({ x: otherType, fn: callable }) =>
            this.callsOn(callable, otherType, field.field.name).some((call) =>
              this.own(type).some((callable) => callable.name === call.name),
            ) ||
            (otherType !== type &&
              callable.calls.some((call) => call.receiver === 'super' && call.name === callable.name) &&
              this.publicMethods(type).some(
                (otherCallable) =>
                  otherCallable.name === callable.name &&
                  this.callsOn(otherCallable, type, field.field.name).length,
              )),
        );

      if (
        found &&
        (SUCCESSOR_NAME.test(field.field.name) ||
          this.publicMethods(type).some((callable) => SET_NEXT_METHOD.test(callable.name)))
      )
        this.chain(type, type, field.field.name, found.fn);
    }
  }

  private detectCommands(): void {
    // ================================================================ Command, Observer, Memento, Mediator

    for (const type of this.types.filter(
      (type) =>
        type.isAbstract && this.own(type).length > 0 && this.own(type).length <= MAX_COMPONENT_METHODS,
    )) {
      this.detectCommand(type);
    }
  }

  private detectCommand(type: TypeDeclaration): void {
    const callable = this.own(type).find((callable) => COMMAND_METHOD.test(callable.name));

    if (!callable || this.taken.has(type.id)) return;
    const undo = this.own(type).some((callable) => UNDO_METHOD.test(callable.name));
    const named = COMMAND_NAME.test(type.name);
    const types = this.concrete(type);

    if (!types.length || !(undo || (named && callable.parameters.length <= 1))) return;

    const invokers = this.types.filter(
      (otherType) =>
        otherType !== type &&
        !types.includes(otherType) &&
        (this.fieldsOf(otherType).some((field) => field.type === type) ||
          otherType.methods.some((callable) =>
            callable.parameters.some((parameter) => this.index.typeIn(parameter.type, otherType) === type),
          )),
    );

    const caller = invokers.filter((type) =>
      type.methods.some((otherCallable) =>
        otherCallable.calls.some((call) => call.name === callable.name || UNDO_WORD.test(call.name)),
      ),
    );

    if (!caller.length && !undo) return;

    this.emit(
      'Command',
      type,
      START.possible +
        (undo ? CLUE.strong : 0) +
        (named ? CLUE.light : 0) +
        (types.length > 1 ? CLUE.small : 0),
      [
        this.role('Commande', type),
        ...types.map((type) => this.role('Commande concrète', type)),
        ...caller.map((type) => this.role('Invocateur', type)),
      ],
      [
        `\`${this.signatureOf(callable)}\` implémenté par ${this.names(types)}`,
        ...(undo ? ['annulation prise en charge'] : []),
      ],
      [
        `Nouvelle action : ${this.implVerb(type)} \`${type.name}\` (${this.signatures(type)}).`,
        ...(caller[0] ? [`La soumettre à \`${caller[0].name}\`.`] : []),
      ],
      undo ? 'avec annulation' : undefined,
    );

    this.take('Command', type, ...types);
  }

  private detectObservers(): void {
    for (const type of this.types) {
      for (const field of this.fieldsOf(type)) {
        if (!field.many) continue;
        const otherType = field.type;

        // `List<Listener>` où Listener est une interface du dépôt : des objets, pas des fonctions.
        const flag =
          ((!otherType || otherType.kind === 'alias') && CALLBACK.test(field.field.type)) ||
          (otherType?.kind === 'alias' && CALLBACK.test(otherType.fields[0]?.type ?? ''));

        if (
          otherType
            ? otherType === type ||
              this.index.isSubtype(type, otherType) ||
              ['Command', 'Composite'].includes(this.taken.get(otherType.id) ?? '') ||
              !(otherType.isAbstract || flag)
            : !flag
        )
          continue;

        const { adders, notifiers: notifiers } = this.findSubscriptions(type, field, otherType, flag);

        if (!adders.length || !notifiers.length) continue;

        const off =
          type.methods.find((callable) => REMOVE_METHOD.test(callable.name)) ??
          (RETURNS_FUNCTION.test(adders[0].body) ? adders[0] : undefined);

        const observers = otherType && !flag ? this.concrete(otherType) : [];

        const hasEvents =
          OBSERVER_NAME.test((otherType?.name ?? '') + field.field.name + field.field.type) ||
          NOTIFY_METHOD.test(notifiers[0].name) ||
          SUBSCRIBE_METHOD.test(adders[0].name);

        this.emitObserver({
          subject: type,
          hasEvents: hasEvents,
          observers: observers,
          observer: otherType,
          notifiers: notifiers,
          field: field,
          adders,
          off,
          usesCallbacks: flag,
        });

        if (otherType) this.take('Observer', otherType, ...observers);
        break;
      }

      if (
        type.lang === 'typescript' &&
        type.extends.some((parentName) => EVENT_EMITTER.test(head(parentName)))
      ) {
        this.detectEventEmitter(type);
      }
    }
  }

  private emitObserver({
    subject: type,
    hasEvents: hasEvents,
    observers: observers,
    observer: otherType,
    notifiers: notifiers,
    field: field,
    adders,
    off,
    usesCallbacks: flag,
  }: EmitObserverInput): void {
    this.emit(
      'Observer',
      type,
      START.possible + (hasEvents ? CLUE.heavy : 0) + (observers.length ? CLUE.light : 0),
      [
        this.role('Sujet', type),
        ...(otherType ? [this.role('Observateur', otherType)] : []),
        ...observers.map((type) => this.role('Observateur concret', type)),
        this.role('notification', type, notifiers[0]),
      ],
      [
        `\`${type.name}.${field.field.name}\` conserve les abonnés`,
        `\`${notifiers[0].name}()\` les parcourt et les appelle`,
      ],
      [
        `S’abonner avec \`${this.signatureOf(adders[0])}\` ; déclenché par \`${notifiers[0].name}()\`.`,
        off
          ? `Se désabonner avec \`${off.name}()\`${off === adders[0] ? ' (fonction renvoyée)' : ''}.`
          : 'Aucun désabonnement trouvé : risque de fuite si les abonnés ont une durée de vie plus courte.',
      ],
      flag ? 'callbacks' : undefined,
    );
  }

  private findSubscriptions(
    type: TypeDeclaration,
    field: ResolvedField,
    otherType: TypeDeclaration | undefined,
    flag: boolean,
  ) {
    const adders = type.methods.filter(
      (callable) =>
        (callable.kind === 'method' &&
          callable.parameters.length &&
          this.callsOn(callable, type, field.field.name).some((call) => ADD_METHOD.test(call.name))) ||
        callable.assigns.some(
          (assign) =>
            callable.kind === 'method' && assign.field === field.field.name && SPREAD.test(assign.value),
        ),
    );

    const notifiers = type.methods.filter(
      (callable) =>
        callable.kind === 'method' &&
        !adders.includes(callable) &&
        this.callsOn(callable, type, field.field.name, true).some((call) =>
          otherType && !flag
            ? this.own(otherType).some((callable) => callable.name === call.name)
            : !call.receiver ||
              CALLBACK_CALL.test(call.name) ||
              OPENING_PARENTHESIS.test(call.receiver ?? ''),
        ),
    );

    return { adders, notifiers: notifiers };
  }

  private detectEventEmitter(type: TypeDeclaration): void {
    const evidence = [
      ...new Set(
        type.methods.flatMap((callable) =>
          callable.calls
            .filter((call) => call.name === 'emit' && call.receiver === 'this')
            .map((call) => call.argumentList[0]?.text ?? ''),
        ),
      ),
    ].filter(Boolean);

    if (evidence.length)
      this.emit(
        'Observer',
        type,
        START.clear,
        [this.role('Sujet', type)],
        [`étend EventEmitter et émet ${evidence.slice(0, SHOWN.handful).join(', ')}`],
        [`\`.on(${evidence[0]}, callback)\` ; penser à \`.off(…)\`.`],
        'EventEmitter',
      );
  }

  /** Événements applicatifs Spring : l'événement relie émetteurs et écouteurs. */
  private detectSpringEvents(): void {
    // Événements applicatifs Spring : l'événement relie émetteurs et écouteurs.
    const heard = new Map<TypeDeclaration, { type: TypeDeclaration; method: Callable }[]>();

    for (const type of this.types.filter((type) => type.lang === 'java'))
      for (const callable of type.methods)
        if (callable.annotations.some((annotation) => EVENT_LISTENER_ANNOTATION.test(annotation.name))) {
          const otherType = this.index.typeIn(callable.parameters[0]?.type, type);

          if (otherType)
            (heard.get(otherType) ?? heard.set(otherType, []).get(otherType)!).push({
              type: type,
              method: callable,
            });
        }

    for (const [type, links] of heard) {
      const publishers = this.types.filter((otherType) =>
        otherType.methods.some(
          (callable) =>
            callable.calls.some((call) => call.name === 'publishEvent') &&
            this.index.creates(callable, otherType.file).some((create) => create.type === type),
        ),
      );

      this.emit(
        'Observer',
        type,
        START.clear,
        [
          this.role('Événement', type),
          ...publishers.map((type) => this.role('Émetteur', type)),
          ...links.map((link) => this.role('Écouteur', link.type, link.method)),
        ],
        [`${links.length} @EventListener sur ${type.name}`],
        [
          `Publier : \`applicationEventPublisher.publishEvent(new ${type.name}(…))\`.`,
          `Écouter : méthode \`@EventListener\` recevant \`${type.name}\`. Synchrone par défaut, dans la transaction de l’émetteur.`,
        ],
        'événements Spring',
      );
    }
  }

  private detectMementos(): void {
    for (const type of this.types) {
      if (!['class', 'struct'].includes(type.kind)) continue;

      const pairs = this.own(type).flatMap((method) => {
        const product = this.index.typeIn(method.returnType, type);

        if (
          !product ||
          product === type ||
          method.parameters.length ||
          !this.index.creates(method, type.file).some((create) => create.type === product)
        )
          return [];

        const callee = this.own(type).find(
          (callable) =>
            callable !== method &&
            callable.parameters.length === 1 &&
            this.index.typeIn(callable.parameters[0].type, type) === product &&
            (callable.assigns.length || RESTORE_METHOD.test(callable.name)),
        );

        return callee ? [{ s: method, r: callee, m: product }] : [];
      });

      for (const { s: callable, r: otherCallable, m: otherType } of pairs) {
        const hint =
          MEMENTO_NAME.test(otherType.name) ||
          SAVE_METHOD.test(callable.name) ||
          ROLLBACK_METHOD.test(otherCallable.name);

        if (!hint) continue;
        const care = this.types.filter(
          (innerType) =>
            innerType !== type && this.fieldsOf(innerType).some((field) => field.type === otherType),
        );

        this.emit(
          'Memento',
          type,
          START.solid + (care.length ? CLUE.solid : 0),
          [
            this.role('Créateur', type),
            this.role('Memento', otherType),
            ...care.map((type) => this.role('Gardien', type)),
          ],
          [`\`${callable.name}()\` crée ${otherType.name}, \`${otherCallable.name}()\` le relit`],
          [`Sauver avec \`${callable.name}()\`, restaurer avec \`${otherCallable.name}(…)\`.`],
        );

        this.take('Memento', otherType);
      }
    }
  }

  private detectMediators(): void {
    for (const type of this.types.filter((type) => !type.isAbstract && type.kind !== 'enum')) {
      this.detectMediator(type);
    }
  }

  private detectMediator(type: TypeDeclaration): void {
    if (this.taken.get(type.id)) return;
    const absolute = [type, ...this.supers(type)];
    const knows = this.fieldsOf(type).filter(
      (field) => field.type && field.type !== type && !absolute.includes(field.type),
    );

    const column = [
      ...new Set(knows.flatMap((field) => [field.type!, ...this.index.allSubtypes(field.type!)])),
    ].filter((type) =>
      [type, ...this.supers(type)].some((type) =>
        this.fieldsOf(type).some((field) => field.type && absolute.includes(field.type)),
      ),
    );

    const back = column.filter((type) =>
      type.methods.some((callable) =>
        [type, ...this.supers(type)].some((otherType) =>
          this.fieldsOf(otherType).some(
            (field) =>
              field.type &&
              absolute.includes(field.type) &&
              this.callsOn(
                callable,
                otherType === type ? type : { ...type, fields: [...type.fields, ...otherType.fields] },
                field.field.name,
              ).length,
          ),
        ),
      ),
    );

    if (new Set(column.filter((type) => !type.isAbstract)).size < 2 || !back.length) return;
    if (
      !type.methods.some((callable) =>
        knows.some((field) => this.callsOn(callable, type, field.field.name).length),
      )
    )
      return;
    const contract = this.supers(type).find((type) =>
      column.some((otherType) => this.fieldsOf(otherType).some((field) => field.type === type)),
    );

    this.emit(
      'Mediator',
      type,
      START.mediator + (MEDIATOR_NAME.test(type.name) ? CLUE.heavy : 0) + (contract ? CLUE.light : 0),
      [
        ...(contract ? [this.role('Médiateur', contract)] : []),
        this.role('Médiateur concret', type),
        ...column.map((type) => this.role('Collègue', type)),
      ],
      [`${this.names(column)} passent par ${type.name} et réciproquement`],
      [
        `Un collègue s’adresse au médiateur, jamais à un autre collègue.`,
        `Nouveau collègue : l’enregistrer auprès de \`${type.name}\`.`,
      ],
    );

    this.take('Mediator', type, ...(contract ? [contract] : []), ...column);
  }

  private detectFactories(): void {
    for (const type of this.types.filter(
      (type) =>
        type.isAbstract &&
        !['Builder', 'Prototype', 'Iterator', 'Visitor'].includes(this.taken.get(type.id) ?? ''),
    )) {
      this.detectFactory(type);
    }
  }

  private detectFactory(type: TypeDeclaration): void {
    const subtypes = this.concrete(type);

    const slots = this.publicMethods(type)
      .filter((callable) => callable.isAbstract)
      .map((method) => {
        const product = this.makes(type, method);

        const by = subtypes.filter((type) =>
          this.publicMethods(type).some(
            (callable) =>
              callable.name === method.name &&
              this.index
                .creates(callable, type.file)
                .some(
                  (create) =>
                    !product || create.type === product || this.index.isSubtype(create.type, product),
                ),
          ),
        );

        return { method, product, by };
      })
      .filter((candidate) => candidate.product && candidate.by.length);

    if (!slots.length) return;
    const products = [...new Set(slots.map((slot) => slot.product!))];

    const concreteTypes = this.collectProducts(slots);

    if (products.length >= 2) {
      this.detectAbstractFactory({
        subtypes: subtypes,
        type: type,
        products,
        concreteTypes: concreteTypes,
        slots,
      });
    } else {
      this.emitFactoryMethod(type, slots, products, concreteTypes);
    }
  }

  private emitFactoryMethod(
    type: TypeDeclaration,
    slots: { method: Callable; product: TypeDeclaration | undefined; by: TypeDeclaration[] }[],
    products: TypeDeclaration[],
    concreteTypes: TypeDeclaration[],
  ): void {
    const uses = type.methods.find(
      (callable) => !callable.isAbstract && callable.calls.some((call) => call.name === slots[0].method.name),
    );

    this.emit(
      'Factory Method',
      type,
      START.likely +
        (uses ? CLUE.strong : 0) +
        (slots[0].by.length > 1 ? CLUE.light : 0) +
        (CREATOR_NAME.test(type.name) ? CLUE.faint : 0),
      [
        this.role('Créateur', type),
        ...slots[0].by.map((type) => this.role('Créateur concret', type)),
        ...products.map((type) => this.role('Produit', type)),
        ...concreteTypes.map((type) => this.role('Produit concret', type)),
      ],
      [
        `\`${this.signatureOf(slots[0].method)}\` redéfinie par ${this.names(slots[0].by)}`,
        ...(uses ? [`utilisée par \`${uses.name}()\``] : []),
      ],
      [
        `Nouveau produit : ${this.implVerb(products[0])} \`${products[0].name}\`, puis un créateur qui redéfinit \`${slots[0].method.name}()\`.`,
      ],
    );

    this.take('Factory Method', type, ...slots[0].by);
  }

  private collectProducts(
    slots: { method: Callable; product: TypeDeclaration | undefined; by: TypeDeclaration[] }[],
  ): TypeDeclaration[] {
    const concreteTypes = [
      ...new Set(
        slots.flatMap((slot) =>
          slot.by.flatMap((type) =>
            type.methods
              .filter((callable) => callable.name === slot.method.name)
              .flatMap((callable) =>
                this.index
                  .creates(callable, type.file)
                  .map((create) => create.type)
                  .filter((type) => this.index.isSubtype(type, slot.product!)),
              ),
          ),
        ),
      ),
    ];

    return concreteTypes;
  }

  private detectAbstractFactory({
    subtypes: subtypes,
    type: type,
    products,
    concreteTypes: concreteTypes,
    slots,
  }: DetectAbstractFactoryInput): void {
    const chooser = [...this.index.units()].find(
      (unit) =>
        !subtypes.includes(unit.type!) &&
        new Set(
          this.index
            .creates(unit.callable, unit.file.path)
            .map((create) => create.type)
            .filter((type) => subtypes.includes(type)),
        ).size > 1,
    );

    this.emitAbstractFactory({
      subtypes: subtypes,
      type: type,
      chooser,
      products,
      concreteTypes: concreteTypes,
      slots,
    });

    this.take('Abstract Factory', type, ...subtypes);
  }

  private emitAbstractFactory({
    subtypes: subtypes,
    type: type,
    chooser,
    products,
    concreteTypes: concreteTypes,
    slots,
  }: EmitAbstractFactoryInput): void {
    const missing = this.missingFamilies(subtypes, type, chooser);

    this.emit(
      'Abstract Factory',
      type,
      START.strong + (subtypes.length > 1 ? CLUE.solid : 0),
      [
        this.role('Fabrique abstraite', type),
        ...subtypes.map((type) => this.role('Fabrique concrète', type)),
        ...products.map((type) => this.role('Produit abstrait', type)),
        ...concreteTypes.map((type) => this.role('Produit concret', type)),
        ...(chooser
          ? [
              {
                role: 'Choix de la famille',
                typeId: chooser.type?.id,
                name: chooser.type ? `${chooser.type.name}.${chooser.callable.name}` : chooser.callable.name,
                loc: { file: chooser.file.path, line: chooser.callable.line },
              },
            ]
          : []),
      ],
      [
        `${slots.length} méthodes de création : ${slots.map((slot) => `${slot.method.name}() → ${slot.product!.name}`).join(', ')}`,
      ],
      [
        `Choisir une fabrique (${this.names(subtypes)}) au démarrage et l’injecter sous le type \`${type.name}\`.`,
        `Nouvelle famille : ${this.implVerb(type)} \`${type.name}\` et fournir ${products.length} produits.`,
      ],
      undefined,
      { missing },
    );
  }

  private missingFamilies(
    subtypes: TypeDeclaration[],
    type: TypeDeclaration,
    chooser: { file: FileFacts; callable: Callable; type?: TypeDeclaration } | undefined,
  ): string[] {
    const missing = [
      ...(subtypes.length < 2
        ? [`Une deuxième famille : seule ${this.names(subtypes)} réalise \`${type.name}\`.`]
        : []),
      ...(chooser ? [] : ['L’endroit qui choisit la famille : aucun code vu ne crée l’une ou l’autre.']),
    ];

    return missing;
  }

  /** Fabrique paramétrée : une fonction choisit parmi plusieurs classes concrètes. */
  private detectParameterizedFactories(): void {
    // Fabrique paramétrée : une fonction choisit parmi plusieurs classes concrètes.
    const choosers: { name: string; callable: Callable; file: string; type?: TypeDeclaration }[] = [];

    for (const unit of this.index.units())
      if (unit.callable.kind !== 'constructor' && unit.callable.kind !== 'module' && unit.callable.returnType)
        choosers.push({
          name: unit.type ? `${unit.type.name}.${unit.callable.name}` : unit.callable.name,
          callable: unit.callable,
          file: unit.file.path,
          type: unit.type,
        });

    for (const chooser of choosers) {
      this.detectParameterizedFactory(chooser);
    }
  }

  private detectParameterizedFactory(chooser: {
    name: string;
    callable: Callable;
    file: string;
    type?: TypeDeclaration;
  }): void {
    const type = this.index.typeIn(chooser.callable.returnType, chooser.type ?? { file: chooser.file });

    if (
      !type?.isAbstract ||
      (chooser.type &&
        ['Abstract Factory', 'Factory Method', 'Builder'].includes(this.taken.get(chooser.type.id) ?? ''))
    )
      return;

    const made = [
      ...new Set(
        this.index
          .creates(chooser.callable, chooser.file)
          .map((type) => type.type)
          .filter((otherType) => this.index.isSubtype(otherType, type)),
      ),
    ];

    if (made.length < 2 || !BRANCHING.test(chooser.callable.body)) return;

    const holder: PatternRole = {
      role: 'Fabrique',
      typeId: chooser.type?.id,
      name: chooser.name,
      loc: { file: chooser.file, line: chooser.callable.line },
    };

    this.emit(
      'Factory Method',
      type,
      START.strong + (FACTORY_CALL.test(chooser.name) ? CLUE.light : 0),
      [holder, this.role('Produit', type), ...made.map((type) => this.role('Produit concret', type))],
      [`\`${chooser.name}()\` choisit entre ${this.names(made)}`],
      [
        `Obtenir l’objet par \`${chooser.name}(${chooser.callable.parameters.map((parameter) => parameter.name).join(', ')})\`, jamais par \`new\`.`,
        `Nouvelle variante : ${this.implVerb(type)} \`${type.name}\` et ajouter un cas dans \`${chooser.name}\`.`,
      ],
      'fabrique paramétrée',
    );
  }

  /** La même idée que l'Abstract Factory, sans classes : des objets qui réunissent chacun une version de chaque pièce. */
  private detectObjectFamilies(): void {
    // La même idée sans classes : des objets qui réunissent chacun une version de chaque pièce.
    for (const kit of this.shapes.kits()) {
      this.emitObjectFamily(kit);
    }
  }

  private emitObjectFamily(kit: Kit): void {
    const contracts = kit.families[0].parts.map((part) => part.contract);
    const subject = kit.subject;

    this.emit(
      'Abstract Factory',
      subject,
      START.clear,
      this.familyRoles(subject, kit, contracts),
      [
        `${kit.families.length} familles (${kit.families.map((family) => `\`${family.name}\``).join(', ')}) fournissent les mêmes ${contracts.length} pièces : ${this.names(contracts)}`,
        ...(kit.chooser ? [`\`${kit.chooser.name}()\` choisit la famille`] : []),
      ],
      [
        `Nouvelle famille : fournir ${this.names(contracts)}, puis l’ajouter à côté des autres.`,
        'Ne jamais mélanger les pièces de deux familles.',
      ],
      'objets',
      {
        ...(kit.chooser ? {} : { missing: ['L’endroit qui choisit la famille.'] }),
        relations: [
          ...(kit.chooser ? [{ from: kit.chooser.name, to: subject.name, kind: 'utilise' as const }] : []),
          ...kit.families.flatMap((family) => [
            { from: family.name, to: subject.name, kind: 'réalise' as const },
            ...family.parts.map((part) => ({
              from: family.name,
              to: part.variant.name,
              kind: 'contient' as const,
            })),
          ]),
          ...kit.families.flatMap((family) =>
            family.parts.map((part) => ({
              from: part.variant.name,
              to: part.contract.name,
              kind: 'réalise' as const,
            })),
          ),
        ],
      },
    );

    this.take('Abstract Factory', ...contracts);
  }

  private familyRoles(
    subject: { id?: string; name: string; project: string; loc: SourceLocation },
    kit: Kit,
    contracts: TypeDeclaration[],
  ): { role: string; name: string; loc: SourceLocation }[] {
    return [
      { role: 'Famille abstraite', typeId: subject.id, name: subject.name, loc: subject.loc },
      ...kit.families.map((family) => ({ role: 'Famille', name: family.name, loc: family.loc })),
      ...contracts.map((type) => this.role('Pièce', type)),
      ...kit.families.flatMap((family) =>
        family.parts.map((part) => ({
          role: 'Pièce concrète',
          typeId: part.variant.typeId,
          name: part.variant.name,
          loc: part.variant.loc,
        })),
      ),
      ...(kit.chooser ? [{ role: 'Choix de la famille', ...kit.chooser }] : []),
    ];
  }

  /** State, Bridge et Strategy : une abstraction qui a plusieurs réalisations, et ceux qui s'en servent. */
  private detectAlternatives(): void {
    // ================================================================ State / Strategy / Bridge

    for (const type of this.types.filter(
      (type) => type.isAbstract || this.shapes.objectsOf(type).length > 1,
    )) {
      this.detectAlternative(type);
    }
  }

  private detectAlternative(type: TypeDeclaration): void {
    const implementations = this.concrete(type);
    const objects = this.shapes.objectsOf(type);
    const busy = this.taken.get(type.id);

    // Deux branches au moins : une chaîne d'héritage unique n'offre pas d'alternatives.
    if (
      implementations.length + objects.length < 2 ||
      this.index.subtypesOf(type).length + objects.length < 2 ||
      !this.own(type).length ||
      busy
    )
      return;
    const context = this.findContexts(type);

    const users = this.shapes
      .usersOf(type)
      .filter((user) => !context.some((consumer) => consumer.type === user.type));

    if (!context.length && !users.length) return;

    const back = implementations.filter((otherType) =>
      otherType.methods.some(
        (callable) =>
          this.index.typeIn(callable.returnType, otherType) === type ||
          this.index
            .creates(callable, otherType.file)
            .some((create) => implementations.includes(create.type)) ||
          callable.parameters.some(
            (parameter) =>
              context.some((consumer) => this.index.typeIn(parameter.type, otherType) === consumer.type) &&
              callable.calls.some(
                (call) => call.receiver === parameter.name && TRANSITION_CALL.test(call.name),
              ),
          ),
      ),
    );

    const state = context.find(
      (consumer) => consumer.reassign && (back.length || STATE_NAME_OR_STATUS.test(type.name)),
    );

    if (state) {
      this.emitState(state, type, back, implementations);

      this.take('State', type, ...implementations);

      return;
    }

    const bridge = context.find(
      (consumer) =>
        consumer.hasSubtypes &&
        consumer.field &&
        !consumer.field.many &&
        (consumer.type.isAbstract || consumer.type.kind === 'class'),
    );

    if (bridge && this.index.subtypesOf(bridge.type).length && !this.taken.has(bridge.type.id)) {
      this.emitBridge(bridge, type, implementations);

      this.take('Bridge', type, bridge.type);

      return;
    }

    this.emitAlternatives({
      subject: type,
      contexts: context,
      implementations: implementations,
      objects,
      users,
    });
  }

  private emitAlternatives({
    subject: type,
    contexts: context,
    implementations: implementations,
    objects,
    users,
  }: EmitAlternativesInput): void {
    const isAlgorithm = STRATEGY_NAME.test(type.name);

    const port = PORT_NAME.test(type.name);
    const registry = context.find((consumer) => consumer.field?.many);
    const real = [...implementations.filter((type) => !isDouble(type)), ...objects];

    // Une seule vraie variante derrière un port : c'est un port, dit ailleurs. Rien à signaler ici.
    if (real.length < 2 && port) return;

    this.emitStrategy({
      contexts: context,
      users,
      objects,
      subject: type,
      isAlgorithm: isAlgorithm,
      real,
      implementations: implementations,
      registry: registry,
    });

    this.take('Strategy', type, ...implementations);
  }

  private emitStrategy({
    contexts: context,
    users,
    objects,
    subject: type,
    isAlgorithm: isAlgorithm,
    real,
    implementations: implementations,
    registry: registry,
  }: EmitStrategyInput): void {
    const first = context[0] ? { name: context[0].type.name, method: context[0].call } : users[0];
    const mixed = objects.length || users.some((user) => !user.type);

    const uses = this.strategyUsers(context, users);

    this.emit(
      'Strategy',
      type,
      START.good +
        (isAlgorithm ? CLUE.solid : 0) +
        (this.own(type).length <= 2 ? CLUE.faint : 0) +
        (real.length > 2 ? CLUE.faint : 0),
      [
        this.role('Stratégie', type),
        ...implementations.map((type) =>
          this.role(isDouble(type) ? 'Double de test' : 'Stratégie concrète', type),
        ),
        ...objects.map((variant): PatternRole => ({
          role: 'Stratégie concrète',
          name: variant.name,
          loc: variant.loc,
        })),
        ...uses,
      ],
      [
        `${real.length < 2 ? 'une seule vraie variante' : `${real.length} variantes interchangeables`}${objects.length ? `, dont ${objects.length} en objet${objects.length > 1 ? 's' : ''}` : ''}`,
        `\`${first.name}\` appelle \`${first.method}()\` via l’abstraction`,
      ],
      [
        `Nouvelle variante : ${this.implVerb(type)} \`${type.name}\` (${this.signatures(type)}).`,
        registry
          ? KEYED.test(registry.field!.field.type)
            ? `L’enregistrer dans \`${registry.type.name}.${registry.field!.field.name}\`, où se fait le choix par clé.`
            : `\`${registry.type.name}\` les parcourt toutes : l’ordre peut compter.`
          : `La fournir à \`${first.name}\`${context[0]?.field ? ' à la construction' : ''}.`,
      ],
      registry ? 'registre' : undefined,
      this.strategyDetails({ real, implementations: implementations, mixed, uses, subject: type, objects }),
    );
  }

  private strategyDetails({
    real,
    implementations: implementations,
    mixed,
    uses,
    subject: type,
    objects,
  }: StrategyDetailsInput) {
    return {
      ...(real.length < 2
        ? {
            missing: [
              `Une deuxième vraie variante : ${this.names(implementations.filter(isDouble))} ne sert qu’aux tests.`,
            ],
          }
        : {}),
      ...(mixed
        ? {
            relations: [
              ...[...new Set(uses.map((role) => role.name))].map((from) => ({
                from,
                to: type.name,
                kind: 'utilise' as const,
              })),
              ...[...implementations, ...objects].map((implementation) => ({
                from: implementation.name,
                to: type.name,
                kind: 'réalise' as const,
              })),
            ],
          }
        : {}),
    };
  }

  private strategyUsers(
    context: {
      type: TypeDeclaration;
      field?: ResolvedField;
      call?: string;
      reassign?: Callable;
      hasSubtypes: boolean;
    }[],
    users: User[],
  ): PatternRole[] {
    const uses = [
      ...context.map((consumer) => this.role('Contexte', consumer.type)),
      ...users.map((user): PatternRole => ({
        role: 'Contexte',
        typeId: user.type?.id,
        name: user.type?.name ?? user.name,
        loc: user.loc,
      })),
    ];

    return uses;
  }

  private findContexts(
    type: TypeDeclaration,
  ): {
    type: TypeDeclaration;
    field?: ResolvedField;
    call?: string;
    reassign?: Callable;
    hasSubtypes: boolean;
  }[] {
    const context: {
      type: TypeDeclaration;
      field?: ResolvedField;
      call?: string;
      reassign?: Callable;
      hasSubtypes: boolean;
    }[] = [];

    for (const otherType of this.types) {
      if (otherType === type || this.index.isSubtype(otherType, type)) continue;
      const field = this.fieldsOf(otherType).find((resolved) => resolved.type === type);

      if (field) {
        const all = [otherType, ...this.index.allSubtypes(otherType)];

        const call =
          all
            .flatMap((type) => type.methods)
            .flatMap((callable) => this.callsOn(callable, { ...otherType }, field.field.name))
            .find((call) => this.own(type).some((callable) => callable.name === call.name)) ??
          // Map<Type, Strategy>.get(k).apply()
          otherType.methods
            .flatMap((callable) => callable.calls)
            .find(
              (call) =>
                this.own(type).some((callable) => callable.name === call.name) &&
                field.many &&
                call.receiver?.includes(field.field.name),
            );

        const reassign = otherType.methods.find(
          (callable) =>
            callable.kind === 'method' &&
            callable.assigns.some((assign) => assign.field === field.field.name),
        );

        if (call)
          context.push({
            type: otherType,
            field: field,
            call: call.name,
            reassign,
            hasSubtypes: this.index.subtypesOf(otherType).length > 0,
          });
      } else {
        const callable = otherType.methods.find((callable) =>
          callable.parameters.some(
            (parameter) =>
              this.index.typeIn(parameter.type, otherType) === type &&
              callable.calls.some(
                (call) =>
                  call.receiver === parameter.name &&
                  this.own(type).some((callable) => callable.name === call.name),
              ),
          ),
        );

        if (callable) context.push({ type: otherType, call: callable.name, hasSubtypes: false });
      }
    }

    return context;
  }

  private emitBridge(
    bridge: {
      type: TypeDeclaration;
      field?: ResolvedField;
      call?: string;
      reassign?: Callable;
      hasSubtypes: boolean;
    },
    type: TypeDeclaration,
    implementations: TypeDeclaration[],
  ): void {
    const reference = this.index.allSubtypes(bridge.type);

    this.emit(
      'Bridge',
      bridge.type,
      START.possible + (reference.length > 1 ? CLUE.solid : 0) + (bridge.type.isAbstract ? CLUE.faint : 0),
      [
        this.role('Abstraction', bridge.type),
        ...reference.map((type) => this.role('Abstraction raffinée', type)),
        this.role('Implémentation', type),
        ...implementations.map((type) => this.role('Implémentation concrète', type)),
      ],
      [
        `\`${bridge.type.name}.${bridge.field!.field.name}\` relie deux hiérarchies (${reference.length} × ${implementations.length})`,
      ],
      [
        `Combiner librement une abstraction (${this.names(reference, 2)}) et une implémentation (${this.names(implementations, 2)}).`,
      ],
    );
  }

  private emitState(
    state: {
      type: TypeDeclaration;
      field?: ResolvedField;
      call?: string;
      reassign?: Callable;
      hasSubtypes: boolean;
    },
    type: TypeDeclaration,
    back: TypeDeclaration[],
    implementations: TypeDeclaration[],
  ): void {
    this.emit(
      'State',
      state.type,
      START.likely + (STATE_NAME.test(type.name) ? CLUE.strong : 0) + (back.length ? CLUE.light : 0),
      [
        this.role('Contexte', state.type),
        this.role('État', type),
        ...implementations.map((type) => this.role('État concret', type)),
      ],
      [
        `\`${state.reassign!.name}()\` remplace \`${state.field!.field.name}\``,
        ...(back.length ? [`transitions décidées dans ${this.names(back)}`] : []),
      ],
      [
        `Appeler \`${state.type.name}\` : il délègue à l’état courant.`,
        `Nouvel état : ${this.implVerb(type)} \`${type.name}\` et revoir les transitions entrantes.`,
      ],
    );
  }

  private detectTemplateMethods(): void {
    // ================================================================ Template Method, Adapter, Facade, Flyweight

    for (const type of this.types.filter(
      (type) =>
        type.isAbstract &&
        (type.kind === 'class' ||
          type.kind === 'trait' ||
          (type.kind === 'interface' && type.lang === 'java')),
    )) {
      this.detectTemplateMethod(type);
    }
  }

  private detectTemplateMethod(type: TypeDeclaration): void {
    const hooks = new Set(
      type.methods
        .filter((callable) => callable.isAbstract && callable.kind === 'method')
        .map((callable) => callable.name),
    );
    const factory = this.taken.get(type.id) === 'Factory Method';

    const template = type.methods
      .map((method) => ({
        m: method,
        homes: [
          ...new Set(
            method.isAbstract || method.kind !== 'method'
              ? []
              : method.calls
                  .filter((call) => (!call.receiver || SELF_WORD.test(call.receiver)) && hooks.has(call.name))
                  .map((call) => call.name),
          ),
        ],
      }))
      .filter((candidate) => candidate.homes.length)
      .sort((first, second) => second.homes.length - first.homes.length)[0];

    const subtypes = this.concrete(type);

    if (
      !template ||
      !subtypes.length ||
      (factory && template.homes.length < 2) ||
      (type.kind !== 'class' && template.homes.length < 2)
    )
      return;

    this.emit(
      'Template Method',
      type,
      START.good + (template.homes.length > 1 ? CLUE.solid : 0) + (subtypes.length > 1 ? CLUE.light : 0),
      [
        this.role('Modèle', type),
        this.role('squelette', type, template.m),
        ...subtypes.map((type) => this.role('Variante', type)),
      ],
      [`\`${template.m.name}()\` enchaîne ${template.homes.map((home) => `\`${home}()\``).join(', ')}`],
      [
        `Appeler \`${template.m.name}(…)\` sur une variante.`,
        `Nouvelle variante : ${this.implVerb(type)} \`${type.name}\` et fournir ${template.homes.map((home) => `\`${home}()\``).join(', ')} sans toucher au squelette.`,
      ],
    );
  }

  private detectAdapters(): void {
    for (const type of this.types.filter(
      (type) => !type.isAbstract && ['class', 'struct'].includes(type.kind),
    )) {
      this.detectAdapter(type);
    }
  }

  private detectAdapter(type: TypeDeclaration): void {
    const target = this.supers(type).find((type) => type.isAbstract && this.own(type).length);

    if (
      !target ||
      ['Decorator', 'Proxy', 'Composite', 'Chain of Responsibility'].includes(this.taken.get(type.id) ?? '')
    )
      return;

    const fields = this.fieldsOf(type).filter(
      (field) =>
        !field.many &&
        !field.field.isStatic &&
        !this.VALUE_TYPE.test(head(field.field.type)) &&
        head(field.field.type),
    );

    const candidate = this.findDelegates(fields, type, target);

    const named = ADAPTER_NAME.test(type.name);
    const extension = candidate[0] && !candidate[0].field.type;
    const thin =
      candidate[0] &&
      candidate[0].methods.every((callable) => callable.endLine - callable.line < THIN_METHOD_LINES);

    if (candidate.length !== 1 && !(named && candidate.length)) return;
    this.emitAdapter({ target, adapter: type, candidate: candidate, named, isExternal: extension, thin });
  }

  private emitAdapter({
    target,
    adapter: type,
    candidate: candidate,
    named,
    isExternal: extension,
    thin,
  }: EmitAdapterInput): void {
    const total = this.own(target).filter((callable) =>
      this.publicMethods(type).some((otherCallable) => otherCallable.name === callable.name),
    ).length;
    const full = candidate[0].methods.length === total;

    this.emit(
      'Adapter',
      type,
      START.guess +
        (named ? CLUE.decisive : 0) +
        (extension ? CLUE.fair : 0) +
        (full && thin ? CLUE.fair : 0),
      [
        this.role('Cible', target),
        this.role('Adaptateur', type),
        ...(candidate[0].field.type
          ? [this.role('Adapté', candidate[0].field.type)]
          : [
              {
                role: 'Adapté (externe)',
                name: head(candidate[0].field.field.type),
                loc: { file: type.file, line: candidate[0].field.field.line },
              },
            ]),
      ],
      [
        `${candidate[0].methods.length}/${total} méthodes de ${target.name} traduites vers \`${candidate[0].field.field.name}\` (${head(candidate[0].field.field.type)})`,
      ],
      [
        `Manipuler sous le type \`${target.name}\` ; seul \`${type.name}\` connaît \`${head(candidate[0].field.field.type)}\`.`,
      ],
    );
  }

  private findDelegates(
    fields: ResolvedField[],
    type: TypeDeclaration,
    target: TypeDeclaration,
  ): { field: ResolvedField; methods: Callable[]; renamed: boolean }[] {
    const candidate = fields
      .map((field) => {
        const methods = this.publicMethods(type).filter(
          (callable) =>
            this.own(target).some((otherCallable) => otherCallable.name === callable.name) &&
            this.callsOn(callable, type, field.field.name).length,
        );

        return {
          field,
          methods,
          renamed: methods.some((callable) =>
            this.callsOn(callable, type, field.field.name).some((call) => call.name !== callable.name),
          ),
        };
      })
      .filter(
        (candidate) =>
          candidate.methods.length &&
          candidate.renamed &&
          candidate.field.type !== target &&
          !(candidate.field.type && this.index.isSubtype(candidate.field.type, target)),
      );

    return candidate;
  }

  private detectFacades(): void {
    const fronts = this.shapes.fronts();

    this.reportFronts(fronts);

    const fronting = new Set(fronts.map((front) => front.subject.id));

    for (const type of this.types.filter(
      (type) =>
        ['class', 'struct'].includes(type.kind) &&
        !this.taken.has(type.id) &&
        !fronting.has(type.id) &&
        !type.annotations.some((annotation) => CONTROLLER_ANNOTATION.test(annotation.name)),
    )) {
      this.detectFacade(type);
    }
  }

  private reportFronts(fronts: Front[]): void {
    for (const front of fronts) {
      const subject = front.subject;
      const callers = [...new Map(front.callers.map((creation) => [creation.name, creation])).values()];

      this.emit(
        'Facade',
        subject,
        START.good +
          (front.folders.length > MIN_FOLDERS ? CLUE.light : 0) +
          (callers.length > 1 ? CLUE.faint : 0),
        [
          { role: 'Façade', typeId: subject.id, name: subject.name, loc: subject.loc },
          ...front.folders.map((folder) => ({ role: 'Sous-système', name: folder.name, loc: folder.loc })),
          ...callers.slice(0, SHOWN.several).map((creation) => ({ role: 'Appelant', ...creation })),
        ],
        [
          `\`${subject.name}\` coordonne ${front.folders.length} dossiers (${front.folders
            .map((folder) => folder.name)
            .slice(0, SHOWN.handful)
            .join(', ')})`,
          `${callers.length} appelant${callers.length > 1 ? 's' : ''} dans d’autres ${this.index.projects.filter((project) => project.files).length > 1 ? 'modules' : 'dossiers'}`,
        ],
        [
          `Point d’entrée : \`${subject.name}\`.`,
          'Éviter d’appeler directement les dossiers qu’elle coordonne.',
        ],
        undefined,
        {
          ...(front.around.length
            ? {
                missing: [
                  `Des appelants qui s’en contentent : ils passent aussi directement par ${front.around.slice(0, SHOWN.some).join(', ')}.`,
                ],
              }
            : {}),
          relations: this.frontRelations(subject.name, callers, front),
        },
      );
    }
  }

  private frontRelations(name: string, callers: { name: string }[], front: Front) {
    return [
      ...callers
        .slice(0, SHOWN.several)
        .map((caller) => ({ from: caller.name, to: name, kind: 'utilise' as const })),
      ...front.folders.map((folder) => ({ from: name, to: folder.name, kind: 'utilise' as const })),
    ];
  }

  private detectFacade(type: TypeDeclaration): void {
    const sub = this.fieldsOf(type).filter(
      (field) =>
        field.type &&
        !field.many &&
        ['class', 'struct', 'interface', 'trait'].includes(field.type.kind) &&
        field.type.methods.length &&
        field.type.project === type.project,
    );

    const kinds = new Set(sub.map((field) => field.type));

    const orchestrators = this.own(type).filter(
      (callable) =>
        new Set(
          sub
            .filter((field) => this.callsOn(callable, type, field.field.name).length)
            .map((field) => field.type),
        ).size >= 2,
    );

    const named = FACADE_NAME.test(type.name);

    if (!orchestrators.length || kinds.size < (named ? 2 : MIN_UNNAMED_PARTS)) return;
    if (sub.some((field) => this.fieldsOf(field.type!).some((field) => field.type === type))) return;

    this.emit(
      'Facade',
      type,
      START.weak + (named ? CLUE.decisive : 0) + (kinds.size >= MIN_UNNAMED_PARTS ? CLUE.minor : 0),
      [this.role('Façade', type), ...[...kinds].map((type) => this.role('Sous-système', type!))],
      [`\`${orchestrators[0].name}()\` coordonne plusieurs des ${kinds.size} collaborateurs`],
      [
        `Point d’entrée : ${this.signatures(type)}.`,
        'Éviter d’appeler directement les sous-systèmes depuis l’extérieur.',
      ],
    );
  }

  private detectFlyweights(): void {
    for (const type of this.types.filter((type) => ['class', 'struct'].includes(type.kind))) {
      const cache = this.fieldsOf(type).find(
        (field) => KEYED.test(field.field.type) && field.type && field.type !== type,
      );

      if (!cache) continue;

      const callable = type.methods.find(
        (callable) =>
          callable.parameters.length &&
          this.index.typeIn(callable.returnType, type) === cache.type &&
          this.callsOn(callable, type, cache.field.name).some((call) => CACHE_LOOKUP.test(call.name)) &&
          this.index
            .creates(callable, type.file)
            .some((create) => create.type === cache.type || this.index.isSubtype(create.type, cache.type!)),
      );

      if (!callable) continue;

      const mutable = [cache.type!, ...this.index.allSubtypes(cache.type!)].some((type) =>
        type.methods.some((callable) => SETTER.test(callable.name)),
      );

      this.emit(
        'Flyweight',
        type,
        START.good + (FLYWEIGHT_NAME.test(type.name) ? CLUE.solid : 0) - (mutable ? CLUE.solid : 0),
        [this.role('Fabrique de flyweights', type), this.role('Flyweight', cache.type!)],
        [
          `\`${callable.name}()\` réutilise une instance de \`${cache.field.name}\` ou la crée`,
          ...(mutable ? ['attention : l’objet partagé a des setters'] : []),
        ],
        [
          `Toujours obtenir \`${cache.type!.name}\` par \`${type.name}.${callable.name}(…)\`.`,
          'Ne jamais modifier l’objet obtenu : il est partagé.',
        ],
      );
    }
  }

  private publicMethods(type: TypeDeclaration): Callable[] {
    return type.methods.filter((callable) => callable.kind === 'method' && !callable.isStatic);
  }

  private fieldsOf(type: TypeDeclaration): ResolvedField[] {
    let fields = this.fieldCache.get(type.id);

    if (!fields) {
      fields = type.fields
        .filter((field) => field.name !== '=')
        .map((field) => {
          const many = MANY.test(field.type);

          const all = identifiers(field.type)
            .map((identifier) => this.index.typeIn(identifier, type))
            .filter((type): type is TypeDeclaration => !!type);

          // Map<Clé, Valeur> : c'est la valeur qui porte le rôle.
          return { field, many, type: many ? all[all.length - 1] : all[0] };
        });

      this.fieldCache.set(type.id, fields);
    }

    return fields;
  }

  /** D'où vient l'objet désigné par cette expression : champ, paramètre, élément d'une collection ? */
  private origin(
    expression: string,
    callable: Callable,
    type: TypeDeclaration,
    depth = 0,
  ): Origin | undefined {
    const text = expression.replace(WRAPPED_VALUE, '').replace(REFERENCE_SIGILS, '');
    const match = OWN_FIELD.exec(text);

    if (match) return { field: match[1], each: false };
    const id = LEADING_IDENTIFIER.exec(text)?.[0];

    if (!id || depth > MAX_CHAIN_DEPTH) return undefined;

    for (const loop of callable.loops)
      if (loop.variables.includes(id) && loop.over !== id) {
        const origin = this.origin(loop.over, callable, type, depth + 1);

        if (origin) return { ...origin, each: true };
      }

    if (callable.locals[id] && callable.locals[id].text !== expression) {
      const origin = this.origin(callable.locals[id].text, callable, type, depth + 1);

      if (origin) return origin;
    }

    if (callable.parameters.some((parameter) => parameter.name === id)) return { param: id, each: false };
    if (type.fields.some((field) => field.name === id)) return { field: id, each: false };

    return undefined;
  }

  private callsOn(callable: Callable, type: TypeDeclaration, field: string, each?: boolean): Call[] {
    return callable.calls.filter((call) => {
      const origin = this.origin(call.receiver ?? call.name, callable, type);

      return origin?.field === field && (each === undefined || origin.each === each);
    });
  }

  private supers(type: TypeDeclaration): TypeDeclaration[] {
    const seen = new Set<TypeDeclaration>();

    const walk = (otherType: TypeDeclaration) =>
      this.index.supers(otherType).forEach((otherType) => {
        if (otherType !== type && !seen.has(otherType)) {
          seen.add(otherType);
          walk(otherType);
        }
      });

    walk(type);

    return [...seen];
  }

  private concrete(type: TypeDeclaration): TypeDeclaration[] {
    return this.index.allSubtypes(type).filter((type) => !type.isAbstract);
  }

  private own(type: TypeDeclaration): Callable[] {
    return this.publicMethods(type).filter((callable) => callable.visibility !== 'private');
  }

  private signatureOf(callable: Callable): string {
    return `${callable.name}(${callable.parameters.map((parameter) => parameter.type || parameter.name).join(', ')})${callable.returnType && !EMPTY_RETURN.test(callable.returnType) ? ` → ${callable.returnType}` : ''}`;
  }

  private signatures(type: TypeDeclaration, count = 3): string {
    return this.own(type)
      .slice(0, count)
      .map((callable) => `\`${this.signatureOf(callable)}\``)
      .join(', ');
  }

  private role(text: string, type: TypeDeclaration, callable?: Callable): PatternRole {
    return {
      role: text,
      typeId: type.id,
      name: callable ? `${type.name}.${callable.name}` : type.name,
      loc: { file: type.file, line: callable?.line ?? type.line },
    };
  }

  private names(types: TypeDeclaration[], count = 4): string {
    return (
      types
        .slice(0, count)
        .map((type) => `\`${type.name}\``)
        .join(', ') + (types.length > count ? ` (+${types.length - count})` : '')
    );
  }

  private implVerb(type: TypeDeclaration): 'implémenter le trait' | 'implémenter' | 'étendre' {
    return type.kind === 'trait'
      ? 'implémenter le trait'
      : type.kind === 'interface'
        ? 'implémenter'
        : 'étendre';
  }

  private emit(
    pattern: PatternName,
    subject: Pick<TypeDeclaration, 'name' | 'project'> & { id?: string },
    sure: number,
    roles: PatternRole[],
    evidence: string[],
    usage: string[],
    variant?: string,
    more: Pick<PatternInstance, 'missing' | 'relations'> = {},
  ): void {
    const score = more.missing?.length ? Math.min(sure, MAX_INCOMPLETE_SCORE) : sure;

    if (score < MIN_SCORE) return;
    const seen = new Set<string>();

    const otherRoles = roles.filter((role) => {
      const key = role.role + role.name;

      return !seen.has(key) && seen.add(key);
    });

    const sites = this.findUsageSites(otherRoles, subject);

    const otherScore = Math.min(score, MAX_SCORE);

    this.out.push({
      key: `${pattern}|${subject.project}|${subject.name}`,
      pattern,
      variant,
      project: subject.project,
      subject: subject.name,
      score: Math.round(otherScore * 100) / 100,
      confidence: confidenceOf(otherScore),
      roles: otherRoles,
      evidence,
      usage,
      ...lacking(pattern, otherScore, more.missing),
      ...(more.relations ? { relations: more.relations } : {}),
      usageSites: sites.slice(0, SHOWN.lots),
    });
  }

  private findUsageSites(
    roles: PatternRole[],
    subject: Pick<TypeDeclaration, 'name' | 'project'> & { id?: string },
  ): (SourceLocation & { what: string })[] {
    const inside = new Set(roles.map((role) => role.typeId));
    const sites: PatternInstance['usageSites'] = [];

    for (const id of new Set(roles.map((role) => role.typeId).filter(Boolean) as string[]))
      for (const creation of this.creations.get(id) ?? [])
        if (!creation.owner || !inside.has(creation.owner))
          sites.push({ file: creation.file, line: creation.line, what: creation.what });

    for (const edge of this.edges)
      if (edge.to === subject.id && !inside.has(edge.from)) {
        const from = this.index.byId.get(edge.from)!;

        if (!sites.some((site) => site.file === from.file))
          sites.push({
            file: from.file,
            line: from.line,
            what: `${from.name} ${edge.kind === 'holds' ? 'détient' : edge.kind === 'creates' ? 'crée' : 'utilise'} ${subject.name}`,
          });
      }

    return sites;
  }

  private take(pattern: PatternName, ...types: TypeDeclaration[]): void {
    types.forEach((type) => this.taken.has(type.id) || this.taken.set(type.id, pattern));
  }

  // ================================================================ Enveloppes : Composite, Chaîne, Decorator, Proxy

  /** Ce que l'enveloppe ajoute : sans contrôle, transmettre ne suffit pas à faire un Proxy. */
  private controls(
    type: TypeDeclaration,
    delegated: Callable[],
    field: string,
    hint: string | undefined,
    creates: boolean,
  ): string | undefined {
    if (
      this.fieldsOf(type).some(
        (field) =>
          KEYED.test(field.field.type) &&
          delegated.some((callable) => this.callsOn(callable, type, field.field.name).length),
      )
    )
      return 'cache';
    if (hint)
      return CACHE_HINT.test(hint)
        ? 'cache'
        : LAZY_HINT.test(hint)
          ? 'chargement à la demande'
          : REMOTE_HINT.test(hint)
            ? 'accès distant'
            : 'droits';
    if (creates) return 'chargement à la demande';

    return delegated.some(
      (callable) =>
        callable.flows.some((flow) => flow.kind === 'si') && this.callsOn(callable, type, field).length,
    )
      ? 'condition avant de transmettre'
      : undefined;
  }

  private chain(type: TypeDeclaration, holder: TypeDeclaration, field: string, callable: Callable): void {
    if (
      this.out.some(
        (pattern) =>
          pattern.pattern === 'Chain of Responsibility' &&
          pattern.subject === type.name &&
          pattern.project === type.project,
      )
    )
      return;
    const types = this.concrete(type);

    const setter = [...type.methods, ...holder.methods].find(
      (otherCallable) =>
        otherCallable.kind === 'method' &&
        otherCallable.name !== callable.name &&
        otherCallable.parameters.some((parameter) => this.index.typeIn(parameter.type, holder) === type),
    );

    this.emit(
      'Chain of Responsibility',
      type,
      START.strong + (types.length > 1 ? CLUE.solid : 0),
      [
        this.role('Traitant', type),
        ...(holder !== type
          ? [this.role(holder.isAbstract ? 'Traitant de base' : 'Traitant concret', holder)]
          : []),
        ...types.filter((type) => type !== holder).map((type) => this.role('Traitant concret', type)),
      ],
      [`\`${holder.name}.${field}\` : maillon suivant`, `\`${callable.name}()\` transmet au suivant`],
      [
        setter
          ? `Chaîner avec \`${setter.name}(suivant)\`, puis appeler \`${callable.name}(…)\` sur le premier maillon.`
          : `Fournir le maillon suivant à la construction, puis appeler \`${callable.name}(…)\` sur le premier.`,
        `Nouveau maillon : ${this.implVerb(type)} \`${type.name}\`.`,
      ],
    );

    this.take('Chain of Responsibility', type, holder, ...types);
  }

  // ================================================================ Fabriques

  private makes(type: TypeDeclaration, callable: Callable): TypeDeclaration | undefined {
    const otherType = this.index.typeIn(callable.returnType, type);

    return otherType && otherType !== type && otherType.isAbstract && !this.taken.has(callable.returnType!)
      ? otherType
      : undefined;
  }
}

function findAccess(type: TypeDeclaration, fields: Field[]): Callable | undefined {
  return (
    type.methods.find(
      (callable) =>
        callable.isStatic &&
        head(callable.returnType ?? '') === type.name &&
        new RegExp(`\\b${fields[0].name.replace('#', '')}\\b`).test(callable.body),
    ) ??
    // Variante « holder » : l'accès passe par une classe interne.
    undefined
  );
}
