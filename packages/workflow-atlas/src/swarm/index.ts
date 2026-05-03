import type {
  AtlasExecutionNodeInput,
  AtlasSwarmLaneInput,
  AtlasSwarmWaveInput,
  AtlasWorkflowEdge,
  AtlasWorkflowGraph,
  WorkflowEdgeMetadata,
  WorkflowMetadata
} from "../types";

export const ATLAS_SYNTHETIC_START_NODE_ID = "__atlas_start";
export const ATLAS_SYNTHETIC_END_NODE_ID = "__atlas_end";

export interface BuildSwarmAtlasInput {
  readonly workflowId: string;
  readonly versionId: string;
  readonly lanes: readonly AtlasSwarmLaneInput[];
  readonly waves?: readonly AtlasSwarmWaveInput[];
}

export interface BuildExecutionTopologyAtlasInput {
  readonly workflowId: string;
  readonly versionId: string;
  readonly nodes: readonly AtlasExecutionNodeInput[];
}

export interface AtlasGraphMetadataFragment {
  readonly graph: AtlasWorkflowGraph;
  readonly metadata: WorkflowMetadata;
}

export function buildFleetSwarmAtlasFragment(input: BuildSwarmAtlasInput): AtlasGraphMetadataFragment {
  const waves = input.waves ?? inferWaves(input.lanes);
  const waveByLane = new Map<string, string>();
  const subgraphs = waves.map((wave, index) => {
    const id = `wave-${wave.index}`;
    for (const laneId of wave.laneIds) {
      waveByLane.set(laneId, id);
    }
    return {
      id,
      label: `Wave ${wave.index}`,
      line: index + 2,
      nodeIds: wave.laneIds
    };
  });

  const nodes = input.lanes.map((lane, index) => ({
    id: lane.id,
    label: lane.title,
    line: index + 2,
    declared: true,
    declarationCount: 1,
    subgraphIds: waveByLane.has(lane.id) ? [waveByLane.get(lane.id)!] : []
  }));

  const edges = input.lanes.flatMap((lane, laneIndex) =>
    [
      ...lane.dependsOn.map((dependencyId, dependencyIndex) => ({
        id: `${dependencyId}->${lane.id}@${laneIndex + 2}:${dependencyIndex + 1}`,
        from: dependencyId,
        to: lane.id,
        label: "depends on",
        line: laneIndex + 2,
        operator: "-->"
      })),
      ...(lane.softDeps ?? []).map((dependencyId, dependencyIndex) => ({
        id: `${dependencyId}->${lane.id}@${laneIndex + 2}:soft-${dependencyIndex + 1}`,
        from: dependencyId,
        to: lane.id,
        label: "soft dependency",
        line: laneIndex + 2,
        operator: "-.->"
      }))
    ]
  );

  return withSyntheticAuditBoundaries({
    graph: {
      diagramType: "flowchart",
      direction: "LR",
      nodes,
      edges,
      subgraphs
    },
    metadata: {
      schemaVersion: 1,
      workflowId: input.workflowId,
      versionId: input.versionId,
      nodes: Object.fromEntries(
        input.lanes.map((lane) => [
          lane.id,
          {
            layer: "prompt",
            owner: lane.id,
            ownedPaths: lane.ownedPaths,
            promptRefs: [`agentBrief:${lane.id}`],
            sideEffects: lane.sideEffects ?? ["planned worktree mutations"],
            liveWired: lane.liveWired ?? false,
            ...(lane.status === undefined ? {} : { notes: lane.status })
          }
        ])
      ),
      edges: Object.fromEntries(
        edges.map((edge) => [
          edge.id,
          {
            kind: edge.operator === "-.->" ? "dependency" : "control",
            risk: edge.operator === "-.->" ? "medium" : "high",
            notes: edge.label
          }
        ])
      )
    }
  });
}

export function buildExecutionTopologyAtlasFragment(
  input: BuildExecutionTopologyAtlasInput
): AtlasGraphMetadataFragment {
  const nodes = input.nodes.map((node, index) => ({
    id: node.id,
    label: node.title,
    line: index + 2,
    declared: true,
    declarationCount: 1,
    subgraphIds: []
  }));
  const edges = input.nodes.flatMap((node, nodeIndex) =>
    (node.dependsOn ?? []).map((dependencyId, dependencyIndex) => ({
      id: `${dependencyId}->${node.id}@${nodeIndex + 2}:${dependencyIndex + 1}`,
      from: dependencyId,
      to: node.id,
      label: "runtime dependency",
      line: nodeIndex + 2,
      operator: "-->"
    }))
  );

  return withSyntheticAuditBoundaries({
    graph: {
      diagramType: "flowchart",
      direction: "LR",
      nodes,
      edges,
      subgraphs: []
    },
    metadata: {
      schemaVersion: 1,
      workflowId: input.workflowId,
      versionId: input.versionId,
      nodes: Object.fromEntries(
        input.nodes.map((node) => [
          node.id,
          {
            layer: "runtime",
            owner: node.id,
            ownedPaths: node.ownedPaths ?? [],
            promptRefs: node.prompt === undefined ? [] : [`runtimePrompt:${node.id}`],
            sideEffects: node.sideEffects ?? ["runtime state transition"],
            liveWired: node.liveWired ?? true,
            notes: node.status
          }
        ])
      ),
      edges: Object.fromEntries(
        edges.map((edge) => [
          edge.id,
          {
            kind: "dependency",
            risk: "high",
            notes: edge.label
          }
        ])
      )
    }
  });
}

