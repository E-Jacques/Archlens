// Ce que les patterns doivent voir au-delà des classes : variantes écrites en objets, fonctions qui s'en servent, familles, façades.
import type { Argument, Call, FileFacts, Callable, SourceLocation, TypeDeclaration } from '../model.ts';
import type { Index } from '../analysis/index.ts';
import { Resolver, type Target } from '../analysis/resolver.ts';

const MAX_WALK_DEPTH = 3;
const MIN_FOLDERS = 3;

const OBJECT_TABLE_TYPE = /\[\]|\b(Array|Record|Partial|ReadonlyArray)</;
const NEW_TYPE = /^new ([\w$]+)/;
const IDENTIFIER = /^[\w$]+$/;
const DOLLARS = /\$/g;
const FRAMEWORK_ENTRY = /^(Component|Controller|RestController)$/;
const LAST_WORD = /[A-Z][a-z]*$/;
const LOWERCASE = /[a-z]/;
const TRAILING_UNDERSCORE = /_$/;

/** Une réalisation d'un contrat : une classe, ou un objet littéral typé. */
export interface Variant {
  name: string;
  typeId?: string;
  loc: SourceLocation;
  range?: [file: string, start: number, end: number];
}
/** Du code qui appelle un contrat sans savoir quelle variante répond. */
export interface User {
  name: string;
  type?: TypeDeclaration;
  loc: SourceLocation;
  method: string;
}
export interface Family {
  name: string;
  parts: { contract: TypeDeclaration; variant: Variant }[];
  loc: SourceLocation;
  table: string;
  file: string;
}
export interface Kit {
  subject: { id?: string; name: string; project: string; loc: SourceLocation };
  families: Family[];
  chooser?: { name: string; loc: SourceLocation };
}
export interface Front {
  subject: { id?: string; name: string; project: string; loc: SourceLocation };
  folders: { name: string; calls: string[]; loc: SourceLocation }[];
  callers: { name: string; loc: SourceLocation }[];
  /** Dossiers que ses appelants utilisent aussi sans passer par elle. */ around: string[];
}

interface Unit {
  file: FileFacts;
  callable: Callable;
  type?: TypeDeclaration;
}
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const CHOICE = /\b(if|switch|case|match|find|filter)\b|\?/;

const promised = (type: TypeDeclaration) =>
  type.methods.filter((callable) => callable.isAbstract && callable.kind === 'method');

const label = (unit: Unit) =>
  unit.type
    ? `${unit.type.name}.${unit.callable.name}`
    : unit.callable.kind === 'module'
      ? unit.file.path.split('/').pop()!
      : unit.callable.name;

const at = (unit: Unit): SourceLocation => ({ file: unit.file.path, line: unit.callable.line });

export class Shapes {
  readonly #index: Index;
  readonly #resolver: Resolver;
  readonly #objects = new Map<string, Variant[]>();
  /** Constante qui réalise un contrat : fichier et nom → contrat. */
  readonly #constants = new Map<string, { contract: TypeDeclaration; variant: Variant }>();
  #users?: Map<string, User[]>;

