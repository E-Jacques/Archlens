// Cas d'usage : les points d'entrée d'une application, ses écrans d'abord, ses routes et ses messages ensuite.
import type { SequenceView } from '@archlens/core/review/sequences.ts';
import { placeKey, typeKey } from './remarks.tsx';
import type { ScreenEdgeView, ScreenNodeView, ScreenView, UseView } from '@archlens/core/review/screens.ts';
import { useLayoutEffect } from 'preact/hooks';
import { Icon } from '../lib/icons.tsx';
import { counted, unique } from '../lib/text.ts';
import { board, type Lit } from './board.ts';
import { REVIEW, types, VIEW, type ScreenRow, type Status } from './data.ts';
import { projectName } from './map.ts';
import {
  Link,
  MapScreen,
  Page,
  Part,
  Segmented,
  Sign,
  Some,
  Statistic,
  TONES,
  Where,
  type Kids,
  type Pad,
} from './parts.tsx';
import { appPlan, EVENT, everywhere, linkId, reach, screenPlan, tellers } from './screen-plan.ts';
import { drawSequence, folds, isSplit, Next, Sequences, sides } from './sequences.tsx';
import { go, repaint, ui } from './state.ts';

const DEFAULT_ASPECT = 1.6;
/** L'écran choisi, dans l'adresse : `app:` puis sa clé. */
const APP_PREFIX = 'app:';
const MOST_CASES = { review: 8, all: 60 };

const METHOD_NODE = /^[hm]:(.+)\|([^|]+)$/;

export const hasCases = VIEW.screens.length + VIEW.sequences.length > 0;
const APPS = unique(VIEW.screens.map((screen) => screen.app));
const API = 'api';
/** Au-delà, un chemin choisi se lit mieux seul. */
const BIG = 30;
let look: 'carte' | 'suite' = 'carte';
let alone: boolean | undefined;
/** L'action dont on suit la séquence, quand plusieurs passent par le bloc choisi. */
let told: string | undefined;
const kept = new Map<string, { x: number; y: number; scale: number }>();

/** `scr:<écran>::<bloc>` ou `app:<application>::<écran>` : ce qui est ouvert, puis ce qui est choisi. */
const cut = (file: string): [string, string | undefined] => {
  const index = file.indexOf('::');

  return index < 0 ? [file, undefined] : [file.slice(0, index), file.slice(index + 2)];
};

const openScreen = (key: string, node?: string) => go('sequences', `scr:${key}${node ? `::${node}` : ''}`);
const openApp = (app: string, key?: string) => go('sequences', `app:${app}${key ? `::${key}` : ''}`);

const drawn = (element: HTMLElement) => {
  const rectangle = element.getBoundingClientRect();

  return rectangle.width && rectangle.height ? rectangle.width / rectangle.height : DEFAULT_ASPECT;
};

const zone = () => drawn(document.querySelector<HTMLElement>('.carte-zone') ?? document.body);

const Apps = ({ on }: { on: string }) =>
  APPS.length + (VIEW.sequences.length ? 1 : 0) > 1 ? (
    <Segmented
      options={[
        ...APPS.map(
          (first) =>
            [
              first,
              projectName(first),
              VIEW.screens.filter((screen) => screen.app === first).length,
            ] as const,
        ),
        ...(VIEW.sequences.length
          ? [
              [
                API,
                VIEW.sequences.every((sequence) => sequence.kind === 'commande')
                  ? 'Commandes'
                  : VIEW.sequences.some((sequence) => sequence.kind === 'commande')
                    ? 'API et commandes'
                    : 'API',
                VIEW.sequences.length,
              ] as const,
            ]
          : []),
      ]}
      value={on}
      label="Application"
      onPick={(first) => (first === API ? go('sequences', API) : openApp(first))}
    />
  ) : null;

