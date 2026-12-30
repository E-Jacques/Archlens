import type { SequenceView } from '@archlens/core/review/sequences.ts';
import { useRef, useState } from 'preact/hooks';
import { Icon } from '../lib/icons.tsx';
import { PHONE } from '../lib/nav.ts';
import { Term } from '../lib/pop.tsx';
import { lastOf, plain } from '../lib/text.ts';
import { VIEW } from './data.ts';
import { exchanges, KINDS, type Exchange } from './exchanges-model.ts';
import { projectName } from './map.ts';
import { Chip, Chooser, Link, Page, Segmented, Where } from './parts.tsx';
import { replaceAddress, closeSheet, go, repaint, ui, stacked } from './state.ts';

const MOST_UNFILTERED = 12;
const MOST_SITES = 12;

const PAYLOAD_KEY = /^(requête|réponse)\./;

const names = (names: string[], none: string) => (names.length ? names.map(projectName).join(', ') : none);

const missing = (exchange: Exchange) =>
  exchange.kind === 'message' ? 'émetteur non trouvé' : 'fournisseur non trouvé';

let filter = '';

function ExchangesLead() {
  return (
    <>
      {'Ce que les modules se disent : qui fournit, qui consomme, et si le '}
      <Term of="contrat" />
      {' tient toujours.'}
    </>
  );
}

function NoExchange() {
  return (
    <section class="pan rien">
      <h2>Aucun échange dans ce dépôt</h2>
      <p class="soft">
        Ni route HTTP, ni message, ni appel gRPC : les modules ne se parlent que par leur code.
      </p>
    </section>
  );
}

/** Les filtres proposés : clé, libellé et nombre d'échanges. */
function filtersOf(all: Exchange[]): [string, string, number][] {
  const kinds = Object.entries(KINDS).filter(([key]) => all.some((exchange) => exchange.kind === key));
  const bad = all.filter((exchange) => exchange.bad).length;

  return [
    ['', 'Tous', all.length],
    ...kinds.map(([key, label]): [string, string, number] => [
      key,
      label[0],
      all.filter((exchange) => exchange.kind === key).length,
    ]),
    ...(bad ? [['bad', 'À examiner', bad] as [string, string, number]] : []),
  ];
}

/** Les échanges qui passent le filtre choisi et contiennent le texte tapé. */
function matching(all: Exchange[], text: string): Exchange[] {
  const needle = plain(text);

  return all.filter(
    (exchange) =>
      (!filter || (filter === 'bad' ? exchange.bad : exchange.kind === filter)) &&
      plain(`${exchange.name} ${names([...exchange.from, ...exchange.to], '')} ${exchange.tech}`).includes(
        needle,
      ),
  );
}

interface ExchangeListProps {
  list: Exchange[];
  current: Exchange;
  pick: (exchange: Exchange) => void;
}

function ExchangeList({ list, current, pick }: ExchangeListProps) {
  return (
    <section class="pan liste" aria-label="Liste des échanges">
      {list.map((exchange) => (
        <ExchangeRow key={exchange.key} exchange={exchange} current={current} pick={pick} />
      ))}
    </section>
  );
}

export function Exchanges({ focus }: { focus?: string }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const all = exchanges();

  const lead = <ExchangesLead />;

  if (!all.length)
    return (
      <Page title="Échanges" lead={lead}>
        <NoExchange />
      </Page>
    );
  const wanted = all.find((exchange) => exchange.key === focus || (focus && exchange.name === focus));
  const list = matching(all, text);
  const current = wanted && list.includes(wanted) ? wanted : list[0];

  const pick = (exchange: Exchange) => {
    replaceAddress('echanges', exchange.key);
    if (stacked())
      requestAnimationFrame(() => box.current?.querySelector('.echange')?.scrollIntoView({ block: 'start' }));
  };

  const rows = () => <ExchangeList list={list} current={current} pick={pick} />;

  return (
    <Page title="Échanges" lead={lead}>
      <ExchangeTools filters={filtersOf(all)} />
      <ExchangeFilter all={all} text={text} setText={setText} />
      <div ref={box}>
        {current ? (
          <div class="cols">
            <Chooser list={rows} text={current.name} name={`Échange, ${list.length} en tout`} />
            <Detail exchange={current} />
          </div>
        ) : (
          <NoMatch setText={setText} />
        )}
      </div>
    </Page>
  );
}

