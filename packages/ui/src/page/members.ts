// Les membres d'une classe, chacun avec ce que la branche en fait.
import { byId, D, type Touch, type TypeRow } from './data.ts';

const MEMBER_NAME = /^(?:new )?[^(:]+/;
const MEMBER_PARAMETERS = /\((.*)\)/;
const OPENING_PARENTHESIS = /\(/;
const NOT_A_MEMBER = /^(hérite de|réalise|annotation|réglages|déclaration|devient|n’est) ?/;
const VALUE_PREFIX = /^valeur /;

type Part = Touch['parts'][number];
export interface Member {
  text: string;
  status?: Part['status'];
  notes?: string[];
}
const touched = byId(D?.touches ?? []);
const nameOf = (s: string) => MEMBER_NAME.exec(s)![0].trim();

/** Nombre de paramètres : départage deux méthodes du même nom. */
const arity = (s: string) => {
  const p = MEMBER_PARAMETERS.exec(s)?.[1].trim();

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
        p.status && OPENING_PARENTHESIS.test(p.text.split(':')[0]) === method && !NOT_A_MEMBER.test(p.text),
    );

    const rows = of.map((text): Member => {
      const same = mine.filter(
        (p) =>
          left.has(p) && p.status !== 'retiré' && nameOf(p.text.replace(VALUE_PREFIX, '')) === nameOf(text),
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
        rows.push({ text: p.text.replace(VALUE_PREFIX, ''), status: p.status, notes: p.notes });

    return rows.sort((a, b) => Number(!!b.status) - Number(!!a.status));
  };

  const methods = list(t.methods, true);
  const fields = list(t.kind === 'enum' && t.variants.length ? t.variants : t.fields, false);

  return { fields, methods, rest: [...left] };
}
