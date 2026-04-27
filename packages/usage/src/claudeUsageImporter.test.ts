import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FilesystemClaudeUsageImporter } from "./claudeUsageImporter";
import type { UsageEvent } from "./types";

async function drain(iter: AsyncIterable<UsageEvent>): Promise<UsageEvent[]> {
  const out: UsageEvent[] = [];
  for await (const event of iter) {
    out.push(event);
  }
  return out;
}

describe("FilesystemClaudeUsageImporter", () => {
  let tmpRoot = "";
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), "andromeda-claude-importer-"));
    consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(async () => {
    consoleSpy.mockRestore();
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it("parses assistant lines and classifies tool_use content as claude-tool-call", async () => {
    const projectDir = path.join(tmpRoot, "C--Users-test-proj");
    await mkdir(projectDir, { recursive: true });
    const sessionPath = path.join(projectDir, "session-a.jsonl");
    const messageLine = JSON.stringify({
      type: "assistant",
      timestamp: "2026-04-26T12:00:00.000Z",
      uuid: "uuid-msg-1",
      sessionId: "session-a",
      message: {
        id: "msg_1",
        model: "claude-opus-4-7",
        content: [{ type: "text", text: "hello" }],
        usage: {
          input_tokens: 10,
          output_tokens: 20,
          cache_read_input_tokens: 5,
          cache_creation_input_tokens: 7
        }
      }
    });
    const toolLine = JSON.stringify({
      type: "assistant",
      timestamp: "2026-04-26T12:00:01.000Z",
      uuid: "uuid-tool-1",
      sessionId: "session-a",
      message: {
        id: "msg_2",
        model: "claude-opus-4-7",
        content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: {} }],
        usage: { input_tokens: 6, output_tokens: 200 }
      }
    });
    await writeFile(sessionPath, `${messageLine}\n${toolLine}\n`, "utf8");

    const importer = new FilesystemClaudeUsageImporter();
    const events = await drain(importer.importFrom(tmpRoot));

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      id: "uuid-msg-1",
      kind: "claude-message",
      runtime: "claude-code-cli",
      provider: "anthropic",
      occurredAt: "2026-04-26T12:00:00.000Z",
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 7,
      model: "claude-opus-4-7"
    });
    expect(events[1]?.kind).toBe("claude-tool-call");
    expect(events[1]?.id).toBe("uuid-tool-1");
  });

  it("skips lines that fail to parse and lines without usage payload", async () => {
    const projectDir = path.join(tmpRoot, "proj");
    await mkdir(projectDir, { recursive: true });
    const sessionPath = path.join(projectDir, "session-b.jsonl");
    const validLine = JSON.stringify({
      type: "assistant",
      timestamp: "2026-04-26T13:00:00.000Z",
      uuid: "uuid-valid",
      message: {
        id: "msg_v",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "ok" }],
        usage: { input_tokens: 1, output_tokens: 2 }
      }
    });
    const queueLine = JSON.stringify({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: "2026-04-26T13:00:00.500Z"
    });
    const garbage = "{not json";
    await writeFile(
      sessionPath,
      `${validLine}\n${queueLine}\n${garbage}\n\n${validLine}\n`,
      "utf8"
    );

    const importer = new FilesystemClaudeUsageImporter();
    const events = await drain(importer.importFrom(tmpRoot));

    expect(events).toHaveLength(2);
    expect(events.every((e) => e.id === "uuid-valid")).toBe(true);
    expect(consoleSpy).toHaveBeenCalled();
  });

  it("generates a UUID when neither uuid nor message.id is present", async () => {
    const projectDir = path.join(tmpRoot, "proj2");
    await mkdir(projectDir, { recursive: true });
    const sessionPath = path.join(projectDir, "session-c.jsonl");
    const line = JSON.stringify({
      type: "assistant",
      timestamp: "2026-04-26T14:00:00.000Z",
      message: {
        model: "claude-haiku-4-5",
        content: [{ type: "text", text: "hi" }],
        usage: { input_tokens: 3, output_tokens: 4 }
      }
    });
    await writeFile(sessionPath, `${line}\n`, "utf8");

    const importer = new FilesystemClaudeUsageImporter();
    const events = await drain(importer.importFrom(tmpRoot));

    expect(events).toHaveLength(1);
    const id = events[0]?.id ?? "";
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });
});
