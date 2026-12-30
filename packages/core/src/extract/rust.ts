import { CLOSING, OPENING } from '../text.ts';
import type { Annotation, Arg, FileFacts, Fn, Param, Str, TypeDecl, Visibility } from '../model.ts';
import {
  annotation,
  collect,
  compact,
  dict,
  eachFlow,
  emptyFile,
  emptyFn,
  emptyType,
  endLine,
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

const MAX_CALLEE = 80;
/** `async` se lit au début de la fonction. */
const SIGNATURE_START = 200;

const RAW_STRING_QUOTES = /^b?r#*"|"#*$/g;
const STRING_QUOTES = /^[bc]?"|"$/g;
const STRING_LITERAL_NODE = /string_literal$/;
const NAMED_FORMAT_ARGUMENT = /^(\w+)\s*=(?!=)\s*([\s\S]+)$/;
const PLAIN_STRING = /^"[^"]*"$/;
const LEADING_REFERENCE = /^&/;
const FORMAT_PLACEHOLDER = /\{([\w]*)(?::[^}]*)?\}/g;
const DIGITS = /^\d+$/;

const TRANSPARENT_METHOD =
  /^(to_string|to_owned|into|as_str|as_ref|clone|expect|unwrap|as_deref|borrow|unwrap_or_default)$/;

