import { ipcMain, type BrowserWindow } from "electron";

import type { FleetRunner, FleetStore, MissionStore } from "@andromeda/runtime";
import type { Mission, MissionStatus } from "@andromeda/shared/domain/types";
import {
  fleetIpcChannels,
  type FleetAbortLaneRequestPayload,
  type FleetAbortLaneResponsePayload,
  type FleetAbortRunRequestPayload,
  type FleetAbortRunResponsePayload,
  type FleetGetRequestPayload,
  type FleetGetResponsePayload,
  type FleetIpcChannel,
  type FleetListResponsePayload,
  type FleetStartRequestPayload,
  type FleetStartResponsePayload
} from "@andromeda/shared/ipc/fleetChannels";

export interface FleetIpcDependencies {
  readonly fleetRunner: FleetRunner;
  readonly fleetStore: FleetStore;
  readonly missionStore: MissionStore;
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
      // Kick the runner; do not await the full wave loop. Resolve the IPC as
      // soon as we have the fleetRunId so the renderer can navigate to the
      // detail view; subsequent state arrives via fleet:event pushes + polls.
      const startPromise = this.deps.fleetRunner.start(
        spec,
        payload.target,
        payload.options
      );
      // Capture the fleetRunId via fleetStore.list polling — runner persists
      // the FleetRun before its first await.
      // Simpler: await the first persistence (which happens before any
      // long-running step). Since runner.start awaits createIntegrationBranch
      // and fleetStore.create early, the easiest correct thing is to await
      // the whole start(). Lane execution is fast for the parser/spawn part;
      // the long wait is the per-mission stream. To stay non-blocking,
      // race against a short timeout that captures the fleetId from the
      // most recent fleetStore.list() call.
      // For V1 simplicity: await the full call. Renderer shows a spinner.
      // (Background-await variant is a follow-up.)
      const fleet = await startPromise;
      return {
        ok: true,
        channel: fleetIpcChannels.start,
        data: { fleetRunId: fleet.id }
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
      return {
        ok: true,
        channel: fleetIpcChannels.list,
        data: { fleets }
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
      return {
        ok: true,
        channel: fleetIpcChannels.get,
        data: { fleet, missions }
      };
    } catch (err) {
      return {
        ok: false,
        channel: fleetIpcChannels.get,
        error: (err as Error).message ?? String(err)
      };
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
}
