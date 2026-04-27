import { describe, expect, it, vi } from "vitest";

import { commitTurn } from "./commitTurn";

interface FakeExecCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

interface FakeExecScript {
  readonly cmd: readonly string[];
  readonly stdout?: string;
  readonly stderr?: string;
  readonly throws?: Error;
}

function makeExec(scripts: readonly FakeExecScript[]): {
  readonly exec: (
    file: string,
    args: readonly string[],
    options: { cwd: string; timeout: number; windowsHide: boolean }
  ) => Promise<{ stdout: string; stderr: string }>;
  readonly calls: FakeExecCall[];
} {
  const calls: FakeExecCall[] = [];
  let scriptIndex = 0;
  const exec = async (
    file: string,
    args: readonly string[],
    options: { cwd: string; timeout: number; windowsHide: boolean }
  ): Promise<{ stdout: string; stderr: string }> => {
    calls.push({ file, args: [...args], cwd: options.cwd });
    const script = scripts[scriptIndex];
    scriptIndex += 1;
    if (script === undefined) {
      throw new Error(`fake exec: ran out of scripts at call ${calls.length} (${file} ${args.join(" ")})`);
    }
    if (script.throws !== undefined) {
      throw script.throws;
    }
    return { stdout: script.stdout ?? "", stderr: script.stderr ?? "" };
  };
  return {
    exec: exec as unknown as ReturnType<typeof makeExec>["exec"],
    calls
  };
}

describe("commitTurn", () => {
  it("returns { committed: false } when worktree has no uncommitted changes (read-only turn)", async () => {
    const { exec, calls } = makeExec([
      { cmd: ["status"], stdout: "" }
    ]);
    const result = await commitTurn({
      worktreePath: "/wt/m1",
      assistantText: null,
      timestamp: "2026-04-27T22:00:00.000Z",
      exec: exec as never
    });
    expect(result).toEqual({ committed: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(["status", "--porcelain"]);
  });

  it("commits all files via add -A + commit; returns sha + file list", async () => {
    const { exec, calls } = makeExec([
      { cmd: ["status"], stdout: "?? FOO.md\n M README.md\n" },
      { cmd: ["add"], stdout: "" },
      { cmd: ["commit"], stdout: "" },
      { cmd: ["rev-parse"], stdout: "abc123def4567890\n" }
    ]);
    const result = await commitTurn({
      worktreePath: "/wt/m1",
      assistantText: "Wrote a haiku to FOO.md.",
      timestamp: "2026-04-27T22:00:00.000Z",
      exec: exec as never
    });
    expect(result).toEqual({
      committed: true,
      sha: "abc123def4567890",
      fileCount: 2,
      filePaths: ["FOO.md", "README.md"]
    });

    expect(calls.map((c) => c.args[0])).toEqual(["status", "add", "commit", "rev-parse"]);

    const commitCall = calls[2];
    expect(commitCall?.args).toContain("--no-verify");
    expect(commitCall?.args).toContain("--no-gpg-sign");

    // Commit message subject + file line + assistant body.
    const messageIndex = (commitCall?.args ?? []).indexOf("-m");
    const message = commitCall?.args[messageIndex + 1] ?? "";
    expect(message).toContain("mission turn @ 2026-04-27T22:00:00.000Z");
    expect(message).toContain("2 files: FOO.md, README.md");
    expect(message).toContain("Wrote a haiku to FOO.md.");
  });

  it("trims rename arrows to destination path only", async () => {
    const { exec } = makeExec([
      { cmd: ["status"], stdout: "R  old.txt -> new.txt\n" },
      { cmd: ["add"], stdout: "" },
      { cmd: ["commit"], stdout: "" },
      { cmd: ["rev-parse"], stdout: "deadbeef\n" }
    ]);
    const result = await commitTurn({
      worktreePath: "/wt/m2",
      assistantText: null,
      timestamp: "2026-04-27T22:00:00.000Z",
      exec: exec as never
    });
    expect(result.committed).toBe(true);
    if (result.committed) {
      expect(result.filePaths).toEqual(["new.txt"]);
      expect(result.fileCount).toBe(1);
    }
  });

  it("truncates the file-summary line for many files", async () => {
    const status = ["?? a", "?? b", "?? c", "?? d", "?? e"].join("\n") + "\n";
    const { exec, calls } = makeExec([
      { cmd: ["status"], stdout: status },
      { cmd: ["add"], stdout: "" },
      { cmd: ["commit"], stdout: "" },
      { cmd: ["rev-parse"], stdout: "feedface\n" }
    ]);
    await commitTurn({
      worktreePath: "/wt/m3",
      assistantText: null,
      timestamp: "2026-04-27T22:00:00.000Z",
      exec: exec as never
    });
    const commitCall = calls[2];
    const messageIndex = (commitCall?.args ?? []).indexOf("-m");
    const message = commitCall?.args[messageIndex + 1] ?? "";
    expect(message).toContain("5 files: a, b, c, +2 more");
  });

  it("truncates very long assistant text in the body", async () => {
    const longText = "x".repeat(500);
    const { exec, calls } = makeExec([
      { cmd: ["status"], stdout: "?? a\n" },
      { cmd: ["add"], stdout: "" },
      { cmd: ["commit"], stdout: "" },
      { cmd: ["rev-parse"], stdout: "deadbeef\n" }
    ]);
    await commitTurn({
      worktreePath: "/wt/m4",
      assistantText: longText,
      timestamp: "2026-04-27T22:00:00.000Z",
      exec: exec as never
    });
    const commitCall = calls[2];
    const messageIndex = (commitCall?.args ?? []).indexOf("-m");
    const message = commitCall?.args[messageIndex + 1] ?? "";
    const bodyLine = message.split("\n").pop() ?? "";
    expect(bodyLine.length).toBeLessThanOrEqual(200);
    expect(bodyLine.endsWith("…")).toBe(true);
  });

  it("propagates exec errors so the caller can audit a blocker", async () => {
    const { exec } = makeExec([
      { cmd: ["status"], stdout: "?? a\n" },
      { cmd: ["add"], stdout: "" },
      { cmd: ["commit"], throws: new Error("hook rejected: secret detected") }
    ]);
    await expect(
      commitTurn({
        worktreePath: "/wt/m5",
        assistantText: null,
        timestamp: "2026-04-27T22:00:00.000Z",
        exec: exec as never
      })
    ).rejects.toThrow(/hook rejected/);
  });
});
