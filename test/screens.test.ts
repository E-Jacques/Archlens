import assert from 'node:assert/strict';
import type { StepNode } from '../packages/core/src/review/sequences.ts';
import { test } from 'node:test';
import { review } from '@archlens/core/review/diff.ts';
import { screenViews, type ScreenView } from '@archlens/core/review/screens.ts';
import { snap, type Files } from './helpers.ts';

const APP: Files = {
  'package.json': '{"name":"acme","private":true,"workspaces":["apps/*"]}',
  'apps/web/package.json': '{"name":"web"}',
  'apps/api/package.json': '{"name":"api"}',
  'apps/api/src/loan.controller.ts': `import { Controller, Get, Patch } from '@nestjs/common';
@Controller('v1/loans') export class LoanController { constructor(private readonly loans: LoanService) {}
  @Get() list() { return this.loans.all(); } @Patch(':id') extend() { return this.loans.extend(); } }
export class LoanService { all() { return db(); } extend() { return db(); } }`,
  'apps/web/src/app.routes.ts': `import { Routes } from '@angular/router';
import { signedIn } from './guard';
import { settingsResolver } from './settings';
export const routes: Routes = [
  { path: '', redirectTo: '/loans', pathMatch: 'full' },
  { path: 'loans', canActivate: [signedIn], loadChildren: () => import('./loans/loans.routes').then((m) => m.loanRoutes) },
  { path: 'settings', title: 'Réglages', resolve: { settings: settingsResolver }, loadComponent: () => import('./settings').then((m) => m.SettingsPage) },
  { path: 'login', title: 'Connexion', loadComponent: () => import('./login').then((m) => m.LoginPage) },
];`,
  'apps/web/src/guard.ts': `import { inject } from '@angular/core'; import { Router } from '@angular/router';
export const signedIn = () => { const router = inject(Router); return ok() || router.createUrlTree(['/login']); };`,
  'apps/web/src/login.ts': `import { Component } from '@angular/core'; @Component({ selector: 'app-login', template: '<a routerLink="/">Entrer</a>' }) export class LoginPage {}`,
  'apps/web/src/settings.ts': `import { Component, inject, input } from '@angular/core'; import { HttpClient } from '@angular/common/http';
export const settingsResolver = () => inject(SettingsApi).load();
export class SettingsApi { private readonly http = inject(HttpClient); load() { return this.http.get('https://settings.example.com/v2/me'); } }
@Component({ selector: 'app-settings', template: \`<p>{{ settings().name }}</p>\` }) export class SettingsPage { readonly settings = input(); }`,
  'apps/web/src/http.ts': `import { inject } from '@angular/core'; import { HttpClient } from '@angular/common/http';
export abstract class Api { protected readonly http = inject(HttpClient);
  protected get<T>(path: string) { return this.http.get<T>(joinPaths(this.base(), path)); }
  protected patch<T>(path: string, body: unknown) { return this.http.patch<T>(joinPaths(this.base(), path), body); } }`,
  'apps/web/src/loans/loans.routes.ts': `import { Routes } from '@angular/router';
export const loanRoutes: Routes = [{ path: '', title: 'Prêts', loadComponent: () => import('./loans.page').then((m) => m.LoansPage) }];`,
  'apps/web/src/loans/loan.api.ts': `import { Injectable } from '@angular/core'; import { Api } from '../http';
@Injectable({ providedIn: 'root' }) export class LoanApi extends Api { all() { return this.get('/v1/loans'); } extend(id: string) { return this.patch(this.one(id), {}); } private one(id: string) { return \`/v1/loans/\${id}\`; } }`,
  'apps/web/src/loans/loan.store.ts': `import { inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { LoanApi } from './loan.api';
export const LoanStore = signalStore({ providedIn: 'root' }, withState({ loans: [], late: false }), withProps(() => ({ _api: inject(LoanApi) })),
  withComputed(({ loans }) => ({ count: computed(() => loans().length) })),
  withMethods((store) => ({ async load() { patchState(store, { loans: await firstValueFrom(store._api.all()) }); }, async extend(id: string) { await firstValueFrom(store._api.extend(id)); } })),
  withHooks((store) => ({ onInit() { void store.load(); } })));
export type LoanStore = InstanceType<typeof LoanStore>;`,
  'apps/web/src/loans/loans.page.html': `<app-row *ngIf="false" />
<input placeholder="Chercher un prêt" (input)="query.set($event.target.value)" />
@let found = shown();
@for (loan of found; track loan.id) {
  <h2>{{ loan.title }}</h2>
  <button (click)="extend(loan.id)" [disabled]="busy()">Prolonger</button>
} @empty { <p>Rien pour « {{ query() }} »</p> }
<a [routerLink]="['/settings']">Réglages</a>`,
  'apps/web/src/loans/loans.page.ts': `import { Component, computed, inject, signal } from '@angular/core'; import { Router } from '@angular/router'; import { LoanStore } from './loan.store';
@Component({ selector: 'app-loans', templateUrl: './loans.page.html' })
export class LoansPage {
  private readonly store = inject(LoanStore); private readonly router = inject(Router);
  readonly query = signal(''); readonly busy = signal(false);
  readonly shown = computed(() => this.store.loans().filter((l) => l.title.includes(this.query())));
  async extend(id: string) { this.busy.set(true); await this.store.extend(id); await this.router.navigate(['/settings']); }
}`,
};

