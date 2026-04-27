import type {
  MissionAuditLog,
  MissionStore,
  WorktreeManager
} from "@andromeda/runtime";
import type { OrphanedWorktreeDetector } from "@andromeda/runtime/missions/worktreeManager";
import type { RuntimeRegistry } from "@andromeda/runtime";
import type { EventLedger } from "@andromeda/shared/db";
import type {
  Mission,
  MissionStatus,
  ProjectCatalogEntry,
  WorkerUnit
} from "@andromeda/shared/domain/types";

/**
 * Phase 7 sub-task 107: crash recovery for interrupted missions.
 *
 * On boot the service inspects mission state and surfaces a decision per
 * mission whose last recorded status is `"running"` or `"planned"` — these
 * are missions that were live when the previous app process exited (clean
 * quit OR crash). The default policy transitions to `"blocked"` with reason
 * `"crashed: app restarted"`; the renderer can later display a "Resume"
 * button that re-issues a `respawn` decision.
 */
export type MissionCrashRecoveryAction = "respawn" | "block" | "cancel";

export interface MissionCrashRecoveryDecision {
  readonly missionId: string;
  readonly action: MissionCrashRecoveryAction;
  readonly reason: string;
}

export interface InterruptedMissionRecord {
  readonly mission: Mission;
  readonly lastObservedAt: string | null;
  readonly defaultDecision: MissionCrashRecoveryDecision;
}

export interface MissionCrashRecoveryResult {
  readonly missionId: string;
  readonly action: MissionCrashRecoveryAction;
  readonly nextStatus: MissionStatus;
  readonly worker: WorkerUnit | null;
}

export interface MissionCrashRecoveryDependencies {
  readonly missionStore: MissionStore;
  readonly runtimeRegistry: RuntimeRegistry;
  /**
   * The crash recovery service requires both the standard `WorktreeManager`
   * surface (for `release`) and the orphan-detection extension. The
   * production `FilesystemWorktreeManager` implements both; the type
   * intersection below allows a structurally-compatible test fake to satisfy
   * either contract.
   */
  readonly worktreeManager: WorktreeManager & OrphanedWorktreeDetector;
  readonly auditLog: MissionAuditLog;
  readonly eventLedger: EventLedger;
}

const DEFAULT_BLOCK_REASON = "crashed: app restarted" as const;

const INTERRUPTED_STATUSES: readonly MissionStatus[] = ["running", "planned"];

export class MissionCrashRecoveryService {
  public constructor(private readonly deps: MissionCrashRecoveryDependencies) {}