function ExchangeRow({
  exchange,
  current,
  pick,
}: {
  exchange: Exchange;
  current: Exchange;
  pick: (exchange: Exchange) => void;
}) {
  return (
    <button
      class={`ligne${exchange === current ? ' ici' : ''}`}
      aria-current={exchange === current ? 'true' : undefined}
      onClick={() => pick(exchange)}
    >
      <span class="grow">
        <b>{exchange.name}</b>
        <span class="soft">{`${exchange.outside ?? names(exchange.from, missing(exchange))} → ${names(exchange.to, exchange.kind === 'message' ? 'aucun lecteur ici' : 'aucun appelant ici')}`}</span>
      </span>
      <span class={`etat ${exchange.bad ? 'mal' : 'soft'}`}>
        {exchange.bad ? (
          <Icon name="haute" size={18} />
        ) : exchange.state === 'Intact' ? (
          <Icon name="ok" size={18} />
        ) : null}
        {exchange.state}
      </span>
    </button>
  );
}

function ExchangeTools({ filters }: { filters: [string, string, number][] }) {
  return (
    <div class="entre outils">
      <Segmented
        options={filters}
        value={filter}
        onPick={(value) => {
          filter = value;
          repaint();
        }}
        label="Filtrer"
      />
      {VIEW.diagrams.sequence ? (
        <Link
          onClick={() => {
            ui.draft = { name: 'Séquence des échanges', source: VIEW.diagrams.sequence! };
            go('mermaid');
          }}
        >
          Voir la séquence en Mermaid
        </Link>
      ) : null}
    </div>
  );
}

function ExchangeFilter({
  all,
  text,
  setText,
}: {
  all: Exchange[];
  text: string;
  setText: (value: string) => void;
}) {
  return all.length > MOST_UNFILTERED ? (
    <div class="filtre">
      <input
        type="search"
        placeholder="Filtrer par route, message ou module"
        aria-label="Filtrer les échanges"
        value={text}
        onInput={(event) => setText(event.currentTarget.value)}
      />
    </div>
  ) : null;
}

function NoMatch({ setText }: { setText: (value: string) => void }) {
  return (
    <section class="pan rien">
      <h2>Rien ne correspond</h2>
      <button
        class="btn"
        onClick={() => {
          filter = '';
          setText('');
          repaint();
        }}
      >
        Voir tous les échanges
      </button>
    </section>
  );
}

const Architecture = ({ cut }: { cut: boolean }) => (
  <svg class={`arche${cut ? ' mal' : ''}`} viewBox="0 0 110 60" width={110} height={60} aria-hidden="true">
    {cut ? (
      <>
        <path d="M6 44Q24 16 40 14M74 16Q92 24 102 44" stroke-width={9} />
        <path d="M46 26l14 9M62 40l12 -6" stroke-width={8} />
      </>
    ) : (
      <>
        <path d="M6 44Q55 -6 98 36" stroke-width={7} />
        <path class="tete" d="M106 45L88 42L101 27Z" />
      </>
    )}
  </svg>
);

function UnknownContract({ exchange }: { exchange: Exchange }) {
  return (
    <div>
      <h3>Le contrat</h3>
      <p class="soft">
        {exchange.from.length
          ? 'archlens n’a pas pu lire la forme des données.'
          : 'Inconnu : sans fournisseur, la forme des données ne peut pas être lue.'}
      </p>
    </div>
  );
}

/** Les champs envoyés, ou ceux reçus. */
function Payload({ shape, prefix, title }: { shape: [string, string][]; prefix: string; title: string }) {
  const entries = shape.filter(([key]) => key.startsWith(prefix));

  return entries.length ? (
    <>
      <p class="soft">{title}</p>
      {entries.map(([key, value]) => (
        <p class="ligne-contrat">
          {key.slice(prefix.length)}
          <span class="soft">{` : ${value}`}</span>
        </p>
      ))}
    </>
  ) : null;
}

