Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 4: Bridge, Collaboration, And Review

## Objective

Coordinate multiple workers across one project: pair, adversarial, relay, and swarm modes; plan-then-write gate; collision detection on shared files; review bundles with diff/log/artifact summaries.

## Numbered Steps

67. Implement Agent Bridge-inspired pair mode.
68. Implement adversarial review mode.
69. Implement relay mode.
70. Implement swarm mode with explicit file ownership.
71. Add mission planning phase before write phase.
72. Add worktree-per-mission isolation.
73. Add changed-file tracking.
74. Add collision detection for workers touching same files.
75. Visualize conflict zones around stars.
76. Add review bundle model: diff summary, changed files, logs, artifacts, screenshots, test output.
77. Add review readiness state.
78. Add merge-ready / needs-work / blocked states.
79. Add mission comparison view.

## Acceptance Criteria

Multiple workers on one project cluster visually and trigger collision warnings. Review bundles capture enough to make merge/needs-work calls without re-running missions.

## Package ownership

`packages/runtime/src/bridge/` extends Phase 3:
- `bridgeOrchestrator.ts` — top-level entry; routes by mode.
- `pairOrchestrator.ts` — two missions on same star, second consumes first's review bundle.
- `adversarialOrchestrator.ts` — second mission attacks first's diff with role=`reviewer`.
- `relayOrchestrator.ts` — sequential handoff missions sharing memory pins.
- `swarmOrchestrator.ts` — N concurrent missions with explicit file ownership map.
- `planWriteGate.ts` — plan phase outputs an `ApprovedPlan`; write phase requires `ApprovedPlan.id` to spawn.
- `collisionDetector.ts` — watches changed-file sets across active missions; emits `CollisionEvent` when overlap exceeds threshold.
- `review/reviewBundleStore.ts` — sql.js-backed; stores `(missionId, diffSummary, changedFiles, logs, artifacts, screenshots, testOutput, state, transitionedAt)`.
- `review/reviewTransitions.ts` — `validReviewTransitions` constant + `transition(currentState, nextState)` validator.

## Mode contracts

```ts
type BridgeMode = "pair" | "adversarial" | "relay" | "swarm";

interface BridgeOrchestrator {
  start(input: BridgeStartInput): Promise<BridgeRun>;
  status(runId: string): Promise<BridgeRunStatus>;
  stop(runId: string): Promise<void>;
}

interface BridgeStartInput {
  readonly mode: BridgeMode;
  readonly projectStarId: string;
  readonly missions: readonly MissionTemplate[];
  readonly fileOwnership?: FileOwnershipMap;
}
```

A `BridgeRun` aggregates sub-mission ids and a `BridgeRunStatus` derived from their states.

## Plan-write gate

Mission templates carry a `phase` discriminator: `plan | write`. A `write` mission requires `predecessorPlanId` referencing an `ApprovedPlan` from a `plan` mission. The write adapter receives the plan's text as part of `RuntimeSpawnInput.context`.

## Collision detection

`CollisionDetector.observe(missionId, changedFiles)` updates a per-project set. When two distinct missions both touch any file in the same window (default 60s), it emits a `CollisionEvent` consumed by the renderer's `CollisionOverlay` and recorded in the audit log.

## Review bundles

`ReviewBundleStore.create(missionId, snapshot)` writes to `review_bundles` table. `transition(bundleId, nextState)` enforces `validReviewTransitions = { ready: ["merge-ready", "needs-work", "blocked"], ... }`. Bundles are read-only after `merge-ready`.
