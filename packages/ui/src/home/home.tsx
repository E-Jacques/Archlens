// L'accueil, commun au téléphone et à l'application locale : choisir quoi regarder, puis suivre l'analyse.
import { render, type ComponentChild, type ComponentChildren, type RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  Trouble,
  type ChangeRequest,
  type ForgeClient,
  type ForgeKind,
  type Instance,
  type Repo,
} from '@archlens/forges/forge.ts';
import {
  guessInstance,
  instanceAt,
  isToken,
  parseAddress,
  providerOf,
  providers,
  type Address,
} from '@archlens/forges/registry.ts';
import { flipTheme, isDark, toast } from '../lib/actions.ts';
import { Icon } from '../lib/icons.tsx';
import { ago, installTypo, plain } from '../lib/text.ts';
import type { Folder, FolderBranch, Message, Request } from '../protocol.ts';

const MOST_ROWS = 60;
const MOST_RECENTS = 5;
const MEGABYTE = 1e6;

const REFERENCE_PREFIX = /^refs\/(heads|remotes)\//;
const WORD_SEPARATOR = /[\s/_-]+/;
const ORIGIN_PREFIX = /^origin\//;
const POSITIVE_INTEGER = /^[1-9]\d*$/;

export interface Recent extends Address {
  title: string;
  at: number;
}
/** Une forge proposée à l'accueil, et l'état du compte. */
export interface HomeAccount {
  instance: Instance;
  connected: boolean;
  /** Vrai si le jeton a été saisi ici, et peut donc être oublié ici. */
  typed: boolean;
  /** Vrai si l'instance a été ajoutée à la main, et peut donc être retirée. */
  added: boolean;
}
/** Ce que chaque appli fournit à l'accueil. */
export interface HomeHost {
  /** Les forges connues, GitHub en tête. */
  accounts(): HomeAccount[];
  client(forge: string): ForgeClient;
  /** « ce téléphone » ou « cet ordinateur ». */
  here: string;
  /** Pose un jeton, ou l'oublie. */
  setToken(forge: string, token: string | undefined): Promise<void>;
  /** Ajoute une instance installée ailleurs. */
  add(instance: Instance): Promise<void>;
  remove(forge: string): Promise<void>;
  /** Ce qui arrive au jeton saisi, dit à l'utilisateur. */
  tokenNote: string;
  /** Le dossier ouvert ; absent sur un téléphone. */
  folder?(): Promise<Folder>;
  recents?(): Promise<Recent[]>;
  /** Fait l'analyse, et rend l'adresse de sa page. */
  open(request: Request, on: (progress: Step) => void, signal: AbortSignal): Promise<string>;
  /** Une version gardée, à proposer quand l'analyse échoue. */
  kept?(request: Request): Promise<{ at: number; url: string } | undefined>;
  onTheme?(): void;
}
type Step = Extract<Message, { step: number }>;
let host: HomeHost;

const hashOf = (...to: (string | number)[]) => to.map((segment) => encodeURIComponent(segment)).join('/');

const go = (...to: (string | number)[]) => {
  location.hash = hashOf(...to);
};

/** Une demande de fusion s'ouvre, un dépôt montre les siennes. */
const goAddress = ({ forge, repo, number }: Address) =>
  number ? go('revue', forge, repo, number) : go('depot', forge, repo);

const accountOf = (forge: string) => host.accounts().find(({ instance }) => instance.id === forge);
const instances = () => host.accounts().map(({ instance }) => instance);
const wordsOf = ({ instance }: HomeAccount) => providerOf(instance.kind).words;

/** « GitLab » pour gitlab.com, sinon l'adresse. */
const nameOf = (instance: Instance) => {
  const provider = providerOf(instance.kind);

  return instance.url === provider.home ? provider.name : instance.id;
};

