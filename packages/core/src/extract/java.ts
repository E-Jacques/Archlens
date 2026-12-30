import type { Annotation, Arg, FileFacts, Fn, Param, Str, TypeDecl, TypeKind, Visibility } from '../model.ts';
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

const TEXT_BLOCK = '"""';

const FORMAT_SPECIFIER = /%[-\d.]*[a-zA-Z]/;
const URI_TYPE = /^(URI|URL|String)$/;
const COLLECTION_FACTORY = /^(of|asList|singletonList|singleton)$/;
const ANNOTATION_NODE = /annotation$/;
const STREAM_CALL = /stream\(/i;
const TYPE_ARGUMENTS = /<[\s\S]*$/;
const THIS_FIELD = /^this\.(\w+)$/;
const EXTENDS_KEYWORD = /^extends\s+/;
const METHOD_DECLARATION = /^(method|constructor|compact_constructor)_declaration$/;
const IDENTIFIER_NODE = /identifier$/;

function str(n: N): Str | undefined {
  switch (n.type) {
    case 'string_literal': {
      const t = n.text;

      return lit(
        t.startsWith('"""') ? t.slice(TEXT_BLOCK.length, -TEXT_BLOCK.length).trim() : t.slice(1, -1),
      );
    }
    case 'identifier':
    case 'field_access':
      return [{ reference: n.text }];
    case 'parenthesized_expression':
    case 'cast_expression': {
      const k = kids(n);

      return k.length ? str(k[k.length - 1]) : undefined;
    }
    case 'binary_expression': {
      if (fld(n, 'operator')?.text !== '+') return undefined;
      const l = str(fld(n, 'left')!);
      const r = str(fld(n, 'right')!);

      return l || r ? [...(l ?? [{ reference: '?' }]), ...(r ?? [{ reference: '?' }])] : undefined;
    }
    case 'method_invocation':
      return callText(n);
    case 'object_creation_expression': {
      if (!URI_TYPE.test(fld(n, 'type')?.text ?? '')) return undefined;
      const a = kids(fld(n, 'arguments'))[0];

      return a && str(a);
    }
  }

  return undefined;
}

function callText(n: N): Str | undefined {
  const name = fld(n, 'name')?.text ?? '';
  const obj = fld(n, 'object');
  const args = kids(fld(n, 'arguments'));

  if (name === 'create' && obj?.text === 'URI' && args[0]) return str(args[0]);
  const fmt = name === 'format' && obj?.text === 'String' ? args[0] : name === 'formatted' ? obj : null;

  if (fmt) {
    const f = str(fmt);
    const rest = name === 'format' ? args.slice(1) : args;

    if (f?.length === 1 && 'literal' in f[0]) {
      const out: Str = [];

      f[0].literal.split(FORMAT_SPECIFIER).forEach((s, i) => {
        if (i) out.push(...((rest[i - 1] && str(rest[i - 1])) || [{ reference: 'arg' }]));
        out.push({ literal: s });
      });

      return out;
    }
  }

  return [{ reference: `${name}()` }];
}

function arg(n: N): Arg {
  const a: Arg = { text: compact(n), string: str(n), start: n.startIndex, end: n.endIndex };

  if (n.type === 'element_value_array_initializer' || n.type === 'array_initializer')
    a.items = kids(n).map(arg);
  if (n.type === 'method_invocation' && COLLECTION_FACTORY.test(fld(n, 'name')?.text ?? ''))
    a.items = kids(fld(n, 'arguments')).map(arg);
  if (n.type === 'array_creation_expression') a.items = kids(fld(n, 'value')).map(arg);

  return a;
}

function anno(n: N): Annotation {
  const name = (fld(n, 'name')?.text ?? '').split('.').pop()!;
  const props: Record<string, Arg> = dict();
  const args: Arg[] = [];

  for (const k of kids(fld(n, 'arguments'))) {
    if (k.type === 'element_value_pair') props[fld(k, 'key')!.text] = arg(fld(k, 'value')!);
    else args.push(arg(k));
  }

  if (args[0]) props.value ??= args[0];

  return annotation(name, compact(n), args, props);
}

interface Mods {
  visibility: Visibility;
  words: Set<string>;
  annotations: Annotation[];
}

function mods(n: N): Mods {
  const m = kids(n).find((k) => k.type === 'modifiers');

  const annos = kids(m)
    .filter((k) => ANNOTATION_NODE.test(k.type))
    .map(anno);

  const words = new Set<string>();

  for (const c of m?.children ?? []) if (c && !c.isNamed) words.add(c.text);

  const vis: Visibility = words.has('public')
    ? 'public'
    : words.has('private')
      ? 'private'
      : words.has('protected')
        ? 'protected'
        : 'package';

  return { visibility: vis, words, annotations: annos };
}

const hooks: BodyHooks = {
  evaluate: str,
  visit(n, fn) {
    switch (n.type) {
      case 'method_invocation':
        visitCall(n, fn);

        break;
      case 'method_reference': {
        const [a, b] = kids(n);

        if (a) fn.calls.push(mkCall(n, b?.text ?? 'new', a.text, []));
        break;
      }
      case 'object_creation_expression':
        fn.calls.push(
          mkCall(
            n,
            (fld(n, 'type')?.text ?? '').replace(TYPE_ARGUMENTS, ''),
            undefined,
            kids(fld(n, 'arguments')).map(arg),
            true,
          ),
        );

        break;
      case 'explicit_constructor_invocation':
        fn.calls.push(
          mkCall(n, fld(n, 'constructor')?.text ?? 'super', undefined, kids(fld(n, 'arguments')).map(arg)),
        );

        break;
      case 'enhanced_for_statement':
        fn.loops.push({ over: compact(fld(n, 'value')), variables: [fld(n, 'name')?.text ?? ''] });
        break;
      case 'variable_declarator':
        visitVariable(n, fn);
        break;
      case 'assignment_expression':
        visitAssignment(n, fn);
        break;
    }
  },
};

function visitVariable(n: N, fn: Fn): void {
  const v = fld(n, 'value');
  const name = fld(n, 'name')?.text;

  if (v && name)
    fn.locals[name] = mkLocal(
      v,
      hooks,
      n.parent && fld(n.parent, 'type')?.text !== 'var' ? fld(n.parent, 'type') : null,
    );
}

function visitAssignment(n: N, fn: Fn): void {
  const l = fld(n, 'left')!;
  const r = fld(n, 'right')!;
  const f = l.type === 'identifier' ? l.text : THIS_FIELD.exec(l.text)?.[1];

  if (f) fn.assigns.push({ field: f, value: compact(r), start: r.startIndex, end: r.endIndex });
}

function visitCall(n: N, fn: Fn): void {
  const name = fld(n, 'name')?.text ?? '';
  const obj = fld(n, 'object');
  const args = kids(fld(n, 'arguments'));

  fn.calls.push(mkCall(n, name, obj ? compact(obj) : undefined, args.map(arg)));
  // `Optional.map` n'est pas une boucle.
  const each = !!obj && (name === 'forEach' || STREAM_CALL.test(obj.text));

  if (obj && LOOP_CALLS.has(name))
    for (const a of args) {
      if (a.type === 'lambda_expression') {
        const p = fld(a, 'parameters');

        const vars = !p
          ? []
          : p.type === 'identifier'
            ? [p.text]
            : kids(p).map((x) => fld(x, 'name')?.text ?? x.text);

        fn.loops.push({ over: compact(obj), variables: vars });
        if (each) fn.flows.push(eachFlow(a, compact(obj), vars));
      } else if (a.type === 'method_reference') {
        fn.loops.push({ over: compact(obj), variables: [kids(a)[0]?.text ?? ''] });
        if (each) fn.flows.push(eachFlow(a, compact(obj), []));
      }
    }
}

function params(n: N | null): Param[] {
  return kids(n).flatMap((p) => {
    if (p.type === 'formal_parameter')
      return [
        { name: fld(p, 'name')?.text ?? '', type: compact(fld(p, 'type')), annotations: mods(p).annotations },
      ];

    if (p.type === 'spread_parameter') {
      const k = kids(p).filter((x) => x.type !== 'modifiers');

      return [
        { name: fld(k[1], 'name')?.text ?? '', type: `${k[0].text}[]`, annotations: mods(p).annotations },
      ];
    }

    return [];
  });
}

function typeParams(n: N): Record<string, string> {
  const out: Record<string, string> = dict();

  for (const p of kids(fld(n, 'type_parameters'))) {
    const k = kids(p);

    out[k[0]?.text ?? ''] = k.find((x) => x.type === 'type_bound')?.text.replace(EXTENDS_KEYWORD, '') ?? '';
  }

  return out;
}

const KINDS: Record<string, TypeKind> = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  record_declaration: 'record',
};

