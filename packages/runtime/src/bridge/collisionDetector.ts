import { randomUUID } from "node:crypto";

import type {
  CollisionSeverity,
  CollisionZone,
  FileTouchEvent
} from "@andromeda/shared/collisions/types";

/**
 * Default sliding-window TTL for `FileTouchEvent`s. Touches older than this
 * are aged out and no longer contribute to collision detection. One hour
 * matches the default mission session length envisioned in the master plan.
 */
export const DEFAULT_TOUCH_TTL_MS = 60 * 60 * 1000;

export interface CollisionDetectorOptions {
  readonly touchTtlMs?: number;
  /**
   * When `now` is omitted, `Date.now()` is used. Tests inject a fixed clock.
   */
  readonly now?: () => number;
}

interface PathRecord {
  readonly path: string;
  readonly touches: FileTouchEvent[];
}

/**
 * Aggregates `FileTouchEvent`s and promotes overlapping write activity into
 * `CollisionZone`s. The detector keeps a path -> writer set mapping and ages
 * out events older than the configured window. Overwriting unmerged work
 * (subsequent write touches the same path while another mission is still
 * "writing" — i.e. has an open touch in the window) escalates the severity
 * from `attention` to `blocked`.
 */
export class CollisionDetector {
  private readonly touchTtlMs: number;
  private readonly now: () => number;
  private readonly byPath = new Map<string, PathRecord>();
  private readonly zonesByKey = new Map<string, CollisionZone>();
  private readonly subscribers: Array<(value: IteratorResult<readonly CollisionZone[]>) => void> = [];
  private readonly buffer: Array<readonly CollisionZone[]> = [];
  private closed = false;

  public constructor(options: CollisionDetectorOptions = {}) {
    this.touchTtlMs = options.touchTtlMs ?? DEFAULT_TOUCH_TTL_MS;
    this.now = options.now ?? ((): number => Date.now());
  }

  /**
   * Ingest a single file touch. Returns the current set of active collision
   * zones (after applying the new event). Callers can use this for synchronous
   * reactions in addition to subscribing to the async stream.
   */
  public observe(event: FileTouchEvent): readonly CollisionZone[] {
    this.ageOut();

    if (event.kind !== "write" && event.kind !== "delete") {
      // reads alone never create collisions; recorded for future read-after-
      // write policies but ignored here.
      return this.snapshotActiveZones();
    }

    const record = this.byPath.get(event.path) ?? { path: event.path, touches: [] };
    record.touches.push(event);
    this.byPath.set(event.path, record);

    const writerMissions = new Set<string>();
    const writerWorkers = new Set<string>();
    for (const t of record.touches) {
      if (t.kind === "write" || t.kind === "delete") {
        writerMissions.add(t.missionId);
        writerWorkers.add(t.workerId);
      }
    }

    if (writerMissions.size >= 2) {
      // Promote / update zone.
      const key = event.path;
      const existing = this.zonesByKey.get(key);
      const projectId = event.projectId;
      const firstDetectedAt = existing?.firstDetectedAt ?? event.occurredAt;
      // Severity: attention by default; blocked if the latest write follows
      // a different mission's write within the same TTL window (overwrite).
      const severity = this.computeSeverity(record.touches, event);
      const zone: CollisionZone = {
        id: existing?.id ?? randomUUID(),
        projectId,
        missionIds: [...writerMissions],
        workerIds: [...writerWorkers],
        paths: [event.path],
        severity,
        firstDetectedAt,
        resolvedAt: null
      };
      this.zonesByKey.set(key, zone);
    }

    const snapshot = this.snapshotActiveZones();
    this.publish(snapshot);
    return snapshot;
  }

  /**
   * Mark a zone as resolved (e.g. after a reviewer merges or the second
   * writer backs off). Resolved zones are removed from the active map.
   */
  public resolve(path: string): void {
    this.zonesByKey.delete(path);
    this.byPath.delete(path);
    this.publish(this.snapshotActiveZones());
  }

  /**
   * Close the async stream so consumers exit their for-await loops.
   */
  public close(): void {
    this.closed = true;
    while (this.subscribers.length > 0) {
      const resolver = this.subscribers.shift();
      if (resolver !== undefined) {
        resolver({ value: undefined, done: true });
      }
    }
  }

  /**
   * Async stream of collision-zone snapshots. Each emitted value is the full
   * active set after the most recent change. Consumers receive at least one
   * snapshot per change so re-renders can be coarse-grained.
   */
  public stream(): AsyncIterable<readonly CollisionZone[]> {
    return {
      [Symbol.asyncIterator]: (): AsyncIterator<readonly CollisionZone[]> => ({
        next: (): Promise<IteratorResult<readonly CollisionZone[]>> => {
          const buffered = this.buffer.shift();
          if (buffered !== undefined) {
            return Promise.resolve({ value: buffered, done: false });
          }
          if (this.closed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise<IteratorResult<readonly CollisionZone[]>>((resolve) => {
            this.subscribers.push(resolve);
          });
        }
      })
    };
  }

  /**
   * Synchronous accessor for the current active zones. Useful for tests.
   */
  public snapshot(): readonly CollisionZone[] {
    this.ageOut();
    return this.snapshotActiveZones();
  }

  private computeSeverity(touches: readonly FileTouchEvent[], latest: FileTouchEvent): CollisionSeverity {
    // If a previous write from a different mission exists within the window,
    // this write is "overwriting unmerged work" → escalate to blocked.
    for (const t of touches) {
      if (t === latest) continue;
      if (t.kind !== "write" && t.kind !== "delete") continue;
      if (t.missionId !== latest.missionId && t.occurredAt <= latest.occurredAt) {
        return "blocked";
      }
    }
    return "attention";
  }

  private ageOut(): void {
    const cutoffMs = this.now() - this.touchTtlMs;
    const cutoffIso = new Date(cutoffMs).toISOString();
    for (const [path, record] of this.byPath.entries()) {
      const fresh = record.touches.filter((t) => t.occurredAt >= cutoffIso);
      if (fresh.length === 0) {
        this.byPath.delete(path);
        if (this.zonesByKey.has(path)) {
          this.zonesByKey.delete(path);
        }
        continue;
      }
      if (fresh.length !== record.touches.length) {
        this.byPath.set(path, { path, touches: fresh });
        // Re-evaluate the zone — if writer count drops below 2, drop it.
        const writerMissions = new Set<string>();
        for (const t of fresh) {
          if (t.kind === "write" || t.kind === "delete") {
            writerMissions.add(t.missionId);
          }
        }
        if (writerMissions.size < 2) {
          this.zonesByKey.delete(path);
        }
      }
    }
  }

  private snapshotActiveZones(): readonly CollisionZone[] {
    return [...this.zonesByKey.values()];
  }

  private publish(snapshot: readonly CollisionZone[]): void {
    if (this.closed) return;
    const resolver = this.subscribers.shift();
    if (resolver !== undefined) {
      resolver({ value: snapshot, done: false });
      return;
    }
    this.buffer.push(snapshot);
  }
}
