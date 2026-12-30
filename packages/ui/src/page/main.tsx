// La page d'analyse : en-tête, écran courant, fiche, clavier.
import { render } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import { isDark } from '../lib/actions.ts';
import { HOST } from '../lib/host.ts';
import { Ico, type IconName } from '../lib/icons.tsx';
import { PHONE } from '../lib/nav.ts';
import { closePop } from '../lib/pop.tsx';
import { installTypo } from '../lib/text.ts';
import { MAC, points, R, V } from './data.ts';
import { Decisions } from './decisions.tsx';
import { initMermaid } from './diagram.ts';
import { Exchanges } from './exchanges.tsx';
import { Help, Welcome } from './help.tsx';
import { Modules } from './modules.tsx';
import { Overview } from './overview.tsx';
import { Patterns } from './patterns.tsx';
import { hasCases, UseCases } from './cases.tsx';
import { Palette } from './search.tsx';
import { comment, isPicking, justShut, remarks, Remarks, showRemarks } from './remarks.tsx';
import { SheetPane } from './sheets.tsx';
import {
  backSheet,
  closeSheet,
  focusOf,
  go,
  judge,
  onRepaint,
  openSheet,
  openVisit,
  repaint,
  screen,
  setView,
  step,
  toggleTheme,
  ui,
  VERDICT,
  visitAt,
  type Verdict,
} from './state.ts';
import { TABS } from './tabs.ts';
import { Visit } from './visit.tsx';
import { Workshop } from './workshop.tsx';

/** Sur téléphone, les premiers onglets tiennent dans la barre ; les autres vont dans « Plus ». */
const PHONE_TABS = 4;
const LAST_PHONE_TAB = PHONE_TABS - 1;
const RETRY_DELAY = 1500;

const TEXT_FIELD = /^(INPUT|TEXTAREA|SELECT)$/;
const VERDICT_KEY = /^[123]$/;
const TAB_KEY = /^[1-7]$/;
const VISIT_KEY = /^[rg]$/i;

const openHelp = () => {
  ui.help = true;
  repaint();
};

const openPalette = () => {
  if (!ui.palette) {
    ui.palette = true;
    repaint();
  }
};

function Line({ icon, run, children }: { icon: IconName; run: () => void; children: string }) {
  return (
    <button
      class="lien"
      onClick={() => {
        closeSheet();
        run();
      }}
    >
      <Ico name={icon} />
      <b>{children}</b>
    </button>
  );
}

/** Ce qui ne tient pas dans la barre du bas. */
function More() {
  return (
    <>
      <h2>Plus</h2>
      <div class="liens">
        {TABS.slice(PHONE_TABS).map((t) => (
          <Line key={t.id} icon={t.icon} run={() => go(t.id)}>
            {t.label}
          </Line>
        ))}
        {points.length ? (
          <Line icon="next" run={openVisit}>
            Visite guidée des points
          </Line>
        ) : null}
        <Line icon="talk" run={() => comment(true)}>
          Commenter
        </Line>
        {remarks().length ? (
          <Line icon="ok" run={showRemarks}>
            Mes remarques
          </Line>
        ) : null}
        <Line icon="moyenne" run={toggleTheme}>
          {isDark() ? 'Thème clair' : 'Thème sombre'}
        </Line>
        <Line icon="info" run={openHelp}>
          Aide
        </Line>
      </div>
    </>
  );
}

function Header({ at }: { at: string }) {
  const here = TABS.findIndex((t) => t.id === at);
  const on = (x: boolean) => ({ 'aria-current': x ? ('page' as const) : ('false' as const) });

  return (
    <header class="entete">
      {HOST ? (
        <button class="fant retour" onClick={() => HOST!.home()}>
          <Ico name="back" size={20} />
          <span>{HOST.from}</span>
        </button>
      ) : (
        <b class="marque" title={V.repo}>
          archlens
        </b>
      )}
      <b class="ou">{V.pr ? `#${V.pr.number} ${V.pr.title}` : V.repo}</b>
      <Tabs here={here} on={on} />
      <Compared />
      <Actions />
    </header>
  );
}

