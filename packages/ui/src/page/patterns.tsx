import type { PatternRole } from '@archlens/core/model.ts';
import type { VNode } from 'preact';
import type { Confidence, LayerViolation } from '@archlens/core/model.ts';
import type { PatternCard } from '@archlens/core/patterns/catalog.ts';
import { useRef, useState } from 'preact/hooks';
import { Icon } from '../lib/icons.tsx';
import { PHONE } from '../lib/nav.ts';
import { Term } from '../lib/pop.tsx';
import { counted, plain, unique } from '../lib/text.ts';
import { REVIEW, VIEW, type PatternRow } from './data.ts';
import { Chooser, Diagram, Locations, Page, Rich, Segmented, Tag, Where } from './parts.tsx';
import { showType } from './sheets.tsx';
import { replaceAddress, closeSheet, repaint, stacked } from './state.ts';

const MOST_UNFILTERED = 12;
const MOST = { violations: 8, places: 4, names: 8, usages: 10, evidence: 3 };
const LEVELS = [1, 2, 3];

const CONFIDENCE_LEVELS: Record<string, [number, string]> = {
  haute: [3, 'Élevée'],
  moyenne: [2, 'Moyenne'],
  faible: [1, 'Faible'],
};

const Bars = ({ level }: { level: number }) => (
  <span class="barres" aria-hidden="true">
    {LEVELS.filter((index) => index <= level).map((index) => (
      <i key={index} />
    ))}
  </span>
);

const isNew = (pattern: PatternRow) =>
  !!REVIEW?.patterns.added.includes(`${pattern.pattern} : ${pattern.subject}`);
const where = (pattern: PatternRow) =>
  pattern.subject === pattern.projectName ? pattern.subject : `${pattern.subject}, ${pattern.projectName}`;

/** D'abord ce qui est reconnu, puis les pistes. */
const all = [...VIEW.patterns].sort(
  (first, second) =>
    Number(!!first.missing) - Number(!!second.missing) ||
    CONFIDENCE_LEVELS[second.confidence][0] - CONFIDENCE_LEVELS[first.confidence][0] ||
    (second.layers ? 1 : 0) - (first.layers ? 1 : 0) ||
    second.score - first.score,
);

function PatternsLead() {
  return (
    <>
      {'Un '}
      <Term of="pattern" />
      {' est une façon de faire connue. Voici ceux qu’archlens reconnaît ici, du plus sûr au moins sûr.'}
    </>
  );
}

function NoPattern() {
  return (
    <section class="pan rien">
      <h2>Aucun pattern reconnu dans ce code</h2>
    </section>
  );
}

export function Patterns({ focus }: { focus?: string }) {
  const [family, setFamily] = useState('');
  const [text, setText] = useState('');
  const art = useRef<HTMLDivElement>(null);

  const lead = <PatternsLead />;

  if (!all.length)
    return (
      <Page title="Patterns" lead={lead}>
        <NoPattern />
      </Page>
    );
  const current = all.find((pattern) => pattern.key === focus) ?? all.find(isNew) ?? all[0];
  const families = unique(all.map((pattern) => pattern.card.family));

  const patterns = all.filter(
    (pattern) =>
      (!family || pattern.card.family === family) &&
      plain(`${pattern.pattern} ${where(pattern)}`).includes(plain(text)),
  );

  const pick = (pattern: PatternRow) => {
    replaceAddress('patterns', pattern.key);
    if (stacked()) requestAnimationFrame(() => art.current?.scrollIntoView({ block: 'start' }));
  };

  const row = (pattern: PatternRow) => (
    <PatternRowButton key={pattern.key} pattern={pattern} current={current} pick={pick} />
  );

  const list = () => <PatternList text={text} setText={setText} row={row} patterns={patterns} />;

  return (
    <Page title="Patterns" lead={lead}>
      <FamilyFilter families={families} family={family} setFamily={setFamily} />
      <div class="cols">
        <Chooser
          list={list}
          text={current.pattern}
          name={`Pattern, ${counted(all.filter((pattern) => !pattern.missing).length, 'reconnu')}`}
        />
        <article class="pan pattern" aria-live="polite" ref={art} key={current.key}>
          <Detail pattern={current} />
        </article>
      </div>
    </Page>
  );
}

