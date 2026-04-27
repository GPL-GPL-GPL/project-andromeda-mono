import { describe, expect, it } from "vitest";

import { DefaultMissionPhaseGate, missionPhaseAllowedStatuses } from "./planWritePhases";

describe("DefaultMissionPhaseGate", () => {
  it("permits a status that is in the allowed-statuses matrix and blocks otherwise", () => {
    const gate = new DefaultMissionPhaseGate();

    for (const phase of ["planning", "writing", "reviewing"] as const) {
      for (const status of missionPhaseAllowedStatuses[phase]) {
        const decision = gate.evaluate(phase, status);
        expect(decision.outcome).toBe("permitted");
      }
    }

    // representative blocks
    expect(gate.evaluate("planning", "running").outcome).toBe("blocked");
    expect(gate.evaluate("writing", "draft").outcome).toBe("blocked");
    expect(gate.evaluate("reviewing", "draft").outcome).toBe("blocked");
  });

  it("returns the planning -> writing -> reviewing transitions via nextPhases", () => {
    const gate = new DefaultMissionPhaseGate();
    expect(gate.nextPhases("planning")).toEqual(["writing"]);
    expect(gate.nextPhases("writing")).toEqual(["reviewing"]);
    expect(gate.nextPhases("reviewing")).toEqual([]);
  });

  it("treats terminal mission statuses as permitted under reviewing only", () => {
    const gate = new DefaultMissionPhaseGate();
    for (const terminal of ["complete", "cancelled", "blocked"] as const) {
      expect(gate.evaluate("reviewing", terminal).outcome).toBe("permitted");
      // Terminal statuses are NOT permitted during planning or writing.
      expect(gate.evaluate("planning", terminal).outcome).toBe("blocked");
      expect(gate.evaluate("writing", terminal).outcome).toBe("blocked");
    }
  });
});
