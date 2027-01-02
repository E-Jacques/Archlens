// Commenter : C, puis un clic sur un élément, ou un cadre autour de plusieurs. Les remarques vont dans un fichier pour un agent, ou sur la pull request ou merge request.
import type { RefObject } from 'preact';
import type { Touch } from '@archlens/core/review/delta.ts';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type StateUpdater,
  type MutableRef,
  type Dispatch,
} from 'preact/hooks';
import { remarksFile, scopeOf, type Remark, type Target } from '@archlens/core/remarks.ts';
import { copy, save as store, toast } from '../lib/actions.ts';
import { HOST } from '../lib/host.ts';
import { Icon } from '../lib/icons.tsx';
import { counted } from '../lib/text.ts';
import { byId, DELTA, FORGE, projects, types, VIEW, type TypeRow } from './data.ts';
import { Modal } from './parts.tsx';
import { persist, repaint, saved, ui } from './state.ts';

/** Un point : une zone trop petite pour contenir quoi que ce soit. */
const POINT_SIZE = 0.1;
/** Sous ce geste, en pixels, c'est un clic et non une zone. */
const LEAST_DRAG = 6;
const JUST_SHUT_MS = 150;
const BASE_36 = 36;

const MEMBER_NAME = /^(?:new |valeur )*([^(:]+)/;
const NOT_A_MEMBER = /^(hérite de|réalise|annotation|réglages|déclaration|devient|n’est) /;
const METHOD_SIGNATURE = /^[^:]*\(/;
const CLOSING_PARENTHESIS = /\)$/;
const EMPTY_CALL = /\(\)$/;

const touches = byId(DELTA?.touches ?? []);

export const remarks = (): Remark[] => (saved.remarks ??= []);

// ---------------------------------------------------------------- Ce que désigne une clé
const nameOf = (text: string) => MEMBER_NAME.exec(text)?.[1].trim() ?? text;

export const typeKey = (id: string): string => `t:${id}`;
export const memberKey = (id: string, text: string): string =>
  `m:${id}|${NOT_A_MEMBER.test(text) ? '' : `${nameOf(text)}${METHOD_SIGNATURE.test(text) ? '()' : ''}`}`;
export const projectKey = (id: string): string => `p:${id}`;
export const placeKey = (at: { file: string; line: number }, name: string): string =>
  `e:${at.file}|${at.line}|${name}`;

/** Une méthode ou une propriété de la classe `owner`. */
function memberTarget(
  name: string,
  owner: Target,
  node: TypeRow | undefined,
  touch: Touch | undefined,
): Target {
  const at = node?.lines[name];
  const own = touch?.parts.find((part) => memberKey('', part.text).endsWith(`|${name}`))?.status;

  return {
    nature: CLOSING_PARENTHESIS.test(name) ? 'méthode' : 'propriété',
    nom: name.replace(EMPTY_CALL, ''),
    classe: owner.nom,
    module: owner.module,
    fichier: owner.fichier,
    ...(at && own !== 'retiré' ? { ligne: at[0], fin: at[1] } : {}),
    ...(own ? { statut: own } : {}),
  };
}

/** L'élément derrière une clé : son nom, son fichier et sa ligne. */
function targetOf(key: string): Target | undefined {
  const id = key.slice(2);

  if (key[0] === 'p') {
    const project = projects.get(id);

    return project && { nature: 'module', nom: project.name, fichier: project.manifest };
  }

  if (key[0] === 'e') {
    const [fichier, line, ...nom] = id.split('|');

    return { nature: 'élément', nom: nom.join('|'), fichier, ligne: Number(line) };
  }

  const cut = key[0] === 'm' ? id.lastIndexOf('|') : id.length;
  const node = types.get(id.slice(0, cut));
  const touch = touches.get(id.slice(0, cut));
  const otherNode = node ?? touch;

  if (!otherNode) return undefined;
  const module = projects.get(otherNode.project)?.name;
  const statut = touch?.status ?? node?.status;

  const whole: Target = {
    nature:
      node || touch?.hasType
        ? 'classe'
        : touch!.kind === 'fichier' || touch!.kind === 'configuration'
          ? 'fichier'
          : 'fonction',
    nom: otherNode.name,
    module,
    fichier: otherNode.file,
    ...(statut === 'retiré' || !otherNode.line
      ? {}
      : { ligne: otherNode.line, ...(touch?.endLine ? { fin: touch.endLine } : {}) }),
    ...(statut ? { statut } : {}),
  };

  const name = id.slice(cut + 1);

  return key[0] === 'm' && name ? memberTarget(name, whole, node, touch) : whole;
}

// ---------------------------------------------------------------- Ce qui est sous le pointeur
type Box = [number, number, number, number];
interface Spot {
  key: string;
  box: Box;
}

const within = (first: Box, second: Box) =>
  first[0] >= second[0] - 1 &&
  first[1] >= second[1] - 1 &&
  first[0] + first[2] <= second[0] + second[2] + 1 &&
  first[1] + first[3] <= second[1] + second[3] + 1;

const meets = (first: Box, second: Box) =>
  first[0] < second[0] + second[2] &&
  second[0] < first[0] + first[2] &&
  first[1] < second[1] + second[3] &&
  second[1] < first[1] + first[3];

const rectangleOf = (element: Element): Box => {
  const rectangle = element.getBoundingClientRect();

  return [rectangle.left, rectangle.top, rectangle.width, rectangle.height];
};

/** La zone de la page où l'on se trouve : une fiche ouverte cache ce qu'elle recouvre. */
const zoneAt = (x: number, y: number): Element =>
  ['.fiche:not([hidden])', '.volet', '.panneau', '.toile-carte', '.diagram']
    .flatMap((text) => [...document.querySelectorAll(text)])
    .find((element) => meets([x, y, POINT_SIZE, POINT_SIZE], rectangleOf(element))) ??
  document.getElementById('main')!;

function spotsIn(zone: Element): Spot[] {
  const edge = rectangleOf(zone);
  const drawn = ui.map && zone.contains(ui.map) ? (ui.map.spots?.() ?? []) : [];

  return [
    ...[...zone.querySelectorAll<HTMLElement>('[data-cible]')].map((element) => ({
      key: element.dataset.cible!,
      box: rectangleOf(element),
    })),
    ...drawn,
  ].filter((spot) => spot.box[2] > 0 && meets(spot.box, edge));
}

const area = (spot: Spot) => spot.box[2] * spot.box[3];

/** Un clic prend le plus petit élément ; un cadre prend ce qu'il contient en entier, sinon ce qu'il touche. */
function caught(zone: Element, box: Box, point: boolean): Spot[] {
  const all = spotsIn(zone)
    .filter((spot) => meets(spot.box, box))
    .sort((first, second) => area(first) - area(second));

  if (point) return all.slice(0, 1);
  const full = all.filter((spot) => within(spot.box, box));

  const kept = full.length
    ? full.filter(
        (spot) =>
          !full.some(
            (otherSpot) =>
              otherSpot !== spot && area(otherSpot) > area(spot) && within(spot.box, otherSpot.box),
          ),
      )
    : all.filter(
        (spot) =>
          !all.some(
            (otherSpot) =>
              otherSpot !== spot && area(otherSpot) < area(spot) && within(otherSpot.box, spot.box),
          ),
      );

  return [...new Map(kept.map((spot) => [spot.key, spot])).values()];
}

// ---------------------------------------------------------------- État
let picking = false;
let list = false;
let writing: { targets: Target[]; id?: string } | undefined;
let shut = 0;

/** Échap ferme d'abord la boîte ouverte ; un second appui quitte le mode. */
export const justShut = (): boolean => !!writing || list || performance.now() - shut < JUST_SHUT_MS;
export const isPicking = (): boolean => picking;

export function comment(on = !picking): void {
  picking = on;
  list = false;
  repaint();
}

export const showRemarks = (): void => {
  picking = false;
  list = true;
  repaint();
};

const file = () =>
  remarksFile(
    {
      depot: VIEW.repo,
      branche: VIEW.head ?? VIEW.label,
      base: VIEW.base,
      ...(VIEW.pr
        ? { pull_request: { numero: VIEW.pr.number, titre: VIEW.pr.title, adresse: VIEW.pr.url } }
        : {}),
    },
    remarks(),
  );

let path: string | undefined;

/** Garde les remarques, et tient à jour le fichier quand l'application peut l'écrire. */
async function keep(): Promise<void> {
  persist();
  repaint();
  if (!HOST?.remarks) return;

  try {
    path = await HOST.remarks(file());
    repaint();
  } catch (error) {
    toast((error as Error).message);
  }
}

// ---------------------------------------------------------------- Le viseur
type Origin = { x: number; y: number; zone: Element };

/** Le cadre tracé depuis `f` jusqu'au pointeur. */
const boxTo = (origin: Origin, event: PointerEvent): Box => [
  Math.min(origin.x, event.clientX),
  Math.min(origin.y, event.clientY),
  Math.abs(event.clientX - origin.x),
  Math.abs(event.clientY - origin.y),
];

/** Un clic qui a un peu bougé, pas un cadre. */
const small = (box: Box) => box[2] < LEAST_DRAG && box[3] < LEAST_DRAG;

// La molette continue de déplacer ou d'agrandir ce qui est dessous.
function wheelBelow(me: HTMLElement, event: WheelEvent): void {
  me.style.pointerEvents = 'none';
  const under = document.elementFromPoint(event.clientX, event.clientY);

  me.style.pointerEvents = '';
  event.preventDefault();
  if (
    under?.dispatchEvent(
      new WheelEvent('wheel', {
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        clientX: event.clientX,
        clientY: event.clientY,
        ctrlKey: event.ctrlKey,
        bubbles: true,
        cancelable: true,
      }),
    )
  )
    zoneAt(event.clientX, event.clientY).scrollBy(0, event.deltaY);
}

/** Ouvre l'écriture d'une remarque sur ce qui est visé, s'il y a de quoi. */
function writeAbout(spots: Spot[]): boolean {
  const targets = spots.map((spot) => targetOf(spot.key)).filter((target) => target !== undefined);

  if (!targets.length) return false;
  writing = { targets };
  repaint();

  return true;
}

function useWheelBelow(at: RefObject<HTMLDivElement>, moved: () => void): void {
  useEffect(() => {
    const element = at.current!;

    const wheel = (event: WheelEvent) => {
      wheelBelow(element, event);
      moved();
    };

    element.addEventListener('wheel', wheel, { passive: false });

    return () => element.removeEventListener('wheel', wheel);
  }, []);
}

/** Ce qui est visé, et ce que le pointeur en fait. */
function useAim(at: RefObject<HTMLDivElement>) {
  const from = useRef<Origin>();
  const [lit, setLit] = useState<Spot[]>([]);
  const [box, setBox] = useState<Box>();

  const move = aimMover(from, setLit, setBox);

  const end = (event: PointerEvent) => {
    const origin = from.current;

    if (!origin) return;
    const box = boxTo(origin, event);

    from.current = undefined;
    setBox(undefined);

    const got = caught(
      origin.zone,
      small(box) ? [origin.x, origin.y, POINT_SIZE, POINT_SIZE] : box,
      small(box),
    );

    if (writeAbout(got)) setLit(got);
    else if (!small(box)) toast('Rien à commenter dans ce cadre');
  };

  useWheelBelow(at, () => setLit([]));

  const start = (event: PointerEvent) => {
    if (event.button) return;
    at.current!.setPointerCapture(event.pointerId);
    from.current = { x: event.clientX, y: event.clientY, zone: zoneAt(event.clientX, event.clientY) };
  };

  const cancel = () => {
    from.current = undefined;
    setBox(undefined);
  };

  return { lit, box, start, move, end, cancel };
}

function aimMover(
  from: MutableRef<Origin | undefined>,
  setLit: Dispatch<StateUpdater<Spot[]>>,
  setBox: Dispatch<StateUpdater<Box | undefined>>,
) {
  return (event: PointerEvent) => {
    if (!from.current) {
      setLit(
        caught(
          zoneAt(event.clientX, event.clientY),
          [event.clientX, event.clientY, POINT_SIZE, POINT_SIZE],
          true,
        ),
      );

      return;
    }

    const box = boxTo(from.current, event);

    if (small(box)) return;
    setBox(box);
    setLit(caught(from.current.zone, box, false));
  };
}

function Aim() {
  const at = useRef<HTMLDivElement>(null);
  const { lit, box, start, move, end, cancel } = useAim(at);
  const top = document.querySelector('.entete')?.getBoundingClientRect().bottom ?? 0;
  const rect = ([left, y, width, height]: Box) => ({ left, top: y - top, width, height });

  return (
    <div
      class="viseur"
      style={{ top }}
      ref={at}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={cancel}
    >
      {lit.map((spot) => (
        <i key={spot.key} class="vise" style={rect(spot.box)} />
      ))}
      {box ? <i class="cadre" style={rect(box)} /> : null}
      <AimHelp />
    </div>
  );
}

function AimHelp() {
  return (
    <div
      class="viseur-aide"
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
    >
      <span>Cliquez un élément, ou tracez un cadre</span>
      {remarks().length ? (
        <button class="btn" onClick={showRemarks}>
          {counted(remarks().length, 'remarque')}
        </button>
      ) : null}
      <button class="btn" onClick={() => comment(false)}>
        Terminer
      </button>
    </div>
  );
}

const Aimed = ({ of }: { of: Target[] }) => (
  <ul class="visees">
    {of.map((target, index) => (
      <li key={index}>
        <code>{`${target.classe ? `${target.classe}.` : ''}${target.nom}${target.nature === 'méthode' ? '()' : ''}`}</code>
        <span class="soft">{target.nature}</span>
      </li>
    ))}
  </ul>
);

/** Ajoute la remarque, ou corrige celle qui existe. */
function write(texte: string, targets: Target[], old: Remark | undefined): void {
  if (old) old.texte = texte;
  else
    remarks().push({
      id: `r${Date.now().toString(BASE_36)}`,
      texte,
      elements: targets,
      le: new Date().toISOString(),
    });
  writing = undefined;
  void keep();
  toast('Remarque ajoutée');
}

interface WriterActionsProps {
  known: boolean;
  save: () => void;
  close: () => void;
}

function WriterActions({ known, save, close }: WriterActionsProps) {
  return (
    <div class="rangee">
      <button class="cta petit" onClick={save}>
        {known ? 'Enregistrer' : 'Ajouter'}
      </button>
      <button class="btn" onClick={close}>
        Annuler
      </button>
    </div>
  );
}

function Writer() {
  const draft = writing!;
  const old = remarks().find((remark) => remark.id === draft.id);
  const textArea = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    textArea.current!.focus();
  }, []);

  const close = () => {
    shut = performance.now();
    writing = undefined;
    repaint();
  };

  const save = () => {
    const texte = textArea.current!.value.trim();

    if (!texte) return textArea.current!.focus();

    write(texte, draft.targets, old);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    save();
  };

  return (
    <Modal class="remarque" label="Écrire une remarque" onClose={close}>
      <h2>Votre remarque</h2>
      <Aimed of={draft.targets} />
      <textarea
        ref={textArea}
        rows={5}
        aria-label="Remarque"
        placeholder="Ce que vous attendez, ou votre question"
        onKeyDown={onKeyDown}
      >
        {old?.texte ?? ''}
      </textarea>
      <WriterActions known={!!old} save={save} close={close} />
    </Modal>
  );
}

