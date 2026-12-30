import type { Finding, Loc, PatternInstance, Snapshot, TypeDecl, EdgeKind, Fn } from '../model.ts';
import type { Review, FileChange } from '../review/diff.ts';
import { classDiagram, modulesMap, patternDiagram } from '../mermaid/export.ts';
import { CATALOG } from '../patterns/catalog.ts';
import { isSure } from '../patterns/clues.ts';
import { projectName } from '../review/audit.ts';

/** Combien d'éléments le rapport cite avant d'écrire « et N autres ». */
const MAX_NAMES = 8;
const MAX_DETAILS = 3;
const MAX_ENTRIES = 5;
const MAX_FILES = 40;
const MAX_METHODS = 15;
const MAX_NEIGHBOURS = 25;
const MAX_DIAGRAM_CLASSES = 15;
const DIAGRAM_MEMBERS = 3;
/** Au-delà, l'arbre des modules ne descend pas jusqu'aux classes. */
const MAX_TYPES_IN_TREE = 150;

const PIPES = /\|/g;
const NEW_LINES = /\n/g;

const ROLE_ANNOTATION =
  /^(Service|Component|Repository|RestController|Controller|Injectable|ApplicationScoped|Configuration)$/;

const loc = (l: Loc) => `\`${l.file}:${l.line}\``;
const cell = (s: string) => s.replace(PIPES, '\\|').replace(NEW_LINES, ' ');

const table = (h: string[], rows: string[][]) => [
  `| ${h.join(' | ')} |`,
  `|${h.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
  '',
];

const fence = (m: string) => ['```mermaid', m, '```', ''];
const plural = (n: number, s: string, p = s + 's') => `${n} ${n > 1 ? p : s}`;

function findingsMd(fs: Finding[]): string[] {
  const out: string[] = [];

  for (const f of fs)
    out.push(
      `### [${f.severity}] ${f.title}`,
      '',
      f.detail,
      '',
      ...(f.locs.length ? [`Où : ${f.locs.map(loc).join(', ')}`, ''] : []),
      `Que faire : ${f.recommendation}`,
      '',
      `<sub>${f.rule}</sub>`,
      '',
    );

  return out;
}

/** Arbre des modules avec packages et classes. */
export function moduleTree(s: Snapshot, withTypes: boolean): string[] {
  const out: string[] = [];

  const visit = (id: string, depth: number) => {
    const p = s.projects.find((x) => x.id === id)!;
    const pad = '  '.repeat(depth);

    const meta = [
      p.build !== 'aucun' ? p.build : '',
      p.nx && p.build !== 'nx' ? 'nx' : '',
      p.aggregator && !p.files ? 'agrégateur' : plural(p.types, 'type'),
      p.tags.filter((t) => !t.startsWith('npm:')).join(', '),
    ].filter(Boolean);

    out.push(`${pad}- **${p.name}** (${meta.join(' · ')}) — \`${p.id}\``);

    for (const m of s.modules.filter((x) => x.project === id)) {
      const ts = s.types.filter((t) => t.project === id && t.module === m.name);

      out.push(
        `${pad}  - \`${m.name}\`${withTypes && ts.length ? ` : ${ts.map((t) => t.name).join(', ')}` : ` : ${plural(ts.length, 'type')}`}`,
      );
    }

    s.projects.filter((x) => x.parent === id).forEach((x) => visit(x.id, depth + 1));
  };

  s.projects.filter((p) => !p.parent).forEach((p) => visit(p.id, 0));

  return out;
}

