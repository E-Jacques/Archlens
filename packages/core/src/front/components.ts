// Les composants d'une application front : ce qu'ils contiennent, ce qu'ils reçoivent, et s'ils touchent au reste du système.
import type { Index } from '../analysis/index.ts';
import type { Target } from '../analysis/resolver.ts';
import type { Component, InterfacePoint, Outside, TypeDeclaration } from '../model.ts';
import { component as angularComponent } from './angular/view.ts';
import type { FrontContext, StateAdapter, ViewAdapter } from './ports.ts';

const COMPONENT_REFERENCE = /^[A-Z][\w$]*$/;

/** Ce qu'il faut pour lire les composants d'un framework. */
export interface ComponentTools {
  context: FrontContext;
  view: ViewAdapter;
  state: StateAdapter;
  /** Tous les appels sortants que déclenche une méthode. */
  fetches(target: Target): Set<InterfacePoint>;
}

const isComponent = (type: TypeDeclaration): boolean => !!(type.markup || angularComponent(type));

export function readComponents(
  tools: ComponentTools,
  isOurs: (type: TypeDeclaration) => boolean,
): Component[] {
  const { index } = tools.context;

  return index.types.filter(isOurs).map((type) => readComponent(type, tools));
}

function readComponent(type: TypeDeclaration, tools: ComponentTools): Component {
  const { context, view, state } = tools;
  const methods = targetsOf(type, context.index);
  const children = view.read(type, context).children.filter((child) => child !== type);
  const outside = outsideOf(type, methods, tools);

  return {
    id: type.id,
    name: type.name,
    project: type.project,
    kind: outside.length ? 'container' : 'dumb',
    at: { file: type.file, line: type.line },
    ...state.ports(type, context),
    outside,
    children: children.map((child) => child.id),
    opens: openedBy(methods, context.index)
      .filter((opened) => opened !== type && !children.includes(opened))
      .map((opened) => opened.id),
  };
}

/** Ses méthodes, et celles dont il hérite. */
const targetsOf = (type: TypeDeclaration, index: Index): Target[] =>
  [type, ...index.supers(type)].flatMap((owner) =>
    owner.methods.map((callable) => ({ file: index.homeOf(owner, callable), callable, owner, self: type })),
  );

/** Ce qu'il va chercher hors de ses entrées. À défaut d'un service nommé, les appels qu'il fait lui-même. */
function outsideOf(type: TypeDeclaration, methods: Target[], tools: ComponentTools): Outside[] {
  const named = new Map<string, Outside>();

  for (const outside of tools.state.outside(type, methods, tools.context)) named.set(outside.name, outside);

  if (!named.size)
    for (const point of methods.flatMap((target) => [...tools.fetches(target)]))
      named.set(point.label, { name: point.label, note: 'appel' });

  return [...named.values()];
}

/** Les composants donnés à un appel : `dialog.open(ConfirmDialog)`. */
function openedBy(methods: Target[], index: Index): TypeDeclaration[] {
  const opened = new Set<TypeDeclaration>();

  for (const { file, callable } of methods)
    for (const argument of callable.calls.flatMap((call) => call.argumentList))
      for (const { text } of [argument, ...Object.values(argument.properties ?? {})]) {
        const type = COMPONENT_REFERENCE.test(text) ? index.resolve(text, file.path) : undefined;

        if (type && isComponent(type)) opened.add(type);
      }

  return [...opened];
}
