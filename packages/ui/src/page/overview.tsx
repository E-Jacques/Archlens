// Vue d'ensemble : la carte des changements d'une branche, ou celle du dépôt.
import type { TouchedModule } from '@archlens/core/review/delta.ts';
import { useState } from 'preact/hooks';
import { HOST } from '../lib/host.ts';
import { Ico, type IconName } from '../lib/icons.tsx';
import { capital, lastOf, n } from '../lib/text.ts';
import { toast } from '../lib/actions.ts';
import {
  D,
  points,
  R,
  ROLE,
  SEV,
  V,
  type DeltaLink,
  type FindingRow,
  type Relation,
  type Touch,
} from './data.ts';
import {
  alarmed,
  deltaMap,
  kindLabel,
  mname,
  SEEN,
  touchedMods,
  touches,
  touchesFor,
  touchesOf,
} from './delta.ts';
import { exchanges } from './exchanges-model.ts';
import { code, repoMap, stackOf, type RepoMapOptions } from './map.ts';
import { typesOf } from './classes.ts';
import {
  Link,
  Locs,
  MapScreen,
  Rich,
  Segmented,
  Severity,
  SIGNS,
  Tag,
  TONES,
  type Kids,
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
const minor = V.findings.filter((f) => SEV.indexOf(f.severity) >= FIRST_MINOR_SEVERITY);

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
      onflow: (k: string) => go('echanges', k),
      onfinding: (i: number) => {
        const at = points.findIndex((p) => p.i === i);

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
export function scope(f: FindingRow): Scope | undefined {
  const ids: string[] = touchesFor(f).map((t: Touch) => t.id);
  const modules = f.modules.filter((m) => touchedMods.has(m));

  return ids.length || modules.length
    ? {
        ids,
        modules: ids.length
          ? [...new Set([...modules, ...ids.map((i) => touches.get(i)!.project)])]
          : modules,
      }
    : undefined;
}

/** Choisit un élément : la carte s'en approche, sa fiche s'ouvre. */
export const pick = (t: { id: string }): void => {
  if (touches.has(t.id)) showTouch(t.id, true);
  else showType(t.id, true);
};

/** L'élément vient d'être touché sur la carte : inutile de la déplacer. */
export const pickOnly = (t: { id: string }): void => (touches.has(t.id) ? showTouch(t.id) : showType(t.id));

/** Combien d'éléments de ce statut sont à l'écran. */
function tally(s: string): number {
  if (inClasses()) return umlClasses(ui.umlOf).filter((c) => c.status === s).length;

  return (
    D!.touches.filter((t) => t.status === s).length +
    D!.modules.filter((m) => m.status === s && !touchesOf(m.id).length).length
  );
}

/** Légende et filtre à la fois. */
function LegendFilter() {
  const [off, setOff] = useState<string[]>([]);

  const flip = (s: string) => {
    const next = off.includes(s) ? off.filter((x) => x !== s) : [...off, s];

    setOff(next);
    ui.map?.show?.(new Set(Object.keys(TONES).filter((x) => !next.includes(x))));
  };

  return (
    <div class="legende" role="group" aria-label="Éléments montrés">
      {Object.keys(TONES)
        .filter(tally)
        .map((s) => {
          const c = tally(s);

          return (
            <button
              key={s}
              class={`pastille ${TONES[s]}`}
              aria-pressed={!off.includes(s)}
              title={`Montrer ou cacher : ${seen[s][1]}`}
              onClick={() => flip(s)}
            >
              <b>{SIGNS[s]}</b>
              {` ${c} ${inClasses() ? `${seen[s][0]}e${c > 1 ? 's' : ''}` : seen[s][c > 1 ? 1 : 0]}`}
            </button>
          );
        })}
    </div>
  );
}

export const TouchRow = ({ touch: t }: { touch: Touch }) => (
  <button class={`touche-ligne ${TONES[t.status]}`} onClick={() => pick(t)}>
    <b class="signe" aria-label={t.status}>
      {SIGNS[t.status]}
    </b>
    <span class="grow">
      <b>{t.name}</b>
      <span class="soft">{`${kindLabel(t)}${t.parts[0] ? ` : ${t.parts[0].text}${t.parts.length > 1 ? `, +${t.parts.length - 1}` : ''}` : ''}`}</span>
    </span>
    {alarmed.has(t.id) ? (
      <span class="mal" title="Un point à examiner en parle">
        <Ico name="haute" size={18} />
      </span>
    ) : null}
  </button>
);

/** La carte en toutes lettres : même contenu, lisible au clavier et au lecteur d'écran. */
function TouchList() {
  const uml = inClasses();
  const listed = (id: string): Touch[] => touchesOf(id).filter((t: Touch) => !uml || classOf.has(t.id));

  const mods = D!.modules.filter(
    (m) => m.status && (!uml || (listed(m.id).length && (!ui.umlOf || m.id === ui.umlOf))),
  );

  const others = uml && !ui.umlOf ? D!.touches.filter((t) => !classOf.has(t.id)).length : 0;

  return (
    <section class="touches">
      <h2>{uml ? 'Classes touchées' : 'Ce qui change'}</h2>
      <OthersNote others={others} />
      {mods.map((m) => {
        const xs = listed(m.id);

        return <ModuleTouches key={`${m.id}${uml}`} modules={mods} module={m} touches={xs} />;
      })}
      {!mods.length && !uml ? <p class="soft">Aucun élément de code ne change de fonctionnement.</p> : null}
    </section>
  );
}

function OthersNote({ others }: { others: number }) {
  return others ? (
    <p class="soft">
      {`${n(others, 'autre changement', 'autres changements')} hors des classes (routes, fonctions, configuration) : `}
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
  modules: mods,
  module: m,
  touches: xs,
}: {
  modules: TouchedModule[];
  module: TouchedModule;
  touches: Touch[];
}) {
  return (
    <details open={mods.length < MOST_OPEN_MODULES + 1 || undefined}>
      <summary>
        <span class={`signe ${TONES[m.status!]}`}>{SIGNS[m.status!]}</span>
        {` ${m.name} `}
        <span class="soft">{xs.length || ''}</span>
      </summary>
      <div>
        <Link onClick={() => showChanges(m.id, true)}>Voir le module</Link>
        {xs.slice(0, MOST.changed).map((t) => (
          <TouchRow key={t.id} touch={t} />
        ))}
        {xs.length > MOST.changed ? (
          <p class="soft">{`et ${xs.length - MOST.changed} autres sur la carte`}</p>
        ) : null}
      </div>
    </details>
  );
}

function ReadingList() {
  const [all, setAll] = useState(false);

  if (!R!.files.length) return null;

  return (
    <div class="a-lire">
      <p class="soft">{`${n(R!.files.length, 'fichier modifié', 'fichiers modifiés')} en tout.`}</p>
      <ol class="lecture">
        {(all ? toRead : toRead.slice(0, MOST.toRead)).map((f, i) => (
          <li key={f.path}>
            <button
              class={`fichier${saved.read[f.path] ? ' lu' : ''}`}
              title={`${f.path}\n${f.reasons.join('\n')}`}
              onClick={() =>
                V.projects.some((p) => p.id === f.project)
                  ? showProject(f.project, 'fichiers')
                  : showChanges(f.project)
              }
            >
              <span class="soft">{saved.read[f.path] ? <Ico name="ok" size={14} /> : i + 1}</span>
              {lastOf(f.path)}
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
  const r = R!;

  const of = (s: string) =>
    r.interfaces
      .filter((i) => i.status === s)
      .map((i) => `${i.project} ${ROLE[i.role]} ${i.channel ?? i.label}`);

  const rows: [string, string[]][] = (
    [
      ['Modules ajoutés', r.modulesAdded],
      ['Modules supprimés', r.modulesRemoved],
      ['Nouvelles dépendances', r.refsAdded.map((x) => `${x.from} → ${x.to}`)],
      ['Dépendances retirées', r.refsRemoved.map((x) => `${x.from} → ${x.to}`)],
      ['Échanges ajoutés', of('ajoutée')],
      ['Échanges retirés', of('supprimée')],
      ['Contrats modifiés', of('contrat modifié')],
      ['Patterns apparus', r.patterns.added],
      ['Patterns disparus', r.patterns.removed],
      ['Patterns modifiés', r.patterns.changed.map((p) => p.name)],
    ] as [string, string[]][]
  ).filter(([, xs]) => xs.length);

  if (!rows.length) return null;

  return (
    <Fold title="Dépendances, contrats et patterns">
      <dl class="faits">
        {rows.map(([l, xs]) => (
          <>
            <dt>{l}</dt>
            <dd>
              {xs.slice(0, MOST.names).map((x) => (
                <Tag>{x}</Tag>
              ))}
              {xs.length > MOST.names ? <span class="soft">{`+${xs.length - MOST.names}`}</span> : null}
            </dd>
          </>
        ))}
      </dl>
    </Fold>
  );
}

const Fold = ({ title, children }: { title: string; children: Kids }) => (
  <details class="pan">
    <summary>{title}</summary>
    {children}
  </details>
);

const Minor = ({ finding: f }: { finding: FindingRow }) => (
  <div class="mineur">
    <b>{f.title}</b>
    <p>
      <Rich>{f.detail}</Rich>
    </p>
    <p class="soft">
      <Rich>{f.recommendation}</Rich>
    </p>
    {f.locs.length ? <Locs of={f.locs.slice(0, MOST.places)} /> : null}
  </div>
);

/** Rien à dessiner : le dire, plutôt qu'une carte vide. */
function noChange(): Surface {
  const el = document.createElement('div');

  el.className = 'rien';
  const some = D!.modules.length;
  const [b, p] = [document.createElement('b'), document.createElement('p')];

  b.textContent = some ? 'Aucune classe ne change' : 'Aucun élément de code ne change';
  p.className = 'soft';

  p.textContent = some
    ? 'Les changements portent sur autre chose : la carte les montre.'
    : D!.quiet.length
      ? `${n(D!.quiet.length, 'fichier modifié', 'fichiers modifiés')}, sans effet sur le fonctionnement.`
      : 'Les deux branches font la même chose.';

  el.append(b, p);

  return Object.assign(el, { zoom() {}, fit() {}, light() {}, show() {} });
}

function Card({ onClick, target, children }: { onClick: () => void; target?: unknown; children: Kids }) {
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
function pointCards(branch: boolean): Kids[] {
  const cards: Kids[] = (branch || !R ? points : []).map(({ f, i }, at) => {
    const v = verdictOf(f);

    return (
      <Card key={i} target={branch ? scope(f) : { finding: i }} onClick={() => go('revue', String(at + 1))}>
        <Severity of={f.severity} />
        <span>{f.title}</span>
        {v ? (
          <span class="avis-donne">
            <Ico name={VERDICT[v][1]} size={16} />
            {VERDICT[v][0]}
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
function depotCards(): Kids[] {
  const cards: Kids[] = [
    ...V.systems.slice(0, MOST.systems).map((s) => (
      <Card key={s.id} target={{ system: s.id }} onClick={() => showSystem(s.id)}>
        <b>{s.name}</b>
        <span class="soft">{`${n(s.modules.length, 'module')}, ${n(s.modules.flatMap(typesOf).length, 'classe')} en ${stackOf(s.modules)}`}</span>
      </Card>
    )),
  ];

  if (V.interfaces.length)
    cards.push(
      <Card onClick={() => go('echanges')}>
        <b>Échanges</b>
        <span class="soft">{`${n(exchanges().length, 'route ou message', 'routes et messages')} entre modules ou vers l’extérieur`}</span>
      </Card>,
    );
  const known = V.patterns.filter((p) => !p.missing).length;

  if (known)
    cards.push(
      <Card onClick={() => go('patterns')}>
        <b>Patterns</b>
        <span class="soft">{`${n(known, 'façon de faire reconnue', 'façons de faire reconnues')} dans le code`}</span>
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
      ).map(([dash, tri, text]) => (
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
              d={`M2 9h${tri ? LEGEND_LINE.withArrow : LEGEND_LINE.plain}`}
              stroke-dasharray={dash ? '5 4' : undefined}
            />
            <path d={tri ? 'M40 3l12 6-12 6z' : 'M43 3l8 6-8 6'} />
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
    } catch (e) {
      toast((e as Error).message);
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
    onlink: (l) => (uml ? showRelation(l as Relation) : showLink(l as DeltaLink)),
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
      <Ico name="next" />
    </button>
  ) : points.length ? (
    <button class="cta" onClick={openVisit}>
      {visitLabel()}
      <Ico name="next" />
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
  const quiet = branch ? D!.quiet : [];

  return (
    <>
      <OverviewHead branch={branch} />
      <MainAction branch={branch} />
      {!branch && !R && points.length ? (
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
      {minor.length && (branch || !R) ? (
        <Fold title={n(minor.length, 'point mineur', 'points mineurs')}>
          {minor.map((f, i) => (
            <Minor key={i} finding={f} />
          ))}
        </Fold>
      ) : null}
      <ResolvedFindings branch={branch} />
      {branch && R!.preexisting ? (
        <p class="soft">{`${n(R!.preexisting, 'autre point existait', 'autres points existaient')} déjà avant la branche.`}</p>
      ) : null}
      <ReadingLimits />
    </>
  );
}

export function Overview() {
  const branch = !!R && !ui.repoOnly;
  const uml = inClasses();
  const empty = branch && (!D!.modules.length || (uml && !umlClasses(ui.umlOf).length));

  const draw = !branch ? repoSurface({ quiet: !!R }) : empty ? noChange : changesSurface(uml);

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
      {R ? (
        <Segmented
          options={[
            ['carte', 'Carte'],
            ['classes', 'Classes'],
            ['depot', 'Dépôt entier'],
          ]}
          value={ui.repoOnly ? 'depot' : ui.look}
          label="Que regarder"
          onPick={(v) => {
            ui.repoOnly = v === 'depot';
            if (!ui.repoOnly) ui.look = v;
            if (v !== 'classes') ui.umlOf = undefined;
            repaint();
          }}
        />
      ) : null}
      {uml && ui.umlOf ? (
        <button class="btn cible" title="Montrer tous les modules" onClick={() => toClasses()}>
          {mname(ui.umlOf)}
          <Ico name="close" size={18} />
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
      {V.pr && branch ? (
        <p class="pr">
          <a href={V.pr.url} target="_blank" rel="noopener">
            {`#${V.pr.number}`}
            <Ico name="out" size={15} />
          </a>
          {` ${V.pr.title}`}
        </p>
      ) : null}
      {branch ? (
        <>
          <p class={`verdict${R!.verdict.level === 'fluide' ? '' : ' mal'}`}>
            <Ico name={VERDICT_ICON[R!.verdict.level]} />
            {capital(R!.verdict.level)}
          </p>
          <h1>{R!.verdict.text.replace(FINAL_PERIOD, '')}</h1>
        </>
      ) : (
        <h1>{`${n(code.length, 'module')} dans ${n(V.systems.length, 'système')}`}</h1>
      )}
    </div>
  );
}

function QuietFiles({ quiet }: { quiet: { path: string; why: string }[] }) {
  return quiet.length ? (
    <Fold title={`Sans effet sur le fonctionnement (${quiet.length})`}>
      <ul class="calmes">
        {quiet.slice(0, MOST.quiet).map((q) => (
          <li key={q.path} title={q.path}>
            <b>{lastOf(q.path)}</b>
            <span class="soft">{q.why}</span>
          </li>
        ))}
        {quiet.length > MOST.quiet ? <li class="soft">{`et ${quiet.length - MOST.quiet} autres`}</li> : null}
      </ul>
    </Fold>
  ) : null;
}

function ResolvedFindings({ branch }: { branch: boolean }) {
  return branch && R!.resolved.length ? (
    <Fold title={`Réglé par cette branche (${R!.resolved.length})`}>
      <ul>
        {R!.resolved.map((f) => (
          <li>{f.title}</li>
        ))}
      </ul>
    </Fold>
  ) : null;
}

function ReadingLimits() {
  return V.warnings.length ? (
    <Fold title={`Limites de la lecture (${V.warnings.length})`}>
      <p class="soft">
        archlens lit les fichiers du dépôt sans rien lancer ni construire. Le reste de l’analyse n’est pas
        touché.
      </p>
      <ul class="limites">
        {V.warnings.map((w) => (
          <li>{w}</li>
        ))}
      </ul>
    </Fold>
  ) : null;
}
