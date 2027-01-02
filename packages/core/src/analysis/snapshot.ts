import { escapeAll } from '../text.ts';
import type {
  BoundaryViolation,
  Edge,
  FileFacts,
  ModuleInfo,
  ModuleReference,
  Project,
  Snapshot,
  TypeEdge,
  TypeMetrics,
  ProjectLink,
} from '../model.ts';
import { extract, isSource, isTest, languageOf } from '../extract/index.ts';
import { detectArchitecture } from '../patterns/architecture.ts';
import { detectPatterns } from '../patterns/detect.ts';
import { UserError, type SourceTree } from '../source/tree.ts';
import { identifiers, Index, isTop, libraryApart, moduleName } from './index.ts';
import { findInterfaces, linkProjects, type PointSite } from './interfaces.ts';
import { findCommands } from './commands.ts';
import { detectWorkspace, projectOf, type DependencyConstraint, type Workspace } from './projects.ts';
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
  /** Une base sans code encore : tout ce qu'apporte la branche est nouveau. */
  allowEmpty?: boolean;
  onProgress?: (message: string) => void;
}

/** Composantes fortement connexes de taille > 1 (Tarjan itératif : pas de limite de pile). */
export function cycles(nodes: Iterable<string>, edges: { from: string; to: string }[]): string[][] {
  const adjacent = new Map<string, string[]>();

  for (const node of nodes) adjacent.set(node, []);
  for (const edge of edges)
    if (edge.from !== edge.to)
      (adjacent.get(edge.from) ?? adjacent.set(edge.from, []).get(edge.from)!).push(edge.to);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const on = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];

  for (const root of adjacent.keys()) {
    if (index.has(root)) continue;
    const work: [string, number][] = [[root, 0]];

    while (work.length) {
      const top = work[work.length - 1];
      const [node, position] = top;

      if (position === 0) {
        index.set(node, index.size);
        low.set(node, index.get(node)!);
        stack.push(node);
        on.add(node);
      }

      const next = adjacent.get(node)?.[position];

      if (next !== undefined) {
        top[1]++;
        if (!index.has(next)) work.push([next, 0]);
        else if (on.has(next)) low.set(node, Math.min(low.get(node)!, index.get(next)!));
        continue;
      }

      work.pop();
      const parent = work[work.length - 1]?.[0];

      if (parent) low.set(parent, Math.min(low.get(parent)!, low.get(node)!));

      if (low.get(node) === index.get(node)) {
        popComponent(stack, on, node, out);
      }
    }
  }

  return out.sort((first, second) => first[0].localeCompare(second[0]));
}

function popComponent(stack: string[], on: Set<string>, value: string, out: string[][]): void {
  const component: string[] = [];
  let file: string;

  do {
    file = stack.pop()!;
    on.delete(file);
    component.push(file);
  } while (file !== value);

  if (component.length > 1) out.push(component.sort());
}

export interface FileEdge {
  from: FileFacts;
  to?: FileFacts;
  project: string;
}

/** Références entre fichiers, par imports résolus et par types mentionnés. */
function fileEdges(index: Index): FileEdge[] {
  const out: { from: FileFacts; to?: FileFacts; project: string }[] = [];

  for (const file of index.files) {
    const seen = new Set<string>();

    const add = (to: FileFacts | undefined, project: string) => {
      const key = to?.path ?? `p:${project}`;

      if (to === file || seen.has(key)) return;
      seen.add(key);
      out.push({ from: file, to, project });
    };

    const references = namesUsedBy(file);

    for (const reference of references) {
      const type = index.resolve(reference, file.path);

      if (type) add(index.byPath.get(type.file), type.project);
    }

    addImports(file, index, add);
  }

  return out;
}

function addImports(
  file: FileFacts,
  index: Index,
  add: (to: FileFacts | undefined, project: string) => void,
): void {
  for (const imported of [...file.imports, ...file.reexports]) {
    if (!imported.source) continue;

    if (file.lang === 'typescript') {
      const resolved = index.resolveTsImport(imported.source, file.path);

      if (resolved) add(resolved.file, resolved.project);
    } else if (file.lang === 'java') {
      const type = imported.name === '*' ? undefined : index.resolve(imported.name, file.path);

      if (type) add(index.byPath.get(type.file), type.project);
    } else {
      const segments = imported.source.split('::');

      const crate = index.projects.find(
        (project) => project.build === 'cargo' && project.name.replace(DASHES, '_') === segments[0],
      );

      const project = segments[0] === 'crate' ? file.project : crate?.id;

      if (project === undefined) continue;
      // Module le plus précis : crate::a::b::f → a::b, sinon a.
      const path = [...segments.slice(1), imported.name];
      let to: FileFacts | undefined;

      for (let count = path.length; count > 0 && !to; count--)
        to = index.files.find(
          (file) =>
            file.project === project &&
            file.lang === 'rust' &&
            file.module === path.slice(0, count).join('::'),
        );
      if (to || crate) add(to, project);
    }
  }
}

