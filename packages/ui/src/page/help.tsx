// Aide, et repères de la première visite.
import { STORED } from '../lib/keys.ts';
import { useState } from 'preact/hooks';
import { store } from '../lib/actions.ts';
import { Icon, type IconName } from '../lib/icons.tsx';
import { capital } from '../lib/text.ts';
import { IS_MAC, REVIEW } from './data.ts';
import { TABS } from './tabs.ts';
import { GLOSSARY } from '../lib/glossary.ts';
import { Modal, SIGNS, Statistic, TONES, type Children } from './parts.tsx';
import { repaint, ui } from './state.ts';

const Mini = ({ class: classId = 'mini', children }: { class?: string; children: Children }) => (
  <svg class={classId} viewBox="-46 -46 92 78" width={92} height={74} aria-hidden="true">
    {children}
  </svg>
);

const Cube = () => (
  <Mini>
    <polygon class="l" points="-32,-18 0,0 0,34 -32,16" />
    <polygon class="r" points="32,-18 0,0 0,34 32,16" />
    <polygon class="t" points="0,-36 32,-18 0,0 -32,-18" />
  </Mini>
);

const Plate = () => (
  <Mini>
    <polygon class="edge" points="-44,-4 0,20 44,-4 44,3 0,27 -44,3" />
    <polygon class="floor" points="0,-28 44,-4 0,20 -44,-4" />
    <polygon class="l" points="-14,-10 0,-2 0,6 -14,-2" />
    <polygon class="r" points="14,-10 0,-2 0,6 14,-2" />
    <polygon class="t" points="0,-18 14,-10 0,-2 -14,-10" />
  </Mini>
);

const Bridge = () => (
  <Mini class="arche">
    <path d="M-38 20Q0 -48 34 14" stroke-width={7} />
    <path class="tete" d="M38 24L20 16L34 4Z" />
  </Mini>
);

const Swatch = ({ of }: { of: string }) => <span class={`echant ${TONES[of]}`}>{SIGNS[of]}</span>;

const Bit = ({ art, title, children }: { art: Children; title: string; children: string }) => (
  <div class="repere">
    {art}
    <p>
      <b>{title}</b>
      <br />
      <span class="soft">{children}</span>
    </p>
  </div>
);

export function Welcome() {
  const [open, setOpen] = useState(() => !store.get(STORED.seen));

  if (!open) return null;

  const done = () => {
    store.set(STORED.seen, true);
    setOpen(false);
  };

  return (
    <Modal
      class="accueil"
      label={REVIEW ? 'Ce que la branche change' : 'Votre dépôt, comme une maquette'}
      onClose={done}
    >
      <h1>{REVIEW ? 'Ce que la branche change' : 'Votre dépôt, comme une maquette'}</h1>
      <p class="soft gros">Trois repères suffisent pour commencer.</p>
      {REVIEW ? <BranchTips /> : <RepoTips />}
      <button class="cta" onClick={done}>
        {REVIEW ? 'Voir les changements' : 'Voir la maquette'}
      </button>
      <p class="soft centre">
        {matchMedia('(hover:none)').matches ? (
          'Pour revoir ces repères, ouvrez « Plus », puis « Aide ».'
        ) : (
          <>
            {'Pour revoir ces repères, ouvrez l’aide avec '}
            <kbd>?</kbd>
          </>
        )}
      </p>
    </Modal>
  );
}

function BranchTips() {
  return (
    <>
      <Bit art={<Swatch of="ajouté" />} title="Vert : ajouté">
        Un module, une classe, une fonction ou un lien qui apparaît.
      </Bit>
      <Bit art={<Swatch of="retiré" />} title="Rouge : retiré">
        Ce que la branche fait disparaître.
      </Bit>
      <Bit art={<Swatch of="modifié" />} title="Bleu : modifié">
        Le fonctionnement change. Commentaires et mise en forme ne comptent pas.
      </Bit>
      <p class="soft">
        Seul ce qui change est sur la carte. Approchez-vous pour lire le détail, touchez pour ouvrir.
      </p>
    </>
  );
}

function RepoTips() {
  return (
    <>
      <Bit art={<Cube />} title="Un bloc est un module">
        Un clic ouvre sa fiche, puis le schéma de ses classes.
      </Bit>
      <Bit art={<Plate />} title="Un plateau est un système">
        Des modules rangés ensemble. Il s’ouvre aussi, avec les classes de tous ses modules.
      </Bit>
      <Bit art={<Bridge />} title="Une passerelle est un échange">
        Une route appelée ou un message envoyé d’un module à l’autre.
      </Bit>
    </>
  );
}

const KEYS: [string[], string][] = [
  [[IS_MAC ? '⌘' : 'Ctrl', 'K'], 'Rechercher'],
  [['1', 'à', String(TABS.length)], 'Changer d’écran'],
  [['c'], 'Commenter : un clic, ou un cadre'],
  [['r'], 'Lancer la revue guidée'],
  [['v'], 'Relief ou vue du dessus'],
  [['1', '2', '3'], 'En revue, donner son avis'],
  [['←', '→'], 'En revue, changer de point'],
  [['t'], 'Thème clair ou sombre'],
  [['Échap'], 'Fermer'],
  [['?'], 'Ouvrir cette aide'],
];

