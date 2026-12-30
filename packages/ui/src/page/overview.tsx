// Vue d'ensemble : la carte des changements d'une branche, ou celle du dépôt.
import type { TouchedModule } from '@archlens/core/review/delta.ts';
import { useState } from 'preact/hooks';
import { HOST } from '../lib/host.ts';
import { Icon, type IconName } from '../lib/icons.tsx';
import { capital, lastOf, counted } from '../lib/text.ts';
import { toast } from '../lib/actions.ts';
import {
  DELTA,
  points,
  REVIEW,
  ROLE,
  SEVERITIES,
  VIEW,
  type DeltaLink,
  type FindingRow,
  type Relation,
  type Touch,
} from './data.ts';
import {
  alarmed,
  deltaMap,
  kindLabel,
  moduleName,
  SEEN,
  touchedModules,
  touches,
  touchesFor,
  touchesOf,
} from './delta.ts';
import { exchanges } from './exchanges-model.ts';
import { code, repoMap, stackOf, type RepoMapOptions } from './map.ts';
import { typesOf } from './classes.ts';
import {
  Link,
  Locations,
  MapScreen,
  Rich,
  Segmented,
  Severity,
  SIGNS,
  Tag,
  TONES,
  type Children,
  type Pad,
} from './parts.tsx';
import {
  showChanges,
  showLink,
  showProject,
  showRelation,
  showSystem,
  showTouch,
  showType,
} from './sheets.tsx';
import {
  go,
  inClasses,
  judged,
  openVisit,
  repaint,
  saved,
  setView,
  toClasses,
  toRead,
  ui,
  VERDICT,
  verdictOf,
  type Surface,
} from './state.ts';
import { classOf, umlClasses } from './uml.ts';

const FIRST_MINOR_SEVERITY = 3;
const MOST_OPEN_MODULES = 4;
/** Combien d'éléments chaque liste montre avant « et N autres ». */
const MOST = { changed: 40, toRead: 12, names: 10, places: 4, cards: 5, systems: 12, quiet: 80 };
const LEGEND_LINE = { withArrow: 38, plain: 48 };

const FINAL_PERIOD = /\.$/;

const VERDICT_ICON: Record<string, IconName> = { bloquant: 'critique', 'à discuter': 'haute', fluide: 'ok' };
const seen = SEEN;
const minor = VIEW.findings.filter((finding) => SEVERITIES.indexOf(finding.severity) >= FIRST_MINOR_SEVERITY);

export const drawDelta = deltaMap;
const drawRepo = repoMap;

export const repoSurface =
  (more: RepoMapOptions = {}) =>
  (pad: Pad): Surface =>
    drawRepo({
      relief: ui.view === 'relief',
      padding: pad,
      onmodule: showProject,
      onsystem: showSystem,
      onflow: (key: string) => go('echanges', key),
      onfinding: (index: number) => {
        const at = points.findIndex((entry) => entry.index === index);

        if (at >= 0) go('revue', String(at + 1));
      },
      ...more,
    });
export const ViewSwitch = () => (
  <Segmented
    options={[
      ['relief', 'Relief'],
      ['plan', 'Vue du dessus'],
    ]}
    value={ui.view}
    onPick={setView}
    label="Affichage de la carte"
  />
);

export interface Scope {
  ids: string[];
  modules: string[];
}

/** Ce qu'un constat désigne sur la carte des changements. */
export function scope(finding: FindingRow): Scope | undefined {
  const ids: string[] = touchesFor(finding).map((touch: Touch) => touch.id);
  const modules = finding.modules.filter((module) => touchedModules.has(module));

  return ids.length || modules.length
    ? {
        ids,
        modules: ids.length
          ? [...new Set([...modules, ...ids.map((id) => touches.get(id)!.project)])]
          : modules,
      }
    : undefined;
}

/** Choisit un élément : la carte s'en approche, sa fiche s'ouvre. */
export const pick = (target: { id: string }): void => {
  if (touches.has(target.id)) showTouch(target.id, true);
  else showType(target.id, true);
};

/** L'élément vient d'être touché sur la carte : inutile de la déplacer. */
export const pickOnly = (target: { id: string }): void =>
  touches.has(target.id) ? showTouch(target.id) : showType(target.id);