function namesUsedBy(file: FileFacts): Set<string> {
  const references = new Set<string>();

  for (const type of file.types) {
    for (const parentName of [
      ...type.extends,
      ...type.implements,
      ...type.fields.map((field) => field.type),
      ...Object.values(type.typeParameters),
    ])
      identifiers(parentName).forEach((identifier) => references.add(identifier));
    for (const callable of type.methods)
      for (const text of [
        callable.returnType,
        ...callable.parameters.map((parameter) => parameter.type),
        ...callable.references,
      ])
        identifiers(text).forEach((identifier) => references.add(identifier));
  }

  for (const callable of [...file.functions, file.top])
    for (const text of [
      callable.returnType,
      ...callable.parameters.map((parameter) => parameter.type),
      ...callable.references,
    ])
      identifiers(text).forEach((identifier) => references.add(identifier));

  return references;
}

function moduleReferences(workspace: Workspace, edges: ReturnType<typeof fileEdges>): ModuleReference[] {
  const map = new Map<string, ModuleReference>();

  const get = (from: string, to: string) => {
    const key = `${from}\0${to}`;

    return map.get(key) ?? map.set(key, { from, to, declared: [], uses: 0, status: 'utilisée' }).get(key)!;
  };

  for (const reference of workspace.declared)
    get(reference.from, reference.to).declared.push({
      via: reference.via,
      scope: reference.scope,
      file: reference.file,
    });
  const counted = new Set<string>();

  for (const edge of edges) {
    const key = `${edge.from.path}\0${edge.project}`;

    if (edge.project !== edge.from.project && !counted.has(key)) {
      counted.add(key);
      get(edge.from.project, edge.project).uses++;
    }
  }

  const byId = new Map(workspace.projects.map((project) => [project.id, project]));

  markReferences(map, byId);

  return [...map.values()].sort(
    (first, second) => first.from.localeCompare(second.from) || first.to.localeCompare(second.to),
  );
}

interface SetStatusInput {
  reference: ModuleReference;
  structural: (declaration: ModuleReference['declared'][number]) => boolean;
  byId: Map<string, Project>;
  reachable: (first: string, second: string) => boolean;
  tooling: (declaration: ModuleReference['declared'][number]) => boolean;
}

function markReferences(map: Map<string, ModuleReference>, byId: Map<string, Project>) {
  const structural = (declaration: ModuleReference['declared'][number]) =>
    BUILD_ONLY_SCOPE.test(declaration.scope);

  const tooling = (declaration: ModuleReference['declared'][number]) =>
    NON_RUNTIME_SCOPE.test(declaration.scope);

  const adjacent = new Map<string, string[]>();

  for (const reference of map.values())
    if (reference.declared.some((declaration) => !structural(declaration)))
      (adjacent.get(reference.from) ?? adjacent.set(reference.from, []).get(reference.from)!).push(
        reference.to,
      );

  const reachable = (first: string, second: string) => {
    const seen = new Set([first]);
    const queue = [first];

    while (queue.length)
      for (const name of adjacent.get(queue.pop()!) ?? []) {
        if (name === second) return true;

        if (!seen.has(name)) {
          seen.add(name);
          queue.push(name);
        }
      }

    return false;
  };

  for (const reference of map.values()) {
    setStatus({ reference, structural, byId, reachable, tooling });
  }
}

function setStatus({ reference, structural, byId, reachable, tooling }: SetStatusInput): void {
  const real = reference.declared.filter((declaration) => !structural(declaration));
  const from = byId.get(reference.from)!;

  if (reference.uses) {
    if (real.length) reference.status = 'utilisée';
    // Nx déduit le graphe des imports, et angular.json n'a pas de quoi le déclarer : l'absence y est normale.
    else if (from.build === 'angular') reference.status = 'inférée';
    else if (from.nx && (from.build === 'nx' || from.build === 'npm')) reference.status = 'inférée';
    else reference.status = reachable(reference.from, reference.to) ? 'transitive' : 'non déclarée';
  } else if (!real.length) reference.status = 'structurelle';
  else
    reference.status =
      real.every(tooling) || !from.files || !byId.get(reference.to)!.files
        ? 'test/outillage'
        : 'déclarée non utilisée';
}

