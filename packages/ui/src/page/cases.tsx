// Cas d'usage : les points d'entrée d'une application, ses écrans d'abord, ses routes et ses messages ensuite.
import type { SequenceView } from '@archlens/core/review/sequences.ts';
import { placeKey, typeKey } from './remarks.tsx';
import type { ScreenEdgeView, ScreenNodeView, ScreenView, UseView } from '@archlens/core/review/screens.ts';
import { useLayoutEffect } from 'preact/hooks';
import { Ico } from '../lib/icons.tsx';
import { n, uniq } from '../lib/text.ts';
import { board, type Lit } from './board.ts';
import { R, types, V, type ScreenRow, type Status } from './data.ts';
import { pname } from './map.ts';
import {
  Link,
  MapScreen,
  Page,
  Part,
  Segmented,
  Sign,
  Some,
  Stat,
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

export const hasCases = V.screens.length + V.sequences.length > 0;
const APPS = uniq(V.screens.map((s) => s.app));
const API = 'api';
/** Au-delà, un chemin choisi se lit mieux seul. */
const BIG = 30;
let look: 'carte' | 'suite' = 'carte';
let alone: boolean | undefined;
/** L'action dont on suit la séquence, quand plusieurs passent par le bloc choisi. */
let told: string | undefined;
const kept = new Map<string, { x: number; y: number; scale: number }>();

/** `scr:<écran>::<bloc>` ou `app:<application>::<écran>` : ce qui est ouvert, puis ce qui est choisi. */
const cut = (f: string): [string, string | undefined] => {
  const i = f.indexOf('::');

  return i < 0 ? [f, undefined] : [f.slice(0, i), f.slice(i + 2)];
};

const openScreen = (key: string, node?: string) => go('sequences', `scr:${key}${node ? `::${node}` : ''}`);
const openApp = (app: string, key?: string) => go('sequences', `app:${app}${key ? `::${key}` : ''}`);

const drawn = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();

  return r.width && r.height ? r.width / r.height : DEFAULT_ASPECT;
};

const zone = () => drawn(document.querySelector<HTMLElement>('.carte-zone') ?? document.body);

const Apps = ({ on }: { on: string }) =>
  APPS.length + (V.sequences.length ? 1 : 0) > 1 ? (
    <Segmented
      options={[
        ...APPS.map((a) => [a, pname(a), V.screens.filter((s) => s.app === a).length] as const),
        ...(V.sequences.length
          ? [
              [
                API,
                V.sequences.every((q) => q.kind === 'commande')
                  ? 'Commandes'
                  : V.sequences.some((q) => q.kind === 'commande')
                    ? 'API et commandes'
                    : 'API',
                V.sequences.length,
              ] as const,
            ]
          : []),
      ]}
      value={on}
      label="Application"
      onPick={(a) => (a === API ? go('sequences', API) : openApp(a))}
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
            <Ico name="back" />
            {R ? 'Retour aux changements' : 'Retour à la vue d’ensemble'}
          </button>
        </section>
      </Page>
    );
  const [at, pick] = cut(focus?.slice(APP_PREFIX.length) ?? '');
  const screen = focus?.startsWith('scr:') ? V.screens.find((s) => s.key === at) : undefined;

  if (screen)
    return <OneScreen screen={screen} pick={screen.nodes.some((x) => x.id === pick) ? pick : undefined} />;

  if (APPS.length && (!focus || focus.startsWith(APP_PREFIX) || focus.startsWith('scr:'))) {
    const app = APPS.includes(at)
      ? at
      : (APPS.find((a) => V.screens.some((s) => s.app === a && s.status)) ?? APPS[0]);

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
const ScreenLine = ({ screen: s, status }: { screen: ScreenRow; status?: string }) => (
  <button class={`ligne${status ? ` ${TONES[status]}` : ''}`} onClick={() => openScreen(s.key)}>
    {status ? <Sign of={status} /> : null}
    <span class="grow">
      <b>{s.title}</b>
      <span class="soft">{s.path}</span>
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
          {(x) => <ScreenLine key={x.screen.key} {...x} />}
        </Some>
      </div>
    ) : (
      <p class="soft">{none}</p>
    )}
  </section>
);

