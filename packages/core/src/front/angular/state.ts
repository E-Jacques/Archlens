// État Angular : signaux, ressources, magasins NgRx SignalStore.
import { escapeAll } from '../../text.ts';
import type { Call, Field, TypeDeclaration } from '../../model.ts';
import type { Member, StateAdapter } from '../ports.ts';

const OUTPUT_OR_QUERY =
  /^(output|outputFromObservable|viewChild|viewChildren|contentChild|contentChildren|new EventEmitter)\b/;

const SIGNAL_FACTORY =
  /^(signal|linkedSignal|computed|rxResource|httpResource|resource|toSignal|input|model|inject)\b/;

const RESOURCE_SUFFIX = /esource$/;
const UPPERCASE_START = /^[A-Z]/;
const THIS_FIELD = /^this\.(#?[\w$]+)$/;
const STATE_WRITE_METHOD = /^(set|update|mutate|reload|reset|patchValue|setValue)$/;
const REGEX_SIGILS = /[#$]/g;

const SIGNAL_STORE_WRITE =
  /patchState\(\s*this\s*,\s*[\w$]+(\(|\s*\))|patchState\([^;]*(setAllEntities|addEntit|upsertEntit|setEntit)/;

const SIGNAL_STORE_DECORATOR = /^signalStore$/;
const SERVICE_DECORATOR = /^Injectable$|^Service$/;

const own = (type: TypeDeclaration, pattern: RegExp) =>
  type.annotations.some((annotation) => pattern.test(annotation.name));

export const angularState: StateAdapter = {
  member(field: Field): Member {
    const name = field.initializer ?? '';
    const is = (pattern: RegExp) => pattern.exec(name)?.[1];
    const note = field.annotations[0]?.name;

    if (note === 'état') return { kind: 'état', note: 'état du magasin' };
    if (note === 'Input') return { kind: 'entrée', note: '@Input' };
    if (note === 'Output' || is(OUTPUT_OR_QUERY)) return { kind: 'rien', note: '' };

    const key = is(SIGNAL_FACTORY);

    if (key === 'signal' || key === 'linkedSignal') return { kind: 'état', note: key };
    if (key === 'model') return { kind: 'état', note: 'model' };
    if (key === 'computed') return { kind: 'calcul', note: 'computed' };
    if (key === 'toSignal') return { kind: 'calcul', note: 'toSignal' };
    if (key === 'input') return { kind: 'entrée', note: 'input' };
    if (key && RESOURCE_SUFFIX.test(key)) return { kind: 'chargement', note: key };
    if (key === 'inject' || (!field.initializer && UPPERCASE_START.test(field.type)))
      return { kind: 'service', note: 'service' };

    return { kind: 'valeur', note: 'valeur' };
  },
  writes(call: Call) {
    const match = THIS_FIELD.exec(call.receiver ?? '');

    return match && STATE_WRITE_METHOD.test(call.name) ? match[1] : undefined;
  },
  fills: (body, member) =>
    new RegExp(
      `this\\.${escapeAll(member, REGEX_SIGILS)}\\.(set|update|next)\\(|patchState\\([^;]*\\b${escapeAll(member, REGEX_SIGILS)}\\b`,
    ).test(body) || SIGNAL_STORE_WRITE.test(body),
  shared: (type) =>
    own(type, SIGNAL_STORE_DECORATOR) ? 'SignalStore' : own(type, SERVICE_DECORATOR) ? 'service' : undefined,
  wakes: /^(onInit|constructor|<init>)$/,
};
