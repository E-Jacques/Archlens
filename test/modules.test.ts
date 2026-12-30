import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS } from '@archlens/core/config.ts';
import { audit } from '@archlens/core/review/audit.ts';
import type { Snapshot } from '@archlens/core/model.ts';
import { snap } from './helpers.ts';
import { systems } from '@archlens/core/analysis/systems.ts';

const tree = (s: Snapshot) =>
  Object.fromEntries(
    s.projects.map((p) => [p.name, s.projects.find((q) => q.id === p.parent)?.name ?? null]),
  );

const owner = (s: Snapshot, t: string) => {
  const id = s.types.find((x) => x.name === t)!.project;

  return s.projects.find((p) => p.id === id)!.name;
};

const ref = (s: Snapshot, a: string, b: string) =>
  s.refs.find(
    (r) =>
      r.from === s.projects.find((p) => p.name === a)!.id &&
      r.to === s.projects.find((p) => p.name === b)!.id,
  );

test('Maven : modules imbriqués, dépendance héritée, classes rattachées', async () => {
  const pom = (id: string, body = '') =>
    `<project><parent><groupId>g</groupId><artifactId>root</artifactId><version>1</version></parent><artifactId>${id}</artifactId>${body}</project>`;

  const s = await snap({
    'pom.xml':
      '<project><groupId>g</groupId><artifactId>root</artifactId><version>1</version><packaging>pom</packaging><modules><module>core</module><module>sales</module></modules></project>',
    'core/pom.xml': pom('core'),
    'core/src/main/java/g/core/Money.java': 'package g.core; public class Money {}',
    'sales/pom.xml': pom('sales', '<packaging>pom</packaging><modules><module>api</module></modules>'),
    'sales/api/pom.xml':
      '<project><parent><groupId>g</groupId><artifactId>sales</artifactId><version>1</version></parent><artifactId>api</artifactId><dependencies><dependency><groupId>${project.groupId}</groupId><artifactId>core</artifactId></dependency></dependencies></project>',
    'sales/api/src/main/java/g/api/Cart.java':
      'package g.api; import g.core.Money; public class Cart { Money total; }',
  });

  assert.deepEqual(tree(s), { root: null, core: 'root', sales: 'root', api: 'sales' });
  assert.equal(owner(s, 'Cart'), 'api');
  assert.equal(owner(s, 'Money'), 'core');
  assert.equal(ref(s, 'api', 'core')?.uses, 1);
});

test('Gradle : settings.gradle(.kts), project(":a:b") et accesseurs typés', async () => {
  const s = await snap({
    'settings.gradle.kts': 'rootProject.name = "sales"\ninclude(":core", ":apps:web")\n',
    'build.gradle.kts': '',
    'core/build.gradle.kts': 'plugins { java }',
    'core/src/main/java/c/Core.java': 'package c; public class Core {}',
    'apps/web/build.gradle.kts': 'dependencies { implementation(project(":core")) }',
    'apps/web/src/main/java/w/Web.java': 'package w; import c.Core; public class Web { Core c; }',
  });

  assert.equal(owner(s, 'Web'), 'web');
  assert.ok(ref(s, 'web', 'core')?.declared.length, JSON.stringify(s.refs));
});

test('Cargo : workspace avec glob, dépendance par chemin', async () => {
  const s = await snap({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
    'crates/core/Cargo.toml': '[package]\nname = "my-core"\nversion = "0.1.0"\n',
    'crates/core/src/lib.rs': 'pub struct Engine;',
    'crates/app/Cargo.toml':
      '[package]\nname = "my-app"\nversion = "0.1.0"\n[dependencies]\nmy-core = { path = "../core" }\n',
    'crates/app/src/main.rs': 'use my_core::Engine;\nstruct App { e: Engine }\nfn main() {}',
  });

  assert.equal(owner(s, 'Engine'), 'my-core');
  assert.equal(ref(s, 'my-app', 'my-core')?.uses, 1);
});

