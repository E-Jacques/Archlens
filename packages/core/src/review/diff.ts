import { depth } from '../analysis/projects.ts';
import { isSure } from '../patterns/clues.ts';
import type {
  DecisionOption,
  Finding,
  Fn,
  InterfacePoint,
  Loc,
  ModuleRef,
  PatternInstance,
  Project,
  ProjectLink,
  Severity,
  Snapshot,
  TypeDecl,
} from '../model.ts';
import { SEVERITIES } from '../model.ts';
import { matchHttp, messageMatches } from '../analysis/interfaces.ts';
import { head as headOf } from '../analysis/index.ts';
import { DEFAULTS, type Config } from '../config.ts';
import { isSource, isTest } from '../extract/index.ts';
import type { Diagram } from '../mermaid/parse.ts';
import type { RawChange } from '../source/tree.ts';
import { audit, projectName, type KeyedFinding } from './audit.ts';

const OPTIONAL_TYPE = /\?$|Option|Optional/;
const LAST_WORD = /[A-Z][a-z]+$/;

const BUILD_FILE =
  /(^|\/)(pom\.xml|Cargo\.toml|package\.json|project\.json|nx\.json|(build|settings)\.gradle(\.kts)?|tsconfig[\w.-]*\.json|pnpm-workspace\.yaml|(docker-)?compose[\w.-]*\.ya?ml|archlens\.json|\.?eslint.*)$/;

export interface FileChange extends RawChange {
  project: string;
  /** `structure` : à lire. `interne` : aucun effet visible hors du fichier. */
  impact: 'structure' | 'interne' | 'build' | 'test' | 'autre';
  reasons: string[];
  weight: number;
}

export interface TypeChange {
  type: TypeDecl;
  /** Sa version d'avant, s'il a été déplacé ou modifié. */
  old?: TypeDecl;
  status: 'ajouté' | 'supprimé' | 'déplacé' | 'modifié';
  from?: string;
  details: string[];
  dependents: number;
}

export interface InterfaceChange {
  status: 'ajoutée' | 'supprimée' | 'contrat modifié';
  point: InterfacePoint;
  details: string[];
  breaking: boolean;
  /** Modules consommateurs connus. */
  consumers: string[];
}

export interface Review {
  base: Snapshot;
  head: Snapshot;
  mergeBase?: string;
  files: FileChange[];
  modules: { added: Project[]; removed: Project[]; reparented: { project: Project; from?: string }[] };
  refs: { added: ModuleRef[]; removed: ModuleRef[] };
  links: { added: ProjectLink[]; removed: ProjectLink[] };
  types: TypeChange[];
  interfaces: InterfaceChange[];
  patterns: {
    added: PatternInstance[];
    removed: PatternInstance[];
    changed: { before: PatternInstance; after: PatternInstance; details: string[] }[];
  };
  findings: Finding[];
  /** Constats présents dans la base et disparus. */
  resolved: Finding[];
  /** Constats déjà présents dans la base : non imputables à ce diff. */
  preexisting: number;
  verdict: { level: 'bloquant' | 'à discuter' | 'fluide'; text: string };
}

const uniqLocs = (ls: Loc[]) =>
  ls.filter((l, i) => ls.findIndex((m) => m.file === l.file && m.line === l.line) === i);

export const msig = (m: Fn) =>
  `${m.name}(${m.params.map((p) => p.type || p.name).join(', ')})${m.ret ? `: ${m.ret}` : ''}`;
const visible = (t: TypeDecl) => t.methods.filter((m) => m.visibility !== 'private' && m.name !== '<init>');

function typeDetails(a: TypeDecl, b: TypeDecl): string[] {
  const d: string[] = [];

  const cmp = (label: string, x: string[], y: string[]) => {
    const [sx, sy] = [new Set(x), new Set(y)];

    for (const v of sy) if (!sx.has(v)) d.push(`+ ${label} ${v}`);
    for (const v of sx) if (!sy.has(v)) d.push(`− ${label} ${v}`);
  };

  cmp('étend', a.extends, b.extends);
  cmp('implémente', a.implements, b.implements);
  cmp('méthode', visible(a).map(msig), visible(b).map(msig));

  cmp(
    'champ',
    a.fields.map((f) => `${f.name}: ${f.type}`),
    b.fields.map((f) => `${f.name}: ${f.type}`),
  );

  cmp('variante', a.variants, b.variants);
  const ann = (t: TypeDecl) => t.annotations.map((x) => x.text);

  cmp('annotation', ann(a), ann(b));
  if (a.isAbstract !== b.isAbstract) d.push(b.isAbstract ? 'devient abstrait' : 'devient concret');
  if (a.isExported !== b.isExported)
    d.push(b.isExported ? 'devient visible hors du fichier' : 'n’est plus exporté');

  return d;
}

