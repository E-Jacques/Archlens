import { CLOSING, OPENING } from '../text.ts';
import type { Argument, Call, FileFacts, Callable, TypeDeclaration } from '../model.ts';
import { identifiers, type Index } from './index.ts';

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

/** Appels Rust qui rendent la même valeur, erreurs enrichies comprises (`context` d'anyhow). */
const TRANSPARENT_CALL =
  /^(new|default|lock|read|write|unwrap|expect|context|with_context|wrap_err|wrap_err_with|map_err)$/;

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
  callable: Callable;
  owner?: TypeDeclaration;
  self?: TypeDeclaration;
  via?: TypeDeclaration;
}
/** Classe d'une expression. `box` : c'est une collection ou un Optional de cette classe. `cls` : la classe elle-même. */
interface Value {
  type: TypeDeclaration;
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
export const isDouble = (type: TypeDeclaration): boolean =>
  DOUBLE.test(type.name) || TEST_DOUBLE_PATH.test(type.file);
export const isLambda = (text: string) => INLINE_FUNCTION.test(text);
export const isReference = (text: string) => REFERENCE.test(text) && !LITERAL_WORD.test(text);

/** Coupe `a.b(c.d()).e` en `a`, `b(c.d())`, `e`. */
function segments(text: string): string[] {
  const out: string[] = [];
  let current = '';
  let depth = 0;
  let quote = '';

  for (let index = 0; index < text.length; index++) {
    const character = text[index];

    if (quote) {
      current += character;
      if (character === '\\') current += text[++index] ?? '';
      else if (character === quote) quote = '';
      continue;
    }

    if (character === '"' || character === '`' || (character === "'" && text.indexOf("'", index + 1) > 0)) {
      quote = character;
      current += character;
      continue;
    }

    if (OPENING.includes(character)) depth++;
    if (CLOSING.includes(character)) depth--;
    if (
      !depth &&
      (character === '.' ||
        (character === ':' && text[index + 1] === ':') ||
        (character === '?' && text[index + 1] === '.'))
    ) {
      if (character !== '.') index++;
      out.push(current);
      current = '';
    } else current += character;
  }

  out.push(current);

  return out.map((text) => text.trim()).filter(Boolean);
}

/** Arguments génériques de premier niveau : `Map<K, List<V>>` → `K`, `List<V>`. */
function generics(text: string): string[] {
  const start = text.indexOf('<');
  const end = text.lastIndexOf('>');

  if (start < 0 || end < start) return [];
  const out: string[] = [];
  let current = '';
  let depth = 0;

  for (const character of text.slice(start + 1, end)) {
    if (character === '<' || OPENING.includes(character)) depth++;
    if (character === '>' || CLOSING.includes(character)) depth--;
    if (character === ',' && !depth) {
      out.push(current);
      current = '';
    } else current += character;
  }

  return [...out, current].map((text) => text.trim()).filter(Boolean);
}

interface NameInScopeInput {
  callable: Callable;
  id: string;
  at: Target;
  depth: number;
  owner: TypeDeclaration | undefined;
  file: FileFacts;
}

const NEW_PREFIX = 'new ';

/** Début d'une expression : sa valeur, et l'indice du dernier segment consommé. */
interface Start {
  value: Value | undefined;
  index: number;
}

const start = (type: TypeDeclaration | undefined): Start => ({ value: type && { type }, index: 0 });

interface CallOnSelfInput {
  at: Target;
  call: Pick<Call, 'name' | 'receiver' | 'isNew'> & { argumentList: Argument[] };
  argumentCount: number;
  owner: TypeDeclaration | undefined;
  file: FileFacts;
}

export class Resolver {
  readonly #index: Index;
  constructor(index: Index) {
    this.#index = index;
  }

