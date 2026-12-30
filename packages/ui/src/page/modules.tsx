// Modules : l'arborescence, le détail d'un module ou d'un système, et l'architecture de leurs classes.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { html } from '../lib/dom.ts';
import { Term } from '../lib/pop.tsx';
import { Icon } from '../lib/icons.tsx';
import { counted, plain, unique } from '../lib/text.ts';
import {
  classSource,
  inCycle,
  incomingEdges,
  outgoingEdges,
  packagesOf,
  typesOf,
  type Source,
} from './classes.ts';
import {
  nice,
  packages,
  projects,
  types,
  VIEW,
  type ModuleRow,
  type PatternRow,
  type ReferenceRow,
  type TypeRow,
} from './data.ts';
import { code, last, projectName, stackOf, statusOf, systemOf, touched } from './map.ts';
import {
  Chooser,
  Diagram,
  Link,
  Page,
  Segmented,
  Statistic,
  Tag,
  TypeChips,
  type Children,
} from './parts.tsx';
import { showType, TieList } from './sheets.tsx';
import { go, ui } from './state.ts';
import { describe, outer, system, ties, type System, type Tie } from './ties.ts';

/** Avec peu de systèmes, l'arbre s'ouvre déplié. */
const MOST_OPEN_SYSTEMS = 6;
const MOST_ANCESTORS = 20;
const INDENT = { first: 8, step: 20 };
const MOST_LINKS = { grouped: 4, plain: 8 };
/** Combien de classes un diagramme montre avec leurs membres. */
const MOST_DETAILED = { many: 6, few: 12 };
const MOST_CLASSES_DRAWN = { first: 30, more: 120 };

const rows = (id: string) => typesOf(id);
const opened = new Set<string>();

interface Spot {
  key: string;
  id: string;
  pack?: string;
  classId?: string;
}

export function Modules({ focus }: { focus?: string }) {
  const first =
    [...touched]
      .filter((id) => rows(id).length)
      .sort((first, second) => rows(second).length - rows(first).length)[0] ??
    [...code].sort((first, second) => second.types - first.types)[0]?.id;

  if (!first) return <Page title="Modules" lead="Aucun code analysable dans ce dépôt." />;
  let at: Spot = { key: 'm', id: first };

  if (focus) {
    at = { key: focus[0], id: focus.slice(2) };

    if (at.key === 'p') {
      const packageView = packages.get(at.id);

      at = { key: 'm', id: packageView?.project ?? '', pack: packageView?.name };
    }

    // `c:` : une classe, montrée parmi celles de son module.
    if (at.key === 'c') {
      const node = types.get(at.id);

      at = { key: 'm', id: node?.project ?? '', classId: node?.id };
    }

    if (at.key === 'm' && projects.has(at.id) && !projects.get(at.id)!.files) at.key = 's';
    if (at.key === 'm' ? !projects.has(at.id) : !system(at.id)) at = { key: 'm', id: first };
  }

  return modulesPage(at);
}

function modulesPage(at: Spot) {
  const { key, id, pack, classId } = at;

  return (
    <Page title="Modules" lead={<ModulesLead />}>
      <div class="cols">
        <Chooser
          list={() => <Tree at={at} />}
          text={key === 's' ? system(id)!.name : pack ? `${projectName(id)}, ${last(pack)}` : projectName(id)}
          name={key === 's' ? 'Système' : 'Module'}
        />
        <div class="detail" key={`${key}:${id}:${pack ?? ''}`}>
          {key === 's' ? (
            <SystemDetail system={system(id)!} />
          ) : (
            <ModuleDetail id={id} pack={pack} classId={classId} />
          )}
        </div>
      </div>
    </Page>
  );
}

function ModulesLead() {
  return (
    <>
      {'Un '}
      <Term of="système">système</Term>
      {' réunit des '}
      <Term of="module">modules</Term>
      {', qui contiennent des '}
      <Term of="package">packages</Term>
      {' et leurs classes.'}
    </>
  );
}

/** Classes montrées sous un package de l'arbre. */
const MAX_CLASSES = 60;

