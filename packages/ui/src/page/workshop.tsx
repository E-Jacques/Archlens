// Atelier Mermaid : partir d'un diagramme du dépôt, d'un fichier ou d'une page blanche.
import { useRef, useState } from 'preact/hooks';
import { copy, toast } from '../lib/actions.ts';
import { Icon } from '../lib/icons.tsx';
import { Term } from '../lib/pop.tsx';
import { counted } from '../lib/text.ts';
import { packagesOf, typesOf } from './classes.ts';
import { VIEW } from './data.ts';
import { code } from './map.ts';
import { sourceOf } from './modules.tsx';
import { Diagram, Page, type DiagramResult, type Children } from './parts.tsx';
import { ui } from './state.ts';

const TYPING_DELAY = 400;

const MERMAID_FENCE = /^[ \t]*```\s*mermaid[^\n]*\n([\s\S]*?)^[ \t]*```/m;
const ERROR_LINE = /line (\d+)/i;

const rows = (id: string) => typesOf(id);

const all: [string, () => string][] = [
  ['Modules du dépôt', () => VIEW.diagrams.carte],
  ...(VIEW.diagrams.sequence
    ? [['Séquence des échanges', () => VIEW.diagrams.sequence!] as [string, () => string]]
    : []),
  ...VIEW.systems
    .filter((system) => system.modules.length > 1 && system.modules.flatMap(rows).length > 1)
    .map((system): [string, () => string] => [
      `Classes du système ${system.name}`,
      () => sourceOf(system.modules.flatMap(rows), { byModule: true }).source,
    ]),
  ...code
    .filter((project) => project.types > 1)
    .map((project): [string, () => string] => [
      `Classes de ${project.name}`,
      () => sourceOf(rows(project.id)).source,
    ]),
  ...VIEW.projects
    .filter((project) => project.diagram && packagesOf(project.id).length > 1)
    .map((project): [string, () => string] => [`Packages de ${project.name}`, () => project.diagram!]),
  ...VIEW.patterns.map((project): [string, () => string] => [
    `${project.pattern} : ${project.subject}`,
    () => project.diagram,
  ]),
];

/** Le texte Mermaid, et le dessin qui le suit avec un peu de retard. */
function useSource() {
  const [from] = useState(() => {
    const draft = ui.draft;

    ui.draft = undefined;

    return draft;
  });

  const [text, setText] = useState(() => from?.source ?? all[0][1]());
  const [source, setSource] = useState(text);
  const [result, setResult] = useState<DiagramResult>({});
  const timer = useRef<ReturnType<typeof setTimeout>>();

  // Oublier l'erreur d'avant : un diagramme caché ne se dessine jamais.
  const show = (text: string) => {
    if (text !== source) setResult({});
    setSource(text);
  };

  const type = (text: string) => {
    setText(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => show(text), TYPING_DELAY);
  };

  const put = (text: string) => {
    clearTimeout(timer.current);
    setText(text);
    show(text);
  };

  return { from, text, src: source, result, setResult, type, put };
}

function copySvg(svg: SVGSVGElement): void {
  const element = svg.cloneNode(true) as SVGSVGElement;

  element.style.transform = '';
  void copy(new XMLSerializer().serializeToString(element), 'SVG copié');
}

/** Un fichier déposé sur l'atelier s'importe. */
function DropZone({ take, children }: { take: (file?: File) => Promise<void>; children: Children }) {
  const [over, setOver] = useState(false);

  return (
    <div
      class={`cols atelier${over ? ' depot' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        void take(event.dataTransfer?.files[0]);
      }}
    >
      {children}
    </div>
  );
}

export function Workshop() {
  const { from, text, src: source, result, setResult, type, put } = useSource();

  const take = async (file?: File) => {
    if (!file) return;
    const text = await file.text();

    put(MERMAID_FENCE.exec(text)?.[1] ?? text);
    toast(`${file.name} importé`);
  };

  const blank = !source.trim();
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
          source={source}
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
      {all.map(([label], index) => (
        <option key={index} value={index}>
          {label}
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
  put: (text: string) => void;
  from: { name: string; source: string } | undefined;
  take: (file?: File) => Promise<void>;
}) {
  return (
    <div class="puces outils">
      <select
        aria-label="Partir d’un diagramme du dépôt"
        onChange={(event) => {
          const name = event.currentTarget.value;

          if (name) put(all[Number(name)][1]());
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
        onChange={(event) => {
          void take(event.currentTarget.files?.[0]);
          event.currentTarget.value = '';
        }}
      />
    </div>
  );
}

interface EditorProps {
  text: string;
  type: (text: string) => void;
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
        onInput={(event) => type(event.currentTarget.value)}
      />
      <p class="mal erreur" role="alert">
        {error ? (
          <>
            <Icon name="critique" />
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

function Result({ svg, result, copySvg, text, blank, error, source, setResult }: ResultProps) {
  return (
    <section class="pan">
      <div class="entre">
        <span class="soft grow">
          {svg && result.nodes ? `${counted(result.nodes, 'bloc')}, ${counted(result.edges!, 'lien')}` : ''}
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
            <Diagram source={source} name="diagramme" max={620} onresult={setResult} />
          </div>
        </>
      )}
    </section>
  );
}
