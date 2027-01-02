import { escapeAll } from '../text.ts';
import * as posix from '../posix.ts';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml, parseAllDocuments } from 'yaml';
import type { BuildSystem, Project } from '../model.ts';
import type { SourceTree } from '../source/tree.ts';
import { gitignore } from '../source/ignore.ts';

const MAX_DESCRIPTION = 300;

const TRAILING_SLASH = /\/$/;
const STRING_OR_COMMENT = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const STRING_OR_TRAILING_COMMA = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|,(?=\s*[}\]])/g;
const CURRENT_FOLDER = /^\.\//;
const GLOB_SPECIAL = /[.+^${}()|\\]/g;
const GLOB_WILDCARD = /\*\*\/?|\*|\?/g;
const BLANKS = /\s+/g;
const TEST_SOURCE = /(^|\/)src\/(test|it)\//;

const GENERATED_FOLDER =
  /(^|\/)(node_modules|build|target|dist|generated|capacitor-cordova-android-plugins)(\/|$)/;

const POM_FILE = /^pom\.xml$/;
const XML_COMMENT = /<!--[\s\S]*?-->/g;

const POM_NESTED_SECTION =
  /<(parent|dependencies|dependencyManagement|build|profiles|reporting)>[\s\S]*?<\/\1>/g;

