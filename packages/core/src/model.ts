/** Modèle de faits partagé par toutes les analyses. Aucune dépendance à tree-sitter ici. */

import type { PatternName } from './patterns/catalog.ts';
import type { RuleId } from './review/rules.ts';

export type Language = 'typescript' | 'rust' | 'java';

export interface SourceLocation {
  file: string;
  line: number;
}

/**
 * Chaîne partiellement évaluée. Les constantes pouvant vivre dans un autre fichier,
 * l'extraction garde des références, résolues plus tard par `Index.str`.
 */
export type TextPart =
  | { literal: string }
  | {
      reference: string;
      fallback?: PartialText;
      /** Arguments, quand la référence est un appel. */ argumentList?: PartialText[];
    };
export type PartialText = TextPart[];

export interface Argument {
  text: string;
  string?: PartialText;
  /** Propriétés d'un objet littéral TS ou d'une annotation Java. */
  properties?: Record<string, Argument>;
  /** Éléments d'un tableau littéral. */
  items?: Argument[];
  /** Texte que rend une fonction écrite ici : `(id) => `/orders/${id}``. */
  gives?: PartialText;
  start: number;
  end: number;
  /** Empreinte d'un gestionnaire écrit sur place (`router.get('/x', () => …)`). */
  code?: string;
}

export interface Call {
  name: string;
  /** Texte du receveur, sans blancs superflus (`this.repo`, `self.inner.lock()`, `Foo`). */
  receiver?: string;
  argumentList: Argument[];
  line: number;
  start: number;
  end: number;
  /** `new X()` ou littéral de struct Rust : `name` est alors le type. */
  isNew?: boolean;
}

export interface Annotation {
  name: string;
  argumentList: Argument[];
  properties: Record<string, Argument>;
  text: string;
}

export interface Parameter {
  name: string;
  type: string;
  annotations: Annotation[];
}

export interface Local {
  text: string;
  /** Type écrit dans la déclaration. */
  type?: string;
  string?: PartialText;
  start: number;
  end: number;
}

/**
 * Partie d'un corps qui ne s'exécute pas toujours, ou pas une seule fois. Les branches d'un même `if` partagent `group`.
 * `label` d'un « sinon » : vide.
 */
export interface Flow {
  kind: 'si' | 'boucle' | 'erreur';
  group: number;
  label: string;
  line?: number;
  start: number;
  end: number;
}

/** Début et fin dans le source, le temps de calculer les empreintes. */
export type Span = [number, number];

/**
 * `code`, sur les déclarations ci-dessous : empreinte du code sans commentaires ni mise en forme.
 * Deux versions de même empreinte se comportent pareil.
 */
export type Visibility = 'public' | 'protected' | 'package' | 'private';

export interface Callable {
  name: string;
  kind: 'method' | 'constructor' | 'function' | 'module';
  parameters: Parameter[];
  returnType?: string;
  isAsync?: boolean;
  annotations: Annotation[];
  visibility: Visibility;
  isStatic: boolean;
  isAbstract: boolean;
  line: number;
  endLine: number;
  body: string;
  /** Texte rendu, quand la fonction ne fait qu'assembler une adresse. */
  gives?: PartialText;
  calls: Call[];
  loops: { over: string; variables: string[] }[];
  flows: Flow[];
  locals: Record<string, Local>;
  /** Fonctions écrites à l'intérieur : `read` pour une fonction locale, `commands.open` pour celle d'un objet. TypeScript seulement. */
  closures?: Record<string, { parameters: string[]; line: number; start: number; end: number }>;
  assigns: { field: string; value: string; start: number; end: number }[];
  /** Identifiants commençant par une majuscule : candidats à la résolution de type. */
  references: string[];
  code?: string;
  span?: Span;
}

export interface Field {
  name: string;
  type: string;
  visibility: Visibility;
  isStatic: boolean;
  readonly: boolean;
  annotations: Annotation[];
  line: number;
  value?: PartialText;
  initializer?: string;
  endLine?: number;
  code?: string;
  span?: Span;
}

export type TypeKind = 'class' | 'interface' | 'enum' | 'struct' | 'trait' | 'record' | 'alias';

/** Un geste écrit dans le JSX. `child` : le composant enfant qui l'émet ; `does` : les appels d'une fonction écrite sur place. */
export interface MarkupAction {
  label: string;
  event: string;
  code: string;
  line: number;
  property?: string;
  /** Prop qui porte le texte du bouton. */ value?: string;
  to?: PartialText;
  child?: string;
  given?: Record<string, string>;
  does?: Callable;
}
export interface Markup {
  actions: MarkupAction[];
  shows: { code: string; line: number }[];
  children: string[];
}

