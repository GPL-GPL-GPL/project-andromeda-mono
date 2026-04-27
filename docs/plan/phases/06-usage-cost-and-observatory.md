Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 6: Usage, Cost, And Observatory

## Objective

Pull real Claude/Codex/API usage into the workstation, attribute it to projects/runtimes/sessions, render it as both star overlays and an observatory dashboard, and make cost the same kind of first-class signal that LOC and dirty-state already are.

## Numbered Steps

93. Import Claude usage from `~/.claude/projects`.
94. Import Codex usage from `~/.codex/sessions`.
95. Add API usage/cost tracking for provider runtimes.
96. Normalize usage by project, runtime, model, day, session, mission.
97. Render token/cost/session overlays on project stars.
98. Add cost heatmap, runway view, expensive session drilldown, prompt efficiency view.
99. Add project health overlays: dirty state, stale state, warnings, failed tests, active missions.
100. Add global command surface for RTS selection, worker groups, rally target, spawn, stop, rerun, interject.
101. Add keyboard shortcuts and command palette.
102. Add observability dashboard for runtime health, worker health, database health, renderer health.

## Acceptance Criteria

Usage and operational status are visible both as charts and as galaxy overlays. The cost attributor agrees with `~/.claude/projects` totals to within 1% for the last 30 days.

## Package ownership

`packages/usage` owns:
- `importers/claudeUsageImporter.ts` — walks `~/.claude/projects/<project>/<session>.jsonl`, parses message records, derives `(project, model, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, timestamp)`.
- `importers/codexUsageImporter.ts` — walks `~/.codex/sessions/<session>.json`, parses Codex event stream.
- `importers/apiUsageImporter.ts` — listens to `RuntimeAdapter.estimateCost` outputs from `packages/runtime`.
- `store/usageStore.ts` — in-memory `(sessionId, projectId, runtimeId, model, day, tokens, cost)` records.
- `rollup/usageRollup.ts` — six-key rollups: per-project, per-runtime, per-model, per-day, per-session, per-mission.
- `rollup/costBudget.ts` — `CostBudget` policy: monthly cap, per-project soft caps, alert thresholds.
- `pricing/apiPricing.ts` — provider price tables (April 2026 baseline; FIXME-flagged with the live verification path).
- `attribution/apiCostAttributor.ts` — converts token counts to cost using `apiPricing` + cache discount math.
- `observatory/views/` — five React views: cost heatmap, runway, session drilldown, prompt efficiency, health.

## Usage normalization

All importers emit `UsageRecord`:

```ts
interface UsageRecord {
  readonly recordId: string;
  readonly projectId: string | null;
  readonly runtimeId: RuntimeIdentity;
  readonly model: string;
  readonly sessionId: string;
  readonly missionId: string | null;
  readonly day: string; // YYYY-MM-DD
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly cost: number; // attributed at ingest time
  readonly observedAt: string;
}
```

`UsageStore.upsert` is idempotent on `recordId` so importers can rerun without duplication.

## Cost attribution

`ApiCostAttributor.attribute(tokens, model, runtimeId)` reads `apiPricing[model]`, applies cache-read and cache-creation discounts, returns USD. Attribution happens at ingest, so rollups are pure aggregation.

## Galaxy overlays

`UsageOverlay` consumes `usageHeat.coolTrace`, `usageHeat.warmTrace`, `usageHeat.hotTrace` tokens. Rolls up the last 24h of cost per project; clamps to a heat scale. `HealthOverlay` reads dirty/stale/warning state from the catalog and active missions from the runtime.

## Observatory views

- `CostHeatmapView` — calendar heatmap, last 90 days.
- `RunwayView` — projected monthly cost vs `costBudget.monthlyCap`.
- `SessionDrilldownView` — one row per session sorted by cost, with model/duration/project columns.
- `PromptEfficiencyView` — output tokens per dollar, per project.
- `HealthView` — runtime/worker/db/renderer health badges.
