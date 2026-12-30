import type { Node } from 'web-tree-sitter';
import type {
  Annotation,
  Arg,
  Call,
  Field,
  FileFacts,
  Flow,
  Fn,
  Lang,
  Local,
  Str,
  TypeDecl,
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

export type N = Node;

const isNote = (n: N): boolean => COMMENT_NODE.test(n.type);

/** Les enfants qui portent du code. Un commentaire peut se glisser partout dans l'arbre : il n'est jamais un enfant. */
export const kids = (n: N | null | undefined): N[] =>
  n ? (n.namedChildren.filter((k) => k && !isNote(k)) as N[]) : [];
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

export const fld = (n: N, f: NodeField): N | null => n.childForFieldName(f);
/** Dictionnaire sans prototype : un identifiant analysé peut s'appeler `constructor` ou `toString`. */
export const dict = <T>(): Record<string, T> => Object.create(null);
export const line = (n: N): number => n.startPosition.row + 1;
export const endLine = (n: N): number => n.endPosition.row + 1;
export const lit = (s: string): Str => [{ literal: s }];

/** Le texte d'un nœud, sans les commentaires qu'il contient. */
function bareText(n: N): string {
  if (!COMMENT_START.test(n.text)) return n.text;
  let out = '';
  let at = n.startIndex;

  for (const c of n.descendantsOfType(['comment', 'line_comment', 'block_comment']))
    if (c && c.startIndex >= at) {
      out += n.text.slice(at - n.startIndex, c.startIndex - n.startIndex);
      at = c.endIndex;
    }

  return (out + n.text.slice(at - n.startIndex)).trim();
}

/** Texte compact : sans commentaires, sans retours ligne ni blancs autour des points d'une chaîne fluide. */
export const compact = (n: N | null | undefined, max = 600): string =>
  n ? bareText(n).replace(LINE_BREAK, ' ').replace(MEMBER_DOT, '.').slice(0, max) : '';

export const emptyFn = (name: string, kind: Fn['kind'], n: N): Fn => ({
  name,
  kind,
  parameters: [],
  annotations: [],
  visibility: 'public',
  isStatic: false,
  isAbstract: false,
  line: line(n),
  endLine: endLine(n),
  body: '',
  calls: [],
  loops: [],
  flows: [],
  locals: dict(),
  assigns: [],
  references: [],
  span: [n.startIndex, n.endIndex],
});

export const emptyType = (name: string, kind: TypeKind, lang: Lang, file: string, n: N): TypeDecl => ({
  id: `${file}#${name}`,
  name,
  kind,
  lang,
  file,
  line: line(n),
  endLine: endLine(n),
  project: '',
  module: '',
  isAbstract: false,
  isExported: false,
  extends: [],
  implements: [],
  typeParams: dict(),
  annotations: [],
  fields: [],
  methods: [],
  variants: [],
  span: [n.startIndex, n.endIndex],
});

export const emptyFile = (path: string, lang: Lang, root: N): FileFacts => ({
  path,
  lang,
  project: '',
  module: '',
  imports: [],
  reexports: [],
  types: [],
  functions: [],
  top: emptyFn('<module>', 'module', root),
  statics: [],
  constants: dict(),
  impls: [],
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

const short = (n: N | null | undefined): string => {
  const t = compact(n)
    .replace(BLANKS, ' ')
    .replace(PARENTHESIZED, (all, x: string) => (balanced(x) ? x : all));

  return t.length > MAX_CONDITION ? `${t.slice(0, MAX_CONDITION - 1)}…` : t;
};

function balanced(s: string): boolean {
  let d = 0;

  for (const c of s) {
    if (c === '(') d++;
    if (c === ')' && --d < 0) return false;
  }

  return !d;
}

/** Le corps d'un lambda passé à `forEach`, `map`… s'exécute pour chaque élément. */
export const eachFlow = (a: N, over: string, vars: string[]): Flow => ({
  kind: 'boucle',
  group: a.startIndex,
  label: `pour chaque ${vars[0] ? `${vars[0]} de ` : 'élément de '}${over.length > MAX_COLLECTION ? `${over.slice(0, MAX_COLLECTION - 1)}…` : over}`,
  start: a.startIndex,
  end: a.endIndex,
});

/** Conditions, boucles et rattrapages d'erreur : les trois langages les nomment presque pareil. */
function flow(n: N, fn: Fn): void {
  const add = (kind: Flow['kind'], group: number, label: string, x: N | null | undefined) => {
    if (x) fn.flows.push({ kind, group, label, line: line(x), start: x.startIndex, end: x.endIndex });
  };

  const inner = (x: N | null) =>
    x?.type === 'else_clause' ? (kids(x).find((k) => !COMMENT_SUFFIX.test(k.type)) ?? null) : x;

  switch (n.type) {
    case 'if_statement':
    case 'if_expression':
    case 'ternary_expression':
      return ifFlow(n, inner, add);
    case 'switch_statement':
    case 'switch_expression':
    case 'match_expression':
      return matchFlow(n, add);
    case 'for_in_statement':
    case 'enhanced_for_statement':
    case 'for_expression':
      return add(
        'boucle',
        n.startIndex,
        `pour chaque ${short(fld(n, 'left') ?? fld(n, 'name') ?? fld(n, 'pattern'))} de ${short(fld(n, 'right') ?? fld(n, 'value'))}`,
        fld(n, 'body'),
      );
    case 'for_statement':
    case 'while_statement':
    case 'while_expression':
    case 'do_statement':
    case 'loop_expression': {
      const c = short(fld(n, 'condition')).replace(FINAL_SEMICOLON, '');

      return add('boucle', n.startIndex, c ? `tant que ${c}` : 'répéter', fld(n, 'body'));
    }
    case 'catch_clause':
      return add('erreur', n.startIndex, 'en cas d’erreur', fld(n, 'body'));
  }
}

function ifFlow(
  n: N,
  inner: (x: N | null) => N | null,
  add: (kind: Flow['kind'], group: number, label: string, x: N | null | undefined) => void,
): void {
  // `else if` : une branche de plus du même choix, pas un choix dans le choix.
  const up = n.parent?.type === 'else_clause' ? n.parent.parent : n.parent;

  if (up?.type === n.type && inner(fld(up, 'alternative'))?.id === n.id) return;

  for (let x: N | null = n; x;) {
    add('si', n.startIndex, short(fld(x, 'condition')), fld(x, 'consequence'));
    const other: N | null = inner(fld(x, 'alternative'));

    if (other?.type !== n.type) {
      add('si', n.startIndex, '', other);

      return;
    }

    x = other;
  }
}

function matchFlow(
  n: N,
  add: (kind: Flow['kind'], group: number, label: string, x: N | null | undefined) => void,
): void {
  const on = short(fld(n, 'value') ?? fld(n, 'condition'));

  for (const c of kids(fld(n, 'body'))) {
    if (!SWITCH_BRANCH.test(c.type)) continue;

    const mark =
      c.type === 'switch_case'
        ? fld(c, 'value')
        : c.type === 'match_arm'
          ? fld(c, 'pattern')
          : kids(c).find((k) => k.type === 'switch_label');

    const text = short(mark).replace(CASE_KEYWORD, '');

    add('si', n.startIndex, !text || DEFAULT_CASE.test(text) ? '' : `${on} : ${text}`, c);
  }
}

/** Partie propre à chaque langage du parcours d'un corps de fonction. */
export interface BodyHooks {
  /** Renvoie faux pour ne pas descendre dans le nœud. */
  visit(n: N, fn: Fn): boolean | void;
  evaluate(n: N): Str | undefined;
}

export function collect(root: N | null, fn: Fn, hooks: BodyHooks): void {
  if (!root) return;
  const refs = new Set(fn.references);
  const stack: N[] = [root];

  while (stack.length) {
    const n = stack.pop()!;

    if ((n.type === 'type_identifier' || n.type === 'identifier') && UPPERCASE_START.test(n.text))
      refs.add(n.text);
    flow(n, fn);
    if (hooks.visit(n, fn) === false) continue;
    const c = n.namedChildren;

    for (let i = c.length - 1; i >= 0; i--) if (c[i]) stack.push(c[i]!);
  }

  fn.references = [...refs];
  // La pile produit un ordre préfixe ; on trie par position pour des sorties stables.
  fn.calls.sort((a, b) => a.start - b.start || b.end - a.end);
}

export const mkLocal = (n: N, h: BodyHooks, type?: N | null): Local => ({
  text: compact(n),
  string: h.evaluate(n),
  start: n.startIndex,
  end: n.endIndex,
  ...(type ? { type: compact(type).replace(TYPE_COLON, '') } : {}),
});

export const mkCall = (n: N, name: string, recv: string | undefined, args: Arg[], isNew = false): Call => ({
  name,
  receiver: recv,
  argumentList: args,
  line: line(n),
  start: n.startIndex,
  end: n.endIndex,
  ...(isNew ? { isNew } : {}),
});

export const annotation = (
  name: string,
  text: string,
  args: Arg[] = [],
  props: Record<string, Arg> = dict(),
): Annotation => ({ name, text, argumentList: args, properties: props });

export const mkField = (name: string, type: string, n: N, o: Partial<Field> = {}): Field => ({
  name,
  type,
  visibility: 'public',
  isStatic: false,
  readonly: false,
  annotations: [],
  line: line(n),
  endLine: endLine(n),
  span: [n.startIndex, n.endIndex],
  ...o,
});

export const identsIn = (n: N): string[] => {
  if (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern') return [n.text];

  return kids(n)
    .filter((k) => !TYPE_OR_ANNOTATION.test(k.type))
    .flatMap(identsIn);
};
