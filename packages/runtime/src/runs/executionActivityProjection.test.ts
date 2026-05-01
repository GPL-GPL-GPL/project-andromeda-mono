import { describe, expect, it } from "vitest";

import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_MODEL_SELECTION
} from "@andromeda/shared/domain/types";
import type {
  ExecutionRun,
  ExecutionRunNode,
  ModelSelection
} from "@andromeda/shared/domain/types";

import type { ExecutionRunWithNodes } from "./executionRunService";
import {
  buildProjectActivitySummaries,
  buildProjectExecutionActivity
} from "./executionActivityProjection";

const HAIKU_MODEL_SELECTION: ModelSelection = {
  requested: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  effective: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  routingPolicy: "fixed",
  fallbackModelIds: []
};

describe("execution activity projection", () => {
  it("aggregates project summaries with model breakdowns and signal state", () => {
    const states = [
      state({
        run: run({ id: "run-1", status: "running", starId: "project-1" }),
        nodes: [
          node({ id: "node-1", status: "running", targetStarId: "project-1" }),
          node({
            id: "node-2",
            status: "blocked",
            targetStarId: "project-1",
            modelSelection: HAIKU_MODEL_SELECTION
          }),
          node({ id: "node-3", status: "running", targetStarId: "project-2" })
        ]
      }),
      state({
        run: run({ id: "run-2", status: "succeeded", starId: "project-1" }),
        nodes: [
          node({
            id: "node-4",
            executionRunId: "run-2",
            status: "succeeded",
            targetStarId: "project-1"
          })
        ]
      })
    ];

    const summaries = buildProjectActivitySummaries(states);
    const projectOne = summaries.find((summary) => summary.projectId === "project-1");

    expect(projectOne).toMatchObject({
      projectId: "project-1",
      activeRunCount: 1,
      totalRunCount: 2,
      activeNodeCount: 2,
      totalNodeCount: 3,
      blockedNodeCount: 1,
      terminalNodeCount: 1,
      signal: "blocked"
    });
    expect(projectOne?.modelBreakdown).toEqual([
      {
        provider: "anthropic",
        modelId: "claude-haiku-4-5",
        displayName: "Claude Haiku 4.5",
        activeNodeCount: 1,
        totalNodeCount: 1
      },
      {
        provider: "anthropic",
        modelId: "claude-sonnet-4-6",
        displayName: "Claude Sonnet 4.6",
        activeNodeCount: 1,
        totalNodeCount: 2
      }
    ]);
  });

  it("builds project-scoped execution activity without leaking sibling project nodes", () => {
    const states = [
      state({
        run: run({ id: "run-1", status: "running", starId: "project-1" }),
        nodes: [
          node({ id: "node-1", targetStarId: "project-1" }),
          node({ id: "node-2", targetStarId: "project-2" })
        ]
      })
    ];

    const activity = buildProjectExecutionActivity(states, "project-1");

    expect(activity.summary.totalNodeCount).toBe(1);
    expect(activity.liveSessionNodeIds).toEqual([]);
    expect(activity.runs).toHaveLength(1);
    expect(activity.runs[0]?.nodes.map((entry) => entry.id)).toEqual(["node-1"]);
  });

  it("projects only project-scoped live session node ids", () => {
    const states = [
      state({
        run: run({ id: "run-1", status: "running", starId: "project-1" }),
        nodes: [
          node({ id: "node-1", targetStarId: "project-1" }),
          node({ id: "node-2", targetStarId: "project-2" })
        ]
      })
    ];

    const activity = buildProjectExecutionActivity(states, "project-1", {
      liveSessionNodeIds: ["node-1", "node-2"]
    });

    expect(activity.liveSessionNodeIds).toEqual(["node-1"]);
  });
});

function state(input: {
  readonly run: ExecutionRun;
  readonly nodes: readonly ExecutionRunNode[];
}): ExecutionRunWithNodes {
  return input;
}

function run(input: {
  readonly id: string;
  readonly status: ExecutionRun["status"];
  readonly starId: string;
}): ExecutionRun {
  return {
    id: input.id,
    kind: "fleet",
    status: input.status,
    title: input.id,
    target: { kind: "project", starId: input.starId },
    topology: {
      kind: "fleet",
      rootNodeIds: ["node-1"],
      waves: [{ index: 0, nodeIds: ["node-1"], dependsOnWaveIndexes: [] }]
    },
    createdAt: "2026-04-28T10:00:00.000Z",
    updatedAt: input.id === "run-2"
      ? "2026-04-28T10:03:00.000Z"
      : "2026-04-28T10:02:00.000Z"
  };
}

function node(input: {
  readonly id: string;
  readonly executionRunId?: string;
  readonly status?: ExecutionRunNode["status"];
  readonly targetStarId: string;
  readonly modelSelection?: ModelSelection;
}): ExecutionRunNode {
  return {
    id: input.id,
    executionRunId: input.executionRunId ?? "run-1",
    kind: "fleet-lane",
    status: input.status ?? "running",
    targetStarId: input.targetStarId,
    prompt: "Do work",
    runtime: "andromeda-agent",
    role: "implementer",
    modelSelection: input.modelSelection ?? DEFAULT_MODEL_SELECTION,
    sandboxMode: "workspace-write",
    worktreePath: null,
    waveIndex: 0,
    laneId: input.id,
    dependsOnNodeIds: [],
    createdAt: "2026-04-28T10:00:00.000Z",
    updatedAt: "2026-04-28T10:04:00.000Z"
  };
}