  type(
    text: string | undefined,
    file: string,
    parameters: Record<string, string> = {},
    depth = 0,
  ): Value | undefined {
    if (!text || depth > MAX_TYPE_DEPTH) return undefined;

    const otherText = text.trim().replace(TYPE_MODIFIERS, '');

    if (PARENTHESIZED.test(otherText)) return this.type(otherText.slice(1, -1), file, parameters, depth + 1);

    if (ARRAY_SUFFIX.test(otherText)) {
      const value = this.type(otherText.slice(0, -2), file, parameters, depth + 1);

      return value && { type: value.type, box: true };
    }

    const name = TYPE_NAME.exec(otherText)?.[0].split(PATH_SEPARATOR).pop() ?? '';
    const own = parameters[name] ? undefined : this.#index.resolve(name, file);

    if (own) {
      // `type LoanId = Loan['id']` ou `type Repo = JpaRepo` : on suit l'alias simple.
      const alias = own.kind === 'alias' && own.fields[0]?.name === '=' ? own.fields[0].type : undefined;

      return (alias && SIMPLE_NAME.test(alias) && this.type(alias, own.file, {}, depth + 1)) || { type: own };
    }

    if (parameters[name]) return this.type(parameters[name], file, {}, depth + 1);
    const argumentList = generics(otherText);

    if (BOX.test(name) || THIN.test(name)) {
      const value = this.type(argumentList.at(MAP_SUFFIX.test(name) ? -1 : 0), file, parameters, depth + 1);

      return value && { type: value.type, box: value.box || BOX.test(name) };
    }

    if (UNION.test(otherText) && !argumentList.length)
      for (const part of otherText.split('|')) {
        const value = this.type(part, file, parameters, depth + 1);

        if (value) return value;
      }

    return undefined;
  }

  /** Méthode d'une classe ou de ses parents ; à nombre d'arguments égal si elle est surchargée. */
  #own(
    type: TypeDeclaration,
    name: string,
    argumentCount?: number,
    seen = new Set<string>(),
  ): { callable: Callable; owner: TypeDeclaration } | undefined {
    if (seen.has(type.id)) return undefined;
    seen.add(type.id);

    const candidates = type.methods.filter(
      (callable) => callable.name === name && callable.kind === 'method',
    );

    const concrete = candidates.filter((callable) => !callable.isAbstract);
    const pool = concrete.length ? concrete : candidates;

    const callable =
      (argumentCount === undefined
        ? undefined
        : pool.find((callable) => callable.parameters.length === argumentCount)) ?? pool[0];

    if (callable && !callable.isAbstract) return { callable, owner: type };

    let open: { callable: Callable; owner: TypeDeclaration } | undefined = callable && {
      callable,
      owner: type,
    };

    for (const otherType of this.#index.supers(type)) {
      const found = this.#own(otherType, name, argumentCount, seen);

      if (found && !found.callable.isAbstract) return found;
      open ??= found;
    }

    return open;
  }

  /** La méthode que l'appel atteint : l'implémentation d'une interface quand elle est la seule. */
  method(type: TypeDeclaration, name: string, argumentCount?: number): Target | undefined {
    const at = (
      found: { callable: Callable; owner: TypeDeclaration },
      self: TypeDeclaration,
      via?: TypeDeclaration,
    ): Target => ({
      file: this.#index.homeOf(found.owner, found.callable),
      callable: found.callable,
      owner: found.owner,
      self,
      via,
    });

    const found = this.#own(type, name, argumentCount);

    if (!found) return undefined;
    if (!found.callable.isAbstract && !type.isAbstract) return at(found, type);

    const all = this.#index
      .allSubtypes(type)
      .filter((type) => !type.isAbstract)
      .flatMap((subject) => {
        const callable = this.#own(subject, name, argumentCount);

        return callable && !callable.callable.isAbstract ? [{ subject, found: callable }] : [];
      });

    // Un double de test ne compte pas quand une vraie implémentation existe.
    const kept = all.filter(({ subject: type }) => !isDouble(type));
    const real = kept.length ? kept : all;

    if (real.length === 1) return at(real[0].found, real[0].subject, type);

    return at(found, type);
  }

