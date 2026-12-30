import type { PatternName } from './catalog.ts';
import type {
  Call,
  Field,
  Fn,
  Loc,
  PatternInstance,
  PatternRole,
  TypeDecl,
  TypeEdge,
  FileFacts,
} from '../model.ts';
import { head, idents, type Index } from '../analysis/index.ts';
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

interface RField {
  f: Field;
  type?: TypeDecl;
  many: boolean;
}
interface Origin {
  field?: string;
  param?: string;
  each: boolean;
}

export function detectPatterns(ix: Index, edges: TypeEdge[]): PatternInstance[] {
  return new PatternDetector(ix, edges).run();
}

interface EmitCompositeInput {
  s: TypeDecl;
  d: TypeDecl;
  kidsField: RField;
  rec: Fn[];
  add: Fn | undefined;
}

interface EmitObserverInput {
  s: TypeDecl;
  evt: boolean;
  obs: TypeDecl[];
  o: TypeDecl | undefined;
  notif: Fn[];
  f: RField;
  adders: Fn[];
  off: Fn | undefined;
  cb: boolean;
}

interface DetectAbstractFactoryInput {
  subs: TypeDecl[];
  t: TypeDecl;
  products: TypeDecl[];
  conc: TypeDecl[];
  slots: { m: Fn; p: TypeDecl | undefined; by: TypeDecl[] }[];
}

interface EmitAbstractFactoryInput {
  subs: TypeDecl[];
  t: TypeDecl;
  chooser: { file: FileFacts; fn: Fn; type?: TypeDecl } | undefined;
  products: TypeDecl[];
  conc: TypeDecl[];
  slots: { m: Fn; p: TypeDecl | undefined; by: TypeDecl[] }[];
}

interface EmitAlternativesInput {
  s: TypeDecl;
  ctx: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean }[];
  impl: TypeDecl[];
  objects: Variant[];
  users: User[];
}

interface EmitStrategyInput {
  ctx: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean }[];
  users: User[];
  objects: Variant[];
  s: TypeDecl;
  algo: boolean;
  real: (TypeDecl | Variant)[];
  impl: TypeDecl[];
  reg: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean } | undefined;
}

interface StrategyDetailsInput {
  real: (TypeDecl | Variant)[];
  impl: TypeDecl[];
  mixed: number | boolean;
  uses: PatternRole[];
  s: TypeDecl;
  objects: Variant[];
}

interface EmitAdapterInput {
  target: TypeDecl;
  a: TypeDecl;
  cand: { f: RField; ms: Fn[]; renamed: boolean }[];
  named: boolean;
  ext: boolean;
  thin: boolean;
}

class PatternDetector {
  private readonly ix: Index;
  private readonly edges: TypeEdge[];
  private readonly out: PatternInstance[] = [];
  private readonly shapes: Shapes;
  /** Types déjà expliqués par un pattern plus spécifique (évite de tout appeler Strategy). */
  private readonly taken = new Map<string, string>();
  private readonly types: TypeDecl[];
  private readonly creations = new Map<string, (Loc & { what: string; owner?: string })[]>();
  private readonly fieldCache = new Map<string, RField[]>();
  private readonly wrap = new Map<
    TypeDecl,
    { deco: TypeDecl[]; proxy: { t: TypeDecl; why: string; control?: string }[]; ev: string[] }
  >();
  private readonly PRIM = VALUE_TYPE;

  constructor(ix: Index, edges: TypeEdge[]) {
    this.ix = ix;
    this.edges = edges;
    this.shapes = new Shapes(this.ix);
    this.types = this.ix.types.filter((t) => t.kind !== 'alias' || t.methods.length);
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

    for (const p of this.out) {
      const k = `${p.key}|${p.variant ?? ''}`;

      if (!best.has(k) || best.get(k)!.score < p.score) best.set(k, p);
    }

    return [...best.values()].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  }

  private collectCreations(): void {
    for (const u of this.ix.units())
      for (const c of this.ix.creates(u.fn, u.file.path))
        (this.creations.get(c.type.id) ?? this.creations.set(c.type.id, []).get(c.type.id)!).push({
          file: u.file.path,
          line: c.line,
          owner: u.type?.id,
          what: `${u.type ? `${u.type.name}.` : ''}${u.fn.name === '<init>' ? 'initialisation' : u.fn.name} crée ${c.type.name}`,
        });
  }

  private detectSingletons(): void {
    // ================================================================ Création

    for (const t of this.types) {
      if (
        t.kind === 'enum' &&
        t.lang === 'java' &&
        t.variants.length === 1 &&
        INSTANCE_CONSTANT.test(t.variants[0])
      )
        this.emit(
          'Singleton',
          t,
          START.certain,
          [this.role('Singleton', t)],
          ['enum à constante unique INSTANCE'],
          [`Accès : \`${t.name}.${t.variants[0]}\`.`],
          'enum',
        );
      this.emitStaticSingleton(t);
    }
  }

  private emitStaticSingleton(t: TypeDecl): void {
    const st = t.fields.filter((f) => f.isStatic && head(f.type) === t.name);

    if (t.kind !== 'class' || st.length !== 1) return;
    const ctors = t.methods.filter((m) => m.kind === 'constructor' && m.name !== '<init>');
    const locked = ctors.length > 0 && ctors.every((c) => c.visibility === 'private');

    const access = findAccess(t, st);

    if (!access && !(st[0].visibility === 'public' && st[0].readonly)) return;
    const lazy = access && LAZY_INITIALIZATION.test(access.body);

    const sync =
      t.lang !== 'java' ||
      !lazy ||
      SYNCHRONIZED_OR_VOLATILE.test(access!.body + st[0].type) ||
      SYNCHRONIZED.test(access!.body);

    this.emit(
      'Singleton',
      t,
      (locked ? START.solid : START.unlockedSingleton) + (access ? CLUE.strong : CLUE.light),
      [this.role('Singleton', t), ...(access ? [this.role("point d'accès", t, access)] : [])],
      [
        `champ statique \`${st[0].name}\` de type ${t.name}`,
        ...(locked
          ? ['constructeur privé']
          : ['constructeur non privé : rien n’empêche une seconde instance']),
        ...(lazy ? ['initialisation paresseuse'] : []),
      ],
      [
        `Accès : \`${t.name}.${access ? `${access.name}()` : st[0].name}\`.`,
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
    for (const t of this.types.filter((x) => x.lang === 'java' && x.kind === 'class')) {
      const holder = this.ix.byPath
        .get(t.file)!
        .types.find(
          (h) =>
            h !== t &&
            h.line > t.line &&
            h.endLine < t.endLine &&
            h.fields.some((f) => f.isStatic && head(f.type) === t.name),
        );

      const acc = holder && t.methods.find((m) => m.isStatic && m.body.includes(`${holder.name}.`));

      if (holder && acc)
        this.emit(
          'Singleton',
          t,
          START.sure,
          [this.role('Singleton', t), this.role('holder', holder), this.role("point d'accès", t, acc)],
          ['instance portée par une classe interne chargée à la demande'],
          [`Accès : \`${t.name}.${acc.name}()\`. Paresseux et sûr entre threads.`],
          'holder',
        );
    }
  }

  private detectRustSingletons(): void {
    for (const f of this.ix.files.filter((x) => x.lang === 'rust'))
      for (const s of f.statics) {
        const m = RUST_LAZY_CELL.exec(s.type);
        const t = m && this.ix.typeIn(m[2], { file: f.path });

        if (t)
          this.emit(
            'Singleton',
            t,
            START.strong,
            [
              this.role('Singleton', t),
              { role: "point d'accès", name: s.name, loc: { file: f.path, line: s.line } },
            ],
            [`static \`${s.name}: ${s.type}\``],
            [
              `Accès par le static \`${s.name}\`. Le constructeur reste appelable ailleurs : l’unicité est une convention.`,
            ],
            m![1],
          );
      }
  }

  private detectBuilders(): void {
    for (const t of this.types) {
      this.detectBuilder(t);
    }
  }

  private detectBuilder(t: TypeDecl): void {
    if (t.kind === 'interface' && t.lang === 'typescript') return;

    this.detectGeneratedBuilder(t);

    const fluent = this.own(t).filter((m) => {
      const r = head(m.ret ?? '');

      return (
        m.params.length > 0 &&
        (r === t.name || m.ret === 'this' || (t.lang === 'typescript' && !m.ret && RETURNS_THIS.test(m.body)))
      );
    });

    const make = this.own(t).filter(
      (m) =>
        BUILD_METHOD.test(m.name) &&
        !fluent.includes(m) &&
        !NO_RETURN.test(m.ret ?? (t.lang === 'typescript' ? '?' : '')),
    );

    if (fluent.length < 2 || !make.length) return;
    this.emitBuilder(t, make, fluent);

    this.take('Builder', t);
  }

  private emitBuilder(t: TypeDecl, make: Fn[], fluent: Fn[]): void {
    const named = BUILDER_NAME.test(t.name);
    const product = this.ix.typeIn(make[0].ret, t) ?? this.ix.creates(make[0], t.file).map((c) => c.type)[0];
    const checks = VALIDATION.test(make[0].body + (make[0].ret ?? ''));

    this.emit(
      'Builder',
      t,
      START.likely + (named ? CLUE.heavy : 0) + (product ? CLUE.faint : 0),
      [
        this.role('Builder', t),
        ...(product && product !== t ? [this.role('Produit', product)] : []),
        this.role('construction', t, make[0]),
      ],
      [
        `${fluent.length} étapes fluides (${fluent
          .slice(0, SHOWN.some)
          .map((m) => m.name)
          .join(', ')})`,
        `méthode terminale \`${this.sig(make[0])}\``,
      ],
      [
        `Enchaîner ${fluent
          .slice(0, SHOWN.few)
          .map((m) => `\`.${m.name}(…)\``)
          .join('')} puis \`.${make[0].name}()\`.`,
        checks
          ? '`' + make[0].name + '()` valide les champs et peut échouer.'
          : 'Aucune validation visible dans `' + make[0].name + '()` : un champ oublié passera inaperçu.',
      ],
    );
  }

