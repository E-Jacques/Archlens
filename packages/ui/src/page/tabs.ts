import type { IconName } from '../lib/icons.tsx';
import { COMPONENTS, REVIEW } from './data.ts';

export type ScreenId =
  'synthese' | 'modules' | 'echanges' | 'sequences' | 'patterns' | 'composants' | 'mermaid';

/** Un onglet, ou la visite guidée. */
export type Place = ScreenId | 'revue';

export interface Tab {
  id: ScreenId;
  label: string;
  icon: IconName;
  short?: string;
}
/** Les écrans, dans l'ordre des touches 1 à 7. */
export const TABS: Tab[] = [
  { id: 'synthese', label: REVIEW ? 'Changements' : 'Vue d’ensemble', icon: 'map', short: 'Carte' },
  { id: 'modules', label: 'Modules', icon: 'classes' },
  { id: 'echanges', label: 'Échanges', icon: 'swap' },
  { id: 'sequences', label: 'Cas d’usage', icon: 'sequences', short: 'Usages' },
  // Seulement s'il y a une interface à montrer.
  ...(COMPONENTS.length ? [{ id: 'composants', label: 'Composants', icon: 'tree' } satisfies Tab] : []),
  { id: 'patterns', label: 'Patterns', icon: 'moyenne' },
  { id: 'mermaid', label: 'Diagrammes', icon: 'copy' },
];
