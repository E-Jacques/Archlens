import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { copy } from '../lib/actions.ts';
import { Icon } from '../lib/icons.tsx';
import { capital, plain } from '../lib/text.ts';
import { KIND } from './classes.ts';
import { COMPONENTS, points, REVIEW, VIEW } from './data.ts';
import { exchanges, KINDS } from './exchanges-model.ts';
import { code, projectName, systemOf, systems } from './map.ts';
import { Modal } from './parts.tsx';
import { showProject, showSystem, showType } from './sheets.tsx';
import { go, openVisit, repaint, reviewComment, toggleTheme, ui } from './state.ts';
import { TABS } from './tabs.ts';

const MOST_RESULTS = 40;
/** Sans recherche : les écrans, et les constats s'il y en a. */
const SCREENS_SHOWN = { withFindings: TABS.length + 1, plain: TABS.length };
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
  ...TABS.map((tab) => ({ kind: 'Vue', label: tab.label, run: () => go(tab.id) })),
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
  ...(REVIEW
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
  ...VIEW.systems.map((system) => ({
    kind: 'Système',
    label: system.name,
    run: () => showSystem(system.id),
  })),
  ...code.map((project) => ({
    kind: 'Module',
    label: project.name,
    subtitle: systems.get(systemOf.get(project.id)!)?.name,
    run: () => showProject(project.id),
  })),
  ...VIEW.projects
    .filter((project) => !project.files && !systems.has(project.id) && project.id !== '.')
    .map((project) => ({ kind: 'Groupe', label: project.name, run: () => showSystem(project.id) })),
];

/** Les points, les patterns et les échanges. */
const findingEntries = (): Entry[] => [
  ...points.map(({ finding }, index) => ({
    kind: 'Point à examiner',
    label: finding.title,
    run: () => go('revue', String(index + 1)),
  })),
  ...VIEW.patterns.map((pattern) => ({
    kind: 'Pattern',
    label: pattern.pattern,
    subtitle: pattern.subject,
    run: () => go('patterns', pattern.key),
  })),
  ...exchanges().map((exchange) => ({
    kind: KINDS[exchange.kind]?.[1] ?? exchange.kind,
    label: exchange.name,
    run: () => go('echanges', exchange.key),
  })),
];

/** Les écrans, leurs actions et les séquences. */
const caseEntries = (): Entry[] => [
  ...VIEW.screens.flatMap((screen) => [
    {
      kind: 'Écran',
      label: screen.title,
      subtitle: `${screen.path}, ${projectName(screen.app)}`,
      run: () => go('sequences', `scr:${screen.key}`),
    },
    ...screen.uses
      .map((use) => screen.nodes.find((node) => node.id === use.node)!)
      .filter((node) => node.side === 'agit' && node.note !== 'ouverture')
      .map((node) => ({
        kind: 'Action',
        label: node.name,
        subtitle: screen.title,
        run: () => go('sequences', `scr:${screen.key}::${node.id}`),
      })),
  ]),
  ...VIEW.sequences.map((sequence) => ({
    kind: 'Séquence',
    label: sequence.label,
    subtitle: projectName(sequence.project),
    run: () => go('sequences', sequence.key),
  })),
];

/** Les composants d'une application front. */
const componentEntries = (): Entry[] =>
  COMPONENTS.map((component) => ({
    kind: 'Composant',
    label: component.name,
    subtitle: `${component.kind}, ${projectName(component.project)}`,
    run: () => go('composants', component.id),
  }));

/** Les packages et les classes. */
const classEntries = (): Entry[] => [
  ...VIEW.packages
    .filter((packageView) => packageView.types)
    .map((packageView) => ({
      kind: 'Package',
      label: packageView.name,
      subtitle: projectName(packageView.project),
      run: () => go('modules', `p:${packageView.id}`),
    })),
  ...VIEW.types.map((node) => ({
    kind: node.role ?? capital(kinds[node.kind] ?? node.kind),
    label: node.name,
    subtitle: projectName(node.project),
    run: () => showType(node.id),
  })),
];

const toHit = (entry: Entry): Hit => ({
  ...entry,
  right: entry.subtitle ? `${entry.kind}, ${entry.subtitle}` : entry.kind,
  haystack: plain(`${entry.label} ${entry.subtitle ?? ''} ${entry.kind}`),
  name: plain(entry.label),
  caps: entry.label.replace(NON_CAPITALS, '').toLowerCase(),
});

const index = (): Hit[] =>
  (cache ??= [viewEntries, moduleEntries, findingEntries, caseEntries, componentEntries, classEntries]
    .flatMap((entries) => entries())
    .map(toHit));

function find(text: string): Hit[] {
  const needle = plain(text.trim());

  if (!needle) return index().slice(0, points.length ? SCREENS_SHOWN.withFindings : SCREENS_SHOWN.plain);
  const words = needle.split(BLANKS);

  const rank = (hit: Hit) =>
    hit.name === needle
      ? 0
      : hit.name.startsWith(needle)
        ? 1
        : needle.length > 1 && hit.caps.startsWith(needle)
          ? 2
          : hit.name.includes(needle)
            ? RANK.inside
            : RANK.elsewhere;

  return index()
    .filter(
      (hit) =>
        words.every((word) => hit.haystack.includes(word)) ||
        (needle.length > 1 && hit.caps.startsWith(needle)),
    )
    .map((hit, index) => ({ rank: rank(hit), index, hit }))
    .sort((first, second) => first.rank - second.rank || first.index - second.index)
    .slice(0, MOST_RESULTS)
    .map((hit) => hit.hit);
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

  const run = (hit?: Hit) => {
    if (!hit) return;
    close();
    hit.run();
  };

  useLayoutEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setAt((at + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % (hits.length || 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(hits[at]);
    }
  };

  return (
    <Modal class="palette" label="Recherche" onClose={close}>
      <SearchField hits={hits} at={at} text={text} setText={setText} setAt={setAt} onKeyDown={onKeyDown} />
      {text.trim() ? null : <p class="soft debut">Aller à une vue</p>}
      <ul role="listbox" id="hits" ref={list}>
        {hits.map((hit, index) => (
          <HitRow key={index} index={index} at={at} run={run} hit={hit} setAt={setAt} />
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
  onKeyDown: (event: KeyboardEvent) => void;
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
        onInput={(event) => {
          setText(event.currentTarget.value);
          setAt(0);
        }}
        onKeyDown={onKeyDown}
      />
      <button class="fant" aria-label="Fermer" onClick={close}>
        <Icon name="close" />
      </button>
    </div>
  );
}

interface HitRowProps {
  index: number;
  at: number;
  run: (hit?: Hit) => void;
  hit: Hit;
  setAt: (value: number) => void;
}

function HitRow({ index, at, run, hit, setAt }: HitRowProps) {
  return (
    <li
      class={`res${index === at ? ' ici' : ''}`}
      role="option"
      id={`hit${index}`}
      aria-selected={index === at}
      onClick={() => run(hit)}
      onMouseMove={() => {
        if (at !== index) setAt(index);
      }}
    >
      <span class="grow">{hit.label}</span>
      <span class="soft">{hit.right}</span>
    </li>
  );
}
