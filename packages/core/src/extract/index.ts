import { Language as GrammarFile, Parser } from 'web-tree-sitter';
import type { FileFacts, Language } from '../model.ts';
import type { SyntaxNode } from './common.ts';
import { fingerprint } from './fingerprint.ts';
import { grammars, type Grammar } from './grammars.ts';
import { extractJava } from './java.ts';
import { extractRust } from './rust.ts';
import { extractTypeScript } from './typescript.ts';

const TS_DECLARATION_FILE = /\.d\.[cm]?ts$/;
const TSX_FILE = /\.tsx$/;
const TS_FILE = /\.[cm]?ts$/;
const RUST_FILE = /\.rs$/;
const JAVA_FILE = /\.java$/;
const JAVA_INFO_FILE = /(package|module)-info\.java$/;
const TEST_FOLDER = /(^|\/)(src\/(test|it|integrationTest)|tests?|__tests__|__mocks__|e2e|benches)\//;
const TS_TEST_FILE = /\.(test|spec|e2e-spec|stories)\.[cm]?tsx?$/;
const JAVA_TEST_FILE = /(Test|Tests|IT)\.java$/;
/** `test.rs` seul reste du code : c'est souvent une commande « test ». */
const RUST_TEST_FILE = /(^|\/)(tests|\w+_tests?)\.rs$/;

const EXTRACT: Record<Grammar, (path: string, root: SyntaxNode) => FileFacts> = {
  java: extractJava,
  rust: extractRust,
  typescript: extractTypeScript,
  tsx: extractTypeScript,
};

let ready: Promise<unknown> | undefined;
const parsers = new Map<Grammar, Promise<Parser>>();

function parserFor(grammar: Grammar): Promise<Parser> {
  let parser = parsers.get(grammar);

  if (!parser) {
    parser = (async () => {
      await (ready ??= Parser.init(grammars().options));
      const parser = new Parser();

      parser.setLanguage(await GrammarFile.load(grammars().wasm(grammar)));

      return parser;
    })();

    parsers.set(grammar, parser);
  }

  return parser;
}

function grammarOf(file: string): Grammar | undefined {
  if (TS_DECLARATION_FILE.test(file)) return undefined;
  if (TSX_FILE.test(file)) return 'tsx';
  if (TS_FILE.test(file)) return 'typescript';
  if (RUST_FILE.test(file)) return 'rust';
  if (JAVA_FILE.test(file) && !JAVA_INFO_FILE.test(file)) return 'java';

  return undefined;
}

export const isSource = (file: string): boolean => grammarOf(file) !== undefined;

export const languageOf = (file: string): Language | undefined => {
  const grammar = grammarOf(file);

  return grammar === 'tsx' ? 'typescript' : grammar;
};

export const isTest = (file: string): boolean =>
  TEST_FOLDER.test(file) || TS_TEST_FILE.test(file) || JAVA_TEST_FILE.test(file) || RUST_TEST_FILE.test(file);

export async function extract(file: string, source: string): Promise<FileFacts> {
  const grammar = grammarOf(file)!;
  const parser = await parserFor(grammar);
  const tree = parser.parse(source)!;

  try {
    const otherFile = EXTRACT[grammar](file, tree.rootNode);

    fingerprint(otherFile, source, tree.rootNode);

    return otherFile;
  } finally {
    tree.delete();
  }
}
