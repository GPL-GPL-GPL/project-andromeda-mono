import { randomUUID } from "node:crypto";

import type { AndromedaEvent, Mission, WorkerRole } from "@andromeda/shared/domain/types";

/**
 * Collaboration patterns mined from the legacy `agent-bridge` project. Each
 * mode runs as a `CollaborationOrchestrator` implementation in this folder.
 *
 * - `pair`: two workers cooperating with explicit driver/navigator roles.
 * - `adversarial-review`: proposer/critic alternation for high-rigor changes.
 * - `relay`: sequential handoff with an explicit baton between workers.
 * - `swarm`: many workers with explicit per-path file ownership.
 */
export type CollaborationMode = "pair" | "adversarial-review" | "relay" | "swarm";

/** Branded identifier so renderer code cannot accidentally pass a mission id where a session is expected. */
export type CollaborationSessionId = string & { readonly __collaborationSession: unique symbol };

/**
 * Phase of a collaboration session. Maps to the planning-vs-write gate
 * declared in `planWritePhases.ts`. Workers are not permitted to issue write
 * actions while the session is in `planning`.
 */
export type CollaborationPhase = "planning" | "writing" | "reviewing";

/**
 * Per-worker role assignment inside a collaboration session. Distinct from
 * the global `WorkerRole` because mode-specific roles (driver/navigator,
 * proposer/critic, baton-holder) layer on top of the base role.
 */
export interface CollaborationRoleAssignment {
  readonly workerId: string;
  readonly missionId: string;
  readonly baseRole: WorkerRole;
  readonly modeRole: string;
}

export interface CollaborationStep {
  readonly index: number;
  readonly description: string;
  readonly requiredPhase: CollaborationPhase;
}

export interface CollaborationSession {
  readonly id: CollaborationSessionId;
  readonly mode: CollaborationMode;
  readonly missions: readonly Mission[];
  readonly assignments: readonly CollaborationRoleAssignment[];
  readonly currentStep: CollaborationStep;
  readonly currentPhase: CollaborationPhase;
  readonly startedAt: string;
}

export interface CollaborationOrchestrator {
  start(mode: CollaborationMode, missions: readonly Mission[]): Promise<CollaborationSessionId>;
  stop(sessionId: CollaborationSessionId): Promise<void>;
  getSession(sessionId: CollaborationSessionId): Promise<CollaborationSession | null>;
  streamEvents(sessionId: CollaborationSessionId): AsyncIterable<AndromedaEvent>;
}

/**
 * Allocate a freshly-branded `CollaborationSessionId`. Centralized so the
 * orchestrators don't each redeclare the brand cast.
 */
export function newCollaborationSessionId(): CollaborationSessionId {
  return randomUUID() as CollaborationSessionId;
}

/**
 * Internal record kept by orchestrators for each live session. Storing the
 * mutable `currentPhase` and `currentStep` separately from the immutable
 * `CollaborationSession` snapshot keeps `getSession` cheap.
 */
export interface CollaborationSessionRecord {
  readonly id: CollaborationSessionId;
  readonly mode: CollaborationMode;
  readonly missions: readonly Mission[];
  readonly assignments: readonly CollaborationRoleAssignment[];
  readonly startedAt: string;
  currentPhase: CollaborationPhase;
  currentStep: CollaborationStep;
  cancelled: boolean;
  events: AndromedaEvent[];
  eventResolvers: Array<(value: IteratorResult<AndromedaEvent>) => void>;
  closed: boolean;
}

/**
 * Abstract base shared by every `CollaborationOrchestrator` implementation.
 * Each subclass provides a `runSession` method that drives the mode-specific
 * lifecycle; the base class owns session bookkeeping, event fan-out, and
 * cancellation plumbing.
 *
 * Cancellation contract: `stop(sessionId)` flips `cancelled` to `true`, closes
 * the event iterable, and unblocks any consumer waiting on `streamEvents`.
 * Subclass `runSession` implementations must check `record.cancelled` between
 * adapter calls and emit a final `telemetry` event with `payload.cancelled`
 * when a stop is observed.
 */
export abstract class CollaborationOrchestratorBase implements CollaborationOrchestrator {
  protected readonly sessions = new Map<CollaborationSessionId, CollaborationSessionRecord>();

