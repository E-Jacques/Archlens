import { UserError } from '../source/tree.ts';

export interface DNode {
  id: string;
  label: string;
  shape: string;
  /** Sous-graphe ou namespace contenant le nœud. */
  group?: string;
  stereotype?: string;
  members: string[];
}
export interface DEdge {
  from: string;
  to: string;
  label: string;
  /** `flux` pour un flowchart ; relation UML pour un classDiagram. */
  kind: 'flux' | 'extends' | 'implements' | 'holds' | 'uses';
  dotted: boolean;
}
export interface Diagram {
  type: 'flowchart' | 'classDiagram';
  direction: string;
  nodes: DNode[];
  edges: DEdge[];
  groups: { id: string; label: string; parent?: string }[];
}

const unquote = (s: string) =>
  decode(
    s
      .trim()
      .replace(/^"([\s\S]*)"$/, '$1')
      .replace(/^`([\s\S]*)`$/, '$1'),
  );

const decode = (s: string) =>
  s
    .replace(/#quot;/g, '"')
    .replace(/#lt;/g, '<')
    .replace(/#gt;/g, '>')
    .replace(/#amp;/g, '&')
    .replace(/#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/<br\s*\/?>/gi, '\n')
    .trim();

/** Diagrammes d'un fichier .mmd, ou de tous les blocs ```mermaid d'un Markdown. */
export function parseMermaid(source: string): Diagram[] {
  const fences = [...source.matchAll(/^[ \t]*(```|~~~)\s*mermaid[^\n]*\n([\s\S]*?)^[ \t]*\1/gm)].map(
    (m) => m[2],
  );

  const diagrams: Diagram[] = [];
  const skipped: string[] = [];

  for (const b of fences.length ? fences : [source]) {
    const lines = b
      .replace(/^\s*---\n[\s\S]*?\n---[ \t]*\n/, '')
      .replace(/%%\{[\s\S]*?\}%%/g, '')
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*%%.*$/, ''));

    const at = lines.findIndex((l) => l.trim());
    const header = lines[at]?.trim() ?? '';
    const rest = lines.slice(at + 1);
    const fc = /^(?:graph|flowchart(?:-elk)?)(?:\s+(TB|TD|BT|RL|LR|>|<|\^|v))?\s*;?(.*)$/.exec(header);

    if (fc) diagrams.push(flowchart([fc[2], ...rest], fc[1] ?? 'TB', at + 1));
    else if (/^classDiagram(-v2)?\b/.test(header)) diagrams.push(classDiagram(rest, at + 2));
    else skipped.push(header.split(/\s/)[0] || '(vide)');
  }

  if (!diagrams.length)
    throw new UserError(
      `Aucun diagramme Mermaid pris en charge (trouvé : ${[...new Set(skipped)].join(', ')}). Types importables : flowchart/graph et classDiagram.`,
    );

  return diagrams;
}

// ---------------------------------------------------------------- flowchart

const SHAPES: [string, string, string][] = [
  ['(((', ')))', 'double-circle'],
  ['((', '))', 'circle'],
  ['([', '])', 'stadium'],
  ['[[', ']]', 'subroutine'],
  ['[(', ')]', 'cylinder'],
  ['{{', '}}', 'hexagon'],
  ['[/', '/]', 'lean'],
  ['[\\', '\\]', 'lean'],
  ['[/', '\\]', 'trapezoid'],
  ['[\\', '/]', 'trapezoid'],
  ['[', ']', 'rect'],
  ['(', ')', 'round'],
  ['{', '}', 'diamond'],
  ['>', ']', 'flag'],
];

function flowchart(lines: string[], direction: string, firstLine: number): Diagram {
  const d: Diagram = {
    type: 'flowchart',
    direction: direction === 'TD' ? 'TB' : direction,
    nodes: [],
    edges: [],
    groups: [],
  };

  const byId = new Map<string, DNode>();
  const stack: string[] = [];

  const fail = (i: number, why: string): never => {
    throw new UserError(`Mermaid, ligne ${firstLine + i} : ${why} — « ${lines[i].trim()} »`);
  };

  const node = (id: string): DNode => {
    let n = byId.get(id);

    if (!n) {
      n = { id, label: id, shape: 'rect', members: [] };
      byId.set(id, n);
      d.nodes.push(n);
    }

    const g = stack[stack.length - 1];

    if (g) n.group ??= g;

    return n;
  };

  for (let i = 0; i < lines.length; i++) {
    let s = lines[i].trim();

    if (!s) continue;
    const sub = /^subgraph\b\s*(.*?);?$/.exec(s);

    if (sub) {
      const m = /^([^\s[("]+)\s*\[([\s\S]*)\]$/.exec(sub[1]) ?? /^([^\s[("]+)$/.exec(sub[1]);
      const label = unquote(m ? (m[2] ?? m[1]) : sub[1]);
      const id = m?.[1] ?? (label || `sous-graphe${d.groups.length + 1}`);

      d.groups.push({ id, label, ...(stack.length ? { parent: stack[stack.length - 1] } : {}) });
      stack.push(id);
      continue;
    }

    if (/^end\s*;?$/.test(s)) {
      if (!stack.pop()) fail(i, '« end » sans « subgraph »');
      continue;
    }

    if (/^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr|default)\b/.test(s)) continue;

    // Lecture gauche → droite : groupe (a & b) lien groupe lien …
    let pos = 0;

    const ws = () => {
      while (/\s/.test(s[pos] ?? '')) pos++;
    };

    const readNode = (): string => {
      ws();
      // Un tiret fait partie de l'identifiant tant qu'il n'ouvre pas un lien (`a-b` mais pas `a--b` ni `a-.-b`).
      const m = /^(?:[^\s\-=<>&|()[\]{}"~;:@,]|-(?![-.>])|:(?!::))+/.exec(s.slice(pos));

      if (!m) return fail(i, `identifiant attendu en position ${pos + 1}`);
      let id = m[0];

      // `A --o B` : le « o » ou « x » appartient au lien, jamais à l'identifiant (déjà consommé par readLink).
      pos += id.length;
      const n = node(id);

      if (s.startsWith('@{', pos)) {
        const end = s.indexOf('}', pos);

        if (end < 0) fail(i, '« @{ » non fermé');
        const body = s.slice(pos + 2, end);

        n.label = decode(/label:\s*(?:"([^"]*)"|([^,}]+))/.exec(body)?.slice(1).find(Boolean) ?? n.label);
        n.shape = /shape:\s*([\w-]+)/.exec(body)?.[1] ?? n.shape;
        pos = end + 1;
      } else
        for (const [open, close, shape] of SHAPES) {
          if (!s.startsWith(open, pos)) continue;
          let q = pos + open.length;
          let inQ = false;

          while (q < s.length && (inQ || !s.startsWith(close, q))) {
            if (s[q] === '"') inQ = !inQ;
            q++;
          }

          if (q >= s.length) continue;
          n.label = unquote(s.slice(pos + open.length, q));
          n.shape = shape;
          pos = q + close.length;
          break;
        }

      const cls = /^:::[\w,-]+/.exec(s.slice(pos));

      if (cls) pos += cls[0].length;

      return id;
    };

    const readGroup = (): string[] => {
      const ids = [readNode()];

      for (;;) {
        ws();
        if (s[pos] !== '&') return ids;
        pos++;
        ids.push(readNode());
      }
    };

    const readLink = ():
      { label: string; dotted: boolean; back: boolean; both: boolean; hidden: boolean } | undefined => {
      ws();
      const r = s.slice(pos);
      const eid = /^[\w-]+@(?=[<\-=~])/.exec(r)?.[0].length ?? 0;
      const t = r.slice(eid);

      // Liens avec texte intercalé : -- t -->, == t ==>, -. t .->
      const inline =
        /^([<ox]?)(--|==|-\.)\s+(?![-=.])([\s\S]*?)\s*(-{2,}|={2,}|\.+-)([>ox]?)(?=[\s\w"]|$)/.exec(t);

      const plain = /^([<ox](?=-|=))?(~{3,}|-{2,}|={2,}|-\.+-)([>ox](?=\s|$|[^\w])|>)?/.exec(t);
      const simple = plain && !(inline && !plain[3] && inline[3] && !/^\|/.test(t.slice(plain[0].length)));
      const m = simple ? plain : inline;

      if (!m) return undefined;
      pos += eid + m[0].length;
      let label = simple ? '' : unquote(m[3]);
      const start = m[1] ?? '';
      const end = (simple ? m[3] : m[5]) ?? '';

      if (simple) {
        ws();
        const p = /^\|([\s\S]*?)\|/.exec(s.slice(pos));

        if (p) {
          label = unquote(p[1]);
          pos += p[0].length;
        }
      }

      return {
        label,
        dotted: /\./.test(m[2]),
        back: !!start && !end,
        both: !!start && !!end,
        hidden: m[2].startsWith('~'),
      };
    };

    while (pos < s.length) {
      let left = readGroup();

      for (;;) {
        ws();
        if (pos >= s.length || s[pos] === ';') break;
        const l = readLink();

        if (!l) return fail(i, `lien attendu en position ${pos + 1}`);
        const right = readGroup();

        if (!l.hidden)
          for (const a of left)
            for (const b of right) {
              const [from, to] = l.back ? [b, a] : [a, b];

              d.edges.push({ from, to, label: l.label, kind: 'flux', dotted: l.dotted });
              if (l.both) d.edges.push({ from: b, to: a, label: l.label, kind: 'flux', dotted: l.dotted });
            }

        left = right;
      }

      while (s[pos] === ';' || /\s/.test(s[pos] ?? '')) pos++;
      s = s.slice(pos);
      pos = 0;
    }
  }

  if (stack.length)
    throw new UserError(`Mermaid : sous-graphe « ${stack[stack.length - 1]} » jamais fermé par « end ».`);
  // Un lien vers un sous-graphe crée un faux nœud du même identifiant : on le retire de la liste.
  const gids = new Set(d.groups.map((g) => g.id));

  d.nodes = d.nodes.filter((n) => !gids.has(n.id));

  return d;
}

// ---------------------------------------------------------------- classDiagram

const REL =
  /^(\S+?|`[^`]+`)\s*(?:"[^"]*"\s*)?(<\|--|<\|\.\.|--\|>|\.\.\|>|\*--|--\*|o--|--o|<--|-->|<\.\.|\.\.>|\(\)--|--\(\)|--|\.\.)\s*(?:"[^"]*"\s*)?(\S+?|`[^`]+`)\s*(?::\s*(.*))?$/;

function classDiagram(lines: string[], firstLine: number): Diagram {
  const d: Diagram = { type: 'classDiagram', direction: 'TB', nodes: [], edges: [], groups: [] };
  const byId = new Map<string, DNode>();
  const clean = (s: string) => s.replace(/^`|`$/g, '').replace(/:::\w+$/, '');
  let ns: string | undefined;
  let open: DNode | undefined;

  const node = (raw: string): DNode => {
    const g = /^([^~]+)~/.exec(clean(raw));
    const id = g ? g[1] : clean(raw);
    let n = byId.get(id);

    if (!n) {
      n = { id, label: id, shape: 'class', members: [] };
      byId.set(id, n);
      d.nodes.push(n);
    }

    if (ns) n.group ??= ns;

    return n;
  };

  const member = (n: DNode, m: string) => {
    const st = /^<<(.+)>>$/.exec(m);

    if (st) n.stereotype = st[1].trim();
    else if (m) n.members.push(decode(m.replace(/~([^~]*)~/g, '<$1>')));
  };

  lines.forEach((raw, i) => {
    const s = raw.trim().replace(/;$/, '');

    if (!s) return;

    if (open) {
      if (s === '}') open = undefined;
      else member(open, s);

      return;
    }

    if (s === '}' && ns) {
      ns = undefined;

      return;
    }

    const dir = /^direction\s+(\w+)/.exec(s);

    if (dir) {
      d.direction = dir[1];

      return;
    }

    if (/^(note|style|cssClass|classDef|click|link|callback|title|accTitle|accDescr)\b/.test(s)) return;
    const n = /^namespace\s+(\S+)\s*(?:\["?([^"\]]*)"?\]\s*)?\{$/.exec(s);

    if (n) {
      ns = n[1];
      d.groups.push({ id: ns, label: n[2] ?? ns });

      return;
    }

    const c =
      /^class\s+(`[^`]+`|[^\s[{:]+)\s*(?:\["([^"]*)"\])?\s*(?::::\w+)?\s*(<<.+>>)?\s*(\{)?\s*(.*?)(\})?$/.exec(
        s,
      );

    if (c) {
      const x = node(c[1]);

      if (c[2]) x.label = decode(c[2]);
      if (c[3]) member(x, c[3]);
      if (c[4] && !c[6]) open = x;
      else if (c[5]) c[5].split(/\s*;\s*/).forEach((m) => member(x, m));

      return;
    }

    const st = /^<<(.+)>>\s+(\S+)$/.exec(s);

    if (st) {
      node(st[2]).stereotype = st[1].trim();

      return;
    }

    const r = REL.exec(s);

    if (r) {
      const [a, op, b] = [node(r[1]).id, r[2], node(r[3]).id];

      // Côté flèche ou losange à gauche : la source sémantique est à droite, sauf composition (le tout détient la partie).
      const e = (from: string, to: string, kind: DEdge['kind']) =>
        d.edges.push({ from, to, kind, label: decode(r[4] ?? ''), dotted: op.includes('..') });

      if (op === '<|--') e(b, a, 'extends');
      else if (op === '--|>') e(a, b, 'extends');
      else if (op === '<|..') e(b, a, 'implements');
      else if (op === '..|>') e(a, b, 'implements');
      else if (/^[*o]--$/.test(op)) e(a, b, 'holds');
      else if (/^--[*o]$/.test(op)) e(b, a, 'holds');
      else if (/^</.test(op)) e(b, a, op === '<--' ? 'holds' : 'uses');
      else e(a, b, op === '-->' ? 'holds' : 'uses');

      return;
    }

    const m = /^(`[^`]+`|[^\s:]+)\s*:\s*(.+)$/.exec(s);

    if (m) return member(node(m[1]), m[2]);

    if (/^[\w`~.-]+$/.test(s)) {
      node(s);

      return;
    }

    throw new UserError(`Mermaid, ligne ${firstLine + i} : instruction classDiagram non reconnue — « ${s} »`);
  });

  if (open) throw new UserError(`Mermaid : la classe « ${(open as DNode).id} » n'est pas fermée par « } ».`);

  return d;
}
