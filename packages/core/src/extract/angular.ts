// Ce qu'Angular et NgRx écrivent autrement qu'en classes : magasins SignalStore, champs injectés, tables de routes.
import type { Argument, Callable, TypeDeclaration } from '../model.ts';
import {
  annotation,
  compact,
  emptyCallable,
  emptyType,
  field,
  children,
  makeField,
  type SyntaxNode,
} from './common.ts';

const MAX_INITIALIZER_TEXT = 6000;

const FUNCTION_NODE =
  /^(arrow_function|function_expression|function|function_declaration|method_definition)$/;

const WRAPPING_EXPRESSION = /^(parenthesized|as|satisfies|non_null)_expression$/;
const TYPE_ARGUMENTS = /<[\s\S]*$/;
const ROUTES_TYPE = /\bRoutes?\b/;
const DOLLARS = /\$/g;
const KEY_END = /[:=\s]/;
const TYPE_COLON = /^:\s*/;
const VALUE_START = /[=\s]/;
const STORE_FEATURE_WITH_MEMBERS = /^with(Computed|LinkedState|Props|Methods|Hooks)$/;
const STORE_FEATURE_WITH_FUNCTIONS = /^with(Methods|Hooks)$/;
const STORE_FEATURE = /^with[A-Z]\w*$/;

export interface Tools {
  fill(callable: Callable, node: SyntaxNode): Callable;
  readArgument(node: SyntaxNode): Argument;
}

const isFunction = (node: SyntaxNode | null | undefined): node is SyntaxNode =>
  !!node && FUNCTION_NODE.test(node.type);

const bare = (node: SyntaxNode | null | undefined): SyntaxNode | null => {
  let bareNode = node ?? null;

  while (bareNode && WRAPPING_EXPRESSION.test(bareNode.type)) bareNode = children(bareNode)[0] ?? null;

  return bareNode;
};

const callee = (node: SyntaxNode | null) =>
  node?.type === 'call_expression' ? (field(node, 'function')?.text.replace(TYPE_ARGUMENTS, '') ?? '') : '';

/** `inject(Foo)` : le champ est un Foo. `inject<Bar>(TOKEN)` : un Bar. */
export function injected(node: SyntaxNode | null): string {
  if (callee(node) !== 'inject') return '';
  const typed = children(children(node).find((node) => node.type === 'type_arguments'))[0];
  const first = children(field(node!, 'arguments'))[0];

  return typed ? compact(typed) : first?.type === 'identifier' ? first.text : '';
}

/** Une table de routes, quel que soit son nom : `const routes: Routes = […]`, `export default […] satisfies Routes`. */
export const isRoutes = (type: string, node: SyntaxNode | null): boolean =>
  ROUTES_TYPE.test(type) ||
  (node?.type === 'satisfies_expression' && ROUTES_TYPE.test(children(node).at(-1)?.text ?? ''));

/** Ce que rend une fonction : l'objet de `() => ({…})` ou de son `return`. */
function returned(node: SyntaxNode): { object: SyntaxNode | null; block: SyntaxNode | null } {
  const body = bare(field(node, 'body'));

  if (body?.type !== 'statement_block') return { object: body, block: null };

  return {
    object: bare(
      children(
        children(body)
          .filter((node) => node.type === 'return_statement')
          .at(-1),
      )[0],
    ),
    block: body,
  };
}

/** Noms donnés au magasin dans une fabrique : `(store)` ou `({ value, load })`. */
interface Names {
  self: string[];
  members: Set<string>;
  config?: { name?: string; members: Set<string>; prefix: string };
}

const swap = (text: string, names: Names): string => {
  let otherText = text;

  for (const item of names.self)
    otherText = otherText.replace(new RegExp(`(?<![\\w$.'"])${item}\\b(?!\\s*:)`, 'g'), 'this');
  if (names.members.size)
    otherText = otherText.replace(
      new RegExp(
        `(?<![\\w$.'"])(${[...names.members].map((member) => member.replace(DOLLARS, '\\$')).join('|')})\\b(?!\\s*:)`,
        'g',
      ),
      'this.$1',
    );

  return otherText;
};

