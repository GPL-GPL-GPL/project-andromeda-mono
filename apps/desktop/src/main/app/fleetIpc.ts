import { ipcMain, type BrowserWindow } from "electron";

import type {
  ExecutionRunStore,
  FleetCompiler,
  FleetRunner,
  FleetStore,
  MissionStore
} from "@andromeda/runtime";
import { parseSpec, SpecParseError } from "@andromeda/runtime";
import type { FleetRun, Mission, MissionStatus } from "@andromeda/shared/domain/types";
import {
  fleetIpcChannels,
  type FleetAbortLaneRequestPayload,
  type FleetAbortLaneResponsePayload,
  type FleetAbortRunRequestPayload,
  type FleetAbortRunResponsePayload,
  type FleetCompileRequestPayload,
  type FleetCompileResponsePayload,
  type FleetParseSpecRequestPayload,
  type FleetParseSpecResponsePayload,
  type FleetGetRequestPayload,
  type FleetGetResponsePayload,
  type FleetIpcChannel,
  type FleetListResponsePayload,
  type FleetRunCompatibilityPayload,
  type FleetStartRequestPayload,
  type FleetStartResponsePayload
} from "@andromeda/shared/ipc/fleetChannels";

type ExecutionRunLookupStore = Pick<ExecutionRunStore, "listRuns" | "listNodes">;

export interface FleetIpcDependencies {
  readonly fleetRunner: FleetRunner;
  readonly fleetStore: FleetStore;
  readonly missionStore: MissionStore;
  readonly fleetCompiler: FleetCompiler;
  readonly executionRunStore?: ExecutionRunLookupStore;
  readonly mainWindow?: BrowserWindow | null;
}

interface OkResponse<TChannel extends FleetIpcChannel, TData> {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
}

interface ErrResponse<TChannel extends FleetIpcChannel> {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
}

const FLEET_EVENT_CHANNEL = "andromeda:fleet:event";

interface FleetEventPayload {
  readonly fleetRunId: string;
  readonly missionId: string;
  readonly status: MissionStatus;
}

interface FleetExecutionRunIndex {
  readonly byLegacyFleetRunId: ReadonlyMap<string, string>;
  readonly byLegacyMissionId: ReadonlyMap<string, string>;
}

/**
 * IPC bridge for the Fleet runtime. Mirrors `MissionIpc` shape.
 *
 * `start` is fire-and-forget from the renderer's perspective: the IPC
 * resolves with the fleetRunId once the run is initialized; the wave
 * loop continues in the background. The renderer polls `list` / `get`
 * or subscribes to `andromeda:fleet:event` (pushed whenever any fleet
 * mission transitions status) for live updates.
 */
export class FleetIpc {
  private mainWindow: BrowserWindow | null;
  private unsubscribeMissionEvents: (() => void) | null = null;

  public constructor(private readonly deps: FleetIpcDependencies) {
    this.mainWindow = deps.mainWindow ?? null;
  }

  public setMainWindow(window: BrowserWindow | null): void {
    this.mainWindow = window;
  }

  public register(): void {
    ipcMain.handle(
      fleetIpcChannels.start,
      async (_e, payload: FleetStartRequestPayload) => this.handleStart(payload)
    );
    ipcMain.handle(fleetIpcChannels.list, async () => this.handleList());
    ipcMain.handle(
      fleetIpcChannels.get,
      async (_e, payload: FleetGetRequestPayload) => this.handleGet(payload)
    );
    ipcMain.handle(
      fleetIpcChannels.abortLane,
      async (_e, payload: FleetAbortLaneRequestPayload) =>
        this.handleAbortLane(payload)
    );
    ipcMain.handle(
      fleetIpcChannels.abortRun,
      async (_e, payload: FleetAbortRunRequestPayload) =>
        this.handleAbortRun(payload)
    );
    ipcMain.handle(
      fleetIpcChannels.compile,
      async (_e, payload: FleetCompileRequestPayload) => this.handleCompile(payload)
    );
    ipcMain.handle(
      fleetIpcChannels.parseSpec,
      async (_e, payload: FleetParseSpecRequestPayload) => this.handleParseSpec(payload)
    );

    // Subscribe once to mission transitions; rebroadcast any fleet-mission
    // change as a fleet:event push for live renderer updates.
    this.unsubscribeMissionEvents = this.deps.missionStore.onTransition(
      (mission: Mission) => {
        if (mission.fleetRunId === undefined) return;
        const payload: FleetEventPayload = {
          fleetRunId: mission.fleetRunId,
          missionId: mission.id,
          status: mission.status
        };
        this.mainWindow?.webContents.send(FLEET_EVENT_CHANNEL, payload);
      }
    );
  }

