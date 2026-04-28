import { randomUUID } from "node:crypto";

import { ipcMain, shell, type BrowserWindow } from "electron";

import type {
  ActiveExecutionNodeSessionSnapshot,
  ExecutionRunFilter,
  ExecutionRunService,
  StartedExecutionNodeSession,
  ExecutionSessionDriver,
  GitInitializer,
  MissionAuditLog,
  MissionStore,
  ProjectPathResolver,
  RuntimeRegistry,
  WorktreeManager,
  WorktreeMerger
} from "@andromeda/runtime";
import {
  AgentSessionService,
  agentSessionStatusToMissionStatus,
  suggestGitignore
} from "@andromeda/runtime";
import type { CatalogRepository } from "@andromeda/shared/db";
import type {
  AndromedaEvent,
  ExecutionRun,
  ExecutionRunNode,
  Mission,
  MissionAuditEntry,
  MissionStatus,
  TelemetryCorrelation,
  WorkerUnit
} from "@andromeda/shared/domain/types";
import {
  missionIpcChannels,
  type MissionCompleteRequestPayload,
  type MissionCompleteResponsePayload,
  type MissionQueryAuditRequestPayload,
  type MissionQueryAuditResponsePayload,
  type MissionCreateRequestPayload,
  type MissionCreateResponsePayload,
  type MissionFollowUpRequestPayload,
  type MissionFollowUpResponsePayload,
  type MissionInitializeGitRequestPayload,
  type MissionInitializeGitResponsePayload,
  type MissionIpcFailure,
  type MissionIpcSuccess,
  type MissionListRequestPayload,
  type MissionListResponsePayload,
  type MissionPreviewGitInitRequestPayload,
  type MissionPreviewGitInitResponsePayload,
  type MissionRevealWorktreeRequestPayload,
  type MissionRevealWorktreeResponsePayload,
  type MissionSummarizeWorktreeDiffRequestPayload,
  type MissionSummarizeWorktreeDiffResponsePayload,
  type MissionMergeWorktreeRequestPayload,
  type MissionMergeWorktreeResponsePayload,
  type MissionDiscardWorktreeRequestPayload,
  type MissionDiscardWorktreeResponsePayload,
  type MissionStartRequestPayload,
  type MissionStartResponsePayload,
  type MissionStopRequestPayload,
  type MissionStopResponsePayload,
  type MissionTransitionRequestPayload,
  type MissionTransitionResponsePayload
} from "@andromeda/shared/ipc/missionChannels";

export interface MissionIpcDependencies {
  readonly missionStore: MissionStore;
  readonly runtimeRegistry: RuntimeRegistry;
  readonly worktreeManager: WorktreeManager;
  /**
   * Optional ExecutionRun read port used while mission IPC remains a
   * compatibility facade. Delete this seam when legacy mission IPC is removed.
   */
  readonly executionRunService?: Pick<ExecutionRunService, "get" | "list">;
  /**
   * Optional live-session driver for migrated execution nodes. When present
   * and a migrated node is already worktree-backed, mission IPC delegates the
   * runtime stream to ExecutionRun instead of consuming the same stream here.
   */
  readonly executionSessionDriver?: Pick<
    ExecutionSessionDriver,
    "completeNode" | "followUpNode" | "inspectActiveSession" | "startNode"
  >;
  /**
   * Optional git initializer for the guided "init this project as git" affordance.
   * Defaults to the same instance as `worktreeManager` when it implements both
   * contracts (FilesystemWorktreeManager does), but unit tests can inject a
   * narrower fake.
   */
  readonly gitInitializer?: GitInitializer;
  /**
   * Optional worktree merger for the merge/discard/summarize-diff flow.
   * Same fallback pattern as gitInitializer — defaults to the worktreeManager
   * instance when it implements WorktreeMerger.
   */
  readonly worktreeMerger?: WorktreeMerger;
  readonly projectPathResolver: ProjectPathResolver;
  readonly auditLog: MissionAuditLog;
  /**
   * Catalog repository — used to auto-promote dormant projects to `selected`
   * the first time the user spawns a mission against them. Optional so unit
   * tests that don't exercise the auto-promotion path can omit it.
   */
  readonly catalogRepository?: CatalogRepository;
  /**
   * Optional persistence callback fired after each mutation so the renderer's
   * next `list()` reads from a flushed sql.js snapshot.
   */
  readonly persistDatabase?: () => Promise<void>;
  /**
   * Optional ref to the active main window. When provided, every audit
   * append (synchronous or streamed) is broadcast as a `mission:event` push
   * so the renderer's mission drawer can update its skills strip live.
   */
  readonly mainWindow?: BrowserWindow | null;
  /**
   * Injectable clock for deterministic test fixtures.
   */
  readonly now?: () => string;
  /**
   * Injectable id factory for deterministic test fixtures.
   */
  readonly idFactory?: () => string;
}

/**
 * IPC bridge for the Phase 3 mission surface: create / start / stop / list /
 * transition. Each handler wraps the underlying service call in
 * `{ ok, channel, data | error }` so the renderer never sees a thrown promise.
 *
 * `mission:start` is the most involved flow — it transitions the mission to
 * `running`, allocates a worktree, spawns the runtime, then forwards every
 * adapter event into the audit log on a background async loop. Audit entries
 * recorded synchronously in the response cover the start sequence; subsequent
 * adapter events stream in afterwards.
 */
export class MissionIpc {
  private readonly streamWatchers = new Map<string, Promise<void>>();
  /**
   * Reverse-lookup from missionId → live workerId. Populated by handleStart
   * after a successful adapter.spawn; consumed by mission.followUp and
   * mission.complete so the renderer doesn't have to track workerIds itself.
   * Cleared on mission terminal transition.
   */
  private readonly workerIdsByMission = new Map<string, string>();
  private mainWindow: BrowserWindow | null;

  public constructor(private readonly deps: MissionIpcDependencies) {
    this.mainWindow = deps.mainWindow ?? null;
  }

  /**
   * Replace the captured `BrowserWindow` ref. The main process bootstraps
   * services before the window exists, then calls this setter once the
   * window is ready so subsequent audit-log appends can fan out to the
   * renderer's `mission:event` subscribers.
   */
  public setMainWindow(window: BrowserWindow | null): void {
    this.mainWindow = window;
  }

