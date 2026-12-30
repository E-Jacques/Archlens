// Revue guidée : un point à la fois, puis le bilan.
import type { DecisionOption } from '@archlens/core/model.ts';
import { copy, save } from '../lib/actions.ts';
import { HOST } from '../lib/host.ts';
import { Ico } from '../lib/icons.tsx';
import { n } from '../lib/text.ts';
import { D, points, R, type FindingRow } from './data.ts';
import { GLOSSARY } from '../lib/glossary.ts';
import { systemOf } from './map.ts';
import type { DeltaOptions } from './delta.ts';
import { drawDelta, repoSurface, scope, ViewSwitch } from './overview.tsx';
import { Chip, Link, Locs, MapScreen, Page, Rich, Severity, type Pad } from './parts.tsx';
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

function Opinion({ finding: f, verdict: v, at, many }: OpinionProps) {
  return (
    <div class="avis">
      <h2>{f.ask ?? 'Qu’en pensez-vous ?'}</h2>
      <div class="avis-choix">
        {verdicts.map(([k, [label, icon]], q) => (
          <VerdictChoice key={k} verdict={v} choice={k} icon={icon} label={label} index={q} />
        ))}
      </div>
      {f.decision ? (
        <Link onClick={() => go('decisions', f.decision!.question)}>Comparer les options</Link>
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

function PointPanel({ finding: f, at, known }: { finding: FindingRow; at: number; known: string[] }) {
  const many = points.length > MANY_POINTS;
  const def = GLOSSARY[TERM[f.rule]];
  const v = verdictOf(f);

  return (
    <>
      <div class="apercu" data-apercu="1">
        <Steps at={at} many={many} />
        <div class="grav-ligne">
          <Severity of={f.severity} />
        </div>
        <h1 tabIndex={-1}>{f.title}</h1>
      </div>
      <PointBody finding={f} definition={def} known={known} />
      <Opinion finding={f} verdict={v} at={at} many={many} />
    </>
  );
}

/** Le point sur la carte des changements, cadré sur ce qu'il touche. */
const pointSurface = (area: DeltaOptions['frame']) => (pad: Pad) =>
  drawDelta({
    padding: pad,
    frame: area,
    onpick: (t) => showTouch(t.id),
    onmodule: (id) => showChanges(id),
    onlink: showLink as DeltaOptions['onlink'],
  });

export function Visit() {
  if (!points.length) return <NothingToSee />;
  const at = visitAt();

  if (at >= points.length) return <Report />;
  const { f, i } = points[at];
  const known = f.modules.filter((m) => systemOf.has(m));
  const area = D && scope(f);

  const draw = area ? pointSurface(area) : repoSurface({ frame: known.length ? { finding: i } : undefined });

  // Un panneau par point : il s'ouvre toujours à mi-hauteur, en haut de son texte.
  return (
    <MapScreen
      key={at}
      id={`${at}|${area ? '' : ui.view}`}
      draw={draw}
      at="moitié"
      panelClass=" panneau"
      panel={<PointPanel finding={f} at={at} known={known} />}
      top={
        <>
          <button class="btn" onClick={() => go('synthese')}>
            <Ico name="close" size={18} />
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
      {points.map((p, k) => {
        const x = verdictOf(p.f);

        return (
          <button
            key={k}
            class={`pas${k === at ? ' ici' : ''}${x ? ' fait' : ''}${many ? ' fin' : ''}`}
            aria-label={`Point ${k + 1} : ${p.f.title}${x ? `, avis : ${VERDICT[x][0]}` : ''}`}
            title={p.f.title}
            aria-current={k === at ? 'step' : 'false'}
            onClick={() => step(k)}
          >
            {many ? null : x ? <Ico name={VERDICT[x][1]} size={18} /> : k + 1}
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
  finding: f,
  definition: def,
  known,
}: {
  finding: FindingRow;
  definition: [string, string];
  known: string[];
}) {
  return (
    <div class="point">
      <p>
        <Rich>{f.detail}</Rich>
      </p>
      {f.why ? <p>{f.why}</p> : null}
      <p class="faire">
        <b>{'Que faire. '}</b>
        <Rich>{f.recommendation}</Rich>
      </p>
      {def ? (
        <p class="soft def">
          <b>{def[0]}</b>
          {` : ${def[1][0].toLowerCase()}${def[1].slice(1)}`}
        </p>
      ) : null}
      {known.length ? (
        <div class="puces">
          <span class="soft">Voir la fiche</span>
          {known.slice(0, MOST_MODULES).map((m) => (
            <Chip key={m} id={m} />
          ))}
        </div>
      ) : null}
      {f.locs.length ? (
        <details>
          <summary>{`Où dans le code (${f.locs.length})`}</summary>
          <Locs of={f.locs} />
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

function VerdictChoice({ verdict: v, choice: k, icon, label, index: q }: VerdictChoiceProps) {
  return (
    <button class={`av${v === k ? ' oui' : ''}`} aria-pressed={v === k} onClick={() => judge(k)}>
      <Ico name={icon} size={26} />
      <span>
        {label}
        <span class="nb">{` ${q + 1}`}</span>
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
          : R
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
          ? `${fix} à corriger, ${talk} à discuter, ${n(count('ok'), 'voulu')}.`
          : 'Aucun avis donné pour l’instant.'}
      </p>
      {points.map(({ f }, k) => {
        const v = verdictOf(f);

        return (
          <button key={k} class="btn recap" onClick={() => step(k)}>
            <Ico name={v ? VERDICT[v][1] : 'none'} size={22} />
            <span class="grow">{f.title}</span>
            <b>{v ? VERDICT[v][0] : 'Sans avis'}</b>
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
        <Ico name="copy" />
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
