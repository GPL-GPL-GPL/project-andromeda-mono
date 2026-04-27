import type { WorkerProvider, WorkerRuntime } from "@andromeda/shared/domain/types";

/**
 * Channel name constants for the Phase 6 usage IPC surface. The string values
 * are stable contracts shared between main and renderer; never reuse one of
 * these names for an unrelated channel.
 */
export const usageIpcChannels = {
  query: "andromeda:usage:query",
  rollup: "andromeda:usage:rollup",
  budgets: "andromeda:usage:budgets"
} as const;

export type UsageIpcChannel = (typeof usageIpcChannels)[keyof typeof usageIpcChannels];

// ---------------------------------------------------------------------------
// Serializable shapes mirrored from `@main/usage` types
// ---------------------------------------------------------------------------

export type UsageRollupKeyPayload =
  | "mission"
  | "project"
  | "runtime"
  | "provider"
  | "model"
  | "day";

export interface UsageQueryDateRangePayload {
  readonly start: string;
  readonly end: string;
}

export interface UsageQueryFilterPayload {
  readonly missionId?: string;
  readonly projectId?: string;
  readonly runtime?: WorkerRuntime;
  readonly provider?: WorkerProvider;
  readonly model?: string;
  readonly dateRange?: UsageQueryDateRangePayload;
}

export interface UsageEventPayload {
  readonly id: string;
  readonly kind: string;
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

export interface UsageRollupPayload {
  readonly groupBy: UsageRollupKeyPayload;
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

export interface UsageRollupWindowPayload {
  readonly start: string;
  readonly end: string;
}

export interface BudgetScopePayload {
  readonly kind: UsageRollupKeyPayload;
  readonly dimension: string;
}

export interface BudgetPayload {
  readonly id: string;
  readonly scope: BudgetScopePayload;
  readonly thresholdUsd: number;
  readonly window: UsageRollupWindowPayload;
}

export interface UsageBudgetEventPayload {
  readonly id: string;
  readonly budgetId: string;
  readonly status: "ok" | "warning" | "exceeded";
  readonly spentUsd: number;
  readonly thresholdUsd: number;
  readonly observedAt: string;
}

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

export interface UsageQueryRequestPayload {
  readonly filter?: UsageQueryFilterPayload;
}

export interface UsageRollupRequestPayload {
  readonly filter?: UsageQueryFilterPayload;
  readonly groupBy: UsageRollupKeyPayload;
  readonly window?: UsageRollupWindowPayload;
  readonly includeUnattributed?: boolean;
}

export interface UsageBudgetsRequestPayload {
  readonly budgets: readonly BudgetPayload[];
  readonly filter?: UsageQueryFilterPayload;
  readonly window?: UsageRollupWindowPayload;
}

// ---------------------------------------------------------------------------
// Response payloads
// ---------------------------------------------------------------------------

export interface UsageQueryResponsePayload {
  readonly events: readonly UsageEventPayload[];
}

export interface UsageRollupResponsePayload {
  readonly rollups: readonly UsageRollupPayload[];
}

export interface UsageBudgetsResponsePayload {
  readonly evaluations: readonly UsageBudgetEventPayload[];
}

// ---------------------------------------------------------------------------
// Discriminated request/response unions keyed on `channel`
// ---------------------------------------------------------------------------

export type UsageIpcRequest =
  | { readonly channel: typeof usageIpcChannels.query; readonly payload: UsageQueryRequestPayload }
  | { readonly channel: typeof usageIpcChannels.rollup; readonly payload: UsageRollupRequestPayload }
  | {
      readonly channel: typeof usageIpcChannels.budgets;
      readonly payload: UsageBudgetsRequestPayload;
    };

export type UsageIpcSuccess<TChannel extends UsageIpcChannel, TData> = {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
};

export type UsageIpcFailure<TChannel extends UsageIpcChannel> = {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
};

export type UsageIpcResponse =
  | UsageIpcSuccess<typeof usageIpcChannels.query, UsageQueryResponsePayload>
  | UsageIpcFailure<typeof usageIpcChannels.query>
  | UsageIpcSuccess<typeof usageIpcChannels.rollup, UsageRollupResponsePayload>
  | UsageIpcFailure<typeof usageIpcChannels.rollup>
  | UsageIpcSuccess<typeof usageIpcChannels.budgets, UsageBudgetsResponsePayload>
  | UsageIpcFailure<typeof usageIpcChannels.budgets>;

// ---------------------------------------------------------------------------
// Preload-facing API surface (typed for renderer consumption)
// ---------------------------------------------------------------------------

export interface UsagePreloadApi {
  query(
    payload: UsageQueryRequestPayload
  ): Promise<
    | UsageIpcSuccess<typeof usageIpcChannels.query, UsageQueryResponsePayload>
    | UsageIpcFailure<typeof usageIpcChannels.query>
  >;
  rollup(
    payload: UsageRollupRequestPayload
  ): Promise<
    | UsageIpcSuccess<typeof usageIpcChannels.rollup, UsageRollupResponsePayload>
    | UsageIpcFailure<typeof usageIpcChannels.rollup>
  >;
  budgets(
    payload: UsageBudgetsRequestPayload
  ): Promise<
    | UsageIpcSuccess<typeof usageIpcChannels.budgets, UsageBudgetsResponsePayload>
    | UsageIpcFailure<typeof usageIpcChannels.budgets>
  >;
}
