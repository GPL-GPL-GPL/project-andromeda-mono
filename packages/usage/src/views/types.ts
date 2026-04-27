import type { WorkerProvider, WorkerRuntime } from "@andromeda/shared/domain/types";

/**
 * Heat tier for star overlays and cost-trace charts. Maps directly to the
 * `usageHeat.*Trace` design tokens; never to a raw color literal.
 */
export type HeatTier = "cool" | "warm" | "hot";

/**
 * Lookup from a heat tier to its design-token path. Resolved at render time
 * via `readDesignTokenValue` so theme switching can flow through without
 * touching observatory code.
 */
export const heatTierTokenPaths: Readonly<Record<HeatTier, string>> = {
  cool: "usageHeat.coolTrace",
  warm: "usageHeat.warmTrace",
  hot: "usageHeat.hotTrace"
};

export interface HeatThresholds {
  readonly warmAtUsd: number;
  readonly hotAtUsd: number;
}

/**
 * Default escalation points for the star heat overlay and cost trace charts.
 * Tunable later (per-user historical percentile vs. absolute USD is an open
 * question tracked in the phase doc).
 */
export const heatThresholds: HeatThresholds = {
  warmAtUsd: 1,
  hotAtUsd: 10
};

export interface ObservatoryDateRange {
  readonly start: string;
  readonly end: string;
}

/**
 * Filter applied across observatory views. Every field is optional —
 * `exactOptionalPropertyTypes` is honored, so callers must omit a field
 * rather than pass `undefined` explicitly.
 */
export interface ObservatoryFilter {
  readonly missionId?: string;
  readonly projectId?: string;
  readonly runtime?: WorkerRuntime;
  readonly provider?: WorkerProvider;
  readonly dateRange?: ObservatoryDateRange;
}

export type ObservatoryView =
  | "star-overlay"
  | "heat-map"
  | "cost-trace"
  | "runtime-breakdown"
  | "model-mix";