export function UseCases({ focus }: { focus?: string }) {
  if (!hasCases)
    return (
      <Page title="Cas d’usage" lead="Ce qui se passe à partir de chaque point d’entrée.">
        <section class="pan rien">
          <h2>Aucun point d’entrée reconnu</h2>
          <p class="soft">
            Ni écran Angular ou React, ni route HTTP exposée, ni message écouté, ni commande dans ce dépôt.
          </p>
          <button class="btn" onClick={() => go('synthese')}>
            <Icon name="back" />
            {REVIEW ? 'Retour aux changements' : 'Retour à la vue d’ensemble'}
          </button>
        </section>
      </Page>
    );
  const [at, pick] = cut(focus?.slice(APP_PREFIX.length) ?? '');
  const screen = focus?.startsWith('scr:') ? VIEW.screens.find((screen) => screen.key === at) : undefined;

  if (screen)
    return (
      <OneScreen
        screen={screen}
        pick={screen.nodes.some((subject) => subject.id === pick) ? pick : undefined}
      />
    );

  if (APPS.length && (!focus || focus.startsWith(APP_PREFIX) || focus.startsWith('scr:'))) {
    const app = APPS.includes(at)
      ? at
      : (APPS.find((first) => VIEW.screens.some((screen) => screen.app === first && screen.status)) ??
        APPS[0]);

    return <AllScreens app={app} pick={focus?.startsWith(APP_PREFIX) ? pick : undefined} />;
  }

  return <Sequences focus={focus} apps={<Apps on={API} />} />;
}

/** Ce qui est choisi s'allume sans redessiner. */
const useLight = (id: string, key: string | undefined, to: () => unknown) =>
  useLayoutEffect(() => {
    ui.map?.light(key ? to() : undefined);
  }, [id, key, ui.paint]);

// ---------------------------------------------------------------- Tous les écrans
const ScreenLine = ({ screen: screen, status }: { screen: ScreenRow; status?: string }) => (
  <button class={`ligne${status ? ` ${TONES[status]}` : ''}`} onClick={() => openScreen(screen.key)}>
    {status ? <Sign of={status} /> : null}
    <span class="grow">
      <b>{screen.title}</b>
      <span class="soft">{screen.path}</span>
    </span>
  </button>
);

const Lines = ({
  title,
  of,
  none,
}: {
  title: string;
  of: { screen: ScreenRow; status?: string }[];
  none: string;
}) => (
  <section class="touches">
    <h2>{title}</h2>
    {of.length ? (
      <div class="pan">
        <Some of={of} max={12}>
          {(row) => <ScreenLine key={row.screen.key} {...row} />}
        </Some>
      </div>
    ) : (
      <p class="soft">{none}</p>
    )}
  </section>
);

/** L'écran choisi, d'après l'adresse. */
const pickedScreen = () => {
  const file = decodeURIComponent(location.hash.split('/')[1] ?? '');

  return file.startsWith(APP_PREFIX) ? cut(file.slice(APP_PREFIX.length))[1] : undefined;
};

/** Le bloc choisi, d'après l'adresse. */
const pickedNode = () =>
  cut(decodeURIComponent(location.hash.split('/')[1] ?? '').slice(APP_PREFIX.length))[1];

function departures(current: ScreenView | undefined, by: Map<string, ScreenView>): Way[] {
  return current
    ? current.opens.flatMap((open) => {
        const screen = by.get(open.to);

        return screen && screen !== current ? [{ screen, status: open.status }] : [];
      })
    : [];
}

const appSurface =
  (app: string, id: string, screens: ScreenView[], by: Map<string, ScreenView>) => (pad: Pad) =>
    board(appPlan(screens, zone()), {
      padding: pad,
      label: 'Carte des écrans',
      at: kept.get(id),
      save: (eye) => kept.set(id, eye),
      onempty: () => {
        if (pickedScreen()) openApp(app);
      },
      target: (key) => {
        const text = by.get(key)?.type;

        return text && typeKey(text);
      },
      onpick: (key) => (pickedScreen() === key ? openScreen(key) : openApp(app, key)),
    });