  public register(): void {
    ipcMain.handle(missionIpcChannels.create, async (_e, payload: MissionCreateRequestPayload) =>
      this.handleCreate(payload)
    );
    ipcMain.handle(missionIpcChannels.start, async (_e, payload: MissionStartRequestPayload) =>
      this.handleStart(payload)
    );
    ipcMain.handle(missionIpcChannels.stop, async (_e, payload: MissionStopRequestPayload) =>
      this.handleStop(payload)
    );
    ipcMain.handle(missionIpcChannels.list, async (_e, payload?: MissionListRequestPayload) =>
      this.handleList(payload)
    );
    ipcMain.handle(
      missionIpcChannels.transition,
      async (_e, payload: MissionTransitionRequestPayload) => this.handleTransition(payload)
    );
    ipcMain.handle(
      missionIpcChannels.previewGitInit,
      async (_e, payload: MissionPreviewGitInitRequestPayload) =>
        this.handlePreviewGitInit(payload)
    );
    ipcMain.handle(
      missionIpcChannels.initializeGit,
      async (_e, payload: MissionInitializeGitRequestPayload) =>
        this.handleInitializeGit(payload)
    );
    ipcMain.handle(
      missionIpcChannels.revealWorktree,
      async (_e, payload: MissionRevealWorktreeRequestPayload) =>
        this.handleRevealWorktree(payload)
    );
    ipcMain.handle(
      missionIpcChannels.summarizeWorktreeDiff,
      async (_e, payload: MissionSummarizeWorktreeDiffRequestPayload) =>
        this.handleSummarizeWorktreeDiff(payload)
    );
    ipcMain.handle(
      missionIpcChannels.mergeWorktree,
      async (_e, payload: MissionMergeWorktreeRequestPayload) =>
        this.handleMergeWorktree(payload)
    );
    ipcMain.handle(
      missionIpcChannels.discardWorktree,
      async (_e, payload: MissionDiscardWorktreeRequestPayload) =>
        this.handleDiscardWorktree(payload)
    );
    ipcMain.handle(
      missionIpcChannels.followUp,
      async (_e, payload: MissionFollowUpRequestPayload) => this.handleFollowUp(payload)
    );
    ipcMain.handle(
      missionIpcChannels.complete,
      async (_e, payload: MissionCompleteRequestPayload) => this.handleComplete(payload)
    );
    ipcMain.handle(
      missionIpcChannels.queryAudit,
      async (_e, payload: MissionQueryAuditRequestPayload) => this.handleQueryAudit(payload)
    );
    // TODO(phase 7): wire `runtimes` channel — capability detection (which CLI
    // adapters are available on this host). Channel constant not yet present
    // in @andromeda/shared/ipc/missionChannels.
  }

  // --- handlers -----------------------------------------------------------

