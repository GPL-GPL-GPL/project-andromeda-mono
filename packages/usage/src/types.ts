import type { WorkerProvider, WorkerRuntime } from "@andromeda/shared/domain/types";

/**
 * Discriminator for the source of a recorded usage event.
 *
 * - `claude-message`: a single Claude turn (assistant message + tool calls bundle).
 * - `claude-tool-call`: a discrete tool call observed in Claude session jsonl.
 * - `codex-step`: a single planner/executor step in Codex CLI session log.
 * - `api-request` / `api-response`: provider-API runtimes (anthropic-api, openai-api).
 */
export type UsageEventKind =
  | "claude-message"
  | "claude-tool-call"
  | "codex-step"
  | "api-request"
  | "api-response";

/**
 * Recognized provenance for a batch of imported usage events. Drives importer dispatch
 * and rollup tagging (e.g. distinguishing CLI logs vs. provider exports).
 */
export type UsageImportSource =
  | "claude-cli-logs"
  | "codex-cli-logs"
  | "openai-api-export"
  | "anthropic-api-export";

/**
 * A single usage event captured by an importer or attributor. Append-only by contract.
 *
 * - Token fields are always non-negative integers. Cache fields are zero when the
 *   provider does not surface prompt-caching billing.
 * - `reasoningTokens` covers OpenAI o1/o3-style hidden reasoning passes; zero otherwise.
 * - `costUsd` is `null` when pricing is unavailable for the model at attribution time.
 */
export interface UsageEvent {
  readonly id: string;
  readonly kind: UsageEventKind;
  readonly runtime: WorkerRuntime;
  readonly provider: WorkerProvider;
  readonly missionId: string | null;
  readonly projectId: string | null;
  readonly occurredAt: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number | null;
  readonly model: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
}

/**
 * Dimensions accepted by `UsageRollupService.rollup`. `day` produces an ISO date
 * (e.g. `"2026-04-26"`) for the `dimension` field; the rest produce the raw id.
 */
export type UsageRollupKey = "mission" | "project" | "runtime" | "provider" | "model" | "day";

export interface UsageRollup {
  readonly groupBy: UsageRollupKey;
  readonly dimension: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number;
  readonly eventCount: number;
  readonly windowStart: string;
  readonly windowEnd: string;
}

export interface UsageQueryDateRange {
  readonly start: string;
  readonly end: string;
}

/**
 * Filter passed to `UsageStore.query`. All fields optional; absent fields mean
 * "no constraint on that dimension". `exactOptionalPropertyTypes` is honored —
 * callers must omit a field rather than pass `undefined` explicitly.
 */
export interface UsageQueryFilter {
  readonly missionId?: string;
  readonly projectId?: string;
  readonly runtime?: WorkerRuntime;
  readonly provider?: WorkerProvider;
  readonly model?: string;
  readonly dateRange?: UsageQueryDateRange;
}

export interface UsageImportError {
  readonly path: string;
  readonly reason: string;
}

export interface UsageImportResult {
  readonly source: UsageImportSource;
  readonly eventsImported: number;
  readonly skipped: number;
  readonly errors: readonly UsageImportError[];
}
