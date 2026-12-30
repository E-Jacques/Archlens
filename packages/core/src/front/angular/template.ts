import { CLOSING, OPENING } from '../../text.ts';

// Lecture d'un gabarit Angular : balises, attributs, et blocs `@if`, `@for`, `@let`…

const COMMENT_END = '-->';
/** Fenêtres de lecture : une expression régulière n'a pas à parcourir tout le gabarit. */
const LONG_WINDOW = 200;
const BLOCK_WINDOW = 30;
const TAG_WINDOW = 80;
const EQUALS_WINDOW = 50;

const BLANKS = /\s+/g;
const LETTER = /[a-zA-Z]/;
const TAG_NAME = /^[\w:.-]+/;
const ATTRIBUTE_NAME = /^[^\s=>/]+/;
const ATTRIBUTE_EQUALS = /^\s*=\s*/;
const BARE_VALUE = /^[^\s>]*/;
const RAW_TEXT_TAG = /^(script|style|svg)$/i;
const LET_DECLARATION = /^@(let)\s+([\w$]+)\s*=\s*/;
const ANY_QUOTE = /["'`]/;

const CONTROL_BLOCK =
  /^@(if|else if|else|for|empty|switch|case|default|defer|placeholder|loading|error)\b\s*/;

export interface Tag {
  tag: string;
  attrs: [string, string][];
  children: Piece[];
  line: number;
}
export interface Text {
  text: string;
  line: number;
}
export interface Block {
  block: string;
  expression: string;
  children: Piece[];
  line: number;
}
export type Piece = Tag | Text | Block;

const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

/** Position qui suit la parenthèse fermante de celle qui s'ouvre en `i`. */
function closing(s: string, i: number): number {
  let d = 0;
  let q = '';

  for (; i < s.length; i++) {
    const c = s[i];

    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = '';
      continue;
    }

    if (c === '"' || c === "'" || c === '`') q = c;
    else if (c === '(') d++;
    else if (c === ')' && !--d) return i + 1;
  }

  return s.length;
}

export function parseTemplate(s: string): Piece[] {
  return new TemplateParser(s).run();
}

class TemplateParser {
  private readonly source: string;
  private readonly root: Piece[] = [];
  private readonly stack: { children: Piece[]; tag?: string }[];
  private position = 0;
  private line = 1;
  private text = '';
  private from = 1;

  constructor(s: string) {
    this.source = s;
    this.stack = [{ children: this.root }];
  }

  run(): Piece[] {
    while (this.position < this.source.length) {
      const next = this.source[this.position];

      if (this.source.startsWith('<!--', this.position)) this.skipComment();
      else if (this.source.startsWith('{{', this.position)) this.readInterpolation();
      else if (this.source.startsWith('</', this.position)) this.closeTag();
      else if (next === '<' && LETTER.test(this.source[this.position + 1] ?? '')) this.readTag();
      else if (next === '@' && this.readControl()) continue;
      else if (next === '}' && this.stack.length > 1 && !this.stack.at(-1)!.tag) this.closeBlock();
      else this.addText(next);
    }

    this.flush();

    return this.root;
  }

  private skipComment(): void {
    const e = this.source.indexOf('-->', this.position);

    this.go(e < 0 ? this.source.length : e + COMMENT_END.length);
  }

  private readInterpolation(): void {
    const e = this.source.indexOf('}}', this.position);
    const to = e < 0 ? this.source.length : e + 2;

    if (!this.text.trim()) this.from = this.line;
    this.text += this.source.slice(this.position, to);
    this.go(to);
  }

  private closeTag(): void {
    this.flush();
    const e = this.source.indexOf('>', this.position);
    const name = this.source.slice(this.position + 2, e).trim();
    const k = this.stack.findLastIndex((x) => x.tag === name);

    if (k > 0) this.stack.length = k;
    this.go(e < 0 ? this.source.length : e + 1);
  }

  private closeBlock(): void {
    this.flush();
    this.stack.pop();
    this.go(this.position + 1);
  }

  private addText(c: string): void {
    if (!this.text.trim()) this.from = this.line;
    this.text += c;
    this.go(this.position + 1);
  }

