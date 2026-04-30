import type {
  FleetRun,
  FleetTarget,
  Mission,
  ModelSelection
} from "@andromeda/shared/domain/types";

/**
 * Channel name constants for the Fleet runtime IPC surface. Mirrors
 * `missionIpcChannels` in shape and naming convention; string values are
 * stable contracts shared between main and renderer.
 */
export const fleetIpcChannels = {
  start: "andromeda:fleet:start",
  list: "andromeda:fleet:list",
  get: "andromeda:fleet:get",
  abortLane: "andromeda:fleet:abortLane",
  abortRun: "andromeda:fleet:abortRun",
  compile: "andromeda:fleet:compile",
  parseSpec: "andromeda:fleet:parseSpec"
} as const;

export type FleetIpcChannel = (typeof fleetIpcChannels)[keyof typeof fleetIpcChannels];

// ---------------------------------------------------------------------------
// FleetStartOptions
// ---------------------------------------------------------------------------

/**
 * Operator-tunable knobs for a fleet run. Mirrors the CLI deployer's
 * DeployOptions minus repoRoot/specPath (those come via the request envelope)
 * and minus dryRun (renderer doesn't need it).
 */
export interface FleetStartOptions {
  readonly forceReset?: boolean;
  readonly keepWorktrees?: boolean;
  readonly maxParallel?: number;
  readonly resumeFromWave?: number;
  readonly only?: readonly string[];
  readonly integrationBranch?: string;
  readonly model?: string;
}

export interface FleetRunCompatibilityPayload extends FleetRun {
  readonly executionRunId?: string;
}

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

export interface FleetStartRequestPayload {
  /**
   * Either `specPath` (existing markdown file on disk) or `specContent`
   * (inline markdown — e.g. compiler output) MUST be set, never both.
   * The runner persists `specContent` to .claude/fleets/inline-<ts>.md.
   */
  readonly specPath?: string;
  readonly specContent?: string;
  readonly target: FleetTarget;
  readonly options: FleetStartOptions;
}

export interface FleetListRequestPayload {
  readonly status?: FleetRun["status"];
}

export interface FleetGetRequestPayload {
  readonly fleetRunId: string;
}

export interface FleetAbortLaneRequestPayload {
  readonly fleetRunId: string;
  readonly laneId: string;
}

export interface FleetAbortRunRequestPayload {
  readonly fleetRunId: string;
}

export interface FleetCompileRequestPayload {
  readonly prose: string;
  readonly model?: string;
}

/**
 * Lane preview shape sent back to the renderer alongside the raw spec.
 * Lets FleetOrchestrator render the wave map without re-parsing the
 * markdown in the renderer process.
 */
export interface FleetCompileLanePreview {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly softDeps: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly agentBrief: string;
  readonly rawScope: string;
  readonly sourceLine: number;
  readonly modelSelection?: ModelSelection;
}

export interface FleetParseSpecRequestPayload {
  readonly specMarkdown: string;
}

