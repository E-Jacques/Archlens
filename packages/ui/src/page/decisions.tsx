import { useState } from 'preact/hooks';
import { save } from '../lib/actions.ts';
import { Icon } from '../lib/icons.tsx';
import { Term } from '../lib/pop.tsx';
import { counted } from '../lib/text.ts';
import { VIEW, type FindingRow } from './data.ts';
import { Link, Tag } from './parts.tsx';
import { go, persist, repaint, saved, type Draft, type Option } from './state.ts';

const MOST_NOTE = 5;
const NOTES = [1, 2, 3, 4, MOST_NOTE];
/** Écart sous lequel deux options sont à égalité, une fois l'arrondi fait. */
const TIE = 0.005;
const EPSILON = 1e-9;
const ISO_DAY_LENGTH = 10;
/** Une tour du podium : son plan au sol, sa hauteur par point. */
const TOWER = { left: 20, middle: 80, right: 140, depth: 35, floor: 170, least: 14, perPoint: 26 };

const CRITERIA: [string, number][] = [
  ['Rien ne casse à la fusion', 5],
  ['Peu de travail à faire', 3],
  ['Code simple dans la durée', 4],
  ['Facile à annuler', 2],
];

const FREE = 'Ma propre question';
const list = VIEW.findings.filter((finding) => finding.decision);
const formatted = (x: number) => x.toFixed(1).replace('.', ',');
const option = (name: string): Option => ({ name, pros: [], cons: [], scores: {} });

function load(finding?: FindingRow): Draft {
  const all = (saved.decisions ??= {});
  const quote = finding?.decision!.question ?? FREE;

  return (all[quote] ??= {
    q: quote,
    title: finding ? quote : '',
    context: finding ? `${finding.title}. ${finding.detail}` : '',
    criteria: CRITERIA.map(([name, weight]) => ({ name, weight })),
    options: finding
      ? finding.decision!.options.map((otherOption) => ({
          ...option(otherOption.name),
          pros: otherOption.pros ?? [],
          cons: otherOption.cons ?? [],
        }))
      : [option('Première option'), option('Deuxième option')],
  });
}

/** Moyenne pondérée des notes données ; 0 si aucune. */
function score(
  draft: Draft,
  option: Option,
  weights = draft.criteria.map((criterion) => criterion.weight),
): number {
  let [sum, total] = [0, 0];

  draft.criteria.forEach((criterion, index) => {
    const score = option.scores[criterion.name];

    if (score) {
      sum += score * weights[index];
      total += weights[index];
    }
  });

  return total ? sum / total : 0;
}

/** Qui gagne, et ce qu'on peut en dire. */
function conclude(draft: Draft): { winner: number; say: string } {
  const values = draft.options.map((option) => score(draft, option));
  const total = draft.options.length * draft.criteria.length;

  const missing =
    total -
    draft.options.reduce(
      (total, option) => total + draft.criteria.filter((criterion) => option.scores[criterion.name]).length,
      0,
    );

  const top = Math.max(...values);
  const best = values.filter((x) => Math.abs(x - top) < TIE).length === 1 ? values.indexOf(top) : -1;

  if (!total) return { winner: -1, say: 'Ajoutez un critère pour comparer.' };
  if (missing)
    return {
      winner: -1,
      say:
        missing === total
          ? 'Notez chaque option ci-dessous : les blocs montent avec la note.'
          : `Encore ${counted(missing, 'note')} pour départager les options.`,
    };
  if (best < 0) return { winner: -1, say: 'Égalité. La notation ne tranche pas : à vous.' };

  const flips = draft.criteria
    .filter((criterion, index) =>
      [0, criterion.weight * 2].some((otherScore) => {
        const values = draft.criteria.map((criterion) => criterion.weight);

        values[index] = otherScore;
        const innerScore = draft.options.map((option) => score(draft, option, values));

        return innerScore.some((x, index) => index !== best && x > innerScore[best] + EPSILON);
      }),
    )
    .map((criterion) => criterion.name);

  return {
    winner: best,
    say: `« ${draft.options[best].name} » arrive en tête. ${flips.length ? `Le résultat bascule si le poids change pour : ${flips.join(', ')}.` : 'Le résultat tient, même en doublant ou en annulant un poids.'}`,
  };
}