  public dispose(): void {
    this.unsubscribeMissionEvents?.();
    this.unsubscribeMissionEvents = null;
  }

  private async handleStart(
    payload: FleetStartRequestPayload
  ): Promise<
    | OkResponse<typeof fleetIpcChannels.start, FleetStartResponsePayload>
    | ErrResponse<typeof fleetIpcChannels.start>
  > {
    if (payload.target.kind === "newProject") {
      return {
        ok: false,
        channel: fleetIpcChannels.start,
        error: "newProject target not implemented in V1"
      };
    }
    if (
      (payload.specPath === undefined || payload.specPath === "") &&
      (payload.specContent === undefined || payload.specContent === "")
    ) {
      return {
        ok: false,
        channel: fleetIpcChannels.start,
        error: "fleet:start requires either specPath or specContent."
      };
    }
    try {
      const spec =
        payload.specContent !== undefined && payload.specContent !== ""
          ? { content: payload.specContent }
          : { path: payload.specPath as string };
      // Resolve once the FleetRun is persisted and marked running; the wave
      // loop continues in FleetRunner's background task.
      const fleet = await this.deps.fleetRunner.startDetached(
        spec,
        payload.target,
        payload.options
      );
      const executionRunId = await this.resolveFleetExecutionRunId(fleet);
      return {
        ok: true,
        channel: fleetIpcChannels.start,
        data: {
          fleetRunId: fleet.id,
          ...(executionRunId !== undefined ? { executionRunId } : {})
        }
      };
    } catch (err) {
      return {
        ok: false,
        channel: fleetIpcChannels.start,
        error: (err as Error).message ?? String(err)
      };
    }
  }

  private async handleList(): Promise<
    | OkResponse<typeof fleetIpcChannels.list, FleetListResponsePayload>
    | ErrResponse<typeof fleetIpcChannels.list>
  > {
    try {
      const fleets = await this.deps.fleetStore.list();
      const fleetPayloads = await this.enrichFleetRuns(fleets);
      return {
        ok: true,
        channel: fleetIpcChannels.list,
        data: { fleets: fleetPayloads }
      };
    } catch (err) {
      return {
        ok: false,
        channel: fleetIpcChannels.list,
        error: (err as Error).message ?? String(err)
      };
    }
  }

  private async handleGet(
    payload: FleetGetRequestPayload
  ): Promise<
    | OkResponse<typeof fleetIpcChannels.get, FleetGetResponsePayload>
    | ErrResponse<typeof fleetIpcChannels.get>
  > {
    try {
      const fleet = await this.deps.fleetStore.get(payload.fleetRunId);
      const allMissions = await this.deps.missionStore.list({});
      const missions = allMissions.filter((m) => m.fleetRunId === payload.fleetRunId);
      const fleetPayload =
        fleet === null ? null : await this.enrichFleetRun(fleet, missions);
      const executionRunId = fleetPayload?.executionRunId;
      return {
        ok: true,
        channel: fleetIpcChannels.get,
        data: {
          fleet: fleetPayload,
          missions,
          ...(executionRunId !== undefined ? { executionRunId } : {})
        }
      };
    } catch (err) {
      return {
        ok: false,
        channel: fleetIpcChannels.get,
        error: (err as Error).message ?? String(err)
      };
    }
  }

  private async enrichFleetRun(
    fleet: FleetRun,
    missions: readonly Mission[]
  ): Promise<FleetRunCompatibilityPayload> {
    const executionRunId = await this.resolveFleetExecutionRunId(fleet, missions);
    return withExecutionRunId(fleet, executionRunId);
  }

  private async enrichFleetRuns(
    fleets: readonly FleetRun[]
  ): Promise<readonly FleetRunCompatibilityPayload[]> {
    if (fleets.length === 0) {
      return fleets;
    }
    const index = await this.safeBuildExecutionRunIndex();
    const missions = index === null ? [] : await this.safeListMissionsForInference();
    return fleets.map((fleet) =>
      withExecutionRunId(
        fleet,
        this.resolveFleetExecutionRunIdFromIndex(fleet, missions, index)
      )
    );
  }