  constructor(index: Index) {
    this.#index = index;
    this.#resolver = new Resolver(index);

    for (const file of index.files)
      for (const [name, object] of Object.entries(file.objects ?? {})) {
        const type = object.type ? index.typeIn(object.type, { file: file.path }) : undefined;

        if (!type || !promised(type).length) continue;

        const keep = (name: string, argument: Argument) => {
          if (!promised(type).some((callable) => argument.properties?.[callable.name])) return undefined;

          const variant: Variant = {
            name,
            loc: { file: file.path, line: object.line },
            range: [file.path, argument.start, argument.end],
          };

          (this.#objects.get(type.id) ?? this.#objects.set(type.id, []).get(type.id)!).push(variant);

          return variant;
        };

        const whole = keep(name, object.value);

        if (whole) this.#constants.set(`${file.path}|${name}`, { contract: type, variant: whole });
        // Une table de variantes : `const RULES: Rule[] = [{ check() {} }, …]`.
        else if (OBJECT_TABLE_TYPE.test(object.type))
          for (const [key, argument] of object.value.items?.map((argument, index): [string, Argument] => [
            `${name}[${index}]`,
            argument,
          ]) ??
            Object.entries(object.value.properties ?? {}).map(([key, argument]): [string, Argument] => [
              `${name}.${key}`,
              argument,
            ]))
            keep(key, argument);
      }
  }

  objectsOf(type: TypeDeclaration): Variant[] {
    return this.#objects.get(type.id) ?? [];
  }

  /** Qui appelle ce contrat à travers son type. */
  usersOf(type: TypeDeclaration): User[] {
    if (!this.#users) {
      const users = (this.#users = new Map<string, User[]>());
      const open = this.openTypes();

      const ids = new Set(open.map((type) => type.id));
      const names = new Set(open.flatMap((type) => promised(type).map((callable) => callable.name)));

      for (const unit of this.#index.units())
        for (const call of unit.callable.calls) {
          if (!call.receiver || !names.has(call.name)) continue;
          const target = this.#reach(call, unit);

          const type =
            target && [target.via, target.self, target.owner].find((type) => type && ids.has(type.id));

          if (!type || (unit.type && (unit.type === type || this.#index.isSubtype(unit.type, type))))
            continue;
          // Une variante qui s'appelle elle-même ne se sert pas du contrat.
          if (
            this.objectsOf(type).some(
              (variant) =>
                variant.range![0] === unit.file.path &&
                call.start >= variant.range![1] &&
                call.end <= variant.range![2],
            )
          )
            continue;
          const list = users.get(type.id) ?? users.set(type.id, []).get(type.id)!;

          if (!list.some((user) => user.name === label(unit) && user.loc.file === unit.file.path))
            list.push({
              name: label(unit),
              type: unit.type,
              loc: {
                file: unit.file.path,
                line: unit.callable.kind === 'module' ? call.line : unit.callable.line,
              },
              method: call.name,
            });
        }
    }

    return this.#users.get(type.id) ?? [];
  }

  /** Les contrats qui ont au moins deux variantes. */
  private openTypes(): TypeDeclaration[] {
    return this.#index.types.filter(
      (type) =>
        promised(type).length &&
        this.#index.allSubtypes(type).filter((type) => !type.isAbstract).length +
          this.objectsOf(type).length >
          1,
    );
  }

  #reach(call: Call, unit: Unit): Target | undefined {
    return this.#resolver.call(call, {
      file: unit.file,
      callable: unit.callable,
      owner: unit.type,
      self: unit.type,
    });
  }

  /** Des objets qui fournissent les mêmes pièces, chacun dans sa version. */
  kits(): Kit[] {
    const groups = new Map<string, Family[]>();

    for (const file of this.#index.files)
      for (const [table, object] of Object.entries(file.objects ?? {})) {
        this.collectFamilies(file, groups, object, table);
      }

    const out: Kit[] = [];

    for (const all of groups.values()) {
      const families = all.filter(
        (family, index) =>
          !all
            .slice(0, index)
            .some((otherFamily) =>
              family.parts.some((part) =>
                otherFamily.parts.some((otherPart) => otherPart.variant === part.variant),
              ),
            ),
      );

      if (families.length < 2) continue;
      this.pushKit(families, out);
    }

    return out;
  }

  private pushKit(families: Family[], out: Kit[]) {
    const contracts = families[0].parts.map((part) => part.contract);

    const shape = this.#index.types.find(
      (type) =>
        type.isAbstract &&
        contracts.every((otherType) =>
          type.fields.some((field) => this.#index.typeIn(field.type, type) === otherType),
        ),
    );

    const file = this.#index.byPath.get(families[0].file)!;

    out.push({
      subject: shape
        ? {
            id: shape.id,
            name: shape.name,
            project: shape.project,
            loc: { file: shape.file, line: shape.line },
          }
        : { name: families[0].table, project: file.project, loc: families[0].loc },
      families,
      chooser: this.#chooser(families),
    });
  }

  private collectFamilies(
    file: FileFacts,
    groups: Map<string, Family[]>,
    object: { type: string; value: Argument; line: number },
    table: string,
  ): void {
    const visit = (argument: Argument, depth: number) => {
      const parts = Object.values(argument.properties ?? {}).flatMap((argument) =>
        this.#part(argument, file),
      );

      const contracts = [...new Set(parts.map((part) => part.contract.id))].sort();

      if (contracts.length > 1 && contracts.length === parts.length) {
        const key = contracts.join('|');

        (groups.get(key) ?? groups.set(key, []).get(key)!).push({
          name:
            common(parts.map((part) => part.variant.name)) ??
            (argument === object.value ? table : `${table} (${parts[0].variant.name})`),
          parts,
          loc: { file: file.path, line: object.line },
          table,
          file: file.path,
        });
      }

      if (depth < MAX_WALK_DEPTH)
        for (const otherArgument of [...(argument.items ?? []), ...Object.values(argument.properties ?? {})])
          visit(otherArgument, depth + 1);
    };

    visit(object.value, 0);
  }
  #part(argument: Argument, file: FileFacts): { contract: TypeDeclaration; variant: Variant }[] {
    const made = NEW_TYPE.exec(argument.text)?.[1];

    if (made) {
      const type = this.#index.resolve(made, file.path);
      const foundType = type && this.#index.supers(type).find((type) => promised(type).length);

      return foundType
        ? [
            {
              contract: foundType,
              variant: { name: type!.name, typeId: type!.id, loc: { file: type!.file, line: type!.line } },
            },
          ]
        : [];
    }

    if (!IDENTIFIER.test(argument.text)) return [];
    const own = this.#constants.get(`${file.path}|${argument.text}`);

    if (own) return [own];
    const imported = file.imports.find((imported) => imported.local === argument.text);

    const callable =
      imported &&
      this.#resolver.exported(this.#index.resolveTsImport(imported.source, file.path)?.file, imported.name);

    const far = callable?.value && this.#constants.get(`${callable.file.path}|${callable.value}`);

    return far ? [far] : [];
  }
  /** Le code qui prend une famille plutôt qu'une autre. */
  #chooser(families: Family[]): Kit['chooser'] {
    const tables = [...new Set(families.map((family) => family.table))];
    const need = Math.min(2, tables.length);

    const sees = (file: FileFacts, name: string) =>
      families.some((family) => family.table === name && family.file === file.path) ||
      file.imports.some((imported) => imported.local === name);

    for (const unit of this.#index.units()) {
      if (unit.file.lang !== 'typescript' || !CHOICE.test(unit.callable.body)) continue;
      if (
        tables.filter(
          (table) =>
            sees(unit.file, table) &&
            new RegExp(`(?<![\\w$.])${table.replace(DOLLARS, '\\$')}(?![\\w$])`).test(unit.callable.body),
        ).length >= need
      )
        return { name: label(unit), loc: at(unit) };
    }

    return undefined;
  }

  /** Fonctions publiques qui coordonnent au moins trois dossiers de leur module, et que l'extérieur appelle. */
  fronts(): Front[] {
    const reached = new Map<Unit, { callable: Callable; file: FileFacts }[]>();
    const callers = new Map<Callable, Unit[]>();

    for (const unit of this.#index.units()) {
      this.recordDependencies(unit, reached, callers);
    }

    const byFile = new Map<string, Set<string>>();

    for (const [unit, to] of reached)
      for (const otherUnit of to)
        (byFile.get(unit.file.path) ?? byFile.set(unit.file.path, new Set()).get(unit.file.path)!).add(
          folderOf(otherUnit.file.path),
        );
    const single = this.#index.projects.filter((project) => project.files).length < 2;
    const out = new Map<string, Front>();

    for (const [unit, to] of reached) {
      recordFront({ unit, to, callers, single, byFile, out });
    }

    return [...out.values()];
  }

  private recordDependencies(
    unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration },
    reached: Map<Unit, { callable: Callable; file: FileFacts }[]>,
    callers: Map<Callable, Unit[]>,
  ): void {
    const to = new Map<Callable, FileFacts>();

    for (const call of unit.callable.calls) {
      const target = this.#reach(call, unit);

      // Se servir d'un contrat reçu en paramètre n'est pas coordonner le dossier où il est écrit.
      if (target && target.callable !== unit.callable && !target.callable.isAbstract && !target.via)
        to.set(target.callable, target.file);
    }

    reached.set(
      unit,
      [...to].map(([callable, file]) => ({ callable, file })),
    );

    for (const callable of to.keys())
      (callers.get(callable) ?? callers.set(callable, []).get(callable)!).push(unit);
  }
}