const capital = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}`;

const asTrouble = (error: unknown): Trouble =>
  error instanceof Trouble
    ? error
    : new Trouble((error as Error).message, (error as { kind?: Trouble['kind'] }).kind ?? '');

/** Exécute `run` à l'affichage et quand `dependencies` change ; l'abandonne si l'écran change. */
function useTask(run: (signal: AbortSignal) => Promise<void>, dependencies: unknown[]): void {
  useEffect(() => {
    const controller = new AbortController();

    run(controller.signal).catch((error) => {
      if (!controller.signal.aborted) throw error;
    });

    return () => controller.abort();
  }, dependencies);
}

// ---------------------------------------------------------------- Briques
function Frame({ back, children }: { back?: [string, string]; children: ComponentChildren }) {
  const [, again] = useState(0);

  return (
    <>
      <header class="tete">
        {back ? (
          <button
            class="fant retour"
            onClick={() => {
              location.hash = back[0];
            }}
          >
            <Icon name="back" />
            <span>{back[1]}</span>
          </button>
        ) : null}
        <b class="marque">{back ? '' : 'archlens'}</b>
        <button
          class="btn"
          onClick={() => {
            flipTheme();
            host.onTheme?.();
            again((x) => x + 1);
          }}
        >
          {isDark() ? 'Thème clair' : 'Thème sombre'}
        </button>
      </header>
      <main class="page">{children}</main>
    </>
  );
}

const Row = ({
  title,
  subtitle,
  badge,
  onClick,
}: {
  title: string;
  subtitle: string;
  badge?: string;
  onClick: () => void;
}) => (
  <button class="lien" onClick={onClick}>
    <b>{title}</b>
    <span class="soft">{subtitle}</span>
    {badge ? <span class="etiq">{badge}</span> : null}
  </button>
);

/** Un souci dit ce qui ne va pas, et ce qu'on peut faire. */
const Problem = ({ trouble, retry, forge }: { trouble: Trouble; retry?: () => void; forge?: string }) => (
  <div class="souci" role="alert">
    <p>{trouble.message}</p>
    {retry ? (
      <div class="puces">
        <button class="btn" onClick={retry}>
          Réessayer
        </button>
        {trouble.kind === 'jeton' && forge ? (
          <button class="btn" onClick={() => go('connexion', forge)}>
            {accountOf(forge)?.connected ? 'Changer de jeton' : 'Se connecter'}
          </button>
        ) : null}
      </div>
    ) : null}
  </div>
);

/** Une liste lue chez une forge, page après page. */
function Pages<T>({
  id,
  forge,
  read,
  none,
  children,
}: {
  id: string;
  forge: string;
  read: (page: number, signal: AbortSignal) => Promise<{ items: T[]; more: boolean }>;
  none: string;
  children: (item: T) => ComponentChildren;
}) {
  const [items, setItems] = useState<T[]>([]);
  const [page, setPage] = useState({ index: 1, attempt: 0 });
  const [state, setState] = useState<'lecture' | 'suite' | 'fin' | Trouble>('lecture');

  useTask(
    async (signal) => {
      setState('lecture');

      try {
        const loaded = await read(page.index, signal);

        if (signal.aborted) return;
        setItems((old) => (page.index === 1 ? loaded.items : [...old, ...loaded.items]));
        setState(loaded.more ? 'suite' : 'fin');
      } catch (error) {
        if (!signal.aborted) setState(asTrouble(error));
      }
    },
    [id, page],
  );

  return (
    <div class="liens">
      {items.map(children)}
      <PageState forge={forge} state={state} setPage={setPage} page={page} items={items} none={none} />
    </div>
  );
}

interface PageStateProps {
  forge: string;
  state: Trouble | 'lecture' | 'suite' | 'fin';
  setPage: (value: { index: number; attempt: number }) => void;
  page: { index: number; attempt: number };
  items: unknown[];
  none: string;
}

function PageState({ forge, state, setPage, page, items, none }: PageStateProps) {
  return state === 'lecture' ? (
    <p class="soft" role="status">
      {`Lecture sur ${accountOf(forge) ? nameOf(accountOf(forge)!.instance) : forge}…`}
    </p>
  ) : state === 'suite' ? (
    <button class="btn" onClick={() => setPage({ index: page.index + 1, attempt: 0 })}>
      Voir la suite
    </button>
  ) : state === 'fin' ? (
    items.length ? null : (
      <p class="soft">{none}</p>
    )
  ) : (
    <Problem trouble={state} forge={forge} retry={() => setPage({ ...page, attempt: page.attempt + 1 })} />
  );
}

// ---------------------------------------------------------------- Ce dossier
const COPY = ' copie de travail';

/** Un nom collé tel quel, avec `origin/`, ou quelques mots : « page proposition » trouve `agent/1315-page-proposition`. */
const matches = (branch: FolderBranch, text: string) => {
  const name = plain(`${branch.name} ${branch.subject ?? ''}`);

  return plain(text)
    .replace(REFERENCE_PREFIX, '')
    .split(WORD_SEPARATOR)
    .filter((part) => part && part !== 'origin')
    .every((part) => name.includes(part));
};

const bare = (text: string) => text.trim().replace(REFERENCE_PREFIX, '').replace(ORIGIN_PREFIX, '');

/** Les choix proposés pour ce qui est tapé : valeur, libellé et précision. */
function branchRows(
  branches: FolderBranch[],
  text: string | undefined,
  copy?: string,
): [string, string, string][] {
  const sorted = [...branches].sort((first, second) => second.at.localeCompare(first.at));

  const hits = sorted
    .filter((branch) => !text || matches(branch, text))
    .sort(
      (first, second) =>
        Number(bare(second.name) === bare(text ?? '')) - Number(bare(first.name) === bare(text ?? '')),
    );

  return [
    ...(copy && (!text || plain(copy).includes(plain(text)))
      ? [[COPY, copy, 'vos fichiers, tels qu’ils sont'] as [string, string, string]]
      : []),
    ...hits.map((branch): [string, string, string] => [
      branch.name,
      `${branch.name}${branch.current ? ' (en cours)' : ''}`,
      `${ago(branch.at)}${branch.subject ? `, ${branch.subject}` : ''}`,
    ]),
  ];
}

interface BranchPickerProps {
  id: string;
  title: string;
  branches: FolderBranch[];
  value: string;
  onPick: (value: string) => void;
  copy?: string;
}

/** Choisir une branche : les plus récentes d'abord, à filtrer ou à coller. */
function BranchPicker({ id, title, branches, value, onPick, copy }: BranchPickerProps) {
  const [text, setText] = useState<string>();
  const input = useRef<HTMLInputElement>(null);

  const choose = (value: string) => {
    onPick(value);
    setText(undefined);
    input.current?.blur();
  };

  const type = (text: string, pasted: boolean) => {
    const exact = branches.find((branch) => bare(branch.name) === bare(text));

    if (pasted && exact) choose(exact.name);
    else setText(text);
  };

  const open = text !== undefined;

  const rows = branchRows(branches, text, copy);

  return (
    <div
      class="champ choix-branche"
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setText(undefined);
      }}
    >
      <label for={id}>{title}</label>
      <BranchInput
        input={input}
        id={id}
        open={open}
        text={text}
        value={value}
        copy={copy}
        setText={setText}
        type={type}
        rows={rows}
        choose={choose}
      />
      <BranchChoices open={open} id={id} rows={rows} value={value} choose={choose} />
    </div>
  );
}

interface BranchInputProps {
  input: RefObject<HTMLInputElement>;
  id: string;
  open: boolean;
  text: string | undefined;
  value: string;
  copy: string | undefined;
  setText: (value: string | undefined) => void;
  type: (text: string, pasted: boolean) => void;
  rows: [string, string, string][];
  choose: (value: string) => void;
}

function BranchInput({ input, id, open, text, value, copy, setText, type, rows, choose }: BranchInputProps) {
  return (
    <input
      ref={input}
      id={id}
      type="search"
      autocomplete="off"
      autocapitalize="off"
      spellcheck={false}
      role="combobox"
      aria-expanded={open}
      aria-controls={`${id}-liste`}
      placeholder="Chercher ou coller un nom"
      value={text ?? (value === COPY ? copy : value)}
      onFocus={() => setText('')}
      onInput={(event) =>
        type(event.currentTarget.value, (event as InputEvent).inputType === 'insertFromPaste')
      }
      onKeyDown={(event) => {
        if (event.key === 'Enter' && rows[0]) choose(rows[0][0]);
        else if (event.key === 'Escape') {
          setText(undefined);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

interface BranchChoicesProps {
  open: boolean;
  id: string;
  rows: [string, string, string][];
  value: string;
  choose: (value: string) => void;
}

function BranchChoices({ open, id, rows, value, choose }: BranchChoicesProps) {
  return open ? (
    <div class="liens liste-branches" id={`${id}-liste`}>
      {rows.slice(0, MOST_ROWS).map(([otherValue, name, subtitle]) => (
        <button
          key={otherValue}
          class={`lien${otherValue === value ? ' ici' : ''}`}
          onClick={() => choose(otherValue)}
        >
          <b>{name}</b>
          <span class="soft">{subtitle}</span>
        </button>
      ))}
      {rows.length ? null : (
        <p class="soft">Aucune branche de ce nom. Si elle vient d’être poussée, lancez « git fetch ».</p>
      )}
    </div>
  ) : null;
}

/** Le dossier ouvert, et les deux branches choisies pour les comparer. */
function useFolder() {
  const [folder, setF] = useState<Folder | Trouble>();
  const [base, setBase] = useState('');
  const [head, setHead] = useState(COPY);
  const [attempt, setAttempt] = useState(0);

  useTask(
    async (signal) => {
      try {
        const folder = await host.folder!();

        if (signal.aborted) return;
        setF(folder);
        setBase(folder.base ?? folder.branches[0]?.name ?? '');
      } catch (error) {
        if (!signal.aborted) setF(asTrouble(error));
      }
    },
    [attempt],
  );

  // La branche a pu changer pendant qu'on regardait ailleurs.
  useEffect(() => {
    const again = () => {
      if (!document.hidden) void host.folder!().then(setF, () => {});
    };

    document.addEventListener('visibilitychange', again);

    return () => document.removeEventListener('visibilitychange', again);
  }, []);

  return { folder, base, setBase, head, setHead, retry: () => setAttempt(attempt + 1) };
}

function FolderHome() {
  const { folder, base, setBase, head, setHead, retry } = useFolder();

  if (!folder)
    return (
      <Frame>
        <p class="soft" role="status">
          Lecture du dossier…
        </p>
      </Frame>
    );
  if (folder instanceof Error)
    return (
      <Frame>
        <Problem trouble={folder} retry={retry} />
      </Frame>
    );
  const same = head === base;

  return (
    <Frame>
      <h1>{folder.name}</h1>
      <p class="lead">{folder.root}</p>
      <RequestPanel folder={folder} />
      <ComparePanel folder={folder} head={head} setHead={setHead} base={base} setBase={setBase} same={same} />
      <ForgePanel remote={folder.remote} />
    </Frame>
  );
}

function RequestPanel({ folder }: { folder: Folder }) {
  return (
    <section class="pan bloc-accueil">
      <h2>{folder.request.kind === 'branche' ? 'Ce qui change en ce moment' : 'Le dépôt'}</h2>
      <p class="soft">{`${folder.why[0].toUpperCase()}${folder.why.slice(1)}.`}</p>
      <button
        class="cta"
        onClick={() =>
          folder.request.kind === 'branche' ? go('comparer', folder.request.base) : go('dossier')
        }
      >
        {folder.request.kind === 'branche' ? 'Voir les changements' : 'Voir l’architecture'}
        <Icon name="next" />
      </button>
      {folder.request.kind === 'branche' ? (
        <button class="btn" onClick={() => go('dossier')}>
          <Icon name="classes" />
          Voir tout le dépôt
        </button>
      ) : null}
    </section>
  );
}

interface ComparePanelProps {
  folder: Folder;
  head: string;
  setHead: (value: string) => void;
  base: string;
  setBase: (value: string) => void;
  same: boolean;
}

function ComparePanel({ folder, head, setHead, base, setBase, same }: ComparePanelProps) {
  return folder.branches.length ? (
    <section class="pan bloc-accueil">
      <h2>Comparer deux branches</h2>
      <BranchPicker
        id="tete"
        title="Ce que change la branche"
        branches={folder.branches}
        value={head}
        onPick={setHead}
        copy={`Copie de travail${folder.branch ? `, sur ${folder.branch}` : ''}`}
      />
      <BranchPicker
        id="base"
        title="par rapport à"
        branches={folder.branches}
        value={base}
        onPick={setBase}
      />
      <div class="puces">
        <button
          class="cta"
          disabled={same || !base}
          onClick={() => (head === COPY ? go('comparer', base) : go('comparer', base, head))}
        >
          Comparer
        </button>
        {head !== COPY ? (
          <button class="btn" onClick={() => go('dossier', head)}>{`Voir seulement ${head}`}</button>
        ) : null}
      </div>
      {comparisonNote(same)}
    </section>
  ) : null;
}

function comparisonNote(same: boolean): ComponentChild {
  return same ? (
    <p class="soft">Choisissez deux branches différentes.</p>
  ) : (
    <p class="soft">La comparaison part de leur ancêtre commun. Votre copie de travail n’est pas modifiée.</p>
  );
}

function ForgePanel({ remote }: { remote: Address | undefined }) {
  const account = remote && accountOf(remote.forge);

  return (
    <section class="pan bloc-accueil">
      <h2>GitHub et GitLab</h2>
      {account ? (
        <button class="btn" onClick={() => goAddress(remote)}>
          <Icon name="swap" />
          {`${capital(wordsOf(account).request)}s de ${remote.repo}`}
        </button>
      ) : null}
      <button class="btn" onClick={() => go('forge', (account ?? favorite()).instance.id)}>
        <Icon name="search" />
        {account ? 'Un autre dépôt distant' : 'Ouvrir un dépôt distant'}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------- Forges
/** La forge à montrer d'abord : la première où l'on est connecté. */
const favorite = () => host.accounts().find((account) => account.connected) ?? host.accounts()[0];

function ForgeSwitch({ here }: { here?: string }) {
  return (
    <div class="segs" role="group" aria-label="Forge">
      {host.accounts().map(({ instance }) => (
        <button
          key={instance.id}
          class={`seg${instance.id === here ? ' oui' : ''}`}
          aria-pressed={instance.id === here}
          onClick={() => go('forge', instance.id)}
        >
          {nameOf(instance)}
        </button>
      ))}
      <button class={`seg${here ? '' : ' oui'}`} aria-pressed={!here} onClick={() => go('ajouter')}>
        Auto-hébergé…
      </button>
    </div>
  );
}

const SELF_HOSTED = providers.filter((provider) => provider.selfHosted);

/** Ajouter une instance installée ailleurs : son adresse d'abord, le jeton ensuite. */
function AddForge({ typed }: { typed: string | undefined }) {
  const [kind, setKind] = useState<ForgeKind>(SELF_HOSTED[0].kind);
  const [text, setText] = useState(typed ?? '');
  const [problem, setProblem] = useState<Trouble>();

  const add = async () => {
    try {
      const instance = instanceAt(kind, text);

      await host.add(instance);
      go('connexion', instance.id);
    } catch (error) {
      setProblem(asTrouble(error));
    }
  };

  return (
    <Frame back={['', 'Accueil']}>
      <h1>{`Ajouter un ${providerOf(kind).name} auto-hébergé`}</h1>
      <ForgeSwitch />
      {SELF_HOSTED.length > 1 ? (
        <StateSwitch
          states={SELF_HOSTED.map(({ kind, name }) => ({ id: kind, label: name }))}
          state={kind}
          setState={(value) => setKind(value as ForgeKind)}
        />
      ) : null}
      <AddressField text={text} setText={setText} add={add} />
      {problem ? <Problem trouble={problem} /> : null}
      <button class="cta" disabled={!text.trim()} onClick={add}>
        Continuer
      </button>
      <p class="soft">{`C’est ${host.here} qui s’y connecte, par votre réseau ou votre VPN.`}</p>
    </Frame>
  );
}

function AddressField({
  text,
  setText,
  add,
}: {
  text: string;
  setText: (value: string) => void;
  add: () => Promise<void>;
}) {
  return (
    <div class="champ">
      <label for="adresse">Son adresse</label>
      <input
        id="adresse"
        type="url"
        autocapitalize="off"
        spellcheck={false}
        placeholder="https://gitlab.mon-entreprise.fr"
        value={text}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void add();
        }}
      />
    </div>
  );
}

/** Le jeton saisi, et sa vérification auprès de la forge. Un jeton refusé n'est pas gardé. */
function useConnection({ instance, connected }: HomeAccount) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Trouble>();
  const input = useRef<HTMLInputElement>(null);

  const connect = async () => {
    const otherText = text.trim();

    if (!otherText || busy) return input.current?.focus();
    if (!isToken(otherText)) return setProblem(new Trouble('Ce texte ne ressemble pas à un jeton.'));
    setBusy(true);

    try {
      await host.setToken(instance.id, otherText);
      setText('');
      toast(`Bonjour ${await host.client(instance.id).user()}`);
      go('forge', instance.id);
    } catch (error) {
      const trouble = asTrouble(error);

      if (!connected || trouble.kind === 'jeton') await host.setToken(instance.id, undefined).catch(() => {});
      setProblem(trouble);
      setBusy(false);
    }
  };

  return { text, setText, busy, problem, input, connect };
}

function Connect({ account }: { account: HomeAccount }) {
  const { instance } = account;
  const { words, token } = providerOf(instance.kind);
  const { text, setText, busy, problem, input, connect } = useConnection(account);
  const name = nameOf(instance);

  return (
    <Frame back={[hashOf('forge', instance.id), name]}>
      <h1>{`Connecter ${name}`}</h1>
      <p class="lead">{`archlens lit vos dépôts et vos ${words.request}s. Il n’y écrit rien.`}</p>
      <TokenSteps
        hint={token.hint}
        input={input}
        text={text}
        setText={setText}
        connect={connect}
        instance={instance}
      />
      {instance.url.startsWith('http:') ? (
        <p class="soft">Cette adresse est en http : le jeton circulera en clair sur le réseau.</p>
      ) : null}
      {problem ? <Problem trouble={problem} /> : null}
      <button class="cta" disabled={busy} onClick={connect}>
        Se connecter
      </button>
      <p class="soft">{host.tokenNote}</p>
    </Frame>
  );
}

interface TokenStepsProps {
  hint: string;
  input: RefObject<HTMLInputElement>;
  text: string;
  setText: (value: string) => void;
  connect: () => Promise<void>;
  instance: Instance;
}

function TokenSteps({ hint, input, text, setText, connect, instance }: TokenStepsProps) {
  return (
    <ol class="etapes">
      <TokenHelp instance={instance} />
      <li>
        <div class="champ">
          <label for="jeton">Collez-le ici</label>
          <input
            ref={input}
            id="jeton"
            type="password"
            autocomplete="off"
            placeholder={hint}
            value={text}
            onInput={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void connect();
            }}
          />
        </div>
      </li>
    </ol>
  );
}

function TokenHelp({ instance }: { instance: Instance }) {
  const { name, token } = providerOf(instance.kind);

  return (
    <li>
      <div>
        <p>
          {`Créez un jeton limité à la lecture. ${name} s’ouvre avec les bons droits déjà choisis ; ${token.steps}.`}
        </p>
        <p>
          <a
            class="lienb"
            target={host.folder ? '_blank' : undefined}
            rel="noopener"
            href={token.page(instance.url)}
          >
            {`Créer le jeton sur ${nameOf(instance)}`}
            <Icon name="out" size={16} />
          </a>
        </p>
      </div>
    </li>
  );
}

function Repos({ account }: { account: HomeAccount }) {
  const [text, setText] = useState('');
  const [recents, setRecents] = useState<Recent[]>([]);
  const { instance, connected } = account;
  const address = parseAddress(text, instances(), instance);
  const unknown = address ? undefined : guessInstance(text);

  useTask(async (signal) => {
    const items = (await host.recents?.().catch(() => [])) ?? [];

    if (!signal.aborted) setRecents(items);
  }, []);

  const open = () => {
    if (address) goAddress(address);
    else if (unknown) go('ajouter', unknown.url);
    else if (!connected) toast('Écrivez propriétaire/dépôt, ou collez une adresse');
  };

  const shown = (repo: Repo) => !text || !!address || plain(repo.path).includes(plain(text));

  return (
    <Frame back={host.folder ? ['', 'Accueil'] : undefined}>
      <h1>{connected ? 'Vos dépôts' : `Voir une ${wordsOf(account).request} par son architecture`}</h1>
      {connected ? null : (
        <p class="lead">
          Ce qu’elle change dans les modules, les échanges et les classes, plutôt que ligne à ligne.
        </p>
      )}
      <ForgeSwitch here={instance.id} />
      <ConnectButton account={account} />
      <RepoSearch account={account} text={text} setText={setText} open={open} />
      {address || unknown ? (
        <button class="cta" onClick={open}>
          {address ? 'Ouvrir' : `Ajouter ${unknown!.id}`}
        </button>
      ) : null}
      <RecentReviews recents={recents} />
      <RepoList account={account} shown={shown} />
      <SignOut account={account} />
    </Frame>
  );
}

function ConnectButton({ account: { instance, connected } }: { account: HomeAccount }) {
  return connected ? null : (
    <button class="cta" onClick={() => go('connexion', instance.id)}>
      {`Connecter ${nameOf(instance)}`}
    </button>
  );
}

interface RepoSearchProps {
  account: HomeAccount;
  text: string;
  setText: (value: string) => void;
  open: () => void;
}

function RepoSearch({ account, text, setText, open }: RepoSearchProps) {
  const { connected } = account;

  return (
    <div class="champ">
      <label for="recherche">
        {connected ? `Dépôt ou ${wordsOf(account).request}` : 'Ou ouvrir un dépôt public'}
      </label>
      <input
        id="recherche"
        type="search"
        enterkeyhint="go"
        autocapitalize="off"
        spellcheck={false}
        placeholder={connected ? 'Filtrer, ou coller une adresse' : 'propriétaire/dépôt, ou une adresse'}
        value={text}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') open();
        }}
      />
    </div>
  );
}

function RecentReviews({ recents }: { recents: Recent[] }) {
  // Une revue dont la forge a été retirée ne peut plus être rouverte d'ici.
  const known = recents.filter((recent) => accountOf(recent.forge)).slice(0, MOST_RECENTS);

  return known.length ? (
    <section class="liens">
      <h2>Revues récentes</h2>
      {known.map((recent) => (
        <Row
          key={`${recent.forge} ${recent.repo}#${recent.number}`}
          title={recent.title}
          subtitle={`${recent.repo}${recent.number ? ` ${wordsOf(accountOf(recent.forge)!).mark}${recent.number}` : ''}, ${ago(recent.at)}`}
          onClick={() => (recent.number ? goAddress(recent) : go('lire', recent.forge, recent.repo))}
        />
      ))}
    </section>
  ) : null;
}

