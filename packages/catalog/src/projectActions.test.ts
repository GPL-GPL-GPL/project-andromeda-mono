import path from "node:path";

import { describe, expect, it } from "vitest";

import type { SafetyPolicy } from "@andromeda/shared/domain/types";

import { PolicyProjectActionGate } from "./projectActions";

import type { ProjectActionRequest } from "./projectActions";

function policy(overrides: Partial<SafetyPolicy> = {}): SafetyPolicy {
  return {
    id: "test-policy",
    allowedPaths: [path.resolve("/tmp/work")],
    deniedCommands: ["rm", "regex:^curl\\b"],
    approvalThresholds: [],
    networkPolicy: "local-only",
    sandboxMode: "workspace-write",
    destructiveActionRules: [],
    ...overrides
  };
}

describe("PolicyProjectActionGate.evaluate", () => {
  const gate = new PolicyProjectActionGate();

  it("allows open-folder under an allowed path", async () => {
    const decision = await gate.evaluate(
      {
        kind: "open-folder",
        projectId: "p-1",
        absolutePath: path.resolve("/tmp/work/sub")
      },
      policy()
    );
    expect(decision.allowed).toBe(true);
  });

  it("denies open-editor outside the allowed roots", async () => {
    const decision = await gate.evaluate(
      {
        kind: "open-editor",
        projectId: "p-1",
        absolutePath: path.resolve("/etc/secrets"),
        editorId: null
      },
      policy()
    );
    expect(decision.allowed).toBe(false);
    expect(decision.reason ?? "").toMatch(/outside policy allowed roots/);
  });

  it("denies a run-dev-command whose head matches a deny token", async () => {
    const decision = await gate.evaluate(
      {
        kind: "run-dev-command",
        projectId: "p-1",
        devAction: {
          id: "dev-1",
          label: "rm",
          command: ["rm", "-rf", "."],
          workingDirectory: path.resolve("/tmp/work")
        }
      },
      policy()
    );
    expect(decision.allowed).toBe(false);
    expect(decision.reason ?? "").toMatch(/denied by policy/);
  });

  it("denies a run-dev-command whose joined argv matches a regex deny rule", async () => {
    const decision = await gate.evaluate(
      {
        kind: "run-dev-command",
        projectId: "p-1",
        devAction: {
          id: "dev-2",
          label: "curl",
          command: ["curl", "https://example.com"],
          workingDirectory: path.resolve("/tmp/work")
        }
      },
      policy()
    );
    expect(decision.allowed).toBe(false);
  });

  it("allows a run-dev-command whose head is not denied and cwd is in scope", async () => {
    const decision = await gate.evaluate(
      {
        kind: "run-dev-command",
        projectId: "p-1",
        devAction: {
          id: "dev-3",
          label: "npm dev",
          command: ["npm", "run", "dev"],
          workingDirectory: path.resolve("/tmp/work/app")
        }
      },
      policy()
    );
    expect(decision.allowed).toBe(true);
  });

  it("denies open-local-url when network policy is offline", async () => {
    const decision = await gate.evaluate(
      {
        kind: "open-local-url",
        projectId: "p-1",
        url: { label: "dev", href: "http://localhost:5173", source: "detected" }
      },
      policy({ networkPolicy: "offline" })
    );
    expect(decision.allowed).toBe(false);
    expect(decision.reason ?? "").toMatch(/offline/);
  });

  it("allows open-local-url to localhost when policy is local-only", async () => {
    const decision = await gate.evaluate(
      {
        kind: "open-local-url",
        projectId: "p-1",
        url: { label: "dev", href: "http://localhost:5173", source: "detected" }
      },
      policy({ networkPolicy: "local-only" })
    );
    expect(decision.allowed).toBe(true);
  });

  it("denies open-git-origin to a remote host when local-only", async () => {
    const decision = await gate.evaluate(
      {
        kind: "open-git-origin",
        projectId: "p-1",
        remoteUrl: "https://github.com/example/repo"
      },
      policy({ networkPolicy: "local-only" })
    );
    expect(decision.allowed).toBe(false);
  });

  it("allows open-git-origin to any host when network policy is open", async () => {
    const decision = await gate.evaluate(
      {
        kind: "open-git-origin",
        projectId: "p-1",
        remoteUrl: "https://github.com/example/repo"
      },
      policy({ networkPolicy: "open" })
    );
    expect(decision.allowed).toBe(true);
  });

  it("flags approved-network destinations as allowed but tagged for approval", async () => {
    const decision = await gate.evaluate(
      {
        kind: "open-local-url",
        projectId: "p-1",
        url: { label: "dev", href: "https://staging.example.com", source: "user" }
      },
      policy({ networkPolicy: "approved" })
    );
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe("requires-approval");
  });
});

describe("catalog IPC channel constants", () => {
  it("exposes the four phase 1 catalog channels", async () => {
    const { catalogIpcChannels } = await import("@andromeda/shared/ipc/catalogChannels");
    expect(catalogIpcChannels.refresh).toBe("andromeda:catalog:refresh");
    expect(catalogIpcChannels.list).toBe("andromeda:catalog:list");
    expect(catalogIpcChannels.action).toBe("andromeda:catalog:action");
    expect(catalogIpcChannels.setLifecycle).toBe("andromeda:catalog:set-lifecycle");
  });
});

// Compile-time guard: the `ProjectActionRequest` discriminated union must
// stay aligned with the channel payload shape for `run-dev-command`.
const _devCommandRequest: ProjectActionRequest = {
  kind: "run-dev-command",
  projectId: "p-1",
  devAction: {
    id: "dev-x",
    label: "noop",
    command: ["true"],
    workingDirectory: path.resolve("/tmp/work")
  }
};
void _devCommandRequest;
