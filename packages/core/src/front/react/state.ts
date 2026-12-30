// État React : hooks, TanStack Query, magasins Zustand.
import type { Resolver, Target } from '../../analysis/resolver.ts';
import type { Field, TypeDecl } from '../../model.ts';
import type { Ctx, Member, StateAdapter } from '../ports.ts';

const MAX_HOOK_DEPTH = 5;

const HOOK_NAME = /^use[A-Z]/;
const REACT_HOOK = /^use(State|Effect|Ref|Memo|Callback)$/;
const STATE_HOOK = /^use(State|Reducer|OptimisticState|Optimistic|LocalStorage|ActionState|Form|Transition)$/;
const MEMO_HOOK = /^useMemo$/;
const PLUMBING_HOOK = /^use(\w*Navigate|Router|QueryClient|Ref|Id|Translation)$/;
const LOADER_DATA_TYPE = /LoaderData$/;
const LOADER_DATA_CALL = /^(\w+\.)?useLoaderData\b/;
const THIS_FIELD = /^this\.([\w$]+)$/;
const STATE_WRITE_METHOD = /^(set|refetch|reset|setValue)$/;
const STORE_WRITE = /(?<![\w$.])(set|setState)\(|\.setState\(/;
const DOLLARS = /\$/g;

const LOADS =
  /^use(Suspense)?(Infinite)?(Query|Queries|SWR|SWRInfinite|SWRImmutable|Fetch)$|^useSuspenseQueries$/;

const SENDS = /^use(SWR)?Mutation$/;
const noted = (f: Field, n: string) => f.annotations.some((a) => a.name === n);

/** Un hook maison charge ou envoie des données si, au bout du compte, il appelle celui d'une bibliothèque. */
function nature(name: string, at: Target, rs: Resolver, depth = 0): 'chargement' | 'envoi' | undefined {
  if (SENDS.test(name)) return 'envoi';
  if (LOADS.test(name)) return 'chargement';
  const t = depth < MAX_HOOK_DEPTH ? rs.call({ name, argumentList: [] }, at) : undefined;

  if (!t) return undefined;

  for (const c of t.callable.calls)
    if (HOOK_NAME.test(c.name) && !REACT_HOOK.test(c.name)) {
      const n = nature(c.name, t, rs, depth + 1);

      if (n) return n;
    }

  return undefined;
}

export const reactState: StateAdapter = {
  prepare({ index: ix, resolver: rs }: Ctx) {
    for (const t of ix.types)
      if (t.markup)
        for (const f of t.fields) {
          if (!HOOK_NAME.test(f.type) || noted(f, 'envoi') || noted(f, 'chargement')) continue;
          const file = ix.byPath.get(t.file)!;
          const n = nature(f.type, { file, callable: file.top }, rs);

          if (n) f.annotations.push({ name: n, argumentList: [], properties: {}, text: '' });
          else if (ix.resolve(f.type, t.file)?.annotations[0]?.name === 'zustand')
            f.annotations.push({ name: 'magasin', argumentList: [], properties: {}, text: '' });
        }
  },
  member(f: Field): Member {
    if (noted(f, 'état')) return { kind: 'état', note: 'état du magasin' };
    if (noted(f, 'Input')) return { kind: 'entrée', note: 'prop' };
    if (noted(f, 'magasin') || f.type === 'ActivatedRoute') return { kind: 'service', note: 'service' };
    if (noted(f, 'envoi')) return { kind: 'état', note: f.type };
    if (noted(f, 'chargement')) return { kind: 'chargement', note: f.type };
    if (STATE_HOOK.test(f.type)) return { kind: 'état', note: f.type };
    if (MEMO_HOOK.test(f.type)) return { kind: 'calcul', note: 'useMemo' };
    if (PLUMBING_HOOK.test(f.type)) return { kind: 'rien', note: '' };
    if (LOADER_DATA_TYPE.test(f.type) || LOADER_DATA_CALL.test(f.initializer ?? ''))
      return { kind: 'entrée', note: 'useLoaderData' };

    return { kind: 'valeur', note: f.type || 'valeur' };
  },
  writes(c) {
    const m = THIS_FIELD.exec(c.receiver ?? '');

    return m && STATE_WRITE_METHOD.test(c.name) ? m[1] : undefined;
  },
  fills: (body, m) =>
    STORE_WRITE.test(body) && new RegExp(`(?<![\\w$])${m.replace(DOLLARS, '\\$')}\\b\\s*(:|[,}])`).test(body),
  shared: (t: TypeDecl) => (t.annotations[0]?.name === 'zustand' ? 'Zustand' : undefined),
  wakes: /^$/,
};