function Contract({ exchange }: { exchange: Exchange }) {
  const shape = Object.entries(exchange.shape);

  if (!shape.length) return exchange.cut ? null : <UnknownContract exchange={exchange} />;

  return (
    <div>
      <h3>{exchange.expected ? 'Ce que l’appelant attend encore' : 'Le contrat'}</h3>
      <Payload shape={shape} prefix="requête." title={exchange.kind === 'message' ? 'Contenu' : 'Envoyé'} />
      <Payload shape={shape} prefix="réponse." title="Reçu" />
      {shape
        .filter(([key]) => !PAYLOAD_KEY.test(key))
        .map(([key, value]) => (
          <p class="ligne-contrat">
            {key}
            <span class="soft">{` : ${value}`}</span>
          </p>
        ))}
    </div>
  );
}

function Detail({ exchange }: { exchange: Exchange }) {
  const message = exchange.kind === 'message';

  const sequences = VIEW.sequences.filter(
    (sequence) =>
      sequence.label === exchange.name && (message ? exchange.to : exchange.from).includes(sequence.project),
  );

  return (
    <section class="pan echange" aria-live="polite">
      <div>
        <p class="soft">{`${KINDS[exchange.kind]?.[1] ?? exchange.kind}${exchange.tech ? `, ${exchange.tech}` : ''}`}</p>
        <h2 class="nom">{exchange.name}</h2>
      </div>
      <Ends isMessage={message} exchange={exchange} />
      <p class="gros">{exchange.text}</p>
      <BeforeAfter exchange={exchange} />
      {exchange.notes.length ? (
        <ul>
          {exchange.notes.map((note) => (
            <li>{note}</li>
          ))}
        </ul>
      ) : null}
      <SequenceLinks sequences={sequences} />
      <Contract exchange={exchange} />
      <Sites exchange={exchange} />
      {exchange.point >= 0 ? (
        <button class="cta" onClick={() => go('revue', String(exchange.point + 1))}>
          Examiner ce point
          <Icon name="next" />
        </button>
      ) : null}
    </section>
  );
}

function Ends({ isMessage: message, exchange }: { isMessage: boolean; exchange: Exchange }) {
  return (
    <div class="pont">
      <div>
        <p class="soft">{message ? 'Émet le message' : 'Fournit la route'}</p>
        {exchange.from.length ? (
          <div class="puces">
            {exchange.from.map((id) => (
              <Chip key={id} id={id} />
            ))}
          </div>
        ) : (
          <span class={`personne${exchange.outside ? ' dehors' : ''}`}>
            {exchange.outside ?? missing(exchange)[0].toUpperCase() + missing(exchange).slice(1)}
          </span>
        )}
      </div>
      <Architecture cut={!!exchange.cut || (exchange.bad && !exchange.from.length)} />
      <div>
        <p class="soft">{message ? 'L’écoute' : 'L’appelle'}</p>
        {exchange.to.length ? (
          <div class="puces">
            {exchange.to.map((id) => (
              <Chip key={id} id={id} />
            ))}
          </div>
        ) : (
          <span class="personne dehors">{message ? 'Aucun lecteur ici' : 'Aucun appelant ici'}</span>
        )}
      </div>
    </div>
  );
}

function BeforeAfter({ exchange }: { exchange: Exchange }) {
  return exchange.before ? (
    <div class="avant-apres">
      <div class="avant">
        <h3>{`Sur ${VIEW.base}`}</h3>
        {exchange.before}
      </div>
      <div class="apres">
        <h3>{`Sur ${VIEW.head}`}</h3>
        {exchange.after}
      </div>
    </div>
  ) : null;
}

function SequenceLinks({ sequences }: { sequences: SequenceView[] }) {
  return sequences.length ? (
    <div class="puces">
      {sequences.map((sequence) => (
        <button key={sequence.key} class="btn" onClick={() => go('sequences', sequence.key)}>
          <Icon name="sequences" />
          {sequences.length > 1 ? `Séquence dans ${projectName(sequence.project)}` : 'Voir la séquence'}
        </button>
      ))}
    </div>
  ) : null;
}

function Sites({ exchange }: { exchange: Exchange }) {
  return (
    <div>
      <h3>Dans le code</h3>
      <div class="sites">
        {exchange.sites.slice(0, MOST_SITES).map((site, index) => (
          <div key={index}>
            <b>{projectName(site.project)}</b>
            <span class="soft">{` ${lastOf(site.handler ?? '')}`}</span>
            {site.loc ? (
              <div class="locs">
                <Where at={site.loc} />
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
