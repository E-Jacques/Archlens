// État Angular : signaux, ressources, magasins NgRx SignalStore.
import { escapeAll } from '../../text.ts';
import type { Target } from '../../analysis/resolver.ts';
import type { Call, ComponentPorts, Field, Outside, TypeDeclaration } from '../../model.ts';
import type { FrontContext, Member, StateAdapter } from '../ports.ts';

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

const EMITTER = /^(output|outputFromObservable|new EventEmitter)\b/;
const TWO_WAY = /^model\b/;
const INJECTED = /^inject\b/;
const INJECTED_TOKEN = /^inject(?:<[^>]*>)?\(\s*([\w$.]+)/;

/** Ce que le framework prête à un composant pour s'afficher : s'en servir ne le relie à rien d'autre. */
const OWN_TOOLS =
  /^(ElementRef|DestroyRef|ChangeDetectorRef|ViewContainerRef|TemplateRef|Renderer2|Injector|EnvironmentInjector|NgZone|NgControl|ControlContainer|FormBuilder|NonNullableFormBuilder|UntypedFormBuilder|DomSanitizer|HostAttributeToken|DOCUMENT|PLATFORM_ID|MAT_DIALOG_DATA|MatDialogRef|DIALOG_DATA|DialogRef|MAT_BOTTOM_SHEET_DATA|MatBottomSheetRef)\b/;

const KNOWN_SERVICES: [RegExp, string][] = [
  [/^(Router|NavController|Location)$/, 'navigation'],
  [/^ActivatedRoute/, 'adresse'],
  [/^HttpClient$/, 'serveur'],
];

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
  ports: portsOf,
  outside: outsideOf,
};

const fieldsOf = (type: TypeDeclaration, { index }: FrontContext): Field[] =>
  [type, ...index.supers(type)].flatMap((owner) => owner.fields);

function portsOf(type: TypeDeclaration, context: FrontContext): ComponentPorts {
  const fields = fieldsOf(type, context);

  const names = (matches: (field: Field, value: string) => boolean) =>
    fields.filter((field) => matches(field, field.initializer ?? '')).map((field) => field.name);

  const isTwoWay = (value: string) => TWO_WAY.test(value);

  return {
    inputs: names((field, value) => angularState.member(field).kind === 'entrée' || isTwoWay(value)),
    outputs: names(
      (field, value) => field.annotations[0]?.name === 'Output' || EMITTER.test(value) || isTwoWay(value),
    ),
    state: names((field, value) => angularState.member(field).kind === 'état' && !isTwoWay(value)),
  };
}

/** Les services qu'il se fait injecter, par `inject()` ou par son constructeur, et ce qu'il charge lui-même. */
function outsideOf(type: TypeDeclaration, methods: Target[], context: FrontContext): Outside[] {
  const given = new Set(
    methods
      .filter(({ callable }) => callable.kind === 'constructor')
      .flatMap(({ callable }) => callable.parameters.map((parameter) => parameter.name)),
  );

  return fieldsOf(type, context).flatMap((field): Outside[] => {
    const { kind, note } = angularState.member(field);

    if (kind === 'chargement') return [{ name: field.name, note: `données du serveur (${note})` }];
    if (kind !== 'service') return [];

    const service = context.resolver.type(field.type, type.file)?.type;
    const isInjected = INJECTED.test(field.initializer ?? '') || given.has(field.name);

    if (!isInjected && !(service && angularState.shared(service))) return [];

    const token = INJECTED_TOKEN.exec(field.initializer ?? '')?.[1] ?? '';
    const name = service?.name ?? (token || field.type);

    if (OWN_TOOLS.test(name) || OWN_TOOLS.test(token)) return [];

    return [
      {
        name,
        note:
          KNOWN_SERVICES.find(([pattern]) => pattern.test(name))?.[1] ??
          (service && angularState.shared(service)) ??
          'service',
        ...(service ? { type: service.id } : {}),
      },
    ];
  });
}
