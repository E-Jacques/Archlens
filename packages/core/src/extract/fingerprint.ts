import type { FileFacts, Fn, Span } from '../model.ts';
import type { N } from './common.ts';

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

/** Même texte pour deux mises en forme du même code. Les chaînes gardent leurs blancs. */
const squeeze = (s: string): string =>
  s
    .replace(STRING_OR_BLANKS, (_, str?: string) =>
      str === undefined ? ' ' : str[0] === '`' ? str : `"${str.slice(1, -1)}"`,
    )
    .split(STRING)
    .map((x, i) =>
      i % 2 ? x : x.replace(PUNCTUATION_SPACING, '$1').replace(OUTER_SPACES, '').replace(TRAILING_COMMA, ''),
    )
    .join('');

/** cyrb53 : court, rapide et sans dépendance. Il ne protège de rien, il compare. */
function hash(s: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];

  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);

    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }

  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);

  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Remplace des intervalles par des blancs, en une seule passe. */
function mask(text: string, spans: number[][]): string {
  let out = '';
  let at = 0;

  for (const [a, b] of spans.sort((x, y) => x[0] - y[0]))
    if (b > at) {
      const s = Math.max(a, at);

      out += text.slice(at, s) + ' '.repeat(b - s);
      at = b;
    }

  return out + text.slice(at);
}

/** Pose une empreinte sur chaque déclaration, pour savoir plus tard laquelle a vraiment changé. */
export function fingerprint(f: FileFacts, source: string, root: N): void {
  const bare = mask(source, asideSpans(f, root));

  const whole: Part = { span: [0, source.length] };

  const sign = (p: Part, inner: Part[] = []) => {
    const [a, b] = p.span!;

    const text = mask(
      bare.slice(a, b),
      inner.map((i) => [i.span![0] - a, i.span![1] - a]).filter(([x, y]) => x >= 0 && y <= b - a),
    );

    // Hors des déclarations, il ne reste d'elles que des mots vides : « export const ; ».
    p.code = hash(squeeze(p === whole ? text.replace(NEUTRAL_KEYWORD, ' ') : text));
  };

  // Un gestionnaire écrit sur place n'est pas une déclaration, mais une séquence en part.
  const units = [
    f.top,
    ...f.functions,
    ...f.types.flatMap((t) => t.methods),
    ...f.impls.flatMap((i) => i.methods),
  ];

  for (const u of units)
    for (const c of u.calls)
      if (ROUTE_METHOD.test(c.name))
        for (const a of c.args.flatMap((x) => [x, ...Object.values(x.props ?? {})]))
          if (INLINE_FUNCTION.test(a.text)) a.code = hash(squeeze(bare.slice(a.start, a.end)));
  const own = (ms: Fn[]) => ms.filter((m) => m.name !== '<init>');
  const methods = own([...f.types.flatMap((t) => t.methods), ...f.impls.flatMap((i) => i.methods)]);
  const parts: Part[] = [...methods, ...f.functions, ...f.statics];

  parts.forEach((p) => sign(p));
  // Les champs ont eux aussi un intervalle, mais c'est leur type et leur valeur qu'on compare.
  for (const t of f.types) sign(t, own(t.methods));
  sign(whole, [...f.types, ...parts]);
  f.code = whole.code;
  for (const p of [...parts, ...f.types, ...f.types.flatMap((t) => [...t.methods, ...t.fields]), f.top])
    delete p.span;
}

/** Ce qui ne compte pas dans l'empreinte : commentaires, relais, tests écrits à côté du code. */
function asideSpans(f: FileFacts, root: N) {
  const aside = root
    .descendantsOfType(ASIDE)
    .filter((n) => n !== null)
    .map((n) => [n.startIndex, n.endIndex]);

  // `export … from` et `mod x;` ne font que relayer.
  for (const n of root.descendantsOfType(['export_statement', 'mod_item']))
    if (n && (n.type === 'mod_item' ? !n.childForFieldName('body') : n.childForFieldName('source')))
      aside.push([n.startIndex, n.endIndex]);

  // Les tests écrits à côté du code Rust ne changent pas ce que fait le programme.
  if (f.lang === 'rust')
    for (const m of root.descendantsOfType('mod_item')) {
      if (!m) continue;
      let p = m.previousNamedSibling;

      while (p?.type === 'attribute_item' && !RUST_TEST_CONFIG.test(p.text)) p = p.previousNamedSibling;
      if (p?.type === 'attribute_item') aside.push([p.startIndex, m.endIndex]);
    }

  return aside;
}

type Part = { span?: Span; code?: string };
