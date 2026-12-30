// Routeur Angular : tables de routes, gardes, résolveurs et ressources de route, navigations.
import { CLOSING, OPENING } from '../../text.ts';
import type { Resolver, Target } from '../../analysis/resolver.ts';
import type { Arg, Call, FileFacts, TypeDecl } from '../../model.ts';
import type { Ctx, Route, RouterAdapter, Routing } from '../ports.ts';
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

const unquote = (s: string) => QUOTED.exec(s.trim())?.[2];

export const joined = (...xs: string[]) =>
  `/${xs
    .join('/')
    .split('/')
    .filter((s, i, a) => s && !(s === '**' && a[i - 1] === '**'))
    .join('/')}`;

type Ref = { file: FileFacts; name: string };

/** `() => import('./x').then((m) => m.X)`, `routes`, `X` : le fichier et le nom visés. */
function refOf(text: string, file: FileFacts, cx: Ctx): Ref | undefined {
  const far = LAZY_IMPORT.exec(text);

  if (far) {
    const to = cx.index.resolveTsImport(far[2], file.path)?.file;

    return to && { file: to, name: LAZY_EXPORT.exec(text.slice(far.index))?.[1] ?? 'default' };
  }

  const id = IDENTIFIER.exec(text.trim())?.[0];

  if (!id) return undefined;
  const i = file.imports.find((x) => x.local === id);

  if (!i) return { file, name: id };
  const to = cx.index.resolveTsImport(i.source, file.path)?.file;

  return to && { file: to, name: i.name };
}

/** Table de routes, à travers les réexports. */
function table(
  r: Ref | undefined,
  cx: Ctx,
  seen = new Set<string>(),
): { file: FileFacts; name: string; rows: Arg } | undefined {
  if (!r || seen.has(`${r.file.path}|${r.name}`)) return undefined;
  seen.add(`${r.file.path}|${r.name}`);
  const own = r.file.routes?.[r.name];

  if (own) return { ...r, rows: own };

  for (const x of r.file.reexports) {
    if (x.local !== r.name && x.local !== '*') continue;
    const name = x.local === '*' ? r.name : x.name;

    const t = x.source
      ? table({ file: cx.index.resolveTsImport(x.source, r.file.path)?.file ?? r.file, name }, cx, seen)
      : table({ file: r.file, name }, cx, seen);

    if (t) return t;
  }

  return undefined;
}

export const angularRouter: RouterAdapter = {
  tech: 'Angular',
  find(cx: Ctx): Routing {
    return new RouteReader(cx).run();
  },
  opens(c: Call, at: Target) {
    const r = c.receiver ?? '';
    const a = c.argumentList[0];

    if (
      !a ||
      !(
        (ROUTER_METHOD.test(c.name) && ROUTER_RECEIVER.test(r)) ||
        (IONIC_NAVIGATE.test(c.name) && NAV_RECEIVER.test(r))
      )
    )
      return undefined;
    const found = written(a.text, at, undefined, 0);

    // Une adresse donnée en paramètre ne dit rien de l'écran ouvert.
    return found.filter((p) => p !== ':x' && p !== '/:x');
  },
};

class RouteReader {
  private readonly context: Ctx;
  private readonly out: Route[] = [];
  private readonly moves = new Map<string, string>();
  private readonly mounted = new Set<string>();

  constructor(cx: Ctx) {
    this.context = cx;
  }

  run(): Routing {
    const tables = this.context.index.files.flatMap((f) =>
      Object.entries(f.routes ?? {})
        .filter(([, a]) => a.items)
        .map(([name]) => ({ file: f, name })),
    );

    for (const t of tables) this.scan(t.file.routes![t.name], t.file);

    for (const t of tables)
      if (!this.mounted.has(`${t.file.path}|${t.name}`))
        this.walk(
          t.file.routes![t.name],
          t.file,
          { app: t.file.project, path: '', before: [], feeds: [] },
          0,
        );

    // Deux adresses pour un même écran restent deux écrans, sauf si l'adresse est la même.
    const seen = new Set<string>();

    return {
      routes: this.out.filter((r) => {
        const k = `${r.app}|${r.path}|${r.view.id}`;

        return !seen.has(k) && seen.add(k);
      }),
      moves: this.moves,
    };
  }