export interface TypeDeclaration {
  id: string;
  name: string;
  kind: TypeKind;
  lang: Language;
  file: string;
  line: number;
  endLine: number;
  project: string;
  module: string;
  isAbstract: boolean;
  isExported: boolean;
  extends: string[];
  implements: string[];
  /** Paramètres génériques → bornes (`T: Strategy`). */
  typeParameters: Record<string, string>;
  annotations: Annotation[];
  fields: Field[];
  methods: Callable[];
  variants: string[];
  /** Attributs posés sur une valeur : `#[command(name = "add")]`. Rust seulement. */
  variantAnnotations?: Record<string, Annotation[]>;
  /** Composant React : ce que montre son JSX. */
  markup?: Markup;
  /** Empreinte de ce qui n'est pas dans ses méthodes. */
  code?: string;
  span?: Span;
}

export interface Import {
  source: string;
  /** Nom importé, `*` pour un espace de noms / wildcard, `default`. */
  name: string;
  local: string;
}

export interface RustImplementation {
  type: string;
  trait?: string;
  typeParameters: Record<string, string>;
  methods: Callable[];
}

export interface FileFacts {
  path: string;
  lang: Language;
  project: string;
  module: string;
  packageName?: string;
  imports: Import[];
  reexports: Import[];
  types: TypeDeclaration[];
  functions: Callable[];
  /** Code exécuté au chargement du module, hors fonctions et types. */
  top: Callable;
  statics: Field[];
  constants: Record<string, PartialText>;
  /** Tables de routes d'une application, par nom. */
  routes?: Record<string, Argument>;
  /** Objets et tables écrits au premier niveau (TypeScript), avec le type annoncé. */
  objects?: Record<string, { type: string; value: Argument; line: number }>;
  implementations: RustImplementation[];
  lines: number;
  /** Empreinte du code hors types, fonctions, constantes et imports. */
  code?: string;
  /** Du code s'exécute au premier niveau : un appel, un `export default` calculé, une macro. */
  runsAtTop?: boolean;
  hasSyntaxErrors: boolean;
}

export type BuildSystem = 'maven' | 'gradle' | 'cargo' | 'npm' | 'nx' | 'angular' | 'aucun';

/** Module de build : artefact Maven, sous-projet Gradle, crate, paquet npm ou projet Nx. */
export interface Project {
  /** Chemin relatif à la racine analysée ; `.` pour la racine. */
  id: string;
  name: string;
  /** Phrase écrite par l'équipe dans le manifeste. */
  description?: string;
  manifest: string;
  build: BuildSystem;
  /** Le module est aussi (ou seulement) déclaré à Nx. */
  nx: boolean;
  /** Module englobant : agrégateur qui le déclare, sinon ancêtre le plus proche sur disque. */
  parent?: string;
  /** Mécanisme qui rattache le module à son parent (`<modules>`, `workspaces`…). */
  declaredBy?: string;
  /** Regroupe d'autres modules sans contenir de code. */
  aggregator: boolean;
  /** `groupId:artifactId`, chemin Gradle `:a:b`, nom de crate ou de paquet. */
  coords: string;
  tags: string[];
  /** Noms réseau connus : service docker-compose, spring.application.name… */
  aliases: string[];
  config: Record<string, string>;
  langs: Language[];
  files: number;
  lines: number;
  types: number;
}

/** Référence d'un module à un autre, déclarée dans les manifestes et/ou observée dans le code. */
export interface ModuleReference {
  from: string;
  to: string;
  /** Vide si la référence est seulement observée dans le code. */
  declared: { via: string; scope: string; file: string }[];
  /** Nombre de liens de type ou d'import réellement constatés. */
  uses: number;
  status:
    | 'utilisée'
    | 'inférée'
    | 'transitive'
    | 'non déclarée'
    | 'déclarée non utilisée'
    | 'structurelle'
    | 'test/outillage';
}

export interface BoundaryViolation {
  from: string;
  to: string;
  message: string;
}

export type EdgeKind = 'extends' | 'implements' | 'creates' | 'holds' | 'uses';

export interface TypeEdge {
  from: string;
  to: string;
  kind: EdgeKind;
}

export type Confidence = 'haute' | 'moyenne' | 'faible';