  private detectGeneratedBuilder(t: TypeDecl): void {
    const lombok = t.annotations.find(
      (a) =>
        a.name === 'Builder' ||
        a.name === 'SuperBuilder' ||
        (a.name === 'derive' && BUILDER_WORD.test(a.text)),
    );

    if (lombok)
      this.emit(
        'Builder',
        t,
        START.sure,
        [this.role('Produit', t)],
        [`généré par \`${lombok.text}\``],
        [`\`${t.name}.builder()…build()\`.`],
        'généré',
      );
  }

  private detectPrototypes(): void {
    for (const t of this.types) {
      const cl = this.own(t).find((m) => CLONE_METHOD.test(m.name) && m.params.length === 0);

      if (!cl) continue;
      const cloneable = t.implements.some((i) => CLONEABLE.test(head(i)));
      const subs = this.ix.allSubs(t).filter((s) => this.own(s).some((m) => m.name === cl.name));

      if (this.supers(t).some((s) => this.own(s).some((m) => m.name === cl.name))) continue;
      if (!cloneable && !(t.isAbstract && subs.length)) continue;

      this.emit(
        'Prototype',
        t,
        START.likely + (subs.length ? CLUE.strong : 0),
        [this.role('Prototype', t), ...subs.map((s) => this.role('Prototype concret', s))],
        [`\`${this.sig(cl)}\` renvoie une copie`, ...(cloneable ? ['implémente Cloneable'] : [])],
        [`Copier avec \`.${cl.name}()\` plutôt que de reconstruire.`],
      );

      this.take('Prototype', t);
    }
  }

  private detectIterators(): void {
    // ================================================================ Comportements à signature forte

    const iters: { t: TypeDecl; r: string; ev: string; use: string }[] = [];

    this.collectIterables(iters);

    // Une bibliothèque en contient des dizaines : une seule fiche par module au-delà de deux.
    for (const project of new Set(iters.map((i) => i.t.project))) {
      const g = iters.filter((i) => i.t.project === project);

      if (g.length > 2)
        this.emit(
          'Iterator',
          g[0].t,
          START.sure,
          g.map((i) => this.role(i.r, i.t)),
          [`${g.length} types parcourables`, ...g.slice(0, SHOWN.few).map((i) => i.ev)],
          [g[0].use],
          `${g.length} types`,
        );
      else for (const i of g) this.emit('Iterator', i.t, START.sure, [this.role(i.r, i.t)], [i.ev], [i.use]);
    }
  }

  private collectIterables(iters: { t: TypeDecl; r: string; ev: string; use: string }[]): void {
    for (const t of this.types) {
      const it = [...t.implements, ...t.extends].find((i) => ITERATOR_TYPE.test(head(i)));

      const sym = t.methods.find((m) => ITERATOR_SYMBOL.test(m.name));

      if (!it && !sym) continue;
      if (it && head(it) === 'Stream' && t.lang !== 'rust') continue;
      const item = it ? TYPE_ARGUMENT.exec(it)?.[1] : undefined;

      iters.push({
        t,
        r: ITERABLE_TYPE.test(it ?? '') || sym ? 'Agrégat' : 'Itérateur',
        ev: it ? `\`${t.name}\` implémente \`${it}\`` : `\`${t.name}\` définit [Symbol.iterator]`,
        use:
          t.lang === 'java'
            ? `\`for (${item ?? 'var'} x : …)\`.`
            : t.lang === 'rust'
              ? '`for x in …` et adaptateurs (map, filter…).'
              : '`for (const x of …)` ou `[...x]`.',
      });

      this.take('Iterator', t);
    }
  }

  private detectVisitors(): void {
    for (const v of this.types.filter((t) => t.isAbstract || this.ix.subs(t).length)) {
      this.detectVisitor(v);
    }
  }

  private detectVisitor(v: TypeDecl): void {
    const visits = this.pub(v).filter((m) => VISIT_METHOD.test(m.name) && m.params.length > 0);

    if (visits.length < 2) return;

    const elements = this.types.filter(
      (t) =>
        t !== v &&
        this.pub(t).some(
          (m) => ACCEPT_METHOD.test(m.name) && m.params.some((p) => this.ix.typeIn(p.type, t) === v),
        ),
    );

    const conc = elements.filter((e) => !e.isAbstract);

    if (!conc.length) return;
    const root = elements.find((e) => e.isAbstract);
    const vs = this.concrete(v);

    this.emit(
      'Visitor',
      v,
      START.strong + (vs.length ? CLUE.solid : 0),
      [
        this.role('Visiteur', v),
        ...vs.map((x) => this.role('Visiteur concret', x)),
        ...(root ? [this.role('Élément', root)] : []),
        ...conc.map((x) => this.role('Élément concret', x)),
      ],
      [
        `${visits.length} méthodes visit* (${visits
          .slice(0, SHOWN.few)
          .map((m) => m.name)
          .join(', ')})`,
        `double dispatch par accept() dans ${this.names(conc)}`,
      ],
      [
        `Nouvelle opération : ${this.implVerb(v)} \`${v.name}\`, puis \`element.accept(visiteur)\`.`,
        `Nouvel élément : ajouter une méthode à \`${v.name}\` et l’implémenter dans ${vs.length} visiteur(s).`,
      ],
    );

    this.take('Visitor', v, ...elements, ...vs);
  }

  private detectInterpreters(): void {
    for (const t of this.types.filter((x) => x.isAbstract)) {
      const m = this.pub(t).find((x) => INTERPRET_METHOD.test(x.name));

      if (!m) continue;
      const subs = this.concrete(t);

      const non = subs.filter((s) =>
        this.fieldsOf(s).some(
          (f) =>
            f.type === t &&
            s.methods.some(
              (x) => x.name === m.name && this.callsOn(x, s, f.f.name).some((c) => c.name === m.name),
            ),
        ),
      );

      if (!non.length || non.length === subs.length) continue;

      this.emit(
        'Interpreter',
        t,
        START.clear,
        [
          this.role('Expression', t),
          ...non.map((s) => this.role('Expression composée', s)),
          ...subs.filter((s) => !non.includes(s)).map((s) => this.role('Expression terminale', s)),
        ],
        [`\`${m.name}()\` récursif dans ${this.names(non)}`],
        [
          `Assembler l’arbre d’expressions puis appeler \`${m.name}(…)\` à la racine.`,
          `Nouvelle règle : ${this.implVerb(t)} \`${t.name}\`.`,
        ],
      );

      this.take('Interpreter', t, ...subs);
    }
  }

  private detectWrappers(): void {
    for (const d of this.types) {
      for (const s of this.supers(d)) {
        this.detectWrapper(s, d);
      }
    }
  }

  private detectWrapper(s: TypeDecl, d: TypeDecl): void {
    if (!this.own(s).length || this.taken.get(s.id) === 'Interpreter') return;

    const same = this.fieldsOf(d).filter(
      (x) => x.type && (x.type === s || (this.ix.isSub(x.type, s) && x.type !== d)),
    );

    if (!same.length) return;
    // Composite : collection d'enfants du même type
    const kidsField = same.find((x) => x.many && x.type === s);

    if (kidsField) {
      this.detectComposite(d, s, kidsField);

      return;
    }

    const one = same.find((x) => !x.many);

    if (!one) return;

    const deleg = this.pub(d).filter(this.isDelegated(s, d, one));

    if (!deleg.length) return;

    if (NEXT_FIELD.test(one.f.name)) {
      this.chain(s, d, one.f.name, deleg[0]);

      return;
    }

    this.recordWrapper(s, d, one, deleg);
  }

  private recordWrapper(s: TypeDecl, d: TypeDecl, one: RField, deleg: Fn[]): void {
    const w = this.wrap.get(s) ?? this.wrap.set(s, { deco: [], proxy: [], ev: [] }).get(s)!;

    const creates = d.methods.some((m) =>
      this.ix
        .creates(m, d.file)
        .some((c) => c.type !== d && (c.type === one.type || this.ix.isSub(c.type, s))),
    );

    const hint = PROXY_NAME.exec(d.name)?.[1];

    if (hint || creates || (!one.type!.isAbstract && one.type !== s))
      w.proxy.push({
        t: d,
        control: this.controls(d, deleg, one.f.name, hint, creates),
        why: hint
          ? `nom « ${d.name} »`
          : creates
            ? 'instancie lui-même le sujet'
            : `cible le type concret ${one.type!.name}`,
      });
    else w.deco.push(d);
    w.ev.push(`\`${d.name}.${deleg[0].name}()\` délègue à \`${one.f.name}\` (${one.type!.name})`);
  }