function markdown(draft: Draft, say: string): string {
  return [
    `# ${draft.q === FREE ? draft.title || 'Décision' : draft.q}`,
    '',
    `- Date : ${new Date().toISOString().slice(0, ISO_DAY_LENGTH)}`,
    '- Statut : proposé',
    '',
    '## Contexte',
    '',
    draft.context || '_À compléter._',
    '',
    '## Options',
    '',
    ...draft.options.flatMap((option) => [
      `### ${option.name}`,
      '',
      ...option.pros.map((pro) => `- Pour : ${pro}`),
      ...option.cons.map((con) => `- Contre : ${con}`),
      '',
    ]),
    '## Évaluation',
    '',
    `| Critère (poids) | ${draft.options.map((option) => option.name).join(' | ')} |`,
    `|---|${draft.options.map(() => '---:|').join('')}`,
    ...draft.criteria.map(
      (criterion) =>
        `| ${criterion.name} (${criterion.weight}) | ${draft.options.map((option) => option.scores[criterion.name] ?? '–').join(' | ')} |`,
    ),
    `| **Moyenne pondérée** | ${draft.options.map((option) => formatted(score(draft, option))).join(' | ')} |`,
    '',
    '## Décision',
    '',
    say,
    '',
  ].join('\n');
}

function Block({ value: score }: { value: number }) {
  const height = TOWER.least + score * TOWER.perPoint;
  const y = TOWER.floor - height;
  const pointsOf = (...items: [number, number][]) => items.map((item) => item.join()).join(' ');

  return (
    <svg width={160} height={215} viewBox="0 0 160 215" aria-hidden="true">
      <polygon
        class="l"
        points={pointsOf(
          [TOWER.left, y],
          [TOWER.middle, y + TOWER.depth],
          [TOWER.middle, y + TOWER.depth + height],
          [TOWER.left, y + height],
        )}
      />
      <polygon
        class="r"
        points={pointsOf(
          [TOWER.right, y],
          [TOWER.middle, y + TOWER.depth],
          [TOWER.middle, y + TOWER.depth + height],
          [TOWER.right, y + height],
        )}
      />
      <polygon
        class="t"
        points={pointsOf(
          [TOWER.middle, y - TOWER.depth],
          [TOWER.right, y],
          [TOWER.middle, y + TOWER.depth],
          [TOWER.left, y],
        )}
      />
    </svg>
  );
}

export function Decisions({ focus }: { focus?: string }) {
  const [name, setName] = useState('');
  const draft = load(
    focus === FREE ? undefined : (list.find((finding) => finding.decision!.question === focus) ?? list[0]),
  );
  const free = draft.q === FREE;
  const { winner: winner, say } = conclude(draft);

  const change = (callable: () => void) => {
    callable();
    persist();
    repaint();
  };

  const add = () => {
    const value = name.trim();

    if (!value || draft.criteria.some((criterion) => criterion.name === value)) return;
    change(() => draft.criteria.push({ name: value, weight: 3 }));
    setName('');
  };

  const questions = [...list.map((finding) => finding.decision!.question), FREE];

  return (
    <div class="page">
      <QuestionChoice questions={questions} draft={draft} />
      <QuestionTitle free={free} draft={draft} change={change} say={say} />
      <Results draft={draft} winner={winner} change={change} free={free} />
      <p class="conclusion" role="status">
        {say}
      </p>
      {free ? (
        <p class="centre">
          <Link
            onClick={() => change(() => draft.options.push(option(`Option ${draft.options.length + 1}`)))}
          >
            Ajouter une option
          </Link>
        </p>
      ) : null}
      <Criteria draft={draft} change={change} name={name} setName={setName} add={add} />
      <Context draft={draft} change={change} />
    </div>
  );
}

