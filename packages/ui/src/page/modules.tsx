// Modules : l'arborescence, le détail d'un module ou d'un système, et l'architecture de leurs classes.
import type { PatternCard } from '@archlens/core/patterns/catalog.ts';
import type { BuildSystem, Lang, Confidence, PatternRole, LayerViolation } from '@archlens/core/model.ts';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { h } from '../lib/dom.ts';
import { Term } from '../lib/pop.tsx';
import { Ico } from '../lib/icons.tsx';
import { n, plain, uniq } from '../lib/text.ts';
import { classSource, inCycle, inE, outE, packagesOf, typesOf, type Source } from './classes.ts';
import { nice, packages, projects, types, V, type ModuleRow, type PatternRow, type RefRow } from './data.ts';
import { code, last, pname, stackOf, statusOf, systemOf, touched } from './map.ts';
import { Chooser, Diagram, Link, Page, Segmented, Stat, Tag, TypeChips, type Kids } from './parts.tsx';
import { showType, TieList } from './sheets.tsx';
import { go, ui } from './state.ts';
import { describe, outer, system, ties, type System, type Tie } from './ties.ts';

const rows = (id: string) => typesOf(id);
const opened = new Set<string>();

interface Spot {
  k: string;
  id: string;
  pack?: string;
  cls?: string;
}