export function withSyntheticAuditBoundaries(
  fragment: AtlasGraphMetadataFragment
): AtlasGraphMetadataFragment {
  const taskNodes = fragment.graph.nodes.filter(
    (node) => node.id !== ATLAS_SYNTHETIC_START_NODE_ID && node.id !== ATLAS_SYNTHETIC_END_NODE_ID
  );
  const taskNodeIds = new Set(taskNodes.map((node) => node.id));
  const hardEdges = fragment.graph.edges.filter(
    (edge) =>
      taskNodeIds.has(edge.from) &&
      taskNodeIds.has(edge.to) &&
      isHardDependencyEdge(edge, fragment.metadata.edges[edge.id])
  );
  const hardIncoming = new Set(hardEdges.map((edge) => edge.to));
  const hardOutgoing = new Set(hardEdges.map((edge) => edge.from));
  const roots = taskNodes.filter((node) => !hardIncoming.has(node.id));
  const sinks = taskNodes.filter((node) => !hardOutgoing.has(node.id));

  const startNode = {
    id: ATLAS_SYNTHETIC_START_NODE_ID,
    label: "Start",
    line: 0,
    declared: true,
    declarationCount: 1,
    subgraphIds: []
  };
  const endNode = {
    id: ATLAS_SYNTHETIC_END_NODE_ID,
    label: "End",
    line: 0,
    declared: true,
    declarationCount: 1,
    subgraphIds: []
  };
  const startTargets = roots.length === 0 ? [endNode] : roots;
  const boundaryEdges = [
    ...startTargets.map((node, index) =>
      buildBoundaryEdge(ATLAS_SYNTHETIC_START_NODE_ID, node.id, "starts", index)
    ),
    ...(roots.length === 0
      ? []
      : sinks.map((node, index) =>
          buildBoundaryEdge(node.id, ATLAS_SYNTHETIC_END_NODE_ID, "finishes", index)
        ))
  ];

  return {
    graph: {
      ...fragment.graph,
      nodes: [startNode, ...taskNodes, endNode],
      edges: [
        ...boundaryEdges,
        ...fragment.graph.edges.filter(
          (edge) =>
            edge.from !== ATLAS_SYNTHETIC_START_NODE_ID &&
            edge.from !== ATLAS_SYNTHETIC_END_NODE_ID &&
            edge.to !== ATLAS_SYNTHETIC_START_NODE_ID &&
            edge.to !== ATLAS_SYNTHETIC_END_NODE_ID
        )
      ],
      subgraphs: fragment.graph.subgraphs.map((subgraph) => ({
        ...subgraph,
        nodeIds: subgraph.nodeIds.filter((nodeId) => taskNodeIds.has(nodeId))
      }))
    },
    metadata: {
      ...fragment.metadata,
      nodes: {
        ...Object.fromEntries(
          Object.entries(fragment.metadata.nodes).map(([nodeId, metadata]) => [
            nodeId,
            {
              ...metadata,
              atlasRole: metadata.atlasRole ?? "task"
            }
          ])
        ),
        [ATLAS_SYNTHETIC_START_NODE_ID]: {
          layer: "boundary",
          atlasRole: "start",
          liveWired: true,
          notes: "Synthetic audit boundary derived from dependency roots."
        },
        [ATLAS_SYNTHETIC_END_NODE_ID]: {
          layer: "boundary",
          atlasRole: "end",
          liveWired: true,
          notes: "Synthetic audit boundary derived from terminal dependency sinks."
        }
      },
      edges: {
        ...Object.fromEntries(
          boundaryEdges.map((edge) => [
            edge.id,
            {
              kind: "control",
              risk: "low",
              notes: edge.label
            } satisfies WorkflowEdgeMetadata
          ])
        ),
        ...fragment.metadata.edges
      }
    }
  };
}

function isHardDependencyEdge(edge: AtlasWorkflowEdge, metadata: WorkflowEdgeMetadata | undefined): boolean {
  if (edge.operator === "-.->") {
    return false;
  }
  return metadata?.kind !== "dependency" || edge.label.toLowerCase() !== "soft dependency";
}

function buildBoundaryEdge(
  from: string,
  to: string,
  label: string,
  index: number
): AtlasWorkflowEdge {
  return {
    id: `${from}->${to}@boundary:${index + 1}`,
    from,
    to,
    label,
    line: 0,
    operator: "-->"
  };
}

function inferWaves(lanes: readonly AtlasSwarmLaneInput[]): readonly AtlasSwarmWaveInput[] {
  const unresolved = new Map(lanes.map((lane) => [lane.id, lane]));
  const waves: AtlasSwarmWaveInput[] = [];
  const resolved = new Set<string>();

  while (unresolved.size > 0) {
    const ready = [...unresolved.values()]
      .filter((lane) => lane.dependsOn.every((dependencyId) => resolved.has(dependencyId)))
      .map((lane) => lane.id)
      .sort();

    const laneIds = ready.length > 0 ? ready : [[...unresolved.keys()].sort()[0]!];
    waves.push({ index: waves.length + 1, laneIds });
    for (const laneId of laneIds) {
      unresolved.delete(laneId);
      resolved.add(laneId);
    }
  }

  return waves;
}
