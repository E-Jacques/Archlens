import { unique } from '../lib/text.ts';
import { points, REVIEW, VIEW, type InterfaceRow, type SourceLocation } from './data.ts';

const REPLACED_BY = 'remplacée par ';

const EXCHANGE_RULE = /^(INTERFACE|CANAL|CONTRAT|APPEL)/;

type InterfaceChange = NonNullable<typeof REVIEW>['interfaces'][number];

interface Site {
  project: string;
  handler?: string;
  loc?: SourceLocation;
}
export interface Exchange {
  key: string;
  name: string;
  kind: string;
  tech?: string;
  from: string[];
  to: string[];
  state: string;
  bad: boolean;
  text: string;
  notes: string[];
  sites: Site[];
  shape: Record<string, string>;
  /** Coupé par la branche. */
  cut?: boolean;
  before?: string;
  after?: string;
  expected?: boolean;
  /** Hôte appelé, hors du dépôt. */
  outside?: string;
  /** Rang du point à examiner qui en parle, ou -1. */
  point: number;
}
let cache: Exchange[] | undefined;

const group = <T>(items: T[], key: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();

  for (const item of items) {
    const otherKey = key(item);

    (groups.get(otherKey) ?? groups.set(otherKey, []).get(otherKey)!).push(item);
  }

  return groups;
};

const shaped = (points: InterfaceRow[]) =>
  (points.find((point) => Object.keys(point.shape).length)?.shape ?? {}) as Record<string, string>;

const source = (site: {
  project?: string;
  projectId?: string;
  handler?: string;
  loc?: SourceLocation;
}): Site => ({
  project: site.projectId ?? site.project!,
  handler: site.handler,
  loc: site.loc,
});

/** Une ligne par route ou canal : qui fournit, qui consomme, et si le contrat tient. */
export function exchanges(): Exchange[] {
  return new ExchangeBook().run();
}

/** Ce qu'on sait d'un message : émis, écouté, et ce que la branche y change. */
interface MessageFacts {
  sent: boolean;
  heard: boolean;
  moved: boolean;
  fresh: boolean;
  touched: boolean;
}

function messageState(message: MessageFacts) {
  if (!message.sent) return 'Sans émetteur';
  if (message.moved) return 'Contrat modifié';
  if (!message.heard) return 'Personne n’écoute';

  return message.fresh ? 'Nouveau' : 'Intact';
}

function messageText(message: MessageFacts): string {
  if (!message.sent) return 'Ce message est attendu, mais aucun module du dépôt ne l’envoie.';
  if (!message.heard)
    return 'Émis, mais aucun module de ce dépôt ne l’écoute. Normal si le lecteur est ailleurs.';
  if (message.moved) return 'La forme du message change avec cette branche.';
  if (message.touched) return 'Le contrat tient. Un module s’y branche avec cette branche.';

  return REVIEW ? 'Le contrat n’a pas changé.' : 'L’émetteur et les lecteurs sont reliés.';
}

function servedText(moved: boolean, added: boolean, called: boolean): string {
  if (moved) return 'La forme des données change avec cette branche.';
  if (added) return 'Ajoutée par cette branche.';
  if (!called) return 'Aucun module de ce dépôt ne l’appelle. Normal si l’appelant est ailleurs.';

  return REVIEW ? 'Le contrat n’a pas changé.' : 'Les deux côtés sont reliés.';
}

class ExchangeBook {
  private readonly out: Omit<Exchange, 'point'>[] = [];
  private readonly taken = new Set<InterfaceRow>();
  private readonly channels = group(
    VIEW.interfaces.filter((point) => point.kind === 'message'),
    (point) => point.channel ?? point.label,
  );

  run(): Exchange[] {
    if (cache) return cache;

    this.addRemoved();
    this.addMessages();
    this.addServed();
    this.addOrphans();

    cache = this.out
      .map((exchange) => ({ ...exchange, point: this.point(exchange) }))
      .sort(
        (first, second) =>
          Number(second.bad) - Number(first.bad) ||
          Number(!!second.to.length && !!second.from.length) -
            Number(!!first.to.length && !!first.from.length),
      );

    return cache;
  }

  private readonly change = (point: InterfaceRow) =>
    REVIEW?.interfaces.find(
      (interfaceChange) =>
        interfaceChange.status !== 'supprimée' &&
        interfaceChange.label === point.label &&
        interfaceChange.role === point.role &&
        interfaceChange.projectId === point.project,
    );

  private addRemoved(): void {
    for (const interfaceChange of REVIEW?.interfaces.filter(
      (interfaceChange) =>
        interfaceChange.status === 'supprimée' &&
        (interfaceChange.role === 'server' || interfaceChange.role === 'publish'),
    ) ?? []) {
      if (
        interfaceChange.kind === 'message' &&
        this.channels.get(interfaceChange.channel!)?.some((point) => point.role === 'publish')
      )
        continue;

      this.addRemovedPoint(interfaceChange);
    }
  }

