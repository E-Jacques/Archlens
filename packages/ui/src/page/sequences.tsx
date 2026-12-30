// Cas d'usage sans écran : ce qui se passe quand une route est appelée, un message reçu ou une commande lancée.
import type { ScreenView, ScreenNodeView } from '@archlens/core/review/screens.ts';
import type { LaneView, Step, SequenceView } from '@archlens/core/review/sequences.ts';
import { useState } from 'preact/hooks';
import { Ico } from '../lib/icons.tsx';
import { n, plain, uniq } from '../lib/text.ts';
import { R, types, V, type SequenceRow } from './data.ts';
import { pname } from './map.ts';
import { MapScreen, Part, Segmented, Sign, Some, Stat, TONES, Where, type Kids, type Pad } from './parts.tsx';
import { sequenceSurface, stepsIn } from './sequence.ts';
import { showProject, showType } from './sheets.tsx';
import { go, openSheet, repaint, toClasses, ui } from './state.ts';
import { classOf } from './uml.ts';

const MOST_UNFILTERED = 8;
const MOST_OPEN = 16;

let split = false;

/** Vers le diagramme de classes, centré sur ce participant. */
function toClass(l: LaneView): void {
  if (l.type && types.has(l.type)) go('modules', `c:${l.type}`, 'classes');
  else if (l.type && classOf.has(l.type)) toClasses(undefined, l.type);
  else if (l.project !== undefined) go('modules', `m:${l.project}`, 'classes');
}

const laneSheet = (l: LaneView): void => {
  if (l.type && types.has(l.type)) return showType(l.type);
  if (l.kind === 'fichier' || !l.type) return showProject(l.project!);

  openSheet({
    body: () => (
      <>
        <header>
          <Stat of="retiré" />
          <h2 class="nom">{l.name}</h2>
        </header>
        <button class="btn" onClick={() => toClass(l)}>
          <Ico name="classes" />
          Voir dans le diagramme de classes
        </button>
      </>
    ),
  });
};

/** Où mène un appel vers l'extérieur : la route appelée, ou l'écran ouvert. */
export function Next({ to }: { to?: string }) {
  const q = V.sequences.find((x) => x.key === to);
  const s = V.screens.find((x) => x.key === to);

  return q ? (
    <button class="btn" onClick={() => go('sequences', q.key)}>
      <Ico name="sequences" />
      Suivre dans l’API
    </button>
  ) : s ? (
    <button class="btn" onClick={() => go('sequences', `scr:${s.key}`)}>
      <Ico name="next" />
      {`Ouvrir « ${s.title} »`}
    </button>
  ) : null;
}

function StepSheet({ sequence: q, step: s, from }: { sequence: SequenceRow; step: Step; from: string }) {
  const lane = (id: string) => q.lanes.find((l) => l.id === id)!;

  const One = ({ lane: l }: { lane: LaneView }) =>
    l.kind === 'classe' || l.kind === 'fichier' ? (
      <button class="puce" onClick={() => laneSheet(l)}>
        {l.name}
        {l.status ? <span class="soft">{` ${l.status}`}</span> : null}
      </button>
    ) : (
      <b>{l.name}</b>
    );

  return (
    <>
      <header>
        {s.status ? <Stat of={s.status} /> : null}
        <h2 class="nom">{s.text}</h2>
      </header>
      <div class="puces">
        <One lane={lane(from)} />
        <Ico name="next" />
        <One lane={lane(s.to)} />
      </div>
      <StepChange step={s} />
      <Next to={s.next} />
      {s.inside ? (
        <p>
          {s.status ? 'Son fonctionnement change aussi.' : 'L’appel est le même, mais ce qu’il fait change.'}
        </p>
      ) : null}
      <Part title="Dans le code">
        <div class="locs">
          <Where at={s.at} />
          {s.def && (s.def.file !== s.at.file || s.def.line !== s.at.line) ? <Where at={s.def} /> : null}
        </div>
      </Part>
    </>
  );
}

function StepChange({ step: s }: { step: Step }) {
  return s.was ? (
    <Part title="Ce qui change">
      <p class="soft">Avant</p>
      <code>{s.was.sig}</code>
      <p class="soft">Maintenant</p>
      <code>{s.sig}</code>
    </Part>
  ) : s.sig !== s.text ? (
    <Part title="Signature">
      <code>{s.sig}</code>
    </Part>
  ) : null;
}

const Row = ({ sequence: q, here }: { sequence: SequenceRow; here: boolean }) => (
  <button
    class={`ligne${here ? ' ici' : ''}${q.status ? ` ${TONES[q.status]}` : ''}`}
    aria-current={here ? 'true' : undefined}
    onClick={() => go('sequences', q.key)}
  >
    {q.status ? <Sign of={q.status} /> : null}
    <span class="grow">
      <b>{q.label}</b>
      <span class="soft">{q.was ? `était ${q.was}` : n(Math.max(0, stepsIn([q.call]) - 1), 'appel')}</span>
    </span>
  </button>
);

