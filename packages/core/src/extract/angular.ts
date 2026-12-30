// Ce qu'Angular et NgRx écrivent autrement qu'en classes : magasins SignalStore, champs injectés, tables de routes.
import type { Arg, Fn, TypeDecl } from '../model.ts';
import { annotation, compact, emptyFn, emptyType, fld, kids, mkField, type N } from './common.ts';

const MAX_INIT_TEXT = 6000;

const FUNCTION_NODE =
  /^(arrow_function|function_expression|function|function_declaration|method_definition)$/;

const WRAPPING_EXPRESSION = /^(parenthesized|as|satisfies|non_null)_expression$/;
const TYPE_ARGUMENTS = /<[\s\S]*$/;
const ROUTES_TYPE = /\bRoutes?\b/;
const DOLLARS = /\$/g;
const KEY_END = /[:=\s]/;
const TYPE_COLON = /^:\s*/;
const VALUE_START = /[=\s]/;
const STORE_FEATURE_WITH_MEMBERS = /^with(Computed|LinkedState|Props|Methods|Hooks)$/;
const STORE_FEATURE_WITH_FUNCTIONS = /^with(Methods|Hooks)$/;
const STORE_FEATURE = /^with[A-Z]\w*$/;

export interface Tools {
  fill(fn: Fn, n: N): Fn;
  readArgument(n: N): Arg;
}

const isFn = (n: N | null | undefined): n is N => !!n && FUNCTION_NODE.test(n.type);

const bare = (n: N | null | undefined): N | null => {
  let x = n ?? null;

  while (x && WRAPPING_EXPRESSION.test(x.type)) x = kids(x)[0] ?? null;

  return x;
};

const callee = (n: N | null) =>
  n?.type === 'call_expression' ? (fld(n, 'function')?.text.replace(TYPE_ARGUMENTS, '') ?? '') : '';

/** `inject(Foo)` : le champ est un Foo. `inject<Bar>(TOKEN)` : un Bar. */
export function injected(v: N | null): string {
  if (callee(v) !== 'inject') return '';
  const typed = kids(kids(v).find((k) => k.type === 'type_arguments'))[0];
  const first = kids(fld(v!, 'arguments'))[0];

  return typed ? compact(typed) : first?.type === 'identifier' ? first.text : '';
}

/** Une table de routes, quel que soit son nom : `const routes: Routes = […]`, `export default […] satisfies Routes`. */
export const isRoutes = (type: string, v: N | null): boolean =>
  ROUTES_TYPE.test(type) ||
  (v?.type === 'satisfies_expression' && ROUTES_TYPE.test(kids(v).at(-1)?.text ?? ''));

/** Ce que rend une fonction : l'objet de `() => ({…})` ou de son `return`. */
function returned(f: N): { object: N | null; block: N | null } {
  const body = bare(fld(f, 'body'));

  if (body?.type !== 'statement_block') return { object: body, block: null };

  return {
    object: bare(
      kids(
        kids(body)
          .filter((k) => k.type === 'return_statement')
          .at(-1),
      )[0],
    ),
    block: body,
  };
}

/** Noms donnés au magasin dans une fabrique : `(store)` ou `({ value, load })`. */
interface Names {
  self: string[];
  members: Set<string>;
  config?: { name?: string; members: Set<string>; prefix: string };
}

const swap = (text: string, n: Names): string => {
  let s = text;

  for (const x of n.self) s = s.replace(new RegExp(`(?<![\\w$.'"])${x}\\b(?!\\s*:)`, 'g'), 'this');
  if (n.members.size)
    s = s.replace(
      new RegExp(
        `(?<![\\w$.'"])(${[...n.members].map((m) => m.replace(DOLLARS, '\\$')).join('|')})\\b(?!\\s*:)`,
        'g',
      ),
      'this.$1',
    );

  return s;
};

