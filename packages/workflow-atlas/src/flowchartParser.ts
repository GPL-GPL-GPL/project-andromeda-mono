import type {
  AtlasWorkflowEdge,
  AtlasWorkflowGraph,
  AtlasWorkflowNode,
  AtlasWorkflowSubgraph
} from "./types";

interface MutableNode {
  id: string;
  label: string;
  line: number;
  declared: boolean;
  declarationCount: number;
  subgraphIds: Set<string>;
}

interface MutableSubgraph {
  id: string;
  label: string;
  line: number;
  nodeIds: Set<string>;
}

interface NodeRef {
  readonly id: string;
  readonly label: string;
  readonly nextIndex: number;
  readonly declared: boolean;
}

const EDGE_OPERATORS = ["-.->", "-->", "==>"] as const;

export function parseFlowchartMermaid(source: string): AtlasWorkflowGraph {
  const nodes = new Map<string, MutableNode>();
  const edges: AtlasWorkflowEdge[] = [];
  const subgraphs = new Map<string, MutableSubgraph>();
  const subgraphStack: string[] = [];
  let diagramType: AtlasWorkflowGraph["diagramType"] = "unknown";
  let direction = "";

  const lines = source.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = stripComment(rawLine).trim();
    const lineNumber = index + 1;

    if (line.length === 0) {
      return;
    }

    const header = line.match(/^(flowchart|graph)\s+([A-Za-z0-9_-]+)/);
    if (header !== null) {
      diagramType = header[1] as "flowchart" | "graph";
      direction = header[2] ?? "";
      return;
    }

    const subgraph = parseSubgraph(line, lineNumber);
    if (subgraph !== null) {
      subgraphs.set(subgraph.id, {
        id: subgraph.id,
        label: subgraph.label,
        line: subgraph.line,
        nodeIds: new Set()
      });
      subgraphStack.push(subgraph.id);
      return;
    }

    if (line === "end") {
      subgraphStack.pop();
      return;
    }

    if (hasEdgeOperator(line)) {
      for (const edge of parseEdges(line, lineNumber)) {
        addNode(nodes, edge.fromRef, lineNumber, subgraphStack, subgraphs);
        addNode(nodes, edge.toRef, lineNumber, subgraphStack, subgraphs);
        edges.push({
          id: `${edge.fromRef.id}->${edge.toRef.id}@${lineNumber}:${edges.length + 1}`,
          from: edge.fromRef.id,
          to: edge.toRef.id,
          label: edge.label,
          line: lineNumber,
          operator: edge.operator
        });
      }
      return;
    }

    const nodeRef = readNodeRef(line, 0);
    if (nodeRef !== null && line.slice(nodeRef.nextIndex).trim().length === 0) {
      addNode(nodes, nodeRef, lineNumber, subgraphStack, subgraphs);
    }
  });

  return {
    diagramType,
    direction,
    nodes: [...nodes.values()].map(toWorkflowNode).sort((a, b) => a.line - b.line),
    edges,
    subgraphs: [...subgraphs.values()].map(toWorkflowSubgraph).sort((a, b) => a.line - b.line)
  };
}

function stripComment(line: string): string {
  const commentIndex = line.indexOf("%%");
  return commentIndex === -1 ? line : line.slice(0, commentIndex);
}

function hasEdgeOperator(line: string): boolean {
  return EDGE_OPERATORS.some((operator) => line.includes(operator));
}

function parseSubgraph(
  line: string,
  lineNumber: number
): { readonly id: string; readonly label: string; readonly line: number } | null {
  const match = line.match(/^subgraph\s+([A-Za-z0-9_:-]+)/);
  if (match === null || match[1] === undefined) {
    return null;
  }

  const nodeRef = readNodeRef(line.slice("subgraph".length).trim(), 0);
  return {
    id: match[1],
    label: nodeRef?.label || match[1],
    line: lineNumber
  };
}

function parseEdges(
  line: string,
  lineNumber: number
): readonly {
  readonly fromRef: NodeRef;
  readonly toRef: NodeRef;
  readonly label: string;
  readonly operator: string;
}[] {
  const parsedEdges: {
    readonly fromRef: NodeRef;
    readonly toRef: NodeRef;
    readonly label: string;
    readonly operator: string;
  }[] = [];

  let index = 0;
  let current = readNodeRef(line, index);
  if (current === null) {
    return parsedEdges;
  }
  index = current.nextIndex;

  while (index < line.length) {
    const operator = readOperator(line, index);
    if (operator === null) {
      break;
    }

    index = operator.nextIndex;
    const next = readNodeRef(line, index);
    if (next === null) {
      break;
    }

    parsedEdges.push({
      fromRef: current,
      toRef: next,
      label: operator.label,
      operator: operator.operator
    });
    current = next;
    index = next.nextIndex;
  }

  if (parsedEdges.length === 0) {
    throw new Error(`Unable to parse edge on line ${lineNumber}: ${line}`);
  }

  return parsedEdges;
}

