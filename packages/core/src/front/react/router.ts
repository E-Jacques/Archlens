// Routeurs React : React Router (objets ou JSX) et TanStack Router (fichiers ou code).
import type { Index } from '../../analysis/index.ts';
import type { Target, Resolver } from '../../analysis/resolver.ts';
import type { Arg, Call, FileFacts, Str, TypeDecl } from '../../model.ts';
import type { Ctx, Route, RouterAdapter, Routing } from '../ports.ts';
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
const clean = (s: string) =>
  joined(
    ...s
      .replace(QUERY_OR_FRAGMENT, '')
      .split('/')
      .filter((x) => !PATHLESS_SEGMENT.test(x))
      .map((x) =>
        PARAMETER_SEGMENT.test(x) ? `:${x.slice(1)}` : x === '$' ? '**' : x.replace(TRAILING_UNDERSCORE, ''),
      ),
  );

/** Une adresse à ouvrir : ce qu'on ne sait pas calculer devient `:x`. */
export function address(s: Str | undefined, file: FileFacts, cx: Ctx): string[] {
  if (!s) return [];
  const v = cx.index.evaluate(s, file).value.replace(QUERY_OR_FRAGMENT, '');

  if (!v || BRACED.test(v) || EXTERNAL_URL.test(v)) return [];

  const p = v
    .replace(TEMPLATE_HOLE, ':x')
    .split('/')
    .map((x) => (x.startsWith('$') ? ':x' : x.includes(':x') ? ':x' : x))
    .join('/');

  return [p.startsWith('/') ? clean(p) : p];
}

const tables = (f: FileFacts) => Object.entries(f.routes ?? {}).filter(([, a]) => a.text === 'react');

const uses = (t: TypeDecl, re: RegExp) =>
  t.fields.filter((f) => re.test(f.initializer ?? '')).map((f) => f.name);

