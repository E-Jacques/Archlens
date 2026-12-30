// Les membres d'une classe, chacun avec ce que la branche en fait.
import { byId, D, type Touch, type TypeRow } from './data.ts';

type Part = Touch['parts'][number];
export interface Member {
  text: string;
  status?: Part['status'];
  notes?: string[];
}
const touched = byId(D?.touches ?? []);
const nameOf = (s: string) => /^(?:new )?[^(:]+/.exec(s)![0].trim();

/** Nombre de paramètres : départage deux méthodes du même nom. */
const arity = (s: string) => {
  const p = /\((.*)\)/.exec(s)?.[1].trim();

  return p ? p.split(',').length : 0;
};

/** Champs et méthodes, ceux qui changent d'abord. `rest` : ce qui change sans être un membre. */
export function membersOf(t: TypeRow): { fields: Member[]; methods: Member[]; rest: Part[] } {
  const own = touched.get(t.id);
  const left = new Set(own?.parts ?? []);
  const fresh = own?.status === 'ajouté' ? ('ajouté' as const) : undefined;

  const list = (of: string[], method: boolean): Member[] => {
    const mine = [...left].filter(
      (p) =>
        p.status &&
        /\(/.test(p.text.split(':')[0]) === method &&
        !/^(hérite de|réalise|annotation|réglages|déclaration|devient|n’est) ?/.test(p.text),
    );

    const rows = of.map((text): Member => {
      const same = mine.filter(
        (p) =>
          left.has(p) && p.status !== 'retiré' && nameOf(p.text.replace(/^valeur /, '')) === nameOf(text),
      );

      const p = same.find((x) => arity(x.text) === arity(text)) ?? same[0];

      if (p) {
        left.delete(p);

        return { text, status: p.status, notes: p.notes };
      }

      return { text, ...(fresh ? { status: fresh } : {}) };
    });

    // Retiré, ou privé : absent de la liste publique, mais touché quand même.
    for (const p of mine)
      if (left.delete(p))
        rows.push({ text: p.text.replace(/^valeur /, ''), status: p.status, notes: p.notes });

    return rows.sort((a, b) => Number(!!b.status) - Number(!!a.status));
  };

  const methods = list(t.methods, true);
  const fields = list(t.kind === 'enum' && t.variants.length ? t.variants : t.fields, false);

  return { fields, methods, rest: [...left] };
}
