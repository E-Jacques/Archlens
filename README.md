# archlens

Comprendre et relire l'architecture d'un dépôt, sans lire tout le code. TypeScript, Rust et Java, dans un même dépôt si besoin.

Quand des agents écrivent le code, la revue porte surtout sur sa structure : qui dépend de qui, quels contrats changent, où les choses sont rangées. archlens extrait ces informations et les présente dans une page à parcourir.

## Démarrer

Node 22.18 ou plus récent, et git.

```sh
cd archlens
npm install
npm run build && npm link -w apps/cli     # installe la commande archlens
```

Puis, dans n'importe quel dépôt :

```sh
archlens
```

L'application s'ouvre dans le navigateur, servie par un petit serveur local. Il n'y a rien à configurer. On y trouve :

- **Ce qui change en ce moment** : la branche en cours comparée à la branche principale, travail non validé compris ; « Relire le code » refait l'analyse.
- **Deux branches à comparer**, locales ou distantes, sans les extraire.
- **GitHub et GitLab** : les pull requests ou merge requests du dépôt, ou d'un autre. Le jeton vient de l'environnement ou de l'outil de la forge ; sinon, on le colle dans la page, et il reste en mémoire.

| | Jeton trouvé dans | Droits du jeton |
|---|---|---|
| GitHub | `GH_TOKEN`, `GITHUB_TOKEN`, `gh auth login` | Contents et Pull requests en lecture ; Pull requests en écriture pour commenter |
| GitLab | `GITLAB_TOKEN`, `GITLAB_ACCESS_TOKEN`, `glab auth login` | `read_api` ; `api` pour commenter |

**GitLab auto-hébergé** (15.7 ou plus récent) : « Auto-hébergé… », puis son adresse, sous-dossier compris s'il y en a un. Il est ajouté de lui-même si le distant du dossier y mène et que son nom contient « gitlab », ou que `glab` le connaît. `GITLAB_HOST=https://git.acme.fr` le propose à chaque lancement, et `GITLAB_TOKEN` n'est alors envoyé qu'à lui. Si son certificat vient d'une autorité interne, indiquez-la avec `NODE_EXTRA_CA_CERTS`.

Le serveur n'écoute que cette machine et exige la clé contenue dans l'adresse affichée au terminal. Le code n'est ni exécuté ni envoyé ailleurs. `Ctrl C` l'arrête.

Hors d'un terminal (CI, script), `archlens` écrit une page HTML autonome, qui s'ouvre sans serveur ni réseau. `archlens -o revue.html` fait de même à la demande.

## La page

| Écran | Ce qu'on y trouve |
|---|---|
| Changements | Sur une branche : la carte des seuls éléments touchés, le verdict, les points à examiner, les fichiers à lire dans l'ordre |
| Classes | Sur une branche : le diagramme UML des seules classes touchées, avec membres et relations en vert, rouge ou bleu |
| Dépôt entier | Le dépôt en maquette, en relief ou vu du dessus |
| Modules | Systèmes, modules imbriqués, packages et classes ; qui utilise quoi ; l'architecture des classes |
| Échanges | Routes HTTP, messages, gRPC : qui fournit, qui consomme, avec quel contrat |
| Cas d'usage | À partir de chaque point d'entrée : les écrans d'une application Angular ou React et ce qui s'y passe ; pour chaque route et chaque message d'une API, et chaque commande d'un terminal, qui appelle qui, dans l'ordre |
| Composants | Dans une application Angular ou React : l'arbre des composants, et pour chacun ses entrées, ses sorties et ce qu'il touche. « Dumb » : seulement des entrées et des sorties. « Container » : relié au reste du système |
| Patterns | Ceux qui sont reconnus, comment s'en servir ici, la question à poser en revue |
| Diagrammes | Import et export Mermaid |

La carte des changements ne montre que ce que la branche touche : modules, classes, fonctions, routes, messages, et les liens entre eux.

