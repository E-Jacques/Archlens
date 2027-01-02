// Joindre une forge depuis Node. Pas de `fetch` : il s'annonce comme une page web (`Sec-Fetch-Mode: cors`), et GitLab refuse alors ses archives (406).
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { Instance, Transport } from '@archlens/forges/forge.ts';
import { providerOf } from '@archlens/forges/registry.ts';

const MOST_REDIRECTS = 5;
const IDLE_TIMEOUT = 60_000;
const REDIRECTS = [301, 302, 303, 307, 308];
/** Ces réponses n'ont pas de corps, et `Response` refuse qu'on leur en donne un. */
const EMPTY = [204, 205, 304];

interface Call {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

const once = (url: URL, { method, headers, body, signal }: Call) =>
  new Promise<http.IncomingMessage>((ok, no) => {
    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(url, { method, headers, signal, timeout: IDLE_TIMEOUT }, ok);

    request.on('timeout', () => request.destroy(new Error('délai dépassé')));
    request.on('error', no);
    request.end(body);
  });

function toResponse(message: http.IncomingMessage): Response {
  const headers = new Headers();

  for (const [name, value] of Object.entries(message.headersDistinct))
    for (const line of value ?? []) headers.append(name, line);

  const status = message.statusCode!;

  if (EMPTY.includes(status)) {
    message.resume();

    return new Response(null, { status, headers });
  }

  return new Response(Readable.toWeb(message) as ReadableStream<Uint8Array> as unknown as BodyInit, {
    status,
    headers,
  });
}

/** Suit les redirections d'une lecture. Le jeton ne va jamais à un autre hôte, et on ne quitte pas `https`. */
async function send(address: string, call: Call): Promise<Response> {
  let url = new URL(address);
  let { headers } = call;

  for (let hops = 0; ; hops++) {
    const message = await once(url, { ...call, headers });
    const { location } = message.headers;

    if (call.method !== 'GET' || !location || !REDIRECTS.includes(message.statusCode!))
      return toResponse(message);

    message.resume();
    const to = new URL(location, url);

    if (hops === MOST_REDIRECTS || (url.protocol === 'https:' && to.protocol !== 'https:'))
      throw new Error('redirection inattendue');

    if (to.origin !== url.origin) {
      const { authorization: _, ...rest } = headers;

      headers = rest;
    }

    url = to;
  }
}

/** Le transport d'une instance, avec le jeton du moment. */
export function direct(instance: Instance, token: () => string | undefined): Required<Transport> {
  const provider = providerOf(instance.kind);
  const api = instance.api ?? provider.api(instance.url);

  return {
    connected: () => !!token(),
    read: (path, signal) => send(api + path, { method: 'GET', signal, headers: provider.headers(token()) }),
    write: (path, body) =>
      send(api + path, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { ...provider.headers(token()), 'content-type': 'application/json' },
      }),
  };
}
