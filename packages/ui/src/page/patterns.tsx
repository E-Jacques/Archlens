import type { PatternRole } from '@archlens/core/model.ts';
import type { VNode } from 'preact';
import type { Confidence, LayerViolation } from '@archlens/core/model.ts';
import type { PatternCard } from '@archlens/core/patterns/catalog.ts';
import { useRef, useState } from 'preact/hooks';
import { Ico } from '../lib/icons.tsx';
import { PHONE } from '../lib/nav.ts';
import { Term } from '../lib/pop.tsx';
import { n, plain, uniq } from '../lib/text.ts';
import { R, V, type PatternRow } from './data.ts';
import { Chooser, Diagram, Locs, Page, Rich, Segmented, Tag, Where } from './parts.tsx';
import { showType } from './sheets.tsx';
import { replaceAddress, closeSheet, repaint, stacked } from './state.ts';

const MOST_UNFILTERED = 12;
const MOST = { violations: 8, places: 4, names: 8, usages: 10, evidence: 3 };
const LEVELS = [1, 2, 3];

const CONF: Record<string, [number, string]> = {
  haute: [3, 'Élevée'],
  moyenne: [2, 'Moyenne'],
  faible: [1, 'Faible'],
};

const Bars = ({ level }: { level: number }) => (
  <span class="barres" aria-hidden="true">
    {LEVELS.filter((i) => i <= level).map((i) => (
      <i key={i} />
    ))}
  </span>
);

const isNew = (p: PatternRow) => !!R?.patterns.added.includes(`${p.pattern} : ${p.subject}`);
const where = (p: PatternRow) => (p.subject === p.projectName ? p.subject : `${p.subject}, ${p.projectName}`);

/** D'abord ce qui est reconnu, puis les pistes. */
const all = [...V.patterns].sort(
  (a, b) =>
    Number(!!a.missing) - Number(!!b.missing) ||
    CONF[b.confidence][0] - CONF[a.confidence][0] ||
    (b.layers ? 1 : 0) - (a.layers ? 1 : 0) ||
    b.score - a.score,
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
  const cur = all.find((p) => p.key === focus) ?? all.find(isNew) ?? all[0];
  const families = uniq(all.map((p) => p.card.family));

  const xs = all.filter(
    (p) => (!family || p.card.family === family) && plain(`${p.pattern} ${where(p)}`).includes(plain(text)),
  );

  const pick = (p: PatternRow) => {
    replaceAddress('patterns', p.key);
    if (stacked()) requestAnimationFrame(() => art.current?.scrollIntoView({ block: 'start' }));
  };

  const row = (p: PatternRow) => <PatternRowButton key={p.key} pattern={p} current={cur} pick={pick} />;

  const list = () => <PatternList text={text} setText={setText} row={row} patterns={xs} />;

  return (
    <Page title="Patterns" lead={lead}>
      <FamilyFilter families={families} family={family} setFamily={setFamily} />
      <div class="cols">
        <Chooser
          list={list}
          text={cur.pattern}
          name={`Pattern, ${n(all.filter((p) => !p.missing).length, 'reconnu')}`}
        />
        <article class="pan pattern" aria-live="polite" ref={art} key={cur.key}>
          <Detail pattern={cur} />
        </article>
      </div>
    </Page>
  );
}

function PatternRowButton({
  pattern: p,
  current: cur,
  pick,
}: {
  pattern: PatternRow;
  current: PatternRow;
  pick: (p: PatternRow) => void;
}) {
  return (
    <button
      class={`ligne${p === cur ? ' ici' : ''}`}
      aria-current={p === cur ? 'true' : undefined}
      onClick={() => pick(p)}
    >
      <span class="grow">
        <b>{p.pattern}</b>
        <span class="soft">{`${p.card.family}, dans ${where(p)}`}</span>
      </span>
      {p.missing ? null : (
        <span class="conf">
          {isNew(p) ? (
            <Tag>nouveau</Tag>
          ) : p.violations?.length ? (
            <span class="mal">
              <Ico name="haute" size={18} />
            </span>
          ) : null}
          <span>
            <Bars level={CONF[p.confidence][0]} />
            <br />
            {CONF[p.confidence][1]}
          </span>
        </span>
      )}
    </button>
  );
}

interface PatternListProps {
  text: string;
  setText: (value: string) => void;
  row: (p: PatternRow) => VNode;
  patterns: PatternRow[];
}

