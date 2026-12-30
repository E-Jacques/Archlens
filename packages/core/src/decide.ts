import { parse, stringify } from 'yaml';
import type { Finding } from './model.ts';
import { UserError } from './source/tree.ts';

/** Les notes et les poids vont de 1 à 5, par demi-points. */
const MAX_NOTE = 5;
const EPSILON = 1e-9;
/** Écart sous lequel deux options sont à égalité, une fois l'arrondi fait. */
const TIE = 0.005;

export interface Decision {
  title: string;
  context: string;
  criteria: { name: string; weight: number }[];
  options: { name: string; pros: string[]; cons: string[]; scores: Record<string, number | null> }[];
}
export interface Evaluation {
  ranking: { name: string; score: number; missing: string[] }[];
  /** Critères dont une variation de poids change le vainqueur. */
  flips: { criterion: string; from: number; to: number; winner: string }[];
  complete: boolean;
}

export const CRITERIA = [
  { name: 'Lisibilité pour un relecteur', weight: 3 },
  { name: 'Découplage', weight: 3 },
  { name: 'Coût de mise en œuvre', weight: 2 },
  { name: 'Risque de livraison', weight: 2 },
  { name: 'Réversibilité', weight: 1 },
];

export const fromFinding = (f: Finding): Decision => ({
  title: f.decision!.question,
  context: `${f.title}. ${f.detail}${f.locs.length ? `\nVoir : ${f.locs.map((l) => `${l.file}:${l.line}`).join(', ')}` : ''}`,
  criteria: CRITERIA,
  options: f.decision!.options.map((o) => ({
    ...o,
    scores: Object.fromEntries(CRITERIA.map((c) => [c.name, null])),
  })),
});

export const toYaml = (d: Decision): string =>
  `# Notez chaque option de 1 (défavorable) à 5 (favorable), ajustez les poids,\n# puis lancez : archlens decide <ce fichier>\n${stringify(d, { lineWidth: 100 })}`;

export function parseDecision(src: string, file: string): Decision {
  let d: any;

  try {
    d = parse(src);
  } catch (e) {
    throw new UserError(`${file} : YAML/JSON invalide (${(e as Error).message.split('\n')[0]})`);
  }

  const bad = (m: string): never => {
    throw new UserError(`${file} : ${m}`);
  };

  if (!d?.title) bad('« title » manquant.');
  if (!Array.isArray(d.criteria) || !d.criteria.length)
    bad('au moins un critère est requis dans « criteria ».');
  if (!Array.isArray(d.options) || d.options.length < 2)
    bad('au moins deux options sont requises dans « options ».');
  for (const c of d.criteria)
    if (!c.name || typeof c.weight !== 'number' || c.weight < 0)
      bad('chaque critère doit avoir « name » et « weight » (nombre positif).');

  for (const o of d.options) {
    if (!o.name) bad('chaque option doit avoir « name ».');

    for (const [k, v] of Object.entries(o.scores ?? {})) {
      if (!d.criteria.some((c: any) => c.name === k))
        bad(`l’option « ${o.name} » note un critère inconnu : « ${k} ».`);
      if (v !== null && (typeof v !== 'number' || v < 1 || v > MAX_NOTE))
        bad(`note hors de 1–5 pour « ${o.name} » / « ${k} » : ${v}.`);
    }
  }

  return {
    title: d.title,
    context: d.context ?? '',
    criteria: d.criteria,
    options: d.options.map((o: any) => ({
      name: o.name,
      pros: o.pros ?? [],
      cons: o.cons ?? [],
      scores: o.scores ?? {},
    })),
  };
}

const scoreOf = (d: Decision, o: Decision['options'][number], w: Record<string, number>) => {
  let sum = 0;
  let total = 0;

  for (const c of d.criteria) {
    const s = o.scores[c.name];

    if (typeof s !== 'number') continue;
    sum += s * w[c.name];
    total += w[c.name];
  }

  return total ? sum / total : 0;
};

