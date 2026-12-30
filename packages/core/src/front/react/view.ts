// Vue React : ce que l'utilisateur peut faire et ce qu'il voit, d'après le JSX lu à l'extraction.
import type { TypeDeclaration } from '../../model.ts';
import type { Action, FrontContext, View, ViewAdapter } from '../ports.ts';

const CAMEL_CASE_BOUNDARY = /([a-z\d])([A-Z])/g;

const words = (text: string) => {
  const otherText = text.replace(CAMEL_CASE_BOUNDARY, '$1 $2').toLowerCase();

  return otherText[0].toUpperCase() + otherText.slice(1);
};

/** Gestes sans libellé à l'écran. */
const GESTURE: Record<string, string> = { submit: 'Valider le formulaire', scroll: 'Faire défiler' };

export const reactView: ViewAdapter = {
  entering: /^useEffect$/,
  read(view: TypeDeclaration, context: FrontContext): View {
    const ui = view.markup;

    if (!ui) return { actions: [], shows: [], children: [] };
    const at = (line: number) => ({ file: view.file, line });

    const find = (name: string) => {
      const type = context.index.resolve(name, view.file);

      return type?.markup ? type : undefined;
    };

    return {
      children: [...new Set(ui.children.map(find).filter((type) => type !== undefined))],
      shows: ui.shows.map((shownKey) => ({ code: shownKey.code, at: at(shownKey.line) })),
      actions: ui.actions.map((action): Action => {
        const from = action.child ? find(action.child) : undefined;
        const part = action.child ? words(action.child) : '';

        return {
          label:
            action.label ||
            GESTURE[action.event] ||
            (action.event === 'lien'
              ? ''
              : part
                ? `${part} : ${words(action.event).toLowerCase()}`
                : words(action.event)),
          event: action.event,
          code: action.code,
          at: at(action.line),
          ...(action.value ? { value: action.value } : {}),
          ...(action.to ? { to: action.to } : {}),
          ...(action.event === 'lien' ? { link: action.code || 'lien' } : {}),
          ...(action.does ? { does: action.does } : {}),
          ...(from ? { from, emits: action.property, given: action.given } : {}),
        };
      }),
    };
  },
};
