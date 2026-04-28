# ADR 0003: ExecutionRun Governance And Legacy Removal Gates

## Status

Accepted

## Context

The ExecutionRun migration replaces the split `Mission` and `FleetRun` domain model
with one enterprise execution model. During the migration, legacy mission and
fleet records still exist as compatibility inputs, persistence sources, and
backfill sources. They are not permanent product or architecture boundaries.

The migration also crosses several packages at once: shared contracts, runtime
state machines, telemetry, Electron IPC, renderer object lifecycle, and usage or
audit projections. Without explicit governance, new work could keep extending
the legacy model or bypass the tokenized renderer surface while the codebase is
mid-cutover.

## Decision

### Canonical Model

`ExecutionRun` is the durable execution aggregate. `ExecutionRunNode` is the
durable worker or lane unit inside that aggregate. All new orchestration
behavior, user commands, telemetry correlation, and renderer state projection
must be expressible through those two concepts.

`Mission`, `FleetRun`, `MissionStore`, and `FleetStore` are legacy migration
surfaces. They can receive bug fixes and compatibility shims only when the shim
names its deletion condition. They must not gain new product semantics.

### Module Boundaries

- `packages/shared` owns contracts only: domain types, db schema, IPC channel
  contracts, design tokens, and material recipes. It does not own runtime
  orchestration or renderer lifecycle.
- `packages/runtime/src/runs` owns ExecutionRun state transitions, persistence
  adapters, topology validation, and legacy backfill into ExecutionRun records.
- `packages/runtime/src/telemetry` owns the write entry point for execution
  telemetry. The event ledger remains the append-only durable source.
- `packages/runtime/src/missions` and `packages/runtime/src/fleets` are legacy
  compatibility modules until the deletion gates pass. They may adapt into
  ExecutionRun; they may not become new sources of execution truth.
- `apps/desktop/src/main` owns process wiring: constructing stores, registering
  IPC, and adapting main-process dependencies. It delegates mutation semantics
  to `ExecutionRunService`.
- `apps/desktop/src/preload` owns the typed bridge surface. It exposes the
  Execution Command API and keeps legacy mission/fleet APIs temporary.
- `apps/desktop/src/renderer` owns user workflows. New execution UI calls the
  ExecutionRun preload API and does not call mission or fleet stores.
- `packages/renderer/src/galaxy` owns visual descriptors, object registries,
  object factories, and WebGL lifecycle. It consumes projected visual state; it
  does not mutate ExecutionRun records or call IPC.
- `packages/usage`, `packages/memory`, and bridge/review modules consume
  ExecutionRun and ledger projections through package seams. They do not parse
  legacy payloads as authoritative identity.

### Legacy Deletion Gates

Mission and fleet code can be deleted only after these gates pass:

- **Single command source:** create, start, follow-up, complete, abort, inspect,
  recover, and retention flows route through ExecutionRun services or typed
  ExecutionRun IPC.
- **Persistence parity:** fresh records are written to `execution_runs` and
  `execution_run_nodes`; legacy records backfill idempotently; topology, worktree
  paths, statuses, targets, lane ids, wave indexes, and dependency ids survive
  reload.
- **Runtime parity:** single-run and fleet-topology execution can allocate
  worktrees, stream SDK events, reconcile terminal status, and preserve review
  or merge decisions without consulting legacy stores.
- **Telemetry parity:** every run-scoped and node-scoped event carries
  ExecutionRun correlation. Usage and audit projections can query by run and
  node without mission/fleet table joins.
- **UI/IPC parity:** the unified operations workspace covers the mission and
  fleet workflows. Legacy mission and fleet IPC channels have no production
  callers.
- **Recovery parity:** crash recovery, retention sweeping, orphan worktree
  cleanup, and audit inspection operate from ExecutionRun state and telemetry.
- **Verification parity:** tests cover migration, command behavior, telemetry
  correlation, renderer projection, and absence of production imports from the
  deleted legacy APIs.
- **Enterprise cutover acceptance:** migration dry-run acceptance, chaos
  recovery, telemetry reconciliation, renderer performance, and external audit
  criteria pass the release-gate checklist before production cutover.

### Telemetry Invariants

- The event ledger is append-only. Execution telemetry is corrected by appending
  compensating events or projections, not by mutating historical events.
- Every ExecutionRun-path event has a stable `correlation.traceId`.
- Every run-scoped event has `correlation.executionRunId`.
- Every node-scoped event has both `correlation.executionRunId` and
  `correlation.executionNodeId`.
- Derived events preserve lineage with `sourceEventId` or `parentEventId`.
- Legacy ids (`missionId`, `fleetRunId`, `laneId`, `waveIndex`) are aliases for
  migration and audit continuity. They are not the canonical lookup path for new
  execution behavior.
- Usage, audit, observability, and renderer projections read identity from
  top-level event fields and `TelemetryCorrelation`, not from arbitrary payload
  keys.
- Missing SDK usage data is represented explicitly with a fallback marker and a
  reason. Silent zero-token events are forbidden.

### Renderer Token And Factory Rules

- Renderer colors and material inputs flow through design tokens or
  `MaterialRecipe`. New visuals expose token paths or recipes in their
  descriptors; factories do not hardcode visual values.
- Token roles preserve the intended visual balance: base surfaces and void space
  use base-60 tokens, supporting routes or halos use support-30 tokens, and
  status/attention overlays use signal-10 tokens.
- `ThreeMaterialRecipeAdapter` and token readers are the only supported bridge
  from semantic tokens to Three.js values.
- `DefaultGalaxyObjectRegistry` owns lifecycle ordering. A factory owns exactly
  one object family and handles create, update, and dispose for that family.
- `RoutedGalaxyObjectFactory` routes by descriptor kind. Missing factories fail
  fast; they do not render fallback objects with raw materials.
- Descriptor ids are stable and namespaced by object kind. Legacy mission/fleet
  visual ids are temporary and must name their ExecutionRun replacement.
- Adding a visual kind requires a typed descriptor, factory coverage, token or
  recipe coverage, registry tests, and a projection test from ExecutionRun state.

## Consequences

- New execution work has one durable model to target and one set of deletion
  gates to satisfy.
- Legacy modules can remain during migration, but their acceptable edit surface
  is compatibility, backfill, or deletion-readiness only.
- Telemetry becomes queryable by run and node before legacy tables disappear.
- Renderer migration work can proceed independently as long as descriptors stay
  token-backed and lifecycle-owned by factories.
- This ADR does not remove code by itself. It defines the review standard for
  accepting ExecutionRun migration work and for approving legacy deletion PRs.
