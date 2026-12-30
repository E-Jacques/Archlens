// Les membres d'une classe, chacun avec ce que la branche en fait.
import { byId, DELTA, type Touch, type TypeRow } from './data.ts';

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
const touched = byId(DELTA?.touches ?? []);
const nameOf = (text: string) => MEMBER_NAME.exec(text)![0].trim();

/** Nombre de paramètres : départage deux méthodes du même nom. */
const arity = (text: string) => {
  const path = MEMBER_PARAMETERS.exec(text)?.[1].trim();

  return path ? path.split(',').length : 0;
};

/** Champs et méthodes, ceux qui changent d'abord. `rest` : ce qui change sans être un membre. */
export function membersOf(node: TypeRow): { fields: Member[]; methods: Member[]; rest: Part[] } {
  const own = touched.get(node.id);
  const left = new Set(own?.parts ?? []);
  const fresh = own?.status === 'ajouté' ? ('ajouté' as const) : undefined;

  const list = (of: string[], method: boolean): Member[] => {
    const mine = [...left].filter(
      (part) =>
        part.status &&
        OPENING_PARENTHESIS.test(part.text.split(':')[0]) === method &&
        !NOT_A_MEMBER.test(part.text),
    );

    const rows = of.map((text): Member => {
      const same = mine.filter(
        (part) =>
          left.has(part) &&
          part.status !== 'retiré' &&
          nameOf(part.text.replace(VALUE_PREFIX, '')) === nameOf(text),
      );

      const part = same.find((part) => arity(part.text) === arity(text)) ?? same[0];

      if (part) {
        left.delete(part);

        return { text, status: part.status, notes: part.notes };
      }

      return { text, ...(fresh ? { status: fresh } : {}) };
    });

    // Retiré, ou privé : absent de la liste publique, mais touché quand même.
    for (const part of mine)
      if (left.delete(part))
        rows.push({ text: part.text.replace(VALUE_PREFIX, ''), status: part.status, notes: part.notes });

    return rows.sort((first, second) => Number(!!second.status) - Number(!!first.status));
  };

  const methods = list(node.methods, true);
  const fields = list(node.kind === 'enum' && node.variants.length ? node.variants : node.fields, false);

  return { fields, methods, rest: [...left] };
}
