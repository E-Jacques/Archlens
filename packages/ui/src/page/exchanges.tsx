import type { SequenceView } from '@archlens/core/review/sequences.ts';
import { useRef, useState } from 'preact/hooks';
import { Ico } from '../lib/icons.tsx';
import { PHONE } from '../lib/nav.ts';
import { Term } from '../lib/pop.tsx';
import { lastOf, plain } from '../lib/text.ts';
import { V } from './data.ts';
import { exchanges, KINDS, type Exchange } from './exchanges-model.ts';
import { pname } from './map.ts';
import { Chip, Chooser, Link, Page, Segmented, Where } from './parts.tsx';
import { replaceAddress, closeSheet, go, repaint, ui, stacked } from './state.ts';

const MOST_UNFILTERED = 12;
const MOST_SITES = 12;

const PAYLOAD_KEY = /^(requête|réponse)\./;

const names = (xs: string[], none: string) => (xs.length ? xs.map(pname).join(', ') : none);
const missing = (x: Exchange) => (x.kind === 'message' ? 'émetteur non trouvé' : 'fournisseur non trouvé');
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
  const kinds = Object.entries(KINDS).filter(([k]) => all.some((x) => x.kind === k));
  const bad = all.filter((x) => x.bad).length;

  return [
    ['', 'Tous', all.length],
    ...kinds.map(([k, l]): [string, string, number] => [k, l[0], all.filter((x) => x.kind === k).length]),
    ...(bad ? [['bad', 'À examiner', bad] as [string, string, number]] : []),
  ];
}

/** Les échanges qui passent le filtre choisi et contiennent le texte tapé. */
function matching(all: Exchange[], text: string): Exchange[] {
  const s = plain(text);

  return all.filter(
    (x) =>
      (!filter || (filter === 'bad' ? x.bad : x.kind === filter)) &&
      plain(`${x.name} ${names([...x.from, ...x.to], '')} ${x.tech}`).includes(s),
  );
}

interface ExchangeListProps {
  list: Exchange[];
  current: Exchange;
  pick: (x: Exchange) => void;
}

