import { CLOSING, OPENING } from '../text.ts';
import type {
  Annotation,
  Argument,
  FileFacts,
  Callable,
  Parameter,
  PartialText,
  TypeDeclaration,
  Visibility,
} from '../model.ts';
import {
  annotation,
  collect,
  compact,
  dictionary,
  eachFlow,
  emptyFile,
  emptyCallable,
  emptyType,
  endLine,
  field,
  identifiersIn,
  children,
  line,
  literal,
  LOOP_CALLS,
  makeCall,
  makeField,
  makeLocal,
  type BodyHooks,
  type SyntaxNode,
} from './common.ts';

const MAX_CALLEE = 80;
/** `async` se lit au début de la fonction. */
const SIGNATURE_START = 200;

const RAW_STRING_QUOTES = /^b?r#*"|"#*$/g;
const STRING_QUOTES = /^[bc]?"|"$/g;
const STRING_LITERAL_NODE = /string_literal$/;
const NAMED_FORMAT_ARGUMENT = /^(\w+)\s*=(?!=)\s*([\s\S]+)$/;
const PLAIN_STRING = /^"[^"]*"$/;
const LEADING_REFERENCE = /^&/;
const FORMAT_PLACEHOLDER = /\{([\w]*)(?::[^}]*)?\}/g;
const DIGITS = /^\d+$/;

const TRANSPARENT_METHOD =
  /^(to_string|to_owned|into|as_str|as_ref|clone|expect|unwrap|as_deref|borrow|unwrap_or_default)$/;