function PatternRowButton({
  pattern: pattern,
  current: current,
  pick,
}: {
  pattern: PatternRow;
  current: PatternRow;
  pick: (pattern: PatternRow) => void;
}) {
  return (
    <button
      class={`ligne${pattern === current ? ' ici' : ''}`}
      aria-current={pattern === current ? 'true' : undefined}
      onClick={() => pick(pattern)}
    >
      <span class="grow">
        <b>{pattern.pattern}</b>
        <span class="soft">{`${pattern.card.family}, dans ${where(pattern)}`}</span>
      </span>
      {pattern.missing ? null : (
        <span class="conf">
          {isNew(pattern) ? (
            <Tag>nouveau</Tag>
          ) : pattern.violations?.length ? (
            <span class="mal">
              <Icon name="haute" size={18} />
            </span>
          ) : null}
          <span>
            <Bars level={CONFIDENCE_LEVELS[pattern.confidence][0]} />
            <br />
            {CONFIDENCE_LEVELS[pattern.confidence][1]}
          </span>
        </span>
      )}
    </button>
  );
}

interface PatternListProps {
  text: string;
  setText: (value: string) => void;
  row: (pattern: PatternRow) => VNode;
  patterns: PatternRow[];
}

function PatternList({ text, setText, row, patterns: patterns }: PatternListProps) {
  const sure = patterns.filter((pattern) => !pattern.missing);
  const hints = patterns.filter((pattern) => pattern.missing);

  return (
    <section class="pan liste" aria-label="Patterns reconnus">
      {all.length > MOST_UNFILTERED ? (
        <input
          type="search"
          placeholder="Filtrer"
          aria-label="Filtrer les patterns"
          value={text}
          onInput={(event) => setText(event.currentTarget.value)}
        />
      ) : null}
      <div>
        {sure.map(row)}
        {!patterns.length ? (
          <p class="soft reste">Rien ne correspond.</p>
        ) : !sure.length ? (
          <p class="soft reste">Aucun pattern sûr ici.</p>
        ) : null}
      </div>
      {hints.length ? (
        <>
          <h2 class="pistes">Pistes</h2>
          <p class="soft">Le code y ressemble, mais il manque un indice.</p>
          <div>{hints.map(row)}</div>
        </>
      ) : null}
    </section>
  );
}

function FamilyFilter({
  families,
  family,
  setFamily,
}: {
  families: (
    'Architecture' | 'Front-end' | 'Domaine et intégration' | 'Création' | 'Structure' | 'Comportement'
  )[];
  family: string;
  setFamily: (value: string) => void;
}) {
  return all.length > MOST_UNFILTERED && families.length > 1 ? (
    <div class="outils">
      <Segmented
        options={[
          ['', 'Tous', all.length],
          ...families.map((family): [string, string, number] => [
            family,
            family,
            all.filter((pattern) => pattern.card.family === family).length,
          ]),
        ]}
        value={family}
        onPick={setFamily}
        label="Famille"
      />
    </div>
  ) : null;
}

function Detail({ pattern: pattern }: { pattern: PatternRow }) {
  const roles = Object.entries(Object.groupBy(pattern.roles, (role) => role.role));
  const [level, sure] = CONFIDENCE_LEVELS[pattern.confidence];

  return (
    <>
      <div>
        <div class="titre">
          <h2 class="nom">{pattern.pattern}</h2>
          {pattern.missing ? <Tag>piste</Tag> : null}
          {pattern.variant ? <Tag>{pattern.variant}</Tag> : null}
          {isNew(pattern) ? <Tag>nouveau dans cette branche</Tag> : null}
        </div>
        <p class="gros">{pattern.card.intent}</p>
      </div>
      <Missing pattern={pattern} />
      <Violations pattern={pattern} />
      <Diagram
        source={pattern.diagram}
        name={`${pattern.pattern}-${pattern.subject}`}
        targets={VIEW.targets[pattern.key]}
        onpick={showType}
        max={420}
      />
      <div class="cols">
        <Roles roles={roles} />
        <Usage pattern={pattern} sure={sure} level={level} />
      </div>
      <div class="question">
        <h3 class="soft">La question à poser en revue</h3>
        <p>{pattern.card.ask}</p>
      </div>
      <CatalogFacts pattern={pattern} />
    </>
  );
}