const SCOPE: Record<ReturnType<typeof scopeOf>, string> = {
  membre: 'sur sa ligne',
  'plusieurs membres d’une classe': 'sur la ligne de chacun',
  classe: 'sur le fichier de la classe',
  module: 'sur le fichier qui déclare le module',
  fichier: 'sur sa ligne ou son fichier',
  'plusieurs éléments': 'en commentaire général',
};

/** Publie ce qui ne l'est pas encore, et retient l'adresse de chaque commentaire. */
async function publishAll(all: Remark[], left: Remark[]): Promise<void> {
  try {
    const got = await HOST!.publish!(left, VIEW.pr!.sha);

    for (const sent of got) {
      const remark = all.find((remark) => remark.id === sent.id);

      if (remark && sent.urls.length) remark.envoyee = sent.urls;
    }

    const bad = got.find((sent) => sent.error)?.error;

    await keep();
    toast(bad ?? `${counted(got.length, 'remarque publiée', 'remarques publiées')}`);
  } catch (error) {
    toast((error as Error).message);
  }
}

function List() {
  const all = remarks();
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const left = all.filter((remark) => !remark.envoyee?.length);

  const close = () => {
    shut = performance.now();
    list = false;
    repaint();
  };

  const send = async () => {
    setBusy(true);

    await publishAll(all, left);
    setBusy(false);
    setSure(false);
  };

  return (
    <Modal class="remarque" label="Mes remarques" onClose={close}>
      <h2>Mes remarques</h2>
      {all.length ? (
        <ul class="remarques">
          {all.map((remark) => (
            <RemarkRow key={remark.id} remark={remark} all={all} />
          ))}
        </ul>
      ) : (
        <p class="soft">Aucune remarque. Appuyez sur C, puis cliquez un élément.</p>
      )}
      <RemarkActions all={all} left={left} busy={busy} sure={sure} send={send} setSure={setSure} />
      {path ? (
        <p class="soft">
          À jour dans <code>{path}</code>
        </p>
      ) : null}
    </Modal>
  );
}

