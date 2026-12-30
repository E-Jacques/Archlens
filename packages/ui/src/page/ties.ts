// Liens d'un module, dits en mots.
import { counted } from '../lib/text.ts';
import { typesOf } from './classes.ts';
import { projects, REVIEW, VIEW, type Project } from './data.ts';
import { code, flows, marks, systems } from './map.ts';

const MOST_EXAMPLES = 3;
const MOST_ANCESTORS = 20;

export interface Tie {
  from: string;
  to: string;
  text: string;
  alert?: string;
  isNew?: boolean;
}

/** Les références de code entre modules. */
function referenceTies(): Tie[] {
  const out: Tie[] = [];

  const bad = new Map(
    marks.filter((mark) => mark.kind === 'ref').map((mark) => [`${mark.from}>${mark.to}`, mark.finding]),
  );

  for (const reference of VIEW.refs)
    if (reference.status !== 'structurelle' && reference.from !== reference.to) {
      const count = bad.get(`${reference.from}>${reference.to}`);

      out.push({
        from: reference.from,
        to: reference.to,
        text: reference.uses
          ? `utilise son code (${counted(reference.uses, 'fichier')})`
          : 'déclaré, sans usage trouvé',
        alert:
          count !== undefined
            ? VIEW.findings[count].label
            : reference.status === 'non déclarée'
              ? 'Non déclarée'
              : undefined,
        isNew: reference.isNew,
      });
    }

  return out;
}

/** Les routes appelées et les messages écoutés. */
function flowTies(): Tie[] {
  const out: Tie[] = [];

  for (const flow of flows)
    for (const to of flow.to)
      out.push(
        flow.kind === 'message'
          ? { from: to, to: flow.from, text: `écoute ${flow.text}` }
          : { from: flow.from, to, text: `appelle ${flow.text}` },
      );

  return out;
}

/** Ce qui est encore appelé alors que la branche l'a retiré. */
function brokenTies(): Tie[] {
  const out: Tie[] = [];

  for (const mark of marks)
    if (mark.kind === 'broken') {
      const gone = REVIEW!.interfaces.filter(
        (interfaceChange) =>
          interfaceChange.status === 'supprimée' &&
          interfaceChange.breaking &&
          [mark.from, mark.to].includes(interfaceChange.projectId),
      );

      const isMessage = gone[0]?.kind === 'message';

      out.push({
        from: isMessage ? mark.to : mark.from,
        to: isMessage ? mark.from : mark.to,
        text: `${isMessage ? 'écoute' : 'appelle'} encore ${gone
          .slice(0, 2)
          .map((interfaceChange) => interfaceChange.channel ?? interfaceChange.label)
          .join(', ')}`,
        alert: 'Rupture',
      });
    }

  return out;
}

/** `from` s'appuie sur `to` : par son code, ses routes ou ses messages. */
export const ties: Tie[] = [...referenceTies(), ...flowTies(), ...brokenTies()];

const top = (id: string) => {
  const names = [...typesOf(id)]
    .filter((node) => node.fanIn)
    .sort((first, second) => second.fanIn - first.fanIn)
    .slice(0, MOST_EXAMPLES)
    .map((node) => node.name);

  return names.length ? `Les plus utilisées : ${names.join(', ')}.` : '';
};

export const describe = (project: Project): string =>
  project.description ??
  (project.types
    ? `${counted(project.types, 'classe')} dans ${counted(project.files, 'fichier')}. ${top(project.id)}`
    : `${counted(project.files, 'fichier')}, sans classe.`);

export interface System {
  id: string;
  name: string;
  modules: string[];
  description?: string;
}

/** Un système de la carte, ou n'importe quel module qui en contient d'autres. */
export function system(id: string): System | undefined {
  const system = systems.get(id);
  const project = projects.get(id);

  if (system) return { ...system, description: project?.description };
  if (!project) return undefined;

  const inside = (project: Project) => {
    for (
      let otherProject: Project | undefined = project, interfaceChange = 0;
      otherProject && interfaceChange < MOST_ANCESTORS;
      otherProject = projects.get(otherProject.parent!), interfaceChange++
    )
      if (otherProject.id === id) return true;

    return false;
  };

  return {
    id,
    name: project.name,
    description: project.description,
    modules: code.filter(inside).map((project) => project.id),
  };
}

/** Ce qui traverse la limite d'un système. */
export function outer(system: System): { by: Tie[]; on: Tie[] } {
  const incoming = new Set(system.modules);

  return {
    by: ties.filter((tie) => !incoming.has(tie.from) && incoming.has(tie.to)),
    on: ties.filter((tie) => incoming.has(tie.from) && !incoming.has(tie.to)),
  };
}
