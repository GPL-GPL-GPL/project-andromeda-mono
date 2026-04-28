import { describe, expect, it } from "vitest";

import {
  InMemoryFleetStore,
  isValidFleetRunTransition
} from "../../packages/runtime/src/fleets/fleetStore";

import type {
  FleetRunCreateInput,
  FleetWaveState
} from "../../packages/shared/src/domain/types";

function makeWaves(): FleetWaveState[] {
  return [
    { index: 0, laneIds: ["L0"], missionIds: [""], merged: false },
    {
      index: 1,
      laneIds: ["L1", "L2"],
      missionIds: ["", ""],
      merged: false
    }
  ];
}

const baseInput: FleetRunCreateInput = {
  specPath: "/tmp/spec.md",
  integrationBranch: "fleet/run-test",
  baseSha: "abcdef",
  waves: makeWaves(),
  target: { kind: "home" }
};

describe("InMemoryFleetStore", () => {
  it("creates a fleet with status 'pending' and empty top-level missionIds", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);

    expect(fleet.status).toBe("pending");
    expect(fleet.missionIds).toEqual([]);
    expect(fleet.id).toMatch(/[0-9a-f-]/u);
    expect(fleet.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });

  it("list returns every created fleet", async () => {
    const store = new InMemoryFleetStore();
    const a = await store.create(baseInput);
    const b = await store.create(baseInput);
    const all = await store.list();
    expect(all.map((f) => f.id).sort()).toEqual([a.id, b.id].sort());
  });

  it("happy-path transition pending -> running -> succeeded sets finishedAt on terminal", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);

    const running = await store.transition(fleet.id, "running");
    expect(running.status).toBe("running");
    expect(running.finishedAt).toBeUndefined();

    const succeeded = await store.transition(fleet.id, "succeeded");
    expect(succeeded.status).toBe("succeeded");
    expect(succeeded.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });

  it("rejects illegal transitions", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);
    // pending -> succeeded is illegal (must go through running)
    await expect(store.transition(fleet.id, "succeeded")).rejects.toThrow(
      /illegal transition/
    );
  });

  it("rejects transitions from terminal states", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);
    await store.transition(fleet.id, "aborted");
    await expect(store.transition(fleet.id, "running")).rejects.toThrow(
      /illegal transition/
    );
  });

  it("recordMissionForLane writes the mission id to the wave's slot and appends to top-level", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);

    const after = await store.recordMissionForLane(fleet.id, 1, "L2", "mission-xyz");

    expect(after.missionIds).toEqual(["mission-xyz"]);
    const wave1 = after.waves.find((w) => w.index === 1);
    expect(wave1?.missionIds).toEqual(["", "mission-xyz"]);
    // Wave 0 untouched
    const wave0 = after.waves.find((w) => w.index === 0);
    expect(wave0?.missionIds).toEqual([""]);
  });

  it("recordMissionForLane throws on unknown lane", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);
    await expect(
      store.recordMissionForLane(fleet.id, 0, "DOES-NOT-EXIST", "m")
    ).rejects.toThrow(/lane "DOES-NOT-EXIST" not in wave 0/);
  });

  it("markWaveMerged flips only the targeted wave", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);

    const after = await store.markWaveMerged(fleet.id, 0);

    expect(after.waves.find((w) => w.index === 0)?.merged).toBe(true);
    expect(after.waves.find((w) => w.index === 1)?.merged).toBe(false);
  });

  it("markWaveMerged throws on unknown wave", async () => {
    const store = new InMemoryFleetStore();
    const fleet = await store.create(baseInput);
    await expect(store.markWaveMerged(fleet.id, 99)).rejects.toThrow(/no wave 99/);
  });

  it("transition table sanity", () => {
    expect(isValidFleetRunTransition("pending", "running")).toBe(true);
    expect(isValidFleetRunTransition("pending", "blocked")).toBe(true);
    expect(isValidFleetRunTransition("pending", "aborted")).toBe(true);
    expect(isValidFleetRunTransition("pending", "succeeded")).toBe(false);
    expect(isValidFleetRunTransition("running", "blocked")).toBe(true);
    expect(isValidFleetRunTransition("running", "succeeded")).toBe(true);
    expect(isValidFleetRunTransition("running", "failed")).toBe(true);
    expect(isValidFleetRunTransition("blocked", "running")).toBe(false);
    expect(isValidFleetRunTransition("succeeded", "running")).toBe(false);
  });
});
