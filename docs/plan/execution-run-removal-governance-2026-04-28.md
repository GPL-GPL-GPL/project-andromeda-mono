# ExecutionRun Legacy Removal Governance

Date: 2026-04-28
Status: Governance runbook

Related ADR: [ADR 0003](../adr/0003-execution-run-governance.md)
Related release gate:
[ExecutionRun Cutover Enterprise Release Gates](./execution-run-cutover-release-gates-2026-04-28.md)

## Purpose

This runbook turns the ExecutionRun architecture decision into deletion gates.
The goal is to remove legacy Mission and Fleet execution surfaces without losing
runtime behavior, persisted history, telemetry traceability, or renderer token
discipline.

## Boundary Map

| Surface | Canonical owner | Governance rule |
| --- | --- | --- |
| Execution contracts | `packages/shared/src/domain/types.ts` | `ExecutionRun` and `ExecutionRunNode` are the durable model. Mission and Fleet types are migration inputs. |
| Execution persistence | `packages/runtime/src/runs/*` | Stores own legal transitions, reload behavior, legacy backfill, and topology preservation. |
| Execution commands | `packages/runtime/src/runs/executionRunService.ts` | UI and IPC mutations go through service commands, not direct store writes. |
| Electron bridge | `packages/shared/src/ipc/executionRunChannels.ts`, `apps/desktop/src/main/app/executionRunIpc.ts`, `apps/desktop/src/preload/index.ts` | The Execution Command API is the replacement surface for split mission/fleet IPC. |
| Telemetry | `packages/runtime/src/telemetry/*`, `packages/shared/src/db/eventLedger.ts` | The ledger is append-only and every new execution event carries run correlation. |
| Renderer objects | `packages/renderer/src/galaxy/objects/*` | Visual state is descriptor-driven, factory-owned, and token-backed. |
| Legacy mission/fleet modules | `packages/runtime/src/missions/*`, `packages/runtime/src/fleets/*`, legacy desktop tabs and IPC | Only compatibility, migration, and deletion-readiness edits are allowed. |

## Rollout And Dependency Chart

```mermaid
flowchart TD
  A["Contract freeze: ExecutionRun and ExecutionRunNode"] --> B["ExecutionRunStore and ExecutionRunService"]
  A --> C["TelemetryCorrelation and append-only ledger queries"]
  A --> D["Token-backed renderer object descriptors"]

  B --> E["Legacy Mission backfill is idempotent"]
  B --> F["Legacy FleetRun backfill preserves topology"]
  C --> G["Usage and audit projections query by run and node"]
  D --> H["Galaxy registry renders ExecutionRun visual state"]

  E --> I["Execution Command API cutover"]
  F --> I
  G --> I
  H --> J["Unified Operations Workspace cutover"]
  I --> J

  J --> K["Legacy mission/fleet surfaces become read-only"]
  K --> L["Delete legacy mission IPC and UI callers"]
  K --> M["Delete legacy fleet IPC and UI callers"]

  L --> N["Delete MissionStore write path"]
  M --> O["Delete FleetStore and FleetRunner write path"]
  N --> P["Archive or migrate legacy tables"]
  O --> P
  P --> Q["Post-removal verification"]
```

## Removal Gates

### Gate 0: Contract Freeze

Exit criteria:

- `ExecutionRun`, `ExecutionRunNode`, `ExecutionRunTopology`, and
  `TelemetryCorrelation` cover single-run and fleet-run semantics.
- Shared IPC exposes commands for create, start, follow-up, complete, abort,
  list, get, and audit inspection.
- No new field is added to legacy `Mission` or `FleetRun` unless the same change
  is represented in the ExecutionRun model and the legacy field has a deletion
  note.

### Gate 1: Backfill And Reload Parity

Exit criteria:

- Legacy missions backfill to one `ExecutionRun` with one node.
- Legacy fleet runs backfill to one `ExecutionRun` with one node per lane or
  mission unit, preserving wave index, lane id, dependency ids, target, sandbox,
  runtime, role, prompt, worktree path, and terminal status.
- Backfill is idempotent by legacy id. Re-running migration does not duplicate
  runs or nodes.
- SQL-backed stores reload the same topology and statuses after persistence.
- Migration tests cover mixed pending/running/awaiting/blocked/succeeded/failed
  states and invalid legacy references.

### Gate 2: Command Cutover

Exit criteria:

- The renderer workflow calls only the ExecutionRun preload API for execution
  creation and node commands.
- Main-process IPC delegates mutation semantics to `ExecutionRunService`.
- Legacy mission/fleet IPC channels have no production callers.
- Follow-up and completion semantics preserve the parked `awaiting` state until
  explicit user action.
- Abort behavior updates all active nodes and reconciles the parent run status.

### Gate 3: Telemetry Cutover

Exit criteria:

- Every new run event includes `traceId` and `executionRunId`.
- Every node event includes `traceId`, `executionRunId`, and `executionNodeId`.
- SDK turn events, usage events, file-touch events, blocker events, review
  events, and memory/compaction events preserve lineage with `sourceEventId` or
  `parentEventId` when derived from another event.
- Usage and audit queries can filter by run and node without joining mission or
  fleet tables.
- Missing SDK usage data is emitted as an explicit fallback event with a reason.
- Tests assert correlation survives ledger append/query round trips.

### Gate 4: Renderer Cutover

Exit criteria:

