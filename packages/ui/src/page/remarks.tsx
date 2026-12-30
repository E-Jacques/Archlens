// Commenter : C, puis un clic sur un élément, ou un cadre autour de plusieurs. Les remarques vont dans un fichier pour un agent, ou sur la pull request.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { remarksFile, scopeOf, type Remark, type Target } from '@archlens/core/remarks.ts';
import { copy, save as store, toast } from '../lib/actions.ts';
import { HOST } from '../lib/host.ts';
import { Ico } from '../lib/icons.tsx';
import { n } from '../lib/text.ts';
import { byId, D, projects, types, V } from './data.ts';
import { Modal } from './parts.tsx';
import { persist, repaint, saved, ui } from './state.ts';

const MEMBER_NAME = /^(?:new |valeur )*([^(:]+)/;
const NOT_A_MEMBER = /^(hérite de|réalise|annotation|réglages|déclaration|devient|n’est) /;
const METHOD_SIGNATURE = /^[^:]*\(/;
const CLOSING_PARENTHESIS = /\)$/;
const EMPTY_CALL = /\(\)$/;

const touches = byId(D?.touches ?? []);

export const remarks = (): Remark[] => (saved.remarks ??= []);

// ---------------------------------------------------------------- Ce que désigne une clé
const nameOf = (s: string) => MEMBER_NAME.exec(s)?.[1].trim() ?? s;

export const typeKey = (id: string): string => `t:${id}`;
export const memberKey = (id: string, text: string): string =>
  `m:${id}|${NOT_A_MEMBER.test(text) ? '' : `${nameOf(text)}${METHOD_SIGNATURE.test(text) ? '()' : ''}`}`;
export const projectKey = (id: string): string => `p:${id}`;
export const placeKey = (at: { file: string; line: number }, name: string): string =>
  `e:${at.file}|${at.line}|${name}`;

/** L'élément derrière une clé : son nom, son fichier et sa ligne. */
function targetOf(key: string): Target | undefined {
  const id = key.slice(2);

  if (key[0] === 'p') {
    const p = projects.get(id);

    return p && { nature: 'module', nom: p.name, fichier: p.manifest };
  }

  if (key[0] === 'e') {
    const [fichier, line, ...nom] = id.split('|');

    return { nature: 'élément', nom: nom.join('|'), fichier, ligne: Number(line) };
  }

  const cut = key[0] === 'm' ? id.lastIndexOf('|') : id.length;
  const t = types.get(id.slice(0, cut));
  const c = touches.get(id.slice(0, cut));
  const x = t ?? c;

  if (!x) return undefined;
  const module = projects.get(x.project)?.name;
  const statut = c?.status ?? t?.status;

  const whole: Target = {
    nature:
      t || c?.hasType
        ? 'classe'
        : c!.kind === 'fichier' || c!.kind === 'configuration'
          ? 'fichier'
          : 'fonction',
    nom: x.name,
    module,
    fichier: x.file,
    ...(statut === 'retiré' || !x.line ? {} : { ligne: x.line, ...(c?.endLine ? { fin: c.endLine } : {}) }),
    ...(statut ? { statut } : {}),
  };

  const name = id.slice(cut + 1);

  if (key[0] !== 'm' || !name) return whole;
  const at = t?.lines[name];
  const own = c?.parts.find((p) => memberKey('', p.text).endsWith(`|${name}`))?.status;

  return {
    nature: CLOSING_PARENTHESIS.test(name) ? 'méthode' : 'propriété',
    nom: name.replace(EMPTY_CALL, ''),
    classe: x.name,
    module,
    fichier: x.file,
    ...(at && own !== 'retiré' ? { ligne: at[0], fin: at[1] } : {}),
    ...(own ? { statut: own } : {}),
  };
}

// ---------------------------------------------------------------- Ce qui est sous le pointeur
type Box = [number, number, number, number];
interface Spot {
  key: string;
  box: Box;
}

const within = (a: Box, b: Box) =>
  a[0] >= b[0] - 1 && a[1] >= b[1] - 1 && a[0] + a[2] <= b[0] + b[2] + 1 && a[1] + a[3] <= b[1] + b[3] + 1;

const meets = (a: Box, b: Box) =>
  a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

const rectOf = (e: Element): Box => {
  const r = e.getBoundingClientRect();

  return [r.left, r.top, r.width, r.height];
};

/** La zone de la page où l'on se trouve : une fiche ouverte cache ce qu'elle recouvre. */
const zoneAt = (x: number, y: number): Element =>
  ['.fiche:not([hidden])', '.volet', '.panneau', '.toile-carte', '.diagram']
    .flatMap((s) => [...document.querySelectorAll(s)])
    .find((e) => meets([x, y, 0.1, 0.1], rectOf(e))) ?? document.getElementById('main')!;

function spotsIn(zone: Element): Spot[] {
  const edge = rectOf(zone);
  const drawn = ui.map && zone.contains(ui.map) ? (ui.map.spots?.() ?? []) : [];

  return [
    ...[...zone.querySelectorAll<HTMLElement>('[data-cible]')].map((e) => ({
      key: e.dataset.cible!,
      box: rectOf(e),
    })),
    ...drawn,
  ].filter((s) => s.box[2] > 0 && meets(s.box, edge));
}

const area = (s: Spot) => s.box[2] * s.box[3];

/** Un clic prend le plus petit élément ; un cadre prend ce qu'il contient en entier, sinon ce qu'il touche. */
function caught(zone: Element, box: Box, point: boolean): Spot[] {
  const all = spotsIn(zone)
    .filter((s) => meets(s.box, box))
    .sort((a, b) => area(a) - area(b));

  if (point) return all.slice(0, 1);
  const full = all.filter((s) => within(s.box, box));

  const kept = full.length
    ? full.filter((s) => !full.some((o) => o !== s && area(o) > area(s) && within(s.box, o.box)))
    : all.filter((s) => !all.some((o) => o !== s && area(o) < area(s) && within(o.box, s.box)));

  return [...new Map(kept.map((s) => [s.key, s])).values()];
}

// ---------------------------------------------------------------- État
let picking = false;
let list = false;
let writing: { targets: Target[]; id?: string } | undefined;
let shut = 0;

/** Échap ferme d'abord la boîte ouverte ; un second appui quitte le mode. */
export const justShut = (): boolean => !!writing || list || performance.now() - shut < 150;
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
      depot: V.repo,
      branche: V.head ?? V.label,
      base: V.base,
      ...(V.pr ? { pull_request: { numero: V.pr.number, titre: V.pr.title, adresse: V.pr.url } } : {}),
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
  } catch (e) {
    toast((e as Error).message);
  }
}

