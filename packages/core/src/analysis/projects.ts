import { escapeAll } from '../text.ts';
import * as P from '../posix.ts';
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
const NX_PROJECT_FILE = /^project\.json$/;
const ESLINT_FILE = /eslint/;
const DEP_CONSTRAINTS_START = /["']?depConstraints["']?\s*:\s*\[/;
const TSCONFIG_FILE = /^tsconfig.*\.json$/;
const TSCONFIG_SUFFIX = /\/?tsconfig[\w.-]*\.json$/;
const DECLARED_BY_TOOL = /workspace|nx/;
const SPRING_CONFIG_FILE = /^application(-\w+)?\.(ya?ml|properties)$/;
const NEW_LINE = /\r?\n/;
const PROPERTY_LINE = /^\s*([^#!=:\s][^=:\s]*)\s*[=:]\s*(.*?)\s*$/;
const SPRING_PROFILE_FILE = /application-/;
const COMPOSE_FILE = /^(docker-)?compose.*\.ya?ml$/;

export const WANTED =
  /(^|\/)(package\.json|project\.json|nx\.json|pnpm-workspace\.yaml|Cargo\.toml|pom\.xml|(build|settings)\.gradle(\.kts)?|tsconfig[\w.-]*\.json|\.?eslint(rc)?(\.[\w.]+)?\.?(json|[cm]?js|ts)|\.eslintrc|application(-[\w]+)?\.(ya?ml|properties)|(docker-)?compose[\w.-]*\.ya?ml)$/;

/** Du plus précis au moins précis : « . » contient tout, même un dossier d'une seule lettre. */
export const depth = (id: string): number => (id === '.' ? 0 : id.length);

export interface DeclaredRef {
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
export interface DepConstraint {
  sourceTag?: string;
  allSourceTags?: string[];
  onlyDependOnLibsWithTags?: string[];
  notDependOnLibsWithTags?: string[];
}
export interface Workspace {
  /** Triés du chemin le plus long au plus court, pour `projectOf`. */
  projects: Project[];
  declared: DeclaredRef[];
  tsPaths: TsPaths[];
  constraints: DepConstraint[];
}

const dirOf = (f: string) => P.dirname(f);
const joinId = (dir: string, rel: string) => P.normalize(P.join(dir, rel)).replace(TRAILING_SLASH, '') || '.';
const uniq = <T>(a: T[]) => [...new Set(a)];

export function flatten(
  value: unknown,
  prefix = '',
  out: Record<string, string> = {},
): Record<string, string> {
  if (Array.isArray(value)) value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (value !== null && value !== undefined) out[prefix] = String(value);

  return out;
}

/** Retire commentaires et virgules finales sans toucher aux chaînes (tsconfig, eslintrc). */
export function stripJsonc(s: string): string {
  return s
    .replace(STRING_OR_COMMENT, (_, str) => str ?? '')
    .replace(STRING_OR_TRAILING_COMMA, (_, str) => str ?? '');
}

export function globToRe(glob: string): RegExp {
  const g = glob.replace(CURRENT_FOLDER, '').replace(TRAILING_SLASH, '');

  const re = escapeAll(g, GLOB_SPECIAL).replace(GLOB_WILDCARD, (m) =>
    m.startsWith('**') ? '.*' : m === '*' ? '[^/]*' : '[^/]',
  );

  return new RegExp(`^${re}$`);
}

const tagOf = (xml: string, tag: string) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(xml)?.[1];

const blocks = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);

const clean = (s: unknown) =>
  typeof s === 'string' && s.trim() ? s.trim().replace(BLANKS, ' ').slice(0, MAX_DESCRIPTION) : undefined;

/** Détecte les modules de build (imbriqués ou non), leur hiérarchie et leurs références déclarées. */
export function detectWorkspace(tree: SourceTree, files: string[], warnings: string[]): Workspace {
  return new WorkspaceDetector(tree, files, warnings).run();
}

interface ResolveMavenRefsInput {
  substitute: (s?: string) => string;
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
  private readonly declared: DeclaredRef[] = [];
  private readonly tsPaths: TsPaths[] = [];
  private readonly constraints: DepConstraint[] = [];
  /** enfant → { parent, via } issu d'une déclaration explicite d'agrégateur. */
  private readonly membership = new Map<string, { parent: string; via: string }>();
  /** Résolutions différées : tous les modules doivent être connus avant. */
  private readonly later: (() => void)[] = [];
  private readonly RANK: Record<BuildSystem, number> = {
    aucun: 0,
    nx: 1,
    npm: 2,
    cargo: 3,
    gradle: 4,
    maven: 5,
  };
  private readonly ignored: (dir: string) => boolean;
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
    this.text = this.tree.readAll(this.files.filter((f) => WANTED.test(f) && !TEST_SOURCE.test(f)));
    this.ignored = gitignore(this.tree.readAll(this.files.filter((f) => P.basename(f) === '.gitignore')));
  }

  run(): Workspace {
    this.readMaven();

    this.readGradleSettings();
    this.readGradleBuilds();

    this.readCargo();

    this.readNxConfig();
    this.readPackages();
    this.readNxProjects();
    this.readConstraints();
    this.readTsConfigs();
    if (!this.byId.has('.')) this.define('.', 'aucun', '');

    this.later.forEach((f) => f());

    this.projects = [...this.byId.values()].sort(
      (a, b) => depth(b.id) - depth(a.id) || a.id.localeCompare(b.id),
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
    };
  }

  private readMaven(): void {
    this.each(POM_FILE, (file, raw, dir) => {
      this.readPom(raw, dir, file);
    });
  }

  private readPom(raw: string, dir: string, file: string): void {
    const xml = raw.replace(XML_COMMENT, '');
    const parentXml = blocks(xml, 'parent')[0] ?? '';

    const own = xml.replace(POM_NESTED_SECTION, '');

    const artifact = tagOf(own, 'artifactId') ?? P.basename(dir);
    const group = tagOf(own, 'groupId') ?? tagOf(parentXml, 'groupId') ?? '';

    const props: Record<string, string> = {
      'project.groupId': group,
      groupId: group,
      'project.artifactId': artifact,
      'project.parent.groupId': tagOf(parentXml, 'groupId') ?? group,
    };

    for (const m of (blocks(own, 'properties')[0] ?? '').matchAll(XML_LEAF)) props[m[1]] = m[2];
    const sub = (s = '') => s.replace(MAVEN_PROPERTY, (m, k) => props[k] ?? m);
    const p = this.define(dir, 'maven', file, sub(artifact), `${sub(group)}:${sub(artifact)}`);

    this.maven.set(p.coords, dir);
    p.aggregator = tagOf(own, 'packaging') === 'pom';
    p.description ??= clean(tagOf(own, 'description'));
    // Maven 4 renomme <modules>/<module> en <subprojects>/<subproject>.
    for (const m of [...blocks(xml, 'module'), ...blocks(xml, 'subproject')])
      this.joinMember(dir, joinId(dir, m.trim().replace(POM_SUFFIX, '')), 'maven <modules>', file);

    this.later.push(() => {
      this.resolveMavenRefs({ substitute: sub, parentXml, folder: dir, file, xml });
    });
  }

  private resolveMavenRefs({
    substitute: sub,
    parentXml,
    folder: dir,
    file,
    xml,
  }: ResolveMavenRefsInput): void {
    const lookup = (x: string) => {
      const a = sub(tagOf(x, 'artifactId'));
      const g = sub(tagOf(x, 'groupId'));

      return this.maven.get(`${g}:${a}`);
    };

    if (parentXml) this.addReference(dir, lookup(parentXml), 'maven', 'parent', file);
    const mgmt = blocks(xml, 'dependencyManagement').join('');

    for (const d of blocks(mgmt, 'dependency'))
      if (tagOf(d, 'scope') === 'import') this.addReference(dir, lookup(d), 'maven', 'bom', file);
    for (const d of blocks(xml.replace(POM_MANAGEMENT_SECTION, ''), 'dependency'))
      this.addReference(
        dir,
        lookup(d.replace(POM_EXCLUSIONS, '')),
        'maven',
        tagOf(d, 'type') === 'test-jar' ? 'test' : (tagOf(d, 'scope') ?? 'compile'),
        file,
      );
  }

  private readGradleSettings(): void {
    this.each(GRADLE_SETTINGS_FILE, (file, raw, dir) => {
      this.readSettings(raw, dir, file);
    });
  }

  private readSettings(raw: string, dir: string, file: string): void {
    const src = this.noComments(raw);
    const map = new Map<string, string>([[':', dir]]);

    this.gradleRoots.set(dir, map);
    const root = this.define(dir, 'gradle', file, GRADLE_ROOT_NAME.exec(src)?.[1], ':');

    root.aggregator = true;

    // include("a:b", ":c"), include 'a', 'b' — éventuellement sur plusieurs lignes.
    for (const m of src.matchAll(GRADLE_INCLUDE))
      for (const q of m[1].matchAll(GRADLE_QUOTED_PATH)) {
        // Gradle crée aussi les projets intermédiaires : a:b implique a.
        const seg = q[1].split(':');

        for (let i = 1; i <= seg.length; i++) {
          const gp = ':' + seg.slice(0, i).join(':');

          if (!map.has(gp)) map.set(gp, joinId(dir, seg.slice(0, i).join('/')));
        }
      }

    for (const m of src.matchAll(GRADLE_PROJECT_FOLDER)) map.set(m[1], joinId(dir, m[2]));

    this.addGradleModules(map, file);
  }

  private addGradleModules(map: Map<string, string>, file: string): void {
    for (const [gp, id] of map) {
      if (gp === ':') continue;

      if (!this.files.some((f) => f.startsWith(id + '/'))) {
        this.missing(file, gp, id);
        continue;
      }

      const manifest =
        ['build.gradle.kts', 'build.gradle'].map((b) => P.join(id, b)).find((b) => this.text.has(b)) ?? file;

      const p = this.define(id, 'gradle', manifest, gp.split(':').pop(), gp);

      if (manifest === file) p.aggregator = true;

      this.membership.set(id, {
        parent: map.get(gp.slice(0, gp.lastIndexOf(':')) || ':')!,
        via: 'gradle include',
      });
    }
  }

  private readGradleBuilds(): void {
    this.each(GRADLE_BUILD_FILE, (file, raw, dir) => {
      if (dir.split('/').includes('buildSrc')) return;
      const src = this.noComments(raw);

      this.define(dir, 'gradle', file);

      this.later.push(() => {
        const root = [...this.gradleRoots.keys()]
          .filter((r) => r === '.' || dir === r || dir.startsWith(r + '/'))
          .sort((a, b) => b.length - a.length)[0];

        const map = root === undefined ? undefined : this.gradleRoots.get(root);

        if (!map) return;
        const camel = (s: string) => s.replace(WORD_SEPARATOR, (_, c) => c.toUpperCase());

        const accessor = new Map(
          [...map]
            .filter(([gp]) => gp !== ':')
            .map(([gp, id]) => [gp.slice(1).split(':').map(camel).join('.'), id]),
        );

        for (const m of src.matchAll(GRADLE_PROJECT_DEPENDENCY))
          this.addReference(dir, map.get(m[2]), 'gradle', m[1], file);
        for (const m of src.matchAll(GRADLE_ACCESSOR_DEPENDENCY))
          this.addReference(
            dir,
            accessor.get(m[2].replace(GRADLE_ACCESSOR_SUFFIX, '')),
            'gradle',
            m[1],
            file,
          );
      });
    });
  }

  private readCargo(): void {
    this.each(CARGO_FILE, (file, src, dir) => {
      const t = parseToml(src) as any;

      this.cargo.set(dir, t);
      const p = this.define(dir, 'cargo', file, t.package?.name);

      p.aggregator = !t.package;
      p.description ??= clean(t.package?.description);

      if (t.workspace) {
        const ex = (t.workspace.exclude ?? []).map((x: string) => '!' + x);

        this.joinGlobs(dir, [...(t.workspace.members ?? []), ...ex], 'Cargo.toml', 'cargo workspace');
      }

      this.later.push(() => {
        const wsDir = [...this.cargo.keys()]
          .filter((d) => this.cargo.get(d).workspace && (d === '.' || dir === d || dir.startsWith(d + '/')))
          .sort((a, b) => b.length - a.length)[0];

        const wsDeps = wsDir === undefined ? {} : (this.cargo.get(wsDir).workspace.dependencies ?? {});

        const byName = new Map(
          [...this.cargo].filter(([, c]) => c.package).map(([d, c]) => [c.package.name, d]),
        );

        for (const tb of [t, ...Object.values(t.target ?? {})] as any[])
          for (const [k, scope] of [
            ['dependencies', 'normal'],
            ['dev-dependencies', 'dev'],
            ['build-dependencies', 'build'],
          ])
            for (const [n, v] of Object.entries<any>(tb[k] ?? {})) {
              const inherited = v?.workspace === true;
              const d = inherited ? wsDeps[n] : v;
              const to = d?.path ? joinId(inherited ? wsDir : dir, d.path) : byName.get(d?.package ?? n);

              this.addReference(dir, to, 'cargo', scope, file);
            }
      });
    });
  }

  private readNxConfig(): void {
    this.each(NX_FILE, (_f, src, dir) => {
      this.nxRoots.push(dir);

      // Règles @nx/conformance : même forme que @nx/enforce-module-boundaries.
      const find = (v: any): void => {
        if (!v || typeof v !== 'object') return;
        if (Array.isArray(v.depConstraints)) this.constraints.push(...v.depConstraints);
        Object.values(v).forEach(find);
      };

      find(JSON.parse(stripJsonc(src)).conformance);
    });
  }

  private readPackages(): void {
    this.each(PACKAGE_FILE, (file, src, dir) => {
      this.readPackage(src, dir, file);
    });

    this.each(PNPM_WORKSPACE_FILE, (file, src, dir) => {
      this.define(dir, 'npm', file).aggregator = true;
      this.joinGlobs(dir, parseYaml(src)?.packages ?? [], 'package.json', 'pnpm workspace');
    });
  }

  private readPackage(src: string, dir: string, file: string): void {
    const j = JSON.parse(src);
    const ws: string[] = Array.isArray(j.workspaces) ? j.workspaces : (j.workspaces?.packages ?? []);

    // Les package.json sans nom ne servent souvent qu'à fixer "type": "module" dans un sous-dossier.
    if (!j.name && !j.nx && !ws.length && dir !== '.') return;
    const p = this.define(dir, 'npm', file, j.name);

    p.description ??= clean(j.description);
    if (j.name) this.npmNames.set(j.name, dir);

    if (ws.length) {
      p.aggregator = true;
      this.joinGlobs(dir, ws, 'package.json', 'npm workspaces');
    }

    if (this.inNx(dir)) {
      p.nx = true;
      this.nxNames.set(j.nx?.name ?? p.name, dir);
      if (j.nx?.name && j.nx.name !== p.name) p.aliases.push(j.nx.name);

      p.tags.push(
        ...(j.nx?.tags ?? []),
        j.private ? 'npm:private' : 'npm:public',
        ...(j.keywords ?? []).map((k: string) => `npm:${k}`),
      );

      this.implicit(dir, j.nx?.implicitDependencies, file);
    }

    this.later.push(() => {
      for (const [k, scope] of [
        ['dependencies', 'prod'],
        ['devDependencies', 'dev'],
        ['peerDependencies', 'peer'],
        ['optionalDependencies', 'optional'],
      ])
        for (const n of Object.keys(j[k] ?? {}))
          this.addReference(dir, this.npmNames.get(n), 'npm', scope, file);
    });
  }

  private readNxProjects(): void {
    this.each(NX_PROJECT_FILE, (file, src, dir) => {
      const j = JSON.parse(stripJsonc(src));

      // project.json n'est un manifeste Nx que sous un nx.json, ou s'il en a la forme.
      if (!this.inNx(dir) && !j.targets && !j.projectType) return;
      const root = j.root ?? dir;
      const p = this.define(root, 'nx', file, j.name);

      p.nx = true;
      for (const [n, d] of this.nxNames) if (d === root) this.nxNames.delete(n);
      this.nxNames.set(j.name ?? p.name, root);
      p.description ??= clean(j.metadata?.description);
      p.tags.push(...(j.tags ?? []));
      this.implicit(root, j.implicitDependencies, file);
      const nxRoot = this.nxRoots.find((r) => r === '.' || root.startsWith(r + '/'));

      if (nxRoot !== undefined && root !== nxRoot)
        this.later.push(() => {
          if (!this.membership.has(root)) this.membership.set(root, { parent: nxRoot, via: 'nx' });
        });
    });

    for (const r of this.nxRoots) {
      const p = this.define(r, 'nx', P.join(r, 'nx.json'));

      p.nx = p.aggregator = true;
    }
  }

  private readConstraints(): void {
    this.each(ESLINT_FILE, (_f, src) => {
      const at = src.search(DEP_CONSTRAINTS_START);

      if (at < 0) return;
      const start = src.indexOf('[', at);
      let depth = 0;
      let end = start;

      for (; end < src.length; end++)
        if (src[end] === '[') depth++;
        else if (src[end] === ']' && !--depth) break;
      // Un littéral JS simple, sans commentaires, est du YAML « flow » valide.
      this.constraints.push(...parseYaml(stripJsonc(src.slice(start, end + 1))));
    });
  }

  private readTsConfigs(): void {
    this.each(TSCONFIG_FILE, (file, src, dir) => {
      const j = JSON.parse(stripJsonc(src));
      const o = j.compilerOptions ?? {};

      if (o.paths) this.tsPaths.push({ folder: dir, base: joinId(dir, o.baseUrl ?? '.'), paths: o.paths });

      this.later.push(() => {
        for (const r of j.references ?? []) {
          const target = joinId(dir, r.path.replace(TSCONFIG_SUFFIX, '') || '.');

          const from = [...this.byId.values()]
            .sort((a, b) => depth(b.id) - depth(a.id))
            .find((p) => p.id === '.' || dir === p.id || dir.startsWith(p.id + '/'));

          if (from) this.addReference(from.id, target, 'tsconfig', 'references', file);
        }
      });
    });
  }

  private attachParents(): void {
    for (const p of this.projects) {
      if (p.id === '.') continue;
      const m = this.membership.get(p.id);
      const above = this.projects.find((q) => q !== p && (q.id === '.' || p.id.startsWith(q.id + '/')))!;
      // Un module intermédiaire plus proche affine un rattachement par glob ou par nx.json, mais pas un <modules> Maven.
      const loose = m && DECLARED_BY_TOOL.test(m.via) && above.id !== m.parent && above.id !== '.';

      p.parent = m && !loose ? m.parent : above.id;
      p.declaredBy = m?.via;
    }
  }

  private readSpringConfig(): void {
    // --- Configuration d'exécution -------------------------------------------------
    this.each(SPRING_CONFIG_FILE, (file, src) => {
      const p = projectOf(this.projects, file);
      let flat: Record<string, string> = {};

      if (file.endsWith('.properties')) {
        for (const l of src.split(NEW_LINE)) {
          const m = PROPERTY_LINE.exec(l);

          if (m) flat[m[1]] = m[2];
        }
      } else for (const d of parseAllDocuments(src)) flat = { ...flatten(d.toJS()), ...flat };
      // Un profil ne remplace jamais la valeur par défaut.
      p.config = SPRING_PROFILE_FILE.test(file) ? { ...flat, ...p.config } : { ...p.config, ...flat };
    });
  }

  private readCompose(): void {
    this.each(COMPOSE_FILE, (_file, src, dir) => {
      const doc = parseAllDocuments(src)[0]?.toJS() as any;

      for (const [svc, def] of Object.entries<any>(doc?.services ?? {})) {
        const ctx = typeof def?.build === 'string' ? def.build : def?.build?.context;

        if (!ctx) continue;
        let id = joinId(dir, String(ctx));

        // Contexte à la racine avec un Dockerfile dans le module : cas courant des monorepos.
        if (id === '.' && typeof def.build.dockerfile === 'string')
          id = dirOf(P.normalize(def.build.dockerfile));
        this.byId.get(id)?.aliases.push(svc);
      }
    });
  }

  private addAliases(): void {
    for (const p of this.projects) {
      const n = p.config['spring.application.name'];

      if (n && !n.includes('${')) p.aliases.push(n);
      p.aliases = uniq(p.aliases).filter((a) => a !== p.name);
      p.tags = uniq(p.tags);
    }
  }

  private guard(file: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.warnings.push(`${file} : illisible (${(e as Error).message.split('\n')[0]})`);
    }
  }

  private each(re: RegExp, fn: (file: string, src: string, dir: string) => void): void {
    for (const [f, src] of this.text) if (re.test(P.basename(f))) this.guard(f, () => fn(f, src, dirOf(f)));
  }

  private define(id: string, build: BuildSystem, manifest: string, name?: string, coords?: string): Project {
    const fallback = id === '.' ? P.basename(this.tree.root.replaceAll('\\', '/')) : P.basename(id);
    let p = this.byId.get(id);

    if (!p) {
      p = {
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

      this.byId.set(id, p);
    } else if (this.RANK[build] > this.RANK[p.build]) {
      // Plusieurs manifestes au même endroit (pom.xml + package.json d'outillage) : le système de build principal l'emporte.
      p.aliases.push(p.name);
      Object.assign(p, { build, manifest, name: name || p.name, coords: coords ?? name ?? p.coords });
    } else if (name) p.aliases.push(name);

    return p;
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
      if (!this.byId.has(child)) this.missing(file, P.basename(child), child);
      else if (child !== parent) this.membership.set(child, { parent, via });
    });
  }

  private joinGlobs(parent: string, patterns: string[], manifestName: string, via: string): number {
    return this.later.push(() => {
      const rel = (id: string) =>
        parent === '.' ? id : id.startsWith(parent + '/') ? id.slice(parent.length + 1) : null;

      const yes = patterns.filter((p) => !p.startsWith('!')).map(globToRe);
      const no = patterns.filter((p) => p.startsWith('!')).map((p) => globToRe(p.slice(1)));

      for (const id of this.byId.keys()) {
        const r = rel(id);

        if (
          r &&
          id !== parent &&
          this.text.has(P.join(id, manifestName)) &&
          yes.some((x) => x.test(r)) &&
          !no.some((x) => x.test(r))
        )
          this.membership.set(id, { parent, via });
      }
    });
  }

  private noComments(s: string): string {
    return s.replace(STRING_OR_COMMENT, (_, str) => str ?? '');
  }

  private inNx(dir: string): boolean {
    return this.nxRoots.some((r) => r === '.' || dir === r || dir.startsWith(r + '/'));
  }

  private implicit(dir: string, deps: string[] | undefined, file: string): number {
    return this.later.push(() => {
      const excluded = new Set((deps ?? []).filter((d) => d.startsWith('!')).map((d) => d.slice(1)));

      for (const d of deps ?? []) {
        if (d.startsWith('!')) continue;
        const re = globToRe(d);

        for (const [n, id] of this.nxNames)
          if ((n === d || (d.includes('*') && re.test(n))) && !excluded.has(n))
            this.addReference(dir, id, 'nx', 'implicitDependencies', file);
      }
    });
  }
}

/** `projects` doit être trié du chemin le plus long au plus court. */
export function projectOf(projects: Project[], file: string): Project {
  return projects.find((p) => p.id === '.' || file.startsWith(p.id + '/'))!;
}
