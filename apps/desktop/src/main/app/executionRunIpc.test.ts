import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ExecutionRunService,
  InMemoryExecutionRunStore,
  InMemoryMissionAuditLog,
  type GitInitializer,
  type InitializeAsGitRepositoryInput,
  type InitializeAsGitRepositoryResult,
  type PreviewGitInitInput,
  type PreviewGitInitResult,
  type AbortExecutionNodeSessionCommand,
  type AbortExecutionRunSessionCommand,
  type CompleteExecutionNodeSessionCommand,
  type ExecutionRunWithNodes,
  type FollowUpExecutionNodeSessionCommand,
  type StartedExecutionNodeSession,
  type StartExecutionNodeSessionCommand,
  type WorktreeManager,
  type WorktreeMerger
} from "@andromeda/runtime";
import { executionRunNodeWorktreeKey } from "@andromeda/runtime";
import type { ProjectScanner, ScannerOptions } from "@andromeda/catalog";
import type { CatalogListOptions, CatalogRepository } from "@andromeda/shared/db";
import type {
  ExecutionRunCreateInput,
  ExecutionRunKind,
  MissionAuditEntry,
  ProjectCatalogEntry,
  ProjectLifecycleState
} from "@andromeda/shared/domain/types";
import {
  EXECUTION_RUN_EVENT_CHANNEL,
  executionRunIpcChannels
} from "@andromeda/shared/ipc/executionRunChannels";

const { getAllWindowsMock, handleMock, handlers, openPathMock, sendMock } = vi.hoisted(() => {
  const registeredHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const send = vi.fn();
  return {
    getAllWindowsMock: vi.fn(() => [{ webContents: { send } }]),
    handlers: registeredHandlers,
    handleMock: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
    openPathMock: vi.fn(async () => ""),
    sendMock: send
  };
});

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: getAllWindowsMock
  },
  ipcMain: {
    handle: handleMock
  },
  shell: {
    openPath: openPathMock
  }
}));

import { ExecutionRunIpc } from "./executionRunIpc";

const runInput = {
  kind: "single" as const,
  title: "Execution IPC",
  target: { kind: "project" as const, starId: "star-1" },
  topology: {
    kind: "single" as const,
    rootNodeIds: [],
    waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
  }
};