  /** `@let x = …;` ou `@if (…) {` : vrai si l'un des deux a été lu. */
  private readControl(): boolean {
    const declaration = LET_DECLARATION.exec(this.source.slice(this.position, this.position + LONG_WINDOW));

    const block = declaration
      ? null
      : CONTROL_BLOCK.exec(this.source.slice(this.position, this.position + BLOCK_WINDOW));

    if (declaration) this.readLet(declaration);
    else if (block) this.openBlock(block);

    return !!(declaration || block);
  }

  private readLet(m: RegExpExecArray): void {
    this.flush();
    const at = this.line;
    let e = this.position + m[0].length;

    for (let d = 0, q = ''; e < this.source.length; e++) {
      const c = this.source[e];

      if (q) {
        if (c === q) q = '';
      } else if (ANY_QUOTE.test(c)) q = c;
      else if (OPENING.includes(c)) d++;
      else if (CLOSING.includes(c)) d--;
      else if (c === ';' && !d) break;
    }

    this.put({
      block: 'let',
      expression: `${m[2]}=${this.source.slice(this.position + m[0].length, e).trim()}`,
      children: [],
      line: at,
    });

    this.go(e + 1);
  }

  private openBlock(b: RegExpExecArray): void {
    this.flush();
    const at = this.line;
    let e = this.position + b[0].length;
    let expr = '';

    if (this.source[e] === '(') {
      const to = closing(this.source, e);

      expr = this.source
        .slice(e + 1, to - 1)
        .replace(BLANKS, ' ')
        .trim();

      e = to;
    }

    const open = this.source.indexOf('{', e);
    const block: Block = { block: b[1], expression: expr, children: [], line: at };

    this.put(block);
    this.go(open < 0 ? this.source.length : open + 1);
    this.stack.push({ children: block.children });
  }

  private readTag(): void {
    this.flush();
    const at = this.line;
    const name = TAG_NAME.exec(this.source.slice(this.position + 1, this.position + TAG_WINDOW))![0];

    this.go(this.position + 1 + name.length);
    const { attrs, own } = this.readAttributes();

    this.go(this.position + 1);
    const t: Tag = { tag: name, attrs, children: [], line: at };

    this.put(t);

    if (RAW_TEXT_TAG.test(name) && !own) {
      const e = this.source.indexOf(`</${name}`, this.position);

      this.go(e < 0 ? this.source.length : this.source.indexOf('>', e) + 1);

      return;
    }

    if (!own && !VOID.test(name)) this.stack.push({ children: t.children, tag: name });
  }

  private readAttributes() {
    const attrs: [string, string][] = [];
    let own = false;

    while (this.position < this.source.length && this.source[this.position] !== '>') {
      if (this.source[this.position] === '/' && this.source[this.position + 1] === '>') {
        own = true;
        this.go(this.position + 1);
        break;
      }

      const m = ATTRIBUTE_NAME.exec(this.source.slice(this.position, this.position + LONG_WINDOW));

      if (!m) {
        this.go(this.position + 1);
        continue;
      }

      this.go(this.position + m[0].length);
      const eq = ATTRIBUTE_EQUALS.exec(this.source.slice(this.position, this.position + EQUALS_WINDOW));
      let v = '';

      if (eq) {
        this.go(this.position + eq[0].length);
        const q = this.source[this.position];

        if (q === '"' || q === "'") {
          const e = this.source.indexOf(q, this.position + 1);
          const to = e < 0 ? this.source.length : e;

          v = this.source.slice(this.position + 1, to);
          this.go(to + 1);
        } else {
          v = BARE_VALUE.exec(this.source.slice(this.position, this.position + LONG_WINDOW))![0];
          this.go(this.position + Math.max(1, v.length));
        }
      }

      attrs.push([m[0], v.replace(BLANKS, ' ').trim()]);
    }

    return { attrs, own };
  }

  private put(p: Piece): number {
    return this.stack.at(-1)!.children.push(p);
  }

  private go(to: number): void {
    for (; this.position < to; this.position++) if (this.source[this.position] === '\n') this.line++;
  }

  private flush(): void {
    const t = this.text.replace(BLANKS, ' ').trim();

    if (t) this.put({ text: t, line: this.from });
    this.text = '';
  }
}