/** Le projet porte-t-il cette étiquette, joker et expression régulière compris ? */
function hasTag(project: Project, tag: string): boolean {
  if (tag === '*') return true;

  const pattern = REGEX_TAG.test(tag)
    ? new RegExp(tag.slice(1, -1))
    : tag.includes('*')
      ? new RegExp(`^${escapeAll(tag, REGEX_SPECIAL).replace(STARS, '.*')}$`)
      : null;

  return project.tags.some((otherTag) => (pattern ? pattern.test(otherTag) : otherTag === tag));
}

/** Le projet et tout ce qu’il atteint par ses références. */
function closure(id: string, used: ModuleReference[]): string[] {
  const seen = new Set([id]);
  const queue = [id];

  while (queue.length) {
    const name = queue.pop()!;

    for (const reference of used)
      if (reference.from === name && !seen.has(reference.to)) {
        seen.add(reference.to);
        queue.push(reference.to);
      }
  }

  return [...seen];
}

/** Contraintes de tags Nx (`@nx/enforce-module-boundaries`), même sémantique que le plugin. */
export function checkBoundaries(
  projects: Project[],
  references: ModuleReference[],
  constraints: DependencyConstraint[],
): BoundaryViolation[] {
  if (!constraints.length) return [];
  const byId = new Map(projects.map((project) => [project.id, project]));

  const used = references.filter((reference) => reference.uses > 0);

  const out: BoundaryViolation[] = [];

  for (const reference of used) {
    const [project, otherProject] = [byId.get(reference.from)!, byId.get(reference.to)!];

    if (!project.nx || !otherProject.nx) continue;

    const mine = constraints.filter((constraint) =>
      constraint.allSourceTags
        ? constraint.allSourceTags.every((tag) => hasTag(project, tag))
        : hasTag(project, constraint.sourceTag ?? ''),
    );

    if (!mine.length)
      out.push({
        from: project.id,
        to: otherProject.id,
        message: `« ${project.name} » n'a aucun tag couvert par une contrainte Nx : il ne peut dépendre d'aucun projet`,
      });

    for (const constraint of mine) {
      checkConstraint({ constraint, target: otherProject, out, origin: project, used, byId });
    }
  }

  return out;
}

interface CheckConstraintInput {
  constraint: DependencyConstraint;
  target: Project;
  out: BoundaryViolation[];
  origin: Project;
  used: ModuleReference[];
  byId: Map<string, Project>;
}

function checkConstraint({
  constraint,
  target: project,
  out,
  origin: otherProject,
  used,
  byId,
}: CheckConstraintInput): void {
  const source = constraint.allSourceTags?.join(' + ') ?? constraint.sourceTag;

  if (
    constraint.onlyDependOnLibsWithTags &&
    !constraint.onlyDependOnLibsWithTags.some((tag) => hasTag(project, tag))
  )
    out.push({
      from: otherProject.id,
      to: project.id,
      message: `un projet « ${source} » ne peut dépendre que de : ${constraint.onlyDependOnLibsWithTags.join(', ') || 'rien'} (« ${project.name} » porte : ${project.tags.filter((tag) => !tag.startsWith('npm:')).join(', ') || 'aucun tag'})`,
    });

  for (const tag of constraint.notDependOnLibsWithTags ?? []) {
    const hit = closure(project.id, used)
      .map((item) => byId.get(item)!)
      .find((project) => hasTag(project, tag));

    if (hit)
      out.push({
        from: otherProject.id,
        to: project.id,
        message: `un projet « ${source} » ne peut pas dépendre de « ${tag} »${hit === project ? '' : ` (atteint via « ${hit.name} »)`}`,
      });
  }
}

const byId = (first: Project, second: Project): number => first.id.localeCompare(second.id);

