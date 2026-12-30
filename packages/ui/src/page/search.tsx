import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { copy } from '../lib/actions.ts';
import { Ico } from '../lib/icons.tsx';
import { capital, plain } from '../lib/text.ts';
import { KIND } from './classes.ts';
import { points, R, V } from './data.ts';
import { exchanges, KINDS } from './exchanges-model.ts';
import { code, pname, systemOf, systems } from './map.ts';
import { Modal } from './parts.tsx';
import { showProject, showSystem, showType } from './sheets.tsx';
import { go, openVisit, repaint, reviewComment, toggleTheme, ui } from './state.ts';
import { TABS } from './tabs.ts';

const MOST_RESULTS = 40;
/** Sans recherche : les écrans, et les constats s'il y en a. */
const SCREENS_SHOWN = { withFindings: 7, plain: 6 };
/** Rang d'un résultat selon ce qui correspond : le nom entier, son début, un mot, le reste. */
const RANK = { inside: 3, elsewhere: 4 };

const NON_CAPITALS = /[^A-Z]/g;
const BLANKS = /\s+/;

interface Entry {
  kind: string;
  label: string;
  subtitle?: string;
  run: () => void;
}
type Hit = Entry & { right: string; haystack: string; name: string; caps: string };
let cache: Hit[] | undefined;
const kinds = KIND;

/** Les vues et les actions. */
const viewEntries = (): Entry[] => [
  ...TABS.map((t) => ({ kind: 'Vue', label: t.label, run: () => go(t.id) })),
  ...(points.length ? [{ kind: 'Vue', label: 'Revue guidée', run: openVisit }] : []),
  { kind: 'Action', label: 'Changer de thème', run: toggleTheme },
  {
    kind: 'Action',
    label: 'Aide et raccourcis',
    run: () => {
      ui.help = true;
      repaint();
    },
  },
  ...(R
    ? [
        {
          kind: 'Action',
          label: 'Copier le compte rendu',
          run: () => void copy(reviewComment(), 'Compte rendu copié'),
        },
      ]
    : []),
];

/** Les systèmes, les modules et leurs groupes. */
const moduleEntries = (): Entry[] => [
  ...V.systems.map((s) => ({ kind: 'Système', label: s.name, run: () => showSystem(s.id) })),
  ...code.map((p) => ({
    kind: 'Module',
    label: p.name,
    subtitle: systems.get(systemOf.get(p.id)!)?.name,
    run: () => showProject(p.id),
  })),
  ...V.projects
    .filter((p) => !p.files && !systems.has(p.id) && p.id !== '.')
    .map((p) => ({ kind: 'Groupe', label: p.name, run: () => showSystem(p.id) })),
];

/** Les points, les patterns et les échanges. */
const findingEntries = (): Entry[] => [
  ...points.map(({ f }, i) => ({
    kind: 'Point à examiner',
    label: f.title,
    run: () => go('revue', String(i + 1)),
  })),
  ...V.patterns.map((p) => ({
    kind: 'Pattern',
    label: p.pattern,
    subtitle: p.subject,
    run: () => go('patterns', p.key),
  })),
  ...exchanges().map((x) => ({
    kind: KINDS[x.kind]?.[1] ?? x.kind,
    label: x.name,
    run: () => go('echanges', x.key),
  })),
];

/** Les écrans, leurs actions et les séquences. */
const caseEntries = (): Entry[] => [
  ...V.screens.flatMap((s) => [
    {
      kind: 'Écran',
      label: s.title,
      subtitle: `${s.path}, ${pname(s.app)}`,
      run: () => go('sequences', `scr:${s.key}`),
    },
    ...s.uses
      .map((u) => s.nodes.find((n) => n.id === u.node)!)
      .filter((n) => n.side === 'agit' && n.note !== 'ouverture')
      .map((n) => ({
        kind: 'Action',
        label: n.name,
        subtitle: s.title,
        run: () => go('sequences', `scr:${s.key}::${n.id}`),
      })),
  ]),
  ...V.sequences.map((q) => ({
    kind: 'Séquence',
    label: q.label,
    subtitle: pname(q.project),
    run: () => go('sequences', q.key),
  })),
];