export function extractJava(path: string, root: N): FileFacts {
  return new JavaFile(path, root).run();
}

interface ReadMemberInput {
  node: N;
  outer: string;
  name: string;
  member: (c: N) => void;
  type: TypeDecl;
  initializer: Fn;
  kind: TypeKind;
}

class JavaFile {
  private readonly path: string;
  private readonly root: N;
  private readonly file: FileFacts;

  constructor(path: string, root: N) {
    this.path = path;
    this.root = root;
    this.file = emptyFile(this.path, 'java', this.root);
  }

  run(): FileFacts {
    for (const n of kids(this.root)) {
      if (n.type === 'package_declaration')
        this.file.packageName = kids(n).find((k) => IDENTIFIER_NODE.test(k.type))?.text;
      else if (n.type === 'import_declaration') {
        const full = kids(n).find((k) => IDENTIFIER_NODE.test(k.type))!.text;
        const wildcard = kids(n).some((k) => k.type === 'asterisk');
        const i = full.lastIndexOf('.');

        if (wildcard) this.file.imports.push({ source: full, name: '*', local: '*' });
        else
          this.file.imports.push({
            source: full.slice(0, i),
            name: full.slice(i + 1),
            local: full.slice(i + 1),
          });
      } else if (KINDS[n.type]) this.visitType(n, '');
    }

    this.file.types.sort((a, b) => a.line - b.line);

    return this.file;
  }

