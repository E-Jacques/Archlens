// Routeurs React : React Router (objets ou JSX) et TanStack Router (fichiers ou code).
import type { Index } from '../../analysis/index.ts';
import type { Target, Resolver } from '../../analysis/resolver.ts';
import type { Argument, Call, FileFacts, PartialText, TypeDeclaration } from '../../model.ts';
import type { FrontContext, Route, RouterAdapter, Routing } from '../ports.ts';
import { joined } from '../angular/router.ts';

const MAX_VIEW_DEPTH = 3;
const MAX_ROUTE_DEPTH = 10;

const QUERY_OR_FRAGMENT = /[?#].*$/;
const PATHLESS_SEGMENT = /^_|^\(.*\)$/;
const PARAMETER_SEGMENT = /^\$./;
const TRAILING_UNDERSCORE = /_$/;
const BRACED = /^\{[^}]*\}$/;
const EXTERNAL_URL = /^(https?:|mailto:)/;
const TEMPLATE_HOLE = /\{[^}]*\}/g;
const LAZY_IMPORT = /import\(\s*(['"`])(.+?)\1\s*\)/;
const LAZY_EXPORT = /\.([A-Z][\w$]*)/;
const COMPONENT_USE = /(?:^\s*|<|(?<![\w$.])createElement\()([A-Z][\w$]*)/g;
const CALL_ARGUMENTS = /\(.*$/;
const LOADER_DATA_CALL = /^(\w+\.)?useLoaderData\b/;
const SPREAD_OR_NAME = /^(?:\.\.\.)?([\w$]+)$/;
const QUESTION_MARKS = /\?/g;
const TRAILING_STAR = /\*$/;
const REDIRECT_ELEMENT = /<(?:Navigate|Redirect)\b[^>]*\bto=\{?\s*(["'`])(.*?)\1/;
const REFERENCE = /^[.\w$]+$/;
const SPREAD = /^\.\.\./;
const ARROW_TARGET = /=>\s*\(?\s*([\w$]+)/;
const SLASHES = /\/+/g;
const ARROW_START = /^\(\)\s*=>\s*\(?/;
const NAVIGATE_CALL = /^(navigate|redirect)$/i;
const HISTORY_METHOD = /^(push|replace|navigate)$/;
const HISTORY_RECEIVER = /(router|history|navigation|navigate)$/i;
const NAVIGATE_HOOK = /^use(\w*)Navigate\b/;

/** `{id}` ou `$id` → `:id` ; `_authenticated` et `(auth)` ne sont pas dans l'adresse. */
const clean = (text: string) =>
  joined(
    ...text
      .replace(QUERY_OR_FRAGMENT, '')
      .split('/')
      .filter((segment) => !PATHLESS_SEGMENT.test(segment))
      .map((segment) =>
        PARAMETER_SEGMENT.test(segment)
          ? `:${segment.slice(1)}`
          : segment === '$'
            ? '**'
            : segment.replace(TRAILING_UNDERSCORE, ''),
      ),
  );

/** Une adresse à ouvrir : ce qu'on ne sait pas calculer devient `:x`. */
export function address(text: PartialText | undefined, file: FileFacts, context: FrontContext): string[] {
  if (!text) return [];
  const value = context.index.evaluate(text, file).value.replace(QUERY_OR_FRAGMENT, '');

  if (!value || BRACED.test(value) || EXTERNAL_URL.test(value)) return [];

  const path = value
    .replace(TEMPLATE_HOLE, ':x')
    .split('/')
    .map((segment) => (segment.startsWith('$') ? ':x' : segment.includes(':x') ? ':x' : segment))
    .join('/');

  return [path.startsWith('/') ? clean(path) : path];
}

const tables = (file: FileFacts) =>
  Object.entries(file.routes ?? {}).filter(([, argument]) => argument.text === 'react');

const uses = (type: TypeDeclaration, pattern: RegExp) =>
  type.fields.filter((field) => pattern.test(field.initializer ?? '')).map((field) => field.name);

export const reactRouter: RouterAdapter = {
  tech: 'React',
  find(context: FrontContext): Routing {
    return new RouteReader().run(context);
  },
  opens(call: Call, at: Target, context: FrontContext) {
    const argument = call.argumentList[0];

    if (!argument) return undefined;

    // `throw redirect({ to })`, `navigate('/x')`, `router.push('/x')`, `history.replace('/x')`
    const nav =
      NAVIGATE_CALL.test(call.name) ||
      (HISTORY_METHOD.test(call.name) && HISTORY_RECEIVER.test(call.receiver ?? '')) ||
      (at.self?.fields.some(
        (field) => field.name === call.name && call.receiver === 'this' && NAVIGATE_HOOK.test(field.type),
      ) ??
        false);

    return nav
      ? address(
          argument.properties?.to?.string ??
            argument.properties?.pathname?.string ??
            (argument.properties ? undefined : argument.string),
          at.file,
          context,
        )
      : undefined;
  },
};

class RouteReader {
  // ---- TanStack Router : une route par fichier, ou une constante par route

  private made!: Made[];
  private readonly out: Route[] = [];
  private readonly moves = new Map<string, string>();
  private index!: Index;
  private resolver!: Resolver;

  run(context: FrontContext): Routing {
    ({ index: this.index, resolver: this.resolver } = context);

    this.findMade();
    this.emitMade();
    const seen = new Set<string>();

    return {
      routes: this.out.filter((route) => {
        const key = `${route.app}|${route.path}|${route.view.id}`;

        return !seen.has(key) && seen.add(key);
      }),
      moves: this.moves,
    };
  }

  private findMade(): void {
    this.made = [];

    for (const file of this.index.files)
      for (const [name, argument] of tables(file)) {
        const properties = argument.items?.[0]?.properties;

        if (properties?.fileRoute)
          this.made.push({
            file,
            name,
            id: this.index.evaluate(properties.fileRoute.string, file).value,
            properties,
          });
        else if (properties?.getParentRoute) this.made.push({ file, name, id: '', properties });
      }

    const nested = new Set(
      this.index.files.flatMap((file) =>
        tables(file).flatMap(([, argument]) =>
          (argument.items ?? []).flatMap((argument) =>
            argument.properties || !REFERENCE.test(argument.text) ? [] : [argument.text.replace(SPREAD, '')],
          ),
        ),
      ),
    );

    for (const file of this.index.files)
      for (const [name, argument] of tables(file))
        if (
          argument.items &&
          !argument.items[0]?.properties?.fileRoute &&
          !argument.items[0]?.properties?.getParentRoute &&
          !nested.has(name)
        )
          this.walk(argument, file, { app: file.project, path: '', before: [] });

    for (const made of this.made) if (!made.id) made.id = this.full(made).replace(SLASHES, '/');
  }

  private emitMade(): void {
    for (const made of this.made) {
      this.emitRoute(made);
    }
  }

  private emitRoute(made: Made): void {
    const file = made.id.endsWith('/') ? made.id : `${made.id}/`;

    // Une route qui a des enfants n'est qu'un cadre autour d'eux.
    if (
      made.properties.fileRoute
        ? !made.id.endsWith('/') &&
          this.made.some(
            (otherMade) =>
              otherMade !== made && otherMade.properties.fileRoute && otherMade.id.startsWith(file),
          )
        : this.made.some((otherMade) => this.parentOf(otherMade) === made)
    )
      return;

    const twin = this.made.find(
      (otherMade) =>
        otherMade !== made && otherMade.id === made.id && otherMade.file.project === made.file.project,
    );

    const frames = this.made
      .filter(
        (otherMade) =>
          otherMade !== made &&
          otherMade.file.project === made.file.project &&
          otherMade.id &&
          made.id.startsWith(otherMade.id.endsWith('/') ? otherMade.id : `${otherMade.id}/`) &&
          otherMade.id !== '/',
      )
      .sort((first, second) => first.id.length - second.id.length);

    const argument = made.properties.component;

    if (!argument) return;

    // Écrit sur place, `component: () => <Page />` ne fait que nommer l'écran.
    const view =
      this.viewOf(argument.text.replace(ARROW_START, ''), made.file) ?? this.viewOf(argument.text, made.file);

    if (!view) return;

    const before = [...frames, made, ...(twin ? [twin] : [])]
      .map((made) => this.callableOf(made.properties.beforeLoad, made.file))
      .filter((target): target is Target => !!target);

    const loaders = [made, ...(twin ? [twin] : [])]
      .map((made) => this.callableOf(made.properties.loader, made.file))
      .filter((target): target is Target => !!target);

    this.emit(view, { app: made.file.project, path: clean(made.id), before }, loaders);
  }

  private farFile(text: string, file: FileFacts): FileFacts | undefined {
    const match = LAZY_IMPORT.exec(text);

    return match ? this.index.resolveTsImport(match[2], file.path)?.file : undefined;
  }

  private pick(file: FileFacts | undefined, name: string): TypeDeclaration | undefined {
    if (!file) return undefined;
    const real = file.reexports.find((imported) => !imported.source && imported.local === name)?.name ?? name;
    const type = this.index.exported(file, name) ?? file.types.find((type) => type.name === real);

    return type?.markup ? type : undefined;
  }

  /** `Page`, `<Guard><Page /></Guard>`, `lazy(() => import('./page'))` : le composant affiché, le plus à l'intérieur. */
  private viewOf(text: string, file: FileFacts, depth = 0): TypeDeclaration | undefined {
    const far = this.farFile(text, file);

    if (far)
      return (
        this.pick(far, LAZY_EXPORT.exec(text.slice(text.indexOf('import(')))?.[1] ?? 'default') ??
        this.pick(far, 'Component')
      );
    let last: TypeDeclaration | undefined;

    for (const [, name] of text.matchAll(COMPONENT_USE)) {
      const type = this.index.resolve(name, file.path);

      if (type?.markup) {
        last = type;
        continue;
      }

      const local = file.top.locals[name];

      if (local && depth < MAX_VIEW_DEPTH) last = this.viewOf(local.text, file, depth + 1) ?? last;
    }

    return last;
  }

  private callableOf(argument: Argument | undefined, file: FileFacts): Target | undefined {
    if (!argument) return undefined;

    const target = this.resolver.reference(argument.text.replace(CALL_ARGUMENTS, ''), {
      file,
      callable: file.top,
    });

    if (target) return target;

    // Écrite sur place : ses appels sont ceux du fichier, à sa position.
    const calls = [file.top, ...file.functions]
      .flatMap((callable) => callable.calls)
      .filter((call) => call.start >= argument.start && call.end <= argument.end);

    return calls.length
      ? {
          file,
          callable: {
            ...file.top,
            name: 'chargement',
            kind: 'function',
            calls,
            body: argument.text,
            locals: file.top.locals,
            line: calls[0].line,
          },
        }
      : undefined;
  }

  private emit(view: TypeDeclaration, at: RouteScope, loaders: Target[]): void {
    const names = uses(view, LOADER_DATA_CALL);

    this.out.push({
      app: at.app,
      path: at.path,
      view,
      at: { file: view.file, line: view.line },
      before: names.length ? at.before : [...at.before, ...loaders],
      feeds: names.flatMap((name) => loaders.map((does) => ({ name, does }))),
    });
  }

  private walk(rows: Argument, file: FileFacts, on: RouteScope, depth = 0): void {
    if (depth > MAX_ROUTE_DEPTH) return;

    for (const argument of rows.items ?? []) {
      this.readRoute(argument, file, on, depth);
    }
  }

  private readRoute(argument: Argument, file: FileFacts, on: RouteScope, depth: number): void {
    const properties = argument.properties;

    if (!properties) {
      const id = SPREAD_OR_NAME.exec(argument.text)?.[1];
      const imported = id && file.imports.find((imported) => imported.local === id);
      const otherFile = imported ? this.index.resolveTsImport(imported.source, file.path)?.file : file;
      const table = id && otherFile?.routes?.[imported ? imported.name : id];

      if (table) this.walk(table, otherFile!, on, depth + 1);

      return;
    }

    const own = properties.path
      ? this.index
          .evaluate(properties.path.string, file)
          .value.replace(TEMPLATE_HOLE, ':x')
          .replace(QUESTION_MARKS, '')
      : '';

    const path = own.startsWith('/') ? clean(own) : clean(`${on.path}/${own}`.replace(TRAILING_STAR, '**'));

    const text =
      (properties.element ?? properties.Component ?? properties.component ?? properties.lazy)?.text ?? '';

    const far = properties.lazy && this.farFile(properties.lazy.text, file);
    const to = REDIRECT_ELEMENT.exec(text)?.[2];

    if (to !== undefined) {
      this.moves.set(`${on.app}|${path}`, to.startsWith('/') ? clean(to) : joined(on.path, to));

      return;
    }

    const load = this.loadersOf(properties, file, far);

    if (properties.children?.items) {
      this.walk(properties.children, file, { ...on, path, before: [...on.before, ...load] }, depth + 1);

      return;
    }

    const view = this.viewOf(text, file);

    if (view) this.emit(view, { ...on, path }, load);
  }

  private loadersOf(properties: Record<string, Argument>, file: FileFacts, far: FileFacts | undefined) {
    return [
      this.callableOf(properties.loader, file),
      ...(far
        ? ['loader', 'clientLoader'].map((name) => {
            const callable = this.resolver.exported(far, name);

            return callable?.callable && { file: callable.file, callable: callable.callable };
          })
        : []),
    ].filter((callable): callable is Target => !!callable);
  }

  // Une route écrite en code connaît son parent.
  private parentOf(made: Made): Made | undefined {
    const id = ARROW_TARGET.exec(made.properties.getParentRoute?.text ?? '')?.[1];

    if (!id) return undefined;
    const imported = made.file.imports.find((imported) => imported.local === id);
    const file = imported ? this.index.resolveTsImport(imported.source, made.file.path)?.file : made.file;

    return this.made.find((made) => made.file === file && made.name === (imported ? imported.name : id));
  }

  private full(made: Made, direction = 0): string {
    const up = direction < MAX_ROUTE_DEPTH ? this.parentOf(made) : undefined;

    return `${up ? this.full(up, direction + 1) : ''}/${made.properties.path ? this.index.evaluate(made.properties.path.string, made.file).value : `_${made.name}`}`;
  }
}

interface RouteScope {
  app: string;
  path: string;
  before: Target[];
}

interface Made {
  file: FileFacts;
  name: string;
  id: string;
  properties: Record<string, Argument>;
}
