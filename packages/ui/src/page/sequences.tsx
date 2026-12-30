// Cas d'usage sans écran : ce qui se passe quand une route est appelée, un message reçu ou une commande lancée.
import type { ScreenView, ScreenNodeView } from '@archlens/core/review/screens.ts';
import type { LaneView, Step, SequenceView } from '@archlens/core/review/sequences.ts';
import { useState } from 'preact/hooks';
import { Icon } from '../lib/icons.tsx';
import { counted, plain, unique } from '../lib/text.ts';
import { REVIEW, types, VIEW, type SequenceRow } from './data.ts';
import { projectName } from './map.ts';
import {
  MapScreen,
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
import { sequenceSurface, stepsIn } from './sequence.ts';
import { showProject, showType } from './sheets.tsx';
import { go, openSheet, repaint, toClasses, ui } from './state.ts';
import { classOf } from './uml.ts';

const MOST_UNFILTERED = 8;
const MOST_OPEN = 16;

let split = false;

/** Vers le diagramme de classes, centré sur ce participant. */
function toClass(lane: LaneView): void {
  if (lane.type && types.has(lane.type)) go('modules', `c:${lane.type}`, 'classes');
  else if (lane.type && classOf.has(lane.type)) toClasses(undefined, lane.type);
  else if (lane.project !== undefined) go('modules', `m:${lane.project}`, 'classes');
}

const laneSheet = (lane: LaneView): void => {
  if (lane.type && types.has(lane.type)) return showType(lane.type);
  if (lane.kind === 'fichier' || !lane.type) return showProject(lane.project!);

  openSheet({
    body: () => (
      <>
        <header>
          <Statistic of="retiré" />
          <h2 class="nom">{lane.name}</h2>
        </header>
        <button class="btn" onClick={() => toClass(lane)}>
          <Icon name="classes" />
          Voir dans le diagramme de classes
        </button>
      </>
    ),
  });
};

/** Où mène un appel vers l'extérieur : la route appelée, ou l'écran ouvert. */
export function Next({ to }: { to?: string }) {
  const sequence = VIEW.sequences.find((sequence) => sequence.key === to);
  const screen = VIEW.screens.find((screen) => screen.key === to);

  return sequence ? (
    <button class="btn" onClick={() => go('sequences', sequence.key)}>
      <Icon name="sequences" />
      Suivre dans l’API
    </button>
  ) : screen ? (
    <button class="btn" onClick={() => go('sequences', `scr:${screen.key}`)}>
      <Icon name="next" />
      {`Ouvrir « ${screen.title} »`}
    </button>
  ) : null;
}

function StepSheet({
  sequence: sequence,
  step: step,
  from,
}: {
  sequence: SequenceRow;
  step: Step;
  from: string;
}) {
  const lane = (id: string) => sequence.lanes.find((lane) => lane.id === id)!;

  const One = ({ lane: lane }: { lane: LaneView }) =>
    lane.kind === 'classe' || lane.kind === 'fichier' ? (
      <button class="puce" onClick={() => laneSheet(lane)}>
        {lane.name}
        {lane.status ? <span class="soft">{` ${lane.status}`}</span> : null}
      </button>
    ) : (
      <b>{lane.name}</b>
    );

  return (
    <>
      <header>
        {step.status ? <Statistic of={step.status} /> : null}
        <h2 class="nom">{step.text}</h2>
      </header>
      <div class="puces">
        <One lane={lane(from)} />
        <Icon name="next" />
        <One lane={lane(step.to)} />
      </div>
      <StepChange step={step} />
      <Next to={step.next} />
      {step.inside ? (
        <p>
          {step.status
            ? 'Son fonctionnement change aussi.'
            : 'L’appel est le même, mais ce qu’il fait change.'}
        </p>
      ) : null}
      <Part title="Dans le code">
        <div class="locs">
          <Where at={step.at} />
          {step.def && (step.def.file !== step.at.file || step.def.line !== step.at.line) ? (
            <Where at={step.def} />
          ) : null}
        </div>
      </Part>
    </>
  );
}

function StepChange({ step: step }: { step: Step }) {
  return step.was ? (
    <Part title="Ce qui change">
      <p class="soft">Avant</p>
      <code>{step.was.sig}</code>
      <p class="soft">Maintenant</p>
      <code>{step.sig}</code>
    </Part>
  ) : step.sig !== step.text ? (
    <Part title="Signature">
      <code>{step.sig}</code>
    </Part>
  ) : null;
}

const Row = ({ sequence: sequence, here }: { sequence: SequenceRow; here: boolean }) => (
  <button
    class={`ligne${here ? ' ici' : ''}${sequence.status ? ` ${TONES[sequence.status]}` : ''}`}
    aria-current={here ? 'true' : undefined}
    onClick={() => go('sequences', sequence.key)}
  >
    {sequence.status ? <Sign of={sequence.status} /> : null}
    <span class="grow">
      <b>{sequence.label}</b>
      <span class="soft">
        {sequence.was ? `était ${sequence.was}` : counted(Math.max(0, stepsIn([sequence.call]) - 1), 'appel')}
      </span>
    </span>
  </button>
);

function List({ current: current }: { current: SequenceRow }) {
  const [text, setText] = useState('');
  const needle = plain(text);

  const hit = VIEW.sequences.filter((sequence) =>
    plain(
      `${sequence.label} ${projectName(sequence.project)} ${sequence.lanes.map((lane) => lane.name).join(' ')}`,
    ).includes(needle),
  );

  const changed = hit.filter((sequence) => sequence.status);
  const rest = hit.filter((sequence) => !sequence.status);

  return (
    <>
      {VIEW.sequences.length > MOST_UNFILTERED ? (
        <input
          type="search"
          placeholder="Une route, une commande, un message, une classe"
          aria-label="Filtrer les séquences"
          value={text}
          onInput={(event) => setText(event.currentTarget.value)}
        />
      ) : null}
      <ChangedSequences changed={changed} current={current} search={needle} />
      <OtherSequences rest={rest} search={needle} current={current} />
      {!hit.length && !REVIEW ? <p class="soft">Rien ne correspond.</p> : null}
    </>
  );
}

function ChangedSequences({
  changed,
  current: current,
  search: needle,
}: {
  changed: SequenceView[];
  current: SequenceView;
  search: string;
}) {
  return REVIEW ? (
    <section class="touches">
      <h2>Ce que la branche change</h2>
      {changed.length ? (
        <div class="pan">
          <Some of={changed} max={30}>
            {(sequence) => <Row key={sequence.key} sequence={sequence} here={sequence === current} />}
          </Some>
        </div>
      ) : (
        <p class="soft">{needle ? 'Rien ne correspond.' : 'Aucune séquence ne change.'}</p>
      )}
    </section>
  ) : null;
}

function OtherSequences({
  rest,
  search: needle,
  current: current,
}: {
  rest: SequenceView[];
  search: string;
  current: SequenceView;
}) {
  return rest.length ? (
    <section class="touches">
      <h2>{REVIEW ? 'Sans changement' : 'Toutes les séquences'}</h2>
      {unique(rest.map((sequence) => sequence.project)).map((path) => {
        const sequences = rest.filter((sequence) => sequence.project === path);

        return (
          <details
            key={path}
            open={
              !!needle || sequences.includes(current) || (!REVIEW && rest.length < MOST_OPEN) || undefined
            }
          >
            <summary>
              {projectName(path)}
              <span class="soft">{` ${sequences.length}`}</span>
            </summary>
            <div class="suites">
              <Some of={sequences} max={40}>
                {(sequence) => <Row key={sequence.key} sequence={sequence} here={sequence === current} />}
              </Some>
            </div>
          </details>
        );
      })}
    </section>
  ) : null;
}

export const sides = () =>
  REVIEW ? (
    <Segmented
      options={[
        ['une', 'Fusionné'],
        ['deux', 'Côte à côte'],
      ]}
      value={split ? 'deux' : 'une'}
      label="Affichage"
      onPick={(layout) => {
        split = layout === 'deux';
        repaint();
      }}
    />
  ) : null;
export const folds = () => (
  <>
    <button class="btn" onClick={() => ui.map?.unfold?.(true)}>
      Tout déplier
    </button>
    <button class="btn" onClick={() => ui.map?.unfold?.(false)}>
      L’essentiel
    </button>
  </>
);
export const isSplit = (): boolean => !!REVIEW && split;
export const drawSequence = (sequence: SequenceRow) => (pad: Pad) =>
  sequenceSurface(sequence, {
    padding: pad,
    split: isSplit(),
    names: [VIEW.base ?? '', VIEW.head ?? VIEW.label],
    onlane: laneSheet,
    onlink: toClass,
    onstep: (step, from) =>
      openSheet({ body: () => <StepSheet sequence={sequence} step={step} from={from} /> }),
  });

export function Sequences({ focus, apps }: { focus?: string; apps: Kids }) {
  const current =
    VIEW.sequences.find((sequence) => sequence.key === focus) ??
    VIEW.sequences.find((sequence) => sequence.status) ??
    VIEW.sequences[0];

  const from = VIEW.screens.flatMap((screen) =>
    screen.nodes.filter((node) => node.next === current.key).map((node) => [screen, node] as const),
  );

  const counts = Object.keys(TONES)
    .map((key) => [key, current.lanes.filter((lane) => lane.status === key).length] as const)
    .filter(([, count]) => count);

  const top = (
    <>
      {apps}
      {sides()}
      {folds()}
    </>
  );

  const panel = (
    <>
      <SequenceHead current={current} counts={counts} />
      <Callers from={from} />
      {current.cut ? <p class="soft">Séquence très longue : la fin n’est pas montrée.</p> : null}
      <List current={current} />
    </>
  );

  return (
    <MapScreen
      id={`seq|${current.key}|${isSplit()}`}
      draw={drawSequence(current)}
      top={top}
      panel={panel}
      label="Cas d’usage"
    />
  );
}

function SequenceHead({
  current: current,
  counts,
}: {
  current: SequenceView;
  counts: (readonly [string, number])[];
}) {
  return (
    <div class="apercu" data-apercu="1">
      <p class="soft">{`${{ http: 'Route', message: 'Message écouté', commande: 'Commande', action: 'Action' }[current.kind]}, ${current.tech}, ${projectName(current.project)}`}</p>
      <h1 class="nom">{current.label}</h1>
      {current.was ? <p class="soft">{`Avant : ${current.was}`}</p> : null}
      {REVIEW ? (
        <p>
          {current.status ? (
            <Statistic of={current.status} />
          ) : (
            <span class="soft">Cette séquence ne change pas.</span>
          )}
          {counts.length ? (
            <span class="soft">{` ${counted(counts[0][1], `participant ${counts[0][0]}`, `participants ${counts[0][0]}s`)}${counts
              .slice(1)
              .map(([key, count]) => `, ${count} ${key}${count > 1 ? 's' : ''}`)
              .join('')}`}</span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

function Callers({ from }: { from: (readonly [ScreenView, ScreenNodeView])[] }) {
  return from.length ? (
    <section class="touches">
      <h2>Appelée par</h2>
      <div class="puces">
        <Some of={from} max={8}>
          {([screen, node]) => (
            <button
              key={screen.key}
              class="puce"
              onClick={() => go('sequences', `scr:${screen.key}::${node.id}`)}
            >
              {screen.title}
            </button>
          )}
        </Some>
      </div>
    </section>
  ) : null;
}