const similar = (a: TypeDecl, b: TypeDecl) => {
  const names = (t: TypeDecl) =>
    new Set([...t.fields.map((f) => f.name), ...t.variants, ...visible(t).map((m) => m.name)]);

  const [x, y] = [names(a), names(b)];

  if (!x.size && !y.size) return 1;
  const inter = [...x].filter((v) => y.has(v)).length;

  return inter / (x.size + y.size - inter);
};

const GENERIC =
  /^(Props|State|Config|Options|Error|Builder|Params|Result|Response|Request|Context|Args|App|Main|Application|Constants|Utils?|Type|Kind|Item|Node|Entry|Key|Inner|Holder)$/;

const refKey = (r: { from: string; to: string }) => `${r.from}>${r.to}`;
const linkKey = (l: ProjectLink) => `${l.kind}|${l.from}>${l.to}|${l.kind === 'library' ? '' : l.label}`;

export function review(
  base: Snapshot,
  head: Snapshot,
  changes: RawChange[],
  config: Config = DEFAULTS,
  reference?: Diagram,
): Review {
  const findings: Finding[] = [];

  const name = (id: string) =>
    head.projects.some((p) => p.id === id) ? projectName(head, id) : projectName(base, id);

  // ---- Modules et références
  const pid = (s: Snapshot) => new Map(s.projects.map((p) => [p.id, p]));
  const [bp, hp] = [pid(base), pid(head)];

  const modules: Review['modules'] = {
    added: head.projects.filter((p) => !bp.has(p.id)),
    removed: base.projects.filter((p) => !hp.has(p.id)),
    reparented: head.projects
      .filter((p) => bp.has(p.id) && bp.get(p.id)!.parent !== p.parent)
      .map((project) => ({ project, from: bp.get(project.id)!.parent })),
  };

  const real = (r: ModuleRef) => r.status !== 'structurelle';

  const minus = <T>(a: T[], b: T[], k: (x: T) => string) => {
    const s = new Set(b.map(k));
    const seen = new Set<string>();

    return a.filter((x) => !s.has(k(x)) && !seen.has(k(x)) && seen.add(k(x)));
  };

  const refs = {
    added: minus(head.refs.filter(real), base.refs.filter(real), refKey),
    removed: minus(base.refs.filter(real), head.refs.filter(real), refKey),
  };

  const links = {
    added: minus(head.links, base.links, linkKey),
    removed: minus(base.links, head.links, linkKey),
  };

  // ---- Types
  const types: TypeChange[] = [];
  const bt = new Map(base.types.map((t) => [t.id, t]));
  const ht = new Map(head.types.map((t) => [t.id, t]));
  const usedBy = (s: Snapshot, t: TypeDecl) => s.metrics[t.id]?.fanIn ?? 0;
  const gone = base.types.filter((t) => !ht.has(t.id));
  const fresh = head.types.filter((t) => !bt.has(t.id));
  const moved = new Set<TypeDecl>();

  for (const t of fresh) {
    const old = gone
      .filter((g) => !moved.has(g) && g.name === t.name && g.lang === t.lang && similar(g, t) >= 0.5)
      .sort((a, b) => similar(b, t) - similar(a, t))[0];

    if (old) {
      moved.add(old);
      const here = (x: TypeDecl) => `${name(x.project)} › ${x.module}`;

      types.push({
        type: t,
        old,
        status: 'déplacé',
        from: here(old) === here(t) ? old.file : here(old),
        details: typeDetails(old, t),
        dependents: usedBy(head, t),
      });
    } else types.push({ type: t, status: 'ajouté', details: [], dependents: usedBy(head, t) });
  }

  for (const t of gone)
    if (!moved.has(t)) types.push({ type: t, status: 'supprimé', details: [], dependents: usedBy(base, t) });

  for (const t of head.types) {
    const o = bt.get(t.id);
    const details = o ? typeDetails(o, t) : [];

    if (details.length)
      types.push({ type: t, old: o, status: 'modifié', details, dependents: usedBy(head, t) });
  }

  types.sort((a, b) => b.dependents - a.dependents || a.type.name.localeCompare(b.type.name));

  // ---- Interfaces
  const interfaces: InterfaceChange[] = [];

  const lostPoints: { p: InterfacePoint; twin?: InterfacePoint; still: InterfacePoint[]; lost: string[] }[] =
    [];

  const consumers = (s: Snapshot, p: InterfacePoint): InterfacePoint[] =>
    p.role === 'server'
      ? s.interfaces.filter(
          (c) =>
            c.role === 'client' &&
            c.kind === p.kind &&
            c.project !== p.project &&
            (p.kind === 'grpc'
              ? c.label === p.label
              : matchHttp(s.interfaces, s.projects, c).some((m) => m.server.key === p.key)),
        )
      : p.role === 'publish'
        ? s.interfaces.filter(
            (c) => c.role === 'subscribe' && c.project !== p.project && messageMatches(p, c),
          )
        : [];

  const names = (ps: InterfacePoint[]) => [...new Set(ps.map((p) => name(p.project)))];
  const bi = new Map(base.interfaces.map((p) => [p.key, p]));
  const hi = new Map(head.interfaces.map((p) => [p.key, p]));

  for (const p of head.interfaces)
    if (!bi.has(p.key))
      interfaces.push({
        status: 'ajoutée',
        point: p,
        details: [`traité par ${p.handler}`],
        breaking: false,
        consumers: names(consumers(head, p)),
      });

  for (const p of base.interfaces) {
    const n = hi.get(p.key);

    if (!n) {
      const provider = p.role === 'server' || p.role === 'publish';

      // Même traitement sous une autre adresse : c'est un renommage.
      const twin = head.interfaces.find(
        (x) =>
          x.project === p.project &&
          x.role === p.role &&
          x.kind === p.kind &&
          x.handler === p.handler &&
          !bi.has(x.key),
      );

      const before = consumers(base, p);

      // Un consommateur migré dans le même diff n'est plus en danger.
      const still = before.filter(
        (c) =>
          hi.has(c.key) &&
          !(
            p.kind === 'message' &&
            head.interfaces.some((x) => x.role === 'publish' && messageMatches(x, hi.get(c.key)!))
          ),
      );

      interfaces.push({
        status: 'supprimée',
        point: p,
        details: twin ? [`remplacée par ${twin.label}`] : [],
        breaking: provider && still.length > 0,
        consumers: names(still),
      });

      if (!provider) continue;
      const lost = twin ? Object.keys(p.shape).filter((k) => !(k in twin.shape)) : [];

      if (lost.length) interfaces.at(-1)!.details.push(`champs retirés : ${lost.join(', ')}`);
      lostPoints.push({ p, twin, still, lost });
      continue;
    }

    if (p.role === 'client') continue;
    const details: string[] = [];
    let breaking = false;

    for (const [k, v] of Object.entries(p.shape)) {
      if (!(k in n.shape)) {
        details.push(`− ${k}`);
        if (!k.startsWith('requête')) breaking = true;
      } else if (n.shape[k] !== v) {
        details.push(`~ ${k} : ${v} → ${n.shape[k]}`);
        breaking = true;
      }
    }

    for (const [k, v] of Object.entries(n.shape))
      if (!(k in p.shape)) {
        details.push(`+ ${k} : ${v}`);
        if (k.startsWith('requête') && !OPTIONAL_TYPE.test(v)) breaking = true;
      }

    if (!details.length) continue;
    const cs = consumers(head, n);

    interfaces.push({ status: 'contrat modifié', point: n, details, breaking, consumers: names(cs) });
    if (breaking)
      findings.push({
        rule: 'CONTRAT-MODIFIE',
        severity: cs.length ? 'haute' : 'moyenne',
        title: `Contrat modifié : ${n.label} (${name(n.project)})`,
        detail: `${details.slice(0, 6).join(' · ')}.${cs.length ? ` Consommé par ${names(cs).join(', ')}.` : ''}`,
        locs: [n.loc, ...cs.map((c) => c.loc)].slice(0, 5),
        recommendation:
          'Vérifier que chaque consommateur tolère ce changement ; préférer un ajout optionnel à un retrait.',
      });
  }

  // Un seul point par module et par nature : dix routes renommées sont une seule décision.
  for (const kind of ['http', 'grpc', 'message'] as const)
    for (const project of new Set(lostPoints.filter((x) => x.p.kind === kind).map((x) => x.p.project))) {
      const g = lostPoints.filter((x) => x.p.kind === kind && x.p.project === project);
      const broken = g.filter((x) => x.still.length);
      const still = broken.flatMap((x) => x.still);
      const what = kind === 'http' ? 'route' : kind === 'grpc' ? 'service gRPC' : 'canal';

      const plural =
        g.length > 1 ? (kind === 'message' ? 'canaux' : kind === 'grpc' ? 'services gRPC' : 'routes') : what;

      const renamed = g.every((x) => x.twin);
      const lost = [...new Set(g.flatMap((x) => x.lost))];

      findings.push({
        rule: 'INTERFACE-SUPPRIMEE',
        severity: still.length ? 'critique' : kind === 'message' ? 'moyenne' : 'haute',
        title: `${name(project)} ${renamed ? 'déplace' : 'retire'} ${g.length} ${plural}${still.length ? ` encore utilisée${broken.length > 1 ? 's' : ''} par ${names(still).join(', ')}`.replace('utilisée', kind === 'http' ? 'utilisée' : 'utilisé') : ''}`,
        detail: `${g
          .slice(0, 8)
          .map((x) => `${x.p.label}${x.twin ? ` → ${x.twin.label}` : ''}`)
          .join(
            ' ; ',
          )}${g.length > 8 ? ` (+${g.length - 8})` : ''}.${lost.length ? ` Champs également retirés : ${lost.join(', ')}.` : ''} ${still.length ? `Appels restants : ${[...new Set(still.map((c) => `\`${c.handler}\``))].slice(0, 5).join(', ')}.` : 'Aucun consommateur restant dans ce dépôt ; des clients externes restent possibles.'}`,
        locs: uniqLocs([...still.map((c) => c.loc), ...g.map((x) => x.twin?.loc ?? x.p.loc)]).slice(0, 6),
        recommendation: still.length
          ? 'Migrer les consommateurs dans la même livraison, ou garder les deux versions le temps de la transition.'
          : 'Vérifier les journaux d’accès avant de retirer.',
        decision: {
          question: `Comment faire évoluer l’interface de ${name(project)} sans casser ses clients ?`,
          options: [
            {
              name: 'Faire coexister les deux versions',
              pros: ['Déploiements indépendants', 'Retour arrière simple'],
              cons: ['Double maintenance jusqu’au retrait'],
            },
            {
              name: 'Migrer tout d’un coup',
              pros: ['Pas de code transitoire'],
              cons: ['Déploiement coordonné', 'Indisponibilité si l’ordre est mauvais'],
            },
          ],
        },
      });
    }

  // ---- Patterns
  const pk = (p: PatternInstance) => `${p.key}|${p.variant ?? ''}`;
  // Une piste n'est pas un pattern apparu ou disparu.
  const sure = (s: Snapshot) => s.patterns.filter(isSure);
  const bpt = new Map(sure(base).map((p) => [pk(p), p]));

  const patterns: Review['patterns'] = {
    added: minus(sure(head), sure(base), pk),
    removed: minus(sure(base), sure(head), pk),
    changed: [],
  };

  for (const after of sure(head)) {
    const before = bpt.get(pk(after));

    if (!before) continue;
    const r = (p: PatternInstance) => new Set(p.roles.map((x) => `${x.role} ${x.name}`));
    const [x, y] = [r(before), r(after)];

    const details = [
      ...[...y].filter((v) => !x.has(v)).map((v) => `+ ${v}`),
      ...[...x].filter((v) => !y.has(v)).map((v) => `− ${v}`),
    ];

    if (details.length) patterns.changed.push({ before, after, details });
  }

  // ---- Constats propres au diff : nouveautés structurelles
  const opt = (n: string, pros: string[], cons: string[]): DecisionOption => ({ name: n, pros, cons });

  for (const p of modules.added.filter((x) => x.files > 0))
    findings.push({
      rule: 'NOUVEAU-MODULE',
      severity: 'info',
      title: `Nouveau module ${p.build} : ${p.name}`,
      detail: `${p.id} — ${p.files} fichier(s), ${p.types} type(s)${p.parent ? `, rattaché à ${name(p.parent)}` : ''}.`,
      locs: p.manifest ? [{ file: p.manifest, line: 1 }] : [],
      recommendation: 'Vérifier que son périmètre tient en une phrase et ne recoupe pas un module existant.',
      decision: {
        question: `${p.name} justifie-t-il un module à part ?`,
        options: [
          opt(
            'Module dédié',
            ['Frontière explicite', 'Cycle de vie propre'],
            ['Configuration et livraison supplémentaires'],
          ),
          opt(
            'Package dans un module existant',
            ['Moins de structure'],
            ['Frontière plus facile à franchir'],
          ),
        ],
      },
    });
  for (const r of refs.added.filter((x) => bp.has(x.from) && bp.has(x.to) && x.uses))
    findings.push({
      rule: 'NOUVELLE-DEPENDANCE',
      severity: 'faible',
      title: `Nouvelle dépendance : ${name(r.from)} → ${name(r.to)}`,
      detail: `${r.uses} fichier(s) concerné(s), ${r.declared.length ? `déclarée via ${[...new Set(r.declared.map((d) => d.via))].join(', ')}` : 'non déclarée'}.`,
      locs: r.declared.map((d) => ({ file: d.file, line: 1 })),
      recommendation: 'S’assurer que le sens de la dépendance suit l’architecture voulue.',
    });

  const techs = (s: Snapshot) =>
    new Set(
      s.interfaces.filter((i) => i.kind !== 'http').map((i) => (i.kind === 'message' ? i.tech : 'gRPC')),
    );

  for (const t of techs(head))
    if (!techs(base).has(t)) {
      const at = head.interfaces.filter(
        (i) => (i.kind === 'message' ? i.tech : i.kind === 'grpc' ? 'gRPC' : '') === t,
      );

      findings.push({
        rule: 'NOUVELLE-TECHNO',
        severity: 'moyenne',
        title: `Nouveau moyen de communication : ${t}`,
        detail: `Introduit par ${names(at).join(', ')} (${at
          .slice(0, 3)
          .map((i) => i.label)
          .join(', ')}).`,
        locs: at.slice(0, 3).map((i) => i.loc),
        recommendation:
          'Confirmer que les moyens déjà en place ne suffisent pas : une techno de plus à exploiter et surveiller.',
        decision: {
          question: `Adopter ${t} ?`,
          options: [
            opt(
              `Adopter ${t}`,
              ['Répond au besoin exprimé'],
              ['Exploitation, supervision et compétences à prévoir'],
            ),
            opt(
              'Réutiliser l’existant',
              ['Rien de nouveau à exploiter'],
              ['Compromis fonctionnels possibles'],
            ),
          ],
        },
      });
    }

  // ---- Organisation du dépôt
  const added = types.filter((t) => t.status === 'ajouté').map((t) => t.type);

  for (const t of added) {
    const nested = t.id.split('#')[1].includes('.') || t.id.includes('::');

    if (!GENERIC.test(t.name) && !nested) {
      const twins = head.types.filter(
        (o) => o !== t && o.lang === t.lang && o.name === t.name && !(added.includes(o) && o.id < t.id),
      );

      const same = twins.map((o) => ({ o, s: similar(o, t) })).sort((a, b) => b.s - a.s)[0];

      if (same)
        findings.push({
          rule: 'DOUBLON',
          severity: same.s >= 0.4 ? 'moyenne' : 'faible',
          title: `${t.name} existe déjà dans ${name(same.o.project)}`,
          detail: `Même nom, structure commune à ${Math.round(same.s * 100)} % : ${name(t.project)} › ${t.module} et ${name(same.o.project)} › ${same.o.module}.`,
          locs: [
            { file: t.file, line: t.line },
            { file: same.o.file, line: same.o.line },
          ],
          recommendation: 'Réutiliser le type existant, ou renommer si les concepts diffèrent.',
          decision: {
            question: `Un seul ${t.name} ou deux ?`,
            options: [
              opt(
                'Réutiliser l’existant',
                ['Une seule définition à faire évoluer'],
                ['Dépendance vers son module'],
              ),
              opt(
                'Garder deux types distincts',
                ['Contextes indépendants'],
                ['Conversions, et confusion si le nom reste identique'],
              ),
            ],
          },
        });
      else {
        const shape = (x: TypeDecl) =>
          x.fields
            .map((f) => `${f.name}:${f.type}`)
            .sort()
            .join();

        const copy =
          t.fields.length >= 4 &&
          head.types.find((o) => o !== t && o.lang === t.lang && !added.includes(o) && shape(o) === shape(t));

        if (copy)
          findings.push({
            rule: 'DOUBLON',
            severity: 'faible',
            title: `${t.name} a exactement les champs de ${copy.name}`,
            detail: `${t.fields.length} champs identiques.`,
            locs: [
              { file: t.file, line: t.line },
              { file: copy.file, line: copy.line },
            ],
            recommendation: 'Vérifier s’il s’agit du même concept.',
          });
      }
    }

    placement(t);

    const used =
      usedBy(head, t) > 0 ||
      head.files.some(
        (f) =>
          f.path !== t.file &&
          [...f.functions, f.top, ...f.types.flatMap((x) => x.methods)].some(
            (fn) => fn.refs.includes(t.name) || fn.params.some((p) => p.type.includes(t.name)),
          ),
      ) ||
      head.files
        .find((f) => f.path === t.file)!
        .functions.some(
          (fn) =>
            fn.refs.includes(t.name) ||
            (fn.ret ?? '').includes(t.name) ||
            fn.params.some((p) => p.type.includes(t.name)),
        );

    const wired =
      t.annotations.some((a) => a.name !== 'derive') ||
      t.methods.some((m) => m.name === 'main' || m.annotations.some((a) => a.name !== 'Override')) ||
      t.implements.length + t.extends.length > 0 ||
      t.kind === 'alias';

    if (!used && !wired && t.isExported)
      findings.push({
        rule: 'TYPE-ORPHELIN',
        severity: 'faible',
        title: `${t.name} n’est utilisé nulle part`,
        detail: `Ajouté dans ${name(t.project)} › ${t.module}, sans référence hors tests.`,
        locs: [{ file: t.file, line: t.line }],
        recommendation: 'Le brancher dans cette revue ou le retirer.',
      });
  }

  function placement(t: TypeDecl) {
    const mates = head.types.filter(
      (o) => o.project === t.project && o !== t && !added.includes(o) && !o.isAbstract,
    );

    const abs = [...t.implements, ...t.extends].map((x) => headOf(x));

    const sib = mates.filter((o) =>
      [...o.implements, ...o.extends].some(
        (x) => abs.includes(headOf(x)) && head.types.some((a) => a.name === headOf(x)),
      ),
    );

    const suffix = LAST_WORD.exec(t.name)?.[0];

    const fam =
      suffix && suffix !== t.name ? mates.filter((o) => o.name.endsWith(suffix) && o.name !== suffix) : [];

    const home = (g: TypeDecl[], min: number) => {
      const c = new Map<string, number>();

      g.forEach((o) => c.set(o.module, (c.get(o.module) ?? 0) + 1));
      const [m, n] = [...c].sort((a, b) => b[1] - a[1])[0] ?? [];

      return m && n! >= min && n! / g.length >= 0.75 && m !== t.module ? m : undefined;
    };

    const target = home(sib, 1) ?? home(fam, 3);

    if (target)
      findings.push({
        rule: 'RANGEMENT',
        severity: 'faible',
        title: `${t.name} semble mal rangé`,
        detail: `Placé dans \`${t.module}\`, alors que ses semblables (${(home(sib, 1) ? sib : fam)
          .slice(0, 3)
          .map((o) => o.name)
          .join(', ')}) sont dans \`${target}\`.`,
        locs: [{ file: t.file, line: t.line }],
        recommendation: `Déplacer vers \`${target}\`, ou expliquer l’exception.`,
      });
  }

  // ---- Constats d'audit apparus ou résolus
  const [ab, ah]: KeyedFinding[][] = [audit(base, config, reference), audit(head, config, reference)];
  const [kb, kh] = [new Set(ab.map((f) => f.key)), new Set(ah.map((f) => f.key))];
  const strip = ({ key: _k, ...f }: KeyedFinding): Finding => f;

  // L'appel cassé par un retrait de route est déjà couvert par INTERFACE-SUPPRIMEE.
  const covered = new Set(
    findings
      .filter((f) => f.rule === 'INTERFACE-SUPPRIMEE')
      .flatMap((f) => f.locs.map((l) => `${l.file}:${l.line}`)),
  );

  findings.push(
    ...ah
      .filter(
        (f) =>
          !kb.has(f.key) &&
          !(f.rule === 'APPEL-SANS-ROUTE' && covered.has(`${f.locs[0].file}:${f.locs[0].line}`)),
      )
      .map(strip),
  );

  findings.sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      a.rule.localeCompare(b.rule) ||
      a.title.localeCompare(b.title),
  );

  // ---- Tri des fichiers : à lire / à survoler
  const files = changes.map((c): FileChange => classify(c));

  files.sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path));

  function classify(c: RawChange[][number]): FileChange {
    const proj = [...head.projects, ...base.projects]
      .sort((a, b) => depth(b.id) - depth(a.id))
      .find((p) => p.id === '.' || c.path.startsWith(p.id + '/'))!;

    const f: FileChange = { ...c, project: proj.id, impact: 'autre', reasons: [], weight: 0 };

    if (!isSource(c.path)) {
      if (BUILD_FILE.test(c.path)) {
        f.impact = 'build';
        f.weight = 3;

        const mine = [
          ...refs.added.map((r) => ['+', r] as const),
          ...refs.removed.map((r) => ['−', r] as const),
        ].filter(([, r]) => r.from === proj.id);

        f.reasons = mine.map(([s, r]) => `${s} référence vers ${name(r.to)}`);
        if (modules.added.some((m) => m.manifest === c.path)) f.reasons.push('déclare un nouveau module');
        f.weight += f.reasons.length;
      }

      return f;
    }

    if (isTest(c.path)) return { ...f, impact: 'test' };
    const at = (p: string) => p === c.path || p === c.from;

    for (const i of interfaces)
      if (at(i.point.loc.file)) {
        f.reasons.push(`interface ${i.status} : ${i.point.label}`);
        f.weight += i.breaking ? 10 : 5;
      }

    for (const t of types)
      if (at(t.type.file)) {
        f.reasons.push(
          `${t.type.kind} ${t.type.name} ${t.status}${t.details.length ? ` (${t.details.slice(0, 3).join(', ')}${t.details.length > 3 ? '…' : ''})` : ''}`,
        );

        f.weight += 2 + Math.min(t.dependents, 10) / 2;
      }

    const fn = (s: Snapshot, p: string) =>
      new Set(
        s.files
          .find((x) => x.path === p)
          ?.functions.filter((x) => x.visibility === 'public')
          .map(msig) ?? [],
      );

    const [fa, fb] = [fn(base, c.from ?? c.path), fn(head, c.path)];

    for (const x of fb)
      if (!fa.has(x)) {
        f.reasons.push(`+ fonction exportée ${x}`);
        f.weight += 1;
      }

    for (const x of fa)
      if (!fb.has(x)) {
        f.reasons.push(`− fonction exportée ${x}`);
        f.weight += 1;
      }

    const deps = (s: Snapshot, p: string) =>
      new Set(s.files.find((x) => x.path === p)?.imports.map((i) => i.source) ?? []);

    const [da, db] = [deps(base, c.from ?? c.path), deps(head, c.path)];
    const nd = c.status === 'ajouté' ? [] : [...db].filter((x) => !da.has(x));

    if (nd.length) {
      f.reasons.push(`nouveaux imports : ${nd.slice(0, 3).join(', ')}${nd.length > 3 ? '…' : ''}`);
      f.weight += 1;
    }

    for (const x of findings)
      if (x.severity !== 'info' && x.locs.some((l) => l.file === c.path))
        f.weight += 5 - SEVERITIES.indexOf(x.severity);
    f.impact = f.reasons.length || c.status !== 'modifié' ? 'structure' : 'interne';

    return f;
  }

  const n = (s: Severity) => findings.filter((f) => f.severity === s).length;
  const level = n('critique') ? 'bloquant' : n('haute') || n('moyenne') ? 'à discuter' : 'fluide';

  const text =
    level === 'bloquant'
      ? `${n('critique')} rupture${n('critique') > 1 ? 's' : ''} à régler avant fusion.`
      : level === 'à discuter'
        ? `${n('haute') + n('moyenne')} point${n('haute') + n('moyenne') > 1 ? 's' : ''} d’architecture à trancher.`
        : 'Aucun point d’architecture bloquant détecté.';

  return {
    base,
    head,
    files,
    modules,
    refs,
    links,
    types,
    interfaces,
    patterns,
    findings,
    resolved: ab.filter((f) => !kh.has(f.key)).map(strip),
    preexisting: ah.filter((f) => kb.has(f.key)).length,
    verdict: { level, text },
  };
}
