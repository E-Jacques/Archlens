// Ce que les patterns doivent voir au-delà des classes : variantes écrites en objets, fonctions qui s'en servent, familles, façades.
import type { Arg, Call, FileFacts, Fn, Loc, TypeDecl } from '../model.ts';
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
  loc: Loc;
  range?: [file: string, start: number, end: number];
}
/** Du code qui appelle un contrat sans savoir quelle variante répond. */
export interface User {
  name: string;
  type?: TypeDecl;
  loc: Loc;
  method: string;
}
export interface Family {
  name: string;
  parts: { contract: TypeDecl; variant: Variant }[];
  loc: Loc;
  table: string;
  file: string;
}
export interface Kit {
  subject: { id?: string; name: string; project: string; loc: Loc };
  families: Family[];
  chooser?: { name: string; loc: Loc };
}
export interface Front {
  subject: { id?: string; name: string; project: string; loc: Loc };
  folders: { name: string; calls: string[]; loc: Loc }[];
  callers: { name: string; loc: Loc }[];
  /** Dossiers que ses appelants utilisent aussi sans passer par elle. */ around: string[];
}

interface Unit {
  file: FileFacts;
  callable: Fn;
  type?: TypeDecl;
}
const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
const CHOICE = /\b(if|switch|case|match|find|filter)\b|\?/;
const promised = (t: TypeDecl) => t.methods.filter((m) => m.isAbstract && m.kind === 'method');

const label = (u: Unit) =>
  u.type
    ? `${u.type.name}.${u.callable.name}`
    : u.callable.kind === 'module'
      ? u.file.path.split('/').pop()!
      : u.callable.name;

const at = (u: Unit): Loc => ({ file: u.file.path, line: u.callable.line });

export class Shapes {
  readonly #index: Index;
  readonly #resolver: Resolver;
  readonly #objects = new Map<string, Variant[]>();
  /** Constante qui réalise un contrat : fichier et nom → contrat. */
  readonly #consts = new Map<string, { contract: TypeDecl; variant: Variant }>();
  #users?: Map<string, User[]>;

