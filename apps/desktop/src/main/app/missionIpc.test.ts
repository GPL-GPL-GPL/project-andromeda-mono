import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ExecutionRunService,
  InMemoryExecutionRunStore,
  InMemoryMissionAuditLog,
  type ExecutionSessionDriver,
  type MissionStore,
  type ProjectPathResolver,
  type RuntimeRegistry,
  type StartedExecutionNodeSession,
  type WorktreeManager
} from "@andromeda/runtime";
import type {
  ExecutionRunCreateInput,
  Mission,
  MissionAuditEntry,
  MissionStatus,
  RuntimeAdapter,
  WorkerUnit
} from "@andromeda/shared/domain/types";
import { missionIpcChannels } from "@andromeda/shared/ipc/missionChannels";

const { handleMock, handlers, openPathMock } = vi.hoisted(() => {
  const registeredHandlers = new Map<string, (...args: unknown[]) => unknown>();
  return {
    handlers: registeredHandlers,
    handleMock: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
    openPathMock: vi.fn()
  };
});

vi.mock("electron", () => ({
  ipcMain: {
    handle: handleMock
  },
  shell: {
    openPath: openPathMock
  }
}));

import { MissionIpc } from "./missionIpc";

const runInput: ExecutionRunCreateInput = {
  kind: "single",
  title: "Migrated mission",
  target: { kind: "project", starId: "star-1" },
  topology: {
    kind: "single",
    rootNodeIds: [],
    waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
  },
  legacyMissionId: "mission-1"
};

const nodeInput = {
  kind: "mission" as const,
  targetStarId: "star-1",
  prompt: "Do work",
  runtime: "andromeda-agent" as const,
  role: "implementer" as const,
  sandboxMode: "workspace-write" as const,
  worktreePath: "C:/andromeda/worktrees/mission-1",
  waveIndex: 0,
  laneId: null,
  dependsOnNodeIds: [],
  legacyMissionId: "mission-1"
};

class TestMissionStore implements MissionStore {
  private readonly listeners = new Set<(mission: Mission, prev: MissionStatus) => void>();
  private readonly missions = new Map<string, Mission>();

  public constructor(initial: Mission | null = null, private readonly nextId = "mission-1") {
    if (initial !== null) {
      this.missions.set(initial.id, initial);
    }
  }

  public async create(input: Parameters<MissionStore["create"]>[0]): Promise<Mission> {
    const mission = makeMission({
      id: this.nextId,
      targetStarId: input.targetStarId,
      prompt: input.prompt,
      runtime: input.runtime,
      role: input.role,
      sandboxMode: input.sandboxMode,
      worktreePath: input.worktreePath,
      memoryLinkIds: input.memoryLinkIds ?? []
    });
    this.missions.set(mission.id, mission);
    return mission;
  }

  public async get(id: string): Promise<Mission | null> {
    return this.missions.get(id) ?? null;
  }

  public async list(): Promise<readonly Mission[]> {
    return Array.from(this.missions.values());
  }

  public async transition(id: string, nextStatus: MissionStatus): Promise<Mission> {
    const existing = this.missions.get(id);
    if (existing === undefined) {
      throw new Error(`missing mission ${id}`);
    }
    const updated: Mission = { ...existing, status: nextStatus };
    this.missions.set(id, updated);
    for (const listener of this.listeners) {
      listener(updated, existing.status);
    }
    return updated;
  }

  public async setWorktreePath(id: string, path: string | null): Promise<Mission> {
    const existing = this.missions.get(id);
    if (existing === undefined) {
      throw new Error(`missing mission ${id}`);
    }
    const updated: Mission = { ...existing, worktreePath: path };
    this.missions.set(id, updated);
    return updated;
  }