function QuestionChoice({ questions, draft: draft }: { questions: string[]; draft: Draft }) {
  return questions.length > 1 ? (
    <div class="choix-question">
      <label for="question">Question</label>
      <select id="question" value={draft.q} onChange={(event) => go('decisions', event.currentTarget.value)}>
        {questions.map((question) => (
          <option key={question} value={question}>
            {question}
          </option>
        ))}
      </select>
    </div>
  ) : null;
}

interface QuestionTitleProps {
  free: boolean;
  draft: Draft;
  change: (callable: () => void) => void;
  say: string;
}

function QuestionTitle({ free, draft: draft, change, say }: QuestionTitleProps) {
  return (
    <div class="entre">
      <div class="grow">
        {free ? (
          <input
            class="titre-libre"
            aria-label="Votre question"
            placeholder="Quelle est la question ?"
            value={draft.title}
            onInput={(event) => {
              const value = event.currentTarget.value;

              change(() => {
                draft.title = value;
              });
            }}
          />
        ) : (
          <h1>{draft.q}</h1>
        )}
        <p class="lead">Notez chaque option de 1 à 5. Le poids dit combien un critère compte.</p>
      </div>
      <button class="cta" onClick={() => save('decision.md', markdown(draft, say), 'text/markdown')}>
        Exporter la fiche de décision
      </button>
    </div>
  );
}

interface ResultsProps {
  draft: Draft;
  winner: number;
  change: (callable: () => void) => void;
  free: boolean;
}

function Results({ draft: draft, winner: winner, change, free }: ResultsProps) {
  return (
    <section class="resultat" aria-label="Résultat">
      {draft.options.map((option, index) => {
        const otherScore = score(draft, option);

        return (
          <OptionResult
            key={index}
            index={index}
            winner={winner}
            score={otherScore}
            option={option}
            change={change}
            draft={draft}
            free={free}
          />
        );
      })}
    </section>
  );
}

interface OptionResultProps {
  index: number;
  winner: number;
  score: number;
  option: Option;
  change: (callable: () => void) => void;
  draft: Draft;
  free: boolean;
}

function OptionResult({
  index: index,
  winner: winner,
  score: score,
  option: option,
  change,
  draft: draft,
  free,
}: OptionResultProps) {
  return (
    <div class={`bloc${index === winner ? ' gagne' : ''}`}>
      <b class="note">
        {score ? (
          <>
            {formatted(score)}
            <span>{' sur 5'}</span>
          </>
        ) : (
          <span class="soft">Pas encore notée</span>
        )}
      </b>
      <Block value={score} />
      <label class="soft" for={`option-${index}`}>{`Option ${index + 1}`}</label>
      <input
        id={`option-${index}`}
        value={option.name}
        onInput={(event) => {
          const value = event.currentTarget.value;

          change(() => {
            option.name = value;
          });
        }}
      />
      <div class="tete">{index === winner ? <Tag bad>En tête</Tag> : null}</div>
      <Pros option={option} />
      {draft.options.length > 2 && free ? (
        <Link onClick={() => change(() => draft.options.splice(index, 1))}>Retirer</Link>
      ) : null}
    </div>
  );
}

function Pros({ option: option }: { option: Option }) {
  return option.pros.length + option.cons.length ? (
    <ul class="pour">
      {option.pros.map((pro) => (
        <li>
          <Icon name="ok" size={16} />
          {pro}
        </li>
      ))}
      {option.cons.map((con) => (
        <li class="soft">
          <Icon name="none" size={16} />
          {con}
        </li>
      ))}
    </ul>
  ) : null;
}

interface CriteriaProps {
  draft: Draft;
  change: (callable: () => void) => void;
  name: string;
  setName: (value: string) => void;
  add: () => void;
}

