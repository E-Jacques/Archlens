import type { Call, Field, Fn, Loc, PatternInstance, PatternRole, TypeDecl, TypeEdge } from '../model.ts';
import { head, idents, type Index } from '../analysis/index.ts';
import { isDouble } from '../analysis/resolver.ts';
import { lacking } from './clues.ts';
import { Shapes } from './shapes.ts';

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
  const out: PatternInstance[] = [];
  const shapes = new Shapes(ix);
  /** Types déjà expliqués par un pattern plus spécifique (évite de tout appeler Strategy). */
  const taken = new Map<string, string>();
  const types = ix.types.filter((t) => t.kind !== 'alias' || t.methods.length);

  const creations = new Map<string, (Loc & { what: string; owner?: string })[]>();

  for (const u of ix.units())
    for (const c of ix.creates(u.fn, u.file.path))
      (creations.get(c.type.id) ?? creations.set(c.type.id, []).get(c.type.id)!).push({
        file: u.file.path,
        line: c.line,
        owner: u.type?.id,
        what: `${u.type ? `${u.type.name}.` : ''}${u.fn.name === '<init>' ? 'initialisation' : u.fn.name} crée ${c.type.name}`,
      });

  // ---- Aides
  const pub = (t: TypeDecl) => t.methods.filter((m) => m.kind === 'method' && !m.isStatic);
  const fieldCache = new Map<string, RField[]>();

  const fieldsOf = (t: TypeDecl): RField[] => {
    let r = fieldCache.get(t.id);

    if (!r) {
      r = t.fields
        .filter((f) => f.name !== '=')
        .map((f) => {
          const many = MANY.test(f.type);

          const all = idents(f.type)
            .map((i) => ix.typeIn(i, t))
            .filter((x): x is TypeDecl => !!x);

          // Map<Clé, Valeur> : c'est la valeur qui porte le rôle.
          return { f, many, type: many ? all[all.length - 1] : all[0] };
        });

      fieldCache.set(t.id, r);
    }

    return r;
  };

  /** D'où vient l'objet désigné par cette expression : champ, paramètre, élément d'une collection ? */
  const origin = (expr: string, fn: Fn, t: TypeDecl, depth = 0): Origin | undefined => {
    const e = expr.replace(WRAPPED_VALUE, '').replace(REFERENCE_SIGILS, '');
    const m = OWN_FIELD.exec(e);

    if (m) return { field: m[1], each: false };
    const id = LEADING_IDENTIFIER.exec(e)?.[0];

    if (!id || depth > 4) return undefined;

    for (const l of fn.loops)
      if (l.vars.includes(id) && l.over !== id) {
        const o = origin(l.over, fn, t, depth + 1);

        if (o) return { ...o, each: true };
      }

    if (fn.locals[id] && fn.locals[id].text !== expr) {
      const o = origin(fn.locals[id].text, fn, t, depth + 1);

      if (o) return o;
    }

    if (fn.params.some((p) => p.name === id)) return { param: id, each: false };
    if (t.fields.some((f) => f.name === id)) return { field: id, each: false };

    return undefined;
  };

  const callsOn = (fn: Fn, t: TypeDecl, field: string, each?: boolean): Call[] =>
    fn.calls.filter((c) => {
      const o = origin(c.recv ?? c.name, fn, t);

      return o?.field === field && (each === undefined || o.each === each);
    });

  const supers = (t: TypeDecl): TypeDecl[] => {
    const seen = new Set<TypeDecl>();

    const walk = (x: TypeDecl) =>
      ix.supers(x).forEach((s) => {
        if (s !== t && !seen.has(s)) {
          seen.add(s);
          walk(s);
        }
      });

    walk(t);

    return [...seen];
  };

  const concrete = (t: TypeDecl) => ix.allSubs(t).filter((s) => !s.isAbstract);
  const own = (t: TypeDecl) => pub(t).filter((m) => m.visibility !== 'private');

  const sig = (m: Fn) =>
    `${m.name}(${m.params.map((p) => p.type || p.name).join(', ')})${m.ret && !EMPTY_RETURN.test(m.ret) ? ` → ${m.ret}` : ''}`;

  const sigs = (t: TypeDecl, n = 3) =>
    own(t)
      .slice(0, n)
      .map((m) => `\`${sig(m)}\``)
      .join(', ');

  const role = (r: string, t: TypeDecl, m?: Fn): PatternRole => ({
    role: r,
    typeId: t.id,
    name: m ? `${t.name}.${m.name}` : t.name,
    loc: { file: t.file, line: m?.line ?? t.line },
  });

  const names = (ts: TypeDecl[], n = 4) =>
    ts
      .slice(0, n)
      .map((t) => `\`${t.name}\``)
      .join(', ') + (ts.length > n ? ` (+${ts.length - n})` : '');

  const implVerb = (t: TypeDecl) =>
    t.kind === 'trait' ? 'implémenter le trait' : t.kind === 'interface' ? 'implémenter' : 'étendre';

  const emit = (
    pattern: string,
    subject: Pick<TypeDecl, 'name' | 'project'> & { id?: string },
    sure: number,
    roles: PatternRole[],
    evidence: string[],
    usage: string[],
    variant?: string,
    more: Pick<PatternInstance, 'missing' | 'relations'> = {},
  ) => {
    const score = more.missing?.length ? Math.min(sure, 0.6) : sure;

    if (score < 0.5) return;
    const seen = new Set<string>();

    const rs = roles.filter((r) => {
      const k = r.role + r.name;

      return !seen.has(k) && seen.add(k);
    });

    const inside = new Set(rs.map((r) => r.typeId));
    const sites: PatternInstance['usageSites'] = [];

    for (const id of new Set(rs.map((r) => r.typeId).filter(Boolean) as string[]))
      for (const c of creations.get(id) ?? [])
        if (!c.owner || !inside.has(c.owner)) sites.push({ file: c.file, line: c.line, what: c.what });

    for (const e of edges)
      if (e.to === subject.id && !inside.has(e.from)) {
        const from = ix.byId.get(e.from)!;

        if (!sites.some((s) => s.file === from.file))
          sites.push({
            file: from.file,
            line: from.line,
            what: `${from.name} ${e.kind === 'holds' ? 'détient' : e.kind === 'creates' ? 'crée' : 'utilise'} ${subject.name}`,
          });
      }

    const s = Math.min(score, 0.98);

    out.push({
      key: `${pattern}|${subject.project}|${subject.name}`,
      pattern,
      variant,
      project: subject.project,
      subject: subject.name,
      score: Math.round(s * 100) / 100,
      confidence: s >= 0.8 ? 'haute' : s >= 0.65 ? 'moyenne' : 'faible',
      roles: rs,
      evidence,
      usage,
      ...lacking(pattern, s, more.missing),
      ...(more.relations ? { relations: more.relations } : {}),
      usageSites: sites.slice(0, 15),
    });
  };

  const take = (p: string, ...ts: TypeDecl[]) => ts.forEach((t) => taken.has(t.id) || taken.set(t.id, p));

  // ================================================================ Création

  for (const t of types) {
    if (
      t.kind === 'enum' &&
      t.lang === 'java' &&
      t.variants.length === 1 &&
      INSTANCE_CONSTANT.test(t.variants[0])
    )
      emit(
        'Singleton',
        t,
        0.95,
        [role('Singleton', t)],
        ['enum à constante unique INSTANCE'],
        [`Accès : \`${t.name}.${t.variants[0]}\`.`],
        'enum',
      );
    const st = t.fields.filter((f) => f.isStatic && head(f.type) === t.name);

    if (t.kind !== 'class' || st.length !== 1) continue;
    const ctors = t.methods.filter((m) => m.kind === 'constructor' && m.name !== '<init>');
    const locked = ctors.length > 0 && ctors.every((c) => c.visibility === 'private');

    const access =
      t.methods.find(
        (m) =>
          m.isStatic &&
          head(m.ret ?? '') === t.name &&
          new RegExp(`\\b${st[0].name.replace('#', '')}\\b`).test(m.body),
      ) ??
      // Variante « holder » : l'accès passe par une classe interne.
      undefined;

    if (!access && !(st[0].visibility === 'public' && st[0].readonly)) continue;
    const lazy = access && LAZY_INITIALIZATION.test(access.body);

    const sync =
      t.lang !== 'java' ||
      !lazy ||
      SYNCHRONIZED_OR_VOLATILE.test(access!.body + st[0].type) ||
      SYNCHRONIZED.test(access!.body);

    emit(
      'Singleton',
      t,
      (locked ? 0.75 : 0.35) + (access ? 0.2 : 0.1),
      [role('Singleton', t), ...(access ? [role("point d'accès", t, access)] : [])],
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

  // Classe interne « Holder » (Java)
  for (const t of types.filter((x) => x.lang === 'java' && x.kind === 'class')) {
    const holder = ix.byPath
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
      emit(
        'Singleton',
        t,
        0.9,
        [role('Singleton', t), role('holder', holder), role("point d'accès", t, acc)],
        ['instance portée par une classe interne chargée à la demande'],
        [`Accès : \`${t.name}.${acc.name}()\`. Paresseux et sûr entre threads.`],
        'holder',
      );
  }

  for (const f of ix.files.filter((x) => x.lang === 'rust'))
    for (const s of f.statics) {
      const m = RUST_LAZY_CELL.exec(s.type);
      const t = m && ix.typeIn(m[2], { file: f.path });

      if (t)
        emit(
          'Singleton',
          t,
          0.8,
          [
            role('Singleton', t),
            { role: "point d'accès", name: s.name, loc: { file: f.path, line: s.line } },
          ],
          [`static \`${s.name}: ${s.type}\``],
          [
            `Accès par le static \`${s.name}\`. Le constructeur reste appelable ailleurs : l’unicité est une convention.`,
          ],
          m![1],
        );
    }

  for (const t of types) {
    if (t.kind === 'interface' && t.lang === 'typescript') continue;

    const lombok = t.annotations.find(
      (a) =>
        a.name === 'Builder' ||
        a.name === 'SuperBuilder' ||
        (a.name === 'derive' && BUILDER_WORD.test(a.text)),
    );

    if (lombok)
      emit(
        'Builder',
        t,
        0.9,
        [role('Produit', t)],
        [`généré par \`${lombok.text}\``],
        [`\`${t.name}.builder()…build()\`.`],
        'généré',
      );

    const fluent = own(t).filter((m) => {
      const r = head(m.ret ?? '');

      return (
        m.params.length > 0 &&
        (r === t.name || m.ret === 'this' || (t.lang === 'typescript' && !m.ret && RETURNS_THIS.test(m.body)))
      );
    });

    const make = own(t).filter(
      (m) =>
        BUILD_METHOD.test(m.name) &&
        !fluent.includes(m) &&
        !NO_RETURN.test(m.ret ?? (t.lang === 'typescript' ? '?' : '')),
    );

    if (fluent.length < 2 || !make.length) continue;
    const named = BUILDER_NAME.test(t.name);
    const product = ix.typeIn(make[0].ret, t) ?? ix.creates(make[0], t.file).map((c) => c.type)[0];
    const checks = VALIDATION.test(make[0].body + (make[0].ret ?? ''));

    emit(
      'Builder',
      t,
      0.65 + (named ? 0.25 : 0) + (product ? 0.05 : 0),
      [
        role('Builder', t),
        ...(product && product !== t ? [role('Produit', product)] : []),
        role('construction', t, make[0]),
      ],
      [
        `${fluent.length} étapes fluides (${fluent
          .slice(0, 4)
          .map((m) => m.name)
          .join(', ')})`,
        `méthode terminale \`${sig(make[0])}\``,
      ],
      [
        `Enchaîner ${fluent
          .slice(0, 3)
          .map((m) => `\`.${m.name}(…)\``)
          .join('')} puis \`.${make[0].name}()\`.`,
        checks
          ? '`' + make[0].name + '()` valide les champs et peut échouer.'
          : 'Aucune validation visible dans `' + make[0].name + '()` : un champ oublié passera inaperçu.',
      ],
    );

    take('Builder', t);
  }

  for (const t of types) {
    const cl = own(t).find((m) => CLONE_METHOD.test(m.name) && m.params.length === 0);

    if (!cl) continue;
    const cloneable = t.implements.some((i) => CLONEABLE.test(head(i)));
    const subs = ix.allSubs(t).filter((s) => own(s).some((m) => m.name === cl.name));

    if (supers(t).some((s) => own(s).some((m) => m.name === cl.name))) continue;
    if (!cloneable && !(t.isAbstract && subs.length)) continue;

    emit(
      'Prototype',
      t,
      0.65 + (subs.length ? 0.2 : 0),
      [role('Prototype', t), ...subs.map((s) => role('Prototype concret', s))],
      [`\`${sig(cl)}\` renvoie une copie`, ...(cloneable ? ['implémente Cloneable'] : [])],
      [`Copier avec \`.${cl.name}()\` plutôt que de reconstruire.`],
    );

    take('Prototype', t);
  }

  // ================================================================ Comportements à signature forte

  const iters: { t: TypeDecl; r: string; ev: string; use: string }[] = [];

  for (const t of types) {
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

    take('Iterator', t);
  }

  // Une bibliothèque en contient des dizaines : une seule fiche par module au-delà de deux.
  for (const project of new Set(iters.map((i) => i.t.project))) {
    const g = iters.filter((i) => i.t.project === project);

    if (g.length > 2)
      emit(
        'Iterator',
        g[0].t,
        0.9,
        g.map((i) => role(i.r, i.t)),
        [`${g.length} types parcourables`, ...g.slice(0, 3).map((i) => i.ev)],
        [g[0].use],
        `${g.length} types`,
      );
    else for (const i of g) emit('Iterator', i.t, 0.9, [role(i.r, i.t)], [i.ev], [i.use]);
  }

  for (const v of types.filter((t) => t.isAbstract || ix.subs(t).length)) {
    const visits = pub(v).filter((m) => VISIT_METHOD.test(m.name) && m.params.length > 0);

    if (visits.length < 2) continue;

    const elements = types.filter(
      (t) =>
        t !== v &&
        pub(t).some((m) => ACCEPT_METHOD.test(m.name) && m.params.some((p) => ix.typeIn(p.type, t) === v)),
    );

    const conc = elements.filter((e) => !e.isAbstract);

    if (!conc.length) continue;
    const root = elements.find((e) => e.isAbstract);
    const vs = concrete(v);

    emit(
      'Visitor',
      v,
      0.8 + (vs.length ? 0.15 : 0),
      [
        role('Visiteur', v),
        ...vs.map((x) => role('Visiteur concret', x)),
        ...(root ? [role('Élément', root)] : []),
        ...conc.map((x) => role('Élément concret', x)),
      ],
      [
        `${visits.length} méthodes visit* (${visits
          .slice(0, 3)
          .map((m) => m.name)
          .join(', ')})`,
        `double dispatch par accept() dans ${names(conc)}`,
      ],
      [
        `Nouvelle opération : ${implVerb(v)} \`${v.name}\`, puis \`element.accept(visiteur)\`.`,
        `Nouvel élément : ajouter une méthode à \`${v.name}\` et l’implémenter dans ${vs.length} visiteur(s).`,
      ],
    );

    take('Visitor', v, ...elements, ...vs);
  }

  for (const t of types.filter((x) => x.isAbstract)) {
    const m = pub(t).find((x) => INTERPRET_METHOD.test(x.name));

    if (!m) continue;
    const subs = concrete(t);

    const non = subs.filter((s) =>
      fieldsOf(s).some(
        (f) =>
          f.type === t &&
          s.methods.some((x) => x.name === m.name && callsOn(x, s, f.f.name).some((c) => c.name === m.name)),
      ),
    );

    if (!non.length || non.length === subs.length) continue;

    emit(
      'Interpreter',
      t,
      0.85,
      [
        role('Expression', t),
        ...non.map((s) => role('Expression composée', s)),
        ...subs.filter((s) => !non.includes(s)).map((s) => role('Expression terminale', s)),
      ],
      [`\`${m.name}()\` récursif dans ${names(non)}`],
      [
        `Assembler l’arbre d’expressions puis appeler \`${m.name}(…)\` à la racine.`,
        `Nouvelle règle : ${implVerb(t)} \`${t.name}\`.`,
      ],
    );

    take('Interpreter', t, ...subs);
  }

  // ================================================================ Enveloppes : Composite, Chaîne, Decorator, Proxy

  /** Ce que l'enveloppe ajoute : sans contrôle, transmettre ne suffit pas à faire un Proxy. */
  const controls = (
    d: TypeDecl,
    deleg: Fn[],
    field: string,
    hint: string | undefined,
    creates: boolean,
  ): string | undefined => {
    if (fieldsOf(d).some((f) => KEYED.test(f.f.type) && deleg.some((m) => callsOn(m, d, f.f.name).length)))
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

    return deleg.some((m) => m.flows.some((f) => f.kind === 'si') && callsOn(m, d, field).length)
      ? 'condition avant de transmettre'
      : undefined;
  };

  const wrap = new Map<
    TypeDecl,
    { deco: TypeDecl[]; proxy: { t: TypeDecl; why: string; control?: string }[]; ev: string[] }
  >();

  for (const d of types) {
    for (const s of supers(d)) {
      if (!own(s).length || taken.get(s.id) === 'Interpreter') continue;

      const same = fieldsOf(d).filter(
        (x) => x.type && (x.type === s || (ix.isSub(x.type, s) && x.type !== d)),
      );

      if (!same.length) continue;
      // Composite : collection d'enfants du même type
      const kidsField = same.find((x) => x.many && x.type === s);

      if (kidsField) {
        const rec = pub(d).filter(
          (m) =>
            own(s).some((o) => o.name === m.name) &&
            callsOn(m, d, kidsField.f.name).some(
              (c) => c.name === m.name && origin(c.recv ?? '', m, d)?.each !== false,
            ),
        );

        const add = d.methods.find(
          (m) => m.kind === 'method' && m.params.some((p) => ix.typeIn(p.type, d) === s),
        );

        if (rec.length) {
          const leaves = concrete(s).filter((x) => x !== d);

          emit(
            'Composite',
            s,
            0.85 + (leaves.length ? 0.1 : 0),
            [role('Composant', s), role('Composite', d), ...leaves.map((l) => role('Feuille', l))],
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

          take('Composite', s, d);
        }

        continue;
      }

      const one = same.find((x) => !x.many);

      if (!one) continue;

      const deleg = pub(d).filter(
        (m) =>
          own(s).some((o) => o.name === m.name) && callsOn(m, d, one.f.name).some((c) => c.name === m.name),
      );

      if (!deleg.length) continue;

      if (NEXT_FIELD.test(one.f.name)) {
        chain(s, d, one.f.name, deleg[0]);
        continue;
      }

      const w = wrap.get(s) ?? wrap.set(s, { deco: [], proxy: [], ev: [] }).get(s)!;

      const creates = d.methods.some((m) =>
        ix.creates(m, d.file).some((c) => c.type !== d && (c.type === one.type || ix.isSub(c.type, s))),
      );

      const hint = PROXY_NAME.exec(d.name)?.[1];

      if (hint || creates || (!one.type!.isAbstract && one.type !== s))
        w.proxy.push({
          t: d,
          control: controls(d, deleg, one.f.name, hint, creates),
          why: hint
            ? `nom « ${d.name} »`
            : creates
              ? 'instancie lui-même le sujet'
              : `cible le type concret ${one.type!.name}`,
        });
      else w.deco.push(d);
      w.ev.push(`\`${d.name}.${deleg[0].name}()\` délègue à \`${one.f.name}\` (${one.type!.name})`);
    }
  }

  for (const [s, w] of wrap) {
    const subjects = concrete(s).filter(
      (x) => !w.deco.includes(x) && !w.proxy.some((p) => p.t === x) && !w.deco.some((d) => ix.isSub(x, d)),
    );

    if (w.deco.length) {
      const all = [...new Set(w.deco.flatMap((d) => [d, ...ix.allSubs(d)]))];

      emit(
        'Decorator',
        s,
        0.75 +
          (subjects.length ? 0.1 : 0) +
          (all.length > 1 || all.some((d) => DECORATOR_NAME.test(d.name)) ? 0.1 : 0),
        [
          role('Composant', s),
          ...subjects.map((x) => role('Composant concret', x)),
          ...all.map((d) => role(d.isAbstract ? 'Décorateur abstrait' : 'Décorateur', d)),
        ],
        w.ev.slice(0, 4),
        [
          `Envelopper à la construction : \`${all.find((d) => !d.isAbstract)?.name ?? all[0].name}(${subjects[0]?.name ?? s.name})\` ; le résultat reste un \`${s.name}\`.`,
          `Nouveau décorateur : ${implVerb(s)} \`${s.name}\`, garder une référence et déléguer ${sigs(s, 2)}.`,
        ],
      );

      take('Decorator', s, ...all);
    }

    if (w.proxy.length) {
      emit(
        'Proxy',
        s,
        0.7 + (w.proxy.some((p) => p.why.startsWith('nom')) ? 0.2 : 0),
        [
          role('Sujet', s),
          ...subjects.map((x) => role('Sujet réel', x)),
          ...w.proxy.map((p) => role('Proxy', p.t)),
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
                `Un contrôle ajouté (droits, cache, chargement à la demande) : ${names(w.proxy.map((p) => p.t))} ne fait que transmettre.`,
              ],
            },
      );

      take('Proxy', s, ...w.proxy.map((p) => p.t));
    }
  }

  function chain(s: TypeDecl, holder: TypeDecl, field: string, m: Fn) {
    if (
      out.some(
        (p) => p.pattern === 'Chain of Responsibility' && p.subject === s.name && p.project === s.project,
      )
    )
      return;
    const hs = concrete(s);

    const setter = [...s.methods, ...holder.methods].find(
      (x) =>
        x.kind === 'method' && x.name !== m.name && x.params.some((p) => ix.typeIn(p.type, holder) === s),
    );

    emit(
      'Chain of Responsibility',
      s,
      0.8 + (hs.length > 1 ? 0.15 : 0),
      [
        role('Traitant', s),
        ...(holder !== s ? [role(holder.isAbstract ? 'Traitant de base' : 'Traitant concret', holder)] : []),
        ...hs.filter((h) => h !== holder).map((h) => role('Traitant concret', h)),
      ],
      [`\`${holder.name}.${field}\` : maillon suivant`, `\`${m.name}()\` transmet au suivant`],
      [
        setter
          ? `Chaîner avec \`${setter.name}(suivant)\`, puis appeler \`${m.name}(…)\` sur le premier maillon.`
          : `Fournir le maillon suivant à la construction, puis appeler \`${m.name}(…)\` sur le premier.`,
        `Nouveau maillon : ${implVerb(s)} \`${s.name}\`.`,
      ],
    );

    take('Chain of Responsibility', s, holder, ...hs);
  }

  // Variante classique : le champ « suivant » est dans la classe abstraite elle-même.
  for (const s of types.filter((t) => ix.subs(t).length)) {
    const nf = fieldsOf(s).find((f) => f.type === s && !f.many);

    if (!nf || taken.has(s.id)) continue;

    const m = [s, ...ix.allSubs(s)]
      .flatMap((x) => pub(x).map((fn) => ({ x, fn })))
      .find(
        ({ x, fn }) =>
          callsOn(fn, x, nf.f.name).some((c) => own(s).some((o) => o.name === c.name)) ||
          (x !== s &&
            fn.calls.some((c) => c.recv === 'super' && c.name === fn.name) &&
            pub(s).some((b) => b.name === fn.name && callsOn(b, s, nf.f.name).length)),
      );

    if (m && (SUCCESSOR_NAME.test(nf.f.name) || pub(s).some((x) => SET_NEXT_METHOD.test(x.name))))
      chain(s, s, nf.f.name, m.fn);
  }

  // ================================================================ Command, Observer, Memento, Mediator

  for (const t of types.filter((x) => x.isAbstract && own(x).length > 0 && own(x).length <= 5)) {
    const ex = own(t).find((m) => COMMAND_METHOD.test(m.name));

    if (!ex || taken.has(t.id)) continue;
    const undo = own(t).some((m) => UNDO_METHOD.test(m.name));
    const named = COMMAND_NAME.test(t.name);
    const cs = concrete(t);

    if (!cs.length || !(undo || (named && ex.params.length <= 1))) continue;

    const inv = types.filter(
      (x) =>
        x !== t &&
        !cs.includes(x) &&
        (fieldsOf(x).some((f) => f.type === t) ||
          x.methods.some((m) => m.params.some((p) => ix.typeIn(p.type, x) === t))),
    );

    const caller = inv.filter((x) =>
      x.methods.some((m) => m.calls.some((c) => c.name === ex.name || UNDO_WORD.test(c.name))),
    );

    if (!caller.length && !undo) continue;

    emit(
      'Command',
      t,
      0.6 + (undo ? 0.2 : 0) + (named ? 0.1 : 0) + (cs.length > 1 ? 0.08 : 0),
      [
        role('Commande', t),
        ...cs.map((c) => role('Commande concrète', c)),
        ...caller.map((c) => role('Invocateur', c)),
      ],
      [`\`${sig(ex)}\` implémenté par ${names(cs)}`, ...(undo ? ['annulation prise en charge'] : [])],
      [
        `Nouvelle action : ${implVerb(t)} \`${t.name}\` (${sigs(t)}).`,
        ...(caller[0] ? [`La soumettre à \`${caller[0].name}\`.`] : []),
      ],
      undo ? 'avec annulation' : undefined,
    );

    take('Command', t, ...cs);
  }

  for (const s of types) {
    for (const f of fieldsOf(s)) {
      if (!f.many) continue;
      const o = f.type;

      // `List<Listener>` où Listener est une interface du dépôt : des objets, pas des fonctions.
      const cb =
        ((!o || o.kind === 'alias') && CALLBACK.test(f.f.type)) ||
        (o?.kind === 'alias' && CALLBACK.test(o.fields[0]?.type ?? ''));

      if (
        o
          ? o === s ||
            ix.isSub(s, o) ||
            ['Command', 'Composite'].includes(taken.get(o.id) ?? '') ||
            !(o.isAbstract || cb)
          : !cb
      )
        continue;

      const adders = s.methods.filter(
        (m) =>
          (m.kind === 'method' &&
            m.params.length &&
            callsOn(m, s, f.f.name).some((c) => ADD_METHOD.test(c.name))) ||
          m.assigns.some((a) => m.kind === 'method' && a.field === f.f.name && SPREAD.test(a.value)),
      );

      const notif = s.methods.filter(
        (m) =>
          m.kind === 'method' &&
          !adders.includes(m) &&
          callsOn(m, s, f.f.name, true).some((c) =>
            o && !cb
              ? own(o).some((x) => x.name === c.name)
              : !c.recv || CALLBACK_CALL.test(c.name) || OPENING_PARENTHESIS.test(c.recv ?? ''),
          ),
      );

      if (!adders.length || !notif.length) continue;

      const off =
        s.methods.find((m) => REMOVE_METHOD.test(m.name)) ??
        (RETURNS_FUNCTION.test(adders[0].body) ? adders[0] : undefined);

      const obs = o && !cb ? concrete(o) : [];

      const evt =
        OBSERVER_NAME.test((o?.name ?? '') + f.f.name + f.f.type) ||
        NOTIFY_METHOD.test(notif[0].name) ||
        SUBSCRIBE_METHOD.test(adders[0].name);

      emit(
        'Observer',
        s,
        0.6 + (evt ? 0.25 : 0) + (obs.length ? 0.1 : 0),
        [
          role('Sujet', s),
          ...(o ? [role('Observateur', o)] : []),
          ...obs.map((x) => role('Observateur concret', x)),
          role('notification', s, notif[0]),
        ],
        [
          `\`${s.name}.${f.f.name}\` conserve les abonnés`,
          `\`${notif[0].name}()\` les parcourt et les appelle`,
        ],
        [
          `S’abonner avec \`${sig(adders[0])}\` ; déclenché par \`${notif[0].name}()\`.`,
          off
            ? `Se désabonner avec \`${off.name}()\`${off === adders[0] ? ' (fonction renvoyée)' : ''}.`
            : 'Aucun désabonnement trouvé : risque de fuite si les abonnés ont une durée de vie plus courte.',
        ],
        cb ? 'callbacks' : undefined,
      );

      if (o) take('Observer', o, ...obs);
      break;
    }

    if (s.lang === 'typescript' && s.extends.some((e) => EVENT_EMITTER.test(head(e)))) {
      const ev = [
        ...new Set(
          s.methods.flatMap((m) =>
            m.calls.filter((c) => c.name === 'emit' && c.recv === 'this').map((c) => c.args[0]?.text ?? ''),
          ),
        ),
      ].filter(Boolean);

      if (ev.length)
        emit(
          'Observer',
          s,
          0.85,
          [role('Sujet', s)],
          [`étend EventEmitter et émet ${ev.slice(0, 5).join(', ')}`],
          [`\`.on(${ev[0]}, callback)\` ; penser à \`.off(…)\`.`],
          'EventEmitter',
        );
    }
  }

  // Événements applicatifs Spring : l'événement relie émetteurs et écouteurs.
  const heard = new Map<TypeDecl, { t: TypeDecl; m: Fn }[]>();

  for (const t of types.filter((x) => x.lang === 'java'))
    for (const m of t.methods)
      if (m.annotations.some((a) => EVENT_LISTENER_ANNOTATION.test(a.name))) {
        const e = ix.typeIn(m.params[0]?.type, t);

        if (e) (heard.get(e) ?? heard.set(e, []).get(e)!).push({ t, m });
      }

  for (const [e, ls] of heard) {
    const pubs = types.filter((t) =>
      t.methods.some(
        (m) =>
          m.calls.some((c) => c.name === 'publishEvent') && ix.creates(m, t.file).some((c) => c.type === e),
      ),
    );

    emit(
      'Observer',
      e,
      0.85,
      [
        role('Événement', e),
        ...pubs.map((p) => role('Émetteur', p)),
        ...ls.map((l) => role('Écouteur', l.t, l.m)),
      ],
      [`${ls.length} @EventListener sur ${e.name}`],
      [
        `Publier : \`applicationEventPublisher.publishEvent(new ${e.name}(…))\`.`,
        `Écouter : méthode \`@EventListener\` recevant \`${e.name}\`. Synchrone par défaut, dans la transaction de l’émetteur.`,
      ],
      'événements Spring',
    );
  }

  for (const o of types) {
    if (!['class', 'struct'].includes(o.kind)) continue;

    const pairs = own(o).flatMap((s) => {
      const m = ix.typeIn(s.ret, o);

      if (!m || m === o || s.params.length || !ix.creates(s, o.file).some((c) => c.type === m)) return [];

      const r = own(o).find(
        (x) =>
          x !== s &&
          x.params.length === 1 &&
          ix.typeIn(x.params[0].type, o) === m &&
          (x.assigns.length || RESTORE_METHOD.test(x.name)),
      );

      return r ? [{ s, r, m }] : [];
    });

    for (const { s, r, m } of pairs) {
      const hint = MEMENTO_NAME.test(m.name) || SAVE_METHOD.test(s.name) || ROLLBACK_METHOD.test(r.name);

      if (!hint) continue;
      const care = types.filter((t) => t !== o && fieldsOf(t).some((f) => f.type === m));

      emit(
        'Memento',
        o,
        0.75 + (care.length ? 0.15 : 0),
        [role('Créateur', o), role('Memento', m), ...care.map((c) => role('Gardien', c))],
        [`\`${s.name}()\` crée ${m.name}, \`${r.name}()\` le relit`],
        [`Sauver avec \`${s.name}()\`, restaurer avec \`${r.name}(…)\`.`],
      );

      take('Memento', m);
    }
  }

  for (const m of types.filter((t) => !t.isAbstract && t.kind !== 'enum')) {
    if (taken.get(m.id)) continue;
    const abs = [m, ...supers(m)];
    const knows = fieldsOf(m).filter((f) => f.type && f.type !== m && !abs.includes(f.type));

    const col = [...new Set(knows.flatMap((f) => [f.type!, ...ix.allSubs(f.type!)]))].filter((c) =>
      [c, ...supers(c)].some((x) => fieldsOf(x).some((f) => f.type && abs.includes(f.type))),
    );

    const back = col.filter((c) =>
      c.methods.some((x) =>
        [c, ...supers(c)].some((h) =>
          fieldsOf(h).some(
            (f) =>
              f.type &&
              abs.includes(f.type) &&
              callsOn(x, h === c ? c : { ...c, fields: [...c.fields, ...h.fields] }, f.f.name).length,
          ),
        ),
      ),
    );

    if (new Set(col.filter((c) => !c.isAbstract)).size < 2 || !back.length) continue;
    if (!m.methods.some((x) => knows.some((f) => callsOn(x, m, f.f.name).length))) continue;
    const itf = supers(m).find((s) => col.some((c) => fieldsOf(c).some((f) => f.type === s)));

    emit(
      'Mediator',
      m,
      0.58 + (MEDIATOR_NAME.test(m.name) ? 0.25 : 0) + (itf ? 0.1 : 0),
      [
        ...(itf ? [role('Médiateur', itf)] : []),
        role('Médiateur concret', m),
        ...col.map((c) => role('Collègue', c)),
      ],
      [`${names(col)} passent par ${m.name} et réciproquement`],
      [
        `Un collègue s’adresse au médiateur, jamais à un autre collègue.`,
        `Nouveau collègue : l’enregistrer auprès de \`${m.name}\`.`,
      ],
    );

    take('Mediator', m, ...(itf ? [itf] : []), ...col);
  }

  // ================================================================ Fabriques

  const makes = (t: TypeDecl, m: Fn): TypeDecl | undefined => {
    const p = ix.typeIn(m.ret, t);

    return p && p !== t && p.isAbstract && !taken.has(m.ret!) ? p : undefined;
  };

  for (const t of types.filter(
    (x) => x.isAbstract && !['Builder', 'Prototype', 'Iterator', 'Visitor'].includes(taken.get(x.id) ?? ''),
  )) {
    const subs = concrete(t);

    const slots = pub(t)
      .filter((m) => m.isAbstract)
      .map((m) => {
        const p = makes(t, m);

        const by = subs.filter((s) =>
          pub(s).some(
            (x) =>
              x.name === m.name &&
              ix.creates(x, s.file).some((c) => !p || c.type === p || ix.isSub(c.type, p)),
          ),
        );

        return { m, p, by };
      })
      .filter((x) => x.p && x.by.length);

    if (!slots.length) continue;
    const products = [...new Set(slots.map((s) => s.p!))];

    const conc = [
      ...new Set(
        slots.flatMap((s) =>
          s.by.flatMap((b) =>
            b.methods
              .filter((x) => x.name === s.m.name)
              .flatMap((x) =>
                ix
                  .creates(x, b.file)
                  .map((c) => c.type)
                  .filter((c) => ix.isSub(c, s.p!)),
              ),
          ),
        ),
      ),
    ];

    if (products.length >= 2) {
      const chooser = [...ix.units()].find(
        (u) =>
          !subs.includes(u.type!) &&
          new Set(
            ix
              .creates(u.fn, u.file.path)
              .map((c) => c.type)
              .filter((c) => subs.includes(c)),
          ).size > 1,
      );

      const missing = [
        ...(subs.length < 2 ? [`Une deuxième famille : seule ${names(subs)} réalise \`${t.name}\`.`] : []),
        ...(chooser ? [] : ['L’endroit qui choisit la famille : aucun code vu ne crée l’une ou l’autre.']),
      ];

      emit(
        'Abstract Factory',
        t,
        0.8 + (subs.length > 1 ? 0.15 : 0),
        [
          role('Fabrique abstraite', t),
          ...subs.map((s) => role('Fabrique concrète', s)),
          ...products.map((p) => role('Produit abstrait', p)),
          ...conc.map((p) => role('Produit concret', p)),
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
          `Choisir une fabrique (${names(subs)}) au démarrage et l’injecter sous le type \`${t.name}\`.`,
          `Nouvelle famille : ${implVerb(t)} \`${t.name}\` et fournir ${products.length} produits.`,
        ],
        undefined,
        { missing },
      );

      take('Abstract Factory', t, ...subs);
    } else {
      const uses = t.methods.find((m) => !m.isAbstract && m.calls.some((c) => c.name === slots[0].m.name));

      emit(
        'Factory Method',
        t,
        0.65 + (uses ? 0.2 : 0) + (slots[0].by.length > 1 ? 0.1 : 0) + (CREATOR_NAME.test(t.name) ? 0.05 : 0),
        [
          role('Créateur', t),
          ...slots[0].by.map((s) => role('Créateur concret', s)),
          ...products.map((p) => role('Produit', p)),
          ...conc.map((p) => role('Produit concret', p)),
        ],
        [
          `\`${sig(slots[0].m)}\` redéfinie par ${names(slots[0].by)}`,
          ...(uses ? [`utilisée par \`${uses.name}()\``] : []),
        ],
        [
          `Nouveau produit : ${implVerb(products[0])} \`${products[0].name}\`, puis un créateur qui redéfinit \`${slots[0].m.name}()\`.`,
        ],
      );

      take('Factory Method', t, ...slots[0].by);
    }
  }

  // Fabrique paramétrée : une fonction choisit parmi plusieurs classes concrètes.
  const choosers: { name: string; fn: Fn; file: string; t?: TypeDecl }[] = [];

  for (const u of ix.units())
    if (u.fn.kind !== 'constructor' && u.fn.kind !== 'module' && u.fn.ret)
      choosers.push({
        name: u.type ? `${u.type.name}.${u.fn.name}` : u.fn.name,
        fn: u.fn,
        file: u.file.path,
        t: u.type,
      });

  for (const c of choosers) {
    const p = ix.typeIn(c.fn.ret, c.t ?? { file: c.file });

    if (
      !p?.isAbstract ||
      (c.t && ['Abstract Factory', 'Factory Method', 'Builder'].includes(taken.get(c.t.id) ?? ''))
    )
      continue;

    const made = [
      ...new Set(
        ix
          .creates(c.fn, c.file)
          .map((x) => x.type)
          .filter((x) => ix.isSub(x, p)),
      ),
    ];

    if (made.length < 2 || !BRANCHING.test(c.fn.body)) continue;

    const holder: PatternRole = {
      role: 'Fabrique',
      typeId: c.t?.id,
      name: c.name,
      loc: { file: c.file, line: c.fn.line },
    };

    emit(
      'Factory Method',
      p,
      0.8 + (FACTORY_CALL.test(c.name) ? 0.1 : 0),
      [holder, role('Produit', p), ...made.map((m) => role('Produit concret', m))],
      [`\`${c.name}()\` choisit entre ${names(made)}`],
      [
        `Obtenir l’objet par \`${c.name}(${c.fn.params.map((x) => x.name).join(', ')})\`, jamais par \`new\`.`,
        `Nouvelle variante : ${implVerb(p)} \`${p.name}\` et ajouter un cas dans \`${c.name}\`.`,
      ],
      'fabrique paramétrée',
    );
  }

  // La même idée sans classes : des objets qui réunissent chacun une version de chaque pièce.
  for (const k of shapes.kits()) {
    const contracts = k.families[0].parts.map((p) => p.contract);
    const s = k.subject;

    emit(
      'Abstract Factory',
      s,
      0.85,
      [
        { role: 'Famille abstraite', typeId: s.id, name: s.name, loc: s.loc },
        ...k.families.map((f) => ({ role: 'Famille', name: f.name, loc: f.loc })),
        ...contracts.map((c) => role('Pièce', c)),
        ...k.families.flatMap((f) =>
          f.parts.map((p) => ({
            role: 'Pièce concrète',
            typeId: p.variant.typeId,
            name: p.variant.name,
            loc: p.variant.loc,
          })),
        ),
        ...(k.chooser ? [{ role: 'Choix de la famille', ...k.chooser }] : []),
      ],
      [
        `${k.families.length} familles (${k.families.map((f) => `\`${f.name}\``).join(', ')}) fournissent les mêmes ${contracts.length} pièces : ${names(contracts)}`,
        ...(k.chooser ? [`\`${k.chooser.name}()\` choisit la famille`] : []),
      ],
      [
        `Nouvelle famille : fournir ${names(contracts)}, puis l’ajouter à côté des autres.`,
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

    take('Abstract Factory', ...contracts);
  }

  // ================================================================ State / Strategy / Bridge

  for (const s of types.filter((x) => x.isAbstract || shapes.objectsOf(x).length > 1)) {
    const impl = concrete(s);
    const objects = shapes.objectsOf(s);
    const busy = taken.get(s.id);

    // Deux branches au moins : une chaîne d'héritage unique n'offre pas d'alternatives.
    if (impl.length + objects.length < 2 || ix.subs(s).length + objects.length < 2 || !own(s).length || busy)
      continue;
    const ctx: { t: TypeDecl; f?: RField; call?: string; reassign?: Fn; sub: boolean }[] = [];

    for (const t of types) {
      if (t === s || ix.isSub(t, s)) continue;
      const f = fieldsOf(t).find((x) => x.type === s);

      if (f) {
        const all = [t, ...ix.allSubs(t)];

        const call =
          all
            .flatMap((x) => x.methods)
            .flatMap((m) => callsOn(m, { ...t }, f.f.name))
            .find((c) => own(s).some((o) => o.name === c.name)) ??
          // Map<Type, Strategy>.get(k).apply()
          t.methods
            .flatMap((m) => m.calls)
            .find((c) => own(s).some((o) => o.name === c.name) && f.many && c.recv?.includes(f.f.name));

        const reassign = t.methods.find(
          (m) => m.kind === 'method' && m.assigns.some((a) => a.field === f.f.name),
        );

        if (call) ctx.push({ t, f, call: call.name, reassign, sub: ix.subs(t).length > 0 });
      } else {
        const m = t.methods.find((x) =>
          x.params.some(
            (p) =>
              ix.typeIn(p.type, t) === s &&
              x.calls.some((c) => c.recv === p.name && own(s).some((o) => o.name === c.name)),
          ),
        );

        if (m) ctx.push({ t, call: m.name, sub: false });
      }
    }

    const users = shapes.usersOf(s).filter((u) => !ctx.some((c) => c.t === u.type));

    if (!ctx.length && !users.length) continue;

    const back = impl.filter((i) =>
      i.methods.some(
        (m) =>
          ix.typeIn(m.ret, i) === s ||
          ix.creates(m, i.file).some((c) => impl.includes(c.type)) ||
          m.params.some(
            (p) =>
              ctx.some((c) => ix.typeIn(p.type, i) === c.t) &&
              m.calls.some((c) => c.recv === p.name && TRANSITION_CALL.test(c.name)),
          ),
      ),
    );

    const st = ctx.find((c) => c.reassign && (back.length || STATE_NAME_OR_STATUS.test(s.name)));

    if (st) {
      emit(
        'State',
        st.t,
        0.65 + (STATE_NAME.test(s.name) ? 0.2 : 0) + (back.length ? 0.1 : 0),
        [role('Contexte', st.t), role('État', s), ...impl.map((i) => role('État concret', i))],
        [
          `\`${st.reassign!.name}()\` remplace \`${st.f!.f.name}\``,
          ...(back.length ? [`transitions décidées dans ${names(back)}`] : []),
        ],
        [
          `Appeler \`${st.t.name}\` : il délègue à l’état courant.`,
          `Nouvel état : ${implVerb(s)} \`${s.name}\` et revoir les transitions entrantes.`,
        ],
      );

      take('State', s, ...impl);
      continue;
    }

    const br = ctx.find((c) => c.sub && c.f && !c.f.many && (c.t.isAbstract || c.t.kind === 'class'));

    if (br && ix.subs(br.t).length && !taken.has(br.t.id)) {
      const ref = ix.allSubs(br.t);

      emit(
        'Bridge',
        br.t,
        0.6 + (ref.length > 1 ? 0.15 : 0) + (br.t.isAbstract ? 0.05 : 0),
        [
          role('Abstraction', br.t),
          ...ref.map((r) => role('Abstraction raffinée', r)),
          role('Implémentation', s),
          ...impl.map((i) => role('Implémentation concrète', i)),
        ],
        [`\`${br.t.name}.${br.f!.f.name}\` relie deux hiérarchies (${ref.length} × ${impl.length})`],
        [`Combiner librement une abstraction (${names(ref, 2)}) et une implémentation (${names(impl, 2)}).`],
      );

      take('Bridge', s, br.t);
      continue;
    }

    const algo = STRATEGY_NAME.test(s.name);

    const port = PORT_NAME.test(s.name);
    const reg = ctx.find((c) => c.f?.many);
    const real = [...impl.filter((i) => !isDouble(i)), ...objects];

    // Une seule vraie variante derrière un port : c'est un port, dit ailleurs. Rien à signaler ici.
    if (real.length < 2 && port) continue;
    const first = ctx[0] ? { name: ctx[0].t.name, method: ctx[0].call } : users[0];
    const mixed = objects.length || users.some((u) => !u.type);

    const uses = [
      ...ctx.map((c) => role('Contexte', c.t)),
      ...users.map((u): PatternRole => ({
        role: 'Contexte',
        typeId: u.type?.id,
        name: u.type?.name ?? u.name,
        loc: u.loc,
      })),
    ];

    emit(
      'Strategy',
      s,
      0.7 + (algo ? 0.15 : 0) + (own(s).length <= 2 ? 0.05 : 0) + (real.length > 2 ? 0.05 : 0),
      [
        role('Stratégie', s),
        ...impl.map((i) => role(isDouble(i) ? 'Double de test' : 'Stratégie concrète', i)),
        ...objects.map((o): PatternRole => ({ role: 'Stratégie concrète', name: o.name, loc: o.loc })),
        ...uses,
      ],
      [
        `${real.length < 2 ? 'une seule vraie variante' : `${real.length} variantes interchangeables`}${objects.length ? `, dont ${objects.length} en objet${objects.length > 1 ? 's' : ''}` : ''}`,
        `\`${first.name}\` appelle \`${first.method}()\` via l’abstraction`,
      ],
      [
        `Nouvelle variante : ${implVerb(s)} \`${s.name}\` (${sigs(s)}).`,
        reg
          ? KEYED.test(reg.f!.f.type)
            ? `L’enregistrer dans \`${reg.t.name}.${reg.f!.f.name}\`, où se fait le choix par clé.`
            : `\`${reg.t.name}\` les parcourt toutes : l’ordre peut compter.`
          : `La fournir à \`${first.name}\`${ctx[0]?.f ? ' à la construction' : ''}.`,
      ],
      reg ? 'registre' : undefined,
      {
        ...(real.length < 2
          ? {
              missing: [
                `Une deuxième vraie variante : ${names(impl.filter(isDouble))} ne sert qu’aux tests.`,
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
      },
    );

    take('Strategy', s, ...impl);
  }

  // ================================================================ Template Method, Adapter, Facade, Flyweight

  for (const t of types.filter(
    (x) =>
      x.isAbstract &&
      (x.kind === 'class' || x.kind === 'trait' || (x.kind === 'interface' && x.lang === 'java')),
  )) {
    const hooks = new Set(t.methods.filter((m) => m.isAbstract && m.kind === 'method').map((m) => m.name));
    const factory = taken.get(t.id) === 'Factory Method';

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

    const subs = concrete(t);

    if (!tpl || !subs.length || (factory && tpl.h.length < 2) || (t.kind !== 'class' && tpl.h.length < 2))
      continue;

    emit(
      'Template Method',
      t,
      0.7 + (tpl.h.length > 1 ? 0.15 : 0) + (subs.length > 1 ? 0.1 : 0),
      [role('Modèle', t), role('squelette', t, tpl.m), ...subs.map((s) => role('Variante', s))],
      [`\`${tpl.m.name}()\` enchaîne ${tpl.h.map((h) => `\`${h}()\``).join(', ')}`],
      [
        `Appeler \`${tpl.m.name}(…)\` sur une variante.`,
        `Nouvelle variante : ${implVerb(t)} \`${t.name}\` et fournir ${tpl.h.map((h) => `\`${h}()\``).join(', ')} sans toucher au squelette.`,
      ],
    );
  }

  const PRIM = VALUE_TYPE;

  for (const a of types.filter((t) => !t.isAbstract && ['class', 'struct'].includes(t.kind))) {
    const target = supers(a).find((s) => s.isAbstract && own(s).length);

    if (
      !target ||
      ['Decorator', 'Proxy', 'Composite', 'Chain of Responsibility'].includes(taken.get(a.id) ?? '')
    )
      continue;

    const fs = fieldsOf(a).filter(
      (f) => !f.many && !f.f.isStatic && !PRIM.test(head(f.f.type)) && head(f.f.type),
    );

    const cand = fs
      .map((f) => {
        const ms = pub(a).filter(
          (m) => own(target).some((o) => o.name === m.name) && callsOn(m, a, f.f.name).length,
        );

        return { f, ms, renamed: ms.some((m) => callsOn(m, a, f.f.name).some((c) => c.name !== m.name)) };
      })
      .filter(
        (x) => x.ms.length && x.renamed && x.f.type !== target && !(x.f.type && ix.isSub(x.f.type, target)),
      );

    const named = ADAPTER_NAME.test(a.name);
    const ext = cand[0] && !cand[0].f.type;
    const thin = cand[0] && cand[0].ms.every((m) => m.endLine - m.line < 12);

    if (cand.length !== 1 && !(named && cand.length)) continue;
    const tot = own(target).filter((o) => pub(a).some((m) => m.name === o.name)).length;
    const full = cand[0].ms.length === tot;

    emit(
      'Adapter',
      a,
      0.3 + (named ? 0.4 : 0) + (ext ? 0.12 : 0) + (full && thin ? 0.12 : 0),
      [
        role('Cible', target),
        role('Adaptateur', a),
        ...(cand[0].f.type
          ? [role('Adapté', cand[0].f.type)]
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

  const fronts = shapes.fronts();

  for (const f of fronts) {
    const s = f.subject;
    const callers = [...new Map(f.callers.map((c) => [c.name, c])).values()];

    emit(
      'Facade',
      s,
      0.7 + (f.folders.length > 3 ? 0.1 : 0) + (callers.length > 1 ? 0.05 : 0),
      [
        { role: 'Façade', typeId: s.id, name: s.name, loc: s.loc },
        ...f.folders.map((d) => ({ role: 'Sous-système', name: d.name, loc: d.loc })),
        ...callers.slice(0, 8).map((c) => ({ role: 'Appelant', ...c })),
      ],
      [
        `\`${s.name}\` coordonne ${f.folders.length} dossiers (${f.folders
          .map((d) => d.name)
          .slice(0, 5)
          .join(', ')})`,
        `${callers.length} appelant${callers.length > 1 ? 's' : ''} dans d’autres ${ix.projects.filter((p) => p.files).length > 1 ? 'modules' : 'dossiers'}`,
      ],
      [`Point d’entrée : \`${s.name}\`.`, 'Éviter d’appeler directement les dossiers qu’elle coordonne.'],
      undefined,
      {
        ...(f.around.length
          ? {
              missing: [
                `Des appelants qui s’en contentent : ils passent aussi directement par ${f.around.slice(0, 4).join(', ')}.`,
              ],
            }
          : {}),
        relations: [
          ...callers.slice(0, 8).map((c) => ({ from: c.name, to: s.name, kind: 'utilise' as const })),
          ...f.folders.map((d) => ({ from: s.name, to: d.name, kind: 'utilise' as const })),
        ],
      },
    );
  }

  const fronting = new Set(fronts.map((f) => f.subject.id));

  for (const t of types.filter(
    (x) =>
      ['class', 'struct'].includes(x.kind) &&
      !taken.has(x.id) &&
      !fronting.has(x.id) &&
      !x.annotations.some((a) => CONTROLLER_ANNOTATION.test(a.name)),
  )) {
    const sub = fieldsOf(t).filter(
      (f) =>
        f.type &&
        !f.many &&
        ['class', 'struct', 'interface', 'trait'].includes(f.type.kind) &&
        f.type.methods.length &&
        f.type.project === t.project,
    );

    const kinds = new Set(sub.map((f) => f.type));

    const orch = own(t).filter(
      (m) => new Set(sub.filter((f) => callsOn(m, t, f.f.name).length).map((f) => f.type)).size >= 2,
    );

    const named = FACADE_NAME.test(t.name);

    if (!orch.length || kinds.size < (named ? 2 : 4)) continue;
    if (sub.some((f) => fieldsOf(f.type!).some((g) => g.type === t))) continue;

    emit(
      'Facade',
      t,
      0.45 + (named ? 0.4 : 0) + (kinds.size >= 4 ? 0.07 : 0),
      [role('Façade', t), ...[...kinds].map((k) => role('Sous-système', k!))],
      [`\`${orch[0].name}()\` coordonne plusieurs des ${kinds.size} collaborateurs`],
      [`Point d’entrée : ${sigs(t)}.`, 'Éviter d’appeler directement les sous-systèmes depuis l’extérieur.'],
    );
  }

  for (const t of types.filter((x) => ['class', 'struct'].includes(x.kind))) {
    const cache = fieldsOf(t).find((f) => KEYED.test(f.f.type) && f.type && f.type !== t);

    if (!cache) continue;

    const m = t.methods.find(
      (x) =>
        x.params.length &&
        ix.typeIn(x.ret, t) === cache.type &&
        callsOn(x, t, cache.f.name).some((c) => CACHE_LOOKUP.test(c.name)) &&
        ix.creates(x, t.file).some((c) => c.type === cache.type || ix.isSub(c.type, cache.type!)),
    );

    if (!m) continue;

    const mutable = [cache.type!, ...ix.allSubs(cache.type!)].some((x) =>
      x.methods.some((y) => SETTER.test(y.name)),
    );

    emit(
      'Flyweight',
      t,
      0.7 + (FLYWEIGHT_NAME.test(t.name) ? 0.15 : 0) - (mutable ? 0.15 : 0),
      [role('Fabrique de flyweights', t), role('Flyweight', cache.type!)],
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

  // Une même abstraction peut ressortir par deux chemins : on garde la détection la plus sûre.
  const best = new Map<string, PatternInstance>();

  for (const p of out) {
    const k = `${p.key}|${p.variant ?? ''}`;

    if (!best.has(k) || best.get(k)!.score < p.score) best.set(k, p);
  }

  return [...best.values()].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}
