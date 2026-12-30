// Ce que partagent les petits lecteurs de texte.

/** Ce qui ouvre et ferme un niveau : appel, liste, objet. */
export const OPENING = '([{';
export const CLOSING = ')]}';

const ESCAPED = '\\$&';

/** Le texte, avec une barre oblique inverse devant chaque signe de `special`, pour entrer dans une regex. */
export const escapeAll = (text: string, special: RegExp): string => text.replace(special, ESCAPED);