function ExchangeList({ list, current: cur, pick }: ExchangeListProps) {
  return (
    <section class="pan liste" aria-label="Liste des échanges">
      {list.map((x) => (
        <ExchangeRow key={x.key} x={x} current={cur} pick={pick} />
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
  const wanted = all.find((x) => x.key === focus || (focus && x.name === focus));
  const list = matching(all, text);
  const cur = wanted && list.includes(wanted) ? wanted : list[0];

  const pick = (x: Exchange) => {
    replaceAddress('echanges', x.key);
    if (stacked())
      requestAnimationFrame(() => box.current?.querySelector('.echange')?.scrollIntoView({ block: 'start' }));
  };

  const rows = () => <ExchangeList list={list} current={cur} pick={pick} />;

  return (
    <Page title="Échanges" lead={lead}>
      <ExchangeTools filters={filtersOf(all)} />
      <ExchangeFilter all={all} text={text} setText={setText} />
      <div ref={box}>
        {cur ? (
          <div class="cols">
            <Chooser list={rows} text={cur.name} name={`Échange, ${list.length} en tout`} />
            <Detail x={cur} />
          </div>
        ) : (
          <NoMatch setText={setText} />
        )}
      </div>
    </Page>
  );
}

function ExchangeRow({
  x,
  current: cur,
  pick,
}: {
  x: Exchange;
  current: Exchange;
  pick: (x: Exchange) => void;
}) {
  return (
    <button
      class={`ligne${x === cur ? ' ici' : ''}`}
      aria-current={x === cur ? 'true' : undefined}
      onClick={() => pick(x)}
    >
      <span class="grow">
        <b>{x.name}</b>
        <span class="soft">{`${x.outside ?? names(x.from, missing(x))} → ${names(x.to, x.kind === 'message' ? 'aucun lecteur ici' : 'aucun appelant ici')}`}</span>
      </span>
      <span class={`etat ${x.bad ? 'mal' : 'soft'}`}>
        {x.bad ? <Ico name="haute" size={18} /> : x.state === 'Intact' ? <Ico name="ok" size={18} /> : null}
        {x.state}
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
        onPick={(v) => {
          filter = v;
          repaint();
        }}
        label="Filtrer"
      />
      {V.diagrams.sequence ? (
        <Link
          onClick={() => {
            ui.draft = { name: 'Séquence des échanges', source: V.diagrams.sequence! };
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
        onInput={(e) => setText(e.currentTarget.value)}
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

const Arch = ({ cut }: { cut: boolean }) => (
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

function UnknownContract({ x }: { x: Exchange }) {
  return (
    <div>
      <h3>Le contrat</h3>
      <p class="soft">
        {x.from.length
          ? 'archlens n’a pas pu lire la forme des données.'
          : 'Inconnu : sans fournisseur, la forme des données ne peut pas être lue.'}
      </p>
    </div>
  );
}

/** Les champs envoyés, ou ceux reçus. */
function Payload({ shape, prefix, title }: { shape: [string, string][]; prefix: string; title: string }) {
  const xs = shape.filter(([k]) => k.startsWith(prefix));

  return xs.length ? (
    <>
      <p class="soft">{title}</p>
      {xs.map(([k, v]) => (
        <p class="ligne-contrat">
          {k.slice(prefix.length)}
          <span class="soft">{` : ${v}`}</span>
        </p>
      ))}
    </>
  ) : null;
}

function Contract({ x }: { x: Exchange }) {
  const shape = Object.entries(x.shape);

  if (!shape.length) return x.cut ? null : <UnknownContract x={x} />;

  return (
    <div>
      <h3>{x.expected ? 'Ce que l’appelant attend encore' : 'Le contrat'}</h3>
      <Payload shape={shape} prefix="requête." title={x.kind === 'message' ? 'Contenu' : 'Envoyé'} />
      <Payload shape={shape} prefix="réponse." title="Reçu" />
      {shape
        .filter(([k]) => !PAYLOAD_KEY.test(k))
        .map(([k, v]) => (
          <p class="ligne-contrat">
            {k}
            <span class="soft">{` : ${v}`}</span>
          </p>
        ))}
    </div>
  );
}

function Detail({ x }: { x: Exchange }) {
  const msg = x.kind === 'message';
  const seqs = V.sequences.filter((q) => q.label === x.name && (msg ? x.to : x.from).includes(q.project));

  return (
    <section class="pan echange" aria-live="polite">
      <div>
        <p class="soft">{`${KINDS[x.kind]?.[1] ?? x.kind}${x.tech ? `, ${x.tech}` : ''}`}</p>
        <h2 class="nom">{x.name}</h2>
      </div>
      <Ends isMessage={msg} x={x} />
      <p class="gros">{x.text}</p>
      <BeforeAfter x={x} />
      {x.notes.length ? (
        <ul>
          {x.notes.map((d) => (
            <li>{d}</li>
          ))}
        </ul>
      ) : null}
      <SequenceLinks seqs={seqs} />
      <Contract x={x} />
      <Sites x={x} />
      {x.point >= 0 ? (
        <button class="cta" onClick={() => go('revue', String(x.point + 1))}>
          Examiner ce point
          <Ico name="next" />
        </button>
      ) : null}
    </section>
  );
}

function Ends({ isMessage: msg, x }: { isMessage: boolean; x: Exchange }) {
  return (
    <div class="pont">
      <div>
        <p class="soft">{msg ? 'Émet le message' : 'Fournit la route'}</p>
        {x.from.length ? (
          <div class="puces">
            {x.from.map((id) => (
              <Chip key={id} id={id} />
            ))}
          </div>
        ) : (
          <span class={`personne${x.outside ? ' dehors' : ''}`}>
            {x.outside ?? missing(x)[0].toUpperCase() + missing(x).slice(1)}
          </span>
        )}
      </div>
      <Arch cut={!!x.cut || (x.bad && !x.from.length)} />
      <div>
        <p class="soft">{msg ? 'L’écoute' : 'L’appelle'}</p>
        {x.to.length ? (
          <div class="puces">
            {x.to.map((id) => (
              <Chip key={id} id={id} />
            ))}
          </div>
        ) : (
          <span class="personne dehors">{msg ? 'Aucun lecteur ici' : 'Aucun appelant ici'}</span>
        )}
      </div>
    </div>
  );
}

function BeforeAfter({ x }: { x: Exchange }) {
  return x.before ? (
    <div class="avant-apres">
      <div class="avant">
        <h3>{`Sur ${V.base}`}</h3>
        {x.before}
      </div>
      <div class="apres">
        <h3>{`Sur ${V.head}`}</h3>
        {x.after}
      </div>
    </div>
  ) : null;
}

function SequenceLinks({ seqs }: { seqs: SequenceView[] }) {
  return seqs.length ? (
    <div class="puces">
      {seqs.map((q) => (
        <button key={q.key} class="btn" onClick={() => go('sequences', q.key)}>
          <Ico name="sequences" />
          {seqs.length > 1 ? `Séquence dans ${pname(q.project)}` : 'Voir la séquence'}
        </button>
      ))}
    </div>
  ) : null;
}

function Sites({ x }: { x: Exchange }) {
  return (
    <div>
      <h3>Dans le code</h3>
      <div class="sites">
        {x.sites.slice(0, MOST_SITES).map((s, i) => (
          <div key={i}>
            <b>{pname(s.project)}</b>
            <span class="soft">{` ${lastOf(s.handler ?? '')}`}</span>
            {s.loc ? (
              <div class="locs">
                <Where at={s.loc} />
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
