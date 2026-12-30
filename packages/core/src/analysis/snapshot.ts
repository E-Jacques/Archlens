import { escapeAll } from '../text.ts';
import type {
  BoundaryViolation,
  Edge,
  FileFacts,
  ModuleInfo,
  ModuleRef,
  Project,
  Snapshot,
  TypeEdge,
  TypeMetrics,
  ProjectLink,
} from '../model.ts';
import { extract, isSource, isTest, langOf } from '../extract/index.ts';
import { detectArchitecture } from '../patterns/architecture.ts';
import { detectPatterns } from '../patterns/detect.ts';
import { UserError, type SourceTree } from '../source/tree.ts';
import { idents, Index, isTop, libApart, moduleName } from './index.ts';
import { findInterfaces, linkProjects, type PointSite } from './interfaces.ts';
import { findCommands } from './commands.ts';
import { detectWorkspace, projectOf, type DepConstraint, type Workspace } from './projects.ts';
import { sequencer } from './sequences.ts';
import { Resolver } from './resolver.ts';
import { front } from '../front/screens.ts';

const MAX_BROKEN_FILES = 5;

const DASHES = /-/g;
const BUILD_ONLY_SCOPE = /^(parent|bom|references|implicitDependencies)$/;

const NON_RUNTIME_SCOPE =
  /^(test|dev|peer|optional|build|runtime|provided)$|^test[A-Z]|[a-z]Test|runtimeOnly/i;

const REGEX_TAG = /^\/.*\/$/;
const REGEX_SPECIAL = /[.+^${}()|[\]\\]/g;
const STARS = /\*/g;
const NON_CODE_SCOPE = /^(parent|bom|references)$/;

export interface AnalyzeOptions {
  includeTests?: boolean;
  exclude?: RegExp[];
  onProgress?: (msg: string) => void;
}

/** Composantes fortement connexes de taille > 1 (Tarjan itératif : pas de limite de pile). */
export function cycles(nodes: Iterable<string>, edges: { from: string; to: string }[]): string[][] {
  const adj = new Map<string, string[]>();

  for (const n of nodes) adj.set(n, []);
  for (const e of edges)
    if (e.from !== e.to) (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)!).push(e.to);
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const on = new Set<string>();
  const st: string[] = [];
  const out: string[][] = [];

  for (const root of adj.keys()) {
    if (idx.has(root)) continue;
    const work: [string, number][] = [[root, 0]];

    while (work.length) {
      const top = work[work.length - 1];
      const [v, i] = top;

      if (i === 0) {
        idx.set(v, idx.size);
        low.set(v, idx.get(v)!);
        st.push(v);
        on.add(v);
      }

      const next = adj.get(v)?.[i];

      if (next !== undefined) {
        top[1]++;
        if (!idx.has(next)) work.push([next, 0]);
        else if (on.has(next)) low.set(v, Math.min(low.get(v)!, idx.get(next)!));
        continue;
      }

      work.pop();
      const parent = work[work.length - 1]?.[0];

      if (parent) low.set(parent, Math.min(low.get(parent)!, low.get(v)!));

      if (low.get(v) === idx.get(v)) {
        popComponent(st, on, v, out);
      }
    }
  }

  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

function popComponent(st: string[], on: Set<string>, v: string, out: string[][]): void {
  const c: string[] = [];
  let w: string;

  do {
    w = st.pop()!;
    on.delete(w);
    c.push(w);
  } while (w !== v);

  if (c.length > 1) out.push(c.sort());
}

export interface FileEdge {
  from: FileFacts;
  to?: FileFacts;
  project: string;
}

/** Références entre fichiers, par imports résolus et par types mentionnés. */
function fileEdges(ix: Index): FileEdge[] {
  const out: { from: FileFacts; to?: FileFacts; project: string }[] = [];

  for (const f of ix.files) {
    const seen = new Set<string>();

    const add = (to: FileFacts | undefined, project: string) => {
      const k = to?.path ?? `p:${project}`;

      if (to === f || seen.has(k)) return;
      seen.add(k);
      out.push({ from: f, to, project });
    };

    const refs = namesUsedBy(f);

    for (const r of refs) {
      const t = ix.resolve(r, f.path);

      if (t) add(ix.byPath.get(t.file), t.project);
    }

    addImports(f, ix, add);
  }

  return out;
}

