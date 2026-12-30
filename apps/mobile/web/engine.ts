/// <reference lib="webworker" />
import { setGrammars } from '@archlens/core/extract/grammars.ts';
import { UserError } from '@archlens/core/source/tree.ts';
import { toJob, type Loaded } from '@archlens/github/client.ts';
import { run } from '@archlens/github/run.ts';

// Les grammaires sont servies à côté du worker.
setGrammars({ wasm: (g) => `tree-sitter-${g}.wasm`, options: { locateFile: (f: string) => f } });

onmessage = async ({ data }: MessageEvent<Loaded>) => {
  try {
    postMessage({ view: JSON.stringify(await run(toJob(data), (step) => postMessage({ step }))) });
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);

    postMessage({
      error: e instanceof UserError ? e.message : `L'analyse a échoué : ${(e as Error).message}`,
    });
  }
};