export function Modules({ focus }: { focus?: string }) {
  const first =
    [...touched].filter((id) => rows(id).length).sort((a, b) => rows(b).length - rows(a).length)[0] ??
    [...code].sort((a, b) => b.types - a.types)[0]?.id;

  if (!first) return <Page title="Modules" lead="Aucun code analysable dans ce dépôt." />;
  let at: Spot = { k: 'm', id: first };

  if (focus) {
    at = { k: focus[0], id: focus.slice(2) };

    if (at.k === 'p') {
      const q = packages.get(at.id);

      at = { k: 'm', id: q?.project ?? '', pack: q?.name };
    }

    // `c:` : une classe, montrée parmi celles de son module.
    if (at.k === 'c') {
      const t = types.get(at.id);

      at = { k: 'm', id: t?.project ?? '', cls: t?.id };
    }

    if (at.k === 'm' && projects.has(at.id) && !projects.get(at.id)!.files) at.k = 's';
    if (at.k === 'm' ? !projects.has(at.id) : !system(at.id)) at = { k: 'm', id: first };
  }

  const { k, id, pack, cls } = at;

  return (
    <Page title="Modules" lead={<ModulesLead />}>
      <div class="cols">
        <Chooser
          list={() => <Tree at={at} />}
          text={k === 's' ? system(id)!.name : pack ? `${pname(id)}, ${last(pack)}` : pname(id)}
          name={k === 's' ? 'Système' : 'Module'}
        />
        <div class="detail" key={`${k}:${id}:${pack ?? ''}`}>
          {k === 's' ? <SystemDetail s={system(id)!} /> : <ModuleDetail id={id} pack={pack} cls={cls} />}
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

/** Un agrégateur intermédiaire (un pom parent, par exemple) garde sa place dans l'arbre. */
function nodes(s: System) {
  const up = (m: string): string | undefined => {
    const x = projects.get(projects.get(m)!.parent!);

    return x && x.id !== s.id && x.id !== '.' ? x.id : undefined;
  };

  const kids = new Map<string | undefined, string[]>();
  const seen = new Set<string>();

  const put = (m: string) => {
    if (seen.has(m)) return;
    seen.add(m);
    const p = up(m);

    (kids.get(p) ?? kids.set(p, []).get(p)!).push(m);
    if (p) put(p);
  };

  s.modules.forEach(put);

  return { kids, inside: new Set(s.modules) };
}

function Tree({ at: { k, id } }: { at: Spot }) {
  const [text, setText] = useState('');
  const [, again] = useState(0);
  const nav = useRef<HTMLElement>(null);
  const here = `${k}:${id}`;

  useLayoutEffect(() => {
    if (!opened.size && V.systems.length < 7) V.systems.forEach((s) => opened.add(`s:${s.id}`));
    opened.add(here);

    if (k === 'm') {
      opened.add(`s:${systemOf.get(id)}`);
      for (
        let q = projects.get(projects.get(id)!.parent!), i = 0;
        q && i < 20;
        q = projects.get(q.parent!), i++
      )
        opened.add(q.files ? `m:${q.id}` : `s:${q.id}`);
    }

    again((x) => x + 1);

    requestAnimationFrame(() => {
      const e = nav.current?.querySelector<HTMLElement>('.ici');

      if (e) nav.current!.scrollTop = e.offsetTop - nav.current!.clientHeight / 2;
    });
  }, [here]);

  const s = plain(text);

  const Row = ({
    at,
    depth,
    right,
    kids,
    cls,
    act,
    title,
    children,
  }: {
    at: string;
    depth: number;
    right: string;
    kids?: boolean;
    cls: string;
    act: () => void;
    title?: string;
    children: string;
  }) => {
    const on = opened.has(at) || !!s;

    const flip = () => {
      if (opened.has(at)) opened.delete(at);
      else opened.add(at);
      again((x) => x + 1);
    };

    return (
      <div class="li-rang">
        <button
          class={`li ${cls}${at === here ? ' ici' : ''}`}
          style={`padding-left:${8 + depth * 20}px`}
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
  };

  const match = (m: string) =>
    !s || plain(pname(m)).includes(s) || rows(m).some((t) => plain(t.name).includes(s));

  const out: Kids[] = [];

  for (const sys of V.systems) {
    if (!sys.modules.some(match)) continue;
    const { kids, inside } = nodes(sys);

    out.push(
      <Row
        at={`s:${sys.id}`}
        depth={0}
        right={uniq(sys.modules.map((m) => nice(projects.get(m)!.nx ? 'nx' : projects.get(m)!.build)))
          .filter((b) => b !== 'aucun')
          .join(', ')}
        kids
        cls="dos"
        act={() => go('modules', `s:${sys.id}`)}
      >
        {sys.name}
      </Row>,
    );

    if (!opened.has(`s:${sys.id}`) && !s) continue;
    const any = (x: string): boolean => (inside.has(x) && match(x)) || (kids.get(x) ?? []).some(any);

    const walk = (m: string, depth: number): void => {
      if (!any(m)) return;
      const own = inside.has(m);
      const key = `${own ? 'm' : 's'}:${m}`;

      out.push(
        <Row
          at={key}
          depth={depth}
          right={own ? (statusOf(m) ?? '') : 'groupe'}
          kids
          cls={own ? 'mo' : 'dos'}
          act={() => go('modules', key)}
        >
          {pname(m)}
        </Row>,
      );

      if (!opened.has(key) && !s) return;
      (kids.get(m) ?? []).forEach((b) => walk(b, depth + 1));

      if (own)
        for (const p of packagesOf(m)) {
          const ts = rows(m).filter(
            (t) => t.package === p.name && (!s || plain(t.name).includes(s) || plain(pname(m)).includes(s)),
          );

          if (!ts.length) continue;

          out.push(
            <Row
              at={`p:${p.id}`}
              depth={depth + 1}
              right="package"
              cls="pk"
              act={() => go('modules', `p:${p.id}`, 'classes')}
              title={p.name}
            >
              {last(p.name)}
            </Row>,
          );

          ts.slice(0, 60).forEach((t) =>
            out.push(
              <Row
                at={`t:${t.id}`}
                depth={depth + 2}
                right={t.status ?? ''}
                cls="cl"
                act={() => showType(t.id)}
              >
                {t.name}
              </Row>,
            ),
          );

          if (ts.length > 60) out.push(<p class="soft reste">{`et ${ts.length - 60} autres`}</p>);
        }
    };

    (kids.get(undefined) ?? []).forEach((m) => walk(m, 1));
  }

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
        max={via ? 4 : 8}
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
        max={via ? 4 : 8}
      />
    </section>
  );
}

function ModuleDetail({ id, pack, cls }: { id: string; pack?: string; cls?: string }) {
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
      <ClassPanel key={cls} ids={[id]} pack={pack} cls={cls} />
      <ModuleFacts p={p} parent={parent} tags={tags} refs={refs} pats={pats} />
    </>
  );
}

interface ModuleFactsProps {
  p: ModuleRow;
  parent: ModuleRow | undefined;
  tags: string[];
  refs: RefRow[];
  pats: PatternRow[];
}

function ModuleFacts({ p, parent, tags, refs, pats }: ModuleFactsProps) {
  return (
    <details class="pan">
      <summary>Build, taille et patterns</summary>
      <dl class="faits">
        <dt>Chemin</dt>
        <dd>
          <code>{p.id}</code>
        </dd>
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
        <DeclaredReferences refs={refs} />
        <ModulePatterns pats={pats} />
      </dl>
    </details>
  );
}

function DeclaredReferences({ refs }: { refs: RefRow[] }) {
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

function ModulePatterns({ pats }: { pats: PatternRow[] }) {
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

function SystemDetail({ s }: { s: System }) {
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

interface ClassPanelProps {
  ids: string[];
  pack?: string;
  cls?: string;
  title?: string;
}

/** Panneau « Ses classes » : filtres, niveau de détail, diagramme cliquable. */
function ClassPanel({ ids, pack, cls, title = 'Ses classes' }: ClassPanelProps) {
  const [only, setOnly] = useState(cls);

  const near = only
    ? uniq([...(outE.get(only) ?? []).map((e) => e[1]), ...(inE.get(only) ?? []).map((e) => e[0])])
    : [];

  // Une classe choisie amène ses voisines des autres modules.
  const whole = uniq([...ids.flatMap(rows), ...near.map((x) => types.get(x)).filter((t) => t !== undefined)]);
  const many = ids.length > 1;

  const parts = many
    ? ids.filter((i) => rows(i).length).map((i) => [i, pname(i)] as const)
    : packagesOf(ids[0]).map((p) => [p.name, last(p.name)] as const);

  const [part, setPart] = useState(!many && parts.some((p) => p[0] === pack) ? pack! : '');
  const [level, setLevel] = useState<number>(whole.length > (many ? 6 : 12) ? 0 : 1);
  const [max, setMax] = useState(30);

  if (!whole.length)
    return (
      <section class="pan classes" id="classes">
        <h2>{title}</h2>
        <p class="soft">Aucune classe ici : ce code est fait de fonctions ou de configuration.</p>
      </section>
    );
  // Deux packages qui finissent pareil gardent leur nom entier.
  const names = parts.map(([k, l]) => [k, parts.filter((q) => q[1] === l).length > 1 ? k : l] as const);

  const d = sourceOf(part ? whole.filter((t) => (many ? t.project : t.package) === part) : whole, {
    level,
    max,
    byModule: (many || whole.some((t) => t.project !== ids[0])) && !part,
    first: part ? undefined : only,
  });

  const legend = () =>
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

  const decorate = (el: Element, a: string, b?: string) => {
    if (b) {
      if (cyclic(a, b)) el.classList.add('cyc');
    } else {
      const t = types.get(a);

      if (t?.status) el.classList.add('chg', t.status === 'ajouté' ? 'new' : 'mod');
    }
  };

  return (
    <section class="pan classes" id="classes">
      <div class="entre">
        <h2>
          {title}
          <span class="soft">{` ${whole.length}`}</span>
        </h2>
        <Segmented options={[...LEVELS]} value={level} onPick={setLevel} label="Niveau de détail" />
      </div>
      <PartChoice names={names} many={many} part={part} setPart={setPart} setMax={setMax} />
      <ClassesDrawing
        only={only}
        part={part}
        setOnly={setOnly}
        d={d}
        max={max}
        setMax={setMax}
        many={many}
        ids={ids}
        decorate={decorate}
        legend={legend}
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
          setMax(30);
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
  d: Source;
  max: number;
  setMax: (value: number) => void;
  many: boolean;
  ids: string[];
  decorate: (el: Element, a: string, b?: string) => void;
  legend: () => HTMLDivElement;
  title: string;
}

function ClassesDrawing({
  only,
  part,
  setOnly,
  d,
  max,
  setMax,
  many,
  ids,
  decorate,
  legend,
  title,
}: ClassesDrawingProps) {
  return (
    <div>
      {only && !part ? (
        <button
          class="btn cible"
          title="Montrer toutes les classes de la même façon"
          onClick={() => setOnly(undefined)}
        >
          {types.get(only)!.name}
          <Ico name="close" size={18} />
        </button>
      ) : null}
      {d.hidden ? (
        <p class="soft">
          {`Les ${d.drawn.length} classes les plus reliées, sur ${d.drawn.length + d.hidden}. `}
          {max < 120 ? <Link onClick={() => setMax(120)}>En montrer plus</Link> : null}
        </p>
      ) : null}
      {d.drawn.length ? (
        <Diagram
          src={d.src}
          name={`classes-${many ? 'systeme' : pname(ids[0])}`}
          targets={d.targets}
          lit={only && !part ? [only] : undefined}
          around
          zoomLit
          onpick={showType}
          max={640}
          decorate={decorate}
          legend={legend()}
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
      <ToWorkshop d={d} title={title} many={many} ids={ids} />
    </div>
  );
}

interface ToWorkshopProps {
  d: Source;
  title: string;
  many: boolean;
  ids: string[];
}

function ToWorkshop({ d, title, many, ids }: ToWorkshopProps) {
  return d.drawn.length ? (
    <Link
      onClick={() => {
        ui.draft = {
          name: `Classes de ${title === 'Ses classes' ? (many ? 'ce système' : pname(ids[0])) : title}`,
          src: d.src,
        };

        go('mermaid');
      }}
    >
      Modifier en Mermaid
    </Link>
  ) : null;
}