function List({ current: cur }: { current: SequenceRow }) {
  const [text, setText] = useState('');
  const s = plain(text);

  const hit = V.sequences.filter((q) =>
    plain(`${q.label} ${pname(q.project)} ${q.lanes.map((l) => l.name).join(' ')}`).includes(s),
  );

  const changed = hit.filter((q) => q.status);
  const rest = hit.filter((q) => !q.status);

  return (
    <>
      {V.sequences.length > MOST_UNFILTERED ? (
        <input
          type="search"
          placeholder="Une route, une commande, un message, une classe"
          aria-label="Filtrer les séquences"
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
        />
      ) : null}
      <ChangedSequences changed={changed} current={cur} search={s} />
      <OtherSequences rest={rest} search={s} current={cur} />
      {!hit.length && !R ? <p class="soft">Rien ne correspond.</p> : null}
    </>
  );
}

function ChangedSequences({
  changed,
  current: cur,
  search: s,
}: {
  changed: SequenceView[];
  current: SequenceView;
  search: string;
}) {
  return R ? (
    <section class="touches">
      <h2>Ce que la branche change</h2>
      {changed.length ? (
        <div class="pan">
          <Some of={changed} max={30}>
            {(q) => <Row key={q.key} sequence={q} here={q === cur} />}
          </Some>
        </div>
      ) : (
        <p class="soft">{s ? 'Rien ne correspond.' : 'Aucune séquence ne change.'}</p>
      )}
    </section>
  ) : null;
}

function OtherSequences({
  rest,
  search: s,
  current: cur,
}: {
  rest: SequenceView[];
  search: string;
  current: SequenceView;
}) {
  return rest.length ? (
    <section class="touches">
      <h2>{R ? 'Sans changement' : 'Toutes les séquences'}</h2>
      {uniq(rest.map((q) => q.project)).map((p) => {
        const xs = rest.filter((q) => q.project === p);

        return (
          <details key={p} open={!!s || xs.includes(cur) || (!R && rest.length < MOST_OPEN) || undefined}>
            <summary>
              {pname(p)}
              <span class="soft">{` ${xs.length}`}</span>
            </summary>
            <div class="suites">
              <Some of={xs} max={40}>
                {(q) => <Row key={q.key} sequence={q} here={q === cur} />}
              </Some>
            </div>
          </details>
        );
      })}
    </section>
  ) : null;
}

export const sides = () =>
  R ? (
    <Segmented
      options={[
        ['une', 'Fusionné'],
        ['deux', 'Côte à côte'],
      ]}
      value={split ? 'deux' : 'une'}
      label="Affichage"
      onPick={(v) => {
        split = v === 'deux';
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
export const isSplit = (): boolean => !!R && split;
export const drawSequence = (q: SequenceRow) => (pad: Pad) =>
  sequenceSurface(q, {
    padding: pad,
    split: isSplit(),
    names: [V.base ?? '', V.head ?? V.label],
    onlane: laneSheet,
    onlink: toClass,
    onstep: (s, from) => openSheet({ body: () => <StepSheet sequence={q} step={s} from={from} /> }),
  });

export function Sequences({ focus, apps }: { focus?: string; apps: Kids }) {
  const cur = V.sequences.find((q) => q.key === focus) ?? V.sequences.find((q) => q.status) ?? V.sequences[0];

  const from = V.screens.flatMap((s) =>
    s.nodes.filter((n) => n.next === cur.key).map((n) => [s, n] as const),
  );

  const counts = Object.keys(TONES)
    .map((k) => [k, cur.lanes.filter((l) => l.status === k).length] as const)
    .filter(([, c]) => c);

  const top = (
    <>
      {apps}
      {sides()}
      {folds()}
    </>
  );

  const panel = (
    <>
      <SequenceHead current={cur} counts={counts} />
      <Callers from={from} />
      {cur.cut ? <p class="soft">Séquence très longue : la fin n’est pas montrée.</p> : null}
      <List current={cur} />
    </>
  );

  return (
    <MapScreen
      id={`seq|${cur.key}|${isSplit()}`}
      draw={drawSequence(cur)}
      top={top}
      panel={panel}
      label="Cas d’usage"
    />
  );
}

function SequenceHead({
  current: cur,
  counts,
}: {
  current: SequenceView;
  counts: (readonly [string, number])[];
}) {
  return (
    <div class="apercu" data-apercu="1">
      <p class="soft">{`${{ http: 'Route', message: 'Message écouté', commande: 'Commande', action: 'Action' }[cur.kind]}, ${cur.tech}, ${pname(cur.project)}`}</p>
      <h1 class="nom">{cur.label}</h1>
      {cur.was ? <p class="soft">{`Avant : ${cur.was}`}</p> : null}
      {R ? (
        <p>
          {cur.status ? <Stat of={cur.status} /> : <span class="soft">Cette séquence ne change pas.</span>}
          {counts.length ? (
            <span class="soft">{` ${n(counts[0][1], `participant ${counts[0][0]}`, `participants ${counts[0][0]}s`)}${counts
              .slice(1)
              .map(([k, c]) => `, ${c} ${k}${c > 1 ? 's' : ''}`)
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
          {([s, n]) => (
            <button key={s.key} class="puce" onClick={() => go('sequences', `scr:${s.key}::${n.id}`)}>
              {s.title}
            </button>
          )}
        </Some>
      </div>
    </section>
  ) : null;
}