const UNWRAP_OR_METHOD = /^unwrap_or(_else)?$/;
const ENVIRONMENT_VARIABLE_FUNCTION = /(^|::)var$/;
const STRING_CONSTRUCTOR = /^(String::from|Some|Ok|Url::parse|Uri::from_static)$/;
const STRING_OR_IDENTIFIER_NODE = /string_literal|identifier/;
const ITERATOR_CALL = /iter(_mut)?\(/;
const TURBOFISH = /::<.*$/;
const MACRO_CONSTRUCTOR_CALL = /\b([A-Z]\w*)\s*::\s*(new|default)\s*\(/g;
const MACRO_METHOD_CALL = /\b((?:self\.)?\w+)\.(\w+)\s*\(/g;
const BORROW_PREFIX = /^&(mut )?/;
const LOWERCASE_START = /^[a-z_]/;
const SELF_FIELD = /^self\.(\w+)$/;
const TYPE_COLON = /^:\s*/;
const ASYNC_FUNCTION = /^[^({]*\basync\b[^({]*\bfn\b/;
const TYPE_WORD = /\b[A-Z]\w*\b/g;
const PATH_NODE = /identifier|self|crate|super/;
const ATTRIBUTE_NODE = /attribute/;
const COMMENT_NODE = /comment$/;
const TEST_ATTRIBUTE = /\(\s*test\s*\)/;
const FUNCTION_NODE = /^function_/;
const STATIC_MACRO = /^(lazy_static|thread_local)$/;
const STATIC_DECLARATION = /static\s+(?:ref\s+)?(\w+)\s*:\s*([^=]+?)\s*=/g;

const literalText = (node: SyntaxNode) =>
  node.type === 'raw_string_literal'
    ? node.text.replace(RAW_STRING_QUOTES, '')
    : node.text.replace(STRING_QUOTES, '');

/** format!("{}/x/{id}", base) → base + "/x/" + id */
function format(tree: SyntaxNode | undefined): PartialText | undefined {
  const nodes = children(tree);
  const node = nodes[0];

  if (!node || !STRING_LITERAL_NODE.test(node.type)) return undefined;
  // Les arguments d'une macro ne sont pas parsés : on découpe le texte aux virgules de premier niveau.
  const rest: string[] = [];
  let depth = 0;
  let current = '';

  for (const character of tree!.text.slice(node.endIndex - tree!.startIndex, -1)) {
    if (OPENING.includes(character)) depth++;
    if (CLOSING.includes(character)) depth--;
    if (character === ',' && !depth) {
      rest.push(current);
      current = '';
    } else current += character;
  }

  rest.push(current);

  return fillPlaceholders(rest, node);
}

function fillPlaceholders(rest: string[], node: SyntaxNode) {
  const named: Record<string, string> = dictionary();
  const positional: string[] = [];

  for (const text of rest.map((item) => item.trim()).filter(Boolean)) {
    const match = NAMED_FORMAT_ARGUMENT.exec(text);

    if (match) named[match[1]] = match[2];
    else positional.push(text);
  }

  const toText = (text: string): PartialText =>
    PLAIN_STRING.test(text)
      ? literal(text.slice(1, -1))
      : [{ reference: text.replace(LEADING_REFERENCE, '') }];

  const out: PartialText = [];
  let last = 0;
  let next = 0;
  const text = literalText(node);

  for (const match of text.matchAll(FORMAT_PLACEHOLDER)) {
    out.push({ literal: text.slice(last, match.index) });
    const id = match[1];

    if (!id) out.push(...toText(positional[next++] ?? '?'));
    else if (DIGITS.test(id)) out.push(...toText(positional[Number(id)] ?? '?'));
    else out.push(...toText(named[id] ?? id));
    last = match.index + match[0].length;
  }

  out.push({ literal: text.slice(last) });

  return out;
}

function string(node: SyntaxNode): PartialText | undefined {
  switch (node.type) {
    case 'string_literal':
    case 'raw_string_literal':
      return literal(literalText(node));
    case 'identifier':
    case 'scoped_identifier':
    case 'field_expression':
      return [{ reference: node.text }];
    case 'reference_expression':
    case 'parenthesized_expression':
    case 'try_expression':
    case 'await_expression': {
      const nodes = children(node).filter((node) => node.type !== 'mutable_specifier');

      return nodes[0] && string(nodes[0]);
    }
    case 'macro_invocation':
      return field(node, 'macro')?.text === 'format'
        ? format(children(node).find((node) => node.type === 'token_tree'))
        : undefined;
    case 'call_expression':
      return callText(node);
  }

  return undefined;
}

function callText(node: SyntaxNode): PartialText | undefined {
  const callee = field(node, 'function')!;
  const argumentList = children(field(node, 'arguments'));

  if (callee.type === 'field_expression') {
    const method = field(callee, 'field')!.text;
    const object = field(callee, 'value')!;

    if (TRANSPARENT_METHOD.test(method)) return string(object);

    if (UNWRAP_OR_METHOD.test(method) && argumentList[0]) {
      const text = string(object);

      const node =
        argumentList[0].type === 'closure_expression' ? field(argumentList[0], 'body')! : argumentList[0];

      return text && text.length === 1 && 'reference' in text[0]
        ? [{ reference: text[0].reference, fallback: string(node) }]
        : text;
    }

    return [{ reference: `${method}()` }];
  }

  if (ENVIRONMENT_VARIABLE_FUNCTION.test(callee.text) && argumentList[0])
    return [{ reference: literalText(argumentList[0]) }];
  if (STRING_CONSTRUCTOR.test(callee.text) && argumentList[0]) return string(argumentList[0]);

  return [{ reference: `${callee.text}()` }];
}

function argument(node: SyntaxNode): Argument {
  const otherArgument: Argument = {
    text: compact(node),
    string: string(node),
    start: node.startIndex,
    end: node.endIndex,
  };

  const inner =
    node.type === 'reference_expression'
      ? children(node).find((node) => node.type !== 'mutable_specifier')
      : node;

  if (inner?.type === 'array_expression') otherArgument.items = children(inner).map(argument);
  if (inner?.type === 'macro_invocation' && field(inner, 'macro')?.text === 'vec')
    otherArgument.items = children(children(inner).find((node) => node.type === 'token_tree'))
      .filter((node) => STRING_OR_IDENTIFIER_NODE.test(node.type))
      .map(argument);

  return otherArgument;
}

const hooks: BodyHooks = {
  evaluate: string,
  visit(node, callable) {
    switch (node.type) {
      case 'call_expression':
        visitCall(node, callable);

        break;
      case 'struct_expression':
        callable.calls.push(
          makeCall(node, compact(field(node, 'name')).replace(TURBOFISH, ''), undefined, [], true),
        );

        break;
      case 'macro_invocation':
        visitMacro(node, callable);
        break;
      case 'for_expression':
        callable.loops.push({
          over: compact(field(node, 'value')).replace(BORROW_PREFIX, ''),
          variables: identifiersIn(field(node, 'pattern')!),
        });

        break;
      case 'let_declaration': {
        keepLocal(node, callable);
        break;
      }
      // `if let Some(next) = &self.next` : `next` désigne le champ.
      case 'let_condition': {
        const valueNode = field(node, 'value');
        const patternNode = field(node, 'pattern');

        if (valueNode && patternNode)
          for (const id of identifiersIn(patternNode))
            if (LOWERCASE_START.test(id)) callable.locals[id] ??= makeLocal(valueNode, hooks);
        break;
      }
      case 'match_expression':
        visitMatch(node, callable);

        break;
      case 'assignment_expression':
        visitAssignment(node, callable);
        break;
    }
  },
};

function keepLocal(node: SyntaxNode, callable: Callable) {
  const valueNode = field(node, 'value');
  const patternNode = field(node, 'pattern');
  const id = patternNode && identifiersIn(patternNode);

  if (valueNode && id?.length === 1)
    callable.locals[id[0]] = makeLocal(valueNode, hooks, field(node, 'type'));
}

function visitMacro(node: SyntaxNode, callable: Callable): void {
  // tree-sitter ne parse pas l'intérieur des macros : on y repêche au moins les constructions de types.
  const foundNode = children(node).find((node) => node.type === 'token_tree');

  for (const match of (foundNode?.text ?? '').matchAll(MACRO_CONSTRUCTOR_CALL))
    callable.calls.push(makeCall(node, match[2], match[1], []));
  for (const match of (foundNode?.text ?? '').matchAll(MACRO_METHOD_CALL))
    callable.calls.push(makeCall(node, match[2], match[1], []));
}

function visitAssignment(node: SyntaxNode, callable: Callable): void {
  const fieldName = SELF_FIELD.exec(field(node, 'left')!.text)?.[1];
  const rightNode = field(node, 'right')!;

  if (fieldName)
    callable.assigns.push({
      field: fieldName,
      value: compact(rightNode),
      start: rightNode.startIndex,
      end: rightNode.endIndex,
    });
}

function visitCall(node: SyntaxNode, callable: Callable): void {
  let callee = field(node, 'function')!;

  if (callee.type === 'generic_function') callee = field(callee, 'function')!;
  const argumentList = children(field(node, 'arguments'));
  let name = compact(callee, MAX_CALLEE);
  let receiver: string | undefined;

  if (callee.type === 'field_expression')
    [receiver, name] = [compact(field(callee, 'value')), field(callee, 'field')!.text];
  else if (callee.type === 'scoped_identifier')
    [receiver, name] = [compact(field(callee, 'path')), field(callee, 'name')!.text];
  callable.calls.push(makeCall(node, name, receiver, argumentList.map(argument)));

  if (receiver && LOOP_CALLS.has(name))
    for (const node of argumentList)
      if (node.type === 'closure_expression') {
        const variables = field(node, 'parameters') ? identifiersIn(field(node, 'parameters')!) : [];

        callable.loops.push({ over: receiver, variables });
        if (name === 'for_each' || ITERATOR_CALL.test(receiver))
          callable.flows.push(eachFlow(node, receiver, variables));
      }
}

function visitMatch(node: SyntaxNode, callable: Callable): void {
  const valueNode = field(node, 'value');

  for (const arm of children(field(node, 'body'))) {
    const patternNode = field(arm, 'pattern');

    if (valueNode && patternNode)
      for (const id of identifiersIn(patternNode))
        if (LOWERCASE_START.test(id))
          callable.locals[id] ??= { ...makeLocal(valueNode, hooks), string: undefined };
  }
}

const visibilityOf = (node: SyntaxNode): Visibility => {
  const value = children(node).find((node) => node.type === 'visibility_modifier')?.text;

  return !value ? 'private' : value === 'pub' ? 'public' : 'package';
};

function attribute(node: SyntaxNode): Annotation {
  const otherNode = children(node)[0];
  const tree = children(otherNode).find((node) => node.type === 'token_tree');

  const argumentList = children(tree)
    .filter((node) => STRING_OR_IDENTIFIER_NODE.test(node.type))
    .map(argument);

  return annotation(children(otherNode)[0]?.text.split('::').pop() ?? '', compact(node), argumentList);
}

function typeParameters(node: SyntaxNode): Record<string, string> {
  const out: Record<string, string> = dictionary();

  for (const otherNode of children(field(node, 'type_parameters')))
    if (otherNode.type === 'type_parameter')
      out[field(otherNode, 'name')?.text ?? ''] =
        field(otherNode, 'bounds')?.text.replace(TYPE_COLON, '') ?? '';

  for (const otherNode of children(children(node).find((node) => node.type === 'where_clause'))) {
    const target = field(otherNode, 'left')?.text;

    if (target)
      out[target] = [out[target], field(otherNode, 'bounds')?.text.replace(TYPE_COLON, '')]
        .filter(Boolean)
        .join(' + ');
  }

  return out;
}

function callable(node: SyntaxNode, kind: Callable['kind'], annotations: Annotation[]): Callable {
  const callable = emptyCallable(field(node, 'name')!.text, kind, node);
  const body = field(node, 'body');
  const nodes = children(field(node, 'parameters'));
  const hasSelf = nodes.some((node) => node.type === 'self_parameter');

  callable.parameters = nodes
    .filter((node) => node.type === 'parameter')
    .map((node): Parameter => ({
      name: compact(field(node, 'pattern')),
      type: compact(field(node, 'type')),
      annotations: [],
    }));

  const returned = field(node, 'return_type');

  callable.returnType = returned ? compact(returned) : undefined;
  if (ASYNC_FUNCTION.test(node.text.slice(0, SIGNATURE_START))) callable.isAsync = true;
  callable.annotations = annotations;
  callable.visibility = visibilityOf(node);
  callable.isStatic = kind === 'method' && !hasSelf;
  callable.isAbstract = kind === 'method' && !body;
  callable.body = body?.text ?? '';
  // Remplace les paramètres génériques par leurs bornes : `s: S` où S: Strategy devient `s: Strategy`.
  const otherTypeParameters = typeParameters(node);

  for (const parameter of callable.parameters)
    parameter.type = parameter.type.replace(TYPE_WORD, (item) => otherTypeParameters[item] || item);
  collect(body, callable, hooks);

  return callable;
}

function useTree(node: SyntaxNode, prefix: string, out: FileFacts['imports']): void {
  const join = (path: string, text: string) => (path ? `${path}::${text}` : text);

  const push = (full: string, alias?: string) => {
    const parts = full.split('::');
    const name = parts.pop()!;

    if (name === 'self') return push(parts.join('::'), alias);
    out.push({ source: parts.join('::'), name, local: alias ?? name });
  };

  switch (node.type) {
    case 'use_list':
      return children(node).forEach((node) => useTree(node, prefix, out));
    case 'scoped_use_list':
      return children(field(node, 'list')).forEach((otherNode) =>
        useTree(otherNode, field(node, 'path') ? join(prefix, field(node, 'path')!.text) : prefix, out),
      );
    case 'use_as_clause':
      return push(join(prefix, field(node, 'path')!.text), field(node, 'alias')!.text);
    case 'use_wildcard':
      out.push({ source: join(prefix, children(node)[0]?.text ?? ''), name: '*', local: '*' });

      return;
    default:
      if (PATH_NODE.test(node.type)) push(join(prefix, node.text));
  }
}

export function extractRust(path: string, root: SyntaxNode): FileFacts {
  return new RustFile(path, root).run();
}

class RustFile {
  private readonly path: string;
  private readonly root: SyntaxNode;
  private readonly file: FileFacts;

  constructor(path: string, root: SyntaxNode) {
    this.path = path;
    this.root = root;
    this.file = emptyFile(this.path, 'rust', this.root);
  }

  run(): FileFacts {
    this.items(children(this.root), '');

    this.file.top.endLine = endLine(this.root);

    this.file.top.line = line(this.root);

    return this.file;
  }

  private fields(type: TypeDeclaration, body: SyntaxNode | null): void {
    if (body?.type === 'field_declaration_list')
      for (const node of children(body).filter((node) => node.type === 'field_declaration'))
        type.fields.push(
          makeField(field(node, 'name')!.text, compact(field(node, 'type')), node, {
            visibility: visibilityOf(node),
          }),
        );
    else if (body?.type === 'ordered_field_declaration_list')
      children(body)
        .filter((node) => node.type !== 'visibility_modifier' && !ATTRIBUTE_NODE.test(node.type))
        .forEach((node, index) =>
          type.fields.push(makeField(String(index), compact(node), node, { visibility: 'private' })),
        );
  }

  private items(nodes: SyntaxNode[], inModule: string): void {
    let pending: Annotation[] = [];

    for (const node of nodes) {
      if (node.type === 'attribute_item') {
        pending.push(attribute(node));
        continue;
      }

      if (COMMENT_NODE.test(node.type)) continue;
      const annotations = pending;

      pending = [];

      const isTest = annotations.some(
        (annotation) =>
          (annotation.name === 'cfg' && TEST_ATTRIBUTE.test(annotation.text)) || annotation.name === 'test',
      );

      if (isTest) continue;

      const makeType = (kind: TypeDeclaration['kind']) => {
        const type = emptyType(field(node, 'name')!.text, kind, 'rust', this.path, node);

        if (inModule) type.id = `${this.path}#${inModule}::${type.name}`;
        type.annotations = annotations;
        type.isExported = visibilityOf(node) !== 'private';
        type.typeParameters = typeParameters(node);
        this.file.types.push(type);

        return type;
      };

      this.readItem(node, makeType, annotations, inModule);
    }
  }

  private readItem(
    node: SyntaxNode,
    makeType: (kind: TypeDeclaration['kind']) => TypeDeclaration,
    annotations: Annotation[],
    inModule: string,
  ): void {
    switch (node.type) {
      case 'use_declaration':
        this.readUse(node);
        break;
      case 'struct_item':
      case 'enum_item':
      case 'type_item':
      case 'trait_item':
        this.readType(node, makeType);
        break;
      case 'impl_item':
        this.readImplementation(node);

        break;
      case 'function_item':
        this.file.functions.push(callable(node, 'function', annotations));
        break;
      case 'const_item':
      case 'static_item':
        this.readConstant(node);

        break;
      case 'expression_statement':
      case 'macro_invocation':
        this.readMacro(node);

        break;
      case 'mod_item':
        if (field(node, 'body'))
          this.items(
            children(field(node, 'body')),
            inModule ? `${inModule}::${field(node, 'name')!.text}` : field(node, 'name')!.text,
          );
        break;
    }
  }

  private readType(node: SyntaxNode, makeType: (kind: TypeDeclaration['kind']) => TypeDeclaration): void {
    switch (node.type) {
      case 'struct_item':
        this.fields(makeType('struct'), field(node, 'body'));
        break;
      case 'enum_item':
        readEnum(makeType, node);

        break;
      case 'type_item':
        makeType('alias').fields.push(makeField('=', compact(field(node, 'type')), node));
        break;
      case 'trait_item':
        readTrait(makeType, node);

        break;
    }
  }

  private readUse(node: SyntaxNode): void {
    const argument = field(node, 'argument')!;

    useTree(argument, '', this.file.imports);
    if (visibilityOf(node) !== 'private') useTree(argument, '', this.file.reexports);
  }

  private readImplementation(node: SyntaxNode): void {
    const trait = field(node, 'trait');
    const methods: Callable[] = [];
    let methodAnnotations: Annotation[] = [];

    for (const otherNode of children(field(node, 'body'))) {
      if (otherNode.type === 'attribute_item') methodAnnotations.push(attribute(otherNode));
      else if (otherNode.type === 'function_item') {
        const otherCallable = callable(otherNode, 'method', methodAnnotations);

        if (trait) otherCallable.visibility = 'public';
        methods.push(otherCallable);
        methodAnnotations = [];
      } else if (otherNode.type === 'const_item' && field(otherNode, 'value')) {
        const text = string(field(otherNode, 'value')!);

        if (text) this.file.constants[field(otherNode, 'name')!.text] = text;
      }
    }

    this.file.implementations.push({
      type: compact(field(node, 'type')),
      trait: trait ? compact(trait) : undefined,
      typeParameters: typeParameters(node),
      methods,
    });
  }

  private readMacro(node: SyntaxNode): void {
    const otherNode = node.type === 'macro_invocation' ? node : children(node)[0];

    if (otherNode?.type !== 'macro_invocation') return;
    const body = children(otherNode).find((node) => node.type === 'token_tree')?.text ?? '';

    if (STATIC_MACRO.test(field(otherNode, 'macro')!.text.split('::').pop()!))
      for (const match of body.matchAll(STATIC_DECLARATION))
        this.file.statics.push(
          makeField(match[1], `Lazy<${match[2]}>`, otherNode, { isStatic: true, readonly: true }),
        );
  }

  private readConstant(node: SyntaxNode): void {
    const valueNode = field(node, 'value');
    const name = field(node, 'name')!.text;
    const text = valueNode && string(valueNode);

    if (text) this.file.constants[name] = text;

    this.file.statics.push(
      makeField(name, compact(field(node, 'type')), node, {
        isStatic: true,
        readonly: node.type === 'const_item',
        visibility: visibilityOf(node),
        initializer: valueNode ? compact(valueNode) : undefined,
      }),
    );
  }
}

function readTrait(makeType: (kind: TypeDeclaration['kind']) => TypeDeclaration, node: SyntaxNode): void {
  const type = makeType('trait');

  type.isAbstract = true;

  type.extends = children(field(node, 'bounds'))
    .filter((node) => node.type !== 'lifetime')
    .map((node) => compact(node));

  let methodAnnotations: Annotation[] = [];

  for (const otherNode of children(field(node, 'body'))) {
    if (otherNode.type === 'attribute_item') methodAnnotations.push(attribute(otherNode));
    else if (FUNCTION_NODE.test(otherNode.type)) {
      const otherCallable = callable(otherNode, 'method', methodAnnotations);

      otherCallable.visibility = 'public';
      type.methods.push(otherCallable);
      methodAnnotations = [];
    }
  }
}

function readEnum(makeType: (kind: TypeDeclaration['kind']) => TypeDeclaration, node: SyntaxNode): void {
  const type = makeType('enum');

  let annotations: Annotation[] = [];

  for (const otherNode of children(field(node, 'body'))) {
    if (otherNode.type === 'attribute_item') annotations.push(attribute(otherNode));
    if (otherNode.type !== 'enum_variant') continue;
    const variantName = field(otherNode, 'name')!.text;

    type.variants.push(variantName);
    if (annotations.length) (type.variantAnnotations ??= dictionary())[variantName] = annotations;
    annotations = [];
    const bodyNode = field(otherNode, 'body');

    if (bodyNode) type.fields.push(makeField(variantName, compact(bodyNode), otherNode));
  }
}