export function patternMd(s: Snapshot, p: PatternInstance, diagram = false): string[] {
  const c = CATALOG[p.pattern];
  const roles = new Map<string, string[]>();

  p.roles.forEach((r) => (roles.get(r.role) ?? roles.set(r.role, []).get(r.role)!).push(`\`${r.name}\``));

  return [
    `### ${p.pattern}${p.variant ? ` (${p.variant})` : ''} — \`${p.subject}\``,
    '',
    `${c.intent} Confiance ${p.confidence} (${Math.round(p.score * 100)} %), module ${projectName(s, p.project)}, ${loc(p.roles[0].loc)}.`,
    '',
    ...[...roles].map(
      ([r, n]) =>
        `- ${r} : ${n.slice(0, MAX_NAMES).join(', ')}${n.length > MAX_NAMES ? ` (+${n.length - MAX_NAMES})` : ''}`,
    ),
    `- Indices : ${p.evidence.join(' ; ')}`,
    '',
    '**Utilisation**',
    '',
    ...p.usage.map((u) => `- ${u}`),
    ...(p.usageSites.length
      ? [
          `- Utilisé dans : ${p.usageSites
            .slice(0, MAX_ENTRIES)
            .map((u) => `${u.what} (${loc(u)})`)
            .join(' ; ')}`,
        ]
      : ['- Aucun site d’utilisation trouvé hors du pattern.']),
    '',
    `**En revue** : ${c.ask} Points de vigilance : ${c.watch.join(' ; ')}. Alternative : ${c.alternative}`,
    '',
    ...(diagram ? fence(patternDiagram(s, p)) : []),
  ];
}

export function analyzeMd(s: Snapshot, findings: Finding[]): string {
  const name = (id: string) => projectName(s, id);
  const code = s.projects.filter((p) => p.files);

  const out = [
    `# Architecture — ${s.label}`,
    '',
    `${plural(code.length, 'module')} avec du code, ${plural(s.types.length, 'type')}, ${plural(s.interfaces.length, 'point')} d’interface, ${plural(s.patterns.filter(isSure).length, 'pattern')}, ${plural(findings.length, 'constat')}.`,
    '',
    '## Carte des modules',
    '',
    ...fence(modulesMap(s, { external: true })),
    '## Organisation',
    '',
    ...moduleTree(s, s.types.length <= MAX_TYPES_IN_TREE),
    '',
  ];

  pushReferences(s, out, name);
  if (findings.length) out.push('## Constats', '', ...findingsMd(findings));
  pushInterfaces(s, out, name);
  pushPatterns(s, out);
  if (s.warnings.length) out.push('## Limites de l’analyse', '', ...s.warnings.map((w) => `- ${w}`), '');

  return out.join('\n');
}

function pushPatterns(s: Snapshot, out: string[]): void {
  const [sure, hints] = [s.patterns.filter(isSure), s.patterns.filter((p) => !isSure(p))];

  if (sure.length) out.push('## Patterns', '', ...sure.flatMap((p) => patternMd(s, p)));
  if (hints.length)
    out.push(
      '## Pistes',
      '',
      'Ces patterns ressemblent à ce que fait le code, mais il manque un indice.',
      '',
      ...hints.map(
        (p) =>
          `- **${p.pattern}** : \`${p.subject}\` (${loc(p.roles[0].loc)}). Il manque : ${p.missing!.join(' ')}`,
      ),
      '',
    );
}

function pushReferences(s: Snapshot, out: string[], name: (id: string) => string): void {
  const refs = s.refs.filter((r) => r.status !== 'structurelle');

  if (refs.length)
    out.push(
      '## Références entre modules',
      '',
      ...table(
        ['De', 'Vers', 'Déclarée via', 'Usages', 'État'],
        refs.map((r) => [
          name(r.from),
          name(r.to),
          [...new Set(r.declared.map((d) => `${d.via} (${d.scope})`))].join(', ') || '—',
          String(r.uses),
          r.status,
        ]),
      ),
    );
}

function pushInterfaces(s: Snapshot, out: string[], name: (id: string) => string): void {
  if (s.interfaces.length)
    out.push(
      '## Interfaces',
      '',
      ...table(
        ['Module', 'Rôle', 'Interface', 'Techno', 'Relié à', 'Code'],
        s.interfaces.map((i) => [
          name(i.project),
          ROLE[i.role],
          i.label + (i.resolved ? '' : ' (non résolu)'),
          i.tech,
          linked(s, i).join(', ') || '—',
          loc(i.loc),
        ]),
      ),
    );
}

export const ROLE = { server: 'expose', client: 'appelle', publish: 'émet', subscribe: 'écoute' } as const;

