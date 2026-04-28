import { describe, expect, it } from "vitest";

import { ActiveAgentVisualDescriptorFactory } from "./activeAgentVisualDescriptorFactory";

describe("ActiveAgentVisualDescriptorFactory", () => {
  it("creates the active ship and trail descriptor pair for each mission", () => {
    const factory = new ActiveAgentVisualDescriptorFactory();

    const descriptors = factory.createManyDescriptors([
      {
        missionId: "mission-alpha",
        targetStarId: "star-alpha",
        runtime: "andromeda-agent",
        fleetRunId: "fleet-1"
      },
      {
        missionId: "mission-beta",
        targetStarId: "andromeda-home",
        runtime: "andromeda-agent"
      }
    ]);

    expect(descriptors.map((descriptor) => descriptor.id)).toEqual([
      "active-agent-ship:mission-alpha",
      "mission-trail:mission-alpha",
      "active-agent-ship:mission-beta",
      "mission-trail:mission-beta"
    ]);
    expect(descriptors[0]).toMatchObject({
      kind: "active-agent-ship",
      state: {
        missionId: "mission-alpha",
        targetStarId: "star-alpha",
        runtime: "andromeda-agent",
        fleetRunId: "fleet-1",
        material: {
          baseColorToken: "runtimeIdentity.andromedaAgent",
          opacity: 0.92
        }
      }
    });
    expect(descriptors[1]).toMatchObject({
      kind: "mission-trail",
      state: {
        missionId: "mission-alpha",
        material: {
          baseColorToken: "runtimeIdentity.andromedaAgent",
          opacity: 0.7
        }
      }
    });
    expect(descriptors[2]?.state).not.toHaveProperty("fleetRunId");
  });
});