function addImports(
  f: FileFacts,
  ix: Index,
  add: (to: FileFacts | undefined, project: string) => void,
): void {
  for (const i of [...f.imports, ...f.reexports]) {
    if (!i.source) continue;

    if (f.lang === 'typescript') {
      const r = ix.resolveTsImport(i.source, f.path);

      if (r) add(r.file, r.project);
    } else if (f.lang === 'java') {
      const t = i.name === '*' ? undefined : ix.resolve(i.name, f.path);

      if (t) add(ix.byPath.get(t.file), t.project);
    } else {
      const seg = i.source.split('::');
      const ext = ix.projects.find((p) => p.build === 'cargo' && p.name.replace(DASHES, '_') === seg[0]);
      const project = seg[0] === 'crate' ? f.project : ext?.id;

      if (project === undefined) continue;
      // Module le plus précis : crate::a::b::f → a::b, sinon a.
      const path = [...seg.slice(1), i.name];
      let to: FileFacts | undefined;

      for (let n = path.length; n > 0 && !to; n--)
        to = ix.files.find(
          (g) => g.project === project && g.lang === 'rust' && g.module === path.slice(0, n).join('::'),
        );
      if (to || ext) add(to, project);
    }
  }
}

function namesUsedBy(f: FileFacts): Set<string> {
  const refs = new Set<string>();

  for (const t of f.types) {
    for (const s of [
      ...t.extends,
      ...t.implements,
      ...t.fields.map((x) => x.type),
      ...Object.values(t.typeParams),
    ])
      idents(s).forEach((i) => refs.add(i));
    for (const m of t.methods)
      for (const s of [m.returnType, ...m.parameters.map((p) => p.type), ...m.references])
        idents(s).forEach((i) => refs.add(i));
  }

  for (const m of [...f.functions, f.top])
    for (const s of [m.returnType, ...m.parameters.map((p) => p.type), ...m.references])
      idents(s).forEach((i) => refs.add(i));

  return refs;
}

