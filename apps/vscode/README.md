# archlens pour VS Code

Relire l'architecture d'une branche ou d'une pull request dans un onglet de l'éditeur. L'analyse se fait sur la machine ; seule la relecture d'une pull request lit GitHub.

Palette de commandes (`Ctrl Maj P`), puis « archlens » :

- **Relire ma branche** : le travail en cours, comparé à la branche principale. Aussi en haut de la vue Git.
- **Voir l'architecture du dépôt**
- **Relire une autre branche…**
- **Relire une pull request…** : adresse ou numéro. VS Code demande l'accès au compte GitHub.

Un clic sur un chemin de fichier l'ouvre à la bonne ligne.

## Construire

```sh
npm run package -w apps/vscode
code --install-extension apps/vscode/dist/archlens.vsix
```
