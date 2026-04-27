import type {
  Mission,
  MissionAuditEntry,
  MissionStatus,
  WorkerRole,
  WorkerRuntime,
  WorkerUnit
} from "@andromeda/shared/domain/types";

/**
 * Channel name constants for the Phase 3 mission IPC surface. The string values
 * are stable contracts shared between main and renderer; never reuse one of
 * these names for an unrelated channel.
 */
export const missionIpcChannels = {
  create: "andromeda:mission:create",
  start: "andromeda:mission:start",
  stop: "andromeda:mission:stop",
  list: "andromeda:mission:list",
  transition: "andromeda:mission:transition"
} as const;

export type MissionIpcChannel = (typeof missionIpcChannels)[keyof typeof missionIpcChannels];

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

export interface MissionCreateRequestPayload {
  readonly targetStarId: string;
  readonly prompt: string;
  readonly runtime: WorkerRuntime;
  readonly role: WorkerRole;
  readonly sandboxMode: Mission["sandboxMode"];
  readonly worktreePath?: string | null;
  readonly contextPolicyId?: string;
  readonly memoryLinkIds?: readonly string[];
}

export interface MissionStartRequestPayload {
  readonly missionId: string;
}

export interface MissionStopRequestPayload {
  readonly missionId: string;
  readonly workerId: string;
}

export interface MissionListRequestPayload {
  readonly status?: MissionStatus;
  readonly runtime?: WorkerRuntime;
  readonly targetStarId?: string;
}

export interface MissionTransitionRequestPayload {
  readonly missionId: string;
  readonly nextStatus: MissionStatus;
}

// ---------------------------------------------------------------------------
// Response payloads
// ---------------------------------------------------------------------------

export interface MissionCreateResponsePayload {
  readonly mission: Mission;
}

export interface MissionStartResponsePayload {
  readonly mission: Mission;
  readonly worker: WorkerUnit;
  readonly worktreePath: string;
  readonly auditEntries: readonly MissionAuditEntry[];
}

export interface MissionStopResponsePayload {
  readonly mission: Mission;
  readonly auditEntries: readonly MissionAuditEntry[];
}

export interface MissionListResponsePayload {
  readonly missions: readonly Mission[];
}

export interface MissionTransitionResponsePayload {
  readonly mission: Mission;
}

// ---------------------------------------------------------------------------
// Discriminated request/response unions keyed on `channel`
// ---------------------------------------------------------------------------

export type MissionIpcRequest =
  | { readonly channel: typeof missionIpcChannels.create; readonly payload: MissionCreateRequestPayload }
  | { readonly channel: typeof missionIpcChannels.start; readonly payload: MissionStartRequestPayload }
  | { readonly channel: typeof missionIpcChannels.stop; readonly payload: MissionStopRequestPayload }
  | { readonly channel: typeof missionIpcChannels.list; readonly payload: MissionListRequestPayload }
  | {
      readonly channel: typeof missionIpcChannels.transition;
      readonly payload: MissionTransitionRequestPayload;
    };

export type MissionIpcSuccess<TChannel extends MissionIpcChannel, TData> = {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
};

export type MissionIpcFailure<TChannel extends MissionIpcChannel> = {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
};

export type MissionIpcResponse =
  | MissionIpcSuccess<typeof missionIpcChannels.create, MissionCreateResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.create>
  | MissionIpcSuccess<typeof missionIpcChannels.start, MissionStartResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.start>
  | MissionIpcSuccess<typeof missionIpcChannels.stop, MissionStopResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.stop>
  | MissionIpcSuccess<typeof missionIpcChannels.list, MissionListResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.list>
  | MissionIpcSuccess<typeof missionIpcChannels.transition, MissionTransitionResponsePayload>
  | MissionIpcFailure<typeof missionIpcChannels.transition>;

// ---------------------------------------------------------------------------
// Preload-facing API surface (typed for renderer consumption)
// ---------------------------------------------------------------------------

export interface MissionPreloadApi {
  create(
    payload: MissionCreateRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.create, MissionCreateResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.create>
  >;
  start(
    payload: MissionStartRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.start, MissionStartResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.start>
  >;
  stop(
    payload: MissionStopRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.stop, MissionStopResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.stop>
  >;
  list(
    payload?: MissionListRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.list, MissionListResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.list>
  >;
  transition(
    payload: MissionTransitionRequestPayload
  ): Promise<
    | MissionIpcSuccess<typeof missionIpcChannels.transition, MissionTransitionResponsePayload>
    | MissionIpcFailure<typeof missionIpcChannels.transition>
  >;
}