  /** Fonction ou constante exportée d'un fichier TypeScript, à travers ses réexports. */
  exported(
    file: FileFacts | undefined,
    name: string,
    seen = new Set<string>(),
  ): { file: FileFacts; callable?: Callable; value?: string } | undefined {
    if (!file || seen.has(file.path)) return undefined;
    seen.add(file.path);
    const real = file.reexports.find((imported) => !imported.source && imported.local === name)?.name ?? name;
    const callable = file.functions.find((callable) => callable.name === real);

    if (callable) return { file, callable };
    if (file.top.locals[real]) return { file, value: real };

    for (const imported of file.reexports) {
      if (!imported.source || (imported.local !== name && imported.local !== '*')) continue;

      const callable = this.exported(
        this.#index.resolveTsImport(imported.source, file.path)?.file,
        imported.local === '*' ? name : imported.name,
        seen,
      );

      if (callable) return callable;
    }

    return undefined;
  }
  #imported(name: string, file: FileFacts) {
    const imported = file.lang === 'typescript' && file.imports.find((imported) => imported.local === name);

    return imported && imported.name !== '*'
      ? this.exported(this.#index.resolveTsImport(imported.source, file.path)?.file, imported.name)
      : undefined;
  }

  /** Fonction hors classe. `path` : le module qui la qualifie. */
  #function(name: string, file: FileFacts, path?: string): Target | undefined {
    if (path === undefined) {
      const own = file.functions.find((callable) => callable.name === name);

      if (own) return { file, callable: own };
      const callable = this.#imported(name, file);

      if (callable?.callable) return { file: callable.file, callable: callable.callable };
    } else if (file.lang === 'typescript') {
      const imported = file.imports.find((imported) => imported.local === path && imported.name === '*');

      const callable =
        imported && this.exported(this.#index.resolveTsImport(imported.source, file.path)?.file, name);

      return callable?.callable && { file: callable.file, callable: callable.callable };
    }

    if (file.lang !== 'rust') return undefined;

    const use = file.imports.find(
      (imported) => imported.local === (path === undefined ? name : path.split('::')[0]),
    );

    if (path === undefined && !use) return undefined;

    const full = (
      path === undefined
        ? use!.source
        : [...(use ? [use.source, use.name] : []), ...path.split('::').slice(use ? 1 : 0)].join('::')
    ).split('::');

    const crate = this.#index.projects.find(
      (project) => project.build === 'cargo' && project.name.replace(DASHES, '_') === full[0],
    );

    const real = path === undefined ? use!.name : name;

    const candidates = this.#index.files
      .filter((otherFile) => otherFile.lang === 'rust' && otherFile.project === (crate?.id ?? file.project))
      .flatMap((file) =>
        file.functions.filter((callable) => callable.name === real).map((callable) => ({ file, callable })),
      );

    const module = full.at(-1)!;