export const reactRouter: RouterAdapter = {
  tech: 'React',
  find(cx: Ctx): Routing {
    return new RouteReader().run(cx);
  },
  opens(c: Call, at: Target, cx: Ctx) {
    const a = c.argumentList[0];

    if (!a) return undefined;

    // `throw redirect({ to })`, `navigate('/x')`, `router.push('/x')`, `history.replace('/x')`
    const nav =
      NAVIGATE_CALL.test(c.name) ||
      (HISTORY_METHOD.test(c.name) && HISTORY_RECEIVER.test(c.receiver ?? '')) ||
      (at.self?.fields.some(
        (f) => f.name === c.name && c.receiver === 'this' && NAVIGATE_HOOK.test(f.type),
      ) ??
        false);

    return nav
      ? address(
          a.properties?.to?.string ?? a.properties?.pathname?.string ?? (a.properties ? undefined : a.string),
          at.file,
          cx,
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

  run(cx: Ctx): Routing {
    ({ index: this.index, resolver: this.resolver } = cx);

    this.findMade();
    this.emitMade();
    const seen = new Set<string>();

    return {
      routes: this.out.filter((r) => {
        const k = `${r.app}|${r.path}|${r.view.id}`;

        return !seen.has(k) && seen.add(k);
      }),
      moves: this.moves,
    };
  }

  private findMade(): void {
    this.made = [];

    for (const f of this.index.files)
      for (const [name, a] of tables(f)) {
        const p = a.items?.[0]?.properties;

        if (p?.fileRoute)
          this.made.push({
            file: f,
            name,
            id: this.index.evaluate(p.fileRoute.string, f).value,
            properties: p,
          });
        else if (p?.getParentRoute) this.made.push({ file: f, name, id: '', properties: p });
      }

    const nested = new Set(
      this.index.files.flatMap((f) =>
        tables(f).flatMap(([, a]) =>
          (a.items ?? []).flatMap((r) =>
            r.properties || !REFERENCE.test(r.text) ? [] : [r.text.replace(SPREAD, '')],
          ),
        ),
      ),
    );

    for (const f of this.index.files)
      for (const [name, a] of tables(f))
        if (
          a.items &&
          !a.items[0]?.properties?.fileRoute &&
          !a.items[0]?.properties?.getParentRoute &&
          !nested.has(name)
        )
          this.walk(a, f, { app: f.project, path: '', before: [] });

    for (const m of this.made) if (!m.id) m.id = this.full(m).replace(SLASHES, '/');
  }

  private emitMade(): void {
    for (const m of this.made) {
      this.emitRoute(m);
    }
  }

  private emitRoute(m: Made): void {
    const file = m.id.endsWith('/') ? m.id : `${m.id}/`;

    // Une route qui a des enfants n'est qu'un cadre autour d'eux.
    if (
      m.properties.fileRoute
        ? !m.id.endsWith('/') &&
          this.made.some((x) => x !== m && x.properties.fileRoute && x.id.startsWith(file))
        : this.made.some((x) => this.parentOf(x) === m)
    )
      return;
    const twin = this.made.find((x) => x !== m && x.id === m.id && x.file.project === m.file.project);

    const frames = this.made
      .filter(
        (x) =>
          x !== m &&
          x.file.project === m.file.project &&
          x.id &&
          m.id.startsWith(x.id.endsWith('/') ? x.id : `${x.id}/`) &&
          x.id !== '/',
      )
      .sort((a, b) => a.id.length - b.id.length);

    const c = m.properties.component;

    if (!c) return;
    // Écrit sur place, `component: () => <Page />` ne fait que nommer l'écran.
    const view = this.viewOf(c.text.replace(ARROW_START, ''), m.file) ?? this.viewOf(c.text, m.file);

    if (!view) return;

    const before = [...frames, m, ...(twin ? [twin] : [])]
      .map((x) => this.callableOf(x.properties.beforeLoad, x.file))
      .filter((x): x is Target => !!x);

    const loaders = [m, ...(twin ? [twin] : [])]
      .map((x) => this.callableOf(x.properties.loader, x.file))
      .filter((x): x is Target => !!x);

    this.emit(view, { app: m.file.project, path: clean(m.id), before }, loaders);
  }

  private farFile(text: string, file: FileFacts): FileFacts | undefined {
    const m = LAZY_IMPORT.exec(text);

    return m ? this.index.resolveTsImport(m[2], file.path)?.file : undefined;
  }

  private pick(f: FileFacts | undefined, name: string): TypeDecl | undefined {
    if (!f) return undefined;
    const real = f.reexports.find((r) => !r.source && r.local === name)?.name ?? name;
    const t = this.index.exported(f, name) ?? f.types.find((x) => x.name === real);

    return t?.markup ? t : undefined;
  }

  /** `Page`, `<Guard><Page /></Guard>`, `lazy(() => import('./page'))` : le composant affiché, le plus à l'intérieur. */
  private viewOf(text: string, file: FileFacts, depth = 0): TypeDecl | undefined {
    const far = this.farFile(text, file);

    if (far)
      return (
        this.pick(far, LAZY_EXPORT.exec(text.slice(text.indexOf('import(')))?.[1] ?? 'default') ??
        this.pick(far, 'Component')
      );
    let last: TypeDecl | undefined;

    for (const [, name] of text.matchAll(COMPONENT_USE)) {
      const t = this.index.resolve(name, file.path);

      if (t?.markup) {
        last = t;
        continue;
      }

      const l = file.top.locals[name];

      if (l && depth < MAX_VIEW_DEPTH) last = this.viewOf(l.text, file, depth + 1) ?? last;
    }

    return last;
  }

  private callableOf(a: Arg | undefined, file: FileFacts): Target | undefined {
    if (!a) return undefined;
    const t = this.resolver.reference(a.text.replace(CALL_ARGUMENTS, ''), { file, callable: file.top });

    if (t) return t;

    // Écrite sur place : ses appels sont ceux du fichier, à sa position.
    const calls = [file.top, ...file.functions]
      .flatMap((f) => f.calls)
      .filter((c) => c.start >= a.start && c.end <= a.end);

    return calls.length
      ? {
          file,
          callable: {
            ...file.top,
            name: 'chargement',
            kind: 'function',
            calls,
            body: a.text,
            locals: file.top.locals,
            line: calls[0].line,
          },
        }
      : undefined;
  }

  private emit(view: TypeDecl, at: In, loaders: Target[]): void {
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

  private walk(rows: Arg, file: FileFacts, on: In, depth = 0): void {
    if (depth > MAX_ROUTE_DEPTH) return;

    for (const r of rows.items ?? []) {
      this.readRoute(r, file, on, depth);
    }
  }

  private readRoute(r: Arg, file: FileFacts, on: In, depth: number): void {
    const p = r.properties;

    if (!p) {
      const id = SPREAD_OR_NAME.exec(r.text)?.[1];
      const i = id && file.imports.find((x) => x.local === id);
      const f = i ? this.index.resolveTsImport(i.source, file.path)?.file : file;
      const t = id && f?.routes?.[i ? i.name : id];

      if (t) this.walk(t, f!, on, depth + 1);

      return;
    }

    const own = p.path
      ? this.index
          .evaluate(p.path.string, file)
          .value.replace(TEMPLATE_HOLE, ':x')
          .replace(QUESTION_MARKS, '')
      : '';

    const path = own.startsWith('/') ? clean(own) : clean(`${on.path}/${own}`.replace(TRAILING_STAR, '**'));

    const text = (p.element ?? p.Component ?? p.component ?? p.lazy)?.text ?? '';
    const far = p.lazy && this.farFile(p.lazy.text, file);
    const to = REDIRECT_ELEMENT.exec(text)?.[2];

    if (to !== undefined) {
      this.moves.set(`${on.app}|${path}`, to.startsWith('/') ? clean(to) : joined(on.path, to));

      return;
    }

    const load = [
      this.callableOf(p.loader, file),
      ...(far
        ? ['loader', 'clientLoader'].map((n) => {
            const x = this.resolver.exported(far, n);

            return x?.callable && { file: x.file, callable: x.callable };
          })
        : []),
    ].filter((x): x is Target => !!x);

    if (p.children?.items) {
      this.walk(p.children, file, { ...on, path, before: [...on.before, ...load] }, depth + 1);

      return;
    }

    const view = this.viewOf(text, file);

    if (view) this.emit(view, { ...on, path }, load);
  }

  // Une route écrite en code connaît son parent.
  private parentOf(m: Made): Made | undefined {
    const id = ARROW_TARGET.exec(m.properties.getParentRoute?.text ?? '')?.[1];

    if (!id) return undefined;
    const i = m.file.imports.find((x) => x.local === id);
    const f = i ? this.index.resolveTsImport(i.source, m.file.path)?.file : m.file;

    return this.made.find((x) => x.file === f && x.name === (i ? i.name : id));
  }

  private full(m: Made, d = 0): string {
    const up = d < MAX_ROUTE_DEPTH ? this.parentOf(m) : undefined;

    return `${up ? this.full(up, d + 1) : ''}/${m.properties.path ? this.index.evaluate(m.properties.path.string, m.file).value : `_${m.name}`}`;
  }
}

interface In {
  app: string;
  path: string;
  before: Target[];
}

interface Made {
  file: FileFacts;
  name: string;
  id: string;
  properties: Record<string, Arg>;
}