function RepoList({ account, shown }: { account: HomeAccount; shown: (repo: Repo) => boolean }) {
  const forge = account.instance.id;

  return account.connected ? (
    <>
      <h2>Dépôts</h2>
      <Pages<Repo>
        id="depots"
        forge={forge}
        read={(page, signal) => host.client(forge).repos(page, signal)}
        none="Ce jeton ne donne accès à aucun dépôt."
      >
        {(repo) =>
          shown(repo) ? (
            <Row
              key={repo.path}
              title={repo.path}
              subtitle={[repo.language, repo.at && ago(repo.at)].filter(Boolean).join(', ')}
              badge={repo.private ? 'privé' : undefined}
              onClick={() => go('depot', forge, repo.path)}
            />
          ) : null
        }
      </Pages>
    </>
  ) : null;
}

function SignOut({ account: { instance, typed, added } }: { account: HomeAccount }) {
  return (
    <>
      {typed ? (
        <button
          class="btn"
          onClick={async () => {
            await host.setToken(instance.id, undefined);
            paint();
          }}
        >
          {host.recents ? 'Se déconnecter et oublier ses revues' : 'Se déconnecter'}
        </button>
      ) : null}
      {added ? (
        <button
          class="btn"
          onClick={async () => {
            await host.remove(instance.id);
            go('forge', favorite().instance.id);
          }}
        >
          {`Retirer ${nameOf(instance)}`}
        </button>
      ) : null}
    </>
  );
}