  constructor(ix: Index) {
    this.#index = ix;
    this.#resolver = new Resolver(ix);

    for (const file of ix.files)
      for (const [name, o] of Object.entries(file.objects ?? {})) {
        const t = o.type ? ix.typeIn(o.type, { file: file.path }) : undefined;

        if (!t || !promised(t).length) continue;

        const keep = (n: string, a: Arg) => {
          if (!promised(t).some((m) => a.properties?.[m.name])) return undefined;

          const v: Variant = {
            name: n,
            loc: { file: file.path, line: o.line },
            range: [file.path, a.start, a.end],
          };

          (this.#objects.get(t.id) ?? this.#objects.set(t.id, []).get(t.id)!).push(v);

          return v;
        };

        const whole = keep(name, o.value);

        if (whole) this.#consts.set(`${file.path}|${name}`, { contract: t, variant: whole });
        // Une table de variantes : `const RULES: Rule[] = [{ check() {} }, …]`.
        else if (OBJECT_TABLE_TYPE.test(o.type))
          for (const [k, a] of o.value.items?.map((a, i): [string, Arg] => [`${name}[${i}]`, a]) ??
            Object.entries(o.value.properties ?? {}).map(([k, a]): [string, Arg] => [`${name}.${k}`, a]))
            keep(k, a);
      }
  }

  objectsOf(t: TypeDecl): Variant[] {
    return this.#objects.get(t.id) ?? [];
  }

  /** Qui appelle ce contrat à travers son type. */
  usersOf(t: TypeDecl): User[] {
    if (!this.#users) {
      this.#users = new Map();

      const open = this.#index.types.filter(
        (x) =>
          promised(x).length &&
          this.#index.allSubs(x).filter((y) => !y.isAbstract).length + this.objectsOf(x).length > 1,
      );

      const ids = new Set(open.map((x) => x.id));
      const names = new Set(open.flatMap((x) => promised(x).map((m) => m.name)));

      for (const u of this.#index.units())
        for (const c of u.callable.calls) {
          if (!c.receiver || !names.has(c.name)) continue;
          const r = this.#reach(c, u);
          const s = r && [r.via, r.self, r.owner].find((x) => x && ids.has(x.id));

          if (!s || (u.type && (u.type === s || this.#index.isSub(u.type, s)))) continue;
          // Une variante qui s'appelle elle-même ne se sert pas du contrat.
          if (
            this.objectsOf(s).some(
              (v) => v.range![0] === u.file.path && c.start >= v.range![1] && c.end <= v.range![2],
            )
          )
            continue;
          const list = this.#users.get(s.id) ?? this.#users.set(s.id, []).get(s.id)!;

          if (!list.some((x) => x.name === label(u) && x.loc.file === u.file.path))
            list.push({
              name: label(u),
              type: u.type,
              loc: { file: u.file.path, line: u.callable.kind === 'module' ? c.line : u.callable.line },
              method: c.name,
            });
        }
    }

    return this.#users.get(t.id) ?? [];
  }
  #reach(c: Call, u: Unit): Target | undefined {
    return this.#resolver.call(c, { file: u.file, callable: u.callable, owner: u.type, self: u.type });
  }

  /** Des objets qui fournissent les mêmes pièces, chacun dans sa version. */
  kits(): Kit[] {
    const groups = new Map<string, Family[]>();

    for (const file of this.#index.files)
      for (const [table, o] of Object.entries(file.objects ?? {})) {
        this.collectFamilies(file, groups, o, table);
      }

    const out: Kit[] = [];

    for (const all of groups.values()) {
      const families = all.filter(
        (f, i) =>
          !all.slice(0, i).some((g) => f.parts.some((p) => g.parts.some((q) => q.variant === p.variant))),
      );

      if (families.length < 2) continue;
      const contracts = families[0].parts.map((p) => p.contract);

      const shape = this.#index.types.find(
        (t) =>
          t.isAbstract && contracts.every((c) => t.fields.some((f) => this.#index.typeIn(f.type, t) === c)),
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

    return out;
  }

  private collectFamilies(
    file: FileFacts,
    groups: Map<string, Family[]>,
    o: { type: string; value: Arg; line: number },
    table: string,
  ): void {
    const visit = (a: Arg, depth: number) => {
      const parts = Object.values(a.properties ?? {}).flatMap((p) => this.#part(p, file));
      const contracts = [...new Set(parts.map((p) => p.contract.id))].sort();

      if (contracts.length > 1 && contracts.length === parts.length) {
        const k = contracts.join('|');

        (groups.get(k) ?? groups.set(k, []).get(k)!).push({
          name:
            common(parts.map((p) => p.variant.name)) ??
            (a === o.value ? table : `${table} (${parts[0].variant.name})`),
          parts,
          loc: { file: file.path, line: o.line },
          table,
          file: file.path,
        });
      }

      if (depth < MAX_WALK_DEPTH)
        for (const x of [...(a.items ?? []), ...Object.values(a.properties ?? {})]) visit(x, depth + 1);
    };

    visit(o.value, 0);
  }
  #part(a: Arg, file: FileFacts): { contract: TypeDecl; variant: Variant }[] {
    const made = NEW_TYPE.exec(a.text)?.[1];

    if (made) {
      const t = this.#index.resolve(made, file.path);
      const s = t && this.#index.supers(t).find((x) => promised(x).length);

      return s
        ? [{ contract: s, variant: { name: t!.name, typeId: t!.id, loc: { file: t!.file, line: t!.line } } }]
        : [];
    }

    if (!IDENTIFIER.test(a.text)) return [];
    const own = this.#consts.get(`${file.path}|${a.text}`);

    if (own) return [own];
    const i = file.imports.find((x) => x.local === a.text);
    const x = i && this.#resolver.exported(this.#index.resolveTsImport(i.source, file.path)?.file, i.name);
    const far = x?.value && this.#consts.get(`${x.file.path}|${x.value}`);

    return far ? [far] : [];
  }
  /** Le code qui prend une famille plutôt qu'une autre. */
  #chooser(families: Family[]): Kit['chooser'] {
    const tables = [...new Set(families.map((f) => f.table))];
    const need = Math.min(2, tables.length);

    const sees = (f: FileFacts, name: string) =>
      families.some((x) => x.table === name && x.file === f.path) || f.imports.some((i) => i.local === name);

    for (const u of this.#index.units()) {
      if (u.file.lang !== 'typescript' || !CHOICE.test(u.callable.body)) continue;
      if (
        tables.filter(
          (t) =>
            sees(u.file, t) &&
            new RegExp(`(?<![\\w$.])${t.replace(DOLLARS, '\\$')}(?![\\w$])`).test(u.callable.body),
        ).length >= need
      )
        return { name: label(u), loc: at(u) };
    }

    return undefined;
  }

  /** Fonctions publiques qui coordonnent au moins trois dossiers de leur module, et que l'extérieur appelle. */
  fronts(): Front[] {
    const reached = new Map<Unit, { callable: Fn; file: FileFacts }[]>();
    const callers = new Map<Fn, Unit[]>();

    for (const u of this.#index.units()) {
      this.recordDependencies(u, reached, callers);
    }

    const byFile = new Map<string, Set<string>>();

    for (const [u, to] of reached)
      for (const x of to)
        (byFile.get(u.file.path) ?? byFile.set(u.file.path, new Set()).get(u.file.path)!).add(
          dirOf(x.file.path),
        );
    const single = this.#index.projects.filter((p) => p.files).length < 2;
    const out = new Map<string, Front>();

    for (const [u, to] of reached) {
      recordFront({ unit: u, to, callers, single, byFile, out });
    }

    return [...out.values()];
  }

  private recordDependencies(
    u: { file: FileFacts; callable: Fn; type?: TypeDecl },
    reached: Map<Unit, { callable: Fn; file: FileFacts }[]>,
    callers: Map<Fn, Unit[]>,
  ): void {
    const to = new Map<Fn, FileFacts>();

    for (const c of u.callable.calls) {
      const r = this.#reach(c, u);

      // Se servir d'un contrat reçu en paramètre n'est pas coordonner le dossier où il est écrit.
      if (r && r.callable !== u.callable && !r.callable.isAbstract && !r.via) to.set(r.callable, r.file);
    }

    reached.set(
      u,
      [...to].map(([callable, file]) => ({ callable, file })),
    );

    for (const fn of to.keys()) (callers.get(fn) ?? callers.set(fn, []).get(fn)!).push(u);
  }
}

interface RecordFrontInput {
  unit: Unit;
  to: { callable: Fn; file: FileFacts }[];
  callers: Map<Fn, Unit[]>;
  single: boolean;
  byFile: Map<string, Set<string>>;
  out: Map<string, Front>;
}

function recordFront({ unit: u, to, callers, single, byFile, out }: RecordFrontInput): void {
  if (
    u.callable.visibility !== 'public' ||
    u.callable.kind === 'module' ||
    u.callable.kind === 'constructor' ||
    u.type?.markup ||
    u.type?.annotations.some((a) => FRAMEWORK_ENTRY.test(a.name))
  )
    return;
  const home = dirOf(u.file.path);
  const dirs = new Map<string, Fn[]>();
  const first = new Map<string, Loc>();

  for (const x of to) {
    const d = dirOf(x.file.path);

    if (d === home || x.file.project !== u.file.project) continue;
    (dirs.get(d) ?? dirs.set(d, []).get(d)!).push(x.callable);
    if (!first.has(d)) first.set(d, { file: x.file.path, line: x.callable.line });
  }

  if (dirs.size < MIN_FOLDERS) return;

  const from = (callers.get(u.callable) ?? []).filter((c) =>
    single ? dirOf(c.file.path) !== home && !dirs.has(dirOf(c.file.path)) : c.file.project !== u.file.project,
  );

  if (!from.length) return;
  const { key, front } = frontOf({ folders: dirs, from, byFile, unit: u, first });

  const old = out.get(key);

  if (!old || old.folders.length < front.folders.length) out.set(key, front);
}

interface FrontOfInput {
  folders: Map<string, Fn[]>;
  from: Unit[];
  byFile: Map<string, Set<string>>;
  unit: Unit;
  first: Map<string, Loc>;
}

function frontOf({ folders: dirs, from, byFile, unit: u, first }: FrontOfInput) {
  const names = shorten([...dirs.keys()]);

  const around = [...dirs.keys()]
    .filter((d) => from.some((c) => byFile.get(c.file.path)?.has(d)))
    .map((d) => names.get(d)!);

  const key = u.type?.id ?? `${u.file.path}|${u.callable.name}`;

  const front: Front = {
    subject: { id: u.type?.id, name: u.type?.name ?? u.callable.name, project: u.file.project, loc: at(u) },
    around,
    folders: [...dirs].map(([d, fns]) => ({
      name: names.get(d)!,
      calls: fns.map((f) => f.name),
      loc: first.get(d)!,
    })),
    callers: from.map((c) => ({ name: label(c), loc: at(c) })),
  };

  return { key, front };
}

/** `angularRouter`, `angularView` → `angular`. */
function common(names: string[]): string | undefined {
  let n = 0;

  while (names.every((x) => x[n] && x[n] === names[0][n])) n++;

  const s = names[0]
    .slice(0, n)
    .replace(LAST_WORD, (tail) => (names.every((x) => !LOWERCASE.test(x[n] ?? '')) ? tail : ''));

  return s.length > 2 ? s.replace(TRAILING_UNDERSCORE, '') : undefined;
}

/** Dossiers sans ce qu'ils ont tous en commun : `packages/core/src/review` → `review`. */
function shorten(dirs: string[]): Map<string, string> {
  const parts = dirs.map((d) => d.split('/'));
  let n = 0;

  while (parts.every((p) => p.length > n + 1 && p[n] === parts[0][n])) n++;

  return new Map(dirs.map((d, i) => [d, parts[i].slice(n).join('/') || d]));
}
