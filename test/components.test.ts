import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Component, Snapshot } from '../packages/core/src/model.ts';
import { snapshot } from './helpers.ts';

const named = (analysis: Snapshot, name: string): Component => {
  const component = analysis.components.find((component) => component.name === name);

  assert.ok(component, `${name} parmi ${analysis.components.map((component) => component.name)}`);

  return component;
};

const contents = (analysis: Snapshot, name: string) =>
  named(analysis, name).children.map(
    (id) => analysis.components.find((component) => component.id === id)?.name,
  );

test('Angular : le container touche un service, le dumb n’a que des entrées et des sorties', async () => {
  const analysis = await snapshot({
    'package.json': '{"name":"web","dependencies":{"@angular/core":"20"}}',
    'src/loan.api.ts': `import { Injectable } from '@angular/core';
@Injectable({ providedIn: 'root' }) export class LoanApi { all() { return []; } }`,
    'src/row.ts': `import { ChangeDetectorRef, Component, inject, input, output } from '@angular/core';
@Component({ selector: 'app-row', template: '<button (click)="extended.emit()">{{ loan() }}</button>' })
export class RowComponent { private readonly detector = inject(ChangeDetectorRef); readonly loan = input.required<string>(); readonly extended = output<void>(); }`,
    'src/page.ts': `import { Component, inject, signal } from '@angular/core';
import { LoanApi } from './loan.api'; import { RowComponent } from './row';
@Component({ selector: 'app-page', imports: [RowComponent], template: '<app-row [loan]="first()" />' })
export class PageComponent { private readonly api = inject(LoanApi); readonly first = signal(''); }`,
  });

  const row = named(analysis, 'RowComponent');
  const page = named(analysis, 'PageComponent');

  assert.equal(row.kind, 'dumb');
  assert.deepEqual([row.inputs, row.outputs, row.outside], [['loan'], ['extended'], []]);
  assert.equal(page.kind, 'container');
  assert.deepEqual(page.state, ['first']);

  assert.deepEqual(
    page.outside.map((item) => item.name),
    ['LoanApi'],
  );

  assert.deepEqual(contents(analysis, 'PageComponent'), ['RowComponent']);
});

test('React : useState ne fait pas un container, une requête si', async () => {
  const analysis = await snapshot({
    'package.json': '{"name":"web","dependencies":{"react":"19"}}',
    'src/row.tsx': `import { useState } from 'react';
export function Row({ loan, onExtend }: Props) { const [open, setOpen] = useState(false); return <button onClick={onExtend}>{open ? loan : ''}</button>; }`,
    'src/page.tsx': `import { useQuery } from '@tanstack/react-query'; import { Row } from './row';
export function Page() { const { data } = useQuery({ queryKey: ['loans'], queryFn: () => fetch('/loans') }); return <Row loan={data} onExtend={() => {}} />; }`,
  });

  const row = named(analysis, 'Row');

  assert.equal(row.kind, 'dumb');
  assert.deepEqual([row.inputs, row.outputs, row.state], [['loan'], ['onExtend'], ['open']]);
  assert.equal(named(analysis, 'Page').kind, 'container');
  assert.deepEqual(contents(analysis, 'Page'), ['Row']);
});

test('sans application front, pas de composant', async () => {
  const analysis = await snapshot({ 'package.json': '{"name":"lib"}', 'src/a.ts': 'export const a = 1;' });

  assert.deepEqual(analysis.components, []);
});
