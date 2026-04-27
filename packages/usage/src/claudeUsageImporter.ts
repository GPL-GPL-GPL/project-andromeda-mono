import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

import type { UsageEvent, UsageEventKind } from "./types";

/**
 * Reads Claude Code CLI session logs and emits normalized `UsageEvent`s.
 *
 * Implementations are expected to walk `<directory>/<projectHash>/<sessionId>.jsonl`,
 * parse one event per line, and yield each event as it is read so large session files
 * never need to be materialized in memory at once.
 */
export interface ClaudeUsageImporter {
  /**
   * @param directory Root directory containing per-project hashed session folders
   *   (typically resolves to `~/.claude/projects` on the operator machine).
   */
  importFrom(directory: string): AsyncIterable<UsageEvent>;
}

interface ClaudeJsonlLine {
  readonly type?: unknown;
  readonly timestamp?: unknown;
  readonly uuid?: unknown;
  readonly sessionId?: unknown;
  readonly message?: {
    readonly id?: unknown;
    readonly model?: unknown;
    readonly content?: unknown;
    readonly usage?: {
      readonly input_tokens?: unknown;
      readonly output_tokens?: unknown;
      readonly cache_read_input_tokens?: unknown;
      readonly cache_creation_input_tokens?: unknown;
    };
  };
}

/**
 * Filesystem-backed importer reading `<directory>/<projectHash>/<sessionId>.jsonl`.
 *
 * Parsing decisions:
 * - Only lines that carry a `message.usage` payload are emitted — heartbeat /
 *   queue-operation / attachment lines have no token cost so they are skipped
 *   silently (not an error).
 * - A line is classified `claude-tool-call` if any block in `message.content`
 *   has `type === "tool_use"`; otherwise it is a `claude-message`. This mirrors
 *   the Anthropic SDK convention where assistant turns can interleave text +
 *   tool calls in a single message but the billing-relevant artifact is the
 *   tool invocation itself.
 * - Lines that fail to parse are logged via `console.error` and skipped.
 */
export class FilesystemClaudeUsageImporter implements ClaudeUsageImporter {
  public async *importFrom(directory: string): AsyncIterable<UsageEvent> {
    const sessionFiles = await collectSessionFiles(directory);
    for (const file of sessionFiles) {
      yield* readSessionFile(file);
    }
  }
}

async function collectSessionFiles(root: string): Promise<readonly string[]> {
  let entries: readonly { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    console.error(
      `[FilesystemClaudeUsageImporter] failed to read root directory ${root}:`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    return [];
  }

  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      // Each subdirectory is a projectHash bucket; sessions live one level deep.
      let inner: readonly { name: string; isFile: () => boolean }[];
      try {
        inner = await readdir(full, { withFileTypes: true });
      } catch (error) {
        console.error(
          `[FilesystemClaudeUsageImporter] failed to read project bucket ${full}:`,
          error instanceof Error ? error.stack ?? error.message : error
        );
        continue;
      }
      for (const child of inner) {
        if (child.isFile() && child.name.endsWith(".jsonl")) {
          files.push(path.join(full, child.name));
        }
      }
      continue;
    }
    // Tolerate flat layouts (test fixtures place .jsonl files directly under root).
    if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      files.push(full);
    }
  }
  return files;
}

async function* readSessionFile(filePath: string): AsyncIterable<UsageEvent> {
  let stream: ReturnType<typeof createReadStream>;
  try {
    stream = createReadStream(filePath, { encoding: "utf8" });
  } catch (error) {
    console.error(
      `[FilesystemClaudeUsageImporter] failed to open ${filePath}:`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    return;
  }

  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  let lineNumber = 0;
  try {
    for await (const rawLine of reader) {
      lineNumber += 1;
      const line = rawLine.trim();
      if (line.length === 0) {
        continue;
      }
      const event = parseLine(line, filePath, lineNumber);
      if (event !== null) {
        yield event;
      }
    }
  } finally {
    reader.close();
    stream.destroy();
  }
}

function parseLine(line: string, filePath: string, lineNumber: number): UsageEvent | null {
  let parsed: ClaudeJsonlLine;
  try {
    parsed = JSON.parse(line) as ClaudeJsonlLine;
  } catch (error) {
    console.error(
      `[FilesystemClaudeUsageImporter] JSON parse failure at ${filePath}:${lineNumber}:`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    return null;
  }

  const usage = parsed.message?.usage;
  if (usage === undefined) {
    // Non-billing lines (queue-operation, attachment, user input) don't carry token usage.
    return null;
  }

  const inputTokens = numericField(usage.input_tokens);
  const outputTokens = numericField(usage.output_tokens);
  const cacheReadTokens = numericField(usage.cache_read_input_tokens);
  const cacheWriteTokens = numericField(usage.cache_creation_input_tokens);

  const occurredAt = stringField(parsed.timestamp);
  if (occurredAt === null) {
    console.error(
      `[FilesystemClaudeUsageImporter] missing timestamp at ${filePath}:${lineNumber}`
    );
    return null;
  }

  const model = stringField(parsed.message?.model);
  const messageId = stringField(parsed.message?.id);
  const lineUuid = stringField(parsed.uuid);
  const id = lineUuid ?? messageId ?? randomUUID();

  const kind: UsageEventKind = hasToolUse(parsed.message?.content)
    ? "claude-tool-call"
    : "claude-message";

  return {
    id,
    kind,
    runtime: "claude-code-cli",
    provider: "anthropic",
    missionId: null,
    projectId: null,
    occurredAt,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: 0,
    costUsd: null,
    model,
    payload: {
      sourcePath: filePath,
      sourceLine: lineNumber,
      sessionId: stringField(parsed.sessionId)
    }
  };
}

function numericField(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  return 0;
}

function stringField(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function hasToolUse(content: unknown): boolean {
  if (!Array.isArray(content)) {
    return false;
  }
  for (const block of content) {
    if (block !== null && typeof block === "object" && "type" in block) {
      const type = (block as { readonly type?: unknown }).type;
      if (type === "tool_use") {
        return true;
      }
    }
  }
  return false;
}
