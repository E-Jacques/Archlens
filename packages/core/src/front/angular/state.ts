// État Angular : signaux, ressources, magasins NgRx SignalStore.
import type { Call, Field, TypeDecl } from '../../model.ts';
import type { Member, StateAdapter } from '../ports.ts';

const own = (t: TypeDecl, re: RegExp) => t.annotations.some((a) => re.test(a.name));

export const angularState: StateAdapter = {
  member(f: Field): Member {
    const i = f.init ?? '';
    const is = (re: RegExp) => re.exec(i)?.[1];
    const note = f.annotations[0]?.name;

    if (note === 'état') return { kind: 'état', note: 'état du magasin' };
    if (note === 'Input') return { kind: 'entrée', note: '@Input' };
    if (
      note === 'Output' ||
      is(
        /^(output|outputFromObservable|viewChild|viewChildren|contentChild|contentChildren|new EventEmitter)\b/,
      )
    )
      return { kind: 'rien', note: '' };

    const k = is(
      /^(signal|linkedSignal|computed|rxResource|httpResource|resource|toSignal|input|model|inject)\b/,
    );

    if (k === 'signal' || k === 'linkedSignal') return { kind: 'état', note: k };
    if (k === 'model') return { kind: 'état', note: 'model' };
    if (k === 'computed') return { kind: 'calcul', note: 'computed' };
    if (k === 'toSignal') return { kind: 'calcul', note: 'toSignal' };
    if (k === 'input') return { kind: 'entrée', note: 'input' };
    if (k && /esource$/.test(k)) return { kind: 'chargement', note: k };
    if (k === 'inject' || (!f.init && /^[A-Z]/.test(f.type))) return { kind: 'service', note: 'service' };

    return { kind: 'valeur', note: 'valeur' };
  },
  writes(c: Call) {
    const m = /^this\.(#?[\w$]+)$/.exec(c.recv ?? '');

    return m && /^(set|update|mutate|reload|reset|patchValue|setValue)$/.test(c.name) ? m[1] : undefined;
  },
  fills: (body, m) =>
    new RegExp(
      `this\\.${m.replace(/[#$]/g, '\\$&')}\\.(set|update|next)\\(|patchState\\([^;]*\\b${m.replace(/[#$]/g, '\\$&')}\\b`,
    ).test(body) ||
    /patchState\(\s*this\s*,\s*[\w$]+(\(|\s*\))|patchState\([^;]*(setAllEntities|addEntit|upsertEntit|setEntit)/.test(
      body,
    ),
  shared: (t) =>
    own(t, /^signalStore$/) ? 'SignalStore' : own(t, /^Injectable$|^Service$/) ? 'service' : undefined,
  wakes: /^(onInit|constructor|<init>)$/,
};
