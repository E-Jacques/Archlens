import type { FileFacts, Callable, Span } from '../model.ts';
import type { SyntaxNode } from './common.ts';

// Empreinte cyrb53 : ces valeurs font partie de l'algorithme.
const SEED_A = 0xdeadbeef;
const SEED_B = 0x41c6ce57;
const STEP_A = 2654435761;
const STEP_B = 1597334677;
const MIX_A = 2246822507;
const MIX_B = 3266489909;
const SHIFT_A = 16;
const SHIFT_B = 13;
const TWO_POW_32 = 4294967296;
const LOW_21_BITS = 2097151;
const BASE_36 = 36;

const STRING_OR_BLANKS = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\s+/g;
const STRING = /("(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)/;
const PUNCTUATION_SPACING = / ?([^\w$ ]) ?/g;
const OUTER_SPACES = /^ | $/g;
const TRAILING_COMMA = /,(?=[)\]}])/g;
const RUST_TEST_CONFIG = /cfg\s*\(.*\btest\b/;
const NEUTRAL_KEYWORD = /\b(export|const|let|var|default|declare)\b|[;,]/g;
const ROUTE_METHOD = /^(get|post|put|delete|patch|head|options|all|route)$/;
const INLINE_FUNCTION = /=>|^(async )?function|^\w+\(/;

/** Ce qui ne change rien au fonctionnement, et les imports, dont l'effet se lit là où ils servent. */
const ASIDE = [
  'comment',
  'line_comment',
  'block_comment',
  'import_statement',
  'import_declaration',
  'package_declaration',
  'use_declaration',
];

const RUNNING = new Set([
  'if_statement',
  'for_statement',
  'for_in_statement',
  'while_statement',
  'do_statement',
  'try_statement',
  'switch_statement',
  'macro_invocation',
  'macro_definition',
]);

/** Même texte pour deux mises en forme du même code. Les chaînes gardent leurs blancs. */
const squeeze = (text: string): string =>
  text
    .replace(STRING_OR_BLANKS, (_, string?: string) =>
      string === undefined ? ' ' : string[0] === '`' ? string : `"${string.slice(1, -1)}"`,
    )
    .split(STRING)
    .map((part, index) =>
      index % 2
        ? part
        : part.replace(PUNCTUATION_SPACING, '$1').replace(OUTER_SPACES, '').replace(TRAILING_COMMA, ''),
    )
    .join('');

/** cyrb53 : court, rapide et sans dépendance. Il ne protège de rien, il compare. */
function hash(text: string): string {
  let [firstHash, secondHash] = [SEED_A, SEED_B];

  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);

    firstHash = Math.imul(firstHash ^ code, STEP_A);
    secondHash = Math.imul(secondHash ^ code, STEP_B);
  }

  firstHash =
    Math.imul(firstHash ^ (firstHash >>> SHIFT_A), MIX_A) ^
    Math.imul(secondHash ^ (secondHash >>> SHIFT_B), MIX_B);

  secondHash =
    Math.imul(secondHash ^ (secondHash >>> SHIFT_A), MIX_A) ^
    Math.imul(firstHash ^ (firstHash >>> SHIFT_B), MIX_B);

  return (TWO_POW_32 * (LOW_21_BITS & secondHash) + (firstHash >>> 0)).toString(BASE_36);
}

/** Remplace des intervalles par des blancs, en une seule passe. */
function mask(text: string, spans: number[][]): string {
  let out = '';
  let at = 0;

  for (const [firstHash, secondHash] of spans.sort((first, second) => first[0] - second[0]))
    if (secondHash > at) {
      const start = Math.max(firstHash, at);

      out += text.slice(at, start) + ' '.repeat(secondHash - start);
      at = secondHash;
    }

  return out + text.slice(at);
}

