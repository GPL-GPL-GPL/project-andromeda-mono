import { describe, expect, it, vi } from "vitest";

import { InMemoryFleetStore } from "@andromeda/runtime";
import type { EventLedger } from "@andromeda/shared/db";
import type { AndromedaEvent } from "@andromeda/shared/domain/types";

import { blockInterruptedFleetRuns } from "./fleetCrashRecovery";

class StubEventLedger implements EventLedger {
  public readonly events: AndromedaEvent[] = [];

  public async append(event: AndromedaEvent): Promise<void> {
    this.events.push(event);
  }

  public query(): AsyncIterable<AndromedaEvent> {
    const events = [...this.events];
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
        for (const event of events) yield event;
      }
    };
  }
}

function fleetInput(suffix: string) {
  return {
    specPath: `/tmp/fleet-${suffix}.md`,
    integrationBranch: `fleet/${suffix}`,
    baseSha: `base-${suffix}`,
    target: { kind: "home" as const },
    waves: [
      {
        index: 0,
        laneIds: ["lane-1"],
        missionIds: [""],
        merged: false
      }
    ]
  };
}

describe("blockInterruptedFleetRuns", () => {
  it("blocks pending and running fleet runs, audits them, and persists once", async () => {
    const fleetStore = new InMemoryFleetStore();
    const pending = await fleetStore.create(fleetInput("pending"));
    const running = await fleetStore.create(fleetInput("running"));
    await fleetStore.transition(running.id, "running");
    const succeeded = await fleetStore.create(fleetInput("succeeded"));
    await fleetStore.transition(succeeded.id, "running");
    await fleetStore.transition(succeeded.id, "succeeded");

    const eventLedger = new StubEventLedger();
    const persistDatabase = vi.fn<() => Promise<void>>(async () => {});

    const count = await blockInterruptedFleetRuns({
      fleetStore,
      eventLedger,
      persistDatabase
    });

    expect(count).toBe(2);
    expect(persistDatabase).toHaveBeenCalledTimes(1);
    await expect(fleetStore.get(pending.id)).resolves.toMatchObject({ status: "blocked" });
    await expect(fleetStore.get(running.id)).resolves.toMatchObject({ status: "blocked" });
    await expect(fleetStore.get(succeeded.id)).resolves.toMatchObject({ status: "succeeded" });

    expect(eventLedger.events).toHaveLength(2);
    expect(eventLedger.events.map((event) => event.payload)).toEqual([
      expect.objectContaining({
        actionKind: "fleet.recovery.blocked",
        fleetRunId: pending.id,
        from: "pending",
        to: "blocked",
        reason: "crashed: app restarted"
      }),
      expect.objectContaining({
        actionKind: "fleet.recovery.blocked",
        fleetRunId: running.id,
        from: "running",
        to: "blocked",
        reason: "crashed: app restarted"
      })
    ]);
  });

  it("does not persist when no interrupted fleet runs exist", async () => {
    const fleetStore = new InMemoryFleetStore();
    const succeeded = await fleetStore.create(fleetInput("succeeded"));
    await fleetStore.transition(succeeded.id, "running");
    await fleetStore.transition(succeeded.id, "succeeded");

    const eventLedger = new StubEventLedger();
    const persistDatabase = vi.fn<() => Promise<void>>(async () => {});

    const count = await blockInterruptedFleetRuns({
      fleetStore,
      eventLedger,
      persistDatabase
    });

    expect(count).toBe(0);
    expect(eventLedger.events).toEqual([]);
    expect(persistDatabase).not.toHaveBeenCalled();
  });
});