function Requests({ account, repo }: { account: HomeAccount; repo: string }) {
  const { words, states } = providerOf(account.instance.kind);
  const [state, setState] = useState(states[0].id);
  const forge = account.instance.id;

  return (
    <Frame back={[hashOf('forge', forge), nameOf(account.instance)]}>
      <h1>{repo.split('/').at(-1)}</h1>
      <p class="lead">{repo}</p>
      <button class="btn" onClick={() => go('lire', forge, repo)}>
        <Icon name="classes" />
        Voir l’architecture du dépôt
      </button>
      <h2>{`${capital(words.request)}s`}</h2>
      <StateSwitch states={states} state={state} setState={setState} />
      <Pages<ChangeRequest>
        key={state}
        id={`${repo}${state}`}
        forge={forge}
        read={(page, signal) => host.client(forge).requests(repo, state, page, signal)}
        none={states.find(({ id }) => id === state)!.none}
      >
        {(request) => (
          <Row
            key={request.number}
            title={request.title}
            subtitle={`${words.mark}${request.number} de ${request.author ?? 'compte supprimé'}, ${request.from} → ${request.to}, ${ago(request.at)}`}
            badge={request.draft ? 'brouillon' : request.merged ? 'fusionnée' : undefined}
            onClick={() => goAddress({ forge, repo, number: request.number })}
          />
        )}
      </Pages>
    </Frame>
  );
}