/** Récrit une fonction écrite dans une fabrique comme si c'était une méthode du magasin. */
function asMethod(fn: Fn, n: Names): Fn {
  for (const c of fn.calls) {
    const cfg = n.config;

    // `const loadOne = config.loadOne; … loadOne(id)`
    const alias =
      c.receiver === undefined &&
      cfg?.name &&
      new RegExp(`^${cfg.name}\\.(\\w+)$`).exec(fn.locals[c.name]?.text ?? '')?.[1];

    if (alias) {
      c.receiver = 'this';
      c.name = cfg!.prefix + alias;
      continue;
    }

    if (
      cfg &&
      ((c.receiver !== undefined && c.receiver === cfg.name) ||
        (c.receiver === undefined && cfg.members.has(c.name)))
    ) {
      c.receiver = 'this';
      c.name = cfg.prefix + c.name;
      continue;
    }

    if (c.receiver === undefined) {
      if (n.members.has(c.name)) c.receiver = 'this';
    } else c.receiver = swap(c.receiver, n);
    for (const a of c.argumentList) a.text = swap(a.text, n);
  }

  for (const l of fn.loops) l.over = swap(l.over, n);
  for (const l of Object.values(fn.locals)) l.text = swap(l.text, n);
  fn.body = swap(fn.body, n);

  return fn;
}

/** Un magasin `signalStore(…)`, ou un morceau réutilisable `signalStoreFeature(…)`, lu comme une classe. */
export function signalStore(
  name: string,
  v: N | null,
  file: string,
  at: N,
  root: N,
  tools: Tools,
  owner?: N,
): TypeDecl | undefined {
  return new SignalStoreReader(root, tools, owner).run(name, v, file, at);
}

class SignalStoreReader {
  private readonly tools: Tools;
  private readonly owner: N | undefined;
  private readonly root: N;
  private type!: TypeDecl;
  // `withX(config)` : ses appels à `config.load()` visent la fonction que donne le magasin.
  private config: Names['config'] | undefined;

  constructor(root: N, tools: Tools, owner?: N) {
    this.tools = tools;
    this.owner = owner;
    this.root = root;
  }

  run(name: string, v: N | null, file: string, at: N): TypeDecl | undefined {
    const kind = callee(v);

    if (kind !== 'signalStore' && kind !== 'signalStoreFeature') return undefined;

    this.type = emptyType(name, 'class', 'typescript', file, at);

    this.type.annotations = [annotation(kind, kind)];

    if (this.owner) {
      const p = this.parametersOf(this.owner)[0];
      const pat = p && (fld(p, 'pattern') ?? p);

      if (pat)
        this.config = {
          name: pat.type === 'identifier' ? pat.text : undefined,
          members: new Set(
            pat.type === 'object_pattern' ? kids(pat).map((k) => k.text.split(KEY_END)[0]) : [],
          ),
          prefix: `$${name}$`,
        };
    }

    kids(fld(v!, 'arguments')).forEach(this.feature);

    return this.type;
  }

  private readonly feature = (x: N | null): void => {
    const f = bare(x);
    const kind = callee(f);

    if (!f || !kind) return;
    const a = kids(fld(f, 'arguments'));
    const first = bare(a[0]);

    if (kind === 'withFeature') {
      if (isFn(first)) {
        const r = returned(first);
        const n = this.names(first, r.block);

        this.custom(r.object, n);
      }

      return;
    }

    if (kind === 'withState') {
      this.readState(first);

      return;
    }

    if (kind === 'withEntities') {
      for (const k of ['entities', 'entityMap', 'ids'])
        this.add(mkField(k, '', f, { annotations: [annotation('état', '')] }));

      return;
    }

    if (!STORE_FEATURE_WITH_MEMBERS.test(kind)) {
      this.custom(f, { self: [], members: new Set() });

      return;
    }

    const r = isFn(first) ? returned(first) : { object: first, block: null };

    const n: Names = isFn(first)
      ? this.names(first, r.block)
      : { self: [], members: new Set(), config: this.config };

    this.readBlock(r, n);

    for (const p of kids(r.object)) {
      this.readProperty(p, kind, first, n);
    }
  };

  private readProperty(p: N, kind: string, first: N | null, n: Names): void {
    const key =
      (fld(p, 'key') ?? fld(p, 'name'))?.text ?? (p.type === 'shorthand_property_identifier' ? p.text : '');

    const val = p.type === 'method_definition' ? p : bare(fld(p, 'value'));

    if (!key) return;

    if (p.type === 'shorthand_property_identifier') {
      const m = this.type.methods.find((q) => q.name === key);

      if (m) m.visibility = 'public';

      return;
    }

    if (STORE_FEATURE_WITH_FUNCTIONS.test(kind) && isFn(val)) {
      const own =
        kind === 'withHooks' && !isFn(first)
          ? { ...n, self: this.parametersOf(val).map((q) => (fld(q, 'pattern') ?? q).text) }
          : n;

      this.method(key, p, val, own);
    } else if (val)
      this.add(
        mkField(key, injected(val), p, {
          initializer: swap(compact(val, MAX_INIT_TEXT), n),
          visibility: key.startsWith('_') ? 'private' : 'public',
          annotations: kind === 'withComputed' ? [annotation('computed', '')] : [],
        }),
      );
  }

