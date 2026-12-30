import { createRequire } from 'node:module';
import { setGrammars } from '@archlens/core/extract/grammars.ts';

const require = createRequire(import.meta.url);

/** Sous Node, les grammaires viennent des paquets npm. */
setGrammars({
  wasm: (grammar) =>
    require.resolve(`tree-sitter-${grammar === 'tsx' ? 'typescript' : grammar}/tree-sitter-${grammar}.wasm`),
});