/** Combien d'éléments de ce statut sont à l'écran. */
function tally(text: string): number {
  if (inClasses()) return umlClasses(ui.umlOf).filter((classNode) => classNode.status === text).length;

  return (
    DELTA!.touches.filter((touch) => touch.status === text).length +
    DELTA!.modules.filter((module) => module.status === text && !touchesOf(module.id).length).length
  );
}

/** Légende et filtre à la fois. */
function LegendFilter() {
  const [off, setOff] = useState<string[]>([]);

  const flip = (text: string) => {
    const next = off.includes(text) ? off.filter((item) => item !== text) : [...off, text];

    setOff(next);
    ui.map?.show?.(new Set(Object.keys(TONES).filter((key) => !next.includes(key))));
  };

  return (
    <div class="legende" role="group" aria-label="Éléments montrés">
      {Object.keys(TONES)
        .filter(tally)
        .map((key) => {
          const count = tally(key);

          return (
            <button
              key={key}
              class={`pastille ${TONES[key]}`}
              aria-pressed={!off.includes(key)}
              title={`Montrer ou cacher : ${seen[key][1]}`}
              onClick={() => flip(key)}
            >
              <b>{SIGNS[key]}</b>
              {` ${count} ${inClasses() ? `${seen[key][0]}e${count > 1 ? 's' : ''}` : seen[key][count > 1 ? 1 : 0]}`}
            </button>
          );
        })}
    </div>
  );
}

export const TouchRow = ({ touch }: { touch: Touch }) => (
  <button class={`touche-ligne ${TONES[touch.status]}`} onClick={() => pick(touch)}>
    <b class="signe" aria-label={touch.status}>
      {SIGNS[touch.status]}
    </b>
    <span class="grow">
      <b>{touch.name}</b>
      <span class="soft">{`${kindLabel(touch)}${touch.parts[0] ? ` : ${touch.parts[0].text}${touch.parts.length > 1 ? `, +${touch.parts.length - 1}` : ''}` : ''}`}</span>
    </span>
    {alarmed.has(touch.id) ? (
      <span class="mal" title="Un point à examiner en parle">
        <Icon name="haute" size={18} />
      </span>
    ) : null}
  </button>
);

/** La carte en toutes lettres : même contenu, lisible au clavier et au lecteur d'écran. */
function TouchList() {
  const uml = inClasses();

  const listed = (id: string): Touch[] =>
    touchesOf(id).filter((touch: Touch) => !uml || classOf.has(touch.id));

  const modules = DELTA!.modules.filter(
    (module) =>
      module.status && (!uml || (listed(module.id).length && (!ui.umlOf || module.id === ui.umlOf))),
  );

  const others = uml && !ui.umlOf ? DELTA!.touches.filter((touch) => !classOf.has(touch.id)).length : 0;

  return (
    <section class="touches">
      <h2>{uml ? 'Classes touchées' : 'Ce qui change'}</h2>
      <OthersNote others={others} />
      {modules.map((module) => {
        const touches = listed(module.id);

        return (
          <ModuleTouches key={`${module.id}${uml}`} modules={modules} module={module} touches={touches} />
        );
      })}
      {!modules.length && !uml ? (
        <p class="soft">Aucun élément de code ne change de fonctionnement.</p>
      ) : null}
    </section>
  );
}

function OthersNote({ others }: { others: number }) {
  return others ? (
    <p class="soft">
      {`${counted(others, 'autre changement', 'autres changements')} hors des classes (routes, fonctions, configuration) : `}
      <Link
        onClick={() => {
          ui.look = 'carte';
          repaint();
        }}
      >
        voir la carte
      </Link>
    </p>
  ) : null;
}

