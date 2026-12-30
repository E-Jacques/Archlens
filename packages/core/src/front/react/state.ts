// État React : hooks, TanStack Query, magasins Zustand.
import type { Resolver, Target } from '../../analysis/resolver.ts';
import type { Field, TypeDecl } from '../../model.ts';
import type { Ctx, Member, StateAdapter } from '../ports.ts';

const LOADS =
  /^use(Suspense)?(Infinite)?(Query|Queries|SWR|SWRInfinite|SWRImmutable|Fetch)$|^useSuspenseQueries$/;

const SENDS = /^use(SWR)?Mutation$/;
const noted = (f: Field, n: string) => f.annotations.some((a) => a.name === n);

/** Un hook maison charge ou envoie des données si, au bout du compte, il appelle celui d'une bibliothèque. */
function nature(name: string, at: Target, rs: Resolver, depth = 0): 'chargement' | 'envoi' | undefined {
  if (SENDS.test(name)) return 'envoi';
  if (LOADS.test(name)) return 'chargement';
  const t = depth < 5 ? rs.call({ name, args: [] }, at) : undefined;

  if (!t) return undefined;

  for (const c of t.fn.calls)
    if (/^use[A-Z]/.test(c.name) && !/^use(State|Effect|Ref|Memo|Callback)$/.test(c.name)) {
      const n = nature(c.name, t, rs, depth + 1);

      if (n) return n;
    }

  return undefined;
}

export const reactState: StateAdapter = {
  prepare({ ix, rs }: Ctx) {
    for (const t of ix.types)
      if (t.ui)
        for (const f of t.fields) {
          if (!/^use[A-Z]/.test(f.type) || noted(f, 'envoi') || noted(f, 'chargement')) continue;
          const file = ix.byPath.get(t.file)!;
          const n = nature(f.type, { file, fn: file.top }, rs);

          if (n) f.annotations.push({ name: n, args: [], props: {}, text: '' });
          else if (ix.resolve(f.type, t.file)?.annotations[0]?.name === 'zustand')
            f.annotations.push({ name: 'magasin', args: [], props: {}, text: '' });
        }
  },
  member(f: Field): Member {
    if (noted(f, 'état')) return { kind: 'état', note: 'état du magasin' };
    if (noted(f, 'Input')) return { kind: 'entrée', note: 'prop' };
    if (noted(f, 'magasin') || f.type === 'ActivatedRoute') return { kind: 'service', note: 'service' };
    if (noted(f, 'envoi')) return { kind: 'état', note: f.type };
    if (noted(f, 'chargement')) return { kind: 'chargement', note: f.type };
    if (
      /^use(State|Reducer|OptimisticState|Optimistic|LocalStorage|ActionState|Form|Transition)$/.test(f.type)
    )
      return { kind: 'état', note: f.type };
    if (/^useMemo$/.test(f.type)) return { kind: 'calcul', note: 'useMemo' };
    if (/^use(\w*Navigate|Router|QueryClient|Ref|Id|Translation)$/.test(f.type))
      return { kind: 'rien', note: '' };
    if (/LoaderData$/.test(f.type) || /^(\w+\.)?useLoaderData\b/.test(f.init ?? ''))
      return { kind: 'entrée', note: 'useLoaderData' };

    return { kind: 'valeur', note: f.type || 'valeur' };
  },
  writes(c) {
    const m = /^this\.([\w$]+)$/.exec(c.recv ?? '');

    return m && /^(set|refetch|reset|setValue)$/.test(c.name) ? m[1] : undefined;
  },
  fills: (body, m) =>
    /(?<![\w$.])(set|setState)\(|\.setState\(/.test(body) &&
    new RegExp(`(?<![\\w$])${m.replace(/\$/g, '\\$')}\\b\\s*(:|[,}])`).test(body),
  shared: (t: TypeDecl) => (t.annotations[0]?.name === 'zustand' ? 'Zustand' : undefined),
  wakes: /^$/,
};
