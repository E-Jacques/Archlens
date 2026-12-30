// Fabrique d'éléments pour les moteurs de dessin (carte, UML, diagrammes). Les écrans, eux, sont en Preact.
import { typo, VERBATIM } from './text.ts';

type Props = Record<string, unknown>;
/** Ce que `h` accepte après le sélecteur : des enfants, ou un objet d'attributs. */
export type Kid = Node | string | number | false | null | undefined | Props | Kid[];
export type SvgKid = Node | string | false | null | undefined | SvgKid[];
/** `div.panel` donne la balise `div`. */
type TagOf<S extends string> = S extends `${infer T}.${string}` ? T : S;
type HtmlOf<S extends string> =
  TagOf<S> extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[TagOf<S>] : HTMLElement;
type SvgOf<S extends string> =
  TagOf<S> extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[TagOf<S>] : SVGElement;

/** h('div.panel', {onclick}, ...enfants) : tout texte passe par textContent, jamais par innerHTML. */
export function h<S extends string>(sel: S, ...rest: Kid[]): HtmlOf<S> {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElement(tag || 'div');

  if (cls.length) e.className = cls.join(' ');

  for (const x of (rest as unknown[]).flat(Infinity) as Exclude<Kid, Kid[]>[]) {
    if (x === null || x === undefined || x === false || x === '') continue;
    if (typeof x === 'object' && !(x instanceof Node)) {
      for (const [k, v] of Object.entries(x)) {
        if (v === undefined || v === null) continue;
        if (k.startsWith('on')) (e as unknown as Props)[k] = v;
        else if (k === 'data') Object.assign(e.dataset, v);
        else if (k in e && k !== 'list') (e as unknown as Props)[k] = v;
        else e.setAttribute(k, v as string);
      }
    } else e.append(typeof x === 'string' && !VERBATIM.test(tag) ? typo(x) : (x as Node));
  }

  return e as HtmlOf<S>;
}

/** Même chose pour du SVG. */
export function g<S extends string>(sel: S, attrs: Props = {}, ...kids: SvgKid[]): SvgOf<S> {
  const [tag, ...cls] = sel.split('.');
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);

  if (cls.length) e.setAttribute('class', cls.join(' '));
  for (const [k, v] of Object.entries(attrs))
    if (typeof v === 'function') (e as unknown as Props)[k] = v;
    else if (v !== undefined && v !== null) e.setAttribute(k, v as string);

  e.append(
    ...((kids as unknown[]).flat(Infinity) as Exclude<SvgKid, SvgKid[]>[]).filter(
      (x) => x !== null && x !== undefined && x !== false,
    ),
  );

  return e as SvgOf<S>;
}