/** Récrit une fonction écrite dans une fabrique comme si c'était une méthode du magasin. */
function asMethod(callable: Callable, names: Names): Callable {
  for (const call of callable.calls) {
    const config = names.config;

    // `const loadOne = config.loadOne; … loadOne(id)`
    const alias =
      call.receiver === undefined &&
      config?.name &&
      new RegExp(`^${config.name}\\.(\\w+)$`).exec(callable.locals[call.name]?.text ?? '')?.[1];

    if (alias) {
      call.receiver = 'this';
      call.name = config!.prefix + alias;
      continue;
    }

    if (
      config &&
      ((call.receiver !== undefined && call.receiver === config.name) ||
        (call.receiver === undefined && config.members.has(call.name)))
    ) {
      call.receiver = 'this';
      call.name = config.prefix + call.name;
      continue;
    }

    if (call.receiver === undefined) {
      if (names.members.has(call.name)) call.receiver = 'this';
    } else call.receiver = swap(call.receiver, names);
    for (const argument of call.argumentList) argument.text = swap(argument.text, names);
  }

  for (const loop of callable.loops) loop.over = swap(loop.over, names);
  for (const local of Object.values(callable.locals)) local.text = swap(local.text, names);
  callable.body = swap(callable.body, names);

  return callable;
}

/** Un magasin `signalStore(…)`, ou un morceau réutilisable `signalStoreFeature(…)`, lu comme une classe. */
export function signalStore(
  name: string,
  node: SyntaxNode | null,
  file: string,
  at: SyntaxNode,
  root: SyntaxNode,
  tools: Tools,
  owner?: SyntaxNode,
): TypeDeclaration | undefined {
  return new SignalStoreReader(root, tools, owner).run(name, node, file, at);
}

class SignalStoreReader {
  private readonly tools: Tools;
  private readonly owner: SyntaxNode | undefined;
  private readonly root: SyntaxNode;
  private type!: TypeDeclaration;
  // `withX(config)` : ses appels à `config.load()` visent la fonction que donne le magasin.
  private config: Names['config'] | undefined;

  constructor(root: SyntaxNode, tools: Tools, owner?: SyntaxNode) {
    this.tools = tools;
    this.owner = owner;
    this.root = root;
  }

  run(name: string, node: SyntaxNode | null, file: string, at: SyntaxNode): TypeDeclaration | undefined {
    const kind = callee(node);

    if (kind !== 'signalStore' && kind !== 'signalStoreFeature') return undefined;

    this.type = emptyType(name, 'class', 'typescript', file, at);

    this.type.annotations = [annotation(kind, kind)];

    if (this.owner) {
      const node = this.parametersOf(this.owner)[0];
      const pattern = node && (field(node, 'pattern') ?? node);

      if (pattern)
        this.config = {
          name: pattern.type === 'identifier' ? pattern.text : undefined,
          members: new Set(
            pattern.type === 'object_pattern'
              ? children(pattern).map((node) => node.text.split(KEY_END)[0])
              : [],
          ),
          prefix: `$${name}$`,
        };
    }

    children(field(node!, 'arguments')).forEach(this.feature);

    return this.type;
  }

  private readonly feature = (bareNode: SyntaxNode | null): void => {
    const node = bare(bareNode);
    const kind = callee(node);

    if (!node || !kind) return;
    const nodes = children(field(node, 'arguments'));
    const first = bare(nodes[0]);

    if (kind === 'withFeature') {
      if (isFunction(first)) {
        const store = returned(first);
        const names = this.names(first, store.block);

        this.custom(store.object, names);
      }

      return;
    }

    if (kind === 'withState') {
      this.readState(first);

      return;
    }

    if (kind === 'withEntities') {
      for (const key of ['entities', 'entityMap', 'ids'])
        this.add(makeField(key, '', node, { annotations: [annotation('état', '')] }));

      return;
    }

    if (!STORE_FEATURE_WITH_MEMBERS.test(kind)) {
      this.custom(node, { self: [], members: new Set() });

      return;
    }

    const store = isFunction(first) ? returned(first) : { object: first, block: null };

    const names: Names = isFunction(first)
      ? this.names(first, store.block)
      : { self: [], members: new Set(), config: this.config };

    this.readBlock(store, names);

    for (const node of children(store.object)) {
      this.readProperty(node, kind, first, names);
    }
  };

  private readProperty(node: SyntaxNode, kind: string, first: SyntaxNode | null, names: Names): void {
    const key =
      (field(node, 'key') ?? field(node, 'name'))?.text ??
      (node.type === 'shorthand_property_identifier' ? node.text : '');

    const value = node.type === 'method_definition' ? node : bare(field(node, 'value'));

    if (!key) return;

    if (node.type === 'shorthand_property_identifier') {
      const callable = this.type.methods.find((callable) => callable.name === key);

      if (callable) callable.visibility = 'public';

      return;
    }

    if (STORE_FEATURE_WITH_FUNCTIONS.test(kind) && isFunction(value)) {
      const own =
        kind === 'withHooks' && !isFunction(first)
          ? { ...names, self: this.parametersOf(value).map((node) => (field(node, 'pattern') ?? node).text) }
          : names;

      this.method(key, node, value, own);
    } else if (value)
      this.add(
        makeField(key, injected(value), node, {
          initializer: swap(compact(value, MAX_INITIALIZER_TEXT), names),
          visibility: key.startsWith('_') ? 'private' : 'public',
          annotations: kind === 'withComputed' ? [annotation('computed', '')] : [],
        }),
      );
  }

