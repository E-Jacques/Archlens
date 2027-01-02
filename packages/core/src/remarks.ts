// Les remarques d'une relecture : à qui elles s'adressent, sous quelle forme un agent les lit, et où elles se posent dans une pull request ou une merge request.

const MEMBER_NATURE = /^(propriété|méthode)$/;
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)/;

export type Nature = 'propriété' | 'méthode' | 'classe' | 'fonction' | 'module' | 'fichier' | 'élément';
/** Ce sur quoi porte une remarque. `classe` : celle d'un membre. Pas de `ligne` pour ce que la branche a retiré. */
export interface Target {
  nature: Nature;
  nom: string;
  classe?: string;
  module?: string;
  fichier: string;
  ligne?: number;
  fin?: number;
  statut?: string;
}
export interface Remark {
  id: string;
  texte: string;
  elements: Target[];
  le: string;
  /** Adresses des commentaires publiés. */ envoyee?: string[];
}
/** D'où vient la relecture. */
export interface Origin {
  depot: string;
  branche?: string;
  base?: string;
  pull_request?: { numero: number; titre: string; adresse: string };
}

export const FORMAT = 'archlens/remarques/1';
export const GUIDE = [
  'Ce fichier contient les remarques d’une personne qui a relu l’architecture de cette branche dans archlens. Elles vous sont adressées : traitez-les dans l’ordre.',
  'Chaque entrée de « remarques » est une demande. « texte » dit ce qui est attendu ; « elements » dit sur quoi, et rien d’autre n’est visé.',
  '« portee » résume la cible : un membre, plusieurs membres d’une même classe, une classe, un module, ou plusieurs éléments.',
  'Quand une remarque a plusieurs éléments, elle porte sur eux ensemble (leur relation, leur répartition) : ne la traitez pas élément par élément, sauf si le texte le demande.',
  '« fichier » part de la racine du dépôt. « ligne » est celle de la déclaration au moment de la relecture : si le code a bougé, retrouvez l’élément par « nom » et « classe ».',
  'Un élément « retiré » n’existe plus dans la branche : la remarque porte sur sa disparition. Pour un module, « fichier » est celui qui le déclare (package.json, Cargo.toml, pom.xml…), mais la remarque concerne tout le module.',
  'Si une remarque est une question, répondez-y sans modifier le code. Si elle est ambiguë ou contredit une règle du dépôt, dites-le au lieu de deviner.',
  'À la fin, répondez pour chaque « id » : fait, répondu ou non traité, avec la raison. Ne modifiez pas ce fichier : archlens le réécrit.',
];

export type Scope =
  'membre' | 'plusieurs membres d’une classe' | 'classe' | 'module' | 'fichier' | 'plusieurs éléments';
const member = (target: Target) => MEMBER_NATURE.test(target.nature);

/** Ce que vise une remarque, dans son ensemble. */
export function scopeOf(targets: Target[]): Scope {
  const [target] = targets;

  if (targets.length === 1)
    return member(target)
      ? 'membre'
      : target.nature === 'classe'
        ? 'classe'
        : target.nature === 'module'
          ? 'module'
          : 'fichier';

  return targets.every(
    (otherTarget) =>
      member(otherTarget) &&
      otherTarget.classe &&
      otherTarget.classe === target.classe &&
      otherTarget.fichier === target.fichier,
  )
    ? 'plusieurs membres d’une classe'
    : 'plusieurs éléments';
}

/** Le document remis à un agent. */
export function remarksFile(from: Origin, remarks: Remark[], now = new Date()): string {
  return `${JSON.stringify(
    {
      format: FORMAT,
      mode_emploi: GUIDE,
      ...from,
      ecrit_le: now.toISOString(),
      remarques: remarks.map((remark) => ({
        id: remark.id,
        portee: scopeOf(remark.elements),
        texte: remark.texte,
        elements: remark.elements,
        le: remark.le,
        ...(remark.envoyee?.length ? { publiee: remark.envoyee } : {}),
      })),
    },
    null,
    2,
  )}\n`;
}

