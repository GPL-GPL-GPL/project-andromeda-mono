import path from "node:path";

import { describe, expect, it } from "vitest";

import type { Mission } from "@andromeda/shared/domain/types";

import { PolicySandboxEnforcer } from "./sandbox";

function mission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "m-1",
    targetStarId: "star-1",
    prompt: "do work",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: path.resolve("/tmp/work"),
    status: "running",
    eventStreamId: "es-1",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...overrides
  };
}

describe("PolicySandboxEnforcer.enforce", () => {
  const enforcer = new PolicySandboxEnforcer();

  it("read-only denies write and command actions but allows reads", () => {
    const m = mission({ sandboxMode: "read-only" });

    expect(enforcer.enforce(m, { kind: "write", path: "/tmp/work/x.txt" }).allowed).toBe(false);
    expect(enforcer.enforce(m, { kind: "command", command: ["ls"] }).allowed).toBe(false);
    expect(enforcer.enforce(m, { kind: "read", path: "/tmp/work/x.txt" }).allowed).toBe(true);
  });

  it("workspace-write allows writes under the worktree and denies writes outside it", () => {
    const m = mission({ sandboxMode: "workspace-write", worktreePath: path.resolve("/tmp/work") });

    const inside = enforcer.enforce(m, {
      kind: "write",
      path: path.resolve("/tmp/work/sub/file.txt")
    });
    expect(inside.allowed).toBe(true);

    const outside = enforcer.enforce(m, {
      kind: "write",
      path: path.resolve("/etc/passwd")
    });
    expect(outside.allowed).toBe(false);
    expect(outside.reason).toMatch(/outside worktree/);

    const noWorktree = enforcer.enforce(
      mission({ sandboxMode: "workspace-write", worktreePath: null }),
      { kind: "write", path: path.resolve("/tmp/work/file.txt") }
    );
    expect(noWorktree.allowed).toBe(false);
  });

  it("danger-full-access allows everything but flags decisions for audit", () => {
    const m = mission({ sandboxMode: "danger-full-access", worktreePath: null });

    const writeDecision = enforcer.enforce(m, {
      kind: "write",
      path: path.resolve("/etc/passwd")
    });
    expect(writeDecision.allowed).toBe(true);
    expect(writeDecision.flagged).toBe(true);

    const cmdDecision = enforcer.enforce(m, { kind: "command", command: ["rm", "-rf", "/"] });
    expect(cmdDecision.allowed).toBe(true);
    expect(cmdDecision.flagged).toBe(true);
  });
});
