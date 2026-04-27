import { performance } from "node:perf_hooks";

import type { PerformanceBudget } from "@andromeda/shared/performance/budgets";

/**
 * CI grace factor applied to every perf budget assertion. The documented
 * targets in `defaultPerformanceBudgets` describe a comfortable steady-state
 * ceiling; CI runners (especially Windows + virtualized) routinely double
 * those numbers under contention. Multiplying the asserted ceiling by 2x
 * keeps the regression suite meaningful (a 5x slowdown still trips it) while
 * tolerating typical noise.
 *
 * Tests are encouraged to log the observed `ratio` so a regression that
 * shrinks our headroom (e.g. ratio drifts from 0.1 to 0.8) is visible even
 * when the assertion still passes.
 */
export const PERF_CI_GRACE_FACTOR = 2 as const;

/**
 * Number of samples taken by `measureMs`. Ten is chosen because the median
 * of ten samples is dramatically more stable than the mean under GC noise
 * while still completing inside a single test's default timeout.
 */
export const PERF_SAMPLE_COUNT = 10 as const;

export interface MeasureMsResult {
  readonly samples: readonly number[];
  readonly medianMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

/**
 * Run `operation` `PERF_SAMPLE_COUNT` times sequentially and return per-sample
 * wall-clock latencies plus aggregate statistics. The MEDIAN is the canonical
 * value to assert against — under noisy CI it is far more stable than the
 * mean (which a single GC pause can blow out). Callers that need a sum
 * (throughput-style assertions) should use `measureTotalMs` instead.
 *
 * `operation` may be sync or async; either form is awaited so the wall-clock
 * timing is correct in both cases.
 */
export async function measureMs(
  operation: () => Promise<unknown> | unknown
): Promise<MeasureMsResult> {
  const samples: number[] = [];
  for (let i = 0; i < PERF_SAMPLE_COUNT; i += 1) {
    const start = performance.now();
    await operation();
    const elapsed = performance.now() - start;
    samples.push(elapsed);
  }
  return summarize(samples);
}

/**
 * Sum-style measurement. Used by throughput tests that need the total wall
 * time of a single bulk operation rather than a per-call median. Runs
 * `operation` once.
 */
export async function measureTotalMs(
  operation: () => Promise<unknown> | unknown
): Promise<number> {
  const start = performance.now();
  await operation();
  return performance.now() - start;
}

function summarize(samples: readonly number[]): MeasureMsResult {
  if (samples.length === 0) {
    throw new Error("measureMs: zero samples; operation never ran");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 0
      ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
      : sorted[mid] ?? 0;
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[sorted.length - 1] ?? 0;
  const meanMs = samples.reduce((acc, value) => acc + value, 0) / samples.length;
  return { samples, medianMs, minMs, maxMs, meanMs };
}

/**
 * Compose a budget assertion with the documented CI grace factor. Tests use
 * `expect(actualMs).toBeLessThan(graceCeiling(budget))` so the failure
 * message includes the budget's targetMs and the grace factor implicitly.
 */
export function graceCeiling(budget: PerformanceBudget): number {
  return budget.targetMs * PERF_CI_GRACE_FACTOR;
}
