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
  GITHUB_API,
  gitHub,
  gitHubHeaders,
  toJob,
  Trouble,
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

const API = process.env.ARCHLENS_GITHUB_API ?? GITHUB_API;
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
        const result = spawnSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
          encoding: 'utf8',
          timeout: 5000,
        });

        if (result.status === 0) found = result.stdout.trim() || undefined;
      }
    }

    return found;
  };

  return {
    get: () => typed ?? outside(),
    set: (text: string | undefined) => {
      typed = text;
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
  options: { port?: number; exclude?: string[]; includeTests?: boolean } = {},
): Promise<App> {
  return new LocalServer(root, options).run();
}

interface Analysis {
  request: Request;
  stamp?: string;
  view: View;
}

class LocalServer {
  private readonly root: string;
  private readonly options: { port?: number; exclude?: string[]; includeTests?: boolean };
  private readonly key = randomBytes(KEY_BYTES).toString('base64url');
  private readonly token = account();
  private readonly views = new Map<string, Analysis>();
  private gitHub!: GitHub;
  private server!: Server;

  constructor(root: string, options: { port?: number; exclude?: string[]; includeTests?: boolean } = {}) {
    this.root = root;
    this.options = options;
  }

  async run(): Promise<App> {
    this.gitHub = gitHub(this.read, () => !!this.token.get());

    this.server = createServer((request, response) => {
      this.handle(request, response).catch((error: Error) => {
        if (response.destroyed || response.writableEnded) return;
        if (response.headersSent) response.destroy();
        else
          this.json(
            response,
            { error: error.message },
            error instanceof UserError || error instanceof Trouble || error instanceof SyntaxError
              ? HTTP.badRequest
              : HTTP.serverError,
          );
      });
    });

    await new Promise<void>((ok, no) => {
      this.server.once('error', (error: NodeJS.ErrnoException) =>
        no(
          error.code === 'EADDRINUSE'
            ? new UserError(`Le port ${this.options.port} est déjà pris. Choisissez-en un autre avec --port.`)
            : error,
        ),
      );

      this.server.listen(this.options.port ?? 0, '127.0.0.1', ok);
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

  private readonly read = async (path: string, signal?: AbortSignal): Promise<Response> => {
    const text = this.token.get();

    // fetch retire le jeton de lui-même quand GitHub redirige une archive vers un autre hôte.
    return fetch(API + path, {
      signal,
      headers: gitHubHeaders(text),
    });
  };

  private folder(): Folder {
    const otherSituation = situation(this.root);

    return {
      name: path.basename(this.root),
      root: this.root,
      why: otherSituation.why,
      branch: otherSituation.branch,
      base: mainBranch(this.root),
      request:
        otherSituation.mode === 'review'
          ? { kind: 'branche', base: otherSituation.base! }
          : { kind: 'depot' },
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

  private async analyse(
    request: Request,
    say: (message: Message) => void,
    signal: AbortSignal,
  ): Promise<string> {
    const id = createHash('sha256').update(JSON.stringify(request)).digest('hex').slice(0, ID_LENGTH);

    const options = {
      exclude: this.options.exclude,
      includeTests: this.options.includeTests,
      lenient: true,
      onProgress: (detail: string) => say({ step: 2, detail }),
    };

    let stamp: string | undefined;
    let view: View;

    if (request.kind === 'distant') {
      say({ step: 0 });
      const target = await this.gitHub.target(request.repo, request.number, '', signal);

      stamp = target.id;
      if (this.views.get(id)?.stamp === stamp) return id;
      say({ step: 1, title: target.title });

      const loaded = await this.gitHub.load(target, {
        signal,
        max: MAX_ARCHIVE,
        onBytes: (bytes) => say({ step: 1, bytes }),
      });

      say({ step: 2 });
      view = await run(toJob(loaded), options.onProgress);
    } else {
      say({ step: 2 });

      const inspection = await this.inspectRequest(request, options);

      view = inspection.view;
    }

    this.remember(id, { request, stamp, view });

    return id;
  }

  private async inspectRequest(
    request: { kind: 'depot'; ref?: string } | { kind: 'branche'; base: string; head?: string },
    options: {
      exclude: string[] | undefined;
      includeTests: boolean | undefined;
      lenient: boolean;
      onProgress: (detail: string) => void;
    },
  ) {
    return request.kind === 'depot'
      ? await inspectLocal(this.root, { ...options, ref: request.ref })
      : await compareLocal(this.root, {
          ...options,
          base: request.base,
          head: request.head,
          label: request.head ? undefined : situation(this.root).branch,
        });
  }

  private send(
    response: ServerResponse,
    code: number,
    type: string,
    body: string | Buffer,
    more: Record<string, string> = {},
  ): void {
    response.writeHead(code, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...more,
    });

    response.end(body);
  }

  private json(response: ServerResponse, body: unknown, code = 200): void {
    this.send(response, code, 'application/json', JSON.stringify(body));
  }

  private same(text: string | undefined): boolean {
    const [bytes, otherBytes] = [Buffer.from(text ?? ''), Buffer.from(this.key)];

    return bytes.length === otherBytes.length && timingSafeEqual(bytes, otherBytes);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { port } = this.server.address() as AddressInfo;
    const text = 'text/plain; charset=utf-8';

    // Un site malveillant peut faire pointer son nom vers 127.0.0.1 : on n'accepte que les noms attendus.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host ?? ''))
      return this.send(response, HTTP.forbidden, text, 'Hôte refusé.');
    const url = new URL(request.url ?? '/', 'http://localhost');
    const cookie = `archlens_${port}`;

    if (url.pathname === '/' && url.searchParams.has('cle')) {
      if (!this.same(url.searchParams.get('cle')!))
        return this.send(
          response,
          HTTP.forbidden,
          text,
          'Clé refusée. Ouvrez l’adresse affichée dans le terminal.',
        );

      return this.send(response, HTTP.found, text, '', {
        location: '/',
        'set-cookie': `${cookie}=${this.key}; Path=/; HttpOnly; SameSite=Strict`,
      });
    }

    if (
      !this.same(
        request.headers.cookie
          ?.split(COOKIE_SEPARATOR)
          .find((part) => part.startsWith(`${cookie}=`))
          ?.slice(cookie.length + 1),
      )
    )
      return this.send(
        response,
        HTTP.forbidden,
        text,
        'Accès refusé. Ouvrez l’adresse affichée dans le terminal.',
      );

    return this.serveRoute(request, url, response, text);
  }

  private async keepRemarks(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { text } = JSON.parse(await body(request, MAX_BODY)) as { text: string };

    return this.json(response, { path: saveRemarks(this.root, text) });
  }

  private async serveRoute(
    request: IncomingMessage,
    url: URL,
    response: ServerResponse,
    text: 'text/plain; charset=utf-8',
  ): Promise<void> {
    const route = `${request.method} ${url.pathname}`;

    if (route === 'GET /') return this.send(response, HTTP.ok, 'text/html; charset=utf-8', homeHtml());

    if (route === 'GET /favicon.ico') {
      response.writeHead(HTTP.noContent);
      response.end();

      return;
    }

    const file = ASSETS[route];

    if (file) return this.send(response, HTTP.ok, file.type, asset(file.name));
    if (route === 'GET /api/dossier') return this.json(response, this.folder());
    if (route === 'GET /api/compte')
      return this.json(response, { connected: !!this.token.get(), typed: this.token.typed });

    if (route === 'POST /api/compte') return this.setAccount(request, response);

    if (route === 'POST /api/analyse') return this.streamAnalysis(request, response);

    if (route === 'POST /api/remarques') return this.keepRemarks(request, response);

    if (route === 'POST /api/publier') return this.publishRemarks(request, response);

    const value = VIEW_ROUTE.exec(route)?.[1];

    if (value) {
      const analysis = this.views.get(value);

      if (!analysis) return this.send(response, HTTP.found, text, '', { location: '/' });

      return this.send(
        response,
        HTTP.ok,
        'text/html; charset=utf-8',
        html(analysis.view, { local: { request: analysis.request } }),
      );
    }

    if (request.method === 'GET' && url.pathname.startsWith(PROXY_PREFIX)) {
      return this.relay(request, response, text);
    }

    this.send(response, HTTP.notFound, text, 'Introuvable.');
  }

  private async publishRemarks(otherRequest: IncomingMessage, response: ServerResponse): Promise<void> {
    // La seule écriture sur GitHub : des commentaires, sur une pull request relue ici, à la version relue.
    const sent = JSON.parse(await body(otherRequest, MAX_BODY)) as {
      request: unknown;
      remarks: Remark[];
      sha?: string;
    };

    const request = parseRequest(sent.request);

    if (request.kind !== 'distant' || !request.number || !Array.isArray(sent.remarks) || !sent.remarks.length)
      throw new UserError('Demande incomplète.');
    if (!this.token.get()) throw new UserError('Connectez-vous à GitHub depuis l’accueil pour publier.');

    const write = (path: string, error: unknown) =>
      fetch(API + path, {
        method: 'POST',
        body: JSON.stringify(error),
        headers: { ...gitHubHeaders(this.token.get()), 'content-type': 'application/json' },
      });

    return this.json(
      response,
      await publish(this.gitHub, write, request.repo, request.number, sent.remarks, sent.sha),
    );
  }

  private async relay(
    request: IncomingMessage,
    response: ServerResponse,
    text: 'text/plain; charset=utf-8',
  ): Promise<void> {
    const path = request.url!.slice(PROXY_PREFIX.length);

    if (!allowed(path)) return this.send(response, HTTP.forbidden, text, '');
    const stop = new AbortController();

    response.on('close', () => stop.abort());
    let otherResponse: Response;

    try {
      otherResponse = await this.read(path, stop.signal);
    } catch {
      if (!response.destroyed) this.send(response, HTTP.unreachable, text, '');

      return;
    }

    const kept = Object.fromEntries(
      ['link', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'content-type'].flatMap((host) =>
        otherResponse.headers.has(host) ? [[host, otherResponse.headers.get(host)!]] : [],
      ),
    );

    response.writeHead(otherResponse.status, {
      ...kept,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });

    if (otherResponse.body)
      await pipeline(
        Readable.fromWeb(otherResponse.body as import('node:stream/web').ReadableStream),
        response,
      );
    else response.end();

    return;
  }

  private async streamAnalysis(otherRequest: IncomingMessage, response: ServerResponse): Promise<void> {
    const request = parseRequest(JSON.parse(await body(otherRequest)));
    const stop = new AbortController();

    response.on('close', () => stop.abort());
    response.writeHead(HTTP.ok, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });

    const say = (message: Message) => {
      if (!response.destroyed) response.write(`${JSON.stringify(message)}\n`);
    };

    try {
      say({ id: await this.analyse(request, say, stop.signal) });
    } catch (error) {
      if (stop.signal.aborted) return;
      if (!(error instanceof Trouble || error instanceof UserError)) console.error(error);
      say({ error: (error as Error).message, kind: error instanceof Trouble ? error.kind : '' });
    }

    response.end();

    return;
  }

  private async setAccount(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { token: error } = JSON.parse(await body(request)) as { token?: unknown };

    if (error !== undefined && (typeof error !== 'string' || !TOKEN.test(error)))
      return this.json(response, { error: 'Jeton invalide.' }, HTTP.badRequest);
    this.token.set(error);

    return this.json(response, { connected: !!this.token.get(), typed: this.token.typed });
  }
}

async function body(request: IncomingMessage, max = 100_000): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > max) throw new UserError('Demande trop longue.');
    parts.push(chunk as Buffer);
  }

  return Buffer.concat(parts).toString();
}

/** Ne garde que les champs attendus : la demande sert aussi de clé de cache. */
function parseRequest(payload: any): Request {
  const reference = (error: unknown) => {
    if (typeof error !== 'string' || !error || error.length > MAX_REQUEST_LENGTH)
      throw new UserError('Demande incomplète.');

    return error;
  };

  if (payload?.kind === 'depot')
    return payload.ref ? { kind: 'depot', ref: reference(payload.ref) } : { kind: 'depot' };
  if (payload?.kind === 'branche')
    return payload.head
      ? { kind: 'branche', base: reference(payload.base), head: reference(payload.head) }
      : { kind: 'branche', base: reference(payload.base) };
  if (
    payload?.kind === 'distant' &&
    REPOSITORY_NAME.test(payload.repo) &&
    (payload.number === undefined || (Number.isInteger(payload.number) && payload.number > 0))
  )
    return payload.number
      ? { kind: 'distant', repo: payload.repo, number: payload.number }
      : { kind: 'distant', repo: payload.repo };
  throw new UserError('Demande inconnue.');
}
