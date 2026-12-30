// Briques communes aux écrans.
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { copy, isDark } from '../lib/actions.ts';
import { HOST } from '../lib/host.ts';
import { Icon, type IconName } from '../lib/icons.tsx';
import { drawer, PHONE, type Drawer, type Pad, type Stage } from '../lib/nav.ts';
import { Term } from '../lib/pop.tsx';
import { capital } from '../lib/text.ts';
import { projects, SEVERITIES, type SourceLocation, type TypeRow, types } from './data.ts';
import { diagram, type DiagramOptions } from './diagram.ts';
import { AUTO, AUTO_PATTERN } from '../lib/glossary.ts';
import { projectName } from './map.ts';
import { SIGN, TONE } from './delta.ts';
import { showProject, showType } from './sheets.tsx';
import { openSheet, ui, type Surface } from './state.ts';

const ICON = { plain: 20, big: 24 };
/** Ce qui recouvre la carte : la barre du haut, les boutons, et l'air autour. */
const MAP_PAD = { top: 30, topPhone: 26, leastTopPhone: 156, buttons: 70, side: 14 };
const ZOOM_STEP = 1.5;

const INLINE_CODE = /(`[^`]+`)/;

export const TONES = TONE;
export const SIGNS = SIGN;
export type Children = ComponentChildren;

export const Severity = ({ of, big }: { of: string; big?: boolean }) => (
  <p class={`grav ${SEVERITIES.indexOf(of) > 2 ? 'soft' : 'mal'}`}>
    <Icon name={of as IconName} size={big ? ICON.big : ICON.plain} />
    {capital(of)}
  </p>
);
export const Link = ({ onClick, children }: { onClick: () => void; children: Children }) => (
  <button class="lienb" onClick={onClick}>
    {children}
  </button>
);
export const Chip = ({ id }: { id: string }) => (
  <button class="puce" data-cible={`p:${id}`} onClick={() => showProject(id)}>
    {projectName(id)}
  </button>
);
/** Statut d'un élément dans la branche, à sa couleur. */
export const Statistic = ({ of }: { of: string }) => (
  <span class={`etiq ${TONES[of] ?? 'chg'}`}>{`${SIGNS[of] ?? '~'} ${of}`}</span>
);
export const Sign = ({ of }: { of: string }) => (
  <b class="signe" aria-label={of}>
    {SIGNS[of]}
  </b>
);
export const Tag = ({ bad, children }: { bad?: boolean; children: Children }) => (
  <span class={`etiq${bad ? ' pb' : ''}`}>{children}</span>
);
export const Page = ({ title, lead, children }: { title: string; lead: Children; children?: Children }) => (
  <div class="page">
    <h1>{title}</h1>
    <p class="lead">{lead}</p>
    {children}
  </div>
);
export const Part = ({ title, children }: { title: string; children: Children }) => (
  <section class="part">
    <h3>{title}</h3>
    {children}
  </section>
);

export function Where({ at }: { at: SourceLocation }) {
  const cut = at.file.lastIndexOf('/') + 1;

  return (
    <button
      class="loc"
      title={HOST?.open ? 'Ouvrir dans l’éditeur' : 'Copier le chemin'}
      onClick={(event) => {
        event.stopPropagation();
        if (HOST?.open) HOST.open({ file: at.file, line: at.line });
        else void copy(`${at.file}:${at.line}`, 'Chemin copié');
      }}
    >
      <span>{at.file.slice(0, cut)}</span>
      {`${at.file.slice(cut)}:${at.line}`}
    </button>
  );
}

export const Locations = ({ of }: { of: SourceLocation[] }) => (
  <div class="locs">
    {of.map((location, index) => (
      <Where key={index} at={location} />
    ))}
  </div>
);

/** Rend les `extraits` et souligne la première occurrence d'un mot du glossaire. */
export function Rich({ children }: { children: string }) {
  let done = false;

  return (
    <>
      {children
        .split(INLINE_CODE)
        .filter(Boolean)
        .map((line) => {
          if (line.startsWith('`')) return <code>{line.slice(1, -1)}</code>;
          const match = done ? null : AUTO_PATTERN.exec(line);

          if (!match) return <span>{line}</span>;
          done = true;

          return (
            <span>
              {line.slice(0, match.index)}
              <Term of={AUTO[match[0].toLowerCase()]}>{match[0]}</Term>
              {line.slice(match.index + match[0].length)}
            </span>
          );
        })}
    </>
  );
}

/** Un choix parmi quelques-uns. Le bouton choisi reste enfoncé. */
export function Segmented<Key extends string | number>({
  options,
  value,
  onPick,
  label,
}: {
  options: (readonly [Key, string, number?])[];
  value: Key;
  onPick: (option: Key) => void;
  label: string;
}) {
  return (
    <div class="segs" role="group" aria-label={label}>
      {options.map(([option, label, count]) => (
        <button
          key={option}
          class={`seg${option === value ? ' oui' : ''}`}
          aria-pressed={option === value}
          onClick={() => onPick(option)}
        >
          {label}
          {count === undefined ? null : <span class="nb">{` ${count}`}</span>}
        </button>
      ))}
    </div>
  );
}

/** Une liste coupée à `max`, avec un bouton pour voir la suite. */
export function Some<T>({
  of,
  max,
  children,
}: {
  of: T[];
  max: number;
  children: (item: T, index: number) => Children;
}) {
  const [all, setAll] = useState(false);

  return (
    <>
      {(all ? of : of.slice(0, max)).map(children)}
      {!all && of.length > max ? (
        <Link onClick={() => setAll(true)}>{`Voir les ${of.length - max} autres`}</Link>
      ) : null}
    </>
  );
}