const text = (s: ScreenView, name: string) => {
  const by = new Map(s.nodes.map((n) => [n.id, n]));
  const u = s.uses.find((x) => by.get(x.node)!.name === name)!;

  return u.edges
    .map((e) => s.edges.find((x) => x.id === e)!)
    .map((e) => `${by.get(e.from)!.name} ${e.kind === 'action' ? '→' : '⇢'} ${by.get(e.to)!.name}`)
    .sort();
};

test('Angular : les écrans du routeur, leurs adresses et leurs passages', async () => {
  const s = (await snap(APP)).screens;

  assert.deepEqual(
    s.map((x) => `${x.path} ${x.title}`),
    ['/loans Prêts', '/login Connexion', '/settings Réglages'],
  );

  assert.deepEqual(
    s.map((x) => x.opens.map((o) => o.split('|')[1])),
    [['/login', '/settings'], ['/loans'], []],
  );
});

test('Angular : une action se suit jusqu’à la route du serveur', async () => {
  const all = screenViews(await snap(APP));
  const loans = all[0];

  assert.deepEqual(text(loans, 'Chercher un prêt'), ['Chercher un prêt → query']);

  assert.deepEqual(text(loans, 'Prolonger'), [
    'LoanStore → PATCH /v1/loans/{}',
    'Prolonger → extend()',
    'extend() → LoanStore',
    'extend() → Réglages',
    'extend() → busy',
  ]);

  assert.deepEqual(text(loans, 'Réglages'), ['Réglages → Réglages']);
  const patch = loans.nodes.find((n) => n.name.startsWith('PATCH'))!;

  assert.equal(patch.note, 'api');
  assert.match(patch.next!, /PATCH \/v1\/loans\/\{\}$/);
  const q = loans.uses.find((u) => u.sequence?.label === '« Prolonger »')!.sequence!;

  assert.ok(
    loans.uses
      .filter((u) => loans.nodes.find((n) => n.id === u.node)!.side === 'agit')
      .every((u) => u.sequence),
    'toute action a sa séquence',
  );

  assert.deepEqual(
    q.lanes.map((l) => l.name),
    ['Utilisateur', 'LoansPage', 'LoanStore', 'LoanApi', 'api', 'Navigation'],
  );
});

test('Angular : une donnée affichée se remonte jusqu’à sa source, composition comprise', async () => {
  const all = screenViews(await snap(APP));
  const loans = all[0];

  assert.deepEqual(text(loans, 'shown'), ['GET /v1/loans ⇢ LoanStore', 'LoanStore ⇢ shown', 'query ⇢ shown']);
  assert.deepEqual(text(loans, 'busy'), ['busy ⇢ busy']);
  // Donnée apportée par un résolveur de route.
  assert.deepEqual(text(all[2], 'settings'), ['GET /v2/me ⇢ settings', 'settings ⇢ settings']);
});

