import type { Target } from '@archlens/core/analysis/resolver.ts';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { saveRemarks } from '@archlens/node/remarks.ts';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Remark } from '@archlens/core/remarks.ts';
import type { View } from '@archlens/core/report/view.ts';
import { UserError } from '@archlens/core/source/tree.ts';
import {
  allowed,
  gitHub,
  toJob,
  Trouble,
  type Loaded,
  type Repo,
  type Pull,
  type GitHub,
} from '@archlens/github/client.ts';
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

/** Réponses HTTP que rend ce serveur. */
const HTTP = {
  ok: 200,
  noContent: 204,
  found: 302,
  badRequest: 400,
  forbidden: 403,
  notFound: 404,
  serverError: 500,
  /** Hors norme : GitHub n'a pas répondu. */
  unreachable: 599,
};

const KEY_BYTES = 24;
const ID_LENGTH = 16;
/** Deux millions d'octets : de quoi envoyer toutes les remarques d'une revue. */
const MAX_BODY = 2e6;
const MAX_REQUEST_LENGTH = 500;
/** Les appels à GitHub passent par ici : le jeton ne quitte pas le terminal. */
const PROXY_PREFIX = '/gh/';

const COOKIE_SEPARATOR = /;\s*/;
const TOKEN = /^[\w-]+$/;
const VIEW_ROUTE = /^GET \/vue\/([0-9a-f]{16})$/;
const REPOSITORY_NAME = /^[\w.-]+\/[\w.-]+$/;

/** Fichiers fixes de l'accueil, par route. */
const ASSETS: Record<string, { name: Parameters<typeof asset>[0]; type: string } | undefined> = {
  'GET /home.js': { name: 'home.js', type: 'text/javascript; charset=utf-8' },
  'GET /style.css': { name: 'style.css', type: 'text/css; charset=utf-8' },
  'GET /home.css': { name: 'home.css', type: 'text/css; charset=utf-8' },
};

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
export function serve(
  root: string,
  o: { port?: number; exclude?: string[]; includeTests?: boolean } = {},
): Promise<App> {
  return new LocalServer(root, o).run();
}

interface Analysis {
  request: Request;
  stamp?: string;
  view: View;
}

class LocalServer {
  private readonly root: string;
  private readonly o: { port?: number; exclude?: string[]; includeTests?: boolean };
  private readonly key = randomBytes(KEY_BYTES).toString('base64url');
  private readonly token = account();
  private readonly views = new Map<string, Analysis>();
  private gh!: GitHub;
  private server!: Server;

  constructor(root: string, o: { port?: number; exclude?: string[]; includeTests?: boolean } = {}) {
    this.root = root;
    this.o = o;
  }

