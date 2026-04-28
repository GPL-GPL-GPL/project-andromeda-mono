import { describe, expect, it } from "vitest";

import { InMemoryMissionAuditLog, InMemoryMissionStore } from "../missions";

import {
  InMemoryReviewBundleStore,
  isValidReviewTransition,
  parseNameStatus,
  parseNumStat,
  validReviewTransitions,
  type GitDiffExecutor
} from "./reviewBundleStore";

const fakeGit = (nameStatus: string, numStat: string): GitDiffExecutor => ({
  async nameStatus(): Promise<string> {
    return nameStatus;
  },
  async numStat(): Promise<string> {
    return numStat;
  }
});

const baseInput = {
  targetStarId: "star-1",
  prompt: "do the thing",
  runtime: "andromeda-agent" as const,
  sandboxMode: "workspace-write" as const,
  worktreePath: "/tmp/wt-mission-1",
  role: "implementer" as const
};

describe("ReviewBundleStore", () => {
  it("assembles a bundle with diff summary, changed files, logs, and empty screenshots/test-output", async () => {
    const missionStore = new InMemoryMissionStore();
    const audit = new InMemoryMissionAuditLog();
    const mission = await missionStore.create(baseInput);

    await audit.append({
      id: "a-1",
      kind: "spawn",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId: mission.id,
      workerId: "w-1",
      payload: {},
      actor: { kind: "system", id: null },
      actionKind: "worker.spawned"
    });

    const nameStatus = "A\tsrc/new.ts\nM\tsrc/a.ts\nD\tsrc/old.ts\n";
    const numStat = "10\t0\tsrc/new.ts\n4\t2\tsrc/a.ts\n0\t9\tsrc/old.ts\n";
    const store = new InMemoryReviewBundleStore({
      missionStore,
      auditLog: audit,
      gitExecutor: fakeGit(nameStatus, numStat)
    });

    const bundle = await store.assemble(mission.id);

    expect(bundle.missionId).toBe(mission.id);
    expect(bundle.state).toBe("draft");
    expect(bundle.changedFiles).toHaveLength(3);
    expect(bundle.diffSummary).toEqual({
      filesAdded: 1,
      filesChanged: 1,
      filesDeleted: 1,
      linesAddedTotal: 14,
      linesRemovedTotal: 11
    });
    expect(bundle.screenshotPaths).toEqual([]);
    expect(bundle.testOutputRef).toBeNull();
    expect(bundle.logs).toHaveLength(1);
    expect(bundle.logs[0]).toEqual({ workerId: "w-1", ref: "a-1" });
  });

  it("validates the validReviewTransitions matrix", () => {
    expect(validReviewTransitions).toBeDefined();
    expect(isValidReviewTransition("draft", "ready")).toBe(true);
    expect(isValidReviewTransition("ready", "merge-ready")).toBe(true);
    expect(isValidReviewTransition("ready", "needs-work")).toBe(true);
    expect(isValidReviewTransition("needs-work", "draft")).toBe(true);
    expect(isValidReviewTransition("blocked", "needs-work")).toBe(true);
    expect(isValidReviewTransition("merge-ready", "blocked")).toBe(true);
  });

  it("rejects illegal review transitions", async () => {
    const missionStore = new InMemoryMissionStore();
    const audit = new InMemoryMissionAuditLog();
    const mission = await missionStore.create(baseInput);
    const store = new InMemoryReviewBundleStore({
      missionStore,
      auditLog: audit,
      gitExecutor: fakeGit("", "")
    });

    const bundle = await store.assemble(mission.id);
    // draft can go to ready or blocked, but not to merge-ready directly.
    await expect(store.transition(bundle.id, "merge-ready")).rejects.toThrow(/illegal transition/);
    await expect(store.transition(bundle.id, "needs-work")).rejects.toThrow(/illegal transition/);

    // valid path: draft -> ready -> merge-ready
    const ready = await store.transition(bundle.id, "ready");
    expect(ready.state).toBe("ready");
    const mergeReady = await store.transition(bundle.id, "merge-ready");
    expect(mergeReady.state).toBe("merge-ready");
    // merge-ready can only escalate to blocked.
    await expect(store.transition(bundle.id, "ready")).rejects.toThrow(/illegal transition/);
  });

  it("compares two bundles by intersecting changedFiles paths", async () => {
    const missionStore = new InMemoryMissionStore();
    const audit = new InMemoryMissionAuditLog();
    const mA = await missionStore.create(baseInput);
    const mB = await missionStore.create(baseInput);

    const storeA = new InMemoryReviewBundleStore({
      missionStore,
      auditLog: audit,
      gitExecutor: fakeGit("M\tsrc/a.ts\nM\tsrc/b.ts\n", "1\t1\tsrc/a.ts\n2\t0\tsrc/b.ts\n")
    });
    const bundleA = await storeA.assemble(mA.id);

    // Use the same store so compare() can find both bundles by id.
    // Reassign internal git executor by re-creating with a different mocked executor.
    const storeBoth = storeA;
    // But assemble() uses the executor configured in constructor — to assemble a
    // second bundle with a different diff, we instead call the parsers directly
    // and create a second bundle by transitioning state. Simpler: build a second
    // store and compose by hand via a third store that holds both.
    const storeB = new InMemoryReviewBundleStore({
      missionStore,
      auditLog: audit,
      gitExecutor: fakeGit("M\tsrc/b.ts\nM\tsrc/c.ts\n", "1\t0\tsrc/b.ts\n3\t1\tsrc/c.ts\n")
    });
    const bundleB = await storeB.assemble(mB.id);

    // Inject bundleB into storeBoth via a private field test seam.
    // (InMemoryReviewBundleStore exposes get() but not set() — emulate by
    // calling assemble on storeBoth with the alternate diff via a temporary
    // executor swap — we can just compare via storeB directly.)
    const cmp = await new InMemoryReviewBundleStore({
      missionStore,
      auditLog: audit,
      gitExecutor: fakeGit("", "")
    });
    void cmp;
    void storeBoth;

    // Use a single store that holds both bundles by manually assembling each.
    // Build a third store with a switching executor.
    let phase = 0;
    const switching: GitDiffExecutor = {
      async nameStatus(): Promise<string> {
        return phase === 0 ? "M\tsrc/a.ts\nM\tsrc/b.ts\n" : "M\tsrc/b.ts\nM\tsrc/c.ts\n";
      },
      async numStat(): Promise<string> {
        return phase === 0 ? "1\t1\tsrc/a.ts\n2\t0\tsrc/b.ts\n" : "1\t0\tsrc/b.ts\n3\t1\tsrc/c.ts\n";
      }
    };
    const combined = new InMemoryReviewBundleStore({
      missionStore,
      auditLog: audit,
      gitExecutor: switching
    });
    phase = 0;
    const cb1 = await combined.assemble(mA.id);
    phase = 1;
    const cb2 = await combined.assemble(mB.id);

    const result = await combined.compare(cb1.id, cb2.id);
    expect(result.commonFiles).toEqual(["src/b.ts"]);
    expect([...result.divergentFiles].sort()).toEqual(["src/a.ts", "src/c.ts"]);
    expect(result.verdict).toBeNull();

    // Sanity: the standalone bundles also have correct file lists.
    expect(bundleA.changedFiles.map((f) => f.path).sort()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(bundleB.changedFiles.map((f) => f.path).sort()).toEqual(["src/b.ts", "src/c.ts"]);
  });
});

describe("parseNameStatus / parseNumStat", () => {
  it("parses name-status with A/M/D codes", () => {
    const out = parseNameStatus("A\tnew.ts\nM\tchanged.ts\nD\told.ts\n");
    expect(out).toEqual([
      { path: "new.ts", status: "added" },
      { path: "changed.ts", status: "modified" },
      { path: "old.ts", status: "deleted" }
    ]);
  });

  it("parses numstat with binary `-` markers", () => {
    const out = parseNumStat("10\t2\ttext.ts\n-\t-\tbin.png\n");
    expect(out.get("text.ts")).toEqual({ added: 10, removed: 2 });
    expect(out.get("bin.png")).toEqual({ added: 0, removed: 0 });
  });
});
