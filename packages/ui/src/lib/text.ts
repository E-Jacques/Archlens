import { options, type VNode } from 'preact';

const MS_PER_MINUTE = 6e4;
const MINUTES = { hour: 60, day: 1440, month: 43200 };

const SPACE_BEFORE_PUNCTUATION = / (?=[?!:;»])/g;
const SPACE_AFTER_QUOTE = /« /g;
const DIACRITICS = /[\u0300-\u036f]/g;

/** Espaces insécables du français : jamais de « ? » ou de « » » seul en début de ligne. */
export const typo = (text: string): string =>
  text.replace(SPACE_BEFORE_PUNCTUATION, '\u00a0').replace(SPACE_AFTER_QUOTE, '«\u00a0');
export const VERBATIM = /^(code|pre|textarea|option)$/;
export const counted = (count: number, text: string, path = text + 's'): string =>
  `${count} ${count > 1 ? path : text}`;
export const unique = <T>(items: Iterable<T>): T[] => [...new Set(items)];
export const plain = (text: string): string => text.normalize('NFD').replace(DIACRITICS, '').toLowerCase();
export const capital = (text: string): string => text[0].toUpperCase() + text.slice(1);
export const lastOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function ago(date: string | number): string {
  const minutes = Math.max(1, (Date.now() - new Date(date).getTime()) / MS_PER_MINUTE);

  return minutes < MINUTES.hour
    ? `il y a ${Math.floor(minutes)} min`
    : minutes < MINUTES.day
      ? `il y a ${Math.floor(minutes / MINUTES.hour)} h`
      : minutes < MINUTES.month
        ? `il y a ${Math.floor(minutes / MINUTES.day)} j`
        : new Date(date).toLocaleDateString('fr', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Applique la typographie à tous les textes rendus par Preact, sauf au code. */
export function installTypo(): void {
  const before = options.vnode;

  const fix = (error: unknown): unknown =>
    typeof error === 'string' ? typo(error) : Array.isArray(error) ? error.map(fix) : error;

  options.vnode = (node: VNode) => {
    const properties = node.props as { children?: unknown } | null;

    if (
      typeof node.type === 'string' &&
      !VERBATIM.test(node.type) &&
      properties &&
      properties.children !== undefined
    )
      properties.children = fix(properties.children);
    before?.(node);
  };
}