  public onTransition(listener: (mission: Mission, prev: MissionStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

class RecordingExecutionSessionDriver {
  public readonly starts: Array<Parameters<ExecutionSessionDriver["startNode"]>[0]> = [];
  public readonly followUps: Array<Parameters<ExecutionSessionDriver["followUpNode"]>[0]> = [];
  public readonly completions: Array<Parameters<ExecutionSessionDriver["completeNode"]>[0]> = [];
  private active: { readonly executionRunId: string; readonly executionNodeId: string; readonly workerId: string } | null = null;
  private readonly streamResult: StartedExecutionNodeSession["streamResult"] =
    new Promise(() => undefined);

  public constructor(private readonly service: ExecutionRunService) {}

  public async startNode(
    command: Parameters<ExecutionSessionDriver["startNode"]>[0]
  ): ReturnType<ExecutionSessionDriver["startNode"]> {
    this.starts.push(command);
    const state = await this.service.startNode(
      command.executionRunId,
      command.executionNodeId
    );
    this.active = { ...command, workerId: "worker-driver" };
    return {
      state,
      node: requireExecutionNode(state, command.executionNodeId),
      workerId: "worker-driver",
      streamResult: this.streamResult
    };
  }

  public async followUpNode(
    command: Parameters<ExecutionSessionDriver["followUpNode"]>[0]
  ): ReturnType<ExecutionSessionDriver["followUpNode"]> {
    this.followUps.push(command);
    return this.service.followUpNode(command.executionRunId, command.executionNodeId);
  }

  public async completeNode(
    command: Parameters<ExecutionSessionDriver["completeNode"]>[0]
  ): ReturnType<ExecutionSessionDriver["completeNode"]> {
    this.completions.push(command);
    this.active = null;
    return this.service.completeNode(command.executionRunId, command.executionNodeId);
  }

  public inspectActiveSession(
    command: Parameters<ExecutionSessionDriver["inspectActiveSession"]>[0]
  ): ReturnType<ExecutionSessionDriver["inspectActiveSession"]> {
    if (
      this.active === null ||
      this.active.executionRunId !== command.executionRunId ||
      this.active.executionNodeId !== command.executionNodeId
    ) {
      return null;
    }
    return this.active;
  }
}

function makeMission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "mission-1",
    targetStarId: "star-1",
    prompt: "Do work",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: null,
    status: "draft",
    eventStreamId: "event-stream-1",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...overrides
  };
}

function makeAdapter(): RuntimeAdapter {
  return {
    id: "andromeda-agent",
    detect: vi.fn(),
    describeCapabilities: vi.fn(),
    spawn: vi.fn(),
    stop: vi.fn(),
    streamEvents: vi.fn(),
    sendPrompt: vi.fn(),
    collectArtifacts: vi.fn(),
    estimateCost: vi.fn()
  } as unknown as RuntimeAdapter;
}

function runtimeRegistry(adapter: RuntimeAdapter): RuntimeRegistry {
  return {
    register: vi.fn(),
    get: vi.fn(() => adapter),
    list: vi.fn(() => [adapter]),
    detectAvailable: vi.fn()
  };
}

function worktreeManager(): WorktreeManager {
  return {
    allocate: vi.fn(async () => ({
      path: "C:/andromeda/worktrees/legacy",
      branch: "andromeda/mission-1"
    })),
    release: vi.fn(),
    list: vi.fn(async () => [])
  };
}

function projectPathResolver(): ProjectPathResolver {
  return {
    resolveProjectPath: vi.fn(async () => ({
      projectId: "star-1",
      projectName: "Star 1",
      absolutePath: "C:/projects/star-1"
    }))
  };
}

async function createMigratedMission(): Promise<{
  readonly service: ExecutionRunService;
  readonly runId: string;
  readonly nodeId: string;
}> {
  const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
  const created = await service.create({ run: runInput, nodes: [nodeInput] });
  const node = created.nodes[0];
  if (node === undefined) {
    throw new Error("missing migrated execution node");
  }
  return { service, runId: created.run.id, nodeId: node.id };
}

function requireExecutionNode(
  state: Awaited<ReturnType<ExecutionRunService["get"]>>,
  nodeId: string
) {
  const node = state?.nodes.find((entry) => entry.id === nodeId);
  if (node === undefined) {
    throw new Error(`missing execution node ${nodeId}`);
  }
  return node;
}

async function collectAudit(auditLog: InMemoryMissionAuditLog): Promise<MissionAuditEntry[]> {
  const entries: MissionAuditEntry[] = [];
  for await (const entry of auditLog.query({})) {
    entries.push(entry);
  }
  return entries;
}

describe("MissionIpc ExecutionRun compatibility facade", () => {
  beforeEach(() => {
    handlers.clear();
    handleMock.mockClear();
    openPathMock.mockClear();
  });

  it("adds execution run correlation to mission create audit when a migration exists", async () => {
    const { service, runId, nodeId } = await createMigratedMission();
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new MissionIpc({
      missionStore: new TestMissionStore(),
      runtimeRegistry: runtimeRegistry(makeAdapter()),
      worktreeManager: worktreeManager(),
      projectPathResolver: projectPathResolver(),
      auditLog,
      executionRunService: service,
      now: () => "2026-04-28T10:00:00.000Z",
      idFactory: () => "audit-create"
    });
    ipc.register();
    const create = handlers.get(missionIpcChannels.create);
    expect(create).toBeDefined();
    if (create === undefined) return;

    await create({}, {
      targetStarId: "star-1",
      prompt: "Do work",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write"
    });

    const entries = await collectAudit(auditLog);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actionKind: "mission.created",
      missionId: "mission-1",
      correlation: {
        executionRunId: runId,
        executionNodeId: nodeId
      },
      payload: {
        executionRunId: runId,
        executionNodeId: nodeId,
        executionRunKind: "single"
      }
    });
  });