/** Les packages et les classes. */
const classEntries = (): Entry[] => [
  ...V.packages
    .filter((m) => m.types)
    .map((m) => ({
      kind: 'Package',
      label: m.name,
      subtitle: pname(m.project),
      run: () => go('modules', `p:${m.id}`),
    })),
  ...V.types.map((t) => ({
    kind: t.role ?? capital(kinds[t.kind] ?? t.kind),
    label: t.name,
    subtitle: pname(t.project),
    run: () => showType(t.id),
  })),
];

const toHit = (x: Entry): Hit => ({
  ...x,
  right: x.subtitle ? `${x.kind}, ${x.subtitle}` : x.kind,
  haystack: plain(`${x.label} ${x.subtitle ?? ''} ${x.kind}`),
  name: plain(x.label),
  caps: x.label.replace(NON_CAPITALS, '').toLowerCase(),
});

const index = (): Hit[] =>
  (cache ??= [viewEntries, moduleEntries, findingEntries, caseEntries, classEntries]
    .flatMap((entries) => entries())
    .map(toHit));

function find(text: string): Hit[] {
  const s = plain(text.trim());

  if (!s) return index().slice(0, points.length ? SCREENS_SHOWN.withFindings : SCREENS_SHOWN.plain);
  const words = s.split(BLANKS);

  const rank = (x: Hit) =>
    x.name === s
      ? 0
      : x.name.startsWith(s)
        ? 1
        : s.length > 1 && x.caps.startsWith(s)
          ? 2
          : x.name.includes(s)
            ? RANK.inside
            : RANK.elsewhere;

  return index()
    .filter((x) => words.every((w) => x.haystack.includes(w)) || (s.length > 1 && x.caps.startsWith(s)))
    .map((x, index) => ({ rank: rank(x), i: index, x }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .slice(0, MOST_RESULTS)
    .map((h) => h.x);
}

function NoHit({ text }: { text: string }) {
  return (
    <div class="rien">
      <h2>{`Rien ne correspond à « ${text} »`}</h2>
      <p class="soft">{`Essayez un nom de module, comme ${code[0]?.name ?? 'orders'}, ou une partie du mot.`}</p>
    </div>
  );
}

function close(): void {
  ui.palette = false;
  repaint();
}

export function Palette() {
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const hits = find(text);

  const run = (x?: Hit) => {
    if (!x) return;
    close();
    x.run();
  };

  useLayoutEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % (hits.length || 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(hits[at]);
    }
  };

  return (
    <Modal class="palette" label="Recherche" onClose={close}>
      <SearchField hits={hits} at={at} text={text} setText={setText} setAt={setAt} onKeyDown={onKeyDown} />
      {text.trim() ? null : <p class="soft debut">Aller à une vue</p>}
      <ul role="listbox" id="hits" ref={list}>
        {hits.map((x, i) => (
          <HitRow key={i} index={i} at={at} run={run} x={x} setAt={setAt} />
        ))}
      </ul>
      {hits.length ? null : <NoHit text={text} />}
      <p class="soft court debut">↑ ↓ pour choisir, Entrée pour ouvrir, Échap pour fermer</p>
    </Modal>
  );
}

interface SearchFieldProps {
  hits: Hit[];
  at: number;
  text: string;
  setText: (value: string) => void;
  setAt: (value: number) => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

function SearchField({ hits, at, text, setText, setAt, onKeyDown }: SearchFieldProps) {
  return (
    <div class="rech">
      <input
        placeholder="Un module, une classe, une route…"
        aria-label="Rechercher"
        autocomplete="off"
        spellcheck={false}
        role="combobox"
        aria-expanded="true"
        aria-controls="hits"
        aria-activedescendant={hits.length ? `hit${at}` : ''}
        value={text}
        onInput={(e) => {
          setText(e.currentTarget.value);
          setAt(0);
        }}
        onKeyDown={onKeyDown}
      />
      <button class="fant" aria-label="Fermer" onClick={close}>
        <Ico name="close" />
      </button>
    </div>
  );
}

interface HitRowProps {
  index: number;
  at: number;
  run: (x?: Hit) => void;
  x: Hit;
  setAt: (value: number) => void;
}

function HitRow({ index: i, at, run, x, setAt }: HitRowProps) {
  return (
    <li
      class={`res${i === at ? ' ici' : ''}`}
      role="option"
      id={`hit${i}`}
      aria-selected={i === at}
      onClick={() => run(x)}
      onMouseMove={() => {
        if (at !== i) setAt(i);
      }}
    >
      <span class="grow">{x.label}</span>
      <span class="soft">{x.right}</span>
    </li>
  );
}