  private addRemovedPoint(interfaceChange: InterfaceChange) {
    const calls = VIEW.interfaces.filter(
      (point) => point.label === interfaceChange.label && point.role !== interfaceChange.role,
    );

    calls.forEach((point) => this.taken.add(point));

    const after = interfaceChange.details
      .find((detail) => detail.startsWith(REPLACED_BY))
      ?.slice(REPLACED_BY.length);

    this.out.push({
      key: `r|${interfaceChange.label}|${interfaceChange.projectId}`,
      name: interfaceChange.channel ?? interfaceChange.label,
      kind: interfaceChange.kind,
      from: [interfaceChange.projectId],
      to: calls.length
        ? unique(calls.map((point) => point.project))
        : VIEW.projects
            .filter((project) => interfaceChange.consumers.includes(project.name))
            .map((project) => project.id),
      state: interfaceChange.breaking ? 'Rupture' : 'Retirée',
      bad: interfaceChange.breaking,
      cut: true,
      before: interfaceChange.label,
      after: after ?? 'retirée',
      text: interfaceChange.breaking
        ? after
          ? 'L’adresse a changé. Les appelants utilisent encore l’ancienne.'
          : 'Elle a disparu, et quelqu’un l’utilise encore.'
        : 'La branche la retire, personne ne l’utilisait ici.',
      notes: interfaceChange.details.filter((detail) => !detail.startsWith('remplacée')),
      sites: [source(interfaceChange), ...calls.map(source)],
      shape: shaped(calls),
      expected: true,
    });
  }

  private addMessages(): void {
    for (const [change, points] of this.channels) {
      const give = points.filter((point) => point.role === 'publish');
      const take = points.filter((point) => point.role === 'subscribe' && !this.taken.has(point));

      if (!give.length && !take.length) continue;
      const changed = points.map(this.change).find(Boolean);
      const moved = changed?.status === 'contrat modifié';

      const facts: MessageFacts = {
        sent: !!give.length,
        heard: !!take.length,
        moved,
        fresh: give.every((point) => this.change(point)?.status === 'ajoutée'),
        touched: !!changed,
      };

      this.out.push({
        key: `m|${change}`,
        name: change,
        kind: 'message',
        tech: points[0].tech,
        from: unique(give.map((point) => point.project)),
        to: unique(take.map((point) => point.project)),
        state: messageState(facts),
        bad: !give.length || !!changed?.breaking,
        text: messageText(facts),
        notes: moved ? changed.details : [],
        sites: [...give, ...take].map(source),
        shape: shaped(give),
      });
    }
  }

  private addServed(): void {
    for (const point of VIEW.interfaces)
      if (point.role === 'server') {
        const to = unique(
          VIEW.links
            .filter((reference) => reference.kind !== 'library' && reference.target === point.key)
            .map((reference) => (reference.to === point.project ? reference.from : reference.to)),
        );

        const change = this.change(point);
        const moved = change?.status === 'contrat modifié';
        const added = change?.status === 'ajoutée';

        this.out.push({
          key: `s|${point.key}`,
          name: point.label,
          kind: point.kind,
          tech: point.tech,
          from: [point.project],
          to,
          state: moved ? 'Contrat modifié' : added ? 'Nouvelle' : to.length ? 'Intact' : 'Sans appelant ici',
          bad: !!change?.breaking,
          text: servedText(moved, added, !!to.length),
          notes: moved ? change.details : [],
          sites: [
            source(point),
            ...VIEW.interfaces
              .filter(
                (otherPoint) =>
                  otherPoint.role === 'client' &&
                  VIEW.links.some(
                    (reference) => reference.target === point.key && this.seenBy(reference, otherPoint),
                  ),
              )
              .map(source),
          ],
          shape: point.shape as Record<string, string>,
        });
      }
  }

  private addOrphans(): void {
    const alone = VIEW.interfaces.filter(
      (point) =>
        point.role === 'client' &&
        !this.taken.has(point) &&
        !VIEW.links.some(
          (reference) =>
            reference.kind === point.kind &&
            reference.from === point.project &&
            this.seenBy(reference, point),
        ),
    );

    for (const [key, points] of group(alone, (point) => `${point.host ?? ''}|${point.label}`)) {
      const { host } = points[0];

      const missing = VIEW.findings.some(
        (finding) =>
          finding.rule === 'APPEL-SANS-ROUTE' &&
          finding.locs.some((location) =>
            points.some((point) => point.loc.file === location.file && point.loc.line === location.line),
          ),
      );

      this.out.push({
        key: `c|${key}`,
        name: points[0].label,
        kind: points[0].kind,
        tech: points[0].tech,
        from: [],
        to: unique(points.map((point) => point.project)),
        state: missing ? 'Sans route' : host ? 'Externe' : 'Route non trouvée',
        outside: host,
        bad: missing,
        text: host
          ? `L’appel sort du dépôt, vers ${host}.`
          : 'archlens n’a pas trouvé, dans ce dépôt, la route qui répond à cette adresse.',
        notes: [],
        sites: points.map(source),
        shape: shaped(points),
      });
    }
  }

  private seenBy(reference: (typeof VIEW.links)[number], point: InterfaceRow): boolean {
    return reference.evidence.some(
      (location) => location.file === point.loc.file && location.line === point.loc.line,
    );
  }

  private point(exchange: Omit<Exchange, 'point'>): number {
    return exchange.bad
      ? points.findIndex(
          ({ finding }) =>
            EXCHANGE_RULE.test(finding.rule) &&
            finding.locs.some((location) =>
              exchange.sites.some(
                (site) => site.loc?.file === location.file && site.loc.line === location.line,
              ),
            ),
        )
      : -1;
  }
}

export const KINDS: Record<string, [string, string]> = {
  http: ['Routes REST', 'Route REST'],
  message: ['Messages', 'Message'],
  grpc: ['Appels gRPC', 'Appel gRPC'],
};
