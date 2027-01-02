import type { View } from '@archlens/core/report/view.ts';
import { providerOf } from '@archlens/forges/registry.ts';

/** Les trois premières gravités demandent une décision ; les autres informent. */
const DECISIVE_SEVERITIES = 3;

/** L'analyse, posée dans la page par l'hôte. Une page montre une seule analyse, du début à la fin. */
export const VIEW = JSON.parse(document.getElementById('data')!.textContent!) as View;
export const REVIEW = VIEW.review;
/** D'où vient la demande de fusion : son vocabulaire et ses adresses. */
export const FORGE = providerOf(VIEW.pr?.forge);
export type Project = View['projects'][number];
export type TypeRow = View['types'][number];
export type FindingRow = View['findings'][number];
export type PatternRow = View['patterns'][number];
export type ModuleRow = View['projects'][number];
export type ReferenceRow = View['refs'][number];
export type InterfaceRow = View['interfaces'][number];
export type Delta = NonNullable<View['review']>['delta'];
export type Touch = Delta['touches'][number];
export type DeltaLink = Delta['links'][number];
export type Relation = Delta['classes']['relations'][number];
export type ClassNode = Delta['classes']['nodes'][number];
export type Status = Touch['status'];
export type TypeEdge = View['typeEdges'][number];
export type SequenceRow = View['sequences'][number];
export type ScreenRow = View['screens'][number];
export type ComponentRow = View['components'][number];
export type SourceLocation = { file: string; line: number };

export const SEVERITIES = ['critique', 'haute', 'moyenne', 'faible', 'info'];
/** Constats assez graves pour demander un avis, avec leur rang dans `V.findings`. */
export const points = VIEW.findings
  .map((finding, index) => ({ finding, index }))
  .filter(({ finding }) => SEVERITIES.indexOf(finding.severity) < DECISIVE_SEVERITIES);
export const ROLE: Record<string, string> = {
  server: 'expose',
  client: 'appelle',
  publish: 'émet',
  subscribe: 'écoute',
};
export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
export const byId = <T extends { id: string }>(items: readonly T[]): Map<string, T> =>
  new Map(items.map((item) => [item.id, item]));
/** Les composants des applications front. */
export const COMPONENTS = VIEW.components;
export const projects = byId(VIEW.projects);
export const packages = byId(VIEW.packages);
export const types = byId(VIEW.types);

const LANGUAGE_NAMES: Record<string, string> = {
  typescript: 'TypeScript',
  java: 'Java',
  rust: 'Rust',
  maven: 'Maven',
  gradle: 'Gradle',
  cargo: 'Cargo',
  nx: 'Nx',
};

export const nice = (text: string): string => LANGUAGE_NAMES[text] ?? text;
/** Ce que la branche change, élément par élément. */
export const DELTA = REVIEW?.delta;
