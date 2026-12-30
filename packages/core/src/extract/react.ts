// Ce que React et Zustand écrivent en fonctions : un composant, un magasin. On les lit comme des classes,
// pour que tout le reste (écrans, séquences, diagrammes) les traite comme ceux d'Angular.
import type {
  Argument,
  Call,
  Callable,
  Markup,
  MarkupAction,
  PartialText,
  TypeDeclaration,
} from '../model.ts';
import {
  annotation,
  compact,
  emptyCallable,
  emptyType,
  field,
  identifiersIn,
  children,
  line,
  makeCall,
  makeField,
  type SyntaxNode,
} from './common.ts';
import type { Tools } from './angular.ts';

const MAX_WRAPPERS = 4;
const MAX_NESTED_CALLS = 6;
/** Longueurs gardées du code et des libellés. */
const MAX_EXPRESSION = 2000;
const MAX_BODY = 4000;
const MAX_INITIALIZER_TEXT = 6000;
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

const isFunction = (node: SyntaxNode | null | undefined): boolean => !!node && FUNCTION_NODE.test(node.type);

const bare = (node: SyntaxNode | null | undefined): SyntaxNode | null => {
  let bareNode = node ?? null;

  while (bareNode && WRAPPING_EXPRESSION.test(bareNode.type)) bareNode = children(bareNode)[0] ?? null;

  return bareNode;
};

const callee = (node: SyntaxNode | null) =>
  node?.type === 'call_expression' ? (field(node, 'function')?.text.replace(TYPE_ARGUMENTS, '') ?? '') : '';

const argumentListOf = (node: SyntaxNode | null | undefined) => children(node && field(node, 'arguments'));
const HOOK = /^(?:[\w$]+\.)*(use[A-Z][\w$]*)$/;
const isJsx = (node: SyntaxNode) => JSX_ELEMENT.test(node.type);
const up = (text: string) => text[0].toUpperCase() + text.slice(1);

/** La fonction d'un composant, sortie de `memo(…)` et `forwardRef(…)`. */
function core(node: SyntaxNode | null): SyntaxNode | null {
  let bareNode = bare(node);

  for (
    let index = 0;
    index < MAX_WRAPPERS && bareNode?.type === 'call_expression' && COMPONENT_WRAPPER.test(callee(bareNode));
    index++
  )
    bareNode = bare(argumentListOf(bareNode)[0]);

  return isFunction(bareNode) ? bareNode : null;
}

