// L'analyse, dans son propre processus : elle occupe le processeur quelques secondes, et l'éditeur doit rester fluide.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setGrammars } from '@archlens/core/extract/grammars.ts';
import type { View } from '@archlens/core/report/view.ts';
import { gitHub, toJob, Trouble } from '@archlens/github/client.ts';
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

const wasm = (f: string) => fileURLToPath(new URL(`./grammaires/${f}`, import.meta.url));

setGrammars({ wasm: (g) => wasm(`${g}.wasm`), init: { locateFile: () => wasm('web-tree-sitter.wasm') } });

const say = (m: Answer) =>
  new Promise<void>((ok) => {
    process.send!(m, () => ok());
  });

async function view(a: Extract<Ask, { kind: 'analyse' }>): Promise<View> {
  const { request: q, root, token } = a;

  const o = {
    lenient: true,
    onProgress: (detail: string) => {
      void say({ detail });
    },
  };

  if (q.kind === 'depot') return (await inspectLocal(root, { ...o, ref: q.ref })).view;
  if (q.kind === 'branche')
    return (
      await compareLocal(root, {
        ...o,
        base: q.base,
        head: q.head,
        label: q.head ? undefined : situation(root).branch,
      })
    ).view;

  const gh = client(token);

  const t = await gh.target(q.repo, q.number, '');

  await say({ detail: t.title });

  return run(
    toJob(
      await gh.load(t, {
        max: 1e9,
        onBytes: (n) => {
          void say({ detail: `Téléchargement : ${Math.round(n / MEGABYTE)} Mo` });
        },
      }),
    ),
    o.onProgress,
  );
}

function client(token: string | undefined) {
  return gitHub(
    (p, signal) =>
      fetch(`https://api.github.com/${p}`, {
        signal,
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'archlens',
          'x-github-api-version': '2022-11-28',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      }),
    () => !!token,
  );
}

process.once('message', async (a: Ask) => {
  try {
    if (a.kind === 'dossier') {
      const s = situation(a.root);

      await say({
        folder: {
          name: path.basename(a.root),
          root: a.root,
          why: s.why,
          branch: s.branch,
          base: mainBranch(a.root),
          request: s.mode === 'review' ? { kind: 'branche', base: s.base! } : { kind: 'depot' },
          branches: branches(a.root),
          gitHub: gitHubRepo(a.root),
        },
      });
    } else {
      const v = await view(a);

      writeFileSync(a.to, html(v, { boot: a.boot }));
      await say({ title: v.mode === 'review' ? `${v.head} → ${v.base}` : v.repo });
    }
  } catch (e) {
    await say({ error: (e as Error).message, jeton: e instanceof Trouble && e.kind === 'jeton' });
  }

  process.exit(0);
});
