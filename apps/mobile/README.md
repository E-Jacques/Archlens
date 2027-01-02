# archlens sur Android

Ouvre une pull request GitHub ou une merge request GitLab et montre ce qu'elle change dans l'architecture : modules, échanges, classes. C'est la même page que sur ordinateur.

- **Trouver une pull request** : dans la liste de vos dépôts, en collant son adresse, ou avec « Partager » depuis l'app GitHub ou le navigateur.
- **GitLab auto-hébergé** : « Auto-hébergé… », puis son adresse en `https`. Android demande votre accord avant que l'app joigne ce nouvel hôte.
- **Lecture seule** : l'app ne fait que des lectures. Un jeton limité à la lecture suffit ; l'écran de connexion ouvre la forge avec les bons droits déjà choisis. Les dépôts publics s'ouvrent sans compte, dans la limite fixée par la forge (60 lectures par heure chez GitHub).
- **Sans serveur** : le code est téléchargé depuis la forge et analysé sur le téléphone. Les douze dernières revues restent lisibles hors ligne.

Android 8 ou plus récent, avec Android System WebView à jour.

## Construire

Il faut un JDK 17 ou plus récent et le SDK Android (`ANDROID_HOME`, plateforme 36).

```sh
npm install
npm run mobile      # APK de développement dans apps/mobile/android/app/build/outputs/apk/debug/
```

Pour une version à distribuer, créez une clé et gardez-la : Android refuse une mise à jour signée par une autre.

```sh
keytool -genkeypair -keystore archlens.jks -alias archlens -keyalg RSA -keysize 4096 -validity 10000
export ARCHLENS_KEYSTORE=$PWD/archlens.jks ARCHLENS_KEYSTORE_PASSWORD=…
node apps/mobile/build.mjs && cd apps/mobile/android && ./gradlew assembleRelease
```

## Comment c'est fait

- `web/` : la colle entre l'interface commune (`packages/ui`) et le téléphone. `native.ts` décrit ce qu'offre Android, la seule partie à refaire pour une autre plateforme ; `engine.ts` lance l'analyse dans un worker ; `shelf.ts` garde les revues. `build.mjs` assemble le tout.
- `android/` : une activité, sans dépendance. `Forges.java` relaie les lectures vers les forges connues et y ajoute leur jeton, que la page peut poser ou effacer mais jamais lire. `Vault.java` le chiffre avec une clé du Keystore. La page ne peut joindre aucun autre hôte.

## Limites

- Un dépôt dont les archives dépassent 250 Mo au total est refusé.
- GitHub ne détaille que 3000 fichiers par pull request ; au-delà, la liste de lecture est partielle.
- GitHub Enterprise Server n'est pas pris en charge.
- Un GitLab dont le certificat vient d'une autorité interne est refusé : Android n'accorde pas aux apps les certificats ajoutés par l'utilisateur.
