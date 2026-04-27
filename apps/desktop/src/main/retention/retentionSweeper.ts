import type { MissionAuditLog, MissionStore, WorktreeManager } from "@andromeda/runtime";
import type { LedgerMissionAuditLog } from "@andromeda/runtime";
import type { UsageStore } from "@andromeda/usage";
import type { Mission, MissionStatus } from "@andromeda/shared/domain/types";

import { DEFAULT_RETENTION_CONFIG, type RetentionConfig } from "./retentionConfig";

const TERMINAL_STATUSES: readonly MissionStatus[] = ["complete", "cancelled"];

export interface SweepCounts {
  readonly worktreesRemoved: number;
  readonly auditEntriesRemoved: number;
  readonly usageEventsRemoved: number;
}

export interface SweepResult {
  readonly performedAt: string;
  readonly thresholds: {
    readonly worktreeThresholdIso: string;
    readonly auditLogThresholdIso: string;
    readonly usageThresholdIso: string;
  };
  readonly counts: SweepCounts;
  readonly totalRemoved: number;
}

export interface RetentionSweeperDependencies {
  readonly missionStore: MissionStore;
  readonly worktreeManager: WorktreeManager;
  readonly auditLog: MissionAuditLog;
  readonly usageStore: UsageStore;
  /**
   * Optional: when provided, the audit-log raw DELETE path is exercised. When
   * omitted, the sweeper falls back to the in-memory `purgeOlderThan` on the
   * `MissionAuditLog` interface.
   */
  readonly ledgerAuditLog?: LedgerMissionAuditLog;
  /**
   * Snapshot of mission terminal-state timestamps. The sweeper consults this
   * map to age worktrees against the time the mission reached `complete`/
   * `cancelled`, not the worktree's filesystem mtime. When a mission's
   * terminal time is unknown, the worktree is left in place.
   */
  readonly missionTerminalAt?: ReadonlyMap<string, string>;
  /**
   * Injectable clock for deterministic test fixtures.
   */
  readonly now?: () => Date;
}

/**
 * Phase 7 sub-task 109: configurable artifact retention sweeper.
 *
 * Runs once on demand (`sweep`) or in a 24h interval scheduled by the boot
 * path. Each sweep is independent: it queries the configured stores for
 * items past TTL and removes them. The retention configuration is captured
 * per-sweep so partial overrides can be issued without disturbing the
 * default config used elsewhere.
 */
export class RetentionSweeper {
  public constructor(private readonly deps: RetentionSweeperDependencies) {}

  /**
   * Compute the same SweepResult as `sweep()` but without mutating any
   * store. Useful for surfacing "would-delete" counts in a settings UI.
   */
  public async previewDryRun(
    config: RetentionConfig = DEFAULT_RETENTION_CONFIG
  ): Promise<SweepResult> {
    return this.runSweep(config, /* dryRun */ true);
  }

  public async sweep(config: RetentionConfig = DEFAULT_RETENTION_CONFIG): Promise<SweepResult> {
    return this.runSweep(config, /* dryRun */ false);
  }

  private async runSweep(
    config: RetentionConfig,
    dryRun: boolean
  ): Promise<SweepResult> {
    const now = (this.deps.now ?? defaultNow)();
    const thresholds = computeThresholds(now, config);

    const worktreesRemoved = await this.sweepWorktrees(thresholds.worktreeThresholdIso, dryRun);
    const auditEntriesRemoved = await this.sweepAuditLog(
      thresholds.auditLogThresholdIso,
      dryRun
    );
    const usageEventsRemoved = this.sweepUsage(thresholds.usageThresholdIso, dryRun);

    const counts: SweepCounts = {
      worktreesRemoved,
      auditEntriesRemoved,
      usageEventsRemoved
    };

    return {
      performedAt: now.toISOString(),
      thresholds,
      counts,
      totalRemoved:
        counts.worktreesRemoved +
        counts.auditEntriesRemoved +
        counts.usageEventsRemoved
    };
  }