  private scan(a: Arg, f: FileFacts): void {
    for (const r of a.items ?? [])
      for (const k of ['loadChildren', 'children']) {
        const c = r.properties?.[k];

        if (!c) continue;
        if (c.items) this.scan(c, f);
        const t = c.items ? undefined : table(refOf(c.text, f, this.context), this.context);

        if (t) this.mounted.add(`${t.file.path}|${t.name}`);
      }

    for (const r of a.items ?? [])
      if (r.text.startsWith('...')) {
        const t = table(refOf(r.text.slice(SPREAD.length), f, this.context), this.context);

        if (t) this.mounted.add(`${t.file.path}|${t.name}`);
      }
  }

  private bodyOf(text: string, file: FileFacts): Target | undefined {
    const f = this.context.resolver.reference(text.trim(), { file, callable: file.top });

    if (f) return f;
    const t = this.context.index.resolve(text.trim(), file.path);

    return (
      t && (this.context.resolver.method(t, 'canActivate') ?? this.context.resolver.method(t, 'resolve'))
    );
  }

  private walk(rows: Arg, file: FileFacts, up: In, depth: number): void {
    if (depth > MAX_ROUTE_DEPTH) return;

    for (const r of rows.items ?? []) {
      this.readRoute(r, file, up, depth);
    }
  }

  private redirect(target: Arg, up: In, path: string): void {
    const to = unquote(target.text);

    if (to !== undefined) this.moves.set(`${up.app}|${path}`, to.startsWith('/') ? to : joined(up.path, to));
  }

  /** Le tableau des routes enfants, écrit sur place ou importé. */
  private childrenOf(p: NonNullable<Arg['properties']>, file: FileFacts) {
    if (p.children?.items) return { rows: p.children, file };
    const far = p.children ?? p.loadChildren;

    return far ? table(refOf(far.text, file, this.context), this.context) : undefined;
  }

  private readRoute(r: Arg, file: FileFacts, up: In, depth: number): void {
    if (r.text.startsWith('...')) {
      const t = table(refOf(r.text.slice(SPREAD.length), file, this.context), this.context);

      if (t) this.walk(t.rows, t.file, up, depth + 1);

      return;
    }

    const p = r.properties;

    if (!p) return;

    const path = joined(
      up.path,
      unquote(p.path?.text ?? '') ?? (p.path ? this.context.index.evaluate(p.path.string, file).value : ''),
    );

    if (p.redirectTo) {
      this.redirect(p.redirectTo, up, path);

      return;
    }

    const guards = ['canMatch', 'canActivate', 'canActivateChild'].flatMap((k) =>
      (p[k]?.items ?? [])
        .map((g) => this.bodyOf(g.text.replace(CALL_ARGUMENTS, ''), file))
        .filter((x) => x !== undefined),
    );

    const feeds = this.feedsOf(p, file);

    const here: In = {
      app: up.app,
      path,
      title: unquote(p.title?.text ?? '') ?? up.title,
      before: [...up.before, ...guards],
      feeds: [...up.feeds, ...feeds],
    };

    const kids = this.childrenOf(p, file);

    const view = p.component ?? p.loadComponent;

    // Une route qui a des enfants n'est qu'un cadre autour de leurs écrans.
    if (kids) {
      this.walk(kids.rows, kids.file, { ...here, title: up.title }, depth + 1);

      return;
    }

    const ref = view && refOf(view.text, file, this.context);

    const t =
      ref &&
      (this.context.index.exported(ref.file, ref.name) ?? ref.file.types.find((x) => x.name === ref.name));

    if (t && component(t)) this.out.push({ ...here, view: t, at: { file: t.file, line: t.line } });
  }

