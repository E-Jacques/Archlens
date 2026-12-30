import { escapeAll } from '../text.ts';
import type { Finding, InterfacePoint, SourceLocation, Snapshot } from '../model.ts';
import { matchHttp, messageMatches, projectFromHints } from '../analysis/interfaces.ts';
import { DEFAULTS, type Config } from '../config.ts';
import { conform } from '../mermaid/conform.ts';
import type { Diagram } from '../mermaid/parse.ts';

const MAX_LINKS = 6;
const MAX_PLACES = 5;
const MAX_CYCLE_NAMES = 5;
const MAX_IMPORTS = 3;

const REGEX_SPECIAL = /[.+^${}()|[\]\\?]/g;
const STARS = /\*+/g;

export type KeyedFinding = Finding & { key: string };

export const projectName = (snapshot: Snapshot, id: string): string =>
  snapshot.projects.find((project) => project.id === id)?.name ?? id;

export const packageLabel = (snapshot: Snapshot, id: string): string => {
  const [path, moduleName] =
    id.split('::').length > 1 ? [id.slice(0, id.indexOf('::')), id.slice(id.indexOf('::') + 2)] : [id, ''];

  return `${projectName(snapshot, path)} › ${moduleName}`;
};

const wild = (path: string) => new RegExp(`^${escapeAll(path, REGEX_SPECIAL).replace(STARS, '.*')}$`);

const RESTORE: Record<string, string> = {
  'Architecture hexagonale': 'Déclarer un port (interface) côté domaine et l’implémenter dans l’adaptateur.',
  'Clean Architecture': 'Déclarer une interface dans le cercle intérieur et l’implémenter à l’extérieur.',
  'Atomic Design': 'Recevoir l’élément par props (`children`), ou reclasser le composant au bon niveau.',
  'Feature-Sliced Design':
    'Remonter la composition dans une couche supérieure, ou descendre le code partagé dans `entities` ou `shared`.',
};

/** Constats sur un instantané, indépendamment de tout diff. `key` permet de comparer deux instantanés. */
export function audit(snapshot: Snapshot, config: Config = DEFAULTS, reference?: Diagram): KeyedFinding[] {
  return new Auditor(snapshot, config, reference).run();
}

class Auditor {
  private readonly snapshot: Snapshot;
  private readonly config: Config;
  private readonly reference: Diagram | undefined;
  private readonly out: KeyedFinding[] = [];

  constructor(snapshot: Snapshot, config: Config = DEFAULTS, reference?: Diagram) {
    this.snapshot = snapshot;
    this.config = config;
    this.reference = reference;
  }

  run(): KeyedFinding[] {
    this.checkProjectCycles();
    this.checkModuleCycles();
    this.checkBoundaries();
    this.checkReferences();
    this.checkForbidden();
    this.checkPatterns();
    this.checkCalls();
    this.checkChannels();
    this.checkThresholds();
    this.checkReference();

    return this.out;
  }

  private readonly name = (id: string): string => projectName(this.snapshot, id);

  private checkProjectCycles(): void {
    for (const cycle of this.snapshot.projectCycles) {
      const links = this.snapshot.links.filter(
        (link) => link.kind !== 'message' && cycle.includes(link.from) && cycle.includes(link.to),
      );

      this.add(cycle.join(), {
        rule: 'CYCLE-MODULES',
        severity: 'haute',
        title: `Cycle entre modules : ${cycle.map(this.name).join(' ↔ ')}`,
        detail: `Ces modules dépendent les uns des autres (${[...new Set(links.map((link) => `${this.name(link.from)} → ${this.name(link.to)} [${link.kind}]`))].slice(0, MAX_LINKS).join(', ')}). Aucun ne peut être compris, livré ou testé seul.`,
        locs: links.flatMap((link) => link.evidence.slice(0, 1)).slice(0, MAX_PLACES),
        recommendation:
          'Extraire la partie partagée dans un module tiers, ou inverser une dépendance par une interface ou un événement.',
        decision: {
          question: `Comment rompre le cycle ${cycle.map(this.name).join(' ↔ ')} ?`,
          options: [
            {
              name: 'Extraire un module partagé',
              pros: ['Dépendances de nouveau orientées'],
              cons: ['Un module de plus à maintenir'],
            },
            {
              name: 'Inverser par une interface',
              pros: ['Pas de nouveau module'],
              cons: ['Indirection et câblage supplémentaires'],
            },
            {
              name: 'Fusionner les modules',
              pros: ['Honnête si leur cycle de vie est commun'],
              cons: ['Perte de la frontière'],
            },
          ],
        },
      });
    }
  }