const XML_LEAF = /<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g;
const MAVEN_PROPERTY = /\$\{([^}]+)\}/g;
const POM_SUFFIX = /\/?pom\.xml$/;
const POM_MANAGEMENT_SECTION = /<(dependencyManagement|plugins|pluginManagement)>[\s\S]*?<\/\1>/g;
const POM_EXCLUSIONS = /<exclusions>[\s\S]*?<\/exclusions>/g;
const GRADLE_SETTINGS_FILE = /^settings\.gradle(\.kts)?$/;
const GRADLE_ROOT_NAME = /rootProject\.name\s*=\s*["']([^"']+)/;
const GRADLE_INCLUDE = /\binclude\b\s*\(?((?:\s*,?\s*["'][^"']+["'])+)/g;
const GRADLE_QUOTED_PATH = /["']:?([^"']+)["']/g;

const GRADLE_PROJECT_FOLDER =
  /project\(\s*["'](:[^"']+)["']\s*\)\.projectDir\s*=\s*(?:new\s+)?[Ff]ile\([^"']*["']([^"']+)["']/g;

const GRADLE_BUILD_FILE = /^build\.gradle(\.kts)?$/;
const WORD_SEPARATOR = /[-_](\w)/g;

const GRADLE_PROJECT_DEPENDENCY =
  /\b(\w+)\s*\(?\s*(?:(?:platform|testFixtures|enforcedPlatform)\s*\(\s*)?project\(\s*(?:path\s*[:=]\s*)?["'](:[^"']+)["']/g;

const GRADLE_ACCESSOR_DEPENDENCY = /\b(\w+)\s*\(\s*projects\.([\w.]+)/g;
const GRADLE_ACCESSOR_SUFFIX = /\.dependencyProject$/;
const CARGO_FILE = /^Cargo\.toml$/;
const NX_FILE = /^nx\.json$/;
const PACKAGE_FILE = /^package\.json$/;
const PNPM_WORKSPACE_FILE = /^pnpm-workspace\.yaml$/;
const ANGULAR_FILE = /^angular\.json$/;
const NG_PACKAGE_FILE = /^ng-package\.json$/;
const NX_PROJECT_FILE = /^project\.json$/;
const ESLINT_FILE = /eslint/;
const DEPENDENCY_CONSTRAINTS_START = /["']?depConstraints["']?\s*:\s*\[/;
const TSCONFIG_FILE = /^tsconfig.*\.json$/;
const TSCONFIG_SUFFIX = /\/?tsconfig[\w.-]*\.json$/;
const DECLARED_BY_TOOL = /workspace|nx/;
const SPRING_CONFIG_FILE = /^application(-\w+)?\.(ya?ml|properties)$/;
const NEW_LINE = /\r?\n/;
const PROPERTY_LINE = /^\s*([^#!=:\s][^=:\s]*)\s*[=:]\s*(.*?)\s*$/;
const SPRING_PROFILE_FILE = /application-/;
const COMPOSE_FILE = /^(docker-)?compose.*\.ya?ml$/;

export const WANTED =
  /(^|\/)(package\.json|project\.json|nx\.json|angular\.json|ng-package\.json|pnpm-workspace\.yaml|Cargo\.toml|pom\.xml|(build|settings)\.gradle(\.kts)?|tsconfig[\w.-]*\.json|\.?eslint(rc)?(\.[\w.]+)?\.?(json|[cm]?js|ts)|\.eslintrc|application(-[\w]+)?\.(ya?ml|properties)|(docker-)?compose[\w.-]*\.ya?ml)$/;

/** Du plus précis au moins précis : « . » contient tout, même un dossier d'une seule lettre. */
export const depth = (id: string): number => (id === '.' ? 0 : id.length);

export interface DeclaredReference {
  from: string;
  to: string;
  via: string;
  scope: string;
  file: string;
}
export interface TsPaths {
  folder: string;
  base: string;
  paths: Record<string, string[]>;
}
export interface DependencyConstraint {
  sourceTag?: string;
  allSourceTags?: string[];
  onlyDependOnLibsWithTags?: string[];
  notDependOnLibsWithTags?: string[];
}
export interface Workspace {
  /** Triés du chemin le plus long au plus court, pour `projectOf`. */
  projects: Project[];
  declared: DeclaredReference[];
  tsPaths: TsPaths[];
  constraints: DependencyConstraint[];
  /** Dossier d'un point d'entrée ng-packagr → fichier qu'il publie. */
  entries: Map<string, string>;
}

const folderOf = (file: string) => posix.dirname(file);

const joinId = (folder: string, relative: string) =>
  posix.normalize(posix.join(folder, relative)).replace(TRAILING_SLASH, '') || '.';

const unique = <T>(items: T[]) => [...new Set(items)];

export function flatten(
  value: unknown,
  prefix = '',
  out: Record<string, string> = {},
): Record<string, string> {
  if (Array.isArray(value)) value.forEach((value, index) => flatten(value, `${prefix}[${index}]`, out));
  else if (value && typeof value === 'object')
    for (const [key, otherValue] of Object.entries(value))
      flatten(otherValue, prefix ? `${prefix}.${key}` : key, out);
  else if (value !== null && value !== undefined) out[prefix] = String(value);

  return out;
}

/** Retire commentaires et virgules finales sans toucher aux chaînes (tsconfig, eslintrc). */
export function stripJsonc(text: string): string {
  return text
    .replace(STRING_OR_COMMENT, (_, literal) => literal ?? '')
    .replace(STRING_OR_TRAILING_COMMA, (_, literal) => literal ?? '');
}

export function globToPattern(glob: string): RegExp {
  const text = glob.replace(CURRENT_FOLDER, '').replace(TRAILING_SLASH, '');

  const pattern = escapeAll(text, GLOB_SPECIAL).replace(GLOB_WILDCARD, (wildcard) =>
    wildcard.startsWith('**') ? '.*' : wildcard === '*' ? '[^/]*' : '[^/]',
  );

  return new RegExp(`^${pattern}$`);
}

const tagOf = (xml: string, tag: string) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(xml)?.[1];

const blocks = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((match) => match[1]);

const clean = (error: unknown) =>
  typeof error === 'string' && error.trim()
    ? error.trim().replace(BLANKS, ' ').slice(0, MAX_DESCRIPTION)
    : undefined;

/** Détecte les modules de build (imbriqués ou non), leur hiérarchie et leurs références déclarées. */
export function detectWorkspace(tree: SourceTree, files: string[], warnings: string[]): Workspace {
  return new WorkspaceDetector(tree, files, warnings).run();
}

interface ResolveMavenReferencesInput {
  substitute: (text?: string) => string;
  parentXml: string;
  folder: string;
  file: string;
  xml: string;
}

class WorkspaceDetector {
  private readonly warnings: string[];
  private readonly tree: SourceTree;
  private readonly files: string[];
  private readonly text: Map<string, string>;
  private readonly byId = new Map<string, Project>();
  private readonly declared: DeclaredReference[] = [];
  private readonly tsPaths: TsPaths[] = [];
  private readonly constraints: DependencyConstraint[] = [];
  private readonly entries = new Map<string, string>();
  /** enfant → { parent, via } issu d'une déclaration explicite d'agrégateur. */
  private readonly membership = new Map<string, { parent: string; via: string }>();
  /** Résolutions différées : tous les modules doivent être connus avant. */
  private readonly later: (() => void)[] = [];
  private readonly RANK: Record<BuildSystem, number> = {
    aucun: 0,
    nx: 1,
    npm: 2,
    angular: 3,
    cargo: 4,
    gradle: 5,
    maven: 6,
  };
  private readonly ignored: (folder: string) => boolean;
  // --- Maven -----------------------------------------------------------------
  private readonly maven = new Map<string, string>();
  // --- Gradle ----------------------------------------------------------------
  /** racine du build → chemin Gradle → dossier */
  private readonly gradleRoots = new Map<string, Map<string, string>>();
  // --- Cargo -----------------------------------------------------------------
  private readonly cargo = new Map<string, any>();
  // --- npm / pnpm / Nx ---------------------------------------------------------
  private readonly npmNames = new Map<string, string>();
  private readonly nxNames = new Map<string, string>();
  private readonly nxRoots: string[] = [];
  private projects!: Project[];

  constructor(tree: SourceTree, files: string[], warnings: string[]) {
    this.warnings = warnings;
    this.tree = tree;
    this.files = files;
    this.text = this.tree.readAll(this.files.filter((file) => WANTED.test(file) && !TEST_SOURCE.test(file)));

    this.ignored = gitignore(
      this.tree.readAll(this.files.filter((file) => posix.basename(file) === '.gitignore')),
    );
  }

  run(): Workspace {
    this.readMaven();

    this.readGradleSettings();
    this.readGradleBuilds();

    this.readCargo();

    this.readNxConfig();
    this.readPackages();
    this.readAngular();
    this.readEntries();
    this.readNxProjects();
    this.readConstraints();
    this.readTsConfigs();
    if (!this.byId.has('.')) this.define('.', 'aucun', '');

    this.later.forEach((task) => task());

    this.projects = [...this.byId.values()].sort(
      (first, second) => depth(second.id) - depth(first.id) || first.id.localeCompare(second.id),
    );

    this.attachParents();
    this.readSpringConfig();
    this.readCompose();
    this.addAliases();

    return {
      projects: this.projects,
      declared: this.declared,
      tsPaths: this.tsPaths,
      constraints: this.constraints,
      entries: this.entries,
    };
  }

  private readMaven(): void {
    this.each(POM_FILE, (file, raw, folder) => {
      this.readPom(raw, folder, file);
    });
  }

  private readPom(raw: string, folder: string, file: string): void {
    const xml = raw.replace(XML_COMMENT, '');
    const parentXml = blocks(xml, 'parent')[0] ?? '';

    const own = xml.replace(POM_NESTED_SECTION, '');

    const artifact = tagOf(own, 'artifactId') ?? posix.basename(folder);
    const group = tagOf(own, 'groupId') ?? tagOf(parentXml, 'groupId') ?? '';

    const properties: Record<string, string> = {
      'project.groupId': group,
      groupId: group,
      'project.artifactId': artifact,
      'project.parent.groupId': tagOf(parentXml, 'groupId') ?? group,
    };

    for (const match of (blocks(own, 'properties')[0] ?? '').matchAll(XML_LEAF))
      properties[match[1]] = match[2];

    const substitute = (text = '') =>
      text.replace(MAVEN_PROPERTY, (wildcard, key) => properties[key] ?? wildcard);

    const project = this.define(
      folder,
      'maven',
      file,
      substitute(artifact),
      `${substitute(group)}:${substitute(artifact)}`,
    );

    this.maven.set(project.coords, folder);
    project.aggregator = tagOf(own, 'packaging') === 'pom';
    project.description ??= clean(tagOf(own, 'description'));
    // Maven 4 renomme <modules>/<module> en <subprojects>/<subproject>.
    for (const wildcard of [...blocks(xml, 'module'), ...blocks(xml, 'subproject')])
      this.joinMember(
        folder,
        joinId(folder, wildcard.trim().replace(POM_SUFFIX, '')),
        'maven <modules>',
        file,
      );

    this.later.push(() => {
      this.resolveMavenReferences({ substitute, parentXml, folder, file, xml });
    });
  }

  private resolveMavenReferences({
    substitute,
    parentXml,
    folder,
    file,
    xml,
  }: ResolveMavenReferencesInput): void {
    const lookup = (item: string) => {
      const first = substitute(tagOf(item, 'artifactId'));
      const text = substitute(tagOf(item, 'groupId'));

      return this.maven.get(`${text}:${first}`);
    };

    if (parentXml) this.addReference(folder, lookup(parentXml), 'maven', 'parent', file);
    const dependencyManagement = blocks(xml, 'dependencyManagement').join('');

    for (const block of blocks(dependencyManagement, 'dependency'))
      if (tagOf(block, 'scope') === 'import') this.addReference(folder, lookup(block), 'maven', 'bom', file);
    for (const block of blocks(xml.replace(POM_MANAGEMENT_SECTION, ''), 'dependency'))
      this.addReference(
        folder,
        lookup(block.replace(POM_EXCLUSIONS, '')),
        'maven',
        tagOf(block, 'type') === 'test-jar' ? 'test' : (tagOf(block, 'scope') ?? 'compile'),
        file,
      );
  }

  private readGradleSettings(): void {
    this.each(GRADLE_SETTINGS_FILE, (file, raw, folder) => {
      this.readSettings(raw, folder, file);
    });
  }

  private readSettings(raw: string, folder: string, file: string): void {
    const source = this.noComments(raw);
    const map = new Map<string, string>([[':', folder]]);

    this.gradleRoots.set(folder, map);
    const root = this.define(folder, 'gradle', file, GRADLE_ROOT_NAME.exec(source)?.[1], ':');

    root.aggregator = true;

    // include("a:b", ":c"), include 'a', 'b' — éventuellement sur plusieurs lignes.
    for (const otherMatch of source.matchAll(GRADLE_INCLUDE))
      for (const match of otherMatch[1].matchAll(GRADLE_QUOTED_PATH)) {
        // Gradle crée aussi les projets intermédiaires : a:b implique a.
        const segment = match[1].split(':');

        for (let index = 1; index <= segment.length; index++) {
          const gradlePath = ':' + segment.slice(0, index).join(':');

          if (!map.has(gradlePath)) map.set(gradlePath, joinId(folder, segment.slice(0, index).join('/')));
        }
      }

    for (const match of source.matchAll(GRADLE_PROJECT_FOLDER)) map.set(match[1], joinId(folder, match[2]));

    this.addGradleModules(map, file);
  }

  private addGradleModules(map: Map<string, string>, file: string): void {
    for (const [gradlePath, id] of map) {
      if (gradlePath === ':') continue;

      if (!this.files.some((file) => file.startsWith(id + '/'))) {
        this.missing(file, gradlePath, id);
        continue;
      }

      const manifest =
        ['build.gradle.kts', 'build.gradle']
          .map((second) => posix.join(id, second))
          .find((second) => this.text.has(second)) ?? file;

      const project = this.define(id, 'gradle', manifest, gradlePath.split(':').pop(), gradlePath);

      if (manifest === file) project.aggregator = true;

      this.membership.set(id, {
        parent: map.get(gradlePath.slice(0, gradlePath.lastIndexOf(':')) || ':')!,
        via: 'gradle include',
      });
    }
  }

  private readGradleBuilds(): void {
    this.each(GRADLE_BUILD_FILE, (file, raw, folder) => {
      if (folder.split('/').includes('buildSrc')) return;
      const source = this.noComments(raw);

      this.define(folder, 'gradle', file);

      this.later.push(() => {
        const root = [...this.gradleRoots.keys()]
          .filter((key) => key === '.' || folder === key || folder.startsWith(key + '/'))
          .sort((first, second) => second.length - first.length)[0];

        const map = root === undefined ? undefined : this.gradleRoots.get(root);

        if (!map) return;

        const camel = (text: string) =>
          text.replace(WORD_SEPARATOR, (_, reference) => reference.toUpperCase());

        const accessor = new Map(
          [...map]
            .filter(([gradlePath]) => gradlePath !== ':')
            .map(([gradlePath, id]) => [gradlePath.slice(1).split(':').map(camel).join('.'), id]),
        );

        for (const match of source.matchAll(GRADLE_PROJECT_DEPENDENCY))
          this.addReference(folder, map.get(match[2]), 'gradle', match[1], file);
        for (const match of source.matchAll(GRADLE_ACCESSOR_DEPENDENCY))
          this.addReference(
            folder,
            accessor.get(match[2].replace(GRADLE_ACCESSOR_SUFFIX, '')),
            'gradle',
            match[1],
            file,
          );
      });
    });
  }

  private readCargo(): void {
    this.each(CARGO_FILE, (file, source, folder) => {
      const manifest = parseToml(source) as any;

      this.cargo.set(folder, manifest);
      const project = this.define(folder, 'cargo', file, manifest.package?.name);

      project.aggregator = !manifest.package;
      project.description ??= clean(manifest.package?.description);

      this.joinCargoMembers(manifest, folder);

      this.later.push(() => {
        this.addCargoDependencies(folder, manifest, file);
      });
    });
  }

  private joinCargoMembers(manifest: any, folder: string) {
    if (manifest.workspace) {
      const excluded = (manifest.workspace.exclude ?? []).map((item: string) => '!' + item);

      this.joinGlobs(
        folder,
        [...(manifest.workspace.members ?? []), ...excluded],
        'Cargo.toml',
        'cargo workspace',
      );
    }
  }

  private addCargoDependencies(folder: string, manifest: any, file: string) {
    const workspaceFolder = [...this.cargo.keys()]
      .filter(
        (key) =>
          this.cargo.get(key).workspace && (key === '.' || folder === key || folder.startsWith(key + '/')),
      )
      .sort((first, second) => second.length - first.length)[0];

    const workspaceDependencies =
      workspaceFolder === undefined ? {} : (this.cargo.get(workspaceFolder).workspace.dependencies ?? {});

    const byName = new Map(
      [...this.cargo]
        .filter(([, reference]) => reference.package)
        .map(([text, reference]) => [reference.package.name, text]),
    );

    for (const table of [manifest, ...Object.values(manifest.target ?? {})] as any[])
      for (const [key, scope] of [
        ['dependencies', 'normal'],
        ['dev-dependencies', 'dev'],
        ['build-dependencies', 'build'],
      ])
        for (const [name, value] of Object.entries<any>(table[key] ?? {})) {
          const inherited = value?.workspace === true;
          const dependency = inherited ? workspaceDependencies[name] : value;

          const to = dependency?.path
            ? joinId(inherited ? workspaceFolder : folder, dependency.path)
            : byName.get(dependency?.package ?? name);

          this.addReference(folder, to, 'cargo', scope, file);
        }
  }

  private readNxConfig(): void {
    this.each(NX_FILE, (_, source, folder) => {
      this.nxRoots.push(folder);

      // Règles @nx/conformance : même forme que @nx/enforce-module-boundaries.
      const find = (value: any): void => {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value.depConstraints)) this.constraints.push(...value.depConstraints);
        Object.values(value).forEach(find);
      };

      find(JSON.parse(stripJsonc(source)).conformance);
    });
  }

  private readPackages(): void {
    this.each(PACKAGE_FILE, (file, source, folder) => {
      this.readPackage(source, folder, file);
    });

    this.each(PNPM_WORKSPACE_FILE, (file, source, folder) => {
      this.define(folder, 'npm', file).aggregator = true;
      this.joinGlobs(folder, parseYaml(source)?.packages ?? [], 'package.json', 'pnpm workspace');
    });
  }

  private readPackage(source: string, folder: string, file: string): void {
    const manifest = JSON.parse(source);

    const patterns: string[] = Array.isArray(manifest.workspaces)
      ? manifest.workspaces
      : (manifest.workspaces?.packages ?? []);

    // Les package.json sans nom ne servent souvent qu'à fixer "type": "module" dans un sous-dossier.
    if (!manifest.name && !manifest.nx && !patterns.length && folder !== '.') return;
    const project = this.define(folder, 'npm', file, manifest.name);

    project.description ??= clean(manifest.description);
    if (manifest.name) this.npmNames.set(manifest.name, folder);

    if (patterns.length) {
      project.aggregator = true;
      this.joinGlobs(folder, patterns, 'package.json', 'npm workspaces');
    }

    if (this.inNx(folder)) {
      project.nx = true;
      this.nxNames.set(manifest.nx?.name ?? project.name, folder);
      if (manifest.nx?.name && manifest.nx.name !== project.name) project.aliases.push(manifest.nx.name);

      project.tags.push(
        ...(manifest.nx?.tags ?? []),
        manifest.private ? 'npm:private' : 'npm:public',
        ...(manifest.keywords ?? []).map((keyword: string) => `npm:${keyword}`),
      );

      this.implicit(folder, manifest.nx?.implicitDependencies, file);
    }

    this.later.push(() => {
      for (const [key, scope] of [
        ['dependencies', 'prod'],
        ['devDependencies', 'dev'],
        ['peerDependencies', 'peer'],
        ['optionalDependencies', 'optional'],
      ])
        for (const otherKey of Object.keys(manifest[key] ?? {}))
          this.addReference(folder, this.npmNames.get(otherKey), 'npm', scope, file);
    });
  }

  private readAngular(): void {
    this.each(ANGULAR_FILE, (file, source, folder) => {
      const { projects = {} } = JSON.parse(stripJsonc(source));

      for (const [name, definition] of Object.entries<any>(projects)) {
        // Un simple chemin renvoie au project.json du dossier, que Nx lit déjà.
        if (!definition || typeof definition !== 'object') continue;
        this.addAngularProject(name, joinId(folder, definition.root ?? ''), folder, file);
      }

      if (!this.byId.has(folder)) this.define(folder, 'angular', file).aggregator = true;
    });
  }

  private addAngularProject(name: string, id: string, folder: string, file: string): void {
    if (id !== '.' && !this.files.some((path) => path.startsWith(id + '/'))) {
      this.missing(file, name, id);

      return;
    }

    // Le nom du package.json est celui des imports : il reste le nom principal, celui d'angular.json devient un alias.
    const known = this.byId.get(id);

    this.define(id, 'angular', known?.manifest ?? file, known?.name ?? name).aliases.push(name);

    if (id !== folder)
      this.later.push(() => {
        if (!this.membership.has(id)) this.membership.set(id, { parent: folder, via: 'angular workspace' });
      });
  }

  private readEntries(): void {
    this.each(NG_PACKAGE_FILE, (_, source, folder) => {
      const entry = JSON.parse(stripJsonc(source)).lib?.entryFile;

      if (typeof entry === 'string') this.entries.set(folder, joinId(folder, entry));
    });
  }

  private readNxProjects(): void {
    this.each(NX_PROJECT_FILE, (file, source, folder) => {
      const manifest = JSON.parse(stripJsonc(source));

      // project.json n'est un manifeste Nx que sous un nx.json, ou s'il en a la forme.
      if (!this.inNx(folder) && !manifest.targets && !manifest.projectType) return;
      const root = manifest.root ?? folder;
      const project = this.define(root, 'nx', file, manifest.name);

      project.nx = true;
      for (const [name, text] of this.nxNames) if (text === root) this.nxNames.delete(name);
      this.nxNames.set(manifest.name ?? project.name, root);
      project.description ??= clean(manifest.metadata?.description);
      project.tags.push(...(manifest.tags ?? []));
      this.implicit(root, manifest.implicitDependencies, file);
      const nxRoot = this.nxRoots.find((nxRoot) => nxRoot === '.' || root.startsWith(nxRoot + '/'));

      if (nxRoot !== undefined && root !== nxRoot)
        this.later.push(() => {
          if (!this.membership.has(root)) this.membership.set(root, { parent: nxRoot, via: 'nx' });
        });
    });

    for (const nxRoot of this.nxRoots) {
      const project = this.define(nxRoot, 'nx', posix.join(nxRoot, 'nx.json'));

      project.nx = project.aggregator = true;
    }
  }

  private readConstraints(): void {
    this.each(ESLINT_FILE, (_, source) => {
      const at = source.search(DEPENDENCY_CONSTRAINTS_START);

      if (at < 0) return;
      const start = source.indexOf('[', at);
      let depth = 0;
      let end = start;

      for (; end < source.length; end++)
        if (source[end] === '[') depth++;
        else if (source[end] === ']' && !--depth) break;
      // Un littéral JS simple, sans commentaires, est du YAML « flow » valide.
      this.constraints.push(...parseYaml(stripJsonc(source.slice(start, end + 1))));
    });
  }

  private readTsConfigs(): void {
    this.each(TSCONFIG_FILE, (file, source, folder) => {
      const manifest = JSON.parse(stripJsonc(source));
      const compilerOptions = manifest.compilerOptions ?? {};

      if (compilerOptions.paths)
        this.tsPaths.push({
          folder,
          base: joinId(folder, compilerOptions.baseUrl ?? '.'),
          paths: compilerOptions.paths,
        });

      this.later.push(() => {
        for (const reference of manifest.references ?? []) {
          const target = joinId(folder, reference.path.replace(TSCONFIG_SUFFIX, '') || '.');

          const from = [...this.byId.values()]
            .sort((first, second) => depth(second.id) - depth(first.id))
            .find(
              (project) => project.id === '.' || folder === project.id || folder.startsWith(project.id + '/'),
            );

          if (from) this.addReference(from.id, target, 'tsconfig', 'references', file);
        }
      });
    });
  }

  private attachParents(): void {
    for (const project of this.projects) {
      if (project.id === '.') continue;
      const membership = this.membership.get(project.id);

      const above = this.projects.find(
        (otherProject) =>
          otherProject !== project &&
          (otherProject.id === '.' || project.id.startsWith(otherProject.id + '/')),
      )!;

      // Un module intermédiaire plus proche affine un rattachement par glob ou par nx.json, mais pas un <modules> Maven.
      const loose =
        membership &&
        DECLARED_BY_TOOL.test(membership.via) &&
        above.id !== membership.parent &&
        above.id !== '.';

      project.parent = membership && !loose ? membership.parent : above.id;
      project.declaredBy = membership?.via;
    }
  }

  private readSpringConfig(): void {
    // --- Configuration d'exécution -------------------------------------------------
    this.each(SPRING_CONFIG_FILE, (file, source) => {
      const project = projectOf(this.projects, file);
      let flat: Record<string, string> = {};

      if (file.endsWith('.properties')) {
        for (const line of source.split(NEW_LINE)) {
          const match = PROPERTY_LINE.exec(line);

          if (match) flat[match[1]] = match[2];
        }
      } else
        for (const parseAllDocument of parseAllDocuments(source))
          flat = { ...flatten(parseAllDocument.toJS()), ...flat };

      // Un profil ne remplace jamais la valeur par défaut.
      project.config = SPRING_PROFILE_FILE.test(file)
        ? { ...flat, ...project.config }
        : { ...project.config, ...flat };
    });
  }

  private readCompose(): void {
    this.each(COMPOSE_FILE, (_file, source, folder) => {
      const compose = parseAllDocuments(source)[0]?.toJS() as any;

      for (const [service, definition] of Object.entries<any>(compose?.services ?? {})) {
        const context = typeof definition?.build === 'string' ? definition.build : definition?.build?.context;

        if (!context) continue;
        let id = joinId(folder, String(context));

        // Contexte à la racine avec un Dockerfile dans le module : cas courant des monorepos.
        if (id === '.' && typeof definition.build.dockerfile === 'string')
          id = folderOf(posix.normalize(definition.build.dockerfile));
        this.byId.get(id)?.aliases.push(service);
      }
    });
  }

  private addAliases(): void {
    for (const project of this.projects) {
      const name = project.config['spring.application.name'];

      if (name && !name.includes('${')) project.aliases.push(name);
      project.aliases = unique(project.aliases).filter((first) => first !== project.name);
      project.tags = unique(project.tags);
    }
  }

  private guard(file: string, callable: () => void): void {
    try {
      callable();
    } catch (error) {
      this.warnings.push(`${file} : illisible (${(error as Error).message.split('\n')[0]})`);
    }
  }

  private each(pattern: RegExp, callable: (file: string, source: string, folder: string) => void): void {
    for (const [file, source] of this.text)
      if (pattern.test(posix.basename(file))) this.guard(file, () => callable(file, source, folderOf(file)));
  }

  private define(id: string, build: BuildSystem, manifest: string, name?: string, coords?: string): Project {
    const fallback = id === '.' ? posix.basename(this.tree.root.replaceAll('\\', '/')) : posix.basename(id);
    let project = this.byId.get(id);

    if (!project) {
      project = {
        id,
        name: name || fallback,
        manifest,
        build,
        nx: false,
        aggregator: false,
        coords: coords ?? name ?? fallback,
        tags: [],
        aliases: id === '.' ? [] : [fallback],
        config: {},
        langs: [],
        files: 0,
        lines: 0,
        types: 0,
      };

      this.byId.set(id, project);
    } else if (this.RANK[build] > this.RANK[project.build]) {
      // Plusieurs manifestes au même endroit (pom.xml + package.json d'outillage) : le système de build principal l'emporte.
      project.aliases.push(project.name);

      Object.assign(project, {
        build,
        manifest,
        name: name || project.name,
        coords: coords ?? name ?? project.coords,
      });
    } else if (name) project.aliases.push(name);

    return project;
  }

  private addReference(from: string, to: string | undefined, via: string, scope: string, file: string): void {
    if (to && to !== from && this.byId.has(to)) this.declared.push({ from, to, via, scope, file });
  }

  /**
   * Module déclaré dont le dossier manque. S'il est écarté de git, c'est qu'un outil le crée au moment de construire
   * l'application (Capacitor, React Native, générateurs de code) : son absence est normale, on n'en dit rien.
   */
  private missing(file: string, name: string, id: string): void {
    if (id.startsWith('../') || GENERATED_FOLDER.test(id) || this.ignored(id)) return;

    this.warnings.push(
      `« ${name} » est déclaré dans ${file}, mais le dossier ${id} n’est pas dans le dépôt.`,
    );
  }

  private joinMember(parent: string, child: string, via: string, file: string): number {
    return this.later.push(() => {
      if (!this.byId.has(child)) this.missing(file, posix.basename(child), child);
      else if (child !== parent) this.membership.set(child, { parent, via });
    });
  }

  private joinGlobs(parent: string, patterns: string[], manifestName: string, via: string): number {
    return this.later.push(() => {
      const relative = (id: string) =>
        parent === '.' ? id : id.startsWith(parent + '/') ? id.slice(parent.length + 1) : null;

      const yes = patterns.filter((pattern) => !pattern.startsWith('!')).map(globToPattern);

      const no = patterns
        .filter((pattern) => pattern.startsWith('!'))
        .map((pattern) => globToPattern(pattern.slice(1)));

      for (const id of this.byId.keys()) {
        const otherRelative = relative(id);

        if (
          otherRelative &&
          id !== parent &&
          this.text.has(posix.join(id, manifestName)) &&
          yes.some((pattern) => pattern.test(otherRelative)) &&
          !no.some((pattern) => pattern.test(otherRelative))
        )
          this.membership.set(id, { parent, via });
      }
    });
  }

  private noComments(text: string): string {
    return text.replace(STRING_OR_COMMENT, (_, literal) => literal ?? '');
  }

  private inNx(folder: string): boolean {
    return this.nxRoots.some(
      (nxRoot) => nxRoot === '.' || folder === nxRoot || folder.startsWith(nxRoot + '/'),
    );
  }

  private implicit(folder: string, dependencies: string[] | undefined, file: string): number {
    return this.later.push(() => {
      const excluded = new Set(
        (dependencies ?? [])
          .filter((dependency) => dependency.startsWith('!'))
          .map((dependency) => dependency.slice(1)),
      );

      for (const dependency of dependencies ?? []) {
        if (dependency.startsWith('!')) continue;
        const pattern = globToPattern(dependency);

        for (const [name, id] of this.nxNames)
          if (
            (name === dependency || (dependency.includes('*') && pattern.test(name))) &&
            !excluded.has(name)
          )
            this.addReference(folder, id, 'nx', 'implicitDependencies', file);
      }
    });
  }
}

/** `projects` doit être trié du chemin le plus long au plus court. */
export function projectOf(projects: Project[], file: string): Project {
  return projects.find((project) => project.id === '.' || file.startsWith(project.id + '/'))!;
}
