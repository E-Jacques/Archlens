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
  kids: Piece[];
  line: number;
}
export interface Text {
  text: string;
  line: number;
}
export interface Block {
  block: string;
  expr: string;
  kids: Piece[];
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
  private readonly s: string;
  private readonly root: Piece[] = [];
  private readonly stack: { kids: Piece[]; tag?: string }[];
  private i = 0;
  private line = 1;
  private text = '';
  private from = 1;

  constructor(s: string) {
    this.s = s;
    this.stack = [{ kids: this.root }];
  }

  run(): Piece[] {
    while (this.i < this.s.length) {
      const next = this.s[this.i];

      if (this.s.startsWith('<!--', this.i)) this.skipComment();
      else if (this.s.startsWith('{{', this.i)) this.readInterpolation();
      else if (this.s.startsWith('</', this.i)) this.closeTag();
      else if (next === '<' && LETTER.test(this.s[this.i + 1] ?? '')) this.readTag();
      else if (next === '@' && this.readControl()) continue;
      else if (next === '}' && this.stack.length > 1 && !this.stack.at(-1)!.tag) this.closeBlock();
      else this.addText(next);
    }

    this.flush();

    return this.root;
  }

  private skipComment(): void {
    const e = this.s.indexOf('-->', this.i);

    this.go(e < 0 ? this.s.length : e + COMMENT_END.length);
  }

  private readInterpolation(): void {
    const e = this.s.indexOf('}}', this.i);
    const to = e < 0 ? this.s.length : e + 2;

    if (!this.text.trim()) this.from = this.line;
    this.text += this.s.slice(this.i, to);
    this.go(to);
  }

  private closeTag(): void {
    this.flush();
    const e = this.s.indexOf('>', this.i);
    const name = this.s.slice(this.i + 2, e).trim();
    const k = this.stack.findLastIndex((x) => x.tag === name);

    if (k > 0) this.stack.length = k;
    this.go(e < 0 ? this.s.length : e + 1);
  }

  private closeBlock(): void {
    this.flush();
    this.stack.pop();
    this.go(this.i + 1);
  }

  private addText(c: string): void {
    if (!this.text.trim()) this.from = this.line;
    this.text += c;
    this.go(this.i + 1);
  }

  /** `@let x = …;` ou `@if (…) {` : vrai si l'un des deux a été lu. */
  private readControl(): boolean {
    const declaration = LET_DECLARATION.exec(this.s.slice(this.i, this.i + LONG_WINDOW));
    const block = declaration ? null : CONTROL_BLOCK.exec(this.s.slice(this.i, this.i + BLOCK_WINDOW));

    if (declaration) this.readLet(declaration);
    else if (block) this.openBlock(block);

    return !!(declaration || block);
  }

  private readLet(m: RegExpExecArray): void {
    this.flush();
    const at = this.line;
    let e = this.i + m[0].length;

    for (let d = 0, q = ''; e < this.s.length; e++) {
      const c = this.s[e];

      if (q) {
        if (c === q) q = '';
      } else if (ANY_QUOTE.test(c)) q = c;
      else if (OPENING.includes(c)) d++;
      else if (CLOSING.includes(c)) d--;
      else if (c === ';' && !d) break;
    }

    this.put({
      block: 'let',
      expr: `${m[2]}=${this.s.slice(this.i + m[0].length, e).trim()}`,
      kids: [],
      line: at,
    });

    this.go(e + 1);
  }

  private openBlock(b: RegExpExecArray): void {
    this.flush();
    const at = this.line;
    let e = this.i + b[0].length;
    let expr = '';

    if (this.s[e] === '(') {
      const to = closing(this.s, e);

      expr = this.s
        .slice(e + 1, to - 1)
        .replace(BLANKS, ' ')
        .trim();

      e = to;
    }

    const open = this.s.indexOf('{', e);
    const block: Block = { block: b[1], expr, kids: [], line: at };

    this.put(block);
    this.go(open < 0 ? this.s.length : open + 1);
    this.stack.push({ kids: block.kids });
  }

  private readTag(): void {
    this.flush();
    const at = this.line;
    const name = TAG_NAME.exec(this.s.slice(this.i + 1, this.i + TAG_WINDOW))![0];

    this.go(this.i + 1 + name.length);
    const { attrs, own } = this.readAttributes();

    this.go(this.i + 1);
    const t: Tag = { tag: name, attrs, kids: [], line: at };

    this.put(t);

    if (RAW_TEXT_TAG.test(name) && !own) {
      const e = this.s.indexOf(`</${name}`, this.i);

      this.go(e < 0 ? this.s.length : this.s.indexOf('>', e) + 1);

      return;
    }

    if (!own && !VOID.test(name)) this.stack.push({ kids: t.kids, tag: name });
  }

  private readAttributes() {
    const attrs: [string, string][] = [];
    let own = false;

    while (this.i < this.s.length && this.s[this.i] !== '>') {
      if (this.s[this.i] === '/' && this.s[this.i + 1] === '>') {
        own = true;
        this.go(this.i + 1);
        break;
      }

      const m = ATTRIBUTE_NAME.exec(this.s.slice(this.i, this.i + LONG_WINDOW));

      if (!m) {
        this.go(this.i + 1);
        continue;
      }

      this.go(this.i + m[0].length);
      const eq = ATTRIBUTE_EQUALS.exec(this.s.slice(this.i, this.i + EQUALS_WINDOW));
      let v = '';

      if (eq) {
        this.go(this.i + eq[0].length);
        const q = this.s[this.i];

        if (q === '"' || q === "'") {
          const e = this.s.indexOf(q, this.i + 1);
          const to = e < 0 ? this.s.length : e;

          v = this.s.slice(this.i + 1, to);
          this.go(to + 1);
        } else {
          v = BARE_VALUE.exec(this.s.slice(this.i, this.i + LONG_WINDOW))![0];
          this.go(this.i + Math.max(1, v.length));
        }
      }

      attrs.push([m[0], v.replace(BLANKS, ' ').trim()]);
    }

    return { attrs, own };
  }

  private put(p: Piece): number {
    return this.stack.at(-1)!.kids.push(p);
  }

  private go(to: number): void {
    for (; this.i < to; this.i++) if (this.s[this.i] === '\n') this.line++;
  }

  private flush(): void {
    const t = this.text.replace(BLANKS, ' ').trim();

    if (t) this.put({ text: t, line: this.from });
    this.text = '';
  }
}
