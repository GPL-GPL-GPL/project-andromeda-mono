import type {
  ModelSelection,
  WorkerProvider,
  WorkerRuntime
} from "@andromeda/shared/domain/types";

/**
 * Discriminator for the source of a recorded usage event.
 * Current events come from the Anthropic SDK-backed `andromeda-agent`
 * runtime. The event kind names describe SDK semantics rather than old log
 * file formats.
 */
export type UsageEventKind =
  | "sdk-turn"
  | "sdk-tool-call";

/**
 * Recognized provenance for current usage events.
 */
export type UsageImportSource = "anthropic-agent-sdk";

/**
 * A single usage event captured by an importer or attributor. Append-only by contract.
 *
 * - Token fields are always non-negative integers. Cache fields are zero when the
 *   provider does not surface prompt-caching billing.
 * - `reasoningTokens` is reserved for provider metadata that exposes hidden
 *   reasoning tokens; current SDK events should set it to zero unless that
 *   field is available.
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

/**
 * Structural shape accepted from the Claude Agent SDK result message or from
 * the mission-audit telemetry payload projected from that result. The helpers
 * intentionally accept both SDK snake_case and Andromeda audit camelCase keys
 * so live writes and audit reconciliation share one conversion path.
 */
export interface SdkTurnUsagePayload extends Readonly<Record<string, unknown>> {
  readonly subtype?: string;
  readonly uuid?: string;
  readonly resultUuid?: string;
  readonly session_id?: string;
  readonly sessionId?: string;
  readonly num_turns?: number;
  readonly numTurns?: number;
  readonly stop_reason?: string | null;
  readonly stopReason?: string | null;
  readonly duration_ms?: number;
  readonly durationMs?: number;
  readonly duration_api_ms?: number;
  readonly durationApiMs?: number;
  readonly total_cost_usd?: number;
  readonly totalCostUsd?: number;
  readonly usage?: Readonly<Record<string, unknown>> | null;
  readonly modelUsage?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | null;
  readonly modelSelection?: ModelSelection;
  readonly requestedModelId?: string;
}

export type SdkUsageRecordSource = "live" | "audit-reconciliation";

export interface SdkUsageConversionInput {
  readonly missionId: string | null;
  readonly projectId: string | null;
  readonly workerId?: string | null;
  readonly auditEntryId?: string | null;
  readonly occurredAt: string;
  readonly result: SdkTurnUsagePayload;
  readonly modelSelection?: ModelSelection;
  readonly source?: SdkUsageRecordSource;
}

export interface SdkToolCallUsagePayload extends Readonly<Record<string, unknown>> {
  readonly id?: string | null;
  readonly index?: number;
  readonly name?: string;
  readonly input?: unknown;
}

export interface SdkToolCallUsageConversionInput {
  readonly missionId: string | null;
  readonly projectId: string | null;
  readonly workerId?: string | null;
  readonly auditEntryId?: string | null;
  readonly occurredAt: string;
  readonly sessionId?: string | null;
  readonly assistantMessageId?: string | null;
  readonly toolCalls: readonly SdkToolCallUsagePayload[];
  readonly modelSelection?: ModelSelection;
  readonly source?: SdkUsageRecordSource;
}
