// Atelier Mermaid : partir d'un diagramme du dépôt, d'un fichier ou d'une page blanche.
import { useRef, useState } from 'preact/hooks';
import { copy, toast } from '../lib/actions.ts';
import { Ico } from '../lib/icons.tsx';
import { Term } from '../lib/pop.tsx';
import { n } from '../lib/text.ts';
import { packagesOf, typesOf } from './classes.ts';
import { V } from './data.ts';
import { code } from './map.ts';
import { sourceOf } from './modules.tsx';
import { Diagram, Page, type DiagramResult, type Kids } from './parts.tsx';
import { ui } from './state.ts';

const TYPING_DELAY = 400;

const MERMAID_FENCE = /^[ \t]*```\s*mermaid[^\n]*\n([\s\S]*?)^[ \t]*```/m;
const ERROR_LINE = /line (\d+)/i;

const rows = (id: string) => typesOf(id);

const all: [string, () => string][] = [
  ['Modules du dépôt', () => V.diagrams.carte],
  ...(V.diagrams.sequence
    ? [['Séquence des échanges', () => V.diagrams.sequence!] as [string, () => string]]
    : []),
  ...V.systems
    .filter((s) => s.modules.length > 1 && s.modules.flatMap(rows).length > 1)
    .map((s): [string, () => string] => [
      `Classes du système ${s.name}`,
      () => sourceOf(s.modules.flatMap(rows), { byModule: true }).source,
    ]),
  ...code
    .filter((p) => p.types > 1)
    .map((p): [string, () => string] => [`Classes de ${p.name}`, () => sourceOf(rows(p.id)).source]),
  ...V.projects
    .filter((p) => p.diagram && packagesOf(p.id).length > 1)
    .map((p): [string, () => string] => [`Packages de ${p.name}`, () => p.diagram!]),
  ...V.patterns.map((p): [string, () => string] => [`${p.pattern} : ${p.subject}`, () => p.diagram]),
];

/** Le texte Mermaid, et le dessin qui le suit avec un peu de retard. */
function useSource() {
  const [from] = useState(() => {
    const d = ui.draft;

    ui.draft = undefined;

    return d;
  });

  const [text, setText] = useState(() => from?.source ?? all[0][1]());
  const [source, setSrc] = useState(text);
  const [result, setResult] = useState<DiagramResult>({});
  const timer = useRef<ReturnType<typeof setTimeout>>();

  // Oublier l'erreur d'avant : un diagramme caché ne se dessine jamais.
  const show = (s: string) => {
    if (s !== source) setResult({});
    setSrc(s);
  };

  const type = (s: string) => {
    setText(s);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => show(s), TYPING_DELAY);
  };

  const put = (s: string) => {
    clearTimeout(timer.current);
    setText(s);
    show(s);
  };

  return { from, text, src: source, result, setResult, type, put };
}

function copySvg(svg: SVGSVGElement): void {
  const c = svg.cloneNode(true) as SVGSVGElement;

  c.style.transform = '';
  void copy(new XMLSerializer().serializeToString(c), 'SVG copié');
}

