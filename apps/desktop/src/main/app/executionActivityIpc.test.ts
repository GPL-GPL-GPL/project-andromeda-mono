import { describe, expect, it, vi } from "vitest";

import type {
  ExecutionRun,
  ExecutionRunNode
} from "@andromeda/shared/domain/types";
import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import { executionActivityIpcChannels } from "@andromeda/shared/ipc/executionActivityChannels";
import type { ExecutionRunService, ExecutionRunWithNodes } from "@andromeda/runtime";

const { handleMock, handlers } = vi.hoisted(() => {
  const registeredHandlers = new Map<string, (...args: unknown[]) => unknown>();
  return {
    handlers: registeredHandlers,
    handleMock: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    })
  };
});

vi.mock("electron", () => ({
  ipcMain: {
    handle: handleMock
  }
}));

import { ExecutionActivityIpc } from "./executionActivityIpc";

describe("ExecutionActivityIpc", () => {
  it("serves project activity summaries and details from execution run projections", async () => {
    const state = runState();
    const service = {
      list: vi.fn(async () => [state.run]),
      get: vi.fn(async (id: string) => (id === state.run.id ? state : null))
    } as unknown as ExecutionRunService;
    const executionSessionDriver = {
      listActiveSessions: vi.fn(() => [
        {
          executionRunId: "run-1",
          executionNodeId: "node-1",
          workerId: "worker-1"
        }
      ])
    };
    new ExecutionActivityIpc({ executionRunService: service, executionSessionDriver }).register();

    const summaryHandler = handlers.get(executionActivityIpcChannels.listProjectSummaries);
    const detailHandler = handlers.get(executionActivityIpcChannels.getProjectActivity);

    const summaryResponse = await summaryHandler?.({}, {});
    const detailResponse = await detailHandler?.({}, { projectId: "project-1" });

    expect(summaryResponse).toMatchObject({
      ok: true,
      channel: executionActivityIpcChannels.listProjectSummaries,
      data: {
        summaries: [
          {
            projectId: "project-1",
            activeNodeCount: 1,
            totalNodeCount: 1,
            signal: "active"
          }
        ]
      }
    });
    expect(detailResponse).toMatchObject({
      ok: true,
      channel: executionActivityIpcChannels.getProjectActivity,
      data: {
        activity: {
          projectId: "project-1",
          liveSessionNodeIds: ["node-1"],
          runs: [
            {
              run: { id: "run-1" },
              nodes: [{ id: "node-1" }]
            }
          ]
        }
      }
    });
  });

  it("rejects empty project detail requests", async () => {
    const service = {
      list: vi.fn(async () => []),
      get: vi.fn(async () => null)
    } as unknown as ExecutionRunService;
    new ExecutionActivityIpc({ executionRunService: service }).register();

    const detailHandler = handlers.get(executionActivityIpcChannels.getProjectActivity);
    const response = await detailHandler?.({}, { projectId: " " });

    expect(response).toMatchObject({
      ok: false,
      channel: executionActivityIpcChannels.getProjectActivity
    });
  });
});

function runState(): ExecutionRunWithNodes {
  const run: ExecutionRun = {
    id: "run-1",
    kind: "single",
    status: "running",
    title: "Run one",
    target: { kind: "project", starId: "project-1" },
    topology: {
      kind: "single",
      rootNodeIds: ["node-1"],
      waves: [{ index: 0, nodeIds: ["node-1"], dependsOnWaveIndexes: [] }]
    },
    createdAt: "2026-04-28T10:00:00.000Z",
    updatedAt: "2026-04-28T10:01:00.000Z"
  };
  const node: ExecutionRunNode = {
    id: "node-1",
    executionRunId: "run-1",
    kind: "mission",
    status: "running",
    targetStarId: "project-1",
    prompt: "Do work",
    runtime: "andromeda-agent",
    role: "implementer",
    modelSelection: DEFAULT_MODEL_SELECTION,
    sandboxMode: "workspace-write",
    worktreePath: null,
    waveIndex: 0,
    laneId: null,
    dependsOnNodeIds: [],
    createdAt: "2026-04-28T10:00:00.000Z",
    updatedAt: "2026-04-28T10:02:00.000Z"
  };
  return { run, nodes: [node] };
}
