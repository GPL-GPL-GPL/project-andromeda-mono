import type { WorkflowAtlas3dSceneInput } from "@andromeda/renderer";
import type {
  ExecutionRunFleetCompileLanePreview,
  ExecutionRunFleetWaveRequestPayload,
  ExecutionRunWithNodesPayload
} from "@andromeda/shared/ipc/executionRunChannels";
import { runAtlasAudits } from "@andromeda/workflow-atlas/audit";
import {
  buildExecutionTopologyAtlasFragment,
  buildFleetSwarmAtlasFragment,
  type AtlasGraphMetadataFragment
} from "@andromeda/workflow-atlas/swarm";
import type {
  WorkflowBundleManifest,
  WorkflowVersionRecord
} from "@andromeda/workflow-atlas/types";

const DYNAMIC_CREATED_AT = "1970-01-01T00:00:00.000Z";

export interface BuildWorkflowAtlasInputFromFleetPlanInput {
  readonly lanes: readonly ExecutionRunFleetCompileLanePreview[];
  readonly waves?: readonly ExecutionRunFleetWaveRequestPayload[];
  readonly workflowId?: string;
  readonly versionId?: string;
}

export function buildWorkflowAtlasInputFromFleetPlan(
  input: BuildWorkflowAtlasInputFromFleetPlanInput
): WorkflowAtlas3dSceneInput {
  const workflowId = input.workflowId ?? "fleet-plan-preview";
  const versionId = input.versionId ?? "compiled-plan";
  const fragment = buildFleetSwarmAtlasFragment({
    workflowId,
    versionId,
    lanes: input.lanes.map((lane) => ({
      id: lane.id,
      title: lane.title,
      dependsOn: lane.dependsOn,
      softDeps: lane.softDeps,
      ownedPaths: lane.ownedPaths,
      agentBrief: lane.agentBrief,
      sideEffects: ["planned worktree mutations"],
      status: "planned",
      liveWired: false
    })),
    ...(input.waves === undefined ? {} : { waves: input.waves })
  });
  return buildSceneInputFromFragment(fragment, "Fleet plan preview");
}

export function buildWorkflowAtlasInputFromExecutionRun(
  detail: ExecutionRunWithNodesPayload
): WorkflowAtlas3dSceneInput {
  const fragment = buildExecutionTopologyAtlasFragment({
    workflowId: `execution-run:${detail.run.id}`,
    versionId: "live",
    nodes: detail.nodes.map((node) => ({
      id: node.id,
      title: node.laneId ?? node.id,
      status: node.status,
      prompt: node.prompt,
      dependsOn: node.dependsOnNodeIds,
      ownedPaths: node.worktreePath === null ? [] : [node.worktreePath],
      sideEffects: node.worktreePath === null
        ? ["runtime state transition"]
        : ["runtime state transition", "worktree mutation"],
      liveWired: true
    }))
  });
  return buildSceneInputFromFragment(fragment, detail.run.title);
}

function buildSceneInputFromFragment(
  fragment: AtlasGraphMetadataFragment,
  title: string
): WorkflowAtlas3dSceneInput {
  const version: WorkflowVersionRecord = {
    id: fragment.metadata.versionId,
    createdAt: DYNAMIC_CREATED_AT,
    status: "current",
    mermaidPath: "dynamic-topology",
    metadataPath: "dynamic-topology"
  };
  const manifest: WorkflowBundleManifest = {
    schemaVersion: 1,
    workflowId: fragment.metadata.workflowId,
    title,
    owner: "andromeda-runtime",
    domain: "execution",
    currentVersion: version.id,
    versions: [version]
  };
  return {
    workflowId: fragment.metadata.workflowId,
    versionId: fragment.metadata.versionId,
    graph: fragment.graph,
    metadata: fragment.metadata,
    findings: runAtlasAudits({
      manifest,
      version,
      metadata: fragment.metadata,
      graph: fragment.graph
    })
  };
}
