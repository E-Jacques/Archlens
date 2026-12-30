import { escapeAll } from '../text.ts';
import type { Finding, InterfacePoint, Loc, Snapshot } from '../model.ts';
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

export const projectName = (s: Snapshot, id: string): string =>
  s.projects.find((p) => p.id === id)?.name ?? id;

export const packageLabel = (s: Snapshot, id: string): string => {
  const [p, m] =
    id.split('::').length > 1 ? [id.slice(0, id.indexOf('::')), id.slice(id.indexOf('::') + 2)] : [id, ''];

  return `${projectName(s, p)} › ${m}`;
};

const wild = (p: string) => new RegExp(`^${escapeAll(p, REGEX_SPECIAL).replace(STARS, '.*')}$`);

const RESTORE: Record<string, string> = {
  'Architecture hexagonale': 'Déclarer un port (interface) côté domaine et l’implémenter dans l’adaptateur.',
  'Clean Architecture': 'Déclarer une interface dans le cercle intérieur et l’implémenter à l’extérieur.',
  'Atomic Design': 'Recevoir l’élément par props (`children`), ou reclasser le composant au bon niveau.',
  'Feature-Sliced Design':
    'Remonter la composition dans une couche supérieure, ou descendre le code partagé dans `entities` ou `shared`.',
};

/** Constats sur un instantané, indépendamment de tout diff. `key` permet de comparer deux instantanés. */
export function audit(s: Snapshot, config: Config = DEFAULTS, reference?: Diagram): KeyedFinding[] {
  return new Auditor(s, config, reference).run();
}

class Auditor {
  private readonly snapshot: Snapshot;
  private readonly config: Config;
  private readonly reference: Diagram | undefined;
  private readonly out: KeyedFinding[] = [];

