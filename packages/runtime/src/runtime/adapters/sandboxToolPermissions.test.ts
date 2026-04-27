import { describe, expect, it } from "vitest";

import type { Mission } from "@andromeda/shared/domain/types";

import {
  BASH_READ_ONLY_PREFIXES,
  isBashCommandReadOnly,
  policyForMission
} from "./sandboxToolPermissions";

function fakeMission(sandboxMode: Mission["sandboxMode"]): Mission {
  return {
    id: "m-test",
    targetStarId: "star-1",
    prompt: "p",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode,
    worktreePath: "/tmp/wt",
    status: "running",
    eventStreamId: "es-1",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null
  };
}

describe("policyForMission", () => {
  it("read-only allows Read/Glob/Grep/Bash, denies Write/Edit, flags bashReadOnlyMode", () => {
    const policy = policyForMission(fakeMission("read-only"));
    expect(policy.allowedTools).toContain("Read");
    expect(policy.allowedTools).toContain("Glob");
    expect(policy.allowedTools).toContain("Grep");
    expect(policy.allowedTools).toContain("Bash");
    expect(policy.allowedTools).not.toContain("Write");
    expect(policy.allowedTools).not.toContain("Edit");
    expect(policy.disallowedTools).toContain("Write");
    expect(policy.disallowedTools).toContain("Edit");
    expect(policy.bashReadOnlyMode).toBe(true);
  });

  it("workspace-write allows Read+Write+Edit, leaves bashReadOnlyMode off", () => {
    const policy = policyForMission(fakeMission("workspace-write"));
    expect(policy.allowedTools).toContain("Write");
    expect(policy.allowedTools).toContain("Edit");
    expect(policy.allowedTools).toContain("MultiEdit");
    expect(policy.disallowedTools).toContain("WebFetch");
    expect(policy.bashReadOnlyMode).toBe(false);
  });

  it("danger-full-access allows everything including web tools", () => {
    const policy = policyForMission(fakeMission("danger-full-access"));
    expect(policy.allowedTools).toContain("WebFetch");
    expect(policy.allowedTools).toContain("WebSearch");
    expect(policy.disallowedTools).toEqual([]);
    expect(policy.bashReadOnlyMode).toBe(false);
  });
});

describe("isBashCommandReadOnly", () => {
  it("accepts known read-only prefixes with arguments", () => {
    expect(isBashCommandReadOnly("ls -la")).toBe(true);
    expect(isBashCommandReadOnly("cat README.md")).toBe(true);
    expect(isBashCommandReadOnly("git status")).toBe(true);
    expect(isBashCommandReadOnly("git log --oneline -10")).toBe(true);
    expect(isBashCommandReadOnly("grep -r foo src")).toBe(true);
  });

  it("accepts pipelines that begin with a read-only prefix", () => {
    expect(isBashCommandReadOnly("grep foo file | head")).toBe(true);
    expect(isBashCommandReadOnly("ls -la | wc -l")).toBe(true);
  });

  it("rejects mutating commands", () => {
    expect(isBashCommandReadOnly("rm -rf node_modules")).toBe(false);
    expect(isBashCommandReadOnly("git push origin main")).toBe(false);
    expect(isBashCommandReadOnly("git commit -m foo")).toBe(false);
    expect(isBashCommandReadOnly("npm install")).toBe(false);
    expect(isBashCommandReadOnly("touch newfile")).toBe(false);
  });

  it("rejects empty strings and whitespace", () => {
    expect(isBashCommandReadOnly("")).toBe(false);
    expect(isBashCommandReadOnly("   ")).toBe(false);
  });

  it("rejects partial prefix matches that aren't followed by a space", () => {
    // "lsof" must not be allowed by the "ls" prefix.
    expect(isBashCommandReadOnly("lsof -i")).toBe(false);
    // "cat-thing" must not be allowed by the "cat" prefix.
    expect(isBashCommandReadOnly("catx README")).toBe(false);
  });

  it("BASH_READ_ONLY_PREFIXES is a non-empty readonly list", () => {
    expect(BASH_READ_ONLY_PREFIXES.length).toBeGreaterThan(5);
  });
});
