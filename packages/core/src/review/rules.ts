interface Rule {
  label: string;
  why: string;
  ask: string;
}

/** Ce que chaque règle veut dire, en langage courant : affiché dans les rapports à côté du constat. */
export const RULES = {
  'CYCLE-MODULES': {
    label: 'Cycle entre modules',
    why: 'Deux modules en cycle n’en font qu’un : impossible de compiler, tester ou livrer l’un sans l’autre.',
    ask: 'Lequel des deux devrait ignorer l’autre ?',
  },
  'CYCLE-PACKAGES': {
    label: 'Cycle entre packages',
    why: 'Pour comprendre un des packages, il faut lire tous les autres. Extraire l’un d’eux devient coûteux.',
    ask: 'Lequel des deux packages devrait ignorer l’autre ?',
  },
  'FRONTIERE-NX': {
    label: 'Frontière de module',
    why: 'L’équipe a écrit une règle sur qui peut dépendre de qui. Une première exception en appelle d’autres.',
    ask: 'Ce code partagé devrait-il vivre dans un module commun ?',
  },
  'REF-NON-DECLAREE': {
    label: 'Dépendance non déclarée',
    why: 'Le code compile par chance : l’outil de build ignore ce lien et peut oublier de reconstruire ou de retester.',
    ask: 'Faut-il déclarer ce lien, ou s’en passer ?',
  },
  'REF-INUTILISEE': {
    label: 'Dépendance inutile',
    why: 'Elle allonge les builds et suggère un lien qui n’existe pas.',
    ask: 'Peut-on retirer cette dépendance ?',
  },
  'REGLE-INTERDITE': {
    label: 'Règle du dépôt',
    why: 'Cette dépendance est explicitement interdite dans archlens.json.',
    ask: 'La règle est-elle dépassée, ou le code mal placé ?',
  },
  'COUCHE-INVERSEE': {
    label: 'Couche inversée',
    why: 'Le cœur métier se met à dépendre de la technique : la changer obligera à toucher aux règles métier.',
    ask: 'Comment garder le métier à l’abri de la technique ?',
  },
  'APPEL-SANS-ROUTE': {
    label: 'Appel cassé',
    why: 'Le compilateur ne voit pas les appels réseau. L’erreur n’apparaîtrait qu’à l’exécution.',
    ask: 'Qui sert cette adresse ?',
  },
  'CANAL-SANS-EMETTEUR': {
    label: 'Écoute dans le vide',
    why: 'Aucun message n’arrivera si l’émetteur n’existe pas ailleurs. Souvent une faute de nom.',
    ask: 'Qui doit émettre ce message, et est-ce prévu ?',
  },
  'CANAL-SANS-ABONNE': {
    label: 'Message sans lecteur',
    why: 'Soit le lecteur vit dans un autre dépôt, soit ce code ne sert à personne.',
    ask: 'Qui doit lire ce message ?',
  },
  'TYPE-SURCHARGE': {
    label: 'Classe surchargée',
    why: 'Une classe qui fait tout change pour toutes les raisons : conflits et régressions s’y concentrent.',
    ask: 'Quelle responsabilité peut sortir en premier ?',
  },
  'ECART-ARCHI-CIBLE': {
    label: 'Écart au schéma cible',
    why: 'Le code et le diagramme de référence ne racontent plus la même histoire.',
    ask: 'Est-ce le code ou le schéma qui a raison ?',
  },
  'CONTRAT-MODIFIE': {
    label: 'Contrat modifié',
    why: 'Les consommateurs lisent encore l’ancienne forme. Les deux côtés doivent évoluer ensemble.',
    ask: 'Les consommateurs sont-ils prêts pour la nouvelle forme ?',
  },
  'INTERFACE-SUPPRIMEE': {
    label: 'Interface retirée',
    why: 'Un appelant qui reste sur l’ancienne interface échouera à l’exécution, pas à la compilation.',
    ask: 'Garde-t-on l’ancienne adresse le temps de migrer les appelants ?',
  },
  'NOUVEAU-MODULE': {
    label: 'Nouveau module',
    why: 'Un module est un engagement durable : un nom, un responsable, des dépendances à surveiller.',
    ask: 'Ce module mérite-t-il d’exister à part ?',
  },
  'NOUVELLE-DEPENDANCE': {
    label: 'Nouvelle dépendance',
    why: 'Chaque flèche ajoutée entre deux modules les rend un peu moins indépendants.',
    ask: 'Ce lien est-il voulu ?',
  },
  'NOUVELLE-TECHNO': {
    label: 'Nouvelle techno',
    why: 'Un moyen de communication de plus à exploiter, surveiller et apprendre.',
    ask: 'Une techno déjà en place suffirait-elle ?',
  },
  'GARDE-RETIREE': {
    label: 'Garde retirée',
    why: 'Une route sans garde répond à tout le monde, et rien ne le signale à l’exécution.',
    ask: 'Cet accès doit-il vraiment être ouvert ?',
  },
  'DONNEES-SUPPRIMEES': {
    label: 'Données supprimées',
    why: 'Une fois la migration passée, revenir à la version précédente ne rend pas les données.',
    ask: 'Quelqu’un lit-il encore ces données ?',
  },
  DOUBLON: {
    label: 'Doublon',
    why: 'Deux versions d’un même concept divergent tôt ou tard. Fréquent quand du code est généré sans vue d’ensemble.',
    ask: 'Peut-on réutiliser celle qui existe ?',
  },
  RANGEMENT: {
    label: 'Rangement',
    why: 'Un fichier au mauvais endroit ne sera pas retrouvé, donc réécrit.',
    ask: 'Où quelqu’un d’autre irait-il chercher ce fichier ?',
  },
  'TYPE-ORPHELIN': {
    label: 'Code sans usage',
    why: 'Du code que rien n’appelle coûte à lire et à maintenir.',
    ask: 'Peut-on supprimer ce code ?',
  },
} satisfies Record<string, Rule>;

/** Le nom d'une règle : une faute de frappe ne compile pas. */
export type RuleId = keyof typeof RULES;