  constructor(s: Snapshot, config: Config = DEFAULTS, reference?: Diagram) {
    this.snapshot = s;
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
    for (const c of this.snapshot.projectCycles) {
      const ls = this.snapshot.links.filter(
        (l) => l.kind !== 'message' && c.includes(l.from) && c.includes(l.to),
      );

      this.add(c.join(), {
        rule: 'CYCLE-MODULES',
        severity: 'haute',
        title: `Cycle entre modules : ${c.map(this.name).join(' ↔ ')}`,
        detail: `Ces modules dépendent les uns des autres (${[...new Set(ls.map((l) => `${this.name(l.from)} → ${this.name(l.to)} [${l.kind}]`))].slice(0, MAX_LINKS).join(', ')}). Aucun ne peut être compris, livré ou testé seul.`,
        locs: ls.flatMap((l) => l.evidence.slice(0, 1)).slice(0, MAX_PLACES),
        recommendation:
          'Extraire la partie partagée dans un module tiers, ou inverser une dépendance par une interface ou un événement.',
        decision: {
          question: `Comment rompre le cycle ${c.map(this.name).join(' ↔ ')} ?`,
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
    for (const c of this.snapshot.moduleCycles) {
      const p = c[0].slice(0, c[0].indexOf('::'));
      const short = c.map((m) => m.slice(m.indexOf('::') + 2));

      const edges = this.snapshot.moduleEdges
        .filter((e) => c.includes(e.from) && c.includes(e.to))
        .sort((a, b) => a.weight - b.weight);

      this.add(c.join(), {
        rule: 'CYCLE-PACKAGES',
        severity: 'moyenne',
        title: `Cycle de packages dans ${this.name(p)} : ${short.slice(0, MAX_CYCLE_NAMES).join(' ↔ ')}${short.length > MAX_CYCLE_NAMES ? ` (+${short.length - MAX_CYCLE_NAMES})` : ''}`,
        detail: `Lien le plus faible, donc le plus simple à couper : ${edges[0] ? `${edges[0].from.slice(edges[0].from.indexOf('::') + 2)} → ${edges[0].to.slice(edges[0].to.indexOf('::') + 2)} (${edges[0].weight} fichier(s))` : 'inconnu'}.`,
        locs: edges[0] ? crossing(this.snapshot, edges[0].from, edges[0].to) : [],
        recommendation: 'Déplacer le type partagé, ou inverser le lien le plus faible.',
      });
    }
  }

  private checkBoundaries(): void {
    for (const v of this.snapshot.boundaryViolations)
      this.add(`${v.from}>${v.to}>${v.message}`, {
        rule: 'FRONTIERE-NX',
        severity: 'haute',
        title: `Frontière Nx franchie : ${this.name(v.from)} → ${this.name(v.to)}`,
        detail: `${v.message[0].toUpperCase()}${v.message.slice(1)}.`,
        locs: crossingProjects(this.snapshot, v.from, v.to),
        recommendation:
          'Passer par une librairie autorisée, ou faire évoluer la contrainte si la règle ne correspond plus à l’architecture voulue.',
        decision: {
          question: `${this.name(v.from)} doit-il pouvoir dépendre de ${this.name(v.to)} ?`,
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
    for (const r of this.snapshot.refs) {
      if (r.status === 'non déclarée')
        this.add(`${r.from}>${r.to}`, {
          rule: 'REF-NON-DECLAREE',
          severity: 'moyenne',
          title: `${this.name(r.from)} utilise ${this.name(r.to)} sans le déclarer`,
          detail: `${r.uses} fichier(s) référencent ce module, absent de ${this.snapshot.projects.find((p) => p.id === r.from)?.manifest || 'son manifeste'}.`,
          locs: crossingProjects(this.snapshot, r.from, r.to),
          recommendation: 'Déclarer la dépendance dans le manifeste, ou supprimer l’usage.',
        });
      if (r.status === 'déclarée non utilisée')
        this.add(`${r.from}>${r.to}`, {
          rule: 'REF-INUTILISEE',
          severity: 'faible',
          title: `${this.name(r.from)} déclare ${this.name(r.to)} sans l’utiliser`,
          detail:
            'Aucun import ni type de ce module n’est référencé par le code analysé (réflexion et ressources non vues).',
          locs: r.declared.map((d) => ({ file: d.file, line: 1 })),
          recommendation: 'Retirer la dépendance si elle n’est pas utilisée à l’exécution.',
        });
    }
  }

  private checkForbidden(): void {
    for (const rule of this.config.forbidden) {
      const [a, b] = [wild(rule.from), wild(rule.to)];

      const hit = (re: RegExp, id: string) =>
        [
          id.slice(id.indexOf('::') + 2),
          this.name(id.slice(0, id.indexOf('::'))),
          id.slice(0, id.indexOf('::')),
        ].some((x) => re.test(x));

      for (const e of this.snapshot.moduleEdges)
        if (hit(a, e.from) && hit(b, e.to))
          this.add(`${rule.from}>${rule.to}|${e.from}>${e.to}`, {
            rule: 'REGLE-INTERDITE',
            severity: 'haute',
            title: `Dépendance interdite : ${packageLabel(this.snapshot, e.from)} → ${packageLabel(this.snapshot, e.to)}`,
            detail: `Règle « ${rule.from} ↛ ${rule.to} »${rule.reason ? ` : ${rule.reason}` : ''}.`,
            locs: crossing(this.snapshot, e.from, e.to),
            recommendation: 'Respecter la règle, ou la modifier dans archlens.json avec une justification.',
          });
    }
  }

  private checkPatterns(): void {
    for (const p of this.snapshot.patterns)
      for (const v of p.violations ?? [])
        this.add(`${p.pattern}|${p.project}|${v.from}>${v.to}`, {
          rule: 'COUCHE-INVERSEE',
          severity: p.confidence === 'faible' ? 'faible' : p.confidence === 'haute' ? 'haute' : 'moyenne',
          title: `${p.pattern} : « ${v.fromLayer} » dépend de « ${v.toLayer} »`,
          detail: `\`${v.from}\` → \`${v.to}\` (${p.subject}). ${v.message}`,
          locs: v.locs,
          recommendation:
            RESTORE[p.pattern] ??
            'Inverser la dépendance, ou déplacer le code dans la couche qui correspond à son rôle.',
        });
  }

  private checkCalls(): void {
    // Interfaces
    for (const c of this.snapshot.interfaces.filter(
      (p) => p.kind === 'http' && p.role === 'client' && p.resolved,
    )) {
      const target = projectFromHints(
        this.snapshot.projects.filter((p) => p.files > 0),
        c.hints,
        c.host,
      );

      if (
        !target ||
        target.id === c.project ||
        matchHttp(this.snapshot.interfaces, this.snapshot.projects, c).length
      )
        continue;

      const routes = this.snapshot.interfaces.filter(
        (p) => p.kind === 'http' && p.role === 'server' && p.project === target.id,
      );

      if (!routes.length) continue;
      const near = nearest(c, routes);

      this.add(c.key, {
        rule: 'APPEL-SANS-ROUTE',
        severity: 'critique',
        title: `${this.name(c.project)} appelle ${c.label}, que ${target.name} n’expose pas`,
        detail: `Appel depuis \`${c.handler}\`.${near ? ` Route la plus proche : ${near.label} (\`${near.handler}\`).` : ''}`,
        locs: [c.loc, ...(near ? [near.loc] : [])],
        recommendation: 'Aligner l’appel et la route, ou conserver l’ancienne route pendant la migration.',
      });
    }
  }

  private checkChannels(): void {
    const subs = this.snapshot.interfaces.filter((p) => p.role === 'subscribe' && p.resolved);

    const pubs = this.snapshot.interfaces.filter((p) => p.role === 'publish' && p.resolved);

    for (const c of subs)
      if (pubs.length && !pubs.some((p) => messageMatches(p, c)))
        this.add(c.key, {
          rule: 'CANAL-SANS-EMETTEUR',
          severity: 'moyenne',
          title: `${this.name(c.project)} écoute « ${c.channel} », que personne n’émet ici`,
          detail: `Abonnement ${c.tech} dans \`${c.handler}\`. Normal si l’émetteur vit dans un autre dépôt.`,
          locs: [c.loc],
          recommendation: 'Vérifier l’orthographe du canal, ou documenter l’émetteur externe.',
        });

    for (const p of pubs)
      if (subs.length && !subs.some((c) => messageMatches(p, c)))
        this.add(p.key, {
          rule: 'CANAL-SANS-ABONNE',
          severity: 'faible',
          title: `${this.name(p.project)} émet sur « ${p.channel} » sans abonné ici`,
          detail: `Publication ${p.tech} dans \`${p.handler}\`.`,
          locs: [p.loc],
          recommendation: 'Confirmer l’existence d’un consommateur externe, sinon retirer l’émission.',
        });
  }

  private checkThresholds(): void {
    const th = this.config.thresholds;

    for (const t of this.snapshot.types) {
      const m = this.snapshot.metrics[t.id];

      const over = [
        m.methods > th.methods && `${m.methods} méthodes`,
        m.lines > th.lines && `${m.lines} lignes`,
        m.fanOut > th.fanOut && `${m.fanOut} dépendances`,
      ].filter(Boolean);

      if (over.length)
        this.add(t.id, {
          rule: 'TYPE-SURCHARGE',
          severity: 'faible',
          title: `${t.name} concentre beaucoup de responsabilités`,
          detail: `${over.join(', ')} (${this.name(t.project)} › ${t.module}).`,
          locs: [{ file: t.file, line: t.line }],
          recommendation: 'Identifier les groupes de méthodes qui changent ensemble et les séparer.',
        });
    }
  }

  private checkReference(): void {
    if (this.reference)
      for (const d of conform(this.snapshot, this.reference).deviations)
        this.add(d.key, {
          rule: 'ECART-ARCHI-CIBLE',
          severity: d.kind === 'imprévu' ? 'haute' : 'moyenne',
          title: d.title,
          detail: d.detail,
          locs: d.locs,
          recommendation:
            d.kind === 'imprévu'
              ? 'Corriger le code, ou mettre à jour le diagramme de référence si le lien est voulu.'
              : 'Compléter l’implémentation ou retirer l’élément du diagramme.',
        });
  }

  private add(key: string, f: Finding): number {
    return this.out.push({ key: `${f.rule}|${key}`, ...f });
  }
}

function nearest(c: InterfacePoint, routes: InterfacePoint[]): InterfacePoint | undefined {
  const seg = (p: string) => p.split('/').filter((x) => x && x !== '{}');
  const mine = seg(c.path!);

  return routes
    .map((point) => ({
      r: point,
      count:
        seg(point.path!).filter((x) => mine.includes(x)).length * 2 + (point.method === c.method ? 1 : 0),
    }))
    .filter((x) => x.count > 1)
    .sort((a, b) => b.count - a.count)[0]?.r;
}

/** Endroits où le package `from` référence le package `to`. */
export function crossing(s: Snapshot, from: string, to: string): Loc[] {
  const mod = (t: { project: string; module: string }) => `${t.project}::${t.module}`;

  const ls = edgesLoc(
    s,
    (t) => mod(t) === from,
    (t) => mod(t) === to,
  );

  return (ls.length ? ls : importsLoc(s, (f) => mod(f) === from, to)).slice(0, MAX_IMPORTS);
}

export function crossingProjects(s: Snapshot, from: string, to: string): Loc[] {
  const l = edgesLoc(
    s,
    (t) => t.project === from,
    (t) => t.project === to,
  );

  if (l.length) return l.slice(0, MAX_IMPORTS);
  const e = s.moduleEdges.find((x) => x.from.startsWith(`${from}::`) && x.to.startsWith(`${to}::`));

  return e
    ? s.files
        .filter((f) => `${f.project}::${f.module}` === e.from)
        .slice(0, 2)
        .map((f) => ({ file: f.path, line: 1 }))
    : [];
}

function edgesLoc(
  s: Snapshot,
  a: (t: Snapshot['types'][number]) => boolean,
  b: (t: Snapshot['types'][number]) => boolean,
): Loc[] {
  const by = new Map(s.types.map((t) => [t.id, t]));

  return s.typeEdges
    .filter((e) => a(by.get(e.from)!) && b(by.get(e.to)!))
    .map((e) => ({ file: by.get(e.from)!.file, line: by.get(e.from)!.line }));
}

const importsLoc = (s: Snapshot, a: (f: Snapshot['files'][number]) => boolean, to: string): Loc[] =>
  s.files
    .filter((f) => a(f) && f.imports.some((i) => i.source.includes(to.slice(to.indexOf('::') + 2))))
    .map((f) => ({ file: f.path, line: 1 }));
