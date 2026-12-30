import { useState } from 'preact/hooks';
import { save } from '../lib/actions.ts';
import { Ico } from '../lib/icons.tsx';
import { Term } from '../lib/pop.tsx';
import { n } from '../lib/text.ts';
import { V, type FindingRow } from './data.ts';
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
const list = V.findings.filter((f) => f.decision);
const fr = (x: number) => x.toFixed(1).replace('.', ',');
const option = (name: string): Option => ({ name, pros: [], cons: [], scores: {} });

function load(f?: FindingRow): Draft {
  const all = (saved.decisions ??= {});
  const q = f?.decision!.question ?? FREE;

  return (all[q] ??= {
    q,
    title: f ? q : '',
    context: f ? `${f.title}. ${f.detail}` : '',
    criteria: CRITERIA.map(([name, weight]) => ({ name, weight })),
    options: f
      ? f.decision!.options.map((o) => ({ ...option(o.name), pros: o.pros ?? [], cons: o.cons ?? [] }))
      : [option('Première option'), option('Deuxième option')],
  });
}

/** Moyenne pondérée des notes données ; 0 si aucune. */
function score(d: Draft, o: Option, weights = d.criteria.map((c) => c.weight)): number {
  let [sum, total] = [0, 0];

  d.criteria.forEach((c, i) => {
    const v = o.scores[c.name];

    if (v) {
      sum += v * weights[i];
      total += weights[i];
    }
  });

  return total ? sum / total : 0;
}

/** Qui gagne, et ce qu'on peut en dire. */
function conclude(d: Draft): { winner: number; say: string } {
  const sc = d.options.map((o) => score(d, o));
  const total = d.options.length * d.criteria.length;

  const missing =
    total - d.options.reduce((a, o) => a + d.criteria.filter((c) => o.scores[c.name]).length, 0);

  const top = Math.max(...sc);
  const best = sc.filter((x) => Math.abs(x - top) < TIE).length === 1 ? sc.indexOf(top) : -1;

  if (!total) return { winner: -1, say: 'Ajoutez un critère pour comparer.' };
  if (missing)
    return {
      winner: -1,
      say:
        missing === total
          ? 'Notez chaque option ci-dessous : les blocs montent avec la note.'
          : `Encore ${n(missing, 'note')} pour départager les options.`,
    };
  if (best < 0) return { winner: -1, say: 'Égalité. La notation ne tranche pas : à vous.' };

  const flips = d.criteria
    .filter((c, i) =>
      [0, c.weight * 2].some((v) => {
        const w = d.criteria.map((x) => x.weight);

        w[i] = v;
        const s = d.options.map((o) => score(d, o, w));

        return s.some((x, j) => j !== best && x > s[best] + EPSILON);
      }),
    )
    .map((c) => c.name);

  return {
    winner: best,
    say: `« ${d.options[best].name} » arrive en tête. ${flips.length ? `Le résultat bascule si le poids change pour : ${flips.join(', ')}.` : 'Le résultat tient, même en doublant ou en annulant un poids.'}`,
  };
}

function markdown(d: Draft, say: string): string {
  return [
    `# ${d.q === FREE ? d.title || 'Décision' : d.q}`,
    '',
    `- Date : ${new Date().toISOString().slice(0, ISO_DAY_LENGTH)}`,
    '- Statut : proposé',
    '',
    '## Contexte',
    '',
    d.context || '_À compléter._',
    '',
    '## Options',
    '',
    ...d.options.flatMap((o) => [
      `### ${o.name}`,
      '',
      ...o.pros.map((p) => `- Pour : ${p}`),
      ...o.cons.map((p) => `- Contre : ${p}`),
      '',
    ]),
    '## Évaluation',
    '',
    `| Critère (poids) | ${d.options.map((o) => o.name).join(' | ')} |`,
    `|---|${d.options.map(() => '---:|').join('')}`,
    ...d.criteria.map(
      (c) => `| ${c.name} (${c.weight}) | ${d.options.map((o) => o.scores[c.name] ?? '–').join(' | ')} |`,
    ),
    `| **Moyenne pondérée** | ${d.options.map((o) => fr(score(d, o))).join(' | ')} |`,
    '',
    '## Décision',
    '',
    say,
    '',
  ].join('\n');
}