const linked = (s: Snapshot, i: Snapshot['interfaces'][number]) => [
  ...new Set(
    s.links
      .filter(
        (l) =>
          l.kind === i.kind &&
          (l.from === i.project || l.to === i.project) &&
          l.evidence.some((e) => e.file === i.loc.file && e.line === i.loc.line),
      )
      .map((l) => projectName(s, l.from === i.project ? l.to : l.from)),
  ),
];

export function reviewMd(r: Review): string {
  const s = r.head;

  const name = (id: string) =>
    s.projects.some((p) => p.id === id) ? projectName(s, id) : projectName(r.base, id);

  const read = r.files.filter((f) => f.impact === 'structure' || (f.impact === 'build' && f.reasons.length));
  const skim = r.files.filter((f) => !read.includes(f));

  const out = [
    `# Revue d’architecture : ${r.head.label} → ${r.base.label}`,
    '',
    `**Verdict : ${r.verdict.level}.** ${r.verdict.text}`,
    '',
    `${plural(r.files.length, 'fichier')} modifié${r.files.length > 1 ? 's' : ''}, dont **${read.length} à lire** pour l’architecture. ${skim.length ? `Sans effet structurel détecté : ${skim.length}.` : ''}`,
    '',
  ];

  const facts = listFacts(r, name);

  out.push('## Ce qui change', '', ...(facts.length ? facts : ['Aucun changement de structure.']), '');
  if (facts.length)
    out.push(
      ...fence(modulesMap(s, { review: r })),
      '<sub>Vert : ajouté. Rouge pointillé : retiré.</sub>',
      '',
    );
  if (r.findings.length) out.push('## Points à examiner', '', ...findingsMd(r.findings));
  pushDecisions(r, out);
  pushReading(read, out, skim);
  pushTypes(r, out, s);
  if (r.resolved.length)
    out.push('## Réglé par ce changement', '', ...r.resolved.map((f) => `- ${f.title}`), '');
  if (r.preexisting)
    out.push(
      `<sub>${plural(r.preexisting, 'constat')} déjà présent${r.preexisting > 1 ? 's' : ''} avant ce changement, non repris ici : \`archlens analyze\`.</sub>`,
      '',
    );
  if (s.warnings.length) out.push('## Limites de l’analyse', '', ...s.warnings.map((w) => `- ${w}`), '');

  return out.join('\n');
}

function listFacts(r: Review, name: (id: string) => string): string[] {
  const facts: string[] = [];

  const list = (label: string, xs: string[]) =>
    xs.length &&
    facts.push(
      `- ${label} : ${xs.slice(0, MAX_NAMES).join(', ')}${xs.length > MAX_NAMES ? ` (+${xs.length - MAX_NAMES})` : ''}`,
    );

  listModules(list, r, name);

  for (const st of ['ajoutée', 'supprimée', 'contrat modifié'] as const)
    list(
      `Interfaces ${st === 'contrat modifié' ? 'au contrat modifié' : st + 's'}`,
      r.interfaces.filter((i) => i.status === st).map((i) => `${ROLE[i.point.role]} ${i.point.label}`),
    );
  for (const st of ['ajouté', 'supprimé', 'déplacé', 'modifié'] as const)
    list(
      `Types ${st}s`,
      r.types
        .filter((t) => t.status === st)
        .map((t) => `${t.type.name}${t.from ? ` (depuis ${t.from})` : ''}`),
    );

  listPatterns(list, r);

  return facts;
}

function listModules(
  list: (label: string, xs: string[]) => number,
  r: Review,
  name: (id: string) => string,
): void {
  list(
    'Modules ajoutés',
    r.modules.added.map((p) => p.name),
  );

  list(
    'Modules supprimés',
    r.modules.removed.map((p) => p.name),
  );

  list(
    'Modules rattachés ailleurs',
    r.modules.reparented.map(
      (p) =>
        `${p.project.name} (${p.from ? name(p.from) : '—'} → ${p.project.parent ? name(p.project.parent) : '—'})`,
    ),
  );

  list(
    'Références ajoutées',
    r.refs.added.map((x) => `${name(x.from)} → ${name(x.to)}`),
  );

  list(
    'Références retirées',
    r.refs.removed.map((x) => `${name(x.from)} → ${name(x.to)}`),
  );
}

