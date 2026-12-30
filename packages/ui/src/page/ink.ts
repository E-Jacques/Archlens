// Ce que les dessins partagent : graisses, traits, proportions du texte.

/** Graisses du texte. */
export const WEIGHT = { regular: 400, bold: 700, heavy: 800 };

/** Du milieu d'un texte à sa ligne de base, en part de sa taille. */
export const BASELINE = 0.36;

/** Tirets d'un trait fin : ce qui est inchangé, retiré ou indirect. */
export const DASHES = [6, 5];

/** Fin d'arc : un peu plus de 2π, le cercle est fermé. */
export const FULL_CIRCLE = 7;

/** Écart sous lequel deux mesures sont égales. */
export const EPSILON = 1e-6;

/** Nom d'un module dans son cadre : sa taille, et ce que son cadre lui ajoute en largeur. */
export const MODULE_NAME = { size: 22, margins: 60 };

/** La pastille « ! » d'un élément visé par un constat. */
export const ALARM = { radius: 10, leastRadius: 7, gap: 4, markY: 0.55, markSize: 1.5 };

/** Une ligne de membre : sa hauteur, et l'espace autour d'une section. */
export const ROW = { height: 20, sectionPad: 14, top: 7, inset: 2 };