  async run(): Promise<App> {
    this.gh = gitHub(this.read, () => !!this.token.get());

    this.server = createServer((q, r) => {
      this.handle(q, r).catch((e: Error) => {
        if (r.destroyed || r.writableEnded) return;
        if (r.headersSent) r.destroy();
        else
          this.json(
            r,
            { error: e.message },
            e instanceof UserError || e instanceof Trouble || e instanceof SyntaxError
              ? HTTP.badRequest
              : HTTP.serverError,
          );
      });
    });

    await new Promise<void>((ok, no) => {
      this.server.once('error', (e: NodeJS.ErrnoException) =>
        no(
          e.code === 'EADDRINUSE'
            ? new UserError(`Le port ${this.o.port} est déjà pris. Choisissez-en un autre avec --port.`)
            : e,
        ),
      );

      this.server.listen(this.o.port ?? 0, '127.0.0.1', ok);
    });

    const closed = new Promise<void>((ok) => {
      this.server.once('close', ok);
    });

    return {
      url: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/?cle=${this.key}`,
      closed,
      close: () => {
        this.server.close();
        this.server.closeAllConnections();
      },
    };
  }

  private readonly read = async (p: string, signal?: AbortSignal): Promise<Response> => {
    const t = this.token.get();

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

  private folder(): Folder {
    const s = situation(this.root);

    return {
      name: path.basename(this.root),
      root: this.root,
      why: s.why,
      branch: s.branch,
      base: mainBranch(this.root),
      request: s.mode === 'review' ? { kind: 'branche', base: s.base! } : { kind: 'depot' },
      branches: branches(this.root),
      gitHub: gitHubRepo(this.root),
    };
  }

  /** Garde les dernières analyses, la plus récente à la fin. */
  private remember(id: string, analysis: Analysis): void {
    this.views.delete(id);
    this.views.set(id, analysis);
    for (const old of [...this.views.keys()].slice(0, -KEPT)) this.views.delete(old);
  }

  private async analyse(q: Request, say: (m: Message) => void, signal: AbortSignal): Promise<string> {
    const id = createHash('sha256').update(JSON.stringify(q)).digest('hex').slice(0, ID_LENGTH);

    const opts = {
      exclude: this.o.exclude,
      includeTests: this.o.includeTests,
      lenient: true,
      onProgress: (detail: string) => say({ step: 2, detail }),
    };

    let stamp: string | undefined;
    let view: View;

    if (q.kind === 'distant') {
      say({ step: 0 });
      const t = await this.gh.target(q.repo, q.number, '', signal);

      stamp = t.id;
      if (this.views.get(id)?.stamp === stamp) return id;
      say({ step: 1, title: t.title });

      const loaded = await this.gh.load(t, {
        signal,
        max: MAX_ARCHIVE,
        onBytes: (bytes) => say({ step: 1, bytes }),
      });

      say({ step: 2 });
      view = await run(toJob(loaded), opts.onProgress);
    } else {
      say({ step: 2 });

      const inspection =
        q.kind === 'depot'
          ? await inspectLocal(this.root, { ...opts, ref: q.ref })
          : await compareLocal(this.root, {
              ...opts,
              base: q.base,
              head: q.head,
              label: q.head ? undefined : situation(this.root).branch,
            });

      view = inspection.view;
    }

    this.remember(id, { request: q, stamp, view });

    return id;
  }

  private send(
    r: ServerResponse,
    code: number,
    type: string,
    body: string | Buffer,
    more: Record<string, string> = {},
  ): void {
    r.writeHead(code, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...more,
    });

    r.end(body);
  }

  private json(r: ServerResponse, body: unknown, code = 200): void {
    this.send(r, code, 'application/json', JSON.stringify(body));
  }

  private same(s: string | undefined): boolean {
    const [a, b] = [Buffer.from(s ?? ''), Buffer.from(this.key)];

    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async handle(q: IncomingMessage, r: ServerResponse): Promise<void> {
    const { port } = this.server.address() as AddressInfo;
    const text = 'text/plain; charset=utf-8';

    // Un site malveillant peut faire pointer son nom vers 127.0.0.1 : on n'accepte que les noms attendus.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(q.headers.host ?? ''))
      return this.send(r, HTTP.forbidden, text, 'Hôte refusé.');
    const url = new URL(q.url ?? '/', 'http://localhost');
    const cookie = `archlens_${port}`;

    if (url.pathname === '/' && url.searchParams.has('cle')) {
      if (!this.same(url.searchParams.get('cle')!))
        return this.send(r, HTTP.forbidden, text, 'Clé refusée. Ouvrez l’adresse affichée dans le terminal.');

      return this.send(r, HTTP.found, text, '', {
        location: '/',
        'set-cookie': `${cookie}=${this.key}; Path=/; HttpOnly; SameSite=Strict`,
      });
    }

    if (
      !this.same(
        q.headers.cookie
          ?.split(COOKIE_SEPARATOR)
          .find((c) => c.startsWith(`${cookie}=`))
          ?.slice(cookie.length + 1),
      )
    )
      return this.send(r, HTTP.forbidden, text, 'Accès refusé. Ouvrez l’adresse affichée dans le terminal.');

    return this.serveRoute(q, url, r, text);
  }

  private async keepRemarks(q: IncomingMessage, r: ServerResponse): Promise<void> {
    const { text } = JSON.parse(await body(q, MAX_BODY)) as { text: string };

    return this.json(r, { path: saveRemarks(this.root, text) });
  }

  private async serveRoute(
    q: IncomingMessage,
    url: URL,
    r: ServerResponse,
    text: 'text/plain; charset=utf-8',
  ): Promise<void> {
    const route = `${q.method} ${url.pathname}`;

    if (route === 'GET /') return this.send(r, HTTP.ok, 'text/html; charset=utf-8', homeHtml());

    if (route === 'GET /favicon.ico') {
      r.writeHead(HTTP.noContent);
      r.end();

      return;
    }

    const file = ASSETS[route];

    if (file) return this.send(r, HTTP.ok, file.type, asset(file.name));
    if (route === 'GET /api/dossier') return this.json(r, this.folder());
    if (route === 'GET /api/compte')
      return this.json(r, { connected: !!this.token.get(), typed: this.token.typed });

    if (route === 'POST /api/compte') return this.setAccount(q, r);

    if (route === 'POST /api/analyse') return this.streamAnalysis(q, r);

    if (route === 'POST /api/remarques') return this.keepRemarks(q, r);

    if (route === 'POST /api/publier') return this.publishRemarks(q, r);

    const v = VIEW_ROUTE.exec(route)?.[1];

    if (v) {
      const x = this.views.get(v);

      if (!x) return this.send(r, HTTP.found, text, '', { location: '/' });

      return this.send(
        r,
        HTTP.ok,
        'text/html; charset=utf-8',
        html(x.view, { local: { request: x.request } }),
      );
    }

    if (q.method === 'GET' && url.pathname.startsWith(PROXY_PREFIX)) {
      return this.relay(q, r, text);
    }

    this.send(r, HTTP.notFound, text, 'Introuvable.');
  }

  private async publishRemarks(q: IncomingMessage, r: ServerResponse): Promise<void> {
    // La seule écriture sur GitHub : des commentaires, sur une pull request relue ici, à la version relue.
    const x = JSON.parse(await body(q, MAX_BODY)) as { request: unknown; remarks: Remark[]; sha?: string };
    const request = parseRequest(x.request);

    if (request.kind !== 'distant' || !request.number || !Array.isArray(x.remarks) || !x.remarks.length)
      throw new UserError('Demande incomplète.');
    if (!this.token.get()) throw new UserError('Connectez-vous à GitHub depuis l’accueil pour publier.');

    const write = (p: string, b: unknown) =>
      fetch(API + p, {
        method: 'POST',
        body: JSON.stringify(b),
        headers: {
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'user-agent': 'archlens',
          'x-github-api-version': '2022-11-28',
          authorization: `Bearer ${this.token.get()}`,
        },
      });

    return this.json(r, await publish(this.gh, write, request.repo, request.number, x.remarks, x.sha));
  }

  private async relay(
    q: IncomingMessage,
    r: ServerResponse,
    text: 'text/plain; charset=utf-8',
  ): Promise<void> {
    const p = q.url!.slice(PROXY_PREFIX.length);

    if (!allowed(p)) return this.send(r, HTTP.forbidden, text, '');
    const stop = new AbortController();

    r.on('close', () => stop.abort());
    let a: Response;

    try {
      a = await this.read(p, stop.signal);
    } catch {
      if (!r.destroyed) this.send(r, HTTP.unreachable, text, '');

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

  private async streamAnalysis(q: IncomingMessage, r: ServerResponse): Promise<void> {
    const request = parseRequest(JSON.parse(await body(q)));
    const stop = new AbortController();

    r.on('close', () => stop.abort());
    r.writeHead(HTTP.ok, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });

    const say = (m: Message) => {
      if (!r.destroyed) r.write(`${JSON.stringify(m)}\n`);
    };

    try {
      say({ id: await this.analyse(request, say, stop.signal) });
    } catch (e) {
      if (stop.signal.aborted) return;
      if (!(e instanceof Trouble || e instanceof UserError)) console.error(e);
      say({ error: (e as Error).message, kind: e instanceof Trouble ? e.kind : '' });
    }

    r.end();

    return;
  }

  private async setAccount(q: IncomingMessage, r: ServerResponse): Promise<void> {
    const { token: t } = JSON.parse(await body(q)) as { token?: unknown };

    if (t !== undefined && (typeof t !== 'string' || !TOKEN.test(t)))
      return this.json(r, { error: 'Jeton invalide.' }, HTTP.badRequest);
    this.token.set(t);

    return this.json(r, { connected: !!this.token.get(), typed: this.token.typed });
  }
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
    if (typeof s !== 'string' || !s || s.length > MAX_REQUEST_LENGTH)
      throw new UserError('Demande incomplète.');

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
