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
  attributes: [string, string][];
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
function closing(text: string, index: number): number {
  let depth = 0;
  let quote = '';

  for (; index < text.length; index++) {
    const character = text[index];

    if (quote) {
      if (character === '\\') index++;
      else if (character === quote) quote = '';
      continue;
    }

    if (character === '"' || character === "'" || character === '`') quote = character;
    else if (character === '(') depth++;
    else if (character === ')' && !--depth) return index + 1;
  }

  return text.length;
}

export function parseTemplate(text: string): Piece[] {
  return new TemplateParser(text).run();
}

class TemplateParser {
  private readonly source: string;
  private readonly root: Piece[] = [];
  private readonly stack: { children: Piece[]; tag?: string }[];
  private position = 0;
  private line = 1;
  private text = '';
  private from = 1;

  constructor(text: string) {
    this.source = text;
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
    const end = this.source.indexOf('-->', this.position);

    this.go(end < 0 ? this.source.length : end + COMMENT_END.length);
  }

  private readInterpolation(): void {
    const end = this.source.indexOf('}}', this.position);
    const to = end < 0 ? this.source.length : end + 2;

    if (!this.text.trim()) this.from = this.line;
    this.text += this.source.slice(this.position, to);
    this.go(to);
  }

  private closeTag(): void {
    this.flush();
    const end = this.source.indexOf('>', this.position);
    const name = this.source.slice(this.position + 2, end).trim();
    const index = this.stack.findLastIndex((element) => element.tag === name);

    if (index > 0) this.stack.length = index;
    this.go(end < 0 ? this.source.length : end + 1);
  }

  private closeBlock(): void {
    this.flush();
    this.stack.pop();
    this.go(this.position + 1);
  }

  private addText(character: string): void {
    if (!this.text.trim()) this.from = this.line;
    this.text += character;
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

  private readLet(match: RegExpExecArray): void {
    this.flush();
    const at = this.line;
    let value = this.position + match[0].length;

    for (let depth = 0, quote = ''; value < this.source.length; value++) {
      const character = this.source[value];

      if (quote) {
        if (character === quote) quote = '';
      } else if (ANY_QUOTE.test(character)) quote = character;
      else if (OPENING.includes(character)) depth++;
      else if (CLOSING.includes(character)) depth--;
      else if (character === ';' && !depth) break;
    }

    this.put({
      block: 'let',
      expression: `${match[2]}=${this.source.slice(this.position + match[0].length, value).trim()}`,
      children: [],
      line: at,
    });

    this.go(value + 1);
  }

  private openBlock(match: RegExpExecArray): void {
    this.flush();
    const at = this.line;
    let value = this.position + match[0].length;
    let expression = '';

    if (this.source[value] === '(') {
      const to = closing(this.source, value);

      expression = this.source
        .slice(value + 1, to - 1)
        .replace(BLANKS, ' ')
        .trim();

      value = to;
    }

    const open = this.source.indexOf('{', value);
    const block: Block = { block: match[1], expression: expression, children: [], line: at };

    this.put(block);
    this.go(open < 0 ? this.source.length : open + 1);
    this.stack.push({ children: block.children });
  }

  private readTag(): void {
    this.flush();
    const at = this.line;
    const name = TAG_NAME.exec(this.source.slice(this.position + 1, this.position + TAG_WINDOW))![0];

    this.go(this.position + 1 + name.length);
    const { attributes: attributes, own } = this.readAttributes();

    this.go(this.position + 1);
    const tag: Tag = { tag: name, attributes: attributes, children: [], line: at };

    this.put(tag);

    if (RAW_TEXT_TAG.test(name) && !own) {
      const end = this.source.indexOf(`</${name}`, this.position);

      this.go(end < 0 ? this.source.length : this.source.indexOf('>', end) + 1);

      return;
    }

    if (!own && !VOID.test(name)) this.stack.push({ children: tag.children, tag: name });
  }

  private readAttributes() {
    const attributes: [string, string][] = [];
    let own = false;

    while (this.position < this.source.length && this.source[this.position] !== '>') {
      if (this.source[this.position] === '/' && this.source[this.position + 1] === '>') {
        own = true;
        this.go(this.position + 1);
        break;
      }

      const match = ATTRIBUTE_NAME.exec(this.source.slice(this.position, this.position + LONG_WINDOW));

      if (!match) {
        this.go(this.position + 1);
        continue;
      }

      this.go(this.position + match[0].length);
      const otherMatch = ATTRIBUTE_EQUALS.exec(
        this.source.slice(this.position, this.position + EQUALS_WINDOW),
      );
      let value = '';

      if (otherMatch) {
        this.go(this.position + otherMatch[0].length);
        const quote = this.source[this.position];

        if (quote === '"' || quote === "'") {
          const end = this.source.indexOf(quote, this.position + 1);
          const to = end < 0 ? this.source.length : end;

          value = this.source.slice(this.position + 1, to);
          this.go(to + 1);
        } else {
          value = BARE_VALUE.exec(this.source.slice(this.position, this.position + LONG_WINDOW))![0];
          this.go(this.position + Math.max(1, value.length));
        }
      }

      attributes.push([match[0], value.replace(BLANKS, ' ').trim()]);
    }

    return { attributes: attributes, own };
  }

  private put(piece: Piece): number {
    return this.stack.at(-1)!.children.push(piece);
  }

  private go(to: number): void {
    for (; this.position < to; this.position++) if (this.source[this.position] === '\n') this.line++;
  }

  private flush(): void {
    const text = this.text.replace(BLANKS, ' ').trim();

    if (text) this.put({ text: text, line: this.from });
    this.text = '';
  }
}