/** Un agrégateur intermédiaire (un pom parent, par exemple) garde sa place dans l'arbre. */
function nodes(system: System) {
  const up = (moduleId: string): string | undefined => {
    const project = projects.get(projects.get(moduleId)!.parent!);

    return project && project.id !== system.id && project.id !== '.' ? project.id : undefined;
  };

  const children = new Map<string | undefined, string[]>();
  const seen = new Set<string>();

  const put = (moduleName: string) => {
    if (seen.has(moduleName)) return;
    seen.add(moduleName);
    const path = up(moduleName);

    (children.get(path) ?? children.set(path, []).get(path)!).push(moduleName);
    if (path) put(path);
  };

  system.modules.forEach(put);

  return { kids: children, inside: new Set(system.modules) };
}

/** Déplie le chemin jusqu'à ce qui est montré. Au premier affichage, un petit dépôt s'ouvre en entier. */
function openPathTo(key: string, id: string): void {
  if (!opened.size && VIEW.systems.length < MOST_OPEN_SYSTEMS + 1)
    VIEW.systems.forEach((system) => opened.add(`s:${system.id}`));
  opened.add(`${key}:${id}`);

  if (key === 'm') {
    opened.add(`s:${systemOf.get(id)}`);
    for (
      let ancestor = projects.get(projects.get(id)!.parent!), index = 0;
      ancestor && index < MOST_ANCESTORS;
      ancestor = projects.get(ancestor.parent!), index++
    )
      opened.add(ancestor.files ? `m:${ancestor.id}` : `s:${ancestor.id}`);
  }
}

interface TreeRowProps {
  at: string;
  depth: number;
  right: string;
  hasChildren?: boolean;
  className: string;
  act: () => void;
  title?: string;
  children: string;
  here: string;
  filtered: boolean;
  redraw: () => void;
}

function TreeRow({
  at,
  depth,
  right,
  hasChildren,
  className: classId,
  act: action,
  title,
  children,
  here,
  filtered,
  redraw,
}: TreeRowProps) {
  const on = opened.has(at) || filtered;

  const flip = () => {
    if (opened.has(at)) opened.delete(at);
    else opened.add(at);
    redraw();
  };

  return (
    <div class="li-rang">
      <button
        class={`li ${classId}${at === here ? ' ici' : ''}`}
        style={`padding-left:${INDENT.first + depth * INDENT.step}px`}
        title={title}
        aria-expanded={hasChildren ? on : undefined}
        aria-current={at === here ? 'true' : undefined}
        onClick={() => (hasChildren && at === here ? flip() : action())}
      >
        {hasChildren ? (
          <span class={`chev${on ? '' : ' ferme'}`}>
            <Icon name="down" size={16} />
          </span>
        ) : null}
        <span class="grow">{children}</span>
        <span class="soft">{right}</span>
      </button>
    </div>
  );
}

/** Les lignes de l'arbre : systèmes, modules, packages, classes. `s` : le texte du filtre. */
class TreeRows {
  private readonly out: Children[] = [];
  private readonly search: string;
  private readonly here: string;
  private readonly redraw: () => void;

  constructor(needle: string, here: string, redraw: () => void) {
    this.search = needle;
    this.here = here;
    this.redraw = redraw;
  }

  all(): Children[] {
    for (const system of VIEW.systems)
      if (system.modules.some((module) => this.match(module))) this.system(system);

    return this.out;
  }

  private match(moduleName: string): boolean {
    const { search: needle } = this;

    return (
      !needle ||
      plain(projectName(moduleName)).includes(needle) ||
      rows(moduleName).some((node) => plain(node.name).includes(needle))
    );
  }

  private isOpen(key: string): boolean {
    return opened.has(key) || !!this.search;
  }

  private push(row: Omit<TreeRowProps, 'here' | 'filtered' | 'redraw'>): void {
    this.out.push(
      <TreeRow key={row.at} {...row} here={this.here} filtered={!!this.search} redraw={this.redraw} />,
    );
  }

  private system(system: System): void {
    const key = `s:${system.id}`;

    const builds = unique(
      system.modules.map((module) => nice(projects.get(module)!.nx ? 'nx' : projects.get(module)!.build)),
    );

    this.push({
      at: key,
      depth: 0,
      right: builds.filter((build) => build !== 'aucun').join(', '),
      hasChildren: true,
      className: 'dos',
      act: () => go('modules', key),
      children: system.name,
    });

    if (!this.isOpen(key)) return;
    const tree = nodes(system);

    (tree.kids.get(undefined) ?? []).forEach((moduleName) => this.module(tree, moduleName, 1));
  }

  private any({ kids: children, inside }: ReturnType<typeof nodes>, item: string): boolean {
    return (
      (inside.has(item) && this.match(item)) ||
      (children.get(item) ?? []).some((other) => this.any({ kids: children, inside }, other))
    );
  }