export interface InterfacePoint {
  /** Identité stable d'une ref git à l'autre (sans numéro de ligne). */
  key: string;
  kind: 'http' | 'message' | 'grpc';
  role: 'server' | 'client' | 'publish' | 'subscribe';
  project: string;
  tech: string;
  /** `GET /orders/{}`, `orders.created`, `orders.OrderService`. */
  label: string;
  method?: string;
  path?: string;
  channel?: string;
  exchange?: string;
  /** Nom d'hôte et identifiants (variable d'env, propriété) aidant à retrouver le projet cible. */
  hints: string[];
  host?: string;
  resolved: boolean;
  handler: string;
  loc: SourceLocation;
  request?: string;
  response?: string;
  /** Champs aplatis du contrat : `response.items[].sku` → `String`. */
  shape: Record<string, string>;
}

export interface ProjectLink {
  from: string;
  to: string;
  kind: 'http' | 'message' | 'grpc' | 'library';
  label: string;
  tech: string;
  confidence: Confidence;
  evidence: SourceLocation[];
  /** Pour les messages : canal intermédiaire. */
  channel?: string;
  /** Clé du point d'interface fournisseur. */
  target?: string;
}

export interface PatternRole {
  role: string;
  /** Id de type interne, ou absent pour une fonction / un type externe. */
  typeId?: string;
  projectId?: string;
  name: string;
  loc: SourceLocation;
}

export interface LayerViolation {
  from: string;
  to: string;
  fromLayer: string;
  toLayer: string;
  message: string;
  locs: SourceLocation[];
}

export interface PatternInstance {
  key: string;
  pattern: PatternName;
  variant?: string;
  project: string;
  /** Participant principal. */
  subject: string;
  score: number;
  confidence: Confidence;
  roles: PatternRole[];
  evidence: string[];
  /** Ce qui manque pour en être sûr. Présent : c'est une piste, pas un pattern reconnu. */
  missing?: string[];
  /** Qui parle à qui, par nom de rôle, quand les participants ne sont pas tous des classes. */
  relations?: { from: string; to: string; kind: 'utilise' | 'réalise' | 'contient' }[];
  /** Mode d'emploi contextualisé. */
  usage: string[];
  usageSites: (SourceLocation & { what: string })[];
  /** Styles en couches : de la plus haute (dépendante) à la plus stable. */
  layers?: { name: string; packages: string[]; files: number }[];
  layerEdges?: { from: string; to: string; count: number; forbidden: boolean }[];
  violations?: LayerViolation[];
}

export interface TypeMetrics {
  fanIn: number;
  fanOut: number;
  methods: number;
  lines: number;
}

export interface ModuleInfo {
  id: string;
  project: string;
  name: string;
  types: number;
  files: number;
  afferent: number;
  efferent: number;
  instability: number;
  abstractness: number;
}

export interface Edge {
  from: string;
  to: string;
  weight: number;
}

/** Instantané complet d'une arborescence (disque ou ref git). */
export interface Snapshot {
  label: string;
  root: string;
  projects: Project[];
  refs: ModuleReference[];
  boundaryViolations: BoundaryViolation[];
  files: FileFacts[];
  types: TypeDeclaration[];
  typeEdges: TypeEdge[];
  metrics: Record<string, TypeMetrics>;
  modules: ModuleInfo[];
  moduleEdges: Edge[];
  interfaces: InterfacePoint[];
  links: ProjectLink[];
  moduleCycles: string[][];
  projectCycles: string[][];
  patterns: PatternInstance[];
  sequences: Sequence[];
  screens: Screen[];
  components: Component[];
  warnings: string[];
}

/** Un participant d'une séquence : une classe, un fichier de fonctions, celui qui appelle, ou l'extérieur. */
export interface Lane {
  id: string;
  name: string;
  kind: 'acteur' | 'classe' | 'fichier' | 'dehors';
  project?: string;
  /** Id du type, pour une classe. */
  type?: string;
  /** Interface par laquelle on l'appelle. */
  via?: string;
  /** Interface sans implémentation unique : on s'y arrête. */
  open?: boolean;
  file?: string;
}
export interface SequenceCall {
  to: string;
  name: string;
  /** Ce qu'on lit sur la flèche. */
  text: string;
  sig: string;
  /** La donnée rendue, sans son enveloppe : `Order` pour `Promise<Order>`. */
  ret?: string;
  /** Le résultat arrive plus tard. */
  async?: boolean;
  /** Empreinte de la méthode et du code interne qu'elle utilise. */
  code: string;
  /** Empreinte de la méthode seule, et où elle est déclarée. */
  own?: string;
  decl?: string;
  /** Où l'appel est écrit, puis où la méthode est écrite. */
  at: SourceLocation;
  def?: SourceLocation;
  body: SequenceNode[];
  /** La suite : séquence de la route appelée, ou écran ouvert. */
  next?: string;
}
export interface SequenceFrame {
  frame: Flow['kind'];
  parts: { label: string; body: SequenceNode[] }[];
}
export type SequenceNode = SequenceCall | SequenceFrame;
/** Ce qui se passe quand une route est appelée, un message reçu, une commande lancée, ou quand l'utilisateur agit. */
export interface Sequence {
  key: string;
  label: string;
  kind: 'http' | 'message' | 'action' | 'commande';
  tech: string;
  project: string;
  lanes: Lane[];
  from: string;
  call: SequenceCall;
  /** Trop longue : la suite n'est pas montrée. */
  cut?: boolean;
}

