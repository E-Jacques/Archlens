// Ce que chaque outil front doit savoir faire. Un framework est une combinaison de ces rôles : ils s'ajoutent, ils ne se multiplient pas.
import type { Index } from '../analysis/index.ts';
import type { Resolver, Target } from '../analysis/resolver.ts';
import type {
  Call,
  Field,
  Callable,
  ComponentPorts,
  Outside,
  SourceLocation,
  PartialText,
  TypeDeclaration,
} from '../model.ts';

export interface FrontContext {
  index: Index;
  resolver: Resolver;
  /** Contenu d'un gabarit, s'il est dans le dépôt. */
  html(path: string): string | undefined;
}

/** Une adresse de l'application et le composant qui l'affiche. */
export interface Route {
  /** Table d'où part l'application, et chemin complet : `/orders/:id`. */
  app: string;
  path: string;
  title?: string;
  view: TypeDeclaration;
  at: SourceLocation;
  /** Ce qui s'exécute avant d'entrer : gardes. */
  before: Target[];
  /** Données que la route charge, par nom d'entrée du composant. */
  feeds: { name: string; does: Target }[];
}
export interface Routing {
  routes: Route[];
  /** Redirections : adresse → adresse. */ moves: Map<string, string>;
}
export interface RouterAdapter {
  tech: string;
  find(context: FrontContext): Routing;
  /** Adresses qu'un appel ouvre, telles qu'écrites. Rien si ce n'est pas une navigation. */
  opens(call: Call, at: Target, context: FrontContext): string[] | undefined;
}

/** Une expression du gabarit, récrite en code du composant : `items()` devient `this.items()`. */
export interface Action {
  label: string;
  event: string;
  code: string;
  at: SourceLocation;
  /** Adresse d'un lien. */ link?: string;
  /** Cette adresse, quand l'extraction l'a déjà lue. */ to?: PartialText;
  /** Les appels d'une fonction écrite sur place. */ does?: Callable;
  /** Nom de l'événement chez l'enfant, s'il diffère. */ emits?: string;
  /** Composant enfant qui émet cet événement : son bouton donne le libellé. */ from?: TypeDeclaration;
  /** Textes donnés à ce composant. */ given?: Record<string, string>;
  /** Champ qui porte le texte du bouton. */ value?: string;
}
/** Une lecture faite par le gabarit. */
export interface Show {
  code: string;
  at: SourceLocation;
}
export interface View {
  actions: Action[];
  shows: Show[];
  children: TypeDeclaration[];
}
export interface ViewAdapter {
  read(view: TypeDeclaration, context: FrontContext): View;
  /** Méthodes que le framework appelle quand l'écran s'ouvre. */ entering: RegExp;
}

/** Nature d'un membre. `service` mène à une autre classe ; `état` et `calcul` se montrent ; `valeur` se traverse. */
export interface Member {
  kind: 'état' | 'calcul' | 'chargement' | 'entrée' | 'service' | 'valeur' | 'rien';
  note: string;
}
export interface StateAdapter {
  /** Ce qu'il faut savoir du dépôt entier avant de juger un membre. */
  prepare?(context: FrontContext): void;
  member(field: Field): Member;
  /** Le membre que cet appel modifie : `this.query.set(…)` → `query`. */
  writes(call: Call): string | undefined;
  /** Cette méthode remplit-elle ce membre d'un magasin ? */
  fills(body: string, member: string): boolean;
  /** Une classe que toute l'application partage, à montrer en tant que telle. */
  shared(type: TypeDeclaration): string | undefined;
  /** Ce qu'elle fait d'elle-même à sa création. */
  wakes: RegExp;
  /** Ce qu'un composant reçoit, émet et garde. */
  ports(type: TypeDeclaration, context: FrontContext): ComponentPorts;
  /** Ce qu'il va chercher hors de ses entrées. `methods` : les siennes et celles dont il hérite. */
  outside(type: TypeDeclaration, methods: Target[], context: FrontContext): Outside[];
}
export interface Stack {
  router: RouterAdapter;
  view: ViewAdapter;
  state: StateAdapter;
}
