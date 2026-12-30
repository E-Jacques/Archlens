// État Angular : signaux, ressources, magasins NgRx SignalStore.
import { escapeAll } from '../../text.ts';
import type { Call, Field, TypeDecl } from '../../model.ts';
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

const own = (t: TypeDecl, re: RegExp) => t.annotations.some((a) => re.test(a.name));

export const angularState: StateAdapter = {
  member(f: Field): Member {
    const i = f.initializer ?? '';
    const is = (re: RegExp) => re.exec(i)?.[1];
    const note = f.annotations[0]?.name;

    if (note === 'état') return { kind: 'état', note: 'état du magasin' };
    if (note === 'Input') return { kind: 'entrée', note: '@Input' };
    if (note === 'Output' || is(OUTPUT_OR_QUERY)) return { kind: 'rien', note: '' };

    const k = is(SIGNAL_FACTORY);

    if (k === 'signal' || k === 'linkedSignal') return { kind: 'état', note: k };
    if (k === 'model') return { kind: 'état', note: 'model' };
    if (k === 'computed') return { kind: 'calcul', note: 'computed' };
    if (k === 'toSignal') return { kind: 'calcul', note: 'toSignal' };
    if (k === 'input') return { kind: 'entrée', note: 'input' };
    if (k && RESOURCE_SUFFIX.test(k)) return { kind: 'chargement', note: k };
    if (k === 'inject' || (!f.initializer && UPPERCASE_START.test(f.type)))
      return { kind: 'service', note: 'service' };

    return { kind: 'valeur', note: 'valeur' };
  },
  writes(c: Call) {
    const m = THIS_FIELD.exec(c.receiver ?? '');

    return m && STATE_WRITE_METHOD.test(c.name) ? m[1] : undefined;
  },
  fills: (body, m) =>
    new RegExp(
      `this\\.${escapeAll(m, REGEX_SIGILS)}\\.(set|update|next)\\(|patchState\\([^;]*\\b${escapeAll(m, REGEX_SIGILS)}\\b`,
    ).test(body) || SIGNAL_STORE_WRITE.test(body),
  shared: (t) =>
    own(t, SIGNAL_STORE_DECORATOR) ? 'SignalStore' : own(t, SERVICE_DECORATOR) ? 'service' : undefined,
  wakes: /^(onInit|constructor|<init>)$/,
};
