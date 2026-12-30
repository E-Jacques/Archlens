import { uniq } from '../lib/text.ts';
import { points, R, V, type InterfaceRow, type Loc } from './data.ts';

const REPLACED_BY = 'remplacée par ';

const EXCHANGE_RULE = /^(INTERFACE|CANAL|CONTRAT|APPEL)/;

interface Site {
  project: string;
  handler?: string;
  loc?: Loc;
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

const group = <T>(xs: T[], key: (x: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();

  for (const x of xs) {
    const k = key(x);

    (m.get(k) ?? m.set(k, []).get(k)!).push(x);
  }

  return m;
};

const shaped = (xs: InterfaceRow[]) =>
  (xs.find((i) => Object.keys(i.shape).length)?.shape ?? {}) as Record<string, string>;

const src = (i: { project?: string; projectId?: string; handler?: string; loc?: Loc }): Site => ({
  project: i.projectId ?? i.project!,
  handler: i.handler,
  loc: i.loc,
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

function messageState(m: MessageFacts) {
  if (!m.sent) return 'Sans émetteur';
  if (m.moved) return 'Contrat modifié';
  if (!m.heard) return 'Personne n’écoute';

  return m.fresh ? 'Nouveau' : 'Intact';
}

function messageText(m: MessageFacts): string {
  if (!m.sent) return 'Ce message est attendu, mais aucun module du dépôt ne l’envoie.';
  if (!m.heard) return 'Émis, mais aucun module de ce dépôt ne l’écoute. Normal si le lecteur est ailleurs.';
  if (m.moved) return 'La forme du message change avec cette branche.';
  if (m.touched) return 'Le contrat tient. Un module s’y branche avec cette branche.';

  return R ? 'Le contrat n’a pas changé.' : 'L’émetteur et les lecteurs sont reliés.';
}

function servedText(moved: boolean, added: boolean, called: boolean): string {
  if (moved) return 'La forme des données change avec cette branche.';
  if (added) return 'Ajoutée par cette branche.';
  if (!called) return 'Aucun module de ce dépôt ne l’appelle. Normal si l’appelant est ailleurs.';

  return R ? 'Le contrat n’a pas changé.' : 'Les deux côtés sont reliés.';
}

class ExchangeBook {
  private readonly out: Omit<Exchange, 'point'>[] = [];
  private readonly taken = new Set<InterfaceRow>();
  private readonly channels = group(
    V.interfaces.filter((i) => i.kind === 'message'),
    (i) => i.channel ?? i.label,
  );

  run(): Exchange[] {
    if (cache) return cache;

    this.addRemoved();
    this.addMessages();
    this.addServed();
    this.addOrphans();

    cache = this.out
      .map((x) => ({ ...x, point: this.point(x) }))
      .sort(
        (a, b) =>
          Number(b.bad) - Number(a.bad) ||
          Number(!!b.to.length && !!b.from.length) - Number(!!a.to.length && !!a.from.length),
      );

    return cache;
  }

  private readonly change = (i: InterfaceRow) =>
    R?.interfaces.find(
      (x) =>
        x.status !== 'supprimée' && x.label === i.label && x.role === i.role && x.projectId === i.project,
    );

  private addRemoved(): void {
    for (const x of R?.interfaces.filter(
      (x) => x.status === 'supprimée' && (x.role === 'server' || x.role === 'publish'),
    ) ?? []) {
      if (x.kind === 'message' && this.channels.get(x.channel!)?.some((i) => i.role === 'publish')) continue;
      const calls = V.interfaces.filter((i) => i.label === x.label && i.role !== x.role);

      calls.forEach((c) => this.taken.add(c));
      const after = x.details.find((d) => d.startsWith(REPLACED_BY))?.slice(REPLACED_BY.length);

      this.out.push({
        key: `r|${x.label}|${x.projectId}`,
        name: x.channel ?? x.label,
        kind: x.kind,
        from: [x.projectId],
        to: calls.length
          ? uniq(calls.map((c) => c.project))
          : V.projects.filter((p) => x.consumers.includes(p.name)).map((p) => p.id),
        state: x.breaking ? 'Rupture' : 'Retirée',
        bad: x.breaking,
        cut: true,
        before: x.label,
        after: after ?? 'retirée',
        text: x.breaking
          ? after
            ? 'L’adresse a changé. Les appelants utilisent encore l’ancienne.'
            : 'Elle a disparu, et quelqu’un l’utilise encore.'
          : 'La branche la retire, personne ne l’utilisait ici.',
        notes: x.details.filter((d) => !d.startsWith('remplacée')),
        sites: [src(x), ...calls.map(src)],
        shape: shaped(calls),
        expected: true,
      });
    }
  }

  private addMessages(): void {
    for (const [c, xs] of this.channels) {
      const give = xs.filter((i) => i.role === 'publish');
      const take = xs.filter((i) => i.role === 'subscribe' && !this.taken.has(i));

      if (!give.length && !take.length) continue;
      const ch = xs.map(this.change).find(Boolean);
      const moved = ch?.status === 'contrat modifié';

      const facts: MessageFacts = {
        sent: !!give.length,
        heard: !!take.length,
        moved,
        fresh: give.every((i) => this.change(i)?.status === 'ajoutée'),
        touched: !!ch,
      };

      this.out.push({
        key: `m|${c}`,
        name: c,
        kind: 'message',
        tech: xs[0].tech,
        from: uniq(give.map((i) => i.project)),
        to: uniq(take.map((i) => i.project)),
        state: messageState(facts),
        bad: !give.length || !!ch?.breaking,
        text: messageText(facts),
        notes: moved ? ch.details : [],
        sites: [...give, ...take].map(src),
        shape: shaped(give),
      });
    }
  }

  private addServed(): void {
    for (const i of V.interfaces)
      if (i.role === 'server') {
        const to = uniq(
          V.links
            .filter((l) => l.kind !== 'library' && l.target === i.key)
            .map((l) => (l.to === i.project ? l.from : l.to)),
        );

        const ch = this.change(i);
        const moved = ch?.status === 'contrat modifié';
        const added = ch?.status === 'ajoutée';

        this.out.push({
          key: `s|${i.key}`,
          name: i.label,
          kind: i.kind,
          tech: i.tech,
          from: [i.project],
          to,
          state: moved ? 'Contrat modifié' : added ? 'Nouvelle' : to.length ? 'Intact' : 'Sans appelant ici',
          bad: !!ch?.breaking,
          text: servedText(moved, added, !!to.length),
          notes: moved ? ch.details : [],
          sites: [
            src(i),
            ...V.interfaces
              .filter(
                (c) => c.role === 'client' && V.links.some((l) => l.target === i.key && this.seenBy(l, c)),
              )
              .map(src),
          ],
          shape: i.shape as Record<string, string>,
        });
      }
  }

  private addOrphans(): void {
    const alone = V.interfaces.filter(
      (i) =>
        i.role === 'client' &&
        !this.taken.has(i) &&
        !V.links.some((l) => l.kind === i.kind && l.from === i.project && this.seenBy(l, i)),
    );

    for (const [k, xs] of group(alone, (i) => `${i.host ?? ''}|${i.label}`)) {
      const { host } = xs[0];

      const missing = V.findings.some(
        (f) =>
          f.rule === 'APPEL-SANS-ROUTE' &&
          f.locs.some((l) => xs.some((x) => x.loc.file === l.file && x.loc.line === l.line)),
      );

      this.out.push({
        key: `c|${k}`,
        name: xs[0].label,
        kind: xs[0].kind,
        tech: xs[0].tech,
        from: [],
        to: uniq(xs.map((i) => i.project)),
        state: missing ? 'Sans route' : host ? 'Externe' : 'Route non trouvée',
        outside: host,
        bad: missing,
        text: host
          ? `L’appel sort du dépôt, vers ${host}.`
          : 'archlens n’a pas trouvé, dans ce dépôt, la route qui répond à cette adresse.',
        notes: [],
        sites: xs.map(src),
        shape: shaped(xs),
      });
    }
  }

  private seenBy(l: (typeof V.links)[number], c: InterfaceRow): boolean {
    return l.evidence.some((e) => e.file === c.loc.file && e.line === c.loc.line);
  }

  private point(x: Omit<Exchange, 'point'>): number {
    return x.bad
      ? points.findIndex(
          ({ f }) =>
            EXCHANGE_RULE.test(f.rule) &&
            f.locs.some((l) => x.sites.some((s) => s.loc?.file === l.file && s.loc.line === l.line)),
        )
      : -1;
  }
}

export const KINDS: Record<string, [string, string]> = {
  http: ['Routes REST', 'Route REST'],
  message: ['Messages', 'Message'],
  grpc: ['Appels gRPC', 'Appel gRPC'],
};
