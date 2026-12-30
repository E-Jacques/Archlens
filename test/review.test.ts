import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { libraryRepo } from './library.ts';
import type { View } from '@archlens/core/report/view.ts';
import { cli, dir } from './helpers.ts';

let repo: string;
let v: View;

before(() => {
  repo = libraryRepo();
  v = JSON.parse(cli(['review', '--base', 'main', '--head', 'feature', '-f', 'json'], repo).out);
});

test('la revue trouve les dérives de la branche, et rien d’autre', () => {
  assert.deepEqual(v.findings.map((f) => f.rule).sort(), [
    'CANAL-SANS-EMETTEUR',
    'CYCLE-PACKAGES',
    'DOUBLON',
    'FRONTIERE-NX',
    'INTERFACE-SUPPRIMEE',
    'NOUVEAU-MODULE',
    'RANGEMENT',
  ]);

  assert.equal(v.review!.verdict.level, 'bloquant');
  assert.match(v.findings[0].title, /loans-service déplace 2 routes encore utilisées par portal/);
});

test('chaque constat a une explication, des emplacements réels et des modules', () => {
  for (const f of v.findings) {
    assert.ok(f.why && f.recommendation && f.modules.length, f.rule);
    for (const l of f.locs) assert.ok(existsSync(path.join(repo, l.file)), l.file);
  }

  assert.deepEqual(
    v.findings
      .find((f) => f.rule === 'FRONTIERE-NX')!
      .modules.map((m) => path.basename(m))
      .sort(),
    ['alerts', 'portal'],
  );
});

test('un changement interne est écarté de la lecture', () => {
  const inner = v.review!.files.filter((f) => f.impact === 'interne');

  assert.equal(inner.length, 1);
  assert.match(inner[0].path, /fines/);
});

test('la vue expose les membres des types et des cibles de diagramme valides', () => {
  assert.equal(v.types.find((t) => t.name === 'LoanRepository')!.methods.length, 2);
  const ids = new Set([...v.projects.map((p) => p.id)]);

  for (const [node, key] of Object.entries(v.targets.carte)) {
    assert.ok(v.diagrams.carte.includes(node));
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
  const d = dir({ 'a.ts': 'export class A { x: "</script><img src=x onerror=alert(1)>" = null!; }' });

  assert.ok(!cli(['analyze', '-f', 'html', '--quiet'], d).out.includes('</script><img'));
});

test('sans argument : revue sur une branche, vue d’ensemble sur main, brouillon comparé au dernier commit', () => {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });

  assert.match(cli([], repo).out, /1 rupture à régler/);
  git('checkout', '-q', 'main');
  assert.match(cli([], repo).err, /vue d’ensemble/);
  writeFileSync(path.join(repo, 'libs/new.ts'), 'export class Nouveau {}');
  const r = cli([], repo);

  assert.match(r.err, /dernier commit/);
  assert.match(r.out, /1 fichier modifié/);
  execFileSync('git', ['clean', '-fdq'], { cwd: repo });
  git('checkout', '-q', 'feature');
});

test('--fail-on règle le code de sortie', () => {
  assert.equal(cli(['review', '--base', 'main', '--fail-on', 'critique', '--quiet'], repo).code, 1);
  assert.equal(cli(['analyze', '--ref', 'main', '--fail-on', 'critique', '--quiet'], repo).code, 0);
});

test('erreurs lisibles, sans trace', () => {
  for (const [args, re] of [
    [['foo'], /ni une commande ni un dossier/],
    [['review', '--base', 'nope'], /Ref git inconnue/],
    [['--zut'], /--help/],
    [['explain', 'LoanRepo'], /Proches : .*LoanRepository/],
    [['export', 'zut'], /Vue inconnue/],
    [['import', 'absent.mmd'], /Fichier illisible/],
  ] as [string[], RegExp][]) {
    const r = cli(args, repo);

    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.err, re);
    assert.doesNotMatch(r.err, /\n\s+at /);
  }
});

test('fiches de décision : créées, jamais écrasées, notées puis rédigées en ADR', () => {
  const out = path.join(dir(), 'decisions');

  cli(['review', '--base', 'main', '--decisions', out, '--quiet'], repo);
  const f = path.join(out, readdirSync(out)[0]);

  writeFileSync(f, readFileSync(f, 'utf8') + '\n# note\n');
  cli(['review', '--base', 'main', '--decisions', out, '--quiet'], repo);
  assert.match(readFileSync(f, 'utf8'), /# note/);
  assert.equal(cli(['decide', f]).code, 0);
});

test('Mermaid : l’export des modules, réimporté, est conforme au code', () => {
  const d = dir();
  const file = path.join(d, 'carte.mmd');

  for (const view of ['modules', 'classes']) {
    assert.equal(cli(['export', view, '--quiet', '-o', file], repo).code, 0);
    const r = cli(['import', file, repo, '-f', 'json', '--quiet']);

    assert.deepEqual(JSON.parse(r.out)[0].deviations, [], view);
  }
});

test('Mermaid : un lien absent du schéma cible et un lien absent du code ressortent', () => {
  const file = path.join(
    dir({ 'cible.mmd': 'flowchart LR\n  portal --> fines\n  fines --> portal\n  zorglub --> fines\n' }),
    'cible.mmd',
  );

  const r = JSON.parse(cli(['import', file, repo, '-f', 'json', '--quiet']).out)[0];
  const kinds = new Set(r.deviations.map((d: { kind: string }) => d.kind));

  assert.ok(kinds.has('manquant') && kinds.has('inconnu'), JSON.stringify(r.deviations));
});
