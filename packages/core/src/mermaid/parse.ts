import { UserError } from '../source/tree.ts';
import { parseClassDiagram } from './class-diagram.ts';
import type { Diagram } from './diagram.ts';
import { parseFlowchart } from './flowchart.ts';

export type { LayoutEdge, Diagram, LayoutNode } from './diagram.ts';

const MERMAID_FENCE = /^[ \t]*(```|~~~)\s*mermaid[^\n]*\n([\s\S]*?)^[ \t]*\1/gm;
const FRONT_MATTER = /^\s*---\n[\s\S]*?\n---[ \t]*\n/;
const DIRECTIVE = /%%\{[\s\S]*?\}%%/g;
const COMMENT_LINE = /^\s*%%.*$/;
const NEW_LINE = /\r?\n/;
const BLANK = /\s/;

const FLOWCHART_HEADER = /^(?:graph|flowchart(?:-elk)?)(?:\s+(TB|TD|BT|RL|LR|>|<|\^|v))?\s*;?(.*)$/;
const CLASS_DIAGRAM_HEADER = /^classDiagram(-v2)?\b/;

/** Diagrammes d'un fichier .mmd, ou de tous les blocs ```mermaid d'un Markdown. */
export function parseMermaid(source: string): Diagram[] {
  const fences = [...source.matchAll(MERMAID_FENCE)].map(([, , body]) => body);
  const diagrams: Diagram[] = [];
  const skipped = new Set<string>();

  for (const block of fences.length ? fences : [source]) {
    const { header, headerIndex, body } = splitHeader(block);
    const diagram = parseBlock(header, headerIndex, body);

    if (diagram) diagrams.push(diagram);
    else skipped.add(header.split(BLANK)[0] || '(vide)');
  }

  if (!diagrams.length)
    throw new UserError(
      `Aucun diagramme Mermaid pris en charge (trouvé : ${[...skipped].join(', ')}). ` +
        'Types importables : flowchart/graph et classDiagram.',
    );

  return diagrams;
}

/** Sépare la ligne d'en-tête (`flowchart LR`, `classDiagram`) du reste, sans les commentaires. */
function splitHeader(block: string): { header: string; headerIndex: number; body: string[] } {
  const lines = block
    .replace(FRONT_MATTER, '')
    .replace(DIRECTIVE, '')
    .split(NEW_LINE)
    .map((line) => line.replace(COMMENT_LINE, ''));

  const headerIndex = lines.findIndex((line) => line.trim());

  return { header: lines[headerIndex]?.trim() ?? '', headerIndex, body: lines.slice(headerIndex + 1) };
}

function parseBlock(header: string, headerIndex: number, body: string[]): Diagram | undefined {
  const flowchart = FLOWCHART_HEADER.exec(header);

  if (flowchart) {
    const [, direction, sameLine] = flowchart;

    return parseFlowchart([sameLine, ...body], direction, headerIndex + 1);
  }

  if (CLASS_DIAGRAM_HEADER.test(header)) return parseClassDiagram(body, headerIndex + 2);

  return undefined;
}
