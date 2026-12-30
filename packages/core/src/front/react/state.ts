// État React : hooks, TanStack Query, magasins Zustand.
import type { Resolver, Target } from '../../analysis/resolver.ts';
import type { Call, ComponentPorts, Field, Outside, TypeDeclaration } from '../../model.ts';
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

const EVENT_PROPERTY = /^on[A-Z]/;

/** Les hooks qui sortent du composant, et vers quoi. */
const OUTSIDE_HOOKS: [RegExp, string][] = [
  [SENDS, 'envoi au serveur'],
  [LOADS, 'données du serveur'],
  [/^use(Params|SearchParams|Location|Search|Match|RouterState|PathParams|Pathname)$/, 'adresse'],
  [/^use(\w*Navigate|Navigation|Router|History)$/, 'navigation'],
  [/^use(LoaderData|ActionData|RouteLoaderData)$/, 'données de la route'],
  [/^use(Context)?$/, 'contexte'],
  [/^use(\w*Selector|\w*Dispatch|Store|SyncExternalStore)$/, 'magasin'],
  [/^useQueryClient$/, 'cache du serveur'],
];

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
  prepare({ index, resolver }: FrontContext) {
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
  ports: portsOf,
  outside: outsideOf,
};

function portsOf(type: TypeDeclaration): ComponentPorts {
  const names = (kind: Member['kind']) =>
    type.fields.filter((field) => reactState.member(field).kind === kind).map((field) => field.name);

  const properties = type.fields.filter((field) => noted(field, 'Input')).map((field) => field.name);

  return {
    inputs: properties.filter((name) => !EVENT_PROPERTY.test(name)),
    outputs: properties.filter((name) => EVENT_PROPERTY.test(name)),
    state: names('état'),
  };
}

/** Vers quoi mène ce hook, en suivant ceux qu'il appelle. Rien s'il reste dans le composant. */
function hookNote(
  call: Pick<Call, 'name'>,
  at: Target,
  context: FrontContext,
  depth = 0,
): string | undefined {
  const known = OUTSIDE_HOOKS.find(([pattern]) => pattern.test(call.name))?.[1];

  if (known) return known;
  if (!HOOK_NAME.test(call.name) || depth > MAX_HOOK_DEPTH) return undefined;
  if (storeOf(call.name, at, context)) return 'magasin';

  const target = context.resolver.call({ name: call.name, argumentList: [] }, at);

  for (const inner of target?.callable.calls ?? []) {
    const note = hookNote(inner, target!, context, depth + 1);

    if (note) return note;
  }

  return undefined;
}

function storeOf(name: string, at: Target, { index }: FrontContext): TypeDeclaration | undefined {
  const type = index.resolve(name, at.file.path);

  return type?.annotations[0]?.name === 'zustand' ? type : undefined;
}

function outsideOf(_: TypeDeclaration, methods: Target[], context: FrontContext): Outside[] {
  return methods.flatMap((target) =>
    target.callable.calls.flatMap((call): Outside[] => {
      const note = hookNote(call, target, context);

      if (!note) return [];
      const store = storeOf(call.name, target, context);

      return [
        {
          name: note === 'contexte' && call.argumentList[0] ? call.argumentList[0].text : call.name,
          note,
          ...(store ? { type: store.id } : {}),
        },
      ];
    }),
  );
}
