import type {
  Annotation,
  Argument,
  FileFacts,
  Callable,
  Parameter,
  PartialText,
  TypeDeclaration,
  TypeKind,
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
  field,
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

const TEXT_BLOCK = '"""';

const FORMAT_SPECIFIER = /%[-\d.]*[a-zA-Z]/;
const URI_TYPE = /^(URI|URL|String)$/;
const COLLECTION_FACTORY = /^(of|asList|singletonList|singleton)$/;
const ANNOTATION_NODE = /annotation$/;
const STREAM_CALL = /stream\(/i;
const TYPE_ARGUMENTS = /<[\s\S]*$/;
const THIS_FIELD = /^this\.(\w+)$/;
const EXTENDS_KEYWORD = /^extends\s+/;
const METHOD_DECLARATION = /^(method|constructor|compact_constructor)_declaration$/;
const IDENTIFIER_NODE = /identifier$/;

function string(node: SyntaxNode): PartialText | undefined {
  switch (node.type) {
    case 'string_literal': {
      const text = node.text;

      return literal(
        text.startsWith('"""') ? text.slice(TEXT_BLOCK.length, -TEXT_BLOCK.length).trim() : text.slice(1, -1),
      );
    }
    case 'identifier':
    case 'field_access':
      return [{ reference: node.text }];
    case 'parenthesized_expression':
    case 'cast_expression': {
      const nodes = children(node);

      return nodes.length ? string(nodes[nodes.length - 1]) : undefined;
    }
    case 'binary_expression': {
      if (field(node, 'operator')?.text !== '+') return undefined;
      const text = string(field(node, 'left')!);
      const otherText = string(field(node, 'right')!);

      return text || otherText
        ? [...(text ?? [{ reference: '?' }]), ...(otherText ?? [{ reference: '?' }])]
        : undefined;
    }
    case 'method_invocation':
      return callText(node);
    case 'object_creation_expression': {
      if (!URI_TYPE.test(field(node, 'type')?.text ?? '')) return undefined;
      const otherNode = children(field(node, 'arguments'))[0];

      return otherNode && string(otherNode);
    }
  }

  return undefined;
}

function callText(node: SyntaxNode): PartialText | undefined {
  const name = field(node, 'name')?.text ?? '';
  const object = field(node, 'object');
  const argumentList = children(field(node, 'arguments'));

  if (name === 'create' && object?.text === 'URI' && argumentList[0]) return string(argumentList[0]);
  const format =
    name === 'format' && object?.text === 'String' ? argumentList[0] : name === 'formatted' ? object : null;

  if (format) {
    const text = string(format);
    const rest = name === 'format' ? argumentList.slice(1) : argumentList;

    if (text?.length === 1 && 'literal' in text[0]) {
      const out: PartialText = [];

      text[0].literal.split(FORMAT_SPECIFIER).forEach((part, index) => {
        if (index) out.push(...((rest[index - 1] && string(rest[index - 1])) || [{ reference: 'arg' }]));
        out.push({ literal: part });
      });

      return out;
    }
  }

  return [{ reference: `${name}()` }];
}

function argument(node: SyntaxNode): Argument {
  const otherArgument: Argument = {
    text: compact(node),
    string: string(node),
    start: node.startIndex,
    end: node.endIndex,
  };

  if (node.type === 'element_value_array_initializer' || node.type === 'array_initializer')
    otherArgument.items = children(node).map(argument);
  if (node.type === 'method_invocation' && COLLECTION_FACTORY.test(field(node, 'name')?.text ?? ''))
    otherArgument.items = children(field(node, 'arguments')).map(argument);
  if (node.type === 'array_creation_expression')
    otherArgument.items = children(field(node, 'value')).map(argument);

  return otherArgument;
}

function otherAnnotation(node: SyntaxNode): Annotation {
  const name = (field(node, 'name')?.text ?? '').split('.').pop()!;
  const props: Record<string, Argument> = dictionary();
  const argumentList: Argument[] = [];

  for (const otherNode of children(field(node, 'arguments'))) {
    if (otherNode.type === 'element_value_pair')
      props[field(otherNode, 'key')!.text] = argument(field(otherNode, 'value')!);
    else argumentList.push(argument(otherNode));
  }

  if (argumentList[0]) props.value ??= argumentList[0];

  return annotation(name, compact(node), argumentList, props);
}

interface Modifiers {
  visibility: Visibility;
  words: Set<string>;
  annotations: Annotation[];
}

function modules(node: SyntaxNode): Modifiers {
  const foundNode = children(node).find((node) => node.type === 'modifiers');

  const annotations = children(foundNode)
    .filter((node) => ANNOTATION_NODE.test(node.type))
    .map(otherAnnotation);

  const words = new Set<string>();

  for (const otherNode of foundNode?.children ?? [])
    if (otherNode && !otherNode.isNamed) words.add(otherNode.text);

  const visibility: Visibility = words.has('public')
    ? 'public'
    : words.has('private')
      ? 'private'
      : words.has('protected')
        ? 'protected'
        : 'package';

  return { visibility: visibility, words, annotations: annotations };
}

const hooks: BodyHooks = {
  evaluate: string,
  visit(node, callable) {
    switch (node.type) {
      case 'method_invocation':
        visitCall(node, callable);

        break;
      case 'method_reference': {
        const [otherNode, innerNode] = children(node);

        if (otherNode) callable.calls.push(makeCall(node, innerNode?.text ?? 'new', otherNode.text, []));
        break;
      }
      case 'object_creation_expression':
        callable.calls.push(
          makeCall(
            node,
            (field(node, 'type')?.text ?? '').replace(TYPE_ARGUMENTS, ''),
            undefined,
            children(field(node, 'arguments')).map(argument),
            true,
          ),
        );

        break;
      case 'explicit_constructor_invocation':
        callable.calls.push(
          makeCall(
            node,
            field(node, 'constructor')?.text ?? 'super',
            undefined,
            children(field(node, 'arguments')).map(argument),
          ),
        );

        break;
      case 'enhanced_for_statement':
        callable.loops.push({
          over: compact(field(node, 'value')),
          variables: [field(node, 'name')?.text ?? ''],
        });
        break;
      case 'variable_declarator':
        visitVariable(node, callable);
        break;
      case 'assignment_expression':
        visitAssignment(node, callable);
        break;
    }
  },
};

function visitVariable(node: SyntaxNode, callable: Callable): void {
  const valueNode = field(node, 'value');
  const name = field(node, 'name')?.text;

  if (valueNode && name)
    callable.locals[name] = makeLocal(
      valueNode,
      hooks,
      node.parent && field(node.parent, 'type')?.text !== 'var' ? field(node.parent, 'type') : null,
    );
}

function visitAssignment(node: SyntaxNode, callable: Callable): void {
  const leftNode = field(node, 'left')!;
  const rightNode = field(node, 'right')!;
  const file = leftNode.type === 'identifier' ? leftNode.text : THIS_FIELD.exec(leftNode.text)?.[1];

  if (file)
    callable.assigns.push({
      field: file,
      value: compact(rightNode),
      start: rightNode.startIndex,
      end: rightNode.endIndex,
    });
}

function visitCall(node: SyntaxNode, callable: Callable): void {
  const name = field(node, 'name')?.text ?? '';
  const object = field(node, 'object');
  const argumentList = children(field(node, 'arguments'));

  callable.calls.push(makeCall(node, name, object ? compact(object) : undefined, argumentList.map(argument)));
  // `Optional.map` n'est pas une boucle.
  const each = !!object && (name === 'forEach' || STREAM_CALL.test(object.text));

  if (object && LOOP_CALLS.has(name))
    for (const node of argumentList) {
      if (node.type === 'lambda_expression') {
        const parametersNode = field(node, 'parameters');

        const variables = !parametersNode
          ? []
          : parametersNode.type === 'identifier'
            ? [parametersNode.text]
            : children(parametersNode).map((node) => field(node, 'name')?.text ?? node.text);

        callable.loops.push({ over: compact(object), variables: variables });
        if (each) callable.flows.push(eachFlow(node, compact(object), variables));
      } else if (node.type === 'method_reference') {
        callable.loops.push({ over: compact(object), variables: [children(node)[0]?.text ?? ''] });
        if (each) callable.flows.push(eachFlow(node, compact(object), []));
      }
    }
}

function parameters(node: SyntaxNode | null): Parameter[] {
  return children(node).flatMap((node) => {
    if (node.type === 'formal_parameter')
      return [
        {
          name: field(node, 'name')?.text ?? '',
          type: compact(field(node, 'type')),
          annotations: modules(node).annotations,
        },
      ];

    if (node.type === 'spread_parameter') {
      const nodes = children(node).filter((node) => node.type !== 'modifiers');

      return [
        {
          name: field(nodes[1], 'name')?.text ?? '',
          type: `${nodes[0].text}[]`,
          annotations: modules(node).annotations,
        },
      ];
    }

    return [];
  });
}

function typeParameters(node: SyntaxNode): Record<string, string> {
  const out: Record<string, string> = dictionary();

  for (const otherNode of children(field(node, 'type_parameters'))) {
    const nodes = children(otherNode);

    out[nodes[0]?.text ?? ''] =
      nodes.find((node) => node.type === 'type_bound')?.text.replace(EXTENDS_KEYWORD, '') ?? '';
  }

  return out;
}

const KINDS: Record<string, TypeKind> = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  record_declaration: 'record',
};

export function extractJava(path: string, root: SyntaxNode): FileFacts {
  return new JavaFile(path, root).run();
}

interface ReadMemberInput {
  node: SyntaxNode;
  outer: string;
  name: string;
  member: (node: SyntaxNode) => void;
  type: TypeDeclaration;
  initializer: Callable;
  kind: TypeKind;
}

class JavaFile {
  private readonly path: string;
  private readonly root: SyntaxNode;
  private readonly file: FileFacts;

  constructor(path: string, root: SyntaxNode) {
    this.path = path;
    this.root = root;
    this.file = emptyFile(this.path, 'java', this.root);
  }

  run(): FileFacts {
    for (const node of children(this.root)) {
      if (node.type === 'package_declaration')
        this.file.packageName = children(node).find((node) => IDENTIFIER_NODE.test(node.type))?.text;
      else if (node.type === 'import_declaration') {
        const full = children(node).find((node) => IDENTIFIER_NODE.test(node.type))!.text;
        const wildcard = children(node).some((node) => node.type === 'asterisk');
        const index = full.lastIndexOf('.');

        if (wildcard) this.file.imports.push({ source: full, name: '*', local: '*' });
        else
          this.file.imports.push({
            source: full.slice(0, index),
            name: full.slice(index + 1),
            local: full.slice(index + 1),
          });
      } else if (KINDS[node.type]) this.visitType(node, '');
    }

    this.file.types.sort((first, second) => first.line - second.line);

    return this.file;
  }

  private visitType(node: SyntaxNode, outer: string): void {
    const kind = KINDS[node.type];
    const name = field(node, 'name')!.text;
    const type: TypeDeclaration = emptyType(name, kind, 'java', this.path, node);

    if (outer) type.id = `${this.path}#${outer}.${name}`;
    const modifiers = modules(node);

    type.annotations = modifiers.annotations;
    type.isAbstract = modifiers.words.has('abstract') || kind === 'interface';
    type.isExported = modifiers.visibility === 'public';
    type.typeParameters = typeParameters(node);
    const parentType = field(node, 'superclass');

    if (parentType) type.extends = children(parentType).map((node) => compact(node));

    const contract = children(field(node, 'interfaces'))
      .flatMap(children)
      .map((node) => compact(node));

    type.implements = contract;
    const extension = children(node).find((node) => node.type === 'extends_interfaces');

    if (extension)
      type.extends = children(extension)
        .flatMap(children)
        .map((node) => compact(node));
    if (kind === 'record')
      for (const parameter of parameters(field(node, 'parameters')))
        type.fields.push(
          makeField(parameter.name, parameter.type, node, {
            visibility: 'private',
            readonly: true,
            annotations: parameter.annotations,
          }),
        );

    const initial = emptyCallable('<init>', 'constructor', node);

    initial.visibility = 'private';

    const member = (node: SyntaxNode) => {
      return this.readMember({ node: node, outer, name, member, type: type, initializer: initial, kind });
    };

    children(field(node, 'body')).forEach(member);
    if (initial.calls.length || initial.references.length) type.methods.push(initial);
    this.file.types.push(type);
  }

  private readMember({
    node: node,
    outer,
    name,
    member,
    type: type,
    initializer: initial,
    kind,
  }: ReadMemberInput): void {
    if (KINDS[node.type]) return this.visitType(node, outer ? `${outer}.${name}` : name);
    if (node.type === 'enum_body_declarations') return children(node).forEach(member);

    if (node.type === 'enum_constant') {
      type.variants.push(field(node, 'name')!.text);
      collect(field(node, 'body'), initial, hooks);

      return;
    }

    if (node.type === 'static_initializer') return collect(node, initial, hooks);

    if (node.type === 'field_declaration' || node.type === 'constant_declaration') {
      this.readFields(node, type, initial);

      return;
    }

    if (METHOD_DECLARATION.test(node.type)) {
      readMethod(node, name, kind, type);
    }
  }

  private readFields(node: SyntaxNode, type: TypeDeclaration, initial: Callable): void {
    const fieldModifiers = modules(node);
    const constant = node.type === 'constant_declaration';

    for (const otherNode of children(node).filter((node) => node.type === 'variable_declarator')) {
      const valueNode = field(otherNode, 'value');

      const otherField = makeField(field(otherNode, 'name')!.text, compact(field(node, 'type')), otherNode, {
        visibility: constant ? 'public' : fieldModifiers.visibility,
        isStatic: constant || fieldModifiers.words.has('static'),
        readonly: constant || fieldModifiers.words.has('final'),
        annotations: fieldModifiers.annotations,
        value: valueNode ? string(valueNode) : undefined,
        initializer: valueNode ? compact(valueNode) : undefined,
      });

      type.fields.push(otherField);
      if (valueNode) collect(valueNode, initial, hooks);
      if (otherField.value && otherField.isStatic) this.file.constants[otherField.name] ??= otherField.value;
    }
  }
}

function readMethod(node: SyntaxNode, name: string, kind: string, type: TypeDeclaration): void {
  const methodModifiers = modules(node);
  const constructors = node.type !== 'method_declaration';
  const body = field(node, 'body');
  const callable: Callable = emptyCallable(
    constructors ? name : field(node, 'name')!.text,
    constructors ? 'constructor' : 'method',
    node,
  );

  callable.parameters = parameters(field(node, 'parameters'));
  callable.returnType = constructors ? undefined : compact(field(node, 'type'));
  callable.annotations = methodModifiers.annotations;
  callable.visibility =
    kind === 'interface' && methodModifiers.visibility === 'package' ? 'public' : methodModifiers.visibility;
  callable.isStatic = methodModifiers.words.has('static');
  callable.isAbstract = !body && !constructors;
  callable.body = body?.text ?? '';
  collect(body, callable, hooks);
  type.methods.push(callable);
}