  private readBlock(store: { object: SyntaxNode | null; block: SyntaxNode | null }, names: Names): void {
    for (const node of children(store.block)) {
      if (isFunction(node)) this.method(field(node, 'name')!.text, node, node, names, true);

      for (const otherNode of children(node).filter((node) => node.type === 'variable_declarator')) {
        const innerNode = bare(field(otherNode, 'value'));

        if (isFunction(innerNode))
          this.method(field(otherNode, 'name')!.text, otherNode, innerNode, names, true);
        else if (injected(innerNode))
          this.add(
            makeField(field(otherNode, 'name')!.text, injected(innerNode), otherNode, {
              visibility: 'private',
              initializer: compact(innerNode),
            }),
          );
      }
    }
  }

  private readState(first: SyntaxNode | null): void {
    let node = isFunction(first) ? returned(first).object : first;

    if (node?.type === 'identifier') node = this.objectNamed(node.text);

    for (const otherNode of children(node)) {
      const key =
        field(otherNode, 'key')?.text ??
        (otherNode.type === 'shorthand_property_identifier' ? otherNode.text : '');

      if (key)
        this.add(
          makeField(key, '', otherNode, {
            initializer: compact(field(otherNode, 'value')),
            annotations: [annotation('état', '')],
          }),
        );
    }
  }

  private add(field: ReturnType<typeof makeField>): void {
    if (!this.type.fields.some((otherField) => otherField.name === field.name)) this.type.fields.push(field);
  }

  private parametersOf(node: SyntaxNode): SyntaxNode[] {
    return children(field(node, 'parameters') ?? field(node, 'parameter'));
  }

  private names(node: SyntaxNode, block: SyntaxNode | null): Names {
    const names: Names = { self: [], members: new Set(), config: this.config };

    this.parametersOf(node).forEach((node, index) => {
      const pattern = field(node, 'pattern') ?? (node.type === 'identifier' ? node : null);
      // `(store, http = inject(Http))` : un service donné par défaut est un champ comme un autre.
      const type = injected(field(node, 'value'));

      if (pattern?.type === 'identifier' && index > 0) {
        names.members.add(pattern.text);

        this.add(
          makeField(pattern.text, type || (field(node, 'type')?.text.replace(TYPE_COLON, '') ?? ''), node, {
            visibility: 'private',
            initializer: compact(field(node, 'value')),
          }),
        );
      } else if (pattern?.type === 'identifier') names.self.push(pattern.text);
      else
        for (const node of children(pattern))
          names.members.add(
            (node.type === 'pair_pattern' ? field(node, 'key')! : node).text.split(VALUE_START)[0],
          );
    });

    for (const node of children(block)) {
      if (node.type === 'function_declaration') names.members.add(field(node, 'name')!.text);
      for (const otherNode of children(node).filter((bareNode) => bareNode.type === 'variable_declarator'))
        if (isFunction(field(otherNode, 'value')) || injected(field(otherNode, 'value')))
          names.members.add(field(otherNode, 'name')!.text);
    }

    return names;
  }

  private method(key: string, at: SyntaxNode, node: SyntaxNode, names: Names, hidden = false): void {
    const callable = asMethod(this.tools.fill(emptyCallable(key, 'method', at), node), names);

    if (hidden || key.startsWith('_') || key.startsWith('$')) callable.visibility = 'private';
    if (!this.type.methods.some((callable) => callable.name === key)) this.type.methods.push(callable);
  }

  private objectNamed(id: string): SyntaxNode | null {
    for (const scope of [this.owner, this.root])
      for (const node of scope?.descendantsOfType('variable_declarator') ?? [])
        if (node && field(node, 'name')?.text === id) return bare(field(node, 'value'));

    return null;
  }

  /** `withServerResource({ load: () => … })` : un parent, et les fonctions qu'on lui confie. */
  private custom(node: SyntaxNode | null, names: Names): void {
    const name = callee(node);

    if (!STORE_FEATURE.test(name)) return;
    if (!this.type.extends.includes(name)) this.type.extends.push(name);

    for (const otherNode of children(field(node!, 'arguments')))
      for (const innerNode of children(bare(otherNode))) {
        const nestedNode =
          innerNode.type === 'method_definition' ? innerNode : bare(field(innerNode, 'value'));

        const key = (field(innerNode, 'key') ?? field(innerNode, 'name'))?.text;

        if (key && isFunction(nestedNode))
          this.method(`$${name}$${key}`, innerNode, nestedNode, { ...names, config: this.config }, true);
      }
  }
}