  private detectComposite(d: TypeDecl, s: TypeDecl, kidsField: RField): void {
    const rec = this.pub(d).filter(
      (m) =>
        this.own(s).some((o) => o.name === m.name) &&
        this.callsOn(m, d, kidsField.f.name).some(
          (c) => c.name === m.name && this.origin(c.recv ?? '', m, d)?.each !== false,
        ),
    );

    const add = d.methods.find(
      (m) => m.kind === 'method' && m.params.some((p) => this.ix.typeIn(p.type, d) === s),
    );

    if (rec.length) {
      this.emitComposite({ s, d, kidsField, rec, add });
    }
  }

  private emitComposite({ s, d, kidsField, rec, add }: EmitCompositeInput): void {
    const leaves = this.concrete(s).filter((x) => x !== d);

    this.emit(
      'Composite',
      s,
      START.clear + (leaves.length ? CLUE.light : 0),
      [this.role('Composant', s), this.role('Composite', d), ...leaves.map((l) => this.role('Feuille', l))],
      [
        `\`${d.name}.${kidsField.f.name}\` : collection de ${s.name}`,
        `\`${rec[0].name}()\` délègue à chaque enfant`,
      ],
      [
        ...(add
          ? [`Composer l’arbre avec \`${d.name}.${add.name}(…)\`.`]
          : [`Fournir les enfants à la construction de \`${d.name}\`.`]),
        `Appeler \`${rec[0].name}()\` à la racine : feuille et groupe s’utilisent de la même façon.`,
      ],
    );

    this.take('Composite', s, d);
  }

  private isDelegated(s: TypeDecl, d: TypeDecl, one: RField): (m: Fn) => boolean {
    return (m) =>
      this.own(s).some((o) => o.name === m.name) &&
      this.callsOn(m, d, one.f.name).some((c) => c.name === m.name);
  }

  private reportWrappers(): void {
    for (const [s, w] of this.wrap) {
      const subjects = this.concrete(s).filter(
        (x) =>
          !w.deco.includes(x) && !w.proxy.some((p) => p.t === x) && !w.deco.some((d) => this.ix.isSub(x, d)),
      );

      if (w.deco.length) {
        this.reportDecorator(w, s, subjects);
      }

      if (w.proxy.length) {
        this.reportProxy(s, w, subjects);
      }
    }
  }

  private reportProxy(
    s: TypeDecl,
    w: { deco: TypeDecl[]; proxy: { t: TypeDecl; why: string; control?: string }[]; ev: string[] },
    subjects: TypeDecl[],
  ): void {
    this.emit(
      'Proxy',
      s,
      START.good + (w.proxy.some((p) => p.why.startsWith('nom')) ? CLUE.strong : 0),
      [
        this.role('Sujet', s),
        ...subjects.map((x) => this.role('Sujet réel', x)),
        ...w.proxy.map((p) => this.role('Proxy', p.t)),
      ],
      [...w.proxy.map((p) => `${p.t.name} : ${p.control ?? p.why}`), ...w.ev.slice(0, 2)],
      [
        `Injecter \`${w.proxy[0].t.name}\` partout où \`${s.name}\` est attendu.`,
        'Le contrôle (cache, droits, chargement) est invisible pour l’appelant.',
      ],
      w.proxy.some((p) => p.control === 'cache') ? 'cache' : undefined,
      w.proxy.some((p) => p.control)
        ? {}
        : {
            missing: [
              `Un contrôle ajouté (droits, cache, chargement à la demande) : ${this.names(w.proxy.map((p) => p.t))} ne fait que transmettre.`,
            ],
          },
    );

    this.take('Proxy', s, ...w.proxy.map((p) => p.t));
  }

  private reportDecorator(
    w: { deco: TypeDecl[]; proxy: { t: TypeDecl; why: string; control?: string }[]; ev: string[] },
    s: TypeDecl,
    subjects: TypeDecl[],
  ): void {
    const all = [...new Set(w.deco.flatMap((d) => [d, ...this.ix.allSubs(d)]))];

    this.emit(
      'Decorator',
      s,
      START.solid +
        (subjects.length ? CLUE.light : 0) +
        (all.length > 1 || all.some((d) => DECORATOR_NAME.test(d.name)) ? CLUE.light : 0),
      [
        this.role('Composant', s),
        ...subjects.map((x) => this.role('Composant concret', x)),
        ...all.map((d) => this.role(d.isAbstract ? 'Décorateur abstrait' : 'Décorateur', d)),
      ],
      w.ev.slice(0, SHOWN.some),
      [
        `Envelopper à la construction : \`${all.find((d) => !d.isAbstract)?.name ?? all[0].name}(${subjects[0]?.name ?? s.name})\` ; le résultat reste un \`${s.name}\`.`,
        `Nouveau décorateur : ${this.implVerb(s)} \`${s.name}\`, garder une référence et déléguer ${this.sigs(s, 2)}.`,
      ],
    );

    this.take('Decorator', s, ...all);
  }

  /** Variante classique : le champ « suivant » est dans la classe abstraite elle-même. */
  private detectAbstractChains(): void {
    // Variante classique : le champ « suivant » est dans la classe abstraite elle-même.
    for (const s of this.types.filter((t) => this.ix.subs(t).length)) {
      const nf = this.fieldsOf(s).find((f) => f.type === s && !f.many);

      if (!nf || this.taken.has(s.id)) continue;

      const m = [s, ...this.ix.allSubs(s)]
        .flatMap((x) => this.pub(x).map((fn) => ({ x, fn })))
        .find(
          ({ x, fn }) =>
            this.callsOn(fn, x, nf.f.name).some((c) => this.own(s).some((o) => o.name === c.name)) ||
            (x !== s &&
              fn.calls.some((c) => c.recv === 'super' && c.name === fn.name) &&
              this.pub(s).some((b) => b.name === fn.name && this.callsOn(b, s, nf.f.name).length)),
        );

      if (m && (SUCCESSOR_NAME.test(nf.f.name) || this.pub(s).some((x) => SET_NEXT_METHOD.test(x.name))))
        this.chain(s, s, nf.f.name, m.fn);
    }
  }

  private detectCommands(): void {
    // ================================================================ Command, Observer, Memento, Mediator

    for (const t of this.types.filter(
      (x) => x.isAbstract && this.own(x).length > 0 && this.own(x).length <= MAX_COMPONENT_METHODS,
    )) {
      this.detectCommand(t);
    }
  }

  private detectCommand(t: TypeDecl): void {
    const ex = this.own(t).find((m) => COMMAND_METHOD.test(m.name));

    if (!ex || this.taken.has(t.id)) return;
    const undo = this.own(t).some((m) => UNDO_METHOD.test(m.name));
    const named = COMMAND_NAME.test(t.name);
    const cs = this.concrete(t);

    if (!cs.length || !(undo || (named && ex.params.length <= 1))) return;

    const inv = this.types.filter(
      (x) =>
        x !== t &&
        !cs.includes(x) &&
        (this.fieldsOf(x).some((f) => f.type === t) ||
          x.methods.some((m) => m.params.some((p) => this.ix.typeIn(p.type, x) === t))),
    );

    const caller = inv.filter((x) =>
      x.methods.some((m) => m.calls.some((c) => c.name === ex.name || UNDO_WORD.test(c.name))),
    );

    if (!caller.length && !undo) return;

    this.emit(
      'Command',
      t,
      START.possible + (undo ? CLUE.strong : 0) + (named ? CLUE.light : 0) + (cs.length > 1 ? CLUE.small : 0),
      [
        this.role('Commande', t),
        ...cs.map((c) => this.role('Commande concrète', c)),
        ...caller.map((c) => this.role('Invocateur', c)),
      ],
      [
        `\`${this.sig(ex)}\` implémenté par ${this.names(cs)}`,
        ...(undo ? ['annulation prise en charge'] : []),
      ],
      [
        `Nouvelle action : ${this.implVerb(t)} \`${t.name}\` (${this.sigs(t)}).`,
        ...(caller[0] ? [`La soumettre à \`${caller[0].name}\`.`] : []),
      ],
      undo ? 'avec annulation' : undefined,
    );

    this.take('Command', t, ...cs);
  }

  private detectObservers(): void {
    for (const s of this.types) {
      for (const f of this.fieldsOf(s)) {
        if (!f.many) continue;
        const o = f.type;

        // `List<Listener>` où Listener est une interface du dépôt : des objets, pas des fonctions.
        const cb =
          ((!o || o.kind === 'alias') && CALLBACK.test(f.f.type)) ||
          (o?.kind === 'alias' && CALLBACK.test(o.fields[0]?.type ?? ''));

        if (
          o
            ? o === s ||
              this.ix.isSub(s, o) ||
              ['Command', 'Composite'].includes(this.taken.get(o.id) ?? '') ||
              !(o.isAbstract || cb)
            : !cb
        )
          continue;

        const { adders, notif } = this.findSubscriptions(s, f, o, cb);

        if (!adders.length || !notif.length) continue;

        const off =
          s.methods.find((m) => REMOVE_METHOD.test(m.name)) ??
          (RETURNS_FUNCTION.test(adders[0].body) ? adders[0] : undefined);

        const obs = o && !cb ? this.concrete(o) : [];

        const evt =
          OBSERVER_NAME.test((o?.name ?? '') + f.f.name + f.f.type) ||
          NOTIFY_METHOD.test(notif[0].name) ||
          SUBSCRIBE_METHOD.test(adders[0].name);

        this.emitObserver({ s, evt, obs, o, notif, f, adders, off, cb });

        if (o) this.take('Observer', o, ...obs);
        break;
      }

      if (s.lang === 'typescript' && s.extends.some((e) => EVENT_EMITTER.test(head(e)))) {
        this.detectEventEmitter(s);
      }
    }
  }