  private checkModuleCycles(): void {
    for (const cycle of this.snapshot.moduleCycles) {
      const path = cycle[0].slice(0, cycle[0].indexOf('::'));
      const short = cycle.map((moduleName) => moduleName.slice(moduleName.indexOf('::') + 2));

      const edges = this.snapshot.moduleEdges
        .filter((edge) => cycle.includes(edge.from) && cycle.includes(edge.to))
        .sort((first, second) => first.weight - second.weight);

      this.add(cycle.join(), {
        rule: 'CYCLE-PACKAGES',
        severity: 'moyenne',
        title: `Cycle de packages dans ${this.name(path)} : ${short.slice(0, MAX_CYCLE_NAMES).join(' ↔ ')}${short.length > MAX_CYCLE_NAMES ? ` (+${short.length - MAX_CYCLE_NAMES})` : ''}`,
        detail: `Lien le plus faible, donc le plus simple à couper : ${edges[0] ? `${edges[0].from.slice(edges[0].from.indexOf('::') + 2)} → ${edges[0].to.slice(edges[0].to.indexOf('::') + 2)} (${edges[0].weight} fichier(s))` : 'inconnu'}.`,
        locs: edges[0] ? crossing(this.snapshot, edges[0].from, edges[0].to) : [],
        recommendation: 'Déplacer le type partagé, ou inverser le lien le plus faible.',
      });
    }
  }

  private checkBoundaries(): void {
    for (const boundaryViolation of this.snapshot.boundaryViolations)
      this.add(`${boundaryViolation.from}>${boundaryViolation.to}>${boundaryViolation.message}`, {
        rule: 'FRONTIERE-NX',
        severity: 'haute',
        title: `Frontière Nx franchie : ${this.name(boundaryViolation.from)} → ${this.name(boundaryViolation.to)}`,
        detail: `${boundaryViolation.message[0].toUpperCase()}${boundaryViolation.message.slice(1)}.`,
        locs: crossingProjects(this.snapshot, boundaryViolation.from, boundaryViolation.to),
        recommendation:
          'Passer par une librairie autorisée, ou faire évoluer la contrainte si la règle ne correspond plus à l’architecture voulue.',
        decision: {
          question: `${this.name(boundaryViolation.from)} doit-il pouvoir dépendre de ${this.name(boundaryViolation.to)} ?`,
          options: [
            {
              name: 'Extraire le code partagé dans une librairie',
              pros: ['La règle reste vraie', 'Réutilisable'],
              cons: ['Travail de découpage'],
            },
            {
              name: 'Assouplir la contrainte de tags',
              pros: ['Immédiat'],
              cons: ['Affaiblit la règle pour tous les projets portant ce tag'],
            },
          ],
        },
      });
  }

  private checkReferences(): void {
    for (const reference of this.snapshot.refs) {
      if (reference.status === 'non déclarée')
        this.add(`${reference.from}>${reference.to}`, {
          rule: 'REF-NON-DECLAREE',
          severity: 'moyenne',
          title: `${this.name(reference.from)} utilise ${this.name(reference.to)} sans le déclarer`,
          detail: `${reference.uses} fichier(s) référencent ce module, absent de ${this.snapshot.projects.find((project) => project.id === reference.from)?.manifest || 'son manifeste'}.`,
          locs: crossingProjects(this.snapshot, reference.from, reference.to),
          recommendation: 'Déclarer la dépendance dans le manifeste, ou supprimer l’usage.',
        });
      if (reference.status === 'déclarée non utilisée')
        this.add(`${reference.from}>${reference.to}`, {
          rule: 'REF-INUTILISEE',
          severity: 'faible',
          title: `${this.name(reference.from)} déclare ${this.name(reference.to)} sans l’utiliser`,
          detail:
            'Aucun import ni type de ce module n’est référencé par le code analysé (réflexion et ressources non vues).',
          locs: reference.declared.map((declaration) => ({ file: declaration.file, line: 1 })),
          recommendation: 'Retirer la dépendance si elle n’est pas utilisée à l’exécution.',
        });
    }
  }

