import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";

import type {
  AtlasAuditFinding,
  AtlasBounds,
  AtlasFindingSeverity,
  AtlasLayoutArtifact,
  AtlasLayoutEdge,
  AtlasLayoutGroup,
  AtlasLayoutNode,
  AtlasNodeLayer,
  AtlasPoint,
  AtlasWorkflowGraph,
  WorkflowMetadata
} from "../types";

export interface BuildAtlasLayoutOptions {
  readonly deterministicFallback?: boolean;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 76;
const GROUP_PADDING = 36;

export async function buildAtlasLayoutArtifact(
  graph: AtlasWorkflowGraph,
  metadata: WorkflowMetadata,
  findings: readonly AtlasAuditFinding[],
  options: BuildAtlasLayoutOptions = {}
): Promise<AtlasLayoutArtifact> {
  if (options.deterministicFallback === true) {
    return buildDeterministicLayoutArtifact(graph, metadata, findings);
  }

  try {
    return await buildElkLayoutArtifact(graph, metadata, findings);
  } catch {
    return buildDeterministicLayoutArtifact(graph, metadata, findings);
  }
}

export function buildDeterministicLayoutArtifact(
  graph: AtlasWorkflowGraph,
  metadata: WorkflowMetadata,
  findings: readonly AtlasAuditFinding[]
): AtlasLayoutArtifact {
  const columnCount = Math.max(1, Math.ceil(Math.sqrt(graph.nodes.length)));
  const nodes = graph.nodes.map((node, index): AtlasLayoutNode => {
    const column = index % columnCount;
    const row = Math.floor(index / columnCount);
    return {
      id: node.id,
      label: node.label,
      line: node.line,
      layer: resolveNodeLayer(metadata, node.id),
      bounds: {
        x: column * 300,
        y: row * 150,
        width: NODE_WIDTH,
        height: NODE_HEIGHT
      },
      subgraphIds: node.subgraphIds,
      ...findingSeverityField(findingsForNode(findings, node.id))
    };
  });

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edges = graph.edges.map((edge): AtlasLayoutEdge => {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    const points =
      from !== undefined && to !== undefined
        ? [
            centerRight(from.bounds),
            {
              x: (centerRight(from.bounds).x + centerLeft(to.bounds).x) / 2,
              y: (centerRight(from.bounds).y + centerLeft(to.bounds).y) / 2
            },
            centerLeft(to.bounds)
          ]
        : [];
    return {
      id: edge.id,
      from: edge.from,
      to: edge.to,
      label: edge.label,
      line: edge.line,
      points,
      ...findingSeverityField(findingsForEdge(findings, edge.id))
    };
  });

  const groups = buildGroups(graph, nodes);
  return {
    engine: "deterministic-fallback",
    direction: graph.direction,
    bounds: computeLayoutBounds(nodes, groups),
    nodes,
    edges,
    groups
  };
}

async function buildElkLayoutArtifact(
  graph: AtlasWorkflowGraph,
  metadata: WorkflowMetadata,
  findings: readonly AtlasAuditFinding[]
): Promise<AtlasLayoutArtifact> {
  const elk = new ELK();
  const elkGraph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": graph.direction === "LR" ? "RIGHT" : "DOWN",
      "elk.spacing.nodeNode": "44",
      "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      "elk.edgeRouting": "ORTHOGONAL"
    },
    children: graph.nodes.map((node) => ({
      id: node.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      labels: [{ text: node.label }]
    })),
    edges: graph.edges.map((edge) => ({
      id: edge.id,
      sources: [edge.from],
      targets: [edge.to],
      labels: edge.label.length > 0 ? [{ text: edge.label }] : []
    }))
  };

  const laidOut = await elk.layout(elkGraph);
  const nodes = (laidOut.children ?? []).map((node): AtlasLayoutNode => {
    const source = graph.nodes.find((candidate) => candidate.id === node.id);
    return {
      id: node.id,
      label: source?.label ?? node.id,
      line: source?.line ?? 1,
      layer: resolveNodeLayer(metadata, node.id),
      bounds: {
        x: node.x ?? 0,
        y: node.y ?? 0,
        width: node.width ?? NODE_WIDTH,
        height: node.height ?? NODE_HEIGHT
      },
      subgraphIds: source?.subgraphIds ?? [],
      ...findingSeverityField(findingsForNode(findings, node.id))
    };
  });

  const edges = (laidOut.edges ?? []).map((edge): AtlasLayoutEdge => {
    const source = graph.edges.find((candidate) => candidate.id === edge.id);
    return {
      id: edge.id,
      from: source?.from ?? edge.sources[0] ?? "",
      to: source?.to ?? edge.targets[0] ?? "",
      label: source?.label ?? "",
      line: source?.line ?? 1,
      points: edgePoints(edge),
      ...findingSeverityField(findingsForEdge(findings, edge.id))
    };
  });

  const groups = buildGroups(graph, nodes);
  return {
    engine: "elk",
    direction: graph.direction,
    bounds: computeLayoutBounds(nodes, groups),
    nodes,
    edges,
    groups
  };
}