  private emitObserver({ s, evt, obs, o, notif, f, adders, off, cb }: EmitObserverInput): void {
    this.emit(
      'Observer',
      s,
      START.possible + (evt ? CLUE.heavy : 0) + (obs.length ? CLUE.light : 0),
      [
        this.role('Sujet', s),
        ...(o ? [this.role('Observateur', o)] : []),
        ...obs.map((x) => this.role('Observateur concret', x)),
        this.role('notification', s, notif[0]),
      ],
      [
        `\`${s.name}.${f.f.name}\` conserve les abonnés`,
        `\`${notif[0].name}()\` les parcourt et les appelle`,
      ],
      [
        `S’abonner avec \`${this.sig(adders[0])}\` ; déclenché par \`${notif[0].name}()\`.`,
        off
          ? `Se désabonner avec \`${off.name}()\`${off === adders[0] ? ' (fonction renvoyée)' : ''}.`
          : 'Aucun désabonnement trouvé : risque de fuite si les abonnés ont une durée de vie plus courte.',
      ],
      cb ? 'callbacks' : undefined,
    );
  }

  private findSubscriptions(s: TypeDecl, f: RField, o: TypeDecl | undefined, cb: boolean) {
    const adders = s.methods.filter(
      (m) =>
        (m.kind === 'method' &&
          m.params.length &&
          this.callsOn(m, s, f.f.name).some((c) => ADD_METHOD.test(c.name))) ||
        m.assigns.some((a) => m.kind === 'method' && a.field === f.f.name && SPREAD.test(a.value)),
    );

    const notif = s.methods.filter(
      (m) =>
        m.kind === 'method' &&
        !adders.includes(m) &&
        this.callsOn(m, s, f.f.name, true).some((c) =>
          o && !cb
            ? this.own(o).some((x) => x.name === c.name)
            : !c.recv || CALLBACK_CALL.test(c.name) || OPENING_PARENTHESIS.test(c.recv ?? ''),
        ),
    );

    return { adders, notif };
  }

  private detectEventEmitter(s: TypeDecl): void {
    const ev = [
      ...new Set(
        s.methods.flatMap((m) =>
          m.calls.filter((c) => c.name === 'emit' && c.recv === 'this').map((c) => c.args[0]?.text ?? ''),
        ),
      ),
    ].filter(Boolean);

    if (ev.length)
      this.emit(
        'Observer',
        s,
        START.clear,
        [this.role('Sujet', s)],
        [`étend EventEmitter et émet ${ev.slice(0, SHOWN.handful).join(', ')}`],
        [`\`.on(${ev[0]}, callback)\` ; penser à \`.off(…)\`.`],
        'EventEmitter',
      );
  }

  /** Événements applicatifs Spring : l'événement relie émetteurs et écouteurs. */
  private detectSpringEvents(): void {
    // Événements applicatifs Spring : l'événement relie émetteurs et écouteurs.
    const heard = new Map<TypeDecl, { t: TypeDecl; m: Fn }[]>();

    for (const t of this.types.filter((x) => x.lang === 'java'))
      for (const m of t.methods)
        if (m.annotations.some((a) => EVENT_LISTENER_ANNOTATION.test(a.name))) {
          const e = this.ix.typeIn(m.params[0]?.type, t);

          if (e) (heard.get(e) ?? heard.set(e, []).get(e)!).push({ t, m });
        }

    for (const [e, ls] of heard) {
      const pubs = this.types.filter((t) =>
        t.methods.some(
          (m) =>
            m.calls.some((c) => c.name === 'publishEvent') &&
            this.ix.creates(m, t.file).some((c) => c.type === e),
        ),
      );

      this.emit(
        'Observer',
        e,
        START.clear,
        [
          this.role('Événement', e),
          ...pubs.map((p) => this.role('Émetteur', p)),
          ...ls.map((l) => this.role('Écouteur', l.t, l.m)),
        ],
        [`${ls.length} @EventListener sur ${e.name}`],
        [
          `Publier : \`applicationEventPublisher.publishEvent(new ${e.name}(…))\`.`,
          `Écouter : méthode \`@EventListener\` recevant \`${e.name}\`. Synchrone par défaut, dans la transaction de l’émetteur.`,
        ],
        'événements Spring',
      );
    }
  }

  private detectMementos(): void {
    for (const o of this.types) {
      if (!['class', 'struct'].includes(o.kind)) continue;

      const pairs = this.own(o).flatMap((s) => {
        const m = this.ix.typeIn(s.ret, o);

        if (!m || m === o || s.params.length || !this.ix.creates(s, o.file).some((c) => c.type === m))
          return [];

        const r = this.own(o).find(
          (x) =>
            x !== s &&
            x.params.length === 1 &&
            this.ix.typeIn(x.params[0].type, o) === m &&
            (x.assigns.length || RESTORE_METHOD.test(x.name)),
        );

        return r ? [{ s, r, m }] : [];
      });

      for (const { s, r, m } of pairs) {
        const hint = MEMENTO_NAME.test(m.name) || SAVE_METHOD.test(s.name) || ROLLBACK_METHOD.test(r.name);

        if (!hint) continue;
        const care = this.types.filter((t) => t !== o && this.fieldsOf(t).some((f) => f.type === m));

        this.emit(
          'Memento',
          o,
          START.solid + (care.length ? CLUE.solid : 0),
          [this.role('Créateur', o), this.role('Memento', m), ...care.map((c) => this.role('Gardien', c))],
          [`\`${s.name}()\` crée ${m.name}, \`${r.name}()\` le relit`],
          [`Sauver avec \`${s.name}()\`, restaurer avec \`${r.name}(…)\`.`],
        );

        this.take('Memento', m);
      }
    }
  }

  private detectMediators(): void {
    for (const m of this.types.filter((t) => !t.isAbstract && t.kind !== 'enum')) {
      this.detectMediator(m);
    }
  }

  private detectMediator(m: TypeDecl): void {
    if (this.taken.get(m.id)) return;
    const abs = [m, ...this.supers(m)];
    const knows = this.fieldsOf(m).filter((f) => f.type && f.type !== m && !abs.includes(f.type));

    const col = [...new Set(knows.flatMap((f) => [f.type!, ...this.ix.allSubs(f.type!)]))].filter((c) =>
      [c, ...this.supers(c)].some((x) => this.fieldsOf(x).some((f) => f.type && abs.includes(f.type))),
    );

    const back = col.filter((c) =>
      c.methods.some((x) =>
        [c, ...this.supers(c)].some((h) =>
          this.fieldsOf(h).some(
            (f) =>
              f.type &&
              abs.includes(f.type) &&
              this.callsOn(x, h === c ? c : { ...c, fields: [...c.fields, ...h.fields] }, f.f.name).length,
          ),
        ),
      ),
    );

    if (new Set(col.filter((c) => !c.isAbstract)).size < 2 || !back.length) return;
    if (!m.methods.some((x) => knows.some((f) => this.callsOn(x, m, f.f.name).length))) return;
    const itf = this.supers(m).find((s) => col.some((c) => this.fieldsOf(c).some((f) => f.type === s)));

    this.emit(
      'Mediator',
      m,
      START.mediator + (MEDIATOR_NAME.test(m.name) ? CLUE.heavy : 0) + (itf ? CLUE.light : 0),
      [
        ...(itf ? [this.role('Médiateur', itf)] : []),
        this.role('Médiateur concret', m),
        ...col.map((c) => this.role('Collègue', c)),
      ],
      [`${this.names(col)} passent par ${m.name} et réciproquement`],
      [
        `Un collègue s’adresse au médiateur, jamais à un autre collègue.`,
        `Nouveau collègue : l’enregistrer auprès de \`${m.name}\`.`,
      ],
    );

    this.take('Mediator', m, ...(itf ? [itf] : []), ...col);
  }

  private detectFactories(): void {
    for (const t of this.types.filter(
      (x) =>
        x.isAbstract && !['Builder', 'Prototype', 'Iterator', 'Visitor'].includes(this.taken.get(x.id) ?? ''),
    )) {
      this.detectFactory(t);
    }
  }

  private detectFactory(t: TypeDecl): void {
    const subs = this.concrete(t);

    const slots = this.pub(t)
      .filter((m) => m.isAbstract)
      .map((m) => {
        const p = this.makes(t, m);

        const by = subs.filter((s) =>
          this.pub(s).some(
            (x) =>
              x.name === m.name &&
              this.ix.creates(x, s.file).some((c) => !p || c.type === p || this.ix.isSub(c.type, p)),
          ),
        );

        return { m, p, by };
      })
      .filter((x) => x.p && x.by.length);

    if (!slots.length) return;
    const products = [...new Set(slots.map((s) => s.p!))];

    const conc = this.collectProducts(slots);

    if (products.length >= 2) {
      this.detectAbstractFactory({ subs, t, products, conc, slots });
    } else {
      this.emitFactoryMethod(t, slots, products, conc);
    }
  }

