// Composants : l'arbre des composants d'une application front, et la fiche de chacun.
// Un « dumb » ne connaît que ses entrées et ses sorties ; un « container » touche au reste du système.
import type { Outside } from '@archlens/core/model.ts';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from '../lib/icons.tsx';
import { Term } from '../lib/pop.tsx';
import { counted, plain } from '../lib/text.ts';
import { componentTree, rootsByProject } from './component-tree.ts';
import { byId, COMPONENTS, types, VIEW, type ComponentRow } from './data.ts';
import { projectName } from './map.ts';
import {
  Chip,
  Chooser,
  Diagram,
  Link,
  Page,
  Part,
  Sign,
  Some,
  Statistic,
  Tag,
  Where,
  type Children,
} from './parts.tsx';
import { showType } from './sheets.tsx';
import { go } from './state.ts';

const INDENT = { first: 8, step: 20 };
const MOST_ROWS = 200;
const MOST_CHIPS = 14;
/** Avec peu d'applications, l'arbre s'ouvre sur leurs premiers composants. */
const MOST_OPEN_GROUPS = 3;
const PATH_SEPARATOR = '>';

const KIND_TEXT: Record<ComponentRow['kind'], string> = { container: 'Container', dumb: 'Dumb' };

const all = byId(COMPONENTS);
const groups = COMPONENTS.length ? rootsByProject() : [];
const opened = new Set<string>();

const innerOf = (component: ComponentRow): ComponentRow[] =>
  [...component.children, ...component.opens].flatMap((id) => all.get(id) ?? []);

const usersOf = (id: string): ComponentRow[] =>
  COMPONENTS.filter((component) => component.children.includes(id) || component.opens.includes(id));

const pick = (id: string) => go('composants', id);

/** Sans choix : ce que la branche change, sinon la première racine qui contient quelque chose. */
const firstShown = (): ComponentRow =>
  COMPONENTS.find((component) => types.get(component.id)?.status) ??
  groups.flatMap((group) => group.roots).find((component) => component.children.length) ??
  COMPONENTS[0];

export function Components({ focus }: { focus?: string }) {
  const current = all.get(focus ?? '') ?? firstShown();

  return (
    <Page title="Composants" lead={<ComponentsLead />}>
      <div class="cols">
        <Chooser list={() => <Tree current={current} />} text={current.name} name="Composant" />
        <div class="detail" key={current.id}>
          <ComponentDetail component={current} />
        </div>
      </div>
    </Page>
  );
}

function ComponentsLead() {
  const containers = COMPONENTS.filter((component) => component.kind === 'container').length;

  return (
    <>
      {`${counted(COMPONENTS.length, 'composant')} : ${counted(containers, 'container')}, ${COMPONENTS.length - containers} dumb. Un `}
      <Term of="dumb">dumb</Term>
      {' n’a que des entrées et des sorties ; un '}
      <Term of="container">container</Term>
      {' touche au reste du système.'}
    </>
  );
}

/** Le chemin de la première racine jusqu'à ce composant. */
function pathTo(id: string): string[] | undefined {
  const search = (component: ComponentRow, before: string[]): string[] | undefined => {
    const path = [...before, component.id];

    if (component.id === id) return path;
    if (before.includes(component.id) || seen.has(component.id)) return undefined;
    seen.add(component.id);

    for (const inner of innerOf(component)) {
      const found = search(inner, path);

      if (found) return found;
    }

    return undefined;
  };

  const seen = new Set<string>();

  for (const group of groups)
    for (const root of group.roots) {
      const found = search(root, []);

      if (found) return [group.project, ...found];
    }

  return undefined;
}

/** Déplie tout ce qui mène à ce composant. Rend sa clé dans l'arbre. */
function openPathTo(id: string): string {
  const path = pathTo(id) ?? [];

  if (!opened.size && groups.length <= MOST_OPEN_GROUPS)
    for (const group of groups) opened.add(group.project);
  path.forEach((_, index) => opened.add(path.slice(0, index + 1).join(PATH_SEPARATOR)));

  return path.join(PATH_SEPARATOR);
}

interface RowProps {
  component: ComponentRow;
  path: string[];
  here: string;
  setHere: (key: string) => void;
  redraw: () => void;
}

