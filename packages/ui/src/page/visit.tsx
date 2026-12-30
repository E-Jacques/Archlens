// Revue guidée : un point à la fois, puis le bilan.
import type { DecisionOption } from '@archlens/core/model.ts';
import { copy, save } from '../lib/actions.ts';
import { HOST } from '../lib/host.ts';
import { Icon } from '../lib/icons.tsx';
import { counted } from '../lib/text.ts';
import { DELTA, points, REVIEW, type FindingRow } from './data.ts';
import { GLOSSARY } from '../lib/glossary.ts';
import { systemOf } from './map.ts';
import type { DeltaOptions } from './delta.ts';
import { drawDelta, repoSurface, scope, ViewSwitch } from './overview.tsx';
import { Chip, Link, Locations, MapScreen, Page, Rich, Severity, type Pad } from './parts.tsx';
import { showChanges, showLink, showTouch } from './sheets.tsx';
import {
  count,
  go,
  judge,
  judged,
  reviewComment,
  step,
  ui,
  VERDICT,
  verdictOf,
  visitAt,
  type Verdict,
} from './state.ts';

const MANY_POINTS = 9;
const MOST_MODULES = 6;

const TERM: Record<string, string> = {
  'INTERFACE-SUPPRIMEE': 'route',
  'APPEL-SANS-ROUTE': 'route',
  'CONTRAT-MODIFIE': 'contrat',
  'FRONTIERE-NX': 'frontière',
  'CANAL-SANS-EMETTEUR': 'canal',
  'CANAL-SANS-ABONNE': 'canal',
  'CYCLE-PACKAGES': 'cycle',
  'CYCLE-MODULES': 'cycle',
  'NOUVEAU-MODULE': 'module',
};

const verdicts = Object.entries(VERDICT) as [Verdict, [string, Verdict]][];

function NothingToSee() {
  return (
    <Page title="Rien à examiner" lead="Aucun point ne demande votre avis.">
      <button class="cta" onClick={() => go('synthese')}>
        Retour à la vue d’ensemble
      </button>
    </Page>
  );
}

interface OpinionProps {
  finding: FindingRow;
  verdict: Verdict | undefined;
  at: number;
  many: boolean;
}

function Opinion({ finding: finding, verdict: verdict, at, many }: OpinionProps) {
  return (
    <div class="avis">
      <h2>{finding.ask ?? 'Qu’en pensez-vous ?'}</h2>
      <div class="avis-choix">
        {verdicts.map(([otherVerdict, [label, icon]], questionIndex) => (
          <VerdictChoice
            key={otherVerdict}
            verdict={verdict}
            choice={otherVerdict}
            icon={icon}
            label={label}
            index={questionIndex}
          />
        ))}
      </div>
      {finding.decision ? (
        <Link onClick={() => go('decisions', finding.decision!.question)}>Comparer les options</Link>
      ) : null}
      <div class="entre">
        <button class="fant" onClick={() => step(at - 1)} disabled={!at}>
          Précédent
        </button>
        <span class="soft court">
          {many ? `Point ${at + 1} sur ${points.length}` : 'Touches 1, 2, 3, ← et →'}
        </span>
        <button class="fant" onClick={() => step(at + 1)}>
          Passer
        </button>
      </div>
    </div>
  );
}

function PointPanel({ finding: finding, at, known }: { finding: FindingRow; at: number; known: string[] }) {
  const many = points.length > MANY_POINTS;
  const definition = GLOSSARY[TERM[finding.rule]];
  const verdict = verdictOf(finding);

  return (
    <>
      <div class="apercu" data-apercu="1">
        <Steps at={at} many={many} />
        <div class="grav-ligne">
          <Severity of={finding.severity} />
        </div>
        <h1 tabIndex={-1}>{finding.title}</h1>
      </div>
      <PointBody finding={finding} definition={definition} known={known} />
      <Opinion finding={finding} verdict={verdict} at={at} many={many} />
    </>
  );
}

/** Le point sur la carte des changements, cadré sur ce qu'il touche. */
const pointSurface = (area: DeltaOptions['frame']) => (pad: Pad) =>
  drawDelta({
    padding: pad,
    frame: area,
    onpick: (picked) => showTouch(picked.id),
    onmodule: (id) => showChanges(id),
    onlink: showLink as DeltaOptions['onlink'],
  });

export function Visit() {
  if (!points.length) return <NothingToSee />;
  const at = visitAt();

  if (at >= points.length) return <Report />;
  const { f: finding, i: index } = points[at];
  const known = finding.modules.filter((moduleId) => systemOf.has(moduleId));
  const area = DELTA && scope(finding);

  const draw = area
    ? pointSurface(area)
    : repoSurface({ frame: known.length ? { finding: index } : undefined });

  // Un panneau par point : il s'ouvre toujours à mi-hauteur, en haut de son texte.
  return (
    <MapScreen
      key={at}
      id={`${at}|${area ? '' : ui.view}`}
      draw={draw}
      at="moitié"
      panelClass=" panneau"
      panel={<PointPanel finding={finding} at={at} known={known} />}
      top={
        <>
          <button class="btn" onClick={() => go('synthese')}>
            <Icon name="close" size={18} />
            Quitter la visite
          </button>
          {area ? null : <ViewSwitch />}
        </>
      }
    />
  );
}