function edgePoints(edge: ElkExtendedEdge): readonly AtlasPoint[] {
  const section = edge.sections?.[0];
  if (section === undefined) {
    return [];
  }
  return [
    section.startPoint,
    ...(section.bendPoints ?? []),
    section.endPoint
  ].map((point) => ({ x: point.x, y: point.y }));
}

function buildGroups(
  graph: AtlasWorkflowGraph,
  nodes: readonly AtlasLayoutNode[]
): readonly AtlasLayoutGroup[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  return graph.subgraphs
    .map((subgraph): AtlasLayoutGroup | null => {
      const childNodes = subgraph.nodeIds
        .map((nodeId) => nodeById.get(nodeId))
        .filter((node): node is AtlasLayoutNode => node !== undefined);
      if (childNodes.length === 0) {
        return null;
      }
      const bounds = computeNodeBounds(childNodes);
      return {
        id: subgraph.id,
        label: subgraph.label,
        nodeIds: subgraph.nodeIds,
        bounds: {
          x: bounds.x - GROUP_PADDING,
          y: bounds.y - GROUP_PADDING,
          width: bounds.width + GROUP_PADDING * 2,
          height: bounds.height + GROUP_PADDING * 2
        }
      };
    })
    .filter((group): group is AtlasLayoutGroup => group !== null);
}

function computeLayoutBounds(
  nodes: readonly AtlasLayoutNode[],
  groups: readonly AtlasLayoutGroup[]
): AtlasBounds {
  const nodeBounds = nodes.map((node) => node.bounds);
  const groupBounds = groups.map((group) => group.bounds);
  return computeBounds([...groupBounds, ...nodeBounds]);
}

function computeNodeBounds(nodes: readonly AtlasLayoutNode[]): AtlasBounds {
  return computeBounds(nodes.map((node) => node.bounds));
}

function computeBounds(boundsList: readonly AtlasBounds[]): AtlasBounds {
  if (boundsList.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const minX = Math.min(...boundsList.map((bounds) => bounds.x));
  const minY = Math.min(...boundsList.map((bounds) => bounds.y));
  const maxX = Math.max(...boundsList.map((bounds) => bounds.x + bounds.width));
  const maxY = Math.max(...boundsList.map((bounds) => bounds.y + bounds.height));
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY
  };
}

function resolveNodeLayer(metadata: WorkflowMetadata, nodeId: string): AtlasNodeLayer {
  return metadata.nodes[nodeId]?.layer ?? "unknown";
}

function findingsForNode(
  findings: readonly AtlasAuditFinding[],
  nodeId: string
): readonly AtlasAuditFinding[] {
  return findings.filter((finding) => finding.nodeId === nodeId);
}

function findingsForEdge(
  findings: readonly AtlasAuditFinding[],
  edgeId: string
): readonly AtlasAuditFinding[] {
  return findings.filter((finding) => finding.edgeId === edgeId);
}

function findingSeverityField(
  findings: readonly AtlasAuditFinding[]
): { readonly findingSeverity?: AtlasFindingSeverity } {
  const severity = maxSeverity(findings);
  return severity === undefined ? {} : { findingSeverity: severity };
}

function maxSeverity(
  findings: readonly AtlasAuditFinding[]
): AtlasFindingSeverity | undefined {
  if (findings.some((finding) => finding.severity === "error")) return "error";
  if (findings.some((finding) => finding.severity === "warning")) return "warning";
  if (findings.some((finding) => finding.severity === "info")) return "info";
  return undefined;
}

function centerRight(bounds: AtlasBounds): AtlasPoint {
  return { x: bounds.x + bounds.width, y: bounds.y + bounds.height / 2 };
}

function centerLeft(bounds: AtlasBounds): AtlasPoint {
  return { x: bounds.x, y: bounds.y + bounds.height / 2 };
}
