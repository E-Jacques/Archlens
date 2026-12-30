import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { libraryRepo } from './library.ts';
import type { View } from '@archlens/core/report/view.ts';
import { cli, folder } from './helpers.ts';

let repo: string;
let view: View;

before(() => {
  repo = libraryRepo();
  view = JSON.parse(cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json'], repo).out);
});

test('la revue trouve les dérives de la branche, et rien d’autre', () => {
  assert.deepEqual(view.findings.map((finding) => finding.rule).sort(), [
    'CANAL-SANS-EMETTEUR',
    'CYCLE-PACKAGES',
    'DOUBLON',
    'FRONTIERE-NX',
    'INTERFACE-SUPPRIMEE',
    'NOUVEAU-MODULE',
    'RANGEMENT',
  ]);

  assert.equal(view.review!.verdict.level, 'bloquant');
  assert.match(view.findings[0].title, /loans-service déplace 2 routes encore utilisées par portal/);
});

test('chaque constat a une explication, des emplacements réels et des modules', () => {
  for (const finding of view.findings) {
    assert.ok(finding.why && finding.recommendation && finding.modules.length, finding.rule);
    for (const location of finding.locs) assert.ok(existsSync(path.join(repo, location.file)), location.file);
  }

  assert.deepEqual(
    view.findings
      .find((finding) => finding.rule === 'FRONTIERE-NX')!
      .modules.map((module) => path.basename(module))
      .sort(),
    ['alerts', 'portal'],
  );
});

test('un changement interne est écarté de la lecture', () => {
  const inner = view.review!.files.filter((file) => file.impact === 'interne');

  assert.equal(inner.length, 1);
  assert.match(inner[0].path, /fines/);
});

test('la vue expose les membres des types et des cibles de diagramme valides', () => {
  assert.equal(view.types.find((node) => node.name === 'LoanRepository')!.methods.length, 2);
  const ids = new Set([...view.projects.map((project) => project.id)]);

  for (const [node, key] of Object.entries(view.targets.carte)) {
    assert.ok(view.diagrams.carte.includes(node));
    if (key.startsWith('p:')) assert.ok(ids.has(key.slice(2)), key);
  }
});

test('la revue ne touche ni au checkout ni aux fichiers', () => {
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }), '');
});

test('la page est autonome et neutralise le contenu du code', () => {
  const page = cli(['review', '--base', 'main', '-f', 'html', '--quiet'], repo).out;

  assert.ok(page.startsWith('<!DOCTYPE html>'));
  assert.doesNotMatch(page.slice(0, 4000), /(src|href)="https?:/);

  const otherFolder = folder({
    'a.ts': 'export class A { x: "</script><img src=x onerror=alert(1)>" = null!; }',
  });

  assert.ok(!cli(['analyze', '-f', 'html', '--quiet'], otherFolder).out.includes('</script><img'));
});

test('sans argument : revue sur une branche, vue d’ensemble sur main, brouillon comparé au dernier commit', () => {
  const git = (...argumentList: string[]) => execFileSync('git', argumentList, { cwd: repo, stdio: 'pipe' });

  assert.match(cli([], repo).out, /1 rupture à régler/);
  git('checkout', '-q', 'main');
  assert.match(cli([], repo).err, /vue d’ensemble/);
  writeFileSync(path.join(repo, 'libs/new.ts'), 'export class Nouveau {}');
  const result = cli([], repo);

  assert.match(result.err, /dernier commit/);
  assert.match(result.out, /1 fichier modifié/);
  execFileSync('git', ['clean', '-fdq'], { cwd: repo });
  git('checkout', '-q', 'feature');
});

test('--fail-on règle le code de sortie', () => {
  assert.equal(cli(['review', '--base', 'main', '--fail-on', 'critique', '--quiet'], repo).code, 1);
  assert.equal(cli(['analyze', '--ref', 'main', '--fail-on', 'critique', '--quiet'], repo).code, 0);
});

test('erreurs lisibles, sans trace', () => {
  for (const [argumentList, pattern] of [
    [['foo'], /ni une commande ni un dossier/],
    [['review', '--base', 'nope'], /Ref git inconnue/],
    [['--zut'], /--help/],
    [['explain', 'LoanRepo'], /Proches : .*LoanRepository/],
    [['export', 'zut'], /Vue inconnue/],
    [['import', 'absent.mmd'], /Fichier illisible/],
  ] as [string[], RegExp][]) {
    const result = cli(argumentList, repo);

    assert.equal(result.code, 2, argumentList.join(' '));
    assert.match(result.err, pattern);
    assert.doesNotMatch(result.err, /\n\s+at /);
  }
});

test('fiches de décision : créées, jamais écrasées, notées puis rédigées en ADR', () => {
  const out = path.join(folder(), 'decisions');

  cli(['review', '--base', 'main', '--decisions', out, '--quiet'], repo);
  const file = path.join(out, readdirSync(out)[0]);

  writeFileSync(file, readFileSync(file, 'utf8') + '\n# note\n');
  cli(['review', '--base', 'main', '--decisions', out, '--quiet'], repo);
  assert.match(readFileSync(file, 'utf8'), /# note/);
  assert.equal(cli(['decide', file]).code, 0);
});

test('Mermaid : l’export des modules, réimporté, est conforme au code', () => {
  const otherFolder = folder();
  const file = path.join(otherFolder, 'carte.mmd');

  for (const view of ['modules', 'classes']) {
    assert.equal(cli(['export', view, '--quiet', '-o', file], repo).code, 0);
    const result = cli(['import', file, repo, '-f', 'json', '--quiet']);

    assert.deepEqual(JSON.parse(result.out)[0].deviations, [], view);
  }
});

test('Mermaid : un lien absent du schéma cible et un lien absent du code ressortent', () => {
  const file = path.join(
    folder({ 'cible.mmd': 'flowchart LR\n  portal --> fines\n  fines --> portal\n  zorglub --> fines\n' }),
    'cible.mmd',
  );

  const result = JSON.parse(cli(['import', file, repo, '-f', 'json', '--quiet']).out)[0];
  const kinds = new Set(result.deviations.map((deviation: { kind: string }) => deviation.kind));

  assert.ok(kinds.has('manquant') && kinds.has('inconnu'), JSON.stringify(result.deviations));
});