  private async sweepWorktrees(thresholdIso: string, dryRun: boolean): Promise<number> {
    try {
      const listings = await this.deps.worktreeManager.list();
      if (listings.length === 0) return 0;

      const allMissions = await this.deps.missionStore.list({});
      const missionById = new Map<string, Mission>();
      for (const mission of allMissions) {
        missionById.set(mission.id, mission);
      }

      let removed = 0;
      for (const listing of listings) {
        const mission = missionById.get(listing.missionId) ?? null;
        if (!shouldExpireWorktree(mission, thresholdIso, this.deps.missionTerminalAt)) {
          continue;
        }
        if (dryRun) {
          removed += 1;
          continue;
        }
        try {
          await this.deps.worktreeManager.release(listing.missionId);
          removed += 1;
        } catch (error) {
          console.error(
            `RetentionSweeper.sweepWorktrees: release failed for mission "${listing.missionId}"`,
            error
          );
        }
      }
      return removed;
    } catch (error) {
      console.error("RetentionSweeper.sweepWorktrees failed", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return 0;
    }
  }

  private async sweepAuditLog(thresholdIso: string, dryRun: boolean): Promise<number> {
    try {
      if (dryRun) {
        // The MissionAuditLog interface doesn't expose a dry-run count. We
        // approximate by querying entries before the threshold.
        let count = 0;
        for await (const _entry of this.deps.auditLog.query({ until: thresholdIso })) {
          void _entry;
          count += 1;
        }
        return count;
      }
      if (this.deps.ledgerAuditLog !== undefined) {
        return await this.deps.ledgerAuditLog.purgeAuditLogEntriesOlderThan(thresholdIso);
      }
      return await this.deps.auditLog.purgeOlderThan(thresholdIso);
    } catch (error) {
      console.error("RetentionSweeper.sweepAuditLog failed", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return 0;
    }
  }

  private sweepUsage(thresholdIso: string, dryRun: boolean): number {
    try {
      if (dryRun) {
        const events = this.deps.usageStore.query({});
        let count = 0;
        for (const event of events) {
          if (event.occurredAt < thresholdIso) {
            count += 1;
          }
        }
        return count;
      }
      return this.deps.usageStore.purgeOlderThan(thresholdIso);
    } catch (error) {
      console.error("RetentionSweeper.sweepUsage failed", error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return 0;
    }
  }
}

function defaultNow(): Date {
  return new Date();
}

function shouldExpireWorktree(
  mission: Mission | null,
  thresholdIso: string,
  terminalAtMap: ReadonlyMap<string, string> | undefined
): boolean {
  // Without a mission record we keep the worktree (manifest-only state with
  // no mission backing is the "orphan" case handled by the crash-recovery
  // service, not the retention sweeper).
  if (mission === null) return false;
  // Active missions: never expire — even if old, the mission hasn't reached
  // terminal yet so the worktree is still load-bearing.
  if (!TERMINAL_STATUSES.includes(mission.status)) return false;
  const terminalAt = terminalAtMap?.get(mission.id);
  if (terminalAt === undefined) return false;
  return terminalAt < thresholdIso;
}

function computeThresholds(now: Date, config: RetentionConfig): SweepResult["thresholds"] {
  const millisPerDay = 24 * 60 * 60 * 1000;
  const worktreeThreshold = new Date(now.getTime() - config.worktreeTtlDays * millisPerDay);
  const auditThreshold = new Date(now.getTime() - config.auditLogTtlDays * millisPerDay);
  const usageThreshold = new Date(now.getTime() - config.usageTtlDays * millisPerDay);
  return {
    worktreeThresholdIso: worktreeThreshold.toISOString(),
    auditLogThresholdIso: auditThreshold.toISOString(),
    usageThresholdIso: usageThreshold.toISOString()
  };
}
