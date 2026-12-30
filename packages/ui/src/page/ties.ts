// Liens d'un module, dits en mots.
import { n } from '../lib/text.ts';
import { typesOf } from './classes.js';
import { projects, R, V, type Project, type TypeRow } from './data.ts';
import { code, flows, marks, systems } from './map.js';

export interface Tie { from: string; to: string; text: string; alert?: string; isNew?: boolean }
interface Mark { kind: string; from: string; to: string; f: number }
/** `from` s'appuie sur `to` : par son code, ses routes ou ses messages. */
export const ties: Tie[] = (() => {
  const out: Tie[] = [];
  const signs = marks as Mark[];
  const bad = new Map(signs.filter((m) => m.kind === 'ref').map((m) => [`${m.from}>${m.to}`, m.f]));
  for (const r of V.refs) if (r.status !== 'structurelle' && r.from !== r.to) {
    const f = bad.get(`${r.from}>${r.to}`);
    out.push({ from: r.from, to: r.to, text: r.uses ? `utilise son code (${n(r.uses, 'fichier')})` : 'déclaré, sans usage trouvé', alert: f !== undefined ? V.findings[f].label : r.status === 'non déclarée' ? 'Non déclarée' : undefined, isNew: r.isNew });
  }
  for (const x of flows as { from: string; to: string[]; kind: string; text: string }[]) for (const to of x.to) out.push(x.kind === 'message' ? { from: to, to: x.from, text: `écoute ${x.text}` } : { from: x.from, to, text: `appelle ${x.text}` });
  for (const m of signs) if (m.kind === 'broken') {
    const gone = R!.interfaces.filter((i) => i.status === 'supprimée' && i.breaking && [m.from, m.to].includes(i.projectId));
    const msg = gone[0]?.kind === 'message';
    out.push({ from: msg ? m.to : m.from, to: msg ? m.from : m.to, text: `${msg ? 'écoute' : 'appelle'} encore ${gone.slice(0, 2).map((i) => i.channel ?? i.label).join(', ')}`, alert: 'Rupture' });
  }
  return out;
})();

const top = (id: string) => { const ts = [...(typesOf(id) as TypeRow[])].filter((t) => t.fanIn).sort((a, b) => b.fanIn - a.fanIn).slice(0, 3).map((t) => t.name); return ts.length ? `Les plus utilisées : ${ts.join(', ')}.` : ''; };
export const describe = (p: Project): string => p.description ?? (p.types ? `${n(p.types, 'classe')} dans ${n(p.files, 'fichier')}. ${top(p.id)}` : `${n(p.files, 'fichier')}, sans classe.`);

export interface System { id: string; name: string; modules: string[]; description?: string }
/** Un système de la carte, ou n'importe quel module qui en contient d'autres. */
export function system(id: string): System | undefined {
  const s = systems.get(id); const p = projects.get(id);
  if (s) return { ...s, description: p?.description };
  if (!p) return undefined;
  const inside = (q: Project) => { for (let x: Project | undefined = q, i = 0; x && i < 20; x = projects.get(x.parent!), i++) if (x.id === id) return true; return false; };
  return { id, name: p.name, description: p.description, modules: code.filter(inside).map((q) => q.id) };
}
/** Ce qui traverse la limite d'un système. */
export function outer(s: System): { by: Tie[]; on: Tie[] } {
  const inn = new Set(s.modules);
  return { by: ties.filter((t) => !inn.has(t.from) && inn.has(t.to)), on: ties.filter((t) => inn.has(t.from) && !inn.has(t.to)) };
}