/** Pose une empreinte sur chaque déclaration, pour savoir plus tard laquelle a vraiment changé. */
export function fingerprint(file: FileFacts, source: string, root: SyntaxNode): void {
  const bare = mask(source, asideSpans(file, root));

  const whole: Part = { span: [0, source.length] };

  const sign = (part: Part, inner: Part[] = []) => {
    const [firstHash, secondHash] = part.span!;

    const text = mask(
      bare.slice(firstHash, secondHash),
      inner
        .map((part) => [part.span![0] - firstHash, part.span![1] - firstHash])
        .filter(([x, y]) => x >= 0 && y <= secondHash - firstHash),
    );

    // Hors des déclarations, il ne reste d'elles que des mots vides : « export const ; ».
    part.code = hash(squeeze(part === whole ? text.replace(NEUTRAL_KEYWORD, ' ') : text));
  };

  // Un gestionnaire écrit sur place n'est pas une déclaration, mais une séquence en part.
  signRouteHandlers(file, bare);
  const own = (callables: Callable[]) => callables.filter((callable) => callable.name !== '<init>');

  const methods = own([
    ...file.types.flatMap((type) => type.methods),
    ...file.implementations.flatMap((implementations) => implementations.methods),
  ]);

  const parts: Part[] = [...methods, ...file.functions, ...file.statics];

  parts.forEach((part) => sign(part));
  // Les champs ont eux aussi un intervalle, mais c'est leur type et leur valeur qu'on compare.
  for (const type of file.types) sign(type, own(type.methods));
  sign(whole, [...file.types, ...parts]);
  file.code = whole.code;
  file.runsAtTop = root.namedChildren.some((node) => node !== null && runs(node)) || undefined;
  for (const part of [
    ...parts,
    ...file.types,
    ...file.types.flatMap((type) => [...type.methods, ...type.fields]),
    file.top,
  ])
    delete part.span;
}

/** Une instruction de premier niveau qui fait quelque chose, sans rien déclarer. */
function runs(node: SyntaxNode): boolean {
  if (node.type === 'export_statement') {
    const value = node.childForFieldName('value');

    return value !== null && value.type !== 'identifier';
  }

  // `'use strict'` n'est qu'une consigne.
  if (node.type === 'expression_statement') return node.namedChildren[0]?.type !== 'string';

  return RUNNING.has(node.type);
}

function signRouteHandlers(file: FileFacts, bare: string) {
  const units = [
    file.top,
    ...file.functions,
    ...file.types.flatMap((type) => type.methods),
    ...file.implementations.flatMap((implementations) => implementations.methods),
  ];

  for (const callable of units)
    for (const call of callable.calls)
      if (ROUTE_METHOD.test(call.name))
        for (const argument of call.argumentList.flatMap((argument) => [
          argument,
          ...Object.values(argument.properties ?? {}),
        ]))
          if (INLINE_FUNCTION.test(argument.text))
            argument.code = hash(squeeze(bare.slice(argument.start, argument.end)));
}

/** Ce qui ne compte pas dans l'empreinte : commentaires, relais, tests écrits à côté du code. */
function asideSpans(file: FileFacts, root: SyntaxNode) {
  const aside = root
    .descendantsOfType(ASIDE)
    .filter((node) => node !== null)
    .map((node) => [node.startIndex, node.endIndex]);

  // `export … from` et `mod x;` ne font que relayer.
  for (const node of root.descendantsOfType(['export_statement', 'mod_item']))
    if (
      node &&
      (node.type === 'mod_item' ? !node.childForFieldName('body') : node.childForFieldName('source'))
    )
      aside.push([node.startIndex, node.endIndex]);

  // Les tests écrits à côté du code Rust ne changent pas ce que fait le programme.
  if (file.lang === 'rust')
    for (const node of root.descendantsOfType('mod_item')) {
      if (!node) continue;
      let otherNode = node.previousNamedSibling;

      while (otherNode?.type === 'attribute_item' && !RUST_TEST_CONFIG.test(otherNode.text))
        otherNode = otherNode.previousNamedSibling;
      if (otherNode?.type === 'attribute_item') aside.push([otherNode.startIndex, node.endIndex]);
    }

  return aside;
}

type Part = { span?: Span; code?: string };