function ModuleTouches({
  modules,
  module,
  touches,
}: {
  modules: TouchedModule[];
  module: TouchedModule;
  touches: Touch[];
}) {
  return (
    <details open={modules.length < MOST_OPEN_MODULES + 1 || undefined}>
      <summary>
        <span class={`signe ${TONES[module.status!]}`}>{SIGNS[module.status!]}</span>
        {` ${module.name} `}
        <span class="soft">{touches.length || ''}</span>
      </summary>
      <div>
        <Link onClick={() => showChanges(module.id, true)}>Voir le module</Link>
        {touches.slice(0, MOST.changed).map((touch) => (
          <TouchRow key={touch.id} touch={touch} />
        ))}
        {touches.length > MOST.changed ? (
          <p class="soft">{`et ${touches.length - MOST.changed} autres sur la carte`}</p>
        ) : null}
      </div>
    </details>
  );
}

function ReadingList() {
  const [all, setAll] = useState(false);

  if (!REVIEW!.files.length) return null;

  return (
    <div class="a-lire">
      <p class="soft">{`${counted(REVIEW!.files.length, 'fichier modifié', 'fichiers modifiés')} en tout.`}</p>
      <ol class="lecture">
        {(all ? toRead : toRead.slice(0, MOST.toRead)).map((file, index) => (
          <li key={file.path}>
            <button
              class={`fichier${saved.read[file.path] ? ' lu' : ''}`}
              title={`${file.path}\n${file.reasons.join('\n')}`}
              onClick={() =>
                VIEW.projects.some((project) => project.id === file.project)
                  ? showProject(file.project, 'fichiers')
                  : showChanges(file.project)
              }
            >
              <span class="soft">{saved.read[file.path] ? <Icon name="ok" size={14} /> : index + 1}</span>
              {lastOf(file.path)}
            </button>
          </li>
        ))}
        {!all && toRead.length > MOST.toRead ? (
          <li>
            <Link onClick={() => setAll(true)}>{`Voir les ${toRead.length - MOST.toRead} autres`}</Link>
          </li>
        ) : null}
      </ol>
    </div>
  );
}

function Facts() {
  const rows: [string, string[]][] = factRows();

  if (!rows.length) return null;

  return (
    <Fold title="Dépendances, contrats et patterns">
      <dl class="faits">
        {rows.map(([label, names]) => (
          <>
            <dt>{label}</dt>
            <dd>
              {names.slice(0, MOST.names).map((name) => (
                <Tag>{name}</Tag>
              ))}
              {names.length > MOST.names ? <span class="soft">{`+${names.length - MOST.names}`}</span> : null}
            </dd>
          </>
        ))}
      </dl>
    </Fold>
  );
}

const Fold = ({ title, children }: { title: string; children: Children }) => (
  <details class="pan">
    <summary>{title}</summary>
    {children}
  </details>
);

const Minor = ({ finding }: { finding: FindingRow }) => (
  <div class="mineur">
    <b>{finding.title}</b>
    <p>
      <Rich>{finding.detail}</Rich>
    </p>
    <p class="soft">
      <Rich>{finding.recommendation}</Rich>
    </p>
    {finding.locs.length ? <Locations of={finding.locs.slice(0, MOST.places)} /> : null}
  </div>
);

function factRows() {
  const review = REVIEW!;

  const of = (text: string) =>
    review.interfaces
      .filter((interfaceChange) => interfaceChange.status === text)
      .map(
        (interfaceChange) =>
          `${interfaceChange.project} ${ROLE[interfaceChange.role]} ${interfaceChange.channel ?? interfaceChange.label}`,
      );

  return (
    [
      ['Modules ajoutés', review.modulesAdded],
      ['Modules supprimés', review.modulesRemoved],
      ['Nouvelles dépendances', review.refsAdded.map((edge) => `${edge.from} → ${edge.to}`)],
      ['Dépendances retirées', review.refsRemoved.map((edge) => `${edge.from} → ${edge.to}`)],
      ['Échanges ajoutés', of('ajoutée')],
      ['Échanges retirés', of('supprimée')],
      ['Contrats modifiés', of('contrat modifié')],
      ['Patterns apparus', review.patterns.added],
      ['Patterns disparus', review.patterns.removed],
      ['Patterns modifiés', review.patterns.changed.map((change) => change.name)],
    ] as [string, string[]][]
  ).filter(([, names]) => names.length);
}

