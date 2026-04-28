import { describe, expect, it } from "vitest";

import {
  InMemoryMissionAuditLog,
  InMemoryMissionStore,
  type WorktreeManager
} from "@andromeda/runtime";
import { SqliteUsageStore } from "@andromeda/usage";
import type { UsageEvent } from "@andromeda/usage";
import type { Mission, MissionAuditEntry } from "@andromeda/shared/domain/types";

import { DEFAULT_RETENTION_CONFIG } from "./retentionConfig";
import { RetentionSweeper } from "./retentionSweeper";

class FakeWorktreeManager implements WorktreeManager {
  public listings: { readonly missionId: string; readonly path: string }[] = [];
  public releaseCalls: string[] = [];
  public async allocate() {
    return { path: "/tmp/wt", branch: "x" };
  }
  public async release(missionId: string): Promise<void> {
    this.releaseCalls.push(missionId);
    this.listings = this.listings.filter((l) => l.missionId !== missionId);
  }
  public async list() {
    return this.listings;
  }
  public async listOrphans(): Promise<readonly string[]> {
    return [];
  }
}

const NOW = new Date("2026-04-26T00:00:00.000Z");
const sixtyDaysAgo = new Date(NOW.getTime() - 60 * 24 * 3600 * 1000).toISOString();
const tenDaysAgo = new Date(NOW.getTime() - 10 * 24 * 3600 * 1000).toISOString();
const onehundredDaysAgo = new Date(NOW.getTime() - 100 * 24 * 3600 * 1000).toISOString();
const fourhundredDaysAgo = new Date(NOW.getTime() - 400 * 24 * 3600 * 1000).toISOString();

function buildMission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "mission-1",
    targetStarId: "star-1",
    prompt: "p",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: "/wt/path",
    status: "complete",
    eventStreamId: "es-1",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...overrides
  };
}

function buildUsageEvent(overrides: Partial<UsageEvent> & Pick<UsageEvent, "id">): UsageEvent {
  return {
    kind: "sdk-turn",
    runtime: "andromeda-agent",
    provider: "anthropic",
    missionId: null,
    projectId: null,
    occurredAt: NOW.toISOString(),
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: null,
    model: null,
    payload: {},
    ...overrides
  };
}

function buildAuditEntry(
  overrides: Partial<MissionAuditEntry> & Pick<MissionAuditEntry, "id" | "occurredAt">
): MissionAuditEntry {
  return {
    kind: "spawn",
    projectId: null,
    missionId: "mission-1",
    workerId: null,
    payload: {},
    actor: { kind: "system", id: null },
    actionKind: "mission.created",
    ...overrides
  };
}

