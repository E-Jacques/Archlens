# archlens pour VS Code

Relire l'architecture d'une branche ou d'une pull request dans un onglet de l'éditeur. L'analyse se fait sur la machine ; seule la relecture d'une pull request ou d'une merge request lit GitHub ou GitLab.

Palette de commandes (`Ctrl Maj P`), puis « archlens » :

- **Relire ma branche** : le travail en cours, comparé à la branche principale. Aussi en haut de la vue Git.
- **Voir l'architecture du dépôt**
- **Relire une autre branche…**
- **Relire une pull request ou merge request…** : adresse ou numéro. Pour GitHub, VS Code demande l'accès au compte. Pour GitLab, public ou auto-hébergé, archlens demande un jeton d'accès personnel (`read_api`, ou `api` pour commenter), gardé dans le coffre de VS Code.

Un clic sur un chemin de fichier l'ouvre à la bonne ligne.

## Construire

```sh
npm run package -w apps/vscode
code --install-extension apps/vscode/dist/archlens.vsix
```
