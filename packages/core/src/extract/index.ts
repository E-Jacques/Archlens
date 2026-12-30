import { Language, Parser } from 'web-tree-sitter';
import type { FileFacts, Lang } from '../model.ts';
import type { N } from './common.ts';
import { fingerprint } from './fingerprint.ts';
import { grammars, type Grammar } from './grammars.ts';
import { extractJava } from './java.ts';
import { extractRust } from './rust.ts';
import { extractTypeScript } from './typescript.ts';

const EXTRACT: Record<Grammar, (path: string, root: N) => FileFacts> = {
  java: extractJava,
  rust: extractRust,
  typescript: extractTypeScript,
  tsx: extractTypeScript,
};

let ready: Promise<unknown> | undefined;
const parsers = new Map<Grammar, Promise<Parser>>();

function parserFor(g: Grammar): Promise<Parser> {
  let p = parsers.get(g);

  if (!p) {
    p = (async () => {
      await (ready ??= Parser.init(grammars().init));
      const parser = new Parser();

      parser.setLanguage(await Language.load(grammars().wasm(g)));

      return parser;
    })();

    parsers.set(g, p);
  }

  return p;
}

function grammarOf(file: string): Grammar | undefined {
  if (/\.d\.[cm]?ts$/.test(file)) return undefined;
  if (/\.tsx$/.test(file)) return 'tsx';
  if (/\.[cm]?ts$/.test(file)) return 'typescript';
  if (/\.rs$/.test(file)) return 'rust';
  if (/\.java$/.test(file) && !/(package|module)-info\.java$/.test(file)) return 'java';

  return undefined;
}

export const isSource = (file: string): boolean => grammarOf(file) !== undefined;

export const langOf = (file: string): Lang | undefined => {
  const g = grammarOf(file);

  return g === 'tsx' ? 'typescript' : g;
};

export const isTest = (file: string): boolean =>
  /(^|\/)(src\/(test|it|integrationTest)|tests?|__tests__|__mocks__|e2e|benches)\//.test(file) ||
  /\.(test|spec|e2e-spec|stories)\.[cm]?tsx?$/.test(file) ||
  /(Test|Tests|IT)\.java$/.test(file);

export async function extract(file: string, source: string): Promise<FileFacts> {
  const g = grammarOf(file)!;
  const parser = await parserFor(g);
  const tree = parser.parse(source)!;

  try {
    const f = EXTRACT[g](file, tree.rootNode);

    fingerprint(f, source, tree.rootNode);

    return f;
  } finally {
    tree.delete();
  }
}
