import type {
  AtlasExecutionNodeInput,
  AtlasSwarmLaneInput,
  AtlasSwarmWaveInput,
  AtlasWorkflowGraph,
  WorkflowMetadata
} from "../types";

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

  return {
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
  };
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

  return {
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