interface RecordFrontInput {
  unit: Unit;
  to: { callable: Callable; file: FileFacts }[];
  callers: Map<Callable, Unit[]>;
  single: boolean;
  byFile: Map<string, Set<string>>;
  out: Map<string, Front>;
}

function recordFront({ unit, to, callers, single, byFile, out }: RecordFrontInput): void {
  if (
    unit.callable.visibility !== 'public' ||
    unit.callable.kind === 'module' ||
    unit.callable.kind === 'constructor' ||
    unit.type?.markup ||
    unit.type?.annotations.some((annotation) => FRAMEWORK_ENTRY.test(annotation.name))
  )
    return;
  const home = folderOf(unit.file.path);
  const folders = new Map<string, Callable[]>();
  const first = new Map<string, SourceLocation>();

  for (const otherUnit of to) {
    const folder = folderOf(otherUnit.file.path);

    if (folder === home || otherUnit.file.project !== unit.file.project) continue;
    (folders.get(folder) ?? folders.set(folder, []).get(folder)!).push(otherUnit.callable);
    if (!first.has(folder)) first.set(folder, { file: otherUnit.file.path, line: otherUnit.callable.line });
  }

  if (folders.size < MIN_FOLDERS) return;

  const from = (callers.get(unit.callable) ?? []).filter((otherUnit) =>
    single
      ? folderOf(otherUnit.file.path) !== home && !folders.has(folderOf(otherUnit.file.path))
      : otherUnit.file.project !== unit.file.project,
  );

  if (!from.length) return;
  const { key, front } = frontOf({ folders, from, byFile, unit, first });

  const old = out.get(key);

  if (!old || old.folders.length < front.folders.length) out.set(key, front);
}

