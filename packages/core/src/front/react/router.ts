// Routeurs React : React Router (objets ou JSX) et TanStack Router (fichiers ou code).
import type { Target } from '../../analysis/resolver.ts';
import type { Arg, Call, FileFacts, Str, TypeDecl } from '../../model.ts';
import type { Ctx, Route, RouterAdapter, Routing } from '../ports.ts';
import { joined } from '../angular/router.ts';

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
  const v = cx.ix.str(s, file).value.replace(QUERY_OR_FRAGMENT, '');

  if (!v || BRACED.test(v) || EXTERNAL_URL.test(v)) return [];

  const p = v
    .replace(TEMPLATE_HOLE, ':x')
    .split('/')
    .map((x) => (x.startsWith('$') ? ':x' : x.includes(':x') ? ':x' : x))
    .join('/');

  return [p.startsWith('/') ? clean(p) : p];
}

const tables = (f: FileFacts) => Object.entries(f.routes ?? {}).filter(([, a]) => a.text === 'react');
const uses = (t: TypeDecl, re: RegExp) => t.fields.filter((f) => re.test(f.init ?? '')).map((f) => f.name);

export const reactRouter: RouterAdapter = {
  tech: 'React',
  find(cx: Ctx): Routing {
    const out: Route[] = [];
    const moves = new Map<string, string>();
    const { ix, rs } = cx;

    interface In {
      app: string;
      path: string;
      before: Target[];
    }

    const farFile = (text: string, file: FileFacts) => {
      const m = LAZY_IMPORT.exec(text);

      return m ? ix.resolveTsImport(m[2], file.path)?.file : undefined;
    };

    const pick = (f: FileFacts | undefined, name: string): TypeDecl | undefined => {
      if (!f) return undefined;
      const real = f.reexports.find((r) => !r.source && r.local === name)?.name ?? name;
      const t = ix.exported(f, name) ?? f.types.find((x) => x.name === real);

      return t?.ui ? t : undefined;
    };

    /** `Page`, `<Guard><Page /></Guard>`, `lazy(() => import('./page'))` : le composant affiché, le plus à l'intérieur. */
    const viewOf = (text: string, file: FileFacts, depth = 0): TypeDecl | undefined => {
      const far = farFile(text, file);

      if (far)
        return (
          pick(far, LAZY_EXPORT.exec(text.slice(text.indexOf('import(')))?.[1] ?? 'default') ??
          pick(far, 'Component')
        );
      let last: TypeDecl | undefined;

      for (const [, name] of text.matchAll(COMPONENT_USE)) {
        const t = ix.resolve(name, file.path);

        if (t?.ui) {
          last = t;
          continue;
        }

        const l = file.top.locals[name];

        if (l && depth < 3) last = viewOf(l.text, file, depth + 1) ?? last;
      }

      return last;
    };

    const fn = (a: Arg | undefined, file: FileFacts): Target | undefined => {
      if (!a) return undefined;
      const t = rs.ref(a.text.replace(CALL_ARGUMENTS, ''), { file, fn: file.top });

      if (t) return t;

      // Écrite sur place : ses appels sont ceux du fichier, à sa position.
      const calls = [file.top, ...file.functions]
        .flatMap((f) => f.calls)
        .filter((c) => c.start >= a.start && c.end <= a.end);

      return calls.length
        ? {
            file,
            fn: {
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
    };

    const emit = (view: TypeDecl, at: In, loaders: Target[]) => {
      const names = uses(view, LOADER_DATA_CALL);

      out.push({
        app: at.app,
        path: at.path,
        view,
        at: { file: view.file, line: view.line },
        before: names.length ? at.before : [...at.before, ...loaders],
        feeds: names.flatMap((name) => loaders.map((does) => ({ name, does }))),
      });
    };

    // ---- React Router
    const walk = (rows: Arg, file: FileFacts, on: In, depth = 0): void => {
      if (depth > 10) return;

      for (const r of rows.items ?? []) {
        const p = r.props;

        if (!p) {
          const id = SPREAD_OR_NAME.exec(r.text)?.[1];
          const i = id && file.imports.find((x) => x.local === id);
          const f = i ? ix.resolveTsImport(i.source, file.path)?.file : file;
          const t = id && f?.routes?.[i ? i.name : id];

          if (t) walk(t, f!, on, depth + 1);
          continue;
        }

        const own = p.path
          ? ix.str(p.path.str, file).value.replace(TEMPLATE_HOLE, ':x').replace(QUESTION_MARKS, '')
          : '';

        const path = own.startsWith('/')
          ? clean(own)
          : clean(`${on.path}/${own}`.replace(TRAILING_STAR, '**'));

        const text = (p.element ?? p.Component ?? p.component ?? p.lazy)?.text ?? '';
        const far = p.lazy && farFile(p.lazy.text, file);
        const to = REDIRECT_ELEMENT.exec(text)?.[2];

        if (to !== undefined) {
          moves.set(`${on.app}|${path}`, to.startsWith('/') ? clean(to) : joined(on.path, to));
          continue;
        }

        const load = [
          fn(p.loader, file),
          ...(far
            ? ['loader', 'clientLoader'].map((n) => {
                const x = rs.exported(far, n);

                return x?.fn && { file: x.file, fn: x.fn };
              })
            : []),
        ].filter((x): x is Target => !!x);

        if (p.children?.items) {
          walk(p.children, file, { ...on, path, before: [...on.before, ...load] }, depth + 1);
          continue;
        }

        const view = viewOf(text, file);

        if (view) emit(view, { ...on, path }, load);
      }
    };

    // ---- TanStack Router : une route par fichier, ou une constante par route
    interface Made {
      file: FileFacts;
      name: string;
      id: string;
      p: Record<string, Arg>;
    }
    const made: Made[] = [];

    for (const f of ix.files)
      for (const [name, a] of tables(f)) {
        const p = a.items?.[0]?.props;

        if (p?.fileRoute) made.push({ file: f, name, id: ix.str(p.fileRoute.str, f).value, p });
        else if (p?.getParentRoute) made.push({ file: f, name, id: '', p });
      }

    const nested = new Set(
      ix.files.flatMap((f) =>
        tables(f).flatMap(([, a]) =>
          (a.items ?? []).flatMap((r) =>
            r.props || !REFERENCE.test(r.text) ? [] : [r.text.replace(SPREAD, '')],
          ),
        ),
      ),
    );

    for (const f of ix.files)
      for (const [name, a] of tables(f))
        if (
          a.items &&
          !a.items[0]?.props?.fileRoute &&
          !a.items[0]?.props?.getParentRoute &&
          !nested.has(name)
        )
          walk(a, f, { app: f.project, path: '', before: [] });

    // Une route écrite en code connaît son parent.
    const parentOf = (m: Made): Made | undefined => {
      const id = ARROW_TARGET.exec(m.p.getParentRoute?.text ?? '')?.[1];

      if (!id) return undefined;
      const i = m.file.imports.find((x) => x.local === id);
      const f = i ? ix.resolveTsImport(i.source, m.file.path)?.file : m.file;

      return made.find((x) => x.file === f && x.name === (i ? i.name : id));
    };

    const full = (m: Made, d = 0): string => {
      const up = d < 10 ? parentOf(m) : undefined;

      return `${up ? full(up, d + 1) : ''}/${m.p.path ? ix.str(m.p.path.str, m.file).value : `_${m.name}`}`;
    };

    for (const m of made) if (!m.id) m.id = full(m).replace(SLASHES, '/');

    for (const m of made) {
      const file = m.id.endsWith('/') ? m.id : `${m.id}/`;

      // Une route qui a des enfants n'est qu'un cadre autour d'eux.
      if (
        m.p.fileRoute
          ? !m.id.endsWith('/') && made.some((x) => x !== m && x.p.fileRoute && x.id.startsWith(file))
          : made.some((x) => parentOf(x) === m)
      )
        continue;
      const twin = made.find((x) => x !== m && x.id === m.id && x.file.project === m.file.project);

      const frames = made
        .filter(
          (x) =>
            x !== m &&
            x.file.project === m.file.project &&
            x.id &&
            m.id.startsWith(x.id.endsWith('/') ? x.id : `${x.id}/`) &&
            x.id !== '/',
        )
        .sort((a, b) => a.id.length - b.id.length);

      const c = m.p.component;

      if (!c) continue;
      // Écrit sur place, `component: () => <Page />` ne fait que nommer l'écran.
      const view = viewOf(c.text.replace(ARROW_START, ''), m.file) ?? viewOf(c.text, m.file);

      if (!view) continue;

      const before = [...frames, m, ...(twin ? [twin] : [])]
        .map((x) => fn(x.p.beforeLoad, x.file))
        .filter((x): x is Target => !!x);

      const loaders = [m, ...(twin ? [twin] : [])]
        .map((x) => fn(x.p.loader, x.file))
        .filter((x): x is Target => !!x);

      emit(view, { app: m.file.project, path: clean(m.id), before }, loaders);
    }

    const seen = new Set<string>();

    return {
      routes: out.filter((r) => {
        const k = `${r.app}|${r.path}|${r.view.id}`;

        return !seen.has(k) && seen.add(k);
      }),
      moves,
    };
  },
  opens(c: Call, at: Target, cx: Ctx) {
    const a = c.args[0];

    if (!a) return undefined;

    // `throw redirect({ to })`, `navigate('/x')`, `router.push('/x')`, `history.replace('/x')`
    const nav =
      NAVIGATE_CALL.test(c.name) ||
      (HISTORY_METHOD.test(c.name) && HISTORY_RECEIVER.test(c.recv ?? '')) ||
      (at.self?.fields.some((f) => f.name === c.name && c.recv === 'this' && NAVIGATE_HOOK.test(f.type)) ??
        false);

    return nav
      ? address(a.props?.to?.str ?? a.props?.pathname?.str ?? (a.props ? undefined : a.str), at.file, cx)
      : undefined;
  },
};
