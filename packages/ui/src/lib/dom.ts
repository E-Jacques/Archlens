// Fabrique d'éléments pour les moteurs de dessin (carte, UML, diagrammes). Les écrans, eux, sont en Preact.
import { typo, VERBATIM } from './text.ts';

type Props = Record<string, unknown>;
/** Ce que `h` accepte après le sélecteur : des enfants, ou un objet d'attributs. */
export type Child = Node | string | number | false | null | undefined | Props | Child[];
export type SvgChild = Node | string | false | null | undefined | SvgChild[];
/** `div.panel` donne la balise `div`. */
type TagOf<Selector extends string> = Selector extends `${infer T}.${string}` ? T : Selector;
type HtmlOf<Selector extends string> =
  TagOf<Selector> extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[TagOf<Selector>] : HTMLElement;
type SvgOf<Selector extends string> =
  TagOf<Selector> extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[TagOf<Selector>] : SVGElement;

/** h('div.panel', {onclick}, ...enfants) : tout texte passe par textContent, jamais par innerHTML. */
export function html<Selector extends string>(selector: Selector, ...rest: Child[]): HtmlOf<Selector> {
  const [tag, ...classes] = selector.split('.');
  const element = document.createElement(tag || 'div');

  if (classes.length) element.className = classes.join(' ');

  for (const child of (rest as unknown[]).flat(Infinity) as Exclude<Child, Child[]>[]) {
    if (child === null || child === undefined || child === false || child === '') continue;
    if (typeof child === 'object' && !(child instanceof Node)) {
      for (const [key, error] of Object.entries(child)) {
        if (error === undefined || error === null) continue;
        if (key.startsWith('on')) (element as unknown as Props)[key] = error;
        else if (key === 'data') Object.assign(element.dataset, error);
        else if (key in element && key !== 'list') (element as unknown as Props)[key] = error;
        else element.setAttribute(key, error as string);
      }
    } else element.append(typeof child === 'string' && !VERBATIM.test(tag) ? typo(child) : (child as Node));
  }

  return element as HtmlOf<Selector>;
}

/** Même chose pour du SVG. */
export function svg<Selector extends string>(
  selector: Selector,
  attributes: Props = {},
  ...children: SvgChild[]
): SvgOf<Selector> {
  const [tag, ...classes] = selector.split('.');
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);

  if (classes.length) element.setAttribute('class', classes.join(' '));
  for (const [key, error] of Object.entries(attributes))
    if (typeof error === 'function') (element as unknown as Props)[key] = error;
    else if (error !== undefined && error !== null) element.setAttribute(key, error as string);

  element.append(
    ...((children as unknown[]).flat(Infinity) as Exclude<SvgChild, SvgChild[]>[]).filter(
      (child) => child !== null && child !== undefined && child !== false,
    ),
  );

  return element as SvgOf<Selector>;
}