/**
 * Un élément de la carte d'un écran, quel que soit le framework :
 * `agit` et `voit`, du côté de l'utilisateur ; `dedans`, l'état et la logique de l'écran ;
 * `global`, ce que l'application partage ; `écran`, où l'on va ; `externe`, ce qui est appelé dehors.
 */
export interface ScreenNode {
  id: string;
  side: 'agit' | 'voit' | 'dedans' | 'global' | 'écran' | 'externe';
  name: string;
  /** Sa nature, dans les mots du framework : `computed`, `signal`, `SignalStore`… */
  note?: string;
  /** Composant enfant où il se trouve. */
  within?: string;
  /** Texte qui change quand son fonctionnement change. */
  code: string;
  /** Méthodes et données utilisées par cet écran, chacune avec son empreinte. */
  parts?: Record<string, string>;
  /** Ce qu'on montre d'une donnée : `titre`, `items`… */
  shows?: string[];
  /** Le membre de l'écran que cette donnée affichée reprend. */
  of?: string;
  at?: SourceLocation;
  type?: string;
  /** Écran ouvert, ou séquence de la route appelée. */
  next?: string;
}
/** `action` : ce qui part de l'utilisateur. `donnée` : ce qui arrive jusqu'à lui. */
export interface ScreenEdge {
  from: string;
  to: string;
  kind: 'action' | 'donnée';
}
/** Une action, ou une chose affichée, et tout ce à quoi elle est reliée. */
export interface ScreenUse {
  node: string;
  edges: string[];
  sequence?: Sequence;
}
export interface Screen {
  key: string;
  app: string;
  path: string;
  title: string;
  tech: string;
  project: string;
  /** Id du composant. */
  type: string;
  at: SourceLocation;
  nodes: ScreenNode[];
  edges: ScreenEdge[];
  uses: ScreenUse[];
  /** Écrans qu'on peut ouvrir depuis celui-ci. */
  opens: string[];
}
/** Ce qu'un composant va chercher hors de ses entrées : un service, un magasin, un contexte, le serveur. */
export interface Outside {
  name: string;
  /** Sa nature : `service`, `magasin`, `contexte`, `données du serveur`… */
  note: string;
  /** Id de la classe, si elle est dans le dépôt. */
  type?: string;
}
/** Ce qui entre dans un composant, ce qui en sort, et ce qu'il garde pour lui. */
export interface ComponentPorts {
  inputs: string[];
  outputs: string[];
  state: string[];
}
/**
 * Un composant d'une application front. `dumb` : il ne connaît que ses entrées et ses sorties.
 * `container` : il touche au reste du système.
 */
export interface Component extends ComponentPorts {
  id: string;
  name: string;
  project: string;
  kind: 'container' | 'dumb';
  at: SourceLocation;
  outside: Outside[];
  /** Composants posés dans son gabarit. */
  children: string[];
  /** Composants qu'il ouvre par du code, comme une fenêtre. */
  opens: string[];
}
export const edgeId = (edge: Pick<ScreenEdge, 'from' | 'to'>): string => `${edge.from}>${edge.to}`;

export type Severity = 'critique' | 'haute' | 'moyenne' | 'faible' | 'info';
export const SEVERITIES: Severity[] = ['critique', 'haute', 'moyenne', 'faible', 'info'];

export interface DecisionOption {
  name: string;
  pros: string[];
  cons: string[];
}

export interface Finding {
  rule: RuleId;
  severity: Severity;
  title: string;
  detail: string;
  locs: SourceLocation[];
  recommendation: string;
  decision?: { question: string; options: DecisionOption[] };
}