  private module(tree: ReturnType<typeof nodes>, moduleName: string, depth: number): void {
    if (!this.any(tree, moduleName)) return;
    const own = tree.inside.has(moduleName);
    const key = `${own ? 'm' : 's'}:${moduleName}`;

    this.push({
      at: key,
      depth,
      right: own ? (statusOf(moduleName) ?? '') : 'groupe',
      hasChildren: true,
      className: own ? 'mo' : 'dos',
      act: () => go('modules', key),
      children: projectName(moduleName),
    });

    if (!this.isOpen(key)) return;
    (tree.kids.get(moduleName) ?? []).forEach((second) => this.module(tree, second, depth + 1));
    if (own)
      for (const packageView of packagesOf(moduleName)) this.package(packageView, moduleName, depth + 1);
  }

  private package(
    packageView: ReturnType<typeof packagesOf>[number],
    moduleName: string,
    depth: number,
  ): void {
    const { search: needle } = this;

    const nodes = rows(moduleName).filter(
      (node) =>
        node.package === packageView.name &&
        (!needle || plain(node.name).includes(needle) || plain(projectName(moduleName)).includes(needle)),
    );

    if (!nodes.length) return;

    this.push({
      at: `p:${packageView.id}`,
      depth,
      right: 'package',
      className: 'pk',
      act: () => go('modules', `p:${packageView.id}`, 'classes'),
      title: packageView.name,
      children: last(packageView.name),
    });

    for (const node of nodes.slice(0, MAX_CLASSES))
      this.push({
        at: `t:${node.id}`,
        depth: depth + 1,
        right: node.status ?? '',
        className: 'cl',
        act: () => showType(node.id),
        children: node.name,
      });

    if (nodes.length > MAX_CLASSES)
      this.out.push(<p class="soft reste">{`et ${nodes.length - MAX_CLASSES} autres`}</p>);
  }
}

function Tree({ at: { key, id } }: { at: Spot }) {
  const [text, setText] = useState('');
  const [, again] = useState(0);
  const nav = useRef<HTMLElement>(null);
  const here = `${key}:${id}`;

  useLayoutEffect(() => {
    openPathTo(key, id);
    again((x) => x + 1);

    requestAnimationFrame(() => {
      const element = nav.current?.querySelector<HTMLElement>('.ici');

      if (element) nav.current!.scrollTop = element.offsetTop - nav.current!.clientHeight / 2;
    });
  }, [here]);

  const needle = plain(text);

  const out = new TreeRows(needle, here, () => again((x) => x + 1)).all();

  return (
    <nav class="pan arbre" aria-label="Arborescence" ref={nav}>
      <input
        type="search"
        placeholder="Filtrer"
        aria-label="Filtrer les modules"
        value={text}
        onInput={(event) => setText(event.currentTarget.value)}
      />
      <div>{out.length ? out : <p class="soft reste">Rien ne correspond.</p>}</div>
    </nav>
  );
}

const toModule = (id: string) => go('modules', `m:${id}`);

interface BothProps {
  by: Parameters<typeof TieList>[0]['of'];
  on: Parameters<typeof TieList>[0]['of'];
  near: [string, string];
  far: [string, string];
  via?: boolean;
}

function Both({ by, on, near, far, via }: BothProps) {
  return (
    <div class="cols">
      <UsedBy near={near} by={by} via={via} />
      <ReliesOn far={far} on={on} via={via} />
    </div>
  );
}

function UsedBy({ near, by, via }: { near: [string, string]; by: Tie[]; via: boolean | undefined }) {
  return (
    <section>
      <h3>
        {'Qui l’utilise '}
        <span class="soft">{near[0]}</span>
      </h3>
      <TieList
        of={by}
        side="from"
        none={near[1]}
        act={toModule}
        via={via ? 'to' : undefined}
        max={via ? MOST_LINKS.grouped : MOST_LINKS.plain}
      />
    </section>
  );
}

function ReliesOn({ far, on, via }: { far: [string, string]; on: Tie[]; via: boolean | undefined }) {
  return (
    <section>
      <h3>
        {'Sur qui il s’appuie '}
        <span class="soft">{far[0]}</span>
      </h3>
      <TieList
        of={on}
        side="to"
        none={far[1]}
        act={toModule}
        via={via ? 'from' : undefined}
        max={via ? MOST_LINKS.grouped : MOST_LINKS.plain}
      />
    </section>
  );
}

