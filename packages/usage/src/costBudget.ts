import { randomUUID } from "node:crypto";

import type { UsageRollup, UsageRollupKey } from "./types";

// ---------------------------------------------------------------------------
// Legacy scaffolded surface (consumed via `index.ts`). Kept for back-compat
// with renderer observatory wiring; the new spec-shaped service below is the
// preferred surface for Phase 6 onwards.
// ---------------------------------------------------------------------------

export type CostBudgetScope = "project" | "mission" | "daily-global";

/**
 * A spending cap against a single scope. `dailyCapUsd` and `monthlyCapUsd`
 * are independent so a project can cap both axes simultaneously. Either
 * may be `null` to opt out of that window.
 */
export interface CostBudget {
  readonly id: string;
  readonly scope: CostBudgetScope;
  readonly scopeId: string | null;
  readonly dailyCapUsd: number | null;
  readonly monthlyCapUsd: number | null;
  readonly warnThresholdPct: number;
}

export type CostBudgetAlertLevel = "ok" | "warn" | "exceeded";

export interface BudgetEvaluation {
  readonly withinBudget: boolean;
  readonly pctConsumed: number;
  readonly alertLevel: CostBudgetAlertLevel;
}

/**
 * Pure evaluator: given a rolled-up cost figure and a budget, decide whether
 * the budget is healthy, approaching the warn line, or already exceeded.
 */
export interface CostBudgetEvaluator {
  evaluate(rollup: UsageRollup, budget: CostBudget): BudgetEvaluation;
}

export class DefaultCostBudgetEvaluator implements CostBudgetEvaluator {
  public evaluate(rollup: UsageRollup, budget: CostBudget): BudgetEvaluation {
    // The legacy surface compares the rollup cost against whichever cap is
    // configured. Daily cap takes precedence over monthly when both are set
    // (renderer should pick the right rollup window before calling).
    const cap = budget.dailyCapUsd ?? budget.monthlyCapUsd;
    if (cap === null || cap <= 0) {
      return { withinBudget: true, pctConsumed: 0, alertLevel: "ok" };
    }
    const pct = rollup.costUsd / cap;
    const warn = budget.warnThresholdPct;
    let level: CostBudgetAlertLevel = "ok";
    if (pct >= 1) {
      level = "exceeded";
    } else if (pct >= warn) {
      level = "warn";
    }
    return { withinBudget: pct < 1, pctConsumed: pct, alertLevel: level };
  }
}

// ---------------------------------------------------------------------------
// Phase 6 spec surface: scope-aware budgets keyed off `UsageRollupKey`.
// ---------------------------------------------------------------------------

export type BudgetStatus = "ok" | "warning" | "exceeded";

export interface BudgetWindow {
  readonly start: string;
  readonly end: string;
}

export interface BudgetScope {
  readonly kind: UsageRollupKey;
  readonly dimension: string;
}

export interface Budget {
  readonly id: string;
  readonly scope: BudgetScope;
  readonly thresholdUsd: number;
  readonly window: BudgetWindow;
}

export interface UsageBudgetEvent {
  readonly id: string;
  readonly budgetId: string;
  readonly status: BudgetStatus;
  readonly spentUsd: number;
  readonly thresholdUsd: number;
  readonly observedAt: string;
}

export interface CostBudgetServiceArgs {
  readonly budgets: readonly Budget[];
  readonly rollups: readonly UsageRollup[];
}

/**
 * Evaluates a set of budgets against precomputed rollups and emits one
 * `UsageBudgetEvent` per budget. Provides an `evaluate(budget, rollup)`
 * helper for the streaming case (e.g. importer pipeline emitting events
 * as fresh rollups land).
 */
export interface CostBudgetService {
  evaluate(budget: Budget, rollup: UsageRollup | null): UsageBudgetEvent;
  evaluateAll(args: CostBudgetServiceArgs): readonly UsageBudgetEvent[];
}

export class DefaultCostBudgetService implements CostBudgetService {
  /**
   * @param now Optional clock for deterministic `observedAt` in tests.
   *            Defaults to `() => new Date().toISOString()`.
   * @param idFactory Optional id minter. Defaults to `crypto.randomUUID`.
   */
  public constructor(
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly idFactory: () => string = () => randomUUID()
  ) {}

  public evaluate(budget: Budget, rollup: UsageRollup | null): UsageBudgetEvent {
    try {
      const spent = rollup === null ? 0 : rollup.costUsd;
      return {
        id: this.idFactory(),
        budgetId: budget.id,
        status: classify(spent, budget.thresholdUsd),
        spentUsd: spent,
        thresholdUsd: budget.thresholdUsd,
        observedAt: this.now()
      };
    } catch (err) {
      console.error("[CostBudgetService.evaluate] failed", err);
      throw err;
    }
  }

  public evaluateAll(args: CostBudgetServiceArgs): readonly UsageBudgetEvent[] {
    try {
      const events: UsageBudgetEvent[] = [];
      for (const budget of args.budgets) {
        const match = findMatchingRollup(args.rollups, budget);
        events.push(this.evaluate(budget, match));
      }
      return events;
    } catch (err) {
      console.error("[CostBudgetService.evaluateAll] failed", err);
      throw err;
    }
  }
}

function classify(spent: number, threshold: number): BudgetStatus {
  if (threshold <= 0) {
    // Any spend against a zero/negative threshold is exceeded; zero spend is ok.
    return spent >= threshold && spent > 0 ? "exceeded" : "ok";
  }
  if (spent >= threshold) {
    return "exceeded";
  }
  if (spent >= 0.8 * threshold) {
    return "warning";
  }
  return "ok";
}

function findMatchingRollup(rollups: readonly UsageRollup[], budget: Budget): UsageRollup | null {
  for (const rollup of rollups) {
    if (rollup.groupBy !== budget.scope.kind) continue;
    if (rollup.dimension !== budget.scope.dimension) continue;
    // Window match: the rollup's [windowStart,windowEnd] must intersect the
    // budget's [start,end]. Empty intersection means the rollup is from a
    // different period and should not be counted.
    if (rollup.windowEnd < budget.window.start) continue;
    if (rollup.windowStart > budget.window.end) continue;
    return rollup;
  }
  return null;
}
