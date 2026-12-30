// Lecture d'un gabarit Angular : balises, attributs, et blocs `@if`, `@for`, `@let`…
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
  const root: Piece[] = [];
  const stack: { kids: Piece[]; tag?: string }[] = [{ kids: root }];
  const put = (p: Piece) => stack.at(-1)!.kids.push(p);
  let i = 0;
  let line = 1;
  let text = '';
  let from = 1;

  const go = (to: number) => {
    for (; i < to; i++) if (s[i] === '\n') line++;
  };

  const flush = () => {
    const t = text.replace(/\s+/g, ' ').trim();

    if (t) put({ text: t, line: from });
    text = '';
  };

  while (i < s.length) {
    if (s.startsWith('<!--', i)) {
      const e = s.indexOf('-->', i);

      go(e < 0 ? s.length : e + 3);
      continue;
    }

    if (s.startsWith('{{', i)) {
      const e = s.indexOf('}}', i);
      const to = e < 0 ? s.length : e + 2;

      if (!text.trim()) from = line;
      text += s.slice(i, to);
      go(to);
      continue;
    }

    if (s.startsWith('</', i)) {
      flush();
      const e = s.indexOf('>', i);
      const name = s.slice(i + 2, e).trim();
      const k = stack.findLastIndex((x) => x.tag === name);

      if (k > 0) stack.length = k;
      go(e < 0 ? s.length : e + 1);
      continue;
    }

    if (s[i] === '<' && /[a-zA-Z]/.test(s[i + 1] ?? '')) {
      flush();
      const at = line;
      const name = /^[\w:.-]+/.exec(s.slice(i + 1, i + 80))![0];

      go(i + 1 + name.length);
      const attrs: [string, string][] = [];
      let own = false;

      while (i < s.length && s[i] !== '>') {
        if (s[i] === '/' && s[i + 1] === '>') {
          own = true;
          go(i + 1);
          break;
        }

        const m = /^[^\s=>/]+/.exec(s.slice(i, i + 200));

        if (!m) {
          go(i + 1);
          continue;
        }

        go(i + m[0].length);
        const eq = /^\s*=\s*/.exec(s.slice(i, i + 50));
        let v = '';

        if (eq) {
          go(i + eq[0].length);
          const q = s[i];

          if (q === '"' || q === "'") {
            const e = s.indexOf(q, i + 1);
            const to = e < 0 ? s.length : e;

            v = s.slice(i + 1, to);
            go(to + 1);
          } else {
            v = /^[^\s>]*/.exec(s.slice(i, i + 200))![0];
            go(i + Math.max(1, v.length));
          }
        }

        attrs.push([m[0], v.replace(/\s+/g, ' ').trim()]);
      }

      go(i + 1);
      const t: Tag = { tag: name, attrs, kids: [], line: at };

      put(t);

      if (/^(script|style|svg)$/i.test(name) && !own) {
        const e = s.indexOf(`</${name}`, i);

        go(e < 0 ? s.length : s.indexOf('>', e) + 1);
        continue;
      }

      if (!own && !VOID.test(name)) stack.push({ kids: t.kids, tag: name });
      continue;
    }

    if (s[i] === '@') {
      const m = /^@(let)\s+([\w$]+)\s*=\s*/.exec(s.slice(i, i + 200));

      if (m) {
        flush();
        const at = line;
        let e = i + m[0].length;

        for (let d = 0, q = ''; e < s.length; e++) {
          const c = s[e];

          if (q) {
            if (c === q) q = '';
          } else if (/["'`]/.test(c)) q = c;
          else if ('([{'.includes(c)) d++;
          else if (')]}'.includes(c)) d--;
          else if (c === ';' && !d) break;
        }

        put({ block: 'let', expr: `${m[2]}=${s.slice(i + m[0].length, e).trim()}`, kids: [], line: at });
        go(e + 1);
        continue;
      }

      const b = /^@(if|else if|else|for|empty|switch|case|default|defer|placeholder|loading|error)\b\s*/.exec(
        s.slice(i, i + 30),
      );

      if (b) {
        flush();
        const at = line;
        let e = i + b[0].length;
        let expr = '';

        if (s[e] === '(') {
          const to = closing(s, e);

          expr = s
            .slice(e + 1, to - 1)
            .replace(/\s+/g, ' ')
            .trim();

          e = to;
        }

        const open = s.indexOf('{', e);
        const block: Block = { block: b[1], expr, kids: [], line: at };

        put(block);
        go(open < 0 ? s.length : open + 1);
        stack.push({ kids: block.kids });
        continue;
      }
    }

    if (s[i] === '}' && stack.length > 1 && !stack.at(-1)!.tag) {
      flush();
      stack.pop();
      go(i + 1);
      continue;
    }

    if (!text.trim()) from = line;
    text += s[i];
    go(i + 1);
  }

  flush();

  return root;
}
