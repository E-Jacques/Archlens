import type { Arg, Call, FileFacts, Fn, TypeDecl } from '../model.ts';
import { idents, type Index } from './index.ts';

/** Une méthode ou une fonction du dépôt. `self` : la classe de l'objet, qui peut hériter de la méthode. */
export interface Target {
  file: FileFacts;
  fn: Fn;
  owner?: TypeDecl;
  self?: TypeDecl;
  via?: TypeDecl;
}
/** Classe d'une expression. `box` : c'est une collection ou un Optional de cette classe. `cls` : la classe elle-même. */
interface Val {
  t: TypeDecl;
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
export const isDouble = (t: TypeDecl): boolean =>
  DOUBLE.test(t.name) || /(^|\/)(testing|test|mocks?|fakes?)(\/|\.)/i.test(t.file);
export const isLambda = (text: string) =>
  /^(async\s+)?(\([^)]*\)|[\w$]+)\s*(:\s*[^=]+)?(=>|->)|^(async\s+)?function\b|^(move\s+)?(async\s+(move\s+)?)?\|/.test(
    text,
  );
export const isRef = (text: string) =>
  /^[A-Za-z_$][\w$]*((\.|::)[#\w$]+)*$/.test(text) &&
  !/^(true|false|null|undefined|this|self|None)$/.test(text);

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

    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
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
    if ('<([{'.includes(c)) d++;
    if ('>)]}'.includes(c)) d--;
    if (c === ',' && !d) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }

  return [...out, cur].map((s) => s.trim()).filter(Boolean);
}

export class Resolver {
  readonly #ix: Index;
  constructor(ix: Index) {
    this.#ix = ix;
  }

