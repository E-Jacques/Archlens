// Modules : l'arborescence, le détail d'un module ou d'un système, et l'architecture de leurs classes.
import type { PatternCard } from '@archlens/core/patterns/catalog.ts';
import type { BuildSystem, Lang, Confidence, PatternRole, LayerViolation } from '@archlens/core/model.ts';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { h } from '../lib/dom.ts';
import { Term } from '../lib/pop.tsx';
import { Ico } from '../lib/icons.tsx';
import { n, plain, uniq } from '../lib/text.ts';
import { classSource, inCycle, inE, outE, packagesOf, typesOf, type Source } from './classes.ts';
import {
  nice,
  packages,
  projects,
  types,
  V,
  type ModuleRow,
  type PatternRow,
  type RefRow,
  type TypeRow,
} from './data.ts';
import { code, last, pname, stackOf, statusOf, systemOf, touched } from './map.ts';
import { Chooser, Diagram, Link, Page, Segmented, Stat, Tag, TypeChips, type Kids } from './parts.tsx';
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
    [...touched].filter((id) => rows(id).length).sort((a, b) => rows(b).length - rows(a).length)[0] ??
    [...code].sort((a, b) => b.types - a.types)[0]?.id;

  if (!first) return <Page title="Modules" lead="Aucun code analysable dans ce dépôt." />;
  let at: Spot = { key: 'm', id: first };

  if (focus) {
    at = { key: focus[0], id: focus.slice(2) };

    if (at.key === 'p') {
      const q = packages.get(at.id);

      at = { key: 'm', id: q?.project ?? '', pack: q?.name };
    }

    // `c:` : une classe, montrée parmi celles de son module.
    if (at.key === 'c') {
      const t = types.get(at.id);

      at = { key: 'm', id: t?.project ?? '', classId: t?.id };
    }

    if (at.key === 'm' && projects.has(at.id) && !projects.get(at.id)!.files) at.key = 's';
    if (at.key === 'm' ? !projects.has(at.id) : !system(at.id)) at = { key: 'm', id: first };
  }

  const { key: k, id, pack, classId: cls } = at;

  return (
    <Page title="Modules" lead={<ModulesLead />}>
      <div class="cols">
        <Chooser
          list={() => <Tree at={at} />}
          text={k === 's' ? system(id)!.name : pack ? `${pname(id)}, ${last(pack)}` : pname(id)}
          name={k === 's' ? 'Système' : 'Module'}
        />
        <div class="detail" key={`${k}:${id}:${pack ?? ''}`}>
          {k === 's' ? (
            <SystemDetail system={system(id)!} />
          ) : (
            <ModuleDetail id={id} pack={pack} classId={cls} />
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
function nodes(s: System) {
  const up = (m: string): string | undefined => {
    const x = projects.get(projects.get(m)!.parent!);

    return x && x.id !== s.id && x.id !== '.' ? x.id : undefined;
  };

  const children = new Map<string | undefined, string[]>();
  const seen = new Set<string>();

  const put = (m: string) => {
    if (seen.has(m)) return;
    seen.add(m);
    const p = up(m);

    (children.get(p) ?? children.set(p, []).get(p)!).push(m);
    if (p) put(p);
  };

  s.modules.forEach(put);

  return { kids: children, inside: new Set(s.modules) };
}

/** Déplie le chemin jusqu'à ce qui est montré. Au premier affichage, un petit dépôt s'ouvre en entier. */
function openPathTo(k: string, id: string): void {
  if (!opened.size && V.systems.length < MOST_OPEN_SYSTEMS + 1)
    V.systems.forEach((s) => opened.add(`s:${s.id}`));
  opened.add(`${k}:${id}`);

  if (k === 'm') {
    opened.add(`s:${systemOf.get(id)}`);
    for (
      let q = projects.get(projects.get(id)!.parent!), i = 0;
      q && i < MOST_ANCESTORS;
      q = projects.get(q.parent!), i++
    )
      opened.add(q.files ? `m:${q.id}` : `s:${q.id}`);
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
  hasChildren: kids,
  className: cls,
  act,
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
        class={`li ${cls}${at === here ? ' ici' : ''}`}
        style={`padding-left:${INDENT.first + depth * INDENT.step}px`}
        title={title}
        aria-expanded={kids ? on : undefined}
        aria-current={at === here ? 'true' : undefined}
        onClick={() => (kids && at === here ? flip() : act())}
      >
        {kids ? (
          <span class={`chev${on ? '' : ' ferme'}`}>
            <Ico name="down" size={16} />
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
  private readonly out: Kids[] = [];
  private readonly search: string;
  private readonly here: string;
  private readonly redraw: () => void;

  constructor(s: string, here: string, redraw: () => void) {
    this.search = s;
    this.here = here;
    this.redraw = redraw;
  }

  all(): Kids[] {
    for (const sys of V.systems) if (sys.modules.some((m) => this.match(m))) this.system(sys);

    return this.out;
  }

  private match(m: string): boolean {
    const { search: s } = this;

    return !s || plain(pname(m)).includes(s) || rows(m).some((t) => plain(t.name).includes(s));
  }

  private isOpen(key: string): boolean {
    return opened.has(key) || !!this.search;
  }

  private push(row: Omit<TreeRowProps, 'here' | 'filtered' | 'redraw'>): void {
    this.out.push(
      <TreeRow key={row.at} {...row} here={this.here} filtered={!!this.search} redraw={this.redraw} />,
    );
  }

  private system(sys: System): void {
    const key = `s:${sys.id}`;
    const builds = uniq(sys.modules.map((m) => nice(projects.get(m)!.nx ? 'nx' : projects.get(m)!.build)));

    this.push({
      at: key,
      depth: 0,
      right: builds.filter((b) => b !== 'aucun').join(', '),
      hasChildren: true,
      className: 'dos',
      act: () => go('modules', key),
      children: sys.name,
    });

    if (!this.isOpen(key)) return;
    const tree = nodes(sys);

    (tree.kids.get(undefined) ?? []).forEach((m) => this.module(tree, m, 1));
  }

  private any({ kids: children, inside }: ReturnType<typeof nodes>, x: string): boolean {
    return (
      (inside.has(x) && this.match(x)) ||
      (children.get(x) ?? []).some((y) => this.any({ kids: children, inside }, y))
    );
  }

  private module(tree: ReturnType<typeof nodes>, m: string, depth: number): void {
    if (!this.any(tree, m)) return;
    const own = tree.inside.has(m);
    const key = `${own ? 'm' : 's'}:${m}`;

    this.push({
      at: key,
      depth,
      right: own ? (statusOf(m) ?? '') : 'groupe',
      hasChildren: true,
      className: own ? 'mo' : 'dos',
      act: () => go('modules', key),
      children: pname(m),
    });

    if (!this.isOpen(key)) return;
    (tree.kids.get(m) ?? []).forEach((b) => this.module(tree, b, depth + 1));
    if (own) for (const p of packagesOf(m)) this.package(p, m, depth + 1);
  }

  private package(p: ReturnType<typeof packagesOf>[number], m: string, depth: number): void {
    const { search: s } = this;

    const ts = rows(m).filter(
      (t) => t.package === p.name && (!s || plain(t.name).includes(s) || plain(pname(m)).includes(s)),
    );

    if (!ts.length) return;

    this.push({
      at: `p:${p.id}`,
      depth,
      right: 'package',
      className: 'pk',
      act: () => go('modules', `p:${p.id}`, 'classes'),
      title: p.name,
      children: last(p.name),
    });

    for (const t of ts.slice(0, MAX_CLASSES))
      this.push({
        at: `t:${t.id}`,
        depth: depth + 1,
        right: t.status ?? '',
        className: 'cl',
        act: () => showType(t.id),
        children: t.name,
      });

    if (ts.length > MAX_CLASSES)
      this.out.push(<p class="soft reste">{`et ${ts.length - MAX_CLASSES} autres`}</p>);
  }
}

function Tree({ at: { key: k, id } }: { at: Spot }) {
  const [text, setText] = useState('');
  const [, again] = useState(0);
  const nav = useRef<HTMLElement>(null);
  const here = `${k}:${id}`;

  useLayoutEffect(() => {
    openPathTo(k, id);
    again((x) => x + 1);

    requestAnimationFrame(() => {
      const e = nav.current?.querySelector<HTMLElement>('.ici');

      if (e) nav.current!.scrollTop = e.offsetTop - nav.current!.clientHeight / 2;
    });
  }, [here]);

  const s = plain(text);

  const out = new TreeRows(s, here, () => again((x) => x + 1)).all();

  return (
    <nav class="pan arbre" aria-label="Arborescence" ref={nav}>
      <input
        type="search"
        placeholder="Filtrer"
        aria-label="Filtrer les modules"
        value={text}
        onInput={(e) => setText(e.currentTarget.value)}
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

function ModuleDetail({ id, pack, classId: cls }: { id: string; pack?: string; classId?: string }) {
  const p = projects.get(id)!;
  const s = statusOf(id);
  const parent = projects.get(p.parent!);

  const pats = V.patterns.filter(
    (x) => !x.missing && (x.project === id || x.roles.some((r) => types.get(r.typeId!)?.project === id)),
  );

  const refs = V.refs.filter((r) => r.from === id && r.declared.length);
  const tags = p.tags.filter((t) => !t.startsWith('npm:'));

  return (
    <>
      <section>
        <div class="titre">
          <h2 class="nom">{p.name}</h2>
          <span class="soft">{stackOf([id])}</span>
          {s ? <Stat of={s} /> : null}
        </div>
        <p class="gros">{describe(p)}</p>
      </section>
      <Both
        by={ties.filter((t) => t.to === id)}
        on={ties.filter((t) => t.from === id)}
        near={['(dépendances entrantes)', 'Aucun module ne s’appuie dessus.']}
        far={['(dépendances sortantes)', 'Il ne dépend d’aucun autre module.']}
      />
      <ClassPanel key={cls} ids={[id]} pack={pack} classId={cls} />
      <ModuleFacts project={p} parent={parent} tags={tags} references={refs} patterns={pats} />
    </>
  );
}

function ModuleNames({ project: p, parent }: { project: ModuleRow; parent: ModuleRow | undefined }) {
  return (
    <>
      {p.coords !== p.name ? (
        <>
          <dt>Coordonnées</dt>
          <dd>
            <code>{p.coords}</code>
          </dd>
        </>
      ) : null}
      {parent ? (
        <>
          <dt>Rattaché à</dt>
          <dd>
            {parent.name}
            {p.declaredBy ? <span class="soft">{` (${p.declaredBy})`}</span> : null}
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
  references: RefRow[];
  patterns: PatternRow[];
}

function ModuleFacts({ project: p, parent, tags, references: refs, patterns: pats }: ModuleFactsProps) {
  return (
    <details class="pan">
      <summary>Build, taille et patterns</summary>
      <dl class="faits">
        <dt>Chemin</dt>
        <dd>
          <code>{p.id}</code>
        </dd>
        <ModuleNames project={p} parent={parent} />
        <dt>Taille</dt>
        <dd>{`${n(p.files, 'fichier')}, ${n(p.lines, 'ligne')}`}</dd>
        {tags.length ? (
          <>
            <dt>Étiquettes</dt>
            <dd>
              {tags.map((t) => (
                <Tag>{t}</Tag>
              ))}
            </dd>
          </>
        ) : null}
        {p.aliases.length ? (
          <>
            <dt>Aussi connu comme</dt>
            <dd>{p.aliases.join(', ')}</dd>
          </>
        ) : null}
        <DeclaredReferences references={refs} />
        <ModulePatterns patterns={pats} />
      </dl>
    </details>
  );
}

function DeclaredReferences({ references: refs }: { references: RefRow[] }) {
  return refs.length ? (
    <>
      <dt>Références déclarées</dt>
      <dd class="pile">
        {refs.map((r) => (
          <span>
            <b>{r.toName}</b>
            <span class="soft">{` ${uniq(r.declared.map((d) => `${d.via}, ${d.scope}`)).join(' ; ')} : ${r.status}`}</span>
          </span>
        ))}
      </dd>
    </>
  ) : null;
}

function ModulePatterns({ patterns: pats }: { patterns: PatternRow[] }) {
  return pats.length ? (
    <>
      <dt>Patterns</dt>
      <dd>
        {pats.map((x) => (
          <button class="puce" onClick={() => go('patterns', x.key)}>{`${x.pattern} : ${x.subject}`}</button>
        ))}
      </dd>
    </>
  ) : null;
}

function SystemDetail({ system: s }: { system: System }) {
  const { by, on } = outer(s);

  return (
    <>
      <section>
        <div class="titre">
          <h2 class="nom">{s.name}</h2>
          <span class="soft">{`Système, ${stackOf(s.modules)}`}</span>
        </div>
        <p class="gros">
          {s.description ??
            `${n(s.modules.length, 'module')} et ${n(s.modules.flatMap(rows).length, 'classe')}. Chaque cadre du diagramme est un module.`}
        </p>
      </section>
      <div class="puces">
        {s.modules.map((m) => (
          <button key={m} class="puce" onClick={() => toModule(m)}>
            {pname(m)}
            {statusOf(m) ? <span class="soft">{` ${statusOf(m)}`}</span> : null}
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
        ids={s.modules}
        title={s.modules.length > 1 ? 'Les classes de ses modules' : 'Ses classes'}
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
    ? uniq([...(outE.get(only) ?? []).map((e) => e[1]), ...(inE.get(only) ?? []).map((e) => e[0])])
    : [];

  // Une classe choisie amène ses voisines des autres modules.
  return uniq([...ids.flatMap(rows), ...near.map((x) => types.get(x)).filter((t) => t !== undefined)]);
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
      <Ico name="close" size={18} />
    </button>
  );
}

type PartName = readonly [string, string];

/** Les modules, ou les packages d'un seul module : identifiant et nom court. */
function partsOf(ids: string[]): PartName[] {
  return ids.length > 1
    ? ids.filter((i) => rows(i).length).map((i) => [i, pname(i)] as const)
    : packagesOf(ids[0]).map((p) => [p.name, last(p.name)] as const);
}

/** Deux packages qui finissent pareil gardent leur nom entier. */
const unambiguous = (parts: PartName[]): PartName[] =>
  parts.map(([k, l]) => [k, parts.filter((q) => q[1] === l).length > 1 ? k : l]);

const legend = (d: Source) =>
  h(
    'div.legend',
    h('span.k.is', 'est une sorte de'),
    h('span.k.has', 'contient'),
    h('span.k.use', 'utilise'),
    d.drawn.some((t) => t.status) ? h('span.k.chg', 'changé ici') : null,
    d.drawn.some((t) => (outE.get(t.id) ?? []).some((e) => cyclic(e[0], e[1])))
      ? h('span.k.cyc', 'cycle')
      : null,
  );

/** Colore ce qui change et les liens d'un cycle. */
const decorate = (el: Element, a: string, b?: string) => {
  if (b) {
    if (cyclic(a, b)) el.classList.add('cyc');
  } else {
    const t = types.get(a);

    if (t?.status) el.classList.add('chg', t.status === 'ajouté' ? 'new' : 'mod');
  }
};

interface ClassPanelProps {
  ids: string[];
  pack?: string;
  classId?: string;
  title?: string;
}

/** Panneau « Ses classes » : filtres, niveau de détail, diagramme cliquable. */
function ClassPanel({ ids, pack, classId: cls, title = 'Ses classes' }: ClassPanelProps) {
  const [only, setOnly] = useState(cls);

  const whole = classesShown(ids, only);
  const many = ids.length > 1;

  const parts = partsOf(ids);
  const [part, setPart] = useState(!many && parts.some((p) => p[0] === pack) ? pack! : '');

  const detailed = many ? MOST_DETAILED.many : MOST_DETAILED.few;
  const [level, setLevel] = useState<number>(whole.length > detailed ? 0 : 1);

  const [max, setMax] = useState(MOST_CLASSES_DRAWN.first);

  if (!whole.length) return <NoClass title={title} />;

  const d = sourceOf(part ? whole.filter((t) => (many ? t.project : t.package) === part) : whole, {
    level,
    max,
    byModule: (many || whole.some((t) => t.project !== ids[0])) && !part,
    first: part ? undefined : only,
  });

  return (
    <section class="pan classes" id="classes">
      <div class="entre">
        <h2>
          {title}
          <span class="soft">{` ${whole.length}`}</span>
        </h2>
        <Segmented options={[...LEVELS]} value={level} onPick={setLevel} label="Niveau de détail" />
      </div>
      <PartChoice names={unambiguous(parts)} many={many} part={part} setPart={setPart} setMax={setMax} />
      <ClassesDrawing
        only={only}
        part={part}
        setOnly={setOnly}
        source={d}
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

function PartChoice({ names, many, part, setPart, setMax }: PartChoiceProps) {
  return names.length > 1 ? (
    <div class="filtres">
      <Segmented
        options={[['', many ? 'Tous les modules' : 'Tous les packages'], ...names]}
        value={part}
        onPick={(v) => {
          setPart(v);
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

function ClassesDrawing({
  only,
  part,
  setOnly,
  source: d,
  max,
  setMax,
  many,
  ids,
  title,
}: ClassesDrawingProps) {
  return (
    <div>
      {only && !part ? <FocusedClass id={only} leave={() => setOnly(undefined)} /> : null}
      {d.hidden ? (
        <p class="soft">
          {`Les ${d.drawn.length} classes les plus reliées, sur ${d.drawn.length + d.hidden}. `}
          {max < MOST_CLASSES_DRAWN.more ? (
            <Link onClick={() => setMax(MOST_CLASSES_DRAWN.more)}>En montrer plus</Link>
          ) : null}
        </p>
      ) : null}
      {d.drawn.length ? (
        <Diagram
          source={d.source}
          name={`classes-${many ? 'systeme' : pname(ids[0])}`}
          targets={d.targets}
          lit={only && !part ? [only] : undefined}
          around
          zoomLit
          onpick={showType}
          max={640}
          decorate={decorate}
          legend={legend(d)}
        />
      ) : (
        <p class="soft">Ces classes ne se connaissent pas entre elles : il n’y a pas de lien à dessiner.</p>
      )}
      {d.alone.length ? (
        <div class="alone">
          <h3>{d.drawn.length ? 'Sans lien avec les autres' : 'Classes'}</h3>
          <TypeChips of={d.alone} />
        </div>
      ) : null}
      <ToWorkshop source={d} title={title} many={many} ids={ids} />
    </div>
  );
}

interface ToWorkshopProps {
  source: Source;
  title: string;
  many: boolean;
  ids: string[];
}

function ToWorkshop({ source: d, title, many, ids }: ToWorkshopProps) {
  return d.drawn.length ? (
    <Link
      onClick={() => {
        ui.draft = {
          name: `Classes de ${title === 'Ses classes' ? (many ? 'ce système' : pname(ids[0])) : title}`,
          source: d.source,
        };

        go('mermaid');
      }}
    >
      Modifier en Mermaid
    </Link>
  ) : null;
}