const nodeInputBase = {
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

const tempRoots: string[] = [];

class RecordingExecutionSessionDriver {
  public readonly starts: StartExecutionNodeSessionCommand[] = [];
  public readonly followUps: FollowUpExecutionNodeSessionCommand[] = [];
  public readonly completions: CompleteExecutionNodeSessionCommand[] = [];
  public readonly abortNodes: AbortExecutionNodeSessionCommand[] = [];
  public readonly abortRuns: AbortExecutionRunSessionCommand[] = [];

  public constructor(private readonly service: ExecutionRunService) {}

  public async startNode(
    command: StartExecutionNodeSessionCommand
  ): Promise<StartedExecutionNodeSession> {
    this.starts.push(command);
    const state = await this.service.startNode(
      command.executionRunId,
      command.executionNodeId
    );
    return {
      state,
      node: requireNode(state, command.executionNodeId),
      workerId: "worker-driver",
      streamResult: Promise.resolve({
        finalStatus: "awaiting",
        sawBlocker: false,
        sawTurnEnd: true,
        sawSessionClosed: false
      })
    };
  }

  public async followUpNode(
    command: FollowUpExecutionNodeSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    this.followUps.push(command);
    await this.service.recordNodeSessionStatus(
      command.executionRunId,
      command.executionNodeId,
      "awaiting"
    );
    return this.service.followUpNode(command.executionRunId, command.executionNodeId);
  }

  public async completeNode(
    command: CompleteExecutionNodeSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    this.completions.push(command);
    return this.service.completeNode(command.executionRunId, command.executionNodeId);
  }

  public async abortNode(
    command: AbortExecutionNodeSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    this.abortNodes.push(command);
    return this.service.abortNode(command.executionRunId, command.executionNodeId);
  }

  public async abortRun(
    command: AbortExecutionRunSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    this.abortRuns.push(command);
    return this.service.abortRun(command.executionRunId);
  }
}

function makeRunInput(
  overrides: Partial<ExecutionRunCreateInput> = {}
): ExecutionRunCreateInput {
  const kind: ExecutionRunKind = overrides.kind ?? "single";
  return {
    kind,
    title: overrides.title ?? "Execution IPC",
    target: overrides.target ?? { kind: "project", starId: "star-1" },
    topology: overrides.topology ?? {
      kind,
      rootNodeIds: [],
      waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
    },
    ...(overrides.legacyMissionId !== undefined
      ? { legacyMissionId: overrides.legacyMissionId }
      : {}),
    ...(overrides.legacyFleetRunId !== undefined
      ? { legacyFleetRunId: overrides.legacyFleetRunId }
      : {})
  };
}

function makeCatalogEntry(
  overrides: Partial<ProjectCatalogEntry> = {}
): ProjectCatalogEntry {
  return {
    id: overrides.id ?? "proj-nova",
    name: overrides.name ?? "nova",
    absolutePath: overrides.absolutePath ?? "C:/tmp/nova",
    stack: overrides.stack ?? {
      languages: ["TypeScript"],
      frameworks: [],
      packageManagers: ["npm"],
      runtimes: ["node"]
    },
    gitState: overrides.gitState ?? {
      branch: null,
      remoteUrl: null,
      hasUncommittedChanges: false,
      aheadBy: 0,
      behindBy: 0
    },
    metrics: overrides.metrics ?? {
      linesOfCode: 0,
      fileCount: 0,
      lastScannedAt: "2026-04-28T10:00:00.000Z",
      linesByLanguage: {}
    },
    readmeSummary: overrides.readmeSummary ?? null,
    devActions: overrides.devActions ?? [],
    localUrls: overrides.localUrls ?? [],
    lifecycle: overrides.lifecycle ?? "dormant"
  };
}

class MemoryCatalogRepository implements CatalogRepository {
  public readonly entries = new Map<string, ProjectCatalogEntry>();

  public async upsert(entry: ProjectCatalogEntry): Promise<void> {
    const existing = this.entries.get(entry.id);
    this.entries.set(entry.id, {
      ...entry,
      lifecycle: existing?.lifecycle ?? entry.lifecycle
    });
  }

  public async getById(projectId: string): Promise<ProjectCatalogEntry | null> {
    return this.entries.get(projectId) ?? null;
  }

  public async getByPath(absolutePath: string): Promise<ProjectCatalogEntry | null> {
    for (const entry of this.entries.values()) {
      if (entry.absolutePath === absolutePath) {
        return entry;
      }
    }
    return null;
  }

  public async list(options?: CatalogListOptions): Promise<readonly ProjectCatalogEntry[]> {
    const entries = [...this.entries.values()];
    return options?.lifecycle === undefined
      ? entries
      : entries.filter((entry) => entry.lifecycle === options.lifecycle);
  }

  public async delete(projectId: string): Promise<void> {
    this.entries.delete(projectId);
  }

  public async setLifecycle(
    projectId: string,
    lifecycle: ProjectLifecycleState
  ): Promise<void> {
    const entry = this.entries.get(projectId);
    if (entry !== undefined) {
      this.entries.set(projectId, { ...entry, lifecycle });
    }
  }
}

class SingleProjectScanner implements ProjectScanner {
  public readonly roots: string[] = [];

  public constructor(private readonly entryFactory: (root: string) => ProjectCatalogEntry) {}

  public async scan(
    root: string,
    _options?: ScannerOptions
  ): Promise<readonly ProjectCatalogEntry[]> {
    this.roots.push(root);
    return [this.entryFactory(root)];
  }
}

class RecordingGitInitializer implements GitInitializer {
  public readonly previews: {
    readonly projectPath: string;
    readonly gitignoreContent: string;
  }[] = [];
  public readonly initializations: {
    readonly projectPath: string;
    readonly gitignoreContent: string;
    readonly commitMessage: string;
    readonly authorName?: string;
    readonly authorEmail?: string;
  }[] = [];

  public async previewGitInit(input: PreviewGitInitInput): Promise<PreviewGitInitResult> {
    this.previews.push(input);
    return { filesToCommit: [], totalBytes: 0, truncated: false };
  }

  public async initializeAsGitRepository(
    input: InitializeAsGitRepositoryInput
  ): Promise<InitializeAsGitRepositoryResult> {
    this.initializations.push(input);
    return { initialCommitSha: "abcdef1234567890" };
  }
}

class RecordingFleetCompiler {
  public readonly compiles: { readonly prose: string; readonly model?: string }[] = [];

  public async compile(input: { readonly prose: string; readonly model?: string }) {
    this.compiles.push(input);
    return {
      ok: true as const,
      specMarkdown: fleetSpecMarkdown(),
      specPath: "C:/tmp/compiled-fleet.md",
      promptVersion: "test-prompt-v1",
      lanes: [
        {
          id: "A",
          title: "Lane A - Foundation",
          dependsOn: [],
          softDeps: [],
          ownedPaths: ["packages/runtime"],
          agentBrief: "Build the foundation.",
          rawScope: "Runtime scope",
          sourceLine: 1
        }
      ]
    };
  }
}

function auditEntry(overrides: {
  readonly id: string;
  readonly executionRunId?: string;
  readonly executionNodeId?: string;
  readonly missionId?: string | null;
  readonly occurredAt?: string;
}): MissionAuditEntry {
  return {
    id: overrides.id,
    kind: "telemetry",
    occurredAt: overrides.occurredAt ?? "2026-04-28T10:00:00.000Z",
    projectId: "star-1",
    missionId: overrides.missionId === undefined ? "mission-1" : overrides.missionId,
    workerId: "worker-1",
    ...(overrides.executionRunId !== undefined
      ? {
          correlation: {
            traceId: `trace-${overrides.id}`,
            executionRunId: overrides.executionRunId,
            ...(overrides.executionNodeId !== undefined
              ? { executionNodeId: overrides.executionNodeId }
              : {})
          }
        }
      : {}),
    payload: { ok: true },
    actor: { kind: "worker", id: "worker-1" },
    actionKind: "runtime.telemetry"
  };
}

function fleetSpecMarkdown(): string {
  return [
    "## Lane A - Foundation",
    "### File boundary",
    "Allowed:",
    "- `packages/runtime`",
    "### Dependencies",
    "None.",
    "### Scope",
    "Runtime scope",
    "### Agent brief",
    "> Build the foundation."
  ].join("\n");
}

function requireNode(state: ExecutionRunWithNodes, nodeId: string) {
  const node = state.nodes.find((entry) => entry.id === nodeId);
  if (node === undefined) {
    throw new Error(`missing test node ${nodeId}`);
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

function makeWorktreeMerger(): WorktreeMerger {
  return {
    summarizeDiff: vi.fn(async (missionId: string) => ({
      missionId,
      projectRepoPath: "C:/projects/star-1",
      projectBranch: "main",
      missionBranch: `andromeda/${missionId}`,
      baseCommitSha: "base-sha",
      headCommitSha: "head-sha",
      insertions: 12,
      deletions: 3,
      changedFiles: [{ path: "src/app.ts", change: "modified" as const }],
      pendingWorktreeFiles: [{ path: "src/new.ts", change: "added" as const }],
      projectHasUncommittedChanges: false,
      worktreeHasUncommittedChanges: true
    })),
    mergeIntoProject: vi.fn(async (missionId: string) => ({
      missionId,
      projectRepoPath: "C:/projects/star-1",
      projectBranch: "main",
      missionBranch: `andromeda/${missionId}`,
      mergedCommitSha: "merge-sha",
      removedWorktree: true
    })),
    discard: vi.fn(async (missionId: string) => ({
      missionId,
      projectRepoPath: "C:/projects/star-1",
      missionBranch: `andromeda/${missionId}`,
      removedWorktree: true,
      removedBranch: true
    }))
  };
}

class FakeWorktreeManager implements WorktreeManager, WorktreeMerger {
  public readonly allocations: string[] = [];
  public readonly releases: string[] = [];
  public readonly summarizeDiff = vi.fn(async (worktreeKey: string) => ({
    missionId: worktreeKey,
    projectRepoPath: "C:/projects/star-1",
    projectBranch: "main",
    missionBranch: `andromeda/mission/${worktreeKey}`,
    baseCommitSha: "base-sha",
    headCommitSha: "head-sha",
    insertions: 12,
    deletions: 3,
    changedFiles: [{ path: "src/app.ts", change: "modified" as const }],
    pendingWorktreeFiles: [],
    projectHasUncommittedChanges: false,
    worktreeHasUncommittedChanges: false
  }));
  public readonly mergeIntoProject = vi.fn(async (worktreeKey: string) => ({
    missionId: worktreeKey,
    projectRepoPath: "C:/projects/star-1",
    projectBranch: "main",
    missionBranch: `andromeda/mission/${worktreeKey}`,
    mergedCommitSha: "merge-sha",
    removedWorktree: true
  }));
  public readonly discard = vi.fn(async (worktreeKey: string) => ({
    missionId: worktreeKey,
    projectRepoPath: "C:/projects/star-1",
    missionBranch: `andromeda/mission/${worktreeKey}`,
    removedWorktree: true,
    removedBranch: true
  }));

  public async allocate(missionId: string) {
    this.allocations.push(missionId);
    return {
      path: `C:/worktrees/${missionId}`,
      branch: `andromeda/mission/${missionId}`
    };
  }

  public async release(missionId: string): Promise<void> {
    this.releases.push(missionId);
  }

  public async list() {
    return this.allocations.map((missionId) => ({
      missionId,
      path: `C:/worktrees/${missionId}`
    }));
  }
}

describe("ExecutionRunIpc", () => {
  beforeEach(() => {
    handlers.clear();
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    handleMock.mockClear();
    openPathMock.mockClear();
    sendMock.mockClear();
  });

  afterEach(async () => {
    const roots = tempRoots.splice(0, tempRoots.length);
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  });

  it("registers command handlers and starts nodes through the service", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new ExecutionRunIpc({ executionRunService: service, auditLog });
    ipc.register();

    const createRun = handlers.get(executionRunIpcChannels.createRun);
    const createNode = handlers.get(executionRunIpcChannels.createNode);
    const startNode = handlers.get(executionRunIpcChannels.startNode);
    expect(createRun).toBeDefined();
    expect(createNode).toBeDefined();
    expect(startNode).toBeDefined();
    if (createRun === undefined || createNode === undefined || startNode === undefined) return;

    const created = await createRun({}, { input: runInput });
    expect(created).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.createRun
    });
    const runId = (created as { data: { run: { id: string } } }).data.run.id;

    const nodeResponse = await createNode({}, {
      input: {
        ...nodeInputBase,
        executionRunId: runId
      }
    });
    const nodeId = (nodeResponse as { data: { node: { id: string } } }).data.node.id;

    const started = await startNode({}, { executionRunId: runId, executionNodeId: nodeId });

    expect(started).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.startNode,
      data: {
        run: { status: "running" },
        node: { status: "running" }
      }
    });
  });

  it("emits run and node event payloads after create mutations", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new ExecutionRunIpc({ executionRunService: service, auditLog });
    ipc.register();

    const createRun = handlers.get(executionRunIpcChannels.createRun);
    const createNode = handlers.get(executionRunIpcChannels.createNode);
    expect(createRun).toBeDefined();
    expect(createNode).toBeDefined();
    if (createRun === undefined || createNode === undefined) return;

    const created = await createRun({}, { input: runInput });
    const run = (created as { data: ExecutionRunWithNodes }).data.run;

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenNthCalledWith(
      1,
      EXECUTION_RUN_EVENT_CHANNEL,
      expect.objectContaining({
        type: "run.changed",
        executionRunId: run.id,
        run: expect.objectContaining({ id: run.id, status: "draft" })
      })
    );
    expect((sendMock.mock.calls[0]?.[1] as { previousStatus?: unknown }).previousStatus)
      .toBeUndefined();

    const nodeResponse = await createNode({}, {
      input: {
        ...nodeInputBase,
        executionRunId: run.id
      }
    });
    const node = (nodeResponse as { data: { node: { id: string } } }).data.node;

    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock).toHaveBeenNthCalledWith(
      2,
      EXECUTION_RUN_EVENT_CHANNEL,
      expect.objectContaining({
        type: "node.changed",
        executionRunId: run.id,
        executionNodeId: node.id,
        run: expect.objectContaining({ id: run.id }),
        node: expect.objectContaining({ id: node.id, status: "draft" })
      })
    );
  });

  it("creates native single runs through the planner-backed IPC helper", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const idFactory = vi.fn().mockReturnValueOnce("audit-create").mockReturnValueOnce("trace-create");
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      idFactory,
      now: () => "2026-04-28T10:00:00.000Z"
    });
    ipc.register();

    const createSingleRun = handlers.get(executionRunIpcChannels.createSingleRun);
    expect(createSingleRun).toBeDefined();
    if (createSingleRun === undefined) return;

    const response = await createSingleRun(
      {},
      {
        title: "Native single IPC",
        target: { kind: "project", starId: "star-1" },
        prompt: "Execute one native node.",
        nodeId: "native-root",
        role: "reviewer"
      }
    );

    expect(response).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.createSingleRun,
      data: {
        run: {
          kind: "single",
          title: "Native single IPC",
          topology: {
            kind: "single",
            rootNodeIds: ["native-root"],
            waves: [{ index: 0, nodeIds: ["native-root"], dependsOnWaveIndexes: [] }]
          }
        },
        nodes: [
          {
            kind: "mission",
            targetStarId: "star-1",
            prompt: "Execute one native node.",
            role: "reviewer",
            runtime: "andromeda-agent",
            sandboxMode: "workspace-write",
            waveIndex: 0,
            laneId: null,
            dependsOnNodeIds: []
          }
        ]
      }
    });
    const state = (response as { data: ExecutionRunWithNodes }).data;

    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock).toHaveBeenNthCalledWith(
      1,
      EXECUTION_RUN_EVENT_CHANNEL,
      expect.objectContaining({
        type: "run.changed",
        executionRunId: state.run.id,
        run: expect.objectContaining({ id: state.run.id, kind: "single" })
      })
    );
    expect(sendMock).toHaveBeenNthCalledWith(
      2,
      EXECUTION_RUN_EVENT_CHANNEL,
      expect.objectContaining({
        type: "node.changed",
        executionRunId: state.run.id,
        executionNodeId: state.nodes[0]?.id,
        node: expect.objectContaining({ id: state.nodes[0]?.id, kind: "mission" })
      })
    );
    expect(await collectAudit(auditLog)).toEqual([
      expect.objectContaining({
        id: "audit-create",
        kind: "telemetry",
        occurredAt: "2026-04-28T10:00:00.000Z",
        projectId: "star-1",
        missionId: null,
        actionKind: "executionRun.created",
        correlation: expect.objectContaining({
          traceId: "trace-create",
          executionRunId: state.run.id,
          actionKind: "executionRun.created"
        }),
        payload: expect.objectContaining({
          executionRunId: state.run.id,
          executionRunKind: "single",
          nodeIds: [state.nodes[0]?.id]
        })
      })
    ]);
  });

  it("provisions new project targets before creating native single runs", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "andromeda-new-project-"));
    tempRoots.push(tempRoot);
    const repoLocation = path.join(tempRoot, "projects");
    await mkdir(repoLocation);
    const projectPath = path.join(repoLocation, "nova");
    const catalogRepository = new MemoryCatalogRepository();
    const scanner = new SingleProjectScanner(() =>
      makeCatalogEntry({
        id: "proj-nova",
        name: "nova",
        absolutePath: projectPath
      })
    );
    const gitInitializer = new RecordingGitInitializer();
    const persistDatabase = vi.fn();
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      catalogRepository,
      projectScanner: scanner,
      gitInitializer,
      persistDatabase
    });
    ipc.register();

    const createSingleRun = handlers.get(executionRunIpcChannels.createSingleRun);
    expect(createSingleRun).toBeDefined();
    if (createSingleRun === undefined) return;

    const response = await createSingleRun(
      {},
      {
        title: "Start nova",
        target: { kind: "newProject", name: "nova", repoLocation },
        prompt: "Build the initial app."
      }
    );

    expect(response).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.createSingleRun,
      data: {
        run: {
          kind: "single",
          target: { kind: "project", starId: "proj-nova" }
        },
        nodes: [
          {
            targetStarId: "proj-nova",
            prompt: "Build the initial app."
          }
        ]
      }
    });
    expect(catalogRepository.entries.get("proj-nova")).toMatchObject({
      id: "proj-nova",
      lifecycle: "selected",
      absolutePath: projectPath
    });
    expect(gitInitializer.initializations).toHaveLength(1);
    expect(gitInitializer.initializations[0]).toMatchObject({
      projectPath,
      commitMessage: "Andromeda baseline (auto-init)",
      authorName: "Andromeda",
      authorEmail: "andromeda@local"
    });
    expect(gitInitializer.initializations[0]?.gitignoreContent).toContain("TypeScript / Node");
    expect(scanner.roots).toEqual([repoLocation, repoLocation]);
    expect(persistDatabase).toHaveBeenCalledTimes(2);
  });

  it("provisions new project targets before creating native fleet runs", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "andromeda-new-fleet-project-"));
    tempRoots.push(tempRoot);
    const repoLocation = path.join(tempRoot, "projects");
    await mkdir(repoLocation);
    const projectPath = path.join(repoLocation, "nova-fleet");
    const catalogRepository = new MemoryCatalogRepository();
    const scanner = new SingleProjectScanner(() =>
      makeCatalogEntry({
        id: "proj-nova-fleet",
        name: "nova-fleet",
        absolutePath: projectPath
      })
    );
    const gitInitializer = new RecordingGitInitializer();
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      catalogRepository,
      projectScanner: scanner,
      gitInitializer
    });
    ipc.register();

    const createFleetRunFromPlan = handlers.get(
      executionRunIpcChannels.createFleetRunFromPlan
    );
    expect(createFleetRunFromPlan).toBeDefined();
    if (createFleetRunFromPlan === undefined) return;

    const response = await createFleetRunFromPlan(
      {},
      {
        title: "Start nova fleet",
        target: { kind: "newProject", name: "nova-fleet", repoLocation },
        plan: {
          specPath: "C:/tmp/native-fleet.md",
          lanes: [
            {
              id: "A",
              title: "Foundation",
              dependsOn: [],
              softDeps: [],
              ownedPaths: ["packages/runtime"],
              agentBrief: "Build the foundation.",
              rawScope: "Runtime scope",
              sourceLine: 1
            }
          ],
          waves: [{ index: 0, laneIds: ["A"] }]
        }
      }
    );

    expect(response).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.createFleetRunFromPlan,
      data: {
        run: {
          kind: "fleet",
          target: { kind: "project", starId: "proj-nova-fleet" }
        },
        nodes: [
          {
            kind: "fleet-lane",
            targetStarId: "proj-nova-fleet",
            laneId: "A"
          }
        ]
      }
    });
    expect(gitInitializer.initializations).toHaveLength(1);
    expect(catalogRepository.entries.get("proj-nova-fleet")).toMatchObject({
      lifecycle: "selected",
      absolutePath: projectPath
    });
  });

  it("exposes git init preview and initialize through ExecutionRun IPC", async () => {
    const catalogRepository = new MemoryCatalogRepository();
    catalogRepository.entries.set(
      "star-1",
      makeCatalogEntry({
        id: "star-1",
        absolutePath: "C:/projects/star-1"
      })
    );
    const gitInitializer = new RecordingGitInitializer();
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      catalogRepository,
      gitInitializer
    });
    ipc.register();

    const previewGitInit = handlers.get(executionRunIpcChannels.previewGitInit);
    const initializeGit = handlers.get(executionRunIpcChannels.initializeGit);
    expect(previewGitInit).toBeDefined();
    expect(initializeGit).toBeDefined();
    if (previewGitInit === undefined || initializeGit === undefined) return;

    await expect(
      previewGitInit({}, { projectId: "star-1", gitignoreContent: "", maxFiles: 20 })
    ).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.previewGitInit,
      data: {
        projectId: "star-1",
        absolutePath: "C:/projects/star-1",
        suggestedGitignore: expect.stringContaining("TypeScript / Node")
      }
    });
    await expect(
      initializeGit(
        {},
        {
          projectId: "star-1",
          gitignoreContent: "node_modules/",
          commitMessage: "Initial commit"
        }
      )
    ).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.initializeGit,
      data: {
        projectId: "star-1",
        absolutePath: "C:/projects/star-1",
        initialCommitSha: "abcdef1234567890"
      }
    });
    expect(gitInitializer.previews[0]).toMatchObject({
      projectPath: "C:/projects/star-1",
      maxFiles: 20
    });
    expect(gitInitializer.initializations[0]).toMatchObject({
      projectPath: "C:/projects/star-1",
      gitignoreContent: "node_modules/",
      commitMessage: "Initial commit"
    });
  });

  it("exposes fleet compile and parse through ExecutionRun IPC", async () => {
    const fleetCompiler = new RecordingFleetCompiler();
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      fleetCompiler
    });
    ipc.register();

    const compileFleetPlan = handlers.get(executionRunIpcChannels.compileFleetPlan);
    const parseFleetPlan = handlers.get(executionRunIpcChannels.parseFleetPlan);
    expect(compileFleetPlan).toBeDefined();
    expect(parseFleetPlan).toBeDefined();
    if (compileFleetPlan === undefined || parseFleetPlan === undefined) return;

    await expect(
      compileFleetPlan({}, { prose: "Build the foundation.", model: "test-model" })
    ).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.compileFleetPlan,
      data: {
        ok: true,
        specPath: "C:/tmp/compiled-fleet.md",
        lanesPreview: [{ id: "A", ownedPaths: ["packages/runtime"] }]
      }
    });
    expect(fleetCompiler.compiles).toEqual([
      { prose: "Build the foundation.", model: "test-model" }
    ]);

    await expect(
      parseFleetPlan({}, { specMarkdown: fleetSpecMarkdown() })
    ).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.parseFleetPlan,
      data: {
        ok: true,
        lanesPreview: [{ id: "A", ownedPaths: ["packages/runtime"] }]
      }
    });
  });

  it("creates native fleet runs from deploy plans through the IPC helper", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const ipc = new ExecutionRunIpc({ executionRunService: service, auditLog });
    ipc.register();

    const createFleetRunFromPlan = handlers.get(
      executionRunIpcChannels.createFleetRunFromPlan
    );
    expect(createFleetRunFromPlan).toBeDefined();
    if (createFleetRunFromPlan === undefined) return;

    const response = await createFleetRunFromPlan(
      {},
      {
        title: "Native fleet IPC",
        target: { kind: "project", starId: "star-1" },
        plan: {
          specPath: "C:/tmp/native-fleet.md",
          lanes: [
            {
              id: "A",
              title: "Foundation",
              dependsOn: [],
              softDeps: [],
              ownedPaths: ["packages/runtime/src/runs/foundation.ts"],
              agentBrief: "Build the foundation.",
              rawScope: "Create the first layer.",
              sourceLine: 1
            },
            {
              id: "B",
              title: "Tests",
              dependsOn: ["A"],
              softDeps: [],
              ownedPaths: ["packages/runtime/src/runs/foundation.test.ts"],
              agentBrief: "Test the foundation.",
              rawScope: "Cover the first layer.",
              sourceLine: 12
            }
          ],
          waves: [
            { index: 0, laneIds: ["A"] },
            { index: 1, laneIds: ["B"] }
          ]
        },
        worktreePathsByLaneId: {
          B: "C:/tmp/worktrees/fleet-b"
        }
      }
    );

    expect(response).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.createFleetRunFromPlan,
      data: {
        run: {
          kind: "fleet",
          title: "Native fleet IPC",
          topology: {
            kind: "fleet",
            rootNodeIds: ["A"],
            waves: [
              { index: 0, nodeIds: ["A"], dependsOnWaveIndexes: [] },
              { index: 1, nodeIds: ["B"], dependsOnWaveIndexes: [0] }
            ]
          }
        },
        nodes: [
          expect.objectContaining({
            kind: "fleet-lane",
            laneId: "A",
            waveIndex: 0,
            dependsOnNodeIds: []
          }),
          expect.objectContaining({
            kind: "fleet-lane",
            laneId: "B",
            waveIndex: 1,
            dependsOnNodeIds: ["A"],
            worktreePath: "C:/tmp/worktrees/fleet-b"
          })
        ]
      }
    });
    const state = (response as { data: ExecutionRunWithNodes }).data;

    expect(state.nodes).toHaveLength(2);
    expect(state.nodes.map((node) => node.laneId)).toEqual(["A", "B"]);
    expect(state.nodes.find((node) => node.laneId === "B")?.prompt).toContain(
      "Test the foundation."
    );
    expect(sendMock).toHaveBeenCalledTimes(3);
    expect(sendMock).toHaveBeenNthCalledWith(
      1,
      EXECUTION_RUN_EVENT_CHANNEL,
      expect.objectContaining({
        type: "run.changed",
        executionRunId: state.run.id,
        run: expect.objectContaining({ id: state.run.id, kind: "fleet" })
      })
    );
    expect(sendMock.mock.calls.slice(1).map((call) => call[1])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "node.changed",
          executionRunId: state.run.id,
          node: expect.objectContaining({ laneId: "A" })
        }),
        expect.objectContaining({
          type: "node.changed",
          executionRunId: state.run.id,
          node: expect.objectContaining({ laneId: "B" })
        })
      ])
    );
  });

  it("emits run and node transition payloads after node commands", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const created = await service.create({ run: runInput, nodes: [nodeInputBase] });
    const node = created.nodes[0];
    expect(node).toBeDefined();
    if (node === undefined) return;

    const ipc = new ExecutionRunIpc({ executionRunService: service, auditLog });
    ipc.register();
    sendMock.mockClear();
    const startNode = handlers.get(executionRunIpcChannels.startNode);
    expect(startNode).toBeDefined();
    if (startNode === undefined) return;

    await startNode({}, { executionRunId: created.run.id, executionNodeId: node.id });

    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock).toHaveBeenNthCalledWith(
      1,
      EXECUTION_RUN_EVENT_CHANNEL,
      expect.objectContaining({
        type: "run.changed",
        executionRunId: created.run.id,
        previousStatus: "draft",
        run: expect.objectContaining({ id: created.run.id, status: "running" })
      })
    );
    expect(sendMock).toHaveBeenNthCalledWith(
      2,
      EXECUTION_RUN_EVENT_CHANNEL,
      expect.objectContaining({
        type: "node.changed",
        executionRunId: created.run.id,
        executionNodeId: node.id,
        previousStatus: "draft",
        node: expect.objectContaining({ id: node.id, status: "running" })
      })
    );
  });

  it("routes live node session commands through the injected execution session driver", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const created = await service.create({ run: runInput, nodes: [nodeInputBase] });
    const node = created.nodes[0];
    expect(node).toBeDefined();
    if (node === undefined) return;

    const driver = new RecordingExecutionSessionDriver(service);
    const worktreeManager = new FakeWorktreeManager();
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      executionSessionDriver: driver,
      worktreeManager,
      worktreeMerger: worktreeManager
    });
    ipc.register();
    const startNode = handlers.get(executionRunIpcChannels.startNode);
    const followUpNode = handlers.get(executionRunIpcChannels.followUpNode);
    const completeNode = handlers.get(executionRunIpcChannels.completeNode);
    expect(startNode).toBeDefined();
    expect(followUpNode).toBeDefined();
    expect(completeNode).toBeDefined();
    if (
      startNode === undefined ||
      followUpNode === undefined ||
      completeNode === undefined
    ) {
      return;
    }

    const command = {
      executionRunId: created.run.id,
      executionNodeId: node.id
    };
    const started = await startNode({}, command);
    const followed = await followUpNode({}, { ...command, prompt: "  next turn  " });
    const completed = await completeNode({}, command);

    expect(driver.starts).toEqual([command]);
    expect(worktreeManager.allocations).toEqual([
      executionRunNodeWorktreeKey(created.run.id, node.id)
    ]);
    expect(driver.followUps).toEqual([{ ...command, prompt: "  next turn  " }]);
    expect(driver.completions).toEqual([command]);
    expect(started).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.startNode,
      data: {
        run: { status: "running" },
        node: {
          status: "running",
          worktreePath: `C:/worktrees/${executionRunNodeWorktreeKey(created.run.id, node.id)}`
        }
      }
    });
    expect(followed).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.followUpNode,
      data: { run: { status: "running" }, node: { status: "running" } }
    });
    expect(completed).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.completeNode,
      data: { run: { status: "succeeded" }, node: { status: "succeeded" } }
    });
  });

  it("routes abort commands through the injected execution session driver", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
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
        { ...nodeInputBase, kind: "fleet-lane", laneId: "lane-a" },
        { ...nodeInputBase, kind: "fleet-lane", laneId: "lane-b" }
      ]
    });
    const [first, second] = created.nodes;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;
    await service.startNode(created.run.id, first.id);
    await service.startNode(created.run.id, second.id);

    const driver = new RecordingExecutionSessionDriver(service);
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      executionSessionDriver: driver
    });
    ipc.register();
    const abortNode = handlers.get(executionRunIpcChannels.abortNode);
    const abortRun = handlers.get(executionRunIpcChannels.abortRun);
    expect(abortNode).toBeDefined();
    expect(abortRun).toBeDefined();
    if (abortNode === undefined || abortRun === undefined) return;

    const nodeCommand = {
      executionRunId: created.run.id,
      executionNodeId: first.id
    };
    const abortedNode = await abortNode({}, nodeCommand);
    const abortedRun = await abortRun({}, { executionRunId: created.run.id });

    expect(driver.abortNodes).toEqual([nodeCommand]);
    expect(driver.abortRuns).toEqual([{ executionRunId: created.run.id }]);
    expect(abortedNode).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.abortNode,
      data: { run: { status: "running" }, node: { status: "aborted" } }
    });
    expect(abortedRun).toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.abortRun,
      data: {
        run: { status: "aborted" },
        abortedNodeIds: [second.id]
      }
    });
  });

  it("records audit evidence for abort commands", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const created = await service.create({
      run: {
        ...runInput,
        kind: "fleet",
        legacyFleetRunId: "fleet-audit",
        topology: {
          kind: "fleet",
          rootNodeIds: [],
          waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
        }
      },
      nodes: [
        {
          ...nodeInputBase,
          kind: "fleet-lane",
          laneId: "lane-a",
          waveIndex: 0,
          legacyMissionId: "mission-a"
        },
        {
          ...nodeInputBase,
          kind: "fleet-lane",
          laneId: "lane-b",
          waveIndex: 0,
          legacyMissionId: "mission-b"
        }
      ]
    });
    const [first, second] = created.nodes;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;
    await service.startNode(created.run.id, first.id);
    await service.startNode(created.run.id, second.id);
    const idFactory = vi
      .fn()
      .mockReturnValueOnce("audit-abort-node")
      .mockReturnValueOnce("trace-abort-node")
      .mockReturnValueOnce("audit-abort-run")
      .mockReturnValueOnce("trace-abort-run");
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      idFactory,
      now: () => "2026-04-28T10:30:00.000Z"
    });
    ipc.register();
    const abortNode = handlers.get(executionRunIpcChannels.abortNode);
    const abortRun = handlers.get(executionRunIpcChannels.abortRun);
    expect(abortNode).toBeDefined();
    expect(abortRun).toBeDefined();
    if (abortNode === undefined || abortRun === undefined) return;

    await abortNode({}, { executionRunId: created.run.id, executionNodeId: first.id });
    await abortRun({}, { executionRunId: created.run.id });

    expect(await collectAudit(auditLog)).toEqual([
      expect.objectContaining({
        id: "audit-abort-node",
        missionId: "mission-a",
        actionKind: "executionRun.node.aborted",
        correlation: expect.objectContaining({
          traceId: "trace-abort-node",
          executionRunId: created.run.id,
          executionNodeId: first.id,
          fleetRunId: "fleet-audit",
          laneId: "lane-a",
          waveIndex: 0,
          actionKind: "executionRun.node.aborted"
        }),
        payload: expect.objectContaining({
          executionRunId: created.run.id,
          executionNodeId: first.id,
          nodeStatus: "aborted"
        })
      }),
      expect.objectContaining({
        id: "audit-abort-run",
        missionId: null,
        actionKind: "executionRun.aborted",
        correlation: expect.objectContaining({
          traceId: "trace-abort-run",
          executionRunId: created.run.id,
          fleetRunId: "fleet-audit",
          actionKind: "executionRun.aborted"
        }),
        payload: expect.objectContaining({
          executionRunId: created.run.id,
          abortedNodeIds: [second.id]
        })
      })
    ]);
  });

  it("runs worktree commands through the ExecutionRun IPC surface", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const worktreeMerger = makeWorktreeMerger();
    const created = await service.create({
      run: {
        ...runInput,
        kind: "fleet",
        legacyFleetRunId: "fleet-worktree",
        topology: {
          kind: "fleet",
          rootNodeIds: [],
          waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
        }
      },
      nodes: [
        {
          ...nodeInputBase,
          kind: "fleet-lane",
          laneId: "lane-a",
          legacyMissionId: "mission-a",
          worktreePath: "C:/worktrees/mission-a"
        },
        {
          ...nodeInputBase,
          kind: "fleet-lane",
          laneId: "lane-b",
          legacyMissionId: "mission-b",
          worktreePath: "C:/worktrees/mission-b"
        }
      ]
    });
    const [first, second] = created.nodes;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;
    await service.startNode(created.run.id, first.id);
    await service.startNode(created.run.id, second.id);

    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      worktreeMerger,
      idFactory: vi
        .fn()
        .mockReturnValueOnce("audit-merge")
        .mockReturnValueOnce("trace-merge")
        .mockReturnValueOnce("audit-discard")
        .mockReturnValueOnce("trace-discard"),
      now: () => "2026-04-28T11:00:00.000Z"
    });
    ipc.register();
    const reveal = handlers.get(executionRunIpcChannels.revealWorktree);
    const summarize = handlers.get(executionRunIpcChannels.summarizeWorktreeDiff);
    const merge = handlers.get(executionRunIpcChannels.mergeWorktree);
    const discard = handlers.get(executionRunIpcChannels.discardWorktree);
    expect(reveal).toBeDefined();
    expect(summarize).toBeDefined();
    expect(merge).toBeDefined();
    expect(discard).toBeDefined();
    if (
      reveal === undefined ||
      summarize === undefined ||
      merge === undefined ||
      discard === undefined
    ) {
      return;
    }

    const firstCommand = { executionRunId: created.run.id, executionNodeId: first.id };
    const secondCommand = { executionRunId: created.run.id, executionNodeId: second.id };

    await expect(reveal({}, firstCommand)).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.revealWorktree,
      data: { revealedPath: "C:/worktrees/mission-a" }
    });
    expect(openPathMock).toHaveBeenCalledWith("C:/worktrees/mission-a");

    await expect(summarize({}, firstCommand)).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.summarizeWorktreeDiff,
      data: {
        legacyMissionId: "mission-a",
        insertions: 12,
        pendingWorktreeFiles: [{ path: "src/new.ts", change: "added" }]
      }
    });
    expect(worktreeMerger.summarizeDiff).toHaveBeenCalledWith("mission-a");

    await expect(merge({}, firstCommand)).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.mergeWorktree,
      data: {
        legacyMissionId: "mission-a",
        mergedCommitSha: "merge-sha",
        removedWorktree: true
      }
    });
    await expect(discard({}, secondCommand)).resolves.toMatchObject({
      ok: true,
      channel: executionRunIpcChannels.discardWorktree,
      data: {
        legacyMissionId: "mission-b",
        removedBranch: true,
        removedWorktree: true
      }
    });
    expect(worktreeMerger.mergeIntoProject).toHaveBeenCalledWith("mission-a");
    expect(worktreeMerger.discard).toHaveBeenCalledWith("mission-b");

    const state = await service.get(created.run.id);
    expect(state?.nodes.find((node) => node.id === first.id)?.status).toBe("succeeded");
    expect(state?.nodes.find((node) => node.id === second.id)?.status).toBe("aborted");
    expect((await collectAudit(auditLog)).map((entry) => entry.actionKind)).toEqual([
      "executionRun.worktree.merged",
      "executionRun.worktree.discarded"
    ]);
  });

  it("uses native ExecutionRun node identity for worktree allocation and merge commands", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    const worktreeManager = new FakeWorktreeManager();
    const created = await service.create({ run: runInput, nodes: [nodeInputBase] });
    const node = created.nodes[0];
    expect(node).toBeDefined();
    if (node === undefined) return;
    const driver = new RecordingExecutionSessionDriver(service);
    const ipc = new ExecutionRunIpc({
      executionRunService: service,
      auditLog,
      executionSessionDriver: driver,
      worktreeManager,
      worktreeMerger: worktreeManager,
      idFactory: vi
        .fn()
        .mockReturnValueOnce("audit-allocate")
        .mockReturnValueOnce("trace-allocate")
        .mockReturnValueOnce("audit-merge")
        .mockReturnValueOnce("trace-merge"),
      now: () => "2026-04-28T12:00:00.000Z"
    });
    ipc.register();
    const start = handlers.get(executionRunIpcChannels.startNode);
    const summarize = handlers.get(executionRunIpcChannels.summarizeWorktreeDiff);
    const merge = handlers.get(executionRunIpcChannels.mergeWorktree);
    expect(start).toBeDefined();
    expect(summarize).toBeDefined();
    expect(merge).toBeDefined();
    if (start === undefined || summarize === undefined || merge === undefined) return;
    const command = { executionRunId: created.run.id, executionNodeId: node.id };
    const worktreeKey = executionRunNodeWorktreeKey(created.run.id, node.id);

    await expect(start({}, command)).resolves.toMatchObject({
      ok: true,
      data: {
        node: {
          id: node.id,
          worktreePath: `C:/worktrees/${worktreeKey}`
        }
      }
    });
    expect(worktreeManager.allocations).toEqual([worktreeKey]);
    await expect(summarize({}, command)).resolves.toMatchObject({
      ok: true,
      data: {
        worktreeKey,
        projectRepoPath: "C:/projects/star-1"
      }
    });
    await expect(merge({}, command)).resolves.toMatchObject({
      ok: true,
      data: {
        worktreeKey,
        mergedCommitSha: "merge-sha"
      }
    });
    expect(worktreeManager.summarizeDiff).toHaveBeenCalledWith(worktreeKey);
    expect(worktreeManager.mergeIntoProject).toHaveBeenCalledWith(worktreeKey);
    expect((await collectAudit(auditLog)).map((entry) => entry.actionKind)).toEqual([
      "executionRun.worktree.allocated",
      "executionRun.worktree.merged"
    ]);
  });

  it("listRuns filters by kind and legacy identifiers", async () => {
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const auditLog = new InMemoryMissionAuditLog();
    await service.create({
      run: makeRunInput({
        kind: "single",
        title: "Legacy Mission Run",
        legacyMissionId: "mission-legacy"
      })
    });
    await service.create({
      run: makeRunInput({
        kind: "fleet",
        title: "Legacy Fleet Run",
        legacyFleetRunId: "fleet-legacy"
      })
    });
    await service.create({
      run: makeRunInput({
        kind: "fleet",
        title: "Other Fleet Run",
        legacyFleetRunId: "fleet-other"
      })
    });
    const ipc = new ExecutionRunIpc({ executionRunService: service, auditLog });
    ipc.register();
    const listRuns = handlers.get(executionRunIpcChannels.listRuns);
    expect(listRuns).toBeDefined();
    if (listRuns === undefined) return;

    const fleetResponse = await listRuns(
      {},
      {
        kind: "fleet",
        legacyFleetRunId: "fleet-legacy"
      }
    );
    const fleetRuns = (fleetResponse as { data: { runs: readonly { title: string }[] } }).data
      .runs;
    expect(fleetRuns.map((run) => run.title)).toEqual(["Legacy Fleet Run"]);

    const missionResponse = await listRuns({}, { legacyMissionId: "mission-legacy" });
    const missionRuns = (missionResponse as { data: { runs: readonly { title: string }[] } })
      .data.runs;
    expect(missionRuns.map((run) => run.title)).toEqual(["Legacy Mission Run"]);
  });

  it("inspectAudit filters by execution run correlation", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    const entry = auditEntry({
      id: "audit-1",
      executionRunId: "run-1",
      executionNodeId: "node-1"
    });
    await auditLog.append(entry);
    await auditLog.append(auditEntry({ id: "audit-2", executionRunId: "run-2" }));
    const ipc = new ExecutionRunIpc({
      executionRunService: new ExecutionRunService({ store: new InMemoryExecutionRunStore() }),
      auditLog
    });
    ipc.register();
    const inspect = handlers.get(executionRunIpcChannels.inspectAudit);
    expect(inspect).toBeDefined();
    if (inspect === undefined) return;

    const response = await inspect({}, { executionRunId: "run-1" });

    expect(response).toEqual({
      ok: true,
      channel: executionRunIpcChannels.inspectAudit,
      data: { entries: [entry] }
    });
  });

  it("inspectAudit filters by execution node correlation", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    const nodeEntry = auditEntry({
      id: "audit-node-1",
      executionRunId: "run-1",
      executionNodeId: "node-1"
    });
    await auditLog.append(nodeEntry);
    await auditLog.append(
      auditEntry({
        id: "audit-node-2",
        executionRunId: "run-1",
        executionNodeId: "node-2"
      })
    );
    const ipc = new ExecutionRunIpc({
      executionRunService: new ExecutionRunService({ store: new InMemoryExecutionRunStore() }),
      auditLog
    });
    ipc.register();
    const inspect = handlers.get(executionRunIpcChannels.inspectAudit);
    expect(inspect).toBeDefined();
    if (inspect === undefined) return;

    const response = await inspect(
      {},
      {
        executionRunId: "run-1",
        executionNodeId: "node-1"
      }
    );

    expect(response).toEqual({
      ok: true,
      channel: executionRunIpcChannels.inspectAudit,
      data: { entries: [nodeEntry] }
    });
  });

  it("inspectAudit includes legacy mission audit for a migrated execution node", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const state = await service.create({
      run: makeRunInput({
        kind: "fleet",
        title: "Migrated Fleet",
        legacyFleetRunId: "fleet-legacy"
      }),
      nodes: [
        { ...nodeInputBase, prompt: "Lane A", legacyMissionId: "mission-a" },
        { ...nodeInputBase, prompt: "Lane B", legacyMissionId: "mission-b" }
      ]
    });
    const node = state.nodes.find((entry) => entry.legacyMissionId === "mission-a");
    expect(node).toBeDefined();
    if (node === undefined) return;
    const legacyEntry = auditEntry({
      id: "audit-legacy-a",
      missionId: "mission-a"
    });
    await auditLog.append(legacyEntry);
    await auditLog.append(auditEntry({ id: "audit-legacy-b", missionId: "mission-b" }));
    const ipc = new ExecutionRunIpc({ executionRunService: service, auditLog });
    ipc.register();
    const inspect = handlers.get(executionRunIpcChannels.inspectAudit);
    expect(inspect).toBeDefined();
    if (inspect === undefined) return;

    const response = await inspect(
      {},
      {
        executionRunId: state.run.id,
        executionNodeId: node.id
      }
    );

    expect(response).toEqual({
      ok: true,
      channel: executionRunIpcChannels.inspectAudit,
      data: { entries: [legacyEntry] }
    });
  });
});
