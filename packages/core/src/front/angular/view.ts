// Vue Angular : ce que l'utilisateur peut faire et ce qu'il voit, d'après le gabarit d'un composant.
import type { TypeDeclaration } from '../../model.ts';
import * as posix from '../../posix.ts';
import type { Action, FrontContext, Show, View, ViewAdapter } from '../ports.ts';
import { parseTemplate, type Block, type Piece, type Tag, type Text } from './template.ts';

const MAX_LABEL = 70;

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

const isTag = (piece: Piece): piece is Tag => 'tag' in piece;
const isText = (piece: Piece): piece is Text => 'text' in piece;

export const component = (type: TypeDeclaration) =>
  type.markup ? undefined : type.annotations.find((annotation) => annotation.name === 'Component');
const short = (text: string, count = 46) =>
  text.length > count ? `${text.slice(0, count - 1).trimEnd()}…` : text;

const words = (text: string) => {
  const otherText = text.replace(CAMEL_CASE_BOUNDARY, '$1 $2').toLowerCase();

  return otherText[0].toUpperCase() + otherText.slice(1);
};

/** `{{ ouvert ? 'Fermer' : 'Ouvrir' }}` se lit « Fermer / Ouvrir ». */
const either = (expression: string) =>
  (QUESTION_MARK.test(expression)
    ? [...expression.matchAll(TERNARY_STRING)].map((match) => match[1]).join(' / ')
    : '') || '…';

const selectors = new WeakMap<object, Map<string, TypeDeclaration[]>>();

/** Composant du dépôt que désigne une balise, ou un attribut comme `rlButton`. */
function childOf(context: FrontContext, tag: Tag, from: TypeDeclaration): TypeDeclaration | undefined {
  let bySelector = selectors.get(context.index);

  if (!bySelector) {
    bySelector = new Map();

    for (const type of context.index.types)
      for (const part of (component(type)?.properties.selector?.text ?? '')
        .replace(OUTER_QUOTES, '')
        .split(',')) {
        const key = part.trim();

        if (key) (bySelector.get(key) ?? bySelector.set(key, []).get(key)!).push(type);
      }

    selectors.set(context.index, bySelector);
  }

  const candidates =
    bySelector.get(tag.tag) ??
    tag.attributes.flatMap(
      ([first]) => bySelector!.get(`${tag.tag}[${first}]`) ?? bySelector!.get(`[${first}]`) ?? [],
    )[0];

  if (!candidates) return undefined;
  if (!Array.isArray(candidates)) return candidates;
  if (candidates.length === 1) return candidates[0];

  // Deux applications ont parfois la même balise : la plus proche dans le dépôt est la bonne.
  const near = (type: TypeDeclaration) => {
    const [ownPath, otherPath] = [type.file.split('/'), from.file.split('/')];
    let index = 0;

    while (ownPath[index] === otherPath[index] && index < ownPath.length) index++;

    return index;
  };

  return (
    candidates.find((type) => context.index.resolve(type.name, from.file) === type) ??
    [...candidates].sort((first, second) => near(second) - near(first))[0]
  );
}

type Scope = Map<string, string>;