  private emitFactoryMethod(
    t: TypeDecl,
    slots: { m: Fn; p: TypeDecl | undefined; by: TypeDecl[] }[],
    products: TypeDecl[],
    conc: TypeDecl[],
  ): void {
    const uses = t.methods.find((m) => !m.isAbstract && m.calls.some((c) => c.name === slots[0].m.name));

    this.emit(
      'Factory Method',
      t,
      START.likely +
        (uses ? CLUE.strong : 0) +
        (slots[0].by.length > 1 ? CLUE.light : 0) +
        (CREATOR_NAME.test(t.name) ? CLUE.faint : 0),
      [
        this.role('Créateur', t),
        ...slots[0].by.map((s) => this.role('Créateur concret', s)),
        ...products.map((p) => this.role('Produit', p)),
        ...conc.map((p) => this.role('Produit concret', p)),
      ],
      [
        `\`${this.sig(slots[0].m)}\` redéfinie par ${this.names(slots[0].by)}`,
        ...(uses ? [`utilisée par \`${uses.name}()\``] : []),
      ],
      [
        `Nouveau produit : ${this.implVerb(products[0])} \`${products[0].name}\`, puis un créateur qui redéfinit \`${slots[0].m.name}()\`.`,
      ],
    );

    this.take('Factory Method', t, ...slots[0].by);
  }

  private collectProducts(slots: { m: Fn; p: TypeDecl | undefined; by: TypeDecl[] }[]): TypeDecl[] {
    const conc = [
      ...new Set(
        slots.flatMap((s) =>
          s.by.flatMap((b) =>
            b.methods
              .filter((x) => x.name === s.m.name)
              .flatMap((x) =>
                this.ix
                  .creates(x, b.file)
                  .map((c) => c.type)
                  .filter((c) => this.ix.isSub(c, s.p!)),
              ),
          ),
        ),
      ),
    ];

    return conc;
  }

  private detectAbstractFactory({ subs, t, products, conc, slots }: DetectAbstractFactoryInput): void {
    const chooser = [...this.ix.units()].find(
      (u) =>
        !subs.includes(u.type!) &&
        new Set(
          this.ix
            .creates(u.fn, u.file.path)
            .map((c) => c.type)
            .filter((c) => subs.includes(c)),
        ).size > 1,
    );

    this.emitAbstractFactory({ subs, t, chooser, products, conc, slots });

    this.take('Abstract Factory', t, ...subs);
  }

  private emitAbstractFactory({ subs, t, chooser, products, conc, slots }: EmitAbstractFactoryInput): void {
    const missing = this.missingFamilies(subs, t, chooser);

    this.emit(
      'Abstract Factory',
      t,
      START.strong + (subs.length > 1 ? CLUE.solid : 0),
      [
        this.role('Fabrique abstraite', t),
        ...subs.map((s) => this.role('Fabrique concrète', s)),
        ...products.map((p) => this.role('Produit abstrait', p)),
        ...conc.map((p) => this.role('Produit concret', p)),
        ...(chooser
          ? [
              {
                role: 'Choix de la famille',
                typeId: chooser.type?.id,
                name: chooser.type ? `${chooser.type.name}.${chooser.fn.name}` : chooser.fn.name,
                loc: { file: chooser.file.path, line: chooser.fn.line },
              },
            ]
          : []),
      ],
      [
        `${slots.length} méthodes de création : ${slots.map((s) => `${s.m.name}() → ${s.p!.name}`).join(', ')}`,
      ],
      [
        `Choisir une fabrique (${this.names(subs)}) au démarrage et l’injecter sous le type \`${t.name}\`.`,
        `Nouvelle famille : ${this.implVerb(t)} \`${t.name}\` et fournir ${products.length} produits.`,
      ],
      undefined,
      { missing },
    );
  }

  private missingFamilies(
    subs: TypeDecl[],
    t: TypeDecl,
    chooser: { file: FileFacts; fn: Fn; type?: TypeDecl } | undefined,
  ): string[] {
    const missing = [
      ...(subs.length < 2 ? [`Une deuxième famille : seule ${this.names(subs)} réalise \`${t.name}\`.`] : []),
      ...(chooser ? [] : ['L’endroit qui choisit la famille : aucun code vu ne crée l’une ou l’autre.']),
    ];

    return missing;
  }

  /** Fabrique paramétrée : une fonction choisit parmi plusieurs classes concrètes. */
  private detectParameterizedFactories(): void {
    // Fabrique paramétrée : une fonction choisit parmi plusieurs classes concrètes.
    const choosers: { name: string; fn: Fn; file: string; t?: TypeDecl }[] = [];

    for (const u of this.ix.units())
      if (u.fn.kind !== 'constructor' && u.fn.kind !== 'module' && u.fn.ret)
        choosers.push({
          name: u.type ? `${u.type.name}.${u.fn.name}` : u.fn.name,
          fn: u.fn,
          file: u.file.path,
          t: u.type,
        });

    for (const c of choosers) {
      this.detectParameterizedFactory(c);
    }
  }

  private detectParameterizedFactory(c: { name: string; fn: Fn; file: string; t?: TypeDecl }): void {
    const p = this.ix.typeIn(c.fn.ret, c.t ?? { file: c.file });

    if (
      !p?.isAbstract ||
      (c.t && ['Abstract Factory', 'Factory Method', 'Builder'].includes(this.taken.get(c.t.id) ?? ''))
    )
      return;

    const made = [
      ...new Set(
        this.ix
          .creates(c.fn, c.file)
          .map((x) => x.type)
          .filter((x) => this.ix.isSub(x, p)),
      ),
    ];

    if (made.length < 2 || !BRANCHING.test(c.fn.body)) return;

    const holder: PatternRole = {
      role: 'Fabrique',
      typeId: c.t?.id,
      name: c.name,
      loc: { file: c.file, line: c.fn.line },
    };

    this.emit(
      'Factory Method',
      p,
      START.strong + (FACTORY_CALL.test(c.name) ? CLUE.light : 0),
      [holder, this.role('Produit', p), ...made.map((m) => this.role('Produit concret', m))],
      [`\`${c.name}()\` choisit entre ${this.names(made)}`],
      [
        `Obtenir l’objet par \`${c.name}(${c.fn.params.map((x) => x.name).join(', ')})\`, jamais par \`new\`.`,
        `Nouvelle variante : ${this.implVerb(p)} \`${p.name}\` et ajouter un cas dans \`${c.name}\`.`,
      ],
      'fabrique paramétrée',
    );
  }

  /** La même idée que l'Abstract Factory, sans classes : des objets qui réunissent chacun une version de chaque pièce. */
  private detectObjectFamilies(): void {
    // La même idée sans classes : des objets qui réunissent chacun une version de chaque pièce.
    for (const k of this.shapes.kits()) {
      this.emitObjectFamily(k);
    }
  }

