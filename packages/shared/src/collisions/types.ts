/**
 * Collision domain types shared between the main process collision services
 * and the renderer collision overlay. Imported via `@andromeda/shared/collisions/types`.
 */

/**
 * The kind of filesystem touch that the tracker observed. Reads do not in
 * themselves create collisions but are recorded so policies that reason about
 * read-after-write or stale-cache scenarios can opt in.
 */
export type FileTouchKind = "read" | "write" | "delete";

export interface FileTouchEvent {
  readonly id: string;
  readonly workerId: string;
  readonly missionId: string;
  readonly projectId: string;
  readonly path: string;
  readonly kind: FileTouchKind;
  readonly occurredAt: string;
}

/**
 * Severity escalation for a collision zone. `info` is purely advisory; the
 * renderer overlay still draws the zone but does not block work. `attention`
 * surfaces a blocker badge on the affected stars. `blocked` halts the
 * second-writer worker until a reviewer resolves the zone.
 */
export type CollisionSeverity = "info" | "attention" | "blocked";

export interface CollisionZone {
  readonly id: string;
  readonly projectId: string;
  readonly missionIds: readonly string[];
  readonly workerIds: readonly string[];
  readonly paths: readonly string[];
  readonly severity: CollisionSeverity;
  readonly firstDetectedAt: string;
  readonly resolvedAt: string | null;
}

/**
 * Policy for resolving collisions when more than one worker touches the same
 * monitored path. `warn` surfaces an overlay only; `block-second-writer`
 * pauses the second writer at touch time; `queue` defers the second write
 * until the first writer's mission transitions out of `running`.
 */
export type CollisionPolicyMode = "warn" | "block-second-writer" | "queue";

export interface CollisionPolicy {
  readonly id: string;
  readonly paths: readonly string[];
  readonly mode: CollisionPolicyMode;
}
