import { describe, expect, it } from "vitest";

import { InMemoryMissionStore, isValidMissionTransition } from "./missionStore";

import type { MissionCreateInput } from "./missionStore";

const baseInput: MissionCreateInput = {
  targetStarId: "star-1",
  prompt: "do the thing",
  runtime: "andromeda-agent",
  role: "implementer",
  sandboxMode: "workspace-write",
  worktreePath: null
};

describe("InMemoryMissionStore", () => {
  it("creates a mission with status 'draft' and a fresh id", async () => {
    const store = new InMemoryMissionStore();
    const a = await store.create(baseInput);
    const b = await store.create(baseInput);

    expect(a.status).toBe("draft");
    expect(b.status).toBe("draft");
    expect(a.id).not.toEqual(b.id);
    expect(a.eventStreamId).not.toEqual(b.eventStreamId);
    expect(a.memoryLinkIds).toEqual([]);
  });

  it("allows the canonical happy-path transition draft -> planned -> running -> complete", async () => {
    const store = new InMemoryMissionStore();
    const mission = await store.create(baseInput);

    const planned = await store.transition(mission.id, "planned");
    expect(planned.status).toBe("planned");
    const running = await store.transition(mission.id, "running");
    expect(running.status).toBe("running");
    const complete = await store.transition(mission.id, "complete");
    expect(complete.status).toBe("complete");
  });

  it("rejects illegal transitions (draft -> running)", async () => {
    const store = new InMemoryMissionStore();
    const mission = await store.create(baseInput);

    await expect(store.transition(mission.id, "running")).rejects.toThrow(/illegal transition/);
  });

  it("rejects any transition from a terminal state", async () => {
    const store = new InMemoryMissionStore();
    const mission = await store.create(baseInput);

    await store.transition(mission.id, "cancelled");
    await expect(store.transition(mission.id, "running")).rejects.toThrow(/illegal transition/);
    await expect(store.transition(mission.id, "planned")).rejects.toThrow(/illegal transition/);
  });

  it("permits reviewing -> running for rerun-after-review", async () => {
    expect(isValidMissionTransition("planned", "blocked")).toBe(true);
    expect(isValidMissionTransition("reviewing", "running")).toBe(true);
    expect(isValidMissionTransition("blocked", "running")).toBe(true);
    expect(isValidMissionTransition("complete", "running")).toBe(false);
    expect(isValidMissionTransition("cancelled", "complete")).toBe(false);
  });

  it("filters list() by status, runtime, and target star", async () => {
    const store = new InMemoryMissionStore();
    const a = await store.create({ ...baseInput, targetStarId: "star-1", runtime: "andromeda-agent" });
    const b = await store.create({ ...baseInput, targetStarId: "star-2", runtime: "andromeda-agent" });
    await store.transition(a.id, "planned");

    const drafts = await store.list({ status: "draft" });
    expect(drafts.map((m) => m.id)).toEqual([b.id]);

    const agentMissions = await store.list({ runtime: "andromeda-agent" });
    expect(agentMissions.map((m) => m.id)).toEqual([a.id, b.id]);

    const onStar2 = await store.list({ targetStarId: "star-2" });
    expect(onStar2.map((m) => m.id)).toEqual([b.id]);
  });

  it("onTransition fires after a successful transition with the updated mission and prior status", async () => {
    const store = new InMemoryMissionStore();
    const mission = await store.create(baseInput);
    const calls: Array<{ status: string; prev: string }> = [];
    store.onTransition((m, prev) => {
      calls.push({ status: m.status, prev });
    });

    await store.transition(mission.id, "planned");
    await store.transition(mission.id, "running");

    expect(calls).toEqual([
      { status: "planned", prev: "draft" },
      { status: "running", prev: "planned" }
    ]);
  });

  it("onTransition unsubscribe stops further notifications", async () => {
    const store = new InMemoryMissionStore();
    const mission = await store.create(baseInput);
    let count = 0;
    const unsubscribe = store.onTransition(() => { count += 1; });

    await store.transition(mission.id, "planned");
    expect(count).toBe(1);

    unsubscribe();
    await store.transition(mission.id, "running");
    expect(count).toBe(1);
  });
});
