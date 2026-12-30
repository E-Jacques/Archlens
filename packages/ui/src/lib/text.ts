import { options, type VNode } from 'preact';

const SPACE_BEFORE_PUNCTUATION = / (?=[?!:;»])/g;
const SPACE_AFTER_QUOTE = /« /g;
const DIACRITICS = /[\u0300-\u036f]/g;

/** Espaces insécables du français : jamais de « ? » ou de « » » seul en début de ligne. */
export const typo = (s: string): string =>
  s.replace(SPACE_BEFORE_PUNCTUATION, '\u00a0').replace(SPACE_AFTER_QUOTE, '«\u00a0');
export const VERBATIM = /^(code|pre|textarea|option)$/;
export const n = (c: number, s: string, p = s + 's'): string => `${c} ${c > 1 ? p : s}`;
export const uniq = <T>(xs: Iterable<T>): T[] => [...new Set(xs)];
export const plain = (s: string): string => s.normalize('NFD').replace(DIACRITICS, '').toLowerCase();
export const capital = (s: string): string => s[0].toUpperCase() + s.slice(1);
export const lastOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

export function ago(d: string | number): string {
  const m = Math.max(1, (Date.now() - new Date(d).getTime()) / 6e4);

  return m < 60
    ? `il y a ${Math.floor(m)} min`
    : m < 1440
      ? `il y a ${Math.floor(m / 60)} h`
      : m < 43200
        ? `il y a ${Math.floor(m / 1440)} j`
        : new Date(d).toLocaleDateString('fr', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Applique la typographie à tous les textes rendus par Preact, sauf au code. */
export function installTypo(): void {
  const before = options.vnode;
  const fix = (x: unknown): unknown => (typeof x === 'string' ? typo(x) : Array.isArray(x) ? x.map(fix) : x);

  options.vnode = (v: VNode) => {
    const props = v.props as { children?: unknown } | null;

    if (typeof v.type === 'string' && !VERBATIM.test(v.type) && props && props.children !== undefined)
      props.children = fix(props.children);
    before?.(v);
  };
}