    return (
      candidates.find((callable) => callable.file.module.split('::').at(-1) === module) ??
      (candidates.length === 1 && (crate || CRATE_PATH_ROOT.test(full[0])) ? candidates[0] : undefined)
    );
  }

  /** Classe d'une variable, d'un champ ou du résultat d'une suite d'appels. */
  value(text: string, at: Target, depth = 0): Value | undefined {
    if (depth > MAX_LOOKUP_DEPTH) return undefined;
    const { text: otherText, free } = stripWrappers(text);

    const cast = TYPE_CAST.exec(otherText);

    if (cast && cast[2] !== 'const') return this.type(cast[2], at.file.path);
    if (isLambda(otherText)) return undefined;
    const made = NEW_TYPE.exec(otherText);
    const otherSegments = segments(made ? otherText.replace(NEW_KEYWORD, '') : otherText);

    // `new a.b.Foo()` : le nom qualifié ne fait qu'un.
    if (made) otherSegments.splice(0, made[1].split('.').length, `new ${made[1].split('.').pop()}`);
    const first = otherSegments[0] ?? '';
    let { value, index } = this.#start(otherSegments, at, depth);

    if (
      !value &&
      at.file.lang === 'rust' &&
      otherSegments.length > 1 &&
      LOWERCASE_START.test(first) &&
      otherText.includes('::')
    )
      ({ value, index } = this.#rustPath(otherSegments, at.file, depth));

    if (INDEX_ACCESS.test(first) && value && index === 0) value = { type: value.type };

    for (const segment of otherSegments.slice(index + 1)) {
      if (!value) return undefined;
      value = this.#member(value, segment, at.file, depth);
    }

    return value && free && !value.box ? { type: value.type } : value;
  }

  /** Ce que désigne le premier segment, et l'indice du dernier segment qu'il a consommé. */
  #start(segments: string[], at: Target, depth: number): Start {
    const { file, owner } = at;
    const first = segments[0] ?? '';
    const id = LEADING_NAME.exec(first)?.[0] ?? '';

    if (first.startsWith(NEW_PREFIX))
      return start(this.#index.resolve(first.slice(NEW_PREFIX.length), file.path));

    if (ANGULAR_INJECT.test(first))
      return { value: this.type(FIRST_ARGUMENT.exec(first)![1], file.path), index: 0 };

    if (OPENING_PARENTHESIS.test(first))
      return { value: this.value(first.replace(OUTER_PARENTHESES, ''), at, depth + 1), index: 0 };

    if (id === 'this' || id === 'self') return this.#startOnSelf(segments, at.self ?? owner, id);
    if (id === 'super') return start(owner && this.#index.supers(owner)[0]);

    // `useCart.getState().clear()` : un magasin Zustand, hors d'un composant.
    const store = GET_STATE_CALL.test(segments[1] ?? '') && this.#index.resolve(id, file.path);

    if (store) return { value: { type: store }, index: 1 };

    if (first.includes('(')) {
      const target = this.call({ name: id, argumentList: [] }, at, depth + 1);

      return { value: target && this.result(target, depth + 1), index: 0 };
    }

    return { value: this.#name(id, at, depth), index: 0 };
  }

  #startOnSelf(segments: string[], self: TypeDeclaration | undefined, id: string): Start {
    if (id !== segments[0] || !segments[1] || segments[1].includes('(') || !self) return start(self);
    const value = this.#field(self, segments[1].replace(INDEX_SUFFIX, ''));

    return { value: OPENING_BRACKET.test(segments[1]) && value ? { type: value.type } : value, index: 1 };
  }

  /** `pricing::total(…)`, `orders::Order::new(…)` */
  #rustPath(segments: string[], file: FileFacts, depth: number): Start {
    const index = segments.findIndex((segment) => UPPERCASE_START.test(segment));

    if (index > 0)
      return {
        ...start(this.#index.resolve(LEADING_WORD.exec(segments[index])![0], file.path)),
        index,
      };
    const classIndex = segments.findIndex((segment) => segment.includes('('));

    const target =
      classIndex > 0
        ? this.#function(
            LEADING_WORD.exec(segments[classIndex])?.[0] ?? '',
            file,
            segments.slice(0, classIndex).join('::'),
          )
        : undefined;

    return { value: target && this.result(target, depth + 1), index: classIndex };
  }

  /** La valeur après un segment de plus : champ, appel, accès indexé. */
  #member(value: Value, segment: string, file: FileFacts, depth: number): Value | undefined {
    const name = LEADING_NAME.exec(segment)?.[0] ?? '';

    // `connect(…).await.context(…)` : attendre un résultat ne change pas sa nature.
    if (file.lang === 'rust' && name === 'await') return value;
    let next: Value | undefined = value;

    if (segment.includes('(')) {
      if (value.box) return UNBOX.test(name) ? { type: value.type } : value;
      if (UPPERCASE_START.test(name)) return undefined;
      const target = this.method(value.type, name);

      // En Rust, `Foo::new(…)` et `Foo::default()` rendent un Foo, même par dérivation.
      if (target) next = this.result(target, depth + 1);
      else if (!(file.lang === 'rust' && TRANSPARENT_CALL.test(name)) && !UNBOX.test(name)) return undefined;
    } else next = this.#field(value.type, name);

    return INDEX_ACCESS.test(segment) && next ? { type: next.type } : next;
  }

  #field(type: TypeDeclaration, name: string, seen = new Set<string>()): Value | undefined {
    if (seen.has(type.id)) return undefined;
    seen.add(type.id);
    const field = type.fields.find((field) => field.name === name);

    if (field) {
      const value = this.type(field.type.replace(OPTIONAL_MARK, ''), type.file, type.typeParameters);

      if (value || field.type || !field.initializer) return value;

      return this.value(
        field.initializer,
        {
          file: this.#index.byPath.get(type.file)!,
          callable: this.#index.byPath.get(type.file)!.top,
          owner: type,
          self: type,
        },
        NEAR_THE_END,
      );
    }

    for (const otherType of this.#index.supers(type)) {
      const value = this.#field(otherType, name, seen);

      if (value) return value;
    }

    // `struct AppState(Arc<Inner>)` : une enveloppe donne accès aux champs de ce qu'elle contient.
    const inner =
      type.lang === 'rust' && type.fields.length === 1 && type.fields[0].name === '0'
        ? this.type(type.fields[0].type, type.file, type.typeParameters)
        : undefined;

    return inner && this.#field(inner.type, name, seen);
  }
  #name(id: string, at: Target, depth: number): Value | undefined {
    const { file, callable, owner } = at;
    const local = callable.locals[id];

    if (local)
      return (
        (local.type && this.type(local.type, file.path, owner?.typeParameters)) ||
        (identifiers(local.text)[0] === id && segments(local.text).length === 1
          ? undefined
          : this.value(local.text, at, depth + 1))
      );
    const parameter = callable.parameters.find((parameter) => parameter.name === id);

    if (parameter) return this.type(parameter.type, file.path, owner?.typeParameters);

    // Paramètre ouvert dès la signature : `State(state): State<AppState>`, `{ service }: Deps`.
    const open = callable.parameters.find(
      (parameter) =>
        CALL_OR_BODY.test(parameter.name) &&
        identifiers(parameter.name)
          .slice(parameter.name[0] === '{' ? 0 : 1)
          .includes(id),
    );

    if (open) {
      const value = this.type(open.type, file.path, owner?.typeParameters);

      return (
        value &&
        (open.name[0] === '{'
          ? this.#field(value.type, id)
          : GENERIC_TYPE.test(open.type)
            ? value
            : this.#field(value.type, '0'))
      );
    }

    return this.nameInScope({ callable, id, at, depth, owner, file });
  }

  private nameInScope({ callable, id, at, depth, owner, file }: NameInScopeInput): Value | undefined {
    const loop = callable.loops.find((loop) => loop.variables.includes(id));

    if (loop) {
      const value = this.value(loop.over, at, depth + 1);

      return value && { type: value.type };
    }

    if (owner && file.lang === 'java') {
      const value = this.#field(at.self ?? owner, id);

      if (value) return value;
    }

    if (UPPERCASE_START.test(id)) {
      const type = this.#index.resolve(id, file.path);

      if (type) return { type };
    }

    const top = (otherFile: FileFacts, name: string) =>
      otherFile.top.locals[name] && (otherFile !== file || callable !== otherFile.top)
        ? this.#name(name, { file: otherFile, callable: otherFile.top }, depth + 1)
        : undefined;

    const own = depth < MAX_LOOKUP_DEPTH ? top(file, id) : undefined;

    if (own) return own;
    const otherCallable = this.#imported(id, file);

    return otherCallable?.value && depth < MAX_LOOKUP_DEPTH
      ? top(otherCallable.file, otherCallable.value)
      : undefined;
  }
  /** Ce que rend une méthode, d'après sa signature, sinon d'après son dernier `return`. */
  result(target: Target, depth: number): Value | undefined {
    if (target.callable.returnType)
      return this.type(
        SELF_RETURN.test(target.callable.returnType) ? target.self?.name : target.callable.returnType,
        target.file.path,
        target.owner?.typeParameters,
      );
    if (target.file.lang !== 'typescript' || depth > MAX_TYPE_DEPTH) return undefined;
    const returned = [...target.callable.body.matchAll(RETURNED_EXPRESSION)].at(-1)?.[1];

    return returned
      ? this.value(returned, target, depth + 1)
      : target.callable.body.startsWith('{')
        ? undefined
        : this.value(target.callable.body, target, depth + 1);
  }

  call(
    call: Pick<Call, 'name' | 'receiver' | 'isNew'> & { argumentList: Argument[] },
    at: Target,
    depth = 0,
  ): Target | undefined {
    if (call.isNew || !MEMBER_NAME.test(call.name) || call.name === 'super') return undefined;
    const { file, owner } = at;
    const argumentCount = call.argumentList.length;

    if (call.receiver === undefined) {
      if (file.lang === 'java') {
        return this.callOnSelf({ at, call, argumentCount, owner, file });
      }

      return at.callable.locals[call.name] ||
        at.callable.parameters.some((parameter) => parameter.name === call.name)
        ? undefined
        : this.#function(call.name, file);
    }

    if (call.receiver === 'super') {
      const type = owner && this.#index.supers(owner)[0];
      const found = type && this.#own(type, call.name, argumentCount);

      return (
        found && {
          file: this.#index.homeOf(found.owner, found.callable),
          callable: found.callable,
          owner: found.owner,
          self: at.self,
        }
      );
    }

    return this.callOnValue(call.receiver, call.name, argumentCount, at, depth);
  }

  private callOnValue(
    receiver: string,
    name: string,
    argumentCount: number,
    at: Target,
    depth: number,
  ): Target | undefined {
    if (LOWERCASE_PATH.test(receiver) && !SELF_WORD.test(receiver)) {
      const target = this.#function(name, at.file, receiver);

      if (target) return target;
    }

    const sent = MUTATE_CALL.test(name) && THIS_FIELD.exec(receiver)?.[1];

    if (sent && at.self) {
      const target = this.method(at.self, `${sent}.mutate`);

      if (target) return target;
    }

    const value = this.value(receiver, at, depth + 1);

    return value && !value.box ? this.method(value.type, name, argumentCount) : undefined;
  }

  private callOnSelf({ at, call, argumentCount, owner, file }: CallOnSelfInput): Target | undefined {
    const own = at.self && this.method(at.self, call.name, argumentCount);

    if (own) return own;
    const outer = owner && OWNER_IN_ID.exec(owner.id)?.[1];
    const out = outer && this.#index.byId.get(`${owner!.file}#${outer}`);
    const near = out && this.method(out, call.name, argumentCount);

    if (near) return near;
    const imported = file.imports.find((imported) => imported.local === call.name);

    const type =
      imported &&
      this.#index.types.find(
        (type) =>
          type.lang === 'java' &&
          `${this.#index.byPath.get(type.file)!.packageName}.${type.name}` === imported.source,
      );

    return type && this.method(type, call.name, argumentCount);
  }
  /** Une fonction désignée sans être appelée : `controller.create`, `toDto`, `this.mapper.toDto`. */
  reference(text: string, at: Target): Target | undefined {
    if (!isReference(text)) return undefined;
    const match = OWNER_AND_MEMBER.exec(text);

    return this.call({ name: match ? match[2] : text, receiver: match?.[1], argumentList: [] }, at);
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
