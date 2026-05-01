import type {
  AtlasWorkflowGraph,
  AtlasWorkflowNode
} from "@andromeda/workflow-atlas";

import type {
  WorkflowAtlas3dBounds,
  WorkflowAtlas3dLayout,
  WorkflowAtlas3dLayoutMode,
  WorkflowAtlas3dLayoutNode,
  WorkflowAtlas3dNodePosition,
  WorkflowAtlas3dSceneInput
} from "./types";

const SPINE_STEP_X = 260;
const RIB_STEP_Y = 132;
const LAYER_STEP_X = 260;
const LAYER_STEP_Y = 118;
const SUBGRAPH_STEP_Z = 96;
const CLOUD_STEP = 112;

export function buildWorkflowAtlas3dLayout(
  input: WorkflowAtlas3dSceneInput,
  mode: WorkflowAtlas3dLayoutMode
): WorkflowAtlas3dLayout {
  const positioned =
    mode === "spine-ribs"
      ? buildSpineRibsPositions(input.graph)
      : mode === "layered-wall"
        ? buildLayeredWallPositions(input.graph)
        : buildFreeCloudPositions(input.graph);
  const positionByNodeId = new Map(positioned.map((position) => [position.nodeId, position]));
  const nodes = input.graph.nodes.map((node): WorkflowAtlas3dLayoutNode => {
    const position = positionByNodeId.get(node.id) ?? { nodeId: node.id, x: 0, y: 0, z: 0 };
    return {
      ...position,
      label: node.label,
      line: node.line,
      subgraphIds: node.subgraphIds
    };
  });

  return {
    mode,
    nodes,
    edges: input.graph.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      label: edge.label
    })),
    bounds: computeBounds(nodes)
  };
}

export function applyWorkflowAtlas3dPositionOverrides(
  layout: WorkflowAtlas3dLayout,
  overrides: readonly WorkflowAtlas3dNodePosition[]
): WorkflowAtlas3dLayout {
  const overrideByNodeId = new Map(overrides.map((override) => [override.nodeId, override]));
  const nodes = layout.nodes.map((node) => {
    const override = overrideByNodeId.get(node.nodeId);
    return override === undefined
      ? node
      : {
          ...node,
          x: override.x,
          y: override.y,
          z: override.z
        };
  });
  return {
    ...layout,
    nodes,
    bounds: computeBounds(nodes)
  };
}

function buildSpineRibsPositions(graph: AtlasWorkflowGraph): readonly WorkflowAtlas3dNodePosition[] {
  const spine = findLongestPath(graph);
  const spineIndexByNodeId = new Map(spine.map((nodeId, index) => [nodeId, index]));
  const ribCountsBySpineIndex = new Map<number, number>();
  const graphOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));

  return graph.nodes.map((node) => {
    const spineIndex = spineIndexByNodeId.get(node.id);
    if (spineIndex !== undefined) {
      return {
        nodeId: node.id,
        x: spineIndex * SPINE_STEP_X,
        y: 0,
        z: node.subgraphIds.length * SUBGRAPH_STEP_Z
      };
    }

    const anchorIndex = findNearestSpineIndex(graph, node.id, spineIndexByNodeId);
    const ribCount = ribCountsBySpineIndex.get(anchorIndex) ?? 0;
    ribCountsBySpineIndex.set(anchorIndex, ribCount + 1);
    const side = ribCount % 2 === 0 ? 1 : -1;
    const depth = Math.floor(ribCount / 2) + 1;
    return {
      nodeId: node.id,
      x: anchorIndex * SPINE_STEP_X + SPINE_STEP_X * 0.42,
      y: side * depth * RIB_STEP_Y,
      z: (node.subgraphIds.length + (graphOrder.get(node.id) ?? 0) % 3) * SUBGRAPH_STEP_Z
    };
  });
}

function buildLayeredWallPositions(graph: AtlasWorkflowGraph): readonly WorkflowAtlas3dNodePosition[] {
  const depths = computeDependencyDepths(graph);
  const nodesByDepth = new Map<number, AtlasWorkflowNode[]>();
  for (const node of graph.nodes) {
    const depth = depths.get(node.id) ?? 0;
    nodesByDepth.set(depth, [...(nodesByDepth.get(depth) ?? []), node]);
  }

  const positions: WorkflowAtlas3dNodePosition[] = [];
  for (const [depth, nodes] of [...nodesByDepth.entries()].sort(([a], [b]) => a - b)) {
    const centerOffset = (nodes.length - 1) / 2;
    nodes.forEach((node, index) => {
      positions.push({
        nodeId: node.id,
        x: depth * LAYER_STEP_X,
        y: (index - centerOffset) * LAYER_STEP_Y,
        z: node.subgraphIds.length * SUBGRAPH_STEP_Z
      });
    });
  }

  return positions;
}