const UNWRAP_OR_METHOD = /^unwrap_or(_else)?$/;
const ENV_VAR_FUNCTION = /(^|::)var$/;
const STRING_CONSTRUCTOR = /^(String::from|Some|Ok|Url::parse|Uri::from_static)$/;
const STRING_OR_IDENTIFIER_NODE = /string_literal|identifier/;
const ITERATOR_CALL = /iter(_mut)?\(/;
const TURBOFISH = /::<.*$/;
const MACRO_CONSTRUCTOR_CALL = /\b([A-Z]\w*)\s*::\s*(new|default)\s*\(/g;
const MACRO_METHOD_CALL = /\b((?:self\.)?\w+)\.(\w+)\s*\(/g;
const BORROW_PREFIX = /^&(mut )?/;
const LOWERCASE_START = /^[a-z_]/;
const SELF_FIELD = /^self\.(\w+)$/;
const TYPE_COLON = /^:\s*/;
const ASYNC_FUNCTION = /^[^({]*\basync\b[^({]*\bfn\b/;
const TYPE_WORD = /\b[A-Z]\w*\b/g;
const PATH_NODE = /identifier|self|crate|super/;
const ATTRIBUTE_NODE = /attribute/;
const COMMENT_NODE = /comment$/;
const TEST_ATTRIBUTE = /\(\s*test\s*\)/;
const FUNCTION_NODE = /^function_/;
const STATIC_MACRO = /^(lazy_static|thread_local)$/;
const STATIC_DECLARATION = /static\s+(?:ref\s+)?(\w+)\s*:\s*([^=]+?)\s*=/g;

const litText = (n: N) =>
  n.type === 'raw_string_literal' ? n.text.replace(RAW_STRING_QUOTES, '') : n.text.replace(STRING_QUOTES, '');

/** format!("{}/x/{id}", base) → base + "/x/" + id */
function format(tree: N | undefined): Str | undefined {
  const k = kids(tree);
  const f = k[0];

  if (!f || !STRING_LITERAL_NODE.test(f.type)) return undefined;
  // Les arguments d'une macro ne sont pas parsés : on découpe le texte aux virgules de premier niveau.
  const rest: string[] = [];
  let depth = 0;
  let cur = '';

  for (const ch of tree!.text.slice(f.endIndex - tree!.startIndex, -1)) {
    if (OPENING.includes(ch)) depth++;
    if (CLOSING.includes(ch)) depth--;
    if (ch === ',' && !depth) {
      rest.push(cur);
      cur = '';
    } else cur += ch;
  }

  rest.push(cur);
  const named: Record<string, string> = dict();
  const pos: string[] = [];

  for (const r of rest.map((x) => x.trim()).filter(Boolean)) {
    const m = NAMED_FORMAT_ARGUMENT.exec(r);

    if (m) named[m[1]] = m[2];
    else pos.push(r);
  }

  const toStr = (t: string): Str =>
    PLAIN_STRING.test(t) ? lit(t.slice(1, -1)) : [{ reference: t.replace(LEADING_REFERENCE, '') }];

  const out: Str = [];
  let last = 0;
  let next = 0;
  const s = litText(f);

  for (const m of s.matchAll(FORMAT_PLACEHOLDER)) {
    out.push({ literal: s.slice(last, m.index) });
    const id = m[1];

    if (!id) out.push(...toStr(pos[next++] ?? '?'));
    else if (DIGITS.test(id)) out.push(...toStr(pos[Number(id)] ?? '?'));
    else out.push(...toStr(named[id] ?? id));
    last = m.index + m[0].length;
  }

  out.push({ literal: s.slice(last) });

  return out;
}

function str(n: N): Str | undefined {
  switch (n.type) {
    case 'string_literal':
    case 'raw_string_literal':
      return lit(litText(n));
    case 'identifier':
    case 'scoped_identifier':
    case 'field_expression':
      return [{ reference: n.text }];
    case 'reference_expression':
    case 'parenthesized_expression':
    case 'try_expression':
    case 'await_expression': {
      const k = kids(n).filter((x) => x.type !== 'mutable_specifier');

      return k[0] && str(k[0]);
    }
    case 'macro_invocation':
      return fld(n, 'macro')?.text === 'format'
        ? format(kids(n).find((k) => k.type === 'token_tree'))
        : undefined;
    case 'call_expression':
      return callText(n);
  }

  return undefined;
}

function callText(n: N): Str | undefined {
  const callee = fld(n, 'function')!;
  const args = kids(fld(n, 'arguments'));

  if (callee.type === 'field_expression') {
    const m = fld(callee, 'field')!.text;
    const obj = fld(callee, 'value')!;

    if (TRANSPARENT_METHOD.test(m)) return str(obj);

    if (UNWRAP_OR_METHOD.test(m) && args[0]) {
      const o = str(obj);
      const d = args[0].type === 'closure_expression' ? fld(args[0], 'body')! : args[0];

      return o && o.length === 1 && 'reference' in o[0]
        ? [{ reference: o[0].reference, fallback: str(d) }]
        : o;
    }

    return [{ reference: `${m}()` }];
  }

  if (ENV_VAR_FUNCTION.test(callee.text) && args[0]) return [{ reference: litText(args[0]) }];
  if (STRING_CONSTRUCTOR.test(callee.text) && args[0]) return str(args[0]);

  return [{ reference: `${callee.text}()` }];
}

function arg(n: N): Arg {
  const a: Arg = { text: compact(n), string: str(n), start: n.startIndex, end: n.endIndex };
  const inner = n.type === 'reference_expression' ? kids(n).find((k) => k.type !== 'mutable_specifier') : n;

  if (inner?.type === 'array_expression') a.items = kids(inner).map(arg);
  if (inner?.type === 'macro_invocation' && fld(inner, 'macro')?.text === 'vec')
    a.items = kids(kids(inner).find((k) => k.type === 'token_tree'))
      .filter((k) => STRING_OR_IDENTIFIER_NODE.test(k.type))
      .map(arg);

  return a;
}

const hooks: BodyHooks = {
  evaluate: str,
  visit(n, fn) {
    switch (n.type) {
      case 'call_expression':
        visitCall(n, fn);

        break;
      case 'struct_expression':
        fn.calls.push(mkCall(n, compact(fld(n, 'name')).replace(TURBOFISH, ''), undefined, [], true));
        break;
      case 'macro_invocation':
        visitMacro(n, fn);
        break;
      case 'for_expression':
        fn.loops.push({
          over: compact(fld(n, 'value')).replace(BORROW_PREFIX, ''),
          variables: identsIn(fld(n, 'pattern')!),
        });

        break;
      case 'let_declaration': {
        const v = fld(n, 'value');
        const p = fld(n, 'pattern');
        const id = p && identsIn(p);

        if (v && id?.length === 1) fn.locals[id[0]] = mkLocal(v, hooks, fld(n, 'type'));
        break;
      }
      // `if let Some(next) = &self.next` : `next` désigne le champ.
      case 'let_condition': {
        const v = fld(n, 'value');
        const p = fld(n, 'pattern');

        if (v && p)
          for (const id of identsIn(p)) if (LOWERCASE_START.test(id)) fn.locals[id] ??= mkLocal(v, hooks);
        break;
      }
      case 'match_expression':
        visitMatch(n, fn);

        break;
      case 'assignment_expression':
        visitAssignment(n, fn);
        break;
    }
  },
};

function visitMacro(n: N, fn: Fn): void {
  // tree-sitter ne parse pas l'intérieur des macros : on y repêche au moins les constructions de types.
  const t = kids(n).find((k) => k.type === 'token_tree');

  for (const m of (t?.text ?? '').matchAll(MACRO_CONSTRUCTOR_CALL)) fn.calls.push(mkCall(n, m[2], m[1], []));
  for (const m of (t?.text ?? '').matchAll(MACRO_METHOD_CALL)) fn.calls.push(mkCall(n, m[2], m[1], []));
}

function visitAssignment(n: N, fn: Fn): void {
  const f = SELF_FIELD.exec(fld(n, 'left')!.text)?.[1];
  const r = fld(n, 'right')!;

  if (f) fn.assigns.push({ field: f, value: compact(r), start: r.startIndex, end: r.endIndex });
}

function visitCall(n: N, fn: Fn): void {
  let callee = fld(n, 'function')!;

  if (callee.type === 'generic_function') callee = fld(callee, 'function')!;
  const args = kids(fld(n, 'arguments'));
  let name = compact(callee, MAX_CALLEE);
  let recv: string | undefined;

  if (callee.type === 'field_expression')
    [recv, name] = [compact(fld(callee, 'value')), fld(callee, 'field')!.text];
  else if (callee.type === 'scoped_identifier')
    [recv, name] = [compact(fld(callee, 'path')), fld(callee, 'name')!.text];
  fn.calls.push(mkCall(n, name, recv, args.map(arg)));

  if (recv && LOOP_CALLS.has(name))
    for (const a of args)
      if (a.type === 'closure_expression') {
        const vars = fld(a, 'parameters') ? identsIn(fld(a, 'parameters')!) : [];

        fn.loops.push({ over: recv, variables: vars });
        if (name === 'for_each' || ITERATOR_CALL.test(recv)) fn.flows.push(eachFlow(a, recv, vars));
      }
}

function visitMatch(n: N, fn: Fn): void {
  const v = fld(n, 'value');

  for (const arm of kids(fld(n, 'body'))) {
    const p = fld(arm, 'pattern');

    if (v && p)
      for (const id of identsIn(p))
        if (LOWERCASE_START.test(id)) fn.locals[id] ??= { ...mkLocal(v, hooks), string: undefined };
  }
}

const visOf = (n: N): Visibility => {
  const v = kids(n).find((k) => k.type === 'visibility_modifier')?.text;

  return !v ? 'private' : v === 'pub' ? 'public' : 'package';
};

function attribute(n: N): Annotation {
  const a = kids(n)[0];
  const tree = kids(a).find((k) => k.type === 'token_tree');

  const args = kids(tree)
    .filter((k) => STRING_OR_IDENTIFIER_NODE.test(k.type))
    .map(arg);

  return annotation(kids(a)[0]?.text.split('::').pop() ?? '', compact(n), args);
}

function typeParams(n: N): Record<string, string> {
  const out: Record<string, string> = dict();

  for (const p of kids(fld(n, 'type_parameters')))
    if (p.type === 'type_parameter')
      out[fld(p, 'name')?.text ?? ''] = fld(p, 'bounds')?.text.replace(TYPE_COLON, '') ?? '';

  for (const w of kids(kids(n).find((k) => k.type === 'where_clause'))) {
    const l = fld(w, 'left')?.text;

    if (l) out[l] = [out[l], fld(w, 'bounds')?.text.replace(TYPE_COLON, '')].filter(Boolean).join(' + ');
  }

  return out;
}

function func(n: N, kind: Fn['kind'], annos: Annotation[]): Fn {
  const fn = emptyFn(fld(n, 'name')!.text, kind, n);
  const body = fld(n, 'body');
  const ps = kids(fld(n, 'parameters'));
  const hasSelf = ps.some((p) => p.type === 'self_parameter');

  fn.parameters = ps
    .filter((p) => p.type === 'parameter')
    .map((p): Param => ({
      name: compact(fld(p, 'pattern')),
      type: compact(fld(p, 'type')),
      annotations: [],
    }));

  const ret = fld(n, 'return_type');

  fn.returnType = ret ? compact(ret) : undefined;
  if (ASYNC_FUNCTION.test(n.text.slice(0, SIGNATURE_START))) fn.isAsync = true;
  fn.annotations = annos;
  fn.visibility = visOf(n);
  fn.isStatic = kind === 'method' && !hasSelf;
  fn.isAbstract = kind === 'method' && !body;
  fn.body = body?.text ?? '';
  // Remplace les paramètres génériques par leurs bornes : `s: S` où S: Strategy devient `s: Strategy`.
  const tp = typeParams(n);

  for (const p of fn.parameters) p.type = p.type.replace(TYPE_WORD, (x) => tp[x] || x);
  collect(body, fn, hooks);

  return fn;
}

function useTree(n: N, prefix: string, out: FileFacts['imports']): void {
  const join = (p: string, s: string) => (p ? `${p}::${s}` : s);

  const push = (full: string, alias?: string) => {
    const parts = full.split('::');
    const name = parts.pop()!;

    if (name === 'self') return push(parts.join('::'), alias);
    out.push({ source: parts.join('::'), name, local: alias ?? name });
  };

  switch (n.type) {
    case 'use_list':
      return kids(n).forEach((k) => useTree(k, prefix, out));
    case 'scoped_use_list':
      return kids(fld(n, 'list')).forEach((k) =>
        useTree(k, fld(n, 'path') ? join(prefix, fld(n, 'path')!.text) : prefix, out),
      );
    case 'use_as_clause':
      return push(join(prefix, fld(n, 'path')!.text), fld(n, 'alias')!.text);
    case 'use_wildcard':
      out.push({ source: join(prefix, kids(n)[0]?.text ?? ''), name: '*', local: '*' });

      return;
    default:
      if (PATH_NODE.test(n.type)) push(join(prefix, n.text));
  }
}

export function extractRust(path: string, root: N): FileFacts {
  return new RustFile(path, root).run();
}

class RustFile {
  private readonly path: string;
  private readonly root: N;
  private readonly file: FileFacts;

  constructor(path: string, root: N) {
    this.path = path;
    this.root = root;
    this.file = emptyFile(this.path, 'rust', this.root);
  }

  run(): FileFacts {
    this.items(kids(this.root), '');

    this.file.top.endLine = endLine(this.root);

    this.file.top.line = line(this.root);

    return this.file;
  }

  private fields(t: TypeDecl, body: N | null): void {
    if (body?.type === 'field_declaration_list')
      for (const d of kids(body).filter((k) => k.type === 'field_declaration'))
        t.fields.push(mkField(fld(d, 'name')!.text, compact(fld(d, 'type')), d, { visibility: visOf(d) }));
    else if (body?.type === 'ordered_field_declaration_list')
      kids(body)
        .filter((k) => k.type !== 'visibility_modifier' && !ATTRIBUTE_NODE.test(k.type))
        .forEach((k, i) => t.fields.push(mkField(String(i), compact(k), k, { visibility: 'private' })));
  }

  private items(nodes: N[], inMod: string): void {
    let pending: Annotation[] = [];

    for (const n of nodes) {
      if (n.type === 'attribute_item') {
        pending.push(attribute(n));
        continue;
      }

      if (COMMENT_NODE.test(n.type)) continue;
      const annos = pending;

      pending = [];

      const isTest = annos.some(
        (a) => (a.name === 'cfg' && TEST_ATTRIBUTE.test(a.text)) || a.name === 'test',
      );

      if (isTest) continue;

      const mk = (kind: TypeDecl['kind']) => {
        const t = emptyType(fld(n, 'name')!.text, kind, 'rust', this.path, n);

        if (inMod) t.id = `${this.path}#${inMod}::${t.name}`;
        t.annotations = annos;
        t.isExported = visOf(n) !== 'private';
        t.typeParams = typeParams(n);
        this.file.types.push(t);

        return t;
      };

      this.readItem(n, mk, annos, inMod);
    }
  }

  private readItem(n: N, mk: (kind: TypeDecl['kind']) => TypeDecl, annos: Annotation[], inMod: string): void {
    switch (n.type) {
      case 'use_declaration':
        this.readUse(n);
        break;
      case 'struct_item':
        this.fields(mk('struct'), fld(n, 'body'));
        break;
      case 'enum_item':
        readEnum(mk, n);

        break;
      case 'type_item':
        mk('alias').fields.push(mkField('=', compact(fld(n, 'type')), n));
        break;
      case 'trait_item':
        readTrait(mk, n);

        break;
      case 'impl_item':
        this.readImpl(n);

        break;
      case 'function_item':
        this.file.functions.push(func(n, 'function', annos));
        break;
      case 'const_item':
      case 'static_item':
        this.readConstant(n);

        break;
      case 'expression_statement':
      case 'macro_invocation':
        this.readMacro(n);

        break;
      case 'mod_item':
        if (fld(n, 'body'))
          this.items(
            kids(fld(n, 'body')),
            inMod ? `${inMod}::${fld(n, 'name')!.text}` : fld(n, 'name')!.text,
          );
        break;
    }
  }

  private readUse(n: N): void {
    const a = fld(n, 'argument')!;

    useTree(a, '', this.file.imports);
    if (visOf(n) !== 'private') useTree(a, '', this.file.reexports);
  }

  private readImpl(n: N): void {
    const trait = fld(n, 'trait');
    const methods: Fn[] = [];
    let mAnnos: Annotation[] = [];

    for (const m of kids(fld(n, 'body'))) {
      if (m.type === 'attribute_item') mAnnos.push(attribute(m));
      else if (m.type === 'function_item') {
        const fn = func(m, 'method', mAnnos);

        if (trait) fn.visibility = 'public';
        methods.push(fn);
        mAnnos = [];
      } else if (m.type === 'const_item' && fld(m, 'value')) {
        const s = str(fld(m, 'value')!);

        if (s) this.file.constants[fld(m, 'name')!.text] = s;
      }
    }

    this.file.impls.push({
      type: compact(fld(n, 'type')),
      trait: trait ? compact(trait) : undefined,
      typeParams: typeParams(n),
      methods,
    });
  }

  private readMacro(n: N): void {
    const m = n.type === 'macro_invocation' ? n : kids(n)[0];

    if (m?.type !== 'macro_invocation') return;
    const body = kids(m).find((k) => k.type === 'token_tree')?.text ?? '';

    if (STATIC_MACRO.test(fld(m, 'macro')!.text.split('::').pop()!))
      for (const x of body.matchAll(STATIC_DECLARATION))
        this.file.statics.push(mkField(x[1], `Lazy<${x[2]}>`, m, { isStatic: true, readonly: true }));
  }

  private readConstant(n: N): void {
    const v = fld(n, 'value');
    const name = fld(n, 'name')!.text;
    const s = v && str(v);

    if (s) this.file.constants[name] = s;

    this.file.statics.push(
      mkField(name, compact(fld(n, 'type')), n, {
        isStatic: true,
        readonly: n.type === 'const_item',
        visibility: visOf(n),
        initializer: v ? compact(v) : undefined,
      }),
    );
  }
}

function readTrait(mk: (kind: TypeDecl['kind']) => TypeDecl, n: N): void {
  const t = mk('trait');

  t.isAbstract = true;

  t.extends = kids(fld(n, 'bounds'))
    .filter((k) => k.type !== 'lifetime')
    .map((k) => compact(k));

  let mAnnos: Annotation[] = [];

  for (const m of kids(fld(n, 'body'))) {
    if (m.type === 'attribute_item') mAnnos.push(attribute(m));
    else if (FUNCTION_NODE.test(m.type)) {
      const fn = func(m, 'method', mAnnos);

      fn.visibility = 'public';
      t.methods.push(fn);
      mAnnos = [];
    }
  }
}

function readEnum(mk: (kind: TypeDecl['kind']) => TypeDecl, n: N): void {
  const t = mk('enum');

  for (const v of kids(fld(n, 'body')).filter((k) => k.type === 'enum_variant')) {
    const vn = fld(v, 'name')!.text;

    t.variants.push(vn);
    const b = fld(v, 'body');

    if (b) t.fields.push(mkField(vn, compact(b), v));
  }
}