  public async start(
    mode: CollaborationMode,
    missions: readonly Mission[]
  ): Promise<CollaborationSessionId> {
    const assignments = this.buildAssignments(mode, missions);
    const id = newCollaborationSessionId();
    const startedAt = new Date().toISOString();
    const initialStep: CollaborationStep = {
      index: 0,
      description: `${mode} session opened`,
      requiredPhase: "planning"
    };
    const record: CollaborationSessionRecord = {
      id,
      mode,
      missions,
      assignments,
      startedAt,
      currentPhase: "planning",
      currentStep: initialStep,
      cancelled: false,
      events: [],
      eventResolvers: [],
      closed: false
    };
    this.sessions.set(id, record);

    // Fire-and-forget run loop; errors land on the event stream as `telemetry`
    // payloads with `error: true`. Returning the id immediately so callers can
    // begin consuming `streamEvents` without awaiting the entire session.
    void this.runSession(record).catch((error: unknown) => {
      console.error(`[${this.modeLabel(mode)}] session ${id} run loop crashed`, error);
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      this.emit(record, {
        id: randomUUID(),
        kind: "telemetry",
        occurredAt: new Date().toISOString(),
        projectId: null,
        missionId: null,
        workerId: null,
        payload: {
          mode,
          error: true,
          message: error instanceof Error ? error.message : String(error)
        }
      });
      this.closeStream(record);
    });

    return id;
  }

  public async stop(sessionId: CollaborationSessionId): Promise<void> {
    const record = this.sessions.get(sessionId);
    if (record === undefined) {
      return;
    }
    record.cancelled = true;
    await this.onStop(record);
    this.emit(record, {
      id: randomUUID(),
      kind: "telemetry",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId: null,
      workerId: null,
      payload: { mode: record.mode, cancelled: true }
    });
    this.closeStream(record);
  }

  public async getSession(sessionId: CollaborationSessionId): Promise<CollaborationSession | null> {
    const record = this.sessions.get(sessionId);
    if (record === undefined) {
      return null;
    }
    return {
      id: record.id,
      mode: record.mode,
      missions: record.missions,
      assignments: record.assignments,
      currentStep: record.currentStep,
      currentPhase: record.currentPhase,
      startedAt: record.startedAt
    };
  }

  public streamEvents(sessionId: CollaborationSessionId): AsyncIterable<AndromedaEvent> {
    const record = this.sessions.get(sessionId);
    if (record === undefined) {
      return emptyIterable();
    }
    return this.makeEventIterable(record);
  }

  /**
   * Subclass hook: implement the mode-specific session lifecycle. The base
   * class drives session bookkeeping, event fan-out, and cancellation; the
   * subclass is only responsible for emitting events via {@link emit} and
   * advancing phases via {@link advancePhase}.
   */
  protected abstract runSession(record: CollaborationSessionRecord): Promise<void>;

  /**
   * Subclass hook: build the per-worker role assignments. Default falls back
   * to a 1:1 mapping with no mode role; subclasses override for pair / adversarial-review / etc.
   */
  protected abstract buildAssignments(
    mode: CollaborationMode,
    missions: readonly Mission[]
  ): readonly CollaborationRoleAssignment[];

  /**
   * Optional subclass hook for stop()-time cleanup (releasing ownership,
   * stopping running adapters, etc). Default no-op.
   */
  protected onStop(_record: CollaborationSessionRecord): Promise<void> {
    return Promise.resolve();
  }

  /**
   * Subclass hook returning a short label used in log messages.
   */
  protected abstract modeLabel(mode: CollaborationMode): string;

  protected emit(record: CollaborationSessionRecord, event: AndromedaEvent): void {
    if (record.closed) {
      return;
    }
    const resolver = record.eventResolvers.shift();
    if (resolver !== undefined) {
      resolver({ value: event, done: false });
      return;
    }
    record.events.push(event);
  }

  protected advancePhase(
    record: CollaborationSessionRecord,
    nextPhase: CollaborationPhase,
    description: string
  ): void {
    record.currentPhase = nextPhase;
    record.currentStep = {
      index: record.currentStep.index + 1,
      description,
      requiredPhase: nextPhase
    };
  }

  protected closeStream(record: CollaborationSessionRecord): void {
    if (record.closed) {
      return;
    }
    record.closed = true;
    while (record.eventResolvers.length > 0) {
      const resolver = record.eventResolvers.shift();
      if (resolver !== undefined) {
        resolver({ value: undefined, done: true });
      }
    }
  }

  private makeEventIterable(record: CollaborationSessionRecord): AsyncIterable<AndromedaEvent> {
    return {
      [Symbol.asyncIterator]: (): AsyncIterator<AndromedaEvent> => ({
        next: (): Promise<IteratorResult<AndromedaEvent>> => {
          const buffered = record.events.shift();
          if (buffered !== undefined) {
            return Promise.resolve({ value: buffered, done: false });
          }
          if (record.closed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise<IteratorResult<AndromedaEvent>>((resolve) => {
            record.eventResolvers.push(resolve);
          });
        }
      })
    };
  }
}

function emptyIterable(): AsyncIterable<AndromedaEvent> {
  return {
    [Symbol.asyncIterator]: (): AsyncIterator<AndromedaEvent> => ({
      next: (): Promise<IteratorResult<AndromedaEvent>> =>
        Promise.resolve({ value: undefined, done: true })
    })
  };
}