function StateSwitch({
  states,
  state,
  setState,
}: {
  states: readonly { id: string; label: string }[];
  state: string;
  setState: (value: string) => void;
}) {
  return (
    <div class="segs" role="group" aria-label="État">
      {states.map(({ id, label }) => (
        <button
          key={id}
          class={`seg${id === state ? ' oui' : ''}`}
          aria-pressed={id === state}
          onClick={() => setState(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Analyse en cours
interface RunProps {
  request: Request;
  title: string;
  lead: string;
  back: [string, string];
}

/** Lance l'analyse demandée et suit son avancement ; la page s'ouvre quand elle est prête. */
function useOpening(request: Request, title: string) {
  const [at, setAt] = useState<Step>({ step: request.kind === 'distant' ? 0 : 2 });
  const [name, setName] = useState(title);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState<{ trouble: Trouble; kept?: { at: number; url: string } }>();

  useTask(
    async (signal) => {
      setFailed(undefined);

      try {
        const url = await host.open(
          request,
          (progress) => {
            if (signal.aborted) return;
            if (progress.title) setName(progress.title);
            setAt(progress);
          },
          signal,
        );

        if (!signal.aborted) location.replace(url);
      } catch (error) {
        if (!signal.aborted) {
          const kept = await host.kept?.(request).catch(() => undefined);

          if (!signal.aborted) setFailed({ trouble: asTrouble(error), kept });
        }
      }
    },
    [attempt],
  );

  return { at, name, failed, attempt, setAttempt };
}

function Run({ request, title, lead, back }: RunProps) {
  const far = request.kind === 'distant';

  const steps = far
    ? [
        request.number ? `Lire la ${wordsOf(accountOf(request.forge)!).request}` : 'Lire le dépôt',
        'Télécharger le code',
        'Analyser l’architecture',
      ]
    : ['Analyser l’architecture'];

  const { at, name, failed, attempt, setAttempt } = useOpening(request, title);

  const detail = at.bytes
    ? `${(at.bytes / MEGABYTE).toFixed(1).replace('.', ',')} Mo`
    : at.detail?.split(' : ').pop();

  const here = far ? at.step : 0;

  return (
    <Frame back={back}>
      <h1>{name}</h1>
      <p class="lead">{lead}</p>
      <Progress
        forge={far ? request.forge : undefined}
        failed={failed}
        setAttempt={setAttempt}
        attempt={attempt}
        steps={steps}
        here={here}
        detail={detail}
      />
    </Frame>
  );
}

interface ProgressProps {
  forge: string | undefined;
  failed: { trouble: Trouble; kept?: { at: number; url: string } } | undefined;
  setAttempt: (value: number) => void;
  attempt: number;
  steps: string[];
  here: number;
  detail: string | undefined;
}

function Progress({ forge, failed, setAttempt, attempt, steps, here, detail }: ProgressProps) {
  return failed ? (
    <>
      <Problem trouble={failed.trouble} forge={forge} retry={() => setAttempt(attempt + 1)} />
      {failed.kept ? (
        <button
          class="btn"
          onClick={() => location.replace(failed.kept!.url)}
        >{`Ouvrir la version gardée ${ago(failed.kept.at)}`}</button>
      ) : null}
    </>
  ) : (
    <>
      <ol class="suivi">
        {steps.map((step, state) => (
          <li key={step} class={state < here ? 'fait' : state === here ? 'ici' : ''}>
            {state < here ? <Icon name="ok" size={22} /> : <span class="rond" />}
            {step}
            {state === here ? <span class="nb">{detail}</span> : null}
          </li>
        ))}
      </ol>
      <p class="soft">{`Le calcul se fait sur ${host.here}. Le code n’est envoyé nulle part.`}</p>
    </>
  );
}

/** Les morceaux de l'adresse ; un morceau mal écrit compte pour vide. */
function hashParts(): string[] {
  return location.hash
    .slice(1)
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return '';
      }
    });
}

/** L'écran demandé quand un dossier est ouvert sur cette machine. */
function folderScreen(name: string, first: string, second: string) {
  const home: [string, string] = ['', 'Accueil'];

  if (name === 'comparer' && first)
    return (
      <Run
        request={second ? { kind: 'branche', base: first, head: second } : { kind: 'branche', base: first }}
        title={second || 'Copie de travail'}
        lead={first === 'HEAD' ? 'comparée au dernier commit' : `par rapport à ${first}`}
        back={home}
      />
    );
  if (name === 'dossier')
    return (
      <Run
        request={first ? { kind: 'depot', ref: first } : { kind: 'depot' }}
        title="Architecture du dépôt"
        lead={first || 'Copie de travail'}
        back={home}
      />
    );

  return <FolderHome />;
}

/** Un écran qui lit une forge : ses dépôts, ses demandes de fusion, ou l'analyse de l'une d'elles. */
function forgeScreen(
  name: string,
  account: HomeAccount,
  repo: string | undefined,
  number: string | undefined,
) {
  const { request, mark } = wordsOf(account);
  const forge = account.instance.id;

  if (name === 'forge') return <Repos key={forge} account={account} />;
  if (name === 'connexion') return <Connect account={account} />;
  if (!repo) return undefined;
  const back: [string, string] = [hashOf('depot', forge, repo), repo.split('/').at(-1)!];

  if (name === 'depot') return <Requests key={`${forge} ${repo}`} account={account} repo={repo} />;
  if (name === 'revue' && POSITIVE_INTEGER.test(number ?? ''))
    return (
      <Run
        request={{ kind: 'distant', forge, repo, number: Number(number) }}
        title={`${capital(request)} ${mark}${number}`}
        lead={repo}
        back={back}
      />
    );
  if (name === 'lire')
    return <Run request={{ kind: 'distant', forge, repo }} title={back[1]} lead={repo} back={back} />;

  return undefined;
}

function Screen() {
  const [name, first, second, third] = hashParts();
  const account = accountOf(first);

  if (name === 'ajouter') return <AddForge typed={first} />;
  const screen = account && forgeScreen(name, account, second, third);

  if (screen) return screen;
  if (host.folder) return folderScreen(name, first, second);

  return <Repos account={favorite()} />;
}

/** Une adresse partagée depuis une autre app : l'écran qui lui correspond. */
function sharedScreen(text: string): string {
  const address = parseAddress(text, instances());

  if (address)
    return address.number
      ? hashOf('revue', address.forge, address.repo, address.number)
      : hashOf('depot', address.forge, address.repo);
  const unknown = guessInstance(text);

  if (unknown) return hashOf('ajouter', unknown.url);
  toast('Aucune adresse GitHub ou GitLab dans ce texte');

  return '';
}

function paint(): void {
  const [name, text] = hashParts();

  if (name === 'ouvrir') {
    history.replaceState(null, '', `#${sharedScreen(text ?? '')}`);
  } else if (name === 'memoire') {
    history.replaceState(null, '', '#');
    toast('Mémoire insuffisante pour ce dépôt');
  }

  scrollTo(0, 0);
  render(<Screen key={location.hash} />, document.getElementById('app')!);
}

export function startHome(otherHost: HomeHost): void {
  host = otherHost;
  installTypo();
  addEventListener('hashchange', paint);
  paint();
}
