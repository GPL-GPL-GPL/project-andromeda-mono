# ExecutionRun Cutover Enterprise Release Gates

Date: 2026-04-28
Status: Draft release-gate fixture

Related ADR: [ADR 0003](../adr/0003-execution-run-governance.md)
Related runbook: [ExecutionRun Legacy Removal Governance](./execution-run-removal-governance-2026-04-28.md)

## Release Gate Contract

This checklist is the final go/no-go fixture for moving production workflows
from legacy Mission and Fleet surfaces to ExecutionRun. A cutover is not
approved until every gate below has an owner, execution date, artifact path,
pass/fail outcome, and reviewer sign-off.

Evidence must be reproducible from committed docs, local release artifacts, or
test output. Verbal confirmation is not sufficient. Any waiver must name the
control owner, expiration date, compensating control, and rollback trigger.

## Required Evidence Package

Store the cutover evidence package under a dated release artifact folder, for
example `docs/plan/release-artifacts/execution-run-cutover-YYYY-MM-DD/`.

- `migration-dry-run.md` records source database identity, dry-run command,
  coverage delta, warnings, zero writes proof, and rollback notes.
- `chaos-recovery.md` records crash injection scenarios, restart behavior,
  recovery commands, orphan cleanup, blocked states, and audit trail excerpts.
- `telemetry-reconciliation.md` records ledger append count, run/node
  correlation coverage, derived-event lineage, usage fallback counts, and
  orphan or duplicate correlation findings.
- `renderer-performance.md` records renderer scenario size, frame timing, fps,
  draw calls, heap observations, pixel checks, token validation, and visual
  balance inspection.
- `external-audit.md` records independent reviewer identity, reviewed controls,
  exceptions, sign-off, and release decision.

## Go/No-Go Checklist

- [ ] Release captain assigned and listed in the evidence package.
- [ ] Database snapshot and source commit are recorded before dry-run.
- [ ] Rollback command and rollback owner are recorded before cutover.
- [ ] All five gate sections below are marked pass with dated evidence.
- [ ] Any waiver has a control owner, expiration date, compensating event or
  compensating control, and rollback trigger.
- [ ] No new Mission or Fleet write path is introduced after evidence capture.
- [ ] The release decision record is attached to the pull request or release
  notes before enabling the cutover flag.

## Gate Outcomes

### EXR-CUT-01: Migration Dry-Run Acceptance

Purpose: prove the legacy Mission and Fleet data set can be represented by
ExecutionRun without mutating the source database during rehearsal.

Acceptance checklist:

- [ ] The dry-run command runs against a copied production-like database and
  reports the source snapshot identity.
- [ ] The report lists total legacy Mission rows, total legacy FleetRun rows,
  `legacyMissionId` coverage, and `legacyFleetRunId` coverage.
- [ ] The coverage delta is zero for required rows or every remaining row is
  listed with an approved disposition.
- [ ] Zero writes are verified by comparing table row counts and checksums
  before and after the dry-run.
- [ ] Idempotent replay is demonstrated by running the dry-run twice and
  proving the second report creates no additional run or node plan.
- [ ] Invalid legacy references, missing lane missions, mixed targets, and
  unknown terminal states are reported as blocking findings.
- [ ] Rollback ownership, rollback command, and legacy read-only restoration
  path are recorded before the gate is marked pass.

Required artifact fields:

| Field | Required value |
| --- | --- |
| `sourceSnapshot` | Database path or artifact id plus checksum. |
| `dryRunCommand` | Exact command and arguments used for rehearsal. |
| `rowsExamined` | Legacy Mission, FleetRun, lane, and node counts. |
| `coverageDelta` | Unmigrated row count and reason summary. |
| `zeroWritesProof` | Row-count and checksum comparison. |
| `rollbackPlan` | Owner, command, and decision trigger. |

Failure triggers:

- Any required legacy row lacks a planned ExecutionRun representation.
- Dry-run mutates persisted state.
- Re-running the dry-run produces duplicate run or node plans.

### EXR-CUT-02: Chaos Recovery

Purpose: prove ExecutionRun can recover cleanly when cutover encounters process,
worker, database, or filesystem interruption.

Acceptance checklist:

- [ ] Crash injection covers process exit after run creation, after node start,
  during SDK event streaming, during usage recording, and during completion.
- [ ] Database reload restores each run, node, active worker marker, blocked
  state, and terminal state without consulting legacy stores.
- [ ] Resume behavior is documented for running, awaiting, blocked, succeeded,
  failed, cancelled, and aborted nodes.
- [ ] Orphan worktree cleanup is exercised and records each retained, removed,
  or blocked worktree decision.
- [ ] Ledger failures create a compensating event or explicit blocked state
  rather than silently losing the audit trail.
- [ ] Retention sweeper behavior is verified against recovered runs and does
  not delete evidence needed for audit.
- [ ] Chaos recovery output includes enough audit trail context for an external
  reviewer to replay the scenario.

Required artifact fields:

| Field | Required value |
| --- | --- |
| `scenarioId` | Stable id for each injected failure. |
| `injectionPoint` | Runtime, telemetry, database, renderer, or filesystem step. |
| `preCrashState` | Run id, node ids, status, worker id, and worktree path. |
| `postReloadState` | Reconciled status and recovery action. |
| `auditTrailRef` | Ledger event ids proving recovery decisions. |

Failure triggers:

- Recovery requires MissionStore or FleetStore write access.
- Active work is lost without a compensating event and reviewer-visible reason.
- Orphan cleanup removes a worktree without a recorded retention decision.

### EXR-CUT-03: Telemetry Reconciliation