function AllScreens({ app, pick }: { app: string; pick?: string }) {
  const screens = VIEW.screens.filter((screen) => screen.app === app);
  const by = new Map(screens.map((screen) => [screen.key, screen]));
  const current = pick ? by.get(pick) : undefined;
  const near = [...everywhere(screens)].flatMap((key) => by.get(key) ?? []);

  const into = arrivals(current, screens);

  const out = departures(current, by);
  const id = `app|${app}`;

  const draw = appSurface(app, id, screens, by);

  useLight(id, current?.key, () => ({
    nodes: new Set([
      current!.key,
      ...into.map((subject) => subject.screen.key),
      ...out.map((subject) => subject.screen.key),
    ]),
    edges: new Set([
      ...into.map((subject) => linkId(subject.screen.key, current!.key)),
      ...out.map((subject) => linkId(current!.key, subject.screen.key)),
    ]),
    chosen: current!.key,
  }));

  const changed = screens.filter((screen) => screen.status);
  const rest = screens.filter((screen) => !screen.status);

  const panel = current ? (
    <PickedScreen app={app} current={current} into={into} out={out} />
  ) : (
    <AppSummary app={app} screens={screens} changed={changed} near={near} rest={rest} />
  );

  return <MapScreen id={id} draw={draw} top={<Apps on={app} />} panel={panel} label="Écrans" />;
}

/** Un écran voisin, et ce que la branche fait du lien. */
interface Way {
  screen: ScreenView;
  status: Status | undefined;
}

function arrivals(current: ScreenView | undefined, screens: ScreenView[]): Way[] {
  return current
    ? screens.flatMap((screen) =>
        screen === current
          ? []
          : screen.opens
              .filter((open) => open.to === current.key)
              .map((open) => ({ screen, status: open.status })),
      )
    : [];
}

interface PickedScreenProps {
  app: string;
  current: ScreenView;
  into: { screen: ScreenView; status: Status | undefined }[];
  out: { screen: ScreenView; status: Status | undefined }[];
}

function PickedScreen({ app, current: current, into, out }: PickedScreenProps) {
  return (
    <>
      <div class="apercu" data-apercu="1">
        <Link onClick={() => openApp(app)}>Tous les écrans</Link>
        <h1>{current.title}</h1>
        <p class="soft">{current.path}</p>
        {current.status ? (
          <p>
            <Statistic of={current.status} />
          </p>
        ) : null}
        <button class="cta" onClick={() => openScreen(current.key)}>
          Ouvrir cet écran
          <Icon name="next" />
        </button>
      </div>
      <Lines title="On y arrive depuis" of={into} none="Aucun autre écran, d’après le code." />
      <Lines title="On peut aller vers" of={out} none="Aucun autre écran, d’après le code." />
    </>
  );
}

interface AppSummaryProps {
  app: string;
  screens: ScreenView[];
  changed: ScreenView[];
  near: ScreenView[];
  rest: ScreenView[];
}

