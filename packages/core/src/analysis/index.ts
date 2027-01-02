import * as posix from '../posix.ts';
import type {
  FileFacts,
  Callable,
  Project,
  PartialText,
  TypeDeclaration,
  TypeEdge,
  Import,
} from '../model.ts';
import type { DeclaredReference, TsPaths, Workspace } from './projects.ts';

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
const SOURCE_SUBFOLDER = /^src\/([^/]+)\//;
const SHELL_FOLDER = /^(app|environments|test\w*|assets)$/;
const SOURCE_PREFIX = /^src\//;
const RUST_EXTENSION = /\.rs$/;
const RUST_MODULE_FILE = /\/mod$/;
const CRATE_ROOT_FILE = /^(lib|main)$/;
const SLASHES = /\//g;

export const identifiers = (text: string | undefined): string[] => text?.match(IDENTIFIERS) ?? [];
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

interface ReferenceStaticInput {
  parts: string[];
  file: FileFacts;
  last: string;
  root: string;
  imported: Import | undefined;
}

/** Texte trouvé, et l'endroit d'où il se lit. */
interface Found {
  text: PartialText;
  file: FileFacts;
  callable?: Callable;
  type?: TypeDeclaration;
  takes?: string[];
}

/** Résolution des noms entre fichiers, packages et modules. */
export class Index {
  readonly files: FileFacts[];
  readonly byPath: Map<string, FileFacts>;
  readonly types: TypeDeclaration[] = [];
  readonly byId = new Map<string, TypeDeclaration>();
  readonly projects: Project[];
  readonly workspace: Workspace;
  readonly #byName = new Map<string, TypeDeclaration[]>();
  readonly #cache = new Map<string, TypeDeclaration | undefined>();
  readonly #supers = new Map<string, TypeDeclaration[]>();
  readonly #subtypes = new Map<string, TypeDeclaration[]>();
  readonly #dependencies = new Map<string, Set<string>>();
  /** Traits réalisés, et fichier de chaque méthode : en Rust, un `impl` peut vivre loin du type. */
  readonly #traits = new Map<string, TypeDeclaration[]>();
  readonly #home = new Map<Callable, FileFacts>();
  readonly #npm: { name: string; id: string }[];