export const TypeChips = ({ of, max = 14 }: { of: TypeRow[]; max?: number }) => (
  <div class="puces">
    <Some of={of} max={max}>
      {(node) => (
        <button
          key={node.id}
          data-cible={`t:${node.id}`}
          class={`puce${node.status ? ` ${TONES[node.status]}` : ''}`}
          title={node.status}
          onClick={() => showType(node.id)}
        >
          {node.status ? <Sign of={node.status} /> : null}
          {node.name}
        </button>
      )}
    </Some>
  </div>
);
export const typeRow = (id: string): TypeRow | undefined => types.get(id);
export const project = (id: string) => projects.get(id);

export type { DiagramResult } from './diagram.ts';
const draw = diagram;

/** Un diagramme Mermaid. Il se redessine quand la source ou le thème change. */
export function Diagram({ source, ...options }: { source: string } & DiagramOptions) {
  const at = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    at.current!.replaceChildren(draw(source, options));
  }, [source, options.lit?.join(), isDark()]);

  return <div style="display:contents" ref={at} />;
}

/** La poignée d'un panneau est posée par `drawer`, qui la pilote. */
export function useDrawer(
  at: Stage,
  into: (drawer: Drawer | undefined) => void,
  options: { onchange?: () => void; onclose?: () => void } = {},
) {
  const element = useRef<HTMLElement>(null);
  const knob = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const otherDrawer = drawer(element.current!, { at, ...options });

    knob.current!.append(otherDrawer.knob);
    into(otherDrawer);

    return () => {
      into(undefined);
      otherDrawer.knob.remove();
    };
  }, []);

  return { el: element, knob: <span style="display:contents" ref={knob} /> };
}

export type { Pad };

interface MapScreenProps {
  id: string;
  draw: (pad: Pad) => Surface;
  top: Children;
  panel: Children;
  panelClass?: string;
  label?: string;
  at?: Stage;
}

/** Ce que les commandes, la fiche et le panneau recouvrent de la carte : haut, droite, bas, gauche. */
function coveredBy(bottom: number): ReturnType<Pad> {
  const covered = () => Math.max(ui.panel?.cover() ?? 0, ui.sheet?.cover() ?? 0);

  const wide = () =>
    ui.trail.length ? (document.querySelector<HTMLElement>('.fiche')?.offsetWidth ?? 0) : 0;

  return [
    PHONE.matches ? Math.max(bottom + MAP_PAD.topPhone, MAP_PAD.leastTopPhone) : bottom + MAP_PAD.top,
    PHONE.matches ? MAP_PAD.side : MAP_PAD.buttons + wide(),
    covered() + MAP_PAD.side,
    MAP_PAD.side,
  ];
}

/** La carte partout, un panneau à côté ou en bas. `id` : la surface n'est redessinée que s'il change. `top` : commandes posées en haut. */
export function MapScreen({ id, draw, top, panel, panelClass = '', label, at = 'aperçu' }: MapScreenProps) {
  const zone = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  const { el: element, knob } = useDrawer(
    at,
    (drawer) => {
      ui.panel = drawer;
    },
    { onchange: () => ui.map?.shift?.() },
  );

  const pad = () => coveredBy(bar.current?.offsetHeight ?? 0);

  useLayoutEffect(() => {
    ui.panel?.settle();
    const map = draw(pad);

    zone.current!.replaceChildren(map);
    ui.map = map;

    return () => {
      map.keep?.();
      map.remove();
      if (ui.map === map) ui.map = undefined;
    };
  }, [id, ui.paint]);

  return (
    <div class="ecran">
      <section class={`volet${panelClass}`} aria-label={label} ref={element}>
        {knob}
        {panel}
      </section>
      <section class="toile-carte" aria-label="Carte">
        <div class="carte-zone" ref={zone} />
        <div class="carte-haut" ref={bar}>
          {top}
        </div>
        <ZoomButtons />
      </section>
    </div>
  );
}

function ZoomButtons() {
  return (
    <div class="zoom">
      <button aria-label="Agrandir" onClick={() => ui.map?.zoom(ZOOM_STEP)}>
        +
      </button>
      <button aria-label="Réduire" onClick={() => ui.map?.zoom(1 / ZOOM_STEP)}>
        −
      </button>
      <button aria-label="Tout voir" title="Tout voir" onClick={() => ui.map?.fit()}>
        <Icon name="fit" size={22} />
      </button>
    </div>
  );
}

/** Sur un téléphone, une liste qui côtoie son détail devient un bouton, et s'ouvre dans la fiche. */
export function Chooser({ list, text, name }: { list: () => JSX.Element; text: string; name: string }) {
  if (!PHONE.matches) return list();

  return (
    <button class="choisir" onClick={() => openSheet({ body: () => [<h2>{name}</h2>, list()], full: true })}>
      <span class="grow">
        <span class="soft">{name}</span>
        <b>{text}</b>
      </span>
      <Icon name="down" size={22} />
    </button>
  );
}

interface ModalProps {
  class: string;
  label: string;
  onClose: () => void;
  children: Children;
}

/** Une boîte de dialogue ouverte tant que le composant est là. */
export function Modal({ class: classId, label, onClose, children }: ModalProps) {
  const at = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = at.current!;

    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>('input,textarea,.cta')?.focus();
  }, []);

  return (
    <dialog
      class={`dlg ${classId}`}
      aria-label={label}
      ref={at}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === at.current) at.current!.close();
      }}
    >
      <div>{children}</div>
    </dialog>
  );
}