test('pnpm : workspace ; import sans dépendance déclarée signalé', async () => {
  const s = await snap({
    'package.json': '{"name":"root","private":true}',
    'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n',
    'packages/a/package.json': '{"name":"@x/a","main":"src/index.ts"}',
    'packages/a/src/index.ts': 'export class A {}',
    'packages/b/package.json': '{"name":"@x/b"}',
    'packages/b/src/index.ts': `import { A } from '@x/a';\nexport class B { a = new A(); }`,
  });

  assert.equal(ref(s, '@x/b', '@x/a')?.uses, 1);
  assert.ok(audit(s, DEFAULTS).some((f) => f.rule === 'REF-NON-DECLAREE'));
});

test('Nx : project.json, tags et frontières', async () => {
  const s = await snap({
    'package.json': '{"name":"ws"}',
    'nx.json': '{}',
    'tsconfig.base.json': '{"compilerOptions":{"paths":{"@ws/ui":["libs/ui/src/index.ts"]}}}',
    'eslint.config.mjs': `export default [{ rules: { '@nx/enforce-module-boundaries': ['error', { depConstraints: [{ sourceTag: 'type:util', onlyDependOnLibsWithTags: ['type:util'] }] }] } }];`,
    'libs/ui/project.json': '{"name":"ui","tags":["type:ui"]}',
    'libs/ui/src/index.ts': 'export class Ui {}',
    'libs/util/project.json': '{"name":"util","tags":["type:util"]}',
    'libs/util/src/index.ts': `import { Ui } from '@ws/ui';\nexport class U { u = new Ui(); }`,
  });

  assert.equal(owner(s, 'U'), 'util');

  assert.deepEqual(
    audit(s, DEFAULTS)
      .filter((f) => f.rule === 'FRONTIERE-NX')
      .map((f) => f.title),
    ['Frontière Nx franchie : util → ui'],
  );
});

test('cycle entre modules et règle interdite du dépôt', async () => {
  const s = await snap({
    'package.json': '{"name":"r","workspaces":["a","b"]}',
    'a/package.json': '{"name":"a","dependencies":{"b":"*"}}',
    'a/index.ts': `import { B } from 'b';\nexport class A { b?: B }`,
    'b/package.json': '{"name":"b","dependencies":{"a":"*"}}',
    'b/index.ts': `import { A } from 'a';\nexport class B { a?: A }`,
  });

  const rules = audit(s, { ...DEFAULTS, forbidden: [{ from: 'a', to: 'b' } as never] }).map((f) => f.rule);

  assert.ok(rules.includes('CYCLE-MODULES'), rules.join());
  assert.ok(rules.includes('REGLE-INTERDITE'), rules.join());
});

test('systèmes : regroupés par agrégateur, redécoupés par dossier au-delà de 12 modules', async () => {
  const pom = (id: string, body = '') =>
    `<project><groupId>g</groupId><artifactId>${id}</artifactId><version>1</version>${body}</project>`;

  const s = await snap({
    'back/pom.xml': pom(
      'back',
      '<packaging>pom</packaging><modules><module>api</module><module>core</module></modules>',
    ),
    'back/api/pom.xml': pom('api', '<description>Expose\n  les routes.</description>'),
    'back/api/src/main/java/a/A.java': 'package a; public class A {}',
    'back/core/pom.xml': pom('core'),
    'back/core/src/main/java/c/C.java': 'package c; public class C {}',
  });

  assert.deepEqual(
    systems(s.projects).map((x) => [x.name, x.modules.sort()]),
    [['back', ['back/api', 'back/core']]],
  );

  assert.equal(s.projects.find((p) => p.id === 'back/api')?.description, 'Expose les routes.');

  const many = {
    'nx.json': '{}',
    'package.json': '{"name":"m"}',
    ...Object.fromEntries(
      ['a', 'b'].flatMap((d) =>
        Array.from({ length: 7 }, (_, i) => [
          [`libs/${d}/${i}/project.json`, `{"name":"${d}${i}"}`],
          [`libs/${d}/${i}/src/x.ts`, `export class X${d}${i} {}`],
        ]).flat(),
      ),
    ),
  };

  const groups = systems((await snap(many)).projects);

  assert.deepEqual(
    groups.map((x) => [x.name, x.modules.length]),
    [
      ['a', 7],
      ['b', 7],
    ],
  );
});
