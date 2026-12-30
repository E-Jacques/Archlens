// Barème des patterns : ce que vaut un indice, et à partir de quand on croit une trouvaille.

/** Note de départ d'un pattern, quand ses conditions nécessaires sont réunies. Les indices s'y ajoutent. */
export const START = {
  /** La structure ne prouve rien : le nom ou d'autres indices doivent confirmer. */
  guess: 0.3,
  unlockedSingleton: 0.35,
  weak: 0.45,
  mediator: 0.58,
  possible: 0.6,
  likely: 0.65,
  good: 0.7,
  antiCorruption: 0.72,
  solid: 0.75,
  strong: 0.8,
  clear: 0.85,
  sure: 0.9,
  explicit: 0.92,
  /** Le langage ou le framework le dit en toutes lettres. */
  certain: 0.95,
};

/** Ce qu'un indice de plus ajoute à la note, ou lui retire. */
export const CLUE = {
  perItem: 0.04,
  faint: 0.05,
  minor: 0.07,
  small: 0.08,
  light: 0.1,
  fair: 0.12,
  solid: 0.15,
  strong: 0.2,
  heavy: 0.25,
  name: 0.35,
  decisive: 0.4,
};

/** Sous cette note, une trouvaille ne se montre pas. */
export const MIN_SCORE = 0.5;
/** Rien n'est certain : la structure ne dit pas l'intention. */
export const MAX_SCORE = 0.98;
/** Un pattern à qui il manque une pièce ne dépasse pas cette note. */
export const MAX_INCOMPLETE_SCORE = 0.6;

const HIGH_CONFIDENCE = 0.8;
const FAIR_CONFIDENCE = 0.65;

export function confidenceOf(score: number): 'haute' | 'moyenne' | 'faible' {
  if (score >= HIGH_CONFIDENCE) return 'haute';

  return score >= FAIR_CONFIDENCE ? 'moyenne' : 'faible';
}

/** Combien d'exemples une trouvaille cite, du plus court au plus long. */
export const SHOWN = {
  few: 3,
  some: 4,
  handful: 5,
  half: 6,
  several: 8,
  many: 10,
  dozen: 12,
  lots: 15,
  most: 20,
};
