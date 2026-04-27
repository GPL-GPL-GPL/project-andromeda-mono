import { ipcMain } from "electron";

import type {
  Budget,
  CostBudgetService,
  UsageEvent,
  UsageQueryFilter,
  UsageRollup,
  UsageRollupKey,
  UsageRollupService,
  UsageRollupWindow,
  UsageStore
} from "@andromeda/usage";
import {
  usageIpcChannels,
  type BudgetPayload,
  type UsageBudgetEventPayload,
  type UsageBudgetsRequestPayload,
  type UsageBudgetsResponsePayload,
  type UsageEventPayload,
  type UsageIpcFailure,
  type UsageIpcSuccess,
  type UsageQueryFilterPayload,
  type UsageQueryRequestPayload,
  type UsageQueryResponsePayload,
  type UsageRollupPayload,
  type UsageRollupRequestPayload,
  type UsageRollupResponsePayload,
  type UsageRollupWindowPayload
} from "@andromeda/shared/ipc/usageChannels";

export interface UsageIpcDependencies {
  readonly usageStore: UsageStore;
  readonly rollupService: UsageRollupService;
  readonly costBudgetService: CostBudgetService;
}

interface RollupArgs {
  readonly events: readonly UsageEvent[];
  readonly groupBy: UsageRollupKey;
  readonly window?: UsageRollupWindow;
  readonly includeUnattributed?: boolean;
}

/**
 * IPC bridge for the Phase 6 usage observatory. Pass-through wrappers around
 * the in-process services. The query filter/window payloads are mirror types
 * of the main-process originals (kept structurally identical so the cast at
 * the boundary is a no-op at runtime, just satisfying nominal typing across
 * the IPC line).
 */
export class UsageIpc {
  public constructor(private readonly deps: UsageIpcDependencies) {}

  public register(): void {
    ipcMain.handle(usageIpcChannels.query, async (_e, payload: UsageQueryRequestPayload) =>
      this.handleQuery(payload)
    );
    ipcMain.handle(usageIpcChannels.rollup, async (_e, payload: UsageRollupRequestPayload) =>
      this.handleRollup(payload)
    );
    ipcMain.handle(usageIpcChannels.budgets, async (_e, payload: UsageBudgetsRequestPayload) =>
      this.handleBudgets(payload)
    );
  }

  private async handleQuery(
    payload: UsageQueryRequestPayload
  ): Promise<
    | UsageIpcSuccess<typeof usageIpcChannels.query, UsageQueryResponsePayload>
    | UsageIpcFailure<typeof usageIpcChannels.query>
  > {
    try {
      const filter = buildUsageFilter(payload.filter);
      const events = this.deps.usageStore.query(filter);
      return {
        ok: true,
        channel: usageIpcChannels.query,
        data: { events: events.map(toEventPayload) }
      };
    } catch (error) {
      console.error("usageIpc: query failed", error);
      return this.failure(usageIpcChannels.query, error);
    }
  }

  private async handleRollup(
    payload: UsageRollupRequestPayload
  ): Promise<
    | UsageIpcSuccess<typeof usageIpcChannels.rollup, UsageRollupResponsePayload>
    | UsageIpcFailure<typeof usageIpcChannels.rollup>
  > {
    try {
      const filter = buildUsageFilter(payload.filter);
      const events = this.deps.usageStore.query(filter);
      const groupBy = payload.groupBy as UsageRollupKey;
      const args: RollupArgs = {
        events,
        groupBy,
        ...(payload.window !== undefined ? { window: toRollupWindow(payload.window) } : {}),
        ...(payload.includeUnattributed !== undefined
          ? { includeUnattributed: payload.includeUnattributed }
          : {})
      };
      const rollups = this.deps.rollupService.rollup(args);
      return {
        ok: true,
        channel: usageIpcChannels.rollup,
        data: { rollups: rollups.map(toRollupPayload) }
      };
    } catch (error) {
      console.error("usageIpc: rollup failed", error);
      return this.failure(usageIpcChannels.rollup, error);
    }
  }