  private visitType(n: N, outer: string): void {
    const kind = KINDS[n.type];
    const name = fld(n, 'name')!.text;
    const t: TypeDecl = emptyType(name, kind, 'java', this.path, n);

    if (outer) t.id = `${this.path}#${outer}.${name}`;
    const m = mods(n);

    t.annotations = m.annotations;
    t.isAbstract = m.words.has('abstract') || kind === 'interface';
    t.isExported = m.visibility === 'public';
    t.typeParams = typeParams(n);
    const sup = fld(n, 'superclass');

    if (sup) t.extends = kids(sup).map((k) => compact(k));

    const itf = kids(fld(n, 'interfaces'))
      .flatMap(kids)
      .map((k) => compact(k));

    t.implements = itf;
    const ext = kids(n).find((k) => k.type === 'extends_interfaces');

    if (ext)
      t.extends = kids(ext)
        .flatMap(kids)
        .map((k) => compact(k));
    if (kind === 'record')
      for (const p of params(fld(n, 'parameters')))
        t.fields.push(
          mkField(p.name, p.type, n, { visibility: 'private', readonly: true, annotations: p.annotations }),
        );

    const init = emptyFn('<init>', 'constructor', n);

    init.visibility = 'private';

    const member = (c: N) => {
      return this.readMember({ node: c, outer, name, member, type: t, initializer: init, kind });
    };

    kids(fld(n, 'body')).forEach(member);
    if (init.calls.length || init.references.length) t.methods.push(init);
    this.file.types.push(t);
  }

  private readMember({
    node: c,
    outer,
    name,
    member,
    type: t,
    initializer: init,
    kind,
  }: ReadMemberInput): void {
    if (KINDS[c.type]) return this.visitType(c, outer ? `${outer}.${name}` : name);
    if (c.type === 'enum_body_declarations') return kids(c).forEach(member);

    if (c.type === 'enum_constant') {
      t.variants.push(fld(c, 'name')!.text);
      collect(fld(c, 'body'), init, hooks);

      return;
    }

    if (c.type === 'static_initializer') return collect(c, init, hooks);

    if (c.type === 'field_declaration' || c.type === 'constant_declaration') {
      this.readFields(c, t, init);

      return;
    }

    if (METHOD_DECLARATION.test(c.type)) {
      readMethod(c, name, kind, t);
    }
  }

  private readFields(c: N, t: TypeDecl, init: Fn): void {
    const fm = mods(c);
    const constant = c.type === 'constant_declaration';

    for (const d of kids(c).filter((k) => k.type === 'variable_declarator')) {
      const v = fld(d, 'value');

      const fd = mkField(fld(d, 'name')!.text, compact(fld(c, 'type')), d, {
        visibility: constant ? 'public' : fm.visibility,
        isStatic: constant || fm.words.has('static'),
        readonly: constant || fm.words.has('final'),
        annotations: fm.annotations,
        value: v ? str(v) : undefined,
        initializer: v ? compact(v) : undefined,
      });

      t.fields.push(fd);
      if (v) collect(v, init, hooks);
      if (fd.value && fd.isStatic) this.file.constants[fd.name] ??= fd.value;
    }
  }
}

function readMethod(c: N, name: string, kind: string, t: TypeDecl): void {
  const mm = mods(c);
  const ctor = c.type !== 'method_declaration';
  const body = fld(c, 'body');
  const fn: Fn = emptyFn(ctor ? name : fld(c, 'name')!.text, ctor ? 'constructor' : 'method', c);

  fn.parameters = params(fld(c, 'parameters'));
  fn.returnType = ctor ? undefined : compact(fld(c, 'type'));
  fn.annotations = mm.annotations;
  fn.visibility = kind === 'interface' && mm.visibility === 'package' ? 'public' : mm.visibility;
  fn.isStatic = mm.words.has('static');
  fn.isAbstract = !body && !ctor;
  fn.body = body?.text ?? '';
  collect(body, fn, hooks);
  t.methods.push(fn);
}