function Block({ value: v }: { value: number }) {
  const H = TOWER.least + v * TOWER.perPoint;
  const y = TOWER.floor - H;
  const p = (...xs: [number, number][]) => xs.map((q) => q.join()).join(' ');

  return (
    <svg width={160} height={215} viewBox="0 0 160 215" aria-hidden="true">
      <polygon
        class="l"
        points={p(
          [TOWER.left, y],
          [TOWER.middle, y + TOWER.depth],
          [TOWER.middle, y + TOWER.depth + H],
          [TOWER.left, y + H],
        )}
      />
      <polygon
        class="r"
        points={p(
          [TOWER.right, y],
          [TOWER.middle, y + TOWER.depth],
          [TOWER.middle, y + TOWER.depth + H],
          [TOWER.right, y + H],
        )}
      />
      <polygon
        class="t"
        points={p(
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
  const d = load(focus === FREE ? undefined : (list.find((f) => f.decision!.question === focus) ?? list[0]));
  const free = d.q === FREE;
  const { winner: win, say } = conclude(d);

  const change = (fn: () => void) => {
    fn();
    persist();
    repaint();
  };

  const add = () => {
    const v = name.trim();

    if (!v || d.criteria.some((c) => c.name === v)) return;
    change(() => d.criteria.push({ name: v, weight: 3 }));
    setName('');
  };

  const questions = [...list.map((f) => f.decision!.question), FREE];

  return (
    <div class="page">
      <QuestionChoice questions={questions} draft={d} />
      <QuestionTitle free={free} draft={d} change={change} say={say} />
      <Results draft={d} winner={win} change={change} free={free} />
      <p class="conclusion" role="status">
        {say}
      </p>
      {free ? (
        <p class="centre">
          <Link onClick={() => change(() => d.options.push(option(`Option ${d.options.length + 1}`)))}>
            Ajouter une option
          </Link>
        </p>
      ) : null}
      <Criteria draft={d} change={change} name={name} setName={setName} add={add} />
      <Context draft={d} change={change} />
    </div>
  );
}

function QuestionChoice({ questions, draft: d }: { questions: string[]; draft: Draft }) {
  return questions.length > 1 ? (
    <div class="choix-question">
      <label for="question">Question</label>
      <select id="question" value={d.q} onChange={(e) => go('decisions', e.currentTarget.value)}>
        {questions.map((q) => (
          <option key={q} value={q}>
            {q}
          </option>
        ))}
      </select>
    </div>
  ) : null;
}

interface QuestionTitleProps {
  free: boolean;
  draft: Draft;
  change: (fn: () => void) => void;
  say: string;
}

function QuestionTitle({ free, draft: d, change, say }: QuestionTitleProps) {
  return (
    <div class="entre">
      <div class="grow">
        {free ? (
          <input
            class="titre-libre"
            aria-label="Votre question"
            placeholder="Quelle est la question ?"
            value={d.title}
            onInput={(e) => {
              const v = e.currentTarget.value;

              change(() => {
                d.title = v;
              });
            }}
          />
        ) : (
          <h1>{d.q}</h1>
        )}
        <p class="lead">Notez chaque option de 1 à 5. Le poids dit combien un critère compte.</p>
      </div>
      <button class="cta" onClick={() => save('decision.md', markdown(d, say), 'text/markdown')}>
        Exporter la fiche de décision
      </button>
    </div>
  );
}

interface ResultsProps {
  draft: Draft;
  winner: number;
  change: (fn: () => void) => void;
  free: boolean;
}

function Results({ draft: d, winner: win, change, free }: ResultsProps) {
  return (
    <section class="resultat" aria-label="Résultat">
      {d.options.map((o, i) => {
        const s = score(d, o);

        return (
          <OptionResult
            key={i}
            index={i}
            winner={win}
            score={s}
            option={o}
            change={change}
            draft={d}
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
  change: (fn: () => void) => void;
  draft: Draft;
  free: boolean;
}

function OptionResult({
  index: i,
  winner: win,
  score: s,
  option: o,
  change,
  draft: d,
  free,
}: OptionResultProps) {
  return (
    <div class={`bloc${i === win ? ' gagne' : ''}`}>
      <b class="note">
        {s ? (
          <>
            {fr(s)}
            <span>{' sur 5'}</span>
          </>
        ) : (
          <span class="soft">Pas encore notée</span>
        )}
      </b>
      <Block value={s} />
      <label class="soft" for={`option-${i}`}>{`Option ${i + 1}`}</label>
      <input
        id={`option-${i}`}
        value={o.name}
        onInput={(e) => {
          const v = e.currentTarget.value;

          change(() => {
            o.name = v;
          });
        }}
      />
      <div class="tete">{i === win ? <Tag bad>En tête</Tag> : null}</div>
      <Pros option={o} />
      {d.options.length > 2 && free ? (
        <Link onClick={() => change(() => d.options.splice(i, 1))}>Retirer</Link>
      ) : null}
    </div>
  );
}

function Pros({ option: o }: { option: Option }) {
  return o.pros.length + o.cons.length ? (
    <ul class="pour">
      {o.pros.map((p) => (
        <li>
          <Ico name="ok" size={16} />
          {p}
        </li>
      ))}
      {o.cons.map((p) => (
        <li class="soft">
          <Ico name="none" size={16} />
          {p}
        </li>
      ))}
    </ul>
  ) : null;
}

interface CriteriaProps {
  draft: Draft;
  change: (fn: () => void) => void;
  name: string;
  setName: (value: string) => void;
  add: () => void;
}

function Criteria({ draft: d, change, name, setName, add }: CriteriaProps) {
  return (
    <section class="pan criteres">
      <h2>Critères</h2>
      {d.criteria.map((c, ci) => {
        const heavy = (v: number) =>
          change(() => {
            c.weight = Math.min(MOST_NOTE, Math.max(0, v));
          });

        return (
          <CriterionRow
            key={c.name}
            criterion={c}
            heavy={heavy}
            draft={d}
            change={change}
            criterionIndex={ci}
          />
        );
      })}
      <NewCriterion name={name} setName={setName} add={add} />
    </section>
  );
}

interface CriterionRowProps {
  criterion: { name: string; weight: number };
  heavy: (v: number) => void;
  draft: Draft;
  change: (fn: () => void) => void;
  criterionIndex: number;
}

function CriterionRow({ criterion: c, heavy, draft: d, change, criterionIndex: ci }: CriterionRowProps) {
  return (
    <div class="critere">
      <Weight criterion={c} heavy={heavy} />
      {d.options.map((o, oi) => {
        const v = o.scores[c.name] ?? 0;

        return <ScoreRow key={oi} option={o} criterion={c} value={v} change={change} />;
      })}
      <button
        class="fant"
        aria-label={`Retirer le critère ${c.name}`}
        onClick={() => change(() => d.criteria.splice(ci, 1))}
      >
        <Ico name="close" size={18} />
      </button>
    </div>
  );
}

function Weight({
  criterion: c,
  heavy,
}: {
  criterion: { name: string; weight: number };
  heavy: (v: number) => void;
}) {
  return (
    <div>
      <b>{c.name}</b>
      <div class="poids">
        <span class="soft">Poids</span>
        <button class="fant" aria-label={`Moins de poids pour ${c.name}`} onClick={() => heavy(c.weight - 1)}>
          −
        </button>
        <b>{c.weight}</b>
        <button class="fant" aria-label={`Plus de poids pour ${c.name}`} onClick={() => heavy(c.weight + 1)}>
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
  change: (fn: () => void) => void;
}

function ScoreRow({ option: o, criterion: c, value: v, change }: ScoreRowProps) {
  return (
    <div class="note-ligne">
      <span class="soft">{o.name}</span>
      <div class="entre">
        <div class="crans" role="group" aria-label={`${o.name}, ${c.name}`}>
          {NOTES.map((k) => (
            <button
              key={k}
              class={`cran${k <= v ? ' plein' : ''}`}
              aria-label={`${k} sur 5`}
              aria-pressed={k === v}
              onClick={() =>
                change(() => {
                  if (v === k) delete o.scores[c.name];
                  else o.scores[c.name] = k;
                })
              }
            />
          ))}
        </div>
        <b>{v || '–'}</b>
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
          onInput={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add();
          }}
        />
      </div>
      <button class="btn" onClick={add}>
        Ajouter
      </button>
    </div>
  );
}

function Context({ draft: d, change }: { draft: Draft; change: (fn: () => void) => void }) {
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
        value={d.context}
        onInput={(e) => {
          const v = e.currentTarget.value;

          change(() => {
            d.context = v;
          });
        }}
      />
    </section>
  );
}
