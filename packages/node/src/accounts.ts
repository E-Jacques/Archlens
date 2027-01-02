// Les forges que cette machine connaît, et leurs jetons. Un jeton ne sort d'ici que vers l'instance à laquelle il appartient.
import { spawnSync } from 'node:child_process';
import {
  Trouble,
  type ForgeClient,
  type ForgeKind,
  type Instance,
  type Transport,
} from '@archlens/forges/forge.ts';
import {
  connect,
  guessInstance,
  instanceAt,
  matchRemote,
  parseRemote,
  publicInstances,
  type Address,
  type Remote,
} from '@archlens/forges/registry.ts';
import { direct } from './transport.ts';

const COMMAND_TIMEOUT = 5000;
const GITLAB_TOKENS = ['GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN'];

/** Ce qu'affiche un outil en ligne de commande, s'il est là et qu'il a une réponse. */
function answer(command: string, argumentList: string[], hidden: string[] = []): string | undefined {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !hidden.includes(name)));
  const result = spawnSync(command, argumentList, { encoding: 'utf8', timeout: COMMAND_TIMEOUT, env });

  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

/** L'instance que visent les variables `GITLAB_…`, comme pour `glab`. */
function chosenGitLab(): Instance | undefined {
  const host = process.env.GITLAB_HOST || process.env.GL_HOST;

  try {
    return host ? instanceAt('gitlab', host) : undefined;
  } catch {
    return undefined;
  }
}

/** Le jeton déjà posé sur la machine : l'environnement, puis l'outil de la forge. */
const OUTSIDE: Record<ForgeKind, (instance: Instance) => string | undefined> = {
  github: () =>
    process.env.GH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    answer('gh', ['auth', 'token', '--hostname', 'github.com']),
  gitlab({ id }) {
    const own = id === (chosenGitLab()?.id ?? 'gitlab.com');

    return (
      (own && (process.env.GITLAB_TOKEN || process.env.GITLAB_ACCESS_TOKEN)) ||
      // `glab` rendrait le jeton de l'environnement quel que soit l'hôte demandé : on le lui cache.
      answer('glab', ['config', 'get', 'token', '--host', id.split('/')[0]], GITLAB_TOKENS)
    );
  },
};

/** Ce que l'interface a le droit de savoir d'un compte. */
export interface Account {
  instance: Instance;
  connected: boolean;
  /** Vrai si le jeton a été saisi ici, et peut donc être oublié ici. */
  typed: boolean;
  /** Vrai si l'instance a été ajoutée à la main, et peut donc être retirée. */
  added: boolean;
}

interface Entry {
  instance: Instance;
  added: boolean;
  typed?: string;
  /** Lu une seule fois : `found` vide veut dire « rien trouvé ». */
  outside?: { found?: string };
}

export class Accounts {
  readonly #entries = new Map<string, Entry>();

  constructor() {
    for (const instance of publicInstances())
      this.#entries.set(instance.id, {
        instance:
          instance.kind === 'github' ? { ...instance, api: process.env.ARCHLENS_GITHUB_API } : instance,
        added: false,
      });
    const chosen = chosenGitLab();

    if (chosen) this.#know(chosen, false);
  }

  get instances(): Instance[] {
    return [...this.#entries.values()].map((entry) => entry.instance);
  }

  list(): Account[] {
    return [...this.#entries.values()].map((entry) => ({
      instance: entry.instance,
      connected: !!this.#token(entry),
      typed: entry.typed !== undefined,
      added: entry.added,
    }));
  }

  add(kind: ForgeKind, url: string): Instance {
    return this.#know(instanceAt(kind, url), true);
  }

  remove(id: string): void {
    if (this.#entry(id).added) this.#entries.delete(id);
  }

  /** Pose le jeton saisi, ou l'oublie. */
  setToken(id: string, token: string | undefined): void {
    this.#entry(id).typed = token;
  }

  transport(id: string): Required<Transport> {
    const entry = this.#entry(id);

    return direct(entry.instance, () => this.#token(entry));
  }

  instance(id: string): Instance {
    return this.#entry(id).instance;
  }

  client(id: string): ForgeClient {
    return connect(this.instance(id), this.transport(id));
  }

  /** Le dépôt que désigne un distant git. Une instance inconnue est retenue si tout indique que c'est un GitLab. */
  locate(origin: string | undefined): Address | undefined {
    const remote = origin ? parseRemote(origin) : undefined;

    if (!remote) return undefined;
    const known = matchRemote(remote, this.instances);

    if (known) return known;
    const guessed = this.#guess(remote);

    return guessed && matchRemote(remote, [this.#know(guessed, false)]);
  }

  #guess(remote: Remote): Instance | undefined {
    const guessed = guessInstance(remote.origin);

    if (guessed) return guessed;

    try {
      const instance = instanceAt('gitlab', remote.origin);

      return OUTSIDE.gitlab(instance) ? instance : undefined;
    } catch {
      return undefined;
    }
  }

  #know(instance: Instance, added: boolean): Instance {
    const known = this.#entries.get(instance.id);

    // La même adresse en `https` après `http` : la nouvelle vaut, sans le jeton de l'ancienne.
    if (known?.instance.url === instance.url || (known && !known.added)) return known.instance;
    this.#entries.set(instance.id, { instance, added });

    return instance;
  }

  #entry(id: string): Entry {
    const entry = this.#entries.get(id);

    if (!entry) throw new Trouble(`« ${id} » n’est pas connu ici. Ajoutez son adresse depuis l’accueil.`);

    return entry;
  }

  #token(entry: Entry): string | undefined {
    if (entry.typed !== undefined) return entry.typed;

    entry.outside ??= { found: OUTSIDE[entry.instance.kind](entry.instance) };

    return entry.outside.found;
  }
}
