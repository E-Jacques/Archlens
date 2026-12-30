import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { saveRemarks } from '@archlens/node/remarks.ts';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Remark } from '@archlens/core/remarks.ts';
import type { View } from '@archlens/core/report/view.ts';
import { UserError } from '@archlens/core/source/tree.ts';
import { allowed, gitHub, toJob, Trouble } from '@archlens/github/client.ts';
import { publish } from '@archlens/github/remarks.ts';
import { run } from '@archlens/github/run.ts';
import {
  branches,
  compareLocal,
  gitHubRepo,
  inspectLocal,
  mainBranch,
  situation,
} from '@archlens/node/repo.ts';
import { asset, homeHtml, html } from '@archlens/ui/html.ts';
import type { Folder, Message, Request } from '@archlens/ui/protocol.ts';

const COOKIE_SEPARATOR = /;\s*/;
const TOKEN = /^[\w-]+$/;
const VIEW_ROUTE = /^GET \/vue\/([0-9a-f]{16})$/;
const REPOSITORY_NAME = /^[\w.-]+\/[\w.-]+$/;

const API = process.env.ARCHLENS_GITHUB_API ?? 'https://api.github.com/';
const MAX_ARCHIVE = 1e9;
const KEPT = 12;

/** Le jeton GitHub : l'environnement, puis celui de `gh`, sinon celui saisi dans la page, gardé en mémoire seulement. */
function account() {
  let typed: string | undefined;
  let found: string | undefined;
  let looked = false;

  const outside = () => {
    if (!looked) {
      looked = true;
      found = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || undefined;

      if (!found) {
        const r = spawnSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
          encoding: 'utf8',
          timeout: 5000,
        });

        if (r.status === 0) found = r.stdout.trim() || undefined;
      }
    }

    return found;
  };

  return {
    get: () => typed ?? outside(),
    set: (t: string | undefined) => {
      typed = t;
    },
    get typed() {
      return typed !== undefined;
    },
  };
}

export interface App {
  url: string;
  closed: Promise<void>;
  close(): void;
}

/**
 * L'application locale : l'accueil, les pages d'analyse, un relais en lecture vers GitHub, et les remarques.
 * Elle n'écoute que cette machine, et exige une clé tirée au sort : ni un autre site ouvert dans le navigateur, ni un autre utilisateur ne peut lire le dépôt.
 */
