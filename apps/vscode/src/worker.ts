// L'analyse, dans son propre processus : elle occupe le processeur quelques secondes, et l'éditeur doit rester fluide.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setGrammars } from '@archlens/core/extract/grammars.ts';
import type { View } from '@archlens/core/report/view.ts';
import { GITHUB_API, gitHub, gitHubHeaders, toJob, Trouble } from '@archlens/github/client.ts';
import { run } from '@archlens/github/run.ts';
import {
  branches,
  compareLocal,
  gitHubRepo,
  inspectLocal,
  mainBranch,
  situation,
} from '@archlens/node/repo.ts';
import { html } from '@archlens/ui/html.ts';
import type { Answer, Ask } from './protocol.ts';

const MEGABYTE = 1e6;

const wasm = (file: string) => fileURLToPath(new URL(`./grammaires/${file}`, import.meta.url));

setGrammars({
  wasm: (grammar) => wasm(`${grammar}.wasm`),
  options: { locateFile: () => wasm('web-tree-sitter.wasm') },
});

const say = (answer: Answer) =>
  new Promise<void>((ok) => {
    process.send!(answer, () => ok());
  });

async function view(options: Extract<Ask, { kind: 'analyse' }>): Promise<View> {
  const { request: request, root, token } = options;

  const otherOptions = {
    lenient: true,
    onProgress: (detail: string) => {
      void say({ detail });
    },
  };

  if (request.kind === 'depot') return (await inspectLocal(root, { ...otherOptions, ref: request.ref })).view;
  if (request.kind === 'branche')
    return (
      await compareLocal(root, {
        ...otherOptions,
        base: request.base,
        head: request.head,
        label: request.head ? undefined : situation(root).branch,
      })
    ).view;

  const gitHub = client(token);

  const target = await gitHub.target(request.repo, request.number, '');

  await say({ detail: target.title });

  return run(
    toJob(
      await gitHub.load(target, {
        max: 1e9,
        onBytes: (count) => {
          void say({ detail: `Téléchargement : ${Math.round(count / MEGABYTE)} Mo` });
        },
      }),
    ),
    otherOptions.onProgress,
  );
}

function client(token: string | undefined) {
  return gitHub(
    (path, signal) =>
      fetch(GITHUB_API + path, {
        signal,
        headers: gitHubHeaders(token),
      }),
    () => !!token,
  );
}

process.once('message', async (question: Ask) => {
  try {
    if (question.kind === 'dossier') {
      const otherSituation = situation(question.root);

      await say({
        folder: {
          name: path.basename(question.root),
          root: question.root,
          why: otherSituation.why,
          branch: otherSituation.branch,
          base: mainBranch(question.root),
          request:
            otherSituation.mode === 'review'
              ? { kind: 'branche', base: otherSituation.base! }
              : { kind: 'depot' },
          branches: branches(question.root),
          gitHub: gitHubRepo(question.root),
        },
      });
    } else {
      const otherView = await view(question);

      writeFileSync(question.to, html(otherView, { boot: question.boot }));
      await say({
        title: otherView.mode === 'review' ? `${otherView.head} → ${otherView.base}` : otherView.repo,
      });
    }
  } catch (error) {
    await say({ error: (error as Error).message, jeton: error instanceof Trouble && error.kind === 'jeton' });
  }

  process.exit(0);
});
