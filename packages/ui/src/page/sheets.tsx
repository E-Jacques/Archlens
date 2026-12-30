// Fiches : module, système, classe, élément touché, lien.
import type { VNode } from 'preact';
import type { Confidence, PatternRole, LayerViolation, TypeKind } from '@archlens/core/model.ts';
import type { PatternCard } from '@archlens/core/patterns/catalog.ts';
import type { Part as TouchPart, TouchedLink } from '@archlens/core/review/delta.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Ico, type IconName } from '../lib/icons.tsx';
import { capital, lastOf, n, uniq } from '../lib/text.ts';
import { Term } from '../lib/pop.tsx';
import { inE, KIND, outE, packagesOf, typesOf, VERB } from './classes.ts';
import {
  D,
  packages,
  points,
  projects,
  R,
  types,
  V,
  type DeltaLink,
  type Relation,
  type Touch,
  type TypeEdge,
  type TypeRow,
  type Status,
  type PatternRow,
} from './data.ts';
import { memberKey, typeKey } from './remarks.tsx';
import { membersOf, type Member } from './members.ts';
import { kindLabel, linesOf, mname, touchedMods, touches, touchesFor, touchesOf } from './delta.ts';
import { last, pname, stackOf, statusOf, systemOf, systems } from './map.ts';
import { pick, pickOnly, TouchRow } from './overview.tsx';
import {
  Link,
  Part,
  Sign,
  SIGNS,
  Some,
  Stat,
  Tag,
  TONES,
  TypeChips,
  useDrawer,
  Where,
  type Kids,
} from './parts.tsx';
import {
  backSheet,
  closeSheet,
  go,
  inClasses,
  openSheet,
  persist,
  repaint,
  saved,
  screen,
  toClasses,
  toRead,
  ui,
} from './state.ts';
import { describe, outer, system, ties, type Tie } from './ties.ts';
import { classOf, umlClasses, VERBED } from './uml.ts';

const MOST = { patterns: 6, labels: 3, modulePatterns: 8 };
const HEXADECIMAL = 16;

type Point = (typeof points)[number];
const verb = VERB;
const verbed = VERBED;
const kinds = KIND;

/** Le panneau de droite, ou du bas sur un téléphone. Il reste dans la page, caché quand rien n'est ouvert. */
export function SheetPane() {
  const { el, knob } = useDrawer(
    'moitié',
    (d) => {
      ui.sheet = d;
    },
    { onclose: () => closeSheet() },
  );

  const s = ui.trail.at(-1);
  const was = useRef(0);

  useLayoutEffect(() => {
    document.body.classList.toggle('avec-fiche', !!s);

    if (s) {
      const e = el.current!;

      e.scrollTop = 0;
      ui.sheet!.to(s.full ? 'plein' : was.current ? ui.sheet!.stage() : 'moitié');
      e.focus({ preventScroll: true });
      if (s.spot) e.querySelector(`.${s.spot}`)?.scrollIntoView({ block: 'start' });
      if (s.full) requestAnimationFrame(() => e.querySelector('.ici')?.scrollIntoView({ block: 'center' }));
    }

    was.current = ui.trail.length;
  }, [s]);

  return (
    <aside class="fiche" role="dialog" aria-label="Fiche" hidden={!s} tabIndex={-1} ref={el}>
      <SheetTop knob={knob} />
      {s?.body()}
    </aside>
  );
}

