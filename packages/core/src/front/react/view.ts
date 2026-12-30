// Vue React : ce que l'utilisateur peut faire et ce qu'il voit, d'après le JSX lu à l'extraction.
import type { TypeDecl } from '../../model.ts';
import type { Act, Ctx, View, ViewAdapter } from '../ports.ts';

const CAMEL_CASE_BOUNDARY = /([a-z\d])([A-Z])/g;

const words = (s: string) => {
  const t = s.replace(CAMEL_CASE_BOUNDARY, '$1 $2').toLowerCase();

  return t[0].toUpperCase() + t.slice(1);
};

/** Gestes sans libellé à l'écran. */
const GESTURE: Record<string, string> = { submit: 'Valider le formulaire', scroll: 'Faire défiler' };

export const reactView: ViewAdapter = {
  entering: /^useEffect$/,
  read(view: TypeDecl, cx: Ctx): View {
    const ui = view.markup;

    if (!ui) return { actions: [], shows: [], children: [] };
    const at = (line: number) => ({ file: view.file, line });

    const find = (name: string) => {
      const t = cx.index.resolve(name, view.file);

      return t?.markup ? t : undefined;
    };

    return {
      children: [...new Set(ui.children.map(find).filter((t) => t !== undefined))],
      shows: ui.shows.map((s) => ({ code: s.code, at: at(s.line) })),
      actions: ui.actions.map((a): Act => {
        const from = a.child ? find(a.child) : undefined;
        const part = a.child ? words(a.child) : '';

        return {
          label:
            a.label ||
            GESTURE[a.event] ||
            (a.event === 'lien' ? '' : part ? `${part} : ${words(a.event).toLowerCase()}` : words(a.event)),
          event: a.event,
          code: a.code,
          at: at(a.line),
          ...(a.value ? { value: a.value } : {}),
          ...(a.to ? { to: a.to } : {}),
          ...(a.event === 'lien' ? { link: a.code || 'lien' } : {}),
          ...(a.does ? { does: a.does } : {}),
          ...(from ? { from, emits: a.property, given: a.given } : {}),
        };
      }),
    };
  },
};
