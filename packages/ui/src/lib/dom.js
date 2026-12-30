// Fabrique d'éléments pour les moteurs de dessin (carte, UML, diagrammes). Les écrans, eux, sont en Preact.
import { typo, VERBATIM } from './text.ts';

/** h('div.panel', {onclick}, ...enfants) : tout texte passe par textContent, jamais par innerHTML. */
export function h(sel, ...rest) {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElement(tag || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const x of rest.flat(Infinity)) {
    if (x === null || x === undefined || x === false || x === '') continue;
    if (typeof x === 'object' && !(x instanceof Node)) {
      for (const [k, v] of Object.entries(x)) {
        if (v === undefined || v === null) continue;
        if (k.startsWith('on')) e[k] = v;
        else if (k === 'data') Object.assign(e.dataset, v);
        else if (k in e && k !== 'list') e[k] = v;
        else e.setAttribute(k, v);
      }
    } else e.append(typeof x === 'string' && !VERBATIM.test(tag) ? typo(x) : x);
  }
  return e;
}
/** Même chose pour du SVG. */
export function g(sel, attrs = {}, ...kids) {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  if (cls.length) e.setAttribute('class', cls.join(' '));
  for (const [k, v] of Object.entries(attrs)) if (typeof v === 'function') e[k] = v; else if (v !== undefined && v !== null) e.setAttribute(k, v);
  e.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