test('diff : seul ce qui change dans un écran est marqué', async () => {
  const page = 'apps/web/src/loans/loans.page.ts';

  const next = {
    ...APP,
    [page]: APP[page].replace(
      "await this.router.navigate(['/settings']);",
      "await this.router.navigate(['/login']);",
    ),
  };

  const [b, h] = [await snap(APP), await snap(next)];
  const all = screenViews(h, review(b, h, [{ path: page, status: 'modifié', added: 1, removed: 1 }]));

  assert.deepEqual(
    all.map((s) => s.status),
    ['modifié', undefined, undefined],
  );

  const [loans] = all;
  const by = new Map(loans.nodes.map((n) => [n.id, n.name]));

  assert.deepEqual(
    loans.uses.filter((u) => u.status).map((u) => by.get(u.node)),
    ['Prolonger'],
  );

  assert.deepEqual(
    loans.edges
      .filter((e) => e.status)
      .map((e) => `${e.status} ${by.get(e.from)} → ${by.get(e.to)}`)
      .sort(),
    ['ajouté extend() → Connexion', 'retiré extend() → Réglages'],
  );
});

test('Angular : un service qui orchestre garde ses propres flèches', async () => {
  const page = 'apps/web/src/loans/loans.page.ts';

  const files = {
    ...APP,
    'apps/web/src/loans/renewal.ts': `import { Injectable, inject } from '@angular/core'; import { LoanStore } from './loan.store';
@Injectable() export class Renewal { private readonly store = inject(LoanStore); async run(id: string) { await this.store.extend(id); } }`,
    [page]: APP[page]
      .replace('import { LoanStore }', "import { Renewal } from './renewal'; import { LoanStore }")
      .replace('readonly query', 'private readonly renewal = inject(Renewal); readonly query')
      .replace('this.store.extend(id)', 'this.renewal.run(id)'),
  };

  assert.deepEqual(text(screenViews(await snap(files))[0], 'Prolonger'), [
    'LoanStore → PATCH /v1/loans/{}',
    'Prolonger → extend()',
    'Renewal → LoanStore',
    'extend() → Renewal',
    'extend() → Réglages',
    'extend() → busy',
  ]);
});

test('séquence : ce qu’un appel rend, sans son enveloppe', async () => {
  const loans = screenViews(await snap(APP))[0];
  const got = new Map<string, [string | undefined, boolean | undefined]>();

  const walk = (ns: StepNode[]): void =>
    ns.forEach((n) => {
      if ('frame' in n) return n.parts.forEach((p) => walk(p.body));
      got.set(n.text.replace(/\(.*/, ''), [n.ret, n.async]);
      walk(n.body);
    });

  for (const u of loans.uses) if (u.sequence) walk([u.sequence.call]);
  const all = [...got.values()];

  assert.ok(
    all.some(([, later]) => later),
    'les appels asynchrones sont marqués',
  );

  assert.ok(
    all.every(([ret]) => !/^(Promise|Observable)\b|^void$/.test(ret ?? '')),
    'aucune enveloppe',
  );
});

test('diff : un bloc dit quelle méthode change', async () => {
  const page = 'apps/web/src/loans/loans.page.ts';

  const next = {
    ...APP,
    [page]: APP[page]
      .replace('this.busy.set(true);', 'this.busy.set(true); this.note();')
      .replace('async extend(', 'note() { this.busy.set(false); }\n  async extend('),
  };

  const [b, h] = [await snap(APP), await snap(next)];
  const [loans] = screenViews(h, review(b, h, [{ path: page, status: 'modifié', added: 2, removed: 1 }]));

  assert.ok(
    loans.nodes.some((n) => n.changes?.some((c) => c.status === 'ajouté' && c.text === 'note()')),
    JSON.stringify(loans.nodes.filter((n) => n.status)),
  );
});
