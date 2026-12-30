import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snap } from './helpers.ts';

test('un commentaire n’est jamais une valeur, un champ ni un morceau de type', async () => {
  const s = await snap({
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

  const of = (n: string) => s.types.find((t) => t.name === n)!;

  assert.deepEqual(of('Version').variants, ['V1', 'V2']);
  assert.equal(of('Options').fields.length, 1);
  assert.ok(!JSON.stringify(s.types).includes('/*'), 'aucun commentaire dans les types');
  assert.ok(JSON.stringify(of('Options')).includes('http://a/b'), 'une adresse n’est pas un commentaire');
  assert.equal(of('A').methods[0].parameters.length, 2);
});
