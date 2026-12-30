// Règles de lisibilité : fonctions courtes, code aéré, pas de valeur sans nom.
import parser from '@typescript-eslint/parser';
import stylistic from '@stylistic/eslint-plugin';
import { builtinRules } from 'eslint/use-at-your-own-risk';

/** Longueur maximale d'une fonction, sans compter les lignes vides ni les commentaires. */
const MAX_FUNCTION_LINES = 40;
/** Rang, voisin, avant-dernier, moitié ou double, base de pourcentage : ces nombres se lisent sans nom. */
const PLAIN_NUMBERS = [-2, -1, 0, 0.5, 1, 2, 100];

const BLOCKS = ['multiline-block-like', 'multiline-expression', 'multiline-const', 'multiline-let'];

const blankLines = [
  'error',
  { blankLine: 'always', prev: '*', next: ['return', ...BLOCKS] },
  { blankLine: 'always', prev: BLOCKS, next: '*' },
  { blankLine: 'always', prev: ['const', 'let'], next: '*' },
  {
    blankLine: 'any',
    prev: ['singleline-const', 'singleline-let'],
    next: ['singleline-const', 'singleline-let'],
  },
  { blankLine: 'always', prev: 'import', next: '*' },
  { blankLine: 'any', prev: 'import', next: 'import' },
  { blankLine: 'any', prev: ['case', 'default'], next: ['case', 'default'] },
];

const MAGIC_REGEX = {
  selector: ':function Literal[regex]',
  message: 'Nommez cette expression régulière dans une constante, en tête de module.',
};

const WRAPPERS = new Set([
  'ArrayExpression',
  'ObjectExpression',
  'Property',
  'UnaryExpression',
  'BinaryExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
]);

/** Un nombre rangé dans une liste, une table ou un calcul qui porte un nom, en tête de module, est déjà nommé. */
function isNamed(node) {
  let up = node.parent;

  while (WRAPPERS.has(up.type)) up = up.parent;

  return up.type === 'VariableDeclarator' && /Program|Export/.test(up.parent.parent.type);
}

const coreRule = builtinRules.get('no-magic-numbers');

const magicNumbers = {
  meta: coreRule.meta,
  create: (context) =>
    coreRule.create(
      Object.create(context, {
        report: { value: (found) => isNamed(found.node) || context.report(found) },
      }),
    ),
};

export default [
  { ignores: ['**/node_modules/', '**/dist/', 'apps/mobile/www/', 'apps/mobile/android/', 'maquettes/'] },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.mjs'],
    plugins: { '@stylistic': stylistic },
    languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { '@stylistic/padding-line-between-statements': blankLines },
  },
  {
    files: ['packages/*/src/**/*.{ts,tsx}', 'apps/*/src/**/*.{ts,tsx}'],
    plugins: { lisibilite: { rules: { 'no-magic-numbers': magicNumbers } } },
    rules: {
      'max-lines-per-function': [
        'error',
        { max: MAX_FUNCTION_LINES, skipBlankLines: true, skipComments: true },
      ],
      'lisibilite/no-magic-numbers': [
        'error',
        { ignore: PLAIN_NUMBERS, ignoreArrayIndexes: true, ignoreDefaultValues: true },
      ],
      'no-restricted-syntax': ['error', MAGIC_REGEX],
    },
  },
];