function Steps({ at, many }: { at: number; many: boolean }) {
  return (
    <div class="pas-liste" role="group" aria-label="Progression">
      {points.map((entry, index) => {
        const verdict = verdictOf(entry.f);

        return (
          <button
            key={index}
            class={`pas${index === at ? ' ici' : ''}${verdict ? ' fait' : ''}${many ? ' fin' : ''}`}
            aria-label={`Point ${index + 1} : ${entry.f.title}${verdict ? `, avis : ${VERDICT[verdict][0]}` : ''}`}
            title={entry.f.title}
            aria-current={index === at ? 'step' : 'false'}
            onClick={() => step(index)}
          >
            {many ? null : verdict ? <Icon name={VERDICT[verdict][1]} size={18} /> : index + 1}
          </button>
        );
      })}
      <button class="pas large" onClick={() => step(points.length)}>
        Bilan
      </button>
    </div>
  );
}

function PointBody({
  finding: finding,
  definition: definition,
  known,
}: {
  finding: FindingRow;
  definition: [string, string];
  known: string[];
}) {
  return (
    <div class="point">
      <p>
        <Rich>{finding.detail}</Rich>
      </p>
      {finding.why ? <p>{finding.why}</p> : null}
      <p class="faire">
        <b>{'Que faire. '}</b>
        <Rich>{finding.recommendation}</Rich>
      </p>
      {definition ? (
        <p class="soft def">
          <b>{definition[0]}</b>
          {` : ${definition[1][0].toLowerCase()}${definition[1].slice(1)}`}
        </p>
      ) : null}
      {known.length ? (
        <div class="puces">
          <span class="soft">Voir la fiche</span>
          {known.slice(0, MOST_MODULES).map((moduleId) => (
            <Chip key={moduleId} id={moduleId} />
          ))}
        </div>
      ) : null}
      {finding.locs.length ? (
        <details>
          <summary>{`Où dans le code (${finding.locs.length})`}</summary>
          <Locations of={finding.locs} />
        </details>
      ) : null}
    </div>
  );
}

interface VerdictChoiceProps {
  verdict: Verdict | undefined;
  choice: Verdict;
  icon: Verdict;
  label: string;
  index: number;
}

function VerdictChoice({
  verdict: verdict,
  choice: otherVerdict,
  icon,
  label,
  index: questionIndex,
}: VerdictChoiceProps) {
  return (
    <button
      class={`av${verdict === otherVerdict ? ' oui' : ''}`}
      aria-pressed={verdict === otherVerdict}
      onClick={() => judge(otherVerdict)}
    >
      <Icon name={icon} size={26} />
      <span>
        {label}
        <span class="nb">{` ${questionIndex + 1}`}</span>
      </span>
    </button>
  );
}

function Report() {
  const done = judged();
  const [fix, talk] = [count('fix'), count('talk')];

  const title =
    done < points.length
      ? `${done} avis sur ${points.length}`
      : fix
        ? 'Des corrections avant de fusionner'
        : talk
          ? 'À discuter avant de fusionner'
          : REVIEW
            ? 'La branche peut être fusionnée'
            : 'Rien à reprendre';

  const text = reviewComment();

  return (
    <div class="page bilan">
      <div class="cols">
        <Points title={title} done={done} fix={fix} talk={talk} />
        <Paste text={text} />
      </div>
    </div>
  );
}

interface PointsProps {
  title: string;
  done: number;
  fix: number;
  talk: number;
}

function Points({ title, done, fix, talk }: PointsProps) {
  return (
    <section>
      <h1>{title}</h1>
      <p class="gros">
        {done
          ? `${fix} à corriger, ${talk} à discuter, ${counted(count('ok'), 'voulu')}.`
          : 'Aucun avis donné pour l’instant.'}
      </p>
      {points.map(({ f: finding }, index) => {
        const verdict = verdictOf(finding);

        return (
          <button key={index} class="btn recap" onClick={() => step(index)}>
            <Icon name={verdict ? VERDICT[verdict][1] : 'none'} size={22} />
            <span class="grow">{finding.title}</span>
            <b>{verdict ? VERDICT[verdict][0] : 'Sans avis'}</b>
          </button>
        );
      })}
      <Link onClick={() => go('synthese')}>Retour à la vue d’ensemble</Link>
    </section>
  );
}

function Paste({ text }: { text: string }) {
  return (
    <section>
      <label for="texte-bilan">À coller dans la pull request</label>
      <textarea id="texte-bilan" readOnly value={text} />
      <button class="cta" onClick={() => copy(text, 'Compte rendu copié')}>
        <Icon name="copy" />
        Copier pour la pull request
      </button>
      {HOST?.share ? (
        <button class="btn" onClick={() => HOST!.share!(text)}>
          Partager
        </button>
      ) : (
        <button class="btn" onClick={() => save('revue.md', text, 'text/markdown')}>
          Télécharger en .md
        </button>
      )}
    </section>
  );
}