Purpose: prove telemetry, audit, usage, memory, review, and renderer projection
records reconcile to ExecutionRun identity before legacy tables are retired.

Acceptance checklist:

- [ ] Every run-level event includes `traceId` and `executionRunId`.
- [ ] Every node-level event includes `traceId`, `executionRunId`, and
  `executionNodeId`.
- [ ] Derived usage, audit, memory, review, and renderer events preserve
  lineage with `sourceEventId` or `parentEventId`.
- [ ] The reconciliation report includes ledger append count, run count, node
  count, derived event count, and rejected event count.
- [ ] Orphan correlation and duplicate correlation searches return zero
  blocking findings or list approved migration aliases.
- [ ] Usage fallback events are counted separately and include explicit reasons
  when SDK usage data is missing.
- [ ] Audit and usage queries filter by run and node without joining legacy
  Mission or Fleet tables.

Required artifact fields:

| Field | Required value |
| --- | --- |
| `ledgerAppendCount` | Total append-only events in the reconciliation window. |
| `correlatedRunEvents` | Count and percentage with `executionRunId`. |
| `correlatedNodeEvents` | Count and percentage with `executionNodeId`. |
| `lineageCoverage` | Count and percentage with `sourceEventId` or `parentEventId`. |
| `usageFallbackCount` | Explicit fallback events grouped by reason. |
| `reconciliationReport` | Path to query output and reviewer notes. |

Failure triggers:

- Any new execution event relies on payload JSON as the canonical run identity.
- A node-scoped event lacks `executionNodeId`.
- A usage event records silent zero-token data instead of an explicit fallback.

### EXR-CUT-04: Renderer Performance

Purpose: prove the ExecutionRun visual projection remains token-backed,
responsive, and inspectable under enterprise cutover load.

Acceptance checklist:

- [ ] The renderer scenario includes single-run, multi-node fleet topology,
  blocked nodes, awaiting nodes, review nodes, usage heat, active workers, and
  selection/focus state.
- [ ] Median frame timing satisfies the `renderer.frameMs` budget with the
  documented CI grace factor, and fps observations are recorded.
- [ ] Draw calls, object count, material count, and heap observations are
  recorded before and after reconcile.
- [ ] Canvas pixel check proves the scene is nonblank after projection and
  after recovery reload.
- [ ] Descriptor validation confirms `DesignTokenPath`, `TokenMaterialReference`,
  or `MaterialRecipe` usage with no raw visual values.
- [ ] The visual balance inspection records base-60, support-30, and signal-10
  token roles for the scenario.
- [ ] Missing factory, duplicate id, and dispose/recreate checks pass before
  the release is marked go.

Required artifact fields:

| Field | Required value |
| --- | --- |
| `scenarioSize` | Run count, node count, active worker count, and object count. |
| `frameBudget` | `renderer.frameMs` target and observed median. |
| `fpsObservation` | Median or sampled fps with viewport and hardware notes. |
| `drawCalls` | Before/after count and allowed threshold. |
| `heapObservation` | Before/after heap or renderer memory note. |
| `tokenValidation` | Token/material descriptor validation output. |
| `pixelCheck` | Nonblank canvas evidence path. |

Failure triggers:

- Raw visual values appear in ExecutionRun descriptors or factories.
- Missing factory falls back to a generic visual instead of failing fast.
- Frame timing or pixel checks fail without an approved waiver.

### EXR-CUT-05: External Audit Criteria

Purpose: give an independent reviewer enough evidence to approve or block the
ExecutionRun cutover without relying on implementation authors.

Acceptance checklist:

- [ ] External audit reviewer is independent from the implementation owner and
  is named in the evidence package.
- [ ] Control owner sign-off exists for migration, recovery, telemetry,
  renderer, security, data retention, and accessibility checks.
- [ ] Evidence package is tamper-evident through source commit, artifact
  checksum, and dated reviewer notes.
- [ ] Security review confirms no new privileged command, filesystem path, or
  IPC channel bypasses the ExecutionRun command boundary.
- [ ] Data retention review confirms recovered runs, audit logs, usage records,
  and release evidence follow the approved retention policy.
- [ ] Accessibility review confirms the unified operations workspace exposes
  cutover states and audit inspection through non-3D controls.
- [ ] Final go/no-go decision records exceptions, waivers, rollback triggers,
  and post-cutover monitoring owner.

Required artifact fields:

| Field | Required value |
| --- | --- |
| `independentReviewer` | Name or role separate from implementation owner. |
| `controlOwners` | Owners for migration, recovery, telemetry, renderer, security, retention, and accessibility. |
| `artifactChecksums` | Checksums for the release evidence package. |
| `exceptions` | Open exceptions with severity and expiration date. |
| `signOff` | Reviewer decision, date, and scope. |
| `goNoGoDecision` | Final release decision and rollback trigger. |

Failure triggers:

- Reviewer cannot reproduce a gate result from the evidence package.
- A critical exception has no compensating control or rollback trigger.
- A cutover decision is recorded without independent reviewer sign-off.

## Release Decision Record Template

Copy this block into the dated evidence package when running the gate:

```text
ExecutionRun cutover release decision:
Source commit:
Evidence package:
Release captain:
Independent reviewer:
Migration dry-run: pass/fail, artifact ref
Chaos recovery: pass/fail, artifact ref
Telemetry reconciliation: pass/fail, artifact ref
Renderer performance: pass/fail, artifact ref
External audit: pass/fail, artifact ref
Waivers:
Rollback trigger:
Post-cutover monitoring owner:
Decision: go/no-go
Decision date:
```