/** Un fichier déposé sur l'atelier s'importe. */
function DropZone({ take, children }: { take: (f?: File) => Promise<void>; children: Kids }) {
  const [over, setOver] = useState(false);

  return (
    <div
      class={`cols atelier${over ? ' depot' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void take(e.dataTransfer?.files[0]);
      }}
    >
      {children}
    </div>
  );
}

export function Workshop() {
  const { from, text, src, result, setResult, type, put } = useSource();

  const take = async (f?: File) => {
    if (!f) return;
    const s = await f.text();

    put(MERMAID_FENCE.exec(s)?.[1] ?? s);
    toast(`${f.name} importé`);
  };

  const blank = !src.trim();
  const error = blank ? undefined : result.error;
  const line = error && ERROR_LINE.exec(error.message)?.[1];
  const svg = blank ? undefined : result.svg;

  return (
    <Page title="Diagrammes" lead={<WorkshopLead />}>
      <Sources put={put} from={from} take={take} />
      <DropZone take={take}>
        <Editor text={text} type={type} error={error} line={line} />
        <Result
          svg={svg}
          result={result}
          copySvg={() => copySvg(svg!)}
          text={text}
          blank={blank}
          error={error}
          source={src}
          setResult={setResult}
        />
      </DropZone>
      <p class="soft">
        {'Pour savoir si le code suit un schéma cible : '}
        <code>archlens import cible.mmd</code>
      </p>
    </Page>
  );
}

function WorkshopLead() {
  return (
    <>
      {'Écrivez ou importez du '}
      <Term of="mermaid">Mermaid</Term>
      {', le dessin suit pendant que vous tapez.'}
    </>
  );
}

function DepotDiagrams() {
  return (
    <>
      {all.map(([l], i) => (
        <option key={i} value={i}>
          {l}
        </option>
      ))}
    </>
  );
}

function Sources({
  put,
  from,
  take,
}: {
  put: (s: string) => void;
  from: { name: string; source: string } | undefined;
  take: (f?: File) => Promise<void>;
}) {
  return (
    <div class="puces outils">
      <select
        aria-label="Partir d’un diagramme du dépôt"
        onChange={(e) => {
          const i = e.currentTarget.value;

          if (i) put(all[Number(i)][1]());
        }}
      >
        {from ? <option value="">{from.name}</option> : null}
        <DepotDiagrams />
      </select>
      <label class="btn" for="fichier">
        Importer un fichier
      </label>
      <input
        class="cache"
        id="fichier"
        type="file"
        accept=".mmd,.mermaid,.md,.txt"
        onChange={(e) => {
          void take(e.currentTarget.files?.[0]);
          e.currentTarget.value = '';
        }}
      />
    </div>
  );
}

interface EditorProps {
  text: string;
  type: (s: string) => void;
  error: Error | undefined;
  line: string | undefined;
}

function Editor({ text, type, error, line }: EditorProps) {
  return (
    <section>
      <label class="gras" for="code-mermaid">
        Code Mermaid
      </label>
      <textarea
        id="code-mermaid"
        spellcheck={false}
        value={text}
        onInput={(e) => type(e.currentTarget.value)}
      />
      <p class="mal erreur" role="alert">
        {error ? (
          <>
            <Ico name="critique" />
            <span>{`${line ? `Ligne ${line} : ` : ''}archlens ne comprend pas ce passage. Exemple de lien : client --> serveur`}</span>
          </>
        ) : null}
      </p>
    </section>
  );
}

interface ResultProps {
  svg: SVGSVGElement | undefined;
  result: DiagramResult;
  copySvg: () => void;
  text: string;
  blank: boolean;
  error: Error | undefined;
  source: string;
  setResult: (value: DiagramResult) => void;
}

function Result({ svg, result, copySvg, text, blank, error, source: src, setResult }: ResultProps) {
  return (
    <section class="pan">
      <div class="entre">
        <span class="soft grow">
          {svg && result.nodes ? `${n(result.nodes, 'bloc')}, ${n(result.edges!, 'lien')}` : ''}
        </span>
        <button class="btn" disabled={!svg} onClick={copySvg}>
          Copier en SVG
        </button>
        <button class="cta petit" onClick={() => copy(text, 'Mermaid copié')}>
          Copier le Mermaid
        </button>
      </div>
      {blank ? (
        <div class="attente">
          <h2>Page blanche</h2>
          <p class="soft">
            Collez du Mermaid à gauche, importez un fichier ou partez d’un des diagrammes du dépôt.
          </p>
        </div>
      ) : (
        <>
          {error ? (
            <div class="attente">
              <h2>Le dessin attend une correction</h2>
              <p class="soft">Dès que la ligne signalée est juste, le diagramme revient.</p>
            </div>
          ) : null}
          <div class="toile" hidden={!!error}>
            <Diagram source={src} name="diagramme" max={620} onresult={setResult} />
          </div>
        </>
      )}
    </section>
  );
}