/** L'écran choisi, d'après l'adresse. */
const pickedScreen = () => {
  const f = decodeURIComponent(location.hash.split('/')[1] ?? '');

  return f.startsWith(APP_PREFIX) ? cut(f.slice(APP_PREFIX.length))[1] : undefined;
};

/** Le bloc choisi, d'après l'adresse. */
const pickedNode = () =>
  cut(decodeURIComponent(location.hash.split('/')[1] ?? '').slice(APP_PREFIX.length))[1];

function departures(cur: ScreenView | undefined, by: Map<string, ScreenView>): Way[] {
  return cur
    ? cur.opens.flatMap((o) => {
        const screen = by.get(o.to);

        return screen && screen !== cur ? [{ screen, status: o.status }] : [];
      })
    : [];
}

const appSurface =
  (app: string, id: string, screens: ScreenView[], by: Map<string, ScreenView>) => (pad: Pad) =>
    board(appPlan(screens, zone()), {
      padding: pad,
      label: 'Carte des écrans',
      at: kept.get(id),
      save: (v) => kept.set(id, v),
      onempty: () => {
        if (pickedScreen()) openApp(app);
      },
      target: (k) => {
        const t = by.get(k)?.type;

        return t && typeKey(t);
      },
      onpick: (k) => (pickedScreen() === k ? openScreen(k) : openApp(app, k)),
    });

