import type { Place } from './tabs.ts';
import { STORED } from '../lib/keys.ts';
import type { ComponentChildren } from 'preact';
import type { Remark } from '@archlens/core/remarks.ts';
import { flipTheme, store } from '../lib/actions.ts';
import { closePop } from '../lib/pop.tsx';
import { PHONE, type Drawer } from '../lib/nav.ts';
import { points, R, V, type FindingRow } from './data.ts';
import { initMermaid } from './diagram.ts';
import { LARGE } from './map.ts';

/** Sous cette largeur, la fiche se pose sur l'écran au lieu de se ranger à côté. */
const STACKED_BELOW = 1000;

/** Une surface dessinée (carte ou diagramme UML) et ce qu'on peut lui demander. */
export type Surface = (HTMLElement | SVGSVGElement) & {
  zoom(f: number): void;
  fit(): void;
  light(target?: unknown): void;
  select?(id?: string): void;
  show?(statuses: Set<string>): void;
  shift?(): void;
  /** Séquence : tout déplier, ou revenir à l'essentiel. */
  unfold?(all: boolean): void;
  keep?(): void;
  /** Ce qu'on peut commenter sur un dessin sans éléments HTML, en pixels de la fenêtre. */
  spots?(): { key: string; box: [number, number, number, number] }[];
};
/** Une fiche ouverte. `select` : élément à montrer sur la carte quand on y revient. */
interface Sheet {
  body: () => ComponentChildren;
  select?: string;
  spot?: string;
  full?: boolean;
}

/** L'état de la page. On le modifie, puis on appelle `repaint()`. */
export const ui = {
  view: store.get<string>(STORED.view) ?? (LARGE || PHONE.matches ? 'plan' : 'relief'),
  /** Sur une branche : la carte, le diagramme de classes, ou le dépôt entier. */
  repoOnly: !R,
  look: 'carte',
  /** Diagramme de classes réduit à ce module. */
  umlOf: undefined as string | undefined,
  umlAt: { scale: 0 },
  mapAt: { scale: 0 },
  trail: [] as Sheet[],
  palette: false,
  help: false,
  /** Diagramme à reprendre dans l'atelier. */
  draft: undefined as { name: string; source: string } | undefined,
  spot: undefined as string | undefined,
  /** Change à chaque nouveau thème : les surfaces dessinées reprennent leurs couleurs. */
  paint: 0,
  /** Surfaces à l'écran, posées par leurs composants. */
  map: undefined as Surface | undefined,
  panel: undefined as Drawer | undefined,
  sheet: undefined as Drawer | undefined,
};

let paint = () => {};

export const onRepaint = (fn: () => void): void => {
  paint = fn;
};

export const repaint = (): void => paint();

// ---------------------------------------------------------------- Avis et lectures, gardés d'une visite à l'autre
export type Verdict = 'fix' | 'talk' | 'ok';
export interface Option {
  name: string;
  pros: string[];
  cons: string[];
  scores: Record<string, number>;
}
export interface Draft {
  q: string;
  title: string;
  context: string;
  criteria: { name: string; weight: number }[];
  options: Option[];
}
interface Saved {
  verdicts: Record<string, Verdict>;
  read: Record<string, boolean>;
  decisions?: Record<string, Draft>;
  remarks?: Remark[];
}
const KEY = `archlens:${V.repo}:${V.base ?? ''}:${V.head ?? V.label}`;

export const saved: Saved = { verdicts: {}, read: {}, ...store.get<Saved>(KEY) };
export const persist = (): void => store.set(KEY, saved);
const fkey = (f: FindingRow) => `${f.rule}|${f.title}`;

export const verdictOf = (f: FindingRow): Verdict | undefined => saved.verdicts[fkey(f)];
export const VERDICT: Record<Verdict, [string, Verdict]> = {
  fix: ['À corriger', 'fix'],
  talk: ['À discuter', 'talk'],
  ok: ['C’est voulu', 'ok'],
};
export const count = (k: Verdict): number => points.filter(({ f }) => verdictOf(f) === k).length;
export const judged = (): number => points.filter(({ f }) => verdictOf(f)).length;
export const toRead = R
  ? R.files.filter((f) => f.impact === 'structure' || (f.impact === 'build' && f.reasons.length))
  : [];

// ---------------------------------------------------------------- Navigation
const hash = () => location.hash.slice(1).split('/');

