const DOUBLE_QUOTED = /^"([\s\S]*)"$/;
const BACKTICK_QUOTED = /^`([\s\S]*)`$/;
const LINE_BREAK_TAG = /<br\s*\/?>/gi;
const NUMERIC_ENTITY = /#(\d+);/g;

/** Entités de Mermaid, dans l'ordre où on les remplace : `#amp;` après les autres. */
const NAMED_ENTITIES: [entity: string, character: string][] = [
  ['#quot;', '"'],
  ['#lt;', '<'],
  ['#gt;', '>'],
  ['#amp;', '&'],
];

/** Texte lisible d'un libellé : entités et `<br>` remplacés. */
export function decode(text: string): string {
  const named = NAMED_ENTITIES.reduce(
    (text, [entity, character]) => text.replaceAll(entity, character),
    text,
  );

  return named
    .replace(NUMERIC_ENTITY, (_, code) => String.fromCodePoint(Number(code)))
    .replace(LINE_BREAK_TAG, '\n')
    .trim();
}

export const unquote = (text: string): string =>
  decode(text.trim().replace(DOUBLE_QUOTED, '$1').replace(BACKTICK_QUOTED, '$1'));