/** Un composant de l'arbre, puis ceux qu'il contient s'il est déplié. */
function ComponentBranch({ component, path, here, setHere, redraw }: RowProps) {
  const at = [...path, component.id];
  const key = at.join(PATH_SEPARATOR);
  // Un composant peut se contenir lui-même : on ne le déplie pas deux fois.
  const inner = path.includes(component.id) ? [] : innerOf(component);
  const isOpen = opened.has(key);

  const act = () => {
    if (isOpen && key === here) opened.delete(key);
    else opened.add(key);
    // Un composant utilisé à plusieurs endroits reste là où on l'a choisi.
    setHere(key);
    pick(component.id);
    redraw();
  };

  return (
    <>
      <ComponentLine
        component={component}
        depth={path.length}
        isHere={key === here}
        isOpen={inner.length ? isOpen : undefined}
        act={act}
      />
      {isOpen
        ? inner.map((other) => (
            <ComponentBranch
              key={other.id}
              component={other}
              path={at}
              here={here}
              setHere={setHere}
              redraw={redraw}
            />
          ))
        : null}
    </>
  );
}

interface ComponentLineProps {
  component: ComponentRow;
  depth: number;
  isHere: boolean;
  /** Absent quand il n'y a rien à déplier. */
  isOpen?: boolean;
  act: () => void;
}

function ComponentLine({ component, depth, isHere, isOpen, act }: ComponentLineProps) {
  const status = types.get(component.id)?.status;

  return (
    <button
      class={`li${isHere ? ' ici' : ''}`}
      style={`padding-left:${INDENT.first + depth * INDENT.step}px`}
      aria-expanded={isOpen}
      aria-current={isHere ? 'true' : undefined}
      onClick={act}
    >
      {isOpen === undefined ? null : <Chevron isOpen={isOpen} />}
      {status ? <Sign of={status} /> : null}
      <span class="grow">{component.name}</span>
      <KindMark kind={component.kind} />
    </button>
  );
}

const Chevron = ({ isOpen }: { isOpen: boolean }) => (
  <span class={`chev${isOpen ? '' : ' ferme'}`}>
    <Icon name="down" size={16} />
  </span>
);

const KindMark = ({ kind }: { kind: ComponentRow['kind'] }) => (
  <span class={`nature ${kind}`}>{KIND_TEXT[kind]}</span>
);

function Tree({ current }: { current: ComponentRow }) {
  const [text, setText] = useState('');
  const [, again] = useState(0);
  const [here, setHere] = useState('');
  const nav = useRef<HTMLElement>(null);
  const redraw = () => again((count) => count + 1);
  const needle = plain(text);

  useLayoutEffect(() => {
    const isSame = here.split(PATH_SEPARATOR).at(-1) === current.id;

    if (!isSame) setHere(openPathTo(current.id));

    requestAnimationFrame(() => {
      nav.current?.querySelector('.ici')?.scrollIntoView({ block: 'nearest' });
    });
  }, [current.id]);

  return (
    <nav class="pan arbre large" aria-label="Arbre des composants" ref={nav}>
      <input
        type="search"
        placeholder="Filtrer"
        aria-label="Filtrer les composants"
        value={text}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <div>
        {needle ? (
          <Matches needle={needle} current={current} />
        ) : (
          groups.map((group) => (
            <Group key={group.project} group={group} here={here} setHere={setHere} redraw={redraw} />
          ))
        )}
      </div>
    </nav>
  );
}

function Matches({ needle, current }: { needle: string; current: ComponentRow }) {
  const found = COMPONENTS.filter((component) => plain(component.name).includes(needle));

  if (!found.length) return <p class="soft reste">Rien ne correspond.</p>;

  return (
    <Some of={found} max={MOST_ROWS}>
      {(component) => (
        <ComponentLine
          key={component.id}
          component={component}
          depth={0}
          isHere={component === current}
          act={() => pick(component.id)}
        />
      )}
    </Some>
  );
}

interface GroupProps {
  group: (typeof groups)[number];
  here: string;
  setHere: (key: string) => void;
  redraw: () => void;
}

/** Un module, et les composants que personne d'autre n'utilise : pages, fenêtres, racine de l'application. */
function Group({ group: { project, roots }, here, setHere, redraw }: GroupProps) {
  const isOpen = opened.has(project);

  const flip = () => {
    if (isOpen) opened.delete(project);
    else opened.add(project);
    redraw();
  };

  return (
    <>
      <button class="li dos" aria-expanded={isOpen} onClick={flip}>
        <Chevron isOpen={isOpen} />
        <span class="grow">{projectName(project)}</span>
        <span class="soft">{roots.length}</span>
      </button>
      {isOpen
        ? roots.map((root) => (
            <ComponentBranch
              key={root.id}
              component={root}
              path={[project]}
              here={here}
              setHere={setHere}
              redraw={redraw}
            />
          ))
        : null}
    </>
  );
}