function PatternList({ text, setText, row, patterns: xs }: PatternListProps) {
  const sure = xs.filter((p) => !p.missing);
  const hints = xs.filter((p) => p.missing);

  return (
    <section class="pan liste" aria-label="Patterns reconnus">
      {all.length > MOST_UNFILTERED ? (
        <input
          type="search"
          placeholder="Filtrer"
          aria-label="Filtrer les patterns"
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
        />
      ) : null}
      <div>
        {sure.map(row)}
        {!xs.length ? (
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
          ...families.map((f): [string, string, number] => [
            f,
            f,
            all.filter((p) => p.card.family === f).length,
          ]),
        ]}
        value={family}
        onPick={setFamily}
        label="Famille"
      />
    </div>
  ) : null;
}

function Detail({ pattern: p }: { pattern: PatternRow }) {
  const roles = Object.entries(Object.groupBy(p.roles, (r) => r.role));
  const [level, sure] = CONF[p.confidence];

  return (
    <>
      <div>
        <div class="titre">
          <h2 class="nom">{p.pattern}</h2>
          {p.missing ? <Tag>piste</Tag> : null}
          {p.variant ? <Tag>{p.variant}</Tag> : null}
          {isNew(p) ? <Tag>nouveau dans cette branche</Tag> : null}
        </div>
        <p class="gros">{p.card.intent}</p>
      </div>
      <Missing pattern={p} />
      <Violations pattern={p} />
      <Diagram
        source={p.diagram}
        name={`${p.pattern}-${p.subject}`}
        targets={V.targets[p.key]}
        onpick={showType}
        max={420}
      />
      <div class="cols">
        <Roles roles={roles} />
        <Usage pattern={p} sure={sure} level={level} />
      </div>
      <div class="question">
        <h3 class="soft">La question à poser en revue</h3>
        <p>{p.card.ask}</p>
      </div>
      <CatalogFacts pattern={p} />
    </>
  );
}

function Missing({ pattern: p }: { pattern: PatternRow }) {
  return p.missing ? (
    <div class="encadre">
      <h3>Ce qui manque pour en être sûr</h3>
      {p.missing.map((m) => (
        <p key={m}>
          <Rich>{m}</Rich>
        </p>
      ))}
    </div>
  ) : null;
}

function Violations({ pattern: p }: { pattern: PatternRow }) {
  return p.violations?.length ? (
    <div class="encadre-mal">
      <h3>
        <Ico name="haute" size={18} />
        {n(p.violations.length, 'dépendance à contresens', 'dépendances à contresens')}
      </h3>
      <ul>
        {p.violations.slice(0, MOST.violations).map((v, i) => (
          <li key={i}>
            <b>{v.from}</b>
            {' → '}
            <b>{v.to}</b>
            <br />
            {v.message}
            <Locs of={v.locs.slice(0, MOST.places)} />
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
      {roles.map(([r, xs]) => (
        <div key={r} class="role">
          <span class="soft">{r}</span>
          <div class="puces">
            {xs!.slice(0, MOST.names).map((x) =>
              x.typeId ? (
                <button class="puce" onClick={() => showType(x.typeId!)}>
                  {x.name}
                </button>
              ) : (
                <b>{x.name}</b>
              ),
            )}
            {xs!.length > MOST.names ? (
              <span class="soft">{`et ${xs!.length - MOST.names} autres`}</span>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}

function Usage({ pattern: p, sure, level }: { pattern: PatternRow; sure: string; level: number }) {
  return (
    <section>
      <h3>Comment s’en servir ici</h3>
      {p.usage.map((u) => (
        <p>
          <Rich>{u}</Rich>
        </p>
      ))}
      {p.usageSites.length ? (
        <details>
          <summary>{`Déjà utilisé dans ${n(p.usageSites.length, 'endroit')}`}</summary>
          {p.usageSites.slice(0, MOST.usages).map((u) => (
            <div>
              {u.what}
              <div class="locs">
                <Where at={u} />
              </div>
            </div>
          ))}
        </details>
      ) : null}
      {p.missing ? (
        <h3 class="conf-titre">Ce qui y fait penser</h3>
      ) : (
        <h3 class="conf-titre">
          <Term of="confiance">Confiance</Term>
          {` ${sure.toLowerCase()} `}
          <Bars level={level} />
        </h3>
      )}
      <p class="soft">
        <Rich>{p.evidence.slice(0, MOST.evidence).join(' ; ')}</Rich>.
      </p>
    </section>
  );
}

function CatalogFacts({ pattern: p }: { pattern: PatternRow }) {
  return (
    <details>
      <summary>Ce que ce pattern apporte et ce qu’il coûte</summary>
      <dl class="faits">
        <dt>Apporte</dt>
        <dd>{p.card.benefits.join(' ; ')}</dd>
        <dt>Coûte</dt>
        <dd>{p.card.watch.join(' ; ')}</dd>
        <dt>Plus simple</dt>
        <dd>{p.card.alternative}</dd>
      </dl>
    </details>
  );
}