export type FleetParseSpecResponsePayload =
  | {
      readonly ok: true;
      readonly lanesPreview: readonly FleetCompileLanePreview[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly parseErrorLine?: number;
    };

// ---------------------------------------------------------------------------
// Response payloads
// ---------------------------------------------------------------------------

export interface FleetStartResponsePayload {
  readonly fleetRunId: string;
  readonly executionRunId?: string;
}

export interface FleetListResponsePayload {
  readonly fleets: readonly FleetRunCompatibilityPayload[];
}

export interface FleetGetResponsePayload {
  readonly fleet: FleetRunCompatibilityPayload | null;
  readonly missions: readonly Mission[];
  readonly executionRunId?: string;
}

export interface FleetAbortLaneResponsePayload {
  readonly fleetRunId: string;
  readonly laneId: string;
}

export interface FleetAbortRunResponsePayload {
  readonly fleetRunId: string;
}

export type FleetCompileResponsePayload =
  | {
      readonly ok: true;
      readonly specMarkdown: string;
      readonly specPath: string;
      readonly lanesPreview: readonly FleetCompileLanePreview[];
      readonly promptVersion: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly specMarkdown: string;
      readonly parseErrorLine?: number;
      readonly promptVersion: string;
    };

// ---------------------------------------------------------------------------
// Discriminated request/response unions keyed on `channel`
// ---------------------------------------------------------------------------

export type FleetIpcRequest =
  | { readonly channel: typeof fleetIpcChannels.start; readonly payload: FleetStartRequestPayload }
  | { readonly channel: typeof fleetIpcChannels.list; readonly payload: FleetListRequestPayload }
  | { readonly channel: typeof fleetIpcChannels.get; readonly payload: FleetGetRequestPayload }
  | { readonly channel: typeof fleetIpcChannels.abortLane; readonly payload: FleetAbortLaneRequestPayload }
  | { readonly channel: typeof fleetIpcChannels.abortRun; readonly payload: FleetAbortRunRequestPayload }
  | { readonly channel: typeof fleetIpcChannels.compile; readonly payload: FleetCompileRequestPayload }
  | { readonly channel: typeof fleetIpcChannels.parseSpec; readonly payload: FleetParseSpecRequestPayload };

export type FleetIpcSuccess<TChannel extends FleetIpcChannel, TData> = {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
};

export type FleetIpcFailure<TChannel extends FleetIpcChannel> = {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
};

export type FleetIpcResponse =
  | FleetIpcSuccess<typeof fleetIpcChannels.start, FleetStartResponsePayload>
  | FleetIpcFailure<typeof fleetIpcChannels.start>
  | FleetIpcSuccess<typeof fleetIpcChannels.list, FleetListResponsePayload>
  | FleetIpcFailure<typeof fleetIpcChannels.list>
  | FleetIpcSuccess<typeof fleetIpcChannels.get, FleetGetResponsePayload>
  | FleetIpcFailure<typeof fleetIpcChannels.get>
  | FleetIpcSuccess<typeof fleetIpcChannels.abortLane, FleetAbortLaneResponsePayload>
  | FleetIpcFailure<typeof fleetIpcChannels.abortLane>
  | FleetIpcSuccess<typeof fleetIpcChannels.abortRun, FleetAbortRunResponsePayload>
  | FleetIpcFailure<typeof fleetIpcChannels.abortRun>
  | FleetIpcSuccess<typeof fleetIpcChannels.compile, FleetCompileResponsePayload>
  | FleetIpcFailure<typeof fleetIpcChannels.compile>
  | FleetIpcSuccess<typeof fleetIpcChannels.parseSpec, FleetParseSpecResponsePayload>
  | FleetIpcFailure<typeof fleetIpcChannels.parseSpec>;

// ---------------------------------------------------------------------------
// Push event channel (main -> renderer)
// ---------------------------------------------------------------------------

export const FLEET_EVENT_CHANNEL = "andromeda:fleet:event";

export interface FleetEventPayload {
  readonly fleetRunId: string;
  readonly missionId: string;
  readonly status: import("@andromeda/shared/domain/types").MissionStatus;
}

// ---------------------------------------------------------------------------
// Preload-facing API surface (typed for renderer consumption)
// ---------------------------------------------------------------------------

export interface FleetPreloadApi {
  start(
    payload: FleetStartRequestPayload
  ): Promise<
    | FleetIpcSuccess<typeof fleetIpcChannels.start, FleetStartResponsePayload>
    | FleetIpcFailure<typeof fleetIpcChannels.start>
  >;
  list(): Promise<
    | FleetIpcSuccess<typeof fleetIpcChannels.list, FleetListResponsePayload>
    | FleetIpcFailure<typeof fleetIpcChannels.list>
  >;
  get(
    payload: FleetGetRequestPayload
  ): Promise<
    | FleetIpcSuccess<typeof fleetIpcChannels.get, FleetGetResponsePayload>
    | FleetIpcFailure<typeof fleetIpcChannels.get>
  >;
  abortLane(
    payload: FleetAbortLaneRequestPayload
  ): Promise<
    | FleetIpcSuccess<typeof fleetIpcChannels.abortLane, FleetAbortLaneResponsePayload>
    | FleetIpcFailure<typeof fleetIpcChannels.abortLane>
  >;
  abortRun(
    payload: FleetAbortRunRequestPayload
  ): Promise<
    | FleetIpcSuccess<typeof fleetIpcChannels.abortRun, FleetAbortRunResponsePayload>
    | FleetIpcFailure<typeof fleetIpcChannels.abortRun>
  >;
  compile(
    payload: FleetCompileRequestPayload
  ): Promise<
    | FleetIpcSuccess<typeof fleetIpcChannels.compile, FleetCompileResponsePayload>
    | FleetIpcFailure<typeof fleetIpcChannels.compile>
  >;
  parseSpec(
    payload: FleetParseSpecRequestPayload
  ): Promise<
    | FleetIpcSuccess<typeof fleetIpcChannels.parseSpec, FleetParseSpecResponsePayload>
    | FleetIpcFailure<typeof fleetIpcChannels.parseSpec>
  >;
  /**
   * Subscribe to fleet:event push notifications. Returns an unsubscribe
   * function. Listeners fire whenever a fleet-grouped mission transitions
   * status, so the renderer can re-fetch fleet state without polling.
   */
  onEvent(listener: (payload: FleetEventPayload) => void): () => void;
}