function SheetTop({ knob }: { knob: VNode }) {
  return (
    <div class="fiche-haut">
      {ui.trail.length > 1 ? (
        <button class="fant" onClick={backSheet}>
          <Ico name="back" size={18} />
          Retour
        </button>
      ) : (
        <span />
      )}
      {knob}
      <button class="fant" onClick={() => closeSheet()} aria-label="Fermer">
        <Ico name="close" />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- Lignes
interface TieRowProps {
  tie: Tie;
  side: 'from' | 'to';
  act: (id: string) => void;
  via?: 'from' | 'to';
}

function TieRow({ tie: t, side, act, via }: TieRowProps) {
  return (
    <button class={`lien${t.alert ? ' pb' : ''}`} onClick={() => act(t[side])}>
      <b>{pname(t[side])}</b>
      <span class="soft">{via ? `${t.text}, via ${pname(t[via])}` : t.text}</span>
      {t.alert ? (
        <span class="mal alerte">
          <Ico name="haute" size={18} />
          {t.alert}
        </span>
      ) : t.isNew ? (
        <Tag>nouveau</Tag>
      ) : null}
    </button>
  );
}

export const TieList = ({
  of,
  side,
  none,
  act,
  via,
  max = 8,
}: {
  of: Tie[];
  side: 'from' | 'to';
  none: string;
  act: (id: string) => void;
  via?: 'from' | 'to';
  max?: number;
}) => (
  <div class="liens">
    {of.length ? (
      <Some of={of} max={max}>
        {(t, i) => <TieRow key={i} tie={t} side={side} act={act} via={via} />}
      </Some>
    ) : (
      <p class="soft">{none}</p>
    )}
  </div>
);

const PointRow = ({ entry: p }: { entry: Point }) => (
  <button class="lien pb" onClick={() => go('revue', String(points.indexOf(p) + 1))}>
    <span class="mal">
      <Ico name={p.f.severity as IconName} size={18} />
    </span>
    <span class="grow">{p.f.title}</span>
  </button>
);

const Alerts = ({ of }: { of: Point[] }) =>
  of.length ? (
    <Part title="À examiner">
      {of.slice(0, MOST.patterns).map((p) => (
        <PointRow key={p.i} entry={p} />
      ))}
    </Part>
  ) : null;

const about = (ids: string[]) => points.filter(({ f }) => f.modules.some((m) => ids.includes(m)));

function Files({ ids }: { ids: string[] }) {
  const fs = R ? R.files.filter((f) => ids.includes(f.project)) : [];
  const xs = fs.filter((f) => toRead.includes(f));

  if (!fs.length) return null;

  const mark = (path: string, on: boolean) => {
    if (on) saved.read[path] = true;
    else delete saved.read[path];
    persist();
    repaint();
  };

  return (
    <section class="part fichiers">
      <h3>Fichiers modifiés à lire</h3>
      {xs.map((f) => (
        <label key={f.path} class="lu-ligne">
          <input
            type="checkbox"
            checked={!!saved.read[f.path]}
            onChange={(e) => mark(f.path, e.currentTarget.checked)}
          />
          <span class="grow">
            <b title={f.path}>{lastOf(f.path)}</b>
            <span class="soft">{`${f.reasons.slice(0, 2).join(' ; ') || 'fichier nouveau'}${f.reasons.length > 2 ? ` ; +${f.reasons.length - 2}` : ''}`}</span>
          </span>
          <span class="soft">{`+${f.added} −${f.removed}`}</span>
        </label>
      ))}
      {fs.length > xs.length ? (
        <p class="soft">{`${n(fs.length - xs.length, 'autre fichier change', 'autres fichiers changent')} sans effet sur la structure.`}</p>
      ) : null}
    </section>
  );
}

const ClassesLink = ({ at, count, what }: { at: string; count: number; what: string }) => (
  <button class="cta" onClick={() => go('modules', at, count ? 'classes' : undefined)}>
    {count ? (
      <>
        <Ico name="classes" />
        {`Voir l’architecture ${count > 1 ? `des ${count} classes` : 'de sa classe'}`}
      </>
    ) : (
      `Ouvrir ${what} dans Modules`
    )}
  </button>
);

/** Lien vers le fichier dans la pull request. GitHub repère un fichier par l'empreinte de son chemin. */
function OnGitHub({ path }: { path: string }) {
  const [at, setAt] = useState('');

  useEffect(() => {
    globalThis.crypto?.subtle
      ?.digest('SHA-256', new TextEncoder().encode(path))
      .then((d) =>
        setAt(
          `#diff-${[...new Uint8Array(d)].map((x) => x.toString(HEXADECIMAL).padStart(2, '0')).join('')}`,
        ),
      )
      .catch(() => {});
  }, [path]);

  return V.pr ? (
    <a class="btn" href={`${V.pr.url}/files${at}`} target="_blank" rel="noopener">
      Lire le code sur GitHub
      <Ico name="out" size={18} />
    </a>
  ) : null;
}

const LinkRow = ({ link: l, out }: { link: DeltaLink; out?: boolean }) => (
  <button class={`lien ${TONES[l.status]}`} onClick={() => showLink(l)}>
    <Sign of={l.status} />
    <b>{mname(l[out ? 'to' : 'from'])}</b>
    <span class="soft">{l.labels.slice(0, MOST.labels).join(', ')}</span>
    {l.broken ? (
      <span class="mal alerte">
        <Ico name="haute" size={18} />
        Rupture
      </span>
    ) : null}
  </button>
);

const Header = ({ children }: { children: Kids }) => <header>{children}</header>;

// ---------------------------------------------------------------- Changements
export function showTouch(id: string, move = false): void {
  if (touches.has(id)) openSheet({ select: id, body: () => <TouchSheet touch={touches.get(id)!} /> }, move);
}

function TouchSheet({ touch: t }: { touch: Touch }) {
  const { id } = t;
  const es = D!.edges.filter((e) => e.from === id || e.to === id);
  const near = points.filter(({ f }) => touchesFor(f, true).includes(t));

  const users = uniq((inE.get(id) ?? []).map((e) => e[0]))
    .filter((x) => x !== id)
    .map((x) => types.get(x))
    .filter(Boolean) as TypeRow[];

  const lines = linesOf(t);

  return (
    <>
      <TouchHead touch={t} />
      {t.alert ? <p class="encadre-mal">{t.alert}</p> : null}
      <Alerts of={near} />
      <TouchParts touch={t} lines={lines} />
      <TouchLinks edges={es} id={id} />
      {users.length ? (
        <Part title={`Qui s’en sert (${users.length})`}>
          <TypeChips of={users} max={10} />
        </Part>
      ) : t.hasType ? (
        <Part title="Qui s’en sert">
          <p class="soft">Aucune autre classe de ce dépôt.</p>
        </Part>
      ) : null}
      <div class="locs">
        <Where at={t} />
      </div>
      <TouchActions id={id} touch={t} />
    </>
  );
}

function TouchHead({ touch: t }: { touch: Touch }) {
  return (
    <Header>
      <Stat of={t.status} />
      <h2 class="nom">{t.name}</h2>
      <p class="soft">
        {`${capital(kindLabel(t))} de `}
        <Link onClick={() => showChanges(t.project)}>{mname(t.project)}</Link>
        {t.package ? `, package ${last(t.package)}` : ''}
      </p>
      {t.from ? <p class="soft">{`Vient de ${t.from}`}</p> : null}
    </Header>
  );
}

function TouchParts({ touch: t, lines }: { touch: Touch; lines: TouchPart[] }) {
  return t.parts.length ? (
    <Part title="Ce qui change">
      <ul class="parts">
        {t.parts.map((p, i) => (
          <li key={i} class={p.status ? TONES[p.status] : undefined}>
            {p.status ? <Sign of={p.status} /> : null}
            <span class="grow">
              {p.status ? <code>{p.text}</code> : <span>{p.text}</span>}
              {(p.notes ?? []).map((x) => (
                <span class="soft">{x}</span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Part>
  ) : t.status === 'ajouté' && lines.length ? (
    <Part title="Ce qu’il apporte">
      <p>{lines[0].text}</p>
    </Part>
  ) : null;
}

function TouchLinks({
  edges: es,
  id,
}: {
  edges: { from: string; to: string; kind: string; status: Status }[];
  id: string;
}) {
  return es.length ? (
    <Part title="Liens qui changent">
      <ul class="parts">
        {es.map((e, i) => {
          const out = e.from === id;
          const o = touches.get(out ? e.to : e.from)!;

          return (
            <li key={i} class={TONES[e.status]}>
              <Sign of={e.status} />
              <span class="grow">
                <span>
                  {`${verb[e.kind][out ? 0 : 1]} `}
                  <Link onClick={() => pick(o)}>{o.name}</Link>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </Part>
  ) : null;
}

function TouchActions({ id, touch: t }: { id: string; touch: Touch }) {
  return (
    <div class="puces">
      {classOf.has(id) && !(inClasses() && screen() === 'synthese') ? (
        <button class="btn" onClick={() => toClasses(undefined, id)}>
          <Ico name="classes" />
          Voir dans le diagramme
        </button>
      ) : null}
      {t.hasType ? (
        <button class="btn" onClick={() => showType(id)}>
          Toute la classe
        </button>
      ) : null}
      <OnGitHub path={t.file} />
    </div>
  );
}

export function showChanges(id: string, move = false): void {
  if (touchedMods.has(id)) openSheet({ select: id, body: () => <ChangesSheet id={id} /> }, move);
  else showProject(id);
}

function ChangesSheet({ id }: { id: string }) {
  const m = touchedMods.get(id)!;
  const xs = touchesOf(id) as Touch[];
  const [ins, outs] = [D!.links.filter((l) => l.to === id), D!.links.filter((l) => l.from === id)];

  return (
    <>
      <Header>
        {m.status ? <Stat of={m.status} /> : <Tag>inchangé</Tag>}
        <h2 class="nom">{m.name}</h2>
        <p class="soft">
          {m.status
            ? n(xs.length, 'élément touché', 'éléments touchés')
            : 'Ce module ne change pas, mais un de ses liens change.'}
        </p>
      </Header>
      <Alerts of={about([id])} />
      <ModuleChanges touches={xs} />
      <LinksOut outs={outs} />
      <LinksIn incoming={ins} />
      {umlClasses(id).length && !(inClasses() && ui.umlOf === id) ? (
        <button class="btn" onClick={() => toClasses(id)}>
          <Ico name="classes" />
          Diagramme de ses classes touchées
        </button>
      ) : null}
      {projects.get(id)?.files ? (
        <button class="btn" onClick={() => showProject(id)}>
          La fiche complète du module
        </button>
      ) : null}
    </>
  );
}

function ModuleChanges({ touches: xs }: { touches: Touch[] }) {
  return xs.length ? (
    <Part title="Ce qui change">
      <div>
        {xs.map((t) => (
          <TouchRow key={t.id} touch={t} />
        ))}
      </div>
    </Part>
  ) : null;
}

function LinksOut({ outs }: { outs: TouchedLink[] }) {
  return outs.length ? (
    <Part title="Vers d’autres modules">
      <div class="liens">
        {outs.map((l, i) => (
          <LinkRow key={i} link={l} out />
        ))}
      </div>
    </Part>
  ) : null;
}

function LinksIn({ incoming: ins }: { incoming: TouchedLink[] }) {
  return ins.length ? (
    <Part title="Depuis d’autres modules">
      <div class="liens">
        {ins.map((l, i) => (
          <LinkRow key={i} link={l} />
        ))}
      </div>
    </Part>
  ) : null;
}

const WERE: Record<string, string> = {
  extends: 'héritait de',
  implements: 'réalisait',
  holds: 'contenait',
  creates: 'créait',
  uses: 'utilisait',
};

/** Une relation entre deux classes, en toutes lettres. */
export function showRelation(r: Relation): void {
  const [a, b] = [classOf.get(r.from)!, classOf.get(r.to)!];

  const One = ({ classNode: c }: { classNode: typeof a }) => (
    <button
      class="puce"
      onClick={() => {
        pickOnly(c);
        ui.map?.select?.(c.id);
      }}
    >
      {c.name}
      {c.status ? <span class="soft">{` ${c.status}`}</span> : null}
    </button>
  );

  openSheet({
    body: () => (
      <>
        <Header>
          {r.status ? <Stat of={r.status} /> : <Tag>inchangé</Tag>}
          <h2 class="nom">{`${a.name} → ${b.name}`}</h2>
          <p class="soft">Relation entre deux classes</p>
        </Header>
        <p>{`${a.name} ${(r.status === 'retiré' ? WERE : verbed)[r.kind]} ${b.name}.${r.was ? ` Avant, ${a.name} ${verbed[r.was]} ${b.name}.` : ''}`}</p>
        {a.project !== b.project ? (
          <p class="soft">{`Elle relie deux modules : ${mname(a.project)} et ${mname(b.project)}.`}</p>
        ) : null}
        <div class="puces">
          <One classNode={a} />
          <One classNode={b} />
        </div>
      </>
    ),
  });
}

const LINKS: Record<string, string> = {
  code: 'Dépendance de code',
  http: 'Appel HTTP',
  message: 'Message',
  grpc: 'Appel gRPC',
};

const CODE: Record<string, string> = {
  utilise: 'utilise son code',
  déclare: 'le déclare dans sa configuration',
  utilisait: 'utilisait son code',
  déclarait: 'le déclarait dans sa configuration',
};

export function showLink(l: DeltaLink): void {
  openSheet({
    body: () => (
      <>
        <Header>
          <Stat of={l.status} />
          <h2 class="nom">{`${mname(l.from)} → ${mname(l.to)}`}</h2>
          <p class="soft">{LINKS[l.kind]}</p>
        </Header>
        {l.broken ? (
          <p class="encadre-mal">{`Le lien est coupé d’un côté seulement : ${mname(l.kind === 'message' ? l.to : l.from)} s’en sert encore.`}</p>
        ) : null}
        <Alerts of={points.filter(({ f }) => f.modules.includes(l.from) && f.modules.includes(l.to))} />
        <Part title={l.kind === 'code' ? 'Nature' : 'Ce qui passe'}>
          <ul class="parts">
            {l.labels.map((x) => (
              <li key={x} class={TONES[l.status]}>
                <b class="signe">{SIGNS[l.status]}</b>
                <code>{l.kind === 'code' ? (CODE[x] ?? x) : x}</code>
              </li>
            ))}
          </ul>
        </Part>
        <div class="puces">
          {[l.from, l.to].map((m) => (
            <button key={m} class="puce" onClick={() => showChanges(m)}>
              {mname(m)}
            </button>
          ))}
        </div>
      </>
    ),
  });
}

// ---------------------------------------------------------------- Dépôt
export function showProject(id: string, spot?: string): void {
  const p = projects.get(id);

  if (p) {
    if (p.files) openSheet({ spot, body: () => <ProjectSheet id={id} /> });
    else showSystem(id);
  }
}

function ProjectSheet({ id }: { id: string }) {
  const p = projects.get(id)!;
  const s = statusOf(id);
  const home = systemOf.get(id)!;

  const pats = V.patterns.filter(
    (x) => !x.missing && (x.project === id || x.roles.some((r) => types.get(r.typeId!)?.project === id)),
  );

  const pk = packagesOf(id);

  return (
    <>
      <Header>
        <p class="soft">
          <Link onClick={() => showSystem(home)}>{systems.get(home)?.name ?? V.repo}</Link>
          {`, ${stackOf([id])}`}
        </p>
        <h2 class="nom">{p.name}</h2>
        {s ? <Stat of={s} /> : null}
        <p class="gros">{describe(p)}</p>
      </Header>
      <ClassesLink at={`m:${id}`} count={p.types} what="ce module" />
      <Alerts of={about([id])} />
      <ProjectUses id={id} />
      <Part title="Sur qui il s’appuie">
        <TieList
          of={ties.filter((t) => t.from === id)}
          side="to"
          none="Il ne dépend d’aucun autre module."
          act={showProject}
        />
      </Part>
      <Files ids={[id]} />
      <ProjectClasses packages={pk} id={id} />
      <ProjectPatterns patterns={pats} />
    </>
  );
}

function ProjectUses({ id }: { id: string }) {
  return (
    <Part title="Qui l’utilise">
      <TieList
        of={ties.filter((t) => t.to === id)}
        side="from"
        none="Personne pour l’instant."
        act={showProject}
      />
    </Part>
  );
}

function ProjectClasses({
  packages: pk,
  id,
}: {
  packages: {
    diagram: string | undefined;
    id: string;
    project: string;
    name: string;
    types: number;
    files: number;
    afferent: number;
    efferent: number;
    instability: number;
    abstractness: number;
  }[];
  id: string;
}) {
  return pk.length ? (
    <Part title="Ses classes">
      {pk.map((k) => (
        <div key={k.id} class="paquet">
          <span class="soft" title={k.name}>
            {last(k.name)}
          </span>
          <TypeChips
            of={(typesOf(id) as TypeRow[])
              .filter((t) => t.package === k.name)
              .sort((a, b) => b.fanIn - a.fanIn)}
            max={8}
          />
        </div>
      ))}
    </Part>
  ) : null;
}

function ProjectPatterns({ patterns: pats }: { patterns: PatternRow[] }) {
  return pats.length ? (
    <Part title="Patterns reconnus">
      <div class="puces">
        {pats.slice(0, MOST.modulePatterns).map((x) => (
          <button key={x.key} class="puce" onClick={() => go('patterns', x.key)}>
            {x.pattern}
          </button>
        ))}
      </div>
    </Part>
  ) : null;
}

export function showSystem(id: string): void {
  const s = system(id);

  if (s) openSheet({ body: () => <SystemSheet system={s} /> });
}

function SystemSheet({ system: s }: { system: NonNullable<ReturnType<typeof system>> }) {
  const { by, on } = outer(s);
  const count = s.modules.flatMap(typesOf).length;

  return (
    <>
      <Header>
        <p class="soft">
          <Term of="système">Système</Term>
          {`, ${stackOf(s.modules)}`}
        </p>
        <h2 class="nom">{s.name}</h2>
        <p class="gros">{s.description ?? `${n(s.modules.length, 'module')}, ${n(count, 'classe')}.`}</p>
      </Header>
      <ClassesLink at={`s:${s.id}`} count={count} what="ce système" />
      <Alerts of={about(s.modules)} />
      <Part title="Ses modules">
        <div class="liens">
          {s.modules.map((m) => {
            const st = statusOf(m);

            return (
              <button key={m} class="lien" onClick={() => showProject(m)}>
                <b>{pname(m)}</b>
                <span class="soft">{projects.get(m)!.description ?? n(typesOf(m).length, 'classe')}</span>
                {st ? <Stat of={st} /> : null}
              </button>
            );
          })}
        </div>
      </Part>
      <Part title="Qui l’utilise">
        <TieList of={by} side="from" none="Personne à l’extérieur." act={showProject} via="to" />
      </Part>
      <Part title="Sur qui il s’appuie">
        <TieList of={on} side="to" none="Il ne dépend d’aucun autre système." act={showProject} via="from" />
      </Part>
      <Files ids={s.modules} />
    </>
  );
}

export function showType(id: string, move = false): void {
  const t = types.get(id);

  if (t) openSheet({ select: move ? id : undefined, body: () => <TypeSheet node={t} /> }, move);
}

const Members = ({ title, of, id }: { title: string; of: Member[]; id: string }) =>
  of.length ? (
    <Part title={title}>
      <ul class="membres">
        {of.map((m, i) => (
          <li key={i} data-cible={memberKey(id, m.text)} class={m.status ? TONES[m.status] : undefined}>
            {m.status ? <Sign of={m.status} /> : null}
            <span class="grow">
              <code>{m.text}</code>
              {m.notes?.map((x) => (
                <span key={x} class="soft">
                  {x}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Part>
  ) : null;

/** Les liens d'une classe, rangés par nature. `side` : dans quel sens les lire. */
const linkRows = (es: TypeEdge[] | undefined, i: number, side: 0 | 1) =>
  Object.entries(Object.groupBy(es ?? [], (e) => e[2])).map(([k, xs]) => (
    <div key={`${side}${k}`} class="paquet">
      <span class="soft">{verb[k][side]}</span>
      <TypeChips
        of={
          uniq(xs!.map((e) => e[i]))
            .map((x) => types.get(x))
            .filter(Boolean) as TypeRow[]
        }
        max={10}
      />
    </div>
  ));

function TypeSheet({ node: t }: { node: TypeRow }) {
  const home = `${t.project}::${t.package}`;
  const own = membersOf(t);
  const edges = (D?.edges ?? []).filter((e) => e.from === t.id || e.to === t.id);

  return (
    <>
      <TypeHead node={t} />
      <OwnChanges own={own} />
      <TypeLinks edges={edges} node={t} />
      <TypePatterns node={t} />
      {outE.has(t.id) || inE.has(t.id) ? (
        <Part title="Ses liens">
          {linkRows(outE.get(t.id), 1, 0)}
          {linkRows(inE.get(t.id), 0, 1)}
        </Part>
      ) : null}
      <Members id={t.id} title="Ce qu’elle sait faire" of={own.methods} />
      <Members id={t.id} title="Ce qu’elle contient" of={own.fields} />
      {packages.has(home) ? (
        <button class="btn" onClick={() => go('modules', `p:${home}`, 'classes')}>
          <Ico name="classes" />
          La voir parmi ses voisines
        </button>
      ) : null}
    </>
  );
}

function TypeHead({ node: t }: { node: TypeRow }) {
  return (
    <Header>
      <p class="soft">
        {`${t.role ?? capital(kinds[t.kind] ?? t.kind)} de `}
        <Link onClick={() => showProject(t.project)}>{pname(t.project)}</Link>
        {`, package ${last(t.package)}`}
      </p>
      <h2 class="nom" data-cible={typeKey(t.id)}>
        {t.name}
      </h2>
      {t.status ? <Stat of={t.status} /> : null}
      <div class="locs">
        <Where at={t} />
      </div>
    </Header>
  );
}

function OwnChanges({ own }: { own: { fields: Member[]; methods: Member[]; rest: TouchPart[] } }) {
  return own.rest.length ? (
    <Part title="Ce qui change">
      <ul class="parts">
        {own.rest.map((p, i) => (
          <li key={i} class={p.status ? TONES[p.status] : undefined}>
            {p.status ? <Sign of={p.status} /> : null}
            <span class="grow">
              <code>{p.text}</code>
              {(p.notes ?? []).map((x) => (
                <span key={x} class="soft">
                  {x}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Part>
  ) : null;
}

function TypeLinks({
  edges,
  node: t,
}: {
  edges: { from: string; to: string; kind: string; status: Status }[];
  node: TypeRow;
}) {
  return edges.length ? (
    <Part title="Liens qui changent">
      <ul class="parts">
        {edges.map((e, i) => {
          const out = e.from === t.id;
          const o = touches.get(out ? e.to : e.from);
          const x = o ?? types.get(out ? e.to : e.from);

          return x ? (
            <li key={i} class={TONES[e.status]}>
              <Sign of={e.status} />
              <span class="grow">
                {`${verb[e.kind][out ? 0 : 1]} `}
                <Link onClick={() => pick(x)}>{x.name}</Link>
              </span>
            </li>
          ) : null;
        })}
      </ul>
    </Part>
  ) : null;
}

function TypePatterns({ node: t }: { node: TypeRow }) {
  return V.patterns
    .filter((p) => !p.missing && p.roles.some((r) => r.typeId === t.id))
    .map((p) => (
      <Part key={p.key} title={`Son rôle : ${p.roles.find((r) => r.typeId === t.id)!.role}`}>
        <p>
          <b>{p.pattern}</b>
          {`. ${p.card.intent}`}
        </p>
        <Link onClick={() => go('patterns', p.key)}>Voir comment ce pattern fonctionne ici</Link>
      </Part>
    ));
}
