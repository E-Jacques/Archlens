import { UserError } from '../source/tree.ts';
import { emptyDiagram, NodeRegistry, type LayoutEdge, type LayoutNode, type Diagram } from './diagram.ts';
import { decode } from './text.ts';

const CLASS_SHAPE = 'class';
const CLOSE = '}';

const FINAL_SEMICOLON = /;$/;
const OUTER_BACKTICKS = /^`|`$/g;
const STYLE_CLASS = /:::\w+$/;
const GENERIC_NAME = /^([^~]+)~/;
const GENERIC_ARGUMENT = /~([^~]*)~/g;

const DIRECTION = /^direction\s+(\w+)/;
const IGNORED = /^(note|style|cssClass|classDef|click|link|callback|title|accTitle|accDescr)\b/;
const NAMESPACE = /^namespace\s+(\S+)\s*(?:\["?([^"\]]*)"?\]\s*)?\{$/;

const CLASS =
  /^class\s+(`[^`]+`|[^\s[{:]+)\s*(?:\["([^"]*)"\])?\s*(?::::\w+)?\s*(<<.+>>)?\s*(\{)?\s*(.*?)(\})?$/;

const MEMBER_SEPARATOR = /\s*;\s*/;
const STEREOTYPE = /^<<(.+)>>$/;
const STEREOTYPE_OF = /^<<(.+)>>\s+(\S+)$/;
const MEMBER_OF = /^(`[^`]+`|[^\s:]+)\s*:\s*(.+)$/;
const LONE_CLASS = /^[\w`~.-]+$/;

const RELATION =
  /^(\S+?|`[^`]+`)\s*(?:"[^"]*"\s*)?(<\|--|<\|\.\.|--\|>|\.\.\|>|\*--|--\*|o--|--o|<--|-->|<\.\.|\.\.>|\(\)--|--\(\)|--|\.\.)\s*(?:"[^"]*"\s*)?(\S+?|`[^`]+`)\s*(?::\s*(.*))?$/;

const DOTTED = '..';

interface Relation {
  kind: LayoutEdge['kind'];
  /** La source est l'élément écrit à droite. */
  reversed?: boolean;
}

/**
 * Côté flèche à gauche : la source sémantique est à droite. Pour une composition, le tout détient la partie :
 * la source est du côté du losange.
 */
const RELATIONS: Record<string, Relation> = {
  '<|--': { kind: 'extends', reversed: true },
  '--|>': { kind: 'extends' },
  '<|..': { kind: 'implements', reversed: true },
  '..|>': { kind: 'implements' },
  '*--': { kind: 'holds' },
  'o--': { kind: 'holds' },
  '--*': { kind: 'holds', reversed: true },
  '--o': { kind: 'holds', reversed: true },
  '<--': { kind: 'holds', reversed: true },
  '-->': { kind: 'holds' },
  '<..': { kind: 'uses', reversed: true },
};

const OTHER_RELATION: Relation = { kind: 'uses' };

export function parseClassDiagram(lines: string[], firstLine: number): Diagram {
  const reader = new ClassDiagramReader();

  lines.forEach((raw, index) => {
    const line = raw.trim().replace(FINAL_SEMICOLON, '');

    if (line && !reader.read(line))
      throw new UserError(
        `Mermaid, ligne ${firstLine + index} : instruction classDiagram non reconnue — « ${line} »`,
      );
  });

  return reader.finish();
}

class ClassDiagramReader {
  private readonly diagram = emptyDiagram('classDiagram');
  private readonly nodes = new NodeRegistry(this.diagram, CLASS_SHAPE);
  private namespace: string | undefined;
  /** Classe dont on lit les membres, entre accolades. */
  private openClass: LayoutNode | undefined;

  /** Répond si l'instruction est reconnue. Le premier lecteur qui la comprend la traite. */
  read(line: string): boolean {
    return (
      this.readInsideClass(line) ||
      this.readNamespaceEnd(line) ||
      this.readDirection(line) ||
      IGNORED.test(line) ||
      this.readNamespace(line) ||
      this.readClass(line) ||
      this.readStereotype(line) ||
      this.readRelation(line) ||
      this.readMember(line) ||
      this.readLoneClass(line)
    );
  }

  finish(): Diagram {
    if (this.openClass)
      throw new UserError(`Mermaid : la classe « ${this.openClass.id} » n'est pas fermée par « } ».`);

    return this.diagram;
  }

  private readInsideClass(line: string): boolean {
    if (!this.openClass) return false;

    if (line === CLOSE) this.openClass = undefined;
    else addMember(this.openClass, line);

    return true;
  }

  private readNamespaceEnd(line: string): boolean {
    if (line !== CLOSE || !this.namespace) return false;

    this.namespace = undefined;

    return true;
  }

  private readDirection(line: string): boolean {
    const direction = DIRECTION.exec(line)?.[1];

    if (direction) this.diagram.direction = direction;

    return !!direction;
  }

  private readNamespace(line: string): boolean {
    const match = NAMESPACE.exec(line);

    if (!match) return false;

    const [, id, label = id] = match;

    this.namespace = id;
    this.diagram.groups.push({ id, label });

    return true;
  }

  private readClass(line: string): boolean {
    const match = CLASS.exec(line);

    if (!match) return false;

    const [, name, label, stereotype, opening, members, closing] = match;
    const node = this.node(name);

    if (label) node.label = decode(label);
    if (stereotype) addMember(node, stereotype);

    if (opening && !closing) this.openClass = node;
    else if (members) members.split(MEMBER_SEPARATOR).forEach((member) => addMember(node, member));

    return true;
  }

  private readStereotype(line: string): boolean {
    const match = STEREOTYPE_OF.exec(line);

    if (!match) return false;

    const [, stereotype, name] = match;

    this.node(name).stereotype = stereotype.trim();

    return true;
  }

  private readRelation(line: string): boolean {
    const match = RELATION.exec(line);

    if (!match) return false;

    const [, leftName, operator, rightName, label = ''] = match;
    const [left, right] = [this.node(leftName).id, this.node(rightName).id];
    const { kind, reversed } = RELATIONS[operator] ?? OTHER_RELATION;
    const [from, to] = reversed ? [right, left] : [left, right];

    this.diagram.edges.push({ from, to, kind, label: decode(label), dotted: operator.includes(DOTTED) });

    return true;
  }

  private readMember(line: string): boolean {
    const match = MEMBER_OF.exec(line);

    if (!match) return false;

    const [, name, member] = match;

    addMember(this.node(name), member);

    return true;
  }

  private readLoneClass(line: string): boolean {
    if (!LONE_CLASS.test(line)) return false;

    this.node(line);

    return true;
  }

  private node(rawName: string): LayoutNode {
    const name = rawName.replace(OUTER_BACKTICKS, '').replace(STYLE_CLASS, '');

    return this.nodes.get(GENERIC_NAME.exec(name)?.[1] ?? name, this.namespace);
  }
}

function addMember(node: LayoutNode, member: string): void {
  const stereotype = STEREOTYPE.exec(member)?.[1];

  if (stereotype) node.stereotype = stereotype.trim();
  else if (member) node.members.push(decode(member.replace(GENERIC_ARGUMENT, '<$1>')));
}
