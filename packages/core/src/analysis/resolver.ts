import { CLOSING, OPENING } from '../text.ts';
import type { Arg, Call, FileFacts, Fn, TypeDecl } from '../model.ts';
import { idents, type Index } from './index.ts';

/** Profondeur de recherche : au-delà, les renvois tournent sans doute en rond. */
const MAX_TYPE_DEPTH = 6;
const MAX_LOOKUP_DEPTH = 8;
/** Départ déjà profond : il ne reste que deux renvois à suivre. */
const NEAR_THE_END = 5;

const TEST_DOUBLE_PATH = /(^|\/)(testing|test|mocks?|fakes?)(\/|\.)/i;

const INLINE_FUNCTION =
  /^(async\s+)?(\([^)]*\)|[\w$]+)\s*(:\s*[^=]+)?(=>|->)|^(async\s+)?function\b|^(move\s+)?(async\s+(move\s+)?)?\|/;

const REFERENCE = /^[A-Za-z_$][\w$]*((\.|::)[#\w$]+)*$/;
const LITERAL_WORD = /^(true|false|null|undefined|this|self|None)$/;
const TYPE_MODIFIERS = /^(&\s*('\w+\s+)?(mut\s+)?|dyn\s+|impl\s+|readonly\s+|final\s+|\?\s*extends\s+)+/;
const PARENTHESIZED = /^\(.*\)$/;
const ARRAY_SUFFIX = /\[\]$/;
const TYPE_NAME = /^[\w$.:]+/;
const PATH_SEPARATOR = /::|\./;
const SIMPLE_NAME = /^[\w$.]+$/;
const MAP_SUFFIX = /Map$/;
const UNION = /\|/;
const DASHES = /-/g;
const CRATE_PATH_ROOT = /^(crate|self|super)$/;
const UNARY_PREFIX = /^(await\s+|&\s*(mut\s+)?|\*)/;
const TRANSPARENT_SUFFIX = /(\?|!|\.await|\.clone\(\)|\.as_ref\(\)|\.borrow(_mut)?\(\))$/;
const TYPE_CAST = /^([\s\S]+?)\s+as\s+([\w$.<>[\]]+)$/;
const NEW_TYPE = /^new\s+([\w$.]+)/;
const NEW_KEYWORD = /^new\s+/;
const LEADING_NAME = /^[#\w$]+/;
const ANGULAR_INJECT = /^inject\(\s*[A-Z][\w$]*\s*[,)]/;
const FIRST_ARGUMENT = /\(\s*([\w$]+)/;
const OPENING_PARENTHESIS = /^\(/;
const OUTER_PARENTHESES = /^\(|\)$/g;
const INDEX_SUFFIX = /\[.*$/;
const OPENING_BRACKET = /\[/;
const GET_STATE_CALL = /^getState\(/;
const LOWERCASE_START = /^[a-z_]/;
const UPPERCASE_START = /^[A-Z]/;
const LEADING_WORD = /^\w+/;
const INDEX_ACCESS = /\[[^\]]*\]$/;
const TRANSPARENT_CALL = /^(new|default|lock|read|write|unwrap|expect)$/;
const OPTIONAL_MARK = /\?$/;
const CALL_OR_BODY = /[({]/;
const GENERIC_TYPE = /^[\w:]+</;
const SELF_RETURN = /^(this|Self)$/;
const RETURNED_EXPRESSION = /\breturn\s+([^;\n]+)/g;
const MEMBER_NAME = /^[#\w$]+$/;
const OWNER_IN_ID = /#(.+)\.\w+$/;
const LOWERCASE_PATH = /^[a-z_][\w:]*$/;
const SELF_WORD = /^(this|self)$/;
const MUTATE_CALL = /^mutate(Async)?$/;
const THIS_FIELD = /^this\.([\w$]+)$/;
const OWNER_AND_MEMBER = /^(.*)(?:\.|::)([#\w$]+)$/;

/** Une méthode ou une fonction du dépôt. `self` : la classe de l'objet, qui peut hériter de la méthode. */
export interface Target {
  file: FileFacts;
  callable: Fn;
  owner?: TypeDecl;
  self?: TypeDecl;
  via?: TypeDecl;
}
/** Classe d'une expression. `box` : c'est une collection ou un Optional de cette classe. `cls` : la classe elle-même. */
interface Val {
  type: TypeDecl;
  box?: boolean;
}

const BOX =
  /^(List|Set|Vec|Array|ReadonlyArray|Collection|Iterable|Iterator|ArrayList|LinkedList|HashSet|BTreeSet|VecDeque|Map|HashMap|BTreeMap|ReadonlyMap|Optional|Stream|Flux|Page|Slice)$/;

const THIN =
  /^(Promise|PromiseLike|CompletableFuture|CompletionStage|Future|Mono|Uni|Observable|Option|Result|Arc|Rc|Box|RefCell|Mutex|RwLock|Provider|ObjectProvider|Lazy|Readonly|Partial|Data|State|Json|Ref|Cow|Pin|ResponseEntity|Awaited)$/;

const UNBOX =
  /^(get|orElse|orElseThrow|orElseGet|unwrap|expect|block|find|at|pop|shift|next|getFirst|getLast|remove|first|last)$/;

const DOUBLE = /^(InMemory|Fake|Mock|Stub|Dummy|Noop)|(Mock|Fake|Stub|InMemory|Double)$/;

/** Un double de test, par son nom ou son dossier. */
export const isDouble = (t: TypeDecl): boolean => DOUBLE.test(t.name) || TEST_DOUBLE_PATH.test(t.file);
export const isLambda = (text: string) => INLINE_FUNCTION.test(text);
export const isRef = (text: string) => REFERENCE.test(text) && !LITERAL_WORD.test(text);

/** Coupe `a.b(c.d()).e` en `a`, `b(c.d())`, `e`. */
function segments(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let quote = '';

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (quote) {
      cur += c;
      if (c === '\\') cur += text[++i] ?? '';
      else if (c === quote) quote = '';
      continue;
    }

    if (c === '"' || c === '`' || (c === "'" && text.indexOf("'", i + 1) > 0)) {
      quote = c;
      cur += c;
      continue;
    }

    if (OPENING.includes(c)) depth++;
    if (CLOSING.includes(c)) depth--;
    if (!depth && (c === '.' || (c === ':' && text[i + 1] === ':') || (c === '?' && text[i + 1] === '.'))) {
      if (c !== '.') i++;
      out.push(cur);
      cur = '';
    } else cur += c;
  }

  out.push(cur);

  return out.map((s) => s.trim()).filter(Boolean);
}

/** Arguments génériques de premier niveau : `Map<K, List<V>>` → `K`, `List<V>`. */
function generics(text: string): string[] {
  const a = text.indexOf('<');
  const b = text.lastIndexOf('>');

  if (a < 0 || b < a) return [];
  const out: string[] = [];
  let cur = '';
  let d = 0;

  for (const c of text.slice(a + 1, b)) {
    if (c === '<' || OPENING.includes(c)) d++;
    if (c === '>' || CLOSING.includes(c)) d--;
    if (c === ',' && !d) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }

  return [...out, cur].map((s) => s.trim()).filter(Boolean);
}

interface NameInScopeInput {
  callable: Fn;
  id: string;
  at: Target;
  depth: number;
  owner: TypeDecl | undefined;
  file: FileFacts;
}

const NEW_PREFIX = 'new ';

/** Début d'une expression : sa valeur, et l'indice du dernier segment consommé. */
interface Start {
  value: Val | undefined;
  index: number;
}

const start = (t: TypeDecl | undefined): Start => ({ value: t && { type: t }, index: 0 });

interface CallOnSelfInput {
  at: Target;
  call: Pick<Call, 'name' | 'receiver' | 'isNew'> & { argumentList: Arg[] };
  argumentCount: number;
  owner: TypeDecl | undefined;
  file: FileFacts;
}

export class Resolver {
  readonly #index: Index;
  constructor(ix: Index) {
    this.#index = ix;
  }

  type(
    text: string | undefined,
    file: string,
    params: Record<string, string> = {},
    depth = 0,
  ): Val | undefined {
    if (!text || depth > MAX_TYPE_DEPTH) return undefined;

    const s = text.trim().replace(TYPE_MODIFIERS, '');

    if (PARENTHESIZED.test(s)) return this.type(s.slice(1, -1), file, params, depth + 1);

    if (ARRAY_SUFFIX.test(s)) {
      const v = this.type(s.slice(0, -2), file, params, depth + 1);

      return v && { type: v.type, box: true };
    }

    const name = TYPE_NAME.exec(s)?.[0].split(PATH_SEPARATOR).pop() ?? '';
    const own = params[name] ? undefined : this.#index.resolve(name, file);

    if (own) {
      // `type LoanId = Loan['id']` ou `type Repo = JpaRepo` : on suit l'alias simple.
      const alias = own.kind === 'alias' && own.fields[0]?.name === '=' ? own.fields[0].type : undefined;

      return (alias && SIMPLE_NAME.test(alias) && this.type(alias, own.file, {}, depth + 1)) || { type: own };
    }

    if (params[name]) return this.type(params[name], file, {}, depth + 1);
    const args = generics(s);

    if (BOX.test(name) || THIN.test(name)) {
      const v = this.type(args.at(MAP_SUFFIX.test(name) ? -1 : 0), file, params, depth + 1);

      return v && { type: v.type, box: v.box || BOX.test(name) };
    }

    if (UNION.test(s) && !args.length)
      for (const p of s.split('|')) {
        const v = this.type(p, file, params, depth + 1);

        if (v) return v;
      }

    return undefined;
  }

  /** Méthode d'une classe ou de ses parents ; à nombre d'arguments égal si elle est surchargée. */
  #own(
    t: TypeDecl,
    name: string,
    argc?: number,
    seen = new Set<string>(),
  ): { callable: Fn; owner: TypeDecl } | undefined {
    if (seen.has(t.id)) return undefined;
    seen.add(t.id);
    const c = t.methods.filter((m) => m.name === name && m.kind === 'method');
    const concrete = c.filter((m) => !m.isAbstract);
    const pool = concrete.length ? concrete : c;
    const fn = (argc === undefined ? undefined : pool.find((m) => m.parameters.length === argc)) ?? pool[0];

    if (fn && !fn.isAbstract) return { callable: fn, owner: t };
    let open: { callable: Fn; owner: TypeDecl } | undefined = fn && { callable: fn, owner: t };

    for (const s of this.#index.supers(t)) {
      const m = this.#own(s, name, argc, seen);

      if (m && !m.callable.isAbstract) return m;
      open ??= m;
    }

    return open;
  }

  /** La méthode que l'appel atteint : l'implémentation d'une interface quand elle est la seule. */
  method(t: TypeDecl, name: string, argc?: number): Target | undefined {
    const at = (m: { callable: Fn; owner: TypeDecl }, self: TypeDecl, via?: TypeDecl): Target => ({
      file: this.#index.homeOf(m.owner, m.callable),
      callable: m.callable,
      owner: m.owner,
      self,
      via,
    });

    const m = this.#own(t, name, argc);

    if (!m) return undefined;
    if (!m.callable.isAbstract && !t.isAbstract) return at(m, t);

    const all = this.#index
      .allSubs(t)
      .filter((s) => !s.isAbstract)
      .flatMap((subject) => {
        const x = this.#own(subject, name, argc);

        return x && !x.callable.isAbstract ? [{ s: subject, x }] : [];
      });

    // Un double de test ne compte pas quand une vraie implémentation existe.
    const kept = all.filter(({ s }) => !isDouble(s));
    const real = kept.length ? kept : all;

    if (real.length === 1) return at(real[0].x, real[0].s, t);

    return at(m, t);
  }

  /** Fonction ou constante exportée d'un fichier TypeScript, à travers ses réexports. */
  exported(
    file: FileFacts | undefined,
    name: string,
    seen = new Set<string>(),
  ): { file: FileFacts; callable?: Fn; value?: string } | undefined {
    if (!file || seen.has(file.path)) return undefined;
    seen.add(file.path);
    const real = file.reexports.find((r) => !r.source && r.local === name)?.name ?? name;
    const fn = file.functions.find((f) => f.name === real);

    if (fn) return { file, callable: fn };
    if (file.top.locals[real]) return { file, value: real };

    for (const r of file.reexports) {
      if (!r.source || (r.local !== name && r.local !== '*')) continue;

      const x = this.exported(
        this.#index.resolveTsImport(r.source, file.path)?.file,
        r.local === '*' ? name : r.name,
        seen,
      );

      if (x) return x;
    }

    return undefined;
  }
  #imported(name: string, file: FileFacts) {
    const i = file.lang === 'typescript' && file.imports.find((x) => x.local === name);

    return i && i.name !== '*'
      ? this.exported(this.#index.resolveTsImport(i.source, file.path)?.file, i.name)
      : undefined;
  }

  /** Fonction hors classe. `path` : le module qui la qualifie. */
  #function(name: string, file: FileFacts, path?: string): Target | undefined {
    if (path === undefined) {
      const own = file.functions.find((f) => f.name === name);

      if (own) return { file, callable: own };
      const x = this.#imported(name, file);

      if (x?.callable) return { file: x.file, callable: x.callable };
    } else if (file.lang === 'typescript') {
      const i = file.imports.find((x) => x.local === path && x.name === '*');
      const x = i && this.exported(this.#index.resolveTsImport(i.source, file.path)?.file, name);

      return x?.callable && { file: x.file, callable: x.callable };
    }

    if (file.lang !== 'rust') return undefined;
    const use = file.imports.find((i) => i.local === (path === undefined ? name : path.split('::')[0]));

    if (path === undefined && !use) return undefined;

    const full = (
      path === undefined
        ? use!.source
        : [...(use ? [use.source, use.name] : []), ...path.split('::').slice(use ? 1 : 0)].join('::')
    ).split('::');

    const crate = this.#index.projects.find(
      (p) => p.build === 'cargo' && p.name.replace(DASHES, '_') === full[0],
    );

    const real = path === undefined ? use!.name : name;

    const c = this.#index.files
      .filter((f) => f.lang === 'rust' && f.project === (crate?.id ?? file.project))
      .flatMap((f) => f.functions.filter((x) => x.name === real).map((callable) => ({ file: f, callable })));

    const mod = full.at(-1)!;

    return (
      c.find((x) => x.file.module.split('::').at(-1) === mod) ??
      (c.length === 1 && (crate || CRATE_PATH_ROOT.test(full[0])) ? c[0] : undefined)
    );
  }

  /** Classe d'une variable, d'un champ ou du résultat d'une suite d'appels. */
  value(text: string, at: Target, depth = 0): Val | undefined {
    if (depth > MAX_LOOKUP_DEPTH) return undefined;
    const { text: s, free } = stripWrappers(text);

    const as = TYPE_CAST.exec(s);

    if (as && as[2] !== 'const') return this.type(as[2], at.file.path);
    if (isLambda(s)) return undefined;
    const made = NEW_TYPE.exec(s);
    const segs = segments(made ? s.replace(NEW_KEYWORD, '') : s);

    // `new a.b.Foo()` : le nom qualifié ne fait qu'un.
    if (made) segs.splice(0, made[1].split('.').length, `new ${made[1].split('.').pop()}`);
    const first = segs[0] ?? '';
    let { value: v, index: i } = this.#start(segs, at, depth);

    if (!v && at.file.lang === 'rust' && segs.length > 1 && LOWERCASE_START.test(first) && s.includes('::'))
      ({ value: v, index: i } = this.#rustPath(segs, at.file, depth));

    if (INDEX_ACCESS.test(first) && v && i === 0) v = { type: v.type };

    for (const seg of segs.slice(i + 1)) {
      if (!v) return undefined;
      v = this.#member(v, seg, at.file, depth);
    }

    return v && free && !v.box ? { type: v.type } : v;
  }

  /** Ce que désigne le premier segment, et l'indice du dernier segment qu'il a consommé. */
  #start(segs: string[], at: Target, depth: number): Start {
    const { file, owner } = at;
    const first = segs[0] ?? '';
    const id = LEADING_NAME.exec(first)?.[0] ?? '';

    if (first.startsWith(NEW_PREFIX))
      return start(this.#index.resolve(first.slice(NEW_PREFIX.length), file.path));

    if (ANGULAR_INJECT.test(first))
      return { value: this.type(FIRST_ARGUMENT.exec(first)![1], file.path), index: 0 };

    if (OPENING_PARENTHESIS.test(first))
      return { value: this.value(first.replace(OUTER_PARENTHESES, ''), at, depth + 1), index: 0 };

    if (id === 'this' || id === 'self') return this.#startOnSelf(segs, at.self ?? owner, id);
    if (id === 'super') return start(owner && this.#index.supers(owner)[0]);

    // `useCart.getState().clear()` : un magasin Zustand, hors d'un composant.
    const store = GET_STATE_CALL.test(segs[1] ?? '') && this.#index.resolve(id, file.path);

    if (store) return { value: { type: store }, index: 1 };

    if (first.includes('(')) {
      const r = this.call({ name: id, argumentList: [] }, at, depth + 1);

      return { value: r && this.result(r, depth + 1), index: 0 };
    }

    return { value: this.#name(id, at, depth), index: 0 };
  }

  #startOnSelf(segs: string[], self: TypeDecl | undefined, id: string): Start {
    if (id !== segs[0] || !segs[1] || segs[1].includes('(') || !self) return start(self);
    const v = this.#field(self, segs[1].replace(INDEX_SUFFIX, ''));

    return { value: OPENING_BRACKET.test(segs[1]) && v ? { type: v.type } : v, index: 1 };
  }

  /** `pricing::total(…)`, `orders::Order::new(…)` */
  #rustPath(segs: string[], file: FileFacts, depth: number): Start {
    const k = segs.findIndex((x) => UPPERCASE_START.test(x));

    if (k > 0) return { ...start(this.#index.resolve(LEADING_WORD.exec(segs[k])![0], file.path)), index: k };
    const c = segs.findIndex((x) => x.includes('('));

    const r =
      c > 0
        ? this.#function(LEADING_WORD.exec(segs[c])?.[0] ?? '', file, segs.slice(0, c).join('::'))
        : undefined;

    return { value: r && this.result(r, depth + 1), index: c };
  }

  /** La valeur après un segment de plus : champ, appel, accès indexé. */
  #member(v: Val, seg: string, file: FileFacts, depth: number): Val | undefined {
    const name = LEADING_NAME.exec(seg)?.[0] ?? '';
    let next: Val | undefined = v;

    if (seg.includes('(')) {
      if (v.box) return UNBOX.test(name) ? { type: v.type } : v;
      if (UPPERCASE_START.test(name)) return undefined;
      const m = this.method(v.type, name);

      // En Rust, `Foo::new(…)` et `Foo::default()` rendent un Foo, même par dérivation.
      if (m) next = this.result(m, depth + 1);
      else if (!(file.lang === 'rust' && TRANSPARENT_CALL.test(name)) && !UNBOX.test(name)) return undefined;
    } else next = this.#field(v.type, name);

    return INDEX_ACCESS.test(seg) && next ? { type: next.type } : next;
  }

  #field(t: TypeDecl, name: string, seen = new Set<string>()): Val | undefined {
    if (seen.has(t.id)) return undefined;
    seen.add(t.id);
    const f = t.fields.find((x) => x.name === name);

    if (f) {
      const v = this.type(f.type.replace(OPTIONAL_MARK, ''), t.file, t.typeParams);

      if (v || f.type || !f.initializer) return v;

      return this.value(
        f.initializer,
        {
          file: this.#index.byPath.get(t.file)!,
          callable: this.#index.byPath.get(t.file)!.top,
          owner: t,
          self: t,
        },
        NEAR_THE_END,
      );
    }

    for (const s of this.#index.supers(t)) {
      const v = this.#field(s, name, seen);

      if (v) return v;
    }

    // `struct AppState(Arc<Inner>)` : une enveloppe donne accès aux champs de ce qu'elle contient.
    const inner =
      t.lang === 'rust' && t.fields.length === 1 && t.fields[0].name === '0'
        ? this.type(t.fields[0].type, t.file, t.typeParams)
        : undefined;

    return inner && this.#field(inner.type, name, seen);
  }
  #name(id: string, at: Target, depth: number): Val | undefined {
    const { file, callable: fn, owner } = at;
    const l = fn.locals[id];

    if (l)
      return (
        (l.type && this.type(l.type, file.path, owner?.typeParams)) ||
        (idents(l.text)[0] === id && segments(l.text).length === 1
          ? undefined
          : this.value(l.text, at, depth + 1))
      );
    const p = fn.parameters.find((x) => x.name === id);

    if (p) return this.type(p.type, file.path, owner?.typeParams);

    // Paramètre ouvert dès la signature : `State(state): State<AppState>`, `{ service }: Deps`.
    const open = fn.parameters.find(
      (x) =>
        CALL_OR_BODY.test(x.name) &&
        idents(x.name)
          .slice(x.name[0] === '{' ? 0 : 1)
          .includes(id),
    );

    if (open) {
      const v = this.type(open.type, file.path, owner?.typeParams);

      return (
        v &&
        (open.name[0] === '{'
          ? this.#field(v.type, id)
          : GENERIC_TYPE.test(open.type)
            ? v
            : this.#field(v.type, '0'))
      );
    }

    return this.nameInScope({ callable: fn, id, at, depth, owner, file });
  }

  private nameInScope({ callable: fn, id, at, depth, owner, file }: NameInScopeInput): Val | undefined {
    const loop = fn.loops.find((x) => x.variables.includes(id));

    if (loop) {
      const v = this.value(loop.over, at, depth + 1);

      return v && { type: v.type };
    }

    if (owner && file.lang === 'java') {
      const v = this.#field(at.self ?? owner, id);

      if (v) return v;
    }

    if (UPPERCASE_START.test(id)) {
      const t = this.#index.resolve(id, file.path);

      if (t) return { type: t };
    }

    const top = (f: FileFacts, name: string) =>
      f.top.locals[name] && (f !== file || fn !== f.top)
        ? this.#name(name, { file: f, callable: f.top }, depth + 1)
        : undefined;

    const own = depth < MAX_LOOKUP_DEPTH ? top(file, id) : undefined;

    if (own) return own;
    const x = this.#imported(id, file);

    return x?.value && depth < MAX_LOOKUP_DEPTH ? top(x.file, x.value) : undefined;
  }
  /** Ce que rend une méthode, d'après sa signature, sinon d'après son dernier `return`. */
  result(m: Target, depth: number): Val | undefined {
    if (m.callable.returnType)
      return this.type(
        SELF_RETURN.test(m.callable.returnType) ? m.self?.name : m.callable.returnType,
        m.file.path,
        m.owner?.typeParams,
      );
    if (m.file.lang !== 'typescript' || depth > MAX_TYPE_DEPTH) return undefined;
    const r = [...m.callable.body.matchAll(RETURNED_EXPRESSION)].at(-1)?.[1];

    return r
      ? this.value(r, m, depth + 1)
      : m.callable.body.startsWith('{')
        ? undefined
        : this.value(m.callable.body, m, depth + 1);
  }

  call(
    c: Pick<Call, 'name' | 'receiver' | 'isNew'> & { argumentList: Arg[] },
    at: Target,
    depth = 0,
  ): Target | undefined {
    if (c.isNew || !MEMBER_NAME.test(c.name) || c.name === 'super') return undefined;
    const { file, owner } = at;
    const argc = c.argumentList.length;

    if (c.receiver === undefined) {
      if (file.lang === 'java') {
        return this.callOnSelf({ at, call: c, argumentCount: argc, owner, file });
      }

      return at.callable.locals[c.name] || at.callable.parameters.some((p) => p.name === c.name)
        ? undefined
        : this.#function(c.name, file);
    }

    if (c.receiver === 'super') {
      const t = owner && this.#index.supers(owner)[0];
      const m = t && this.#own(t, c.name, argc);

      return (
        m && {
          file: this.#index.homeOf(m.owner, m.callable),
          callable: m.callable,
          owner: m.owner,
          self: at.self,
        }
      );
    }

    if (LOWERCASE_PATH.test(c.receiver) && !SELF_WORD.test(c.receiver)) {
      const f = this.#function(c.name, file, c.receiver);

      if (f) return f;
    }

    const sent = MUTATE_CALL.test(c.name) && THIS_FIELD.exec(c.receiver)?.[1];

    if (sent && at.self) {
      const m = this.method(at.self, `${sent}.mutate`);

      if (m) return m;
    }

    const v = this.value(c.receiver, at, depth + 1);

    return v && !v.box ? this.method(v.type, c.name, argc) : undefined;
  }

  private callOnSelf({ at, call: c, argumentCount: argc, owner, file }: CallOnSelfInput): Target | undefined {
    const own = at.self && this.method(at.self, c.name, argc);

    if (own) return own;
    const outer = owner && OWNER_IN_ID.exec(owner.id)?.[1];
    const out = outer && this.#index.byId.get(`${owner!.file}#${outer}`);
    const near = out && this.method(out, c.name, argc);

    if (near) return near;
    const i = file.imports.find((x) => x.local === c.name);

    const t =
      i &&
      this.#index.types.find(
        (x) => x.lang === 'java' && `${this.#index.byPath.get(x.file)!.packageName}.${x.name}` === i.source,
      );

    return t && this.method(t, c.name, argc);
  }
  /** Une fonction désignée sans être appelée : `controller.create`, `toDto`, `this.mapper.toDto`. */
  reference(text: string, at: Target): Target | undefined {
    if (!isRef(text)) return undefined;
    const m = OWNER_AND_MEMBER.exec(text);

    return this.call({ name: m ? m[2] : text, receiver: m?.[1], argumentList: [] }, at);
  }
}

/** L'expression sans `await`, `!` ni parenthèses de confort, et si un préfixe unaire a été ôté. */
function stripWrappers(expression: string) {
  let text = expression.trim();
  let free = false;

  for (let was = ''; was !== text;) {
    was = text;

    text = text
      .replace(UNARY_PREFIX, () => {
        free = true;

        return '';
      })
      .replace(TRANSPARENT_SUFFIX, '')
      .trim();
  }

  return { text, free };
}