function Tabs({ here, on }: { here: number; on: (x: boolean) => { 'aria-current': 'page' | 'false' } }) {
  return (
    <nav aria-label="Écrans">
      {TABS.map((t, i) => (
        <button
          key={t.id}
          class={`nv${i > LAST_PHONE_TAB ? ' plus' : ''}${i === here ? ' ici' : ''}`}
          {...on(i === here)}
          onClick={() => go(t.id)}
        >
          <span class="nv-ico">
            <Ico name={t.icon} size={22} />
          </span>
          <span class="long">{t.label}</span>
          <span class="bref">{t.short ?? t.label}</span>
        </button>
      ))}
      <button
        class={`nv tel${here > LAST_PHONE_TAB ? ' ici' : ''}`}
        {...on(here > LAST_PHONE_TAB)}
        onClick={() => openSheet({ body: () => <More /> })}
      >
        <span class="nv-ico">
          <Ico name="more" size={22} />
        </span>
        Plus
      </button>
    </nav>
  );
}

function Compared() {
  return R ? (
    <p class="compare" title={`${V.head ?? V.label} comparée à ${V.base ?? ''}`}>
      {V.pr ? (
        <a href={V.pr.url} target="_blank" rel="noopener">
          {`#${V.pr.number}`}
          <Ico name="out" size={14} />
        </a>
      ) : null}
      {V.pr ? <span class="titre-pr">{V.pr.title}</span> : null}
      <b>{V.head ?? V.label}</b>
      <span class="soft">{`par rapport à ${V.base ?? ''}`}</span>
    </p>
  ) : null;
}

function Actions() {
  return (
    <div class="actions">
      <button class="btn" onClick={openPalette} aria-label="Rechercher">
        <Ico name="search" size={18} />
        <span class="court">
          {'Rechercher '}
          <span class="nb">{MAC ? '⌘ K' : 'Ctrl K'}</span>
        </span>
      </button>
      <button
        class={`btn court${isPicking() ? ' oui' : ''}`}
        aria-pressed={isPicking()}
        title="Commenter (C)"
        onClick={() => comment()}
      >
        Commenter<span class="nb">{remarks().length ? ` ${remarks().length}` : ' C'}</span>
      </button>
      <button class="btn court" onClick={openHelp}>
        Aide
      </button>
      <button class="btn court" onClick={toggleTheme}>
        {isDark() ? 'Thème clair' : 'Thème sombre'}
      </button>
    </div>
  );
}

function App() {
  const visiting = screen() === 'revue';
  const at = visiting || TABS.some((t) => t.id === screen()) ? screen() : 'synthese';
  const focus = focusOf();

  const onMap = visiting
    ? points.length > 0 && visitAt() < points.length
    : at === 'synthese' || (at === 'sequences' && hasCases);

  document.body.classList.toggle('en-visite', visiting);
  document.body.classList.toggle('sur-carte', onMap);

  useLayoutEffect(() => {
    if (ui.spot) {
      const s = ui.spot;

      ui.spot = undefined;
      requestAnimationFrame(() => document.getElementById(s)?.scrollIntoView({ block: 'start' }));
    }
  });

  return (
    <>
      <SkipLink />
      <Header at={at} />
      <main id="main" tabIndex={-1}>
        <CurrentScreen at={at} focus={focus} />
      </main>
      <SheetPane />
      <Remarks />
      {ui.palette ? <Palette /> : null}
      {ui.help ? <Help /> : null}
      {at === 'synthese' ? <Welcome /> : null}
    </>
  );
}

function SkipLink() {
  return (
    <a
      class="skip"
      href="#main"
      onClick={(e) => {
        e.preventDefault();
        document.getElementById('main')!.focus();
      }}
    >
      Aller au contenu
    </a>
  );
}