function Criteria({ draft: draft, change, name, setName, add }: CriteriaProps) {
  return (
    <section class="pan criteres">
      <h2>Critères</h2>
      {draft.criteria.map((criterion, criterionIndex) => {
        const heavy = (score: number) =>
          change(() => {
            criterion.weight = Math.min(MOST_NOTE, Math.max(0, score));
          });

        return (
          <CriterionRow
            key={criterion.name}
            criterion={criterion}
            heavy={heavy}
            draft={draft}
            change={change}
            criterionIndex={criterionIndex}
          />
        );
      })}
      <NewCriterion name={name} setName={setName} add={add} />
    </section>
  );
}

interface CriterionRowProps {
  criterion: { name: string; weight: number };
  heavy: (score: number) => void;
  draft: Draft;
  change: (callable: () => void) => void;
  criterionIndex: number;
}

function CriterionRow({
  criterion: criterion,
  heavy,
  draft: draft,
  change,
  criterionIndex: criterionIndex,
}: CriterionRowProps) {
  return (
    <div class="critere">
      <Weight criterion={criterion} heavy={heavy} />
      {draft.options.map((option, index) => {
        const score = option.scores[criterion.name] ?? 0;

        return <ScoreRow key={index} option={option} criterion={criterion} value={score} change={change} />;
      })}
      <button
        class="fant"
        aria-label={`Retirer le critère ${criterion.name}`}
        onClick={() => change(() => draft.criteria.splice(criterionIndex, 1))}
      >
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

function Weight({
  criterion: criterion,
  heavy,
}: {
  criterion: { name: string; weight: number };
  heavy: (score: number) => void;
}) {
  return (
    <div>
      <b>{criterion.name}</b>
      <div class="poids">
        <span class="soft">Poids</span>
        <button
          class="fant"
          aria-label={`Moins de poids pour ${criterion.name}`}
          onClick={() => heavy(criterion.weight - 1)}
        >
          −
        </button>
        <b>{criterion.weight}</b>
        <button
          class="fant"
          aria-label={`Plus de poids pour ${criterion.name}`}
          onClick={() => heavy(criterion.weight + 1)}
        >
          +
        </button>
      </div>
    </div>
  );
}

interface ScoreRowProps {
  option: Option;
  criterion: { name: string; weight: number };
  value: number;
  change: (callable: () => void) => void;
}

function ScoreRow({ option: option, criterion: criterion, value: score, change }: ScoreRowProps) {
  return (
    <div class="note-ligne">
      <span class="soft">{option.name}</span>
      <div class="entre">
        <div class="crans" role="group" aria-label={`${option.name}, ${criterion.name}`}>
          {NOTES.map((noteIndex) => (
            <button
              key={noteIndex}
              class={`cran${noteIndex <= score ? ' plein' : ''}`}
              aria-label={`${noteIndex} sur 5`}
              aria-pressed={noteIndex === score}
              onClick={() =>
                change(() => {
                  if (score === noteIndex) delete option.scores[criterion.name];
                  else option.scores[criterion.name] = noteIndex;
                })
              }
            />
          ))}
        </div>
        <b>{score || '–'}</b>
      </div>
    </div>
  );
}

function NewCriterion({
  name,
  setName,
  add,
}: {
  name: string;
  setName: (value: string) => void;
  add: () => void;
}) {
  return (
    <div class="ajout">
      <div>
        <label for="nouveau-critere">Nouveau critère</label>
        <input
          id="nouveau-critere"
          placeholder="Par exemple : délai de livraison"
          value={name}
          onInput={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') add();
          }}
        />
      </div>
      <button class="btn" onClick={add}>
        Ajouter
      </button>
    </div>
  );
}

function Context({ draft: draft, change }: { draft: Draft; change: (callable: () => void) => void }) {
  return (
    <section class="pan">
      <label class="gras" for="contexte">
        Contexte
      </label>
      <p class="soft">
        {'Il ouvre la fiche exportée, un '}
        <Term of="ADR" />
        {' à ranger dans le dépôt.'}
      </p>
      <textarea
        class="prose"
        id="contexte"
        placeholder="Pourquoi se poser la question maintenant ?"
        value={draft.context}
        onInput={(event) => {
          const value = event.currentTarget.value;

          change(() => {
            draft.context = value;
          });
        }}
      />
    </section>
  );
}
