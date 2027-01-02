import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS } from '@archlens/core/config.ts';
import { audit } from '@archlens/core/review/audit.ts';
import type { Snapshot } from '@archlens/core/model.ts';
import { snapshot, type Files } from './helpers.ts';
import { systems } from '@archlens/core/analysis/systems.ts';

const tree = (analysis: Snapshot) =>
  Object.fromEntries(
    analysis.projects.map((project) => [
      project.name,
      analysis.projects.find((otherProject) => otherProject.id === project.parent)?.name ?? null,
    ]),
  );

const owner = (analysis: Snapshot, text: string) => {
  const id = analysis.types.find((type) => type.name === text)!.project;

  return analysis.projects.find((project) => project.id === id)!.name;
};

const reference = (analysis: Snapshot, first: string, second: string) =>
  analysis.refs.find(
    (reference) =>
      reference.from === analysis.projects.find((project) => project.name === first)!.id &&
      reference.to === analysis.projects.find((project) => project.name === second)!.id,
  );

test('Maven : modules imbriqués, dépendance héritée, classes rattachées', async () => {
  const pom = (id: string, body = '') =>
    `<project><parent><groupId>g</groupId><artifactId>root</artifactId><version>1</version></parent><artifactId>${id}</artifactId>${body}</project>`;

  const analysis = await snapshot({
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

  assert.deepEqual(tree(analysis), { root: null, core: 'root', sales: 'root', api: 'sales' });
  assert.equal(owner(analysis, 'Cart'), 'api');
  assert.equal(owner(analysis, 'Money'), 'core');
  assert.equal(reference(analysis, 'api', 'core')?.uses, 1);
});

test('Gradle : settings.gradle(.kts), project(":a:b") et accesseurs typés', async () => {
  const analysis = await snapshot({
    'settings.gradle.kts': 'rootProject.name = "sales"\ninclude(":core", ":apps:web")\n',
    'build.gradle.kts': '',
    'core/build.gradle.kts': 'plugins { java }',
    'core/src/main/java/c/Core.java': 'package c; public class Core {}',
    'apps/web/build.gradle.kts': 'dependencies { implementation(project(":core")) }',
    'apps/web/src/main/java/w/Web.java': 'package w; import c.Core; public class Web { Core c; }',
  });

  assert.equal(owner(analysis, 'Web'), 'web');
  assert.ok(reference(analysis, 'web', 'core')?.declared.length, JSON.stringify(analysis.refs));
});

test('Cargo : workspace avec glob, dépendance par chemin', async () => {
  const analysis = await snapshot({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
    'crates/core/Cargo.toml': '[package]\nname = "my-core"\nversion = "0.1.0"\n',
    'crates/core/src/lib.rs': 'pub struct Engine;',
    'crates/app/Cargo.toml':
      '[package]\nname = "my-app"\nversion = "0.1.0"\n[dependencies]\nmy-core = { path = "../core" }\n',
    'crates/app/src/main.rs': 'use my_core::Engine;\nstruct App { e: Engine }\nfn main() {}',
  });

  assert.equal(owner(analysis, 'Engine'), 'my-core');
  assert.equal(reference(analysis, 'my-app', 'my-core')?.uses, 1);
});

test('pnpm : workspace ; import sans dépendance déclarée signalé', async () => {
  const analysis = await snapshot({
    'package.json': '{"name":"root","private":true}',
    'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n',
    'packages/a/package.json': '{"name":"@x/a","main":"src/index.ts"}',
    'packages/a/src/index.ts': 'export class A {}',
    'packages/b/package.json': '{"name":"@x/b"}',
    'packages/b/src/index.ts': `import { A } from '@x/a';\nexport class B { a = new A(); }`,
  });

  assert.equal(reference(analysis, '@x/b', '@x/a')?.uses, 1);
  assert.ok(audit(analysis, DEFAULTS).some((finding) => finding.rule === 'REF-NON-DECLAREE'));
});

test('Nx : project.json, tags et frontières', async () => {
  const analysis = await snapshot({
    'package.json': '{"name":"ws"}',
    'nx.json': '{}',
    'tsconfig.base.json': '{"compilerOptions":{"paths":{"@ws/ui":["libs/ui/src/index.ts"]}}}',
    'eslint.config.mjs': `export default [{ rules: { '@nx/enforce-module-boundaries': ['error', { depConstraints: [{ sourceTag: 'type:util', onlyDependOnLibsWithTags: ['type:util'] }] }] } }];`,
    'libs/ui/project.json': '{"name":"ui","tags":["type:ui"]}',
    'libs/ui/src/index.ts': 'export class Ui {}',
    'libs/util/project.json': '{"name":"util","tags":["type:util"]}',
    'libs/util/src/index.ts': `import { Ui } from '@ws/ui';\nexport class U { u = new Ui(); }`,
  });

  assert.equal(owner(analysis, 'U'), 'util');

  assert.deepEqual(
    audit(analysis, DEFAULTS)
      .filter((finding) => finding.rule === 'FRONTIERE-NX')
      .map((finding) => finding.title),
    ['Frontière Nx franchie : util → ui'],
  );
});

const angularProject = (root: string, projectType = 'application') => ({ root, projectType });

const LIBRARY: Files = {
  'projects/ui/package.json': '{"name":"@ws/ui"}',
  'projects/ui/ng-package.json': '{"lib":{"entryFile":"src/entry.ts"}}',
  'projects/ui/src/entry.ts': `export * from './lib/button';`,
  'projects/ui/src/lib/button.ts': 'export class Button {}',
  'projects/ui/forms/ng-package.json': '{}',
  'projects/ui/forms/src/public_api.ts': 'export class Field {}',
};

test('Angular CLI : applications et bibliothèques d’angular.json', async () => {
  const app = (name: string): Files => ({
    [`projects/${name}/src/app/home.ts`]: `import { Component } from '@angular/core';
import { Button } from '@ws/ui';
import { Field } from '@ws/ui/forms';
@Component({ selector: 'app-home', template: '<p>ok</p>' })
export class Home { button = new Button(); field = new Field(); }`,
    [`projects/${name}/src/app/app.routes.ts`]: `import { Routes } from '@angular/router';
import { Home } from './home';
export const routes: Routes = [{ path: 'home', component: Home }];`,
  });

  const analysis = await snapshot({
    'package.json': '{"name":"ws"}',
    'tsconfig.json': '{"compilerOptions":{"paths":{"@ws/ui":["./dist/ui"]}}}',
    'angular.json': `{
      // Écrit par la CLI.
      "projects": ${JSON.stringify({
        shop: angularProject('projects/shop'),
        admin: angularProject('projects/admin/'),
        ui: angularProject('projects/ui', 'library'),
        gone: angularProject('projects/gone'),
      })},
    }`,
    ...LIBRARY,
    ...app('shop'),
    ...app('admin'),
  });

  assert.deepEqual(
    analysis.projects
      .map(({ id, name, build, parent }) => [id, name, build, parent])
      .sort(([first], [second]) => first!.localeCompare(second!)),
    [
      ['.', 'ws', 'npm', undefined],
      ['projects/admin', 'admin', 'angular', '.'],
      ['projects/shop', 'shop', 'angular', '.'],
      ['projects/ui', '@ws/ui', 'angular', '.'],
    ],
  );

  assert.deepEqual(analysis.screens.map((screen) => screen.key).sort(), [
    'projects/admin|/home',
    'projects/shop|/home',
  ]);

  assert.equal(reference(analysis, 'shop', '@ws/ui')?.status, 'inférée');

  // Le lien va jusqu'aux classes, par le point d'entrée déclaré comme par celui par défaut.
  assert.deepEqual(
    analysis.typeEdges
      .filter((edge) => edge.from === 'projects/shop/src/app/home.ts#Home')
      .map((edge) => edge.to)
      .sort(),
    ['projects/ui/forms/src/public_api.ts#Field', 'projects/ui/src/lib/button.ts#Button'],
  );

  assert.equal(analysis.warnings.length, 1);
  assert.match(analysis.warnings[0]!, /« gone » est déclaré dans angular\.json/);
});

test('Angular CLI : application à la racine d’un sous-dossier, à côté d’une bibliothèque', async () => {
  const files = {
    'package.json': '{"name":"shop"}',
    'angular.json': JSON.stringify({
      projects: { shop: angularProject(''), ui: angularProject('projects/ui', 'library') },
    }),
    'src/main.ts': `import { Button } from '@ws/ui';\nexport class Main { button = new Button(); }`,
    ...LIBRARY,
  };

  const analysis = await snapshot(
    Object.fromEntries(Object.entries(files).map(([file, source]) => [`front/${file}`, source])),
  );

  assert.equal(owner(analysis, 'Main'), 'shop');
  assert.equal(owner(analysis, 'Button'), '@ws/ui');
  assert.equal(analysis.projects.find((project) => project.id === 'front/projects/ui')?.parent, 'front');
  assert.equal(reference(analysis, 'shop', '@ws/ui')?.status, 'inférée');

  assert.deepEqual(
    audit(analysis, DEFAULTS).filter((finding) => finding.rule === 'REF-NON-DECLAREE'),
    [],
  );
});

test('cycle entre modules et règle interdite du dépôt', async () => {
  const analysis = await snapshot({
    'package.json': '{"name":"r","workspaces":["a","b"]}',
    'a/package.json': '{"name":"a","dependencies":{"b":"*"}}',
    'a/index.ts': `import { B } from 'b';\nexport class A { b?: B }`,
    'b/package.json': '{"name":"b","dependencies":{"a":"*"}}',
    'b/index.ts': `import { A } from 'a';\nexport class B { a?: A }`,
  });

  const rules = audit(analysis, { ...DEFAULTS, forbidden: [{ from: 'a', to: 'b' } as never] }).map(
    (finding) => finding.rule,
  );

  assert.ok(rules.includes('CYCLE-MODULES'), rules.join());
  assert.ok(rules.includes('REGLE-INTERDITE'), rules.join());
});

test('systèmes : regroupés par agrégateur, redécoupés par dossier au-delà de 12 modules', async () => {
  const pom = (id: string, body = '') =>
    `<project><groupId>g</groupId><artifactId>${id}</artifactId><version>1</version>${body}</project>`;

  const analysis = await snapshot({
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
    systems(analysis.projects).map((system) => [system.name, system.modules.sort()]),
    [['back', ['back/api', 'back/core']]],
  );

  assert.equal(
    analysis.projects.find((project) => project.id === 'back/api')?.description,
    'Expose les routes.',
  );

  const many = {
    'nx.json': '{}',
    'package.json': '{"name":"m"}',
    ...Object.fromEntries(
      ['a', 'b'].flatMap((folder) =>
        Array.from({ length: 7 }, (_, index) => [
          [`libs/${folder}/${index}/project.json`, `{"name":"${folder}${index}"}`],
          [`libs/${folder}/${index}/src/x.ts`, `export class X${folder}${index} {}`],
        ]).flat(),
      ),
    ),
  };

  const groups = systems((await snapshot(many)).projects);

  assert.deepEqual(
    groups.map((system) => [system.name, system.modules.length]),
    [
      ['a', 7],
      ['b', 7],
    ],
  );
});