  private async handleCreate(
    payload: MissionCreateRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.create, MissionCreateResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.create>
  > {
    try {
      const createInput: Parameters<MissionStore["create"]>[0] = {
        targetStarId: payload.targetStarId,
        prompt: payload.prompt,
        runtime: payload.runtime,
        role: payload.role,
        sandboxMode: payload.sandboxMode,
        worktreePath: payload.worktreePath ?? null,
        ...(payload.contextPolicyId !== undefined ? { contextPolicyId: payload.contextPolicyId } : {}),
        ...(payload.memoryLinkIds !== undefined ? { memoryLinkIds: payload.memoryLinkIds } : {})
      };
      const mission = await this.deps.missionStore.create(createInput);
      const executionContext = await this.resolveMigratedExecutionContext(mission);
      await this.audit(
        this.withExecutionCorrelation(
          {
            missionId: mission.id,
            actionKind: "mission.created",
            actor: { kind: "user", id: null },
            kind: "spawn",
            payload: { targetStarId: mission.targetStarId, runtime: mission.runtime }
          },
          executionContext
        )
      );
      await this.persistQuietly("create");
      return {
        ok: true,
        channel: missionIpcChannels.create,
        data: { mission }
      };
    } catch (error) {
      console.error("missionIpc: create failed", error);
      return this.failure(missionIpcChannels.create, error);
    }
  }

  private async handleStart(
    payload: MissionStartRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.start, MissionStartResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.start>
  > {
    const auditEntries: MissionAuditEntry[] = [];
    try {
      const existing = await this.deps.missionStore.get(payload.missionId);
      if (existing === null) {
        throw new Error(`mission:start: mission "${payload.missionId}" not found`);
      }
      const executionContext = await this.resolveMigratedExecutionContext(existing);

      const delegated = await this.tryStartMigratedExecutionRun(
        existing,
        executionContext,
        auditEntries
      );
      if (delegated !== null) {
        await this.persistQuietly("start");
        return {
          ok: true,
          channel: missionIpcChannels.start,
          data: delegated
        };
      }

      // 1. Transition planned -> running.
      const runningMission = await this.transitionVia(
        existing,
        "running",
        auditEntries,
        executionContext
      );

      // 1a. Auto-promote a dormant project to "selected" on first spawn so the
      // renderer's catalog poll picks it up and the planet materializes in the
      // galaxy view. Best-effort: failure to promote should not block the
      // mission start (the user can still see the mission progress, the planet
      // simply won't render until the next refresh).
      await this.maybePromoteDormantTarget(runningMission, auditEntries);

      // 2. Resolve project path (sanity check + helpful error message).
      const resolution = await this.deps.projectPathResolver.resolveProjectPath(
        runningMission.id
      );
      if (resolution === null) {
        throw new Error(
          `mission:start: no project path resolved for mission "${runningMission.id}" (target="${runningMission.targetStarId}")`
        );
      }

      // 3. Allocate worktree.
      const allocation = await this.deps.worktreeManager.allocate(runningMission.id);
      const recordedAlloc = await this.recordAudit(auditEntries, {
        missionId: runningMission.id,
        actionKind: "worktree.allocated",
        actor: { kind: "system", id: null },
        kind: "spawn",
        payload: { worktreePath: allocation.path, branch: allocation.branch }
      }, executionContext);
      void recordedAlloc;

      // 3a. Persist the allocated worktreePath onto the mission record so
      // the renderer's mission row shows Open/Merge/Discard buttons (those
      // affordances key off `mission.worktreePath !== null`). Without this,
      // the row stays in its "Resolved" branch even while the worktree is
      // live on disk and the user has no way to merge the agent's work.
      const missionWithWorktree = await this.deps.missionStore.setWorktreePath(
        runningMission.id,
        allocation.path
      );

      // 4. Spawn the runtime adapter.
      const adapter = this.deps.runtimeRegistry.get(runningMission.runtime);
      const worker = await adapter.spawn(missionWithWorktree);
      await this.recordAudit(auditEntries, {
        missionId: runningMission.id,
        workerId: worker.id,
        actionKind: "worker.spawned",
        actor: { kind: "system", id: null },
        kind: "spawn",
        payload: {
          runtime: worker.runtime,
          provider: worker.provider,
          role: worker.role
        }
      }, executionContext);

      // 5. Wire the adapter's event stream into the audit log.
      this.workerIdsByMission.set(runningMission.id, worker.id);
      const stream = adapter.streamEvents(worker.id);
      const watcher = this.watchStream(
        runningMission.id,
        worker.id,
        stream,
        executionContext
      ).catch((error) => {
        console.error(
          `missionIpc: stream watcher for mission ${runningMission.id} crashed`,
          error
        );
      });
      this.streamWatchers.set(worker.id, watcher);

      await this.persistQuietly("start");

      return {
        ok: true,
        channel: missionIpcChannels.start,
        data: {
          mission: missionWithWorktree,
          worker,
          worktreePath: allocation.path,
          auditEntries: [...auditEntries]
        }
      };
    } catch (error) {
      console.error("missionIpc: start failed", error);
      try {
        const fresh = await this.deps.missionStore.get(payload.missionId);
        if (fresh !== null && fresh.status === "running") {
          await this.deps.missionStore.transition(payload.missionId, "blocked");
        }
      } catch (recoverError) {
        console.error("missionIpc: blocked-transition recovery also failed", recoverError);
      }
      return this.failure(missionIpcChannels.start, error);
    }
  }

  private async handleStop(
    payload: MissionStopRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.stop, MissionStopResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.stop>
  > {
    const auditEntries: MissionAuditEntry[] = [];
    try {
      const mission = await this.deps.missionStore.get(payload.missionId);
      if (mission === null) {
        throw new Error(`mission:stop: mission "${payload.missionId}" not found`);
      }

      const adapter = this.deps.runtimeRegistry.get(mission.runtime);
      try {
        await adapter.stop(payload.workerId);
        await this.recordAudit(auditEntries, {
          missionId: mission.id,
          workerId: payload.workerId,
          actionKind: "worker.stopped",
          actor: { kind: "user", id: null },
          kind: "spawn",
          payload: { reason: "user-stop" }
        });
      } catch (error) {
        console.error("missionIpc: adapter.stop failed", error);
        await this.recordAudit(auditEntries, {
          missionId: mission.id,
          workerId: payload.workerId,
          actionKind: "worker.stop-failed",
          actor: { kind: "system", id: null },
          kind: "blocker",
          payload: { error: error instanceof Error ? error.message : String(error) }
        });
      }

      this.streamWatchers.delete(payload.workerId);

      try {
        await this.deps.worktreeManager.release(mission.id);
        await this.recordAudit(auditEntries, {
          missionId: mission.id,
          actionKind: "worktree.released",
          actor: { kind: "system", id: null },
          kind: "spawn",
          payload: {}
        });
      } catch (error) {
        console.error("missionIpc: worktree release failed", error);
        await this.recordAudit(auditEntries, {
          missionId: mission.id,
          actionKind: "worktree.release-failed",
          actor: { kind: "system", id: null },
          kind: "blocker",
          payload: { error: error instanceof Error ? error.message : String(error) }
        });
      }

      const stoppedMission = await this.transitionToTerminal(mission, "cancelled", auditEntries);

      await this.persistQuietly("stop");

      return {
        ok: true,
        channel: missionIpcChannels.stop,
        data: {
          mission: stoppedMission,
          auditEntries: [...auditEntries]
        }
      };
    } catch (error) {
      console.error("missionIpc: stop failed", error);
      return this.failure(missionIpcChannels.stop, error);
    }
  }

  private async handleFollowUp(
    payload: MissionFollowUpRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.followUp, MissionFollowUpResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.followUp>
  > {
    const auditEntries: MissionAuditEntry[] = [];
    try {
      const mission = await this.deps.missionStore.get(payload.missionId);
      if (mission === null) {
        throw new Error(`mission:followUp: mission "${payload.missionId}" not found`);
      }

      const trimmed = payload.prompt.trim();
      if (trimmed.length === 0) {
        throw new Error("mission:followUp: prompt cannot be empty");
      }

      const executionContext = await this.resolveMigratedExecutionContext(mission);
      const activeExecutionSession = this.inspectActiveExecutionSession(executionContext);
      if (executionContext !== null && activeExecutionSession !== null) {
        const delegated = await this.followUpMigratedExecutionRun(
          mission,
          trimmed,
          executionContext,
          activeExecutionSession,
          auditEntries
        );
        await this.persistQuietly("followUp");
        return {
          ok: true,
          channel: missionIpcChannels.followUp,
          data: delegated
        };
      }

      const workerId = this.workerIdsByMission.get(mission.id);
      if (workerId === undefined) {
        throw new Error(
          `mission:followUp: no live worker for mission "${mission.id}" — was the session closed already?`
        );
      }

      const adapter = this.deps.runtimeRegistry.get(mission.runtime);

      // Transition awaiting -> running before sending the prompt so the UI
      // updates immediately. The adapter's stream pump will emit a
      // turn-end marker when the new turn completes, transitioning back to
      // awaiting via watchStream.
      let updatedMission = mission;
      if (mission.status === "awaiting") {
        updatedMission = await this.deps.missionStore.transition(mission.id, "running");
        await this.recordAudit(auditEntries, {
          missionId: mission.id,
          workerId,
          actionKind: "mission.followUp.transition",
          actor: { kind: "user", id: null },
          kind: "telemetry",
          payload: { from: "awaiting", to: "running" }
        }, executionContext);
      }

      await adapter.sendPrompt(workerId, trimmed);
      await this.recordAudit(auditEntries, {
        missionId: mission.id,
        workerId,
        actionKind: "mission.followUp.sent",
        actor: { kind: "user", id: null },
        kind: "telemetry",
        payload: { promptLength: trimmed.length }
      }, executionContext);

      await this.persistQuietly("followUp");

      return {
        ok: true,
        channel: missionIpcChannels.followUp,
        data: {
          mission: updatedMission,
          auditEntries: [...auditEntries]
        }
      };
    } catch (error) {
      console.error("missionIpc: followUp failed", error);
      return this.failure(missionIpcChannels.followUp, error);
    }
  }

  private async handleComplete(
    payload: MissionCompleteRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.complete, MissionCompleteResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.complete>
  > {
    const auditEntries: MissionAuditEntry[] = [];
    try {
      const mission = await this.deps.missionStore.get(payload.missionId);
      if (mission === null) {
        throw new Error(`mission:complete: mission "${payload.missionId}" not found`);
      }

      const executionContext = await this.resolveMigratedExecutionContext(mission);
      const activeExecutionSession = this.inspectActiveExecutionSession(executionContext);
      if (executionContext !== null && activeExecutionSession !== null) {
        const delegated = await this.completeMigratedExecutionRun(
          mission,
          executionContext,
          activeExecutionSession,
          auditEntries
        );
        await this.persistQuietly("complete");
        return {
          ok: true,
          channel: missionIpcChannels.complete,
          data: delegated
        };
      }

      const workerId = this.workerIdsByMission.get(mission.id);
      if (workerId !== undefined) {
        const adapter = this.deps.runtimeRegistry.get(mission.runtime);
        try {
          await adapter.stop(workerId);
          await this.recordAudit(auditEntries, {
            missionId: mission.id,
            workerId,
            actionKind: "worker.stopped",
            actor: { kind: "user", id: null },
            kind: "spawn",
            payload: { reason: "user-complete" }
          }, executionContext);
        } catch (error) {
          console.error("missionIpc: adapter.stop in complete failed", error);
          await this.recordAudit(auditEntries, {
            missionId: mission.id,
            workerId,
            actionKind: "worker.stop-failed",
            actor: { kind: "system", id: null },
            kind: "blocker",
            payload: { error: error instanceof Error ? error.message : String(error) }
          }, executionContext);
        }
        this.workerIdsByMission.delete(mission.id);
      }

      // Transition to complete from any non-terminal state. awaiting and
      // running are the expected pre-states; reviewing is also legal.
      let completed = mission;
      if (mission.status !== "complete" && mission.status !== "cancelled") {
        completed = await this.deps.missionStore.transition(mission.id, "complete");
        await this.recordAudit(auditEntries, {
          missionId: mission.id,
          actionKind: "mission.complete",
          actor: { kind: "user", id: null },
          kind: "telemetry",
          payload: { from: mission.status, to: "complete" }
        }, executionContext);
      }

      await this.persistQuietly("complete");

      return {
        ok: true,
        channel: missionIpcChannels.complete,
        data: {
          mission: completed,
          auditEntries: [...auditEntries]
        }
      };
    } catch (error) {
      console.error("missionIpc: complete failed", error);
      return this.failure(missionIpcChannels.complete, error);
    }
  }

  private async handleQueryAudit(
    payload: MissionQueryAuditRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.queryAudit, MissionQueryAuditResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.queryAudit>
  > {
    try {
      const limit = payload.limit ?? 500;
      const filter = {
        missionId: payload.missionId,
        ...(payload.sinceIso !== undefined ? { since: payload.sinceIso } : {})
      };
      const collected: MissionAuditEntry[] = [];
      for await (const entry of this.deps.auditLog.query(filter)) {
        collected.push(entry);
        if (collected.length >= limit) break;
      }
      // Audit log returns chronological order from the ledger; tail-collect
      // here doesn't matter for ordering.
      return {
        ok: true,
        channel: missionIpcChannels.queryAudit,
        data: {
          missionId: payload.missionId,
          entries: collected
        }
      };
    } catch (error) {
      console.error("missionIpc: queryAudit failed", error);
      return this.failure(missionIpcChannels.queryAudit, error);
    }
  }

  private async handleList(
    payload: MissionListRequestPayload | undefined
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.list, MissionListResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.list>
  > {
    try {
      const filter: Parameters<MissionStore["list"]>[0] = {
        ...(payload?.status !== undefined ? { status: payload.status } : {}),
        ...(payload?.runtime !== undefined ? { runtime: payload.runtime } : {}),
        ...(payload?.targetStarId !== undefined ? { targetStarId: payload.targetStarId } : {})
      };
      const missions = await this.deps.missionStore.list(filter);
      return {
        ok: true,
        channel: missionIpcChannels.list,
        data: { missions: [...missions] }
      };
    } catch (error) {
      console.error("missionIpc: list failed", error);
      return this.failure(missionIpcChannels.list, error);
    }
  }

  private async handleTransition(
    payload: MissionTransitionRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.transition, MissionTransitionResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.transition>
  > {
    try {
      const mission = await this.deps.missionStore.transition(
        payload.missionId,
        payload.nextStatus
      );
      await this.audit({
        missionId: mission.id,
        actionKind: "mission.transition",
        actor: { kind: "user", id: null },
        kind: "spawn",
        payload: { to: payload.nextStatus }
      });
      await this.persistQuietly("transition");
      return {
        ok: true,
        channel: missionIpcChannels.transition,
        data: { mission }
      };
    } catch (error) {
      console.error("missionIpc: transition failed", error);
      return this.failure(missionIpcChannels.transition, error);
    }
  }

  /**
   * Render-side affordance: show the user the file list that `git add -A`
   * would capture under the suggested `.gitignore`. Cheap dry run — no
   * filesystem mutations.
   */
  private async handlePreviewGitInit(
    payload: MissionPreviewGitInitRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.previewGitInit, MissionPreviewGitInitResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.previewGitInit>
  > {
    try {
      const initializer = this.resolveGitInitializer();
      if (initializer === null) {
        throw new Error(
          "missionIpc.previewGitInit: no GitInitializer available — wire FilesystemWorktreeManager (or pass a fake)."
        );
      }
      const project = await this.resolveProjectById(payload.projectId);
      const suggestedGitignore =
        payload.gitignoreContent.length > 0
          ? payload.gitignoreContent
          : suggestGitignore({ stack: project.stack });
      const preview = await initializer.previewGitInit({
        projectPath: project.absolutePath,
        gitignoreContent: suggestedGitignore,
        ...(payload.maxFiles !== undefined ? { maxFiles: payload.maxFiles } : {})
      });
      return {
        ok: true,
        channel: missionIpcChannels.previewGitInit,
        data: {
          projectId: project.id,
          absolutePath: project.absolutePath,
          suggestedGitignore,
          filesToCommit: preview.filesToCommit,
          totalBytes: preview.totalBytes,
          truncated: preview.truncated
        }
      };
    } catch (error) {
      console.error("missionIpc: previewGitInit failed", error);
      return this.failure(missionIpcChannels.previewGitInit, error);
    }
  }

  /**
   * Render-side affordance: actually run `git init && add && commit` on the
   * project after the user has reviewed the preview. Idempotent against
   * already-git projects — returns a clear `project-already-git` error.
   */
  private async handleInitializeGit(
    payload: MissionInitializeGitRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.initializeGit, MissionInitializeGitResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.initializeGit>
  > {
    try {
      const initializer = this.resolveGitInitializer();
      if (initializer === null) {
        throw new Error(
          "missionIpc.initializeGit: no GitInitializer available — wire FilesystemWorktreeManager (or pass a fake)."
        );
      }
      const project = await this.resolveProjectById(payload.projectId);
      const commitMessage =
        payload.commitMessage !== undefined && payload.commitMessage.length > 0
          ? payload.commitMessage
          : "Andromeda baseline (auto-init)";
      const result = await initializer.initializeAsGitRepository({
        projectPath: project.absolutePath,
        gitignoreContent: payload.gitignoreContent,
        commitMessage,
        authorName: "Andromeda",
        authorEmail: "andromeda@local"
      });
      return {
        ok: true,
        channel: missionIpcChannels.initializeGit,
        data: {
          projectId: project.id,
          absolutePath: project.absolutePath,
          initialCommitSha: result.initialCommitSha
        }
      };
    } catch (error) {
      console.error("missionIpc: initializeGit failed", error);
      return this.failure(missionIpcChannels.initializeGit, error);
    }
  }

  /**
   * Open the mission's worktree directory in the OS file explorer.
   * Returns an error if the mission has no worktree allocated yet
   * (e.g. it failed to start, or it's still in `draft`).
   */
  private async handleRevealWorktree(
    payload: MissionRevealWorktreeRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.revealWorktree, MissionRevealWorktreeResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.revealWorktree>
  > {
    try {
      const mission = await this.deps.missionStore.get(payload.missionId);
      if (mission === null) {
        throw new Error(`Mission not found: ${payload.missionId}`);
      }
      if (mission.worktreePath === null) {
        throw new Error(
          `Mission "${payload.missionId}" has no worktree allocated yet — nothing to reveal.`
        );
      }
      const failureMessage = await shell.openPath(mission.worktreePath);
      if (failureMessage.length > 0) {
        throw new Error(`shell.openPath failed: ${failureMessage}`);
      }
      return {
        ok: true,
        channel: missionIpcChannels.revealWorktree,
        data: { missionId: mission.id, revealedPath: mission.worktreePath }
      };
    } catch (error) {
      console.error("missionIpc: revealWorktree failed", error);
      return this.failure(missionIpcChannels.revealWorktree, error);
    }
  }

  /**
   * Read-only diff summary between the project's HEAD and the mission
   * branch. Powers the merge confirmation panel in the renderer.
   */
  private async handleSummarizeWorktreeDiff(
    payload: MissionSummarizeWorktreeDiffRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.summarizeWorktreeDiff, MissionSummarizeWorktreeDiffResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.summarizeWorktreeDiff>
  > {
    try {
      const merger = this.resolveWorktreeMerger();
      if (merger === null) {
        throw new Error(
          "missionIpc.summarizeWorktreeDiff: no WorktreeMerger available — wire FilesystemWorktreeManager (or pass a fake)."
        );
      }
      const summary = await merger.summarizeDiff(payload.missionId);
      return {
        ok: true,
        channel: missionIpcChannels.summarizeWorktreeDiff,
        data: {
          missionId: summary.missionId,
          projectRepoPath: summary.projectRepoPath,
          projectBranch: summary.projectBranch,
          missionBranch: summary.missionBranch,
          baseCommitSha: summary.baseCommitSha,
          headCommitSha: summary.headCommitSha,
          insertions: summary.insertions,
          deletions: summary.deletions,
          changedFiles: summary.changedFiles,
          pendingWorktreeFiles: summary.pendingWorktreeFiles,
          projectHasUncommittedChanges: summary.projectHasUncommittedChanges,
          worktreeHasUncommittedChanges: summary.worktreeHasUncommittedChanges
        }
      };
    } catch (error) {
      console.error("missionIpc: summarizeWorktreeDiff failed", error);
      return this.failure(missionIpcChannels.summarizeWorktreeDiff, error);
    }
  }

  private async handleMergeWorktree(
    payload: MissionMergeWorktreeRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.mergeWorktree, MissionMergeWorktreeResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.mergeWorktree>
  > {
    try {
      const merger = this.resolveWorktreeMerger();
      if (merger === null) {
        throw new Error(
          "missionIpc.mergeWorktree: no WorktreeMerger available — wire FilesystemWorktreeManager (or pass a fake)."
        );
      }
      const result = await merger.mergeIntoProject(payload.missionId);
      // Audit the merge so it's replayable / queryable later. Reuses the
      // existing `review` event kind with a typed payload.
      await this.audit({
        missionId: result.missionId,
        actionKind: "mission.merge",
        actor: { kind: "user", id: null },
        kind: "review",
        payload: {
          review: "merge",
          projectBranch: result.projectBranch,
          missionBranch: result.missionBranch,
          mergedCommitSha: result.mergedCommitSha
        }
      });
      // Worktree was released by the merger; clear the mission's stored
      // worktreePath so the renderer's row updates to "Merged" badge.
      try {
        await this.deps.missionStore.transition(result.missionId, "complete");
      } catch {
        // Mission may already be `complete` — that's fine, the transition
        // table refuses no-op transitions in some implementations. Don't
        // fail the merge response over it.
      }
      return {
        ok: true,
        channel: missionIpcChannels.mergeWorktree,
        data: {
          missionId: result.missionId,
          projectRepoPath: result.projectRepoPath,
          projectBranch: result.projectBranch,
          missionBranch: result.missionBranch,
          mergedCommitSha: result.mergedCommitSha,
          removedWorktree: result.removedWorktree
        }
      };
    } catch (error) {
      console.error("missionIpc: mergeWorktree failed", error);
      return this.failure(missionIpcChannels.mergeWorktree, error);
    }
  }

  private async handleDiscardWorktree(
    payload: MissionDiscardWorktreeRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.discardWorktree, MissionDiscardWorktreeResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.discardWorktree>
  > {
    try {
      const merger = this.resolveWorktreeMerger();
      if (merger === null) {
        throw new Error(
          "missionIpc.discardWorktree: no WorktreeMerger available — wire FilesystemWorktreeManager (or pass a fake)."
        );
      }
      const result = await merger.discard(payload.missionId);
      await this.audit({
        missionId: result.missionId,
        actionKind: "mission.discard",
        actor: { kind: "user", id: null },
        kind: "review",
        payload: {
          review: "discard",
          missionBranch: result.missionBranch,
          removedBranch: result.removedBranch
        }
      });
      return {
        ok: true,
        channel: missionIpcChannels.discardWorktree,
        data: {
          missionId: result.missionId,
          projectRepoPath: result.projectRepoPath,
          missionBranch: result.missionBranch,
          removedWorktree: result.removedWorktree,
          removedBranch: result.removedBranch
        }
      };
    } catch (error) {
      console.error("missionIpc: discardWorktree failed", error);
      return this.failure(missionIpcChannels.discardWorktree, error);
    }
  }

  private resolveWorktreeMerger(): WorktreeMerger | null {
    if (this.deps.worktreeMerger !== undefined) {
      return this.deps.worktreeMerger;
    }
    const wm = this.deps.worktreeManager as unknown as Partial<WorktreeMerger>;
    if (
      typeof wm.summarizeDiff === "function" &&
      typeof wm.mergeIntoProject === "function" &&
      typeof wm.discard === "function"
    ) {
      return wm as WorktreeMerger;
    }
    return null;
  }

  private resolveGitInitializer(): GitInitializer | null {
    if (this.deps.gitInitializer !== undefined) {
      return this.deps.gitInitializer;
    }
    const wm = this.deps.worktreeManager as unknown as Partial<GitInitializer>;
    if (typeof wm.previewGitInit === "function" && typeof wm.initializeAsGitRepository === "function") {
      return wm as GitInitializer;
    }
    return null;
  }

  private async resolveProjectById(projectId: string): Promise<{
    readonly id: string;
    readonly absolutePath: string;
    readonly stack: { readonly languages: readonly string[]; readonly frameworks: readonly string[]; readonly packageManagers: readonly string[]; readonly runtimes: readonly string[] };
  }> {
    const repo = this.deps.catalogRepository;
    if (repo === undefined) {
      throw new Error(
        "missionIpc: catalogRepository is required to resolve project paths for git init."
      );
    }
    const entry = await repo.getById(projectId);
    if (entry === null) {
      throw new Error(`missionIpc: catalog entry "${projectId}" not found.`);
    }
    return {
      id: entry.id,
      absolutePath: entry.absolutePath,
      stack: entry.stack
    };
  }

  // --- helpers ------------------------------------------------------------

  private async tryStartMigratedExecutionRun(
    mission: Mission,
    executionContext: MigratedExecutionContext | null,
    auditEntries: MissionAuditEntry[]
  ): Promise<MissionStartResponsePayload | null> {
    const driver = this.deps.executionSessionDriver;
    if (
      driver === undefined ||
      executionContext?.node === undefined ||
      executionContext.node.worktreePath === null
    ) {
      return null;
    }

    const runningMission = await this.transitionVia(
      mission,
      "running",
      auditEntries,
      executionContext
    );
    await this.maybePromoteDormantTarget(runningMission, auditEntries);

    const started = await driver.startNode({
      executionRunId: executionContext.run.id,
      executionNodeId: executionContext.node.id
    });
    const node = started.node;
    const worktreePath = node.worktreePath ?? executionContext.node.worktreePath;
    const missionWithWorktree =
      runningMission.worktreePath === worktreePath
        ? runningMission
        : await this.deps.missionStore.setWorktreePath(
            runningMission.id,
            worktreePath
          );
    const worker = this.workerFromExecutionNode(started, missionWithWorktree);

    this.workerIdsByMission.set(mission.id, worker.id);
    const watcher = this.watchExecutionSessionResult(
      mission.id,
      worker.id,
      started.streamResult
    ).catch((error) => {
      console.error(
        `missionIpc: execution session watcher for mission ${mission.id} crashed`,
        error
      );
    });
    this.streamWatchers.set(worker.id, watcher);

    await this.recordAudit(auditEntries, {
      missionId: mission.id,
      workerId: worker.id,
      actionKind: "worker.spawned",
      actor: { kind: "system", id: null },
      kind: "spawn",
      payload: {
        runtime: worker.runtime,
        provider: worker.provider,
        role: worker.role,
        delegatedTo: "executionRun"
      }
    }, executionContext);

    return {
      mission: missionWithWorktree,
      worker,
      worktreePath,
      auditEntries: [...auditEntries]
    };
  }

  private async followUpMigratedExecutionRun(
    mission: Mission,
    prompt: string,
    executionContext: MigratedExecutionContext,
    activeSession: ActiveExecutionNodeSessionSnapshot,
    auditEntries: MissionAuditEntry[]
  ): Promise<MissionFollowUpResponsePayload> {
    const driver = this.deps.executionSessionDriver;
    if (driver === undefined || executionContext.node === undefined) {
      throw new Error("mission:followUp: execution session driver is unavailable.");
    }

    let updatedMission = mission;
    if (mission.status === "awaiting") {
      updatedMission = await this.deps.missionStore.transition(mission.id, "running");
      await this.recordAudit(auditEntries, {
        missionId: mission.id,
        workerId: activeSession.workerId,
        actionKind: "mission.followUp.transition",
        actor: { kind: "user", id: null },
        kind: "telemetry",
        payload: { from: "awaiting", to: "running", delegatedTo: "executionRun" }
      }, executionContext);
    }

    await driver.followUpNode({
      executionRunId: executionContext.run.id,
      executionNodeId: executionContext.node.id,
      prompt
    });
    this.workerIdsByMission.set(mission.id, activeSession.workerId);
    await this.recordAudit(auditEntries, {
      missionId: mission.id,
      workerId: activeSession.workerId,
      actionKind: "mission.followUp.sent",
      actor: { kind: "user", id: null },
      kind: "telemetry",
      payload: { promptLength: prompt.length, delegatedTo: "executionRun" }
    }, executionContext);

    return {
      mission: updatedMission,
      auditEntries: [...auditEntries]
    };
  }

  private async completeMigratedExecutionRun(
    mission: Mission,
    executionContext: MigratedExecutionContext,
    activeSession: ActiveExecutionNodeSessionSnapshot,
    auditEntries: MissionAuditEntry[]
  ): Promise<MissionCompleteResponsePayload> {
    const driver = this.deps.executionSessionDriver;
    if (driver === undefined || executionContext.node === undefined) {
      throw new Error("mission:complete: execution session driver is unavailable.");
    }

    try {
      await driver.completeNode({
        executionRunId: executionContext.run.id,
        executionNodeId: executionContext.node.id
      });
      await this.recordAudit(auditEntries, {
        missionId: mission.id,
        workerId: activeSession.workerId,
        actionKind: "worker.stopped",
        actor: { kind: "user", id: null },
        kind: "spawn",
        payload: { reason: "user-complete", delegatedTo: "executionRun" }
      }, executionContext);
    } catch (error) {
      console.error("missionIpc: execution driver complete failed", error);
      await this.recordAudit(auditEntries, {
        missionId: mission.id,
        workerId: activeSession.workerId,
        actionKind: "worker.stop-failed",
        actor: { kind: "system", id: null },
        kind: "blocker",
        payload: {
          error: error instanceof Error ? error.message : String(error),
          delegatedTo: "executionRun"
        }
      }, executionContext);
    }
    this.workerIdsByMission.delete(mission.id);

    let completed = mission;
    if (mission.status !== "complete" && mission.status !== "cancelled") {
      completed = await this.deps.missionStore.transition(mission.id, "complete");
      await this.recordAudit(auditEntries, {
        missionId: mission.id,
        actionKind: "mission.complete",
        actor: { kind: "user", id: null },
        kind: "telemetry",
        payload: { from: mission.status, to: "complete", delegatedTo: "executionRun" }
      }, executionContext);
    }

    return {
      mission: completed,
      auditEntries: [...auditEntries]
    };
  }

  private async transitionVia(
    mission: Mission,
    target: MissionStatus,
    log: MissionAuditEntry[],
    executionContext: MigratedExecutionContext | null = null
  ): Promise<Mission> {
    if (mission.status === "draft") {
      const planned = await this.deps.missionStore.transition(mission.id, "planned");
      await this.recordAudit(log, {
        missionId: planned.id,
        actionKind: "mission.transition",
        actor: { kind: "system", id: null },
        kind: "spawn",
        payload: { to: "planned" }
      }, executionContext);
      const next = await this.deps.missionStore.transition(planned.id, target);
      await this.recordAudit(log, {
        missionId: next.id,
        actionKind: "mission.transition",
        actor: { kind: "system", id: null },
        kind: "spawn",
        payload: { to: target }
      }, executionContext);
      return next;
    }
    const next = await this.deps.missionStore.transition(mission.id, target);
    await this.recordAudit(log, {
      missionId: next.id,
      actionKind: "mission.transition",
      actor: { kind: "system", id: null },
      kind: "spawn",
      payload: { to: target }
    }, executionContext);
    return next;
  }

  private async transitionToTerminal(
    mission: Mission,
    target: MissionStatus,
    log: MissionAuditEntry[]
  ): Promise<Mission> {
    if (mission.status === target) return mission;
    try {
      const next = await this.deps.missionStore.transition(mission.id, target);
      await this.recordAudit(log, {
        missionId: next.id,
        actionKind: "mission.transition",
        actor: { kind: "user", id: null },
        kind: "spawn",
        payload: { to: target }
      });
      return next;
    } catch (error) {
      console.error(
        `missionIpc: transition ${mission.status} -> ${target} failed for ${mission.id}`,
        error
      );
      return mission;
    }
  }

  private async watchStream(
    missionId: string,
    workerId: string,
    stream: AsyncIterable<AndromedaEvent>,
    executionContext: MigratedExecutionContext | null = null
  ): Promise<void> {
    try {
      const service = new AgentSessionService({
        auditLog: this.deps.auditLog,
        ...(this.deps.now !== undefined ? { now: this.deps.now } : {}),
        ...(this.deps.idFactory !== undefined ? { idFactory: this.deps.idFactory } : {})
      });
      await service.consume({
        stream,
        status: {
          getStatus: async () => (await this.deps.missionStore.get(missionId))?.status ?? null,
          transition: async (nextStatus) => {
            const updated = await this.deps.missionStore.transition(
              missionId,
              agentSessionStatusToMissionStatus(nextStatus)
            );
            return updated.status;
          }
        },
        audit: {
          missionId,
          workerId,
          projectId: null,
          correlation:
            executionContext !== null
              ? this.executionCorrelation(executionContext, "runtime.stream")
              : {
                  traceId: `mission:${missionId}`,
                  actionKind: "runtime.stream"
                }
        }
      });
      const fresh = await this.deps.missionStore.get(missionId);
      if (fresh === null) return;
      if (fresh.status === "running") {
        // Andromeda Agent SDK: stream end is NOT a signal to complete the
        // mission. The session may have rested between turns or the adapter
        // may have closed via explicit user action — either way, the user
        // controls termination via mission.complete. If the mission was
        // somehow still in `running` (no turn-end marker fired before the
        // stream ended), defensively park it in `awaiting` so the UI
        // doesn't show a stuck spinner.
        if (fresh.status === "running") {
          await this.deps.missionStore.transition(missionId, "awaiting");
        }
        // awaiting / reviewing / complete / cancelled / blocked all stay.
      }
    } catch (error) {
      console.error(
        `missionIpc: stream watcher for mission ${missionId} threw`,
        error
      );
      try {
        const fresh = await this.deps.missionStore.get(missionId);
        if (
          fresh !== null &&
          (fresh.status === "running" ||
            fresh.status === "awaiting" ||
            fresh.status === "reviewing")
        ) {
          await this.deps.missionStore.transition(missionId, "blocked");
        }
      } catch (recoverError) {
        console.error(
          `missionIpc: stream-watcher recovery transition failed for ${missionId}`,
          recoverError
        );
      }
    } finally {
      this.streamWatchers.delete(workerId);
      this.workerIdsByMission.delete(missionId);
      await this.persistQuietly("stream-end");
    }
  }

  private async watchExecutionSessionResult(
    missionId: string,
    workerId: string,
    streamResult: StartedExecutionNodeSession["streamResult"]
  ): Promise<void> {
    try {
      const result = await streamResult;
      if (result.finalStatus !== null) {
        await this.transitionMissionIfActive(
          missionId,
          agentSessionStatusToMissionStatus(result.finalStatus)
        );
      }
    } catch (error) {
      console.error(
        `missionIpc: execution session result failed for mission ${missionId}`,
        error
      );
      await this.transitionMissionIfActive(missionId, "blocked");
    } finally {
      this.streamWatchers.delete(workerId);
      this.workerIdsByMission.delete(missionId);
      await this.persistQuietly("execution-stream-end");
    }
  }

  private async transitionMissionIfActive(
    missionId: string,
    nextStatus: MissionStatus
  ): Promise<void> {
    const fresh = await this.deps.missionStore.get(missionId);
    if (
      fresh === null ||
      fresh.status === nextStatus ||
      fresh.status === "complete" ||
      fresh.status === "cancelled"
    ) {
      return;
    }
    if (
      fresh.status !== "running" &&
      fresh.status !== "awaiting" &&
      fresh.status !== "reviewing" &&
      fresh.status !== "blocked"
    ) {
      return;
    }
    try {
      await this.deps.missionStore.transition(missionId, nextStatus);
    } catch (error) {
      console.error(
        `missionIpc: execution status sync ${fresh.status} -> ${nextStatus} failed for ${missionId}`,
        error
      );
    }
  }

  private async resolveMigratedExecutionContext(
    mission: Mission
  ): Promise<MigratedExecutionContext | null> {
    const service = this.deps.executionRunService;
    if (service === undefined) {
      return null;
    }

    if (mission.fleetRunId !== undefined) {
      const fleetContext = await this.findExecutionContextByFilter(
        { kind: "fleet", legacyFleetRunId: mission.fleetRunId },
        mission.id
      );
      if (fleetContext !== null) {
        return fleetContext;
      }
    }

    return this.findExecutionContextByFilter(
      { kind: "single", legacyMissionId: mission.id },
      mission.id
    );
  }

  private async findExecutionContextByFilter(
    filter: ExecutionRunFilter,
    legacyMissionId: string
  ): Promise<MigratedExecutionContext | null> {
    const service = this.deps.executionRunService;
    if (service === undefined) {
      return null;
    }

    const runs = await service.list(filter);
    for (const run of runs) {
      const state = await service.get(run.id);
      if (state === null) {
        continue;
      }
      const node = state.nodes.find((entry) => entry.legacyMissionId === legacyMissionId);
      if (node !== undefined) {
        return { run: state.run, node };
      }
      if (state.run.legacyMissionId === legacyMissionId) {
        const firstNode = state.nodes[0];
        return firstNode === undefined
          ? { run: state.run }
          : { run: state.run, node: firstNode };
      }
    }
    return null;
  }

  private inspectActiveExecutionSession(
    executionContext: MigratedExecutionContext | null
  ): ActiveExecutionNodeSessionSnapshot | null {
    const driver = this.deps.executionSessionDriver;
    if (driver === undefined || executionContext?.node === undefined) {
      return null;
    }
    return driver.inspectActiveSession({
      executionRunId: executionContext.run.id,
      executionNodeId: executionContext.node.id
    });
  }

  private workerFromExecutionNode(
    started: StartedExecutionNodeSession,
    mission: Mission
  ): WorkerUnit {
    return {
      id: started.workerId,
      runtime: started.node.runtime,
      provider: "anthropic",
      role: started.node.role,
      status: "running",
      currentMissionId: mission.id,
      currentStarId: started.node.targetStarId,
      route: [],
      invokedSkills: [],
      controlGroupId: null,
      safetyPolicyId: started.node.sandboxMode
    };
  }

  private withExecutionCorrelation(
    fields: AuditAppendFields,
    executionContext: MigratedExecutionContext | null
  ): AuditAppendFields {
    if (executionContext === null) {
      return fields;
    }
    return {
      ...fields,
      correlation: this.executionCorrelation(executionContext, fields.actionKind),
      payload: {
        ...fields.payload,
        executionRunId: executionContext.run.id,
        ...(executionContext.node !== undefined
          ? { executionNodeId: executionContext.node.id }
          : {}),
        executionRunKind: executionContext.run.kind
      }
    };
  }

  private executionCorrelation(
    executionContext: MigratedExecutionContext,
    actionKind: string
  ): TelemetryCorrelation {
    const node = executionContext.node;
    return {
      traceId:
        node !== undefined
          ? `execution:${executionContext.run.id}:node:${node.id}`
          : `execution:${executionContext.run.id}`,
      executionRunId: executionContext.run.id,
      ...(node !== undefined ? { executionNodeId: node.id } : {}),
      ...(executionContext.run.legacyFleetRunId !== undefined
        ? { fleetRunId: executionContext.run.legacyFleetRunId }
        : {}),
      ...(node?.laneId !== null && node?.laneId !== undefined ? { laneId: node.laneId } : {}),
      ...(node?.waveIndex !== null && node?.waveIndex !== undefined
        ? { waveIndex: node.waveIndex }
        : {}),
      actionKind
    };
  }

  private async recordAudit(
    accumulator: MissionAuditEntry[],
    fields: AuditAppendFields,
    executionContext: MigratedExecutionContext | null = null
  ): Promise<MissionAuditEntry> {
    const entry = this.buildAuditEntry(
      this.withExecutionCorrelation(fields, executionContext)
    );
    accumulator.push(entry);
    try {
      await this.deps.auditLog.append(entry);
    } catch (error) {
      console.error("missionIpc: audit append failed", error);
    }
    this.broadcastAuditEntry(entry);
    return entry;
  }

  private async audit(fields: AuditAppendFields): Promise<void> {
    const entry = this.buildAuditEntry(fields);
    try {
      await this.deps.auditLog.append(entry);
    } catch (error) {
      console.error("missionIpc: audit append failed (fire-and-forget)", error);
    }
    this.broadcastAuditEntry(entry);
  }

  private broadcastAuditEntry(entry: MissionAuditEntry): void {
    // TODO(phase 7): emit `mission:event` push so the renderer's mission
    // drawer can update its skills strip live. The `event` channel constant
    // and `MissionEventBroadcastPayload` type are not yet exposed by
    // @andromeda/shared/ipc/missionChannels — wiring deferred.
    void entry;
    void this.mainWindow;
  }

  private async maybePromoteDormantTarget(
    mission: Mission,
    log: MissionAuditEntry[]
  ): Promise<void> {
    const repo = this.deps.catalogRepository;
    if (repo === undefined) {
      return;
    }
    try {
      const entry = await repo.getById(mission.targetStarId);
      if (entry === null) {
        return;
      }
      if (entry.lifecycle !== "dormant") {
        return;
      }
      await repo.setLifecycle(entry.id, "selected");
      await this.recordAudit(log, {
        missionId: mission.id,
        projectId: entry.id,
        actionKind: "lifecycle.auto-promote-on-spawn",
        actor: { kind: "system", id: null },
        kind: "selection",
        payload: {
          projectId: entry.id,
          previousLifecycle: "dormant",
          nextLifecycle: "selected",
          reason: "mission-spawned-on-dormant-target"
        }
      });
      await this.persistQuietly("auto-promote");
    } catch (error) {
      console.error(
        `missionIpc: auto-promote of project "${mission.targetStarId}" failed`,
        error
      );
    }
  }

  private buildAuditEntry(fields: AuditAppendFields): MissionAuditEntry {
    const idFactory = this.deps.idFactory ?? defaultIdFactory;
    const now = this.deps.now ?? defaultNow;
    return {
      id: idFactory(),
      kind: fields.kind,
      occurredAt: now(),
      projectId: fields.projectId ?? null,
      missionId: fields.missionId ?? null,
      workerId: fields.workerId ?? null,
      ...(fields.correlation !== undefined ? { correlation: fields.correlation } : {}),
      payload: fields.payload,
      actor: fields.actor,
      actionKind: fields.actionKind
    };
  }

  private async persistQuietly(label: string): Promise<void> {
    if (this.deps.persistDatabase === undefined) return;
    try {
      await this.deps.persistDatabase();
    } catch (error) {
      console.error(`missionIpc: persist after ${label} failed`, error);
    }
  }

  private failure<TChannel extends typeof missionIpcChannels[keyof typeof missionIpcChannels]>(
    channel: TChannel,
    error: unknown
  ): MissionIpcFailure<TChannel> {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.stack !== undefined) {
      console.error(error.stack);
    }
    return { ok: false, channel, error: message };
  }
}

interface AuditAppendFields {
  readonly missionId?: string;
  readonly workerId?: string;
  readonly projectId?: string;
  readonly actionKind: string;
  readonly actor: MissionAuditEntry["actor"];
  readonly kind: MissionAuditEntry["kind"];
  readonly payload: Readonly<Record<string, unknown>>;
  readonly correlation?: TelemetryCorrelation;
}

interface MigratedExecutionContext {
  readonly run: ExecutionRun;
  readonly node?: ExecutionRunNode;
}

function defaultIdFactory(): string {
  return randomUUID();
}

function defaultNow(): string {
  return new Date().toISOString();
}

export type { WorkerUnit };