function ComponentDetail({ component }: { component: ComponentRow }) {
  const status = types.get(component.id)?.status;

  return (
    <>
      <section>
        <div class="titre">
          <h2 class="nom">{component.name}</h2>
          <KindMark kind={component.kind} />
          {status ? <Statistic of={status} /> : null}
        </div>
        <p class="gros">{describe(component)}</p>
        <div class="puces">
          <Chip id={component.project} />
          <Where at={component.at} />
        </div>
      </section>
      <Ports component={component} />
      <Neighbours component={component} />
      <TreeDrawing component={component} />
      <Link onClick={() => showType(component.id)}>Voir ses méthodes et ses champs</Link>
    </>
  );
}

function describe({ kind, inputs, outputs, children, outside }: ComponentRow): string {
  if (kind === 'container')
    return `Relié au reste du système par ${counted(outside.length, 'point')}. Il contient ${counted(children.length, 'composant')}.`;

  return inputs.length || outputs.length
    ? 'Il ne connaît que ce qu’on lui donne, et ne touche à rien d’autre.'
    : 'Ni entrée, ni sortie, ni lien avec le reste du système : il assemble ou il affiche.';
}

const Names = ({ title, of, none }: { title: string; of: string[]; none: string }) => (
  <section>
    <h3>{title}</h3>
    {of.length ? (
      <ul class="membres">
        <Some of={of} max={MOST_CHIPS}>
          {(name) => (
            <li key={name}>
              <code>{name}</code>
            </li>
          )}
        </Some>
      </ul>
    ) : (
      <p class="soft">{none}</p>
    )}
  </section>
);

/** Ce qui entre, ce qui sort, ce qu'il garde, et ce qu'il va chercher ailleurs. */
function Ports({ component: { inputs, outputs, state, outside } }: { component: ComponentRow }) {
  return (
    <div class="pan">
      <div class="cols">
        <Names title="Entrées" of={inputs} none="Aucune." />
        <Names title="Sorties" of={outputs} none="Aucune." />
        <Names title="État gardé" of={state} none="Aucun." />
        {outside.length ? (
          <section>
            <h3>Ce qui en fait un container</h3>
            <ul class="membres">
              {outside.map((item) => (
                <OutsideLine key={item.name} item={item} />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function OutsideLine({ item }: { item: Outside }) {
  const { type } = item;

  return (
    <li>
      <span class="grow">
        {type && types.has(type) ? (
          <Link onClick={() => showType(type)}>{item.name}</Link>
        ) : (
          <code>{item.name}</code>
        )}
        <span class="soft">{item.note}</span>
      </span>
    </li>
  );
}

const ComponentChips = ({ title, of }: { title: string; of: ComponentRow[] }) =>
  of.length ? (
    <Chips title={title}>
      <Some of={of} max={MOST_CHIPS}>
        {(component) => (
          <button key={component.id} class={`puce ${component.kind}`} onClick={() => pick(component.id)}>
            {component.name}
          </button>
        )}
      </Some>
    </Chips>
  ) : null;

const Chips = ({ title, children }: { title: string; children: Children }) => (
  <Part title={title}>
    <div class="puces">{children}</div>
  </Part>
);

function Neighbours({ component }: { component: ComponentRow }) {
  const screens = VIEW.screens.filter((screen) => screen.type === component.id);
  const opens = component.opens.flatMap((id) => all.get(id) ?? []);

  return (
    <>
      {screens.length ? (
        <Chips title="Affiché à l’adresse">
          {screens.map((screen) => (
            <button key={screen.key} class="puce" onClick={() => go('sequences', `scr:${screen.key}`)}>
              {screen.path}
            </button>
          ))}
        </Chips>
      ) : null}
      <ComponentChips title="Utilisé par" of={usersOf(component.id)} />
      <ComponentChips title="Contient" of={component.children.flatMap((id) => all.get(id) ?? [])} />
      <ComponentChips title="Ouvre" of={opens} />
    </>
  );
}

/** L'arbre dessiné : qui l'utilise, ce qu'il contient, et ce à quoi il touche. */
function TreeDrawing({ component }: { component: ComponentRow }) {
  const drawing = componentTree(component, usersOf(component.id), innerOf);

  if (!drawing.links) return null;

  return (
    <section class="pan classes">
      <h2>Son arbre</h2>
      <div>
        {drawing.hidden ? (
          <p class="soft">{`${counted(drawing.hidden, 'composant')} plus loin, sans place ici.`}</p>
        ) : null}
        <Diagram
          source={drawing.source}
          targets={drawing.targets}
          name={`composant-${component.name}`}
          onpick={pick}
          max={560}
        />
        <p class="puces">
          <Tag>Cadre épais : container</Tag>
          <Tag>Arrondi : dumb</Tag>
          <Tag>Pointillés : ouvert par du code, ou hors des composants</Tag>
        </p>
      </div>
    </section>
  );
}