  private readBlock(r: { object: N | null; block: N | null }, n: Names): void {
    for (const k of kids(r.block)) {
      if (isFn(k)) this.method(fld(k, 'name')!.text, k, k, n, true);

      for (const d of kids(k).filter((q) => q.type === 'variable_declarator')) {
        const v = bare(fld(d, 'value'));

        if (isFn(v)) this.method(fld(d, 'name')!.text, d, v, n, true);
        else if (injected(v))
          this.add(
            mkField(fld(d, 'name')!.text, injected(v), d, { visibility: 'private', initializer: compact(v) }),
          );
      }
    }
  }

  private readState(first: N | null): void {
    let o = isFn(first) ? returned(first).object : first;

    if (o?.type === 'identifier') o = this.objectNamed(o.text);

    for (const p of kids(o)) {
      const k = fld(p, 'key')?.text ?? (p.type === 'shorthand_property_identifier' ? p.text : '');

      if (k)
        this.add(
          mkField(k, '', p, { initializer: compact(fld(p, 'value')), annotations: [annotation('état', '')] }),
        );
    }
  }

  private add(f: ReturnType<typeof mkField>): void {
    if (!this.type.fields.some((x) => x.name === f.name)) this.type.fields.push(f);
  }

  private parametersOf(f: N): N[] {
    return kids(fld(f, 'parameters') ?? fld(f, 'parameter'));
  }

  private names(f: N, block: N | null): Names {
    const n: Names = { self: [], members: new Set(), config: this.config };

    this.parametersOf(f).forEach((p, i) => {
      const pat = fld(p, 'pattern') ?? (p.type === 'identifier' ? p : null);
      // `(store, http = inject(Http))` : un service donné par défaut est un champ comme un autre.
      const type = injected(fld(p, 'value'));

      if (pat?.type === 'identifier' && i > 0) {
        n.members.add(pat.text);

        this.add(
          mkField(pat.text, type || (fld(p, 'type')?.text.replace(TYPE_COLON, '') ?? ''), p, {
            visibility: 'private',
            initializer: compact(fld(p, 'value')),
          }),
        );
      } else if (pat?.type === 'identifier') n.self.push(pat.text);
      else
        for (const k of kids(pat))
          n.members.add((k.type === 'pair_pattern' ? fld(k, 'key')! : k).text.split(VALUE_START)[0]);
    });

    for (const k of kids(block)) {
      if (k.type === 'function_declaration') n.members.add(fld(k, 'name')!.text);
      for (const d of kids(k).filter((x) => x.type === 'variable_declarator'))
        if (isFn(fld(d, 'value')) || injected(fld(d, 'value'))) n.members.add(fld(d, 'name')!.text);
    }

    return n;
  }

  private method(key: string, at: N, f: N, n: Names, hidden = false): void {
    const m = asMethod(this.tools.fill(emptyFn(key, 'method', at), f), n);

    if (hidden || key.startsWith('_') || key.startsWith('$')) m.visibility = 'private';
    if (!this.type.methods.some((x) => x.name === key)) this.type.methods.push(m);
  }

  private objectNamed(id: string): N | null {
    for (const scope of [this.owner, this.root])
      for (const d of scope?.descendantsOfType('variable_declarator') ?? [])
        if (d && fld(d, 'name')?.text === id) return bare(fld(d, 'value'));

    return null;
  }

  /** `withServerResource({ load: () => … })` : un parent, et les fonctions qu'on lui confie. */
  private custom(f: N | null, n: Names): void {
    const name = callee(f);

    if (!STORE_FEATURE.test(name)) return;
    if (!this.type.extends.includes(name)) this.type.extends.push(name);

    for (const a of kids(fld(f!, 'arguments')))
      for (const p of kids(bare(a))) {
        const v = p.type === 'method_definition' ? p : bare(fld(p, 'value'));
        const k = (fld(p, 'key') ?? fld(p, 'name'))?.text;

        if (k && isFn(v)) this.method(`$${name}$${k}`, p, v, { ...n, config: this.config }, true);
      }
  }
}