  /**
   * Returns the set of missions whose last recorded status is `running` or
   * `planned`. The mission is considered "interrupted" in the sense that the
   * previous app process did not transition it to a terminal state before
   * exit. Each entry includes a default decision so the caller can pass it
   * straight into `recover` if no user prompt is desired.
   *
   * `lastObservedAt` is the timestamp of the most recent audit entry for the
   * mission (any kind), pulled from the EventLedger. When no audit entries
   * exist (e.g. mission predates the audit log), the field is `null`.
   */
  public async detectCrashes(): Promise<readonly InterruptedMissionRecord[]> {
    try {
      const missions = await this.deps.missionStore.list({});
      const interrupted = missions.filter((mission) =>
        INTERRUPTED_STATUSES.includes(mission.status)
      );
      const lastObservedMap = await this.collectLastObservedAt(
        interrupted.map((mission) => mission.id)
      );
      return interrupted.map((mission) => ({
        mission,
        lastObservedAt: lastObservedMap.get(mission.id) ?? null,
        defaultDecision: {
          missionId: mission.id,
          action: "block",
          reason: DEFAULT_BLOCK_REASON
        }
      }));
    } catch (error) {
      console.error("MissionCrashRecoveryService.detectCrashes failed", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return [];
    }
  }

  /**
   * Apply a decision. Behavior per action:
   *  - `block`: transition the mission to `"blocked"` and record an audit
   *    entry with the supplied reason.
   *  - `cancel`: transition to `"cancelled"` and audit.
   *  - `respawn`: leave status unchanged (assumes already in `running`), call
   *    `RuntimeRegistry.get(runtime).spawn(mission)` with the existing
   *    worktree, and audit. The fresh worker is returned so the caller can
   *    re-attach event streaming.
   *
   * Failures are logged and swallowed where safe: the method always returns
   * a result so a caller looping over `detectCrashes()` cannot be derailed
   * by a single bad mission.
   */
  public async recover(
    decision: MissionCrashRecoveryDecision
  ): Promise<MissionCrashRecoveryResult> {
    const { missionId, action, reason } = decision;
    try {
      const mission = await this.deps.missionStore.get(missionId);
      if (mission === null) {
        return {
          missionId,
          action,
          nextStatus: "cancelled",
          worker: null
        };
      }

      if (action === "block") {
        const next = await this.transitionSafely(mission, "blocked");
        await this.recordRecoveryAudit(mission.id, "mission.recovery.blocked", {
          reason
        });
        return {
          missionId,
          action,
          nextStatus: next.status,
          worker: null
        };
      }

      if (action === "cancel") {
        const next = await this.transitionSafely(mission, "cancelled");
        await this.recordRecoveryAudit(mission.id, "mission.recovery.cancelled", {
          reason
        });
        return {
          missionId,
          action,
          nextStatus: next.status,
          worker: null
        };
      }

      // action === "respawn"
      const worker = await this.respawnMission(mission);
      await this.recordRecoveryAudit(mission.id, "mission.recovery.respawned", {
        reason,
        runtime: mission.runtime,
        worktreePath: mission.worktreePath
      });
      return {
        missionId,
        action,
        nextStatus: mission.status,
        worker
      };
    } catch (error) {
      console.error(
        `MissionCrashRecoveryService.recover failed for mission "${missionId}"`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      // Best-effort fall-through: still return a structured result so the
      // boot path can keep iterating.
      return {
        missionId,
        action,
        nextStatus: action === "respawn" ? "blocked" : action === "cancel" ? "cancelled" : "blocked",
        worker: null
      };
    }
  }

  /**
   * Walk `<projectParent>/../andromeda-worktrees/<projectName>` for each
   * project in the supplied catalog, plus any project referenced by the
   * worktree manifest, and return paths whose mission id is not registered
   * in the manifest OR whose project is missing from the catalog.
   */
  public async cleanupOrphanedWorktrees(
    catalog: readonly ProjectCatalogEntry[],
    options: { readonly dryRun?: boolean } = {}
  ): Promise<readonly string[]> {
    try {
      const orphans = await this.deps.worktreeManager.listOrphans(catalog);
      if (options.dryRun === true) {
        return orphans;
      }
      for (const orphanPath of orphans) {
        // The orphan basename is the mission id (per `allocate` convention).
        const missionId = basenameOf(orphanPath);
        try {
          await this.deps.worktreeManager.release(missionId);
        } catch (error) {
          console.error(
            `MissionCrashRecoveryService.cleanupOrphanedWorktrees: release failed for "${missionId}" (path=${orphanPath})`,
            error
          );
        }
      }
      return orphans;
    } catch (error) {
      console.error(
        "MissionCrashRecoveryService.cleanupOrphanedWorktrees failed",
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return [];
    }
  }

  // -------------------------------------------------------------------------

  private async respawnMission(mission: Mission): Promise<WorkerUnit> {
    const adapter = this.deps.runtimeRegistry.get(mission.runtime);
    return adapter.spawn(mission);
  }

  private async transitionSafely(
    mission: Mission,
    target: MissionStatus
  ): Promise<Mission> {
    if (mission.status === target) return mission;
    try {
      return await this.deps.missionStore.transition(mission.id, target);
    } catch (error) {
      console.error(
        `MissionCrashRecoveryService.transitionSafely: ${mission.status} -> ${target} failed for "${mission.id}"`,
        error
      );
      return mission;
    }
  }

  private async recordRecoveryAudit(
    missionId: string,
    actionKind: string,
    payload: Readonly<Record<string, unknown>>
  ): Promise<void> {
    const id = generateAuditId();
    try {
      await this.deps.auditLog.append({
        id,
        kind: "spawn",
        occurredAt: new Date().toISOString(),
        projectId: null,
        missionId,
        workerId: null,
        payload,
        actor: { kind: "system", id: null },
        actionKind
      });
    } catch (error) {
      console.error(
        `MissionCrashRecoveryService.recordRecoveryAudit failed (mission=${missionId}, action=${actionKind})`,
        error
      );
    }
  }

  private async collectLastObservedAt(
    missionIds: readonly string[]
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    for (const missionId of missionIds) {
      try {
        let mostRecent: string | null = null;
        for await (const event of this.deps.eventLedger.query({ missionId })) {
          if (mostRecent === null || event.occurredAt > mostRecent) {
            mostRecent = event.occurredAt;
          }
        }
        if (mostRecent !== null) {
          result.set(missionId, mostRecent);
        }
      } catch (error) {
        console.error(
          `MissionCrashRecoveryService.collectLastObservedAt: query failed for mission "${missionId}"`,
          error
        );
      }
    }
    return result;
  }
}

function basenameOf(absolutePath: string): string {
  // Lightweight basename without importing path again at module top — keeps
  // the import surface clean. Falls back to the original string when the
  // path has no separator.
  const lastForward = absolutePath.lastIndexOf("/");
  const lastBack = absolutePath.lastIndexOf("\\");
  const idx = Math.max(lastForward, lastBack);
  return idx === -1 ? absolutePath : absolutePath.slice(idx + 1);
}

function generateAuditId(): string {
  // crypto.randomUUID via globalThis to keep the module independent of the
  // node:crypto import in test contexts that mock the global.
  const cryptoLike = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoLike?.randomUUID !== undefined) {
    return cryptoLike.randomUUID();
  }
  // Fallback: timestamp + random suffix. Not collision-proof but adequate
  // for environments without WebCrypto. Tests that rely on deterministic
  // ids should inject their own audit log.
  return `recovery-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
