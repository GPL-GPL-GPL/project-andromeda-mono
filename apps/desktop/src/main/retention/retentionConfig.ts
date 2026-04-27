/**
 * Phase 7 sub-task 109: configurable artifact retention.
 *
 * `RetentionConfig` declares per-category TTLs in days. The `RetentionSweeper`
 * (see `./retentionSweeper`) consumes a snapshot of this config on each run
 * and deletes items whose age exceeds the matching TTL. Defaults are
 * exported as `DEFAULT_RETENTION_CONFIG`.
 */
export interface RetentionConfig {
  /**
   * Days to retain a worktree on disk after its mission reaches a terminal
   * state (`complete` / `cancelled`). Worktrees for missions still in flight
   * are never purged regardless of age.
   */
  readonly worktreeTtlDays: number;
  /**
   * Days to retain mission audit log entries (events with the audit envelope
   * flag) measured against `occurred_at`. Older entries are removed via the
   * audit-log-specific raw DELETE pass.
   */
  readonly auditLogTtlDays: number;
  /**
   * Days to retain raw usage events measured against `occurred_at`. Rollups
   * recomputed by the rollup service will exclude purged events on next run.
   */
  readonly usageTtlDays: number;
}

/**
 * Documented defaults referenced by the Phase 7 spec:
 *  - worktrees:   30 days after mission reaches a terminal state
 *  - audit log:   90 days
 *  - usage events: 365 days
 */
export const DEFAULT_RETENTION_CONFIG: RetentionConfig = {
  worktreeTtlDays: 30,
  auditLogTtlDays: 90,
  usageTtlDays: 365
};
