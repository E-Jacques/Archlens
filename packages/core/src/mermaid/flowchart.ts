import { UserError } from '../source/tree.ts';
import { DEFAULT_DIRECTION, emptyDiagram, NodeRegistry, type LayoutNode, type Diagram } from './diagram.ts';
import { decode, unquote } from './text.ts';

/** « TD » (top-down) est un synonyme de « TB ». */
const TOP_DOWN = 'TD';
const DEFAULT_SHAPE = 'rect';

const SUBGRAPH = /^subgraph\b\s*(.*?);?$/;
const SUBGRAPH_WITH_LABEL = /^([^\s[("]+)\s*\[([\s\S]*)\]$/;
const SUBGRAPH_ID = /^([^\s[("]+)$/;
const SUBGRAPH_END = /^end\s*;?$/;
const IGNORED = /^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr|default)\b/;

const BLANK = /\s/;
const BLANK_OR_SEPARATOR = /[\s;]/;
/** Un tiret fait partie de l'identifiant tant qu'il n'ouvre pas un lien (`a-b` mais pas `a--b` ni `a-.-b`). */
const NODE_ID = /^(?:[^\s\-=<>&|()[\]{}"~;:@,]|-(?![-.>])|:(?!::))+/;
const NODE_CLASS = /^:::[\w,-]+/;

const ATTRIBUTES_OPEN = '@{';
const ATTRIBUTES_CLOSE = '}';
const LABEL_ATTRIBUTE = /label:\s*(?:"([^"]*)"|([^,}]+))/;
const SHAPE_ATTRIBUTE = /shape:\s*([\w-]+)/;

const EDGE_ID = /^[\w-]+@(?=[<\-=~])/;
/** Lien avec texte intercalé : `-- t -->`, `== t ==>`, `-. t .->`. */
const INLINE_LINK = /^([<ox]?)(--|==|-\.)\s+(?![-=.])([\s\S]*?)\s*(-{2,}|={2,}|\.+-)([>ox]?)(?=[\s\w"]|$)/;
const PLAIN_LINK = /^([<ox](?=-|=))?(~{3,}|-{2,}|={2,}|-\.+-)([>ox](?=\s|$|[^\w])|>)?/;
/** Texte d'un lien, entre barres : `-->|texte|`. */
const PIPE_LABEL = /^\|([\s\S]*?)\|/;
const PIPE = '|';
const INVISIBLE = '~';
const DOT = '.';

/** Du plus long au plus court : `(((` doit être essayé avant `((`, puis `(`. */
const SHAPES: [open: string, close: string, shape: string][] = [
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

interface Link {
  label: string;
  dotted: boolean;
  back: boolean;
  both: boolean;
  hidden: boolean;
}

export function parseFlowchart(lines: string[], direction = DEFAULT_DIRECTION, firstLine: number): Diagram {
  const diagram = emptyDiagram('flowchart', direction === TOP_DOWN ? DEFAULT_DIRECTION : direction);
  const nodes = new NodeRegistry(diagram, DEFAULT_SHAPE);
  const openGroups: string[] = [];

  lines.forEach((raw, index) => {
    const line = raw.trim();

    const fail = (why: string): never => {
      throw new UserError(`Mermaid, ligne ${firstLine + index} : ${why} — « ${line} »`);
    };

    if (!line || readGroupBoundary(line, diagram, openGroups, fail) || IGNORED.test(line)) return;

    const getNode = (id: string) => nodes.get(id, openGroups.at(-1));

    new LineReader(line, diagram, getNode, fail).read();
  });

  if (openGroups.length)
    throw new UserError(`Mermaid : sous-graphe « ${openGroups.at(-1)} » jamais fermé par « end ».`);

  return withoutGroupNodes(diagram);
}

/** Un lien vers un sous-graphe crée un faux nœud du même identifiant : on le retire de la liste. */
function withoutGroupNodes(diagram: Diagram): Diagram {
  const groupIds = new Set(diagram.groups.map((group) => group.id));

  return { ...diagram, nodes: diagram.nodes.filter((node) => !groupIds.has(node.id)) };
}

/** Traite `subgraph …` et `end`. Répond si la ligne était l'un des deux. */
function readGroupBoundary(
  line: string,
  diagram: Diagram,
  openGroups: string[],
  fail: (why: string) => never,
): boolean {
  const title = SUBGRAPH.exec(line)?.[1];

  if (title !== undefined) {
    openGroups.push(addGroup(title, diagram, openGroups.at(-1)));

    return true;
  }

  if (!SUBGRAPH_END.test(line)) return false;
  if (!openGroups.pop()) fail('« end » sans « subgraph »');

  return true;
}

function addGroup(title: string, diagram: Diagram, parent: string | undefined): string {
  const named = SUBGRAPH_WITH_LABEL.exec(title) ?? SUBGRAPH_ID.exec(title);
  const label = unquote(named ? (named[2] ?? named[1]) : title);
  const id = named?.[1] ?? (label || `sous-graphe${diagram.groups.length + 1}`);

  diagram.groups.push({ id, label, ...(parent === undefined ? {} : { parent }) });

  return id;
}

/** Lit une ligne de gauche à droite : groupe (`a & b`), lien, groupe, lien… */
class LineReader {
  private text: string;
  private position = 0;
  private readonly diagram: Diagram;
  private readonly getNode: (id: string) => LayoutNode;
  private readonly fail: (why: string) => never;

  constructor(
    text: string,
    diagram: Diagram,
    getNode: (id: string) => LayoutNode,
    fail: (why: string) => never,
  ) {
    this.text = text;
    this.diagram = diagram;
    this.getNode = getNode;
    this.fail = fail;
  }

  read(): void {
    while (this.text) {
      this.readStatement();
      this.skip(BLANK_OR_SEPARATOR);

      // Les positions annoncées dans les erreurs partent du début de l'instruction.
      this.text = this.rest();
      this.position = 0;
    }
  }

  private readStatement(): void {
    let left = this.readNodes();

    while (!this.atStatementEnd()) {
      const link = this.readLink() ?? this.fail(`lien attendu en position ${this.position + 1}`);
      const right = this.readNodes();

      if (!link.hidden) this.connect(left, right, link);

      left = right;
    }
  }

  private connect(left: string[], right: string[], { back, both, label, dotted }: Link): void {
    const add = (from: string, to: string) =>
      this.diagram.edges.push({ from, to, label, kind: 'flux', dotted });

    for (const first of left)
      for (const second of right) {
        if (back) add(second, first);
        else add(first, second);

        if (both) add(second, first);
      }
  }

  private readNodes(): string[] {
    const ids = [this.readNode()];

    this.skip(BLANK);

    while (this.text[this.position] === '&') {
      this.position++;
      ids.push(this.readNode());
      this.skip(BLANK);
    }

    return ids;
  }

  private readNode(): string {
    this.skip(BLANK);

    const id = this.take(NODE_ID)?.[0] ?? this.fail(`identifiant attendu en position ${this.position + 1}`);
    const node = this.getNode(id);

    if (this.text.startsWith(ATTRIBUTES_OPEN, this.position)) this.readAttributes(node);
    else this.readShape(node);

    this.take(NODE_CLASS);

    return id;
  }

  /** `A@{ shape: cyl, label: "Base" }` */
  private readAttributes(node: LayoutNode): void {
    const end = this.text.indexOf(ATTRIBUTES_CLOSE, this.position);

    if (end < 0) this.fail('« @{ » non fermé');

    const body = this.text.slice(this.position + ATTRIBUTES_OPEN.length, end);
    const [, quoted, bare] = LABEL_ATTRIBUTE.exec(body) ?? [];

    node.label = decode(quoted || bare || node.label);
    node.shape = SHAPE_ATTRIBUTE.exec(body)?.[1] ?? node.shape;
    this.position = end + ATTRIBUTES_CLOSE.length;
  }

  /** `A[Base]`, `A((Base))`… : la première forme ouverte ici et refermée plus loin. */
  private readShape(node: LayoutNode): void {
    for (const [open, close, shape] of SHAPES) {
      if (!this.text.startsWith(open, this.position)) continue;

      const start = this.position + open.length;
      const end = this.findOutsideQuotes(close, start);

      if (end === undefined) continue;

      node.label = unquote(this.text.slice(start, end));
      node.shape = shape;
      this.position = end + close.length;

      return;
    }
  }

  private findOutsideQuotes(searched: string, from: number): number | undefined {
    let quoted = false;

    for (let index = from; index < this.text.length; index++) {
      if (!quoted && this.text.startsWith(searched, index)) return index;
      if (this.text[index] === '"') quoted = !quoted;
    }

    return undefined;
  }

  private readLink(): Link | undefined {
    this.skip(BLANK);

    const edgeId = EDGE_ID.exec(this.rest())?.[0] ?? '';
    const link = matchLink(this.rest().slice(edgeId.length));

    if (!link) return undefined;

    this.position += edgeId.length + link.length;

    const { start, end, stroke } = link;

    return {
      label: link.label ?? this.readPipeLabel(),
      dotted: stroke.includes(DOT),
      back: !!start && !end,
      both: !!start && !!end,
      hidden: stroke.startsWith(INVISIBLE),
    };
  }

  private readPipeLabel(): string {
    this.skip(BLANK);

    return unquote(this.take(PIPE_LABEL)?.[1] ?? '');
  }

  private atStatementEnd(): boolean {
    this.skip(BLANK);

    return this.position >= this.text.length || this.text[this.position] === ';';
  }

  private rest(): string {
    return this.text.slice(this.position);
  }

  private skip(characters: RegExp): void {
    while (characters.test(this.text[this.position] ?? '')) this.position++;
  }

  /** Avance au-delà de `pattern` s'il se trouve à la position courante. */
  private take(pattern: RegExp): RegExpExecArray | undefined {
    const match = pattern.exec(this.rest()) ?? undefined;

    this.position += match?.[0].length ?? 0;

    return match;
  }
}

interface LinkMatch {
  length: number;
  start: string;
  stroke: string;
  end: string;
  /** Absent d'un lien simple, dont le texte éventuel vient ensuite, entre barres. */
  label?: string;
}

function matchLink(text: string): LinkMatch | undefined {
  const inline = INLINE_LINK.exec(text);
  const plain = PLAIN_LINK.exec(text);

  if (plain && !(inline && isInline(text, plain, inline))) {
    const [whole, start = '', stroke, end = ''] = plain;

    return { length: whole.length, start, stroke, end };
  }

  if (!inline) return undefined;

  const [whole, start, stroke, label, , end] = inline;

  return { length: whole.length, start, stroke, end, label: unquote(label) };
}

/** `A -- texte --> B` commence comme un lien simple : sans pointe ni barre ensuite, c'est un texte. */
function isInline(text: string, plain: RegExpExecArray, inline: RegExpExecArray): boolean {
  const [whole, , , arrow] = plain;
  const [, , , label] = inline;

  return !arrow && !!label && !text.startsWith(PIPE, whole.length);
}
