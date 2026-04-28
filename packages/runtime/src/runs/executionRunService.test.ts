import { describe, expect, it } from "vitest";

import type { ExecutionRunCreateInput } from "@andromeda/shared/domain/types";

import { InMemoryExecutionRunStore } from "./executionRunStore";
import { ExecutionRunService } from "./executionRunService";

const runInput: ExecutionRunCreateInput = {
  kind: "single",
  title: "Unified execution",
  target: { kind: "project", starId: "star-1" },
  topology: {
    kind: "single",
    rootNodeIds: [],
    waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
  }
};

const nodeInput = {
  kind: "mission" as const,
  targetStarId: "star-1",
  prompt: "Do work",
  runtime: "andromeda-agent" as const,
  role: "implementer" as const,
  sandboxMode: "workspace-write" as const,
  worktreePath: null,
  waveIndex: 0,
  laneId: null,
  dependsOnNodeIds: []
};

describe("ExecutionRunService", () => {
  it("creates runs with initial nodes and starts a node through planned to running", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create({ run: runInput, nodes: [nodeInput] });
    const node = created.nodes[0]!;

    const started = await service.startNode(created.run.id, node.id);

    expect(started.run.status).toBe("running");
    expect(started.nodes[0]?.status).toBe("running");
  });

  it("persists a node worktree path through the service boundary", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create({ run: runInput, nodes: [nodeInput] });
    const node = created.nodes[0]!;

    const updated = await service.setNodeWorktreePath(
      created.run.id,
      node.id,
      "C:/tmp/execution-worktree"
    );

    expect(updated.nodes[0]?.worktreePath).toBe("C:/tmp/execution-worktree");
  });

  it("supports follow-up from awaiting and completes the run when all nodes succeed", async () => {
    const store = new InMemoryExecutionRunStore();
    const service = new ExecutionRunService({ store });
    const created = await service.create({ run: runInput, nodes: [nodeInput] });
    const node = created.nodes[0]!;

    await service.startNode(created.run.id, node.id);
    await store.transitionNode(node.id, "awaiting");
    const followed = await service.followUpNode(created.run.id, node.id);
    const completed = await service.completeNode(created.run.id, node.id);

    expect(followed.nodes[0]?.status).toBe("running");
    expect(completed.nodes[0]?.status).toBe("succeeded");
    expect(completed.run.status).toBe("succeeded");
  });

  it("blocks downstream nodes until explicit dependencies have succeeded", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create({
      run: {
        ...runInput,
        kind: "fleet",
        topology: {
          kind: "fleet",
          rootNodeIds: ["L1"],
          waves: [
            { index: 0, nodeIds: ["L1"], dependsOnWaveIndexes: [] },
            { index: 1, nodeIds: ["L2"], dependsOnWaveIndexes: [0] }
          ]
        }
      },
      nodes: [
        { ...nodeInput, kind: "fleet-lane", laneId: "L1", waveIndex: 0 },
        {
          ...nodeInput,
          kind: "fleet-lane",
          laneId: "L2",
          waveIndex: 1,
          dependsOnNodeIds: ["L1"]
        }
      ]
    });
    const upstream = created.nodes.find((node) => node.laneId === "L1");
    const downstream = created.nodes.find((node) => node.laneId === "L2");
    if (upstream === undefined || downstream === undefined) {
      throw new Error("missing dependency test nodes");
    }

    await expect(service.startNode(created.run.id, downstream.id)).rejects.toThrow(
      /dependency "L1"/u
    );

    await service.startNode(created.run.id, upstream.id);
    await service.completeNode(created.run.id, upstream.id);
    const started = await service.startNode(created.run.id, downstream.id);

    expect(started.nodes.find((node) => node.id === downstream.id)?.status).toBe("running");
  });

  it("blocks wave-dependent nodes until dependency waves have succeeded", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create({
      run: {
        ...runInput,
        kind: "fleet",
        topology: {
          kind: "fleet",
          rootNodeIds: ["L1"],
          waves: [
            { index: 0, nodeIds: ["L1"], dependsOnWaveIndexes: [] },
            { index: 1, nodeIds: ["L2"], dependsOnWaveIndexes: [0] }
          ]
        }
      },
      nodes: [
        { ...nodeInput, kind: "fleet-lane", laneId: "L1", waveIndex: 0 },
        { ...nodeInput, kind: "fleet-lane", laneId: "L2", waveIndex: 1 }
      ]
    });
    const upstream = created.nodes.find((node) => node.laneId === "L1");
    const downstream = created.nodes.find((node) => node.laneId === "L2");
    if (upstream === undefined || downstream === undefined) {
      throw new Error("missing wave dependency test nodes");
    }

    await expect(service.startNode(created.run.id, downstream.id)).rejects.toThrow(
      /dependency wave 0/u
    );

    await service.startNode(created.run.id, upstream.id);
    await service.completeNode(created.run.id, upstream.id);
    const started = await service.startNode(created.run.id, downstream.id);

    expect(started.nodes.find((node) => node.id === downstream.id)?.status).toBe("running");
  });

  it("aborts one active node without aborting sibling nodes", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create({
      run: {
        ...runInput,
        kind: "fleet",
        topology: {
          kind: "fleet",
          rootNodeIds: [],
          waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
        }
      },
      nodes: [
        { ...nodeInput, kind: "fleet-lane", laneId: "L1" },
        { ...nodeInput, kind: "fleet-lane", laneId: "L2" }
      ]
    });
    const [first, second] = created.nodes;
    if (first === undefined || second === undefined) {
      throw new Error("missing test nodes");
    }

    await service.startNode(created.run.id, first.id);
    await service.startNode(created.run.id, second.id);
    const afterAbort = await service.abortNode(created.run.id, first.id);

    expect(afterAbort.run.status).toBe("running");
    expect(afterAbort.nodes.find((node) => node.id === first.id)?.status).toBe("aborted");
    expect(afterAbort.nodes.find((node) => node.id === second.id)?.status).toBe("running");
  });

  it("aborts a whole run and every active node", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create({ run: runInput, nodes: [nodeInput] });
    const node = created.nodes[0]!;
    await service.startNode(created.run.id, node.id);

    const aborted = await service.abortRun(created.run.id);

    expect(aborted.run.status).toBe("aborted");
    expect(aborted.nodes[0]?.status).toBe("aborted");
  });
});