function Published({ urls }: { urls: string[] }) {
  return (
    <p class="soft">
      Publiée{' '}
      {urls.map((url, index) => (
        <a key={url} href={url} target="_blank" rel="noopener">
          {index ? `, ${index + 1}` : `sur ${FORGE.name}`}
        </a>
      ))}
    </p>
  );
}

function RemarkRow({ remark, all }: { remark: Remark; all: Remark[] }) {
  return (
    <li>
      <Aimed of={remark.elements} />
      <p>{remark.texte}</p>
      {remark.envoyee?.length ? (
        <Published urls={remark.envoyee} />
      ) : VIEW.pr ? (
        <p class="soft">{`Ira ${SCOPE[scopeOf(remark.elements)]}`}</p>
      ) : null}
      <div class="rangee">
        {remark.envoyee?.length ? null : (
          <button
            class="btn"
            onClick={() => {
              writing = { targets: remark.elements, id: remark.id };
              list = false;
              repaint();
            }}
          >
            Modifier
          </button>
        )}
        <button
          class="btn"
          onClick={() => {
            saved.remarks = all.filter((otherRemark) => otherRemark !== remark);
            void keep();
          }}
        >
          Retirer
        </button>
      </div>
    </li>
  );
}

interface RemarkActionsProps {
  all: Remark[];
  left: Remark[];
  busy: boolean;
  sure: boolean;
  send: () => Promise<void>;
  setSure: (value: boolean) => void;
}

