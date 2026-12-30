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
  const by = new Map(projects.map((p) => [p.id, p]));
  const parents = new Set(projects.map((p) => p.parent));

  const top = (p: Project): string => {
    let id = p.id !== '.' && parents.has(p.id) ? p.id : '.';
    const seen = new Set([p.id]);

    for (let q = by.get(p.parent ?? ''); q && q.id !== '.' && !seen.has(q.id); q = by.get(q.parent ?? '')) {
      seen.add(q.id);
      id = q.id;
    }

    return id;
  };

  const groups = new Map<string, string[]>();

  const put = (m: Map<string, string[]>, k: string, v: string) => {
    const xs = m.get(k);

    if (xs) xs.push(v);
    else m.set(k, [v]);
  };

  for (const p of projects) if (p.files) put(groups, top(p), p.id);

  const out: { id: string; modules: string[] }[] = [];

  const split = (id: string, modules: string[]) => {
    const parts = new Map<string, string[]>();

    if (modules.length > MAX) {
      const paths = modules.filter((m) => m !== '.').map((m) => m.split('/'));
      let common = 0;

      while (paths.every((s) => s.length > common + 1 && s[common] === paths[0][common])) common++;
      for (const s of paths)
        if (s.length > common + 1) put(parts, s.slice(0, common + 1).join('/'), s.join('/'));
    }

    const kept = [...parts].filter(([k, xs]) => k !== id && xs.length > 1 && xs.length < modules.length);
    const gone = new Set(kept.flatMap(([, xs]) => xs));
    const rest = modules.filter((m) => !gone.has(m));

    if (rest.length) out.push({ id, modules: rest });
    kept.forEach(([k, xs]) => split(k, xs));
  };

  for (const [id, modules] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) split(id, modules);

  return withNames(by, out);
}

function withNames(by: Map<string, Project>, out: { id: string; modules: string[] }[]): System[] {
  const label = (id: string) => by.get(id)?.name ?? id.split('/').pop()!;
  const count = new Map<string, number>();

  for (const s of out) count.set(label(s.id), (count.get(label(s.id)) ?? 0) + 1);

  return out.map((s) => ({ ...s, name: count.get(label(s.id))! > 1 && s.id !== '.' ? s.id : label(s.id) }));
}