  it("delegates migrated mission start, follow-up, and complete without consuming the stream twice", async () => {
    const { service, runId, nodeId } = await createMigratedMission();
    const auditLog = new InMemoryMissionAuditLog();
    const adapter = makeAdapter();
    const driver = new RecordingExecutionSessionDriver(service);
    const missionStore = new TestMissionStore(makeMission());
    const ipc = new MissionIpc({
      missionStore,
      runtimeRegistry: runtimeRegistry(adapter),
      worktreeManager: worktreeManager(),
      projectPathResolver: projectPathResolver(),
      auditLog,
      executionRunService: service,
      executionSessionDriver: driver,
      now: () => "2026-04-28T10:00:00.000Z",
      idFactory: vi.fn()
        .mockReturnValueOnce("audit-planned")
        .mockReturnValueOnce("audit-running")
        .mockReturnValueOnce("audit-spawn")
        .mockReturnValueOnce("audit-follow-transition")
        .mockReturnValueOnce("audit-follow-sent")
        .mockReturnValueOnce("audit-stop")
        .mockReturnValueOnce("audit-complete")
    });
    ipc.register();
    const start = handlers.get(missionIpcChannels.start);
    const followUp = handlers.get(missionIpcChannels.followUp);
    const complete = handlers.get(missionIpcChannels.complete);
    expect(start).toBeDefined();
    expect(followUp).toBeDefined();
    expect(complete).toBeDefined();
    if (start === undefined || followUp === undefined || complete === undefined) return;

    const started = await start({}, { missionId: "mission-1" });

    expect(started).toMatchObject({
      ok: true,
      channel: missionIpcChannels.start,
      data: {
        worker: { id: "worker-driver" },
        worktreePath: "C:/andromeda/worktrees/mission-1"
      }
    });
    expect(driver.starts).toEqual([{ executionRunId: runId, executionNodeId: nodeId }]);
    expect(adapter.spawn).not.toHaveBeenCalled();
    expect(adapter.streamEvents).not.toHaveBeenCalled();

    await service.recordNodeSessionStatus(runId, nodeId, "awaiting");
    await missionStore.transition("mission-1", "awaiting");
    const followed = await followUp({}, { missionId: "mission-1", prompt: "  next turn  " });

    expect(followed).toMatchObject({
      ok: true,
      channel: missionIpcChannels.followUp
    });
    expect(driver.followUps).toEqual([
      { executionRunId: runId, executionNodeId: nodeId, prompt: "next turn" }
    ]);
    expect(adapter.sendPrompt).not.toHaveBeenCalled();

    const completed = await complete({}, { missionId: "mission-1" });

    expect(completed).toMatchObject({
      ok: true,
      channel: missionIpcChannels.complete,
      data: { mission: { status: "complete" } }
    });
    expect(driver.completions).toEqual([{ executionRunId: runId, executionNodeId: nodeId }]);
    expect(adapter.stop).not.toHaveBeenCalled();

    const entries = await collectAudit(auditLog);
    expect(entries.map((entry) => entry.actionKind)).toEqual([
      "mission.transition",
      "mission.transition",
      "worker.spawned",
      "mission.followUp.transition",
      "mission.followUp.sent",
      "worker.stopped",
      "mission.complete"
    ]);
    expect(entries.every((entry) => entry.correlation?.executionRunId === runId)).toBe(true);
    expect(entries.every((entry) => entry.correlation?.executionNodeId === nodeId)).toBe(true);
    expect(entries.every((entry) => entry.payload["executionRunId"] === runId)).toBe(true);
    expect(entries.every((entry) => entry.payload["executionNodeId"] === nodeId)).toBe(true);
  });
});
