// Les remarques d'une relecture : à qui elles s'adressent, sous quelle forme un agent les lit, et où elles se posent dans une pull request.

const MEMBER_NATURE = /^(propriété|méthode)$/;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)/;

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
const member = (t: Target) => MEMBER_NATURE.test(t.nature);

/** Ce que vise une remarque, dans son ensemble. */
export function scopeOf(ts: Target[]): Scope {
  const [t] = ts;

  if (ts.length === 1)
    return member(t)
      ? 'membre'
      : t.nature === 'classe'
        ? 'classe'
        : t.nature === 'module'
          ? 'module'
          : 'fichier';

  return ts.every((x) => member(x) && x.classe && x.classe === t.classe && x.fichier === t.fichier)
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
      remarques: remarks.map((r) => ({
        id: r.id,
        portee: scopeOf(r.elements),
        texte: r.texte,
        elements: r.elements,
        le: r.le,
        ...(r.envoyee?.length ? { publiee: r.envoyee } : {}),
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

/** Lignes de la nouvelle version visibles dans un `patch` de GitHub. */
export function linesOf(patch: string | undefined): Set<number> {
  const out = new Set<number>();
  let at = 0;

  for (const l of (patch ?? '').split('\n')) {
    const m = HUNK_HEADER.exec(l);

    if (m) {
      at = Number(m[1]);
      continue;
    }

    if (at && (l[0] === '+' || l[0] === ' ')) out.add(at++);
  }

  return out;
}

const called = (t: Target) => `\`${t.classe ? `${t.classe}.` : ''}${t.nom}\``;

const whereIs = (t: Target) =>
  `${called(t)} (${t.nature}${t.statut === 'retiré' ? ', absent de la branche' : ''}, \`${t.fichier}${t.ligne ? `:${t.ligne}` : ''}\`)`;

/**
 * Où va une remarque :
 * - un membre : sur sa ligne ; plusieurs membres d'une même classe : sur la ligne de chacun ;
 * - une classe : sur son fichier ; un module : sur le fichier qui le déclare ;
 * - tout autre mélange : en commentaire général.
 * Quand GitHub ne permet pas la place voulue, on prend la suivante : la ligne, puis le fichier, puis le commentaire général.
 */
export function place(r: Pick<Remark, 'texte' | 'elements'>, can: Commentable): Placement[] {
  const scope = scopeOf(r.elements);

  const general = (ts: Target[]): Placement => ({
    sur: 'général',
    corps: `${r.texte}\n\n${ts.length > 1 ? `Concerne :\n${ts.map((t) => `- ${whereIs(t)}`).join('\n')}` : `Concerne ${whereIs(ts[0])}.`}`,
  });

  if (scope === 'plusieurs éléments') return [general(r.elements)];
  const out: Placement[] = [];
  const lost: Target[] = [];

  for (const t of r.elements) {
    const lines = can.get(t.fichier);

    if (!lines) {
      lost.push(t);
      continue;
    }

    const precise = t.nature !== 'classe' && t.nature !== 'module' && t.nature !== 'fichier';
    let line: number | undefined;

    if (precise && t.ligne)
      for (let i = t.ligne; i <= (t.fin ?? t.ligne) && line === undefined; i++) if (lines.has(i)) line = i;

    if (line !== undefined)
      out.push({
        sur: 'ligne',
        fichier: t.fichier,
        ligne: line,
        corps: line === t.ligne ? r.texte : `${called(t)} : ${r.texte}`,
      });
    else {
      const who = precise
        ? `${called(t)}${t.ligne ? ` (ligne ${t.ligne})` : ''} : `
        : t.nature === 'fichier'
          ? ''
          : `${t.nature === 'module' ? 'Module' : 'Classe'} ${called(t)} : `;

      out.push({ sur: 'fichier', fichier: t.fichier, corps: who + r.texte });
    }
  }

  if (lost.length) out.push(general(lost));

  return out;
}