function ModuleDetail({ id, pack, classId }: { id: string; pack?: string; classId?: string }) {
  const project = projects.get(id)!;
  const needle = statusOf(id);
  const parent = projects.get(project.parent!);

  const patterns = VIEW.patterns.filter(
    (pattern) =>
      !pattern.missing &&
      (pattern.project === id || pattern.roles.some((role) => types.get(role.typeId!)?.project === id)),
  );

  const references = VIEW.refs.filter((reference) => reference.from === id && reference.declared.length);
  const tags = project.tags.filter((tag) => !tag.startsWith('npm:'));

  return (
    <>
      <section>
        <div class="titre">
          <h2 class="nom">{project.name}</h2>
          <span class="soft">{stackOf([id])}</span>
          {needle ? <Statistic of={needle} /> : null}
        </div>
        <p class="gros">{describe(project)}</p>
      </section>
      <Both
        by={ties.filter((tie) => tie.to === id)}
        on={ties.filter((tie) => tie.from === id)}
        near={['(dépendances entrantes)', 'Aucun module ne s’appuie dessus.']}
        far={['(dépendances sortantes)', 'Il ne dépend d’aucun autre module.']}
      />
      <ClassPanel key={classId} ids={[id]} pack={pack} classId={classId} />
      <ModuleFacts
        project={project}
        parent={parent}
        tags={tags}
        references={references}
        patterns={patterns}
      />
    </>
  );
}

function ModuleNames({ project, parent }: { project: ModuleRow; parent: ModuleRow | undefined }) {
  return (
    <>
      {project.coords !== project.name ? (
        <>
          <dt>Coordonnées</dt>
          <dd>
            <code>{project.coords}</code>
          </dd>
        </>
      ) : null}
      {parent ? (
        <>
          <dt>Rattaché à</dt>
          <dd>
            {parent.name}
            {project.declaredBy ? <span class="soft">{` (${project.declaredBy})`}</span> : null}
          </dd>
        </>
      ) : null}
    </>
  );
}

interface ModuleFactsProps {
  project: ModuleRow;
  parent: ModuleRow | undefined;
  tags: string[];
  references: ReferenceRow[];
  patterns: PatternRow[];
}

function ModuleFacts({ project, parent, tags, references, patterns }: ModuleFactsProps) {
  return (
    <details class="pan">
      <summary>Build, taille et patterns</summary>
      <dl class="faits">
        <dt>Chemin</dt>
        <dd>
          <code>{project.id}</code>
        </dd>
        <ModuleNames project={project} parent={parent} />
        <dt>Taille</dt>
        <dd>{`${counted(project.files, 'fichier')}, ${counted(project.lines, 'ligne')}`}</dd>
        {tags.length ? (
          <>
            <dt>Étiquettes</dt>
            <dd>
              {tags.map((tag) => (
                <Tag>{tag}</Tag>
              ))}
            </dd>
          </>
        ) : null}
        {project.aliases.length ? (
          <>
            <dt>Aussi connu comme</dt>
            <dd>{project.aliases.join(', ')}</dd>
          </>
        ) : null}
        <DeclaredReferences references={references} />
        <ModulePatterns patterns={patterns} />
      </dl>
    </details>
  );
}

function DeclaredReferences({ references }: { references: ReferenceRow[] }) {
  return references.length ? (
    <>
      <dt>Références déclarées</dt>
      <dd class="pile">
        {references.map((reference) => (
          <span>
            <b>{reference.toName}</b>
            <span class="soft">{` ${unique(reference.declared.map((declaration) => `${declaration.via}, ${declaration.scope}`)).join(' ; ')} : ${reference.status}`}</span>
          </span>
        ))}
      </dd>
    </>
  ) : null;
}

function ModulePatterns({ patterns }: { patterns: PatternRow[] }) {
  return patterns.length ? (
    <>
      <dt>Patterns</dt>
      <dd>
        {patterns.map((pattern) => (
          <button
            class="puce"
            onClick={() => go('patterns', pattern.key)}
          >{`${pattern.pattern} : ${pattern.subject}`}</button>
        ))}
      </dd>
    </>
  ) : null;
}