  private async handleBudgets(
    payload: UsageBudgetsRequestPayload
  ): Promise<
    | UsageIpcSuccess<typeof usageIpcChannels.budgets, UsageBudgetsResponsePayload>
    | UsageIpcFailure<typeof usageIpcChannels.budgets>
  > {
    try {
      const filter = buildUsageFilter(payload.filter);
      const events = this.deps.usageStore.query(filter);
      const budgets = payload.budgets.map(toBudget);
      const rollups: UsageRollup[] = [];
      const seenScopes = new Set<string>();
      for (const budget of budgets) {
        const scopeKey = `${budget.scope.kind}:${budget.scope.dimension}`;
        if (seenScopes.has(scopeKey)) continue;
        seenScopes.add(scopeKey);
        const args: RollupArgs = {
          events,
          groupBy: budget.scope.kind,
          ...(payload.window !== undefined ? { window: toRollupWindow(payload.window) } : {})
        };
        const grouped = this.deps.rollupService.rollup(args);
        for (const row of grouped) {
          rollups.push(row);
        }
      }
      const evaluations = this.deps.costBudgetService.evaluateAll({ budgets, rollups });
      return {
        ok: true,
        channel: usageIpcChannels.budgets,
        data: { evaluations: evaluations.map(toBudgetEventPayload) }
      };
    } catch (error) {
      console.error("usageIpc: budgets failed", error);
      return this.failure(usageIpcChannels.budgets, error);
    }
  }

  private failure<TChannel extends typeof usageIpcChannels[keyof typeof usageIpcChannels]>(
    channel: TChannel,
    error: unknown
  ): UsageIpcFailure<TChannel> {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.stack !== undefined) {
      console.error(error.stack);
    }
    return { ok: false, channel, error: message };
  }
}

function buildUsageFilter(filter: UsageQueryFilterPayload | undefined): UsageQueryFilter {
  if (filter === undefined) return {};
  return {
    ...(filter.missionId !== undefined ? { missionId: filter.missionId } : {}),
    ...(filter.projectId !== undefined ? { projectId: filter.projectId } : {}),
    ...(filter.runtime !== undefined ? { runtime: filter.runtime } : {}),
    ...(filter.provider !== undefined ? { provider: filter.provider } : {}),
    ...(filter.model !== undefined ? { model: filter.model } : {}),
    ...(filter.dateRange !== undefined
      ? { dateRange: { start: filter.dateRange.start, end: filter.dateRange.end } }
      : {})
  };
}

function toRollupWindow(window: UsageRollupWindowPayload): UsageRollupWindow {
  return { start: window.start, end: window.end };
}

function toBudget(payload: BudgetPayload): Budget {
  return {
    id: payload.id,
    scope: { kind: payload.scope.kind as UsageRollupKey, dimension: payload.scope.dimension },
    thresholdUsd: payload.thresholdUsd,
    window: { start: payload.window.start, end: payload.window.end }
  };
}

function toEventPayload(event: UsageEvent): UsageEventPayload {
  return {
    id: event.id,
    kind: event.kind,
    runtime: event.runtime,
    provider: event.provider,
    missionId: event.missionId,
    projectId: event.projectId,
    occurredAt: event.occurredAt,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    cacheReadTokens: event.cacheReadTokens,
    cacheWriteTokens: event.cacheWriteTokens,
    reasoningTokens: event.reasoningTokens,
    costUsd: event.costUsd,
    model: event.model,
    payload: event.payload
  };
}

function toRollupPayload(rollup: UsageRollup): UsageRollupPayload {
  return {
    groupBy: rollup.groupBy,
    dimension: rollup.dimension,
    inputTokens: rollup.inputTokens,
    outputTokens: rollup.outputTokens,
    cacheReadTokens: rollup.cacheReadTokens,
    cacheWriteTokens: rollup.cacheWriteTokens,
    costUsd: rollup.costUsd,
    eventCount: rollup.eventCount,
    windowStart: rollup.windowStart,
    windowEnd: rollup.windowEnd
  };
}

function toBudgetEventPayload(evaluation: {
  readonly id: string;
  readonly budgetId: string;
  readonly status: "ok" | "warning" | "exceeded";
  readonly spentUsd: number;
  readonly thresholdUsd: number;
  readonly observedAt: string;
}): UsageBudgetEventPayload {
  return {
    id: evaluation.id,
    budgetId: evaluation.budgetId,
    status: evaluation.status,
    spentUsd: evaluation.spentUsd,
    thresholdUsd: evaluation.thresholdUsd,
    observedAt: evaluation.observedAt
  };
}