// ---------------------------------------------------------------- Le viseur
function Aim() {
  const at = useRef<HTMLDivElement>(null);
  const from = useRef<{ x: number; y: number; zone: Element }>();
  const [lit, setLit] = useState<Spot[]>([]);
  const [box, setBox] = useState<Box>();

  const boxTo = (e: PointerEvent): Box => {
    const f = from.current!;

    return [
      Math.min(f.x, e.clientX),
      Math.min(f.y, e.clientY),
      Math.abs(e.clientX - f.x),
      Math.abs(e.clientY - f.y),
    ];
  };

  const small = (b: Box) => b[2] < 6 && b[3] < 6;

  const move = (e: PointerEvent) => {
    if (!from.current) {
      setLit(caught(zoneAt(e.clientX, e.clientY), [e.clientX, e.clientY, 0.1, 0.1], true));

      return;
    }

    const b = boxTo(e);

    if (small(b)) return;
    setBox(b);
    setLit(caught(from.current.zone, b, false));
  };

  const end = (e: PointerEvent) => {
    const f = from.current;

    if (!f) return;
    const b = boxTo(e);

    from.current = undefined;
    setBox(undefined);
    const got = caught(f.zone, small(b) ? [f.x, f.y, 0.1, 0.1] : b, small(b));
    const targets = got.map((s) => targetOf(s.key)).filter((t) => t !== undefined);

    if (targets.length) {
      setLit(got);
      writing = { targets };
      repaint();
    } else if (!small(b)) toast('Rien à commenter dans ce cadre');
  };

  // La molette continue de déplacer ou d'agrandir ce qui est dessous.
  const wheel = (e: WheelEvent) => {
    const me = at.current!;

    me.style.pointerEvents = 'none';
    const under = document.elementFromPoint(e.clientX, e.clientY);

    me.style.pointerEvents = '';
    e.preventDefault();
    setLit([]);
    if (
      under?.dispatchEvent(
        new WheelEvent('wheel', {
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          clientX: e.clientX,
          clientY: e.clientY,
          ctrlKey: e.ctrlKey,
          bubbles: true,
          cancelable: true,
        }),
      )
    )
      zoneAt(e.clientX, e.clientY).scrollBy(0, e.deltaY);
  };

  useEffect(() => {
    const el = at.current!;

    el.addEventListener('wheel', wheel, { passive: false });

    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const top = document.querySelector('.entete')?.getBoundingClientRect().bottom ?? 0;
  const rect = ([left, y, width, height]: Box) => ({ left, top: y - top, width, height });

  return (
    <div
      class="viseur"
      style={{ top }}
      ref={at}
      onPointerDown={(e) => {
        if (e.button) return;
        at.current!.setPointerCapture(e.pointerId);
        from.current = { x: e.clientX, y: e.clientY, zone: zoneAt(e.clientX, e.clientY) };
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={() => {
        from.current = undefined;
        setBox(undefined);
      }}
    >
      {lit.map((s) => (
        <i key={s.key} class="vise" style={rect(s.box)} />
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
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <span>Cliquez un élément, ou tracez un cadre</span>
      {remarks().length ? (
        <button class="btn" onClick={showRemarks}>
          {n(remarks().length, 'remarque')}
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
    {of.map((t, i) => (
      <li key={i}>
        <code>{`${t.classe ? `${t.classe}.` : ''}${t.nom}${t.nature === 'méthode' ? '()' : ''}`}</code>
        <span class="soft">{t.nature}</span>
      </li>
    ))}
  </ul>
);

function Writer() {
  const w = writing!;
  const old = remarks().find((r) => r.id === w.id);
  const text = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    text.current!.focus();
  }, []);

  const close = () => {
    shut = performance.now();
    writing = undefined;
    repaint();
  };

  const save = () => {
    const texte = text.current!.value.trim();

    if (!texte) {
      text.current!.focus();

      return;
    }

    if (old) old.texte = texte;
    else
      remarks().push({
        id: `r${Date.now().toString(36)}`,
        texte,
        elements: w.targets,
        le: new Date().toISOString(),
      });
    writing = undefined;
    void keep();
    toast('Remarque ajoutée');
  };

  return (
    <Modal class="remarque" label="Écrire une remarque" onClose={close}>
      <h2>Votre remarque</h2>
      <Aimed of={w.targets} />
      <textarea
        ref={text}
        rows={5}
        aria-label="Remarque"
        placeholder="Ce que vous attendez, ou votre question"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
        }}
      >
        {old?.texte ?? ''}
      </textarea>
      <div class="rangee">
        <button class="cta petit" onClick={save}>
          {old ? 'Enregistrer' : 'Ajouter'}
        </button>
        <button class="btn" onClick={close}>
          Annuler
        </button>
      </div>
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

function List() {
  const all = remarks();
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const left = all.filter((r) => !r.envoyee?.length);

  const close = () => {
    shut = performance.now();
    list = false;
    repaint();
  };

  const send = async () => {
    setBusy(true);

    try {
      const got = await HOST!.publish!(left, V.pr!.sha);

      for (const g of got) {
        const r = all.find((x) => x.id === g.id);

        if (r && g.urls.length) r.envoyee = g.urls;
      }

      const bad = got.find((g) => g.error)?.error;

      await keep();
      toast(bad ?? `${n(got.length, 'remarque publiée', 'remarques publiées')}`);
    } catch (e) {
      toast((e as Error).message);
    }

    setBusy(false);
    setSure(false);
  };

  return (
    <Modal class="remarque" label="Mes remarques" onClose={close}>
      <h2>Mes remarques</h2>
      {all.length ? (
        <ul class="remarques">
          {all.map((r) => (
            <RemarkRow key={r.id} r={r} all={all} />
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

function RemarkRow({ r, all }: { r: Remark; all: Remark[] }) {
  return (
    <li>
      <Aimed of={r.elements} />
      <p>{r.texte}</p>
      {r.envoyee?.length ? (
        <p class="soft">
          Publiée{' '}
          {r.envoyee.map((u, i) => (
            <a key={u} href={u} target="_blank" rel="noopener">
              {i ? `, ${i + 1}` : 'sur GitHub'}
            </a>
          ))}
        </p>
      ) : V.pr ? (
        <p class="soft">{`Ira ${SCOPE[scopeOf(r.elements)]}`}</p>
      ) : null}
      <div class="rangee">
        {r.envoyee?.length ? null : (
          <button
            class="btn"
            onClick={() => {
              writing = { targets: r.elements, id: r.id };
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
            saved.remarks = all.filter((x) => x !== r);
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
      {V.pr && HOST?.publish && left.length ? (
        <button class="cta petit" disabled={busy} onClick={() => (sure ? void send() : setSure(true))}>
          {busy
            ? 'Publication…'
            : sure
              ? `Confirmer : publier ${n(left.length, 'remarque')} sur la PR #${V.pr.number}`
              : 'Publier sur la pull request'}
        </button>
      ) : null}
      {HOST?.remarks ? (
        <button
          class={V.pr ? 'btn' : 'cta petit'}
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
        <Ico name="copy" size={18} />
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