export function evaluate(d: Decision): Evaluation {
  const w = Object.fromEntries(d.criteria.map((c) => [c.name, c.weight]));

  const rank = (ws: Record<string, number>) =>
    d.options
      .map((o) => ({
        name: o.name,
        score: scoreOf(d, o, ws),
        missing: d.criteria.filter((c) => typeof o.scores[c.name] !== 'number').map((c) => c.name),
      }))
      .sort((a, b) => b.score - a.score);

  const ranking = rank(w);
  const complete = ranking.every((r) => !r.missing.length);
  const flips: Evaluation['flips'] = [];

  // Robustesse : jusqu'où faire bouger un poids (0 → double, au moins 5) pour changer de vainqueur ?
  if (complete)
    for (const c of d.criteria) {
      const max = Math.max(MAX_NOTE, c.weight * 2);

      const steps = Array.from({ length: Math.round(max / 0.5) + 1 }, (_, i) => i * 0.5).sort(
        (a, b) => Math.abs(a - c.weight) - Math.abs(b - c.weight),
      );

      for (const v of steps) {
        const r = rank({ ...w, [c.name]: v });

        if (r[0].name !== ranking[0].name && r[0].score - r[1].score > EPSILON) {
          flips.push({ criterion: c.name, from: c.weight, to: v, winner: r[0].name });
          break;
        }
      }
    }

  return { ranking, flips, complete };
}

export function adr(d: Decision, e: Evaluation, date: string): string {
  const f = (n: number) => n.toFixed(2).replace('.', ',');
  const tie = e.ranking[1] && Math.abs(e.ranking[0].score - e.ranking[1].score) < TIE;

  const l = [
    `# ${d.title}`,
    '',
    `- Date : ${date}`,
    `- Statut : ${e.complete ? 'proposé' : 'brouillon, notation incomplète'}`,
    '',
    '## Contexte',
    '',
    d.context.trim() || '_À compléter._',
    '',
    '## Options',
    '',
  ];

  for (const o of d.options)
    l.push(
      `### ${o.name}`,
      '',
      ...o.pros.map((p) => `- Pour : ${p}`),
      ...o.cons.map((c) => `- Contre : ${c}`),
      '',
    );

  pushEvaluation(l, d, f, e);

  pushOutcome(e, l, tie, f);

  return l.join('\n');
}

function pushOutcome(e: Evaluation, l: string[], tie: boolean, f: (n: number) => string): void {
  if (!e.complete)
    l.push(
      `Notes manquantes : ${e.ranking
        .filter((r) => r.missing.length)
        .map((r) => `${r.name} (${r.missing.join(', ')})`)
        .join(' ; ')}.`,
    );
  else if (tie)
    l.push(
      `Égalité entre **${e.ranking[0].name}** et **${e.ranking[1].name}** : la notation ne départage pas, il faut trancher sur un autre motif.`,
    );
  else
    l.push(
      `**${e.ranking[0].name}** arrive en tête (${f(e.ranking[0].score)} contre ${f(e.ranking[1].score)}).`,
    );
  l.push('');
  if (e.complete && !tie)
    l.push(
      '### Robustesse',
      '',
      ...(e.flips.length
        ? e.flips.map(
            (x) =>
              `- Le choix bascule vers « ${x.winner} » si le poids de « ${x.criterion} » passe de ${x.from} à ${x.to}.`,
          )
        : ['Le résultat ne change pas, même en doublant ou en annulant le poids d’un critère.']),
      '',
    );
}

function pushEvaluation(l: string[], d: Decision, f: (n: number) => string, e: Evaluation): void {
  l.push(
    '## Évaluation',
    '',
    `| Critère (poids) | ${d.options.map((o) => o.name).join(' | ')} |`,
    `|---|${d.options.map(() => '---:').join('|')}|`,
  );

  for (const c of d.criteria)
    l.push(`| ${c.name} (${c.weight}) | ${d.options.map((o) => o.scores[c.name] ?? '—').join(' | ')} |`);

  l.push(
    `| **Moyenne pondérée** | ${d.options.map((o) => `**${f(e.ranking.find((r) => r.name === o.name)!.score)}**`).join(' | ')} |`,
    '',
    '## Décision',
    '',
  );
}
