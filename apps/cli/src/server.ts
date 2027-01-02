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
import { toJob, Trouble } from '@archlens/forges/forge.ts';
import { isForgeKind, isRepo, isToken, providerOf } from '@archlens/forges/registry.ts';
import { publish } from '@archlens/forges/remarks.ts';
import { run } from '@archlens/forges/run.ts';
import { Accounts } from '@archlens/node/accounts.ts';
import {
  branches,
  compareLocal,
  inspectLocal,
  mainBranch,
  originOf,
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
  /** Hors norme : la forge n'a pas répondu. */
  unreachable: 599,
};

const KEY_BYTES = 24;
const ID_LENGTH = 16;
/** Deux millions d'octets : de quoi envoyer toutes les remarques d'une revue. */
const MAX_BODY = 2e6;
const MAX_REQUEST_LENGTH = 500;
/** Les appels aux forges passent par ici, « /forge/gitlab.com/projects… » : les jetons ne quittent pas le terminal. */
const PROXY_ROUTE = /^\/forge\/([^/?]+)\/(.*)$/;

/** Ce que l'interface a besoin de lire dans une réponse relayée. */
const KEPT_HEADERS = [
  'link',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'ratelimit-reset',
  'content-type',
];

const COOKIE_SEPARATOR = /;\s*/;
const VIEW_ROUTE = /^GET \/vue\/([0-9a-f]{16})$/;

/** Fichiers fixes de l'accueil, par route. */
const ASSETS: Record<string, { name: Parameters<typeof asset>[0]; type: string } | undefined> = {
  'GET /home.js': { name: 'home.js', type: 'text/javascript; charset=utf-8' },
  'GET /style.css': { name: 'style.css', type: 'text/css; charset=utf-8' },
  'GET /home.css': { name: 'home.css', type: 'text/css; charset=utf-8' },
};

const MAX_ARCHIVE = 1e9;
const KEPT = 12;

export interface App {
  url: string;
  closed: Promise<void>;
  close(): void;
}

/**
 * L'application locale : l'accueil, les pages d'analyse, un relais en lecture vers GitHub et GitLab, et les remarques.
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
  private readonly accounts = new Accounts();
  private readonly views = new Map<string, Analysis>();
  private server!: Server;

  constructor(root: string, options: { port?: number; exclude?: string[]; includeTests?: boolean } = {}) {
    this.root = root;
    this.options = options;
  }

  async run(): Promise<App> {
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
      remote: this.accounts.locate(originOf(this.root)),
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
      const client = this.accounts.client(request.forge);
      const target = await client.target(request.repo, request.number, '', signal);

      stamp = target.id;
      if (this.views.get(id)?.stamp === stamp) return id;
      say({ step: 1, title: target.title });

      const loaded = await client.load(target, {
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
    if (route === 'GET /api/comptes') return this.json(response, this.accounts.list());

    if (route === 'POST /api/comptes') return this.setAccount(request, response);

    if (route === 'POST /api/forges') return this.setForge(request, response);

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

    const relayed = request.method === 'GET' && PROXY_ROUTE.exec(request.url!);

    if (relayed) return this.relay(decodeURIComponent(relayed[1]), relayed[2], response, text);

    this.send(response, HTTP.notFound, text, 'Introuvable.');
  }

  private async publishRemarks(otherRequest: IncomingMessage, response: ServerResponse): Promise<void> {
    // La seule écriture sur une forge : des commentaires, sur une demande de fusion relue ici, à la version relue.
    const sent = JSON.parse(await body(otherRequest, MAX_BODY)) as {
      request: unknown;
      remarks: Remark[];
      sha?: string;
    };

    const request = parseRequest(sent.request, this.accounts);

    if (request.kind !== 'distant' || !request.number || !Array.isArray(sent.remarks) || !sent.remarks.length)
      throw new UserError('Demande incomplète.');

    const provider = providerOf(this.accounts.instance(request.forge).kind);

    if (!this.accounts.transport(request.forge).connected())
      throw new UserError(`Connectez-vous à ${provider.name} depuis l’accueil pour publier.`);

    return this.json(
      response,
      await publish(
        provider,
        this.accounts.client(request.forge),
        request.repo,
        request.number,
        sent.remarks,
        sent.sha,
      ),
    );
  }

  private async relay(
    forge: string,
    path: string,
    response: ServerResponse,
    text: 'text/plain; charset=utf-8',
  ): Promise<void> {
    const known = this.accounts.instances.find((instance) => instance.id === forge);

    if (!known || !providerOf(known.kind).allowed(path)) return this.send(response, HTTP.forbidden, text, '');
    const stop = new AbortController();

    response.on('close', () => stop.abort());
    let otherResponse: Response;

    try {
      otherResponse = await this.accounts.transport(forge).read(path, stop.signal);
    } catch {
      if (!response.destroyed) this.send(response, HTTP.unreachable, text, '');

      return;
    }

    const kept = Object.fromEntries(
      KEPT_HEADERS.flatMap((name) =>
        otherResponse.headers.has(name) ? [[name, otherResponse.headers.get(name)!]] : [],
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
  }

  private async streamAnalysis(otherRequest: IncomingMessage, response: ServerResponse): Promise<void> {
    const request = parseRequest(JSON.parse(await body(otherRequest)), this.accounts);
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
    const { forge, token } = JSON.parse(await body(request)) as { forge: string; token?: unknown };

    if (token !== undefined && !isToken(token)) throw new UserError('Jeton invalide.');
    this.accounts.setToken(forge, token);

    return this.json(response, this.accounts.list());
  }

  /** Ajoute une instance, ou retire celle qu'on a ajoutée. */
  private async setForge(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { kind, url, remove } = JSON.parse(await body(request)) as Record<string, unknown>;

    if (typeof remove === 'string') this.accounts.remove(remove);
    else if (isForgeKind(kind) && providerOf(kind).selfHosted && typeof url === 'string')
      this.accounts.add(kind, url);
    else throw new UserError('Demande incomplète.');

    return this.json(response, this.accounts.list());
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
function parseRequest(payload: any, accounts: Accounts): Request {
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
    (payload.number === undefined || (Number.isInteger(payload.number) && payload.number > 0))
  ) {
    const [forge, repo] = [reference(payload.forge), reference(payload.repo)];

    if (isRepo(accounts.instance(forge).kind, repo))
      return payload.number
        ? { kind: 'distant', forge, repo, number: payload.number }
        : { kind: 'distant', forge, repo };
  }

  throw new UserError('Demande inconnue.');
}
