import type { UsageEvent, UsageRollup, UsageRollupKey } from "./types";

/**
 * Inclusive time window over `event.occurredAt` ISO timestamps.
 */
export interface UsageRollupWindow {
  readonly start: string;
  readonly end: string;
}

/**
 * Args bundle for `UsageRollupService.rollup`. `window` is optional — when
 * absent the rollup spans every event in the input. `includeUnattributed`
 * defaults to `false`; when `true`, mission/project/model groupings emit
 * an `"(unattributed)"` bucket for events whose dimension is null.
 */
export interface UsageRollupArgs {
  readonly events: readonly UsageEvent[];
  readonly groupBy: UsageRollupKey;
  readonly window?: UsageRollupWindow;
  readonly includeUnattributed?: boolean;
}

/**
 * Aggregates a batch of `UsageEvent`s into one or more `UsageRollup` rows
 * grouped by the supplied dimension. Operates synchronously over a fully
 * materialized array — callers that need streaming should buffer and call
 * `rollup` per batch.
 */
export interface UsageRollupService {
  rollup(args: UsageRollupArgs): readonly UsageRollup[];
  rollupAll(events: readonly UsageEvent[]): readonly UsageRollup[];
}

const ALL_KEYS: readonly UsageRollupKey[] = [
  "mission",
  "project",
  "runtime",
  "provider",
  "model",
  "day"
];

const UNATTRIBUTED = "(unattributed)";

/**
 * Sentinel returned by `extractDimension` when an event should be skipped
 * (i.e. dimension is null and `includeUnattributed` is false).
 */
const SKIP = Symbol("skip-event");

interface MutableRollupAccumulator {
  groupBy: UsageRollupKey;
  dimension: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  eventCount: number;
  windowStart: string;
  windowEnd: string;
}

export class InMemoryUsageRollupService implements UsageRollupService {
  public rollup(args: UsageRollupArgs): readonly UsageRollup[] {
    try {
      return this.rollupInternal(args);
    } catch (err) {
      // Backend logging: surface full traceback to terminal.
      console.error("[UsageRollupService.rollup] failed", err);
      throw err;
    }
  }

  public rollupAll(events: readonly UsageEvent[]): readonly UsageRollup[] {
    const out: UsageRollup[] = [];
    for (const key of ALL_KEYS) {
      out.push(...this.rollup({ events, groupBy: key }));
    }
    return out;
  }

  private rollupInternal(args: UsageRollupArgs): readonly UsageRollup[] {
    const { events, groupBy, window } = args;
    const includeUnattributed = args.includeUnattributed === true;
    const accumulators = new Map<string, MutableRollupAccumulator>();

    for (const event of events) {
      if (window !== undefined && !withinWindow(event.occurredAt, window)) {
        continue;
      }
      const dim = extractDimension(event, groupBy, includeUnattributed);
      if (dim === SKIP) {
        continue;
      }
      const existing = accumulators.get(dim);
      const cost = event.costUsd ?? 0;
      if (existing === undefined) {
        accumulators.set(dim, {
          groupBy,
          dimension: dim,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          cacheReadTokens: event.cacheReadTokens,
          cacheWriteTokens: event.cacheWriteTokens,
          costUsd: cost,
          eventCount: 1,
          windowStart: event.occurredAt,
          windowEnd: event.occurredAt
        });
        continue;
      }
      existing.inputTokens += event.inputTokens;
      existing.outputTokens += event.outputTokens;
      existing.cacheReadTokens += event.cacheReadTokens;
      existing.cacheWriteTokens += event.cacheWriteTokens;
      existing.costUsd += cost;
      existing.eventCount += 1;
      if (event.occurredAt < existing.windowStart) {
        existing.windowStart = event.occurredAt;
      }
      if (event.occurredAt > existing.windowEnd) {
        existing.windowEnd = event.occurredAt;
      }
    }

    const rollups: UsageRollup[] = [];
    for (const acc of accumulators.values()) {
      rollups.push({
        groupBy: acc.groupBy,
        dimension: acc.dimension,
        inputTokens: acc.inputTokens,
        outputTokens: acc.outputTokens,
        cacheReadTokens: acc.cacheReadTokens,
        cacheWriteTokens: acc.cacheWriteTokens,
        costUsd: acc.costUsd,
        eventCount: acc.eventCount,
        windowStart: acc.windowStart,
        windowEnd: acc.windowEnd
      });
    }

    // Day grouping is already lexicographic-ascending = chronological because
    // dimensions are `YYYY-MM-DD`. All other keys sort lexicographically too.
    rollups.sort((a, b) => (a.dimension < b.dimension ? -1 : a.dimension > b.dimension ? 1 : 0));
    return rollups;
  }
}

function withinWindow(occurredAt: string, window: UsageRollupWindow): boolean {
  return occurredAt >= window.start && occurredAt <= window.end;
}

function extractDimension(
  event: UsageEvent,
  groupBy: UsageRollupKey,
  includeUnattributed: boolean
): string | typeof SKIP {
  switch (groupBy) {
    case "mission":
      return nullableDim(event.missionId, includeUnattributed);
    case "project":
      return nullableDim(event.projectId, includeUnattributed);
    case "runtime":
      return event.runtime;
    case "provider":
      return event.provider;
    case "model":
      return nullableDim(event.model, includeUnattributed);
    case "day":
      return truncateToUtcDay(event.occurredAt);
  }
}

function nullableDim(value: string | null, includeUnattributed: boolean): string | typeof SKIP {
  if (value === null) {
    return includeUnattributed ? UNATTRIBUTED : SKIP;
  }
  return value;
}

/**
 * Truncate an ISO-8601 timestamp to its UTC `YYYY-MM-DD` calendar date.
 * Uses `Date.prototype.toISOString` to coerce to UTC even when the input
 * carries a non-zero offset (e.g. `2026-04-26T23:00:00-04:00` -> `2026-04-27`).
 */
function truncateToUtcDay(occurredAt: string): string {
  const ms = Date.parse(occurredAt);
  if (Number.isNaN(ms)) {
    // Fall back to lexicographic prefix when parsing fails so we never throw
    // on a malformed event during a long batch rollup.
    return occurredAt.slice(0, 10);
  }
  const iso = new Date(ms).toISOString();
  return iso.slice(0, 10);
}
