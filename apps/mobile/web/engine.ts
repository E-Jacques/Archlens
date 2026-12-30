/// <reference lib="webworker" />
import { setGrammars } from '@archlens/core/extract/grammars.ts';
import { UserError } from '@archlens/core/source/tree.ts';
import { toJob, type Loaded } from '@archlens/github/client.ts';
import { run } from '@archlens/github/run.ts';

// Les grammaires sont servies à côté du worker.
setGrammars({
  wasm: (grammar) => `tree-sitter-${grammar}.wasm`,
  options: { locateFile: (file: string) => file },
});

onmessage = async ({ data }: MessageEvent<Loaded>) => {
  try {
    postMessage({ view: JSON.stringify(await run(toJob(data), (step) => postMessage({ step }))) });
  } catch (error) {
    if (!(error instanceof UserError)) console.error(error);

    postMessage({
      error: error instanceof UserError ? error.message : `L'analyse a échoué : ${(error as Error).message}`,
    });
  }
};