/** L'écran demandé par l'adresse. Une adresse inconnue passe aussi : la page montre alors la synthèse. */
export const screen = (): Place => (hash()[0] || 'synthese') as Place;

export function focusOf(): string | undefined {
  const f = hash()[1];

  try {
    return f ? decodeURIComponent(f) : undefined;
  } catch {
    return undefined;
  }
}

export const address = (id: Place, focus?: string): string =>
  `#${id}${focus ? `/${encodeURIComponent(focus)}` : ''}`;

/** Change l'adresse sur place, sans revenir en haut ni ajouter à l'historique. */
export function replaceAddress(id: Place, focus: string): void {
  history.replaceState(null, '', address(id, focus));
  closeSheet(false);
  repaint();
}

/** La liste et le détail sont l'un sous l'autre, sans que ce soit un téléphone. */
export const stacked = (): boolean => innerWidth < STACKED_BELOW && !PHONE.matches;

export function go(id: Place, focus?: string, spot?: string): void {
  closeSheet(false);
  if (address(id, focus) !== location.hash) history.pushState(null, '', address(id, focus));
  ui.spot = spot;
  scrollTo(0, 0);
  closePop();
  repaint();
}

let opener: HTMLElement | undefined;

export function closeSheet(back = true): void {
  if (!ui.trail.length) return;
  ui.trail = [];
  ui.map?.select?.();
  repaint();
  if (back && opener?.isConnected) opener.focus({ preventScroll: true });
  opener = undefined;
}

/** Ouvre une fiche par-dessus les précédentes. `move` : la carte s'approche de l'élément. */
export function openSheet(s: Sheet, move = false): void {
  if (!ui.trail.length) opener = document.activeElement as HTMLElement;
  closePop();
  ui.trail = [...ui.trail, s];
  repaint();
  if (move) ui.map?.select?.(s.select);
}

export function backSheet(): void {
  ui.trail = ui.trail.slice(0, -1);
  repaint();
  const s = ui.trail.at(-1);

  if (s?.select) ui.map?.select?.(s.select);
}

/** Sommes-nous devant le diagramme de classes de la branche ? */
export const inClasses = (): boolean => !!R && !ui.repoOnly && ui.look === 'classes';

export function toClasses(id?: string, pick?: string): void {
  if (ui.umlOf !== id) ui.umlAt = { scale: 0 };
  ui.umlOf = id;
  ui.look = 'classes';
  ui.repoOnly = !R;
  go('synthese');
  if (pick) requestAnimationFrame(() => ui.map?.select?.(pick));
}

export const visitAt = (): number => {
  const x = hash()[1];

  return x === 'bilan' ? points.length : Math.min(points.length, Math.max(0, (parseInt(x, 10) || 1) - 1));
};

export const step = (to: number): void =>
  go('revue', to >= points.length ? 'bilan' : String(Math.max(0, to) + 1));

export function openVisit(): void {
  const first = points.findIndex(({ f }) => !verdictOf(f));

  go('revue', first < 0 ? 'bilan' : String(first + 1));
}

export function judge(k: Verdict): void {
  const at = visitAt();
  const p = points[at];

  if (!p) return;
  saved.verdicts[fkey(p.f)] = k;
  persist();
  step(at + 1);
}

export function setView(v: string): void {
  ui.view = v;
  store.set(STORED.view, v);
  repaint();
}

export function toggleTheme(): void {
  flipTheme();
  initMermaid();
  ui.paint++;
  repaint();
}

/** Le compte rendu à coller dans la pull request. */
export function reviewComment(): string {
  const [fix, done] = [count('fix'), judged()];

  const head = fix
    ? `${fix} ${fix > 1 ? 'points' : 'point'} à corriger avant fusion`
    : count('talk')
      ? 'À discuter avant fusion'
      : done === points.length
        ? 'Rien ne bloque la fusion'
        : 'Revue en cours';

  return (
    [
      `## Revue d’architecture : ${V.head ?? V.label}${V.base ? ` → ${V.base}` : ''}`,
      head,
      '',
      ...points.map(({ f }) => {
        const v = verdictOf(f);
        const l = f.locs[0];

        return `- **${v ? VERDICT[v][0] : 'Sans avis'}** (${f.severity}) ${f.title}${l ? ` (\`${l.file}:${l.line}\`)` : ''}${v === 'fix' || v === 'talk' ? `\n  ${f.recommendation}` : ''}`;
      }),
    ]
      .join('\n')
      .trimEnd() + '\n'
  );
}
