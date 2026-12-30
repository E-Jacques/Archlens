import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshot } from './helpers.ts';

test('un commentaire n’est jamais une valeur, un champ ni un morceau de type', async () => {
  const analysis = await snapshot({
    'package.json': '{"name":"x"}',
    'src/a.ts': `export enum Version {
  /** Première version (#1324). */
  V1 = 'V1',
  // la suivante
  V2,
}
export interface Options { /** Où. */ remote: { /** Actif ? */ readonly on: boolean; url: 'http://a/b' }; }
export class A { run(/* ici */ a: string, /** là */ b?: number): void {} }`,
  });

  const of = (name: string) => analysis.types.find((type) => type.name === name)!;

  assert.deepEqual(of('Version').variants, ['V1', 'V2']);
  assert.equal(of('Options').fields.length, 1);
  assert.ok(!JSON.stringify(analysis.types).includes('/*'), 'aucun commentaire dans les types');
  assert.ok(JSON.stringify(of('Options')).includes('http://a/b'), 'une adresse n’est pas un commentaire');
  assert.equal(of('A').methods[0].parameters.length, 2);
});