function buildFreeCloudPositions(graph: AtlasWorkflowGraph): readonly WorkflowAtlas3dNodePosition[] {
  const depths = computeDependencyDepths(graph);
  const orderedNodes = [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id));
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  return orderedNodes.map((node, index) => {
    const radius = CLOUD_STEP * Math.sqrt(index + 1);
    const angle = index * goldenAngle + hashToUnit(node.id) * Math.PI;
    const depth = depths.get(node.id) ?? 0;
    return {
      nodeId: node.id,
      x: Math.cos(angle) * radius + depth * 42,
      y: (depth - 2) * 62 + (hashToUnit(`${node.id}:y`) - 0.5) * 84,
      z: Math.sin(angle) * radius + node.subgraphIds.length * 72
    };
  });
}

function findLongestPath(graph: AtlasWorkflowGraph): readonly string[] {
  const adjacency = buildAdjacency(graph);
  const indegree = new Map(graph.nodes.map((node) => [node.id, 0]));
  for (const edge of graph.edges) {
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  const sources = graph.nodes.filter((node) => (indegree.get(node.id) ?? 0) === 0);
  const roots = sources.length === 0 ? graph.nodes.slice(0, 1) : sources;
  let bestPath: readonly string[] = [];

  const visit = (nodeId: string, path: readonly string[]): void => {
    if (path.includes(nodeId)) {
      return;
    }
    const nextPath = [...path, nodeId];
    if (nextPath.length > bestPath.length) {
      bestPath = nextPath;
    }
    for (const next of adjacency.get(nodeId) ?? []) {
      visit(next, nextPath);
    }
  };

  for (const root of roots) {
    visit(root.id, []);
  }

  return bestPath.length === 0 ? graph.nodes.map((node) => node.id) : bestPath;
}

function findNearestSpineIndex(
  graph: AtlasWorkflowGraph,
  nodeId: string,
  spineIndexByNodeId: ReadonlyMap<string, number>
): number {
  const touching = graph.edges
    .flatMap((edge) => {
      if (edge.from === nodeId) return [edge.to];
      if (edge.to === nodeId) return [edge.from];
      return [];
    })
    .map((candidate) => spineIndexByNodeId.get(candidate))
    .filter((candidate): candidate is number => candidate !== undefined);

  if (touching.length === 0) {
    return 0;
  }

  return Math.min(...touching);
}

function computeDependencyDepths(graph: AtlasWorkflowGraph): ReadonlyMap<string, number> {
  const depths = new Map(graph.nodes.map((node) => [node.id, 0]));
  const adjacency = buildAdjacency(graph);

  for (let pass = 0; pass < graph.nodes.length; pass += 1) {
    let changed = false;
    for (const [from, targets] of adjacency) {
      const fromDepth = depths.get(from) ?? 0;
      for (const target of targets) {
        const nextDepth = Math.max(depths.get(target) ?? 0, fromDepth + 1);
        if (nextDepth !== depths.get(target)) {
          depths.set(target, nextDepth);
          changed = true;
        }
      }
    }
    if (!changed) {
      break;
    }
  }

  return depths;
}

function buildAdjacency(graph: AtlasWorkflowGraph): ReadonlyMap<string, readonly string[]> {
  const adjacency = new Map<string, string[]>();
  for (const node of graph.nodes) {
    adjacency.set(node.id, []);
  }
  for (const edge of graph.edges) {
    adjacency.set(edge.from, [...(adjacency.get(edge.from) ?? []), edge.to]);
  }
  return adjacency;
}

function computeBounds(nodes: readonly WorkflowAtlas3dNodePosition[]): WorkflowAtlas3dBounds {
  if (nodes.length === 0) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  }

  return {
    minX: Math.min(...nodes.map((node) => node.x)),
    maxX: Math.max(...nodes.map((node) => node.x)),
    minY: Math.min(...nodes.map((node) => node.y)),
    maxY: Math.max(...nodes.map((node) => node.y)),
    minZ: Math.min(...nodes.map((node) => node.z)),
    maxZ: Math.max(...nodes.map((node) => node.z))
  };
}

function hashToUnit(value: string): number {
  let hash = 2166136261 >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return (hash >>> 0) / 0xffffffff;
}
