import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ExecutionRunStore,
  FleetCompiler,
  FleetRunner,
  FleetStore,
  MissionStore
} from "@andromeda/runtime";
import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  ExecutionRun,
  ExecutionRunNode,
  FleetRun,
  Mission
} from "@andromeda/shared/domain/types";
import { fleetIpcChannels } from "@andromeda/shared/ipc/fleetChannels";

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

import { FleetIpc } from "./fleetIpc";

type ExecutionRunLookupStore = Pick<ExecutionRunStore, "listRuns" | "listNodes">;

function fleetRun(overrides: Partial<FleetRun> = {}): FleetRun {
  return {
    id: "fleet-1",
    specPath: "/tmp/fleet.md",
    integrationBranch: "fleet/run",
    baseSha: "base-sha",
    status: "running",
    waves: [],
    missionIds: [],
    createdAt: "2026-04-26T12:00:00.000Z",
    ...overrides
  };
}

function mission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "mission-1",
    targetStarId: "star-1",
    prompt: "Implement the lane",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: null,
    status: "running",
    eventStreamId: "event-stream-1",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...overrides
  };
}

function executionRun(overrides: Partial<ExecutionRun> = {}): ExecutionRun {
  return {
    id: "execution-run-1",
    kind: "fleet",
    status: "running",
    title: "Fleet run",
    target: { kind: "home" },
    topology: {
      kind: "fleet",
      rootNodeIds: [],
      waves: []
    },
    createdAt: "2026-04-26T12:00:00.000Z",
    updatedAt: "2026-04-26T12:00:00.000Z",
    ...overrides
  };
}

function executionNode(overrides: Partial<ExecutionRunNode> = {}): ExecutionRunNode {
  return {
    id: "execution-node-1",
    executionRunId: "execution-run-1",
    kind: "fleet-lane",
    status: "running",
    targetStarId: "star-1",
    prompt: "Implement the lane",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: null,
    waveIndex: 0,
    laneId: "lane-a",
    dependsOnNodeIds: [],
    createdAt: "2026-04-26T12:00:00.000Z",
    updatedAt: "2026-04-26T12:00:00.000Z",
    ...overrides,
    modelSelection: overrides.modelSelection ?? DEFAULT_MODEL_SELECTION
  };
}

function executionRunStore(
  runs: readonly ExecutionRun[],
  nodesByRunId: ReadonlyMap<string, readonly ExecutionRunNode[]> = new Map()
): ExecutionRunLookupStore {
  return {
    listRuns: vi.fn(async (filter = {}) =>
      runs.filter((run) => {
        if (filter.kind !== undefined && run.kind !== filter.kind) return false;
        if (filter.status !== undefined && run.status !== filter.status) return false;
        if (
          filter.legacyMissionId !== undefined &&
          run.legacyMissionId !== filter.legacyMissionId
        ) {
          return false;
        }
        if (
          filter.legacyFleetRunId !== undefined &&
          run.legacyFleetRunId !== filter.legacyFleetRunId
        ) {
          return false;
        }
        return true;
      })
    ),
    listNodes: vi.fn(async (executionRunId: string) => nodesByRunId.get(executionRunId) ?? [])
  };
}

function createFleetIpc(options: {
  readonly fleet?: FleetRun;
  readonly fleets?: readonly FleetRun[];
  readonly missions?: readonly Mission[];
  readonly executionRunStore?: ExecutionRunLookupStore;
} = {}): {
  readonly ipc: FleetIpc;
  readonly start: ReturnType<typeof vi.fn>;
  readonly startDetached: ReturnType<typeof vi.fn>;
} {
  const fleet = options.fleet ?? fleetRun();
  const fleets = options.fleets ?? [fleet];
  const missions = options.missions ?? [];
  const startDetached = vi.fn(async () => fleet);
  const start = vi.fn(async () => ({ ...fleet, status: "succeeded" as const }));
  const deps = {
    fleetRunner: {
      start,
      startDetached,
      abortLane: vi.fn(),
      abortRun: vi.fn()
    } as unknown as FleetRunner,
    fleetStore: {
      list: vi.fn(async () => fleets),
      get: vi.fn(async (fleetRunId: string) =>
        fleets.find((entry) => entry.id === fleetRunId) ?? null
      )
    } as unknown as FleetStore,
    missionStore: {
      onTransition: vi.fn(() => () => {}),
      list: vi.fn(async () => missions)
    } as unknown as MissionStore,
    fleetCompiler: {
      compile: vi.fn()
    } as unknown as FleetCompiler,
    ...(options.executionRunStore !== undefined
      ? { executionRunStore: options.executionRunStore }
      : {}),
    mainWindow: null
  };

  return {
    ipc: new FleetIpc(deps),
    start,
    startDetached
  };
}