/** Rien à dessiner : le dire, plutôt qu'une carte vide. */
function noChange(): Surface {
  const element = document.createElement('div');

  element.className = 'rien';
  const some = DELTA!.modules.length;
  const [otherElement, innerElement] = [document.createElement('b'), document.createElement('p')];

  otherElement.textContent = some ? 'Aucune classe ne change' : 'Aucun élément de code ne change';
  innerElement.className = 'soft';

  innerElement.textContent = some
    ? 'Les changements portent sur autre chose : la carte les montre.'
    : DELTA!.quiet.length
      ? `${counted(DELTA!.quiet.length, 'fichier modifié', 'fichiers modifiés')}, sans effet sur le fonctionnement.`
      : 'Les deux branches font la même chose.';

  element.append(otherElement, innerElement);

  return Object.assign(element, { zoom() {}, fit() {}, light() {}, show() {} });
}

function Card({ onClick, target, children }: { onClick: () => void; target?: unknown; children: Children }) {
  const on = () => ui.map?.light(target);
  const off = () => ui.map?.light();

  return (
    <button
      class="carte"
      onClick={onClick}
      {...(target ? { onMouseEnter: on, onMouseLeave: off, onFocus: on, onBlur: off } : {})}
    >
      {children}
    </button>
  );
}

/** Un point à examiner par carte ; au-delà de cinq, la suite est repliée. */
function pointCards(branch: boolean): Children[] {
  const cards: Children[] = (branch || !REVIEW ? points : []).map(({ finding, index }, at) => {
    const verdict = verdictOf(finding);

    return (
      <Card
        key={index}
        target={branch ? scope(finding) : { finding: index }}
        onClick={() => go('revue', String(at + 1))}
      >
        <Severity of={finding.severity} />
        <span>{finding.title}</span>
        {verdict ? (
          <span class="avis-donne">
            <Icon name={VERDICT[verdict][1]} size={16} />
            {VERDICT[verdict][0]}
          </span>
        ) : null}
      </Card>
    );
  });

  if (cards.length > MOST.cards) {
    const more = cards.splice(MOST.cards - 1);

    cards.push(
      <details class="suite">
        <summary>{`${more.length} autres points`}</summary>
        {more}
      </details>,
    );
  }

  return cards;
}

/** Ce qu'il y a à découvrir dans le dépôt : ses systèmes, ses échanges et ses patterns. */
function depotCards(): Children[] {
  const cards: Children[] = [
    ...VIEW.systems.slice(0, MOST.systems).map((system) => (
      <Card key={system.id} target={{ system: system.id }} onClick={() => showSystem(system.id)}>
        <b>{system.name}</b>
        <span class="soft">{`${counted(system.modules.length, 'module')}, ${counted(system.modules.flatMap(typesOf).length, 'classe')} en ${stackOf(system.modules)}`}</span>
      </Card>
    )),
  ];

  if (VIEW.interfaces.length)
    cards.push(
      <Card onClick={() => go('echanges')}>
        <b>Échanges</b>
        <span class="soft">{`${counted(exchanges().length, 'route ou message', 'routes et messages')} entre modules ou vers l’extérieur`}</span>
      </Card>,
    );
  const known = VIEW.patterns.filter((pattern) => !pattern.missing).length;

  if (known)
    cards.push(
      <Card onClick={() => go('patterns')}>
        <b>Patterns</b>
        <span class="soft">{`${counted(known, 'façon de faire reconnue', 'façons de faire reconnues')} dans le code`}</span>
      </Card>,
    );

  return cards;
}

function Cards({ branch }: { branch: boolean }) {
  const cards = [...pointCards(branch), ...(branch ? [] : depotCards())];

  return cards.length ? (
    <section
      class="cartes"
      aria-label={branch ? 'Points à examiner, du plus grave au moins grave' : 'Pour découvrir le dépôt'}
    >
      {branch ? <h2>À examiner</h2> : null}
      {cards}
    </section>
  ) : null;
}