  type(
    text: string | undefined,
    file: string,
    params: Record<string, string> = {},
    depth = 0,
  ): Val | undefined {
    if (!text || depth > 6) return undefined;

    const s = text
      .trim()
      .replace(/^(&\s*('\w+\s+)?(mut\s+)?|dyn\s+|impl\s+|readonly\s+|final\s+|\?\s*extends\s+)+/, '');

    if (/^\(.*\)$/.test(s)) return this.type(s.slice(1, -1), file, params, depth + 1);

    if (/\[\]$/.test(s)) {
      const v = this.type(s.slice(0, -2), file, params, depth + 1);

      return v && { t: v.t, box: true };
    }

    const name = /^[\w$.:]+/.exec(s)?.[0].split(/::|\./).pop() ?? '';
    const own = params[name] ? undefined : this.#ix.resolve(name, file);

    if (own) {
      // `type LoanId = Loan['id']` ou `type Repo = JpaRepo` : on suit l'alias simple.
      const alias = own.kind === 'alias' && own.fields[0]?.name === '=' ? own.fields[0].type : undefined;

      return (alias && /^[\w$.]+$/.test(alias) && this.type(alias, own.file, {}, depth + 1)) || { t: own };
    }

    if (params[name]) return this.type(params[name], file, {}, depth + 1);
    const args = generics(s);

    if (BOX.test(name) || THIN.test(name)) {
      const v = this.type(args.at(/Map$/.test(name) ? -1 : 0), file, params, depth + 1);

      return v && { t: v.t, box: v.box || BOX.test(name) };
    }

    if (/\|/.test(s) && !args.length)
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
  ): { fn: Fn; owner: TypeDecl } | undefined {
    if (seen.has(t.id)) return undefined;
    seen.add(t.id);
    const c = t.methods.filter((m) => m.name === name && m.kind === 'method');
    const concrete = c.filter((m) => !m.isAbstract);
    const pool = concrete.length ? concrete : c;
    const fn = (argc === undefined ? undefined : pool.find((m) => m.params.length === argc)) ?? pool[0];

    if (fn && !fn.isAbstract) return { fn, owner: t };
    let open: { fn: Fn; owner: TypeDecl } | undefined = fn && { fn, owner: t };

    for (const s of this.#ix.supers(t)) {
      const m = this.#own(s, name, argc, seen);

      if (m && !m.fn.isAbstract) return m;
      open ??= m;
    }

    return open;
  }

  /** La méthode que l'appel atteint : l'implémentation d'une interface quand elle est la seule. */
  method(t: TypeDecl, name: string, argc?: number): Target | undefined {
    const at = (m: { fn: Fn; owner: TypeDecl }, self: TypeDecl, via?: TypeDecl): Target => ({
      file: this.#ix.homeOf(m.owner, m.fn),
      fn: m.fn,
      owner: m.owner,
      self,
      via,
    });

    const m = this.#own(t, name, argc);

    if (!m) return undefined;
    if (!m.fn.isAbstract && !t.isAbstract) return at(m, t);

    const all = this.#ix
      .allSubs(t)
      .filter((s) => !s.isAbstract)
      .flatMap((s) => {
        const x = this.#own(s, name, argc);

        return x && !x.fn.isAbstract ? [{ s, x }] : [];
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
  ): { file: FileFacts; fn?: Fn; value?: string } | undefined {
    if (!file || seen.has(file.path)) return undefined;
    seen.add(file.path);
    const real = file.reexports.find((r) => !r.source && r.local === name)?.name ?? name;
    const fn = file.functions.find((f) => f.name === real);

    if (fn) return { file, fn };
    if (file.top.locals[real]) return { file, value: real };

    for (const r of file.reexports) {
      if (!r.source || (r.local !== name && r.local !== '*')) continue;

      const x = this.exported(
        this.#ix.resolveTsImport(r.source, file.path)?.file,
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
      ? this.exported(this.#ix.resolveTsImport(i.source, file.path)?.file, i.name)
      : undefined;
  }

  /** Fonction hors classe. `path` : le module qui la qualifie. */
  #function(name: string, file: FileFacts, path?: string): Target | undefined {
    if (path === undefined) {
      const own = file.functions.find((f) => f.name === name);

      if (own) return { file, fn: own };
      const x = this.#imported(name, file);

      if (x?.fn) return { file: x.file, fn: x.fn };
    } else if (file.lang === 'typescript') {
      const i = file.imports.find((x) => x.local === path && x.name === '*');
      const x = i && this.exported(this.#ix.resolveTsImport(i.source, file.path)?.file, name);

      return x?.fn && { file: x.file, fn: x.fn };
    }

    if (file.lang !== 'rust') return undefined;
    const use = file.imports.find((i) => i.local === (path === undefined ? name : path.split('::')[0]));

    if (path === undefined && !use) return undefined;

    const full = (
      path === undefined
        ? use!.source
        : [...(use ? [use.source, use.name] : []), ...path.split('::').slice(use ? 1 : 0)].join('::')
    ).split('::');

    const crate = this.#ix.projects.find((p) => p.build === 'cargo' && p.name.replace(/-/g, '_') === full[0]);
    const real = path === undefined ? use!.name : name;

    const c = this.#ix.files
      .filter((f) => f.lang === 'rust' && f.project === (crate?.id ?? file.project))
      .flatMap((f) => f.functions.filter((x) => x.name === real).map((fn) => ({ file: f, fn })));

    const mod = full.at(-1)!;

    return (
      c.find((x) => x.file.module.split('::').at(-1) === mod) ??
      (c.length === 1 && (crate || /^(crate|self|super)$/.test(full[0])) ? c[0] : undefined)
    );
  }

  /** Classe d'une variable, d'un champ ou du résultat d'une suite d'appels. */
  value(text: string, at: Target, depth = 0): Val | undefined {
    if (depth > 8) return undefined;
    let s = text.trim();
    let free = false;

    for (let was = ''; was !== s;) {
      was = s;

      s = s
        .replace(/^(await\s+|&\s*(mut\s+)?|\*)/, () => {
          free = true;

          return '';
        })
        .replace(/(\?|!|\.await|\.clone\(\)|\.as_ref\(\)|\.borrow(_mut)?\(\))$/, '')
        .trim();
    }

    const as = /^([\s\S]+?)\s+as\s+([\w$.<>[\]]+)$/.exec(s);

    if (as && as[2] !== 'const') return this.type(as[2], at.file.path);
    if (isLambda(s)) return undefined;
    const made = /^new\s+([\w$.]+)/.exec(s);
    const segs = segments(made ? s.replace(/^new\s+/, '') : s);

    // `new a.b.Foo()` : le nom qualifié ne fait qu'un.
    if (made) segs.splice(0, made[1].split('.').length, `new ${made[1].split('.').pop()}`);
    let v: Val | undefined;
    let i = 0;
    const file = at.file;
    const owner = at.owner;
    const self = at.self ?? owner;
    const first = segs[0] ?? '';
    const id = /^[#\w$]+/.exec(first)?.[0] ?? '';

    if (first.startsWith('new ')) {
      const t = this.#ix.resolve(first.slice(4), file.path);

      v = t && { t };
    } else if (/^inject\(\s*[A-Z][\w$]*\s*[,)]/.test(first))
      v = this.type(/\(\s*([\w$]+)/.exec(first)![1], file.path);
    else if (/^\(/.test(first)) v = this.value(first.replace(/^\(|\)$/g, ''), at, depth + 1);
    else if (id === 'this' || id === 'self') {
      v = self && { t: self };

      if (id === first && segs[1] && !segs[1].includes('(') && self) {
        v = this.#field(self, segs[1].replace(/\[.*$/, ''));
        i = 1;
        if (/\[/.test(segs[1]) && v) v = { t: v.t };
      }
    } else if (id === 'super') {
      const t = owner && this.#ix.supers(owner)[0];

      v = t && { t };
    }
    // `useCart.getState().clear()` : un magasin Zustand, hors d'un composant.
    else if (/^getState\(/.test(segs[1] ?? '') && this.#ix.resolve(id, file.path)) {
      v = { t: this.#ix.resolve(id, file.path)! };
      i = 1;
    } else if (first.includes('(')) {
      const r = this.call({ name: id, args: [] }, at, depth + 1);

      v = r && this.result(r, depth + 1);
    } else v = this.#name(id, at, depth);

    if (!v && file.lang === 'rust' && segs.length > 1 && /^[a-z_]/.test(first) && s.includes('::')) {
      // `pricing::total(…)`, `orders::Order::new(…)`
      const k = segs.findIndex((x) => /^[A-Z]/.test(x));

      if (k > 0) {
        const t = this.#ix.resolve(/^\w+/.exec(segs[k])![0], file.path);

        v = t && { t };
        i = k;
      } else {
        const c = segs.findIndex((x) => x.includes('('));

        const r =
          c > 0
            ? this.#function(/^\w+/.exec(segs[c])?.[0] ?? '', file, segs.slice(0, c).join('::'))
            : undefined;

        v = r && this.result(r, depth + 1);
        i = c;
      }
    }

    if (/\[[^\]]*\]$/.test(first) && v && i === 0) v = { t: v.t };

    for (const seg of segs.slice(i + 1)) {
      if (!v) return undefined;
      const name = /^[#\w$]+/.exec(seg)?.[0] ?? '';

      if (seg.includes('(')) {
        if (v.box) {
          if (UNBOX.test(name)) v = { t: v.t };
          continue;
        }

        if (/^[A-Z]/.test(name)) return undefined;
        const m = this.method(v.t, name);

        // En Rust, `Foo::new(…)` et `Foo::default()` rendent un Foo, même par dérivation.
        if (m) v = this.result(m, depth + 1);
        else if (
          !(file.lang === 'rust' && /^(new|default|lock|read|write|unwrap|expect)$/.test(name)) &&
          !UNBOX.test(name)
        )
          return undefined;
      } else v = this.#field(v.t, name);
      if (/\[[^\]]*\]$/.test(seg) && v) v = { t: v.t };
    }

    return v && free && !v.box ? { t: v.t } : v;
  }
  #field(t: TypeDecl, name: string, seen = new Set<string>()): Val | undefined {
    if (seen.has(t.id)) return undefined;
    seen.add(t.id);
    const f = t.fields.find((x) => x.name === name);

    if (f) {
      const v = this.type(f.type.replace(/\?$/, ''), t.file, t.typeParams);

      if (v || f.type || !f.init) return v;

      return this.value(
        f.init,
        { file: this.#ix.byPath.get(t.file)!, fn: this.#ix.byPath.get(t.file)!.top, owner: t, self: t },
        5,
      );
    }

    for (const s of this.#ix.supers(t)) {
      const v = this.#field(s, name, seen);

      if (v) return v;
    }

    // `struct AppState(Arc<Inner>)` : une enveloppe donne accès aux champs de ce qu'elle contient.
    const inner =
      t.lang === 'rust' && t.fields.length === 1 && t.fields[0].name === '0'
        ? this.type(t.fields[0].type, t.file, t.typeParams)
        : undefined;

    return inner && this.#field(inner.t, name, seen);
  }
  #name(id: string, at: Target, depth: number): Val | undefined {
    const { file, fn, owner } = at;
    const l = fn.locals[id];

    if (l)
      return (
        (l.type && this.type(l.type, file.path, owner?.typeParams)) ||
        (idents(l.text)[0] === id && segments(l.text).length === 1
          ? undefined
          : this.value(l.text, at, depth + 1))
      );
    const p = fn.params.find((x) => x.name === id);

    if (p) return this.type(p.type, file.path, owner?.typeParams);

    // Paramètre ouvert dès la signature : `State(state): State<AppState>`, `{ service }: Deps`.
    const open = fn.params.find(
      (x) =>
        /[({]/.test(x.name) &&
        idents(x.name)
          .slice(x.name[0] === '{' ? 0 : 1)
          .includes(id),
    );

    if (open) {
      const v = this.type(open.type, file.path, owner?.typeParams);

      return (
        v &&
        (open.name[0] === '{' ? this.#field(v.t, id) : /^[\w:]+</.test(open.type) ? v : this.#field(v.t, '0'))
      );
    }

    const loop = fn.loops.find((x) => x.vars.includes(id));

    if (loop) {
      const v = this.value(loop.over, at, depth + 1);

      return v && { t: v.t };
    }

    if (owner && file.lang === 'java') {
      const v = this.#field(at.self ?? owner, id);

      if (v) return v;
    }

    if (/^[A-Z]/.test(id)) {
      const t = this.#ix.resolve(id, file.path);

      if (t) return { t };
    }

    const top = (f: FileFacts, name: string) =>
      f.top.locals[name] && (f !== file || fn !== f.top)
        ? this.#name(name, { file: f, fn: f.top }, depth + 1)
        : undefined;

    const own = depth < 8 ? top(file, id) : undefined;

    if (own) return own;
    const x = this.#imported(id, file);

    return x?.value && depth < 8 ? top(x.file, x.value) : undefined;
  }
  /** Ce que rend une méthode, d'après sa signature, sinon d'après son dernier `return`. */
  result(m: Target, depth: number): Val | undefined {
    if (m.fn.ret)
      return this.type(
        /^(this|Self)$/.test(m.fn.ret) ? m.self?.name : m.fn.ret,
        m.file.path,
        m.owner?.typeParams,
      );
    if (m.file.lang !== 'typescript' || depth > 6) return undefined;
    const r = [...m.fn.body.matchAll(/\breturn\s+([^;\n]+)/g)].at(-1)?.[1];

    return r
      ? this.value(r, m, depth + 1)
      : m.fn.body.startsWith('{')
        ? undefined
        : this.value(m.fn.body, m, depth + 1);
  }

  call(
    c: Pick<Call, 'name' | 'recv' | 'isNew'> & { args: Arg[] },
    at: Target,
    depth = 0,
  ): Target | undefined {
    if (c.isNew || !/^[#\w$]+$/.test(c.name) || c.name === 'super') return undefined;
    const { file, owner } = at;
    const argc = c.args.length;

    if (c.recv === undefined) {
      if (file.lang === 'java') {
        const own = at.self && this.method(at.self, c.name, argc);

        if (own) return own;
        const outer = owner && /#(.+)\.\w+$/.exec(owner.id)?.[1];
        const out = outer && this.#ix.byId.get(`${owner!.file}#${outer}`);
        const near = out && this.method(out, c.name, argc);

        if (near) return near;
        const i = file.imports.find((x) => x.local === c.name);

        const t =
          i &&
          this.#ix.types.find(
            (x) => x.lang === 'java' && `${this.#ix.byPath.get(x.file)!.pkg}.${x.name}` === i.source,
          );

        return t && this.method(t, c.name, argc);
      }

      return at.fn.locals[c.name] || at.fn.params.some((p) => p.name === c.name)
        ? undefined
        : this.#function(c.name, file);
    }

    if (c.recv === 'super') {
      const t = owner && this.#ix.supers(owner)[0];
      const m = t && this.#own(t, c.name, argc);

      return m && { file: this.#ix.homeOf(m.owner, m.fn), fn: m.fn, owner: m.owner, self: at.self };
    }

    if (/^[a-z_][\w:]*$/.test(c.recv) && !/^(this|self)$/.test(c.recv)) {
      const f = this.#function(c.name, file, c.recv);

      if (f) return f;
    }

    const sent = /^mutate(Async)?$/.test(c.name) && /^this\.([\w$]+)$/.exec(c.recv)?.[1];

    if (sent && at.self) {
      const m = this.method(at.self, `${sent}.mutate`);

      if (m) return m;
    }

    const v = this.value(c.recv, at, depth + 1);

    return v && !v.box ? this.method(v.t, c.name, argc) : undefined;
  }
  /** Une fonction désignée sans être appelée : `controller.create`, `toDto`, `this.mapper.toDto`. */
  ref(text: string, at: Target): Target | undefined {
    if (!isRef(text)) return undefined;
    const m = /^(.*)(?:\.|::)([#\w$]+)$/.exec(text);

    return this.call({ name: m ? m[2] : text, recv: m?.[1], args: [] }, at);
  }
}