  private checkForbidden(): void {
    for (const rule of this.config.forbidden) {
      const [pattern, otherPattern] = [wild(rule.from), wild(rule.to)];

      const hit = (pattern: RegExp, id: string) =>
        [
          id.slice(id.indexOf('::') + 2),
          this.name(id.slice(0, id.indexOf('::'))),
          id.slice(0, id.indexOf('::')),
        ].some((item) => pattern.test(item));

      for (const edge of this.snapshot.moduleEdges)
        if (hit(pattern, edge.from) && hit(otherPattern, edge.to))
          this.add(`${rule.from}>${rule.to}|${edge.from}>${edge.to}`, {
            rule: 'REGLE-INTERDITE',
            severity: 'haute',
            title: `Dépendance interdite : ${packageLabel(this.snapshot, edge.from)} → ${packageLabel(this.snapshot, edge.to)}`,
            detail: `Règle « ${rule.from} ↛ ${rule.to} »${rule.reason ? ` : ${rule.reason}` : ''}.`,
            locs: crossing(this.snapshot, edge.from, edge.to),
            recommendation: 'Respecter la règle, ou la modifier dans archlens.json avec une justification.',
          });
    }
  }

  private checkPatterns(): void {
    for (const pattern of this.snapshot.patterns)
      for (const violation of pattern.violations ?? [])
        this.add(`${pattern.pattern}|${pattern.project}|${violation.from}>${violation.to}`, {
          rule: 'COUCHE-INVERSEE',
          severity:
            pattern.confidence === 'faible' ? 'faible' : pattern.confidence === 'haute' ? 'haute' : 'moyenne',
          title: `${pattern.pattern} : « ${violation.fromLayer} » dépend de « ${violation.toLayer} »`,
          detail: `\`${violation.from}\` → \`${violation.to}\` (${pattern.subject}). ${violation.message}`,
          locs: violation.locs,
          recommendation:
            RESTORE[pattern.pattern] ??
            'Inverser la dépendance, ou déplacer le code dans la couche qui correspond à son rôle.',
        });
  }