/** Comment lire les traits, dessinés comme dans le diagramme. */
const UmlKey = () => (
  <details class="pan traits">
    <summary>Lire les traits</summary>
    <ul>
      {(
        [
          [0, 1, 'hérite de'],
          [1, 1, 'réalise une interface'],
          [0, 0, 'contient'],
          [1, 0, 'crée ou utilise'],
        ] as const
      ).map(([dash, triangle, text]) => (
        <li key={text}>
          <svg
            width="54"
            height="18"
            viewBox="0 0 54 18"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path
              d={`M2 9h${triangle ? LEGEND_LINE.withArrow : LEGEND_LINE.plain}`}
              stroke-dasharray={dash ? '5 4' : undefined}
            />
            <path d={triangle ? 'M40 3l12 6-12 6z' : 'M43 3l8 6-8 6'} />
          </svg>
          {text}
        </li>
      ))}
    </ul>
    <p class="soft">
      Un trait gris n’a pas changé. Une classe en pointillés non plus : elle est là parce qu’une relation avec
      elle change.
    </p>
  </details>
);

/** Refait l'analyse, quand l'application sait le faire. */
function Refresh() {
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);

    try {
      await HOST!.refresh!();
    } catch (error) {
      toast((error as Error).message);
      setBusy(false);
    }
  };

  return (
    <button class="btn" disabled={busy} onClick={run}>
      {busy ? 'Analyse en cours…' : 'Relire le code'}
    </button>
  );
}

const changesSurface = (uml: boolean) => (pad: Pad) =>
  drawDelta({
    padding: pad,
    uml,
    only: ui.umlOf,
    keep: uml ? ui.umlAt : ui.mapAt,
    onpick: pickOnly,
    onmodule: (id) => showChanges(id),
    onlink: (link) => (uml ? showRelation(link as Relation) : showLink(link as DeltaLink)),
  });

/** Le texte du bouton qui mène à la visite, selon ce qui est déjà jugé. */
function visitLabel(): string {
  const done = judged();

  return !done
    ? `Visiter ${points.length > 1 ? `les ${points.length} points` : 'le point à voir'}`
    : done === points.length
      ? 'Voir le bilan'
      : `Reprendre la visite (${done} sur ${points.length})`;
}

function MainAction({ branch }: { branch: boolean }) {
  return !branch ? (
    <button class="cta" onClick={() => go('modules')}>
      Explorer les modules
      <Icon name="next" />
    </button>
  ) : points.length ? (
    <button class="cta" onClick={openVisit}>
      {visitLabel()}
      <Icon name="next" />
    </button>
  ) : (
    <p>Aucun contrat rompu, aucune règle enfreinte.</p>
  );
}

function WhatToSee({ branch, uml }: { branch: boolean; uml: boolean }) {
  return branch ? (
    <>
      <TouchList />
      {uml ? <UmlKey /> : null}
    </>
  ) : (
    <p class="soft">
      Touchez un bloc pour savoir à quoi il sert et voir ses classes, ou un plateau pour le système entier.
    </p>
  );
}

function OverviewPanel({ branch, uml }: { branch: boolean; uml: boolean }) {
  const quiet = branch ? DELTA!.quiet : [];

  return (
    <>
      <OverviewHead branch={branch} />
      <MainAction branch={branch} />
      {!branch && !REVIEW && points.length ? (
        <button class="btn" onClick={openVisit}>{`Visiter les ${points.length} points à examiner`}</button>
      ) : null}
      <WhatToSee branch={branch} uml={uml} />
      <Cards branch={branch} />
      {branch && toRead.length ? (
        <Fold title={`Fichiers à lire, dans l’ordre (${toRead.length})`}>
          <ReadingList />
        </Fold>
      ) : null}
      <QuietFiles quiet={quiet} />
      {branch ? <Facts /> : null}
      {minor.length && (branch || !REVIEW) ? (
        <Fold title={counted(minor.length, 'point mineur', 'points mineurs')}>
          {minor.map((finding, index) => (
            <Minor key={index} finding={finding} />
          ))}
        </Fold>
      ) : null}
      <ResolvedFindings branch={branch} />
      {branch && REVIEW!.preexisting ? (
        <p class="soft">{`${counted(REVIEW!.preexisting, 'autre point existait', 'autres points existaient')} déjà avant la branche.`}</p>
      ) : null}
      <ReadingLimits />
    </>
  );
}