function AppSummary({ app, screens, changed, near, rest }: AppSummaryProps) {
  return (
    <>
      <div class="apercu" data-apercu="1">
        <h1>{projectName(app)}</h1>
        <p>{`${counted(screens.length, 'écran')}. Une flèche : depuis celui-ci, on peut aller à celui-là.`}</p>
        {REVIEW ? (
          <p class="soft">
            {changed.length
              ? `${counted(changed.length, 'écran')} ${changed.length > 1 ? 'changent' : 'change'} avec la branche.`
              : 'Aucun écran ne change avec la branche.'}
          </p>
        ) : null}
        {near.length ? (
          <p class="soft">{`Accessible${near.length > 1 ? 's' : ''} de presque partout, sans flèche : ${near.map((screen) => screen.title).join(', ')}.`}</p>
        ) : null}
      </div>
      {REVIEW && changed.length ? (
        <section class="touches">
          <h2>Ce que la branche change</h2>
          <div class="pan">
            <Some of={changed} max={40}>
              {(screen) => <ScreenLine key={screen.key} screen={screen} status={screen.status} />}
            </Some>
          </div>
        </section>
      ) : null}
      {rest.length ? (
        <section class="touches">
          <h2>{REVIEW ? 'Sans changement' : 'Tous les écrans'}</h2>
          <div class="pan">
            <Some of={rest} max={REVIEW ? MOST_CASES.review : MOST_CASES.all}>
              {(screen) => <ScreenLine key={screen.key} screen={screen} />}
            </Some>
          </div>
        </section>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- Un écran
const statusOf = (screen: ScreenView, use: UseView) =>
  use.status ?? screen.nodes.find((subject) => subject.id === use.node)?.status;

interface UsesProps {
  screen: ScreenView;
  side: 'agit' | 'voit';
  title: string;
  pick?: string;
}

function Uses({ screen: screen, side, title, pick }: UsesProps) {
  const by = new Map(screen.nodes.map((subject) => [subject.id, subject]));
  const of = screen.uses.filter((use) => by.get(use.node)?.side === side);

  return (
    <section class="touches">
      <h2>{title}</h2>
      {of.length ? (
        <div class="pan">
          <Some of={of} max={200}>
            {(use) => {
              const subject = by.get(use.node)!;
              const status = statusOf(screen, use);
              const here = use.node === pick;

              return (
                <UseRow key={use.node} here={here} status={status} screen={screen} use={use} x={subject} />
              );
            }}
          </Some>
        </div>
      ) : (
        <p class="soft">Rien de reconnu dans le code.</p>
      )}
    </section>
  );
}

interface UseRowProps {
  here: boolean;
  status: Status | undefined;
  screen: ScreenView;
  use: UseView;
  x: ScreenNodeView;
}

function UseRow({ here, status: status, screen: screen, use: use, x: subject }: UseRowProps) {
  return (
    <button
      class={`ligne${here ? ' ici' : ''}${status ? ` ${TONES[status]}` : ''}`}
      aria-pressed={here}
      onClick={() => openScreen(screen.key, here ? undefined : use.node)}
    >
      {status ? <Sign of={status} /> : null}
      <span class="grow">
        <b>{subject.name}</b>
        {subject.shows || subject.within ? (
          <span class="soft">
            {[subject.shows?.join(', '), subject.within && `dans ${subject.within}`]
              .filter(Boolean)
              .join(' ; ')}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function ChainRow({ screen: screen, x: subject }: { screen: ScreenView; x: ScreenNodeView }) {
  return (
    <li>
      <button
        class={`ligne${subject.status ? ` ${TONES[subject.status]}` : ''}`}
        onClick={() => openScreen(screen.key, subject.id)}
      >
        {subject.status ? <Sign of={subject.status} /> : null}
        <span class="grow">
          <b>{subject.name}</b>
          <span class="soft">
            {subject.side === 'externe' && subject.note === 'API externe'
              ? 'API hors du dépôt'
              : [subject.note, subject.within && `dans ${subject.within}`].filter(Boolean).join(', ')}
          </span>
        </span>
      </button>
    </li>
  );
}

function ChainGroup({
  title,
  screen: screen,
  nodes: nodes,
}: {
  title: string;
  screen: ScreenView;
  nodes: ScreenNodeView[];
}) {
  return nodes.length ? (
    <Part title={title}>
      <ul class="chaine">
        <Some of={nodes} max={12}>
          {(subject) => <ChainRow key={subject.id} screen={screen} x={subject} />}
        </Some>
      </ul>
    </Part>
  ) : null;
}

interface ChainPart {
  title: string;
  side: ScreenNodeView['side'][];
  /** Seulement ce qui reçoit une action, ou seulement ce qui donne sans en recevoir. */
  only?: 'envoyé' | 'reçu';
}

/** Les groupes montrés, selon l'endroit d'où part le chemin. */
const CHAIN: Record<'agit' | 'voit' | 'ailleurs', ChainPart[]> = {
  agit: [
    { title: 'Dans l’écran', side: ['dedans'] },
    { title: 'Services et magasins', side: ['global'] },
    { title: 'Appelle dehors', side: ['externe'], only: 'envoyé' },
    { title: 'Reçoit de dehors', side: ['externe'], only: 'reçu' },
    { title: 'Ouvre', side: ['écran'] },
  ],
  voit: [
    { title: 'Composé dans l’écran', side: ['dedans'] },
    { title: 'Global', side: ['global'] },
    { title: 'Vient de dehors', side: ['externe'] },
  ],
  ailleurs: [
    { title: 'Ce que fait l’utilisateur', side: ['agit'] },
    { title: 'Ce qu’il voit', side: ['voit'] },
    { title: 'Dans l’écran', side: ['dedans'] },
    { title: 'Global', side: ['global'] },
    { title: 'Externe', side: ['externe', 'écran'] },
  ],
};

/** Les blocs du chemin, du plus proche de l'utilisateur au plus lointain. */
function Chain({ screen: screen, pick }: { screen: ScreenView; pick: ScreenNodeView }) {
  const lit = reach(screen, pick.id);
  const at = (subject: ScreenNodeView) => subject.id !== pick.id && lit.nodes.has(subject.id);
  const own = screen.edges.filter((edge) => lit.edges.has(edge.id));
  const sent = new Set(own.filter((edge) => edge.kind === 'action').map((edge) => edge.to));
  const read = new Set(own.filter((edge) => edge.kind === 'donnée').map((edge) => edge.from));

  const has = { envoyé: sent, reçu: new Set([...read].filter((key) => !sent.has(key))) };

  return (
    <>
      {CHAIN[pick.side === 'agit' || pick.side === 'voit' ? pick.side : 'ailleurs'].map((part) => (
        <ChainGroup
          key={part.title}
          title={part.title}
          screen={screen}
          nodes={screen.nodes.filter(
            (subject) =>
              at(subject) &&
              part.side.includes(subject.side) &&
              (!part.only || has[part.only].has(subject.id)),
          )}
        />
      ))}
    </>
  );
}

/** Tout ce qui change dans l'écran, ou sur le chemin choisi. */
function Changed({ screen: screen, among }: { screen: ScreenView; among?: Set<string> }) {
  const by = new Map(screen.nodes.map((subject) => [subject.id, subject]));
  const nodes = screen.nodes.filter(
    (subject) => (subject.status || subject.changes) && (!among || among.has(subject.id)),
  );

  const ties = screen.edges.filter(
    (edge) =>
      edge.status &&
      !by.get(edge.from)!.status &&
      !by.get(edge.to)!.status &&
      (!among || (among.has(edge.from) && among.has(edge.to))),
  );

  const inner = screen.uses.filter(
    (use) =>
      use.sequence?.status &&
      !by.get(use.node)!.status &&
      (!among || among.has(use.node)) &&
      !use.edges.some((edge) => {
        const subject = screen.edges.find((otherEdge) => otherEdge.id === edge)!;

        return subject.status || by.get(subject.from)!.status || by.get(subject.to)!.status;
      }),
  );

  if (!nodes.length && !ties.length && !inner.length) return null;

  return (
    <section class="touches change">
      <h2>Ce qui change</h2>
      <div class="pan">
        <Some of={nodes} max={16}>
          {(subject) => <ChangedNode key={subject.id} x={subject} screen={screen} />}
        </Some>
        {ties.map((edge) => (
          <ChangedTie key={edge.id} edge={edge} screen={screen} by={by} />
        ))}
        {inner.map((use) => (
          <ChangedInner key={use.node} screen={screen} use={use} by={by} />
        ))}
      </div>
    </section>
  );
}

function ChangedNode({ x: subject, screen: screen }: { x: ScreenNodeView; screen: ScreenView }) {
  return (
    <button
      class={`ligne${subject.status ? ` ${TONES[subject.status]}` : ''}`}
      onClick={() => openScreen(screen.key, subject.id)}
    >
      {subject.status ? <Sign of={subject.status} /> : null}
      <span class="grow">
        <b>{subject.name}</b>
        <span class="soft">{HEADS[subject.side]}</span>
        {subject.changes?.map((change) => (
          <span key={change.text} class={`detail-change ${TONES[change.status]}`}>
            <Sign of={change.status} />
            <code>{change.text}</code>
          </span>
        ))}
      </span>
    </button>
  );
}

function ChangedTie({
  edge: edge,
  screen: screen,
  by,
}: {
  edge: ScreenEdgeView;
  screen: ScreenView;
  by: Map<string, ScreenNodeView>;
}) {
  return (
    <button class={`ligne ${TONES[edge.status!]}`} onClick={() => openScreen(screen.key, edge.from)}>
      <Sign of={edge.status!} />
      <span class="grow">
        <b>{`${by.get(edge.from)!.name} → ${by.get(edge.to)!.name}`}</b>
        <span class="soft">Lien</span>
      </span>
    </button>
  );
}

function ChangedInner({
  screen: screen,
  use: use,
  by,
}: {
  screen: ScreenView;
  use: UseView;
  by: Map<string, ScreenNodeView>;
}) {
  return (
    <button
      class={`ligne ${TONES['modifié']}`}
      onClick={() => {
        look = 'suite';
        openScreen(screen.key, use.node);
      }}
    >
      <Sign of="modifié" />
      <span class="grow">
        <b>{by.get(use.node)!.name}</b>
        <span class="soft">Le détail des appels change : voir la séquence</span>
      </span>
    </button>
  );
}

function toClass(subject: { type?: string }) {
  if (subject.type && types.has(subject.type)) go('modules', `c:${subject.type}`, 'classes');
}

const HEADS: Record<ScreenNodeView['side'], string> = {
  agit: 'Il agit',
  voit: 'Il voit',
  dedans: 'Dans l’écran',
  global: 'Global',
  écran: 'Navigation',
  externe: 'Externe',
};

/** Ce qu'une remarque viserait sous un bloc de la carte. */
function targetIn(screen: ScreenView, key: string): string | undefined {
  const subject = screen.nodes.find((node) => node.id === key);

  if (!subject) return undefined;
  if (subject.type) return typeKey(subject.type);
  const match = METHOD_NODE.exec(key);

  return match && types.has(match[1])
    ? `m:${match[1]}|${key[0] === 'h' ? `${match[2]}()` : match[2]}`
    : subject.at && subject.side !== 'écran'
      ? placeKey(subject.at, subject.name)
      : undefined;
}

/** La carte d'un écran. `only` : seulement ce chemin. */
const screenSurface = (screen: ScreenView, id: string, only?: () => Lit) => (pad: Pad) =>
  board(screenPlan(screen, only?.()), {
    padding: pad,
    label: `Carte de l’écran ${screen.title}`,
    at: only ? undefined : kept.get(id),
    save: (eye) => {
      if (!only) kept.set(id, eye);
    },
    target: (key) => targetIn(screen, key),
    onpick: (key) => openScreen(screen.key, key === pickedNode() ? undefined : key),
    onempty: () => {
      if (pickedNode()) openScreen(screen.key);
    },
  });

function OneScreen({ screen: screen, pick }: { screen: ScreenView; pick?: string }) {
  const current = screen.nodes.find((subject) => subject.id === pick);
  const use = screen.uses.find((use) => use.node === pick);
  const ways = pick ? tellers(screen, pick) : [];
  const way = ways.find((use) => use.node === told) ?? ways[0];
  const sequence = way?.sequence;
  const nameOf = (use: UseView) => screen.nodes.find((subject) => subject.id === use.node)!.name;
  const suite = !!sequence && look === 'suite';
  const lone = !!current && (alone ?? screen.nodes.length > BIG);
  const id = suite ? `suite|${sequence.key}|${isSplit()}` : `scr|${screen.key}|${lone ? pick : ''}`;
  const lit = () => reach(screen, pick!);

  const draw = suite ? drawSequence(sequence) : screenSurface(screen, id, lone ? lit : undefined);

  useLight(id, suite ? undefined : pick, () =>
    lone
      ? {
          ...lit(),
          nodes: new Set(screen.nodes.map((subject) => subject.id)),
          edges: new Set(screen.edges.map((edge) => edge.id)),
        }
      : lit(),
  );

  const top: Kids = (
    <ScreenActions
      screen={screen}
      sequence={sequence}
      suite={suite}
      ways={ways}
      way={way}
      nameOf={nameOf}
      current={current}
      lone={lone}
    />
  );

  const status = current && (use ? statusOf(screen, use) : current.status);

  const panel = (
    <>
      <ScreenHead current={current} screen={screen} status={status} />
      {current ? (
        <PickedNode current={current} ways={ways} screen={screen} lit={lit} />
      ) : (
        <WholeScreen screen={screen} />
      )}
    </>
  );

  return <MapScreen id={id} draw={draw} top={top} panel={panel} label={screen.title} />;
}

interface ScreenActionsProps {
  screen: ScreenView;
  sequence: SequenceView | undefined;
  suite: boolean;
  ways: UseView[];
  way: UseView;
  nameOf: (use: UseView) => string;
  current: ScreenNodeView | undefined;
  lone: boolean;
}

function ScreenActions({
  screen: screen,
  sequence: sequence,
  suite,
  ways,
  way,
  nameOf,
  current: current,
  lone,
}: ScreenActionsProps) {
  return (
    <>
      <button class="btn" onClick={() => openApp(screen.app, screen.key)}>
        <Icon name="back" />
        Tous les écrans
      </button>
      {sequence ? (
        <Segmented
          options={[
            ['carte', 'Carte'],
            ['suite', 'Séquence'],
          ]}
          value={suite ? 'suite' : 'carte'}
          label="Affichage de l’action"
          onPick={(tab) => {
            look = tab;
            repaint();
          }}
        />
      ) : null}
      <TracePicker suite={suite} ways={ways} way={way} nameOf={nameOf} />
      <ScopeSwitch current={current} suite={suite} lone={lone} />
      {suite ? (
        <>
          {sides()}
          {folds()}
        </>
      ) : null}
    </>
  );
}

interface TracePickerProps {
  suite: boolean;
  ways: UseView[];
  way: UseView;
  nameOf: (use: UseView) => string;
}

function TracePicker({ suite, ways, way, nameOf }: TracePickerProps) {
  return suite && ways.length > 1 ? (
    <select
      class="choix"
      aria-label="Action suivie"
      value={way.node}
      onChange={(event) => {
        told = event.currentTarget.value;
        repaint();
      }}
    >
      {ways.map((use) => (
        <option
          key={use.node}
          value={use.node}
        >{`${nameOf(use)}${use.status ? ` (${use.status})` : ''}`}</option>
      ))}
    </select>
  ) : null;
}

function ScopeSwitch({
  current: current,
  suite,
  lone,
}: {
  current: ScreenNodeView | undefined;
  suite: boolean;
  lone: boolean;
}) {
  return current && !suite ? (
    <Segmented
      options={[
        ['tout', 'Tout l’écran'],
        ['seul', 'Ce chemin'],
      ]}
      value={lone ? 'seul' : 'tout'}
      label="Étendue"
      onPick={(view) => {
        alone = view === 'seul';
        repaint();
      }}
    />
  ) : null;
}

function NodeHead({ screen: screen, current: current }: { screen: ScreenView; current: ScreenNodeView }) {
  return (
    <>
      <Link onClick={() => openScreen(screen.key)}>{screen.title}</Link>
      <p class="soft">{HEADS[current.side]}</p>
      <h1 class="nom">{current.name}</h1>
      <p class="soft">
        {[
          EVENT[current.note?.toLowerCase() ?? ''] ?? current.note,
          current.within && `dans ${current.within}`,
        ]
          .filter(Boolean)
          .join(', ')}
      </p>
    </>
  );
}

function ScreenHead({
  current: current,
  screen: screen,
  status: status,
}: {
  current: ScreenNodeView | undefined;
  screen: ScreenView;
  status: Status | undefined;
}) {
  return (
    <div class="apercu" data-apercu="1">
      {current ? (
        <NodeHead screen={screen} current={current} />
      ) : (
        <>
          <p class="soft">{`Écran ${screen.tech}, ${projectName(screen.project)}`}</p>
          <h1>{screen.title}</h1>
          <p class="soft">{screen.path}</p>
          {screen.was ? <p class="soft">{`Avant : ${screen.was.title}, ${screen.was.path}`}</p> : null}
        </>
      )}
      {REVIEW ? (
        <p>
          {(current ? status : screen.status) ? (
            <Statistic of={(current ? status : screen.status)!} />
          ) : (
            <span class="soft">{current ? 'Rien ne change ici.' : 'Cet écran ne change pas.'}</span>
          )}
        </p>
      ) : null}
    </div>
  );
}

interface PickedNodeProps {
  current: ScreenNodeView;
  ways: UseView[];
  screen: ScreenView;
  lit: () => Lit & { uses: ScreenView['uses'] };
}

function PickedNode({ current: current, ways, screen: screen, lit }: PickedNodeProps) {
  return (
    <>
      <NodeLinks current={current} />
      <ShownValues current={current} />
      {ways.length > 1 ? (
        <p class="soft">{`${ways.length} actions passent par ici : choisissez laquelle suivre dans Séquence.`}</p>
      ) : null}
      {!ways.length && current.id !== 'v:constantes' ? (
        <p class="soft">Aucune action de cet écran n’y passe : il n’y a pas de séquence à suivre.</p>
      ) : null}
      {REVIEW ? <Changed screen={screen} among={lit().nodes} /> : null}
      <Chain screen={screen} pick={current} />
      {current.at ? (
        <Part title="Dans le code">
          <div class="locs">
            <Where at={current.at} />
          </div>
        </Part>
      ) : null}
    </>
  );
}

function NodeLinks({ current: current }: { current: ScreenNodeView }) {
  return current.next || (current.type && types.has(current.type)) ? (
    <div class="puces">
      <Next to={current.next} />
      {current.type && types.has(current.type) ? (
        <button class="btn" onClick={() => toClass(current)}>
          <Icon name="classes" />
          Diagramme de classes
        </button>
      ) : null}
    </div>
  ) : null;
}

function ShownValues({ current: current }: { current: ScreenNodeView }) {
  return current.shows ? (
    <Part title={current.id === 'v:constantes' ? 'Lesquelles' : 'Ce qu’il en voit'}>
      <div class="puces">
        {current.shows.map((subject) => (
          <code key={subject} class="mot-code">
            {subject}
          </code>
        ))}
      </div>
    </Part>
  ) : null;
}

function WholeScreen({ screen: screen }: { screen: ScreenView }) {
  return (
    <>
      {REVIEW ? <Changed screen={screen} /> : null}
      {screen.nodes.length ? (
        <p class="soft">Choisissez une action ou une donnée : tout ce qui y est relié reste allumé.</p>
      ) : null}
      <Uses screen={screen} side="agit" title="Il agit" />
      <Uses screen={screen} side="voit" title="Il voit" />
      <div class="puces">
        {types.has(screen.type) ? (
          <button class="btn" onClick={() => toClass(screen)}>
            <Icon name="classes" />
            Diagramme de classes
          </button>
        ) : null}
      </div>
      <Part title="Dans le code">
        <div class="locs">
          <Where at={screen.at} />
        </div>
      </Part>
    </>
  );
}