function Missing({ pattern: pattern }: { pattern: PatternRow }) {
  return pattern.missing ? (
    <div class="encadre">
      <h3>Ce qui manque pour en être sûr</h3>
      {pattern.missing.map((missing) => (
        <p key={missing}>
          <Rich>{missing}</Rich>
        </p>
      ))}
    </div>
  ) : null;
}

function Violations({ pattern: pattern }: { pattern: PatternRow }) {
  return pattern.violations?.length ? (
    <div class="encadre-mal">
      <h3>
        <Icon name="haute" size={18} />
        {counted(pattern.violations.length, 'dépendance à contresens', 'dépendances à contresens')}
      </h3>
      <ul>
        {pattern.violations.slice(0, MOST.violations).map((violation, index) => (
          <li key={index}>
            <b>{violation.from}</b>
            {' → '}
            <b>{violation.to}</b>
            <br />
            {violation.message}
            <Locations of={violation.locs.slice(0, MOST.places)} />
          </li>
        ))}
      </ul>
    </div>
  ) : null;
}

function Roles({ roles }: { roles: [string, PatternRole[] | undefined][] }) {
  return (
    <section>
      <h3>Qui joue quel rôle</h3>
      {roles.map(([role, otherRole]) => (
        <div key={role} class="role">
          <span class="soft">{role}</span>
          <div class="puces">
            {otherRole!.slice(0, MOST.names).map((role) =>
              role.typeId ? (
                <button class="puce" onClick={() => showType(role.typeId!)}>
                  {role.name}
                </button>
              ) : (
                <b>{role.name}</b>
              ),
            )}
            {otherRole!.length > MOST.names ? (
              <span class="soft">{`et ${otherRole!.length - MOST.names} autres`}</span>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}

function Usage({ pattern: pattern, sure, level }: { pattern: PatternRow; sure: string; level: number }) {
  return (
    <section>
      <h3>Comment s’en servir ici</h3>
      {pattern.usage.map((url) => (
        <p>
          <Rich>{url}</Rich>
        </p>
      ))}
      {pattern.usageSites.length ? (
        <details>
          <summary>{`Déjà utilisé dans ${counted(pattern.usageSites.length, 'endroit')}`}</summary>
          {pattern.usageSites.slice(0, MOST.usages).map((usageSite) => (
            <div>
              {usageSite.what}
              <div class="locs">
                <Where at={usageSite} />
              </div>
            </div>
          ))}
        </details>
      ) : null}
      {pattern.missing ? (
        <h3 class="conf-titre">Ce qui y fait penser</h3>
      ) : (
        <h3 class="conf-titre">
          <Term of="confiance">Confiance</Term>
          {` ${sure.toLowerCase()} `}
          <Bars level={level} />
        </h3>
      )}
      <p class="soft">
        <Rich>{pattern.evidence.slice(0, MOST.evidence).join(' ; ')}</Rich>.
      </p>
    </section>
  );
}

function CatalogFacts({ pattern: pattern }: { pattern: PatternRow }) {
  return (
    <details>
      <summary>Ce que ce pattern apporte et ce qu’il coûte</summary>
      <dl class="faits">
        <dt>Apporte</dt>
        <dd>{pattern.card.benefits.join(' ; ')}</dd>
        <dt>Coûte</dt>
        <dd>{pattern.card.watch.join(' ; ')}</dd>
        <dt>Plus simple</dt>
        <dd>{pattern.card.alternative}</dd>
      </dl>
    </details>
  );
}
