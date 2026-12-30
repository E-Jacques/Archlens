import type { Project } from '../model.ts';

/** Un ensemble de modules livrés ou rangés ensemble : un plateau sur la carte. */
export interface System {
  id: string;
  name: string;
  modules: string[];
}

/** Au-delà, un système se lit mal : on le redécoupe selon ses dossiers. */
const MAX = 12;

/** Regroupe les modules qui ont du code, d'après les agrégateurs puis, si c'est trop gros, d'après les dossiers. */
export function systems(projects: Project[]): System[] {
  const by = new Map(projects.map((project) => [project.id, project]));
  const parents = new Set(projects.map((project) => project.parent));

  const top = (project: Project): string => {
    let id = project.id !== '.' && parents.has(project.id) ? project.id : '.';
    const seen = new Set([project.id]);

    for (
      let foundProject = by.get(project.parent ?? '');
      foundProject && foundProject.id !== '.' && !seen.has(foundProject.id);
      foundProject = by.get(foundProject.parent ?? '')
    ) {
      seen.add(foundProject.id);
      id = foundProject.id;
    }

    return id;
  };

  const groups = new Map<string, string[]>();

  const put = (groups: Map<string, string[]>, key: string, value: string) => {
    const modules = groups.get(key);

    if (modules) modules.push(value);
    else groups.set(key, [value]);
  };

  for (const project of projects) if (project.files) put(groups, top(project), project.id);

  const out: { id: string; modules: string[] }[] = splitGroups(put, groups);

  return withNames(by, out);
}

function splitGroups(
  put: (groups: Map<string, string[]>, key: string, value: string) => void,
  groups: Map<string, string[]>,
) {
  const out: { id: string; modules: string[] }[] = [];

  const split = (id: string, modules: string[]) => {
    const parts = new Map<string, string[]>();

    if (modules.length > MAX) {
      const paths = modules.filter((module) => module !== '.').map((module) => module.split('/'));
      let common = 0;

      while (paths.every((segments) => segments.length > common + 1 && segments[common] === paths[0][common]))
        common++;
      for (const segments of paths)
        if (segments.length > common + 1)
          put(parts, segments.slice(0, common + 1).join('/'), segments.join('/'));
    }

    const kept = [...parts].filter(
      ([key, otherModules]) => key !== id && otherModules.length > 1 && otherModules.length < modules.length,
    );

    const gone = new Set(kept.flatMap(([, modules]) => modules));
    const rest = modules.filter((module) => !gone.has(module));

    if (rest.length) out.push({ id, modules: rest });
    kept.forEach(([key, modules]) => split(key, modules));
  };

  for (const [id, modules] of [...groups].sort((first, second) => first[0].localeCompare(second[0])))
    split(id, modules);

  return out;
}

function withNames(by: Map<string, Project>, out: { id: string; modules: string[] }[]): System[] {
  const label = (id: string) => by.get(id)?.name ?? id.split('/').pop()!;
  const count = new Map<string, number>();

  for (const system of out) count.set(label(system.id), (count.get(label(system.id)) ?? 0) + 1);

  return out.map((system) => ({
    ...system,
    name: count.get(label(system.id))! > 1 && system.id !== '.' ? system.id : label(system.id),
  }));
}
