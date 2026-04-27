/**
 * Phase 7 sub-task 112 — formal performance budgets.
 *
 * Each budget pairs a stable `id` with a `targetMs` ceiling and a one-line
 * `description` so dashboards / regression suites can present the failure mode
 * verbatim. The targets are deliberately conservative — they describe a
 * "comfortable" cap rather than the achievable best case, so a 2x grace factor
 * (applied by the perf regression suite via `measureMs`) still keeps the suite
 * meaningful on a noisy CI host.
 *
 * Targets:
 *   - `catalog.scanLatencyMsPerProject` — `FilesystemProjectScanner.scan`
 *     amortized cost per child project. 100ms gives the detectors (git,
 *     stack, metrics, dev-command, readme) breathing room while still keeping
 *     a 100-project scan under ~10s wall time.
 *   - `renderer.frameMs` — 60fps target frame budget (1000/60 = 16.67ms).
 *     Used by `DefaultGalaxyScene.setStars` perf test as the per-diff ceiling.
 *   - `mission.eventThroughputPerSec` — `SqlJsEventLedger.append` throughput.
 *     100 events/sec accommodates the busiest mission stream (multi-worker
 *     swarm bridge mode) without backpressuring the runtime.
 *   - `memory.embedLatencyMs` — mean per-input embedding latency for
 *     `LocalDeterministicEmbeddingProvider`. 50ms is a generous cap for a
 *     SHA-256-based deterministic provider; the real cost should be < 1ms.
 *   - `usage.rolloutLatencyMs` — `InMemoryUsageRollupService.rollup` over
 *     1000 events grouped by `model`. 200ms gives the GC + Map allocations
 *     room while still letting the observatory poll at 30s intervals.
 */
export interface PerformanceBudget {
  readonly id: string;
  readonly targetMs: number;
  readonly description: string;
}

export const defaultPerformanceBudgets: readonly PerformanceBudget[] = [
  {
    id: "catalog.scanLatencyMsPerProject",
    targetMs: 100,
    description:
      "Amortized per-project cost of FilesystemProjectScanner.scan over a synthetic root."
  },
  {
    id: "renderer.frameMs",
    targetMs: 1000 / 60,
    description:
      "60fps frame budget for renderer-thread work; applied to DefaultGalaxyScene.setStars diffs."
  },
  {
    id: "mission.eventThroughputPerSec",
    targetMs: 1000 / 100,
    description:
      "SqlJsEventLedger.append throughput target — 100 events/sec, expressed as 10ms per event."
  },
  {
    id: "memory.embedLatencyMs",
    targetMs: 50,
    description:
      "Mean per-input latency for LocalDeterministicEmbeddingProvider.embed (SHA-256 deterministic)."
  },
  {
    id: "usage.rolloutLatencyMs",
    targetMs: 200,
    description:
      "Total wall time for InMemoryUsageRollupService.rollup over a 1000-event batch grouped by model."
  }
];

/**
 * Result of a budget check. `ratio` is `actualMs / budget.targetMs`; values
 * below 1 mean we are inside the budget. Callers typically use `withinBudget`
 * for assertions and `ratio` for headroom logging ("scanner came in 4x under
 * budget").
 */
export interface BudgetCheckResult {
  readonly withinBudget: boolean;
  readonly ratio: number;
  readonly budget: PerformanceBudget;
}

/**
 * Compare a measured value to its budget. `actualMs` may equal `targetMs`
 * exactly without failing the check; only strictly greater values are over.
 */
export function checkBudget(
  actualMs: number,
  budget: PerformanceBudget
): BudgetCheckResult {
  if (!Number.isFinite(actualMs) || actualMs < 0) {
    throw new Error(
      `checkBudget: actualMs must be a non-negative finite number; got ${actualMs}`
    );
  }
  if (!Number.isFinite(budget.targetMs) || budget.targetMs <= 0) {
    throw new Error(
      `checkBudget: budget.targetMs must be a positive finite number; got ${budget.targetMs} for budget ${budget.id}`
    );
  }
  const ratio = actualMs / budget.targetMs;
  return {
    withinBudget: actualMs <= budget.targetMs,
    ratio,
    budget
  };
}

/**
 * Look up a budget by id. Returns `undefined` when the id is unknown so
 * callers can choose between throwing and falling through.
 */
export function findBudget(
  id: string,
  budgets: readonly PerformanceBudget[] = defaultPerformanceBudgets
): PerformanceBudget | undefined {
  return budgets.find((budget) => budget.id === id);
}