function RemarkActions({ all, left, busy, sure, send, setSure }: RemarkActionsProps) {
  return all.length ? (
    <div class="rangee">
      {VIEW.pr && HOST?.publish && left.length ? (
        <button class="cta petit" disabled={busy} onClick={() => (sure ? void send() : setSure(true))}>
          {busy
            ? 'Publication…'
            : sure
              ? `Confirmer : publier ${counted(left.length, 'remarque')} sur la ${FORGE.words.short} ${FORGE.words.mark}${VIEW.pr.number}`
              : `Publier sur la ${FORGE.words.request}`}
        </button>
      ) : null}
      {HOST?.remarks ? (
        <button
          class={VIEW.pr ? 'btn' : 'cta petit'}
          onClick={async () => {
            await keep();
            if (path)
              void copy(
                `Lis ${path} et traite mes remarques en suivant son mode d’emploi.`,
                'Consigne copiée',
              );
          }}
        >
          Copier la consigne pour l’agent
        </button>
      ) : null}
      <button class="btn" onClick={() => store('remarques.json', file(), 'application/json')}>
        <Icon name="copy" size={18} />
        Enregistrer le JSON
      </button>
    </div>
  ) : null;
}

export const Remarks = () => (
  <>
    {picking ? <Aim /> : null}
    {writing ? <Writer key={writing.id ?? 'neuve'} /> : list ? <List /> : null}
  </>
);