/** Un commentaire à publier. `ligne` : dans le code ; `fichier` : sur le fichier entier ; `général` : sur la pull request. */
export type Placement =
  | { sur: 'ligne'; fichier: string; ligne: number; corps: string }
  | { sur: 'fichier'; fichier: string; corps: string }
  | { sur: 'général'; corps: string };
/** Les lignes qu'un fichier de la pull request permet de commenter. Un fichier absent n'est pas dans la pull request. */
export type Commentable = Map<string, Set<number>>;

/** Lignes de la nouvelle version visibles dans un diff, chacune avec son numéro dans l'ancienne si elle n'a pas changé. */
export function oldLinesOf(patch: string | undefined): Map<number, number | undefined> {
  const out = new Map<number, number | undefined>();
  let [old, at] = [0, 0];

  for (const line of (patch ?? '').split('\n')) {
    const match = HUNK_HEADER.exec(line);

    if (match) [old, at] = [Number(match[1]), Number(match[2])];
    else if (!at) continue;
    else if (line[0] === '+') out.set(at++, undefined);
    else if (line[0] === '-') old++;
    else if (line[0] === ' ') out.set(at++, old++);
  }

  return out;
}

/** Lignes de la nouvelle version visibles dans un diff. */
export const linesOf = (patch: string | undefined): Set<number> => new Set(oldLinesOf(patch).keys());

const called = (target: Target) => `\`${target.classe ? `${target.classe}.` : ''}${target.nom}\``;

const whereIs = (target: Target) =>
  `${called(target)} (${target.nature}${target.statut === 'retiré' ? ', absent de la branche' : ''}, \`${target.fichier}${target.ligne ? `:${target.ligne}` : ''}\`)`;

/**
 * Où va une remarque :
 * - un membre : sur sa ligne ; plusieurs membres d'une même classe : sur la ligne de chacun ;
 * - une classe : sur son fichier ; un module : sur le fichier qui le déclare ;
 * - tout autre mélange : en commentaire général.
 * Quand la forge ne permet pas la place voulue, on prend la suivante : la ligne, puis le fichier, puis le commentaire général.
 */
export function place(remark: Pick<Remark, 'texte' | 'elements'>, can: Commentable): Placement[] {
  const scope = scopeOf(remark.elements);

  const general = (targets: Target[]): Placement => ({
    sur: 'général',
    corps: `${remark.texte}\n\n${targets.length > 1 ? `Concerne :\n${targets.map((target) => `- ${whereIs(target)}`).join('\n')}` : `Concerne ${whereIs(targets[0])}.`}`,
  });

  if (scope === 'plusieurs éléments') return [general(remark.elements)];
  const out: Placement[] = [];
  const lost: Target[] = [];

  for (const target of remark.elements) {
    const lines = can.get(target.fichier);

    if (!lines) {
      lost.push(target);
      continue;
    }

    const precise = target.nature !== 'classe' && target.nature !== 'module' && target.nature !== 'fichier';
    let line: number | undefined;

    if (precise && target.ligne)
      for (let index = target.ligne; index <= (target.fin ?? target.ligne) && line === undefined; index++)
        if (lines.has(index)) line = index;

    if (line !== undefined)
      out.push({
        sur: 'ligne',
        fichier: target.fichier,
        ligne: line,
        corps: line === target.ligne ? remark.texte : `${called(target)} : ${remark.texte}`,
      });
    else {
      const who = precise
        ? `${called(target)}${target.ligne ? ` (ligne ${target.ligne})` : ''} : `
        : target.nature === 'fichier'
          ? ''
          : `${target.nature === 'module' ? 'Module' : 'Classe'} ${called(target)} : `;

      out.push({ sur: 'fichier', fichier: target.fichier, corps: who + remark.texte });
    }
  }

  if (lost.length) out.push(general(lost));

  return out;
}
