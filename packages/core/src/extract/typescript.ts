import type { Annotation, Arg, FileFacts, Fn, Param, Str, TypeDecl, Visibility } from '../model.ts';
import { injected, isRoutes, signalStore } from './angular.ts';
import { component, given as handed, routesIn, routesOf, zustand } from './react.ts';
import {
  annotation,
  collect,
  compact,
  dict,
  eachFlow,
  emptyFile,
  emptyFn,
  emptyType,
  fld,
  identsIn,
  kids,
  line,
  lit,
  LOOP_CALLS,
  mkCall,
  mkField,
  mkLocal,
  type BodyHooks,
  type N,
} from './common.ts';

const OPTIONAL_CHAINING = /\?\./g;
const CONFIG_READER = /^(get|getOrThrow|env|getenv|requireEnv|getEnv)$/;
const STRING_CONVERSION = /^(toString|trim)$/;
const URL_JOIN = /^(join(Paths?|Urls?)?|urlJoin|concat(Paths?|Urls?))$/i;
const REFERENCE = /^[\w$.]+$/;
const STRING_LIKE_NODE = /^(string|template_string|binary_expression|call_expression)$/;
const OUTER_QUOTES = /^['"]|['"]$/g;
const FUNCTION_NODE = /^(arrow_function|function_expression|function)$/;
const NON_NULL_ASSERTION = /!(?=\.|$)/g;
const REFERENCE_NODE = /^(identifier|member_expression)$/;
const THIS_FIELD = /^this\.(#?\w+)$/;
const STATIC_FIELD = /^[A-Z]\w*\.(\w+)$/;
const TYPE_COLON = /^:\s*/;
const PARAMETER_NODE = /_parameter$/;
const ASYNC_FUNCTION = /^(?:(?:public|private|protected|static|override|export|default)\s+)*async\b/;
const EXTENDS_KEYWORD = /^extends\s+/;
const METHOD_NODE = /^(method_definition|abstract_method_signature|method_signature)$/;
const ARROW = /=>/;
const COLLECTION_TYPE = /^(Array|Set|Map|ReadonlyArray)<|\[\]$/;
const TSX_FILE = /\.tsx$/;
const ZUSTAND_PACKAGE = /^zustand(\/|$)/;
const TYPE_ASSERTION = /^(as|satisfies)_expression$/;
const OBJECT_OR_ARRAY = /^(object|array)$/;
const ROUTER_PACKAGE = /router/;
const TYPE_ARGUMENTS = /<[\s\S]*$/;

function str(n: N): Str | undefined {
  switch (n.type) {
    case 'string':
      return lit(n.text.slice(1, -1));
    case 'template_string':
      return kids(n).length === 0
        ? lit(n.text.slice(1, -1))
        : kids(n).flatMap((k): Str => {
            if (k.type !== 'template_substitution') return lit(k.text);
            const e = kids(k)[0];

            return (e && str(e)) || [{ ref: '?' }];
          });
    case 'identifier':
    case 'member_expression':
    case 'subscript_expression':
      return [{ ref: n.text.replace(OPTIONAL_CHAINING, '.') }];
    case 'parenthesized_expression':
    case 'as_expression':
    case 'satisfies_expression':
    case 'non_null_expression':
    case 'await_expression':
      return kids(n)[0] && str(kids(n)[0]);
    case 'binary_expression': {
      const op = fld(n, 'operator')?.text;
      const l = str(fld(n, 'left')!);
      const r = str(fld(n, 'right')!);

      if (op === '+') return l || r ? [...(l ?? [{ ref: '?' }]), ...(r ?? [{ ref: '?' }])] : undefined;
      if (op === '??' || op === '||') return [{ ref: fld(n, 'left')!.text, dflt: r }];

      return undefined;
    }
    case 'call_expression': {
      const callee = fld(n, 'function')!;
      const name = callee.type === 'member_expression' ? fld(callee, 'property')!.text : callee.text;
      const a = kids(fld(n, 'arguments'));
      // config.get('X'), requireEnv('X', 'défaut') : la clé est un bon indice, le défaut une valeur.
      const key = a[0]?.type === 'string' ? a[0].text.slice(1, -1) : undefined;

      if (CONFIG_READER.test(name) && key) return [{ ref: key, dflt: a[1] && str(a[1]) }];
      if (STRING_CONVERSION.test(name) && callee.type === 'member_expression')
        return str(fld(callee, 'object')!);
      // `joinPaths(BASE, id)`, `urlJoin(…)` : une adresse assemblée.
      if (URL_JOIN.test(name) && a.length > 1 && callee.type !== 'member_expression')
        return a.flatMap((x, i): Str => [...(i ? lit('/') : []), ...(str(x) ?? [{ ref: '?' }])]);
      const full = REFERENCE.test(callee.text) ? callee.text : name;

      return [{ ref: `${full}()`, args: a.map((x) => str(x) ?? [{ ref: '?' }]) }];
    }
    case 'new_expression': {
      if (fld(n, 'constructor')?.text !== 'URL') return undefined;
      const a = kids(fld(n, 'arguments'));
      const p = a[0] && str(a[0]);
      const b = a[1] && str(a[1]);

      return p && b ? [...b, ...p] : p;
    }
  }

  return undefined;
}

/** Le texte que rend une fonction d'une seule expression. */
function given(f: N): Str | undefined {
  const b = fld(f, 'body');

  const r =
    b?.type === 'statement_block'
      ? kids(b).length === 1 && kids(b)[0].type === 'return_statement'
        ? kids(kids(b)[0])[0]
        : undefined
      : b;

  return r && STRING_LIKE_NODE.test(r.type) ? str(r) : undefined;
}

function arg(n: N): Arg {
  const a: Arg = { text: compact(n), str: str(n), start: n.startIndex, end: n.endIndex };

  if (n.type === 'arrow_function') {
    const g = given(n);

    if (g) a.gives = g;
  }

  if (n.type === 'array') a.items = kids(n).map(arg);

  if (n.type === 'object') {
    a.props = dict();

    for (const p of kids(n)) {
      if (p.type === 'pair') a.props[fld(p, 'key')!.text.replace(OUTER_QUOTES, '')] = arg(fld(p, 'value')!);
      else if (p.type === 'shorthand_property_identifier')
        a.props[p.text] = { text: p.text, str: [{ ref: p.text }], start: p.startIndex, end: p.endIndex };
      else if (p.type === 'method_definition')
        a.props[fld(p, 'name')!.text] = { text: compact(p), start: p.startIndex, end: p.endIndex };
    }
  }

  return a;
}

const isFnNode = (n: N | null) => !!n && FUNCTION_NODE.test(n.type);

/** Retient une fonction écrite dans une autre, ou dans un objet : elle n'a pas de fiche à elle. */
function closure(fn: Fn, name: string, f: N): void {
  const body = fld(f, 'body');

  if (!body) return;
  const only = fld(f, 'parameter');

  (fn.closures ??= dict())[name] = {
    params: only ? [only.text] : kids(fld(f, 'parameters')).map((p) => fld(p, 'pattern')?.text ?? ''),
    line: line(f),
    start: body.startIndex,
    end: body.endIndex,
  };
}

const hooks: BodyHooks = {
  str,
  visit(n, fn) {
    switch (n.type) {
      case 'call_expression': {
        let callee = fld(n, 'function');

        // `await post<T>(x)` : la grammaire range l'attente dans le nom appelé.
        if (callee?.type === 'await_expression') callee = kids(callee)[0] ?? null;
        const argList = fld(n, 'arguments');

        if (!callee || argList?.type !== 'arguments') break;
        const args = kids(argList);
        const member = callee.type === 'member_expression';

        const name = member
          ? fld(callee, 'property')!.text
          : callee.type === 'identifier' || callee.type === 'super'
            ? callee.text
            : '';

        const recv = member
          ? compact(fld(callee, 'object')).replace(OPTIONAL_CHAINING, '.').replace(NON_NULL_ASSERTION, '')
          : undefined;

        // `httpResource(() => url)` : l'adresse est ce que rend la fonction.
        const lazy = name === 'httpResource' && isFnNode(args[0]) ? fld(args[0], 'body') : null;

        const url =
          lazy?.type === 'statement_block'
            ? kids(
                kids(lazy)
                  .filter((k) => k.type === 'return_statement')
                  .at(-1),
              )[0]
            : lazy;

        fn.calls.push(
          mkCall(
            n,
            name || compact(callee, 60),
            recv,
            args.map((a, i) => arg(i || !url ? a : url)),
          ),
        );

        fn.calls.push(...handed(n, name));
        if (member && LOOP_CALLS.has(name))
          for (const a of args)
            if (isFnNode(a)) {
              const p = fld(a, 'parameters') ?? fld(a, 'parameter');
              const vars = p ? identsIn(p) : [];

              fn.loops.push({ over: recv!, vars });
              fn.flows.push(eachFlow(a, recv!, vars));
            } else if (a === args[0] && REFERENCE_NODE.test(a.type)) fn.flows.push(eachFlow(a, recv!, []));
        break;
      }
      case 'new_expression':
        fn.calls.push(
          mkCall(n, compact(fld(n, 'constructor')), undefined, kids(fld(n, 'arguments')).map(arg), true),
        );

        break;
      case 'for_in_statement':
        fn.loops.push({
          over: compact(fld(n, 'right')).replace(OPTIONAL_CHAINING, '.'),
          vars: identsIn(fld(n, 'left')!),
        });

        break;
      case 'variable_declarator': {
        const v = fld(n, 'value');
        const name = fld(n, 'name');

        if (v && name?.type === 'identifier') fn.locals[name.text] = mkLocal(v, hooks, fld(n, 'type'));
        if (name?.type === 'identifier' && isFnNode(v)) closure(fn, name.text, v!);

        if (name?.type === 'identifier' && v?.type === 'object')
          for (const p of kids(v)) {
            const f = p.type === 'method_definition' ? p : p.type === 'pair' ? fld(p, 'value') : null;
            const key = f && fld(p, p.type === 'pair' ? 'key' : 'name')?.text.replace(OUTER_QUOTES, '');

            if (key && (f === p || isFnNode(f))) closure(fn, `${name.text}.${key}`, f!);
          }

        break;
      }
      case 'function_declaration':
        if (fld(n, 'name')) closure(fn, fld(n, 'name')!.text, n);
        break;
      case 'assignment_expression': {
        const l = fld(n, 'left')!;
        const r = fld(n, 'right')!;
        const f = THIS_FIELD.exec(l.text)?.[1] ?? STATIC_FIELD.exec(l.text)?.[1];

        if (f) fn.assigns.push({ field: f, value: compact(r), start: r.startIndex, end: r.endIndex });
        break;
      }
    }
  },
};

function decorator(n: N): Annotation {
  const e = kids(n)[0];

  if (e?.type !== 'call_expression') return annotation(e?.text.split('.').pop() ?? '', compact(n));
  const args = kids(fld(e, 'arguments')).map(arg);
  const props = args[0]?.props ?? dict<Arg>();

  // Le gabarit écrit sur place se lit en entier.
  const html =
    props.template &&
    kids(kids(fld(e, 'arguments'))[0])
      .map((p) => fld(p, 'key')?.text === 'template' && fld(p, 'value'))
      .find((v) => v);

  if (html) props.template = { ...props.template, text: html.text.slice(1, -1) };

  return annotation(fld(e, 'function')!.text.split('.').pop()!, compact(n), args, props);
}

const typeText = (n: N | null) => (n ? compact(n).replace(TYPE_COLON, '') : '');

const decorators = (n: N) =>
  kids(n)
    .filter((k) => k.type === 'decorator')
    .map(decorator);

const visOf = (n: N): Visibility =>
  (kids(n).find((k) => k.type === 'accessibility_modifier')?.text as Visibility) ??
  (fld(n, 'name')?.type === 'private_property_identifier' ? 'private' : 'public');

const has = (n: N, w: string) => n.children.some((c) => c && !c.isNamed && c.text === w);

function params(n: N | null): Param[] {
  if (!n) return [];
  if (n.type === 'identifier') return [{ name: n.text, type: '', annotations: [] }];

  return kids(n)
    .filter((p) => PARAMETER_NODE.test(p.type))
    .map((p) => ({
      name: fld(p, 'pattern')?.text ?? '',
      type: typeText(fld(p, 'type')),
      annotations: decorators(p),
    }));
}

function fill(fn: Fn, n: N): Fn {
  const body = fld(n, 'body');

  fn.params = params(fld(n, 'parameters') ?? fld(n, 'parameter'));
  fn.ret = typeText(fld(n, 'return_type')) || undefined;
  if (ASYNC_FUNCTION.test(n.text.slice(0, 160))) fn.isAsync = true;
  fn.body = body?.text ?? '';
  const gives = given(n);

  if (gives) fn.gives = gives;
  // `remove(id, request = this.http.delete(id))` : la valeur par défaut est du code comme un autre.
  for (const p of kids(fld(n, 'parameters'))) if (fld(p, 'value')) collect(fld(p, 'value'), fn, hooks);
  collect(body, fn, hooks);

  return fn;
}

function typeParams(n: N): Record<string, string> {
  const out: Record<string, string> = dict();

  for (const p of kids(fld(n, 'type_parameters')))
    out[fld(p, 'name')?.text ?? ''] = fld(p, 'constraint')?.text.replace(EXTENDS_KEYWORD, '') ?? '';

  return out;
}

function members(t: TypeDecl, body: N | null, abstractMembers: boolean): void {
  const init = body ? emptyFn('<init>', 'constructor', body) : null;

  if (init) init.visibility = 'private';
  let pending: Annotation[] = [];

  for (const m of kids(body)) {
    if (m.type === 'decorator') {
      pending.push(decorator(m));
      continue;
    }

    const annos = [...pending, ...decorators(m)];

    pending = [];
    const name = fld(m, 'name')?.text ?? '';

    if (METHOD_NODE.test(m.type)) {
      const ctor = name === 'constructor';
      const fn = fill(emptyFn(ctor ? t.name : name, ctor ? 'constructor' : 'method', m), m);

      fn.annotations = annos;
      fn.visibility = visOf(m);
      fn.isStatic = has(m, 'static');
      // Dans une classe, une method_signature est une surcharge : l'implémentation suit.
      if (m.type === 'method_signature' && !abstractMembers) continue;
      fn.isAbstract = m.type !== 'method_definition';
      t.methods.push(fn);
      if (ctor)
        for (const p of kids(fld(m, 'parameters')))
          if (kids(p).some((k) => k.type === 'accessibility_modifier') || has(p, 'readonly'))
            t.fields.push(
              mkField(fld(p, 'pattern')!.text, typeText(fld(p, 'type')), p, {
                visibility: visOf(p),
                readonly: has(p, 'readonly'),
              }),
            );
    } else if (m.type === 'public_field_definition' || m.type === 'property_signature') {
      const v = fld(m, 'value');
      const ty = typeText(fld(m, 'type'));
      const fnType = ARROW.test(ty) && !COLLECTION_TYPE.test(ty);

      if (isFnNode(v) || (abstractMembers && fnType)) {
        const fn = isFnNode(v) ? fill(emptyFn(name, 'method', m), v!) : emptyFn(name, 'method', m);

        fn.annotations = annos;
        fn.visibility = visOf(m);
        fn.isStatic = has(m, 'static');
        fn.isAbstract = !v;
        t.methods.push(fn);
        continue;
      }

      let type =
        ty ||
        (v?.type === 'new_expression'
          ? compact(fld(v, 'constructor')) + (kids(v).find((k) => k.type === 'type_arguments')?.text ?? '')
          : injected(v));

      if (has(m, '?')) type += '?';

      t.fields.push(
        mkField(name, type, m, {
          visibility: visOf(m),
          isStatic: has(m, 'static'),
          readonly: has(m, 'readonly'),
          annotations: annos,
          value: v ? str(v) : undefined,
          init: v ? compact(v, 6000) : undefined,
        }),
      );

      if (v && init) collect(v, init, hooks);
    }
  }

  if (init && (init.calls.length || init.refs.length)) t.methods.push(init);
}

export function extractTypeScript(path: string, root: N): FileFacts {
  const f = emptyFile(path, 'typescript', root);
  const exportedNames = new Set<string>();
  const tools = { fill, arg };

  const store = (name: string, v: N | null, at: N, exported: boolean, owner?: N) => {
    const t = signalStore(name, v, path, at, root, tools, owner);

    if (t) {
      t.isExported = exported;
      f.types = f.types.filter((x) => x.name !== name);
      f.types.push(t);
    }
  };

  /** Un composant React ou un magasin Zustand remplace la fonction ou la constante qui le déclare. */
  const inReact = (name: string, v: N | null, at: N, exported: boolean): boolean => {
    const t =
      (TSX_FILE.test(path) ? component(name, v, path, at, tools) : undefined) ??
      (f.imports.some((i) => ZUSTAND_PACKAGE.test(i.source)) ? zustand(name, v, path, at, tools) : undefined);

    if (!t) return false;
    t.isExported = exported;
    f.types.push(t);

    return true;
  };

  const table = (name: string, type: string, v: N | null) => {
    if (v && isRoutes(type, v))
      (f.routes ??= dict())[name] = arg(v.type === 'satisfies_expression' ? kids(v)[0] : v);
  };

  const decl = (n: N, exported: boolean, annos: Annotation[], isDefault: boolean) => {
    switch (n.type) {
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        const t = emptyType(fld(n, 'name')?.text ?? 'default', 'class', 'typescript', path, n);

        t.isAbstract = n.type === 'abstract_class_declaration';
        t.isExported = exported;
        t.annotations = [...annos, ...decorators(n)];
        t.typeParams = typeParams(n);

        for (const h of kids(kids(n).find((k) => k.type === 'class_heritage'))) {
          if (h.type === 'extends_clause')
            t.extends = [compact(fld(h, 'value')) + (fld(h, 'type_arguments')?.text ?? '')];
          if (h.type === 'implements_clause') t.implements = kids(h).map((k) => compact(k));
        }

        members(t, fld(n, 'body'), false);
        for (const fd of t.fields)
          if (fd.isStatic && fd.value) f.constants[`${t.name}.${fd.name}`] = fd.value;
        if (isDefault) f.reexports.push({ source: '', name: t.name, local: 'default' });
        f.types.push(t);

        return true;
      }
      case 'interface_declaration': {
        const t = emptyType(fld(n, 'name')!.text, 'interface', 'typescript', path, n);

        t.isAbstract = true;
        t.isExported = exported;
        t.typeParams = typeParams(n);
        t.extends = kids(kids(n).find((k) => k.type === 'extends_type_clause')).map((k) => compact(k));
        members(t, fld(n, 'body'), true);
        f.types.push(t);

        return true;
      }
      case 'type_alias_declaration': {
        // `type UserStore = InstanceType<typeof UserStore>` : c'est le magasin.
        if (f.types.some((x) => x.name === fld(n, 'name')!.text && x.annotations[0]?.name === 'signalStore'))
          return true;
        const v = fld(n, 'value')!;
        const t = emptyType(fld(n, 'name')!.text, 'alias', 'typescript', path, n);

        t.isExported = exported;
        t.typeParams = typeParams(n);
        if (v.type === 'object_type') members(t, v, true);
        else t.fields.push(mkField('=', compact(v), n));
        f.types.push(t);

        return true;
      }
      case 'enum_declaration': {
        const t = emptyType(fld(n, 'name')!.text, 'enum', 'typescript', path, n);

        t.isExported = exported;

        for (const m of kids(fld(n, 'body'))) {
          const name = (fld(m, 'name') ?? m).text;

          t.variants.push(name);
          const v = fld(m, 'value');
          const s = v && str(v);

          if (s) f.constants[`${t.name}.${name}`] = s;
        }

        f.types.push(t);

        return true;
      }
      case 'function_declaration':
      case 'generator_function_declaration': {
        {
          const name = fld(n, 'name')?.text ?? 'default';

          if (inReact(name, n, n, exported)) {
            if (isDefault) f.reexports.push({ source: '', name, local: 'default' });

            return true;
          }
        }

        const fn = fill(emptyFn(fld(n, 'name')?.text ?? 'default', 'function', n), n);

        fn.visibility = exported ? 'public' : 'private';
        f.functions.push(fn);
        for (const r of kids(fld(n, 'body')).filter((k) => k.type === 'return_statement'))
          store(fn.name, kids(r)[0], n, exported, n);
        if (isDefault) f.reexports.push({ source: '', name: fn.name, local: 'default' });

        return true;
      }
      case 'lexical_declaration':
      case 'variable_declaration':
        for (const d of kids(n).filter((k) => k.type === 'variable_declarator')) {
          const v = fld(d, 'value');
          const name = fld(d, 'name')!.text;

          if (exported) exportedNames.add(name);
          store(name, v, d, exported);
          if (inReact(name, v, d, exported)) continue;
          table(name, typeText(fld(d, 'type')), v);

          if (isFnNode(v)) {
            const fn = fill(emptyFn(name, 'function', d), v!);

            fn.visibility = exported ? 'public' : 'private';
            f.functions.push(fn);
            store(name, fld(v!, 'body'), d, exported, v!);
            continue;
          }

          collect(d, f.top, hooks);
          let o = v;

          while (o && TYPE_ASSERTION.test(o.type)) o = kids(o)[0] ?? null;
          const s = o && str(o);

          if (s) f.constants[name] = s;

          // const TOPICS = { created: 'orders.created' } : chaque entrée devient une constante qualifiée.
          const addProps = (a: Arg, prefix: string) => {
            for (const [k, p] of Object.entries(a.props ?? {})) {
              const s = p.str ?? p.gives;

              if (s) f.constants[`${prefix}.${k}`] = s;
              if (p.props) addProps(p, `${prefix}.${k}`);
            }
          };

          const said =
            typeText(fld(d, 'type')) || (v?.type === 'satisfies_expression' ? compact(kids(v)[1]) : '');

          // Au-delà, ce sont des données, pas du code.
          if (o && OBJECT_OR_ARRAY.test(o.type) && o.text.length < 40_000)
            (f.objects ??= dict())[name] = { type: said, value: arg(o), line: line(d) };
          if (o?.type === 'object') addProps(arg(o), name);
          if (o?.type === 'call_expression' && fld(o, 'function')?.text === 'Object.freeze')
            addProps(arg(kids(fld(o, 'arguments'))[0]), name);
          const ty = typeText(fld(d, 'type'));

          f.statics.push(
            mkField(name, ty || (v?.type === 'new_expression' ? compact(fld(v, 'constructor')) : ''), d, {
              visibility: exported ? 'public' : 'private',
              isStatic: true,
              readonly: true,
              init: v ? compact(v) : undefined,
            }),
          );
        }

        return true;
    }

    return false;
  };

  for (const n of kids(root)) {
    if (n.type === 'import_statement') {
      const src = fld(n, 'source')?.text.slice(1, -1) ?? '';
      const clause = kids(n).find((k) => k.type === 'import_clause');

      if (!clause) f.imports.push({ source: src, name: '', local: '' });

      for (const c of kids(clause)) {
        if (c.type === 'identifier') f.imports.push({ source: src, name: 'default', local: c.text });
        else if (c.type === 'namespace_import')
          f.imports.push({ source: src, name: '*', local: kids(c)[0].text });
        else
          for (const s of kids(c))
            f.imports.push({
              source: src,
              name: fld(s, 'name')!.text,
              local: (fld(s, 'alias') ?? fld(s, 'name'))!.text,
            });
      }
    } else if (n.type === 'export_statement') {
      const src = fld(n, 'source')?.text.slice(1, -1);
      const d = fld(n, 'declaration');
      const isDefault = has(n, 'default');

      if (src !== undefined) {
        const clause = kids(n).find((k) => k.type === 'export_clause');

        if (!clause) f.reexports.push({ source: src, name: '*', local: '*' });
        for (const s of kids(clause))
          f.reexports.push({
            source: src,
            name: fld(s, 'name')!.text,
            local: (fld(s, 'alias') ?? fld(s, 'name'))!.text,
          });
      } else if (d) {
        if (!decl(d, true, decorators(n), isDefault)) collect(d, f.top, hooks);
      } else {
        const v = fld(n, 'value');

        if (v?.type === 'identifier') f.reexports.push({ source: '', name: v.text, local: 'default' });
        else if (v && inReact('default', v, n, true))
          f.reexports.push({ source: '', name: 'default', local: 'default' });
        else if (v) {
          table('default', '', v);
          collect(v, f.top, hooks);
        }

        for (const s of kids(kids(n).find((k) => k.type === 'export_clause'))) {
          const name = fld(s, 'name')!.text;

          exportedNames.add(name);
          f.reexports.push({ source: '', name, local: (fld(s, 'alias') ?? fld(s, 'name'))!.text });
        }
      }
    } else if (!decl(n, false, [], false)) collect(n, f.top, hooks);
  }

  if (f.imports.some((i) => ROUTER_PACKAGE.test(i.source)))
    for (const c of root.descendantsOfType(['call_expression', 'jsx_element'])) {
      if (!c) continue;

      const name =
        c.type === 'call_expression' ? (fld(c, 'function')?.text.replace(TYPE_ARGUMENTS, '') ?? '') : '';

      const r = c.type === 'jsx_element' ? routesIn(c, tools) : routesOf(c, name, tools);

      if (!r) continue;

      const owner =
        c.parent?.type === 'variable_declarator'
          ? fld(c.parent, 'name')!.text
          : `routes@${c.startPosition.row + 1}`;

      (f.routes ??= dict())[owner] = { ...r, text: 'react' };
    }

  for (const t of f.types) if (exportedNames.has(t.name)) t.isExported = true;

  return f;
}
