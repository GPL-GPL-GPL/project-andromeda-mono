import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mission } from "@andromeda/shared/domain/types";

import { buildClaudeArgs, ClaudeCodeCliAdapter } from "./claudeCodeCliAdapter";
import { buildCodexArgs, CodexCliAdapter } from "./codexCliAdapter";

const cliCapabilities = {
  supportsStreaming: true,
  supportsWorktrees: true,
  supportsArtifactCollection: true,
  supportsCostEstimation: true
} as const;

interface FakeChild extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  pid: number;
  kill(signal?: NodeJS.Signals): boolean;
}

function makeFakeChild(): FakeChild {
  const emitter = new EventEmitter() as FakeChild;
  emitter.stdin = new PassThrough();
  emitter.stdout = new PassThrough();
  emitter.stderr = new PassThrough();
  emitter.exitCode = null;
  emitter.signalCode = null;
  emitter.pid = 99999;
  emitter.kill = vi.fn().mockReturnValue(true);
  return emitter;
}

const baseMission: Mission = {
  id: "mission-test-1",
  targetStarId: "star-test-1",
  prompt: "do the thing",
  runtime: "codex-cli",
  role: "implementer",
  sandboxMode: "workspace-write",
  worktreePath: "/tmp/mission-test-1",
  status: "running",
  eventStreamId: "stream-1",
  reviewBundleId: null,
  memoryLinkIds: [],
  lastTurnAt: null
};

// Hoisted refs so vi.mock factories can reach them.
const hoisted = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  locateBinaryMock: vi.fn()
}));

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return {
    ...actual,
    spawn: hoisted.spawnMock
  };
});

vi.mock("./cliProbe", () => ({
  locateBinary: hoisted.locateBinaryMock,
  probeVersion: vi.fn().mockResolvedValue(true)
}));

describe("CLI adapter capabilities", () => {
  it("CodexCliAdapter reports full CLI capabilities including worktree support", () => {
    expect(new CodexCliAdapter().describeCapabilities()).toEqual(cliCapabilities);
  });

  it("ClaudeCodeCliAdapter reports full CLI capabilities including worktree support", () => {
    expect(new ClaudeCodeCliAdapter().describeCapabilities()).toEqual(cliCapabilities);
  });

  it("CodexCliAdapter has the codex-cli runtime id", () => {
    expect(new CodexCliAdapter().id).toBe("codex-cli");
  });

  it("ClaudeCodeCliAdapter has the claude-code-cli runtime id", () => {
    expect(new ClaudeCodeCliAdapter().id).toBe("claude-code-cli");
  });
});

describe("CLI adapter streaming flag args", () => {
  it("Codex spawn uses --json", () => {
    expect(buildCodexArgs()).toEqual(["--json"]);
  });

  it("Claude Code spawn uses --print --output-format=stream-json", () => {
    expect(buildClaudeArgs()).toEqual(["--print", "--output-format=stream-json"]);
  });
});

describe("CodexCliAdapter.spawn (mocked spawn + locateBinary)", () => {
  let consoleErrSpy: ReturnType<typeof vi.spyOn>;
  let fakeChild: FakeChild;

  beforeEach(() => {
    consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeChild = makeFakeChild();
    hoisted.spawnMock.mockReset();
    hoisted.spawnMock.mockReturnValue(fakeChild);
    hoisted.locateBinaryMock.mockReset();
    hoisted.locateBinaryMock.mockResolvedValue("/usr/local/bin/codex");
  });

  afterEach(() => {
    consoleErrSpy.mockRestore();
  });

  it("invokes spawn with the codex --json flag and the mission worktree as cwd", async () => {
    const adapter = new CodexCliAdapter();
    const worker = await adapter.spawn(baseMission);

    expect(worker.runtime).toBe("codex-cli");
    expect(worker.status).toBe("running");
    expect(worker.currentMissionId).toBe(baseMission.id);
    expect(hoisted.spawnMock).toHaveBeenCalledTimes(1);
    const call = hoisted.spawnMock.mock.calls[0] as [
      string,
      readonly string[],
      Record<string, unknown>
    ];
    expect(call[0]).toBe("/usr/local/bin/codex");
    expect(call[1]).toEqual(["--json"]);
    expect(call[2]["cwd"]).toBe("/tmp/mission-test-1");
    expect(call[2]["windowsHide"]).toBe(true);
  });

  it("writes the mission prompt to stdin and ends the stream", async () => {
    const writeSpy = vi.spyOn(fakeChild.stdin, "write");
    const endSpy = vi.spyOn(fakeChild.stdin, "end");

    const adapter = new CodexCliAdapter();
    await adapter.spawn(baseMission);

    expect(writeSpy).toHaveBeenCalledWith(baseMission.prompt);
    expect(endSpy).toHaveBeenCalled();
  });

  it("falls back to process.cwd() when worktreePath is null", async () => {
    const adapter = new CodexCliAdapter();
    await adapter.spawn({ ...baseMission, worktreePath: null });

    const call = hoisted.spawnMock.mock.calls[0] as [
      string,
      readonly string[],
      Record<string, unknown>
    ];
    expect(call[2]["cwd"]).toBe(process.cwd());
  });
});

describe("ClaudeCodeCliAdapter.spawn (mocked spawn + locateBinary)", () => {
  let consoleErrSpy: ReturnType<typeof vi.spyOn>;
  let fakeChild: FakeChild;

  beforeEach(() => {
    consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeChild = makeFakeChild();
    hoisted.spawnMock.mockReset();
    hoisted.spawnMock.mockReturnValue(fakeChild);
    hoisted.locateBinaryMock.mockReset();
    hoisted.locateBinaryMock.mockResolvedValue("/usr/local/bin/claude");
  });

  afterEach(() => {
    consoleErrSpy.mockRestore();
  });

  it("invokes spawn with claude --print --output-format=stream-json", async () => {
    const adapter = new ClaudeCodeCliAdapter();
    await adapter.spawn({ ...baseMission, runtime: "claude-code-cli" });

    expect(hoisted.spawnMock).toHaveBeenCalledTimes(1);
    const call = hoisted.spawnMock.mock.calls[0] as [
      string,
      readonly string[],
      Record<string, unknown>
    ];
    expect(call[0]).toBe("/usr/local/bin/claude");
    expect(call[1]).toEqual(["--print", "--output-format=stream-json"]);
    expect(call[2]["cwd"]).toBe("/tmp/mission-test-1");
  });
});

describe("CLI adapter estimateCost", () => {
  it("Codex returns null (CLI cost is post-stream)", async () => {
    const result = await new CodexCliAdapter().estimateCost(baseMission);
    expect(result).toBeNull();
  });

  it("Claude Code returns null (CLI cost is post-stream)", async () => {
    const result = await new ClaudeCodeCliAdapter().estimateCost(baseMission);
    expect(result).toBeNull();
  });
});
