# archlens

Comprendre et relire l'architecture d'un dépôt TypeScript, Rust ou Java, sans lire tout le code : qui dépend de qui, quels contrats changent, où les choses sont rangées.

Node 22.18 ou plus récent, et git.

```sh
npm install -g @e-jacques/archlens
archlens        # dans n'importe quel dépôt : ouvre l'application dans le navigateur
```

L'analyse se fait sur la machine : le code n'est ni exécuté ni envoyé ailleurs.

```sh
archlens review --base main --head feature -o revue.html   # une page HTML autonome
archlens review --fail-on critique                         # en CI : code de sortie 1
archlens --help                                            # toutes les commandes
```

La documentation complète est sur [GitHub](https://github.com/E-Jacques/Archlens#readme).
