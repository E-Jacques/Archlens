import { createRequire } from 'node:module';
import { setGrammars } from '@archlens/core/extract/grammars.ts';

const require = createRequire(import.meta.url);

/** Sous Node, les grammaires viennent des paquets npm. */
setGrammars({
  wasm: (g) => require.resolve(`tree-sitter-${g === 'tsx' ? 'typescript' : g}/tree-sitter-${g}.wasm`),
});
