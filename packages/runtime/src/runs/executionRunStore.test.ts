import { describe, expect, it } from "vitest";

import type {
  ExecutionRunCreateInput,
  ExecutionRunNodeCreateInput
} from "@andromeda/shared/domain/types";

import {
  InMemoryExecutionRunStore,
  isValidExecutionNodeTransition,
  isValidExecutionRunTransition
} from "./executionRunStore";

const runInput: ExecutionRunCreateInput = {
  kind: "single",
  title: "Refactor mission UI",
  target: { kind: "project", starId: "star-1" },
  topology: {
    kind: "single",
    rootNodeIds: [],
    waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
  },
  legacyMissionId: "mission-legacy"
};

function nodeInput(executionRunId: string): ExecutionRunNodeCreateInput {
  return {
    executionRunId,
    kind: "mission",
    targetStarId: "star-1",
    prompt: "Do the work",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: null,
    waveIndex: 0,
    laneId: null,
    dependsOnNodeIds: [],
    legacyMissionId: "mission-legacy"
  };
}

describe("InMemoryExecutionRunStore", () => {
  it("creates a run with nodes and filters by legacy mission id", async () => {
    const store = new InMemoryExecutionRunStore();
    const run = await store.createRun(runInput);
    const node = await store.createNode(nodeInput(run.id));

    expect(run.status).toBe("draft");
    expect(node.executionRunId).toBe(run.id);
    expect(node.status).toBe("draft");

    const filtered = await store.listRuns({ legacyMissionId: "mission-legacy" });
    expect(filtered.map((entry) => entry.id)).toEqual([run.id]);
    await expect(store.createNode(nodeInput("missing-run"))).rejects.toThrow(/no run/);
  });

  it("enforces run and node transition tables and emits listeners", async () => {
    const store = new InMemoryExecutionRunStore();
    const run = await store.createRun(runInput);
    const node = await store.createNode(nodeInput(run.id));

    const runTransitions: string[] = [];
    const nodeTransitions: string[] = [];
    store.onRunTransition((next, prev) => runTransitions.push(`${prev}->${next.status}`));
    store.onNodeTransition((next, prev) => nodeTransitions.push(`${prev}->${next.status}`));

    await store.transitionRun(run.id, "running");
    await store.transitionNode(node.id, "planned");
    await store.transitionNode(node.id, "running");
    const awaiting = await store.transitionNode(node.id, "awaiting");

    expect(awaiting.status).toBe("awaiting");
    expect(runTransitions).toEqual(["draft->running"]);
    expect(nodeTransitions).toEqual(["draft->planned", "planned->running", "running->awaiting"]);
    await expect(store.transitionRun(run.id, "draft")).rejects.toThrow(/illegal transition/);
    await expect(store.transitionNode(node.id, "draft")).rejects.toThrow(/illegal transition/);
  });

  it("updates node worktree path without changing node status", async () => {
    const store = new InMemoryExecutionRunStore();
    const run = await store.createRun(runInput);
    const node = await store.createNode(nodeInput(run.id));

    const updated = await store.setNodeWorktreePath(node.id, "C:/tmp/worktree");

    expect(updated.worktreePath).toBe("C:/tmp/worktree");
    expect(updated.status).toBe("draft");
  });

  it("exposes transition validators", () => {
    expect(isValidExecutionRunTransition("draft", "running")).toBe(true);
    expect(isValidExecutionRunTransition("succeeded", "running")).toBe(false);
    expect(isValidExecutionNodeTransition("running", "awaiting")).toBe(true);
    expect(isValidExecutionNodeTransition("cancelled", "running")).toBe(false);
  });
});
