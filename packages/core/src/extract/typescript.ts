import type {
  Annotation,
  Argument,
  Call,
  FileFacts,
  Callable,
  Parameter,
  PartialText,
  TypeDeclaration,
  Visibility,
} from '../model.ts';
import { injected, isRoutes, signalStore } from './angular.ts';
import { component, given as handed, routesIn, routesOf, zustand } from './react.ts';
import {
  annotation,
  collect,
  compact,
  dictionary,
  eachFlow,
  emptyFile,
  emptyCallable,
  emptyType,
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

const MAX_CALLEE = 60;
/** `async` se lit au début de la fonction. */
const SIGNATURE_START = 160;
const MAX_INITIALIZER_TEXT = 6000;
const MAX_CONSTANT_TEXT = 40_000;

const OPTIONAL_CHAINING = /\?\./g;
const CONFIG_READER = /^(get|getOrThrow|env|getenv|requireEnv|getEnv)$/;
const STRING_CONVERSION = /^(toString|trim)$/;
const URL_JOIN = /^(join(Paths?|Urls?)?|urlJoin|concat(Paths?|Urls?))$/i;
const REFERENCE = /^[\w$.]+$/;
const STRING_LIKE_NODE = /^(string|template_string|binary_expression|call_expression)$/;
const OUTER_QUOTES = /^['"]|['"]$/g;
const FUNCTION_NODE = /^(arrow_function|function_expression|function)$/;
const NON_NULL_ASSERTION = /!(?=\.|$)/g;
const REFERENCE_NODE = /^(identifier|member_expression)$/;
const THIS_FIELD = /^this\.(#?\w+)$/;
const STATIC_FIELD = /^[A-Z]\w*\.(\w+)$/;
const TYPE_COLON = /^:\s*/;
const PARAMETER_NODE = /_parameter$/;
const ASYNC_FUNCTION = /^(?:(?:public|private|protected|static|override|export|default)\s+)*async\b/;
const EXTENDS_KEYWORD = /^extends\s+/;
const METHOD_NODE = /^(method_definition|abstract_method_signature|method_signature)$/;
const ARROW = /=>/;
const COLLECTION_TYPE = /^(Array|Set|Map|ReadonlyArray)<|\[\]$/;
const TSX_FILE = /\.tsx$/;
const ZUSTAND_PACKAGE = /^zustand(\/|$)/;
const TYPE_ASSERTION = /^(as|satisfies)_expression$/;
const OBJECT_OR_ARRAY = /^(object|array)$/;
const ROUTER_PACKAGE = /router/;
const TYPE_ARGUMENTS = /<[\s\S]*$/;

function string(node: SyntaxNode): PartialText | undefined {
  switch (node.type) {
    case 'string':
      return literal(node.text.slice(1, -1));
    case 'template_string':
      return children(node).length === 0
        ? literal(node.text.slice(1, -1))
        : children(node).flatMap((node): PartialText => {
            if (node.type !== 'template_substitution') return literal(node.text);
            const otherNode = children(node)[0];

            return (otherNode && string(otherNode)) || [{ reference: '?' }];
          });
    case 'identifier':
    case 'member_expression':
    case 'subscript_expression':
      return [{ reference: node.text.replace(OPTIONAL_CHAINING, '.') }];
    case 'parenthesized_expression':
    case 'as_expression':
    case 'satisfies_expression':
    case 'non_null_expression':
    case 'await_expression':
      return children(node)[0] && string(children(node)[0]);
    case 'binary_expression':
      return concatText(node);
    case 'call_expression':
      return callText(node);
    case 'new_expression': {
      if (field(node, 'constructor')?.text !== 'URL') return undefined;
      const nodes = children(field(node, 'arguments'));
      const text = nodes[0] && string(nodes[0]);
      const otherText = nodes[1] && string(nodes[1]);

      return text && otherText ? [...otherText, ...text] : text;
    }
  }

  return undefined;
}

function callText(node: SyntaxNode): PartialText | undefined {
  const callee = field(node, 'function')!;
  const name = callee.type === 'member_expression' ? field(callee, 'property')!.text : callee.text;
  const nodes = children(field(node, 'arguments'));
  // config.get('X'), requireEnv('X', 'défaut') : la clé est un bon indice, le défaut une valeur.
  const key = nodes[0]?.type === 'string' ? nodes[0].text.slice(1, -1) : undefined;

  if (CONFIG_READER.test(name) && key) return [{ reference: key, fallback: nodes[1] && string(nodes[1]) }];
  if (STRING_CONVERSION.test(name) && callee.type === 'member_expression')
    return string(field(callee, 'object')!);
  // `joinPaths(BASE, id)`, `urlJoin(…)` : une adresse assemblée.
  if (URL_JOIN.test(name) && nodes.length > 1 && callee.type !== 'member_expression')
    return nodes.flatMap((node, index): PartialText => [
      ...(index ? literal('/') : []),
      ...(string(node) ?? [{ reference: '?' }]),
    ]);
  const full = REFERENCE.test(callee.text) ? callee.text : name;

  return [
    { reference: `${full}()`, argumentList: nodes.map((node) => string(node) ?? [{ reference: '?' }]) },
  ];
}

function concatText(node: SyntaxNode): PartialText | undefined {
  const operator = field(node, 'operator')?.text;
  const text = string(field(node, 'left')!);
  const otherText = string(field(node, 'right')!);

  if (operator === '+')
    return text || otherText
      ? [...(text ?? [{ reference: '?' }]), ...(otherText ?? [{ reference: '?' }])]
      : undefined;
  if (operator === '??' || operator === '||')
    return [{ reference: field(node, 'left')!.text, fallback: otherText }];

  return undefined;
}

/** Le texte que rend une fonction d'une seule expression. */
function given(node: SyntaxNode): PartialText | undefined {
  const bodyNode = field(node, 'body');

  const otherNode =
    bodyNode?.type === 'statement_block'
      ? children(bodyNode).length === 1 && children(bodyNode)[0].type === 'return_statement'
        ? children(children(bodyNode)[0])[0]
        : undefined
      : bodyNode;

  return otherNode && STRING_LIKE_NODE.test(otherNode.type) ? string(otherNode) : undefined;
}

function readArgument(node: SyntaxNode): Argument {
  const argument: Argument = {
    text: compact(node),
    string: string(node),
    start: node.startIndex,
    end: node.endIndex,
  };

  if (node.type === 'arrow_function') {
    const text = given(node);

    if (text) argument.gives = text;
  }

  if (node.type === 'array') argument.items = children(node).map(readArgument);

  if (node.type === 'object') {
    argument.properties = dictionary();

    for (const otherNode of children(node)) {
      if (otherNode.type === 'pair')
        argument.properties[field(otherNode, 'key')!.text.replace(OUTER_QUOTES, '')] = readArgument(
          field(otherNode, 'value')!,
        );
      else if (otherNode.type === 'shorthand_property_identifier')
        argument.properties[otherNode.text] = {
          text: otherNode.text,
          string: [{ reference: otherNode.text }],
          start: otherNode.startIndex,
          end: otherNode.endIndex,
        };
      else if (otherNode.type === 'method_definition')
        argument.properties[field(otherNode, 'name')!.text] = {
          text: compact(otherNode),
          start: otherNode.startIndex,
          end: otherNode.endIndex,
        };
    }
  }

  return argument;
}

const isFunctionNode = (node: SyntaxNode | null) => !!node && FUNCTION_NODE.test(node.type);

/** Retient une fonction écrite dans une autre, ou dans un objet : elle n'a pas de fiche à elle. */
function closure(callable: Callable, name: string, node: SyntaxNode): void {
  const body = field(node, 'body');

  if (!body) return;
  const only = field(node, 'parameter');

  (callable.closures ??= dictionary())[name] = {
    parameters: only
      ? [only.text]
      : children(field(node, 'parameters')).map((node) => field(node, 'pattern')?.text ?? ''),
    line: line(node),
    start: body.startIndex,
    end: body.endIndex,
  };
}

const hooks: BodyHooks = {
  evaluate: string,
  visit(node, callable) {
    switch (node.type) {
      case 'call_expression':
        visitCall(node, callable);

        break;
      case 'new_expression':
        callable.calls.push(newObjectCall(node));

        break;
      case 'for_in_statement':
        callable.loops.push({
          over: compact(field(node, 'right')).replace(OPTIONAL_CHAINING, '.'),
          variables: identifiersIn(field(node, 'left')!),
        });

        break;
      case 'variable_declarator':
        visitVariable(node, callable);

        break;
      case 'function_declaration':
        if (field(node, 'name')) closure(callable, field(node, 'name')!.text, node);
        break;
      case 'assignment_expression': {
        const leftNode = field(node, 'left')!;
        const rightNode = field(node, 'right')!;
        const fieldName = THIS_FIELD.exec(leftNode.text)?.[1] ?? STATIC_FIELD.exec(leftNode.text)?.[1];

        if (fieldName)
          callable.assigns.push({
            field: fieldName,
            value: compact(rightNode),
            start: rightNode.startIndex,
            end: rightNode.endIndex,
          });
        break;
      }
    }
  },
};

function newObjectCall(node: SyntaxNode): Call {
  return makeCall(
    node,
    compact(field(node, 'constructor')),
    undefined,
    children(field(node, 'arguments')).map(readArgument),
    true,
  );
}

function visitCall(node: SyntaxNode, callable: Callable): void {
  let callee = field(node, 'function');

  // `await post<T>(x)` : la grammaire range l'attente dans le nom appelé.
  if (callee?.type === 'await_expression') callee = children(callee)[0] ?? null;
  const argumentList = field(node, 'arguments');

  if (!callee || argumentList?.type !== 'arguments') return;
  const otherArgumentList = children(argumentList);
  const member = callee.type === 'member_expression';

  const name = member
    ? field(callee, 'property')!.text
    : callee.type === 'identifier' || callee.type === 'super'
      ? callee.text
      : '';

  const receiver = member
    ? compact(field(callee, 'object')).replace(OPTIONAL_CHAINING, '.').replace(NON_NULL_ASSERTION, '')
    : undefined;

  // `httpResource(() => url)` : l'adresse est ce que rend la fonction.
  const lazy =
    name === 'httpResource' && isFunctionNode(otherArgumentList[0])
      ? field(otherArgumentList[0], 'body')
      : null;

  const url = lazyUrl(lazy);

  callable.calls.push(
    makeCall(
      node,
      name || compact(callee, MAX_CALLEE),
      receiver,
      otherArgumentList.map((node, index) => readArgument(index || !url ? node : url)),
    ),
  );

  callable.calls.push(...handed(node, name));
  loopOverCall({ member, name, argumentList: otherArgumentList, callable, receiver });
}

function visitVariable(node: SyntaxNode, callable: Callable): void {
  const value = field(node, 'value');
  const name = field(node, 'name');

  if (value && name?.type === 'identifier')
    callable.locals[name.text] = makeLocal(value, hooks, field(node, 'type'));
  if (name?.type === 'identifier' && isFunctionNode(value)) closure(callable, name.text, value!);

  if (name?.type === 'identifier' && value?.type === 'object')
    for (const node of children(value)) {
      const otherNode =
        node.type === 'method_definition' ? node : node.type === 'pair' ? field(node, 'value') : null;

      const key =
        otherNode && field(node, node.type === 'pair' ? 'key' : 'name')?.text.replace(OUTER_QUOTES, '');

      if (key && (otherNode === node || isFunctionNode(otherNode)))
        closure(callable, `${name.text}.${key}`, otherNode!);
    }
}

interface LoopOverCallInput {
  member: boolean;
  name: string;
  argumentList: SyntaxNode[];
  callable: Callable;
  receiver: string | undefined;
}

function loopOverCall({ member, name, argumentList, callable, receiver }: LoopOverCallInput): void {
  if (member && LOOP_CALLS.has(name))
    for (const node of argumentList)
      if (isFunctionNode(node)) {
        const otherNode = field(node, 'parameters') ?? field(node, 'parameter');
        const variables = otherNode ? identifiersIn(otherNode) : [];

        callable.loops.push({ over: receiver!, variables });
        callable.flows.push(eachFlow(node, receiver!, variables));
      } else if (node === argumentList[0] && REFERENCE_NODE.test(node.type))
        callable.flows.push(eachFlow(node, receiver!, []));
}

function lazyUrl(lazy: SyntaxNode | null): SyntaxNode | null {
  const url =
    lazy?.type === 'statement_block'
      ? children(
          children(lazy)
            .filter((node) => node.type === 'return_statement')
            .at(-1),
        )[0]
      : lazy;

  return url;
}

function decorator(node: SyntaxNode): Annotation {
  const otherNode = children(node)[0];

  if (otherNode?.type !== 'call_expression')
    return annotation(otherNode?.text.split('.').pop() ?? '', compact(node));
  const argumentList = children(field(otherNode, 'arguments')).map(readArgument);
  const properties = argumentList[0]?.properties ?? dictionary<Argument>();

  // Le gabarit écrit sur place se lit en entier.
  const html =
    properties.template &&
    children(children(field(otherNode, 'arguments'))[0])
      .map((node) => field(node, 'key')?.text === 'template' && field(node, 'value'))
      .find((value) => value);

  if (html) properties.template = { ...properties.template, text: html.text.slice(1, -1) };

  return annotation(
    field(otherNode, 'function')!.text.split('.').pop()!,
    compact(node),
    argumentList,
    properties,
  );
}

const typeText = (node: SyntaxNode | null) => (node ? compact(node).replace(TYPE_COLON, '') : '');

const decorators = (node: SyntaxNode) =>
  children(node)
    .filter((node) => node.type === 'decorator')
    .map(decorator);

const visibilityOf = (node: SyntaxNode): Visibility =>
  (children(node).find((node) => node.type === 'accessibility_modifier')?.text as Visibility) ??
  (field(node, 'name')?.type === 'private_property_identifier' ? 'private' : 'public');

const has = (node: SyntaxNode, word: string) =>
  node.children.some((node) => node && !node.isNamed && node.text === word);

function parameters(node: SyntaxNode | null): Parameter[] {
  if (!node) return [];
  if (node.type === 'identifier') return [{ name: node.text, type: '', annotations: [] }];

  return children(node)
    .filter((node) => PARAMETER_NODE.test(node.type))
    .map((node) => ({
      name: field(node, 'pattern')?.text ?? '',
      type: typeText(field(node, 'type')),
      annotations: decorators(node),
    }));
}

function fill(callable: Callable, node: SyntaxNode): Callable {
  const body = field(node, 'body');

  callable.parameters = parameters(field(node, 'parameters') ?? field(node, 'parameter'));
  callable.returnType = typeText(field(node, 'return_type')) || undefined;
  if (ASYNC_FUNCTION.test(node.text.slice(0, SIGNATURE_START))) callable.isAsync = true;
  callable.body = body?.text ?? '';
  const gives = given(node);

  if (gives) callable.gives = gives;
  // `remove(id, request = this.http.delete(id))` : la valeur par défaut est du code comme un autre.
  for (const otherNode of children(field(node, 'parameters')))
    if (field(otherNode, 'value')) collect(field(otherNode, 'value'), callable, hooks);
  collect(body, callable, hooks);

  return callable;
}

function typeParameters(node: SyntaxNode): Record<string, string> {
  const out: Record<string, string> = dictionary();

  for (const otherNode of children(field(node, 'type_parameters')))
    out[field(otherNode, 'name')?.text ?? ''] =
      field(otherNode, 'constraint')?.text.replace(EXTENDS_KEYWORD, '') ?? '';

  return out;
}

function members(type: TypeDeclaration, body: SyntaxNode | null, abstractMembers: boolean): void {
  const constructorCallable = body ? emptyCallable('<init>', 'constructor', body) : null;

  if (constructorCallable) constructorCallable.visibility = 'private';
  let pending: Annotation[] = [];

  for (const node of children(body)) {
    if (node.type === 'decorator') {
      pending.push(decorator(node));
      continue;
    }

    const annotations = [...pending, ...decorators(node)];

    pending = [];
    const name = field(node, 'name')?.text ?? '';

    readMember({ member: node, name, type, annotations, abstractMembers, initializer: constructorCallable });
  }

  if (constructorCallable && (constructorCallable.calls.length || constructorCallable.references.length))
    type.methods.push(constructorCallable);
}

interface ReadMemberInput {
  member: SyntaxNode;
  name: string;
  type: TypeDeclaration;
  annotations: Annotation[];
  abstractMembers: boolean;
  initializer: Callable | null;
}

function readMember(input: ReadMemberInput): void {
  const { type } = input.member;

  if (METHOD_NODE.test(type)) readMethod(input);
  else if (type === 'public_field_definition' || type === 'property_signature') readField(input);
}

function readMethod({ member: node, name, type, annotations, abstractMembers }: ReadMemberInput): void {
  const isConstructor = name === 'constructor';

  const callable = fill(
    emptyCallable(isConstructor ? type.name : name, isConstructor ? 'constructor' : 'method', node),
    node,
  );

  callable.annotations = annotations;
  callable.visibility = visibilityOf(node);
  callable.isStatic = has(node, 'static');
  // Dans une classe, une method_signature est une surcharge : l'implémentation suit.
  if (node.type === 'method_signature' && !abstractMembers) return;
  callable.isAbstract = node.type !== 'method_definition';
  type.methods.push(callable);
  if (isConstructor)
    for (const otherNode of children(field(node, 'parameters')))
      if (
        children(otherNode).some((node) => node.type === 'accessibility_modifier') ||
        has(otherNode, 'readonly')
      )
        type.fields.push(
          makeField(field(otherNode, 'pattern')!.text, typeText(field(otherNode, 'type')), otherNode, {
            visibility: visibilityOf(otherNode),
            readonly: has(otherNode, 'readonly'),
          }),
        );
}

function readField({
  member: node,
  name,
  type: otherType,
  annotations,
  abstractMembers,
  initializer: constructorCallable,
}: ReadMemberInput): void {
  const value = field(node, 'value');
  const typeName = typeText(field(node, 'type'));
  const functionType = ARROW.test(typeName) && !COLLECTION_TYPE.test(typeName);

  if (isFunctionNode(value) || (abstractMembers && functionType)) {
    const callable = isFunctionNode(value)
      ? fill(emptyCallable(name, 'method', node), value!)
      : emptyCallable(name, 'method', node);

    callable.annotations = annotations;
    callable.visibility = visibilityOf(node);
    callable.isStatic = has(node, 'static');
    callable.isAbstract = !value;
    otherType.methods.push(callable);

    return;
  }

  let type = declaredType(typeName, value, node);

  otherType.fields.push(
    makeField(name, type, node, {
      visibility: visibilityOf(node),
      isStatic: has(node, 'static'),
      readonly: has(node, 'readonly'),
      annotations,
      value: value ? string(value) : undefined,
      initializer: value ? compact(value, MAX_INITIALIZER_TEXT) : undefined,
    }),
  );

  if (value && constructorCallable) collect(value, constructorCallable, hooks);
}

function declaredType(typeName: string, value: SyntaxNode | null, node: SyntaxNode) {
  let type =
    typeName ||
    (value?.type === 'new_expression'
      ? compact(field(value, 'constructor')) +
        (children(value).find((node) => node.type === 'type_arguments')?.text ?? '')
      : injected(value));

  if (has(node, '?')) type += '?';

  return type;
}

export function extractTypeScript(path: string, root: SyntaxNode): FileFacts {
  return new TypeScriptFile(path, root).run();
}

class TypeScriptFile {
  private readonly path: string;
  private readonly root: SyntaxNode;
  private readonly file: FileFacts;
  private readonly exportedNames = new Set<string>();
  private readonly tools = { fill, readArgument };

  constructor(path: string, root: SyntaxNode) {
    this.path = path;
    this.root = root;
    this.file = emptyFile(this.path, 'typescript', this.root);
  }

  run(): FileFacts {
    this.readStatements();
    this.readRouters();
    for (const type of this.file.types) if (this.exportedNames.has(type.name)) type.isExported = true;

    return this.file;
  }

  private readStatements(): void {
    for (const node of children(this.root)) {
      if (node.type === 'import_statement') {
        this.readImport(node);
      } else if (node.type === 'export_statement') {
        this.readExport(node);
      } else if (!this.readDeclaration(node, false, [], false)) collect(node, this.file.top, hooks);
    }
  }

  private readExport(node: SyntaxNode): void {
    const source = field(node, 'source')?.text.slice(1, -1);
    const declaration = field(node, 'declaration');
    const isDefault = has(node, 'default');

    if (source !== undefined) {
      const clause = children(node).find((node) => node.type === 'export_clause');

      if (!clause) this.file.reexports.push({ source, name: '*', local: '*' });
      for (const node of children(clause))
        this.file.reexports.push({
          source,
          name: field(node, 'name')!.text,
          local: (field(node, 'alias') ?? field(node, 'name'))!.text,
        });
    } else if (declaration) {
      if (!this.readDeclaration(declaration, true, decorators(node), isDefault))
        collect(declaration, this.file.top, hooks);
    } else {
      const value = field(node, 'value');

      if (value?.type === 'identifier')
        this.file.reexports.push({ source: '', name: value.text, local: 'default' });
      else if (value && this.inReact('default', value, node, true))
        this.file.reexports.push({ source: '', name: 'default', local: 'default' });
      else if (value) {
        this.table('default', '', value);
        collect(value, this.file.top, hooks);
      }

      for (const otherNode of children(children(node).find((node) => node.type === 'export_clause'))) {
        const name = field(otherNode, 'name')!.text;

        this.exportedNames.add(name);

        this.file.reexports.push({
          source: '',
          name,
          local: (field(otherNode, 'alias') ?? field(otherNode, 'name'))!.text,
        });
      }
    }
  }

  private readImport(node: SyntaxNode): void {
    const source = field(node, 'source')?.text.slice(1, -1) ?? '';
    const clause = children(node).find((node) => node.type === 'import_clause');

    if (!clause) this.file.imports.push({ source, name: '', local: '' });

    for (const node of children(clause)) {
      if (node.type === 'identifier') this.file.imports.push({ source, name: 'default', local: node.text });
      else if (node.type === 'namespace_import')
        this.file.imports.push({ source, name: '*', local: children(node)[0].text });
      else
        for (const otherNode of children(node))
          this.file.imports.push({
            source,
            name: field(otherNode, 'name')!.text,
            local: (field(otherNode, 'alias') ?? field(otherNode, 'name'))!.text,
          });
    }
  }

  private readRouters(): void {
    if (this.file.imports.some((imported) => ROUTER_PACKAGE.test(imported.source)))
      for (const node of this.root.descendantsOfType(['call_expression', 'jsx_element'])) {
        if (!node) continue;

        const name =
          node.type === 'call_expression'
            ? (field(node, 'function')?.text.replace(TYPE_ARGUMENTS, '') ?? '')
            : '';

        const argument =
          node.type === 'jsx_element' ? routesIn(node, this.tools) : routesOf(node, name, this.tools);

        if (!argument) continue;

        const owner =
          node.parent?.type === 'variable_declarator'
            ? field(node.parent, 'name')!.text
            : `routes@${node.startPosition.row + 1}`;

        (this.file.routes ??= dictionary())[owner] = { ...argument, text: 'react' };
      }
  }

  private store(
    name: string,
    value: SyntaxNode | null,
    at: SyntaxNode,
    exported: boolean,
    owner?: SyntaxNode,
  ): void {
    const type = signalStore(name, value, this.path, at, this.root, this.tools, owner);

    if (type) {
      type.isExported = exported;
      this.file.types = this.file.types.filter((type) => type.name !== name);
      this.file.types.push(type);
    }
  }

  /** Un composant React ou un magasin Zustand remplace la fonction ou la constante qui le déclare. */
  private inReact(name: string, value: SyntaxNode | null, at: SyntaxNode, exported: boolean): boolean {
    const type =
      (TSX_FILE.test(this.path) ? component(name, value, this.path, at, this.tools) : undefined) ??
      (this.file.imports.some((imported) => ZUSTAND_PACKAGE.test(imported.source))
        ? zustand(name, value, this.path, at, this.tools)
        : undefined);

    if (!type) return false;
    type.isExported = exported;
    this.file.types.push(type);

    return true;
  }

  private table(name: string, type: string, value: SyntaxNode | null): void {
    if (value && isRoutes(type, value))
      (this.file.routes ??= dictionary())[name] = readArgument(
        value.type === 'satisfies_expression' ? children(value)[0] : value,
      );
  }

  private readDeclaration(
    node: SyntaxNode,
    exported: boolean,
    annotations: Annotation[],
    isDefault: boolean,
  ): boolean {
    switch (node.type) {
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        return this.readClass(node, exported, annotations, isDefault);
      }
      case 'interface_declaration': {
        return this.readInterface(node, exported);
      }
      case 'type_alias_declaration': {
        return this.readAlias(node, exported);
      }
      case 'enum_declaration': {
        return this.readEnum(node, exported);
      }
      case 'function_declaration':
      case 'generator_function_declaration': {
        return this.readFunction(node, exported, isDefault);
      }
      case 'lexical_declaration':
      case 'variable_declaration':
        for (const otherNode of children(node).filter((node) => node.type === 'variable_declarator')) {
          this.readVariable(otherNode, exported);
        }

        return true;
    }

    return false;
  }

  private readClass(
    node: SyntaxNode,
    exported: boolean,
    annotations: Annotation[],
    isDefault: boolean,
  ): boolean {
    const type = emptyType(field(node, 'name')?.text ?? 'default', 'class', 'typescript', this.path, node);

    type.isAbstract = node.type === 'abstract_class_declaration';
    type.isExported = exported;
    type.annotations = [...annotations, ...decorators(node)];
    type.typeParameters = typeParameters(node);

    for (const otherNode of children(children(node).find((node) => node.type === 'class_heritage'))) {
      if (otherNode.type === 'extends_clause')
        type.extends = [
          compact(field(otherNode, 'value')) + (field(otherNode, 'type_arguments')?.text ?? ''),
        ];
      if (otherNode.type === 'implements_clause')
        type.implements = children(otherNode).map((node) => compact(node));
    }

    members(type, field(node, 'body'), false);
    for (const field of type.fields)
      if (field.isStatic && field.value) this.file.constants[`${type.name}.${field.name}`] = field.value;
    if (isDefault) this.file.reexports.push({ source: '', name: type.name, local: 'default' });
    this.file.types.push(type);

    return true;
  }

  private readFunction(node: SyntaxNode, exported: boolean, isDefault: boolean): boolean {
    {
      const name = field(node, 'name')?.text ?? 'default';

      if (this.inReact(name, node, node, exported)) {
        if (isDefault) this.file.reexports.push({ source: '', name, local: 'default' });

        return true;
      }
    }

    const callable = fill(emptyCallable(field(node, 'name')?.text ?? 'default', 'function', node), node);

    callable.visibility = exported ? 'public' : 'private';
    this.file.functions.push(callable);
    for (const otherNode of children(field(node, 'body')).filter((node) => node.type === 'return_statement'))
      this.store(callable.name, children(otherNode)[0], node, exported, node);
    if (isDefault) this.file.reexports.push({ source: '', name: callable.name, local: 'default' });

    return true;
  }

  private readAlias(node: SyntaxNode, exported: boolean): boolean {
    // `type UserStore = InstanceType<typeof UserStore>` : c'est le magasin.
    if (
      this.file.types.some(
        (type) => type.name === field(node, 'name')!.text && type.annotations[0]?.name === 'signalStore',
      )
    )
      return true;
    const value = field(node, 'value')!;
    const type = emptyType(field(node, 'name')!.text, 'alias', 'typescript', this.path, node);

    type.isExported = exported;
    type.typeParameters = typeParameters(node);
    if (value.type === 'object_type') members(type, value, true);
    else type.fields.push(makeField('=', compact(value), node));
    this.file.types.push(type);

    return true;
  }

  private readEnum(node: SyntaxNode, exported: boolean): boolean {
    const type = emptyType(field(node, 'name')!.text, 'enum', 'typescript', this.path, node);

    type.isExported = exported;

    for (const otherNode of children(field(node, 'body'))) {
      const name = (field(otherNode, 'name') ?? otherNode).text;

      type.variants.push(name);
      const value = field(otherNode, 'value');
      const text = value && string(value);

      if (text) this.file.constants[`${type.name}.${name}`] = text;
    }

    this.file.types.push(type);

    return true;
  }

  private readInterface(node: SyntaxNode, exported: boolean): boolean {
    const type = emptyType(field(node, 'name')!.text, 'interface', 'typescript', this.path, node);

    type.isAbstract = true;
    type.isExported = exported;
    type.typeParameters = typeParameters(node);

    type.extends = children(children(node).find((node) => node.type === 'extends_type_clause')).map((node) =>
      compact(node),
    );

    members(type, field(node, 'body'), true);
    this.file.types.push(type);

    return true;
  }

  private readVariable(node: SyntaxNode, exported: boolean): void {
    const value = field(node, 'value');
    const name = field(node, 'name')!.text;

    if (exported) this.exportedNames.add(name);
    this.store(name, value, node, exported);
    if (this.inReact(name, value, node, exported)) return;
    this.table(name, typeText(field(node, 'type')), value);

    if (isFunctionNode(value)) {
      this.addFunction(name, node, value, exported);

      return;
    }

    collect(node, this.file.top, hooks);
    this.keepConstants(value, name, node);
    const typeName = typeText(field(node, 'type'));

    this.file.statics.push(
      makeField(
        name,
        typeName || (value?.type === 'new_expression' ? compact(field(value, 'constructor')) : ''),
        node,
        {
          visibility: exported ? 'public' : 'private',
          isStatic: true,
          readonly: true,
          initializer: value ? compact(value) : undefined,
        },
      ),
    );
  }

  private keepConstants(value: SyntaxNode | null, name: string, node: SyntaxNode) {
    let otherNode = value;

    while (otherNode && TYPE_ASSERTION.test(otherNode.type)) otherNode = children(otherNode)[0] ?? null;
    const text = otherNode && string(otherNode);

    if (text) this.file.constants[name] = text;

    // const TOPICS = { created: 'orders.created' } : chaque entrée devient une constante qualifiée.
    const addProperties = (argument: Argument, prefix: string) => {
      for (const [key, otherArgument] of Object.entries(argument.properties ?? {})) {
        const text = otherArgument.string ?? otherArgument.gives;

        if (text) this.file.constants[`${prefix}.${key}`] = text;
        if (otherArgument.properties) addProperties(otherArgument, `${prefix}.${key}`);
      }
    };

    const said =
      typeText(field(node, 'type')) ||
      (value?.type === 'satisfies_expression' ? compact(children(value)[1]) : '');

    // Au-delà, ce sont des données, pas du code.
    if (otherNode && OBJECT_OR_ARRAY.test(otherNode.type) && otherNode.text.length < MAX_CONSTANT_TEXT)
      (this.file.objects ??= dictionary())[name] = {
        type: said,
        value: readArgument(otherNode),
        line: line(node),
      };
    if (otherNode?.type === 'object') addProperties(readArgument(otherNode), name);
    if (otherNode?.type === 'call_expression' && field(otherNode, 'function')?.text === 'Object.freeze')
      addProperties(readArgument(children(field(otherNode, 'arguments'))[0]), name);
  }

  private addFunction(name: string, node: SyntaxNode, value: SyntaxNode | null, exported: boolean): void {
    const callable = fill(emptyCallable(name, 'function', node), value!);

    callable.visibility = exported ? 'public' : 'private';
    this.file.functions.push(callable);
    this.store(name, field(value!, 'body'), node, exported, value!);
  }
}
