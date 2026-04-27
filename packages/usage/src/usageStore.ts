import type { UsageEvent, UsageQueryFilter } from "./types";

/**
 * Append-only persistence for usage events.
 *
 * Contract: `add` / `addBatch` are the only mutations. There is no `update`
 * or `delete` surface — corrections are recorded as additional events. This
 * aligns with the history-store realm guarantees from Phase 0 and lets
 * rollups be recomputed deterministically from the raw event log.
 *
 * Round 2 ships an in-memory implementation (`SqliteUsageStore` below, named
 * for the eventual sql.js backing store; Round 3 will replace the internal
 * map with persisted rows without changing the public surface).
 */
export interface UsageStore {
  add(event: UsageEvent): void;
  addBatch(events: Iterable<UsageEvent>): void;
  query(filter: UsageQueryFilter): readonly UsageEvent[];
  /**
   * Phase 7 retention sweeper hook. Removes events whose `occurredAt` is
   * strictly less than `thresholdIso` and returns the deletion count.
   * `add`/`addBatch` remain the only mutation paths in normal operation —
   * this method is documented for the retention sweeper only.
   */
  purgeOlderThan(thresholdIso: string): number;
}

/**
 * In-memory `UsageStore` keyed by event id. Insertion preserves first-write-wins
 * — re-adding the same id is a no-op so importer reruns are idempotent.
 *
 * Round 3 will swap the internal `Map` for a sql.js-backed table while keeping
 * this name and the public method shape intact.
 */
export class SqliteUsageStore implements UsageStore {
  private readonly events = new Map<string, UsageEvent>();

  public add(event: UsageEvent): void {
    if (this.events.has(event.id)) {
      return;
    }
    this.events.set(event.id, event);
  }

  public addBatch(events: Iterable<UsageEvent>): void {
    for (const event of events) {
      this.add(event);
    }
  }

  public purgeOlderThan(thresholdIso: string): number {
    let removed = 0;
    for (const [id, event] of this.events) {
      if (event.occurredAt < thresholdIso) {
        this.events.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public query(filter: UsageQueryFilter): readonly UsageEvent[] {
    const results: UsageEvent[] = [];
    for (const event of this.events.values()) {
      if (!matchesFilter(event, filter)) {
        continue;
      }
      results.push(event);
    }
    // Stable chronological order is the most useful default for downstream
    // rollups; ties broken by id so the result is deterministic.
    results.sort((a, b) => {
      if (a.occurredAt !== b.occurredAt) {
        return a.occurredAt < b.occurredAt ? -1 : 1;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return results;
  }
}

function matchesFilter(event: UsageEvent, filter: UsageQueryFilter): boolean {
  if (filter.missionId !== undefined && event.missionId !== filter.missionId) {
    return false;
  }
  if (filter.projectId !== undefined && event.projectId !== filter.projectId) {
    return false;
  }
  if (filter.runtime !== undefined && event.runtime !== filter.runtime) {
    return false;
  }
  if (filter.provider !== undefined && event.provider !== filter.provider) {
    return false;
  }
  if (filter.model !== undefined && event.model !== filter.model) {
    return false;
  }
  if (filter.dateRange !== undefined) {
    if (event.occurredAt < filter.dateRange.start) {
      return false;
    }
    if (event.occurredAt > filter.dateRange.end) {
      return false;
    }
  }
  return true;
}
