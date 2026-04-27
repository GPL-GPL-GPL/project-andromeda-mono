import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

import type { WorkerProvider } from "@andromeda/shared/domain/types";

import type { UsageEvent } from "./types";

/**
 * Reads Codex CLI session logs and emits normalized `UsageEvent`s.
 *
 * Implementations are expected to walk `<directory>/<sessionId>/...` (or the
 * `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` layout the CLI ships today),
 * parse planner/executor steps, and yield each step as a `codex-step` event.
 * Streaming preserves memory headroom on long sessions.
 */
export interface CodexUsageImporter {
  /**
   * @param directory Root directory containing per-session Codex log folders
   *   (typically resolves to `~/.codex/sessions` on the operator machine).
   */
  importFrom(directory: string): AsyncIterable<UsageEvent>;
}

interface CodexJsonlLine {
  readonly timestamp?: unknown;
  readonly type?: unknown;
  readonly payload?: {
    readonly type?: unknown;
    readonly model?: unknown;
    readonly turn_id?: unknown;
    readonly info?: {
      readonly last_token_usage?: {
        readonly input_tokens?: unknown;
        readonly cached_input_tokens?: unknown;
        readonly output_tokens?: unknown;
        readonly reasoning_output_tokens?: unknown;
      };
    };
    readonly collaboration_mode?: {
      readonly settings?: {
        readonly model?: unknown;
      };
    };
  };
}

interface SessionContext {
  model: string | null;
  sessionId: string | null;
  turnId: string | null;
}

/**
 * Filesystem-backed importer reading Codex session jsonl logs.
 *
 * Parsing decisions:
 * - Each `event_msg` line whose `payload.type === "token_count"` and which carries
 *   a non-null `payload.info.last_token_usage` is emitted as a `codex-step`. The
 *   first `token_count` line of a session typically has `info: null` (rate-limit
 *   ping only); those are skipped.
 * - Per-line model resolution: track the most recent `turn_context.payload.model`
 *   (Codex emits one before each task). Default provider is `openai`; if the
 *   resolved model name starts with `claude` we override to `anthropic`.
 * - `id` is derived from `turn_id` when present (so re-imports of the same
 *   session are idempotent) and falls back to `crypto.randomUUID()`.
 * - Lines that fail to parse are logged via `console.error` and skipped.
 */
export class FilesystemCodexUsageImporter implements CodexUsageImporter {
  public async *importFrom(directory: string): AsyncIterable<UsageEvent> {
    const sessionFiles = await collectSessionFiles(directory);
    for (const file of sessionFiles) {
      yield* readSessionFile(file);
    }
  }
}

async function collectSessionFiles(root: string): Promise<readonly string[]> {
  const files: string[] = [];
  await walk(root, files);
  files.sort();
  return files;
}

async function walk(directory: string, out: string[]): Promise<void> {
  let entries: readonly { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    console.error(
      `[FilesystemCodexUsageImporter] failed to read directory ${directory}:`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    return;
  }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(full, out);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
}

async function* readSessionFile(filePath: string): AsyncIterable<UsageEvent> {
  let stream: ReturnType<typeof createReadStream>;
  try {
    stream = createReadStream(filePath, { encoding: "utf8" });
  } catch (error) {
    console.error(
      `[FilesystemCodexUsageImporter] failed to open ${filePath}:`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    return;
  }

  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  const ctx: SessionContext = {
    model: null,
    sessionId: deriveSessionIdFromPath(filePath),
    turnId: null
  };
  let lineNumber = 0;
  try {
    for await (const rawLine of reader) {
      lineNumber += 1;
      const line = rawLine.trim();
      if (line.length === 0) {
        continue;
      }
      const event = parseLine(line, filePath, lineNumber, ctx);
      if (event !== null) {
        yield event;
      }
    }
  } finally {
    reader.close();
    stream.destroy();
  }
}

function parseLine(
  line: string,
  filePath: string,
  lineNumber: number,
  ctx: SessionContext
): UsageEvent | null {
  let parsed: CodexJsonlLine;
  try {
    parsed = JSON.parse(line) as CodexJsonlLine;
  } catch (error) {
    console.error(
      `[FilesystemCodexUsageImporter] JSON parse failure at ${filePath}:${lineNumber}:`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    return null;
  }

  const lineType = parsed.type;
  const payloadType = parsed.payload?.type;

  // Track session model so subsequent token_count lines can be priced.
  if (lineType === "turn_context") {
    const turnModel = stringField(parsed.payload?.model);
    if (turnModel !== null) {
      ctx.model = turnModel;
    }
    const settingsModel = stringField(parsed.payload?.collaboration_mode?.settings?.model);
    if (settingsModel !== null) {
      ctx.model = settingsModel;
    }
    const turnId = stringField(parsed.payload?.turn_id);
    if (turnId !== null) {
      ctx.turnId = turnId;
    }
    return null;
  }

  if (lineType !== "event_msg" || payloadType !== "token_count") {
    return null;
  }

  const lastUsage = parsed.payload?.info?.last_token_usage;
  if (lastUsage === undefined || lastUsage === null) {
    // Heartbeat/rate-limit ping with no token delta.
    return null;
  }

  const occurredAt = stringField(parsed.timestamp);
  if (occurredAt === null) {
    console.error(
      `[FilesystemCodexUsageImporter] missing timestamp at ${filePath}:${lineNumber}`
    );
    return null;
  }

  const inputTokens = numericField(lastUsage.input_tokens);
  const cacheReadTokens = numericField(lastUsage.cached_input_tokens);
  const outputTokens = numericField(lastUsage.output_tokens);
  const reasoningTokens = numericField(lastUsage.reasoning_output_tokens);

  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && reasoningTokens === 0) {
    return null;
  }

  const provider = resolveProvider(ctx.model);
  // Stable id: composite of session + turn + line so re-imports are idempotent.
  const idSeed = ctx.sessionId !== null && ctx.turnId !== null
    ? `${ctx.sessionId}:${ctx.turnId}:${lineNumber}`
    : null;
  const id = idSeed ?? randomUUID();

  return {
    id,
    kind: "codex-step",
    runtime: "codex-cli",
    provider,
    missionId: null,
    projectId: null,
    occurredAt,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens: 0,
    reasoningTokens,
    costUsd: null,
    model: ctx.model,
    payload: {
      sourcePath: filePath,
      sourceLine: lineNumber,
      sessionId: ctx.sessionId,
      turnId: ctx.turnId
    }
  };
}

function deriveSessionIdFromPath(filePath: string): string | null {
  // `<root>/<sessionId>/<file>.jsonl` or `<root>/YYYY/MM/DD/rollout-...-<sessionId>.jsonl`.
  const base = path.basename(filePath, ".jsonl");
  const rolloutMatch = /^rollout-.*?-([0-9a-f-]{8,})$/i.exec(base);
  if (rolloutMatch !== null && rolloutMatch[1] !== undefined) {
    return rolloutMatch[1];
  }
  const parent = path.basename(path.dirname(filePath));
  if (parent.length > 0 && parent !== "." && parent !== "/") {
    return parent;
  }
  return null;
}

function resolveProvider(model: string | null): WorkerProvider {
  if (model !== null && model.toLowerCase().startsWith("claude")) {
    return "anthropic";
  }
  return "openai";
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