  private emitObjectFamily(k: Kit): void {
    const contracts = k.families[0].parts.map((p) => p.contract);
    const s = k.subject;

    this.emit(
      'Abstract Factory',
      s,
      START.clear,
      this.familyRoles(s, k, contracts),
      [
        `${k.families.length} familles (${k.families.map((f) => `\`${f.name}\``).join(', ')}) fournissent les mêmes ${contracts.length} pièces : ${this.names(contracts)}`,
        ...(k.chooser ? [`\`${k.chooser.name}()\` choisit la famille`] : []),
      ],
      [
        `Nouvelle famille : fournir ${this.names(contracts)}, puis l’ajouter à côté des autres.`,
        'Ne jamais mélanger les pièces de deux familles.',
      ],
      'objets',
      {
        ...(k.chooser ? {} : { missing: ['L’endroit qui choisit la famille.'] }),
        relations: [
          ...(k.chooser ? [{ from: k.chooser.name, to: s.name, kind: 'utilise' as const }] : []),
          ...k.families.flatMap((f) => [
            { from: f.name, to: s.name, kind: 'réalise' as const },
            ...f.parts.map((p) => ({ from: f.name, to: p.variant.name, kind: 'contient' as const })),
          ]),
          ...k.families.flatMap((f) =>
            f.parts.map((p) => ({ from: p.variant.name, to: p.contract.name, kind: 'réalise' as const })),
          ),
        ],
      },
    );

    this.take('Abstract Factory', ...contracts);
  }

  private familyRoles(
    s: { id?: string; name: string; project: string; loc: Loc },
    k: Kit,
    contracts: TypeDecl[],
  ): { role: string; name: string; loc: Loc }[] {
    return [
      { role: 'Famille abstraite', typeId: s.id, name: s.name, loc: s.loc },
      ...k.families.map((f) => ({ role: 'Famille', name: f.name, loc: f.loc })),
      ...contracts.map((c) => this.role('Pièce', c)),
      ...k.families.flatMap((f) =>
        f.parts.map((p) => ({
          role: 'Pièce concrète',
          typeId: p.variant.typeId,
          name: p.variant.name,
          loc: p.variant.loc,
        })),
      ),
      ...(k.chooser ? [{ role: 'Choix de la famille', ...k.chooser }] : []),
    ];
  }

  /** State, Bridge et Strategy : une abstraction qui a plusieurs réalisations, et ceux qui s'en servent. */
  private detectAlternatives(): void {
    // ================================================================ State / Strategy / Bridge

    for (const s of this.types.filter((x) => x.isAbstract || this.shapes.objectsOf(x).length > 1)) {
      this.detectAlternative(s);
    }
  }

  private detectAlternative(s: TypeDecl): void {
    const impl = this.concrete(s);
    const objects = this.shapes.objectsOf(s);
    const busy = this.taken.get(s.id);

    // Deux branches au moins : une chaîne d'héritage unique n'offre pas d'alternatives.
    if (
      impl.length + objects.length < 2 ||
      this.ix.subs(s).length + objects.length < 2 ||
      !this.own(s).length ||
      busy
    )
      return;
    const ctx = this.findContexts(s);

    const users = this.shapes.usersOf(s).filter((u) => !ctx.some((c) => c.t === u.type));

    if (!ctx.length && !users.length) return;

    const back = impl.filter((i) =>
      i.methods.some(
        (m) =>
          this.ix.typeIn(m.ret, i) === s ||
          this.ix.creates(m, i.file).some((c) => impl.includes(c.type)) ||
          m.params.some(
            (p) =>
              ctx.some((c) => this.ix.typeIn(p.type, i) === c.t) &&
              m.calls.some((c) => c.recv === p.name && TRANSITION_CALL.test(c.name)),
          ),
      ),
    );

    const st = ctx.find((c) => c.reassign && (back.length || STATE_NAME_OR_STATUS.test(s.name)));

    if (st) {
      this.emitState(st, s, back, impl);

      this.take('State', s, ...impl);

      return;
    }

    const br = ctx.find((c) => c.sub && c.f && !c.f.many && (c.t.isAbstract || c.t.kind === 'class'));

    if (br && this.ix.subs(br.t).length && !this.taken.has(br.t.id)) {
      this.emitBridge(br, s, impl);

      this.take('Bridge', s, br.t);

      return;
    }

    this.emitAlternatives({ s, ctx, impl, objects, users });
  }

  private emitAlternatives({ s, ctx, impl, objects, users }: EmitAlternativesInput): void {
    const algo = STRATEGY_NAME.test(s.name);

    const port = PORT_NAME.test(s.name);
    const reg = ctx.find((c) => c.f?.many);
    const real = [...impl.filter((i) => !isDouble(i)), ...objects];

    // Une seule vraie variante derrière un port : c'est un port, dit ailleurs. Rien à signaler ici.
    if (real.length < 2 && port) return;
    this.emitStrategy({ ctx, users, objects, s, algo, real, impl, reg });

    this.take('Strategy', s, ...impl);
  }

  private emitStrategy({ ctx, users, objects, s, algo, real, impl, reg }: EmitStrategyInput): void {
    const first = ctx[0] ? { name: ctx[0].t.name, method: ctx[0].call } : users[0];
    const mixed = objects.length || users.some((u) => !u.type);

    const uses = this.strategyUsers(ctx, users);

    this.emit(
      'Strategy',
      s,
      START.good +
        (algo ? CLUE.solid : 0) +
        (this.own(s).length <= 2 ? CLUE.faint : 0) +
        (real.length > 2 ? CLUE.faint : 0),
      [
        this.role('Stratégie', s),
        ...impl.map((i) => this.role(isDouble(i) ? 'Double de test' : 'Stratégie concrète', i)),
        ...objects.map((o): PatternRole => ({ role: 'Stratégie concrète', name: o.name, loc: o.loc })),
        ...uses,
      ],
      [
        `${real.length < 2 ? 'une seule vraie variante' : `${real.length} variantes interchangeables`}${objects.length ? `, dont ${objects.length} en objet${objects.length > 1 ? 's' : ''}` : ''}`,
        `\`${first.name}\` appelle \`${first.method}()\` via l’abstraction`,
      ],
      [
        `Nouvelle variante : ${this.implVerb(s)} \`${s.name}\` (${this.sigs(s)}).`,
        reg
          ? KEYED.test(reg.f!.f.type)
            ? `L’enregistrer dans \`${reg.t.name}.${reg.f!.f.name}\`, où se fait le choix par clé.`
            : `\`${reg.t.name}\` les parcourt toutes : l’ordre peut compter.`
          : `La fournir à \`${first.name}\`${ctx[0]?.f ? ' à la construction' : ''}.`,
      ],
      reg ? 'registre' : undefined,
      this.strategyDetails({ real, impl, mixed, uses, s, objects }),
    );
  }

  private strategyDetails({ real, impl, mixed, uses, s, objects }: StrategyDetailsInput) {
    return {
      ...(real.length < 2
        ? {
            missing: [
              `Une deuxième vraie variante : ${this.names(impl.filter(isDouble))} ne sert qu’aux tests.`,
            ],
          }
        : {}),
      ...(mixed
        ? {
            relations: [
              ...[...new Set(uses.map((u) => u.name))].map((from) => ({
                from,
                to: s.name,
                kind: 'utilise' as const,
              })),
              ...[...impl, ...objects].map((v) => ({ from: v.name, to: s.name, kind: 'réalise' as const })),
            ],
          }
        : {}),
    };
  }

  private strategyUsers(
    ctx: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean }[],
    users: User[],
  ): PatternRole[] {
    const uses = [
      ...ctx.map((c) => this.role('Contexte', c.t)),
      ...users.map((u): PatternRole => ({
        role: 'Contexte',
        typeId: u.type?.id,
        name: u.type?.name ?? u.name,
        loc: u.loc,
      })),
    ];

    return uses;
  }

  private findContexts(
    s: TypeDecl,
  ): { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean }[] {
    const ctx: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean }[] = [];

    for (const t of this.types) {
      if (t === s || this.ix.isSub(t, s)) continue;
      const f = this.fieldsOf(t).find((x) => x.type === s);

      if (f) {
        const all = [t, ...this.ix.allSubs(t)];

        const call =
          all
            .flatMap((x) => x.methods)
            .flatMap((m) => this.callsOn(m, { ...t }, f.f.name))
            .find((c) => this.own(s).some((o) => o.name === c.name)) ??
          // Map<Type, Strategy>.get(k).apply()
          t.methods
            .flatMap((m) => m.calls)
            .find((c) => this.own(s).some((o) => o.name === c.name) && f.many && c.recv?.includes(f.f.name));

        const reassign = t.methods.find(
          (m) => m.kind === 'method' && m.assigns.some((a) => a.field === f.f.name),
        );

        if (call) ctx.push({ t, f, call: call.name, reassign, sub: this.ix.subs(t).length > 0 });
      } else {
        const m = t.methods.find((x) =>
          x.params.some(
            (p) =>
              this.ix.typeIn(p.type, t) === s &&
              x.calls.some((c) => c.recv === p.name && this.own(s).some((o) => o.name === c.name)),
          ),
        );

        if (m) ctx.push({ t, call: m.name, sub: false });
      }
    }

    return ctx;
  }

  private emitBridge(
    br: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean },
    s: TypeDecl,
    impl: TypeDecl[],
  ): void {
    const ref = this.ix.allSubs(br.t);

    this.emit(
      'Bridge',
      br.t,
      START.possible + (ref.length > 1 ? CLUE.solid : 0) + (br.t.isAbstract ? CLUE.faint : 0),
      [
        this.role('Abstraction', br.t),
        ...ref.map((r) => this.role('Abstraction raffinée', r)),
        this.role('Implémentation', s),
        ...impl.map((i) => this.role('Implémentation concrète', i)),
      ],
      [`\`${br.t.name}.${br.f!.f.name}\` relie deux hiérarchies (${ref.length} × ${impl.length})`],
      [
        `Combiner librement une abstraction (${this.names(ref, 2)}) et une implémentation (${this.names(impl, 2)}).`,
      ],
    );
  }

  private emitState(
    st: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean },
    s: TypeDecl,
    back: TypeDecl[],
    impl: TypeDecl[],
  ): void {
    this.emit(
      'State',
      st.t,
      START.likely + (STATE_NAME.test(s.name) ? CLUE.strong : 0) + (back.length ? CLUE.light : 0),
      [this.role('Contexte', st.t), this.role('État', s), ...impl.map((i) => this.role('État concret', i))],
      [
        `\`${st.reassign!.name}()\` remplace \`${st.f!.f.name}\``,
        ...(back.length ? [`transitions décidées dans ${this.names(back)}`] : []),
      ],
      [
        `Appeler \`${st.t.name}\` : il délègue à l’état courant.`,
        `Nouvel état : ${this.implVerb(s)} \`${s.name}\` et revoir les transitions entrantes.`,
      ],
    );
  }

  private detectTemplateMethods(): void {
    // ================================================================ Template Method, Adapter, Facade, Flyweight

    for (const t of this.types.filter(
      (x) =>
        x.isAbstract &&
        (x.kind === 'class' || x.kind === 'trait' || (x.kind === 'interface' && x.lang === 'java')),
    )) {
      this.detectTemplateMethod(t);
    }
  }

  private detectTemplateMethod(t: TypeDecl): void {
    const hooks = new Set(t.methods.filter((m) => m.isAbstract && m.kind === 'method').map((m) => m.name));
    const factory = this.taken.get(t.id) === 'Factory Method';

    const tpl = t.methods
      .map((m) => ({
        m,
        h: [
          ...new Set(
            m.isAbstract || m.kind !== 'method'
              ? []
              : m.calls
                  .filter((c) => (!c.recv || SELF_WORD.test(c.recv)) && hooks.has(c.name))
                  .map((c) => c.name),
          ),
        ],
      }))
      .filter((x) => x.h.length)
      .sort((a, b) => b.h.length - a.h.length)[0];

    const subs = this.concrete(t);

    if (!tpl || !subs.length || (factory && tpl.h.length < 2) || (t.kind !== 'class' && tpl.h.length < 2))
      return;

    this.emit(
      'Template Method',
      t,
      START.good + (tpl.h.length > 1 ? CLUE.solid : 0) + (subs.length > 1 ? CLUE.light : 0),
      [
        this.role('Modèle', t),
        this.role('squelette', t, tpl.m),
        ...subs.map((s) => this.role('Variante', s)),
      ],
      [`\`${tpl.m.name}()\` enchaîne ${tpl.h.map((h) => `\`${h}()\``).join(', ')}`],
      [
        `Appeler \`${tpl.m.name}(…)\` sur une variante.`,
        `Nouvelle variante : ${this.implVerb(t)} \`${t.name}\` et fournir ${tpl.h.map((h) => `\`${h}()\``).join(', ')} sans toucher au squelette.`,
      ],
    );
  }

  private detectAdapters(): void {
    for (const a of this.types.filter((t) => !t.isAbstract && ['class', 'struct'].includes(t.kind))) {
      this.detectAdapter(a);
    }
  }

  private detectAdapter(a: TypeDecl): void {
    const target = this.supers(a).find((s) => s.isAbstract && this.own(s).length);

    if (
      !target ||
      ['Decorator', 'Proxy', 'Composite', 'Chain of Responsibility'].includes(this.taken.get(a.id) ?? '')
    )
      return;

    const fs = this.fieldsOf(a).filter(
      (f) => !f.many && !f.f.isStatic && !this.PRIM.test(head(f.f.type)) && head(f.f.type),
    );

    const cand = this.findDelegates(fs, a, target);

    const named = ADAPTER_NAME.test(a.name);
    const ext = cand[0] && !cand[0].f.type;
    const thin = cand[0] && cand[0].ms.every((m) => m.endLine - m.line < THIN_METHOD_LINES);

    if (cand.length !== 1 && !(named && cand.length)) return;
    this.emitAdapter({ target, a, cand, named, ext, thin });
  }

  private emitAdapter({ target, a, cand, named, ext, thin }: EmitAdapterInput): void {
    const tot = this.own(target).filter((o) => this.pub(a).some((m) => m.name === o.name)).length;
    const full = cand[0].ms.length === tot;

    this.emit(
      'Adapter',
      a,
      START.guess + (named ? CLUE.decisive : 0) + (ext ? CLUE.fair : 0) + (full && thin ? CLUE.fair : 0),
      [
        this.role('Cible', target),
        this.role('Adaptateur', a),
        ...(cand[0].f.type
          ? [this.role('Adapté', cand[0].f.type)]
          : [
              {
                role: 'Adapté (externe)',
                name: head(cand[0].f.f.type),
                loc: { file: a.file, line: cand[0].f.f.line },
              },
            ]),
      ],
      [
        `${cand[0].ms.length}/${tot} méthodes de ${target.name} traduites vers \`${cand[0].f.f.name}\` (${head(cand[0].f.f.type)})`,
      ],
      [
        `Manipuler sous le type \`${target.name}\` ; seul \`${a.name}\` connaît \`${head(cand[0].f.f.type)}\`.`,
      ],
    );
  }

  private findDelegates(
    fs: RField[],
    a: TypeDecl,
    target: TypeDecl,
  ): { f: RField; ms: Fn[]; renamed: boolean }[] {
    const cand = fs
      .map((f) => {
        const ms = this.pub(a).filter(
          (m) => this.own(target).some((o) => o.name === m.name) && this.callsOn(m, a, f.f.name).length,
        );

        return {
          f,
          ms,
          renamed: ms.some((m) => this.callsOn(m, a, f.f.name).some((c) => c.name !== m.name)),
        };
      })
      .filter(
        (x) =>
          x.ms.length && x.renamed && x.f.type !== target && !(x.f.type && this.ix.isSub(x.f.type, target)),
      );

    return cand;
  }

  private detectFacades(): void {
    const fronts = this.shapes.fronts();

    this.reportFronts(fronts);

    const fronting = new Set(fronts.map((f) => f.subject.id));

    for (const t of this.types.filter(
      (x) =>
        ['class', 'struct'].includes(x.kind) &&
        !this.taken.has(x.id) &&
        !fronting.has(x.id) &&
        !x.annotations.some((a) => CONTROLLER_ANNOTATION.test(a.name)),
    )) {
      this.detectFacade(t);
    }
  }

  private reportFronts(fronts: Front[]): void {
    for (const f of fronts) {
      const s = f.subject;
      const callers = [...new Map(f.callers.map((c) => [c.name, c])).values()];

      this.emit(
        'Facade',
        s,
        START.good +
          (f.folders.length > MIN_FOLDERS ? CLUE.light : 0) +
          (callers.length > 1 ? CLUE.faint : 0),
        [
          { role: 'Façade', typeId: s.id, name: s.name, loc: s.loc },
          ...f.folders.map((d) => ({ role: 'Sous-système', name: d.name, loc: d.loc })),
          ...callers.slice(0, SHOWN.several).map((c) => ({ role: 'Appelant', ...c })),
        ],
        [
          `\`${s.name}\` coordonne ${f.folders.length} dossiers (${f.folders
            .map((d) => d.name)
            .slice(0, SHOWN.handful)
            .join(', ')})`,
          `${callers.length} appelant${callers.length > 1 ? 's' : ''} dans d’autres ${this.ix.projects.filter((p) => p.files).length > 1 ? 'modules' : 'dossiers'}`,
        ],
        [`Point d’entrée : \`${s.name}\`.`, 'Éviter d’appeler directement les dossiers qu’elle coordonne.'],
        undefined,
        {
          ...(f.around.length
            ? {
                missing: [
                  `Des appelants qui s’en contentent : ils passent aussi directement par ${f.around.slice(0, SHOWN.some).join(', ')}.`,
                ],
              }
            : {}),
          relations: this.frontRelations(s.name, callers, f),
        },
      );
    }
  }

  private frontRelations(name: string, callers: { name: string }[], f: Front) {
    return [
      ...callers.slice(0, SHOWN.several).map((c) => ({ from: c.name, to: name, kind: 'utilise' as const })),
      ...f.folders.map((d) => ({ from: name, to: d.name, kind: 'utilise' as const })),
    ];
  }

  private detectFacade(t: TypeDecl): void {
    const sub = this.fieldsOf(t).filter(
      (f) =>
        f.type &&
        !f.many &&
        ['class', 'struct', 'interface', 'trait'].includes(f.type.kind) &&
        f.type.methods.length &&
        f.type.project === t.project,
    );

    const kinds = new Set(sub.map((f) => f.type));

    const orch = this.own(t).filter(
      (m) => new Set(sub.filter((f) => this.callsOn(m, t, f.f.name).length).map((f) => f.type)).size >= 2,
    );

    const named = FACADE_NAME.test(t.name);

    if (!orch.length || kinds.size < (named ? 2 : MIN_UNNAMED_PARTS)) return;
    if (sub.some((f) => this.fieldsOf(f.type!).some((g) => g.type === t))) return;

    this.emit(
      'Facade',
      t,
      START.weak + (named ? CLUE.decisive : 0) + (kinds.size >= MIN_UNNAMED_PARTS ? CLUE.minor : 0),
      [this.role('Façade', t), ...[...kinds].map((k) => this.role('Sous-système', k!))],
      [`\`${orch[0].name}()\` coordonne plusieurs des ${kinds.size} collaborateurs`],
      [
        `Point d’entrée : ${this.sigs(t)}.`,
        'Éviter d’appeler directement les sous-systèmes depuis l’extérieur.',
      ],
    );
  }

  private detectFlyweights(): void {
    for (const t of this.types.filter((x) => ['class', 'struct'].includes(x.kind))) {
      const cache = this.fieldsOf(t).find((f) => KEYED.test(f.f.type) && f.type && f.type !== t);

      if (!cache) continue;

      const m = t.methods.find(
        (x) =>
          x.params.length &&
          this.ix.typeIn(x.ret, t) === cache.type &&
          this.callsOn(x, t, cache.f.name).some((c) => CACHE_LOOKUP.test(c.name)) &&
          this.ix.creates(x, t.file).some((c) => c.type === cache.type || this.ix.isSub(c.type, cache.type!)),
      );

      if (!m) continue;

      const mutable = [cache.type!, ...this.ix.allSubs(cache.type!)].some((x) =>
        x.methods.some((y) => SETTER.test(y.name)),
      );

      this.emit(
        'Flyweight',
        t,
        START.good + (FLYWEIGHT_NAME.test(t.name) ? CLUE.solid : 0) - (mutable ? CLUE.solid : 0),
        [this.role('Fabrique de flyweights', t), this.role('Flyweight', cache.type!)],
        [
          `\`${m.name}()\` réutilise une instance de \`${cache.f.name}\` ou la crée`,
          ...(mutable ? ['attention : l’objet partagé a des setters'] : []),
        ],
        [
          `Toujours obtenir \`${cache.type!.name}\` par \`${t.name}.${m.name}(…)\`.`,
          'Ne jamais modifier l’objet obtenu : il est partagé.',
        ],
      );
    }
  }

  private pub(t: TypeDecl): Fn[] {
    return t.methods.filter((m) => m.kind === 'method' && !m.isStatic);
  }

  private fieldsOf(t: TypeDecl): RField[] {
    let r = this.fieldCache.get(t.id);

    if (!r) {
      r = t.fields
        .filter((f) => f.name !== '=')
        .map((f) => {
          const many = MANY.test(f.type);

          const all = idents(f.type)
            .map((i) => this.ix.typeIn(i, t))
            .filter((x): x is TypeDecl => !!x);

          // Map<Clé, Valeur> : c'est la valeur qui porte le rôle.
          return { f, many, type: many ? all[all.length - 1] : all[0] };
        });

      this.fieldCache.set(t.id, r);
    }

    return r;
  }

  /** D'où vient l'objet désigné par cette expression : champ, paramètre, élément d'une collection ? */
  private origin(expr: string, fn: Fn, t: TypeDecl, depth = 0): Origin | undefined {
    const e = expr.replace(WRAPPED_VALUE, '').replace(REFERENCE_SIGILS, '');
    const m = OWN_FIELD.exec(e);

    if (m) return { field: m[1], each: false };
    const id = LEADING_IDENTIFIER.exec(e)?.[0];

    if (!id || depth > MAX_CHAIN_DEPTH) return undefined;

    for (const l of fn.loops)
      if (l.vars.includes(id) && l.over !== id) {
        const o = this.origin(l.over, fn, t, depth + 1);

        if (o) return { ...o, each: true };
      }

    if (fn.locals[id] && fn.locals[id].text !== expr) {
      const o = this.origin(fn.locals[id].text, fn, t, depth + 1);

      if (o) return o;
    }

    if (fn.params.some((p) => p.name === id)) return { param: id, each: false };
    if (t.fields.some((f) => f.name === id)) return { field: id, each: false };

    return undefined;
  }

  private callsOn(fn: Fn, t: TypeDecl, field: string, each?: boolean): Call[] {
    return fn.calls.filter((c) => {
      const o = this.origin(c.recv ?? c.name, fn, t);

      return o?.field === field && (each === undefined || o.each === each);
    });
  }

  private supers(t: TypeDecl): TypeDecl[] {
    const seen = new Set<TypeDecl>();

    const walk = (x: TypeDecl) =>
      this.ix.supers(x).forEach((s) => {
        if (s !== t && !seen.has(s)) {
          seen.add(s);
          walk(s);
        }
      });

    walk(t);

    return [...seen];
  }

  private concrete(t: TypeDecl): TypeDecl[] {
    return this.ix.allSubs(t).filter((s) => !s.isAbstract);
  }

  private own(t: TypeDecl): Fn[] {
    return this.pub(t).filter((m) => m.visibility !== 'private');
  }

  private sig(m: Fn): string {
    return `${m.name}(${m.params.map((p) => p.type || p.name).join(', ')})${m.ret && !EMPTY_RETURN.test(m.ret) ? ` → ${m.ret}` : ''}`;
  }

  private sigs(t: TypeDecl, n = 3): string {
    return this.own(t)
      .slice(0, n)
      .map((m) => `\`${this.sig(m)}\``)
      .join(', ');
  }

  private role(r: string, t: TypeDecl, m?: Fn): PatternRole {
    return {
      role: r,
      typeId: t.id,
      name: m ? `${t.name}.${m.name}` : t.name,
      loc: { file: t.file, line: m?.line ?? t.line },
    };
  }

  private names(ts: TypeDecl[], n = 4): string {
    return (
      ts
        .slice(0, n)
        .map((t) => `\`${t.name}\``)
        .join(', ') + (ts.length > n ? ` (+${ts.length - n})` : '')
    );
  }

  private implVerb(t: TypeDecl): 'implémenter le trait' | 'implémenter' | 'étendre' {
    return t.kind === 'trait' ? 'implémenter le trait' : t.kind === 'interface' ? 'implémenter' : 'étendre';
  }

  private emit(
    pattern: PatternName,
    subject: Pick<TypeDecl, 'name' | 'project'> & { id?: string },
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

    const rs = roles.filter((r) => {
      const k = r.role + r.name;

      return !seen.has(k) && seen.add(k);
    });

    const sites = this.findUsageSites(rs, subject);

    const s = Math.min(score, MAX_SCORE);

    this.out.push({
      key: `${pattern}|${subject.project}|${subject.name}`,
      pattern,
      variant,
      project: subject.project,
      subject: subject.name,
      score: Math.round(s * 100) / 100,
      confidence: confidenceOf(s),
      roles: rs,
      evidence,
      usage,
      ...lacking(pattern, s, more.missing),
      ...(more.relations ? { relations: more.relations } : {}),
      usageSites: sites.slice(0, SHOWN.lots),
    });
  }

  private findUsageSites(
    rs: PatternRole[],
    subject: Pick<TypeDecl, 'name' | 'project'> & { id?: string },
  ): (Loc & { what: string })[] {
    const inside = new Set(rs.map((r) => r.typeId));
    const sites: PatternInstance['usageSites'] = [];

    for (const id of new Set(rs.map((r) => r.typeId).filter(Boolean) as string[]))
      for (const c of this.creations.get(id) ?? [])
        if (!c.owner || !inside.has(c.owner)) sites.push({ file: c.file, line: c.line, what: c.what });

    for (const e of this.edges)
      if (e.to === subject.id && !inside.has(e.from)) {
        const from = this.ix.byId.get(e.from)!;

        if (!sites.some((s) => s.file === from.file))
          sites.push({
            file: from.file,
            line: from.line,
            what: `${from.name} ${e.kind === 'holds' ? 'détient' : e.kind === 'creates' ? 'crée' : 'utilise'} ${subject.name}`,
          });
      }

    return sites;
  }

  private take(p: PatternName, ...ts: TypeDecl[]): void {
    ts.forEach((t) => this.taken.has(t.id) || this.taken.set(t.id, p));
  }

  // ================================================================ Enveloppes : Composite, Chaîne, Decorator, Proxy

  /** Ce que l'enveloppe ajoute : sans contrôle, transmettre ne suffit pas à faire un Proxy. */
  private controls(
    d: TypeDecl,
    deleg: Fn[],
    field: string,
    hint: string | undefined,
    creates: boolean,
  ): string | undefined {
    if (
      this.fieldsOf(d).some(
        (f) => KEYED.test(f.f.type) && deleg.some((m) => this.callsOn(m, d, f.f.name).length),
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

    return deleg.some((m) => m.flows.some((f) => f.kind === 'si') && this.callsOn(m, d, field).length)
      ? 'condition avant de transmettre'
      : undefined;
  }

  private chain(s: TypeDecl, holder: TypeDecl, field: string, m: Fn): void {
    if (
      this.out.some(
        (p) => p.pattern === 'Chain of Responsibility' && p.subject === s.name && p.project === s.project,
      )
    )
      return;
    const hs = this.concrete(s);

    const setter = [...s.methods, ...holder.methods].find(
      (x) =>
        x.kind === 'method' &&
        x.name !== m.name &&
        x.params.some((p) => this.ix.typeIn(p.type, holder) === s),
    );

    this.emit(
      'Chain of Responsibility',
      s,
      START.strong + (hs.length > 1 ? CLUE.solid : 0),
      [
        this.role('Traitant', s),
        ...(holder !== s
          ? [this.role(holder.isAbstract ? 'Traitant de base' : 'Traitant concret', holder)]
          : []),
        ...hs.filter((h) => h !== holder).map((h) => this.role('Traitant concret', h)),
      ],
      [`\`${holder.name}.${field}\` : maillon suivant`, `\`${m.name}()\` transmet au suivant`],
      [
        setter
          ? `Chaîner avec \`${setter.name}(suivant)\`, puis appeler \`${m.name}(…)\` sur le premier maillon.`
          : `Fournir le maillon suivant à la construction, puis appeler \`${m.name}(…)\` sur le premier.`,
        `Nouveau maillon : ${this.implVerb(s)} \`${s.name}\`.`,
      ],
    );

    this.take('Chain of Responsibility', s, holder, ...hs);
  }

  // ================================================================ Fabriques

  private makes(t: TypeDecl, m: Fn): TypeDecl | undefined {
    const p = this.ix.typeIn(m.ret, t);

    return p && p !== t && p.isAbstract && !this.taken.has(m.ret!) ? p : undefined;
  }
}

function findAccess(t: TypeDecl, st: Field[]): Fn | undefined {
  return (
    t.methods.find(
      (m) =>
        m.isStatic &&
        head(m.ret ?? '') === t.name &&
        new RegExp(`\\b${st[0].name.replace('#', '')}\\b`).test(m.body),
    ) ??
    // Variante « holder » : l'accès passe par une classe interne.
    undefined
  );
}
