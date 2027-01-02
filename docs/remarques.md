# Remarques de relecture

Dans une analyse, `C` passe en mode commentaire. Un clic vise un élément, un cadre en vise plusieurs. Un cadre prend ce qu'il contient en entier (une classe, un module) ; s'il ne contient rien en entier, il prend ce qu'il touche (des méthodes, des propriétés).

## Pour un agent

L'application locale et l'extension VS Code tiennent à jour `.archlens/remarques/<branche>.json`, un dossier que git ignore. Une page exportée propose de l'enregistrer. Le fichier porte son propre mode d'emploi : il suffit de dire à l'agent « Lis `.archlens/remarques/ma-branche.json` et traite mes remarques en suivant son mode d'emploi ». Le bouton « Copier la consigne pour l'agent » écrit cette phrase.

| Champ | Sens |
| --- | --- |
| `format` | `archlens/remarques/1` |
| `mode_emploi` | Les règles de lecture, pour l'agent |
| `depot`, `branche`, `base`, `pull_request` | Ce qui a été relu |
| `remarques[].id` | À reprendre dans la réponse |
| `remarques[].texte` | La demande ou la question |
| `remarques[].portee` | `membre`, `plusieurs membres d’une classe`, `classe`, `module`, `fichier` ou `plusieurs éléments` |
| `remarques[].elements[]` | `nature` (propriété, méthode, classe, fonction, module, fichier, élément), `nom`, `classe`, `module`, `fichier`, `ligne`, `fin`, `statut` (ajouté, modifié, retiré…) |

## Sur une pull request ou une merge request

| Remarque sur | Commentaire posé |
| --- | --- |
| Une propriété ou une méthode | Sur sa ligne |
| Plusieurs propriétés ou méthodes d'une même classe | Sur la ligne de chacune |
| Une fonction, ou un élément d'un écran | Sur sa ligne |
| Une classe | Sur le fichier de la classe |
| Un module | Sur le fichier qui le déclare (`package.json`, `Cargo.toml`, `pom.xml`…) |
| Plusieurs classes, plusieurs modules, des membres de classes différentes, ou un mélange | En commentaire général, avec la liste des éléments |

GitHub et GitLab n'acceptent un commentaire que sur ce que montre la demande de fusion. Sinon :

| Cas | Repli |
| --- | --- |
| La déclaration n'est pas dans le diff, mais une ligne de la méthode y est | Sur cette ligne |
| Aucune ligne du membre n'est dans le diff, ou il a été retiré | Sur le fichier, avec le nom et la ligne |
| Le fichier n'est pas dans la demande de fusion | En commentaire général |
| La forge refuse la place demandée, ou le GitLab est trop ancien pour commenter un fichier entier | Un cran plus haut : ligne, puis fichier, puis général |

Rien ne part sans le bouton « Publier sur la pull request », puis sa confirmation. Le jeton doit avoir le droit « Pull requests : écriture » chez GitHub, `api` chez GitLab. Si le code a changé depuis l'analyse, archlens refuse et demande de la rouvrir ; les remarques sont gardées.

Le calcul des places est dans `packages/core/src/remarks.ts`, indépendant des forges. L'envoi et ses replis sont dans `packages/forges/src/remarks.ts` ; chaque adaptateur (`github.ts`, `gitlab.ts`) dit seulement comment poser un commentaire.