- ExecutionRun visual projection emits stable object descriptors for run nodes,
  active workers, trails, blocked states, review states, usage heat, and
  selection/focus state.
- Descriptors expose `DesignTokenPath`, `TokenMaterialReference`, or
  `MaterialRecipe`, never raw visual values.
- Every object kind has a registered factory. Missing factory errors are test
  failures, not visual fallbacks.
- Object ids are namespaced by descriptor kind and stable across reconcile calls.
- Renderer tests cover create, update, dispose, duplicate id failure, missing
  factory failure, and token validation.
- Visual balance follows token roles: base-60 for world/backdrop structure,
  support-30 for routes and context, signal-10 for status and attention.

### Gate 5: Legacy Read-Only Freeze

Exit criteria:

- `MissionStore` and `FleetStore` are no longer write sources for product
  workflows.
- Legacy stores can only be read by migration, export, or rollback tooling.
- New telemetry records no longer depend on legacy ids for primary lookup.
- Any compatibility adapter has a named deletion issue or checklist item tied to
  one of the deletion gates below.

### Gate 6: Enterprise Cutover Release Acceptance

Exit criteria:

- The [ExecutionRun Cutover Enterprise Release Gates](./execution-run-cutover-release-gates-2026-04-28.md)
  checklist has dated pass evidence for migration dry-run acceptance,
  compatibility facade confinement, chaos recovery, telemetry reconciliation,
  renderer performance, and external audit.
- The evidence package names the release captain, independent reviewer, control
  owners, external audit sign-off, rollback trigger, and final go/no-go
  decision.
- Cutover approval is blocked if migration dry-run mutates state, chaos recovery
  loses audit trail, compatibility facades escape the documented allowlist,
  telemetry reconciliation has unresolved orphan correlation, renderer
  performance exceeds the approved budget, or external audit cannot reproduce
  the evidence.
- Any waiver has an owner, expiration date, compensating control, and rollback
  trigger before the release is marked go.

## Deletion Criteria By Legacy Surface

| Legacy surface | Delete when |
| --- | --- |
| `MissionStore`, `SqlJsMissionStore`, and mission write APIs | ExecutionRun commands cover mission creation, turn follow-up, completion, abort, worktree path updates, reload, recovery, retention, and audit inspection; production imports of `MissionStore` are zero. |
| Mission IPC and preload APIs | The unified workspace and main process use only `executionRunIpcChannels`; no renderer production file imports or calls mission channels. |
| Mission UI tabs and detail views | The unified operations workspace covers draft, running, awaiting, blocked, review, complete, cancel, follow-up, diff/review, and audit inspection states. |
| Mission audit compatibility naming | Audit queries are run/node scoped and can return historical records through `TelemetryCorrelation`; remaining `missionId` fields are aliases only or are covered by a rename/removal plan. |
| `FleetStore`, `SqlJsFleetStore`, and fleet write APIs | ExecutionRun topology stores waves, lanes, dependencies, target, integration branch metadata if still required, terminal status, and reload behavior; production imports of `FleetStore` are zero. |
| `FleetRunner` write path | ExecutionRun orchestration can schedule waves, block dependent nodes, allocate lane worktrees, merge or abort lanes, and reconcile parent run terminal state. |
| Fleet IPC and UI surfaces | Fleet creation, validation feedback, lane progress, wave progress, blocking, abort, retry/follow-up, and review are exposed through ExecutionRun UI and IPC. |
| Legacy `missions` and `fleet_runs` tables | A migration/export path preserves historical records or maps them to ExecutionRun records; rollback policy is decided; post-cutover verification passes on an upgraded persisted database. |

## Telemetry Invariant Checklist

- Use `TelemetryService.record` or a narrower ExecutionRun telemetry facade for
  new execution events.
- Never infer canonical run identity from payload JSON.
- Preserve `traceId` across the full run and all node events.
- Preserve `executionRunId` on run-level and node-level events.
- Preserve `executionNodeId` on node-level events.
- Use `sourceEventId` for derived usage, audit, memory, review, and renderer
  projection events.
- Use `parentEventId` for causal chains inside one trace.
- Keep legacy `missionId`, `fleetRunId`, `laneId`, and `waveIndex` only as
  migration aliases until legacy deletion.
- Append compensating events for corrections. Do not mutate historical ledger
  rows.

## Renderer Token And Factory Checklist

- New visual state starts as a typed descriptor under
  `packages/renderer/src/galaxy/objects`.
- Descriptor ids are deterministic and namespaced by object kind.
- Descriptors carry token references or material recipes, not literal visual
  values.
- Factories receive descriptors and produce handles for one object family.
- Factory registration is explicit through the routed factory map.
- Missing token or missing factory is a hard failure in tests.
- Shaders receive named uniforms from `MaterialRecipe` through
  `ThreeMaterialRecipeAdapter`.
- New renderer tests assert material token paths, lifecycle behavior, and
  registry reconciliation.

## Verification Commands For Removal PRs

Run these before approving a legacy-removal PR:

```powershell
rg -n "MissionStore|SqlJsMissionStore|missionIpc|missionChannels" apps packages tests
rg -n "FleetStore|SqlJsFleetStore|FleetRunner|fleetIpc|fleetChannels" apps packages tests
rg -n "executionRunId|executionNodeId|TelemetryCorrelation" packages apps tests
npm run color:check
npm run typecheck
npm run test
```

The first two searches should return only allowed migration, export, rollback,
or historical test references after the corresponding deletion gate is claimed.