export async function analyze(tree: SourceTree, options: AnalyzeOptions = {}): Promise<Snapshot> {
  const warnings: string[] = [];
  const all = tree.list().filter((file) => !options.exclude?.some((pattern) => pattern.test(file)));
  const workspace = detectWorkspace(tree, all, warnings);
  const files = await readFiles({ all, options, tree, warnings, workspace });

  const index = new Index(files, workspace);
  const typeEdges = index.typeEdges();
  const edges = fileEdges(index);
  const references = moduleReferences(workspace, edges);
  const sites: PointSite[] = [];
  const interfaces = findInterfaces(index, tree, all, sites);
  const links = linkProjects(interfaces, workspace.projects);

  addLibraryLinks(references, links);

  const resolver = new Resolver(index);

  const { modules, moduleEdges } = moduleGraph(index, edges);

  const projects = [...workspace.projects].sort(byId);
  const projectIds = projects.map((project) => project.id);

  // La racine sans manifeste ni code n'apporte rien au lecteur… sauf si elle est le parent des autres.
  return {
    label: tree.label,
    root: tree.root,
    projects,
    refs: references,
    files,
    types: index.types,
    typeEdges,
    metrics: typeMetrics(index, typeEdges),
    modules,
    moduleEdges,
    interfaces,
    links,
    boundaryViolations: checkBoundaries(workspace.projects, references, workspace.constraints),
    moduleCycles: packageGraph({ modules, workspace, files, fileEdges: edges, moduleEdges })(),
    // Une page qui appelle le serveur qui la livre n'est pas un cycle : elle ne dépend pas de son code.
    projectCycles: cycles(projectIds, cyclicLinks(links, references)),
    patterns: [...detectArchitecture(index, edges, interfaces, links), ...detectPatterns(index, typeEdges)],
    sequences: sequencer(index, resolver, interfaces, sites).all(findCommands(index, tree, interfaces)),
    ...front(index, resolver, tree, all, interfaces, sites),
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

async function readFiles({ all, options, tree, warnings, workspace }: ReadFilesInput): Promise<FileFacts[]> {
  const sources = all.filter((file) => isSource(file) && (options.includeTests || !isTest(file)));

  options.onProgress?.(`${tree.label} : ${sources.length} fichiers source`);

  const contents = tree.readAll(sources);
  const files = await extractAll(contents, warnings, workspace);

  const apart = libraryApart(files);

  for (const file of files)
    if (file.lang === 'typescript' && apart.has(file.project))
      file.module = moduleName(
        file,
        workspace.projects.find((project) => project.id === file.project)!,
        true,
      );
  if (!files.length && !options.allowEmpty)
    throw new UserError(
      `Aucun fichier TypeScript, Rust ou Java à analyser dans ${tree.root} (${tree.label}).`,
    );
  warnSyntaxErrors(files, warnings);

  return files;
}

function addLibraryLinks(references: ModuleReference[], links: ProjectLink[]): void {
  for (const reference of references)
    if (reference.uses || reference.declared.some((declaration) => !NON_CODE_SCOPE.test(declaration.scope)))
      links.push({
        from: reference.from,
        to: reference.to,
        kind: 'library',
        label: reference.uses ? `${reference.uses} usage(s)` : reference.status,
        tech: reference.declared[0]?.via ?? 'import',
        confidence: 'haute',
        evidence: reference.declared.map((declaration) => ({ file: declaration.file, line: 1 })),
      });
}

function cyclicLinks(links: ProjectLink[], references: ModuleReference[]): ProjectLink[] {
  return links.filter(
    (link) =>
      !(
        link.kind === 'http' &&
        references.some(
          (reference) => reference.from === link.to && reference.to === link.from && reference.uses,
        )
      ) &&
      link.kind !== 'message' &&
      link.confidence !== 'faible' &&
      (link.kind !== 'library' ||
        references.find((reference) => reference.from === link.from && reference.to === link.to)?.uses),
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
  workspace,
  files,
  fileEdges: edges,
  moduleEdges,
}: PackageGraphInput): () => string[][] {
  const nameOf = new Map(modules.map((module) => [module.id, module]));

  const rust = new Set(
    workspace.projects.filter((project) => project.build === 'cargo').map((project) => project.id),
  );

  // Les fichiers posés à la source d'un module servent d'entrée (ils appellent tout) et de socle (tout les appelle) : pris ensemble, ils feraient un cycle à eux seuls.
  const node = (file: FileFacts) => (isTop(file) ? file.path : `${file.project}::${file.module}`);
  const ofFile = new Map(files.filter(isTop).map((file) => [file.path, `${file.project}::${file.module}`]));

  const packageCycles = (): string[][] => {
    const apart = edges.flatMap((edge) =>
      edge.to && edge.from.project === edge.project && (isTop(edge.from) || isTop(edge.to))
        ? [{ from: node(edge.from), to: node(edge.to) }]
        : [],
    );

    const topModules = new Set(ofFile.values());

    const found = cycles(
      modules.map((module) => module.id),
      [...intra.filter((edge) => !topModules.has(edge.from) && !topModules.has(edge.to)), ...apart],
    );

    return found
      .map((component) => [...new Set(component.map((item) => ofFile.get(item) ?? item))].sort())
      .filter((component) => component.length > 1);
  };

  const intra = moduleEdges.filter((edge) => {
    const [module, otherModule] = [nameOf.get(edge.from)!, nameOf.get(edge.to)!];

    // En Rust, un module et ses sous-modules se référencent naturellement.
    return (
      module.project === otherModule.project &&
      !(rust.has(module.project) && nested(module.name, otherModule.name))
    );
  });

  return packageCycles;
}

/** Un paquet qui contient l'autre. */
function nested(first: string, second: string): boolean {
  return (
    first === 'crate' ||
    second === 'crate' ||
    first.startsWith(second + '::') ||
    second.startsWith(first + '::')
  );
}

async function extractAll(
  contents: Map<string, string>,
  warnings: string[],
  workspace: Workspace,
): Promise<FileFacts[]> {
  const files: FileFacts[] = [];

  for (const [path, source] of contents) {
    let file: FileFacts;

    try {
      file = await extract(path, source);
    } catch (error) {
      warnings.push(`${path} : analyse impossible (${(error as Error).message})`);
      continue;
    }

    const project = projectOf(workspace.projects, path);

    file.project = project.id;
    file.module = moduleName(file, project);
    project.files++;
    project.lines += file.lines;
    project.types += file.types.length;
    const language = languageOf(path)!;

    if (!project.langs.includes(language)) project.langs.push(language);
    files.push(file);
  }

  return files;
}

function warnSyntaxErrors(files: FileFacts[], warnings: string[]): void {
  const broken = files.filter((file) => file.hasSyntaxErrors);

  if (broken.length)
    warnings.push(
      `${broken.length} fichier(s) avec erreurs de syntaxe, analysés partiellement : ${broken
        .slice(0, MAX_BROKEN_FILES)
        .map((file) => file.path)
        .join(', ')}${broken.length > MAX_BROKEN_FILES ? '…' : ''}`,
    );
}

function typeMetrics(index: Index, edges: TypeEdge[]): Record<string, TypeMetrics> {
  const metrics: Record<string, TypeMetrics> = {};

  for (const type of index.types)
    metrics[type.id] = {
      fanIn: 0,
      fanOut: 0,
      methods: type.methods.filter((callable) => callable.name !== '<init>').length,
      lines: Math.max(
        type.endLine - type.line + 1,
        type.methods.reduce(
          (count, callable) =>
            callable.name === '<init>' ? count : count + callable.endLine - callable.line + 1,
          0,
        ),
      ),
    };

  for (const edge of edges) {
    metrics[edge.from].fanOut++;
    metrics[edge.to].fanIn++;
  }

  return metrics;
}

function moduleGraph(
  index: Index,
  edges: ReturnType<typeof fileEdges>,
): { modules: ModuleInfo[]; moduleEdges: Edge[] } {
  const id = (file: FileFacts) => `${file.project}::${file.module}`;
  const otherModules = new Map<string, ModuleInfo & { absolute: number }>();

  countModules(index, otherModules, id);

  const otherEdges = new Map<string, Edge>();

  for (const edge of edges) {
    if (!edge.to || id(edge.to) === id(edge.from)) continue;
    const key = `${id(edge.from)}\0${id(edge.to)}`;

    (
      otherEdges.get(key) ??
      otherEdges.set(key, { from: id(edge.from), to: id(edge.to), weight: 0 }).get(key)!
    ).weight++;
  }

  for (const edge of otherEdges.values()) {
    otherModules.get(edge.from)!.efferent++;
    otherModules.get(edge.to)!.afferent++;
  }

  const modules = [...otherModules.values()]
    .map(({ absolute, ...module }) => ({
      ...module,
      instability:
        module.afferent + module.efferent ? module.efferent / (module.afferent + module.efferent) : 0,
      abstractness: module.types ? absolute / module.types : 0,
    }))
    .sort((first, second) => first.id.localeCompare(second.id));

  return { modules, moduleEdges: [...otherEdges.values()] };
}

function countModules(
  index: Index,
  modules: Map<string, ModuleInfo & { absolute: number }>,
  id: (file: FileFacts) => string,
): void {
  for (const file of index.files) {
    const module =
      modules.get(id(file)) ??
      modules
        .set(id(file), {
          id: id(file),
          project: file.project,
          name: file.module,
          types: 0,
          files: 0,
          afferent: 0,
          efferent: 0,
          instability: 0,
          abstractness: 0,
          absolute: 0,
        })
        .get(id(file))!;

    module.files++;
    module.types += file.types.length;
    module.absolute += file.types.filter((type) => type.isAbstract).length;
  }
}
