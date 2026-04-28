Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 6: Usage, Cost, And Observatory

## Objective

Keep the usage and observatory infrastructure aligned with the active SDK runtime. Usage events come from `andromeda-agent` telemetry only; the package does not read external session logs or maintain inactive provider price tables.

## Current Surface

`packages/usage` owns:

- `usageStore.ts`: append-style in-memory usage event store with retention support.
- `usageRollupService.ts`: rollups by mission, project, runtime, provider, model, and day.
- `costBudget.ts`: budget evaluation over rollup rows.
- `views/*`: token-backed observatory charts and usage heat overlays.

## Event Shape

All usage events use:

```ts
runtime: "andromeda-agent"
provider: "anthropic"
kind: "sdk-turn" | "sdk-tool-call"
```

Token and cost fields stay present so the UI can render as soon as SDK telemetry provides reliable values. `costUsd` may be `null`.

## Acceptance Criteria

- Usage rollups and charts work with a single Anthropic SDK runtime.
- Runtime and provider charts use `runtimeIdentity.andromedaAgent`.
- Retention can purge usage events without needing importer-specific behavior.
- No inactive log importer or API-pricing surface remains in the package.