const draws = (node: SyntaxNode): boolean => {
  const nodes = [field(node, 'body')];

  while (nodes.length) {
    const node = nodes.pop();

    if (!node) continue;
    if (isJsx(node)) return true;
    nodes.push(...children(node));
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
function rewrite(text: string, scope: Scope): string {
  return text
    .replace(STRING_OR_NAME, (all, string: string | undefined, id: string, at: number) => {
      if (string || !scope.has(id)) return all;
      const rest = text.slice(at + all.length);

      // La clé d'un objet n'est pas une lecture.
      if (OBJECT_KEY_COLON.test(rest) && OBJECT_POSITION.test(text.slice(0, at))) return all;
      const named = scope.get(id)!;

      if (typeof named === 'string') return named || all;

      return CALL_FOLLOWS.test(rest) ? named.call : named.read;
    })
    .replace(OPTIONAL_EMIT, '$1(');
}

/** Réécrit les appels d'une fonction, sur place : leur position et leurs adresses restent. */
function adopt(callable: Callable, scope: Scope): Callable {
  const mine = new Map(
    [...scope].filter(
      ([key]) =>
        !callable.parameters.some((parameter) =>
          new RegExp(`(?<![\\w$.])${key.replace(DOLLARS, '\\$')}(?![\\w$])`).test(parameter.name),
        ) && !(callable.kind === 'method' && callable.locals[key]),
    ),
  );

  for (const call of callable.calls) {
    if (call.receiver === undefined) {
      const named = mine.get(call.name);

      if (named && typeof named !== 'string') {
        const index = named.call.lastIndexOf('.');

        call.receiver = named.call.slice(0, index);
        call.name = named.call.slice(index + 1);
      }
    } else call.receiver = rewrite(call.receiver, mine);
    for (const argument of call.argumentList) argument.text = rewrite(argument.text, mine);
  }

  for (const loop of callable.loops) loop.over = rewrite(loop.over, mine);
  for (const local of Object.values(callable.locals)) local.text = rewrite(local.text, mine);
  callable.body = rewrite(callable.body, mine);

  return callable;
}

/** Hooks dont le résultat est l'adresse courante. */
const ADDRESS = /^use(Params|SearchParams|Location|Search|Match|RouterState|PathParams)$/;
const QUIET = /^use(Ref|Id|Navigate|Router|QueryClient|Context|DebugValue|ImperativeHandle)$/;
const EFFECT = /^use(Effect|LayoutEffect|InsertionEffect|Mount)$/;

/** Un composant, lu comme une classe : ses hooks sont des champs, ses fonctions des méthodes. */
export function component(
  name: string,
  node: SyntaxNode | null,
  file: string,
  at: SyntaxNode,
  tools: Tools,
): TypeDeclaration | undefined {
  return new ComponentReader(tools).run(name, node, file, at);
}

/** `useCart((s) => s.items)` : une seule donnée du magasin, ici `.items`. */
function selectedPath(value: SyntaxNode, hook: string): string {
  const pick = bare(argumentListOf(value)[0]);

  const from =
    isFunction(pick) && hook !== 'useMemo'
      ? children(field(pick!, 'parameters') ?? field(pick!, 'parameter'))[0]
      : undefined;

  const selected = from ? bare(field(pick!, 'body')) : null;
  const root = from && (field(from, 'pattern') ?? from).text;

  return (
    (selected?.type === 'member_expression' &&
      root &&
      new RegExp(`^${root}((?:\\??\\.[\\w$]+)+)$`)
        .exec(compact(selected))?.[1]
        .replace(QUESTION_MARKS, '')) ||
    ''
  );
}

class ComponentReader {
  private readonly tools: Tools;
  // ---- Ses méthodes, et ce qui reste : le corps, lu comme sa création
  private all!: Callable;
  private declaration!: SyntaxNode;
  private type!: TypeDeclaration;
  private readonly names: Scope = new Map();
  private body!: SyntaxNode | null;
  private whole = '';
  // ---- Ce qu'il déclare
  private readonly inner: { name: string; at: SyntaxNode; declaration: SyntaxNode; hidden?: boolean }[] = [];
  private readonly effects: SyntaxNode[] = [];
  private statements!: SyntaxNode[];

  constructor(tools: Tools) {
    this.tools = tools;
  }

  run(name: string, node: SyntaxNode | null, file: string, at: SyntaxNode): TypeDeclaration | undefined {
    if (!UPPERCASE_START.test(name) && name !== 'default') return undefined;

    const otherNode = core(node);

    if (!otherNode || !draws(otherNode)) return undefined;
    this.declaration = otherNode;

    this.type = emptyType(name, 'class', 'typescript', file, at);

    this.type.annotations = [annotation('Component', '')];

    this.body = field(this.declaration, 'body');

    // ---- Ce que donne le parent
    const first = children(field(this.declaration, 'parameters') ?? field(this.declaration, 'parameter'))[0];

    const pattern = first && (field(first, 'pattern') ?? first);

    if (pattern?.type === 'object_pattern')
      for (const otherPattern of this.patterns(pattern))
        this.addProperty(otherPattern.key, otherPattern.local, otherPattern.node);
    else if (pattern?.type === 'identifier') {
      this.whole = pattern.text;
      for (const member of new Set(
        [...(this.body?.text ?? '').matchAll(new RegExp(`(?<![\\w$.])${this.whole}\\.([\\w$]+)`, 'g'))].map(
          (match) => match[1],
        ),
      ))
        this.add(member, '', first, undefined, 'Input');
      this.names.set(this.whole, { read: 'this', call: 'this' });
    }

    this.statements = this.body?.type === 'statement_block' ? children(this.body) : [];

    this.readStatements();
    this.readBody();
    this.readMutations();
    if (this.all.calls.length || this.all.references.length) this.type.methods.push(this.all);

    this.type.markup = markup(this.declaration, this.names, this.all, this.tools);

    return this.type;
  }

  private readStatements(): void {
    for (const node of this.statements) {
      if (node.type === 'function_declaration') {
        const name = field(node, 'name')!.text;

        this.names.set(name, this.member(name));
        this.inner.push({ name, at: node, declaration: node });
        continue;
      }

      if (node.type === 'expression_statement') {
        const otherNode = bare(children(node)[0]);

        if (
          EFFECT.test(HOOK.exec(callee(otherNode))?.[1] ?? '') &&
          isFunction(bare(argumentListOf(otherNode)[0]))
        )
          this.effects.push(bare(argumentListOf(otherNode)[0])!);
        continue;
      }

      for (const otherNode of children(node).filter((node) => node.type === 'variable_declarator')) {
        this.readDeclaration(otherNode);
      }
    }
  }

  /** Ce que rend un crochet : `const x = useX()`, `const [x, setX] = …`, `const { x } = …`. */
  private readHook(node: SyntaxNode, to: SyntaxNode, value: SyntaxNode, hook: string): void {
    const type = ADDRESS.test(hook) ? 'ActivatedRoute' : hook;
    const path = selectedPath(value, hook);

    if (path && to.type === 'identifier') {
      this.add(hook, type, node, value);
      this.names.set(to.text, { read: `this.${hook}${path}`, call: `this.${hook}${path}` });

      return;
    }

    if (to.type === 'array_pattern') {
      const [otherNode, set] = children(to);
      const id = otherNode?.type === 'identifier' ? otherNode.text : hook;

      this.add(id, type, node, value);
      this.names.set(id, this.member(id));
      if (set?.type === 'identifier')
        this.names.set(set.text, { read: `this.${id}.set`, call: `this.${id}.set` });

      return;
    }

    if (to.type === 'object_pattern') {
      const bindings = this.patterns(to);
      const data = bindings.find((point) => point.key === 'data');
      const id = this.fresh(data && data.local !== 'data' ? data.local : hook);

      this.add(id, type, node, value);
      for (const point of bindings)
        this.names.set(point.local, { read: `this.${id}.${point.key}`, call: `this.${id}.${point.key}` });

      return;
    }

    this.add(to.text, type, node, value);
    this.names.set(to.text, this.member(to.text));
  }

  private fresh(name: string): string {
    let key = name;

    for (let index = 2; this.type.fields.some((field) => field.name === key); index++)
      key = `${name}${index}`;

    return key;
  }

  private readDeclaration(node: SyntaxNode): void {
    const to = field(node, 'name')!;
    const value = bare(field(node, 'value'));

    if (!value) return;
    const hook = HOOK.exec(callee(value))?.[1];
    const nodes = argumentListOf(value);

    if (isFunction(value) || (hook && CALLBACK_HOOK.test(hook) && isFunction(bare(nodes[0])))) {
      this.names.set(to.text, this.member(to.text));
      this.inner.push({ name: to.text, at: node, declaration: isFunction(value) ? value : bare(nodes[0])! });

      return;
    }

    if (hook) {
      this.readHook(node, to, value, hook);

      return;
    }

    if (to.type === 'identifier') {
      this.add(to.text, '', node, value);
      this.names.set(to.text, this.member(to.text));
    } else if (to.type === 'object_pattern')
      for (const pattern of this.patterns(to)) {
        if (value.text === this.whole && this.whole)
          this.addProperty(pattern.key.split('.')[0], pattern.local, pattern.node);
        else {
          this.add(pattern.local, '', node, `(${compact(value, MAX_EXPRESSION)}).${pattern.key}`);
          this.names.set(pattern.local, this.member(pattern.local));
        }
      }
    else if (to.type === 'array_pattern')
      for (const otherNode of children(to))
        if (otherNode.type === 'identifier') {
          this.add(otherNode.text, '', node, value);
          this.names.set(otherNode.text, this.member(otherNode.text));
        }
  }

  private readBody(): void {
    this.all = this.tools.fill(
      emptyCallable('<init>', 'constructor', this.body ?? this.declaration),
      this.declaration,
    );

    this.all.parameters = [];

    this.all.visibility = 'private';

    const ranges = this.inner.map((inner) => inner.declaration);

    for (const inner of this.inner)
      this.type.methods.push(
        adopt(this.tools.fill(emptyCallable(inner.name, 'method', inner.at), inner.declaration), this.names),
      );

    for (const node of this.effects) {
      const callable = adopt(this.tools.fill(emptyCallable('useEffect', 'method', node), node), this.names);

      callable.visibility = 'private';
      this.type.methods.push(callable);
      ranges.push(node);
    }

    this.all.calls = this.all.calls.filter((call) => !ranges.some((node) => this.inside(call, node)));

    adopt(this.all, this.names);

    this.all.body = '';

    for (const field of this.type.fields)
      if (field.initializer) field.initializer = rewrite(field.initializer, this.names);
  }

  private readMutations(): void {
    // `const del = useDeleteLoan({ onSuccess })` puis `del.mutate(id)` : l'envoi, et ce qui le suit, forment une méthode.
    for (const field of this.type.fields) {
      if (!HOOK.test(field.type) || field.type === 'useMemo') continue;
      const sends = (call: Call) => call.receiver === `this.${field.name}` && MUTATE_CALL.test(call.name);
      const span = field.span!;
      const mine = this.all.calls.filter((call) => call.start >= span[0] && call.end <= span[1]);

      const used =
        MUTATION_TYPE.test(field.type) ||
        [...this.type.methods.flatMap((callable) => callable.calls), ...this.all.calls].some(sends) ||
        new RegExp(
          `(?<![\\w$.])${[...this.names].find(([, named]) => typeof named !== 'string' && named.read === `this.${field.name}`)?.[0] ?? '\\0'}\\.mutate`,
        ).test(this.body?.text ?? '');

      if (!used) continue;
      field.annotations.push(annotation('envoi', ''));

      const callable: Callable = {
        ...emptyCallable(`${field.name}.mutate`, 'method', this.declaration),
        visibility: 'private',
        line: field.line,
        endLine: field.endLine ?? field.line,
        span,
        calls: mine,
        body: field.initializer ?? '',
        parameters: [],
      };

      // Ce qu'elle fait en réussissant n'est pas ce qu'elle montre.
      field.initializer = `${field.type}()`;
      this.type.methods.push(callable);
      this.all.calls = this.all.calls.filter((call) => !mine.includes(call));
    }
  }

  private add(
    name: string,
    type: string,
    node: SyntaxNode,
    initial?: SyntaxNode | string | null,
    note?: string,
  ): void {
    if (!this.type.fields.some((field) => field.name === name))
      this.type.fields.push(
        makeField(name, type, node, {
          visibility: note === 'Input' ? 'public' : 'private',
          ...(initial
            ? { initializer: typeof initial === 'string' ? initial : compact(initial, MAX_INITIALIZER_TEXT) }
            : {}),
          ...(note ? { annotations: [annotation(note, '')] } : {}),
        }),
      );
  }

  private member(name: string): Name {
    return { read: `this.${name}`, call: `this.${name}` };
  }

  private patterns(node: SyntaxNode | null): { key: string; local: string; node: SyntaxNode }[] {
    return children(node).flatMap((node) => {
      if (node.type === 'shorthand_property_identifier_pattern')
        return [{ key: node.text, local: node.text, node }];

      if (node.type === 'object_assignment_pattern') {
        const target = field(node, 'left')!.text;

        return [{ key: target, local: target, node }];
      }

      if (node.type === 'pair_pattern') {
        const key = field(node, 'key')!.text;
        const value = field(node, 'value')!;

        if (value.type === 'object_pattern')
          return this.patterns(value).map((pattern) => ({ ...pattern, key: `${key}.${pattern.key}` }));

        return [{ key, local: (field(value, 'left') ?? value).text, node }];
      }

      return [];
    });
  }

  private addProperty(key: string, local: string, node: SyntaxNode): void {
    this.add(key, '', node, undefined, 'Input');
    this.names.set(local, { read: `this.${key}`, call: `this.${key}.emit` });
  }

  private inside(child: { start: number; end: number }, node: SyntaxNode): boolean {
    return child.start >= node.startIndex && child.end <= node.endIndex;
  }
}

/** Ce que le JSX d'un composant affiche, et ce qu'on peut y faire. */
function markup(node: SyntaxNode, scope: Scope, all: Callable, tools: Tools): Markup {
  return new MarkupReader(node, scope, all, tools).run();
}

interface ReadAttributeInput {
  attribute: { name: string; node: SyntaxNode };
  to: { name: string; node: SyntaxNode } | undefined;
  scope: Scope;
  node: SyntaxNode;
  label: string;
  child: string | undefined;
  given: { [k: string]: string };
  code: (node: SyntaxNode, scope?: Scope) => string;
}

class MarkupReader {
  private readonly names: Scope;
  private readonly declaration: SyntaxNode;
  private readonly all: Callable;
  private readonly tools: Tools;
  private readonly out: Markup = { actions: [], shows: [], children: [] };
  private readonly seen = new Map<number, boolean>();

  constructor(node: SyntaxNode, scope: Scope, all: Callable, tools: Tools) {
    this.names = scope;
    this.declaration = node;
    this.all = all;
    this.tools = tools;
  }

  run(): Markup {
    this.walk(field(this.declaration, 'body')!, this.names);

    return this.out;
  }

  private readonly holdsJsx = (node: SyntaxNode): boolean => {
    const flag = this.seen.get(node.id);

    if (flag !== undefined) return flag;
    const otherFlag = isJsx(node) || children(node).some(this.holdsJsx);

    this.seen.set(node.id, otherFlag);

    return otherFlag;
  };

  private words(text: string): string {
    return up(text.replace(CAMEL_CASE_BOUNDARY, '$1 $2').replace(DASHES, ' ').toLowerCase());
  }

  private tagOf(node: SyntaxNode): { name: string; attributes: SyntaxNode[] } {
    const foundNode =
      node.type === 'jsx_element'
        ? children(node).find((node) => node.type === 'jsx_opening_element')!
        : node;

    return {
      name: field(foundNode, 'name')?.text ?? '',
      attributes: children(foundNode).filter((node) => node.type === 'jsx_attribute'),
    };
  }

  private attributesOf(node: SyntaxNode): { name: string; node: SyntaxNode }[] {
    return this.tagOf(node).attributes.map((node) => {
      const [otherNode, innerNode] = children(node);

      return {
        name: otherNode.text,
        node: innerNode?.type === 'jsx_expression' ? (children(innerNode)[0] ?? null) : (innerNode ?? null),
      };
    });
  }

  private literal(node: SyntaxNode | null): string {
    const bareNode = bare(node);

    if (!bareNode) return '';
    if (bareNode.type === 'string') return bareNode.text.slice(1, -1);
    if (bareNode.type === 'template_string') return bareNode.text.slice(1, -1).replace(TEMPLATE_HOLE, '…');
    if (bareNode.type === 'ternary_expression')
      return [this.literal(field(bareNode, 'consequence')), this.literal(field(bareNode, 'alternative'))]
        .filter(Boolean)
        .join(' / ');
    if (
      bareNode.type === 'binary_expression' &&
      LOGICAL_OPERATOR.test(field(bareNode, 'operator')?.text ?? '')
    )
      return this.literal(field(bareNode, 'right'));
    // `t('orders.save')` : la clé de traduction, à défaut du texte.
    if (bareNode.type === 'call_expression' && TRANSLATION_CALL.test(callee(bareNode)))
      return this.literal(argumentListOf(bareNode)[0]).split(KEY_SEPARATOR).at(-1)!.replace(DASHES, ' ');

    return isJsx(bareNode) ? this.said(bareNode) : '';
  }

  private inText(node: SyntaxNode): string {
    return children(node)
      .map((node): string =>
        node.type === 'jsx_text'
          ? node.text
          : node.type === 'jsx_expression'
            ? children(node)[0]
              ? this.literal(children(node)[0]) ||
                (READABLE_VALUE_NODE.test(children(node)[0].type) ? '…' : '')
              : ''
            : isJsx(node)
              ? ICON_NAME.test(this.tagOf(node).name)
                ? ''
                : this.inText(node)
              : '',
      )
      .filter((text) => text.trim())
      .join(' ')
      .replace(BLANKS, ' ')
      .replace(REPEATED_ELLIPSIS, '…')
      .trim();
  }

  private short(text: string): string {
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text;
  }

  private attributeOf(node: SyntaxNode, ...keys: string[]): string {
    const attributes = this.attributesOf(node);

    for (const key of keys) {
      const text = this.literal(attributes.find((attribute) => attribute.name === key)?.node ?? null);

      if (text) return text;
    }

    return '';
  }

  private said(node: SyntaxNode): string {
    const own = this.inText(node);

    return this.short(
      this.attributeOf(node, 'aria-label') ||
        (LETTER_OR_DIGIT.test(own) && own.length < MAX_LABEL ? own : '') ||
        this.attributeOf(node, 'label', 'title', 'placeholder', 'alt', 'text', 'name'),
    );
  }

  /** `<button>{confirmText ?? 'Continuer'}</button>` : le texte vient du parent. */
  private valueOf(node: SyntaxNode): string | undefined {
    for (const otherNode of children(node))
      if (otherNode.type === 'jsx_expression') {
        const member = BRACED_REFERENCE.exec(compact(otherNode))?.[1];
        const otherMember = member && THIS_MEMBER.exec(rewrite(member, this.names))?.[1];

        if (otherMember) return otherMember;
      }

    return undefined;
  }

  private submit(node: SyntaxNode): string {
    const nodes = [node];

    while (nodes.length) {
      const node = nodes.shift()!;

      if (
        isJsx(node) &&
        (this.attributeOf(node, 'type') === 'submit' ||
          (this.tagOf(node).name === 'button' && !this.attributeOf(node, 'type'))) &&
        this.said(node)
      )
        return this.said(node);
      nodes.push(...children(node));
    }

    return '';
  }

  /** Le bouton d'envoi est parfois à côté du formulaire, pas dedans. */
  private anySubmit(): string {
    for (const node of this.declaration.descendantsOfType(['jsx_element', 'jsx_self_closing_element']))
      if (node && this.attributeOf(node, 'type') === 'submit' && this.said(node)) return this.said(node);

    return '';
  }

  private handlerOf(node: SyntaxNode, scope: Scope): Pick<MarkupAction, 'code' | 'does'> | undefined {
    const bareNode = bare(node);

    if (!bareNode) return undefined;
    const bind = (eventName: string) => rewrite(eventName, scope);

    if (REFERENCE_NODE.test(bareNode.type)) return { code: `${bind(`${compact(bareNode)}(`)})` };
    if (!isFunction(bareNode))
      return bareNode.type === 'call_expression' ? { code: bind(compact(bareNode)) } : undefined;
    const own: Scope = new Map(scope);

    for (const node of children(field(bareNode, 'parameters') ?? field(bareNode, 'parameter')))
      for (const name of identifiersIn(node)) own.delete(name);
    const bodyNode = field(bareNode, 'body')!;
    const code = rewrite(compact(bodyNode, MAX_BODY), own).replace(BRACED_BODY, '$1');

    const calls = this.all.calls.filter(
      (call) => call.start >= bodyNode.startIndex && call.end <= bodyNode.endIndex,
    );

    return { code, does: { ...emptyCallable('', 'method', bareNode), body: code, calls } };
  }

  private walk(node: SyntaxNode, scope: Scope, near?: string): void {
    if (TYPE_LIKE_NODE.test(node.type)) return;
    const code = (node: SyntaxNode, otherScope = scope) => rewrite(compact(node, MAX_EXPRESSION), otherScope);

    if (isJsx(node)) {
      this.readElement(node, near, code, scope);

      return;
    }

    if (node.type === 'jsx_expression') {
      const otherNode = children(node)[0];

      if (!otherNode) return;

      if (!this.holdsJsx(otherNode)) {
        if (!isFunction(bare(otherNode)))
          this.out.shows.push({ code: code(otherNode), line: line(otherNode) });

        return;
      }

      this.walk(otherNode, scope, near);

      return;
    }

    if (node.type === 'call_expression' && this.readList(node, scope, near, code)) return;

    if ((node.type === 'ternary_expression' || node.type === 'if_statement') && this.holdsJsx(node))
      this.out.shows.push({ code: code(field(node, 'condition')!), line: line(node) });

    if (node.type === 'binary_expression' && this.holdsJsx(node)) {
      this.out.shows.push({ code: code(field(node, 'left')!), line: line(node) });
      this.walk(field(node, 'right')!, scope, near);

      return;
    }

    if (isFunction(node) && node.id !== this.declaration.id) {
      const own: Scope = new Map(scope);

      for (const otherNode of children(field(node, 'parameters') ?? field(node, 'parameter')))
        for (const name of identifiersIn(otherNode)) own.delete(name);
      this.walk(field(node, 'body')!, own, near);

      return;
    }

    for (const otherNode of children(node)) if (this.holdsJsx(otherNode)) this.walk(otherNode, scope, near);
  }

  /** `items.map((item) => <li>{item.name}</li>)` : `item` se lit comme `items`. */
  private readList(
    node: SyntaxNode,
    scope: Scope,
    near: string | undefined,
    code: (node: SyntaxNode) => string,
  ): boolean {
    const functionNode = field(node, 'function');
    const functionArgument = argumentListOf(node).map(bare).find(isFunction);

    if (functionNode?.type !== 'member_expression' || !functionArgument || !this.holdsJsx(functionArgument))
      return false;
    const over = code(field(functionNode, 'object')!);
    const own: Scope = new Map(scope);
    const nodes = children(field(functionArgument, 'parameters') ?? field(functionArgument, 'parameter'));
    const one = nodes[0] && (field(nodes[0], 'pattern') ?? nodes[0]);

    if (one?.type === 'object_pattern')
      for (const node of children(one))
        own.set(node.text.split(KEY_END)[0], `(${over}).${node.text.split(KEY_END)[0]}`);
    else if (one) own.set(one.text, `(${over})`);
    for (const node of nodes.slice(1)) for (const name of identifiersIn(node)) own.delete(name);
    this.out.shows.push({ code: over, line: line(node) });
    this.walk(field(functionArgument, 'body')!, own, near);

    return true;
  }

  private readElement(
    node: SyntaxNode,
    near: string | undefined,
    code: (node: SyntaxNode, scope?: Scope) => string,
    scope: Scope,
  ): void {
    const { name } = this.tagOf(node);
    const attributes = this.attributesOf(node);
    const child = UPPERCASE_START.test(name) ? name : undefined;

    if (child && !this.out.children.includes(child)) this.out.children.push(child);
    const label = this.said(node);

    const given = Object.fromEntries(
      attributes.flatMap((attribute) => {
        const text = this.literal(attribute.node);

        return text ? [[attribute.name, text]] : [];
      }),
    );

    const to = linkTarget(name, attributes);

    if (to?.node) {
      const argument = this.tools.readArgument(to.node);

      this.out.actions.push({
        label: label || near || '',
        event: 'lien',
        code: '',
        line: line(node),
        to: address(argument),
        ...(argument.string ? {} : { code: code(to.node) }),
      });
    }

    for (const attribute of attributes) {
      this.readAttribute({ attribute, to, scope, node, label, child, given, code });
    }

    for (const otherNode of children(node))
      if (!JSX_TAG.test(otherNode.type)) this.walk(otherNode, scope, label);
  }

  private readAttribute({ attribute, to, scope, node, label, child, given, code }: ReadAttributeInput): void {
    if (!attribute.node || attribute === to) return;
    const otherNode = bare(attribute.node)!;

    if (
      HANDLER_PROPERTY.test(attribute.name) &&
      !PASSIVE_EVENT.test(attribute.name) &&
      otherNode.type !== 'string'
    ) {
      const handler = this.handlerOf(attribute.node, scope);

      if (!handler || EVENT_CONTROL_CALL.test(handler.code)) return;

      const event = SUBMIT_OR_ACTION.test(attribute.name)
        ? 'submit'
        : attribute.name.replace(EVENT_PREFIX_LETTER, (_, character: string) => character.toLowerCase());

      const called = CALLED_MEMBER.exec(handler.code)?.[1];

      this.out.actions.push({
        label:
          (event === 'submit' ? this.submit(node) || this.anySubmit() : '') ||
          label ||
          (child ? '' : this.words(called ?? attribute.name.replace(HANDLER_PREFIX, ''))),
        event,
        property: attribute.name,
        line: line(node),
        ...handler,
        ...(this.valueOf(node) ? { value: this.valueOf(node) } : {}),
        ...(child ? { child, given } : {}),
      });

      if (handler.does || otherNode.type !== 'identifier') return;
    } else if (
      otherNode.type !== 'string' &&
      !PRESENTATION_PROPERTY.test(attribute.name) &&
      !isFunction(otherNode)
    ) {
      if (!this.holdsJsx(otherNode)) this.out.shows.push({ code: code(otherNode), line: line(otherNode) });
    }

    if (!EVENT_PROPERTY.test(attribute.name)) this.walk(otherNode, scope, label);
  }
}

/** L'adresse d'un `to="/x"` ou d'un `to={{ pathname: '/x' }}`. */
const address = (argument: Argument): PartialText | undefined =>
  argument.properties?.pathname?.string ?? argument.properties?.to?.string ?? argument.string;

function linkTarget(name: string, attributes: { name: string; node: SyntaxNode }[]) {
  return LINK_NAME.test(name)
    ? attributes.find((attribute) => attribute.name === 'to' || attribute.name === 'href')
    : name === 'a'
      ? attributes.find(
          (attribute) => attribute.name === 'href' && ABSOLUTE_PATH_VALUE.test(attribute.node?.text ?? ''),
        )
      : undefined;
}

/** Un magasin Zustand : `create<T>()(persist((set, get) => ({ … })))`. */
export function zustand(
  name: string,
  node: SyntaxNode | null,
  file: string,
  at: SyntaxNode,
  tools: Tools,
): TypeDeclaration | undefined {
  let bareNode = bare(node);

  if (!STORE_FACTORY.test(callee(bareNode).replace(SPACES, ''))) return undefined;
  for (let index = 0; index < MAX_NESTED_CALLS && bareNode?.type === 'call_expression'; index++)
    bareNode = bare(argumentListOf(bareNode)[0]);
  if (!isFunction(bareNode)) return undefined;
  const type = emptyType(name, 'class', 'typescript', file, at);

  type.annotations = [annotation('zustand', '')];

  const parameters = children(field(bareNode!, 'parameters') ?? field(bareNode!, 'parameter')).map(
    (node) => (field(node, 'pattern') ?? node).text,
  );

  const get = parameters[1] ?? 'get';

  const own = (text: string) =>
    text.replace(new RegExp(`(?<![\\w$.])${get.replace(DOLLARS, '\\$')}\\(\\)`, 'g'), 'this');

  const body = bare(field(bareNode!, 'body'));

  const object =
    body?.type === 'statement_block'
      ? bare(
          children(
            children(body)
              .filter((node) => node.type === 'return_statement')
              .at(-1),
          )[0],
        )
      : body;

  const read = (node: SyntaxNode | null): void => {
    for (const otherNode of children(node)) {
      readStoreProperty({ property: otherNode, tools, own, type, name, read });
    }
  };

  read(object);

  return type.fields.length || type.methods.length ? type : undefined;
}

interface ReadStorePropertyInput {
  property: SyntaxNode;
  tools: Tools;
  own: (text: string) => string;
  type: TypeDeclaration;
  name: string;
  read: (node: SyntaxNode | null) => void;
}

function readStoreProperty({ property: node, tools, own, type, name, read }: ReadStorePropertyInput): void {
  const key =
    (field(node, 'key') ?? field(node, 'name'))?.text ??
    (node.type === 'shorthand_property_identifier' ? node.text : '');

  if (!key) return;
  const value = node.type === 'method_definition' ? node : bare(field(node, 'value'));

  if (isFunction(value)) {
    const callable = tools.fill(emptyCallable(key, 'method', node), value!);

    for (const call of callable.calls) {
      if (call.receiver) call.receiver = own(call.receiver);
      for (const argument of call.argumentList) argument.text = own(argument.text);
    }

    for (const local of Object.values(callable.locals)) local.text = own(local.text);
    callable.body = own(callable.body);
    if (!type.methods.some((callable) => callable.name === key)) type.methods.push(callable);

    return;
  }

  // `auth: { user, setUser() {} }` : une partie du magasin, avec ses propres fonctions.
  const part =
    value?.type === 'object' &&
    children(value).some(
      (node) => node.type === 'method_definition' || isFunction(bare(field(node, 'value'))),
    );

  if (!type.fields.some((field) => field.name === key))
    type.fields.push(
      makeField(key, part ? name : '', node, {
        initializer: part ? undefined : compact(value, MAX_EXPRESSION),
        annotations: [annotation('état', '')],
      }),
    );
  if (part) read(value);
}

/** `queryFn: getLoans` : la fonction est donnée sans être appelée ; la bibliothèque s'en charge. */
export function given(node: SyntaxNode, name: string): Call[] {
  if (!QUERY_HOOK.test(name)) return [];

  return argumentListOf(node).flatMap((node, index) => {
    if (SWR_HOOK.test(name)) {
      const bareNode = bare(node);

      return index && bareNode?.type === 'identifier'
        ? [makeCall(bareNode, bareNode.text, undefined, [])]
        : [];
    }

    return children(bare(node)).flatMap((node) => {
      const bareNode = bare(field(node, 'value'));

      if (!bareNode || !QUERY_FUNCTION_KEY.test(field(node, 'key')?.text ?? '')) return [];

      return bareNode.type === 'identifier'
        ? [makeCall(bareNode, bareNode.text, undefined, [])]
        : bareNode.type === 'member_expression'
          ? [makeCall(bareNode, field(bareNode, 'property')!.text, compact(field(bareNode, 'object')), [])]
          : [];
    });
  });
}

/** Tables de routes : `createBrowserRouter([…])`, `<Routes>`, `createFileRoute('/x')({…})`, `createRoute({…})`. */
export function routesOf(node: SyntaxNode, name: string, tools: Tools): Argument | undefined {
  const nodes = argumentListOf(node);

  if (ROUTER_FACTORY.test(name) && nodes[0]) {
    const bareNode = bare(nodes[0]);

    if (bareNode?.type === 'array') return tools.readArgument(bareNode);
    if (callee(bareNode) === 'createRoutesFromElements')
      return {
        text: '',
        start: node.startIndex,
        end: node.endIndex,
        items: rowsOf(argumentListOf(bareNode), tools),
      };

    return undefined;
  }

  const mark = (properties: Record<string, Argument>, at: SyntaxNode): Argument => ({
    text: '',
    start: at.startIndex,
    end: at.endIndex,
    items: [{ text: '', start: at.startIndex, end: at.endIndex, properties }],
  });

  const otherNode = bare(field(node, 'function'));

  if (otherNode?.type === 'call_expression' && FILE_ROUTE_FACTORY.test(callee(otherNode))) {
    const argument = tools.readArgument(nodes[0]);
    const id = argumentListOf(otherNode)[0];

    return argument.properties && id
      ? mark({ ...argument.properties, fileRoute: tools.readArgument(id) }, node)
      : undefined;
  }

  if (ROUTE_FACTORY.test(name) && nodes[0]) {
    const argument = tools.readArgument(nodes[0]);

    return argument.properties?.getParentRoute ? mark(argument.properties, node) : undefined;
  }

  return undefined;
}

const rowsOf = (nodes: SyntaxNode[], tools: Tools): Argument[] =>
  nodes.flatMap((otherNode): Argument[] => {
    if (!isJsx(otherNode)) return [];
    const inner = children(otherNode).filter(isJsx);

    if (otherNode.type === 'jsx_fragment') return rowsOf(inner, tools);
    const node = otherNode.type === 'jsx_element' ? children(otherNode)[0] : otherNode;

    if (!ROUTE_SUFFIX.test(field(node, 'name')?.text ?? '')) return [];
    const properties: Record<string, Argument> = Object.create(null);

    for (const at of children(node).filter((node) => node.type === 'jsx_attribute')) {
      const [node, otherNode] = children(at);
      const innerNode = otherNode?.type === 'jsx_expression' ? children(otherNode)[0] : otherNode;

      properties[node.text] = innerNode
        ? tools.readArgument(innerNode)
        : { text: 'true', start: at.startIndex, end: at.endIndex };
    }

    const deeper = rowsOf(inner, tools);

    if (deeper.length)
      properties.children = { text: '', start: otherNode.startIndex, end: otherNode.endIndex, items: deeper };

    return [{ text: '', start: otherNode.startIndex, end: otherNode.endIndex, properties }];
  });

/** `<Routes>…</Routes>` écrit dans un composant. */
export function routesIn(node: SyntaxNode, tools: Tools): Argument | undefined {
  if (node.type !== 'jsx_element' || !ROUTE_CONTAINER.test(field(children(node)[0], 'name')?.text ?? ''))
    return undefined;
  const argumentsName = rowsOf(children(node), tools);

  return argumentsName.length
    ? { text: '', start: node.startIndex, end: node.endIndex, items: argumentsName }
    : undefined;
}
