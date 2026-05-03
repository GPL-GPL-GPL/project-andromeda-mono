import type {
  AtlasWorkflowGraph,
  AtlasWorkflowNode
} from "@andromeda/workflow-atlas";

import type {
  WorkflowAtlas3dBounds,
  WorkflowAtlas3dLayout,
  WorkflowAtlas3dLayoutMode,
  WorkflowAtlas3dLayoutNode,
  WorkflowAtlas3dNodeRole,
  WorkflowAtlas3dNodePosition,
  WorkflowAtlas3dNodeRotation,
  WorkflowAtlas3dSceneInput
} from "./types";

const SPINE_STEP_X = 280;
const RIB_STEP_Y = 150;
const LAYER_STEP_X = 300;
const LAYER_STEP_Y = 126;
const LAYER_STEP_Z = 104;
const CLOUD_STEP = 150;
const BOUNDARY_MARGIN_X = 240;

type PositionedNode = WorkflowAtlas3dNodePosition & WorkflowAtlas3dNodeRotation;

export function buildWorkflowAtlas3dLayout(
  input: WorkflowAtlas3dSceneInput,
  mode: WorkflowAtlas3dLayoutMode
): WorkflowAtlas3dLayout {
  const positioned =
    mode === "spine-ribs"
      ? buildSpineRibsPositions(input)
      : mode === "layered-wall"
        ? buildLayeredWallPositions(input)
        : buildFreeCloudPositions(input);
  const positionByNodeId = new Map(positioned.map((position) => [position.nodeId, position]));
  const nodes = input.graph.nodes.map((node): WorkflowAtlas3dLayoutNode => {
    const metadata = input.metadata.nodes[node.id];
    const position = positionByNodeId.get(node.id) ?? {
      nodeId: node.id,
      x: 0,
      y: 0,
      z: 0,
      rotationX: 0,
      rotationY: 0,
      rotationZ: 0
    };
    return {
      ...position,
      label: node.label,
      line: node.line,
      layer: metadata?.layer ?? "unknown",
      atlasRole: metadata?.atlasRole ?? "task",
      ...(metadata?.notes === undefined ? {} : { status: metadata.notes }),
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

function buildSpineRibsPositions(input: WorkflowAtlas3dSceneInput): readonly PositionedNode[] {
  const graph = input.graph;
  const spine = findLongestPath(graph).filter((nodeId) => nodeRole(input, nodeId) === "task");
  const taskFallback = graph.nodes
    .filter((node) => nodeRole(input, node.id) === "task")
    .map((node) => node.id);
  const taskSpine = spine.length === 0 ? taskFallback : spine;
  const spineIndexByNodeId = new Map(taskSpine.map((nodeId, index) => [nodeId, index + 1]));
  const endX = (taskSpine.length + 1) * SPINE_STEP_X;
  const ribCountsBySpineIndex = new Map<number, number>();
  const graphOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));

  return graph.nodes.map((node) => {
    const role = nodeRole(input, node.id);
    if (role === "start" || role === "end") {
      return {
        nodeId: node.id,
        x: role === "start" ? 0 : endX,
        y: 0,
        z: 0,
        rotationX: 0,
        rotationY: role === "start" ? -0.18 : 0.18,
        rotationZ: 0
      };
    }
    const spineIndex = spineIndexByNodeId.get(node.id);
    if (spineIndex !== undefined) {
      return {
        nodeId: node.id,
        x: spineIndex * SPINE_STEP_X,
        y: 0,
        z: Math.sin(spineIndex * 0.72) * 40,
        rotationX: 0,
        rotationY: 0,
        rotationZ: 0
      };
    }

    const anchorIndex = findNearestSpineIndex(graph, node.id, spineIndexByNodeId);
    const ribCount = ribCountsBySpineIndex.get(anchorIndex) ?? 0;
    ribCountsBySpineIndex.set(anchorIndex, ribCount + 1);
    const side = ribCount % 2 === 0 ? 1 : -1;
    const depth = Math.floor(ribCount / 2) + 1;
    const x = Math.min(endX - SPINE_STEP_X * 0.52, anchorIndex * SPINE_STEP_X + SPINE_STEP_X * 0.42);
    return {
      nodeId: node.id,
      x,
      y: side * depth * RIB_STEP_Y,
      z: (depth + ((graphOrder.get(node.id) ?? 0) % 3)) * 82,
      rotationX: side * -0.04,
      rotationY: side * -0.22,
      rotationZ: side * -0.02
    };
  });
}

function buildLayeredWallPositions(input: WorkflowAtlas3dSceneInput): readonly PositionedNode[] {
  const graph = input.graph;
  const depths = normalizeTaskDepths(input, computeDependencyDepths(graph));
  const nodesByDepth = new Map<number, AtlasWorkflowNode[]>();
  for (const node of graph.nodes) {
    const depth = depths.get(node.id) ?? 0;
    nodesByDepth.set(depth, [...(nodesByDepth.get(depth) ?? []), node]);
  }

  const positions: PositionedNode[] = [];
  for (const [depth, nodes] of [...nodesByDepth.entries()].sort(([a], [b]) => a - b)) {
    const centerOffset = (nodes.length - 1) / 2;
    nodes.forEach((node, index) => {
      const role = nodeRole(input, node.id);
      const wavePhase = ((depth % 3) - 1) * 0.035;
      positions.push({
        nodeId: node.id,
        x: depth * LAYER_STEP_X,
        y: (index - centerOffset) * LAYER_STEP_Y,
        z: role === "task"
          ? (depth % 2) * LAYER_STEP_Z + (index - centerOffset) * 34
          : 0,
        rotationX: role === "task" ? -0.04 : 0,
        rotationY: role === "start" ? -0.24 : role === "end" ? 0.24 : -0.12 + wavePhase,
        rotationZ: 0
      });
    });
  }

  return positions;
}

function buildFreeCloudPositions(input: WorkflowAtlas3dSceneInput): readonly PositionedNode[] {
  const graph = input.graph;
  const depths = normalizeTaskDepths(input, computeDependencyDepths(graph));
  const taskDepths = graph.nodes
    .filter((node) => nodeRole(input, node.id) === "task")
    .map((node) => depths.get(node.id) ?? 1);
  const maxTaskDepth = Math.max(1, ...taskDepths);
  const poleDistance = Math.max(BOUNDARY_MARGIN_X * 2, (maxTaskDepth + 1) * 270);
  const taskNodesByDepth = new Map<number, AtlasWorkflowNode[]>();
  for (const node of graph.nodes) {
    if (nodeRole(input, node.id) !== "task") {
      continue;
    }
    const depth = depths.get(node.id) ?? 1;
    taskNodesByDepth.set(depth, [...(taskNodesByDepth.get(depth) ?? []), node]);
  }

  return graph.nodes.map((node) => {
    const role = nodeRole(input, node.id);
    if (role === "start" || role === "end") {
      return {
        nodeId: node.id,
        x: role === "start" ? -poleDistance / 2 : poleDistance / 2,
        y: 0,
        z: 0,
        rotationX: 0,
        rotationY: role === "start" ? -0.26 : 0.26,
        rotationZ: 0
      };
    }
    const depth = depths.get(node.id) ?? 1;
    const depthNodes = taskNodesByDepth.get(depth) ?? [node];
    const waveIndex = depthNodes.findIndex((candidate) => candidate.id === node.id);
    const waveCount = Math.max(1, depthNodes.length);
    const phase = hashToUnit(`depth:${depth}`) * Math.PI * 2;
    const angle = phase + (waveIndex / waveCount) * Math.PI * 2;
    const radius = CLOUD_STEP * (1.05 + Math.sqrt(waveCount) * 0.42);
    const depthRatio = depth / (maxTaskDepth + 1);
    return {
      nodeId: node.id,
      x: -poleDistance / 2 + depthRatio * poleDistance,
      y: Math.sin(angle) * radius * 0.72,
      z: Math.cos(angle) * radius + (depth % 2) * 76,
      rotationX: (hashToUnit(`${node.id}:rx`) - 0.5) * 0.16,
      rotationY: Math.atan2(Math.cos(angle) * radius, poleDistance / 2) * 0.7,
      rotationZ: (hashToUnit(`${node.id}:rz`) - 0.5) * 0.1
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
  const adjacency = buildAdjacency(graph);
  const components = findStronglyConnectedComponents(graph, adjacency);
  const componentByNodeId = new Map<string, number>();
  components.forEach((component, componentIndex) => {
    for (const nodeId of component) {
      componentByNodeId.set(nodeId, componentIndex);
    }
  });
  const componentAdjacency = new Map<number, Set<number>>();
  const indegree = new Map<number, number>();
  components.forEach((_, index) => {
    componentAdjacency.set(index, new Set());
    indegree.set(index, 0);
  });

  for (const [from, targets] of adjacency) {
    const fromComponent = componentByNodeId.get(from);
    if (fromComponent === undefined) continue;
    for (const target of targets) {
      const targetComponent = componentByNodeId.get(target);
      if (targetComponent === undefined || targetComponent === fromComponent) {
        continue;
      }
      const edges = componentAdjacency.get(fromComponent);
      if (edges !== undefined && !edges.has(targetComponent)) {
        edges.add(targetComponent);
        indegree.set(targetComponent, (indegree.get(targetComponent) ?? 0) + 1);
      }
    }
  }

  const componentDepths = new Map<number, number>();
  const graphOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));
  const queue = [...indegree.entries()]
    .filter(([, count]) => count === 0)
    .map(([component]) => component)
    .sort((left, right) => componentOrder(components[left] ?? [], graphOrder) - componentOrder(components[right] ?? [], graphOrder));

  for (const component of queue) {
    componentDepths.set(component, 0);
  }

  while (queue.length > 0) {
    const component = queue.shift()!;
    const currentDepth = componentDepths.get(component) ?? 0;
    const targets = [...(componentAdjacency.get(component) ?? [])].sort(
      (left, right) => componentOrder(components[left] ?? [], graphOrder) - componentOrder(components[right] ?? [], graphOrder)
    );
    for (const target of targets) {
      componentDepths.set(target, Math.max(componentDepths.get(target) ?? 0, currentDepth + 1));
      const nextIndegree = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, nextIndegree);
      if (nextIndegree === 0) {
        queue.push(target);
      }
    }
    queue.sort(
      (left, right) => componentOrder(components[left] ?? [], graphOrder) - componentOrder(components[right] ?? [], graphOrder)
    );
  }

  const depths = new Map<string, number>();
  for (const node of graph.nodes) {
    const component = componentByNodeId.get(node.id);
    depths.set(node.id, component === undefined ? 0 : componentDepths.get(component) ?? 0);
  }
  return depths;
}

function normalizeTaskDepths(
  input: WorkflowAtlas3dSceneInput,
  rawDepths: ReadonlyMap<string, number>
): ReadonlyMap<string, number> {
  const taskDepths = input.graph.nodes
    .filter((node) => nodeRole(input, node.id) === "task")
    .map((node) => rawDepths.get(node.id) ?? 0);
  const minTaskDepth = taskDepths.length === 0 ? 0 : Math.min(...taskDepths);
  const maxTaskDepth = taskDepths.length === 0 ? 0 : Math.max(...taskDepths) - minTaskDepth + 1;
  const normalized = new Map<string, number>();
  for (const node of input.graph.nodes) {
    const role = nodeRole(input, node.id);
    if (role === "start") {
      normalized.set(node.id, 0);
    } else if (role === "end") {
      normalized.set(node.id, maxTaskDepth + 1);
    } else {
      normalized.set(node.id, (rawDepths.get(node.id) ?? 0) - minTaskDepth + 1);
    }
  }
  return normalized;
}

function findStronglyConnectedComponents(
  graph: AtlasWorkflowGraph,
  adjacency: ReadonlyMap<string, readonly string[]>
): readonly (readonly string[])[] {
  let index = 0;
  const stack: string[] = [];
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const onStack = new Set<string>();
  const components: string[][] = [];

  const visit = (nodeId: string): void => {
    indices.set(nodeId, index);
    lowLinks.set(nodeId, index);
    index += 1;
    stack.push(nodeId);
    onStack.add(nodeId);

    for (const target of adjacency.get(nodeId) ?? []) {
      if (!indices.has(target)) {
        visit(target);
        lowLinks.set(nodeId, Math.min(lowLinks.get(nodeId) ?? 0, lowLinks.get(target) ?? 0));
      } else if (onStack.has(target)) {
        lowLinks.set(nodeId, Math.min(lowLinks.get(nodeId) ?? 0, indices.get(target) ?? 0));
      }
    }

    if (lowLinks.get(nodeId) !== indices.get(nodeId)) {
      return;
    }
    const component: string[] = [];
    while (stack.length > 0) {
      const next = stack.pop()!;
      onStack.delete(next);
      component.push(next);
      if (next === nodeId) {
        break;
      }
    }
    components.push(component);
  };

  for (const node of graph.nodes) {
    if (!indices.has(node.id)) {
      visit(node.id);
    }
  }

  return components;
}

function componentOrder(component: readonly string[], graphOrder: ReadonlyMap<string, number>): number {
  return Math.min(...component.map((nodeId) => graphOrder.get(nodeId) ?? Number.MAX_SAFE_INTEGER));
}

function buildAdjacency(graph: AtlasWorkflowGraph): ReadonlyMap<string, readonly string[]> {
  const adjacency = new Map<string, string[]>();
  for (const node of graph.nodes) {
    adjacency.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (edge.operator === "-.->") {
      continue;
    }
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

function nodeRole(input: WorkflowAtlas3dSceneInput, nodeId: string): WorkflowAtlas3dNodeRole {
  return input.metadata.nodes[nodeId]?.atlasRole ?? "task";
}

function hashToUnit(value: string): number {
  let hash = 2166136261 >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return (hash >>> 0) / 0xffffffff;
}
