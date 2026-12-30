export const GLOSSARY: Record<string, [string, string]> = {
  module: [
    'Module',
    'Une unité que l’outil de build connaît : projet Maven, Gradle, Nx, npm ou crate Rust. Il peut en contenir d’autres.',
  ],
  package: [
    'Package',
    'Un dossier de code à l’intérieur d’un module. Il regroupe des classes qui vont ensemble.',
  ],
  interface: [
    'Échange',
    'Un point où un module parle à un autre par le réseau : route HTTP, message, appel gRPC.',
  ],
  contrat: [
    'Contrat',
    'La forme des données échangées : quels champs, de quels types. Les deux côtés doivent être d’accord.',
  ],
  canal: [
    'Canal',
    'Le nom sous lequel des messages circulent : topic Kafka, sujet NATS, file RabbitMQ. L’émetteur ignore qui écoute.',
  ],
  cycle: [
    'Cycle',
    'A dépend de B, qui dépend de A. On ne peut plus comprendre, tester ou livrer l’un sans l’autre.',
  ],
  port: [
    'Port',
    'Une interface écrite par le métier pour dire ce dont il a besoin, sans dire comment c’est fait.',
  ],
  adaptateur: [
    'Adaptateur',
    'Le code technique qui répond à un port : base de données, client HTTP, broker de messages.',
  ],
  route: [
    'Route REST',
    'Une adresse qu’un programme expose pour que d’autres l’appellent, comme une page web, mais pour du code.',
  ],
  système: [
    'Système',
    'Des modules rangés ou livrés ensemble, un plateau sur la carte : un agrégateur Maven, un espace de travail Nx ou Cargo, ou un grand dossier.',
  ],
  frontière: [
    'Frontière',
    'Une règle Nx de l’équipe : tel type de module n’a pas le droit de dépendre de tel autre.',
  ],
  pattern: [
    'Pattern',
    'Une solution connue à un problème courant. Le reconnaître évite de relire tout le code pour comprendre l’intention.',
  ],
  confiance: [
    'Confiance',
    'L’outil déduit, il ne devine pas l’intention. « Haute » : plusieurs indices concordent. « Faible » : à vérifier de vos yeux.',
  ],
  instabilité: [
    'Instabilité',
    'Part des dépendances sortantes. Proche de 100 % : ce package dépend de beaucoup d’autres et peut changer librement. Proche de 0 % : beaucoup dépendent de lui.',
  ],
  abstraction: [
    'Abstraction',
    'Part d’interfaces et de classes abstraites. Un package très utilisé gagne à être abstrait.',
  ],
  dumb: [
    'Dumb',
    'Un composant qui ne connaît que ses entrées et ses sorties. Il ne va rien chercher lui-même : on le réutilise et on le teste sans rien autour.',
  ],
  container: [
    'Container',
    'Un composant relié au reste du système : service, magasin, serveur, navigation, adresse. Il récupère les données et les donne à des composants dumb.',
  ],
  mermaid: ['Mermaid', 'Un format texte pour décrire des diagrammes, lu par GitHub et GitLab.'],
  structure: [
    'À lire',
    'Fichiers qui changent ce que les autres voient : signatures, routes, dépendances, modules. Le reste ne change que l’intérieur.',
  ],
};
export const AUTO: Record<string, string> = {
  cycle: 'cycle',
  port: 'port',
  ports: 'port',
  adaptateur: 'adaptateur',
  adaptateurs: 'adaptateur',
  contrat: 'contrat',
  canal: 'canal',
  canaux: 'canal',
  frontière: 'frontière',
  frontières: 'frontière',
};
export const AUTO_PATTERN = new RegExp(
  `(?<![\\p{L}-])(${Object.keys(AUTO)
    .sort((first, second) => second.length - first.length)
    .join('|')})(?![\\p{L}-])`,
  'iu',
);
