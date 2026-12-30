const TRAILING_SLASHES = /(?<=.)\/+$/;
const FINAL_SLASHES = /\/+$/;

/** Chemins « / » du dépôt analysé. Même comportement que `path.posix` de Node, sans Node : core tourne aussi dans une WebView. */
export function normalize(path: string): string {
  const absolute = path.startsWith('/');
  const out: string[] = [];

  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment !== '..') out.push(segment);
    else if (out.length && out.at(-1) !== '..') out.pop();
    else if (!absolute) out.push(segment);
  }

  const text = out.join('/') + (out.length && path.endsWith('/') ? '/' : '');

  return absolute ? `/${text}` : text || (path.endsWith('/') && path ? './' : '.');
}

export const join = (...parts: string[]): string => normalize(parts.filter(Boolean).join('/'));

export function dirname(path: string): string {
  const text = path.replace(TRAILING_SLASHES, '');
  const index = text.lastIndexOf('/');

  return index < 0 ? '.' : text.slice(0, index).replace(FINAL_SLASHES, '') || '/';
}

export const basename = (path: string): string => path.replace(FINAL_SLASHES, '').split('/').pop()!;