function readOperator(
  source: string,
  startIndex: number
): { readonly operator: string; readonly label: string; readonly nextIndex: number } | null {
  let index = skipWhitespace(source, startIndex);
  const operator = EDGE_OPERATORS.find((candidate) => source.startsWith(candidate, index));
  if (operator === undefined) {
    return null;
  }

  index += operator.length;
  index = skipWhitespace(source, index);

  if (source[index] !== "|") {
    return { operator, label: "", nextIndex: index };
  }

  const labelEnd = source.indexOf("|", index + 1);
  if (labelEnd === -1) {
    return { operator, label: "", nextIndex: index };
  }

  return {
    operator,
    label: source.slice(index + 1, labelEnd).trim().replace(/^["']|["']$/g, ""),
    nextIndex: skipWhitespace(source, labelEnd + 1)
  };
}

function readNodeRef(source: string, startIndex: number): NodeRef | null {
  let index = skipWhitespace(source, startIndex);
  const idMatch = source.slice(index).match(/^([A-Za-z0-9_:-]+)/);
  if (idMatch === null || idMatch[1] === undefined) {
    return null;
  }

  const id = idMatch[1];
  index += id.length;
  index = skipWhitespace(source, index);

  if (source[index] !== "[") {
    return { id, label: id, nextIndex: index, declared: false };
  }

  const closeIndex = findBalancedBracketEnd(source, index);
  if (closeIndex === -1) {
    return { id, label: id, nextIndex: index, declared: false };
  }

  return {
    id,
    label: normalizeNodeLabel(source.slice(index + 1, closeIndex)),
    nextIndex: closeIndex + 1,
    declared: true
  };
}

function findBalancedBracketEnd(source: string, openIndex: number): number {
  let quote: string | null = null;
  for (let index = openIndex + 1; index < source.length; index += 1) {
    const char = source[index];

    if (quote !== null) {
      if (char === quote && source[index - 1] !== "\\") {
        quote = null;
      }
      continue;
    }

    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }

    if (char === "]") {
      return index;
    }
  }

  return -1;
}

function normalizeNodeLabel(label: string): string {
  return label.trim().replace(/^["']|["']$/g, "");
}

function skipWhitespace(source: string, index: number): number {
  let nextIndex = index;
  while (/\s/.test(source[nextIndex] ?? "")) {
    nextIndex += 1;
  }
  return nextIndex;
}

function addNode(
  nodes: Map<string, MutableNode>,
  ref: NodeRef,
  line: number,
  subgraphStack: readonly string[],
  subgraphs: Map<string, MutableSubgraph>
): void {
  const existing = nodes.get(ref.id);
  const declared = ref.declared;
  const label = declared || existing === undefined ? ref.label : existing.label;
  const nextNode: MutableNode =
    existing ??
    ({
      id: ref.id,
      label,
      line,
      declared,
      declarationCount: 0,
      subgraphIds: new Set()
    } satisfies MutableNode);

  nextNode.label = label;
  nextNode.declared = nextNode.declared || declared;
  nextNode.line = Math.min(nextNode.line, line);
  if (declared) {
    nextNode.declarationCount += 1;
  }

  for (const subgraphId of subgraphStack) {
    nextNode.subgraphIds.add(subgraphId);
    subgraphs.get(subgraphId)?.nodeIds.add(ref.id);
  }

  nodes.set(ref.id, nextNode);
}

function toWorkflowNode(node: MutableNode): AtlasWorkflowNode {
  return {
    id: node.id,
    label: node.label,
    line: node.line,
    declared: node.declared,
    declarationCount: node.declarationCount,
    subgraphIds: [...node.subgraphIds]
  };
}

function toWorkflowSubgraph(subgraph: MutableSubgraph): AtlasWorkflowSubgraph {
  return {
    id: subgraph.id,
    label: subgraph.label,
    line: subgraph.line,
    nodeIds: [...subgraph.nodeIds]
  };
}
