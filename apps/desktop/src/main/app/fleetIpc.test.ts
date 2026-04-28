import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  FleetCompiler,
  FleetRunner,
  FleetStore,
  MissionStore
} from "@andromeda/runtime";
import type { FleetRun } from "@andromeda/shared/domain/types";
import { fleetIpcChannels } from "@andromeda/shared/ipc/fleetChannels";

const { handleMock, handlers } = vi.hoisted(() => {
  const registeredHandlers = new Map<string, (...args: unknown[]) => unknown>();
  return {
    handlers: registeredHandlers,
    handleMock: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    })
  };
});

vi.mock("electron", () => ({
  ipcMain: {
    handle: handleMock
  }
}));

import { FleetIpc } from "./fleetIpc";

function fleetRun(): FleetRun {
  return {
    id: "fleet-1",
    specPath: "/tmp/fleet.md",
    integrationBranch: "fleet/run",
    baseSha: "base-sha",
    status: "running",
    waves: [],
    missionIds: [],
    createdAt: "2026-04-26T12:00:00.000Z"
  };
}

describe("FleetIpc", () => {
  beforeEach(() => {
    handlers.clear();
    handleMock.mockClear();
  });

  it("fleet:start uses startDetached and returns after run creation", async () => {
    const fleet = fleetRun();
    const startDetached = vi.fn(async () => fleet);
    const start = vi.fn(async () => ({ ...fleet, status: "succeeded" as const }));
    const missionStore = {
      onTransition: vi.fn(() => () => {}),
      list: vi.fn(async () => [])
    } as unknown as MissionStore;

    const ipc = new FleetIpc({
      fleetRunner: {
        start,
        startDetached
      } as unknown as FleetRunner,
      fleetStore: {
        list: vi.fn(async () => [fleet]),
        get: vi.fn(async () => fleet)
      } as unknown as FleetStore,
      missionStore,
      fleetCompiler: {
        compile: vi.fn()
      } as unknown as FleetCompiler,
      mainWindow: null
    });

    ipc.register();
    const handler = handlers.get(fleetIpcChannels.start);
    expect(handler).toBeDefined();
    if (handler === undefined) return;

    const response = await handler({}, {
      specContent: "# Fleet\n\n## Lane: L1\n",
      target: { kind: "home" },
      options: { maxParallel: 1 }
    });

    expect(startDetached).toHaveBeenCalledTimes(1);
    expect(startDetached).toHaveBeenCalledWith(
      { content: "# Fleet\n\n## Lane: L1\n" },
      { kind: "home" },
      { maxParallel: 1 }
    );
    expect(start).not.toHaveBeenCalled();
    expect(response).toEqual({
      ok: true,
      channel: fleetIpcChannels.start,
      data: { fleetRunId: fleet.id }
    });
  });
});