  constructor(files: FileFacts[], workspace: Workspace) {
    this.files = files;
    this.workspace = workspace;
    this.projects = workspace.projects;
    this.byPath = new Map(files.map((file) => [file.path, file]));
    for (const reference of workspace.declared as DeclaredReference[])
      (
        this.#dependencies.get(reference.from) ??
        this.#dependencies.set(reference.from, new Set()).get(reference.from)!
      ).add(reference.to);

    this.#npm = workspace.projects
      .filter((project) => ['npm', 'nx', 'angular'].includes(project.build))
      .flatMap((project) => [project.name, ...project.aliases].map((name) => ({ name, id: project.id })))
      .sort((first, second) => second.name.length - first.name.length);

    for (const file of files)
      for (const type of file.types) {
        type.project = file.project;
        type.module = file.module;
        this.types.push(type);
        this.byId.set(type.id, type);
        (this.#byName.get(type.name) ?? this.#byName.set(type.name, []).get(type.name)!).push(type);
      }

    this.#mergeRustImplementations();

    for (const type of this.types) {
      const parentTypes = [
        ...new Set(
          [...type.extends, ...type.implements]
            .map((parentName) => this.resolve(head(parentName), type.file))
            .concat(this.#traits.get(type.id) ?? [])
            .filter((otherType): otherType is TypeDeclaration => !!otherType && otherType !== type),
        ),
      ];

      this.#supers.set(type.id, parentTypes);
      for (const otherType of parentTypes)
        (this.#subtypes.get(otherType.id) ?? this.#subtypes.set(otherType.id, []).get(otherType.id)!).push(
          type,
        );
    }
  }

  #mergeRustImplementations(): void {
    for (const file of this.files)
      for (const implementations of file.implementations) {
        const type = this.resolve(head(implementations.type), file.path);

        if (!type) continue;

        for (const callable of implementations.methods) {
          // Self désigne le type implémenté.
          if (callable.returnType) callable.returnType = callable.returnType.replace(SELF_TYPE, type.name);

          for (const call of callable.calls) {
            if (call.isNew && call.name === 'Self') call.name = type.name;
            if (call.receiver === 'Self') call.receiver = type.name;
          }

          for (const parameter of callable.parameters)
            parameter.type = parameter.type.replace(SELF_TYPE, type.name);
        }

        type.methods.push(...implementations.methods);
        for (const [key, value] of Object.entries(implementations.typeParameters))
          type.typeParameters[key] ||= value;
        for (const callable of implementations.methods) this.#home.set(callable, file);

        if (implementations.trait) {
          type.implements.push(implementations.trait);
          const trait = this.resolve(head(implementations.trait), file.path);

          if (trait) (this.#traits.get(type.id) ?? this.#traits.set(type.id, []).get(type.id)!).push(trait);
        }
      }
  }

  /** Fichier où une méthode est écrite. */
  homeOf = (type: TypeDeclaration, callable: Callable): FileFacts =>
    this.#home.get(callable) ?? this.byPath.get(type.file)!;
  supers = (type: TypeDeclaration): TypeDeclaration[] => this.#supers.get(type.id) ?? [];
  subtypesOf = (type: TypeDeclaration): TypeDeclaration[] => this.#subtypes.get(type.id) ?? [];

  allSubtypes(type: TypeDeclaration): TypeDeclaration[] {
    const seen = new Set<TypeDeclaration>();

    const walk = (otherType: TypeDeclaration) =>
      this.subtypesOf(otherType).forEach((otherType) => {
        if (!seen.has(otherType) && otherType !== type) {
          seen.add(otherType);
          walk(otherType);
        }
      });

    walk(type);

    return [...seen];
  }

  isSubtype(first: TypeDeclaration, second: TypeDeclaration): boolean {
    return first !== second && this.allSubtypes(second).includes(first);
  }

  /** Premier type interne mentionné dans une expression de type, bornes génériques comprises. */
  typeIn(
    text: string | undefined,
    from: { file: string; typeParameters?: Record<string, string> },
  ): TypeDeclaration | undefined {
    for (const id of identifiers(text)) {
      const bound = from.typeParameters?.[id];
      const type = bound ? this.typeIn(bound, { file: from.file }) : this.resolve(id, from.file);

      if (type) return type;
    }

    return undefined;
  }

  /** Type exporté par un fichier, à travers ses réexports. */
  exported(file: FileFacts | undefined, name: string): TypeDeclaration | undefined {
    return this.#exportedType(file, name, new Set());
  }

  resolve(name: string, file: string): TypeDeclaration | undefined {
    // `withEntities`, `useCart` : un magasin se nomme parfois comme une fonction.
    if (!COMPONENT_OR_HOOK.test(name)) return undefined;
    const key = `${file}\0${name}`;

    if (this.#cache.has(key)) return this.#cache.get(key);
    const type = this.#lookup(name, file);

    this.#cache.set(key, type);

    return type;
  }

  /** À noms égaux : module courant, puis dépendances déclarées, puis candidat unique. */
  #nearest(types: TypeDeclaration[], project: string): TypeDeclaration | undefined {
    if (types.length < 2) return types[0];
    const own = types.find((type) => type.project === project);

    if (own) return own;
    const dependencies = this.#dependencies.get(project);

    return types.find((type) => dependencies?.has(type.project));
  }

  #lookup(name: string, file: string): TypeDeclaration | undefined {
    const foundFile = this.byPath.get(file);

    if (!foundFile) return undefined;
    const local = foundFile.types.find((type) => type.name === name);

    if (local) return local;
    const named = this.#byName.get(name) ?? [];
    const imported = foundFile.imports.find((imported) => imported.local === name);

    if (foundFile.lang === 'java') {
      return this.lookupJava(named, foundFile, imported);
    }

    if (foundFile.lang === 'typescript') {
      return this.lookupTypeScript(imported, file);
    }

    return this.lookupRust(imported, name, foundFile);
  }

  private lookupRust(
    imported: Import | undefined,
    name: string,
    file: FileFacts,
  ): TypeDeclaration | undefined {
    const rust = (this.#byName.get(imported?.name ?? name) ?? []).filter((type) => type.lang === 'rust');

    if (imported) {
      const first = imported.source.split('::')[0];

      if (CRATE_PATH_ROOT.test(first))
        return this.#byModule(
          rust.filter((type) => type.project === file.project),
          imported.source,
        );

      const crate = this.projects.find(
        (project) => project.build === 'cargo' && project.name.replace(DASHES, '_') === first,
      );

      if (crate)
        return this.#byModule(
          rust.filter((type) => type.project === crate.id),
          imported.source,
        );

      // Rust 2018 : `use orders::Order` peut viser un sous-module du module courant.
      return this.#byModule(
        rust.filter((type) => type.project === file.project && type.module.split('::').includes(first)),
        imported.source,
      );
    }