function AllScreens({ app, pick }: { app: string; pick?: string }) {
  const screens = V.screens.filter((s) => s.app === app);
  const by = new Map(screens.map((s) => [s.key, s]));
  const cur = pick ? by.get(pick) : undefined;
  const near = [...everywhere(screens)].flatMap((k) => by.get(k) ?? []);

  const into = arrivals(cur, screens);

  const out = departures(cur, by);
  const id = `app|${app}`;

  const draw = appSurface(app, id, screens, by);

  useLight(id, cur?.key, () => ({
    nodes: new Set([cur!.key, ...into.map((x) => x.screen.key), ...out.map((x) => x.screen.key)]),
    edges: new Set([
      ...into.map((x) => linkId(x.screen.key, cur!.key)),
      ...out.map((x) => linkId(cur!.key, x.screen.key)),
    ]),
    chosen: cur!.key,
  }));

  const changed = screens.filter((s) => s.status);
  const rest = screens.filter((s) => !s.status);

  const panel = cur ? (
    <PickedScreen app={app} current={cur} into={into} out={out} />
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

function arrivals(cur: ScreenView | undefined, screens: ScreenView[]): Way[] {
  return cur
    ? screens.flatMap((screen) =>
        screen === cur
          ? []
          : screen.opens.filter((o) => o.to === cur.key).map((o) => ({ screen, status: o.status })),
      )
    : [];
}

interface PickedScreenProps {
  app: string;
  current: ScreenView;
  into: { screen: ScreenView; status: Status | undefined }[];
  out: { screen: ScreenView; status: Status | undefined }[];
}

function PickedScreen({ app, current: cur, into, out }: PickedScreenProps) {
  return (
    <>
      <div class="apercu" data-apercu="1">
        <Link onClick={() => openApp(app)}>Tous les écrans</Link>
        <h1>{cur.title}</h1>
        <p class="soft">{cur.path}</p>
        {cur.status ? (
          <p>
            <Stat of={cur.status} />
          </p>
        ) : null}
        <button class="cta" onClick={() => openScreen(cur.key)}>
          Ouvrir cet écran
          <Ico name="next" />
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
        <h1>{pname(app)}</h1>
        <p>{`${n(screens.length, 'écran')}. Une flèche : depuis celui-ci, on peut aller à celui-là.`}</p>
        {R ? (
          <p class="soft">
            {changed.length
              ? `${n(changed.length, 'écran')} ${changed.length > 1 ? 'changent' : 'change'} avec la branche.`
              : 'Aucun écran ne change avec la branche.'}
          </p>
        ) : null}
        {near.length ? (
          <p class="soft">{`Accessible${near.length > 1 ? 's' : ''} de presque partout, sans flèche : ${near.map((s) => s.title).join(', ')}.`}</p>
        ) : null}
      </div>
      {R && changed.length ? (
        <section class="touches">
          <h2>Ce que la branche change</h2>
          <div class="pan">
            <Some of={changed} max={40}>
              {(s) => <ScreenLine key={s.key} screen={s} status={s.status} />}
            </Some>
          </div>
        </section>
      ) : null}
      {rest.length ? (
        <section class="touches">
          <h2>{R ? 'Sans changement' : 'Tous les écrans'}</h2>
          <div class="pan">
            <Some of={rest} max={R ? MOST_CASES.review : MOST_CASES.all}>
              {(s) => <ScreenLine key={s.key} screen={s} />}
            </Some>
          </div>
        </section>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- Un écran
const statusOf = (s: ScreenView, u: UseView) => u.status ?? s.nodes.find((x) => x.id === u.node)?.status;

interface UsesProps {
  screen: ScreenView;
  side: 'agit' | 'voit';
  title: string;
  pick?: string;
}

function Uses({ screen: s, side, title, pick }: UsesProps) {
  const by = new Map(s.nodes.map((x) => [x.id, x]));
  const of = s.uses.filter((u) => by.get(u.node)?.side === side);

  return (
    <section class="touches">
      <h2>{title}</h2>
      {of.length ? (
        <div class="pan">
          <Some of={of} max={200}>
            {(u) => {
              const x = by.get(u.node)!;
              const st = statusOf(s, u);
              const here = u.node === pick;

              return <UseRow key={u.node} here={here} status={st} screen={s} use={u} x={x} />;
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

function UseRow({ here, status: st, screen: s, use: u, x }: UseRowProps) {
  return (
    <button
      class={`ligne${here ? ' ici' : ''}${st ? ` ${TONES[st]}` : ''}`}
      aria-pressed={here}
      onClick={() => openScreen(s.key, here ? undefined : u.node)}
    >
      {st ? <Sign of={st} /> : null}
      <span class="grow">
        <b>{x.name}</b>
        {x.shows || x.within ? (
          <span class="soft">
            {[x.shows?.join(', '), x.within && `dans ${x.within}`].filter(Boolean).join(' ; ')}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function ChainRow({ screen: s, x }: { screen: ScreenView; x: ScreenNodeView }) {
  return (
    <li>
      <button class={`ligne${x.status ? ` ${TONES[x.status]}` : ''}`} onClick={() => openScreen(s.key, x.id)}>
        {x.status ? <Sign of={x.status} /> : null}
        <span class="grow">
          <b>{x.name}</b>
          <span class="soft">
            {x.side === 'externe' && x.note === 'API externe'
              ? 'API hors du dépôt'
              : [x.note, x.within && `dans ${x.within}`].filter(Boolean).join(', ')}
          </span>
        </span>
      </button>
    </li>
  );
}

function ChainGroup({
  title,
  screen: s,
  nodes: xs,
}: {
  title: string;
  screen: ScreenView;
  nodes: ScreenNodeView[];
}) {
  return xs.length ? (
    <Part title={title}>
      <ul class="chaine">
        <Some of={xs} max={12}>
          {(x) => <ChainRow key={x.id} screen={s} x={x} />}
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
function Chain({ screen: s, pick }: { screen: ScreenView; pick: ScreenNodeView }) {
  const lit = reach(s, pick.id);
  const at = (x: ScreenNodeView) => x.id !== pick.id && lit.nodes.has(x.id);
  const own = s.edges.filter((e) => lit.edges.has(e.id));
  const sent = new Set(own.filter((e) => e.kind === 'action').map((e) => e.to));
  const read = new Set(own.filter((e) => e.kind === 'donnée').map((e) => e.from));

  const has = { envoyé: sent, reçu: new Set([...read].filter((k) => !sent.has(k))) };

  return (
    <>
      {CHAIN[pick.side === 'agit' || pick.side === 'voit' ? pick.side : 'ailleurs'].map((g) => (
        <ChainGroup
          key={g.title}
          title={g.title}
          screen={s}
          nodes={s.nodes.filter(
            (x) => at(x) && g.side.includes(x.side) && (!g.only || has[g.only].has(x.id)),
          )}
        />
      ))}
    </>
  );
}

/** Tout ce qui change dans l'écran, ou sur le chemin choisi. */
function Changed({ screen: s, among }: { screen: ScreenView; among?: Set<string> }) {
  const by = new Map(s.nodes.map((x) => [x.id, x]));
  const xs = s.nodes.filter((x) => (x.status || x.changes) && (!among || among.has(x.id)));

  const ties = s.edges.filter(
    (e) =>
      e.status &&
      !by.get(e.from)!.status &&
      !by.get(e.to)!.status &&
      (!among || (among.has(e.from) && among.has(e.to))),
  );

  const inner = s.uses.filter(
    (u) =>
      u.sequence?.status &&
      !by.get(u.node)!.status &&
      (!among || among.has(u.node)) &&
      !u.edges.some((e) => {
        const x = s.edges.find((y) => y.id === e)!;

        return x.status || by.get(x.from)!.status || by.get(x.to)!.status;
      }),
  );

  if (!xs.length && !ties.length && !inner.length) return null;

  return (
    <section class="touches change">
      <h2>Ce qui change</h2>
      <div class="pan">
        <Some of={xs} max={16}>
          {(x) => <ChangedNode key={x.id} x={x} screen={s} />}
        </Some>
        {ties.map((e) => (
          <ChangedTie key={e.id} edge={e} screen={s} by={by} />
        ))}
        {inner.map((u) => (
          <ChangedInner key={u.node} screen={s} use={u} by={by} />
        ))}
      </div>
    </section>
  );
}

function ChangedNode({ x, screen: s }: { x: ScreenNodeView; screen: ScreenView }) {
  return (
    <button class={`ligne${x.status ? ` ${TONES[x.status]}` : ''}`} onClick={() => openScreen(s.key, x.id)}>
      {x.status ? <Sign of={x.status} /> : null}
      <span class="grow">
        <b>{x.name}</b>
        <span class="soft">{HEADS[x.side]}</span>
        {x.changes?.map((c) => (
          <span key={c.text} class={`detail-change ${TONES[c.status]}`}>
            <Sign of={c.status} />
            <code>{c.text}</code>
          </span>
        ))}
      </span>
    </button>
  );
}

function ChangedTie({
  edge: e,
  screen: s,
  by,
}: {
  edge: ScreenEdgeView;
  screen: ScreenView;
  by: Map<string, ScreenNodeView>;
}) {
  return (
    <button class={`ligne ${TONES[e.status!]}`} onClick={() => openScreen(s.key, e.from)}>
      <Sign of={e.status!} />
      <span class="grow">
        <b>{`${by.get(e.from)!.name} → ${by.get(e.to)!.name}`}</b>
        <span class="soft">Lien</span>
      </span>
    </button>
  );
}

function ChangedInner({
  screen: s,
  use: u,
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
        openScreen(s.key, u.node);
      }}
    >
      <Sign of="modifié" />
      <span class="grow">
        <b>{by.get(u.node)!.name}</b>
        <span class="soft">Le détail des appels change : voir la séquence</span>
      </span>
    </button>
  );
}

function toClass(x: { type?: string }) {
  if (x.type && types.has(x.type)) go('modules', `c:${x.type}`, 'classes');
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
function targetIn(s: ScreenView, k: string): string | undefined {
  const x = s.nodes.find((q) => q.id === k);

  if (!x) return undefined;
  if (x.type) return typeKey(x.type);
  const m = METHOD_NODE.exec(k);

  return m && types.has(m[1])
    ? `m:${m[1]}|${k[0] === 'h' ? `${m[2]}()` : m[2]}`
    : x.at && x.side !== 'écran'
      ? placeKey(x.at, x.name)
      : undefined;
}

/** La carte d'un écran. `only` : seulement ce chemin. */
const screenSurface = (s: ScreenView, id: string, only?: () => Lit) => (pad: Pad) =>
  board(screenPlan(s, only?.()), {
    padding: pad,
    label: `Carte de l’écran ${s.title}`,
    at: only ? undefined : kept.get(id),
    save: (v) => {
      if (!only) kept.set(id, v);
    },
    target: (k) => targetIn(s, k),
    onpick: (k) => openScreen(s.key, k === pickedNode() ? undefined : k),
    onempty: () => {
      if (pickedNode()) openScreen(s.key);
    },
  });

function OneScreen({ screen: s, pick }: { screen: ScreenView; pick?: string }) {
  const cur = s.nodes.find((x) => x.id === pick);
  const use = s.uses.find((u) => u.node === pick);
  const ways = pick ? tellers(s, pick) : [];
  const way = ways.find((u) => u.node === told) ?? ways[0];
  const q = way?.sequence;
  const nameOf = (u: UseView) => s.nodes.find((x) => x.id === u.node)!.name;
  const suite = !!q && look === 'suite';
  const lone = !!cur && (alone ?? s.nodes.length > BIG);
  const id = suite ? `suite|${q.key}|${isSplit()}` : `scr|${s.key}|${lone ? pick : ''}`;
  const lit = () => reach(s, pick!);

  const draw = suite ? drawSequence(q) : screenSurface(s, id, lone ? lit : undefined);

  useLight(id, suite ? undefined : pick, () =>
    lone
      ? { ...lit(), nodes: new Set(s.nodes.map((x) => x.id)), edges: new Set(s.edges.map((e) => e.id)) }
      : lit(),
  );

  const top: Kids = (
    <ScreenActions
      screen={s}
      sequence={q}
      suite={suite}
      ways={ways}
      way={way}
      nameOf={nameOf}
      current={cur}
      lone={lone}
    />
  );

  const st = cur && (use ? statusOf(s, use) : cur.status);

  const panel = (
    <>
      <ScreenHead current={cur} screen={s} status={st} />
      {cur ? <PickedNode current={cur} ways={ways} screen={s} lit={lit} /> : <WholeScreen screen={s} />}
    </>
  );

  return <MapScreen id={id} draw={draw} top={top} panel={panel} label={s.title} />;
}

interface ScreenActionsProps {
  screen: ScreenView;
  sequence: SequenceView | undefined;
  suite: boolean;
  ways: UseView[];
  way: UseView;
  nameOf: (u: UseView) => string;
  current: ScreenNodeView | undefined;
  lone: boolean;
}

function ScreenActions({
  screen: s,
  sequence: q,
  suite,
  ways,
  way,
  nameOf,
  current: cur,
  lone,
}: ScreenActionsProps) {
  return (
    <>
      <button class="btn" onClick={() => openApp(s.app, s.key)}>
        <Ico name="back" />
        Tous les écrans
      </button>
      {q ? (
        <Segmented
          options={[
            ['carte', 'Carte'],
            ['suite', 'Séquence'],
          ]}
          value={suite ? 'suite' : 'carte'}
          label="Affichage de l’action"
          onPick={(v) => {
            look = v;
            repaint();
          }}
        />
      ) : null}
      <TracePicker suite={suite} ways={ways} way={way} nameOf={nameOf} />
      <ScopeSwitch current={cur} suite={suite} lone={lone} />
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
  nameOf: (u: UseView) => string;
}

function TracePicker({ suite, ways, way, nameOf }: TracePickerProps) {
  return suite && ways.length > 1 ? (
    <select
      class="choix"
      aria-label="Action suivie"
      value={way.node}
      onChange={(e) => {
        told = e.currentTarget.value;
        repaint();
      }}
    >
      {ways.map((u) => (
        <option key={u.node} value={u.node}>{`${nameOf(u)}${u.status ? ` (${u.status})` : ''}`}</option>
      ))}
    </select>
  ) : null;
}

function ScopeSwitch({
  current: cur,
  suite,
  lone,
}: {
  current: ScreenNodeView | undefined;
  suite: boolean;
  lone: boolean;
}) {
  return cur && !suite ? (
    <Segmented
      options={[
        ['tout', 'Tout l’écran'],
        ['seul', 'Ce chemin'],
      ]}
      value={lone ? 'seul' : 'tout'}
      label="Étendue"
      onPick={(v) => {
        alone = v === 'seul';
        repaint();
      }}
    />
  ) : null;
}

function NodeHead({ screen: s, current: cur }: { screen: ScreenView; current: ScreenNodeView }) {
  return (
    <>
      <Link onClick={() => openScreen(s.key)}>{s.title}</Link>
      <p class="soft">{HEADS[cur.side]}</p>
      <h1 class="nom">{cur.name}</h1>
      <p class="soft">
        {[EVENT[cur.note?.toLowerCase() ?? ''] ?? cur.note, cur.within && `dans ${cur.within}`]
          .filter(Boolean)
          .join(', ')}
      </p>
    </>
  );
}

function ScreenHead({
  current: cur,
  screen: s,
  status: st,
}: {
  current: ScreenNodeView | undefined;
  screen: ScreenView;
  status: Status | undefined;
}) {
  return (
    <div class="apercu" data-apercu="1">
      {cur ? (
        <NodeHead screen={s} current={cur} />
      ) : (
        <>
          <p class="soft">{`Écran ${s.tech}, ${pname(s.project)}`}</p>
          <h1>{s.title}</h1>
          <p class="soft">{s.path}</p>
          {s.was ? <p class="soft">{`Avant : ${s.was.title}, ${s.was.path}`}</p> : null}
        </>
      )}
      {R ? (
        <p>
          {(cur ? st : s.status) ? (
            <Stat of={(cur ? st : s.status)!} />
          ) : (
            <span class="soft">{cur ? 'Rien ne change ici.' : 'Cet écran ne change pas.'}</span>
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

function PickedNode({ current: cur, ways, screen: s, lit }: PickedNodeProps) {
  return (
    <>
      <NodeLinks current={cur} />
      <ShownValues current={cur} />
      {ways.length > 1 ? (
        <p class="soft">{`${ways.length} actions passent par ici : choisissez laquelle suivre dans Séquence.`}</p>
      ) : null}
      {!ways.length && cur.id !== 'v:constantes' ? (
        <p class="soft">Aucune action de cet écran n’y passe : il n’y a pas de séquence à suivre.</p>
      ) : null}
      {R ? <Changed screen={s} among={lit().nodes} /> : null}
      <Chain screen={s} pick={cur} />
      {cur.at ? (
        <Part title="Dans le code">
          <div class="locs">
            <Where at={cur.at} />
          </div>
        </Part>
      ) : null}
    </>
  );
}

function NodeLinks({ current: cur }: { current: ScreenNodeView }) {
  return cur.next || (cur.type && types.has(cur.type)) ? (
    <div class="puces">
      <Next to={cur.next} />
      {cur.type && types.has(cur.type) ? (
        <button class="btn" onClick={() => toClass(cur)}>
          <Ico name="classes" />
          Diagramme de classes
        </button>
      ) : null}
    </div>
  ) : null;
}

function ShownValues({ current: cur }: { current: ScreenNodeView }) {
  return cur.shows ? (
    <Part title={cur.id === 'v:constantes' ? 'Lesquelles' : 'Ce qu’il en voit'}>
      <div class="puces">
        {cur.shows.map((x) => (
          <code key={x} class="mot-code">
            {x}
          </code>
        ))}
      </div>
    </Part>
  ) : null;
}

function WholeScreen({ screen: s }: { screen: ScreenView }) {
  return (
    <>
      {R ? <Changed screen={s} /> : null}
      {s.nodes.length ? (
        <p class="soft">Choisissez une action ou une donnée : tout ce qui y est relié reste allumé.</p>
      ) : null}
      <Uses screen={s} side="agit" title="Il agit" />
      <Uses screen={s} side="voit" title="Il voit" />
      <div class="puces">
        {types.has(s.type) ? (
          <button class="btn" onClick={() => toClass(s)}>
            <Ico name="classes" />
            Diagramme de classes
          </button>
        ) : null}
      </div>
      <Part title="Dans le code">
        <div class="locs">
          <Where at={s.at} />
        </div>
      </Part>
    </>
  );
}
