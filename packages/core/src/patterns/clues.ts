import type { PatternName } from './catalog.ts';
import type { PatternInstance } from '../model.ts';

/** Sous ce score, on ne dit pas « c'est ce pattern » : on dit ce qu'il faudrait voir pour en être sûr. */
const SURE = 0.65;

const WANTED: Record<string, string> = {
  Singleton: 'Un constructeur privé : rien n’empêche de créer une seconde instance.',
  Facade: 'Des appelants dans un autre module, qui passent par elle au lieu d’appeler ses collaborateurs.',
  Mediator:
    'Une interface de médiateur, ou un nom qui dit ce rôle : ces classes se connaissent peut-être simplement.',
  Observer: 'Un nom ou une méthode d’abonnement qui dit que les éléments sont des abonnés.',
  Command: 'Une annulation, ou plusieurs commandes pour un même déclencheur.',
  Bridge: 'Une seconde variante de l’abstraction : avec une seule, la seconde hiérarchie ne sert pas encore.',
  Adapter: 'Une traduction complète du contrat vers un code étranger, ou un nom d’adaptateur.',
  'Monolithe modulaire': 'Un point de déploiement unique : aucun Dockerfile ni service trouvé.',
  'Backend for Frontend': 'Un nom de BFF, ou davantage de services agrégés.',
};

/** `missing`, quand il en faut un. */
export const lacking = (
  pattern: PatternName,
  score: number,
  missing?: string[],
): Pick<PatternInstance, 'missing'> =>
  missing?.length
    ? { missing }
    : score < SURE
      ? {
          missing: [
            WANTED[pattern] ??
              'Un second indice : le code n’en montre qu’un, qui peut vouloir dire autre chose.',
          ],
        }
      : {};
export const isSure = (pattern: PatternInstance): boolean => !pattern.missing;
