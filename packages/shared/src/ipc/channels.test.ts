import { describe, expect, it } from "vitest";

import { catalogIpcChannels } from "@andromeda/shared/ipc/catalogChannels";
import { missionIpcChannels } from "@andromeda/shared/ipc/missionChannels";
import { usageIpcChannels } from "@andromeda/shared/ipc/usageChannels";

describe("ipc channel constants", () => {
  it("mission channel constants are stable, namespaced, and unique", () => {
    expect(missionIpcChannels.create).toBe("andromeda:mission:create");
    expect(missionIpcChannels.start).toBe("andromeda:mission:start");
    expect(missionIpcChannels.stop).toBe("andromeda:mission:stop");
    expect(missionIpcChannels.list).toBe("andromeda:mission:list");
    expect(missionIpcChannels.transition).toBe("andromeda:mission:transition");
    const values = Object.values(missionIpcChannels);
    expect(new Set(values).size).toBe(values.length);
    for (const v of values) {
      expect(v.startsWith("andromeda:mission:")).toBe(true);
    }
  });

  it("usage channel constants are stable, namespaced, and unique", () => {
    expect(usageIpcChannels.query).toBe("andromeda:usage:query");
    expect(usageIpcChannels.rollup).toBe("andromeda:usage:rollup");
    expect(usageIpcChannels.budgets).toBe("andromeda:usage:budgets");
    const values = Object.values(usageIpcChannels);
    expect(new Set(values).size).toBe(values.length);
    for (const v of values) {
      expect(v.startsWith("andromeda:usage:")).toBe(true);
    }
  });

  it("no channel name collides across catalog/mission/usage namespaces", () => {
    const all = [
      ...Object.values(catalogIpcChannels),
      ...Object.values(missionIpcChannels),
      ...Object.values(usageIpcChannels)
    ];
    expect(new Set(all).size).toBe(all.length);
    for (const name of all) {
      expect(name.startsWith("andromeda:")).toBe(true);
    }
  });
});
