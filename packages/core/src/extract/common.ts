import type { Node } from 'web-tree-sitter';
import type {
  Annotation,
  Argument,
  Call,
  Field,
  FileFacts,
  Flow,
  Callable,
  Language,
  Local,
  PartialText,
  TypeDeclaration,
  TypeKind,
} from '../model.ts';

const MAX_CONDITION = 90;
const MAX_COLLECTION = 50;

const COMMENT_NODE = /^(?:line_|block_)?comment$/;
const COMMENT_START = /\/[/*]/;
const LINE_BREAK = /\s*\n\s*/g;
const MEMBER_DOT = / ?\.\s*(?=\w)/g;
const BLANKS = /\s+/g;
const PARENTHESIZED = /^\((.*)\)$/;
const COMMENT_SUFFIX = /comment$/;
const SWITCH_BRANCH = /^(switch_case|switch_default|switch_block_statement_group|switch_rule|match_arm)$/;
const CASE_KEYWORD = /^case\s+/;
const DEFAULT_CASE = /^(default|_)$/;
const FINAL_SEMICOLON = /;$/;
const UPPERCASE_START = /^[A-Z]/;
const TYPE_COLON = /^:\s*/;
const TYPE_OR_ANNOTATION = /type|annotation/;

export type SyntaxNode = Node;

const isNote = (node: SyntaxNode): boolean => COMMENT_NODE.test(node.type);

/** Les enfants qui portent du code. Un commentaire peut se glisser partout dans l'arbre : il n'est jamais un enfant. */
export const children = (node: SyntaxNode | null | undefined): SyntaxNode[] =>
  node ? (node.namedChildren.filter((node) => node && !isNote(node)) as SyntaxNode[]) : [];
/** Les champs que tree-sitter donne aux nœuds des grammaires lues ici. */
type NodeField =
  | 'alias'
  | 'alternative'
  | 'argument'
  | 'arguments'
  | 'body'
  | 'bounds'
  | 'condition'
  | 'consequence'
  | 'constraint'
  | 'constructor'
  | 'declaration'
  | 'field'
  | 'function'
  | 'interfaces'
  | 'key'
  | 'left'
  | 'list'
  | 'macro'
  | 'name'
  | 'object'
  | 'operator'
  | 'parameter'
  | 'parameters'
  | 'path'
  | 'pattern'
  | 'property'
  | 'return_type'
  | 'right'
  | 'source'
  | 'superclass'
  | 'trait'
  | 'type'
  | 'type_arguments'
  | 'type_parameters'
  | 'value';

export const field = (node: SyntaxNode, fieldName: NodeField): SyntaxNode | null =>
  node.childForFieldName(fieldName);
/** Dictionnaire sans prototype : un identifiant analysé peut s'appeler `constructor` ou `toString`. */
export const dictionary = <T>(): Record<string, T> => Object.create(null);
export const line = (node: SyntaxNode): number => node.startPosition.row + 1;
export const endLine = (node: SyntaxNode): number => node.endPosition.row + 1;
export const literal = (text: string): PartialText => [{ literal: text }];

/** Le texte d'un nœud, sans les commentaires qu'il contient. */
function bareText(node: SyntaxNode): string {
  if (!COMMENT_START.test(node.text)) return node.text;
  let out = '';
  let at = node.startIndex;

  for (const otherNode of node.descendantsOfType(['comment', 'line_comment', 'block_comment']))
    if (otherNode && otherNode.startIndex >= at) {
      out += node.text.slice(at - node.startIndex, otherNode.startIndex - node.startIndex);
      at = otherNode.endIndex;
    }

  return (out + node.text.slice(at - node.startIndex)).trim();
}

/** Texte compact : sans commentaires, sans retours ligne ni blancs autour des points d'une chaîne fluide. */
export const compact = (node: SyntaxNode | null | undefined, max = 600): string =>
  node ? bareText(node).replace(LINE_BREAK, ' ').replace(MEMBER_DOT, '.').slice(0, max) : '';

export const emptyCallable = (name: string, kind: Callable['kind'], node: SyntaxNode): Callable => ({
  name,
  kind,
  parameters: [],
  annotations: [],
  visibility: 'public',
  isStatic: false,
  isAbstract: false,
  line: line(node),
  endLine: endLine(node),
  body: '',
  calls: [],
  loops: [],
  flows: [],
  locals: dictionary(),
  assigns: [],
  references: [],
  span: [node.startIndex, node.endIndex],
});

export const emptyType = (
  name: string,
  kind: TypeKind,
  lang: Language,
  file: string,
  node: SyntaxNode,
): TypeDeclaration => ({
  id: `${file}#${name}`,
  name,
  kind,
  lang,
  file,
  line: line(node),
  endLine: endLine(node),
  project: '',
  module: '',
  isAbstract: false,
  isExported: false,
  extends: [],
  implements: [],
  typeParameters: dictionary(),
  annotations: [],
  fields: [],
  methods: [],
  variants: [],
  span: [node.startIndex, node.endIndex],
});

export const emptyFile = (path: string, lang: Language, root: SyntaxNode): FileFacts => ({
  path,
  lang,
  project: '',
  module: '',
  imports: [],
  reexports: [],
  types: [],
  functions: [],
  top: emptyCallable('<module>', 'module', root),
  statics: [],
  constants: dictionary(),
  implementations: [],
  lines: root.endPosition.row + 1,
  hasSyntaxErrors: root.hasError,
});

/** Appels dont le lambda reçoit chaque élément du receveur. */
export const LOOP_CALLS = new Set([
  'forEach',
  'for_each',
  'map',
  'filter',
  'flatMap',
  'flat_map',
  'some',
  'every',
  'any',
  'all',
  'reduce',
  'fold',
  'mapToInt',
  'mapToDouble',
  'mapToLong',
  'anyMatch',
  'allMatch',
  'noneMatch',
  'find',
  'filter_map',
  'reduceRight',
  'removeIf',
]);

const short = (node: SyntaxNode | null | undefined): string => {
  const text = compact(node)
    .replace(BLANKS, ' ')
    .replace(PARENTHESIZED, (all, item: string) => (balanced(item) ? item : all));

  return text.length > MAX_CONDITION ? `${text.slice(0, MAX_CONDITION - 1)}…` : text;
};

function balanced(text: string): boolean {
  let depth = 0;

  for (const character of text) {
    if (character === '(') depth++;
    if (character === ')' && --depth < 0) return false;
  }

  return !depth;
}

/** Le corps d'un lambda passé à `forEach`, `map`… s'exécute pour chaque élément. */
export const eachFlow = (node: SyntaxNode, over: string, variables: string[]): Flow => ({
  kind: 'boucle',
  group: node.startIndex,
  label: `pour chaque ${variables[0] ? `${variables[0]} de ` : 'élément de '}${over.length > MAX_COLLECTION ? `${over.slice(0, MAX_COLLECTION - 1)}…` : over}`,
  start: node.startIndex,
  end: node.endIndex,
});

/** Conditions, boucles et rattrapages d'erreur : les trois langages les nomment presque pareil. */
function flow(node: SyntaxNode, callable: Callable): void {
  const add = (kind: Flow['kind'], group: number, label: string, bareNode: SyntaxNode | null | undefined) => {
    if (bareNode)
      callable.flows.push({
        kind,
        group,
        label,
        line: line(bareNode),
        start: bareNode.startIndex,
        end: bareNode.endIndex,
      });
  };

  const inner = (bareNode: SyntaxNode | null) =>
    bareNode?.type === 'else_clause'
      ? (children(bareNode).find((node) => !COMMENT_SUFFIX.test(node.type)) ?? null)
      : bareNode;

  return frameOf(node, inner, add);
}

function frameOf(
  node: SyntaxNode,
  inner: (bareNode: SyntaxNode | null) => SyntaxNode | null,
  add: (kind: Flow['kind'], group: number, label: string, bareNode: SyntaxNode | null | undefined) => void,
) {
  switch (node.type) {
    case 'if_statement':
    case 'if_expression':
    case 'ternary_expression':
      return ifFlow(node, inner, add);
    case 'switch_statement':
    case 'switch_expression':
    case 'match_expression':
      return matchFlow(node, add);
    case 'for_in_statement':
    case 'enhanced_for_statement':
    case 'for_expression':
      return add(
        'boucle',
        node.startIndex,
        `pour chaque ${short(field(node, 'left') ?? field(node, 'name') ?? field(node, 'pattern'))} de ${short(field(node, 'right') ?? field(node, 'value'))}`,
        field(node, 'body'),
      );
    case 'for_statement':
    case 'while_statement':
    case 'while_expression':
    case 'do_statement':
    case 'loop_expression': {
      const character = short(field(node, 'condition')).replace(FINAL_SEMICOLON, '');

      return add(
        'boucle',
        node.startIndex,
        character ? `tant que ${character}` : 'répéter',
        field(node, 'body'),
      );
    }
    case 'catch_clause':
      return add('erreur', node.startIndex, 'en cas d’erreur', field(node, 'body'));
  }
}

function ifFlow(
  node: SyntaxNode,
  inner: (bareNode: SyntaxNode | null) => SyntaxNode | null,
  add: (kind: Flow['kind'], group: number, label: string, bareNode: SyntaxNode | null | undefined) => void,
): void {
  // `else if` : une branche de plus du même choix, pas un choix dans le choix.
  const up = node.parent?.type === 'else_clause' ? node.parent.parent : node.parent;

  if (up?.type === node.type && inner(field(up, 'alternative'))?.id === node.id) return;

  for (let bareNode: SyntaxNode | null = node; bareNode;) {
    add('si', node.startIndex, short(field(bareNode, 'condition')), field(bareNode, 'consequence'));
    const other: SyntaxNode | null = inner(field(bareNode, 'alternative'));

    if (other?.type !== node.type) {
      add('si', node.startIndex, '', other);

      return;
    }

    bareNode = other;
  }
}

function matchFlow(
  node: SyntaxNode,
  add: (kind: Flow['kind'], group: number, label: string, bareNode: SyntaxNode | null | undefined) => void,
): void {
  const on = short(field(node, 'value') ?? field(node, 'condition'));

  for (const otherNode of children(field(node, 'body'))) {
    if (!SWITCH_BRANCH.test(otherNode.type)) continue;

    const mark =
      otherNode.type === 'switch_case'
        ? field(otherNode, 'value')
        : otherNode.type === 'match_arm'
          ? field(otherNode, 'pattern')
          : children(otherNode).find((node) => node.type === 'switch_label');

    const text = short(mark).replace(CASE_KEYWORD, '');

    add('si', node.startIndex, !text || DEFAULT_CASE.test(text) ? '' : `${on} : ${text}`, otherNode);
  }
}

/** Partie propre à chaque langage du parcours d'un corps de fonction. */
export interface BodyHooks {
  /** Renvoie faux pour ne pas descendre dans le nœud. */
  visit(node: SyntaxNode, callable: Callable): boolean | void;
  evaluate(node: SyntaxNode): PartialText | undefined;
}

export function collect(root: SyntaxNode | null, callable: Callable, hooks: BodyHooks): void {
  if (!root) return;
  const references = new Set(callable.references);
  const stack: SyntaxNode[] = [root];

  while (stack.length) {
    const node = stack.pop()!;

    if ((node.type === 'type_identifier' || node.type === 'identifier') && UPPERCASE_START.test(node.text))
      references.add(node.text);
    flow(node, callable);
    if (hooks.visit(node, callable) === false) continue;
    const nodes = node.namedChildren;

    for (let index = nodes.length - 1; index >= 0; index--) if (nodes[index]) stack.push(nodes[index]!);
  }

  callable.references = [...references];
  // La pile produit un ordre préfixe ; on trie par position pour des sorties stables.
  callable.calls.sort((first, second) => first.start - second.start || second.end - first.end);
}

export const makeLocal = (node: SyntaxNode, hooks: BodyHooks, type?: SyntaxNode | null): Local => ({
  text: compact(node),
  string: hooks.evaluate(node),
  start: node.startIndex,
  end: node.endIndex,
  ...(type ? { type: compact(type).replace(TYPE_COLON, '') } : {}),
});

export const makeCall = (
  node: SyntaxNode,
  name: string,
  receiver: string | undefined,
  argumentList: Argument[],
  isNew = false,
): Call => ({
  name,
  receiver,
  argumentList,
  line: line(node),
  start: node.startIndex,
  end: node.endIndex,
  ...(isNew ? { isNew } : {}),
});

export const annotation = (
  name: string,
  text: string,
  argumentList: Argument[] = [],
  properties: Record<string, Argument> = dictionary(),
): Annotation => ({ name, text, argumentList, properties });

export const makeField = (
  name: string,
  type: string,
  node: SyntaxNode,
  details: Partial<Field> = {},
): Field => ({
  name,
  type,
  visibility: 'public',
  isStatic: false,
  readonly: false,
  annotations: [],
  line: line(node),
  endLine: endLine(node),
  span: [node.startIndex, node.endIndex],
  ...details,
});

export const identifiersIn = (node: SyntaxNode): string[] => {
  if (node.type === 'identifier' || node.type === 'shorthand_property_identifier_pattern') return [node.text];

  return children(node)
    .filter((node) => !TYPE_OR_ANNOTATION.test(node.type))
    .flatMap(identifiersIn);
};
