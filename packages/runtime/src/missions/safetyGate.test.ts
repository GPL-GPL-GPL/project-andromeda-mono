import path from "node:path";

import { describe, expect, it } from "vitest";

import type { SafetyPolicy } from "@andromeda/shared/domain/types";

import { PolicySafetyGate } from "./safetyGate";

import type { SafetyRequest } from "./safetyGate";

function policy(overrides: Partial<SafetyPolicy> = {}): SafetyPolicy {
  return {
    id: "test-policy",
    allowedPaths: [path.resolve("/tmp/work")],
    deniedCommands: ["rm", "regex:^curl\\b"],
    approvalThresholds: [],
    networkPolicy: "offline",
    sandboxMode: "workspace-write",
    destructiveActionRules: [],
    ...overrides
  };
}

function request(overrides: Partial<SafetyRequest> = {}): SafetyRequest {
  return {
    missionId: "m-1",
    workerId: "w-1",
    action: { kind: "file-read", path: path.resolve("/tmp/work/file.txt") },
    requestedAt: "2024-01-01T00:00:00.000Z",
    ...overrides
  };
}

describe("PolicySafetyGate.evaluate", () => {
  const gate = new PolicySafetyGate();

  it("approves a file action inside an allowed path", () => {
    const decision = gate.evaluate(
      policy(),
      request({ action: { kind: "file-write", path: path.resolve("/tmp/work/sub/file.txt") } })
    );
    expect(decision.outcome).toBe("approved");
  });

  it("denies a file action outside the allowed path", () => {
    const decision = gate.evaluate(
      policy(),
      request({ action: { kind: "file-write", path: path.resolve("/etc/passwd") } })
    );
    expect(decision.outcome).toBe("denied");
    if (decision.outcome === "denied") {
      expect(decision.reason).toMatch(/outside policy allowed roots/);
    }
  });

  it("denies a command listed in deniedCommands by token match", () => {
    const decision = gate.evaluate(
      policy(),
      request({ action: { kind: "command", command: ["rm", "-rf", "/"] } })
    );
    expect(decision.outcome).toBe("denied");
    if (decision.outcome === "denied") {
      expect(decision.reason).toMatch(/denied/);
    }
  });

  it("denies a command via regex rule", () => {
    const decision = gate.evaluate(
      policy(),
      request({ action: { kind: "command", command: ["curl", "https://example.com"] } })
    );
    expect(decision.outcome).toBe("denied");
  });

  it("approves a command not on the deny list", () => {
    const decision = gate.evaluate(
      policy(),
      request({ action: { kind: "command", command: ["ls", "-la"] } })
    );
    expect(decision.outcome).toBe("approved");
  });

  it("requires approval for destructive command rules", () => {
    const decision = gate.evaluate(
      policy({ destructiveActionRules: ["force-push"] }),
      request({ action: { kind: "command", command: ["git", "push", "--force-push"] } })
    );
    expect(decision.outcome).toBe("requires-approval");
    if (decision.outcome === "requires-approval") {
      expect(decision.approvalKey).toBeTruthy();
    }
  });

  it("blocks network when policy is offline and approves localhost when local-only", () => {
    const offline = gate.evaluate(
      policy({ networkPolicy: "offline" }),
      request({ action: { kind: "network", destination: "https://example.com" } })
    );
    expect(offline.outcome).toBe("denied");

    const localOnlyExternal = gate.evaluate(
      policy({ networkPolicy: "local-only" }),
      request({ action: { kind: "network", destination: "https://example.com" } })
    );
    expect(localOnlyExternal.outcome).toBe("denied");

    const localOnlyLocal = gate.evaluate(
      policy({ networkPolicy: "local-only" }),
      request({ action: { kind: "network", destination: "http://localhost:8080" } })
    );
    expect(localOnlyLocal.outcome).toBe("approved");

    const approvedNetwork = gate.evaluate(
      policy({ networkPolicy: "approved" }),
      request({ action: { kind: "network", destination: "https://example.com" } })
    );
    expect(approvedNetwork.outcome).toBe("requires-approval");
  });

  it("requires approval for credential and cross-project actions", () => {
    const credDecision = gate.evaluate(
      policy(),
      request({ action: { kind: "credential" } })
    );
    expect(credDecision.outcome).toBe("requires-approval");

    const crossDecision = gate.evaluate(
      policy(),
      request({ action: { kind: "cross-project", crossProjectId: "p-2" } })
    );
    expect(crossDecision.outcome).toBe("requires-approval");
  });
});
