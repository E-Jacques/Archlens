// État React : hooks, TanStack Query, magasins Zustand.
import type { Resolver, Target } from '../../analysis/resolver.ts';
import type { Field, TypeDeclaration } from '../../model.ts';
import type { FrontContext, Member, StateAdapter } from '../ports.ts';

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
const noted = (field: Field, nature: string) =>
  field.annotations.some((annotation) => annotation.name === nature);

/** Un hook maison charge ou envoie des données si, au bout du compte, il appelle celui d'une bibliothèque. */
function nature(name: string, at: Target, resolver: Resolver, depth = 0): 'chargement' | 'envoi' | undefined {
  if (SENDS.test(name)) return 'envoi';
  if (LOADS.test(name)) return 'chargement';
  const target = depth < MAX_HOOK_DEPTH ? resolver.call({ name, argumentList: [] }, at) : undefined;

  if (!target) return undefined;

  for (const call of target.callable.calls)
    if (HOOK_NAME.test(call.name) && !REACT_HOOK.test(call.name)) {
      const otherNature = nature(call.name, target, resolver, depth + 1);

      if (otherNature) return otherNature;
    }

  return undefined;
}

export const reactState: StateAdapter = {
  prepare({ index: index, resolver: resolver }: FrontContext) {
    for (const type of index.types)
      if (type.markup)
        for (const field of type.fields) {
          if (!HOOK_NAME.test(field.type) || noted(field, 'envoi') || noted(field, 'chargement')) continue;
          const file = index.byPath.get(type.file)!;
          const otherNature = nature(field.type, { file, callable: file.top }, resolver);

          if (otherNature)
            field.annotations.push({ name: otherNature, argumentList: [], properties: {}, text: '' });
          else if (index.resolve(field.type, type.file)?.annotations[0]?.name === 'zustand')
            field.annotations.push({ name: 'magasin', argumentList: [], properties: {}, text: '' });
        }
  },
  member(field: Field): Member {
    if (noted(field, 'état')) return { kind: 'état', note: 'état du magasin' };
    if (noted(field, 'Input')) return { kind: 'entrée', note: 'prop' };
    if (noted(field, 'magasin') || field.type === 'ActivatedRoute')
      return { kind: 'service', note: 'service' };
    if (noted(field, 'envoi')) return { kind: 'état', note: field.type };
    if (noted(field, 'chargement')) return { kind: 'chargement', note: field.type };
    if (STATE_HOOK.test(field.type)) return { kind: 'état', note: field.type };
    if (MEMO_HOOK.test(field.type)) return { kind: 'calcul', note: 'useMemo' };
    if (PLUMBING_HOOK.test(field.type)) return { kind: 'rien', note: '' };
    if (LOADER_DATA_TYPE.test(field.type) || LOADER_DATA_CALL.test(field.initializer ?? ''))
      return { kind: 'entrée', note: 'useLoaderData' };

    return { kind: 'valeur', note: field.type || 'valeur' };
  },
  writes(call) {
    const match = THIS_FIELD.exec(call.receiver ?? '');

    return match && STATE_WRITE_METHOD.test(call.name) ? match[1] : undefined;
  },
  fills: (body, member) =>
    STORE_WRITE.test(body) &&
    new RegExp(`(?<![\\w$])${member.replace(DOLLARS, '\\$')}\\b\\s*(:|[,}])`).test(body),
  shared: (type: TypeDeclaration) => (type.annotations[0]?.name === 'zustand' ? 'Zustand' : undefined),
  wakes: /^$/,
};
