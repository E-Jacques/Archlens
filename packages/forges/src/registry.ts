// Les forges connues. En ajouter une : écrire son adaptateur (un `Provider` et un `ForgeClient`), puis l'inscrire ici et dans `ForgeKind`.
import {
  Trouble,
  type ForgeClient,
  type ForgeKind,
  type Instance,
  type Provider,
  type Transport,
} from './forge.ts';
import { github } from './github.ts';
import { gitlab } from './gitlab.ts';

const PROVIDERS: Record<ForgeKind, Provider> = { github, gitlab };

const WITH_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
const TRAILING_SLASHES = /\/+$/;
const PLAIN_PATH = /^[\w./-]*$/;
const SPECIAL = /[.*+?^${}()|[\]\\]/g;
const WEB_ADDRESS = /https?:\/\/[^\s<>"'()]+/i;
const SHORT_ADDRESS = /^\s*([\w./-]+?)(?:[#!](\d+))?\s*$/;
const HOST_FIRST = /^[^/]+\.[^/]+\/[^/]+\//;
const SCP_REMOTE = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/;
const SSH_ALIAS = /^(?:alt)?ssh\./;
const PORT = /:\d+$/;
/** Ce qu'un en-tête d'autorisation accepte ; aucune forge ne sort de là. */
const TOKEN = /^[\w.~+/=-]+$/;

export const providers: readonly Provider[] = Object.values(PROVIDERS);

/** Une analyse gardée avant GitLab ne dit pas d'où elle vient : c'était GitHub. */
export const providerOf = (kind: string | undefined): Provider => PROVIDERS[kind as ForgeKind] ?? github;
export const isForgeKind = (kind: unknown): kind is ForgeKind =>
  typeof kind === 'string' && Object.hasOwn(PROVIDERS, kind);
export const isToken = (text: unknown): text is string => typeof text === 'string' && TOKEN.test(text);

const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/;

/** Vrai si ce texte est un chemin de dépôt pour cette forge, et rien de plus. */
export const isRepo = (kind: ForgeKind, text: string): boolean =>
  !DOT_SEGMENT.test(text) && providerOf(kind).parse(text)?.repo === text;

/** L'instance à cette adresse, écrite avec ou sans `https://`. Une page de l'instance convient aussi. */
export function instanceAt(kind: ForgeKind, text: string): Instance {
  const typed = text.trim();
  let url: URL;

  try {
    url = new URL(WITH_SCHEME.test(typed) ? typed : `https://${typed}`);
  } catch {
    throw new Trouble('Cette adresse est incorrecte. Exemple : gitlab.mon-entreprise.fr');
  }

  const path = url.pathname.includes('/-/') ? '' : url.pathname.replace(TRAILING_SLASHES, '');

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    !PLAIN_PATH.test(path)
  )
    throw new Trouble('Cette adresse est incorrecte. Exemple : gitlab.mon-entreprise.fr');

  return { id: url.host + path, kind, url: url.origin + path };
}

/** github.com et gitlab.com : toujours proposées. */
export const publicInstances = (): Instance[] =>
  providers.map((provider) => instanceAt(provider.kind, provider.home));

export const connect = (instance: Instance, transport: Transport): ForgeClient =>
  providerOf(instance.kind).client(transport);

/** Un dépôt ou une demande de fusion, chez une instance donnée. */
export interface Address {
  forge: string;
  repo: string;
  number?: number;
}

/** La plus précise d'abord : « acme.fr/gitlab » avant « acme.fr ». */
const precise = (instances: readonly Instance[]) =>
  [...instances].sort((first, second) => second.id.length - first.id.length);

/** Une adresse d'une instance connue, où qu'elle soit dans le texte ; ou, chez `here`, « propriétaire/dépôt#12 » ou « groupe/projet!12 ». */
export function parseAddress(
  text: string,
  instances: readonly Instance[],
  here?: Instance,
): Address | undefined {
  for (const { id, kind } of precise(instances)) {
    const found = new RegExp(`(?:^|[^\\w.-])(?:www\\.)?${id.replace(SPECIAL, '\\$&')}/(\\S+)`, 'i').exec(
      text,
    );

    const address = found && providerOf(kind).parse(found[1]);

    if (address) return { forge: id, ...address };
  }

  const short = here && SHORT_ADDRESS.exec(text);

  // « git.acme.fr/groupe/projet » est l'adresse d'une instance inconnue, pas un projet d'ici.
  if (!short || HOST_FIRST.test(short[1]) || !isRepo(here.kind, short[1])) return undefined;

  return { forge: here.id, repo: short[1], number: short[2] ? Number(short[2]) : undefined };
}

/** L'instance inconnue dont vient sans doute cette adresse. */
export function guessInstance(text: string): Instance | undefined {
  const found = WEB_ADDRESS.exec(text)?.[0];

  if (!found || !URL.canParse(found)) return undefined;
  const url = new URL(found);
  const provider = providers.find((provider) => provider.selfHosted && provider.recognizes(url));

  return provider && instanceAt(provider.kind, url.origin);
}

/** Le distant d'un dépôt git. `origin` : son adresse web, connue ou supposée. */
export interface Remote {
  host: string;
  path: string;
  web: boolean;
  origin: string;
}

export function parseRemote(text: string): Remote | undefined {
  const scp = WITH_SCHEME.test(text) ? null : SCP_REMOTE.exec(text);

  if (scp) return { host: scp[1].toLowerCase(), path: scp[2], web: false, origin: `https://${scp[1]}` };
  if (!URL.canParse(text)) return undefined;
  const { protocol, host, hostname, pathname } = new URL(text);
  const path = pathname.slice(1);

  if (protocol === 'ssh:') return { host: hostname, path, web: false, origin: `https://${hostname}` };
  if (protocol === 'https:' || protocol === 'http:')
    return { host, path, web: true, origin: `${protocol}//${host}` };

  return undefined;
}

/** Le dépôt que désigne ce distant, chez une instance connue. En SSH, ni le port ni le sous-dossier du site n'apparaissent. */
export function matchRemote(remote: Remote, instances: readonly Instance[]): Address | undefined {
  for (const { id, kind } of precise(instances)) {
    const [host, ...folders] = id.split('/');
    const prefix = folders.map((folder) => `${folder}/`).join('');

    const same = remote.web
      ? remote.host === host && remote.path.startsWith(prefix)
      : [remote.host, remote.host.replace(SSH_ALIAS, '')].includes(host.replace(PORT, ''));

    const address =
      same && providerOf(kind).parse(remote.web ? remote.path.slice(prefix.length) : remote.path);

    if (address) return { forge: id, repo: address.repo };
  }

  return undefined;
}
