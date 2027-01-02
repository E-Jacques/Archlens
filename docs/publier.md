# Publier une version

```sh
git switch main && git pull
npm run release -- minor        # ou major, patch, ou un numéro : 0.4.0
git push --atomic origin main v0.4.0
```

`npm run release` donne le même numéro à la CLI, à l'extension et à l'app Android, puis crée le commit et le tag. Rien ne part avant le `git push`.

Le tag lance [release.yml](../.github/workflows/release.yml) : contrôles, construction des paquets, release GitHub, puis les trois registres en parallèle.

| Où | Quoi |
|---|---|
| [GitHub](https://github.com/E-Jacques/Archlens/releases) | l'APK signé, le `.vsix`, le paquet npm et leurs sommes SHA-256 |
| npm | `@e-jacques/archlens` |
| Marketplace VS Code et Open VSX | `E-Jacques.archlens-revue` |

Si un registre échoue, relancer le job suffit : une version déjà publiée est passée. Chaque branche et chaque pull request donne aussi un `.vsix`, un paquet npm et un APK de développement, dans les artefacts de la CI.

## À faire une fois

Les registres reconnaissent le workflow de ce dépôt (OIDC) : il n'y a pas de jeton à garder. Partout, le dépôt est `E-Jacques/Archlens`, le workflow `release.yml`, sans environnement. La casse compte.

### Clé Android

Android refuse une mise à jour signée par une autre clé : gardez une copie de `archlens.jks` et du mot de passe hors de GitHub.

```sh
read -rsp 'Mot de passe : ' ARCHLENS_KEYSTORE_PASSWORD && export ARCHLENS_KEYSTORE_PASSWORD
openssl req -x509 -newkey rsa:4096 -sha256 -days 10000 -subj '/CN=archlens' \
  -keyout cle.pem -out cert.pem -passout env:ARCHLENS_KEYSTORE_PASSWORD
openssl pkcs12 -export -name archlens -inkey cle.pem -in cert.pem -out archlens.jks \
  -passin env:ARCHLENS_KEYSTORE_PASSWORD -passout env:ARCHLENS_KEYSTORE_PASSWORD
rm cle.pem cert.pem
base64 -w0 archlens.jks | gh secret set ARCHLENS_KEYSTORE_BASE64
printf %s "$ARCHLENS_KEYSTORE_PASSWORD" | gh secret set ARCHLENS_KEYSTORE_PASSWORD
```

### npm

Le paquet doit exister avant de pouvoir déclarer le workflow. Une première publication se fait donc à la main, avec un compte qui possède le scope `@e-jacques` :

```sh
npm login
npm ci && npm run build && npm publish -w apps/cli
```

Puis, sur npmjs.com, dans les réglages du paquet, « Trusted Publisher » : GitHub Actions, en autorisant `npm publish` (par défaut, seul `npm stage publish` l'est). La configuration expire si aucune publication ne réussit dans les deux jours.

### Marketplace VS Code

Sur [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage), publisher `E-Jacques`, « Trusted Publishing », « Create ».

### Open VSX

Créer un compte sur [open-vsx.org](https://open-vsx.org), un jeton, puis l'espace de noms :

```sh
npx ovsx create-namespace E-Jacques -p <jeton>
```

Déclarer ensuite le workflow dans [trusted publishers](https://open-vsx.org/user-settings/trusted-publishers), puis supprimer le jeton.