const MAP = [
  ['Bloc', 'un module. Cliquez pour sa fiche et ses classes.'],
  [
    'Hauteur d’un bloc',
    'ses lignes de code. Les plus gros modules sont au fond de leur plateau, pour ne pas cacher les autres.',
  ],
  ['Plateau', 'un système. Cliquez pour les classes de tous ses modules.'],
  ['Rue au sol', 'un module utilise le code d’un autre.'],
  ['Passerelle', 'route appelée ou message envoyé.'],
  ['Anneau sur un bloc', 'cycle entre packages.'],
];

export function Help() {
  const close = () => {
    ui.help = false;
    repaint();
  };

  return (
    <Modal class="aide" label="Aide et raccourcis" onClose={close}>
      <div class="entre">
        <h1>Aide et raccourcis</h1>
        <button class="fant" onClick={close} aria-label="Fermer">
          <Icon name="close" />
        </button>
      </div>
      <div class="cols">
        <Shortcuts />
        <MapHelp />
      </div>
      <Vocabulary />
    </Modal>
  );
}

function Shortcuts() {
  return (
    <section>
      <h2>Au clavier</h2>
      {KEYS.map(([keys, text]) => (
        <div key={text} class="touche">
          <span>{keys.map((key) => (key === 'à' ? ' à ' : <kbd>{key}</kbd>))}</span>
          {text}
        </div>
      ))}
      <p class="soft">{`Dans la carte : glisser pour se déplacer, molette ou double clic pour zoomer, flèches, + et − au clavier. Dans un diagramme, ${IS_MAC ? '⌘' : 'Ctrl'} + molette ; ceux de Modules prennent la molette dès qu’on y clique.`}</p>
    </section>
  );
}

function ChangesHelp() {
  return (
    <>
      <h2>La carte des changements</h2>
      <p>
        <Statistic of="ajouté" /> <Statistic of="retiré" /> <Statistic of="modifié" />
      </p>
      <p>
        Seul ce qui change est montré. Un module gris en pointillés ne change pas : il est au bout d’un lien
        qui change. « ! » : un point à examiner en parle.
      </p>
      <p>
        <b>Classes</b>
        {
          ' : le même changement en diagramme de classes. Chaque propriété, méthode et relation porte sa couleur ; ce qui n’a pas bougé est seulement compté.'
        }
      </p>
    </>
  );
}

function UseCasesHelp() {
  return (
    <>
      <h2>Les cas d’usage</h2>
      <p>
        Tout part des points d’entrée : les écrans du routeur (Angular, React), les routes et les messages des
        API, les commandes d’un terminal ou de VS Code. Un programme sans commande reconnue est montré depuis
        son point d’entrée.
      </p>
      <p>
        <b>Un écran</b>
        {
          ' : à gauche ce que l’utilisateur fait et voit, au milieu l’écran, puis ce que l’application partage (Global) et ce qui est appelé dehors (Externe). Un clic garde allumé tout ce qui est relié. Trait plein : une action qui part. Pointillés : une donnée qui arrive. Toutes les actions et toutes les données sont là, même celles qu’une condition peut cacher.'
        }
      </p>
      <p>
        <b>Une séquence</b>
        {
          ' : ce qui se passe quand une route est appelée, un message reçu ou une action faite, dans l’ordre.'
        }{' '}
        Seuls les appels d’une classe à une autre sont montrés : le travail interne d’une classe ne l’est pas.
        La flèche pointillée marque le retour de l’appel, avec ce qu’il rend s’il rend quelque chose ; « async
        » : la réponse arrive plus tard.
      </p>
      <p>
        <b>+ 3</b>
        {' : trois appels repliés, un clic les montre. '}
        <b>Côte à côte</b>
        {' : survoler une flèche la retrouve de l’autre côté.'}
      </p>
    </>
  );
}

function SeveritiesHelp() {
  return (
    <>
      <h2>Les gravités</h2>
      {[
        ['critique', 'casse quelque chose à la fusion'],
        ['haute', 'enfreint une règle du dépôt'],
        ['moyenne', 'mérite une question'],
      ].map(([text, otherText]) => (
        <p key={text} class="gravite">
          <span class="mal">
            <Icon name={text as IconName} />
          </span>
          <b>{capital(text)}</b>
          {` ${otherText}`}
        </p>
      ))}
    </>
  );
}

function MapHelp() {
  return (
    <section>
      {REVIEW ? <ChangesHelp /> : null}
      <UseCasesHelp />
      <h2>{REVIEW ? 'La carte du dépôt' : 'Lire la carte'}</h2>
      {MAP.map(([first, second]) => (
        <p key={first}>
          <b>{`${first} : `}</b>
          {second}
        </p>
      ))}
      <SeveritiesHelp />
    </section>
  );
}

function Vocabulary() {
  return (
    <details>
      <summary>Le vocabulaire</summary>
      <dl class="faits">
        {Object.values(GLOSSARY).map(([first, second]) => (
          <>
            <dt>{first}</dt>
            <dd>{second}</dd>
          </>
        ))}
      </dl>
    </details>
  );
}
