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

export const fromFinding = (finding: Finding): Decision => ({
  title: finding.decision!.question,
  context: `${finding.title}. ${finding.detail}${finding.locs.length ? `\nVoir : ${finding.locs.map((location) => `${location.file}:${location.line}`).join(', ')}` : ''}`,
  criteria: CRITERIA,
  options: finding.decision!.options.map((option) => ({
    ...option,
    scores: Object.fromEntries(CRITERIA.map((criterion) => [criterion.name, null])),
  })),
});

export const toYaml = (decision: Decision): string =>
  `# Notez chaque option de 1 (défavorable) à 5 (favorable), ajustez les poids,\n# puis lancez : archlens decide <ce fichier>\n${stringify(decision, { lineWidth: 100 })}`;

export function parseDecision(source: string, file: string): Decision {
  let decision: any;

  try {
    decision = parse(source);
  } catch (error) {
    throw new UserError(`${file} : YAML/JSON invalide (${(error as Error).message.split('\n')[0]})`);
  }

  const bad = (message: string): never => {
    throw new UserError(`${file} : ${message}`);
  };

  if (!decision?.title) bad('« title » manquant.');
  if (!Array.isArray(decision.criteria) || !decision.criteria.length)
    bad('au moins un critère est requis dans « criteria ».');
  if (!Array.isArray(decision.options) || decision.options.length < 2)
    bad('au moins deux options sont requises dans « options ».');
  for (const criterion of decision.criteria)
    if (!criterion.name || typeof criterion.weight !== 'number' || criterion.weight < 0)
      bad('chaque critère doit avoir « name » et « weight » (nombre positif).');

  for (const option of decision.options) {
    if (!option.name) bad('chaque option doit avoir « name ».');

    for (const [key, error] of Object.entries(option.scores ?? {})) {
      if (!decision.criteria.some((criterion: any) => criterion.name === key))
        bad(`l’option « ${option.name} » note un critère inconnu : « ${key} ».`);
      if (error !== null && (typeof error !== 'number' || error < 1 || error > MAX_NOTE))
        bad(`note hors de 1–5 pour « ${option.name} » / « ${key} » : ${error}.`);
    }
  }

  return {
    title: decision.title,
    context: decision.context ?? '',
    criteria: decision.criteria,
    options: decision.options.map((option: any) => ({
      name: option.name,
      pros: option.pros ?? [],
      cons: option.cons ?? [],
      scores: option.scores ?? {},
    })),
  };
}

const scoreOf = (
  decision: Decision,
  option: Decision['options'][number],
  weights: Record<string, number>,
) => {
  let sum = 0;
  let total = 0;

  for (const criterion of decision.criteria) {
    const score = option.scores[criterion.name];

    if (typeof score !== 'number') continue;
    sum += score * weights[criterion.name];
    total += weights[criterion.name];
  }

  return total ? sum / total : 0;
};

export function evaluate(decision: Decision): Evaluation {
  const weights = Object.fromEntries(
    decision.criteria.map((criterion) => [criterion.name, criterion.weight]),
  );

  const rank = (weighting: Record<string, number>) =>
    decision.options
      .map((option) => ({
        name: option.name,
        score: scoreOf(decision, option, weighting),
        missing: decision.criteria
          .filter((criterion) => typeof option.scores[criterion.name] !== 'number')
          .map((criterion) => criterion.name),
      }))
      .sort((first, second) => second.score - first.score);

  const ranking = rank(weights);
  const complete = ranking.every((result) => !result.missing.length);
  const flips: Evaluation['flips'] = [];

  // Robustesse : jusqu'où faire bouger un poids (0 → double, au moins 5) pour changer de vainqueur ?
  if (complete)
    for (const criterion of decision.criteria) {
      const max = Math.max(MAX_NOTE, criterion.weight * 2);

      const steps = Array.from({ length: Math.round(max / 0.5) + 1 }, (_, index) => index * 0.5).sort(
        (first, second) => Math.abs(first - criterion.weight) - Math.abs(second - criterion.weight),
      );

      for (const value of steps) {
        const results = rank({ ...weights, [criterion.name]: value });

        if (results[0].name !== ranking[0].name && results[0].score - results[1].score > EPSILON) {
          flips.push({
            criterion: criterion.name,
            from: criterion.weight,
            to: value,
            winner: results[0].name,
          });

          break;
        }
      }
    }

  return { ranking, flips, complete };
}

export function adr(decision: Decision, evaluation: Evaluation, date: string): string {
  const formatted = (count: number) => count.toFixed(2).replace('.', ',');

  const tie =
    evaluation.ranking[1] && Math.abs(evaluation.ranking[0].score - evaluation.ranking[1].score) < TIE;

  const lines = [
    `# ${decision.title}`,
    '',
    `- Date : ${date}`,
    `- Statut : ${evaluation.complete ? 'proposé' : 'brouillon, notation incomplète'}`,
    '',
    '## Contexte',
    '',
    decision.context.trim() || '_À compléter._',
    '',
    '## Options',
    '',
  ];

  for (const option of decision.options)
    lines.push(
      `### ${option.name}`,
      '',
      ...option.pros.map((pro) => `- Pour : ${pro}`),
      ...option.cons.map((con) => `- Contre : ${con}`),
      '',
    );

  pushEvaluation(lines, decision, formatted, evaluation);

  pushOutcome(evaluation, lines, tie, formatted);

  return lines.join('\n');
}

function pushOutcome(
  evaluation: Evaluation,
  lines: string[],
  tie: boolean,
  formatted: (count: number) => string,
): void {
  if (!evaluation.complete)
    lines.push(
      `Notes manquantes : ${evaluation.ranking
        .filter((result) => result.missing.length)
        .map((result) => `${result.name} (${result.missing.join(', ')})`)
        .join(' ; ')}.`,
    );
  else if (tie)
    lines.push(
      `Égalité entre **${evaluation.ranking[0].name}** et **${evaluation.ranking[1].name}** : la notation ne départage pas, il faut trancher sur un autre motif.`,
    );
  else
    lines.push(
      `**${evaluation.ranking[0].name}** arrive en tête (${formatted(evaluation.ranking[0].score)} contre ${formatted(evaluation.ranking[1].score)}).`,
    );
  lines.push('');
  if (evaluation.complete && !tie)
    lines.push(
      '### Robustesse',
      '',
      ...(evaluation.flips.length
        ? evaluation.flips.map(
            (flip) =>
              `- Le choix bascule vers « ${flip.winner} » si le poids de « ${flip.criterion} » passe de ${flip.from} à ${flip.to}.`,
          )
        : ['Le résultat ne change pas, même en doublant ou en annulant le poids d’un critère.']),
      '',
    );
}

function pushEvaluation(
  lines: string[],
  decision: Decision,
  formatted: (count: number) => string,
  evaluation: Evaluation,
): void {
  lines.push(
    '## Évaluation',
    '',
    `| Critère (poids) | ${decision.options.map((option) => option.name).join(' | ')} |`,
    `|---|${decision.options.map(() => '---:').join('|')}|`,
  );

  for (const criterion of decision.criteria)
    lines.push(
      `| ${criterion.name} (${criterion.weight}) | ${decision.options.map((option) => option.scores[criterion.name] ?? '—').join(' | ')} |`,
    );

  lines.push(
    `| **Moyenne pondérée** | ${decision.options.map((option) => `**${formatted(evaluation.ranking.find((result) => result.name === option.name)!.score)}**`).join(' | ')} |`,
    '',
    '## Décision',
    '',
  );
}