export function Overview() {
  const branch = !!REVIEW && !ui.repoOnly;
  const uml = inClasses();
  const empty = branch && (!DELTA!.modules.length || (uml && !umlClasses(ui.umlOf).length));

  const draw = !branch ? repoSurface({ quiet: !!REVIEW }) : empty ? noChange : changesSurface(uml);

  const top = <OverviewTools uml={uml} branch={branch} />;

  return (
    <MapScreen
      id={branch ? `${ui.look}|${ui.umlOf ?? ''}` : `depot|${ui.view}`}
      draw={draw}
      top={top}
      panel={<OverviewPanel branch={branch} uml={uml} />}
      label={branch ? 'Résumé des changements' : 'Résumé du dépôt'}
    />
  );
}

function OverviewTools({ uml, branch }: { uml: boolean; branch: boolean }) {
  return (
    <>
      {REVIEW ? (
        <Segmented
          options={[
            ['carte', 'Carte'],
            ['classes', 'Classes'],
            ['depot', 'Dépôt entier'],
          ]}
          value={ui.repoOnly ? 'depot' : ui.look}
          label="Que regarder"
          onPick={(value) => {
            ui.repoOnly = value === 'depot';
            if (!ui.repoOnly) ui.look = value;
            if (value !== 'classes') ui.umlOf = undefined;
            repaint();
          }}
        />
      ) : null}
      {uml && ui.umlOf ? (
        <button class="btn cible" title="Montrer tous les modules" onClick={() => toClasses()}>
          {moduleName(ui.umlOf)}
          <Icon name="close" size={18} />
        </button>
      ) : null}
      {branch ? <LegendFilter key={`${ui.look}${ui.umlOf}`} /> : <ViewSwitch />}
      {HOST?.refresh ? <Refresh /> : null}
    </>
  );
}

function OverviewHead({ branch }: { branch: boolean }) {
  return (
    <div class="apercu" data-apercu="1">
      {VIEW.pr && branch ? (
        <p class="pr">
          <a href={VIEW.pr.url} target="_blank" rel="noopener">
            {`#${VIEW.pr.number}`}
            <Icon name="out" size={15} />
          </a>
          {` ${VIEW.pr.title}`}
        </p>
      ) : null}
      {branch ? (
        <>
          <p class={`verdict${REVIEW!.verdict.level === 'fluide' ? '' : ' mal'}`}>
            <Icon name={VERDICT_ICON[REVIEW!.verdict.level]} />
            {capital(REVIEW!.verdict.level)}
          </p>
          <h1>{REVIEW!.verdict.text.replace(FINAL_PERIOD, '')}</h1>
        </>
      ) : (
        <h1>{`${counted(code.length, 'module')} dans ${counted(VIEW.systems.length, 'système')}`}</h1>
      )}
    </div>
  );
}

function QuietFiles({ quiet }: { quiet: { path: string; why: string }[] }) {
  return quiet.length ? (
    <Fold title={`Sans effet sur le fonctionnement (${quiet.length})`}>
      <ul class="calmes">
        {quiet.slice(0, MOST.quiet).map((file) => (
          <li key={file.path} title={file.path}>
            <b>{lastOf(file.path)}</b>
            <span class="soft">{file.why}</span>
          </li>
        ))}
        {quiet.length > MOST.quiet ? <li class="soft">{`et ${quiet.length - MOST.quiet} autres`}</li> : null}
      </ul>
    </Fold>
  ) : null;
}

function ResolvedFindings({ branch }: { branch: boolean }) {
  return branch && REVIEW!.resolved.length ? (
    <Fold title={`Réglé par cette branche (${REVIEW!.resolved.length})`}>
      <ul>
        {REVIEW!.resolved.map((finding) => (
          <li>{finding.title}</li>
        ))}
      </ul>
    </Fold>
  ) : null;
}

function ReadingLimits() {
  return VIEW.warnings.length ? (
    <Fold title={`Limites de la lecture (${VIEW.warnings.length})`}>
      <p class="soft">
        archlens lit les fichiers du dépôt sans rien lancer ni construire. Le reste de l’analyse n’est pas
        touché.
      </p>
      <ul class="limites">
        {VIEW.warnings.map((warning) => (
          <li>{warning}</li>
        ))}
      </ul>
    </Fold>
  ) : null;
}
