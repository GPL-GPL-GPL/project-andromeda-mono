import { describe, expect, it } from "vitest";

import { InMemoryMissionStore } from "../missions";

import { PairModeOrchestrator, pairModeRoleAssignment } from "./pairMode";
import type { CollaborationSessionId } from "./collaborationMode";

const baseInput = {
  targetStarId: "star-1",
  prompt: "do the thing",
  runtime: "andromeda-agent" as const,
  sandboxMode: "workspace-write" as const,
  worktreePath: null
};

async function settle(): Promise<void> {
  // Yield twice so the fire-and-forget run loop reaches each await point.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("PairModeOrchestrator", () => {
  it("validates a 1 driver + 1 navigator role assignment from the WorkerRole roles", async () => {
    const store = new InMemoryMissionStore();
    const driver = await store.create({ ...baseInput, role: "implementer" });
    const navigator = await store.create({ ...baseInput, role: "reviewer" });

    const orch = new PairModeOrchestrator({ missionStore: store });
    const sessionId = await orch.start("pair", [driver, navigator]);
    const session = await orch.getSession(sessionId);

    expect(session).not.toBeNull();
    const assignments = session!.assignments;
    expect(assignments).toHaveLength(2);
    const drivers = assignments.filter((a) => a.modeRole === "driver");
    const navigators = assignments.filter((a) => a.modeRole === "navigator");
    expect(drivers).toHaveLength(pairModeRoleAssignment.driver);
    expect(navigators).toHaveLength(pairModeRoleAssignment.navigator);
    expect(drivers[0]?.missionId).toBe(driver.id);

    await orch.stop(sessionId as CollaborationSessionId);
  });

  it("rejects pair mode start with the wrong number of missions", async () => {
    const store = new InMemoryMissionStore();
    const m1 = await store.create({ ...baseInput, role: "implementer" });

    const orch = new PairModeOrchestrator({ missionStore: store });
    await expect(orch.start("pair", [m1])).rejects.toThrow(/exactly/);
  });

  it("transitions both missions through planned -> running -> reviewing", async () => {
    const store = new InMemoryMissionStore();
    const driver = await store.create({ ...baseInput, role: "implementer" });
    const navigator = await store.create({ ...baseInput, role: "reviewer" });

    const orch = new PairModeOrchestrator({ missionStore: store });
    await orch.start("pair", [driver, navigator]);

    // Wait long enough for the run loop to finish all phases.
    for (let i = 0; i < 50; i++) {
      await settle();
      const a = await store.get(driver.id);
      const b = await store.get(navigator.id);
      if (a?.status === "reviewing" && b?.status === "reviewing") break;
    }

    const finalA = await store.get(driver.id);
    const finalB = await store.get(navigator.id);
    expect(finalA?.status).toBe("reviewing");
    expect(finalB?.status).toBe("reviewing");
  });
});