describe("FleetIpc", () => {
  beforeEach(() => {
    handlers.clear();
    handleMock.mockClear();
  });

  it("fleet:start uses startDetached and returns after run creation", async () => {
    const fleet = fleetRun();
    const { ipc, start, startDetached } = createFleetIpc({ fleet });

    ipc.register();
    const handler = handlers.get(fleetIpcChannels.start);
    expect(handler).toBeDefined();
    if (handler === undefined) return;

    const response = await handler({}, {
      specContent: "# Fleet\n\n## Lane: L1\n",
      target: { kind: "home" },
      options: { maxParallel: 1 }
    });

    expect(startDetached).toHaveBeenCalledTimes(1);
    expect(startDetached).toHaveBeenCalledWith(
      { content: "# Fleet\n\n## Lane: L1\n" },
      { kind: "home" },
      { maxParallel: 1 }
    );
    expect(start).not.toHaveBeenCalled();
    expect(response).toEqual({
      ok: true,
      channel: fleetIpcChannels.start,
      data: { fleetRunId: fleet.id }
    });
  });

  it("fleet:start includes executionRunId when a migrated execution run exists", async () => {
    const fleet = fleetRun();
    const migratedRun = executionRun({
      id: "execution-run-migrated",
      legacyFleetRunId: fleet.id
    });
    const { ipc } = createFleetIpc({
      fleet,
      executionRunStore: executionRunStore([migratedRun])
    });

    ipc.register();
    const handler = handlers.get(fleetIpcChannels.start);
    expect(handler).toBeDefined();
    if (handler === undefined) return;

    const response = await handler({}, {
      specContent: "# Fleet\n\n## Lane: L1\n",
      target: { kind: "home" },
      options: { maxParallel: 1 }
    });

    expect(response).toEqual({
      ok: true,
      channel: fleetIpcChannels.start,
      data: {
        fleetRunId: fleet.id,
        executionRunId: migratedRun.id
      }
    });
  });

  it("fleet:get and fleet:list infer executionRunId from migrated lane nodes", async () => {
    const fleet = fleetRun({
      waves: [
        {
          index: 0,
          laneIds: ["lane-a", "lane-b"],
          missionIds: ["mission-a", "mission-b"],
          merged: false
        }
      ],
      missionIds: ["mission-a", "mission-b"]
    });
    const missions = [
      mission({
        id: "mission-a",
        fleetRunId: fleet.id,
        laneId: "lane-a",
        waveIndex: 0
      }),
      mission({
        id: "mission-b",
        fleetRunId: fleet.id,
        laneId: "lane-b",
        waveIndex: 0
      })
    ];
    const migratedRun = executionRun({ id: "execution-run-inferred" });
    const store = executionRunStore(
      [migratedRun],
      new Map([
        [
          migratedRun.id,
          [
            executionNode({
              id: "execution-node-a",
              executionRunId: migratedRun.id,
              laneId: "lane-a",
              legacyMissionId: "mission-a"
            }),
            executionNode({
              id: "execution-node-b",
              executionRunId: migratedRun.id,
              laneId: "lane-b",
              legacyMissionId: "mission-b"
            })
          ]
        ]
      ])
    );
    const { ipc } = createFleetIpc({
      fleet,
      missions,
      executionRunStore: store
    });

    ipc.register();
    const list = handlers.get(fleetIpcChannels.list);
    const get = handlers.get(fleetIpcChannels.get);
    expect(list).toBeDefined();
    expect(get).toBeDefined();
    if (list === undefined || get === undefined) return;

    await expect(list({})).resolves.toEqual({
      ok: true,
      channel: fleetIpcChannels.list,
      data: {
        fleets: [
          {
            ...fleet,
            executionRunId: migratedRun.id
          }
        ]
      }
    });
    await expect(get({}, { fleetRunId: fleet.id })).resolves.toEqual({
      ok: true,
      channel: fleetIpcChannels.get,
      data: {
        fleet: {
          ...fleet,
          executionRunId: migratedRun.id
        },
        missions,
        executionRunId: migratedRun.id
      }
    });
  });
});
