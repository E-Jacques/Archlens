// L'accueil, commun au téléphone et à l'application locale : choisir quoi regarder, puis suivre l'analyse.
import { render, type ComponentChild, type ComponentChildren, type RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { parseTarget, Trouble, type GitHub, type Pull, type Repo } from '@archlens/github/client.ts';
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
const TOKEN = /^[\w-]+$/;
const POSITIVE_INTEGER = /^[1-9]\d*$/;

export interface Recent {
  title: string;
  repo: string;
  number?: number;
  at: number;
}
/** Ce que chaque appli fournit à l'accueil. */
export interface HomeHost {
  gitHub: GitHub;
  /** « ce téléphone » ou « cet ordinateur ». */
  here: string;
  connected(): boolean;
  /** Vrai si le jeton a été saisi ici, et peut donc être oublié ici. */
  canDisconnect(): boolean;
  connect(token: string): Promise<void>;
  disconnect(): Promise<void>;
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

const go = (...to: (string | number)[]) => {
  location.hash = to.map((segment) => encodeURIComponent(segment)).join('/');
};

const goTarget = (target: { repo: string; number?: number }) => {
  const [owner, name] = target.repo.split('/');

  if (target.number) go('revue', owner, name, target.number);
  else go('depot', owner, name);
};

const goRepo = (screen: string, repo: string) => go(screen, ...repo.split('/'));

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
const Problem = ({ trouble, retry }: { trouble: Trouble; retry?: () => void }) => (
  <div class="souci" role="alert">
    <p>{trouble.message}</p>
    {retry ? (
      <div class="puces">
        <button class="btn" onClick={retry}>
          Réessayer
        </button>
        {trouble.kind === 'jeton' ? (
          <button class="btn" onClick={() => go('connexion')}>
            {host.connected() ? 'Changer de jeton' : 'Se connecter'}
          </button>
        ) : null}
      </div>
    ) : null}
  </div>
);

/** Une liste lue sur GitHub, page après page. */
function Pages<T>({
  id,
  read,
  none,
  children,
}: {
  id: string;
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
      <PageState state={state} setPage={setPage} page={page} items={items} none={none} />
    </div>
  );
}

interface PageStateProps {
  state: Trouble | 'lecture' | 'suite' | 'fin';
  setPage: (value: { index: number; attempt: number }) => void;
  page: { index: number; attempt: number };
  items: unknown[];
  none: string;
}

function PageState({ state, setPage, page, items, none }: PageStateProps) {
  return state === 'lecture' ? (
    <p class="soft" role="status">
      Lecture sur GitHub…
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
    <Problem trouble={state} retry={() => setPage({ ...page, attempt: page.attempt + 1 })} />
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
      <GitHubPanel folder={folder} />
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

function GitHubPanel({ folder }: { folder: Folder }) {
  return (
    <section class="pan bloc-accueil">
      <h2>GitHub</h2>
      {folder.gitHub ? (
        <button class="btn" onClick={() => goRepo('depot', folder.gitHub!)}>
          <Icon name="swap" />
          {`Pull requests de ${folder.gitHub}`}
        </button>
      ) : null}
      <button class="btn" onClick={() => go('github')}>
        <Icon name="search" />
        {folder.gitHub ? 'Un autre dépôt GitHub' : 'Ouvrir un dépôt GitHub'}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------- GitHub
function Connect() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Trouble>();
  const input = useRef<HTMLInputElement>(null);

  const connect = async () => {
    const otherText = text.trim();

    if (!otherText || busy) return input.current?.focus();
    if (!TOKEN.test(otherText))
      return setProblem(new Trouble('Ce texte ne ressemble pas à un jeton GitHub.'));
    setBusy(true);
    const had = host.connected();

    try {
      await host.connect(otherText);
      setText('');
      const me = await host.gitHub.user();

      toast(`Bonjour ${me.login}`);
      location.hash = host.folder ? 'github' : '';
    } catch (error) {
      const trouble = asTrouble(error);

      if (!had || trouble.kind === 'jeton') await host.disconnect().catch(() => {});
      setProblem(trouble);
      setBusy(false);
    }
  };

  return (
    <Frame back={[host.folder ? 'github' : '', 'GitHub']}>
      <h1>Connecter GitHub</h1>
      <p class="lead">archlens lit vos dépôts et vos pull requests. Il n’y écrit rien.</p>
      <TokenSteps input={input} text={text} setText={setText} connect={connect} />
      {problem ? <Problem trouble={problem} /> : null}
      <button class="cta" disabled={busy} onClick={connect}>
        Se connecter
      </button>
      <p class="soft">{host.tokenNote}</p>
    </Frame>
  );
}

interface TokenStepsProps {
  input: RefObject<HTMLInputElement>;
  text: string;
  setText: (value: string) => void;
  connect: () => Promise<void>;
}

function TokenSteps({ input, text, setText, connect }: TokenStepsProps) {
  return (
    <ol class="etapes">
      <TokenHelp />
      <li>
        <div class="champ">
          <label for="jeton">Collez-le ici</label>
          <input
            ref={input}
            id="jeton"
            type="password"
            autocomplete="off"
            placeholder="github_pat_…"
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

function TokenHelp() {
  return (
    <li>
      <div>
        <p>
          Créez un jeton limité à la lecture. GitHub s’ouvre avec les bons droits déjà choisis ; il reste à
          indiquer les dépôts.
        </p>
        <p>
          <a
            class="lienb"
            target={host.folder ? '_blank' : undefined}
            rel="noopener"
            href="https://github.com/settings/personal-access-tokens/new?name=archlens&description=Lecture%20des%20d%C3%A9p%C3%B4ts%20et%20des%20pull%20requests&expires_in=90&contents=read&pull_requests=read"
          >
            Créer le jeton sur GitHub
            <Icon name="out" size={16} />
          </a>
        </p>
      </div>
    </li>
  );
}

function Repos() {
  const [text, setText] = useState('');
  const [recents, setRecents] = useState<Recent[]>([]);
  const token = host.connected();
  const target = parseTarget(text);

  useTask(async (signal) => {
    const items = (await host.recents?.().catch(() => [])) ?? [];

    if (!signal.aborted) setRecents(items);
  }, []);

  const open = () => {
    if (target) goTarget(target);
    else if (!token) toast('Écrivez propriétaire/dépôt, ou collez une adresse GitHub');
  };

  const shown = (repo: Repo) => !text || !!target || plain(repo.full_name).includes(plain(text));

  return (
    <Frame back={host.folder ? ['', 'Accueil'] : undefined}>
      <h1>{token ? 'Vos dépôts' : 'Voir une pull request par son architecture'}</h1>
      <ReposLead token={token} />
      <RepoSearch token={token} text={text} setText={setText} open={open} />
      {target ? (
        <button class="cta" onClick={open}>
          Ouvrir
        </button>
      ) : null}
      <RecentReviews recents={recents} />
      <RepoList token={token} shown={shown} />
      <SignOut />
    </Frame>
  );
}

function ReposLead({ token }: { token: boolean }) {
  return token ? null : (
    <>
      <p class="lead">
        Ce qu’elle change dans les modules, les échanges et les classes, plutôt que ligne à ligne.
      </p>
      <button class="cta" onClick={() => go('connexion')}>
        Connecter GitHub
      </button>
    </>
  );
}

interface RepoSearchProps {
  token: boolean;
  text: string;
  setText: (value: string) => void;
  open: () => void;
}

function RepoSearch({ token, text, setText, open }: RepoSearchProps) {
  return (
    <div class="champ">
      <label for="recherche">{token ? 'Dépôt ou pull request' : 'Ou ouvrir un dépôt public'}</label>
      <input
        id="recherche"
        type="search"
        enterkeyhint="go"
        autocapitalize="off"
        spellcheck={false}
        placeholder={token ? 'Filtrer, ou coller une adresse' : 'propriétaire/dépôt, ou une adresse'}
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
  return recents.length ? (
    <section class="liens">
      <h2>Revues récentes</h2>
      {recents.slice(0, MOST_RECENTS).map((recent) => (
        <Row
          key={`${recent.repo}#${recent.number}`}
          title={recent.title}
          subtitle={`${recent.repo}${recent.number ? ` #${recent.number}` : ''}, ${ago(recent.at)}`}
          onClick={() => (recent.number ? goTarget(recent) : goRepo('lire', recent.repo))}
        />
      ))}
    </section>
  ) : null;
}

function RepoList({ token, shown }: { token: boolean; shown: (repo: Repo) => boolean }) {
  return token ? (
    <>
      <h2>Dépôts</h2>
      <Pages<Repo>
        id="depots"
        read={(progress, signal) => host.gitHub.repos(progress, signal)}
        none="Ce jeton ne donne accès à aucun dépôt."
      >
        {(repo) =>
          shown(repo) ? (
            <Row
              key={repo.full_name}
              title={repo.full_name}
              subtitle={[repo.language, repo.pushed_at && ago(repo.pushed_at)].filter(Boolean).join(', ')}
              badge={repo.private ? 'privé' : undefined}
              onClick={() => goRepo('depot', repo.full_name)}
            />
          ) : null
        }
      </Pages>
    </>
  ) : null;
}

function SignOut() {
  return host.canDisconnect() ? (
    <button
      class="btn"
      onClick={async () => {
        await host.disconnect();
        paint();
      }}
    >
      {host.recents ? 'Se déconnecter et oublier les revues' : 'Se déconnecter'}
    </button>
  ) : null;
}

function Pulls({ repo }: { repo: string }) {
  const [state, setState] = useState<'open' | 'closed'>('open');

  return (
    <Frame back={host.folder ? ['github', 'GitHub'] : ['', 'Dépôts']}>
      <h1>{repo.split('/')[1]}</h1>
      <p class="lead">{repo}</p>
      <button class="btn" onClick={() => goRepo('lire', repo)}>
        <Icon name="classes" />
        Voir l’architecture du dépôt
      </button>
      <h2>Pull requests</h2>
      <StateSwitch state={state} setState={setState} />
      <Pages<Pull>
        key={state}
        id={`${repo}${state}`}
        read={(progress, signal) => host.gitHub.pulls(repo, state, progress, signal)}
        none={state === 'open' ? 'Aucune pull request ouverte.' : 'Aucune pull request fermée.'}
      >
        {(pull) => (
          <Row
            key={pull.number}
            title={pull.title}
            subtitle={`#${pull.number} de ${pull.user?.login ?? 'compte supprimé'}, ${pull.head.ref} → ${pull.base.ref}, ${ago(pull.updated_at)}`}
            badge={pull.draft ? 'brouillon' : pull.merged_at ? 'fusionnée' : undefined}
            onClick={() => goTarget({ repo, number: pull.number })}
          />
        )}
      </Pages>
    </Frame>
  );
}

function StateSwitch({
  state,
  setState,
}: {
  state: 'open' | 'closed';
  setState: (value: 'open' | 'closed') => void;
}) {
  return (
    <div class="segs" role="group" aria-label="État">
      {(
        [
          ['open', 'Ouvertes'],
          ['closed', 'Fermées'],
        ] as const
      ).map(([otherState, label]) => (
        <button
          key={otherState}
          class={`seg${otherState === state ? ' oui' : ''}`}
          aria-pressed={otherState === state}
          onClick={() => setState(otherState)}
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
        request.number ? 'Lire la pull request' : 'Lire le dépôt',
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
  failed: { trouble: Trouble; kept?: { at: number; url: string } } | undefined;
  setAttempt: (value: number) => void;
  attempt: number;
  steps: string[];
  here: number;
  detail: string | undefined;
}

function Progress({ failed, setAttempt, attempt, steps, here, detail }: ProgressProps) {
  return failed ? (
    <>
      <Problem trouble={failed.trouble} retry={() => setAttempt(attempt + 1)} />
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

  if (name === 'github') return <Repos />;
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

function Screen() {
  const [name, first, second, character] = hashParts();

  const repo = `${first}/${second}`;

  if (name === 'connexion') return <Connect />;
  if (name === 'depot' && second) return <Pulls key={repo} repo={repo} />;
  if (name === 'revue' && second && POSITIVE_INTEGER.test(character ?? ''))
    return (
      <Run
        request={{ kind: 'distant', repo, number: Number(character) }}
        title={`Pull request #${character}`}
        lead={repo}
        back={[`depot/${first}/${second}`, second]}
      />
    );
  if (name === 'lire' && second)
    return (
      <Run
        request={{ kind: 'distant', repo }}
        title={second}
        lead={repo}
        back={[`depot/${first}/${second}`, second]}
      />
    );

  if (host.folder) return folderScreen(name, first, second);

  return <Repos />;
}

function paint(): void {
  const [name, text] = location.hash.slice(1).split('/', 2);

  if (name === 'ouvrir') {
    // Une adresse partagée depuis une autre app.
    let target;

    try {
      target = parseTarget(decodeURIComponent(text ?? ''));
    } catch {
      target = undefined;
    }

    history.replaceState(
      null,
      '',
      target ? `#${target.number ? `revue/${target.repo}/${target.number}` : `depot/${target.repo}`}` : '#',
    );

    if (!target) toast('Aucune adresse GitHub dans ce texte');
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