function moduleRefs(ws: Workspace, edges: ReturnType<typeof fileEdges>): ModuleRef[] {
  const map = new Map<string, ModuleRef>();

  const get = (from: string, to: string) => {
    const k = `${from}\0${to}`;

    return map.get(k) ?? map.set(k, { from, to, declared: [], uses: 0, status: 'utilisée' }).get(k)!;
  };

  for (const d of ws.declared) get(d.from, d.to).declared.push({ via: d.via, scope: d.scope, file: d.file });
  const counted = new Set<string>();

  for (const e of edges) {
    const k = `${e.from.path}\0${e.project}`;

    if (e.project !== e.from.project && !counted.has(k)) {
      counted.add(k);
      get(e.from.project, e.project).uses++;
    }
  }

  const byId = new Map(ws.projects.map((p) => [p.id, p]));

  const structural = (d: ModuleRef['declared'][number]) => BUILD_ONLY_SCOPE.test(d.scope);

  const tooling = (d: ModuleRef['declared'][number]) => NON_RUNTIME_SCOPE.test(d.scope);

  const adj = new Map<string, string[]>();

  for (const r of map.values())
    if (r.declared.some((d) => !structural(d)))
      (adj.get(r.from) ?? adj.set(r.from, []).get(r.from)!).push(r.to);

  const reachable = (a: string, b: string) => {
    const seen = new Set([a]);
    const q = [a];

    while (q.length)
      for (const n of adj.get(q.pop()!) ?? []) {
        if (n === b) return true;

        if (!seen.has(n)) {
          seen.add(n);
          q.push(n);
        }
      }

    return false;
  };

  for (const r of map.values()) {
    setStatus({ reference: r, structural, byId, reachable, tooling });
  }

  return [...map.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

interface SetStatusInput {
  reference: ModuleRef;
  structural: (d: ModuleRef['declared'][number]) => boolean;
  byId: Map<string, Project>;
  reachable: (a: string, b: string) => boolean;
  tooling: (d: ModuleRef['declared'][number]) => boolean;
}

function setStatus({ reference: r, structural, byId, reachable, tooling }: SetStatusInput): void {
  const real = r.declared.filter((d) => !structural(d));
  const from = byId.get(r.from)!;

  if (r.uses) {
    if (real.length) r.status = 'utilisée';
    // Nx déduit le graphe des imports : l'absence de déclaration y est normale.
    else if (from.nx && (from.build === 'nx' || from.build === 'npm')) r.status = 'inférée';
    else r.status = reachable(r.from, r.to) ? 'transitive' : 'non déclarée';
  } else if (!real.length) r.status = 'structurelle';
  else
    r.status =
      real.every(tooling) || !from.files || !byId.get(r.to)!.files
        ? 'test/outillage'
        : 'déclarée non utilisée';
}

/** Le projet porte-t-il cette étiquette, joker et expression régulière compris ? */
function hasTag(p: Project, tag: string): boolean {
  if (tag === '*') return true;

  const re = REGEX_TAG.test(tag)
    ? new RegExp(tag.slice(1, -1))
    : tag.includes('*')
      ? new RegExp(`^${escapeAll(tag, REGEX_SPECIAL).replace(STARS, '.*')}$`)
      : null;

  return p.tags.some((t) => (re ? re.test(t) : t === tag));
}

/** Le projet et tout ce qu’il atteint par ses références. */
function closure(id: string, used: ModuleRef[]): string[] {
  const seen = new Set([id]);
  const q = [id];

  while (q.length) {
    const n = q.pop()!;

    for (const r of used)
      if (r.from === n && !seen.has(r.to)) {
        seen.add(r.to);
        q.push(r.to);
      }
  }

  return [...seen];
}

/** Contraintes de tags Nx (`@nx/enforce-module-boundaries`), même sémantique que le plugin. */
export function checkBoundaries(
  projects: Project[],
  refs: ModuleRef[],
  constraints: DepConstraint[],
): BoundaryViolation[] {
  if (!constraints.length) return [];
  const byId = new Map(projects.map((p) => [p.id, p]));

  const used = refs.filter((r) => r.uses > 0);

  const out: BoundaryViolation[] = [];

  for (const r of used) {
    const [a, b] = [byId.get(r.from)!, byId.get(r.to)!];

    if (!a.nx || !b.nx) continue;

    const mine = constraints.filter((c) =>
      c.allSourceTags ? c.allSourceTags.every((t) => hasTag(a, t)) : hasTag(a, c.sourceTag ?? ''),
    );

    if (!mine.length)
      out.push({
        from: a.id,
        to: b.id,
        message: `« ${a.name} » n'a aucun tag couvert par une contrainte Nx : il ne peut dépendre d'aucun projet`,
      });

    for (const c of mine) {
      checkConstraint({ constraint: c, target: b, out, origin: a, used, byId });
    }
  }

  return out;
}

interface CheckConstraintInput {
  constraint: DepConstraint;
  target: Project;
  out: BoundaryViolation[];
  origin: Project;
  used: ModuleRef[];
  byId: Map<string, Project>;
}

function checkConstraint({
  constraint: c,
  target: b,
  out,
  origin: a,
  used,
  byId,
}: CheckConstraintInput): void {
  const src = c.allSourceTags?.join(' + ') ?? c.sourceTag;

  if (c.onlyDependOnLibsWithTags && !c.onlyDependOnLibsWithTags.some((t) => hasTag(b, t)))
    out.push({
      from: a.id,
      to: b.id,
      message: `un projet « ${src} » ne peut dépendre que de : ${c.onlyDependOnLibsWithTags.join(', ') || 'rien'} (« ${b.name} » porte : ${b.tags.filter((t) => !t.startsWith('npm:')).join(', ') || 'aucun tag'})`,
    });

  for (const t of c.notDependOnLibsWithTags ?? []) {
    const hit = closure(b.id, used)
      .map((x) => byId.get(x)!)
      .find((p) => hasTag(p, t));

    if (hit)
      out.push({
        from: a.id,
        to: b.id,
        message: `un projet « ${src} » ne peut pas dépendre de « ${t} »${hit === b ? '' : ` (atteint via « ${hit.name} »)`}`,
      });
  }
}

const byId = (a: Project, b: Project): number => a.id.localeCompare(b.id);

export async function analyze(tree: SourceTree, opts: AnalyzeOptions = {}): Promise<Snapshot> {
  const warnings: string[] = [];
  const all = tree.list().filter((f) => !opts.exclude?.some((r) => r.test(f)));
  const ws = detectWorkspace(tree, all, warnings);
  const files = await readFiles({ all, options: opts, tree, warnings, workspace: ws });

  const ix = new Index(files, ws);
  const typeEdges = ix.typeEdges();
  const fe = fileEdges(ix);
  const refs = moduleRefs(ws, fe);
  const sites: PointSite[] = [];
  const interfaces = findInterfaces(ix, tree, all, sites);
  const links = linkProjects(interfaces, ws.projects);

  addLibraryLinks(refs, links);

  const rs = new Resolver(ix);
  const screens = front(ix, rs, tree, all, interfaces, sites);
  const { modules, moduleEdges } = moduleGraph(ix, fe);

  const projects = [...ws.projects].sort(byId);

  const projectIds = projects.map((p) => p.id);

  // La racine sans manifeste ni code n'apporte rien au lecteur… sauf si elle est le parent des autres.
  return {
    label: tree.label,
    root: tree.root,
    projects,
    refs,
    files,
    types: ix.types,
    typeEdges,
    metrics: typeMetrics(ix, typeEdges),
    modules,
    moduleEdges,
    interfaces,
    links,
    boundaryViolations: checkBoundaries(ws.projects, refs, ws.constraints),
    moduleCycles: packageGraph({ modules, workspace: ws, files, fileEdges: fe, moduleEdges })(),
    // Une page qui appelle le serveur qui la livre n'est pas un cycle : elle ne dépend pas de son code.
    projectCycles: cycles(projectIds, cyclicLinks(links, refs)),
    patterns: [...detectArchitecture(ix, fe, interfaces, links), ...detectPatterns(ix, typeEdges)],
    sequences: sequencer(ix, rs, interfaces, sites).all(findCommands(ix, tree)),
    screens,
    warnings,
  };
}

interface ReadFilesInput {
  all: string[];
  options: AnalyzeOptions;
  tree: SourceTree;
  warnings: string[];
  workspace: Workspace;
}

async function readFiles({
  all,
  options: opts,
  tree,
  warnings,
  workspace: ws,
}: ReadFilesInput): Promise<FileFacts[]> {
  const sources = all.filter((f) => isSource(f) && (opts.includeTests || !isTest(f)));

  opts.onProgress?.(`${tree.label} : ${sources.length} fichiers source`);

  const contents = tree.readAll(sources);
  const files = await extractAll(contents, warnings, ws);

  const apart = libApart(files);

  for (const f of files)
    if (f.lang === 'typescript' && apart.has(f.project))
      f.module = moduleName(
        f,
        ws.projects.find((p) => p.id === f.project)!,
        true,
      );
  if (!files.length)
    throw new UserError(
      `Aucun fichier TypeScript, Rust ou Java à analyser dans ${tree.root} (${tree.label}).`,
    );
  warnSyntaxErrors(files, warnings);

  return files;
}

function addLibraryLinks(refs: ModuleRef[], links: ProjectLink[]): void {
  for (const r of refs)
    if (r.uses || r.declared.some((d) => !NON_CODE_SCOPE.test(d.scope)))
      links.push({
        from: r.from,
        to: r.to,
        kind: 'library',
        label: r.uses ? `${r.uses} usage(s)` : r.status,
        tech: r.declared[0]?.via ?? 'import',
        confidence: 'haute',
        evidence: r.declared.map((d) => ({ file: d.file, line: 1 })),
      });
}

function cyclicLinks(links: ProjectLink[], refs: ModuleRef[]): ProjectLink[] {
  return links.filter(
    (l) =>
      !(l.kind === 'http' && refs.some((r) => r.from === l.to && r.to === l.from && r.uses)) &&
      l.kind !== 'message' &&
      l.confidence !== 'faible' &&
      (l.kind !== 'library' || refs.find((r) => r.from === l.from && r.to === l.to)?.uses),
  );
}

interface PackageGraphInput {
  modules: ModuleInfo[];
  workspace: Workspace;
  files: FileFacts[];
  fileEdges: FileEdge[];
  moduleEdges: Edge[];
}

function packageGraph({
  modules,
  workspace: ws,
  files,
  fileEdges: fe,
  moduleEdges,
}: PackageGraphInput): () => string[][] {
  const nested = (a: string, b: string) =>
    a === 'crate' || b === 'crate' || a.startsWith(b + '::') || b.startsWith(a + '::');

  const nameOf = new Map(modules.map((m) => [m.id, m]));
  const rust = new Set(ws.projects.filter((p) => p.build === 'cargo').map((p) => p.id));
  // Les fichiers posés à la source d'un module servent d'entrée (ils appellent tout) et de socle (tout les appelle) : pris ensemble, ils feraient un cycle à eux seuls.
  const node = (f: FileFacts) => (isTop(f) ? f.path : `${f.project}::${f.module}`);
  const ofFile = new Map(files.filter(isTop).map((f) => [f.path, `${f.project}::${f.module}`]));

  const packageCycles = (): string[][] => {
    const apart = fe.flatMap((e) =>
      e.to && e.from.project === e.project && (isTop(e.from) || isTop(e.to))
        ? [{ from: node(e.from), to: node(e.to) }]
        : [],
    );

    const tops = new Set(ofFile.values());

    const found = cycles(
      modules.map((m) => m.id),
      [...intra.filter((e) => !tops.has(e.from) && !tops.has(e.to)), ...apart],
    );

    return found
      .map((c) => [...new Set(c.map((x) => ofFile.get(x) ?? x))].sort())
      .filter((c) => c.length > 1);
  };

  const intra = moduleEdges.filter((e) => {
    const [a, b] = [nameOf.get(e.from)!, nameOf.get(e.to)!];

    // En Rust, un module et ses sous-modules se référencent naturellement.
    return a.project === b.project && !(rust.has(a.project) && nested(a.name, b.name));
  });

  return packageCycles;
}

async function extractAll(
  contents: Map<string, string>,
  warnings: string[],
  ws: Workspace,
): Promise<FileFacts[]> {
  const files: FileFacts[] = [];

  for (const [path, src] of contents) {
    let f: FileFacts;

    try {
      f = await extract(path, src);
    } catch (e) {
      warnings.push(`${path} : analyse impossible (${(e as Error).message})`);
      continue;
    }

    const p = projectOf(ws.projects, path);

    f.project = p.id;
    f.module = moduleName(f, p);
    p.files++;
    p.lines += f.lines;
    p.types += f.types.length;
    const l = langOf(path)!;

    if (!p.langs.includes(l)) p.langs.push(l);
    files.push(f);
  }

  return files;
}

function warnSyntaxErrors(files: FileFacts[], warnings: string[]): void {
  const broken = files.filter((f) => f.hasSyntaxErrors);

  if (broken.length)
    warnings.push(
      `${broken.length} fichier(s) avec erreurs de syntaxe, analysés partiellement : ${broken
        .slice(0, MAX_BROKEN_FILES)
        .map((f) => f.path)
        .join(', ')}${broken.length > MAX_BROKEN_FILES ? '…' : ''}`,
    );
}

function typeMetrics(ix: Index, edges: TypeEdge[]): Record<string, TypeMetrics> {
  const m: Record<string, TypeMetrics> = {};

  for (const t of ix.types)
    m[t.id] = {
      fanIn: 0,
      fanOut: 0,
      methods: t.methods.filter((x) => x.name !== '<init>').length,
      lines: Math.max(
        t.endLine - t.line + 1,
        t.methods.reduce((n, x) => (x.name === '<init>' ? n : n + x.endLine - x.line + 1), 0),
      ),
    };

  for (const e of edges) {
    m[e.from].fanOut++;
    m[e.to].fanIn++;
  }

  return m;
}

function moduleGraph(
  ix: Index,
  edges: ReturnType<typeof fileEdges>,
): { modules: ModuleInfo[]; moduleEdges: Edge[] } {
  const id = (f: FileFacts) => `${f.project}::${f.module}`;
  const mods = new Map<string, ModuleInfo & { absolute: number }>();

  countModules(ix, mods, id);

  const w = new Map<string, Edge>();

  for (const e of edges) {
    if (!e.to || id(e.to) === id(e.from)) continue;
    const k = `${id(e.from)}\0${id(e.to)}`;

    (w.get(k) ?? w.set(k, { from: id(e.from), to: id(e.to), weight: 0 }).get(k)!).weight++;
  }

  for (const e of w.values()) {
    mods.get(e.from)!.efferent++;
    mods.get(e.to)!.afferent++;
  }

  const modules = [...mods.values()]
    .map(({ absolute: abs, ...m }) => ({
      ...m,
      instability: m.afferent + m.efferent ? m.efferent / (m.afferent + m.efferent) : 0,
      abstractness: m.types ? abs / m.types : 0,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return { modules, moduleEdges: [...w.values()] };
}

function countModules(
  ix: Index,
  mods: Map<string, ModuleInfo & { absolute: number }>,
  id: (f: FileFacts) => string,
): void {
  for (const f of ix.files) {
    const m =
      mods.get(id(f)) ??
      mods
        .set(id(f), {
          id: id(f),
          project: f.project,
          name: f.module,
          types: 0,
          files: 0,
          afferent: 0,
          efferent: 0,
          instability: 0,
          abstractness: 0,
          absolute: 0,
        })
        .get(id(f))!;

    m.files++;
    m.types += f.types.length;
    m.absolute += f.types.filter((t) => t.isAbstract).length;
  }
}