/** `item.id` avec `item` tiré de `items()` → `(this.items()).id`. */
function rewrite(expression: string, scope: Scope, has: (name: string) => boolean): string {
  return expression.replace(STRING_OR_NAME, (all, string: string | undefined, id: string, at: number) => {
    if (string) return string;
    const before = OBJECT_POSITION.exec(expression.slice(0, at))?.[1];
    const after = expression.slice(at + all.length);

    if (
      before &&
      before !== '(' &&
      OBJECT_KEY_COLON.test(after) &&
      INSIDE_OBJECT.test(expression.slice(0, at))
    )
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
function spoken(value: string): string | undefined {
  if (TERNARY.test(value) && TERNARY_WITH_STRING.test(value)) {
    const expression = either(value.replace(DOUBLE_QUOTES, "'"));

    return expression === '…' ? undefined : expression;
  }

  if (TEMPLATE_STRING.test(value)) return value.slice(1, -1).replace(TEMPLATE_HOLE, '…');
  if (!STRING_CONCATENATION.test(value)) return undefined;

  return value
    .split(PLUS)
    .map((part) => SINGLE_QUOTED.exec(part.trim())?.[1] ?? '…')
    .join('')
    .replace(REPEATED_ELLIPSIS, '…')
    .trim();
}

const noPipe = (text: string) => text.replace(PIPE, ' , ');

export const angularView: ViewAdapter = {
  entering: /^(constructor|ngOnInit|ngAfterViewInit|ngOnChanges|ionViewWillEnter|ionViewDidEnter)$/,
  read(view: TypeDeclaration, context: FrontContext): View {
    return new TemplateReader(view, context).run();
  },
};

interface ReadBindingInput {
  key: string;
  value: string;
  label: string;
  parent: Tag;
  now: (expression: string) => string;
  part: string;
  child: TypeDeclaration | undefined;
  reads: string[];
}

interface AddActionInput {
  value: string;
  on: string;
  parent: Tag;
  label: string;
  part: string;
  now: (expression: string) => string;
  child: TypeDeclaration | undefined;
}

class TemplateReader {
  private readonly view: TypeDeclaration;
  private readonly context: FrontContext;
  private readonly out: View = { actions: [], shows: [], children: [] };
  private url!: string;
  private file!: string;
  private readonly names = new Set<string>();
  private readonly literal = spoken;

  constructor(view: TypeDeclaration, context: FrontContext) {
    this.view = view;
    this.context = context;
  }

  run(): View {
    const candidates = component(this.view);

    if (!candidates) return this.out;

    this.url = candidates.properties.templateUrl?.text.replace(OUTER_QUOTES, '');

    this.file = this.url
      ? posix.normalize(posix.join(posix.dirname(this.view.file), this.url))
      : this.view.file;

    const source = this.url ? this.context.html(this.file) : candidates.properties.template?.text;

    if (!source) return this.out;

    for (const type of [this.view, ...this.context.index.supers(this.view)]) {
      type.fields.forEach((field) => this.names.add(field.name));
      type.methods.forEach((callable) => this.names.add(callable.name));
    }

    this.walk(parseTemplate(source), new Map());

    return this.out;
  }

  private readonly has = (name: string): boolean => this.names.has(name) && name !== '<init>';

  private locate(line: number): { file: string; line: number } {
    return { file: this.file, line: this.url ? line : this.view.line };
  }

  /** Ce qu'on lit dans une balise. Les valeurs calculées deviennent « … ». */
  private words1(pieces: Piece[]): string {
    return pieces
      .map((piece) =>
        isText(piece)
          ? piece.text.replace(INTERPOLATION, (_, expression: string) => either(expression))
          : isTag(piece)
            ? ICON_TAG.test(piece.tag)
              ? ''
              : this.words1(piece.children)
            : piece.block === 'let'
              ? ''
              : this.words1(piece.children),
      )
      .filter(Boolean)
      .join(' ')
      .replace(BLANKS, ' ')
      .trim();
  }

  private nested(pieces: Piece[]): boolean {
    return pieces.some(
      (piece) =>
        !isText(piece) &&
        ((!isTag(piece) && TRANSPARENT_BLOCK.test(piece.block)) || this.nested(piece.children)),
    );
  }

  private icon(pieces: Piece[]): string | undefined {
    for (const piece of pieces) {
      if (isText(piece)) continue;

      const name =
        isTag(piece) && ICON_LIKE_TAG.test(piece.tag)
          ? (this.attributeOf(piece, 'name', 'icon') ??
            LIGATURE_NAME.exec(
              piece.children
                .map((piece) => (isText(piece) ? piece.text : ''))
                .join('')
                .trim(),
            )?.[0])
          : undefined;

      const role = name ?? this.icon(piece.children);

      if (role) return role;
    }

    return undefined;
  }

  private attributeOf(tag: Tag, ...names: string[]): string | undefined {
    for (const name of names)
      for (const [key, value] of tag.attributes)
        if (
          value &&
          (key === name ? value : (key === `[${name}]` || key === `[attr.${name}]`) && this.literal(value))
        )
          return key === name ? value : this.literal(value);

    return undefined;
  }

  private said(tag: Tag): string {
    const own = ACTION_TAG.test(tag.tag) || !this.nested(tag.children) ? this.words1(tag.children) : '';

    return short(
      this.attributeOf(tag, 'aria-label') ??
        (LETTER_OR_DIGIT.test(own) && own.length < MAX_LABEL ? own : undefined) ??
        this.attributeOf(tag, 'actionLabel', 'label', 'heading', 'title', 'placeholder', 'alt', 'name') ??
        '',
    );
  }

  /** Un bouton qui n'affiche qu'une valeur porte le nom de cette valeur. */
  private shown(tag: Tag): string {
    const expression = tag.children.flatMap((piece) =>
      isText(piece) ? [...piece.text.matchAll(INTERPOLATED_REFERENCE)].map((match) => match[1]) : [],
    )[0];

    const value = expression?.match(IDENTIFIERS)?.at(-1);

    return value ?? '';
  }

  private submit(tag: Tag): string {
    const find = (pieces: Piece[]): string => {
      for (const piece of pieces) {
        if (
          isTag(piece) &&
          BUTTON_TAG.test(piece.tag) &&
          this.attributeOf(piece, 'type') !== 'button' &&
          this.said(piece)
        )
          return this.said(piece);

        if (!isText(piece)) {
          const role = find(piece.children);

          if (role) return role;
        }
      }

      return '';
    };

    return find(tag.children);
  }

  private walk(pieces: Piece[], scope: Scope, near?: Tag): void {
    let otherScope = scope;

    for (const piece of pieces) {
      const code = (expression: string, innerScope = otherScope) =>
        rewrite(noPipe(expression), innerScope, this.has);

      if (isText(piece)) {
        const found = [...piece.text.matchAll(INTERPOLATION)].map((match) => code(match[1]));

        for (const callee of found) this.out.shows.push({ code: callee, at: this.locate(piece.line) });
        continue;
      }

      if (!isTag(piece)) {
        if (piece.block === 'let') {
          const index = piece.expression.indexOf('=');

          otherScope = new Map(otherScope).set(
            piece.expression.slice(0, index),
            `(${code(piece.expression.slice(index + 1))})`,
          );
          continue;
        }

        this.block(piece, otherScope, near, code);
        continue;
      }

      const inner = this.readDirectives(otherScope, piece, code);

      const now = (expression: string) => code(expression, inner);
      const child = childOf(this.context, piece, this.view);

      if (child && !this.out.children.includes(child)) this.out.children.push(child);
      const part = child ? words(child.name.replace(COMPONENT_SUFFIX, '')) : '';
      const label = this.said(piece) || part;
      const reads: string[] = [];

      for (const [key, value] of piece.attributes) {
        this.readBinding({ key: key, value: value, label, parent: piece, now, part, child, reads });
      }

      for (const read of reads) this.out.shows.push({ code: read, at: this.locate(piece.line) });
      this.walk(piece.children, inner, piece);
    }
  }

  private readBinding({
    key: key,
    value: value,
    label,
    parent: tag,
    now,
    part,
    child,
    reads,
  }: ReadBindingInput): void {
    const on = EVENT_BINDING.exec(key)?.[1];
    const two = TWO_WAY_BINDING.exec(key)?.[1];
    const bind = PROPERTY_BINDING.exec(key)?.[1];

    if (
      key === 'routerLink' ||
      bind === 'routerLink' ||
      (bind && ROUTE_ARRAY.test(value)) ||
      (HREF.test(key) && ABSOLUTE_PATH.test(value))
    )
      this.out.actions.push({
        label,
        event: 'lien',
        code: '',
        at: this.locate(tag.line),
        link: bind ? now(value) : `'${value}'`,
      });
    else if (on && value && !EVENT_CONTROL_CALL.test(value)) {
      this.addAction({ value: value, on, parent: tag, label, part, now, child });
    } else if (two && value) {
      reads.push(now(value));
      if (this.has(value.split(MEMBER_OR_CALL)[0]))
        this.out.actions.push({
          label: label || words(value),
          event: 'saisie',
          code: `${now(value)}.set($event)`,
          at: this.locate(tag.line),
        });
    } else if (bind && value) {
      if (!IGNORED_ATTRIBUTE.test(bind)) reads.push(now(value));
    } else if (INTERPOLATION_START.test(value))
      reads.push(...[...value.matchAll(INTERPOLATION)].map((match) => now(match[1])));
  }

  private addAction({ value: value, on, parent: tag, label, part, now, child }: AddActionInput): void {
    const match = CALLED_MEMBER.exec(value);
    const host = match && WRITE_METHOD.test(match[2]) ? (match[1] ?? on) : match?.[2];
    const what = SUBMIT_EVENT.test(on) ? this.submit(tag) || label : label;
    const sign = this.icon(tag.children);

    this.out.actions.push({
      label:
        what && what === part
          ? `${what} : ${words(on).toLowerCase()}`
          : what ||
            GESTURE[on] ||
            (this.shown(tag) && words(this.shown(tag))) ||
            (sign
              ? `Icône ${words(sign.replace(ICON_VARIANT, '').replace(DASHES, ' ')).toLowerCase()}`
              : words(host ?? on)),
      event: on,
      code: now(value),
      at: this.locate(tag.line),
      ...(!what && this.shown(tag) ? { value: this.shown(tag) } : {}),
      ...(child
        ? {
            from: child,
            given: Object.fromEntries(
              tag.attributes.flatMap(([first, item]) => {
                const name = first.replace(OUTER_BRACKETS, '');
                const text = first === name ? item : spoken(item);

                return text && !BINDING_SIGIL.test(first) ? [[name, text]] : [];
              }),
            ),
          }
        : {}),
    });
  }

  private readDirectives(scope: Scope, tag: Tag, code: (expression: string, scope?: Scope) => string): Scope {
    let inner = scope;

    for (const [key, value] of tag.attributes) {
      if (key === '*ngFor') {
        const match = FOR_MICROSYNTAX.exec(value);

        if (match) {
          inner = new Map(inner).set(match[1], `(${code(match[2])})`);
          this.out.shows.push({ code: code(match[2]), at: this.locate(tag.line) });
        }
      }

      if (key === '*ngIf') {
        const [expression] = value.split(';');
        const as = AS_ALIAS.exec(value)?.[1];

        if (as) inner = new Map(inner).set(as, `(${code(expression.replace(AS_CLAUSE, ''))})`);
        this.out.shows.push({ code: code(expression.replace(AS_CLAUSE, '')), at: this.locate(tag.line) });
      }

      if (REFERENCE_OR_LET.test(key)) inner = new Map(inner).set(key.replace(REFERENCE_OR_LET, ''), '');
    }

    return inner;
  }

  private block(
    block: Block,
    scope: Scope,
    near: Tag | undefined,
    code: (expression: string) => string,
  ): void {
    let inner = scope;

    if (block.block === 'for') {
      const match = FOR_BLOCK.exec(block.expression);

      if (match) {
        inner = new Map(scope).set(match[1], `(${code(match[2])})`);
        for (const value of ['$index', '$first', '$last', '$count', '$odd', '$even']) inner.set(value, '');
        this.out.shows.push({ code: code(match[2]), at: this.locate(block.line) });
      }
    } else if (CONDITION_BLOCK.test(block.block) && block.expression) {
      const [expression, as] = block.expression.split(BLOCK_ALIAS);

      if (as) inner = new Map(scope).set(as.trim(), `(${code(expression)})`);
      if (block.block !== 'case')
        this.out.shows.push({ code: code(expression), at: this.locate(block.line) });
    }

    this.walk(block.children, inner, near);
  }
}
