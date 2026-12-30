// Ce que React et Zustand écrivent en fonctions : un composant, un magasin. On les lit comme des classes,
// pour que tout le reste (écrans, séquences, diagrammes) les traite comme ceux d'Angular.
import type { Arg, Call, Fn, Markup, MarkupAct, Str, TypeDecl } from '../model.ts';
import {
  annotation,
  compact,
  emptyFn,
  emptyType,
  fld,
  identsIn,
  kids,
  line,
  mkCall,
  mkField,
  type N,
} from './common.ts';
import type { Tools } from './angular.ts';

const MAX_WRAPPERS = 4;
const MAX_NESTED_CALLS = 6;
/** Longueurs gardées du code et des libellés. */
const MAX_EXPRESSION = 2000;
const MAX_BODY = 4000;
const MAX_INIT = 6000;
const MAX_TEXT = 46;
const MAX_LABEL = 70;

const FUNCTION_NODE =
  /^(arrow_function|function_expression|function|function_declaration|method_definition)$/;

const WRAPPING_EXPRESSION = /^(parenthesized|as|satisfies|non_null|await)_expression$/;
const TYPE_ARGUMENTS = /<[\s\S]*$/;
const JSX_ELEMENT = /^jsx_(element|self_closing_element|fragment)$/;
const COMPONENT_WRAPPER = /^(React\.)?(memo|forwardRef|observer)$/;
const STRING_OR_NAME = /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(?<![\w$.])([A-Za-z_$][\w$]*)/g;
const OBJECT_KEY_COLON = /^\s*:(?!:)/;
const OBJECT_POSITION = /[{,]\s*$/;
const CALL_FOLLOWS = /^\s*(\?\.)?\(/;
const OPTIONAL_EMIT = /(?<=\.)(emit|set)\?\.\(/g;
const DOLLARS = /\$/g;
const UPPERCASE_START = /^[A-Z]/;
const CALLBACK_HOOK = /^use(Callback|Event|EffectEvent|DebouncedCallback)$/;
const QUESTION_MARKS = /\?/g;
const MUTATE_CALL = /^(mutate|mutateAsync)$/;
const MUTATION_TYPE = /Mutation$/;
const CAMEL_CASE_BOUNDARY = /([a-z\d])([A-Z])/g;
const DASHES = /[-_]/g;
const TEMPLATE_HOLE = /\$\{[^}]*\}/g;
const LOGICAL_OPERATOR = /&&|\|\||\?\?/;
const TRANSLATION_CALL = /^(t|i18n\.t|formatMessage)$/;
const KEY_SEPARATOR = /[.:]/;
const READABLE_VALUE_NODE = /^(identifier|member_expression|call_expression)$/;
const ICON_NAME = /icon$/i;
const BLANKS = /\s+/g;
const REPEATED_ELLIPSIS = /…(\s*…)+/g;
const LETTER_OR_DIGIT = /[\p{L}\d]/u;
const BRACED_REFERENCE = /^\{\s*([\w$.]+)\s*(\?\?.*|\|\|.*)?\}$/;
const THIS_MEMBER = /^this\.([\w$]+)$/;
const REFERENCE_NODE = /^(identifier|member_expression)$/;
const BRACED_BODY = /^\{\s*([\s\S]*?);?\s*\}$/;
const TYPE_LIKE_NODE = /_annotation$|^type_|^comment$/;
const LINK_NAME = /^(Nav)?Link$|Link$/;
const ABSOLUTE_PATH_VALUE = /^["'{]?[\s"'`]*\//;
const HANDLER_PROPERTY = /^on[A-Z]|^handle[A-Z]|^(form)?[aA]ction$/;
const PASSIVE_EVENT = /Mouse|Pointer|Hover|Prefetch|KeyDown|KeyUp|Focus|Blur/;
const EVENT_CONTROL_CALL = /^\s*(e|event|ev)\.(stop|prevent)\w+\(\)\s*$/;
const SUBMIT_OR_ACTION = /submit|action/i;
const EVENT_PREFIX_LETTER = /^on([A-Z])/;
const CALLED_MEMBER = /this\.([\w$]+)(?:\.(?:mutate|emit|set))?\(/;
const HANDLER_PREFIX = /^(on|handle)(?=[A-Z])/;
const PRESENTATION_PROPERTY = /^(className|style|key|ref|schema|id|size|variant|asChild)$/;
const EVENT_PROPERTY = /^on[A-Z]/;
const JSX_TAG = /^jsx_(opening|closing)_element$/;
const KEY_END = /[:=\s]/;
const STORE_FACTORY = /^(create|createStore|createWithEqualityFn)(\(\))?$/;
const SPACES = /\s/g;

const QUERY_HOOK =
  /^(use\w*(Query|Mutation|SWR\w*)|\w*[qQ]ueryOptions|mutationOptions|fetchQuery|prefetchQuery|ensureQueryData)$/;

const SWR_HOOK = /SWR/;
const QUERY_FUNCTION_KEY = /^(queryFn|mutationFn)$/;
const ROUTER_FACTORY = /^(create(Browser|Hash|Memory|Static)Router|useRoutes)$/;
const FILE_ROUTE_FACTORY = /^create(Lazy)?FileRoute$/;
const ROUTE_FACTORY = /^createRoute$/;
const ROUTE_SUFFIX = /Route$/;
const ROUTE_CONTAINER = /^(Routes|Switch)$/;

const isFn = (n: N | null | undefined): boolean => !!n && FUNCTION_NODE.test(n.type);

const bare = (n: N | null | undefined): N | null => {
  let x = n ?? null;

  while (x && WRAPPING_EXPRESSION.test(x.type)) x = kids(x)[0] ?? null;

  return x;
};

const callee = (n: N | null) =>
  n?.type === 'call_expression' ? (fld(n, 'function')?.text.replace(TYPE_ARGUMENTS, '') ?? '') : '';

const argsOf = (n: N | null | undefined) => kids(n && fld(n, 'arguments'));
const HOOK = /^(?:[\w$]+\.)*(use[A-Z][\w$]*)$/;
const isJsx = (n: N) => JSX_ELEMENT.test(n.type);
const up = (s: string) => s[0].toUpperCase() + s.slice(1);

/** La fonction d'un composant, sortie de `memo(…)` et `forwardRef(…)`. */
function core(v: N | null): N | null {
  let x = bare(v);

  for (let i = 0; i < MAX_WRAPPERS && x?.type === 'call_expression' && COMPONENT_WRAPPER.test(callee(x)); i++)
    x = bare(argsOf(x)[0]);

  return isFn(x) ? x : null;
}

const draws = (f: N): boolean => {
  const st = [fld(f, 'body')];

  while (st.length) {
    const n = st.pop();

    if (!n) continue;
    if (isJsx(n)) return true;
    st.push(...kids(n));
  }

  return false;
};

/** Comment lire un nom du composant une fois celui-ci récrit en classe. */
interface Name {
  read: string;
  call: string;
}
type Scope = Map<string, Name | string>;

/** Le même texte, où chaque nom du composant devient un membre : `setOpen(true)` → `this.open.set(true)`. */
function rewrite(text: string, names: Scope): string {
  return text
    .replace(STRING_OR_NAME, (all, str: string | undefined, id: string, at: number) => {
      if (str || !names.has(id)) return all;
      const rest = text.slice(at + all.length);

      // La clé d'un objet n'est pas une lecture.
      if (OBJECT_KEY_COLON.test(rest) && OBJECT_POSITION.test(text.slice(0, at))) return all;
      const n = names.get(id)!;

      if (typeof n === 'string') return n || all;

      return CALL_FOLLOWS.test(rest) ? n.call : n.read;
    })
    .replace(OPTIONAL_EMIT, '$1(');
}

/** Réécrit les appels d'une fonction, sur place : leur position et leurs adresses restent. */
function adopt(fn: Fn, names: Scope): Fn {
  const mine = new Map(
    [...names].filter(
      ([k]) =>
        !fn.parameters.some((p) =>
          new RegExp(`(?<![\\w$.])${k.replace(DOLLARS, '\\$')}(?![\\w$])`).test(p.name),
        ) && !(fn.kind === 'method' && fn.locals[k]),
    ),
  );

  for (const c of fn.calls) {
    if (c.receiver === undefined) {
      const n = mine.get(c.name);

      if (n && typeof n !== 'string') {
        const i = n.call.lastIndexOf('.');

        c.receiver = n.call.slice(0, i);
        c.name = n.call.slice(i + 1);
      }
    } else c.receiver = rewrite(c.receiver, mine);
    for (const a of c.argumentList) a.text = rewrite(a.text, mine);
  }

  for (const l of fn.loops) l.over = rewrite(l.over, mine);
  for (const l of Object.values(fn.locals)) l.text = rewrite(l.text, mine);
  fn.body = rewrite(fn.body, mine);

  return fn;
}

/** Hooks dont le résultat est l'adresse courante. */
const ADDRESS = /^use(Params|SearchParams|Location|Search|Match|RouterState|PathParams)$/;
const QUIET = /^use(Ref|Id|Navigate|Router|QueryClient|Context|DebugValue|ImperativeHandle)$/;
const EFFECT = /^use(Effect|LayoutEffect|InsertionEffect|Mount)$/;

/** Un composant, lu comme une classe : ses hooks sont des champs, ses fonctions des méthodes. */
export function component(
  name: string,
  v: N | null,
  file: string,
  at: N,
  tools: Tools,
): TypeDecl | undefined {
  return new ComponentReader(tools).run(name, v, file, at);
}

/** `useCart((s) => s.items)` : une seule donnée du magasin, ici `.items`. */
function selectedPath(val: N, hook: string): string {
  const pick = bare(argsOf(val)[0]);

  const from =
    isFn(pick) && hook !== 'useMemo'
      ? kids(fld(pick!, 'parameters') ?? fld(pick!, 'parameter'))[0]
      : undefined;

  const sel = from ? bare(fld(pick!, 'body')) : null;
  const root = from && (fld(from, 'pattern') ?? from).text;

  return (
    (sel?.type === 'member_expression' &&
      root &&
      new RegExp(`^${root}((?:\\??\\.[\\w$]+)+)$`).exec(compact(sel))?.[1].replace(QUESTION_MARKS, '')) ||
    ''
  );
}

class ComponentReader {
  private readonly tools: Tools;
  // ---- Ses méthodes, et ce qui reste : le corps, lu comme sa création
  private all!: Fn;
  private declaration!: N;
  private type!: TypeDecl;
  private readonly names: Scope = new Map();
  private body!: N | null;
  private whole = '';
  // ---- Ce qu'il déclare
  private readonly inner: { name: string; at: N; declaration: N; hidden?: boolean }[] = [];
  private readonly effects: N[] = [];
  private stmts!: N[];

  constructor(tools: Tools) {
    this.tools = tools;
  }

  run(name: string, v: N | null, file: string, at: N): TypeDecl | undefined {
    if (!UPPERCASE_START.test(name) && name !== 'default') return undefined;

    const f = core(v);

    if (!f || !draws(f)) return undefined;
    this.declaration = f;

    this.type = emptyType(name, 'class', 'typescript', file, at);

    this.type.annotations = [annotation('Component', '')];

    this.body = fld(this.declaration, 'body');

    // ---- Ce que donne le parent
    const first = kids(fld(this.declaration, 'parameters') ?? fld(this.declaration, 'parameter'))[0];

    const pat = first && (fld(first, 'pattern') ?? first);

    if (pat?.type === 'object_pattern')
      for (const p of this.patterns(pat)) this.addProperty(p.key, p.local, p.node);
    else if (pat?.type === 'identifier') {
      this.whole = pat.text;
      for (const m of new Set(
        [...(this.body?.text ?? '').matchAll(new RegExp(`(?<![\\w$.])${this.whole}\\.([\\w$]+)`, 'g'))].map(
          (x) => x[1],
        ),
      ))
        this.add(m, '', first, undefined, 'Input');
      this.names.set(this.whole, { read: 'this', call: 'this' });
    }

    this.stmts = this.body?.type === 'statement_block' ? kids(this.body) : [];

    this.readStatements();
    this.readBody();
    this.readMutations();
    if (this.all.calls.length || this.all.references.length) this.type.methods.push(this.all);

    this.type.markup = markup(this.declaration, this.names, this.all, this.tools);

    return this.type;
  }

  private readStatements(): void {
    for (const s of this.stmts) {
      if (s.type === 'function_declaration') {
        const n = fld(s, 'name')!.text;

        this.names.set(n, this.member(n));
        this.inner.push({ name: n, at: s, declaration: s });
        continue;
      }

      if (s.type === 'expression_statement') {
        const c = bare(kids(s)[0]);

        if (EFFECT.test(HOOK.exec(callee(c))?.[1] ?? '') && isFn(bare(argsOf(c)[0])))
          this.effects.push(bare(argsOf(c)[0])!);
        continue;
      }

      for (const d of kids(s).filter((k) => k.type === 'variable_declarator')) {
        this.readDeclaration(d);
      }
    }
  }

  /** Ce que rend un crochet : `const x = useX()`, `const [x, setX] = …`, `const { x } = …`. */
  private readHook(d: N, to: N, val: N, hook: string): void {
    const type = ADDRESS.test(hook) ? 'ActivatedRoute' : hook;
    const path = selectedPath(val, hook);

    if (path && to.type === 'identifier') {
      this.add(hook, type, d, val);
      this.names.set(to.text, { read: `this.${hook}${path}`, call: `this.${hook}${path}` });

      return;
    }

    if (to.type === 'array_pattern') {
      const [x, set] = kids(to);
      const id = x?.type === 'identifier' ? x.text : hook;

      this.add(id, type, d, val);
      this.names.set(id, this.member(id));
      if (set?.type === 'identifier')
        this.names.set(set.text, { read: `this.${id}.set`, call: `this.${id}.set` });

      return;
    }

    if (to.type === 'object_pattern') {
      const ps = this.patterns(to);
      const data = ps.find((p) => p.key === 'data');
      const id = this.fresh(data && data.local !== 'data' ? data.local : hook);

      this.add(id, type, d, val);
      for (const p of ps)
        this.names.set(p.local, { read: `this.${id}.${p.key}`, call: `this.${id}.${p.key}` });

      return;
    }

    this.add(to.text, type, d, val);
    this.names.set(to.text, this.member(to.text));
  }

  private fresh(n: string): string {
    let k = n;

    for (let i = 2; this.type.fields.some((x) => x.name === k); i++) k = `${n}${i}`;

    return k;
  }

  private readDeclaration(d: N): void {
    const to = fld(d, 'name')!;
    const val = bare(fld(d, 'value'));

    if (!val) return;
    const hook = HOOK.exec(callee(val))?.[1];
    const a = argsOf(val);

    if (isFn(val) || (hook && CALLBACK_HOOK.test(hook) && isFn(bare(a[0])))) {
      this.names.set(to.text, this.member(to.text));
      this.inner.push({ name: to.text, at: d, declaration: isFn(val) ? val : bare(a[0])! });

      return;
    }

    if (hook) {
      this.readHook(d, to, val, hook);

      return;
    }

    if (to.type === 'identifier') {
      this.add(to.text, '', d, val);
      this.names.set(to.text, this.member(to.text));
    } else if (to.type === 'object_pattern')
      for (const p of this.patterns(to)) {
        if (val.text === this.whole && this.whole) this.addProperty(p.key.split('.')[0], p.local, p.node);
        else {
          this.add(p.local, '', d, `(${compact(val, MAX_EXPRESSION)}).${p.key}`);
          this.names.set(p.local, this.member(p.local));
        }
      }
    else if (to.type === 'array_pattern')
      for (const k of kids(to))
        if (k.type === 'identifier') {
          this.add(k.text, '', d, val);
          this.names.set(k.text, this.member(k.text));
        }
  }

  private readBody(): void {
    this.all = this.tools.fill(
      emptyFn('<init>', 'constructor', this.body ?? this.declaration),
      this.declaration,
    );

    this.all.parameters = [];

    this.all.visibility = 'private';

    const ranges = this.inner.map((m) => m.declaration);

    for (const m of this.inner)
      this.type.methods.push(
        adopt(this.tools.fill(emptyFn(m.name, 'method', m.at), m.declaration), this.names),
      );

    for (const e of this.effects) {
      const m = adopt(this.tools.fill(emptyFn('useEffect', 'method', e), e), this.names);

      m.visibility = 'private';
      this.type.methods.push(m);
      ranges.push(e);
    }

    this.all.calls = this.all.calls.filter((c) => !ranges.some((r) => this.inside(c, r)));

    adopt(this.all, this.names);

    this.all.body = '';

    for (const x of this.type.fields) if (x.initializer) x.initializer = rewrite(x.initializer, this.names);
  }

  private readMutations(): void {
    // `const del = useDeleteLoan({ onSuccess })` puis `del.mutate(id)` : l'envoi, et ce qui le suit, forment une méthode.
    for (const x of this.type.fields) {
      if (!HOOK.test(x.type) || x.type === 'useMemo') continue;
      const sends = (c: Call) => c.receiver === `this.${x.name}` && MUTATE_CALL.test(c.name);
      const span = x.span!;
      const mine = this.all.calls.filter((c) => c.start >= span[0] && c.end <= span[1]);

      const used =
        MUTATION_TYPE.test(x.type) ||
        [...this.type.methods.flatMap((m) => m.calls), ...this.all.calls].some(sends) ||
        new RegExp(
          `(?<![\\w$.])${[...this.names].find(([, n]) => typeof n !== 'string' && n.read === `this.${x.name}`)?.[0] ?? '\\0'}\\.mutate`,
        ).test(this.body?.text ?? '');

      if (!used) continue;
      x.annotations.push(annotation('envoi', ''));

      const m: Fn = {
        ...emptyFn(`${x.name}.mutate`, 'method', this.declaration),
        visibility: 'private',
        line: x.line,
        endLine: x.endLine ?? x.line,
        span,
        calls: mine,
        body: x.initializer ?? '',
        parameters: [],
      };

      // Ce qu'elle fait en réussissant n'est pas ce qu'elle montre.
      x.initializer = `${x.type}()`;
      this.type.methods.push(m);
      this.all.calls = this.all.calls.filter((c) => !mine.includes(c));
    }
  }

  private add(n: string, type: string, node: N, init?: N | string | null, note?: string): void {
    if (!this.type.fields.some((x) => x.name === n))
      this.type.fields.push(
        mkField(n, type, node, {
          visibility: note === 'Input' ? 'public' : 'private',
          ...(init ? { initializer: typeof init === 'string' ? init : compact(init, MAX_INIT) } : {}),
          ...(note ? { annotations: [annotation(note, '')] } : {}),
        }),
      );
  }

  private member(n: string): Name {
    return { read: `this.${n}`, call: `this.${n}` };
  }

  private patterns(p: N | null): { key: string; local: string; node: N }[] {
    return kids(p).flatMap((k) => {
      if (k.type === 'shorthand_property_identifier_pattern')
        return [{ key: k.text, local: k.text, node: k }];

      if (k.type === 'object_assignment_pattern') {
        const l = fld(k, 'left')!.text;

        return [{ key: l, local: l, node: k }];
      }

      if (k.type === 'pair_pattern') {
        const key = fld(k, 'key')!.text;
        const val = fld(k, 'value')!;

        if (val.type === 'object_pattern')
          return this.patterns(val).map((x) => ({ ...x, key: `${key}.${x.key}` }));

        return [{ key, local: (fld(val, 'left') ?? val).text, node: k }];
      }

      return [];
    });
  }

  private addProperty(key: string, local: string, node: N): void {
    this.add(key, '', node, undefined, 'Input');
    this.names.set(local, { read: `this.${key}`, call: `this.${key}.emit` });
  }

  private inside(c: { start: number; end: number }, n: N): boolean {
    return c.start >= n.startIndex && c.end <= n.endIndex;
  }
}

/** Ce que le JSX d'un composant affiche, et ce qu'on peut y faire. */
function markup(f: N, names: Scope, all: Fn, tools: Tools): Markup {
  return new MarkupReader(f, names, all, tools).run();
}

interface ReadAttributeInput {
  attribute: { name: string; node: N };
  to: { name: string; node: N } | undefined;
  scope: Scope;
  node: N;
  label: string;
  child: string | undefined;
  given: { [k: string]: string };
  code: (e: N, s?: Scope) => string;
}

class MarkupReader {
  private readonly names: Scope;
  private readonly declaration: N;
  private readonly all: Fn;
  private readonly tools: Tools;
  private readonly out: Markup = { actions: [], shows: [], children: [] };
  private readonly seen = new Map<number, boolean>();

  constructor(f: N, names: Scope, all: Fn, tools: Tools) {
    this.names = names;
    this.declaration = f;
    this.all = all;
    this.tools = tools;
  }

  run(): Markup {
    this.walk(fld(this.declaration, 'body')!, this.names);

    return this.out;
  }

  private readonly holdsJsx = (n: N): boolean => {
    const o = this.seen.get(n.id);

    if (o !== undefined) return o;
    const r = isJsx(n) || kids(n).some(this.holdsJsx);

    this.seen.set(n.id, r);

    return r;
  };

  private words(s: string): string {
    return up(s.replace(CAMEL_CASE_BOUNDARY, '$1 $2').replace(DASHES, ' ').toLowerCase());
  }

  private tagOf(n: N): { name: string; attrs: N[] } {
    const o = n.type === 'jsx_element' ? kids(n).find((k) => k.type === 'jsx_opening_element')! : n;

    return { name: fld(o, 'name')?.text ?? '', attrs: kids(o).filter((k) => k.type === 'jsx_attribute') };
  }

  private attrsOf(n: N): { name: string; node: N }[] {
    return this.tagOf(n).attrs.map((a) => {
      const [k, v] = kids(a);

      return { name: k.text, node: v?.type === 'jsx_expression' ? (kids(v)[0] ?? null) : (v ?? null) };
    });
  }

  private literal(n: N | null): string {
    const x = bare(n);

    if (!x) return '';
    if (x.type === 'string') return x.text.slice(1, -1);
    if (x.type === 'template_string') return x.text.slice(1, -1).replace(TEMPLATE_HOLE, '…');
    if (x.type === 'ternary_expression')
      return [this.literal(fld(x, 'consequence')), this.literal(fld(x, 'alternative'))]
        .filter(Boolean)
        .join(' / ');
    if (x.type === 'binary_expression' && LOGICAL_OPERATOR.test(fld(x, 'operator')?.text ?? ''))
      return this.literal(fld(x, 'right'));
    // `t('orders.save')` : la clé de traduction, à défaut du texte.
    if (x.type === 'call_expression' && TRANSLATION_CALL.test(callee(x)))
      return this.literal(argsOf(x)[0]).split(KEY_SEPARATOR).at(-1)!.replace(DASHES, ' ');

    return isJsx(x) ? this.said(x) : '';
  }

  private inText(n: N): string {
    return kids(n)
      .map((k): string =>
        k.type === 'jsx_text'
          ? k.text
          : k.type === 'jsx_expression'
            ? kids(k)[0]
              ? this.literal(kids(k)[0]) || (READABLE_VALUE_NODE.test(kids(k)[0].type) ? '…' : '')
              : ''
            : isJsx(k)
              ? ICON_NAME.test(this.tagOf(k).name)
                ? ''
                : this.inText(k)
              : '',
      )
      .filter((s) => s.trim())
      .join(' ')
      .replace(BLANKS, ' ')
      .replace(REPEATED_ELLIPSIS, '…')
      .trim();
  }

  private short(s: string): string {
    return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1).trimEnd()}…` : s;
  }

  private attributeOf(n: N, ...ks: string[]): string {
    const as = this.attrsOf(n);

    for (const k of ks) {
      const s = this.literal(as.find((a) => a.name === k)?.node ?? null);

      if (s) return s;
    }

    return '';
  }

  private said(n: N): string {
    const own = this.inText(n);

    return this.short(
      this.attributeOf(n, 'aria-label') ||
        (LETTER_OR_DIGIT.test(own) && own.length < MAX_LABEL ? own : '') ||
        this.attributeOf(n, 'label', 'title', 'placeholder', 'alt', 'text', 'name'),
    );
  }

  /** `<button>{confirmText ?? 'Continuer'}</button>` : le texte vient du parent. */
  private valueOf(n: N): string | undefined {
    for (const k of kids(n))
      if (k.type === 'jsx_expression') {
        const m = BRACED_REFERENCE.exec(compact(k))?.[1];
        const r = m && THIS_MEMBER.exec(rewrite(m, this.names))?.[1];

        if (r) return r;
      }

    return undefined;
  }

  private submit(n: N): string {
    const st = [n];

    while (st.length) {
      const x = st.shift()!;

      if (
        isJsx(x) &&
        (this.attributeOf(x, 'type') === 'submit' ||
          (this.tagOf(x).name === 'button' && !this.attributeOf(x, 'type'))) &&
        this.said(x)
      )
        return this.said(x);
      st.push(...kids(x));
    }

    return '';
  }

  /** Le bouton d'envoi est parfois à côté du formulaire, pas dedans. */
  private anySubmit(): string {
    for (const x of this.declaration.descendantsOfType(['jsx_element', 'jsx_self_closing_element']))
      if (x && this.attributeOf(x, 'type') === 'submit' && this.said(x)) return this.said(x);

    return '';
  }

  private handlerOf(n: N, sc: Scope): Pick<MarkupAct, 'code' | 'does'> | undefined {
    const x = bare(n);

    if (!x) return undefined;
    const bind = (e: string) => rewrite(e, sc);

    if (REFERENCE_NODE.test(x.type)) return { code: `${bind(`${compact(x)}(`)})` };
    if (!isFn(x)) return x.type === 'call_expression' ? { code: bind(compact(x)) } : undefined;
    const own: Scope = new Map(sc);

    for (const p of kids(fld(x, 'parameters') ?? fld(x, 'parameter')))
      for (const i of identsIn(p)) own.delete(i);
    const b = fld(x, 'body')!;
    const code = rewrite(compact(b, MAX_BODY), own).replace(BRACED_BODY, '$1');
    const calls = this.all.calls.filter((c) => c.start >= b.startIndex && c.end <= b.endIndex);

    return { code, does: { ...emptyFn('', 'method', x), body: code, calls } };
  }

  private walk(n: N, sc: Scope, near?: string): void {
    if (TYPE_LIKE_NODE.test(n.type)) return;
    const code = (e: N, s = sc) => rewrite(compact(e, MAX_EXPRESSION), s);

    if (isJsx(n)) {
      this.readElement(n, near, code, sc);

      return;
    }

    if (n.type === 'jsx_expression') {
      const e = kids(n)[0];

      if (!e) return;

      if (!this.holdsJsx(e)) {
        if (!isFn(bare(e))) this.out.shows.push({ code: code(e), line: line(e) });

        return;
      }

      this.walk(e, sc, near);

      return;
    }

    if (n.type === 'call_expression' && this.readList(n, sc, near, code)) return;

    if ((n.type === 'ternary_expression' || n.type === 'if_statement') && this.holdsJsx(n))
      this.out.shows.push({ code: code(fld(n, 'condition')!), line: line(n) });

    if (n.type === 'binary_expression' && this.holdsJsx(n)) {
      this.out.shows.push({ code: code(fld(n, 'left')!), line: line(n) });
      this.walk(fld(n, 'right')!, sc, near);

      return;
    }

    if (isFn(n) && n.id !== this.declaration.id) {
      const own: Scope = new Map(sc);

      for (const p of kids(fld(n, 'parameters') ?? fld(n, 'parameter')))
        for (const i of identsIn(p)) own.delete(i);
      this.walk(fld(n, 'body')!, own, near);

      return;
    }

    for (const k of kids(n)) if (this.holdsJsx(k)) this.walk(k, sc, near);
  }

  /** `items.map((item) => <li>{item.name}</li>)` : `item` se lit comme `items`. */
  private readList(n: N, sc: Scope, near: string | undefined, code: (e: N) => string): boolean {
    const c = fld(n, 'function');
    const fnArg = argsOf(n).map(bare).find(isFn);

    if (c?.type !== 'member_expression' || !fnArg || !this.holdsJsx(fnArg)) return false;
    const over = code(fld(c, 'object')!);
    const own: Scope = new Map(sc);
    const p = kids(fld(fnArg, 'parameters') ?? fld(fnArg, 'parameter'));
    const one = p[0] && (fld(p[0], 'pattern') ?? p[0]);

    if (one?.type === 'object_pattern')
      for (const k of kids(one)) own.set(k.text.split(KEY_END)[0], `(${over}).${k.text.split(KEY_END)[0]}`);
    else if (one) own.set(one.text, `(${over})`);
    for (const q of p.slice(1)) for (const i of identsIn(q)) own.delete(i);
    this.out.shows.push({ code: over, line: line(n) });
    this.walk(fld(fnArg, 'body')!, own, near);

    return true;
  }

  private readElement(n: N, near: string | undefined, code: (e: N, s?: Scope) => string, sc: Scope): void {
    const { name } = this.tagOf(n);
    const as = this.attrsOf(n);
    const child = UPPERCASE_START.test(name) ? name : undefined;

    if (child && !this.out.children.includes(child)) this.out.children.push(child);
    const label = this.said(n);

    const given = Object.fromEntries(
      as.flatMap((a) => {
        const s = this.literal(a.node);

        return s ? [[a.name, s]] : [];
      }),
    );

    const to = LINK_NAME.test(name)
      ? as.find((a) => a.name === 'to' || a.name === 'href')
      : name === 'a'
        ? as.find((a) => a.name === 'href' && ABSOLUTE_PATH_VALUE.test(a.node?.text ?? ''))
        : undefined;

    if (to?.node) {
      const a = this.tools.readArgument(to.node);

      this.out.actions.push({
        label: label || near || '',
        event: 'lien',
        code: '',
        line: line(n),
        to: address(a),
        ...(a.string ? {} : { code: code(to.node) }),
      });
    }

    for (const a of as) {
      this.readAttribute({ attribute: a, to, scope: sc, node: n, label, child, given, code });
    }

    for (const k of kids(n)) if (!JSX_TAG.test(k.type)) this.walk(k, sc, label);
  }

  private readAttribute({
    attribute: a,
    to,
    scope: sc,
    node: n,
    label,
    child,
    given,
    code,
  }: ReadAttributeInput): void {
    if (!a.node || a === to) return;
    const v = bare(a.node)!;

    if (HANDLER_PROPERTY.test(a.name) && !PASSIVE_EVENT.test(a.name) && v.type !== 'string') {
      const h = this.handlerOf(a.node, sc);

      if (!h || EVENT_CONTROL_CALL.test(h.code)) return;

      const event = SUBMIT_OR_ACTION.test(a.name)
        ? 'submit'
        : a.name.replace(EVENT_PREFIX_LETTER, (_, c: string) => c.toLowerCase());

      const called = CALLED_MEMBER.exec(h.code)?.[1];

      this.out.actions.push({
        label:
          (event === 'submit' ? this.submit(n) || this.anySubmit() : '') ||
          label ||
          (child ? '' : this.words(called ?? a.name.replace(HANDLER_PREFIX, ''))),
        event,
        property: a.name,
        line: line(n),
        ...h,
        ...(this.valueOf(n) ? { value: this.valueOf(n) } : {}),
        ...(child ? { child, given } : {}),
      });

      if (h.does || v.type !== 'identifier') return;
    } else if (v.type !== 'string' && !PRESENTATION_PROPERTY.test(a.name) && !isFn(v)) {
      if (!this.holdsJsx(v)) this.out.shows.push({ code: code(v), line: line(v) });
    }

    if (!EVENT_PROPERTY.test(a.name)) this.walk(v, sc, label);
  }
}

/** L'adresse d'un `to="/x"` ou d'un `to={{ pathname: '/x' }}`. */
const address = (a: Arg): Str | undefined =>
  a.properties?.pathname?.string ?? a.properties?.to?.string ?? a.string;

/** Un magasin Zustand : `create<T>()(persist((set, get) => ({ … })))`. */
export function zustand(name: string, v: N | null, file: string, at: N, tools: Tools): TypeDecl | undefined {
  let x = bare(v);

  if (!STORE_FACTORY.test(callee(x).replace(SPACES, ''))) return undefined;
  for (let i = 0; i < MAX_NESTED_CALLS && x?.type === 'call_expression'; i++) x = bare(argsOf(x)[0]);
  if (!isFn(x)) return undefined;
  const t = emptyType(name, 'class', 'typescript', file, at);

  t.annotations = [annotation('zustand', '')];

  const params = kids(fld(x!, 'parameters') ?? fld(x!, 'parameter')).map(
    (p) => (fld(p, 'pattern') ?? p).text,
  );

  const get = params[1] ?? 'get';

  const own = (s: string) =>
    s.replace(new RegExp(`(?<![\\w$.])${get.replace(DOLLARS, '\\$')}\\(\\)`, 'g'), 'this');

  const body = bare(fld(x!, 'body'));

  const obj =
    body?.type === 'statement_block'
      ? bare(
          kids(
            kids(body)
              .filter((k) => k.type === 'return_statement')
              .at(-1),
          )[0],
        )
      : body;

  const read = (o: N | null): void => {
    for (const p of kids(o)) {
      readStoreProperty({ property: p, tools, own, type: t, name, read });
    }
  };

  read(obj);

  return t.fields.length || t.methods.length ? t : undefined;
}

interface ReadStorePropertyInput {
  property: N;
  tools: Tools;
  own: (s: string) => string;
  type: TypeDecl;
  name: string;
  read: (o: N | null) => void;
}

function readStoreProperty({ property: p, tools, own, type: t, name, read }: ReadStorePropertyInput): void {
  const key =
    (fld(p, 'key') ?? fld(p, 'name'))?.text ?? (p.type === 'shorthand_property_identifier' ? p.text : '');

  if (!key) return;
  const val = p.type === 'method_definition' ? p : bare(fld(p, 'value'));

  if (isFn(val)) {
    const m = tools.fill(emptyFn(key, 'method', p), val!);

    for (const c of m.calls) {
      if (c.receiver) c.receiver = own(c.receiver);
      for (const a of c.argumentList) a.text = own(a.text);
    }

    for (const l of Object.values(m.locals)) l.text = own(l.text);
    m.body = own(m.body);
    if (!t.methods.some((q) => q.name === key)) t.methods.push(m);

    return;
  }

  // `auth: { user, setUser() {} }` : une partie du magasin, avec ses propres fonctions.
  const part =
    val?.type === 'object' &&
    kids(val).some((q) => q.type === 'method_definition' || isFn(bare(fld(q, 'value'))));

  if (!t.fields.some((q) => q.name === key))
    t.fields.push(
      mkField(key, part ? name : '', p, {
        initializer: part ? undefined : compact(val, MAX_EXPRESSION),
        annotations: [annotation('état', '')],
      }),
    );
  if (part) read(val);
}

/** `queryFn: getLoans` : la fonction est donnée sans être appelée ; la bibliothèque s'en charge. */
export function given(n: N, name: string): Call[] {
  if (!QUERY_HOOK.test(name)) return [];

  return argsOf(n).flatMap((a, i) => {
    if (SWR_HOOK.test(name)) {
      const x = bare(a);

      return i && x?.type === 'identifier' ? [mkCall(x, x.text, undefined, [])] : [];
    }

    return kids(bare(a)).flatMap((p) => {
      const x = bare(fld(p, 'value'));

      if (!x || !QUERY_FUNCTION_KEY.test(fld(p, 'key')?.text ?? '')) return [];

      return x.type === 'identifier'
        ? [mkCall(x, x.text, undefined, [])]
        : x.type === 'member_expression'
          ? [mkCall(x, fld(x, 'property')!.text, compact(fld(x, 'object')), [])]
          : [];
    });
  });
}

/** Tables de routes : `createBrowserRouter([…])`, `<Routes>`, `createFileRoute('/x')({…})`, `createRoute({…})`. */
export function routesOf(n: N, name: string, tools: Tools): Arg | undefined {
  const a = argsOf(n);

  if (ROUTER_FACTORY.test(name) && a[0]) {
    const x = bare(a[0]);

    if (x?.type === 'array') return tools.readArgument(x);
    if (callee(x) === 'createRoutesFromElements')
      return { text: '', start: n.startIndex, end: n.endIndex, items: rowsOf(argsOf(x), tools) };

    return undefined;
  }

  const mark = (props: Record<string, Arg>, at: N): Arg => ({
    text: '',
    start: at.startIndex,
    end: at.endIndex,
    items: [{ text: '', start: at.startIndex, end: at.endIndex, properties: props }],
  });

  const f = bare(fld(n, 'function'));

  if (f?.type === 'call_expression' && FILE_ROUTE_FACTORY.test(callee(f))) {
    const o = tools.readArgument(a[0]);
    const id = argsOf(f)[0];

    return o.properties && id ? mark({ ...o.properties, fileRoute: tools.readArgument(id) }, n) : undefined;
  }

  if (ROUTE_FACTORY.test(name) && a[0]) {
    const o = tools.readArgument(a[0]);

    return o.properties?.getParentRoute ? mark(o.properties, n) : undefined;
  }

  return undefined;
}

const rowsOf = (xs: N[], tools: Tools): Arg[] =>
  xs.flatMap((x): Arg[] => {
    if (!isJsx(x)) return [];
    const inner = kids(x).filter(isJsx);

    if (x.type === 'jsx_fragment') return rowsOf(inner, tools);
    const o = x.type === 'jsx_element' ? kids(x)[0] : x;

    if (!ROUTE_SUFFIX.test(fld(o, 'name')?.text ?? '')) return [];
    const props: Record<string, Arg> = Object.create(null);

    for (const at of kids(o).filter((k) => k.type === 'jsx_attribute')) {
      const [k, v] = kids(at);
      const e = v?.type === 'jsx_expression' ? kids(v)[0] : v;

      props[k.text] = e ? tools.readArgument(e) : { text: 'true', start: at.startIndex, end: at.endIndex };
    }

    const deeper = rowsOf(inner, tools);

    if (deeper.length) props.children = { text: '', start: x.startIndex, end: x.endIndex, items: deeper };

    return [{ text: '', start: x.startIndex, end: x.endIndex, properties: props }];
  });

/** `<Routes>…</Routes>` écrit dans un composant. */
export function routesIn(n: N, tools: Tools): Arg | undefined {
  if (n.type !== 'jsx_element' || !ROUTE_CONTAINER.test(fld(kids(n)[0], 'name')?.text ?? ''))
    return undefined;
  const r = rowsOf(kids(n), tools);

  return r.length ? { text: '', start: n.startIndex, end: n.endIndex, items: r } : undefined;
}
