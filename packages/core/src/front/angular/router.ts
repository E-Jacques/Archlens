// Routeur Angular : tables de routes, gardes, résolveurs et ressources de route, navigations.
import { CLOSING, OPENING } from '../../text.ts';
import type { Resolver, Target } from '../../analysis/resolver.ts';
import type { Argument, Call, FileFacts } from '../../model.ts';
import type { FrontContext, Route, RouterAdapter, Routing } from '../ports.ts';
import { component } from './view.ts';

const SPREAD = '...';
const MAX_ROUTE_DEPTH = 12;
const MAX_MATCHER_DEPTH = 5;

const QUOTED = /^(['"`])([\s\S]*)\1$/;
const LAZY_IMPORT = /import\(\s*(['"`])(.+?)\1\s*\)/;
const LAZY_EXPORT = /=>\s*\(?\s*\w+\.([\w$]+)/;
const IDENTIFIER = /^[\w$]+$/;
const CALL_ARGUMENTS = /\(.*$/;
const ROUTER_METHOD = /^(navigate|navigateByUrl|createUrlTree|parseUrl)$/;
const ROUTER_RECEIVER = /router|inject\(Router\)/i;
const IONIC_NAVIGATE = /^navigate(Forward|Back|Root)$/;
const NAV_RECEIVER = /nav/i;
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/.*$/gm;
const ENTRY_KEY = /^([\w$]+)\s*(:|$)/;
const TYPE_CAST = /\s+as\s+[\w$[\]]+$/;
const STRING_THEN_OPERATOR = /['"`]\s*[,+?:]/;
const TEMPLATE_HOLE = /\$\{[^}]*\}/g;
const QUERY_OR_FRAGMENT = /[?#].*$/;
const ANY_QUOTE = /['"`]/;
const SLASHES = /\/+/g;
const TERNARY = /^[^?]+\?([^:?.]+):(.+)$/;
const OWN_FIELD = /^(?:this\.)?([\w$]+)$/;
const LITERAL_START = /^['"`[]/;

const unquote = (text: string) => QUOTED.exec(text.trim())?.[2];

export const joined = (...parts: string[]) =>
  `/${parts
    .join('/')
    .split('/')
    .filter((segment, index, parts) => segment && !(segment === '**' && parts[index - 1] === '**'))
    .join('/')}`;

type TableReference = { file: FileFacts; name: string };

/** `() => import('./x').then((m) => m.X)`, `routes`, `X` : le fichier et le nom visés. */
function referenceOf(text: string, file: FileFacts, context: FrontContext): TableReference | undefined {
  const far = LAZY_IMPORT.exec(text);

  if (far) {
    const to = context.index.resolveTsImport(far[2], file.path)?.file;

    return to && { file: to, name: LAZY_EXPORT.exec(text.slice(far.index))?.[1] ?? 'default' };
  }

  const id = IDENTIFIER.exec(text.trim())?.[0];

  if (!id) return undefined;
  const imported = file.imports.find((imported) => imported.local === id);

  if (!imported) return { file, name: id };
  const to = context.index.resolveTsImport(imported.source, file.path)?.file;

  return to && { file: to, name: imported.name };
}

/** Table de routes, à travers les réexports. */
function table(
  reference: TableReference | undefined,
  context: FrontContext,
  seen = new Set<string>(),
): { file: FileFacts; name: string; rows: Argument } | undefined {
  if (!reference || seen.has(`${reference.file.path}|${reference.name}`)) return undefined;
  seen.add(`${reference.file.path}|${reference.name}`);
  const own = reference.file.routes?.[reference.name];

  if (own) return { ...reference, rows: own };

  for (const imported of reference.file.reexports) {
    if (imported.local !== reference.name && imported.local !== '*') continue;
    const name = imported.local === '*' ? reference.name : imported.name;

    const otherTable = imported.source
      ? table(
          {
            file: context.index.resolveTsImport(imported.source, reference.file.path)?.file ?? reference.file,
            name,
          },
          context,
          seen,
        )
      : table({ file: reference.file, name }, context, seen);

    if (otherTable) return otherTable;
  }

  return undefined;
}

export const angularRouter: RouterAdapter = {
  tech: 'Angular',
  find(context: FrontContext): Routing {
    return new RouteReader(context).run();
  },
  opens(call: Call, at: Target) {
    const receiver = call.receiver ?? '';
    const argument = call.argumentList[0];

    if (
      !argument ||
      !(
        (ROUTER_METHOD.test(call.name) && ROUTER_RECEIVER.test(receiver)) ||
        (IONIC_NAVIGATE.test(call.name) && NAV_RECEIVER.test(receiver))
      )
    )
      return undefined;
    const found = written(argument.text, at, undefined, 0);

    // Une adresse donnée en paramètre ne dit rien de l'écran ouvert.
    return found.filter((path) => path !== ':x' && path !== '/:x');
  },
};

class RouteReader {
  private readonly context: FrontContext;
  private readonly out: Route[] = [];
  private readonly moves = new Map<string, string>();
  private readonly mounted = new Set<string>();

  constructor(context: FrontContext) {
    this.context = context;
  }

  run(): Routing {
    const tables = this.context.index.files.flatMap((file) =>
      Object.entries(file.routes ?? {})
        .filter(([, argument]) => argument.items)
        .map(([name]) => ({ file, name })),
    );

    for (const table of tables) this.scan(table.file.routes![table.name], table.file);

    for (const table of tables)
      if (!this.mounted.has(`${table.file.path}|${table.name}`))
        this.walk(
          table.file.routes![table.name],
          table.file,
          { app: table.file.project, path: '', before: [], feeds: [] },
          0,
        );

    // Deux adresses pour un même écran restent deux écrans, sauf si l'adresse est la même.
    const seen = new Set<string>();

    return {
      routes: this.out.filter((route) => {
        const key = `${route.app}|${route.path}|${route.view.id}`;

        return !seen.has(key) && seen.add(key);
      }),
      moves: this.moves,
    };
  }

  private scan(argument: Argument, file: FileFacts): void {
    for (const otherArgument of argument.items ?? [])
      for (const key of ['loadChildren', 'children']) {
        const innerArgument = otherArgument.properties?.[key];

        if (!innerArgument) continue;
        if (innerArgument.items) this.scan(innerArgument, file);

        const otherTable = innerArgument.items
          ? undefined
          : table(referenceOf(innerArgument.text, file, this.context), this.context);

        if (otherTable) this.mounted.add(`${otherTable.file.path}|${otherTable.name}`);
      }

    for (const otherArgument of argument.items ?? [])
      if (otherArgument.text.startsWith('...')) {
        const otherTable = table(
          referenceOf(otherArgument.text.slice(SPREAD.length), file, this.context),
          this.context,
        );

        if (otherTable) this.mounted.add(`${otherTable.file.path}|${otherTable.name}`);
      }
  }

  private bodyOf(text: string, file: FileFacts): Target | undefined {
    const target = this.context.resolver.reference(text.trim(), { file, callable: file.top });

    if (target) return target;
    const type = this.context.index.resolve(text.trim(), file.path);

    return (
      type &&
      (this.context.resolver.method(type, 'canActivate') ?? this.context.resolver.method(type, 'resolve'))
    );
  }

  private walk(rows: Argument, file: FileFacts, up: RouteScope, depth: number): void {
    if (depth > MAX_ROUTE_DEPTH) return;

    for (const argument of rows.items ?? []) {
      this.readRoute(argument, file, up, depth);
    }
  }

  private redirect(target: Argument, up: RouteScope, path: string): void {
    const to = unquote(target.text);

    if (to !== undefined) this.moves.set(`${up.app}|${path}`, to.startsWith('/') ? to : joined(up.path, to));
  }

  /** Le tableau des routes enfants, écrit sur place ou importé. */
  private childrenOf(properties: NonNullable<Argument['properties']>, file: FileFacts) {
    if (properties.children?.items) return { rows: properties.children, file };
    const far = properties.children ?? properties.loadChildren;

    return far ? table(referenceOf(far.text, file, this.context), this.context) : undefined;
  }

  private readRoute(argument: Argument, file: FileFacts, up: RouteScope, depth: number): void {
    if (argument.text.startsWith('...')) {
      const otherTable = table(
        referenceOf(argument.text.slice(SPREAD.length), file, this.context),
        this.context,
      );

      if (otherTable) this.walk(otherTable.rows, otherTable.file, up, depth + 1);

      return;
    }

    const properties = argument.properties;

    if (!properties) return;

    const path = joined(
      up.path,
      unquote(properties.path?.text ?? '') ??
        (properties.path ? this.context.index.evaluate(properties.path.string, file).value : ''),
    );

    if (properties.redirectTo) {
      this.redirect(properties.redirectTo, up, path);

      return;
    }

    const here = this.scopeOf(properties, file, up, path);

    const childTable = this.childrenOf(properties, file);

    const view = properties.component ?? properties.loadComponent;

    // Une route qui a des enfants n'est qu'un cadre autour de leurs écrans.
    if (childTable) {
      this.walk(childTable.rows, childTable.file, { ...here, title: up.title }, depth + 1);

      return;
    }

    const reference = view && referenceOf(view.text, file, this.context);

    const type =
      reference &&
      (this.context.index.exported(reference.file, reference.name) ??
        reference.file.types.find((type) => type.name === reference.name));

    if (type && component(type))
      this.out.push({ ...here, view: type, at: { file: type.file, line: type.line } });
  }

  /** Ce que la route ajoute à celle qui la contient : son titre, ses gardes, ce qu'elle charge. */
  private scopeOf(
    properties: Record<string, Argument>,
    file: FileFacts,
    up: RouteScope,
    path: string,
  ): RouteScope {
    const guards = ['canMatch', 'canActivate', 'canActivateChild'].flatMap((key) =>
      (properties[key]?.items ?? [])
        .map((argument) => this.bodyOf(argument.text.replace(CALL_ARGUMENTS, ''), file))
        .filter((target) => target !== undefined),
    );

    const feeds = this.feedsOf(properties, file);

    return {
      app: up.app,
      path,
      title: unquote(properties.title?.text ?? '') ?? up.title,
      before: [...up.before, ...guards],
      feeds: [...up.feeds, ...feeds],
    };
  }

  private feedsOf(properties: Record<string, Argument>, file: FileFacts): { name: string; does: Target }[] {
    const feeds = Object.entries(properties.resolve?.properties ?? {})
      .map(([name, argument]) => ({ name, does: this.bodyOf(argument.text, file) }))
      .filter((menu): menu is Route['feeds'][number] => !!menu.does);

    // `resources: orderResources` : une fonction rend un objet, une entrée par ressource.
    const resources = properties.resources && this.bodyOf(properties.resources.text, file);

    if (resources) for (const [name, does] of split(resources)) feeds.push({ name, does });

    return feeds;
  }
}

/** Sépare `{ a: …, b: … }`, rendu par une fonction, en autant de fonctions : chacune ne garde que ses appels. */
function split(target: Target): [string, Target][] {
  const body = target.callable.body;
  const at = body.lastIndexOf('return {');

  if (at < 0) return [];
  const out: [string, Target][] = [];
  const open = body.indexOf('{', at);

  for (const [key, text] of entries(body, open))
    out.push([
      key,
      {
        ...target,
        callable: {
          ...target.callable,
          name: key,
          body: text,
          calls: target.callable.calls.filter((call) =>
            text.includes(`${call.receiver ? `${call.receiver}.` : ''}${call.name}`),
          ),
        },
      },
    ]);

  return out;
}

function* entries(text: string, open: number): Generator<[string, string]> {
  let direction = 0;
  let from = open + 1;

  for (let index = open; index < text.length; index++) {
    const character = text[index];

    if (OPENING.includes(character)) direction++;
    if (CLOSING.includes(character)) direction--;

    if ((character === ',' && direction === 1) || !direction) {
      const part = text.slice(from, index).replace(COMMENT, '').trim();

      const match = ENTRY_KEY.exec(part);

      if (match) yield [match[1], part];
      from = index + 1;
    }

    if (!direction) return;
  }
}

/** Adresses écrites dans une expression : `['/orders', order.id]` → `/orders/:x`. */
export function written(text: string, at: Target, resolver?: Resolver, depth = 0): string[] {
  const otherText = text.trim().replace(TYPE_CAST, '');

  if (!otherText || depth > MAX_MATCHER_DEPTH) return [':x'];
  const literal = unquote(otherText);

  if (literal !== undefined && !STRING_THEN_OPERATOR.test(otherText))
    return [literal.replace(TEMPLATE_HOLE, ':x').replace(QUERY_OR_FRAGMENT, '')];

  if (otherText[0] === '[') {
    return listOf(otherText, at, resolver, depth);
  }

  const or = TERNARY.exec(otherText);

  if (or) return [...written(or[1], at, resolver, depth + 1), ...written(or[2], at, resolver, depth + 1)];
  const id = OWN_FIELD.exec(otherText)?.[1];

  if (id) {
    const local = at.callable.locals[id] ?? at.file.top.locals[id];

    if (local && local.text !== otherText) return written(local.text, at, resolver, depth + 1);
    const field = at.owner?.fields.find((field) => field.name === id);

    if (field?.initializer && LITERAL_START.test(field.initializer))
      return written(field.initializer, at, resolver, depth + 1);
  }

  return [':x'];
}

function listOf(text: string, at: Target, resolver: Resolver | undefined, depth: number): string[] {
  const parts: string[] = [];
  let direction = 0;
  let current = '';
  let quote = '';

  for (const character of text.slice(1, -1)) {
    if (quote) {
      if (character === quote) quote = '';
    } else if (ANY_QUOTE.test(character)) quote = character;
    else if (OPENING.includes(character)) direction++;
    else if (CLOSING.includes(character)) direction--;
    if (character === ',' && !direction && !quote) {
      parts.push(current);
      current = '';
    } else current += character;
  }

  parts.push(current);

  const segments = parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((item) => written(item, at, resolver, depth + 1)[0]);

  const otherText = segments.join('/').replace(SLASHES, '/');

  return [otherText];
}

interface RouteScope {
  app: string;
  path: string;
  title?: string;
  before: Target[];
  feeds: Route['feeds'];
}