  private checkCalls(): void {
    // Interfaces
    for (const point of this.snapshot.interfaces.filter(
      (point) => point.kind === 'http' && point.role === 'client' && point.resolved,
    )) {
      const target = projectFromHints(
        this.snapshot.projects.filter((project) => project.files > 0),
        point.hints,
        point.host,
      );

      if (
        !target ||
        target.id === point.project ||
        matchHttp(this.snapshot.interfaces, this.snapshot.projects, point).length
      )
        continue;

      const routes = this.snapshot.interfaces.filter(
        (point) => point.kind === 'http' && point.role === 'server' && point.project === target.id,
      );

      if (!routes.length) continue;
      const near = nearest(point, routes);

      this.add(point.key, {
        rule: 'APPEL-SANS-ROUTE',
        severity: 'critique',
        title: `${this.name(point.project)} appelle ${point.label}, que ${target.name} n’expose pas`,
        detail: `Appel depuis \`${point.handler}\`.${near ? ` Route la plus proche : ${near.label} (\`${near.handler}\`).` : ''}`,
        locs: [point.loc, ...(near ? [near.loc] : [])],
        recommendation: 'Aligner l’appel et la route, ou conserver l’ancienne route pendant la migration.',
      });
    }
  }

  private checkChannels(): void {
    const subtypes = this.snapshot.interfaces.filter((point) => point.role === 'subscribe' && point.resolved);

    const publishers = this.snapshot.interfaces.filter((point) => point.role === 'publish' && point.resolved);

    for (const point of subtypes)
      if (publishers.length && !publishers.some((otherPoint) => messageMatches(otherPoint, point)))
        this.add(point.key, {
          rule: 'CANAL-SANS-EMETTEUR',
          severity: 'moyenne',
          title: `${this.name(point.project)} écoute « ${point.channel} », que personne n’émet ici`,
          detail: `Abonnement ${point.tech} dans \`${point.handler}\`. Normal si l’émetteur vit dans un autre dépôt.`,
          locs: [point.loc],
          recommendation: 'Vérifier l’orthographe du canal, ou documenter l’émetteur externe.',
        });

    for (const point of publishers)
      if (subtypes.length && !subtypes.some((otherPoint) => messageMatches(point, otherPoint)))
        this.add(point.key, {
          rule: 'CANAL-SANS-ABONNE',
          severity: 'faible',
          title: `${this.name(point.project)} émet sur « ${point.channel} » sans abonné ici`,
          detail: `Publication ${point.tech} dans \`${point.handler}\`.`,
          locs: [point.loc],
          recommendation: 'Confirmer l’existence d’un consommateur externe, sinon retirer l’émission.',
        });
  }

  private checkThresholds(): void {
    const thresholds = this.config.thresholds;

    for (const type of this.snapshot.types) {
      const metrics = this.snapshot.metrics[type.id];

      const over = [
        metrics.methods > thresholds.methods && `${metrics.methods} méthodes`,
        metrics.lines > thresholds.lines && `${metrics.lines} lignes`,
        metrics.fanOut > thresholds.fanOut && `${metrics.fanOut} dépendances`,
      ].filter(Boolean);

      if (over.length)
        this.add(type.id, {
          rule: 'TYPE-SURCHARGE',
          severity: 'faible',
          title: `${type.name} concentre beaucoup de responsabilités`,
          detail: `${over.join(', ')} (${this.name(type.project)} › ${type.module}).`,
          locs: [{ file: type.file, line: type.line }],
          recommendation: 'Identifier les groupes de méthodes qui changent ensemble et les séparer.',
        });
    }
  }

  private checkReference(): void {
    if (this.reference)
      for (const deviation of conform(this.snapshot, this.reference).deviations)
        this.add(deviation.key, {
          rule: 'ECART-ARCHI-CIBLE',
          severity: deviation.kind === 'imprévu' ? 'haute' : 'moyenne',
          title: deviation.title,
          detail: deviation.detail,
          locs: deviation.locs,
          recommendation:
            deviation.kind === 'imprévu'
              ? 'Corriger le code, ou mettre à jour le diagramme de référence si le lien est voulu.'
              : 'Compléter l’implémentation ou retirer l’élément du diagramme.',
        });
  }

  private add(key: string, finding: Finding): number {
    return this.out.push({ key: `${finding.rule}|${key}`, ...finding });
  }
}

function nearest(otherPoint: InterfacePoint, routes: InterfacePoint[]): InterfacePoint | undefined {
  const segmentsOf = (path: string) => path.split('/').filter((segment) => segment && segment !== '{}');
  const mine = segmentsOf(otherPoint.path!);

  return routes
    .map((point) => ({
      r: point,
      count:
        segmentsOf(point.path!).filter((item) => mine.includes(item)).length * 2 +
        (point.method === otherPoint.method ? 1 : 0),
    }))
    .filter((candidate) => candidate.count > 1)
    .sort((first, second) => second.count - first.count)[0]?.r;
}

/** Endroits où le package `from` référence le package `to`. */
export function crossing(snapshot: Snapshot, from: string, to: string): SourceLocation[] {
  const moduleKey = (target: { project: string; module: string }) => `${target.project}::${target.module}`;

  const locations = edgesLocation(
    snapshot,
    (type) => moduleKey(type) === from,
    (type) => moduleKey(type) === to,
  );

  return (
    locations.length ? locations : importsLocation(snapshot, (file) => moduleKey(file) === from, to)
  ).slice(0, MAX_IMPORTS);
}

export function crossingProjects(snapshot: Snapshot, from: string, to: string): SourceLocation[] {
  const locations = edgesLocation(
    snapshot,
    (type) => type.project === from,
    (type) => type.project === to,
  );

  if (locations.length) return locations.slice(0, MAX_IMPORTS);

  const edge = snapshot.moduleEdges.find(
    (edge) => edge.from.startsWith(`${from}::`) && edge.to.startsWith(`${to}::`),
  );

  return edge
    ? snapshot.files
        .filter((file) => `${file.project}::${file.module}` === edge.from)
        .slice(0, 2)
        .map((file) => ({ file: file.path, line: 1 }))
    : [];
}

function edgesLocation(
  snapshot: Snapshot,
  matches: (type: Snapshot['types'][number]) => boolean,
  second: (type: Snapshot['types'][number]) => boolean,
): SourceLocation[] {
  const by = new Map(snapshot.types.map((type) => [type.id, type]));

  return snapshot.typeEdges
    .filter((edge) => matches(by.get(edge.from)!) && second(by.get(edge.to)!))
    .map((edge) => ({ file: by.get(edge.from)!.file, line: by.get(edge.from)!.line }));
}

const importsLocation = (
  snapshot: Snapshot,
  matches: (file: Snapshot['files'][number]) => boolean,
  to: string,
): SourceLocation[] =>
  snapshot.files
    .filter(
      (file) =>
        matches(file) &&
        file.imports.some((imported) => imported.source.includes(to.slice(to.indexOf('::') + 2))),
    )
    .map((file) => ({ file: file.path, line: 1 }));
