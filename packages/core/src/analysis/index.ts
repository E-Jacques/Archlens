import * as P from '../posix.ts';
import type { FileFacts, Fn, Project, Str, TypeDecl, TypeEdge, Import } from '../model.ts';
import type { DeclaredRef, TsPaths, Workspace } from './projects.ts';

/** Au-delà, une chaîne de renvois tourne sans doute en rond. */
const MAX_REEXPORT_DEPTH = 8;
const MAX_CONSTANT_DEPTH = 7;

const IDENTIFIERS = /[A-Za-z_$][\w$]*/g;
const TYPE_PREFIX = /^[&\s]*('\w+\s+)?(mut\s+)?(dyn\s+|impl\s+)?/;
const GENERIC_OR_BOUND = /[<([|&\s{][\s\S]*$/;
const PATH_SEPARATOR = /::|\./;
const OPTIONAL_MARK = /[?!]$/;
const SELF_TYPE = /\bSelf\b/g;
const COMPONENT_OR_HOOK = /^([A-Z_$]|with[A-Z]|use[A-Z])/;
const CRATE_PATH_ROOT = /^(crate|self|super)$/;
const DASHES = /-/g;
const JS_EXTENSION = /\.(m|c)?jsx?$/;
const CALL_PARENTHESES = /\(\)$/;
const MEMBER_SEPARATOR = /\.|::/;
const PRIVATE_MARK = /^#/;
const URL_SCHEME = /^\w+:\/\//;
const INTERPOLATION = /[$#]\{([^{}:]+)(?::([^{}]*))?\}/g;
const THIS_FIELD = /^this\.([\w$]+)$/;
const SELF_PREFIX = /^(this|self)\./;
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;
const TYPE_PATH = /^[\w:]*\b[A-Z]\w*(::<.*>)?$/;
const CONSTRUCTOR_NAME = /^(new|default|from|with_\w+|open|connect|create|builder)$/;
const SRC_SUBFOLDER = /^src\/([^/]+)\//;
const SHELL_FOLDER = /^(app|environments|test\w*|assets)$/;
const SRC_PREFIX = /^src\//;
const RUST_EXTENSION = /\.rs$/;
const MOD_FILE = /\/mod$/;
const CRATE_ROOT_FILE = /^(lib|main)$/;
const SLASHES = /\//g;

export const idents = (text: string | undefined): string[] => text?.match(IDENTIFIERS) ?? [];
/** `Map<String, List<Foo>>` → `Map` ; `&mut dyn a::Foo<T>` → `Foo`. */
export const head = (text: string): string =>
  text
    .replace(TYPE_PREFIX, '')
    .replace(GENERIC_OR_BOUND, '')
    .split(PATH_SEPARATOR)
    .pop()!
    .replace(OPTIONAL_MARK, '');

export interface Resolved {
  value: string;
  /** Noms de variables d'environnement / propriétés traversés : indices sur la cible. */
  hints: string[];
  /** Sous-ensemble de `hints` rencontré avant le premier « / » : désigne l'hôte, pas un paramètre. */
  lead?: string[];
  complete: boolean;
}

interface RefStaticInput {
  parts: string[];
  file: FileFacts;
  last: string;
  root: string;
  imported: Import | undefined;
}

/** Texte trouvé, et l'endroit d'où il se lit. */
interface Found {
  text: Str;
  file: FileFacts;
  callable?: Fn;
  type?: TypeDecl;
  takes?: string[];
}

/** Résolution des noms entre fichiers, packages et modules. */
export class Index {
  readonly files: FileFacts[];
  readonly byPath: Map<string, FileFacts>;
  readonly types: TypeDecl[] = [];
  readonly byId = new Map<string, TypeDecl>();
  readonly projects: Project[];
  readonly workspace: Workspace;
  readonly #byName = new Map<string, TypeDecl[]>();
  readonly #cache = new Map<string, TypeDecl | undefined>();
  readonly #supers = new Map<string, TypeDecl[]>();
  readonly #subs = new Map<string, TypeDecl[]>();
  readonly #deps = new Map<string, Set<string>>();
  /** Traits réalisés, et fichier de chaque méthode : en Rust, un `impl` peut vivre loin du type. */
  readonly #traits = new Map<string, TypeDecl[]>();
  readonly #home = new Map<Fn, FileFacts>();
  readonly #npm: { name: string; id: string }[];

  constructor(files: FileFacts[], ws: Workspace) {
    this.files = files;
    this.workspace = ws;
    this.projects = ws.projects;
    this.byPath = new Map(files.map((f) => [f.path, f]));
    for (const d of ws.declared as DeclaredRef[])
      (this.#deps.get(d.from) ?? this.#deps.set(d.from, new Set()).get(d.from)!).add(d.to);

    this.#npm = ws.projects
      .filter((p) => p.build === 'npm' || p.build === 'nx')
      .flatMap((p) => [p.name, ...p.aliases].map((name) => ({ name, id: p.id })))
      .sort((a, b) => b.name.length - a.name.length);

    for (const f of files)
      for (const t of f.types) {
        t.project = f.project;
        t.module = f.module;
        this.types.push(t);
        this.byId.set(t.id, t);
        (this.#byName.get(t.name) ?? this.#byName.set(t.name, []).get(t.name)!).push(t);
      }

    this.#mergeRustImpls();

    for (const t of this.types) {
      const sup = [
        ...new Set(
          [...t.extends, ...t.implements]
            .map((s) => this.resolve(head(s), t.file))
            .concat(this.#traits.get(t.id) ?? [])
            .filter((x): x is TypeDecl => !!x && x !== t),
        ),
      ];

      this.#supers.set(t.id, sup);
      for (const s of sup) (this.#subs.get(s.id) ?? this.#subs.set(s.id, []).get(s.id)!).push(t);
    }
  }

  #mergeRustImpls(): void {
    for (const f of this.files)
      for (const im of f.impls) {
        const t = this.resolve(head(im.type), f.path);

        if (!t) continue;

        for (const m of im.methods) {
          // Self désigne le type implémenté.
          if (m.returnType) m.returnType = m.returnType.replace(SELF_TYPE, t.name);

          for (const c of m.calls) {
            if (c.isNew && c.name === 'Self') c.name = t.name;
            if (c.receiver === 'Self') c.receiver = t.name;
          }

          for (const p of m.parameters) p.type = p.type.replace(SELF_TYPE, t.name);
        }

        t.methods.push(...im.methods);
        for (const [k, v] of Object.entries(im.typeParams)) t.typeParams[k] ||= v;
        for (const m of im.methods) this.#home.set(m, f);

        if (im.trait) {
          t.implements.push(im.trait);
          const trait = this.resolve(head(im.trait), f.path);

          if (trait) (this.#traits.get(t.id) ?? this.#traits.set(t.id, []).get(t.id)!).push(trait);
        }
      }
  }

  /** Fichier où une méthode est écrite. */
  homeOf = (t: TypeDecl, fn: Fn): FileFacts => this.#home.get(fn) ?? this.byPath.get(t.file)!;
  supers = (t: TypeDecl): TypeDecl[] => this.#supers.get(t.id) ?? [];
  subtypesOf = (t: TypeDecl): TypeDecl[] => this.#subs.get(t.id) ?? [];

  allSubs(t: TypeDecl): TypeDecl[] {
    const seen = new Set<TypeDecl>();

    const walk = (x: TypeDecl) =>
      this.subtypesOf(x).forEach((s) => {
        if (!seen.has(s) && s !== t) {
          seen.add(s);
          walk(s);
        }
      });

    walk(t);

    return [...seen];
  }

  isSub(a: TypeDecl, b: TypeDecl): boolean {
    return a !== b && this.allSubs(b).includes(a);
  }

  /** Premier type interne mentionné dans une expression de type, bornes génériques comprises. */
  typeIn(
    text: string | undefined,
    from: { file: string; typeParams?: Record<string, string> },
  ): TypeDecl | undefined {
    for (const id of idents(text)) {
      const bound = from.typeParams?.[id];
      const t = bound ? this.typeIn(bound, { file: from.file }) : this.resolve(id, from.file);

      if (t) return t;
    }

    return undefined;
  }

  /** Type exporté par un fichier, à travers ses réexports. */
  exported(file: FileFacts | undefined, name: string): TypeDecl | undefined {
    return this.#exportedType(file, name, new Set());
  }

  resolve(name: string, file: string): TypeDecl | undefined {
    // `withEntities`, `useCart` : un magasin se nomme parfois comme une fonction.
    if (!COMPONENT_OR_HOOK.test(name)) return undefined;
    const key = `${file}\0${name}`;

    if (this.#cache.has(key)) return this.#cache.get(key);
    const r = this.#lookup(name, file);

    this.#cache.set(key, r);

    return r;
  }

  /** À noms égaux : module courant, puis dépendances déclarées, puis candidat unique. */
  #nearest(c: TypeDecl[], project: string): TypeDecl | undefined {
    if (c.length < 2) return c[0];
    const own = c.find((t) => t.project === project);

    if (own) return own;
    const deps = this.#deps.get(project);

    return c.find((t) => deps?.has(t.project));
  }

  #lookup(name: string, file: string): TypeDecl | undefined {
    const f = this.byPath.get(file);

    if (!f) return undefined;
    const local = f.types.find((t) => t.name === name);

    if (local) return local;
    const named = this.#byName.get(name) ?? [];
    const imp = f.imports.find((i) => i.local === name);

    if (f.lang === 'java') {
      return this.lookupJava(named, f, imp);
    }

    if (f.lang === 'typescript') {
      return this.lookupTypeScript(imp, file);
    }

    return this.lookupRust(imp, name, f);
  }

  private lookupRust(imp: Import | undefined, name: string, f: FileFacts): TypeDecl | undefined {
    const rust = (this.#byName.get(imp?.name ?? name) ?? []).filter((t) => t.lang === 'rust');

    if (imp) {
      const first = imp.source.split('::')[0];

      if (CRATE_PATH_ROOT.test(first))
        return this.#byModule(
          rust.filter((t) => t.project === f.project),
          imp.source,
        );
      const crate = this.projects.find((p) => p.build === 'cargo' && p.name.replace(DASHES, '_') === first);

      if (crate)
        return this.#byModule(
          rust.filter((t) => t.project === crate.id),
          imp.source,
        );

      // Rust 2018 : `use orders::Order` peut viser un sous-module du module courant.
      return this.#byModule(
        rust.filter((t) => t.project === f.project && t.module.split('::').includes(first)),
        imp.source,
      );
    }

    // Sans `use` explicite : même module, `use super::*`, ou chemin qualifié. On n'accepte qu'un candidat non ambigu.
    const own = rust.filter((t) => t.project === f.project);
    const sameMod = own.find((t) => t.module === f.module);

    if (sameMod) return sameMod;
    const globs = f.imports.filter((i) => i.name === '*').map((i) => i.source.split('::').pop()!);

    return (
      own.find((t) => globs.some((g) => t.module.endsWith(g))) ?? (own.length === 1 ? own[0] : undefined)
    );
  }

  private lookupJava(named: TypeDecl[], f: FileFacts, imp: Import | undefined): TypeDecl | undefined {
    const inPkg = (pkg: string) =>
      this.#nearest(
        named.filter((t) => this.byPath.get(t.file)!.packageName === pkg),
        f.project,
      );

    if (imp) {
      const real = this.#byName.get(imp.name) ?? [];

      // `import a.b.Outer.Inner` : le « package » se termine alors par le type englobant.
      return this.#nearest(
        real.filter(
          (t) =>
            t.lang === 'java' &&
            (this.byPath.get(t.file)!.packageName === imp.source ||
              imp.source.startsWith(`${this.byPath.get(t.file)!.packageName}.`)),
        ),
        f.project,
      );
    }

    if (f.packageName !== undefined) {
      const same = inPkg(f.packageName);

      if (same) return same;
    }

    for (const w of f.imports.filter((i) => i.name === '*')) {
      const t = inPkg(w.source);

      if (t) return t;
    }

    return undefined;
  }

  private lookupTypeScript(imp: Import | undefined, file: string): TypeDecl | undefined {
    if (!imp) return undefined;
    const target = this.resolveTsImport(imp.source, file);

    if (!target) return undefined;

    return (
      this.#exportedType(target.file, imp.name === 'default' ? 'default' : imp.name, new Set()) ??
      this.#nearest(
        (this.#byName.get(imp.name) ?? []).filter((t) => t.project === target.project && t.isExported),
        target.project,
      )
    );
  }

  #byModule(c: TypeDecl[], source: string): TypeDecl | undefined {
    const last = source.split('::').pop()!;

    return c.find((t) => t.module.split('::').pop() === last) ?? c[0];
  }

  #exportedType(file: FileFacts | undefined, name: string, seen: Set<string>): TypeDecl | undefined {
    if (!file || seen.has(file.path)) return undefined;
    seen.add(file.path);

    const wanted =
      name === 'default' ? file.reexports.find((r) => r.local === 'default' && !r.source)?.name : name;

    const own = file.types.find((t) => t.name === wanted);

    if (own) return own;

    for (const r of file.reexports) {
      if (!r.source || (r.local !== name && r.local !== '*')) continue;

      const t = this.#exportedType(
        this.resolveTsImport(r.source, file.path)?.file,
        r.local === '*' ? name : r.name,
        seen,
      );

      if (t) return t;
    }

    return undefined;
  }

  /** Le fichier désigné par un chemin sans extension, ou par un dossier. */
  #probe(p: string): { file: FileFacts; project: string } | undefined {
    const b = P.normalize(p).replace(JS_EXTENSION, '');

    for (const c of [
      p,
      `${b}.ts`,
      `${b}.tsx`,
      `${b}.mts`,
      `${b}.cts`,
      `${b}/index.ts`,
      `${b}/index.tsx`,
      `${b}/src/index.ts`,
    ]) {
      const f = this.byPath.get(P.normalize(c));

      if (f) return { file: f, project: f.project };
    }

    return undefined;
  }

  /** Module TS → fichier interne : relatif, alias `paths` de tsconfig, ou nom de paquet du monorepo. */
  resolveTsImport(source: string, from: string): { file?: FileFacts; project: string } | undefined {
    if (source.startsWith('.')) return this.#probe(P.join(P.dirname(from), source));

    const scopes = this.workspace.tsPaths
      .filter((t: TsPaths) => t.folder === '.' || from.startsWith(t.folder + '/'))
      .sort((a, b) => b.folder.length - a.folder.length);

    for (const s of scopes)
      for (const [pat, targets] of Object.entries(s.paths)) {
        const star = pat.indexOf('*');
        let rest = '';

        if (star < 0) {
          if (pat !== source) continue;
        } else {
          const [pre, post] = [pat.slice(0, star), pat.slice(star + 1)];

          if (!source.startsWith(pre) || !source.endsWith(post) || source.length < pre.length + post.length)
            continue;
          rest = source.slice(pre.length, source.length - post.length);
        }

        for (const t of targets) {
          const r = this.#probe(P.join(s.base, t.replace('*', rest)));

          if (r) return r;
        }
      }

    return this.resolvePackage(source, this.#probe);
  }

  private resolvePackage(
    source: string,
    probe: (p: string) => { file: FileFacts; project: string } | undefined,
  ): { file?: FileFacts; project: string } | undefined {
    const pkg = this.#npm.find((p) => source === p.name || source.startsWith(p.name + '/'));

    if (!pkg) return undefined;
    const sub = source.slice(pkg.name.length + 1);

    return (
      (sub
        ? (this.#probe(P.join(pkg.id, 'src', sub)) ?? this.#probe(P.join(pkg.id, sub)))
        : (this.#probe(P.join(pkg.id, 'src/index')) ?? this.#probe(P.join(pkg.id, 'index')))) ?? {
        project: pkg.id,
      }
    );
  }

  /** Évalue une chaîne : constantes, variables locales, `${spring}`, défauts de variables d'environnement. */
  evaluate(s: Str | undefined, file: FileFacts, fn?: Fn, type?: TypeDecl, depth = 0): Resolved {
    const out: Resolved = { value: '', hints: [], lead: [], complete: !!s };

    for (const part of s ?? []) {
      let r: Resolved | undefined;

      if ('literal' in part) r = this.#placeholders(part.literal, file.project, depth);
      else if (depth < MAX_REEXPORT_DEPTH) {
        const last = part.reference.replace(CALL_PARENTHESES, '').split(MEMBER_SEPARATOR).pop()!;
        const found = this.#ref(part.reference, file, fn, type);

        // `this.path(id, '/login')` : les paramètres prennent la valeur donnée.
        const s = found?.takes
          ? found.text.flatMap((x): Str => {
              const i = 'reference' in x ? found!.takes!.indexOf(x.reference) : -1;

              return i < 0 ? [x] : (part.argumentList?.[i] ?? []);
            })
          : found?.text;

        if (found) r = this.evaluate(s, found.file, found.callable, found.type, depth + 1);
        else if (part.fallback) r = this.evaluate(part.fallback, file, fn, type, depth + 1);
        const hint = last.replace(PRIVATE_MARK, '');

        if (r) r = { ...r, hints: [...r.hints, hint], lead: [...(r.lead ?? r.hints), hint] };
        else r = { value: `{${hint}}`, hints: [hint], lead: [hint], complete: false };
      } else r = { value: '{?}', hints: [], complete: false };
      if (!out.value.replace(URL_SCHEME, '').includes('/')) out.lead!.push(...(r.lead ?? r.hints));
      out.value += r.value;
      out.hints.push(...r.hints);
      out.complete &&= r.complete;
    }

    return out;
  }

  #placeholders(text: string, project: string, depth: number): Resolved {
    const cfg = this.projects.find((p) => p.id === project)?.config ?? {};
    const hints: string[] = [];
    let complete = true;

    const value = text.replace(INTERPOLATION, (_m, k: string, d?: string) => {
      const key = k.trim();

      hints.push(key);
      const v = cfg[key] ?? d;

      if (v === undefined || depth > MAX_CONSTANT_DEPTH) {
        complete = false;

        return `{${key}}`;
      }

      const r = this.#placeholders(v, project, depth + 1);

      hints.push(...r.hints);
      complete &&= r.complete;

      return r.value;
    });

    return { value, hints, complete };
  }

  #ref(raw: string, file: FileFacts, fn?: Fn, type?: TypeDecl): Found | undefined {
    const ref = raw.replace(CALL_PARENTHESES, '');

    if (ref !== raw && file.lang === 'typescript') {
      const { hit, own } = this.functionNamed(ref, type, file);

      if (hit)
        return (
          hit.x.gives && {
            text: hit.x.gives,
            file: hit.file,
            type: own ? type : undefined,
            takes: hit.x.parameters.map((p) => p.name),
          }
        );
    }

    const parts = ref.replace(SELF_PREFIX, '').split(MEMBER_SEPARATOR);
    const last = parts[parts.length - 1];

    const local = parts.length === 1 ? fn?.locals[last]?.string : undefined;

    // `let x = f(x)` : une locale qui se référence elle-même bouclerait.
    if (local && !local.some((p) => 'reference' in p && p.reference === last))
      return { text: local, file, callable: fn, type };

    const field = type?.fields.find((x) => x.name === last);

    if (field && (parts.length === 1 || parts.length !== ref.split(MEMBER_SEPARATOR).length)) {
      if (field.value) return { text: field.value, file, type };
      const v = field.annotations.find((a) => a.name === 'Value' || a.name === 'ConfigProperty');
      const arg = v?.properties.value ?? v?.properties.name;

      if (arg?.string)
        return v!.name === 'Value'
          ? { text: arg.string, file }
          : { text: [{ literal: `\${${(arg.string[0] as any).literal}}` }], file };

      const injected = this.injectedValue(type!, last);

      if (injected) return { text: injected, file };
    }

    return this.refElsewhere(parts, file, ref, last);
  }

  /** Champ injecté par constructeur : on suit l'annotation @Value du paramètre. */
  private injectedValue(type: TypeDecl, field: string): Str | undefined {
    for (const c of type.methods.filter((m) => m.kind === 'constructor')) {
      const a = c.assigns.find((x) => x.field === field);
      const p = a && c.parameters.find((x) => x.name === a.value);
      const pv = p?.annotations.find((x) => x.name === 'Value')?.properties.value?.string;

      if (pv) return pv;
    }

    return undefined;
  }

  private functionNamed(ref: string, type: TypeDecl | undefined, file: FileFacts) {
    const m = THIS_FIELD.exec(ref);
    const own = m ? type?.methods.find((x) => x.name === m[1]) : undefined;
    const far = m || ref.includes('.') ? undefined : file.imports.find((i) => i.local === ref);
    const seen = new Set<string>();

    const find = (f: FileFacts | undefined, name: string): { file: FileFacts; x: Fn } | undefined => {
      if (!f || seen.has(f.path)) return undefined;
      seen.add(f.path);
      const x = f.functions.find((y) => y.name === name);

      if (x) return { file: f, x };

      for (const r of f.reexports)
        if (r.source && (r.local === name || r.local === '*')) {
          const y = find(this.resolveTsImport(r.source, f.path)?.file, r.local === '*' ? name : r.name);

          if (y) return y;
        }

      return undefined;
    };

    const out = far
      ? find(this.resolveTsImport(far.source, file.path)?.file, far.name)
      : m
        ? undefined
        : find(file, ref);

    const hit = own ? { file: file, x: own } : out;

    return { hit, own };
  }

  private refElsewhere(parts: string[], file: FileFacts, ref: string, last: string): Found | undefined {
    const qualified = parts.slice(-2).join('.');
    const own = file.constants[ref] ?? file.constants[qualified] ?? file.constants[last];

    if (own && !(own.length === 1 && 'reference' in own[0] && own[0].reference === ref))
      return { text: own, file };
    // Constante d'un autre fichier : via l'import, sinon via le type qui la qualifie.
    const root = parts[0];
    const imp = file.imports.find((i) => i.local === root);

    if (imp && file.lang === 'typescript') {
      const seen = new Set<string>();

      const find = (f: FileFacts | undefined): { text: Str; file: FileFacts } | undefined => {
        if (!f || seen.has(f.path)) return undefined;
        seen.add(f.path);
        const s = f.constants[ref] ?? f.constants[qualified] ?? f.constants[imp.name] ?? f.constants[last];

        if (s) return { text: s, file: f };

        for (const r of f.reexports)
          if (r.source) {
            const x = find(this.resolveTsImport(r.source, f.path)?.file);

            if (x) return x;
          }

        return undefined;
      };

      return find(this.resolveTsImport(imp.source, file.path)?.file);
    }

    return this.refStatic({ parts, file, last, root, imported: imp });
  }

  private refStatic({ parts, file, last, root, imported: imp }: RefStaticInput): Found | undefined {
    const owner = parts.length > 1 ? this.resolve(parts[parts.length - 2], file.path) : undefined;
    const ownerFile = owner && this.byPath.get(owner.file)!;

    if (ownerFile?.constants[last]) return { text: ownerFile.constants[last], file: ownerFile, type: owner };
    const staticImp = file.imports.find((i) => i.local === last);

    if (file.lang === 'java' && staticImp) {
      const cls = staticImp.source.split('.').pop()!;
      const t = (this.#byName.get(cls) ?? []).find((x) => x.lang === 'java');
      const tf = t && this.byPath.get(t.file)!;

      if (tf?.constants[last]) return { text: tf.constants[last], file: tf };
    }

    if (file.lang === 'rust' && CONSTANT_NAME.test(last)) {
      const crate =
        root === 'crate' || (parts.length === 1 && !imp) ? undefined : (imp?.source ?? root).split('::')[0];

      const c = this.files.filter(
        (f) =>
          f.lang === 'rust' &&
          f.constants[last] &&
          (f.project === file.project ||
            this.projects.find((p) => p.id === f.project)!.name.replace(DASHES, '_') === crate),
      );

      if (c.length === 1) return { text: c[0].constants[last], file: c[0] };
    }

    return undefined;
  }

  /** Toutes les unités de code, avec leur type porteur. */
  *units(): Generator<{ file: FileFacts; callable: Fn; type?: TypeDecl }> {
    for (const file of this.files) {
      yield { file, callable: file.top };
      for (const fn of file.functions) yield { file, callable: fn };
    }

    for (const type of this.types)
      for (const fn of type.methods) yield { file: this.homeOf(type, fn), callable: fn, type };
  }

  /** Types internes instanciés par une fonction, avec la ligne. */
  creates(fn: Fn, file: string): { type: TypeDecl; line: number }[] {
    const out: { type: TypeDecl; line: number }[] = [];

    for (const c of fn.calls) {
      let n: string | undefined;

      if (c.isNew) n = c.name;
      else if (
        c.receiver &&
        TYPE_PATH.test(c.receiver) &&
        file.endsWith('.rs') &&
        CONSTRUCTOR_NAME.test(c.name)
      )
        n = c.receiver;
      const t = n && this.resolve(head(n), file);

      if (t) out.push({ type: t, line: c.line });
    }

    return out;
  }

  typeEdges(): TypeEdge[] {
    const seen = new Map<string, TypeEdge>();
    const RANK = { extends: 4, implements: 4, creates: 3, holds: 2, uses: 1 };

    const add = (from: TypeDecl, to: TypeDecl | undefined, kind: TypeEdge['kind']) => {
      if (!to || to === from) return;
      const k = `${from.id}\0${to.id}`;
      const old = seen.get(k);

      if (!old || RANK[kind] > RANK[old.kind]) seen.set(k, { from: from.id, to: to.id, kind });
    };

    for (const t of this.types) {
      const r = (n: string) => this.resolve(n, t.file);

      for (const s of t.extends)
        add(t, r(head(s)), r(head(s))?.kind === 'trait' && t.kind !== 'trait' ? 'implements' : 'extends');
      for (const s of t.implements) add(t, r(head(s)), 'implements');
      for (const s of this.#traits.get(t.id) ?? []) add(t, s, 'implements');
      for (const fd of t.fields) for (const i of idents(fd.type)) add(t, r(i), 'holds');
      for (const b of Object.values(t.typeParams)) for (const i of idents(b)) add(t, r(i), 'uses');
      for (const s of [...t.extends, ...t.implements]) for (const i of idents(s)) add(t, r(i), 'uses');

      for (const m of t.methods) {
        for (const c of this.creates(m, t.file)) add(t, c.type, 'creates');
        for (const x of [m.returnType, ...m.parameters.map((p) => p.type)])
          for (const i of idents(x)) add(t, r(i), 'uses');
        for (const i of m.references) add(t, r(i), 'uses');
      }
    }

    return [...seen.values()];
  }
}

const ROOT = '(racine)';
const inside = (f: FileFacts): string => (f.project === '.' ? f.path : f.path.slice(f.project.length + 1));

/** Un fichier posé directement à la source d'un module TypeScript : point d'entrée, ou code commun à tous les dossiers. */
export const isTop = (f: FileFacts): boolean =>
  f.lang === 'typescript' && (f.module === ROOT || f.module === inside(f).split('/')[0]);

/** `src/lib` seul est une convention (Nx). À côté de `src/page`, c'est un dossier comme un autre : ces modules-là. */
export function libApart(files: FileFacts[]): Set<string> {
  const dirs = new Map<string, Set<string>>();

  for (const f of files) {
    const d = f.lang === 'typescript' && SRC_SUBFOLDER.exec(inside(f))?.[1];

    if (d && !SHELL_FOLDER.test(d))
      (dirs.get(f.project) ?? dirs.set(f.project, new Set()).get(f.project)!).add(d);
  }

  return new Set([...dirs].filter(([, d]) => d.has('lib') && d.size > 1).map(([p]) => p));
}

const GLUE = /^(src|lib|main|java|app|index|mod)$/;

/** Dossier du fichier dans son module. `lib` : `src/lib` y côtoie d'autres dossiers, il en est donc un comme eux. */
export function moduleName(f: FileFacts, project: Project, lib = false): string {
  const rel = project.id === '.' ? f.path : f.path.slice(project.id.length + 1);

  if (f.lang === 'java') return f.packageName || '(défaut)';

  if (f.lang === 'rust') {
    const p = rel.replace(SRC_PREFIX, '').replace(RUST_EXTENSION, '').replace(MOD_FILE, '');

    return CRATE_ROOT_FILE.test(p) ? 'crate' : p.replace(SLASHES, '::');
  }

  const seg = P.dirname(rel).split('/');
  const top = seg[0] === '.' ? ROOT : seg[0];

  while (seg.length && (GLUE.test(seg[0]) || seg[0] === '.') && !(lib && seg[0] === 'lib')) seg.shift();

  return seg.join('/') || top;
}