function listPatterns(list: (label: string, xs: string[]) => number, r: Review): void {
  list(
    'Patterns apparus',
    r.patterns.added.map((p) => `${p.pattern} (${p.subject})`),
  );

  list(
    'Patterns disparus',
    r.patterns.removed.map((p) => `${p.pattern} (${p.subject})`),
  );

  list(
    'Patterns modifiés',
    r.patterns.changed.map(
      (p) => `${p.after.pattern} ${p.after.subject} [${p.details.slice(0, MAX_DETAILS).join(', ')}]`,
    ),
  );
}

function pushReading(read: FileChange[], out: string[], skim: FileChange[]): void {
  if (read.length)
    out.push(
      '## Ordre de lecture conseillé',
      '',
      ...table(
        ['#', 'Fichier', '±', 'Pourquoi'],
        read
          .slice(0, MAX_FILES)
          .map((f, i) => [
            String(i + 1),
            `\`${f.path}\``,
            `+${f.added} −${f.removed}`,
            f.reasons.slice(0, MAX_DETAILS).join(' ; ') || f.status,
          ]),
      ),
      ...(read.length > MAX_FILES ? [`… et ${read.length - MAX_FILES} autres.`, ''] : []),
    );
  if (skim.length)
    out.push(
      '<details><summary>Fichiers sans effet structurel (' + skim.length + ')</summary>',
      '',
      ...skim.map((f) => `- \`${f.path}\` (${f.impact})`),
      '',
      '</details>',
      '',
    );
}

function pushDecisions(r: Review, out: string[]): void {
  const dec = r.findings.filter((f) => f.decision);

  if (dec.length)
    out.push(
      '## Décisions à prendre',
      '',
      ...dec.flatMap((f, i) => [
        `${i + 1}. **${f.decision!.question}**`,
        ...f.decision!.options.map(
          (o) => `   - ${o.name} — pour : ${o.pros.join(', ')} ; contre : ${o.cons.join(', ')}`,
        ),
      ]),
      '',
    );
}

function pushTypes(r: Review, out: string[], s: Snapshot): void {
  const changed = r.types.filter((t) => t.status !== 'supprimé');

  if (changed.length)
    out.push(
      '## Types touchés',
      '',
      ...fence(
        classDiagram(
          s,
          changed.map((t) => t.type),
          { max: 20, marks: new Map(changed.map((t) => [t.type.id, t.status])) },
        ),
      ),
    );
}

/** Fiche d'un type : rôle, construction, dépendants, patterns. */
export function explainMd(s: Snapshot, id: string): string {
  const t = s.types.find((x) => x.id === id)!;
  const by = new Map(s.types.map((x) => [x.id, x]));
  const inn = s.typeEdges.filter((e) => e.to === id).map((e) => ({ type: by.get(e.from)!, kind: e.kind }));
  const outg = s.typeEdges.filter((e) => e.from === id).map((e) => ({ type: by.get(e.to)!, kind: e.kind }));

  const K = {
    extends: 'étend',
    implements: 'implémente',
    creates: 'crée',
    holds: 'détient',
    uses: 'utilise',
  };

  const sig = (m: Snapshot['types'][number]['methods'][number]) =>
    `${m.name}(${m.parameters.map((p) => (p.type ? `${p.name}: ${p.type}` : p.name)).join(', ')})${m.returnType ? `: ${m.returnType}` : ''}`;

  const out = [
    `# ${t.name}`,
    '',
    `${t.isAbstract ? 'Abstraction' : 'Type concret'} (${t.kind}, ${t.lang}) du module **${projectName(s, t.project)}**, package \`${t.module}\`, ${loc(t)}.`,
    '',
  ];

  const ctor = t.methods.filter(
    (m) => m.kind === 'constructor' && m.name !== '<init>' && m.visibility !== 'private',
  );

  const fab = t.methods.filter((m) => m.isStatic && (m.returnType ?? '').includes(t.name));
  const impl = inn.filter((x) => x.kind === 'extends' || x.kind === 'implements');

  pushUsage({ out, type: t, implementations: impl, constructors: ctor, factories: fab, signatureOf: sig });
  pushRoles(s, id, out);
  pushInterfacesOf(s, t, out);

  pushNeighbours({ out, incoming: inn, verbs: K, outgoing: outg, snapshot: s, type: t });

  return out.join('\n');
}