export async function serve(
  root: string,
  o: { port?: number; exclude?: string[]; includeTests?: boolean } = {},
): Promise<App> {
  const key = randomBytes(24).toString('base64url');
  const token = account();
  const views = new Map<string, { request: Request; stamp?: string; view: View }>();

  const read = async (p: string, signal?: AbortSignal): Promise<Response> => {
    const t = token.get();

    // fetch retire le jeton de lui-même quand GitHub redirige une archive vers un autre hôte.
    return fetch(API + p, {
      signal,
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'archlens',
        'x-github-api-version': '2022-11-28',
        ...(t ? { authorization: `Bearer ${t}` } : {}),
      },
    });
  };

  const gh = gitHub(read, () => !!token.get());

  const folder = (): Folder => {
    const s = situation(root);

    return {
      name: path.basename(root),
      root,
      why: s.why,
      branch: s.branch,
      base: mainBranch(root),
      request: s.mode === 'review' ? { kind: 'branche', base: s.base! } : { kind: 'depot' },
      branches: branches(root),
      gitHub: gitHubRepo(root),
    };
  };

  async function analyse(q: Request, say: (m: Message) => void, signal: AbortSignal): Promise<string> {
    const id = createHash('sha256').update(JSON.stringify(q)).digest('hex').slice(0, 16);

    const opts = {
      exclude: o.exclude,
      includeTests: o.includeTests,
      lenient: true,
      onProgress: (detail: string) => say({ step: 2, detail }),
    };

    let stamp: string | undefined;
    let view: View;

    if (q.kind === 'distant') {
      say({ step: 0 });
      const t = await gh.target(q.repo, q.number, '', signal);

      stamp = t.id;
      if (views.get(id)?.stamp === stamp) return id;
      say({ step: 1, title: t.title });

      const loaded = await gh.load(t, {
        signal,
        max: MAX_ARCHIVE,
        onBytes: (bytes) => say({ step: 1, bytes }),
      });

      say({ step: 2 });
      view = await run(toJob(loaded), opts.onProgress);
    } else {
      say({ step: 2 });

      view = (
        q.kind === 'depot'
          ? await inspectLocal(root, { ...opts, ref: q.ref })
          : await compareLocal(root, {
              ...opts,
              base: q.base,
              head: q.head,
              label: q.head ? undefined : situation(root).branch,
            })
      ).view;
    }

    views.delete(id);
    views.set(id, { request: q, stamp, view });
    for (const old of [...views.keys()].slice(0, -KEPT)) views.delete(old);

    return id;
  }

  const send = (
    r: ServerResponse,
    code: number,
    type: string,
    body: string | Buffer,
    more: Record<string, string> = {},
  ) => {
    r.writeHead(code, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...more,
    });

    r.end(body);
  };

  const json = (r: ServerResponse, body: unknown, code = 200) =>
    send(r, code, 'application/json', JSON.stringify(body));

  const same = (s: string | undefined) => {
    const [a, b] = [Buffer.from(s ?? ''), Buffer.from(key)];

    return a.length === b.length && timingSafeEqual(a, b);
  };

  async function handle(q: IncomingMessage, r: ServerResponse): Promise<void> {
    const { port } = server.address() as AddressInfo;
    const text = 'text/plain; charset=utf-8';

    // Un site malveillant peut faire pointer son nom vers 127.0.0.1 : on n'accepte que les noms attendus.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(q.headers.host ?? ''))
      return send(r, 403, text, 'Hôte refusé.');
    const url = new URL(q.url ?? '/', 'http://localhost');
    const cookie = `archlens_${port}`;

    if (url.pathname === '/' && url.searchParams.has('cle')) {
      if (!same(url.searchParams.get('cle')!))
        return send(r, 403, text, 'Clé refusée. Ouvrez l’adresse affichée dans le terminal.');

      return send(r, 302, text, '', {
        location: '/',
        'set-cookie': `${cookie}=${key}; Path=/; HttpOnly; SameSite=Strict`,
      });
    }

    if (
      !same(
        q.headers.cookie
          ?.split(COOKIE_SEPARATOR)
          .find((c) => c.startsWith(`${cookie}=`))
          ?.slice(cookie.length + 1),
      )
    )
      return send(r, 403, text, 'Accès refusé. Ouvrez l’adresse affichée dans le terminal.');

    const route = `${q.method} ${url.pathname}`;

    if (route === 'GET /') return send(r, 200, 'text/html; charset=utf-8', homeHtml());

    if (route === 'GET /favicon.ico') {
      r.writeHead(204);
      r.end();

      return;
    }

    if (route === 'GET /home.js') return send(r, 200, 'text/javascript; charset=utf-8', asset('home.js'));
    if (route === 'GET /style.css') return send(r, 200, 'text/css; charset=utf-8', asset('style.css'));
    if (route === 'GET /home.css') return send(r, 200, 'text/css; charset=utf-8', asset('home.css'));
    if (route === 'GET /api/dossier') return json(r, folder());
    if (route === 'GET /api/compte') return json(r, { connected: !!token.get(), typed: token.typed });

    if (route === 'POST /api/compte') {
      const { token: t } = JSON.parse(await body(q)) as { token?: unknown };

      if (t !== undefined && (typeof t !== 'string' || !TOKEN.test(t)))
        return json(r, { error: 'Jeton invalide.' }, 400);
      token.set(t);

      return json(r, { connected: !!token.get(), typed: token.typed });
    }

    if (route === 'POST /api/analyse') {
      const request = parseRequest(JSON.parse(await body(q)));
      const stop = new AbortController();

      r.on('close', () => stop.abort());
      r.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });

      const say = (m: Message) => {
        if (!r.destroyed) r.write(`${JSON.stringify(m)}\n`);
      };

      try {
        say({ id: await analyse(request, say, stop.signal) });
      } catch (e) {
        if (stop.signal.aborted) return;
        if (!(e instanceof Trouble || e instanceof UserError)) console.error(e);
        say({ error: (e as Error).message, kind: e instanceof Trouble ? e.kind : '' });
      }

      r.end();

      return;
    }

    if (route === 'POST /api/remarques')
      return json(r, { path: saveRemarks(root, (JSON.parse(await body(q, 2e6)) as { text: string }).text) });

    if (route === 'POST /api/publier') {
      // La seule écriture sur GitHub : des commentaires, sur une pull request relue ici, à la version relue.
      const x = JSON.parse(await body(q, 2e6)) as { request: unknown; remarks: Remark[]; sha?: string };
      const request = parseRequest(x.request);

      if (request.kind !== 'distant' || !request.number || !Array.isArray(x.remarks) || !x.remarks.length)
        throw new UserError('Demande incomplète.');
      if (!token.get()) throw new UserError('Connectez-vous à GitHub depuis l’accueil pour publier.');

      const write = (p: string, b: unknown) =>
        fetch(API + p, {
          method: 'POST',
          body: JSON.stringify(b),
          headers: {
            accept: 'application/vnd.github+json',
            'content-type': 'application/json',
            'user-agent': 'archlens',
            'x-github-api-version': '2022-11-28',
            authorization: `Bearer ${token.get()}`,
          },
        });

      return json(r, await publish(gh, write, request.repo, request.number, x.remarks, x.sha));
    }

    const v = VIEW_ROUTE.exec(route)?.[1];

    if (v) {
      const x = views.get(v);

      if (!x) return send(r, 302, text, '', { location: '/' });

      return send(r, 200, 'text/html; charset=utf-8', html(x.view, { local: { request: x.request } }));
    }

    if (q.method === 'GET' && url.pathname.startsWith('/gh/')) {
      const p = q.url!.slice(4);

      if (!allowed(p)) return send(r, 403, text, '');
      const stop = new AbortController();

      r.on('close', () => stop.abort());
      let a: Response;

      try {
        a = await read(p, stop.signal);
      } catch {
        if (!r.destroyed) send(r, 599, text, '');

        return;
      }

      const kept = Object.fromEntries(
        ['link', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'content-type'].flatMap((h) =>
          a.headers.has(h) ? [[h, a.headers.get(h)!]] : [],
        ),
      );

      r.writeHead(a.status, { ...kept, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      if (a.body) await pipeline(Readable.fromWeb(a.body as import('node:stream/web').ReadableStream), r);
      else r.end();

      return;
    }

    send(r, 404, text, 'Introuvable.');
  }

  const server = createServer((q, r) => {
    handle(q, r).catch((e: Error) => {
      if (r.destroyed || r.writableEnded) return;
      if (r.headersSent) r.destroy();
      else
        json(
          r,
          { error: e.message },
          e instanceof UserError || e instanceof Trouble || e instanceof SyntaxError ? 400 : 500,
        );
    });
  });

  await new Promise<void>((ok, no) => {
    server.once('error', (e: NodeJS.ErrnoException) =>
      no(
        e.code === 'EADDRINUSE'
          ? new UserError(`Le port ${o.port} est déjà pris. Choisissez-en un autre avec --port.`)
          : e,
      ),
    );

    server.listen(o.port ?? 0, '127.0.0.1', ok);
  });

  const closed = new Promise<void>((ok) => {
    server.once('close', ok);
  });

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/?cle=${key}`,
    closed,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function body(q: IncomingMessage, max = 100_000): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;

  for await (const c of q) {
    size += (c as Buffer).length;
    if (size > max) throw new UserError('Demande trop longue.');
    parts.push(c as Buffer);
  }

  return Buffer.concat(parts).toString();
}

/** Ne garde que les champs attendus : la demande sert aussi de clé de cache. */
function parseRequest(x: any): Request {
  const ref = (s: unknown) => {
    if (typeof s !== 'string' || !s || s.length > 500) throw new UserError('Demande incomplète.');

    return s;
  };

  if (x?.kind === 'depot') return x.ref ? { kind: 'depot', ref: ref(x.ref) } : { kind: 'depot' };
  if (x?.kind === 'branche')
    return x.head
      ? { kind: 'branche', base: ref(x.base), head: ref(x.head) }
      : { kind: 'branche', base: ref(x.base) };
  if (
    x?.kind === 'distant' &&
    REPOSITORY_NAME.test(x.repo) &&
    (x.number === undefined || (Number.isInteger(x.number) && x.number > 0))
  )
    return x.number ? { kind: 'distant', repo: x.repo, number: x.number } : { kind: 'distant', repo: x.repo };
  throw new UserError('Demande inconnue.');
}