    // Sans `use` explicite : même module, `use super::*`, ou chemin qualifié. On n'accepte qu'un candidat non ambigu.
    const own = rust.filter((type) => type.project === file.project);
    const sameModule = own.find((type) => type.module === file.module);

    if (sameModule) return sameModule;

    const globs = file.imports
      .filter((imported) => imported.name === '*')
      .map((imported) => imported.source.split('::').pop()!);

    return (
      own.find((type) => globs.some((glob) => type.module.endsWith(glob))) ??
      (own.length === 1 ? own[0] : undefined)
    );
  }

  private lookupJava(
    named: TypeDeclaration[],
    file: FileFacts,
    imported: Import | undefined,
  ): TypeDeclaration | undefined {
    const inPackage = (packageName: string) =>
      this.#nearest(
        named.filter((type) => this.byPath.get(type.file)!.packageName === packageName),
        file.project,
      );

    if (imported) {
      const real = this.#byName.get(imported.name) ?? [];

      // `import a.b.Outer.Inner` : le « package » se termine alors par le type englobant.
      return this.#nearest(
        real.filter(
          (type) =>
            type.lang === 'java' &&
            (this.byPath.get(type.file)!.packageName === imported.source ||
              imported.source.startsWith(`${this.byPath.get(type.file)!.packageName}.`)),
        ),
        file.project,
      );
    }

    if (file.packageName !== undefined) {
      const same = inPackage(file.packageName);

      if (same) return same;
    }

    for (const imported of file.imports.filter((imported) => imported.name === '*')) {
      const type = inPackage(imported.source);

      if (type) return type;
    }

    return undefined;
  }

  private lookupTypeScript(imported: Import | undefined, file: string): TypeDeclaration | undefined {
    if (!imported) return undefined;
    const target = this.resolveTsImport(imported.source, file);

    if (!target) return undefined;

    return (
      this.#exportedType(target.file, imported.name === 'default' ? 'default' : imported.name, new Set()) ??
      this.#nearest(
        (this.#byName.get(imported.name) ?? []).filter(
          (type) => type.project === target.project && type.isExported,
        ),
        target.project,
      )
    );
  }

  #byModule(types: TypeDeclaration[], source: string): TypeDeclaration | undefined {
    const last = source.split('::').pop()!;

    return types.find((type) => type.module.split('::').pop() === last) ?? types[0];
  }

  #exportedType(file: FileFacts | undefined, name: string, seen: Set<string>): TypeDeclaration | undefined {
    if (!file || seen.has(file.path)) return undefined;
    seen.add(file.path);

    const wanted =
      name === 'default'
        ? file.reexports.find((imported) => imported.local === 'default' && !imported.source)?.name
        : name;

    const own = file.types.find((type) => type.name === wanted);

    if (own) return own;

    for (const imported of file.reexports) {
      if (!imported.source || (imported.local !== name && imported.local !== '*')) continue;

      const type = this.#exportedType(
        this.resolveTsImport(imported.source, file.path)?.file,
        imported.local === '*' ? name : imported.name,
        seen,
      );

      if (type) return type;
    }

    return undefined;
  }

  /** Le fichier désigné par un chemin sans extension, ou par un dossier. */
  #probe(path: string): { file: FileFacts; project: string } | undefined {
    const second = posix.normalize(path).replace(JS_EXTENSION, '');

    for (const character of [
      path,
      `${second}.ts`,
      `${second}.tsx`,
      `${second}.mts`,
      `${second}.cts`,
      `${second}/index.ts`,
      `${second}/index.tsx`,
      `${second}/src/index.ts`,
    ]) {
      const file = this.byPath.get(posix.normalize(character));

      if (file) return { file, project: file.project };
    }

    return undefined;
  }

  /** Module TS → fichier interne : relatif, alias `paths` de tsconfig, ou nom de paquet du monorepo. */
  resolveTsImport(source: string, from: string): { file?: FileFacts; project: string } | undefined {
    if (source.startsWith('.')) return this.#probe(posix.join(posix.dirname(from), source));

    const scopes = this.workspace.tsPaths
      .filter((paths: TsPaths) => paths.folder === '.' || from.startsWith(paths.folder + '/'))
      .sort((first, second) => second.folder.length - first.folder.length);

    for (const paths of scopes)
      for (const [pattern, targets] of Object.entries(paths.paths)) {
        const star = pattern.indexOf('*');
        let rest = '';

        if (star < 0) {
          if (pattern !== source) continue;
        } else {
          const [prefix, post] = [pattern.slice(0, star), pattern.slice(star + 1)];

          if (
            !source.startsWith(prefix) ||
            !source.endsWith(post) ||
            source.length < prefix.length + post.length
          )
            continue;
          rest = source.slice(prefix.length, source.length - post.length);
        }

        for (const target of targets) {
          const resolved = this.#probe(posix.join(paths.base, target.replace('*', rest)));

          if (resolved) return resolved;
        }
      }

    return this.resolvePackage(source, this.#probe);
  }

  private resolvePackage(
    source: string,
    probe: (path: string) => { file: FileFacts; project: string } | undefined,
  ): { file?: FileFacts; project: string } | undefined {
    const packageName = this.#npm.find(
      (npmPackage) => source === npmPackage.name || source.startsWith(npmPackage.name + '/'),
    );

    if (!packageName) return undefined;
    const subpath = source.slice(packageName.name.length + 1);

    return (
      this.#libraryEntry(posix.join(packageName.id, subpath)) ??
      (subpath
        ? (this.#probe(posix.join(packageName.id, 'src', subpath)) ??
          this.#probe(posix.join(packageName.id, subpath)))
        : (this.#probe(posix.join(packageName.id, 'src/index')) ??
          this.#probe(posix.join(packageName.id, 'index')))) ?? {
        project: packageName.id,
      }
    );
  }

  /** Ce que publie une bibliothèque Angular, ou l'un de ses points d'entrée secondaires. */
  #libraryEntry(folder: string): { file: FileFacts; project: string } | undefined {
    const declared = this.workspace.entries.get(folder);

    return (
      (declared && this.#probe(declared)) ||
      (this.#probe(posix.join(folder, 'src/public-api')) ?? this.#probe(posix.join(folder, 'src/public_api')))
    );
  }

  /** Évalue une chaîne : constantes, variables locales, `${spring}`, défauts de variables d'environnement. */
  evaluate(
    text: PartialText | undefined,
    file: FileFacts,
    callable?: Callable,
    type?: TypeDeclaration,
    depth = 0,
  ): Resolved {
    const out: Resolved = { value: '', hints: [], lead: [], complete: !!text };

    for (const part of text ?? []) {
      let resolved: Resolved | undefined;

      if ('literal' in part) resolved = this.#placeholders(part.literal, file.project, depth);
      else if (depth < MAX_REEXPORT_DEPTH) {
        const last = part.reference.replace(CALL_PARENTHESES, '').split(MEMBER_SEPARATOR).pop()!;
        const found = this.#ref(part.reference, file, callable, type);

        // `this.path(id, '/login')` : les paramètres prennent la valeur donnée.
        const text = found?.takes
          ? found.text.flatMap((otherPart): PartialText => {
              const index = 'reference' in otherPart ? found!.takes!.indexOf(otherPart.reference) : -1;

              return index < 0 ? [otherPart] : (part.argumentList?.[index] ?? []);
            })
          : found?.text;

        if (found) resolved = this.evaluate(text, found.file, found.callable, found.type, depth + 1);
        else if (part.fallback) resolved = this.evaluate(part.fallback, file, callable, type, depth + 1);
        const hint = last.replace(PRIVATE_MARK, '');

        if (resolved)
          resolved = {
            ...resolved,
            hints: [...resolved.hints, hint],
            lead: [...(resolved.lead ?? resolved.hints), hint],
          };
        else resolved = { value: `{${hint}}`, hints: [hint], lead: [hint], complete: false };
      } else resolved = { value: '{?}', hints: [], complete: false };
      if (!out.value.replace(URL_SCHEME, '').includes('/'))
        out.lead!.push(...(resolved.lead ?? resolved.hints));
      out.value += resolved.value;
      out.hints.push(...resolved.hints);
      out.complete &&= resolved.complete;
    }

    return out;
  }

  #placeholders(text: string, project: string, depth: number): Resolved {
    const config = this.projects.find((otherProject) => otherProject.id === project)?.config ?? {};
    const hints: string[] = [];
    let complete = true;

    const value = text.replace(INTERPOLATION, (_, otherKey: string, folder?: string) => {
      const key = otherKey.trim();

      hints.push(key);
      const value = config[key] ?? folder;

      if (value === undefined || depth > MAX_CONSTANT_DEPTH) {
        complete = false;

        return `{${key}}`;
      }

      const resolved = this.#placeholders(value, project, depth + 1);

      hints.push(...resolved.hints);
      complete &&= resolved.complete;

      return resolved.value;
    });

    return { value, hints, complete };
  }

  #ref(raw: string, file: FileFacts, callable?: Callable, type?: TypeDeclaration): Found | undefined {
    const reference = raw.replace(CALL_PARENTHESES, '');

    if (reference !== raw && file.lang === 'typescript') {
      const { hit, own } = this.functionNamed(reference, type, file);

      if (hit)
        return (
          hit.callable.gives && {
            text: hit.callable.gives,
            file: hit.file,
            type: own ? type : undefined,
            takes: hit.callable.parameters.map((parameter) => parameter.name),
          }
        );
    }

    const parts = reference.replace(SELF_PREFIX, '').split(MEMBER_SEPARATOR);
    const last = parts[parts.length - 1];

    const local = parts.length === 1 ? callable?.locals[last]?.string : undefined;

    // `let x = f(x)` : une locale qui se référence elle-même bouclerait.
    if (local && !local.some((part) => 'reference' in part && part.reference === last))
      return { text: local, file, callable, type };

    const field = type?.fields.find((field) => field.name === last);

    if (field && (parts.length === 1 || parts.length !== reference.split(MEMBER_SEPARATOR).length)) {
      if (field.value) return { text: field.value, file, type };

      const annotation = field.annotations.find(
        (annotation) => annotation.name === 'Value' || annotation.name === 'ConfigProperty',
      );

      const argument = annotation?.properties.value ?? annotation?.properties.name;

      if (argument?.string)
        return annotation!.name === 'Value'
          ? { text: argument.string, file }
          : { text: [{ literal: `\${${(argument.string[0] as any).literal}}` }], file };

      const injected = this.injectedValue(type!, last);

      if (injected) return { text: injected, file };
    }

    return this.referenceElsewhere(parts, file, reference, last);
  }

  /** Champ injecté par constructeur : on suit l'annotation @Value du paramètre. */
  private injectedValue(type: TypeDeclaration, field: string): PartialText | undefined {
    for (const callable of type.methods.filter((callable) => callable.kind === 'constructor')) {
      const assignment = callable.assigns.find((assign) => assign.field === field);

      const parameter =
        assignment && callable.parameters.find((parameter) => parameter.name === assignment.value);

      const text = parameter?.annotations.find((annotation) => annotation.name === 'Value')?.properties.value
        ?.string;

      if (text) return text;
    }

    return undefined;
  }

  private functionNamed(reference: string, type: TypeDeclaration | undefined, file: FileFacts) {
    const match = THIS_FIELD.exec(reference);
    const own = match ? type?.methods.find((callable) => callable.name === match[1]) : undefined;

    const far =
      match || reference.includes('.')
        ? undefined
        : file.imports.find((imported) => imported.local === reference);

    const seen = new Set<string>();

    const find = (
      file: FileFacts | undefined,
      name: string,
    ): { file: FileFacts; callable: Callable } | undefined => {
      if (!file || seen.has(file.path)) return undefined;
      seen.add(file.path);
      const callable = file.functions.find((reexported) => reexported.name === name);

      if (callable) return { file, callable };

      for (const imported of file.reexports)
        if (imported.source && (imported.local === name || imported.local === '*')) {
          const reexported = find(
            this.resolveTsImport(imported.source, file.path)?.file,
            imported.local === '*' ? name : imported.name,
          );

          if (reexported) return reexported;
        }

      return undefined;
    };

    const out = far
      ? find(this.resolveTsImport(far.source, file.path)?.file, far.name)
      : match
        ? undefined
        : find(file, reference);

    const hit = own ? { file, callable: own } : out;

    return { hit, own };
  }

  private referenceElsewhere(
    parts: string[],
    file: FileFacts,
    reference: string,
    last: string,
  ): Found | undefined {
    const qualified = parts.slice(-2).join('.');
    const own = file.constants[reference] ?? file.constants[qualified] ?? file.constants[last];

    if (own && !(own.length === 1 && 'reference' in own[0] && own[0].reference === reference))
      return { text: own, file };
    // Constante d'un autre fichier : via l'import, sinon via le type qui la qualifie.
    const root = parts[0];
    const imported = file.imports.find((imported) => imported.local === root);

    if (imported && file.lang === 'typescript') {
      const seen = new Set<string>();

      const find = (file: FileFacts | undefined): { text: PartialText; file: FileFacts } | undefined => {
        if (!file || seen.has(file.path)) return undefined;
        seen.add(file.path);

        const text =
          file.constants[reference] ??
          file.constants[qualified] ??
          file.constants[imported.name] ??
          file.constants[last];

        if (text) return { text, file };

        for (const imported of file.reexports)
          if (imported.source) {
            const reexported = find(this.resolveTsImport(imported.source, file.path)?.file);

            if (reexported) return reexported;
          }

        return undefined;
      };

      return find(this.resolveTsImport(imported.source, file.path)?.file);
    }

    return this.referenceStatic({ parts, file, last, root, imported });
  }

  private referenceStatic({ parts, file, last, root, imported }: ReferenceStaticInput): Found | undefined {
    const owner = parts.length > 1 ? this.resolve(parts[parts.length - 2], file.path) : undefined;
    const ownerFile = owner && this.byPath.get(owner.file)!;

    if (ownerFile?.constants[last]) return { text: ownerFile.constants[last], file: ownerFile, type: owner };
    const staticImported = file.imports.find((imported) => imported.local === last);

    if (file.lang === 'java' && staticImported) {
      const classId = staticImported.source.split('.').pop()!;
      const type = (this.#byName.get(classId) ?? []).find((type) => type.lang === 'java');
      const file = type && this.byPath.get(type.file)!;

      if (file?.constants[last]) return { text: file.constants[last], file };
    }

    if (file.lang === 'rust' && CONSTANT_NAME.test(last)) {
      const crate =
        root === 'crate' || (parts.length === 1 && !imported)
          ? undefined
          : (imported?.source ?? root).split('::')[0];

      const files = this.files.filter(
        (otherFile) =>
          otherFile.lang === 'rust' &&
          otherFile.constants[last] &&
          (otherFile.project === file.project ||
            this.projects.find((project) => project.id === otherFile.project)!.name.replace(DASHES, '_') ===
              crate),
      );

      if (files.length === 1) return { text: files[0].constants[last], file: files[0] };
    }

    return undefined;
  }

  /** Toutes les unités de code, avec leur type porteur. */
  *units(): Generator<{ file: FileFacts; callable: Callable; type?: TypeDeclaration }> {
    for (const file of this.files) {
      yield { file, callable: file.top };
      for (const callable of file.functions) yield { file, callable };
    }

    for (const type of this.types)
      for (const callable of type.methods) yield { file: this.homeOf(type, callable), callable, type };
  }

  /** Types internes instanciés par une fonction, avec la ligne. */
  creates(callable: Callable, file: string): { type: TypeDeclaration; line: number }[] {
    const out: { type: TypeDeclaration; line: number }[] = [];

    for (const call of callable.calls) {
      let name: string | undefined;

      if (call.isNew) name = call.name;
      else if (
        call.receiver &&
        TYPE_PATH.test(call.receiver) &&
        file.endsWith('.rs') &&
        CONSTRUCTOR_NAME.test(call.name)
      )
        name = call.receiver;
      const type = name && this.resolve(head(name), file);

      if (type) out.push({ type, line: call.line });
    }

    return out;
  }

  typeEdges(): TypeEdge[] {
    const seen = new Map<string, TypeEdge>();
    const RANK = { extends: 4, implements: 4, creates: 3, holds: 2, uses: 1 };

    const add = (from: TypeDeclaration, to: TypeDeclaration | undefined, kind: TypeEdge['kind']) => {
      if (!to || to === from) return;
      const key = `${from.id}\0${to.id}`;
      const old = seen.get(key);

      if (!old || RANK[kind] > RANK[old.kind]) seen.set(key, { from: from.id, to: to.id, kind });
    };

    for (const type of this.types) {
      const resolve = (name: string) => this.resolve(name, type.file);

      for (const parentName of type.extends)
        add(
          type,
          resolve(head(parentName)),
          resolve(head(parentName))?.kind === 'trait' && type.kind !== 'trait' ? 'implements' : 'extends',
        );
      for (const contractName of type.implements) add(type, resolve(head(contractName)), 'implements');
      for (const otherType of this.#traits.get(type.id) ?? []) add(type, otherType, 'implements');
      for (const field of type.fields)
        for (const identifier of identifiers(field.type)) add(type, resolve(identifier), 'holds');
      for (const second of Object.values(type.typeParameters))
        for (const identifier of identifiers(second)) add(type, resolve(identifier), 'uses');
      for (const parentName of [...type.extends, ...type.implements])
        for (const identifier of identifiers(parentName)) add(type, resolve(identifier), 'uses');

      for (const callable of type.methods) {
        for (const create of this.creates(callable, type.file)) add(type, create.type, 'creates');
        for (const item of [callable.returnType, ...callable.parameters.map((parameter) => parameter.type)])
          for (const identifier of identifiers(item)) add(type, resolve(identifier), 'uses');
        for (const reference of callable.references) add(type, resolve(reference), 'uses');
      }
    }

    return [...seen.values()];
  }
}

const ROOT = '(racine)';

const inside = (file: FileFacts): string =>
  file.project === '.' ? file.path : file.path.slice(file.project.length + 1);

/** Un fichier posé directement à la source d'un module TypeScript : point d'entrée, ou code commun à tous les dossiers. */
export const isTop = (file: FileFacts): boolean =>
  file.lang === 'typescript' && (file.module === ROOT || file.module === inside(file).split('/')[0]);

/** `src/lib` seul est une convention (Nx). À côté de `src/page`, c'est un dossier comme un autre : ces modules-là. */
export function libraryApart(files: FileFacts[]): Set<string> {
  const folders = new Map<string, Set<string>>();

  for (const file of files) {
    const folder = file.lang === 'typescript' && SOURCE_SUBFOLDER.exec(inside(file))?.[1];

    if (folder && !SHELL_FOLDER.test(folder))
      (folders.get(file.project) ?? folders.set(file.project, new Set()).get(file.project)!).add(folder);
  }

  return new Set(
    [...folders]
      .filter(([, subfolders]) => subfolders.has('lib') && subfolders.size > 1)
      .map(([path]) => path),
  );
}

const GLUE = /^(src|lib|main|java|app|index|mod)$/;

/** Dossier du fichier dans son module. `lib` : `src/lib` y côtoie d'autres dossiers, il en est donc un comme eux. */
export function moduleName(file: FileFacts, project: Project, isApart = false): string {
  const relative = project.id === '.' ? file.path : file.path.slice(project.id.length + 1);

  if (file.lang === 'java') return file.packageName || '(défaut)';

  if (file.lang === 'rust') {
    const path = relative
      .replace(SOURCE_PREFIX, '')
      .replace(RUST_EXTENSION, '')
      .replace(RUST_MODULE_FILE, '');

    return CRATE_ROOT_FILE.test(path) ? 'crate' : path.replace(SLASHES, '::');
  }

  const segment = posix.dirname(relative).split('/');
  const top = segment[0] === '.' ? ROOT : segment[0];

  while (
    segment.length &&
    (GLUE.test(segment[0]) || segment[0] === '.') &&
    !(isApart && segment[0] === 'lib')
  )
    segment.shift();

  return segment.join('/') || top;
}