  private async resolveFleetExecutionRunId(
    fleet: FleetRun,
    missions: readonly Mission[] = []
  ): Promise<string | undefined> {
    const index = await this.safeBuildExecutionRunIndex();
    return this.resolveFleetExecutionRunIdFromIndex(fleet, missions, index);
  }

  private resolveFleetExecutionRunIdFromIndex(
    fleet: FleetRun,
    missions: readonly Mission[],
    index: FleetExecutionRunIndex | null
  ): string | undefined {
    const existingFleetValue = extractExecutionRunId(fleet);
    if (existingFleetValue !== undefined) {
      return existingFleetValue;
    }
    const directMatch = index?.byLegacyFleetRunId.get(fleet.id);
    if (directMatch !== undefined) {
      return directMatch;
    }
    if (index === null) {
      return undefined;
    }

    const missionIds = collectFleetMissionIds(fleet, missions);
    if (missionIds.length === 0) {
      return undefined;
    }

    let inferredRunId: string | undefined;
    for (const missionId of missionIds) {
      const nodeRunId = index.byLegacyMissionId.get(missionId);
      if (nodeRunId === undefined) {
        return undefined;
      }
      if (inferredRunId === undefined) {
        inferredRunId = nodeRunId;
        continue;
      }
      if (inferredRunId !== nodeRunId) {
        return undefined;
      }
    }
    return inferredRunId;
  }

  private async safeBuildExecutionRunIndex(): Promise<FleetExecutionRunIndex | null> {
    const store = this.deps.executionRunStore;
    if (store === undefined) {
      return null;
    }
    try {
      const runs = await store.listRuns({ kind: "fleet" });
      const byLegacyFleetRunId = new Map<string, string>();
      const byLegacyMissionId = new Map<string, string>();
      for (const run of runs) {
        if (run.kind !== "fleet") {
          continue;
        }
        if (
          run.legacyFleetRunId !== undefined &&
          !byLegacyFleetRunId.has(run.legacyFleetRunId)
        ) {
          byLegacyFleetRunId.set(run.legacyFleetRunId, run.id);
        }
        const nodes = await store.listNodes(run.id);
        for (const node of nodes) {
          if (
            node.legacyMissionId !== undefined &&
            !byLegacyMissionId.has(node.legacyMissionId)
          ) {
            byLegacyMissionId.set(node.legacyMissionId, run.id);
          }
        }
      }
      return { byLegacyFleetRunId, byLegacyMissionId };
    } catch (error) {
      console.warn("FleetIpc: execution-run enrichment skipped", error);
      return null;
    }
  }

  private async safeListMissionsForInference(): Promise<readonly Mission[]> {
    try {
      return await this.deps.missionStore.list({});
    } catch (error) {
      console.warn("FleetIpc: execution-run mission inference skipped", error);
      return [];
    }
  }

  private async handleAbortLane(
    payload: FleetAbortLaneRequestPayload
  ): Promise<
    | OkResponse<typeof fleetIpcChannels.abortLane, FleetAbortLaneResponsePayload>
    | ErrResponse<typeof fleetIpcChannels.abortLane>
  > {
    try {
      await this.deps.fleetRunner.abortLane(payload.fleetRunId, payload.laneId);
      return {
        ok: true,
        channel: fleetIpcChannels.abortLane,
        data: { fleetRunId: payload.fleetRunId, laneId: payload.laneId }
      };
    } catch (err) {
      return {
        ok: false,
        channel: fleetIpcChannels.abortLane,
        error: (err as Error).message ?? String(err)
      };
    }
  }

  private async handleAbortRun(
    payload: FleetAbortRunRequestPayload
  ): Promise<
    | OkResponse<typeof fleetIpcChannels.abortRun, FleetAbortRunResponsePayload>
    | ErrResponse<typeof fleetIpcChannels.abortRun>
  > {
    try {
      await this.deps.fleetRunner.abortRun(payload.fleetRunId);
      return {
        ok: true,
        channel: fleetIpcChannels.abortRun,
        data: { fleetRunId: payload.fleetRunId }
      };
    } catch (err) {
      return {
        ok: false,
        channel: fleetIpcChannels.abortRun,
        error: (err as Error).message ?? String(err)
      };
    }
  }