function SystemDetail({ system }: { system: System }) {
  const { by, on } = outer(system);

  return (
    <>
      <section>
        <div class="titre">
          <h2 class="nom">{system.name}</h2>
          <span class="soft">{`Système, ${stackOf(system.modules)}`}</span>
        </div>
        <p class="gros">
          {system.description ??
            `${counted(system.modules.length, 'module')} et ${counted(system.modules.flatMap(rows).length, 'classe')}. Chaque cadre du diagramme est un module.`}
        </p>
      </section>
      <div class="puces">
        {system.modules.map((module) => (
          <button key={module} class="puce" onClick={() => toModule(module)}>
            {projectName(module)}
            {statusOf(module) ? <span class="soft">{` ${statusOf(module)}`}</span> : null}
          </button>
        ))}
      </div>
      {by.length + on.length ? (
        <Both
          via
          by={by}
          on={on}
          near={['(depuis un autre système)', 'Personne à l’extérieur.']}
          far={['(dans un autre système)', 'Il ne dépend d’aucun autre système.']}
        />
      ) : null}
      <ClassPanel
        ids={system.modules}
        title={system.modules.length > 1 ? 'Les classes de ses modules' : 'Ses classes'}
      />
    </>
  );
}

export const sourceOf = classSource;
const cyclic = inCycle;

const LEVELS = [
  [0, 'Noms seuls'],
  [1, 'Propriétés'],
  [2, 'Propriétés et méthodes'],
] as const;

/** Les classes des modules, et les voisines de celle qui est choisie. */
function classesShown(ids: string[], only: string | undefined): TypeRow[] {
  const near = only
    ? unique([
        ...(outgoingEdges.get(only) ?? []).map((edge) => edge[1]),
        ...(incomingEdges.get(only) ?? []).map((edge) => edge[0]),
      ])
    : [];

  // Une classe choisie amène ses voisines des autres modules.
  return unique([
    ...ids.flatMap(rows),
    ...near.map((item) => types.get(item)).filter((node) => node !== undefined),
  ]);
}

function NoClass({ title }: { title: string }) {
  return (
    <section class="pan classes" id="classes">
      <h2>{title}</h2>
      <p class="soft">Aucune classe ici : ce code est fait de fonctions ou de configuration.</p>
    </section>
  );
}

function FocusedClass({ id, leave }: { id: string; leave: () => void }) {
  return (
    <button class="btn cible" title="Montrer toutes les classes de la même façon" onClick={leave}>
      {types.get(id)!.name}
      <Icon name="close" size={18} />
    </button>
  );
}

type PartName = readonly [string, string];

/** Les modules, ou les packages d'un seul module : identifiant et nom court. */
function partsOf(ids: string[]): PartName[] {
  return ids.length > 1
    ? ids.filter((id) => rows(id).length).map((id) => [id, projectName(id)] as const)
    : packagesOf(ids[0]).map((packageView) => [packageView.name, last(packageView.name)] as const);
}

/** Deux packages qui finissent pareil gardent leur nom entier. */
const unambiguous = (parts: PartName[]): PartName[] =>
  parts.map(([key, label]) => [key, parts.filter((part) => part[1] === label).length > 1 ? key : label]);

const legend = (source: Source) =>
  html(
    'div.legend',
    html('span.k.is', 'est une sorte de'),
    html('span.k.has', 'contient'),
    html('span.k.use', 'utilise'),
    source.drawn.some((node) => node.status) ? html('span.k.chg', 'changé ici') : null,
    source.drawn.some((node) => (outgoingEdges.get(node.id) ?? []).some((edge) => cyclic(edge[0], edge[1])))
      ? html('span.k.cyc', 'cycle')
      : null,
  );

/** Colore ce qui change et les liens d'un cycle. */
const decorate = (element: Element, first: string, second?: string) => {
  if (second) {
    if (cyclic(first, second)) element.classList.add('cyc');
  } else {
    const node = types.get(first);

    if (node?.status) element.classList.add('chg', node.status === 'ajouté' ? 'new' : 'mod');
  }
};

interface ClassPanelProps {
  ids: string[];
  pack?: string;
  classId?: string;
  title?: string;
}