interface FrontOfInput {
  folders: Map<string, Callable[]>;
  from: Unit[];
  byFile: Map<string, Set<string>>;
  unit: Unit;
  first: Map<string, SourceLocation>;
}

function frontOf({ folders, from, byFile, unit, first }: FrontOfInput) {
  const names = shorten([...folders.keys()]);

  const around = [...folders.keys()]
    .filter((key) => from.some((unit) => byFile.get(unit.file.path)?.has(key)))
    .map((key) => names.get(key)!);

  const key = unit.type?.id ?? `${unit.file.path}|${unit.callable.name}`;

  const front: Front = {
    subject: {
      id: unit.type?.id,
      name: unit.type?.name ?? unit.callable.name,
      project: unit.file.project,
      loc: at(unit),
    },
    around,
    folders: [...folders].map(([text, functions]) => ({
      name: names.get(text)!,
      calls: functions.map((callable) => callable.name),
      loc: first.get(text)!,
    })),
    callers: from.map((unit) => ({ name: label(unit), loc: at(unit) })),
  };

  return { key, front };
}

/** `angularRouter`, `angularView` → `angular`. */
function common(names: string[]): string | undefined {
  let count = 0;

  while (names.every((name) => name[count] && name[count] === names[0][count])) count++;

  const text = names[0]
    .slice(0, count)
    .replace(LAST_WORD, (tail) => (names.every((name) => !LOWERCASE.test(name[count] ?? '')) ? tail : ''));

  return text.length > 2 ? text.replace(TRAILING_UNDERSCORE, '') : undefined;
}

/** Dossiers sans ce qu'ils ont tous en commun : `packages/core/src/review` → `review`. */
function shorten(folders: string[]): Map<string, string> {
  const parts = folders.map((folder) => folder.split('/'));
  let count = 0;

  while (parts.every((segments) => segments.length > count + 1 && segments[count] === parts[0][count]))
    count++;

  return new Map(folders.map((folder, index) => [folder, parts[index].slice(count).join('/') || folder]));
}