  private async handleParseSpec(
    payload: FleetParseSpecRequestPayload
  ): Promise<
    | OkResponse<typeof fleetIpcChannels.parseSpec, FleetParseSpecResponsePayload>
    | ErrResponse<typeof fleetIpcChannels.parseSpec>
  > {
    if (typeof payload.specMarkdown !== "string" || payload.specMarkdown.trim().length === 0) {
      return {
        ok: false,
        channel: fleetIpcChannels.parseSpec,
        error: "fleet:parseSpec requires non-empty specMarkdown."
      };
    }
    try {
      const lanes = parseSpec(payload.specMarkdown);
      const data: FleetParseSpecResponsePayload = {
        ok: true,
        lanesPreview: lanes.map((lane) => ({
          id: lane.id,
          title: lane.title,
          dependsOn: lane.dependsOn,
          softDeps: lane.softDeps,
          ownedPaths: lane.ownedPaths,
          agentBrief: lane.agentBrief,
          rawScope: lane.rawScope,
          sourceLine: lane.sourceLine
        }))
      };
      return { ok: true, channel: fleetIpcChannels.parseSpec, data };
    } catch (err) {
      const data: FleetParseSpecResponsePayload =
        err instanceof SpecParseError
          ? { ok: false, error: err.message, parseErrorLine: err.line }
          : { ok: false, error: (err as Error).message ?? String(err) };
      return { ok: true, channel: fleetIpcChannels.parseSpec, data };
    }
  }

  private async handleCompile(
    payload: FleetCompileRequestPayload
  ): Promise<
    | OkResponse<typeof fleetIpcChannels.compile, FleetCompileResponsePayload>
    | ErrResponse<typeof fleetIpcChannels.compile>
  > {
    if (typeof payload.prose !== "string" || payload.prose.trim().length === 0) {
      return {
        ok: false,
        channel: fleetIpcChannels.compile,
        error: "fleet:compile requires non-empty prose."
      };
    }
    try {
      const result = await this.deps.fleetCompiler.compile({
        prose: payload.prose,
        ...(payload.model !== undefined ? { model: payload.model } : {})
      });
      const data: FleetCompileResponsePayload = result.ok
        ? {
            ok: true,
            specMarkdown: result.specMarkdown,
            specPath: result.specPath,
            promptVersion: result.promptVersion,
            lanesPreview: result.lanes.map((lane) => ({
              id: lane.id,
              title: lane.title,
              dependsOn: lane.dependsOn,
              softDeps: lane.softDeps,
              ownedPaths: lane.ownedPaths,
              agentBrief: lane.agentBrief,
              rawScope: lane.rawScope,
              sourceLine: lane.sourceLine
            }))
          }
        : {
            ok: false,
            error: result.error,
            specMarkdown: result.specMarkdown,
            promptVersion: result.promptVersion,
            ...(result.parseErrorLine !== undefined
              ? { parseErrorLine: result.parseErrorLine }
              : {})
          };
      return {
        ok: true,
        channel: fleetIpcChannels.compile,
        data
      };
    } catch (err) {
      return {
        ok: false,
        channel: fleetIpcChannels.compile,
        error: (err as Error).message ?? String(err)
      };
    }
  }
}

function extractExecutionRunId(fleet: FleetRun): string | undefined {
  const value = (fleet as { readonly executionRunId?: unknown }).executionRunId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function withExecutionRunId(
  fleet: FleetRun,
  executionRunId: string | undefined
): FleetRunCompatibilityPayload {
  if (executionRunId === undefined) {
    return fleet;
  }
  return { ...fleet, executionRunId };
}

function collectFleetMissionIds(
  fleet: FleetRun,
  missions: readonly Mission[]
): readonly string[] {
  const ids = new Set<string>();
  const add = (missionId: string | undefined): void => {
    if (missionId !== undefined && missionId.length > 0) {
      ids.add(missionId);
    }
  };

  for (const missionId of fleet.missionIds) {
    add(missionId);
  }
  for (const wave of fleet.waves) {
    for (const missionId of wave.missionIds) {
      add(missionId);
    }
  }

  const explicitIds = new Set(ids);
  for (const mission of missions) {
    if (mission.fleetRunId === fleet.id || explicitIds.has(mission.id)) {
      add(mission.id);
    }
  }
  return Array.from(ids);
}
