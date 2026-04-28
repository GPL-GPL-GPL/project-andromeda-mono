import { describe, expect, it } from "vitest";

import { InMemoryMissionAuditLog, InMemoryMissionStore } from "../missions";

import { RelayModeOrchestrator, RELAY_BATON_ACTION_KIND, type RelayBaton } from "./relayMode";
import type { CollaborationSessionId } from "./collaborationMode";

const baseInput = {
  targetStarId: "star-1",
  prompt: "do the thing",
  runtime: "andromeda-agent" as const,
  sandboxMode: "workspace-write" as const,
  worktreePath: null,
  role: "implementer" as const
};

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

describe("RelayModeOrchestrator", () => {
  it("transitions the next worker to running on baton handoff and records via audit log", async () => {
    const store = new InMemoryMissionStore();
    const audit = new InMemoryMissionAuditLog();
    const m1 = await store.create(baseInput);
    const m2 = await store.create(baseInput);

    const orch = new RelayModeOrchestrator({ missionStore: store, auditLog: audit });
    await orch.start("relay", [m1, m2]);
    await settle();
    expect((await store.get(m1.id))?.status).toBe("running");

    const baton: RelayBaton = {
      fromWorkerId: m1.id,
      toWorkerId: m2.id,
      missionId: m1.id,
      summary: "wrote the parser",
      nextScope: "wire it up",
      outstandingBlockers: [],
      handedOffAt: new Date().toISOString()
    };
    await orch.passBaton(baton);

    expect((await store.get(m1.id))?.status).toBe("reviewing");
    expect((await store.get(m2.id))?.status).toBe("running");

    const entries = await collect(audit.query({ actionKind: RELAY_BATON_ACTION_KIND }));
    expect(entries.length).toBe(1);
    expect(entries[0]?.actionKind).toBe(RELAY_BATON_ACTION_KIND);
    expect(entries[0]?.payload).toMatchObject({ summary: "wrote the parser", nextScope: "wire it up" });
  });

  it("triggers a review checkpoint at maxHopsBeforeReview", async () => {
    const store = new InMemoryMissionStore();
    const audit = new InMemoryMissionAuditLog();
    const missions = await Promise.all(
      Array.from({ length: 4 }, () => store.create(baseInput))
    );

    const orch = new RelayModeOrchestrator({
      missionStore: store,
      auditLog: audit,
      maxHopsBeforeReview: 2
    });
    await orch.start("relay", missions);
    await settle();

    // 1st hop: m1 -> m2.
    await orch.passBaton({
      fromWorkerId: missions[0]!.id,
      toWorkerId: missions[1]!.id,
      missionId: missions[0]!.id,
      summary: "step 1",
      nextScope: "step 2",
      outstandingBlockers: [],
      handedOffAt: new Date().toISOString()
    });
    // 2nd hop: m2 -> m3 (this should trigger checkpoint).
    await orch.passBaton({
      fromWorkerId: missions[1]!.id,
      toWorkerId: missions[2]!.id,
      missionId: missions[1]!.id,
      summary: "step 2",
      nextScope: "step 3",
      outstandingBlockers: [],
      handedOffAt: new Date().toISOString()
    });

    // 3rd hop should now be rejected (review checkpoint required).
    await expect(
      orch.passBaton({
        fromWorkerId: missions[2]!.id,
        toWorkerId: missions[3]!.id,
        missionId: missions[2]!.id,
        summary: "step 3",
        nextScope: "step 4",
        outstandingBlockers: [],
        handedOffAt: new Date().toISOString()
      })
    ).rejects.toThrow(/review checkpoint required/);
  });

  it("records the baton payload to the audit log so it can be replayed", async () => {
    const store = new InMemoryMissionStore();
    const audit = new InMemoryMissionAuditLog();
    const m1 = await store.create(baseInput);
    const m2 = await store.create(baseInput);

    const orch = new RelayModeOrchestrator({ missionStore: store, auditLog: audit });
    const sessionId = await orch.start("relay", [m1, m2]);
    await settle();

    const baton: RelayBaton = {
      fromWorkerId: m1.id,
      toWorkerId: m2.id,
      missionId: m1.id,
      summary: "wrote the parser",
      nextScope: "wire it up",
      outstandingBlockers: ["lint pending"],
      handedOffAt: new Date().toISOString()
    };
    await orch.passBaton(baton);

    const entries = await collect(audit.query({ missionId: m1.id }));
    const batonEntry = entries.find((e) => e.actionKind === RELAY_BATON_ACTION_KIND);
    expect(batonEntry).toBeDefined();
    expect(batonEntry?.actor).toEqual({ kind: "system", id: null });
    expect(batonEntry?.payload).toMatchObject({
      mode: "relay",
      fromWorkerId: m1.id,
      toWorkerId: m2.id,
      summary: "wrote the parser",
      outstandingBlockers: ["lint pending"]
    });

    await orch.stop(sessionId as CollaborationSessionId);
  });
});