describe("RetentionSweeper", () => {
  it("deletes worktrees past TTL when mission is terminal and aged out", async () => {
    // Mission terminal 60 days ago, TTL=30 -> should expire.
    const missionStore = new InMemoryMissionStore();
    const mission = await missionStore.create({
      targetStarId: "star-1",
      prompt: "p",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/wt/old"
    });
    await missionStore.transition(mission.id, "planned");
    await missionStore.transition(mission.id, "running");
    await missionStore.transition(mission.id, "complete");
    void buildMission;

    const worktreeManager = new FakeWorktreeManager();
    worktreeManager.listings = [{ missionId: mission.id, path: "/wt/old" }];

    const sweeper = new RetentionSweeper({
      missionStore,
      worktreeManager,
      auditLog: new InMemoryMissionAuditLog(),
      usageStore: new SqliteUsageStore(),
      missionTerminalAt: new Map([[mission.id, sixtyDaysAgo]]),
      now: () => NOW
    });

    const result = await sweeper.sweep(DEFAULT_RETENTION_CONFIG);
    expect(result.counts.worktreesRemoved).toBe(1);
    expect(worktreeManager.releaseCalls).toEqual([mission.id]);
  });

  it("keeps fresh worktrees (under TTL) and active worktrees in flight", async () => {
    const missionStore = new InMemoryMissionStore();
    const fresh = await missionStore.create({
      targetStarId: "star-1",
      prompt: "p",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/wt/fresh"
    });
    await missionStore.transition(fresh.id, "planned");
    await missionStore.transition(fresh.id, "running");
    await missionStore.transition(fresh.id, "complete");

    const active = await missionStore.create({
      targetStarId: "star-2",
      prompt: "p",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/wt/active"
    });
    await missionStore.transition(active.id, "planned");
    await missionStore.transition(active.id, "running");

    const worktreeManager = new FakeWorktreeManager();
    worktreeManager.listings = [
      { missionId: fresh.id, path: "/wt/fresh" },
      { missionId: active.id, path: "/wt/active" }
    ];

    const sweeper = new RetentionSweeper({
      missionStore,
      worktreeManager,
      auditLog: new InMemoryMissionAuditLog(),
      usageStore: new SqliteUsageStore(),
      missionTerminalAt: new Map([
        [fresh.id, tenDaysAgo],
        [active.id, tenDaysAgo]
      ]),
      now: () => NOW
    });

    const result = await sweeper.sweep(DEFAULT_RETENTION_CONFIG);
    expect(result.counts.worktreesRemoved).toBe(0);
    expect(worktreeManager.releaseCalls).toEqual([]);
  });

  it("deletes audit entries past TTL via purgeOlderThan", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    await auditLog.append(
      buildAuditEntry({ id: "old-1", occurredAt: onehundredDaysAgo })
    );
    await auditLog.append(
      buildAuditEntry({ id: "old-2", occurredAt: onehundredDaysAgo })
    );
    await auditLog.append(buildAuditEntry({ id: "fresh", occurredAt: tenDaysAgo }));

    const sweeper = new RetentionSweeper({
      missionStore: new InMemoryMissionStore(),
      worktreeManager: new FakeWorktreeManager(),
      auditLog,
      usageStore: new SqliteUsageStore(),
      now: () => NOW
    });

    const result = await sweeper.sweep(DEFAULT_RETENTION_CONFIG);
    expect(result.counts.auditEntriesRemoved).toBe(2);

    const remaining: MissionAuditEntry[] = [];
    for await (const entry of auditLog.query({})) remaining.push(entry);
    expect(remaining.map((e) => e.id)).toEqual(["fresh"]);
  });

  it("deletes usage events past TTL via UsageStore.purgeOlderThan", async () => {
    const usageStore = new SqliteUsageStore();
    usageStore.add(buildUsageEvent({ id: "ancient", occurredAt: fourhundredDaysAgo }));
    usageStore.add(buildUsageEvent({ id: "ancient-2", occurredAt: fourhundredDaysAgo }));
    usageStore.add(buildUsageEvent({ id: "recent", occurredAt: tenDaysAgo }));

    const sweeper = new RetentionSweeper({
      missionStore: new InMemoryMissionStore(),
      worktreeManager: new FakeWorktreeManager(),
      auditLog: new InMemoryMissionAuditLog(),
      usageStore,
      now: () => NOW
    });

    const result = await sweeper.sweep(DEFAULT_RETENTION_CONFIG);
    expect(result.counts.usageEventsRemoved).toBe(2);
    expect(usageStore.query({}).map((e) => e.id)).toEqual(["recent"]);
  });

  it("dry-run returns counts without mutating", async () => {
    const missionStore = new InMemoryMissionStore();
    const m = await missionStore.create({
      targetStarId: "star-1",
      prompt: "p",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/wt/old"
    });
    await missionStore.transition(m.id, "planned");
    await missionStore.transition(m.id, "running");
    await missionStore.transition(m.id, "complete");

    const worktreeManager = new FakeWorktreeManager();
    worktreeManager.listings = [{ missionId: m.id, path: "/wt/old" }];

    const auditLog = new InMemoryMissionAuditLog();
    await auditLog.append(buildAuditEntry({ id: "old-1", occurredAt: onehundredDaysAgo }));
    await auditLog.append(buildAuditEntry({ id: "fresh", occurredAt: tenDaysAgo }));

    const usageStore = new SqliteUsageStore();
    usageStore.add(buildUsageEvent({ id: "ancient", occurredAt: fourhundredDaysAgo }));
    usageStore.add(buildUsageEvent({ id: "recent", occurredAt: tenDaysAgo }));

    const sweeper = new RetentionSweeper({
      missionStore,
      worktreeManager,
      auditLog,
      usageStore,
      missionTerminalAt: new Map([[m.id, sixtyDaysAgo]]),
      now: () => NOW
    });

    const preview = await sweeper.previewDryRun(DEFAULT_RETENTION_CONFIG);
    expect(preview.counts.worktreesRemoved).toBe(1);
    expect(preview.counts.auditEntriesRemoved).toBe(1);
    expect(preview.counts.usageEventsRemoved).toBe(1);

    // Nothing was actually mutated.
    expect(worktreeManager.releaseCalls).toEqual([]);
    expect(usageStore.query({}).map((e) => e.id).sort()).toEqual([
      "ancient",
      "recent"
    ]);
    const remaining: MissionAuditEntry[] = [];
    for await (const entry of auditLog.query({})) remaining.push(entry);
    expect(remaining).toHaveLength(2);
  });

  it("sweep returns total counts across all categories", async () => {
    const missionStore = new InMemoryMissionStore();
    const m = await missionStore.create({
      targetStarId: "star-1",
      prompt: "p",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/wt/old"
    });
    await missionStore.transition(m.id, "planned");
    await missionStore.transition(m.id, "running");
    await missionStore.transition(m.id, "complete");

    const worktreeManager = new FakeWorktreeManager();
    worktreeManager.listings = [{ missionId: m.id, path: "/wt/old" }];

    const auditLog = new InMemoryMissionAuditLog();
    await auditLog.append(buildAuditEntry({ id: "a-old", occurredAt: onehundredDaysAgo }));

    const usageStore = new SqliteUsageStore();
    usageStore.add(buildUsageEvent({ id: "u-old", occurredAt: fourhundredDaysAgo }));
    usageStore.add(buildUsageEvent({ id: "u-old-2", occurredAt: fourhundredDaysAgo }));

    const sweeper = new RetentionSweeper({
      missionStore,
      worktreeManager,
      auditLog,
      usageStore,
      missionTerminalAt: new Map([[m.id, sixtyDaysAgo]]),
      now: () => NOW
    });

    const result = await sweeper.sweep(DEFAULT_RETENTION_CONFIG);
    expect(result.totalRemoved).toBe(
      result.counts.worktreesRemoved +
        result.counts.auditEntriesRemoved +
        result.counts.usageEventsRemoved
    );
    expect(result.totalRemoved).toBe(1 + 1 + 2);
    expect(result.performedAt).toBe(NOW.toISOString());
  });
});
