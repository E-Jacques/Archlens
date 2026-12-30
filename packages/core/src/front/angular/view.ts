// Vue Angular : ce que l'utilisateur peut faire et ce qu'il voit, d'après le gabarit d'un composant.
import type { TypeDecl } from '../../model.ts';
import * as P from '../../posix.ts';
import type { Act, Ctx, Show, View, ViewAdapter } from '../ports.ts';
import { parseTemplate, type Block, type Piece, type Tag, type Text } from './template.ts';

const isTag = (p: Piece): p is Tag => 'tag' in p;
const isText = (p: Piece): p is Text => 'text' in p;

export const component = (t: TypeDecl) =>
  t.ui ? undefined : t.annotations.find((a) => a.name === 'Component');
const short = (s: string, n = 46) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const words = (s: string) => {
  const t = s.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase();

  return t[0].toUpperCase() + t.slice(1);
};

/** `{{ ouvert ? 'Fermer' : 'Ouvrir' }}` se lit « Fermer / Ouvrir ». */
const either = (e: string) =>
  (/\?/.test(e) ? [...e.matchAll(/[?:]\s*'([^']+)'/g)].map((m) => m[1]).join(' / ') : '') || '…';

const selectors = new WeakMap<object, Map<string, TypeDecl[]>>();

/** Composant du dépôt que désigne une balise, ou un attribut comme `rlButton`. */
function childOf(cx: Ctx, tag: Tag, from: TypeDecl): TypeDecl | undefined {
  let m = selectors.get(cx.ix);

  if (!m) {
    m = new Map();

    for (const t of cx.ix.types)
      for (const s of (component(t)?.props.selector?.text ?? '').replace(/^['"`]|['"`]$/g, '').split(',')) {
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
  return expr.replace(
    /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(?<![\w$.])(?:this\.)?([A-Za-z_$][\w$]*)/g,
    (all, str: string | undefined, id: string, at: number) => {
      if (str) return str;
      const before = /([{,(])\s*$/.exec(expr.slice(0, at))?.[1];
      const after = expr.slice(at + all.length);

      if (before && before !== '(' && /^\s*:/.test(after) && /\{[^}]*$/.test(expr.slice(0, at))) return all;
      if (scope.has(id)) return scope.get(id) || all;

      return has(id) ? `this.${id}` : all;
    },
  );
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
  if (/\?[^?.]/.test(v) && /\?\s*['"]/.test(v)) {
    const e = either(v.replace(/"/g, "'"));

    return e === '…' ? undefined : e;
  }

  if (/^`.*`$/.test(v)) return v.slice(1, -1).replace(/\$\{.*?\}/g, '…');
  if (!/^\s*'|\+\s*'/.test(v)) return undefined;

  return v
    .split(/\s*\+\s*/)
    .map((x) => /^'([^']*)'$/.exec(x.trim())?.[1] ?? '…')
    .join('')
    .replace(/…(\s*…)+/g, '…')
    .trim();
}

const noPipe = (s: string) => s.replace(/(?<!\|)\|(?!\|)\s*[\w$]+(\s*:\s*)?/g, ' , ');

export const angularView: ViewAdapter = {
  entering: /^(constructor|ngOnInit|ngAfterViewInit|ngOnChanges|ionViewWillEnter|ionViewDidEnter)$/,
  read(view: TypeDecl, cx: Ctx): View {
    const c = component(view);
    const out: View = { acts: [], shows: [], children: [] };

    if (!c) return out;
    const url = c.props.templateUrl?.text.replace(/^['"`]|['"`]$/g, '');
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
            ? p.text.replace(/\{\{(.*?)\}\}/g, (_, e: string) => either(e))
            : isTag(p)
              ? /^(mat-)?icon$|-icon$/i.test(p.tag)
                ? ''
                : words1(p.kids)
              : p.block === 'let'
                ? ''
                : words1(p.kids),
        )
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

    const nested = (ps: Piece[]): boolean =>
      ps.some((p) => !isText(p) && ((!isTag(p) && /^(for|if)$/.test(p.block)) || nested(p.kids)));

    const literal = spoken;

    const icon = (ps: Piece[]): string | undefined => {
      for (const p of ps) {
        if (isText(p)) continue;

        const n =
          isTag(p) && /icon/i.test(p.tag)
            ? (attr(p, 'name', 'icon') ??
              /^[a-z_\d]+$/.exec(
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
      const own =
        /button|^a$|item|label|chip|segment|option|tab|link|summary/i.test(t.tag) || !nested(t.kids)
          ? words1(t.kids)
          : '';

      return short(
        attr(t, 'aria-label') ??
          (/[\p{L}\d]/u.test(own) && own.length < 70 ? own : undefined) ??
          attr(t, 'actionLabel', 'label', 'heading', 'title', 'placeholder', 'alt', 'name') ??
          '',
      );
    };

    /** Un bouton qui n'affiche qu'une valeur porte le nom de cette valeur. */
    const shown = (t: Tag): string => {
      const e = t.kids.flatMap((k) =>
        isText(k) ? [...k.text.matchAll(/\{\{\s*([\w$.()]+)/g)].map((m) => m[1]) : [],
      )[0];

      const v = e?.match(/[A-Za-z_$][\w$]*/g)?.at(-1);

      return v ?? '';
    };

    const submit = (t: Tag): string => {
      const find = (ps: Piece[]): string => {
        for (const p of ps) {
          if (isTag(p) && /button/i.test(p.tag) && attr(p, 'type') !== 'button' && said(p)) return said(p);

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
          const found = [...p.text.matchAll(/\{\{(.*?)\}\}/g)].map((m) => code(m[1]));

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
            const m = /let\s+(\w+)\s+of\s+([^;]+)/.exec(v);

            if (m) {
              inner = new Map(inner).set(m[1], `(${code(m[2])})`);
              out.shows.push({ code: code(m[2]), at: loc(p.line) });
            }
          }

          if (k === '*ngIf') {
            const [e] = v.split(';');
            const as = /\bas\s+(\w+)/.exec(v)?.[1];

            if (as) inner = new Map(inner).set(as, `(${code(e.replace(/\bas\s+\w+/, ''))})`);
            out.shows.push({ code: code(e.replace(/\bas\s+\w+/, '')), at: loc(p.line) });
          }

          if (/^#|^let-/.test(k)) inner = new Map(inner).set(k.replace(/^#|^let-/, ''), '');
        }

        const now = (e: string) => code(e, inner);
        const child = childOf(cx, p, view);

        if (child && !out.children.includes(child)) out.children.push(child);
        const part = child ? words(child.name.replace(/Component$/, '')) : '';
        const label = said(p) || part;
        const reads: string[] = [];

        for (const [k, v] of p.attrs) {
          const on = /^\((?!\()([\w.@-]+)\)$/.exec(k)?.[1];
          const two = /^\[\(([\w.-]+)\)\]$/.exec(k)?.[1];
          const bind = /^\[(?!\()([\w.@-]+)\]$/.exec(k)?.[1];

          if (
            k === 'routerLink' ||
            bind === 'routerLink' ||
            (bind && /^\[\s*['"]\.{0,2}\//.test(v)) ||
            (/^href$/.test(k) && /^\/(?!\/)/.test(v))
          )
            out.acts.push({
              label,
              event: 'lien',
              code: '',
              at: loc(p.line),
              link: bind ? now(v) : `'${v}'`,
            });
          else if (on && v && !/^\$event\.(stop|prevent)\w+\(\)$/.test(v)) {
            const f = /([\w$]+)?\.?\b([\w$]+)\(/.exec(v);
            const h = f && /^(set|emit|update|next|toggle)$/.test(f[2]) ? (f[1] ?? on) : f?.[2];
            const what = /submit/i.test(on) ? submit(p) || label : label;
            const sign = icon(p.kids);

            out.acts.push({
              label:
                what && what === part
                  ? `${what} : ${words(on).toLowerCase()}`
                  : what ||
                    GESTURE[on] ||
                    (shown(p) && words(shown(p))) ||
                    (sign
                      ? `Icône ${words(sign.replace(/-(outline|sharp|filled)$/, '').replace(/[-_]/g, ' ')).toLowerCase()}`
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
                        const n = a.replace(/^\[|\]$/g, '');
                        const s = a === n ? x : spoken(x);

                        return s && !/^[(*#]/.test(a) ? [[n, s]] : [];
                      }),
                    ),
                  }
                : {}),
            });
          } else if (two && v) {
            reads.push(now(v));
            if (has(v.split(/[.(]/)[0]))
              out.acts.push({
                label: label || words(v),
                event: 'saisie',
                code: `${now(v)}.set($event)`,
                at: loc(p.line),
              });
          } else if (bind && v) {
            if (
              !/^(class|style|track|formControl\w*|formGroup\w*|breakpoints|initialBreakpoint)\b/.test(bind)
            )
              reads.push(now(v));
          } else if (/\{\{/.test(v)) reads.push(...[...v.matchAll(/\{\{(.*?)\}\}/g)].map((m) => now(m[1])));
        }

        for (const x of reads) out.shows.push({ code: x, at: loc(p.line) });
        walk(p.kids, inner, p);
      }
    };

    const block = (p: Block, sc: Scope, near: Tag | undefined, code: (e: string) => string): void => {
      let inner = sc;

      if (p.block === 'for') {
        const m = /^\s*(\w+)\s+of\s+(.+?)(;|$)/.exec(p.expr);

        if (m) {
          inner = new Map(sc).set(m[1], `(${code(m[2])})`);
          for (const v of ['$index', '$first', '$last', '$count', '$odd', '$even']) inner.set(v, '');
          out.shows.push({ code: code(m[2]), at: loc(p.line) });
        }
      } else if (/^(if|else if|switch|case)$/.test(p.block) && p.expr) {
        const [e, as] = p.expr.split(/;\s*as\s+/);

        if (as) inner = new Map(sc).set(as.trim(), `(${code(e)})`);
        if (p.block !== 'case') out.shows.push({ code: code(e), at: loc(p.line) });
      }

      walk(p.kids, inner, near);
    };

    walk(parseTemplate(src), new Map());

    return out;
  },
};