- **Vert** : ajouté. **Rouge** : retiré. **Bleu** : modifié, c'est-à-dire que le fonctionnement change, même si la signature reste la même. Commentaires, mise en forme, imports, tests et documentation ne marquent rien ; ils sont listés à part.
- **Gris en pointillés** : un module inchangé, présent parce qu'un de ses liens change.
- Glisser, pincer, molette ou double clic pour se déplacer et zoomer. De loin, on voit les modules ; de près, les méthodes. Toucher un élément ouvre sa fiche.

**Classes** montre la même branche en diagramme de classes, module par module. Une classe ajoutée ou retirée est détaillée en entier ; une classe modifiée ne montre que ce qui bouge et compte le reste. Une relation qui change de nature (« contient » au lieu d'« utilise ») est en bleu. Une classe en pointillés n'a pas changé : une relation avec elle, si. Depuis la fiche d'un module, « Diagramme de ses classes touchées » n'affiche que les siennes.

**Cas d'usage** part des points d'entrée. Pour une application Angular ou React, ce sont les écrans de son routeur.

- **Tous les écrans** : une flèche veut dire « depuis cet écran, on peut aller à celui-là ». Un clic montre d'où l'on vient et où l'on va, un second ouvre l'écran.
- **Un écran** : à gauche ce que l'utilisateur fait (« Il agit ») et ce qui s'affiche (« Il voit »), au milieu l'écran, puis ce que l'application partage (« Global ») et ce qui est appelé dehors (« Externe »). Un clic garde allumé tout ce qui est relié, jusqu'au bout de la chaîne. Trait plein : une action qui part. Pointillés : une donnée qui arrive. Toutes les actions et toutes les données sont listées, sans tenir compte des conditions d'affichage. Sur une branche, « Ce qui change » les précède, et chaque bloc dit quelles méthodes changent. « Séquence » raconte le même chemin dans l'ordre ; si plusieurs actions passent par le bloc choisi, une liste permet de choisir.
- **Carte ou Séquence** : une action se lit aussi dans l'ordre, comme une route. D'un appel HTTP, on passe à la séquence de la route appelée, et de la route aux écrans qui l'appellent.
- Sur une branche, écrans, blocs et flèches portent les couleurs des changements.

Sans écran, ce sont les routes, les messages écoutés et les commandes : celles d'un terminal (`parseArgs`, `process.argv`, commander et yargs en TypeScript ; clap ou un `match` sur les arguments en Rust ; picocli et Spring Shell en Java) et celles de VS Code. Un programme dont aucune commande n'est reconnue est montré depuis son point d'entrée.

Une séquence montre ce qui se passe quand une route est appelée, un message reçu, une commande lancée ou une action faite, avec les participants encadrés par module.

- Seuls apparaissent les appels d'une classe à une autre et les fonctions exportées d'un autre fichier. Le travail interne (méthodes privées, accesseurs, bibliothèques) est masqué, mais les appels qu'il fait à d'autres classes restent. Conditions et boucles forment des cadres. Un appel vers une autre API termine la séquence.
- **Fusionné**, sur une branche : flèche verte pour un appel nouveau, rouge pour un appel retiré, bleue si la signature change. Un participant est bleu si une de ses méthodes utilisées ici fonctionne autrement, vert ou rouge si sa classe apparaît ou disparaît.
- **Côte à côte** : les deux versions, sans couleur. Survoler une flèche ou un participant le retrouve de l'autre côté, s'il y existe.
- Une longue séquence s'ouvre repliée, sauf sur le chemin des changements : `+ 3` montre trois appels de plus.
- La flèche en haut d'un participant ouvre le diagramme de classes centré sur lui.

Sur la carte du dépôt, un bloc est un module et un plateau est un système, c'est-à-dire des modules rangés ensemble. En relief, la hauteur d'un bloc suit ses lignes de code, et les plus gros sont au fond de leur plateau pour ne pas cacher les autres. Un clic sur l'un ou l'autre ouvre sa fiche, puis « Voir l'architecture des classes » mène à son diagramme de classes. Pour un système, les classes y sont encadrées par module. On choisit le niveau de détail (noms, propriétés, méthodes), et un clic sur une classe ouvre sa propre fiche.

- **Revue guidée** (touche `R`) : un point à la fois, avec votre avis (`1`, `2`, `3`). Elle se termine par un compte rendu à coller dans la pull request.
- **Recherche** (`Ctrl K` ou `⌘ K`) : une classe, une route, un module, un pattern.
- `1` à `7` changent d'écran, `V` bascule entre relief et vue du dessus, `T` change le thème, `?` ouvre l'aide.
- Les mots soulignés en pointillés s'expliquent au survol.

## Commenter

`C`, puis un clic sur un élément ou un cadre autour de plusieurs. Les remarques vont dans `.archlens/remarques/<branche>.json`, qu'un agent sait lire, ou sur la pull request ou merge request ouverte. Voir [docs/remarques.md](docs/remarques.md).

## Dans VS Code

`npm run vscode`, puis `code --install-extension apps/vscode/dist/archlens.vsix`. Voir [apps/vscode/](apps/vscode/README.md).

## Sur Android

Une app ouvre une pull request GitHub ou une merge request GitLab et montre son diff d'architecture, avec la même page. L'analyse se fait sur le téléphone, en lecture seule. Voir [apps/mobile/](apps/mobile/README.md).

## Ce qui est analysé

- **Modules** : Maven (y compris imbriqué), Gradle, Cargo, npm, pnpm, Nx (`project.json`, tags, dépendances implicites, frontières ESLint). Chaque classe est rattachée à son module. Les dépendances non déclarées ou inutiles sont signalées.
- **Échanges** : Spring, JAX-RS, Feign, Express, NestJS, serveur Node sans framework, fetch, axios, axum, actix, reqwest ; Kafka, RabbitMQ, NATS ; gRPC. Un appel est relié à la route qui le sert, même entre deux langages.
- **Patterns** : les 23 du GoF, et ceux de l'industrie (hexagonale, clean, couches, atomic design, Feature-Sliced Design, CQRS, event sourcing, DDD, repository, saga, outbox, BFF, etc.). En TypeScript, les variantes écrites en objets et les fonctions qui s'en servent comptent comme des classes. Un cas incertain est rangé dans « Pistes », avec ce qui manque pour en être sûr. Pour les styles d'architecture, les dépendances à contresens sont listées.
- **Changements** : routes retirées mais encore appelées, contrats modifiés, cycles, doublons, code mal rangé ou sans usage, nouvelles dépendances entre modules, paquets externes ajoutés ou changés de version (npm, Cargo), instructions des fichiers `.sql`, route qui perd sa garde, migration qui supprime des données.

## Commandes

```sh
archlens --port 4000 --no-open                             # l'application, sur un port choisi
archlens review --base main --head feature -o revue.html   # sans extraire les branches
archlens review --fail-on critique                         # en CI : code de sortie 1
archlens analyze -f json                                   # pour un agent ou un script
archlens explain NomDuType                                 # fiche d'un type
archlens export modules -o carte.mmd                       # Mermaid
archlens import cible.mmd                                  # écarts entre un schéma et le code
archlens review --decisions decisions/                     # une fiche YAML par arbitrage
archlens decide decisions/01-….yaml -o adr.md              # classement et ADR
```

`archlens --help` donne toutes les options. Le format suit l'extension : `.html`, `.md`, `.json`, `.mmd`.

## Règles du dépôt

Facultatif : `archlens.json` à la racine.

```json
{
  "exclude": ["**/generated/**"],
  "forbidden": [{ "from": "*domain*", "to": "*infra*", "reason": "le domaine ignore la technique" }],
  "reference": "docs/cible.mmd",
  "thresholds": { "methods": 25, "lines": 600, "fanOut": 20 }
}
```

## Limites

- L'analyse est statique. Une URL ou un topic construit à l'exécution peut rester « non résolu », et l'injection par réflexion n'est pas suivie.
- Une séquence suit les types écrits dans le code. Un appel dont le type n'est pas lisible (objet littéral, `any`, réflexion) n'apparaît pas ; une interface qui a plusieurs implémentations termine la séquence.
- Écrans : Angular et React. En React, sont suivis React Router (objets, JSX, `lazy`), TanStack Router (fichiers ou code), les hooks, TanStack Query, SWR, Zustand et `react-hook-form` ; les hooks maison sont suivis jusqu'à la requête. Ne le sont pas : l'état passé par `Context`, Redux, les routes de Next.js, les fichiers `.jsx`, et `react-query-auth`. En Angular, sont suivis les routes (`children`, `loadChildren`, `loadComponent`, gardes, résolveurs, `resources`), les gabarits, `signal`, `computed`, `linkedSignal`, `input`, `resource`, `httpResource`, `toSignal`, le SignalStore de NgRx, et `HttpClient` avec `subscribe` ou `firstValueFrom`. Ne le sont pas : les observables combinés, le Store NgRx classique, une adresse de navigation calculée à l'exécution.
- La reconnaissance des patterns repose sur des indices de structure et de nommage. Chaque fiche affiche ces indices et un niveau de confiance.
- Une garde posée autrement que par un décorateur ou une annotation (garde globale, middleware, appel dans le corps) n'est pas suivie. Le SQL écrit dans du code n'est pas lu comme une migration.
- Les fichiers `.js` ne sont pas analysés. GraphQL, WebSocket et Spring Cloud Stream ne sont pas détectés. Avec RabbitMQ en Java, une file reliée à un exchange n'est pas rapprochée de son émetteur.
- Un consommateur situé dans un autre dépôt n'est pas visible : un canal « sans abonné ici » peut être normal.

## Développer

```
packages/core     analyse, revue, patterns, Mermaid ; sans Node, tourne aussi dans une page
packages/node     disque, git local, grammaires
packages/forges   GitHub et GitLab : dépôts et demandes de fusion ; n'écrit que les remarques qu'on publie
packages/ui       l'interface (Preact) : l'accueil et la page d'analyse
apps/cli          la commande archlens et son serveur local
apps/mobile       l'app Android
apps/vscode       l'extension VS Code
```

Une appli choisit une source (`SourceTree`), appelle `inspect` et donne le résultat à l'interface. Ce qui lui est propre passe par deux contrats : `HomeHost` pour l'accueil et `PageHost` pour la page.

### Ajouter une forge

`packages/forges` suit le patron ports et adaptateurs. Le reste du code ne connaît que le contrat (`forge.ts`) et le registre (`registry.ts`).

- `Provider` décrit une forge sans la joindre : vocabulaire, adresses, en-têtes, droits du jeton, lectures permises.
- `ForgeClient` porte ce qui est commun (pages, erreurs, téléchargement) ; l'adaptateur dit où lire et traduit les réponses.
- `Instance` est une forge à une adresse. Le public et l'auto-hébergé suivent donc le même code.
- `Transport` est fourni par l'appli, qui y ajoute le jeton.

Pour Gitea ou Bitbucket, par exemple :

1. écrire `packages/forges/src/gitea.ts`, sur le modèle de `gitlab.ts` ;
2. l'inscrire dans `PROVIDERS` et dans `ForgeKind` ;
3. dire où trouver son jeton, dans `OUTSIDE` (`packages/node/src/accounts.ts`) : le typage l'exige ;
4. pour Android, ajouter sa ligne à `Kind`, dans `Forges.java`.

L'accueil, la page, la publication et VS Code suivent sans changement.

```sh
npm test            # tests de bout en bout sur de petits dépôts
npm run typecheck   # vérifie aussi que core n'utilise rien de Node
npm start           # l'application depuis les sources
```

La page embarque [Mermaid](https://mermaid.js.org) (MIT), [Preact](https://preactjs.com) (MIT) et la police [Albert Sans](https://github.com/usted/Albert-Sans) (SIL Open Font License 1.1).