function CurrentScreen({ at, focus }: { at: string; focus: string | undefined }) {
  return at === 'revue' ? (
    <Visit />
  ) : at === 'modules' ? (
    <Modules focus={focus} />
  ) : at === 'echanges' ? (
    <Exchanges focus={focus} />
  ) : at === 'sequences' ? (
    <UseCases focus={focus} />
  ) : at === 'patterns' ? (
    <Patterns focus={focus} />
  ) : at === 'decisions' ? (
    <Decisions key={focus} focus={focus} />
  ) : at === 'mermaid' ? (
    <Workshop />
  ) : (
    <Overview />
  );
}

type Shrinkable = HTMLElement & { shrink(): void };
const fullDiagram = () => document.querySelector<Shrinkable>('.diagram.plein');

PHONE.addEventListener('change', () => {
  closeSheet(false);
  ui.paint++;
  repaint();
});

addEventListener('popstate', () => {
  closeSheet(false);
  closePop();
  repaint();
});

document.addEventListener('click', (e) => {
  const t = e.target as Element;

  if (!t.closest('.pop')) closePop();

  document.querySelectorAll<HTMLDetailsElement>('.menu[open]').forEach((m) => {
    if (!m.contains(t)) m.open = false;
  });
});

addEventListener('scroll', closePop, { passive: true, capture: true });

function onEscape(e: KeyboardEvent, open: boolean): void {
  if (isPicking()) {
    if (!justShut()) comment(false);

    return;
  }

  const big = fullDiagram();

  if (big) big.shrink();
  else if (open) {
    e.preventDefault();
    closeSheet();
  } else if (screen() === 'revue') go('synthese');
}

/** Pendant la visite : les avis, et le passage d'un point à l'autre. */
function onVisitKey(k: string): void {
  if (VERDICT_KEY.test(k)) judge(Object.keys(VERDICT)[Number(k) - 1] as Verdict);
  else if (k === 'ArrowRight') step(visitAt() + 1);
  else if (k === 'ArrowLeft') step(visitAt() - 1);
}

addEventListener('keydown', (e) => {
  const k = e.key;

  if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'k') {
    e.preventDefault();
    openPalette();

    return;
  }

  if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  const open = ui.trail.length > 0;

  if (k === 'Escape') return onEscape(e, open);

  const t = e.target as HTMLInputElement;

  if (TEXT_FIELD.test(t.tagName) && t.type !== 'checkbox') return;

  if (k.toLowerCase() === 'c') {
    e.preventDefault();
    comment();

    return;
  }

  if (k === '/') {
    e.preventDefault();
    openPalette();
  } else if (k === '?') openHelp();
  else if (k.toLowerCase() === 't') toggleTheme();
  else if (k.toLowerCase() === 'v' && document.querySelector('.carte-zone .map'))
    setView(ui.view === 'relief' ? 'plan' : 'relief');
  else if (open) return;
  else if (screen() === 'revue') onVisitKey(k);
  else if (TAB_KEY.test(k)) go(TABS[Number(k) - 1].id);
  else if (VISIT_KEY.test(k) && points.length) openVisit();
});

/** Bouton retour d'Android : ferme ce qui est ouvert, sinon laisse l'app reculer d'un écran. */
Object.assign(globalThis, {
  archlensBack: () => {
    const box = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);

    if (box) {
      box.close();

      return true;
    }

    const big = fullDiagram();

    if (big) {
      big.shrink();

      return true;
    }

    if (ui.trail.length > 1) backSheet();
    else if (ui.trail.length) closeSheet();
    else if (ui.panel && PHONE.matches && ui.panel.stage() === 'plein') ui.panel.to('aperçu');
    else return false;

    return true;
  },
});

installTypo();

// La carte et Mermaid mesurent leurs textes : on attend la police incorporée.
void Promise.race([
  document.fonts?.load('700 18px "Albert Sans"'),
  new Promise((r) => {
    setTimeout(r, RETRY_DELAY);
  }),
])
  .catch(() => {})
  .then(() => {
    initMermaid();
    // L'état vit hors des composants : un changement redessine tout de suite, pour que la carte puisse mesurer.
    onRepaint(() => render(<App />, document.getElementById('app')!));
    repaint();
  });