/** Panneau « Ses classes » : filtres, niveau de détail, diagramme cliquable. */
function ClassPanel({ ids, pack, classId, title = 'Ses classes' }: ClassPanelProps) {
  const [only, setOnly] = useState(classId);

  const whole = classesShown(ids, only);
  const many = ids.length > 1;

  const parts = partsOf(ids);
  const [part, setPart] = useState(!many && parts.some((part) => part[0] === pack) ? pack! : '');

  const detailed = many ? MOST_DETAILED.many : MOST_DETAILED.few;
  const [level, setLevel] = useState<number>(whole.length > detailed ? 0 : 1);

  const [max, setMax] = useState(MOST_CLASSES_DRAWN.first);

  if (!whole.length) return <NoClass title={title} />;

  const source = sourceOf(
    part ? whole.filter((node) => (many ? node.project : node.package) === part) : whole,
    {
      level,
      max,
      byModule: (many || whole.some((node) => node.project !== ids[0])) && !part,
      first: part ? undefined : only,
    },
  );

  return (
    <section class="pan classes" id="classes">
      <ClassPanelHead title={title} count={whole.length} level={level} setLevel={setLevel} />
      <PartChoice names={unambiguous(parts)} many={many} part={part} setPart={setPart} setMax={setMax} />
      <ClassesDrawing
        only={only}
        part={part}
        setOnly={setOnly}
        source={source}
        max={max}
        setMax={setMax}
        many={many}
        ids={ids}
        title={title}
      />
    </section>
  );
}

interface PartChoiceProps {
  names: (readonly [string, string])[];
  many: boolean;
  part: string;
  setPart: (value: string) => void;
  setMax: (value: number) => void;
}

interface ClassPanelHeadProps {
  title: string;
  count: number;
  level: number;
  setLevel: (level: number) => void;
}

function ClassPanelHead({ title, count, level, setLevel }: ClassPanelHeadProps) {
  return (
    <div class="entre">
      <h2>
        {title}
        <span class="soft">{` ${count}`}</span>
      </h2>
      <Segmented options={[...LEVELS]} value={level} onPick={setLevel} label="Niveau de détail" />
    </div>
  );
}

function PartChoice({ names, many, part, setPart, setMax }: PartChoiceProps) {
  return names.length > 1 ? (
    <div class="filtres">
      <Segmented
        options={[['', many ? 'Tous les modules' : 'Tous les packages'], ...names]}
        value={part}
        onPick={(value) => {
          setPart(value);
          setMax(MOST_CLASSES_DRAWN.first);
        }}
        label={many ? 'Module' : 'Package'}
      />
    </div>
  ) : null;
}

interface ClassesDrawingProps {
  only: string | undefined;
  part: string;
  setOnly: (value: string | undefined) => void;
  source: Source;
  max: number;
  setMax: (value: number) => void;
  many: boolean;
  ids: string[];
  title: string;
}

function ClassesDrawing({ only, part, setOnly, source, max, setMax, many, ids, title }: ClassesDrawingProps) {
  return (
    <div>
      {only && !part ? <FocusedClass id={only} leave={() => setOnly(undefined)} /> : null}
      {source.hidden ? (
        <p class="soft">
          {`Les ${source.drawn.length} classes les plus reliées, sur ${source.drawn.length + source.hidden}. `}
          {max < MOST_CLASSES_DRAWN.more ? (
            <Link onClick={() => setMax(MOST_CLASSES_DRAWN.more)}>En montrer plus</Link>
          ) : null}
        </p>
      ) : null}
      {source.drawn.length ? (
        <Diagram
          source={source.source}
          name={`classes-${many ? 'systeme' : projectName(ids[0])}`}
          targets={source.targets}
          lit={only && !part ? [only] : undefined}
          around
          zoomLit
          onpick={showType}
          max={640}
          decorate={decorate}
          legend={legend(source)}
        />
      ) : (
        <p class="soft">Ces classes ne se connaissent pas entre elles : il n’y a pas de lien à dessiner.</p>
      )}
      {source.alone.length ? (
        <div class="alone">
          <h3>{source.drawn.length ? 'Sans lien avec les autres' : 'Classes'}</h3>
          <TypeChips of={source.alone} />
        </div>
      ) : null}
      <ToWorkshop source={source} title={title} many={many} ids={ids} />
    </div>
  );
}

interface ToWorkshopProps {
  source: Source;
  title: string;
  many: boolean;
  ids: string[];
}

function ToWorkshop({ source, title, many, ids }: ToWorkshopProps) {
  return source.drawn.length ? (
    <Link
      onClick={() => {
        ui.draft = {
          name: `Classes de ${title === 'Ses classes' ? (many ? 'ce système' : projectName(ids[0])) : title}`,
          source: source.source,
        };

        go('mermaid');
      }}
    >
      Modifier en Mermaid
    </Link>
  ) : null;
}
