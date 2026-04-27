import { describe, expect, it } from "vitest";

import type { FileTouchEvent } from "@andromeda/shared/collisions/types";

import { CollisionDetector } from "./collisionDetector";

function touch(overrides: Partial<FileTouchEvent> = {}): FileTouchEvent {
  return {
    id: `t-${Math.random()}`,
    workerId: "w1",
    missionId: "m1",
    projectId: "p1",
    path: "src/a.ts",
    kind: "write",
    occurredAt: new Date().toISOString(),
    ...overrides
  };
}

describe("CollisionDetector", () => {
  it("does not promote a single-writer touch into a collision zone", () => {
    const det = new CollisionDetector();
    const zones = det.observe(touch());
    expect(zones).toEqual([]);
    expect(det.snapshot()).toEqual([]);
  });

  it("promotes two writer missions on the same path to a collision zone", () => {
    const det = new CollisionDetector();
    det.observe(touch({ workerId: "w1", missionId: "m1", path: "src/a.ts" }));
    const zones = det.observe(
      touch({ workerId: "w2", missionId: "m2", path: "src/a.ts" })
    );

    expect(zones.length).toBe(1);
    const zone = zones[0]!;
    expect(zone.paths).toEqual(["src/a.ts"]);
    expect([...zone.missionIds].sort()).toEqual(["m1", "m2"]);
    expect([...zone.workerIds].sort()).toEqual(["w1", "w2"]);
    // The second writer over an existing mission write is an overwrite ⇒ blocked.
    expect(zone.severity).toBe("blocked");
    expect(zone.resolvedAt).toBeNull();
  });

  it("ages out events older than the configured TTL window", () => {
    let now = 1_000_000_000_000;
    const det = new CollisionDetector({ touchTtlMs: 1000, now: () => now });

    const oldTouch = touch({
      missionId: "m1",
      occurredAt: new Date(now).toISOString()
    });
    det.observe(oldTouch);

    // Advance the clock past TTL; second writer arrives.
    now += 5_000;
    const recentTouch = touch({
      missionId: "m2",
      occurredAt: new Date(now).toISOString()
    });
    const zones = det.observe(recentTouch);

    // m1's old touch has been aged out; only m2's recent touch remains → no collision.
    expect(zones).toEqual([]);
  });
});
