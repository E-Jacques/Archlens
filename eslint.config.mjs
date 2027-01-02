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

/** Mots de deux lettres ou moins qui se lisent tels quels. */
const SHORT_WORDS = 'at by cn do go he id if in is it me my no of ok on or so to up us we x y ui vs';

/** Abréviations bannies, seules ou au milieu d'un nom : `srcDir`, `maxArgs`, `HTTP_REQ`. */
const ABBREVIATIONS = `
  abs acc acts anno annos arg argc args arr attr attrs btn calc cand cb cfg cls cmd cmp cnt col cols conc
  conf cond coords cp ctor ctors ctx cur curr decl def deg deleg dep deps desc dflt dict dir dirs doc docs
  el elem elt err evt expr ext fam fld fn fns fmt func hdr idx impl impls imp init inst itf iter kid kids lang
  langs len lib libs loc locs mgmt mk mod mods msg msgs mult ns num obj obs opt opts orch param params
  pat pats pkg pkgs pos pred pref prev prim proj prop props pt pts pub pubs qty rec recv ref refs reg rel rels
  req res resp ret seg segs sel seq seqs sev sib sig spec src srv stat stats stmt stmts str sub subs svc
  sym sys tmp tot tpl tri val vals var vars vio vis win ws
`;

/** Mots de la liste gardés : format JSON publié ou enregistré, vocabulaire des outils lus, mot français ou anglais entier. */
const KEPT_NAMES = `
  loc locs refs refsAdded refsRemoved sig ret decl def lang langs coords ref nx pr
  onlyDependOnLibsWithTags notDependOnLibsWithTags
  diff_refs
  le fin sur nom d q cx cy k
`;

const words = (text) => new Set(text.trim().split(/\s+/));
const shortWords = words(SHORT_WORDS);
const abbreviations = words(ABBREVIATIONS);
const keptNames = words(KEPT_NAMES);
/** `T` pour un type générique, `_` pour ce qu'on n'utilise pas, `…Props` pour les propriétés d'un composant, comme partout avec Preact. */
const CONVENTION = /^(?:T|_\w*|[A-Z]\w*Props|Props)$/;
const WORD_BOUNDARY = /(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|[_$\d]+/;

function abbreviationIn(name) {
  if (keptNames.has(name) || CONVENTION.test(name)) return undefined;
  if (name.length < 3 && !shortWords.has(name.toLowerCase())) return name;

  return name.split(WORD_BOUNDARY).find((word) => abbreviations.has(word.toLowerCase()));
}

/** Refuse les noms abrégés là où ils sont choisis : variables, paramètres, fonctions, types et leurs propriétés. */
const fullNames = {
  meta: { type: 'suggestion', schema: [] },
  create(context) {
    const check = (node) => {
      const found = node && /Identifier/.test(node.type) && abbreviationIn(node.name);

      if (found)
        context.report({ node, message: `« ${node.name} » : écrivez « ${found} » en toutes lettres.` });
    };

    const checkKey = (node) => !node.computed && check(node.key);

    return {
      'Program:exit'() {
        for (const { variables } of context.sourceCode.scopeManager.scopes)
          for (const { defs } of variables)
            for (const { type, name } of defs) if (type !== 'ImportBinding') check(name);
      },
      TSPropertySignature: checkKey,
      TSMethodSignature: checkKey,
      PropertyDefinition: checkKey,
      MethodDefinition: checkKey,
    };
  },
};

export default [
  { ignores: ['**/node_modules/', '**/dist/', 'apps/mobile/www/', 'apps/mobile/android/', 'maquettes/'] },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.mjs'],
    plugins: { '@stylistic': stylistic },
    languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      '@stylistic/padding-line-between-statements': blankLines,
      'object-shorthand': ['error', 'properties'],
      'no-useless-rename': 'error',
    },
  },
  {
    files: ['packages/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}', 'test/**/*.ts'],
    plugins: { noms: { rules: { 'full-names': fullNames } } },
    rules: { 'noms/full-names': 'error' },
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
