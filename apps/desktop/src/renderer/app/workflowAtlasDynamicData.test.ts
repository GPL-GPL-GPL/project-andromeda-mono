import { describe, expect, it } from "vitest";

import type {
  ExecutionRunFleetCompileLanePreview,
  ExecutionRunWithNodesPayload
} from "@andromeda/shared/ipc/executionRunChannels";
import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import {
  ATLAS_SYNTHETIC_END_NODE_ID,
  ATLAS_SYNTHETIC_START_NODE_ID
} from "@andromeda/workflow-atlas";

import {
  buildWorkflowAtlasInputFromExecutionRun,
  buildWorkflowAtlasInputFromFleetPlan
} from "./workflowAtlasDynamicData";

describe("workflow atlas dynamic desktop adapters", () => {
  it("adds synthetic Start and End boundaries to fleet plan previews", () => {
    const input = buildWorkflowAtlasInputFromFleetPlan({
      lanes: [
        lane({ id: "build", dependsOn: [] }),
        lane({ id: "test", dependsOn: ["build"] })
      ]
    });

    expect(input.graph.nodes.map((node) => node.id)).toEqual([
      ATLAS_SYNTHETIC_START_NODE_ID,
      "build",
      "test",
      ATLAS_SYNTHETIC_END_NODE_ID
    ]);
    expect(input.graph.edges.map((edge) => `${edge.from}->${edge.to}`)).toContain(
      `${ATLAS_SYNTHETIC_START_NODE_ID}->build`
    );
    expect(input.graph.edges.map((edge) => `${edge.from}->${edge.to}`)).toContain(
      `test->${ATLAS_SYNTHETIC_END_NODE_ID}`
    );
  });

  it("keeps live run topology equivalent to the same lane dependencies", () => {
    const lanes = [
      lane({ id: "design", dependsOn: [] }),
      lane({ id: "api", dependsOn: ["design"] }),
      lane({ id: "ui", dependsOn: ["design"] })
    ];
    const plan = buildWorkflowAtlasInputFromFleetPlan({ lanes });
    const live = buildWorkflowAtlasInputFromExecutionRun(runWithNodes(lanes));

    expect(topologyKey(live)).toEqual(topologyKey(plan));
    expect(live.metadata.nodes["api"]?.notes).toBe("running");
    expect(live.metadata.nodes[ATLAS_SYNTHETIC_START_NODE_ID]?.atlasRole).toBe("start");
    expect(live.metadata.nodes[ATLAS_SYNTHETIC_END_NODE_ID]?.atlasRole).toBe("end");
  });
});

function lane(input: {
  readonly id: string;
  readonly dependsOn: readonly string[];
}): ExecutionRunFleetCompileLanePreview {
  return {
    id: input.id,
    title: input.id,
    dependsOn: input.dependsOn,
    softDeps: [],
    ownedPaths: [`apps/${input.id}.ts`],
    agentBrief: `Build ${input.id}`,
    rawScope: "",
    sourceLine: 1
  };
}

function runWithNodes(
  lanes: readonly ExecutionRunFleetCompileLanePreview[]
): ExecutionRunWithNodesPayload {
  return {
    run: {
      id: "run-1",
      kind: "fleet",
      status: "running",
      title: "Test fleet",
      target: { kind: "home" },
      topology: {
        kind: "fleet",
        rootNodeIds: lanes.filter((lane) => lane.dependsOn.length === 0).map((lane) => lane.id),
        waves: []
      },
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z"
    },
    nodes: lanes.map((laneInput, index) => ({
      id: laneInput.id,
      executionRunId: "run-1",
      kind: "fleet-lane",
      status: index === 1 ? "running" : "planned",
      targetStarId: "andromeda-home",
      prompt: laneInput.agentBrief,
      runtime: "andromeda-agent",
      role: "implementer",
      modelSelection: DEFAULT_MODEL_SELECTION,
      sandboxMode: "workspace-write",
      worktreePath: null,
      waveIndex: null,
      laneId: laneInput.id,
      dependsOnNodeIds: laneInput.dependsOn,
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z"
    }))
  } as ExecutionRunWithNodesPayload;
}

function topologyKey(input: ReturnType<typeof buildWorkflowAtlasInputFromFleetPlan>): string {
  return JSON.stringify({
    nodes: input.graph.nodes.map((node) => node.id).sort(),
    edges: input.graph.edges.map((edge) => `${edge.from}->${edge.to}:${edge.operator}`).sort()
  });
}
