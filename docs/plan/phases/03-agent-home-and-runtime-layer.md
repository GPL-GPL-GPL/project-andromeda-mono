Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 3: Agent Home And Runtime Layer

## Objective

Run one live mission runtime: `andromeda-agent`, backed by Anthropic's Claude Agent SDK. Missions are policy-gated, worktree-isolated, auditable, and controlled explicitly by the user.

## Runtime Contract

`RuntimeAdapter` remains the package seam for future SDK providers, but the current registry registers only `AndromedaAgentAdapter`.

Required behavior:

- `detect()` reports SDK-backed capabilities without requiring a separate credential probe.
- `spawn()` creates one long-lived SDK session per mission.
- `sendPrompt()` sends follow-up turns into the same session.
- `streamEvents()` normalizes SDK messages into Andromeda audit events.
- `stop()` closes the SDK session only when the user completes or discards the mission.
- `estimateCost()` returns `null` until SDK telemetry exposes a reliable current cost source.

## Mission Lifecycle

1. Create a draft mission targeting the selected project star.
2. Allocate a git worktree and persist the worktree path on the mission.
3. Resolve `andromeda-agent` from the runtime registry.
4. Apply sandbox/tool policy from the mission sandbox mode.
5. Spawn the SDK session from the worktree path.
6. Stream audit events to the ledger and renderer.
7. On SDK turn-end, auto-commit changed worktree files and transition `running -> awaiting`.
8. On user follow-up, transition `awaiting -> running` and send the prompt.
9. On user complete/discard, close the session and merge or remove the worktree explicitly.

## Package Ownership

`packages/runtime` owns:

- `runtime/adapters/andromedaAgentAdapter.ts`: SDK session lifecycle and event normalization.
- `runtime/runtimeRegistry.ts`: single-runtime registry with duplicate protection.
- `missions/missionStore.ts`: mission state, worktree path, and turn timestamps.
- `missions/worktreeManager.ts`: worktree allocation, diff preview, merge, discard, and orphan cleanup.
- `missions/sandbox.ts` and `runtime/adapters/sandboxToolPermissions.ts`: sandbox/tool policy.
- `missions/auditLog.ts`: per-mission audit records.
- `bridge/*`: collaboration and review orchestration on top of the active mission model.

## Acceptance Criteria

- The desktop app can spawn an `andromeda-agent` mission onto a selected project.
- The mission streams activity, parks in `awaiting` between turns, accepts follow-ups, and only terminates when the user explicitly completes or discards it.
- Diff preview shows committed mission-branch changes and pending worktree files before merge.
- No inactive runtime IDs appear in runtime code, tests, IPC contracts, or renderer labels.
