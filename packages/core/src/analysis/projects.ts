import * as P from '../posix.ts';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml, parseAllDocuments } from 'yaml';
import type { BuildSystem, Project } from '../model.ts';
import type { SourceTree } from '../source/tree.ts';
import { gitignore } from '../source/ignore.ts';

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
  dir: string;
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
const joinId = (dir: string, rel: string) => P.normalize(P.join(dir, rel)).replace(/\/$/, '') || '.';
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
    .replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str) => str ?? '')
    .replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|,(?=\s*[}\]])/g, (_, str) => str ?? '');
}

export function globToRe(glob: string): RegExp {
  const g = glob.replace(/^\.\//, '').replace(/\/$/, '');

  const re = g
    .replace(/[.+^${}()|\\]/g, '\\$&')
    .replace(/\*\*\/?|\*|\?/g, (m) => (m.startsWith('**') ? '.*' : m === '*' ? '[^/]*' : '[^/]'));

  return new RegExp(`^${re}$`);
}

const tagOf = (xml: string, tag: string) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(xml)?.[1];

const blocks = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);

const clean = (s: unknown) =>
  typeof s === 'string' && s.trim() ? s.trim().replace(/\s+/g, ' ').slice(0, 300) : undefined;

/** Détecte les modules de build (imbriqués ou non), leur hiérarchie et leurs références déclarées. */
export function detectWorkspace(tree: SourceTree, files: string[], warnings: string[]): Workspace {
  const text = tree.readAll(files.filter((f) => WANTED.test(f) && !/(^|\/)src\/(test|it)\//.test(f)));
  const byId = new Map<string, Project>();
  const declared: DeclaredRef[] = [];
  const tsPaths: TsPaths[] = [];
  const constraints: DepConstraint[] = [];
  /** enfant → { parent, via } issu d'une déclaration explicite d'agrégateur. */
  const membership = new Map<string, { parent: string; via: string }>();
  /** Résolutions différées : tous les modules doivent être connus avant. */
  const later: (() => void)[] = [];

  const guard = (file: string, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      warnings.push(`${file} : illisible (${(e as Error).message.split('\n')[0]})`);
    }
  };

  const each = (re: RegExp, fn: (file: string, src: string, dir: string) => void) => {
    for (const [f, src] of text) if (re.test(P.basename(f))) guard(f, () => fn(f, src, dirOf(f)));
  };

  const RANK: Record<BuildSystem, number> = { aucun: 0, nx: 1, npm: 2, cargo: 3, gradle: 4, maven: 5 };

  const define = (
    id: string,
    build: BuildSystem,
    manifest: string,
    name?: string,
    coords?: string,
  ): Project => {
    const fallback = id === '.' ? P.basename(tree.root.replaceAll('\\', '/')) : P.basename(id);
    let p = byId.get(id);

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

      byId.set(id, p);
    } else if (RANK[build] > RANK[p.build]) {
      // Plusieurs manifestes au même endroit (pom.xml + package.json d'outillage) : le système de build principal l'emporte.
      p.aliases.push(p.name);
      Object.assign(p, { build, manifest, name: name || p.name, coords: coords ?? name ?? p.coords });
    } else if (name) p.aliases.push(name);

    return p;
  };

  const ref = (from: string, to: string | undefined, via: string, scope: string, file: string) => {
    if (to && to !== from && byId.has(to)) declared.push({ from, to, via, scope, file });
  };

  const ignored = gitignore(tree.readAll(files.filter((f) => P.basename(f) === '.gitignore')));

  /**
   * Module déclaré dont le dossier manque. S'il est écarté de git, c'est qu'un outil le crée au moment de construire
   * l'application (Capacitor, React Native, générateurs de code) : son absence est normale, on n'en dit rien.
   */
  const missing = (file: string, name: string, id: string) => {
    if (
      id.startsWith('../') ||
      /(^|\/)(node_modules|build|target|dist|generated|capacitor-cordova-android-plugins)(\/|$)/.test(id) ||
      ignored(id)
    )
      return;
    warnings.push(`« ${name} » est déclaré dans ${file}, mais le dossier ${id} n’est pas dans le dépôt.`);
  };

  const joinMember = (parent: string, child: string, via: string, file: string) =>
    later.push(() => {
      if (!byId.has(child)) missing(file, P.basename(child), child);
      else if (child !== parent) membership.set(child, { parent, via });
    });

  const joinGlobs = (parent: string, patterns: string[], manifestName: string, via: string) =>
    later.push(() => {
      const rel = (id: string) =>
        parent === '.' ? id : id.startsWith(parent + '/') ? id.slice(parent.length + 1) : null;

      const yes = patterns.filter((p) => !p.startsWith('!')).map(globToRe);
      const no = patterns.filter((p) => p.startsWith('!')).map((p) => globToRe(p.slice(1)));

      for (const id of byId.keys()) {
        const r = rel(id);

        if (
          r &&
          id !== parent &&
          text.has(P.join(id, manifestName)) &&
          yes.some((x) => x.test(r)) &&
          !no.some((x) => x.test(r))
        )
          membership.set(id, { parent, via });
      }
    });

  // --- Maven -----------------------------------------------------------------
  const maven = new Map<string, string>();

  each(/^pom\.xml$/, (file, raw, dir) => {
    const xml = raw.replace(/<!--[\s\S]*?-->/g, '');
    const parentXml = blocks(xml, 'parent')[0] ?? '';

    const own = xml.replace(
      /<(parent|dependencies|dependencyManagement|build|profiles|reporting)>[\s\S]*?<\/\1>/g,
      '',
    );

    const artifact = tagOf(own, 'artifactId') ?? P.basename(dir);
    const group = tagOf(own, 'groupId') ?? tagOf(parentXml, 'groupId') ?? '';

    const props: Record<string, string> = {
      'project.groupId': group,
      groupId: group,
      'project.artifactId': artifact,
      'project.parent.groupId': tagOf(parentXml, 'groupId') ?? group,
    };

    for (const m of (blocks(own, 'properties')[0] ?? '').matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g))
      props[m[1]] = m[2];
    const sub = (s = '') => s.replace(/\$\{([^}]+)\}/g, (m, k) => props[k] ?? m);
    const p = define(dir, 'maven', file, sub(artifact), `${sub(group)}:${sub(artifact)}`);

    maven.set(p.coords, dir);
    p.aggregator = tagOf(own, 'packaging') === 'pom';
    p.description ??= clean(tagOf(own, 'description'));
    // Maven 4 renomme <modules>/<module> en <subprojects>/<subproject>.
    for (const m of [...blocks(xml, 'module'), ...blocks(xml, 'subproject')])
      joinMember(dir, joinId(dir, m.trim().replace(/\/?pom\.xml$/, '')), 'maven <modules>', file);

    later.push(() => {
      const lookup = (x: string) => {
        const a = sub(tagOf(x, 'artifactId'));
        const g = sub(tagOf(x, 'groupId'));

        return maven.get(`${g}:${a}`);
      };

      if (parentXml) ref(dir, lookup(parentXml), 'maven', 'parent', file);
      const mgmt = blocks(xml, 'dependencyManagement').join('');

      for (const d of blocks(mgmt, 'dependency'))
        if (tagOf(d, 'scope') === 'import') ref(dir, lookup(d), 'maven', 'bom', file);
      for (const d of blocks(
        xml.replace(/<(dependencyManagement|plugins|pluginManagement)>[\s\S]*?<\/\1>/g, ''),
        'dependency',
      ))
        ref(
          dir,
          lookup(d.replace(/<exclusions>[\s\S]*?<\/exclusions>/g, '')),
          'maven',
          tagOf(d, 'type') === 'test-jar' ? 'test' : (tagOf(d, 'scope') ?? 'compile'),
          file,
        );
    });
  });

  // --- Gradle ----------------------------------------------------------------
  /** racine du build → chemin Gradle → dossier */
  const gradleRoots = new Map<string, Map<string, string>>();

  const noComments = (s: string) =>
    s.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str) => str ?? '');

  each(/^settings\.gradle(\.kts)?$/, (file, raw, dir) => {
    const src = noComments(raw);
    const map = new Map<string, string>([[':', dir]]);

    gradleRoots.set(dir, map);
    const root = define(dir, 'gradle', file, /rootProject\.name\s*=\s*["']([^"']+)/.exec(src)?.[1], ':');

    root.aggregator = true;

    // include("a:b", ":c"), include 'a', 'b' — éventuellement sur plusieurs lignes.
    for (const m of src.matchAll(/\binclude\b\s*\(?((?:\s*,?\s*["'][^"']+["'])+)/g))
      for (const q of m[1].matchAll(/["']:?([^"']+)["']/g)) {
        // Gradle crée aussi les projets intermédiaires : a:b implique a.
        const seg = q[1].split(':');

        for (let i = 1; i <= seg.length; i++) {
          const gp = ':' + seg.slice(0, i).join(':');

          if (!map.has(gp)) map.set(gp, joinId(dir, seg.slice(0, i).join('/')));
        }
      }

    for (const m of src.matchAll(
      /project\(\s*["'](:[^"']+)["']\s*\)\.projectDir\s*=\s*(?:new\s+)?[Ff]ile\([^"']*["']([^"']+)["']/g,
    ))
      map.set(m[1], joinId(dir, m[2]));

    for (const [gp, id] of map) {
      if (gp === ':') continue;

      if (!files.some((f) => f.startsWith(id + '/'))) {
        missing(file, gp, id);
        continue;
      }

      const manifest =
        ['build.gradle.kts', 'build.gradle'].map((b) => P.join(id, b)).find((b) => text.has(b)) ?? file;

      const p = define(id, 'gradle', manifest, gp.split(':').pop(), gp);

      if (manifest === file) p.aggregator = true;

      membership.set(id, {
        parent: map.get(gp.slice(0, gp.lastIndexOf(':')) || ':')!,
        via: 'gradle include',
      });
    }
  });

  each(/^build\.gradle(\.kts)?$/, (file, raw, dir) => {
    if (dir.split('/').includes('buildSrc')) return;
    const src = noComments(raw);

    define(dir, 'gradle', file);

    later.push(() => {
      const root = [...gradleRoots.keys()]
        .filter((r) => r === '.' || dir === r || dir.startsWith(r + '/'))
        .sort((a, b) => b.length - a.length)[0];

      const map = root === undefined ? undefined : gradleRoots.get(root);

      if (!map) return;
      const camel = (s: string) => s.replace(/[-_](\w)/g, (_, c) => c.toUpperCase());

      const accessor = new Map(
        [...map]
          .filter(([gp]) => gp !== ':')
          .map(([gp, id]) => [gp.slice(1).split(':').map(camel).join('.'), id]),
      );

      for (const m of src.matchAll(
        /\b(\w+)\s*\(?\s*(?:(?:platform|testFixtures|enforcedPlatform)\s*\(\s*)?project\(\s*(?:path\s*[:=]\s*)?["'](:[^"']+)["']/g,
      ))
        ref(dir, map.get(m[2]), 'gradle', m[1], file);
      for (const m of src.matchAll(/\b(\w+)\s*\(\s*projects\.([\w.]+)/g))
        ref(dir, accessor.get(m[2].replace(/\.dependencyProject$/, '')), 'gradle', m[1], file);
    });
  });

  // --- Cargo -----------------------------------------------------------------
  const cargo = new Map<string, any>();

  each(/^Cargo\.toml$/, (file, src, dir) => {
    const t = parseToml(src) as any;

    cargo.set(dir, t);
    const p = define(dir, 'cargo', file, t.package?.name);

    p.aggregator = !t.package;
    p.description ??= clean(t.package?.description);

    if (t.workspace) {
      const ex = (t.workspace.exclude ?? []).map((x: string) => '!' + x);

      joinGlobs(dir, [...(t.workspace.members ?? []), ...ex], 'Cargo.toml', 'cargo workspace');
    }

    later.push(() => {
      const wsDir = [...cargo.keys()]
        .filter((d) => cargo.get(d).workspace && (d === '.' || dir === d || dir.startsWith(d + '/')))
        .sort((a, b) => b.length - a.length)[0];

      const wsDeps = wsDir === undefined ? {} : (cargo.get(wsDir).workspace.dependencies ?? {});
      const byName = new Map([...cargo].filter(([, c]) => c.package).map(([d, c]) => [c.package.name, d]));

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

            ref(dir, to, 'cargo', scope, file);
          }
    });
  });

  // --- npm / pnpm / Nx ---------------------------------------------------------
  const npmNames = new Map<string, string>();
  const nxNames = new Map<string, string>();
  const nxRoots: string[] = [];

  each(/^nx\.json$/, (_f, src, dir) => {
    nxRoots.push(dir);

    // Règles @nx/conformance : même forme que @nx/enforce-module-boundaries.
    const find = (v: any): void => {
      if (!v || typeof v !== 'object') return;
      if (Array.isArray(v.depConstraints)) constraints.push(...v.depConstraints);
      Object.values(v).forEach(find);
    };

    find(JSON.parse(stripJsonc(src)).conformance);
  });

  const inNx = (dir: string) => nxRoots.some((r) => r === '.' || dir === r || dir.startsWith(r + '/'));

  const implicit = (dir: string, deps: string[] | undefined, file: string) =>
    later.push(() => {
      const excluded = new Set((deps ?? []).filter((d) => d.startsWith('!')).map((d) => d.slice(1)));

      for (const d of deps ?? []) {
        if (d.startsWith('!')) continue;
        const re = globToRe(d);

        for (const [n, id] of nxNames)
          if ((n === d || (d.includes('*') && re.test(n))) && !excluded.has(n))
            ref(dir, id, 'nx', 'implicitDependencies', file);
      }
    });

  each(/^package\.json$/, (file, src, dir) => {
    const j = JSON.parse(src);
    const ws: string[] = Array.isArray(j.workspaces) ? j.workspaces : (j.workspaces?.packages ?? []);

    // Les package.json sans nom ne servent souvent qu'à fixer "type": "module" dans un sous-dossier.
    if (!j.name && !j.nx && !ws.length && dir !== '.') return;
    const p = define(dir, 'npm', file, j.name);

    p.description ??= clean(j.description);
    if (j.name) npmNames.set(j.name, dir);

    if (ws.length) {
      p.aggregator = true;
      joinGlobs(dir, ws, 'package.json', 'npm workspaces');
    }

    if (inNx(dir)) {
      p.nx = true;
      nxNames.set(j.nx?.name ?? p.name, dir);
      if (j.nx?.name && j.nx.name !== p.name) p.aliases.push(j.nx.name);

      p.tags.push(
        ...(j.nx?.tags ?? []),
        j.private ? 'npm:private' : 'npm:public',
        ...(j.keywords ?? []).map((k: string) => `npm:${k}`),
      );

      implicit(dir, j.nx?.implicitDependencies, file);
    }

    later.push(() => {
      for (const [k, scope] of [
        ['dependencies', 'prod'],
        ['devDependencies', 'dev'],
        ['peerDependencies', 'peer'],
        ['optionalDependencies', 'optional'],
      ])
        for (const n of Object.keys(j[k] ?? {})) ref(dir, npmNames.get(n), 'npm', scope, file);
    });
  });

  each(/^pnpm-workspace\.yaml$/, (file, src, dir) => {
    define(dir, 'npm', file).aggregator = true;
    joinGlobs(dir, parseYaml(src)?.packages ?? [], 'package.json', 'pnpm workspace');
  });

  each(/^project\.json$/, (file, src, dir) => {
    const j = JSON.parse(stripJsonc(src));

    // project.json n'est un manifeste Nx que sous un nx.json, ou s'il en a la forme.
    if (!inNx(dir) && !j.targets && !j.projectType) return;
    const root = j.root ?? dir;
    const p = define(root, 'nx', file, j.name);

    p.nx = true;
    for (const [n, d] of nxNames) if (d === root) nxNames.delete(n);
    nxNames.set(j.name ?? p.name, root);
    p.description ??= clean(j.metadata?.description);
    p.tags.push(...(j.tags ?? []));
    implicit(root, j.implicitDependencies, file);
    const nxRoot = nxRoots.find((r) => r === '.' || root.startsWith(r + '/'));

    if (nxRoot !== undefined && root !== nxRoot)
      later.push(() => {
        if (!membership.has(root)) membership.set(root, { parent: nxRoot, via: 'nx' });
      });
  });

  for (const r of nxRoots) {
    const p = define(r, 'nx', P.join(r, 'nx.json'));

    p.nx = p.aggregator = true;
  }

  each(/eslint/, (_f, src) => {
    const at = src.search(/["']?depConstraints["']?\s*:\s*\[/);

    if (at < 0) return;
    const start = src.indexOf('[', at);
    let depth = 0;
    let end = start;

    for (; end < src.length; end++)
      if (src[end] === '[') depth++;
      else if (src[end] === ']' && !--depth) break;
    // Un littéral JS simple, sans commentaires, est du YAML « flow » valide.
    constraints.push(...parseYaml(stripJsonc(src.slice(start, end + 1))));
  });

  each(/^tsconfig.*\.json$/, (file, src, dir) => {
    const j = JSON.parse(stripJsonc(src));
    const o = j.compilerOptions ?? {};

    if (o.paths) tsPaths.push({ dir, base: joinId(dir, o.baseUrl ?? '.'), paths: o.paths });

    later.push(() => {
      for (const r of j.references ?? []) {
        const target = joinId(dir, r.path.replace(/\/?tsconfig[\w.-]*\.json$/, '') || '.');

        const from = [...byId.values()]
          .sort((a, b) => depth(b.id) - depth(a.id))
          .find((p) => p.id === '.' || dir === p.id || dir.startsWith(p.id + '/'));

        if (from) ref(from.id, target, 'tsconfig', 'references', file);
      }
    });
  });

  if (!byId.has('.')) define('.', 'aucun', '');
  later.forEach((f) => f());

  const projects = [...byId.values()].sort((a, b) => depth(b.id) - depth(a.id) || a.id.localeCompare(b.id));

  for (const p of projects) {
    if (p.id === '.') continue;
    const m = membership.get(p.id);
    const above = projects.find((q) => q !== p && (q.id === '.' || p.id.startsWith(q.id + '/')))!;
    // Un module intermédiaire plus proche affine un rattachement par glob ou par nx.json, mais pas un <modules> Maven.
    const loose = m && /workspace|nx/.test(m.via) && above.id !== m.parent && above.id !== '.';

    p.parent = m && !loose ? m.parent : above.id;
    p.declaredBy = m?.via;
  }

  // --- Configuration d'exécution -------------------------------------------------
  each(/^application(-\w+)?\.(ya?ml|properties)$/, (file, src) => {
    const p = projectOf(projects, file);
    let flat: Record<string, string> = {};

    if (file.endsWith('.properties')) {
      for (const l of src.split(/\r?\n/)) {
        const m = /^\s*([^#!=:\s][^=:\s]*)\s*[=:]\s*(.*?)\s*$/.exec(l);

        if (m) flat[m[1]] = m[2];
      }
    } else for (const d of parseAllDocuments(src)) flat = { ...flatten(d.toJS()), ...flat };
    // Un profil ne remplace jamais la valeur par défaut.
    p.config = /application-/.test(file) ? { ...flat, ...p.config } : { ...p.config, ...flat };
  });

  each(/^(docker-)?compose.*\.ya?ml$/, (_file, src, dir) => {
    const doc = parseAllDocuments(src)[0]?.toJS() as any;

    for (const [svc, def] of Object.entries<any>(doc?.services ?? {})) {
      const ctx = typeof def?.build === 'string' ? def.build : def?.build?.context;

      if (!ctx) continue;
      let id = joinId(dir, String(ctx));

      // Contexte à la racine avec un Dockerfile dans le module : cas courant des monorepos.
      if (id === '.' && typeof def.build.dockerfile === 'string')
        id = dirOf(P.normalize(def.build.dockerfile));
      byId.get(id)?.aliases.push(svc);
    }
  });

  for (const p of projects) {
    const n = p.config['spring.application.name'];

    if (n && !n.includes('${')) p.aliases.push(n);
    p.aliases = uniq(p.aliases).filter((a) => a !== p.name);
    p.tags = uniq(p.tags);
  }

  return { projects, declared, tsPaths, constraints };
}

/** `projects` doit être trié du chemin le plus long au plus court. */
export function projectOf(projects: Project[], file: string): Project {
  return projects.find((p) => p.id === '.' || file.startsWith(p.id + '/'))!;
}