interface PushUsageInput {
  out: string[];
  type: TypeDecl;
  implementations: { type: TypeDecl; kind: EdgeKind }[];
  constructors: Fn[];
  factories: Fn[];
  signatureOf: (m: Snapshot['types'][number]['methods'][number]) => string;
}

function pushUsage({
  out,
  type: t,
  implementations: impl,
  constructors: ctor,
  factories: fab,
  signatureOf: sig,
}: PushUsageInput): void {
  out.push('## Comment l’utiliser', '');
  if (t.isAbstract)
    out.push(
      impl.length
        ? `- Implémentations : ${impl.map((x) => `\`${x.type.name}\` (${loc(x.type)})`).join(', ')}`
        : '- Aucune implémentation interne trouvée.',
    );
  else if (ctor.length + fab.length)
    out.push(
      ...ctor.map((m) => `- Construire : \`new ${sig(m)}\``),
      ...fab.map((m) => `- Construire : \`${t.name}${t.lang === 'rust' ? '::' : '.'}${sig(m)}\``),
    );
  if (!t.markup && t.annotations.some((a) => ROLE_ANNOTATION.test(a.name)))
    out.push('- Instance gérée par le conteneur d’injection : à recevoir par constructeur.');
  const pub = t.methods.filter((m) => m.kind === 'method' && m.visibility === 'public' && !fab.includes(m));

  out.push(...pub.slice(0, MAX_METHODS).map((m) => `- \`${sig(m)}\``), '');
}

interface PushNeighboursInput {
  out: string[];
  incoming: { type: TypeDecl; kind: EdgeKind }[];
  verbs: { extends: string; implements: string; creates: string; holds: string; uses: string };
  outgoing: { type: TypeDecl; kind: EdgeKind }[];
  snapshot: Snapshot;
  type: TypeDecl;
}

function pushNeighbours({
  out,
  incoming: inn,
  verbs: K,
  outgoing: outg,
  snapshot: s,
  type: t,
}: PushNeighboursInput): void {
  out.push(
    `## Utilisé par (${inn.length})`,
    '',
    ...inn.slice(0, MAX_NEIGHBOURS).map((x) => `- \`${x.type.name}\` ${K[x.kind]} — ${loc(x.type)}`),
    '',
    `## Dépend de (${outg.length})`,
    '',
    ...outg.slice(0, MAX_NEIGHBOURS).map((x) => `- ${K[x.kind]} \`${x.type.name}\` — ${loc(x.type)}`),
    '',
  );

  out.push(
    '## Voisinage',
    '',
    ...fence(
      classDiagram(s, [t, ...new Set([...inn, ...outg].map((x) => x.type))].slice(0, MAX_DIAGRAM_CLASSES), {
        members: DIAGRAM_MEMBERS,
      }),
    ),
  );
}

function pushRoles(s: Snapshot, id: string, out: string[]): void {
  const ps = s.patterns.filter((p) => isSure(p) && p.roles.some((r) => r.typeId === id));

  if (ps.length)
    out.push(
      '## Rôle dans les patterns',
      '',
      ...ps.flatMap((p) => [
        `Ici : **${[...new Set(p.roles.filter((r) => r.typeId === id).map((r) => r.role))].join(', ')}**.`,
        '',
        ...patternMd(s, p),
      ]),
    );
}

function pushInterfacesOf(s: Snapshot, t: TypeDecl, out: string[]): void {
  const io = s.interfaces.filter((i) => i.handler.split('.')[0] === t.name && i.loc.file === t.file);

  if (io.length)
    out.push(
      '## Interfaces',
      '',
      ...io.map(
        (i) =>
          `- ${ROLE[i.role]} ${i.label} (${i.tech})${linked(s, i).length ? `, relié à ${linked(s, i).join(', ')}` : ''}`,
      ),
      '',
    );
}
