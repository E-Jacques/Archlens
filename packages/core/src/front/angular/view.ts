// Vue Angular : ce que l'utilisateur peut faire et ce qu'il voit, d'après le gabarit d'un composant.
import type { TypeDecl } from '../../model.ts';
import * as P from '../../posix.ts';
import type { Act, Ctx, Show, View, ViewAdapter } from '../ports.ts';
import { parseTemplate, type Block, type Piece, type Tag, type Text } from './template.ts';

const CAMEL_CASE_BOUNDARY = /([a-z\d])([A-Z])/g;
const QUESTION_MARK = /\?/;
const TERNARY_STRING = /[?:]\s*'([^']+)'/g;
const OUTER_QUOTES = /^['"`]|['"`]$/g;

const STRING_OR_NAME =
  /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(?<![\w$.])(?:this\.)?([A-Za-z_$][\w$]*)/g;

const OBJECT_POSITION = /([{,(])\s*$/;
const OBJECT_KEY_COLON = /^\s*:/;
const INSIDE_OBJECT = /\{[^}]*$/;
const TERNARY = /\?[^?.]/;
const TERNARY_WITH_STRING = /\?\s*['"]/;
const DOUBLE_QUOTES = /"/g;
const TEMPLATE_STRING = /^`.*`$/;
const TEMPLATE_HOLE = /\$\{.*?\}/g;
const STRING_CONCATENATION = /^\s*'|\+\s*'/;
const PLUS = /\s*\+\s*/;
const SINGLE_QUOTED = /^'([^']*)'$/;
const REPEATED_ELLIPSIS = /…(\s*…)+/g;
const PIPE = /(?<!\|)\|(?!\|)\s*[\w$]+(\s*:\s*)?/g;
const INTERPOLATION = /\{\{(.*?)\}\}/g;
const ICON_TAG = /^(mat-)?icon$|-icon$/i;
const BLANKS = /\s+/g;
const TRANSPARENT_BLOCK = /^(for|if)$/;
const ICON_LIKE_TAG = /icon/i;
const LIGATURE_NAME = /^[a-z_\d]+$/;
const ACTION_TAG = /button|^a$|item|label|chip|segment|option|tab|link|summary/i;
const LETTER_OR_DIGIT = /[\p{L}\d]/u;
const INTERPOLATED_REFERENCE = /\{\{\s*([\w$.()]+)/g;
const IDENTIFIERS = /[A-Za-z_$][\w$]*/g;
const BUTTON_TAG = /button/i;
const FOR_MICROSYNTAX = /let\s+(\w+)\s+of\s+([^;]+)/;
const AS_ALIAS = /\bas\s+(\w+)/;
const AS_CLAUSE = /\bas\s+\w+/;
const REFERENCE_OR_LET = /^#|^let-/;
const COMPONENT_SUFFIX = /Component$/;
const EVENT_BINDING = /^\((?!\()([\w.@-]+)\)$/;
const TWO_WAY_BINDING = /^\[\(([\w.-]+)\)\]$/;
const PROPERTY_BINDING = /^\[(?!\()([\w.@-]+)\]$/;
const ROUTE_ARRAY = /^\[\s*['"]\.{0,2}\//;
const HREF = /^href$/;
const ABSOLUTE_PATH = /^\/(?!\/)/;
const EVENT_CONTROL_CALL = /^\$event\.(stop|prevent)\w+\(\)$/;
const CALLED_MEMBER = /([\w$]+)?\.?\b([\w$]+)\(/;
const WRITE_METHOD = /^(set|emit|update|next|toggle)$/;
const SUBMIT_EVENT = /submit/i;
const ICON_VARIANT = /-(outline|sharp|filled)$/;
const DASHES = /[-_]/g;
const OUTER_BRACKETS = /^\[|\]$/g;
const BINDING_SIGIL = /^[(*#]/;
const MEMBER_OR_CALL = /[.(]/;
const IGNORED_ATTRIBUTE = /^(class|style|track|formControl\w*|formGroup\w*|breakpoints|initialBreakpoint)\b/;
const INTERPOLATION_START = /\{\{/;
const FOR_BLOCK = /^\s*(\w+)\s+of\s+(.+?)(;|$)/;
const CONDITION_BLOCK = /^(if|else if|switch|case)$/;
const BLOCK_ALIAS = /;\s*as\s+/;

const isTag = (p: Piece): p is Tag => 'tag' in p;
const isText = (p: Piece): p is Text => 'text' in p;

export const component = (t: TypeDecl) =>
  t.ui ? undefined : t.annotations.find((a) => a.name === 'Component');
const short = (s: string, n = 46) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const words = (s: string) => {
  const t = s.replace(CAMEL_CASE_BOUNDARY, '$1 $2').toLowerCase();

  return t[0].toUpperCase() + t.slice(1);
};

/** `{{ ouvert ? 'Fermer' : 'Ouvrir' }}` se lit « Fermer / Ouvrir ». */
const either = (e: string) =>
  (QUESTION_MARK.test(e) ? [...e.matchAll(TERNARY_STRING)].map((m) => m[1]).join(' / ') : '') || '…';

const selectors = new WeakMap<object, Map<string, TypeDecl[]>>();

/** Composant du dépôt que désigne une balise, ou un attribut comme `rlButton`. */
function childOf(cx: Ctx, tag: Tag, from: TypeDecl): TypeDecl | undefined {
  let m = selectors.get(cx.ix);

  if (!m) {
    m = new Map();

    for (const t of cx.ix.types)
      for (const s of (component(t)?.props.selector?.text ?? '').replace(OUTER_QUOTES, '').split(',')) {
        const k = s.trim();

        if (k) (m.get(k) ?? m.set(k, []).get(k)!).push(t);
      }

    selectors.set(cx.ix, m);
  }

  const c =
    m.get(tag.tag) ?? tag.attrs.flatMap(([a]) => m!.get(`${tag.tag}[${a}]`) ?? m!.get(`[${a}]`) ?? [])[0];

  if (!c) return undefined;
  if (!Array.isArray(c)) return c;
  if (c.length === 1) return c[0];

  // Deux applications ont parfois la même balise : la plus proche dans le dépôt est la bonne.
  const near = (t: TypeDecl) => {
    const [a, b] = [t.file.split('/'), from.file.split('/')];
    let i = 0;

    while (a[i] === b[i] && i < a.length) i++;

    return i;
  };

  return c.find((t) => cx.ix.resolve(t.name, from.file) === t) ?? [...c].sort((a, b) => near(b) - near(a))[0];
}

type Scope = Map<string, string>;

/** `item.id` avec `item` tiré de `items()` → `(this.items()).id`. */
function rewrite(expr: string, scope: Scope, has: (n: string) => boolean): string {
  return expr.replace(STRING_OR_NAME, (all, str: string | undefined, id: string, at: number) => {
    if (str) return str;
    const before = OBJECT_POSITION.exec(expr.slice(0, at))?.[1];
    const after = expr.slice(at + all.length);

    if (before && before !== '(' && OBJECT_KEY_COLON.test(after) && INSIDE_OBJECT.test(expr.slice(0, at)))
      return all;
    if (scope.has(id)) return scope.get(id) || all;

    return has(id) ? `this.${id}` : all;
  });
}

/** Gestes sans libellé à l'écran. */
const GESTURE: Record<string, string> = {
  ionRefresh: 'Tirer pour rafraîchir',
  ionInfinite: 'Arriver en bas de la liste',
  didDismiss: 'Fermer la fenêtre',
  willDismiss: 'Fermer la fenêtre',
  ionModalDidDismiss: 'Fermer la fenêtre',
  ionChange: 'Changer la valeur',
  scroll: 'Faire défiler',
  submit: 'Valider le formulaire',
  ngSubmit: 'Valider le formulaire',
};

/** Le texte d'une expression : `'Retirer ' + nom + ' de la liste'` → « Retirer … de la liste ». */
function spoken(v: string): string | undefined {
  if (TERNARY.test(v) && TERNARY_WITH_STRING.test(v)) {
    const e = either(v.replace(DOUBLE_QUOTES, "'"));

    return e === '…' ? undefined : e;
  }

  if (TEMPLATE_STRING.test(v)) return v.slice(1, -1).replace(TEMPLATE_HOLE, '…');
  if (!STRING_CONCATENATION.test(v)) return undefined;

  return v
    .split(PLUS)
    .map((x) => SINGLE_QUOTED.exec(x.trim())?.[1] ?? '…')
    .join('')
    .replace(REPEATED_ELLIPSIS, '…')
    .trim();
}

const noPipe = (s: string) => s.replace(PIPE, ' , ');

export const angularView: ViewAdapter = {
  entering: /^(constructor|ngOnInit|ngAfterViewInit|ngOnChanges|ionViewWillEnter|ionViewDidEnter)$/,
  read(view: TypeDecl, cx: Ctx): View {
    const c = component(view);
    const out: View = { acts: [], shows: [], children: [] };

    if (!c) return out;
    const url = c.props.templateUrl?.text.replace(OUTER_QUOTES, '');
    const file = url ? P.normalize(P.join(P.dirname(view.file), url)) : view.file;
    const src = url ? cx.html(file) : c.props.template?.text;

    if (!src) return out;
    const names = new Set<string>();

    for (const t of [view, ...cx.ix.supers(view)]) {
      t.fields.forEach((f) => names.add(f.name));
      t.methods.forEach((m) => names.add(m.name));
    }

    const has = (n: string) => names.has(n) && n !== '<init>';
    const loc = (line: number) => ({ file, line: url ? line : view.line });

    /** Ce qu'on lit dans une balise. Les valeurs calculées deviennent « … ». */
    const words1 = (ps: Piece[]): string =>
      ps
        .map((p) =>
          isText(p)
            ? p.text.replace(INTERPOLATION, (_, e: string) => either(e))
            : isTag(p)
              ? ICON_TAG.test(p.tag)
                ? ''
                : words1(p.kids)
              : p.block === 'let'
                ? ''
                : words1(p.kids),
        )
        .filter(Boolean)
        .join(' ')
        .replace(BLANKS, ' ')
        .trim();

    const nested = (ps: Piece[]): boolean =>
      ps.some((p) => !isText(p) && ((!isTag(p) && TRANSPARENT_BLOCK.test(p.block)) || nested(p.kids)));

    const literal = spoken;

    const icon = (ps: Piece[]): string | undefined => {
      for (const p of ps) {
        if (isText(p)) continue;

        const n =
          isTag(p) && ICON_LIKE_TAG.test(p.tag)
            ? (attr(p, 'name', 'icon') ??
              LIGATURE_NAME.exec(
                p.kids
                  .map((q) => (isText(q) ? q.text : ''))
                  .join('')
                  .trim(),
              )?.[0])
            : undefined;

        const r = n ?? icon(p.kids);

        if (r) return r;
      }

      return undefined;
    };

    const attr = (t: Tag, ...ns: string[]): string | undefined => {
      for (const n of ns)
        for (const [k, v] of t.attrs)
          if (v && (k === n ? v : (k === `[${n}]` || k === `[attr.${n}]`) && literal(v)))
            return k === n ? v : literal(v);

      return undefined;
    };

    const said = (t: Tag): string => {
      const own = ACTION_TAG.test(t.tag) || !nested(t.kids) ? words1(t.kids) : '';

      return short(
        attr(t, 'aria-label') ??
          (LETTER_OR_DIGIT.test(own) && own.length < 70 ? own : undefined) ??
          attr(t, 'actionLabel', 'label', 'heading', 'title', 'placeholder', 'alt', 'name') ??
          '',
      );
    };

    /** Un bouton qui n'affiche qu'une valeur porte le nom de cette valeur. */
    const shown = (t: Tag): string => {
      const e = t.kids.flatMap((k) =>
        isText(k) ? [...k.text.matchAll(INTERPOLATED_REFERENCE)].map((m) => m[1]) : [],
      )[0];

      const v = e?.match(IDENTIFIERS)?.at(-1);

      return v ?? '';
    };

    const submit = (t: Tag): string => {
      const find = (ps: Piece[]): string => {
        for (const p of ps) {
          if (isTag(p) && BUTTON_TAG.test(p.tag) && attr(p, 'type') !== 'button' && said(p)) return said(p);

          if (!isText(p)) {
            const r = find(p.kids);

            if (r) return r;
          }
        }

        return '';
      };

      return find(t.kids);
    };

    const walk = (ps: Piece[], scope: Scope, near?: Tag): void => {
      let sc = scope;

      for (const p of ps) {
        const code = (e: string, s = sc) => rewrite(noPipe(e), s, has);

        if (isText(p)) {
          const found = [...p.text.matchAll(INTERPOLATION)].map((m) => code(m[1]));

          for (const f of found) out.shows.push({ code: f, at: loc(p.line) });
          continue;
        }

        if (!isTag(p)) {
          if (p.block === 'let') {
            const k = p.expr.indexOf('=');

            sc = new Map(sc).set(p.expr.slice(0, k), `(${code(p.expr.slice(k + 1))})`);
            continue;
          }

          block(p, sc, near, code);
          continue;
        }

        let inner = sc;

        for (const [k, v] of p.attrs) {
          if (k === '*ngFor') {
            const m = FOR_MICROSYNTAX.exec(v);

            if (m) {
              inner = new Map(inner).set(m[1], `(${code(m[2])})`);
              out.shows.push({ code: code(m[2]), at: loc(p.line) });
            }
          }

          if (k === '*ngIf') {
            const [e] = v.split(';');
            const as = AS_ALIAS.exec(v)?.[1];

            if (as) inner = new Map(inner).set(as, `(${code(e.replace(AS_CLAUSE, ''))})`);
            out.shows.push({ code: code(e.replace(AS_CLAUSE, '')), at: loc(p.line) });
          }

          if (REFERENCE_OR_LET.test(k)) inner = new Map(inner).set(k.replace(REFERENCE_OR_LET, ''), '');
        }

        const now = (e: string) => code(e, inner);
        const child = childOf(cx, p, view);

        if (child && !out.children.includes(child)) out.children.push(child);
        const part = child ? words(child.name.replace(COMPONENT_SUFFIX, '')) : '';
        const label = said(p) || part;
        const reads: string[] = [];

        for (const [k, v] of p.attrs) {
          const on = EVENT_BINDING.exec(k)?.[1];
          const two = TWO_WAY_BINDING.exec(k)?.[1];
          const bind = PROPERTY_BINDING.exec(k)?.[1];

          if (
            k === 'routerLink' ||
            bind === 'routerLink' ||
            (bind && ROUTE_ARRAY.test(v)) ||
            (HREF.test(k) && ABSOLUTE_PATH.test(v))
          )
            out.acts.push({
              label,
              event: 'lien',
              code: '',
              at: loc(p.line),
              link: bind ? now(v) : `'${v}'`,
            });
          else if (on && v && !EVENT_CONTROL_CALL.test(v)) {
            const f = CALLED_MEMBER.exec(v);
            const h = f && WRITE_METHOD.test(f[2]) ? (f[1] ?? on) : f?.[2];
            const what = SUBMIT_EVENT.test(on) ? submit(p) || label : label;
            const sign = icon(p.kids);

            out.acts.push({
              label:
                what && what === part
                  ? `${what} : ${words(on).toLowerCase()}`
                  : what ||
                    GESTURE[on] ||
                    (shown(p) && words(shown(p))) ||
                    (sign
                      ? `Icône ${words(sign.replace(ICON_VARIANT, '').replace(DASHES, ' ')).toLowerCase()}`
                      : words(h ?? on)),
              event: on,
              code: now(v),
              at: loc(p.line),
              ...(!what && shown(p) ? { value: shown(p) } : {}),
              ...(child
                ? {
                    from: child,
                    given: Object.fromEntries(
                      p.attrs.flatMap(([a, x]) => {
                        const n = a.replace(OUTER_BRACKETS, '');
                        const s = a === n ? x : spoken(x);

                        return s && !BINDING_SIGIL.test(a) ? [[n, s]] : [];
                      }),
                    ),
                  }
                : {}),
            });
          } else if (two && v) {
            reads.push(now(v));
            if (has(v.split(MEMBER_OR_CALL)[0]))
              out.acts.push({
                label: label || words(v),
                event: 'saisie',
                code: `${now(v)}.set($event)`,
                at: loc(p.line),
              });
          } else if (bind && v) {
            if (!IGNORED_ATTRIBUTE.test(bind)) reads.push(now(v));
          } else if (INTERPOLATION_START.test(v))
            reads.push(...[...v.matchAll(INTERPOLATION)].map((m) => now(m[1])));
        }

        for (const x of reads) out.shows.push({ code: x, at: loc(p.line) });
        walk(p.kids, inner, p);
      }
    };

    const block = (p: Block, sc: Scope, near: Tag | undefined, code: (e: string) => string): void => {
      let inner = sc;

      if (p.block === 'for') {
        const m = FOR_BLOCK.exec(p.expr);

        if (m) {
          inner = new Map(sc).set(m[1], `(${code(m[2])})`);
          for (const v of ['$index', '$first', '$last', '$count', '$odd', '$even']) inner.set(v, '');
          out.shows.push({ code: code(m[2]), at: loc(p.line) });
        }
      } else if (CONDITION_BLOCK.test(p.block) && p.expr) {
        const [e, as] = p.expr.split(BLOCK_ALIAS);

        if (as) inner = new Map(sc).set(as.trim(), `(${code(e)})`);
        if (p.block !== 'case') out.shows.push({ code: code(e), at: loc(p.line) });
      }

      walk(p.kids, inner, near);
    };

    walk(parseTemplate(src), new Map());

    return out;
  },
};
