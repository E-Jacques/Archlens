const TRAILING_SLASHES = /(?<=.)\/+$/;
const FINAL_SLASHES = /\/+$/;

/** Chemins « / » du dépôt analysé. Même comportement que `path.posix` de Node, sans Node : core tourne aussi dans une WebView. */
export function normalize(p: string): string {
  const abs = p.startsWith('/');
  const out: string[] = [];

  for (const s of p.split('/')) {
    if (!s || s === '.') continue;
    if (s !== '..') out.push(s);
    else if (out.length && out.at(-1) !== '..') out.pop();
    else if (!abs) out.push(s);
  }

  const r = out.join('/') + (out.length && p.endsWith('/') ? '/' : '');

  return abs ? `/${r}` : r || (p.endsWith('/') && p ? './' : '.');
}

export const join = (...parts: string[]): string => normalize(parts.filter(Boolean).join('/'));

export function dirname(p: string): string {
  const s = p.replace(TRAILING_SLASHES, '');
  const i = s.lastIndexOf('/');

  return i < 0 ? '.' : s.slice(0, i).replace(FINAL_SLASHES, '') || '/';
}

export const basename = (p: string): string => p.replace(FINAL_SLASHES, '').split('/').pop()!;
