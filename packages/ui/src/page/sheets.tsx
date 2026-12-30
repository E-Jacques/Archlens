// Fiches : module, système, classe, élément touché, lien.
import type { VNode } from 'preact';
import type { Confidence, PatternRole, LayerViolation, TypeKind } from '@archlens/core/model.ts';
import type { PatternCard } from '@archlens/core/patterns/catalog.ts';
import type { Part as TouchPart, TouchedLink } from '@archlens/core/review/delta.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from '../lib/icons.tsx';
import { capital, lastOf, counted, unique } from '../lib/text.ts';
import { Term } from '../lib/pop.tsx';
import { incomingEdges, KIND, outgoingEdges, packagesOf, typesOf, VERB } from './classes.ts';
import {
  DELTA,
  packages,
  points,
  projects,
  REVIEW,
  types,
  VIEW,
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
import { kindLabel, linesOf, moduleName, touchedModules, touches, touchesFor, touchesOf } from './delta.ts';
import { last, projectName, stackOf, statusOf, systemOf, systems } from './map.ts';
import { pick, pickOnly, TouchRow } from './overview.tsx';
import {
  Link,
  Part,
  Sign,
  SIGNS,
  Some,
  Statistic,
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
  const { el: element, knob } = useDrawer(
    'moitié',
    (drawer) => {
      ui.sheet = drawer;
    },
    { onclose: () => closeSheet() },
  );

  const sheet = ui.trail.at(-1);
  const was = useRef(0);

  useLayoutEffect(() => {
    document.body.classList.toggle('avec-fiche', !!sheet);

    if (sheet) {
      const otherElement = element.current!;

      otherElement.scrollTop = 0;
      ui.sheet!.to(sheet.full ? 'plein' : was.current ? ui.sheet!.stage() : 'moitié');
      otherElement.focus({ preventScroll: true });
      if (sheet.spot) otherElement.querySelector(`.${sheet.spot}`)?.scrollIntoView({ block: 'start' });
      if (sheet.full)
        requestAnimationFrame(() => otherElement.querySelector('.ici')?.scrollIntoView({ block: 'center' }));
    }

    was.current = ui.trail.length;
  }, [sheet]);

  return (
    <aside class="fiche" role="dialog" aria-label="Fiche" hidden={!sheet} tabIndex={-1} ref={element}>
      <SheetTop knob={knob} />
      {sheet?.body()}
    </aside>
  );
}

function SheetTop({ knob }: { knob: VNode }) {
  return (
    <div class="fiche-haut">
      {ui.trail.length > 1 ? (
        <button class="fant" onClick={backSheet}>
          <Icon name="back" size={18} />
          Retour
        </button>
      ) : (
        <span />
      )}
      {knob}
      <button class="fant" onClick={() => closeSheet()} aria-label="Fermer">
        <Icon name="close" />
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

function TieRow({ tie: tie, side, act: action, via }: TieRowProps) {
  return (
    <button class={`lien${tie.alert ? ' pb' : ''}`} onClick={() => action(tie[side])}>
      <b>{projectName(tie[side])}</b>
      <span class="soft">{via ? `${tie.text}, via ${projectName(tie[via])}` : tie.text}</span>
      {tie.alert ? (
        <span class="mal alerte">
          <Icon name="haute" size={18} />
          {tie.alert}
        </span>
      ) : tie.isNew ? (
        <Tag>nouveau</Tag>
      ) : null}
    </button>
  );
}

export const TieList = ({
  of,
  side,
  none,
  act: action,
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
        {(tie, index) => <TieRow key={index} tie={tie} side={side} act={action} via={via} />}
      </Some>
    ) : (
      <p class="soft">{none}</p>
    )}
  </div>
);

const PointRow = ({ entry: entry }: { entry: Point }) => (
  <button class="lien pb" onClick={() => go('revue', String(points.indexOf(entry) + 1))}>
    <span class="mal">
      <Icon name={entry.f.severity as IconName} size={18} />
    </span>
    <span class="grow">{entry.f.title}</span>
  </button>
);

const Alerts = ({ of }: { of: Point[] }) =>
  of.length ? (
    <Part title="À examiner">
      {of.slice(0, MOST.patterns).map((entry) => (
        <PointRow key={entry.i} entry={entry} />
      ))}
    </Part>
  ) : null;

const about = (ids: string[]) =>
  points.filter(({ f: finding }) => finding.modules.some((moduleId) => ids.includes(moduleId)));

function Files({ ids }: { ids: string[] }) {
  const files = REVIEW ? REVIEW.files.filter((file) => ids.includes(file.project)) : [];
  const items = files.filter((file) => toRead.includes(file));

  if (!files.length) return null;

  const mark = (path: string, on: boolean) => {
    if (on) saved.read[path] = true;
    else delete saved.read[path];
    persist();
    repaint();
  };

  return (
    <section class="part fichiers">
      <h3>Fichiers modifiés à lire</h3>
      {items.map((item) => (
        <label key={item.path} class="lu-ligne">
          <input
            type="checkbox"
            checked={!!saved.read[item.path]}
            onChange={(event) => mark(item.path, event.currentTarget.checked)}
          />
          <span class="grow">
            <b title={item.path}>{lastOf(item.path)}</b>
            <span class="soft">{`${item.reasons.slice(0, 2).join(' ; ') || 'fichier nouveau'}${item.reasons.length > 2 ? ` ; +${item.reasons.length - 2}` : ''}`}</span>
          </span>
          <span class="soft">{`+${item.added} −${item.removed}`}</span>
        </label>
      ))}
      {files.length > items.length ? (
        <p class="soft">{`${counted(files.length - items.length, 'autre fichier change', 'autres fichiers changent')} sans effet sur la structure.`}</p>
      ) : null}
    </section>
  );
}

const ClassesLink = ({ at, count, what }: { at: string; count: number; what: string }) => (
  <button class="cta" onClick={() => go('modules', at, count ? 'classes' : undefined)}>
    {count ? (
      <>
        <Icon name="classes" />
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
      .then((bytes) =>
        setAt(
          `#diff-${[...new Uint8Array(bytes)].map((x) => x.toString(HEXADECIMAL).padStart(2, '0')).join('')}`,
        ),
      )
      .catch(() => {});
  }, [path]);

  return VIEW.pr ? (
    <a class="btn" href={`${VIEW.pr.url}/files${at}`} target="_blank" rel="noopener">
      Lire le code sur GitHub
      <Icon name="out" size={18} />
    </a>
  ) : null;
}

const LinkRow = ({ link: link, out }: { link: DeltaLink; out?: boolean }) => (
  <button class={`lien ${TONES[link.status]}`} onClick={() => showLink(link)}>
    <Sign of={link.status} />
    <b>{moduleName(link[out ? 'to' : 'from'])}</b>
    <span class="soft">{link.labels.slice(0, MOST.labels).join(', ')}</span>
    {link.broken ? (
      <span class="mal alerte">
        <Icon name="haute" size={18} />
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

function TouchSheet({ touch: touch }: { touch: Touch }) {
  const { id } = touch;
  const edges = DELTA!.edges.filter((edge) => edge.from === id || edge.to === id);
  const near = points.filter(({ f: finding }) => touchesFor(finding, true).includes(touch));

  const users = unique((incomingEdges.get(id) ?? []).map((edge) => edge[0]))
    .filter((item) => item !== id)
    .map((item) => types.get(item))
    .filter(Boolean) as TypeRow[];

  const lines = linesOf(touch);

  return (
    <>
      <TouchHead touch={touch} />
      {touch.alert ? <p class="encadre-mal">{touch.alert}</p> : null}
      <Alerts of={near} />
      <TouchParts touch={touch} lines={lines} />
      <TouchLinks edges={edges} id={id} />
      {users.length ? (
        <Part title={`Qui s’en sert (${users.length})`}>
          <TypeChips of={users} max={10} />
        </Part>
      ) : touch.hasType ? (
        <Part title="Qui s’en sert">
          <p class="soft">Aucune autre classe de ce dépôt.</p>
        </Part>
      ) : null}
      <div class="locs">
        <Where at={touch} />
      </div>
      <TouchActions id={id} touch={touch} />
    </>
  );
}

function TouchHead({ touch: touch }: { touch: Touch }) {
  return (
    <Header>
      <Statistic of={touch.status} />
      <h2 class="nom">{touch.name}</h2>
      <p class="soft">
        {`${capital(kindLabel(touch))} de `}
        <Link onClick={() => showChanges(touch.project)}>{moduleName(touch.project)}</Link>
        {touch.package ? `, package ${last(touch.package)}` : ''}
      </p>
      {touch.from ? <p class="soft">{`Vient de ${touch.from}`}</p> : null}
    </Header>
  );
}

function TouchParts({ touch: touch, lines }: { touch: Touch; lines: TouchPart[] }) {
  return touch.parts.length ? (
    <Part title="Ce qui change">
      <ul class="parts">
        {touch.parts.map((part, index) => (
          <li key={index} class={part.status ? TONES[part.status] : undefined}>
            {part.status ? <Sign of={part.status} /> : null}
            <span class="grow">
              {part.status ? <code>{part.text}</code> : <span>{part.text}</span>}
              {(part.notes ?? []).map((note) => (
                <span class="soft">{note}</span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Part>
  ) : touch.status === 'ajouté' && lines.length ? (
    <Part title="Ce qu’il apporte">
      <p>{lines[0].text}</p>
    </Part>
  ) : null;
}

function TouchLinks({
  edges: edges,
  id,
}: {
  edges: { from: string; to: string; kind: string; status: Status }[];
  id: string;
}) {
  return edges.length ? (
    <Part title="Liens qui changent">
      <ul class="parts">
        {edges.map((edge, index) => {
          const out = edge.from === id;
          const touch = touches.get(out ? edge.to : edge.from)!;

          return (
            <li key={index} class={TONES[edge.status]}>
              <Sign of={edge.status} />
              <span class="grow">
                <span>
                  {`${verb[edge.kind][out ? 0 : 1]} `}
                  <Link onClick={() => pick(touch)}>{touch.name}</Link>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </Part>
  ) : null;
}

function TouchActions({ id, touch: touch }: { id: string; touch: Touch }) {
  return (
    <div class="puces">
      {classOf.has(id) && !(inClasses() && screen() === 'synthese') ? (
        <button class="btn" onClick={() => toClasses(undefined, id)}>
          <Icon name="classes" />
          Voir dans le diagramme
        </button>
      ) : null}
      {touch.hasType ? (
        <button class="btn" onClick={() => showType(id)}>
          Toute la classe
        </button>
      ) : null}
      <OnGitHub path={touch.file} />
    </div>
  );
}

export function showChanges(id: string, move = false): void {
  if (touchedModules.has(id)) openSheet({ select: id, body: () => <ChangesSheet id={id} /> }, move);
  else showProject(id);
}

function ChangesSheet({ id }: { id: string }) {
  const module = touchedModules.get(id)!;
  const touches = touchesOf(id) as Touch[];
  const [incoming, outgoing] = [
    DELTA!.links.filter((link) => link.to === id),
    DELTA!.links.filter((link) => link.from === id),
  ];

  return (
    <>
      <Header>
        {module.status ? <Statistic of={module.status} /> : <Tag>inchangé</Tag>}
        <h2 class="nom">{module.name}</h2>
        <p class="soft">
          {module.status
            ? counted(touches.length, 'élément touché', 'éléments touchés')
            : 'Ce module ne change pas, mais un de ses liens change.'}
        </p>
      </Header>
      <Alerts of={about([id])} />
      <ModuleChanges touches={touches} />
      <LinksOut outs={outgoing} />
      <LinksIn incoming={incoming} />
      {umlClasses(id).length && !(inClasses() && ui.umlOf === id) ? (
        <button class="btn" onClick={() => toClasses(id)}>
          <Icon name="classes" />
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

function ModuleChanges({ touches: touches }: { touches: Touch[] }) {
  return touches.length ? (
    <Part title="Ce qui change">
      <div>
        {touches.map((touch) => (
          <TouchRow key={touch.id} touch={touch} />
        ))}
      </div>
    </Part>
  ) : null;
}

function LinksOut({ outs: outgoing }: { outs: TouchedLink[] }) {
  return outgoing.length ? (
    <Part title="Vers d’autres modules">
      <div class="liens">
        {outgoing.map((link, index) => (
          <LinkRow key={index} link={link} out />
        ))}
      </div>
    </Part>
  ) : null;
}

function LinksIn({ incoming: incoming }: { incoming: TouchedLink[] }) {
  return incoming.length ? (
    <Part title="Depuis d’autres modules">
      <div class="liens">
        {incoming.map((link, index) => (
          <LinkRow key={index} link={link} />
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
export function showRelation(relation: Relation): void {
  const [classNode, after] = [classOf.get(relation.from)!, classOf.get(relation.to)!];

  const One = ({ classNode: otherClassNode }: { classNode: typeof classNode }) => (
    <button
      class="puce"
      onClick={() => {
        pickOnly(otherClassNode);
        ui.map?.select?.(otherClassNode.id);
      }}
    >
      {otherClassNode.name}
      {otherClassNode.status ? <span class="soft">{` ${otherClassNode.status}`}</span> : null}
    </button>
  );

  openSheet({
    body: () => (
      <>
        <Header>
          {relation.status ? <Statistic of={relation.status} /> : <Tag>inchangé</Tag>}
          <h2 class="nom">{`${classNode.name} → ${after.name}`}</h2>
          <p class="soft">Relation entre deux classes</p>
        </Header>
        <p>{`${classNode.name} ${(relation.status === 'retiré' ? WERE : verbed)[relation.kind]} ${after.name}.${relation.was ? ` Avant, ${classNode.name} ${verbed[relation.was]} ${after.name}.` : ''}`}</p>
        {classNode.project !== after.project ? (
          <p class="soft">{`Elle relie deux modules : ${moduleName(classNode.project)} et ${moduleName(after.project)}.`}</p>
        ) : null}
        <div class="puces">
          <One classNode={classNode} />
          <One classNode={after} />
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

export function showLink(link: DeltaLink): void {
  openSheet({
    body: () => (
      <>
        <Header>
          <Statistic of={link.status} />
          <h2 class="nom">{`${moduleName(link.from)} → ${moduleName(link.to)}`}</h2>
          <p class="soft">{LINKS[link.kind]}</p>
        </Header>
        {link.broken ? (
          <p class="encadre-mal">{`Le lien est coupé d’un côté seulement : ${moduleName(link.kind === 'message' ? link.to : link.from)} s’en sert encore.`}</p>
        ) : null}
        <Alerts
          of={points.filter(
            ({ f: finding }) => finding.modules.includes(link.from) && finding.modules.includes(link.to),
          )}
        />
        <Part title={link.kind === 'code' ? 'Nature' : 'Ce qui passe'}>
          <ul class="parts">
            {link.labels.map((label) => (
              <li key={label} class={TONES[link.status]}>
                <b class="signe">{SIGNS[link.status]}</b>
                <code>{link.kind === 'code' ? (CODE[label] ?? label) : label}</code>
              </li>
            ))}
          </ul>
        </Part>
        <div class="puces">
          {[link.from, link.to].map((moduleId) => (
            <button key={moduleId} class="puce" onClick={() => showChanges(moduleId)}>
              {moduleName(moduleId)}
            </button>
          ))}
        </div>
      </>
    ),
  });
}

// ---------------------------------------------------------------- Dépôt
export function showProject(id: string, spot?: string): void {
  const project = projects.get(id);

  if (project) {
    if (project.files) openSheet({ spot, body: () => <ProjectSheet id={id} /> });
    else showSystem(id);
  }
}

function ProjectSheet({ id }: { id: string }) {
  const project = projects.get(id)!;
  const text = statusOf(id);
  const home = systemOf.get(id)!;

  const patterns = VIEW.patterns.filter(
    (pattern) =>
      !pattern.missing &&
      (pattern.project === id || pattern.roles.some((role) => types.get(role.typeId!)?.project === id)),
  );

  const packages = packagesOf(id);

  return (
    <>
      <Header>
        <p class="soft">
          <Link onClick={() => showSystem(home)}>{systems.get(home)?.name ?? VIEW.repo}</Link>
          {`, ${stackOf([id])}`}
        </p>
        <h2 class="nom">{project.name}</h2>
        {text ? <Statistic of={text} /> : null}
        <p class="gros">{describe(project)}</p>
      </Header>
      <ClassesLink at={`m:${id}`} count={project.types} what="ce module" />
      <Alerts of={about([id])} />
      <ProjectUses id={id} />
      <Part title="Sur qui il s’appuie">
        <TieList
          of={ties.filter((tie) => tie.from === id)}
          side="to"
          none="Il ne dépend d’aucun autre module."
          act={showProject}
        />
      </Part>
      <Files ids={[id]} />
      <ProjectClasses packages={packages} id={id} />
      <ProjectPatterns patterns={patterns} />
    </>
  );
}

function ProjectUses({ id }: { id: string }) {
  return (
    <Part title="Qui l’utilise">
      <TieList
        of={ties.filter((tie) => tie.to === id)}
        side="from"
        none="Personne pour l’instant."
        act={showProject}
      />
    </Part>
  );
}

function ProjectClasses({
  packages: packages,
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
  return packages.length ? (
    <Part title="Ses classes">
      {packages.map((packageView) => (
        <div key={packageView.id} class="paquet">
          <span class="soft" title={packageView.name}>
            {last(packageView.name)}
          </span>
          <TypeChips
            of={(typesOf(id) as TypeRow[])
              .filter((node) => node.package === packageView.name)
              .sort((first, second) => second.fanIn - first.fanIn)}
            max={8}
          />
        </div>
      ))}
    </Part>
  ) : null;
}

function ProjectPatterns({ patterns: patterns }: { patterns: PatternRow[] }) {
  return patterns.length ? (
    <Part title="Patterns reconnus">
      <div class="puces">
        {patterns.slice(0, MOST.modulePatterns).map((pattern) => (
          <button key={pattern.key} class="puce" onClick={() => go('patterns', pattern.key)}>
            {pattern.pattern}
          </button>
        ))}
      </div>
    </Part>
  ) : null;
}

export function showSystem(id: string): void {
  const otherSystem = system(id);

  if (otherSystem) openSheet({ body: () => <SystemSheet system={otherSystem} /> });
}

function SystemSheet({ system: otherSystem }: { system: NonNullable<ReturnType<typeof system>> }) {
  const { by, on } = outer(otherSystem);
  const count = otherSystem.modules.flatMap(typesOf).length;

  return (
    <>
      <Header>
        <p class="soft">
          <Term of="système">Système</Term>
          {`, ${stackOf(otherSystem.modules)}`}
        </p>
        <h2 class="nom">{otherSystem.name}</h2>
        <p class="gros">
          {otherSystem.description ??
            `${counted(otherSystem.modules.length, 'module')}, ${counted(count, 'classe')}.`}
        </p>
      </Header>
      <ClassesLink at={`s:${otherSystem.id}`} count={count} what="ce système" />
      <Alerts of={about(otherSystem.modules)} />
      <Part title="Ses modules">
        <div class="liens">
          {otherSystem.modules.map((moduleId) => {
            const status = statusOf(moduleId);

            return (
              <button key={moduleId} class="lien" onClick={() => showProject(moduleId)}>
                <b>{projectName(moduleId)}</b>
                <span class="soft">
                  {projects.get(moduleId)!.description ?? counted(typesOf(moduleId).length, 'classe')}
                </span>
                {status ? <Statistic of={status} /> : null}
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
      <Files ids={otherSystem.modules} />
    </>
  );
}

export function showType(id: string, move = false): void {
  const node = types.get(id);

  if (node) openSheet({ select: move ? id : undefined, body: () => <TypeSheet node={node} /> }, move);
}

const Members = ({ title, of, id }: { title: string; of: Member[]; id: string }) =>
  of.length ? (
    <Part title={title}>
      <ul class="membres">
        {of.map((member, index) => (
          <li
            key={index}
            data-cible={memberKey(id, member.text)}
            class={member.status ? TONES[member.status] : undefined}
          >
            {member.status ? <Sign of={member.status} /> : null}
            <span class="grow">
              <code>{member.text}</code>
              {member.notes?.map((note) => (
                <span key={note} class="soft">
                  {note}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Part>
  ) : null;

/** Les liens d'une classe, rangés par nature. `side` : dans quel sens les lire. */
const linkRows = (edges: TypeEdge[] | undefined, index: number, side: 0 | 1) =>
  Object.entries(Object.groupBy(edges ?? [], (edge) => edge[2])).map(([key, edges]) => (
    <div key={`${side}${key}`} class="paquet">
      <span class="soft">{verb[key][side]}</span>
      <TypeChips
        of={
          unique(edges!.map((edge) => edge[index]))
            .map((item) => types.get(item))
            .filter(Boolean) as TypeRow[]
        }
        max={10}
      />
    </div>
  ));

function TypeSheet({ node: node }: { node: TypeRow }) {
  const home = `${node.project}::${node.package}`;
  const own = membersOf(node);
  const edges = (DELTA?.edges ?? []).filter((edge) => edge.from === node.id || edge.to === node.id);

  return (
    <>
      <TypeHead node={node} />
      <OwnChanges own={own} />
      <TypeLinks edges={edges} node={node} />
      <TypePatterns node={node} />
      {outgoingEdges.has(node.id) || incomingEdges.has(node.id) ? (
        <Part title="Ses liens">
          {linkRows(outgoingEdges.get(node.id), 1, 0)}
          {linkRows(incomingEdges.get(node.id), 0, 1)}
        </Part>
      ) : null}
      <Members id={node.id} title="Ce qu’elle sait faire" of={own.methods} />
      <Members id={node.id} title="Ce qu’elle contient" of={own.fields} />
      {packages.has(home) ? (
        <button class="btn" onClick={() => go('modules', `p:${home}`, 'classes')}>
          <Icon name="classes" />
          La voir parmi ses voisines
        </button>
      ) : null}
    </>
  );
}

function TypeHead({ node: node }: { node: TypeRow }) {
  return (
    <Header>
      <p class="soft">
        {`${node.role ?? capital(kinds[node.kind] ?? node.kind)} de `}
        <Link onClick={() => showProject(node.project)}>{projectName(node.project)}</Link>
        {`, package ${last(node.package)}`}
      </p>
      <h2 class="nom" data-cible={typeKey(node.id)}>
        {node.name}
      </h2>
      {node.status ? <Statistic of={node.status} /> : null}
      <div class="locs">
        <Where at={node} />
      </div>
    </Header>
  );
}

function OwnChanges({ own }: { own: { fields: Member[]; methods: Member[]; rest: TouchPart[] } }) {
  return own.rest.length ? (
    <Part title="Ce qui change">
      <ul class="parts">
        {own.rest.map((part, index) => (
          <li key={index} class={part.status ? TONES[part.status] : undefined}>
            {part.status ? <Sign of={part.status} /> : null}
            <span class="grow">
              <code>{part.text}</code>
              {(part.notes ?? []).map((note) => (
                <span key={note} class="soft">
                  {note}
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
  node: node,
}: {
  edges: { from: string; to: string; kind: string; status: Status }[];
  node: TypeRow;
}) {
  return edges.length ? (
    <Part title="Liens qui changent">
      <ul class="parts">
        {edges.map((edge, index) => {
          const out = edge.from === node.id;
          const touch = touches.get(out ? edge.to : edge.from);
          const foundNode = touch ?? types.get(out ? edge.to : edge.from);

          return foundNode ? (
            <li key={index} class={TONES[edge.status]}>
              <Sign of={edge.status} />
              <span class="grow">
                {`${verb[edge.kind][out ? 0 : 1]} `}
                <Link onClick={() => pick(foundNode)}>{foundNode.name}</Link>
              </span>
            </li>
          ) : null;
        })}
      </ul>
    </Part>
  ) : null;
}

function TypePatterns({ node: node }: { node: TypeRow }) {
  return VIEW.patterns
    .filter((pattern) => !pattern.missing && pattern.roles.some((role) => role.typeId === node.id))
    .map((pattern) => (
      <Part
        key={pattern.key}
        title={`Son rôle : ${pattern.roles.find((role) => role.typeId === node.id)!.role}`}
      >
        <p>
          <b>{pattern.pattern}</b>
          {`. ${pattern.card.intent}`}
        </p>
        <Link onClick={() => go('patterns', pattern.key)}>Voir comment ce pattern fonctionne ici</Link>
      </Part>
    ));
}