  private feedsOf(p: Record<string, Arg>, file: FileFacts): { name: string; does: Target }[] {
    const feeds = Object.entries(p.resolve?.properties ?? {})
      .map(([name, a]) => ({ name, does: this.bodyOf(a.text, file) }))
      .filter((x): x is Route['feeds'][number] => !!x.does);

    // `resources: orderResources` : une fonction rend un objet, une entrée par ressource.
    const res = p.resources && this.bodyOf(p.resources.text, file);

    if (res) for (const [name, does] of split(res)) feeds.push({ name, does });

    return feeds;
  }
}

/** Sépare `{ a: …, b: … }`, rendu par une fonction, en autant de fonctions : chacune ne garde que ses appels. */
function split(t: Target): [string, Target][] {
  const body = t.callable.body;
  const at = body.lastIndexOf('return {');

  if (at < 0) return [];
  const out: [string, Target][] = [];
  const open = body.indexOf('{', at);

  for (const [k, text] of entries(body, open))
    out.push([
      k,
      {
        ...t,
        callable: {
          ...t.callable,
          name: k,
          body: text,
          calls: t.callable.calls.filter((c) =>
            text.includes(`${c.receiver ? `${c.receiver}.` : ''}${c.name}`),
          ),
        },
      },
    ]);

  return out;
}

function* entries(s: string, open: number): Generator<[string, string]> {
  let d = 0;
  let from = open + 1;

  for (let i = open; i < s.length; i++) {
    const c = s[i];

    if (OPENING.includes(c)) d++;
    if (CLOSING.includes(c)) d--;

    if ((c === ',' && d === 1) || !d) {
      const part = s.slice(from, i).replace(COMMENT, '').trim();

      const m = ENTRY_KEY.exec(part);

      if (m) yield [m[1], part];
      from = i + 1;
    }

    if (!d) return;
  }
}

/** Adresses écrites dans une expression : `['/orders', order.id]` → `/orders/:x`. */
export function written(text: string, at: Target, rs?: Resolver, depth = 0): string[] {
  const t = text.trim().replace(TYPE_CAST, '');

  if (!t || depth > MAX_MATCHER_DEPTH) return [':x'];
  const lit = unquote(t);

  if (lit !== undefined && !STRING_THEN_OPERATOR.test(t))
    return [lit.replace(TEMPLATE_HOLE, ':x').replace(QUERY_OR_FRAGMENT, '')];

  if (t[0] === '[') {
    return listOf(t, at, rs, depth);
  }

  const or = TERNARY.exec(t);

  if (or) return [...written(or[1], at, rs, depth + 1), ...written(or[2], at, rs, depth + 1)];
  const id = OWN_FIELD.exec(t)?.[1];

  if (id) {
    const l = at.callable.locals[id] ?? at.file.top.locals[id];

    if (l && l.text !== t) return written(l.text, at, rs, depth + 1);
    const f = at.owner?.fields.find((x) => x.name === id);

    if (f?.initializer && LITERAL_START.test(f.initializer)) return written(f.initializer, at, rs, depth + 1);
  }

  return [':x'];
}

function listOf(t: string, at: Target, rs: Resolver | undefined, depth: number): string[] {
  const parts: string[] = [];
  let d = 0;
  let cur = '';
  let q = '';

  for (const c of t.slice(1, -1)) {
    if (q) {
      if (c === q) q = '';
    } else if (ANY_QUOTE.test(c)) q = c;
    else if (OPENING.includes(c)) d++;
    else if (CLOSING.includes(c)) d--;
    if (c === ',' && !d && !q) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }

  parts.push(cur);

  const segs = parts
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => written(x, at, rs, depth + 1)[0]);

  const s = segs.join('/').replace(SLASHES, '/');

  return [s];
}

interface In {
  app: string;
  path: string;
  title?: string;
  before: Target[];
  feeds: Route['feeds'];
}
