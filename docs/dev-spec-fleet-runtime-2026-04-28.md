# Fleet Runtime — Parallel Agent Development Spec

**Date:** 2026-04-28
**Status:** Drafted + operator-reviewed. Naming locked: this feature is **Fleet** (not "swarm" — `bridge/swarmMode.ts` already owns that name for a different concept).
**Plan file (mirror):** `~/.claude/plans/andromeda-mono-fleet-runtime-2026-04-28.md`

---

## Why this spec exists

The CLI deployer at `scripts/deployer/` (committed `d588a00`) validated the engine semantics — wave-base-SHA propagation, atomic-wave merge, per-lane git worktrees, team-context generation. It is **not the production path.** Per 2026-04-28 direction (memory: `feedback_fleet_visibility`), the production fleet runtime must be:

- SDK-driven from inside the Electron main process (no separate Node CLI)
- Per-lane visible at mission-level depth in the renderer (not aggregated into wave-grid cells)
- Native to the existing mission stack: each lane is a `Mission` going through `MissionStore` + `andromedaAgentAdapter`, NOT a direct `query()` call

This spec lifts the engine semantics into the runtime package and rewrites the orchestration + visibility layers from the destination's perspective.

## Naming note

"Fleet" was chosen over "Swarm" because `packages/runtime/src/bridge/swarmMode.ts` already exists as `SwarmModeOrchestrator` — a different concept (multi-worker collaboration on a single mission with file-ownership-based write coordination). "Fleet" is multi-mission orchestration from one fleet-spec with wave gating; the galaxy already visualizes each mission as a ship, so a fleet of missions is naturally a fleet of ships moving together.

The spec format file (the markdown file an operator hands to the runtime) is referred to as a **fleet-spec** throughout. The CLI's `SPEC_FORMAT_RULES` constant is still authoritative for the on-disk format; only the orchestrator and UI vocabulary changes.

## Treatment of `scripts/deployer/`

The CLI deployer at `scripts/deployer/` is a **behavioral reference**, not a starting point. Two categories:

**Lifts unchanged (already framework-free):**
- `specParser.ts`, `dagPlanner.ts`, `teamContext.ts`, `validation.ts`, `specFormatRules.ts`
- Their tests in `tests/deployer/`
- These move into `packages/runtime/src/fleets/` and `tests/fleets/` respectively. Lane 1 owns the move, including deleting the originals.

**Rewritten from scratch (CLI-coupled):**
- `orchestrator.ts` → becomes `fleetRunner.ts`, event-driven on mission lifecycle
- `laneRunner.ts` → eliminated; lanes spawn through `MissionStore.create()` + adapter
- `worktreeManager.ts` → its fleet-specific ideas (wave-base-SHA, integration branch, atomic merge) are added as new methods on the existing mission `WorktreeManager` at `packages/runtime/src/missions/worktreeManager.ts`
- `laneLogger.ts` → eliminated; the mission lifecycle event stream the renderer already consumes carries lane visibility
- `scripts/deploy-spec.mjs`, `scripts/deploy-spec.runner.ts` → eliminated; `fleet:start` IPC + renderer "Launch Fleet" flow replaces them

**The CLI deployer is preserved at HEAD `d588a00` as a reference checkout.** Once the fleet runtime ships, the CLI implementation will be deleted in a follow-up commit.

---

## Wave map

```
Wave 0:  L0 (shared types + IPC channels)
            │
            ▼
Wave 1:  L1 (move pure logic)   L2 (FleetStore)   L3 (WorktreeManager fleet methods)
            │                       │                   │
            └───────────┬───────────┴───────────────────┘
                        ▼
Wave 2:               L4 (FleetRunner)
                        │
            ┌───────────┴───────────┐
            ▼                       ▼
Wave 3:  L5 (fleetIpc main)     L6 (FleetsTab + FleetDetailView)
```

7 lanes, 4 waves, max parallelism 3 (Wave 1).

## Frozen contracts register

These contracts are declared in Wave 0 and must not change in later waves without re-spec.

**`FleetRun` (added to `packages/shared/src/domain/types.ts`):**
```ts
export type FleetRunStatus =
  | "pending" | "running" | "succeeded" | "failed" | "aborted";

export interface FleetRun {
  readonly id: string;
  readonly specPath: string;
  readonly integrationBranch: string;   // e.g. "fleet/run-20260428-141500"
  readonly baseSha: string;              // SHA the integration branch forked from
  readonly status: FleetRunStatus;
  readonly waves: readonly FleetWaveState[];
  readonly missionIds: readonly string[]; // every Mission this fleet spawned
  readonly createdAt: string;
  readonly finishedAt?: string;
}

export interface FleetWaveState {
  readonly index: number;
  readonly laneIds: readonly string[];   // canonical lane IDs from the spec
  readonly missionIds: readonly string[]; // mapped 1:1 to laneIds
  readonly merged: boolean;
}
```

**`Mission` extension (additive fields only):**
```ts
// added to existing Mission interface
readonly fleetRunId?: string;     // null/undefined for one-off missions
readonly laneId?: string;          // canonical lane id within the spec
readonly waveIndex?: number;
```

**`FleetTarget` discriminated union (in `packages/shared/src/domain/types.ts`):**
```ts
export type FleetTarget =
  | { readonly kind: "home" }
  | { readonly kind: "project"; readonly starId: string }
  | { readonly kind: "newProject"; readonly name: string; readonly repoLocation: string };
// V1 implements "home" and "project". "newProject" is declared for forward
// compatibility; FleetRunner rejects it with "not implemented" until V2.
```

**`MissionStore.onTransition` extension (in `packages/runtime/src/missions/missionStore.ts`):**
```ts
// added to the existing MissionStore interface, additively
onTransition(listener: (mission: Mission, prev: MissionStatus) => void): () => void;
// Returns an unsubscribe function. InMemoryMissionStore emits to all
// listeners after a successful transition. FleetRunner subscribes once and
// filters by mission.fleetRunId.
```

**`FleetIpc` channel constants (new file `packages/shared/src/ipc/fleetChannels.ts`):**
```ts
export const fleetIpcChannels = {
  start: "fleet:start",
  list: "fleet:list",
  get: "fleet:get",
  abortLane: "fleet:abortLane",
  abortRun: "fleet:abortRun"
} as const;
```
Plus the corresponding `FleetStartRequestPayload`, etc. types — same pattern as `missionChannels.ts`. `FleetStartRequestPayload` includes `target: FleetTarget`.

## Collision register

Multiple lanes write into `packages/runtime/src/fleets/`. Disjoint by file:

| File | Owner | Sibling rule |
|---|---|---|
| `packages/runtime/src/fleets/specParser.ts` (+ siblings) | L1 | L2, L4 must not edit |
| `packages/runtime/src/fleets/fleetStore.ts` | L2 | L1, L4 must not edit |
| `packages/runtime/src/fleets/fleetRunner.ts` | L4 | (lands in Wave 2; L1, L2 already merged) |
| `packages/runtime/src/fleets/index.ts` (barrel) | L1 creates with L1's modules; L4 adds additive exports for L2 + L4 modules | additive only — never remove an export written by another lane |
| `packages/runtime/src/missions/missionStore.ts` | L4 (additive: adds `onTransition` method to interface + InMemoryMissionStore) | L1, L2, L3 must not edit |
| `packages/runtime/src/missions/missionStore.test.ts` | L4 (additive: 2 new tests for `onTransition`) | additive only |
| `packages/runtime/src/missions/worktreeManager.ts` | L3 (additive: 4 new methods) | L4 must not edit |

**Shared additive files** (multiple lanes touch, additive only):

- `packages/shared/src/domain/types.ts` — owned by **L0 only**. No other lane modifies. If a lane needs a new shared type, it must request a follow-up spec.
- `apps/desktop/src/main/main.ts` (or wherever IPC handlers register) — L5 adds one line to register `fleetIpc`. No other lane touches.
- `apps/desktop/src/renderer/app/App.tsx` — L6 adds one tab entry to the nav array. No other lane touches.

**Forbidden territory across all lanes:**
- `scripts/deployer/` — only L1 may delete files here. No other lane reads from or writes to it.
- `apps/desktop/src/renderer/app/MissionsTab.tsx` and `MissionDetailView.tsx` — these stay mission-scoped. Fleet UI is its own surface.
- `packages/runtime/src/bridge/swarmMode.ts` and the rest of `bridge/` — pre-existing collaboration package, untouched by this spec. Different concept (see "Naming note" above) — do not conflate.

---

## Lane 0 — Shared contracts (types + IPC channels)

### Scope

Define every cross-lane contract: `FleetRun`, `FleetRunStatus`, `FleetWaveState`, `FleetTarget`, `FleetRunCreateInput` types; extend `Mission` with optional `fleetRunId`/`laneId`/`waveIndex`; create `fleetChannels.ts` with channel constants + payload types.

### File boundary

Allowed:
- `packages/shared/src/domain/types.ts` — additive only (new types + new optional fields on Mission)
- `packages/shared/src/ipc/fleetChannels.ts` — new file

Must not modify: anything else.

### Dependencies

None.

### Agent brief

> Add four things to `packages/shared/src/domain/types.ts`, additively only:
>
> 1. The `FleetRunStatus`, `FleetWaveState`, and `FleetRun` types exactly as specified in the "Frozen contracts register" section of `docs/dev-spec-fleet-runtime-2026-04-28.md`.
> 2. Three optional fields on the existing `Mission` interface: `fleetRunId?: string`, `laneId?: string`, `waveIndex?: number`. Place them grouped at the end of the interface with a one-line comment "// Fleet-run grouping (undefined for one-off missions)."
> 3. A `FleetRunCreateInput` interface used by the FleetStore. Fields: `specPath: string`, `integrationBranch: string`, `baseSha: string`, `waves: FleetWaveState[]`, `target: FleetTarget`.
> 4. The `FleetTarget` discriminated union exactly as specified in the frozen contracts register. All three variants (`home`, `project`, `newProject`) must be declared. V1 will only implement `home` and `project`; the `newProject` variant exists for forward compatibility — runtime code rejects it with "not implemented" until V2.
>
> Then create `packages/shared/src/ipc/fleetChannels.ts`. Mirror the structure of the existing `packages/shared/src/ipc/missionChannels.ts` exactly: a `fleetIpcChannels` const object with the channels listed in the frozen contracts register, plus matching request/response payload types for each channel. Channels: `start`, `list`, `get`, `abortLane`, `abortRun`. Payload shapes:
>
> - `FleetStartRequestPayload`: `{ specPath: string; target: FleetTarget; options: FleetStartOptions }` where `FleetStartOptions` mirrors the CLI's `DeployOptions` minus `repoRoot` and `specPath` (those come from the request envelope), and minus `dryRun` (renderer doesn't need it).
> - `FleetListResponsePayload`: `{ fleets: readonly FleetRun[] }`
> - `FleetGetRequestPayload`: `{ fleetRunId: string }` → `FleetGetResponsePayload`: `{ fleet: FleetRun | null; missions: readonly Mission[] }`
> - `FleetAbortLaneRequestPayload`: `{ fleetRunId: string; laneId: string }` → ack
> - `FleetAbortRunRequestPayload`: `{ fleetRunId: string }` → ack
>
> Verification: `npm run typecheck` clean. No other files modified.

---

## Lane 1 — Move pure-logic modules into runtime

### Scope

Migrate the framework-free modules from `scripts/deployer/` into `packages/runtime/src/fleets/`. Move the matching tests too. Delete the originals.

### File boundary

Allowed:
- `packages/runtime/src/fleets/specParser.ts` (new — content from `scripts/deployer/specParser.ts`)
- `packages/runtime/src/fleets/dagPlanner.ts` (new — content from `scripts/deployer/dagPlanner.ts`)
- `packages/runtime/src/fleets/teamContext.ts` (new — content from `scripts/deployer/teamContext.ts`)
- `packages/runtime/src/fleets/validation.ts` (new — content from `scripts/deployer/validation.ts`)
- `packages/runtime/src/fleets/specFormatRules.ts` (new — content from `scripts/deployer/specFormatRules.ts`)
- `packages/runtime/src/fleets/types.ts` (new — content from `scripts/deployer/types.ts` MINUS `LaneOutcome`/`LaneResult`/`RunSummary`/`DeployOptions` types that are CLI-orchestration-only; keep `Lane`, `Wave`, `DeployPlan`)
- `packages/runtime/src/fleets/index.ts` (new — barrel re-exporting everything above)
- `tests/fleets/specParser.test.ts` (new — content from `tests/deployer/specParser.test.ts`, import paths updated)
- `tests/fleets/dagPlanner.test.ts` (new — content from `tests/deployer/dagPlanner.test.ts`, import paths updated)
- `packages/runtime/src/index.ts` — additive edit, add `export * from "./fleets";` to the barrel
- DELETE: `scripts/deployer/specParser.ts`, `dagPlanner.ts`, `teamContext.ts`, `validation.ts`, `specFormatRules.ts`, `types.ts`
- DELETE: `tests/deployer/specParser.test.ts`, `tests/deployer/dagPlanner.test.ts`

Must not modify: anything else in `scripts/deployer/` (the orchestrator, laneRunner, laneLogger, worktreeManager stay until they're explicitly removed in a later cleanup commit).

### Dependencies

L0 (the moved `types.ts` references `Mission`'s fleet fields awareness if needed — but mostly L1 doesn't depend on L0's types directly).

### Agent brief

> Move six files from `scripts/deployer/` into `packages/runtime/src/fleets/`, then delete the originals.
>
> Files to move (verbatim content, only updating relative import paths):
> - `specParser.ts`, `dagPlanner.ts`, `teamContext.ts`, `validation.ts`, `specFormatRules.ts`, `types.ts`
>
> When you move `types.ts`, **prune CLI-only types**: keep `Lane`, `Wave`, `DeployPlan`. Drop `LaneOutcome`, `LaneResult`, `RunSummary`, `DeployOptions` — those belonged to the CLI orchestrator and are replaced by `FleetRun` / `FleetWaveState` / mission status in the runtime version.
>
> Move two test files from `tests/deployer/` into `tests/fleets/`: `specParser.test.ts`, `dagPlanner.test.ts`. Update their imports to point at the new module paths. Run `npm test -- fleets` and confirm both files pass.
>
> Create `packages/runtime/src/fleets/index.ts` as a barrel: re-export everything from each of the moved modules using explicit per-module re-exports (named exports only — match the existing barrel style in `packages/runtime/src/index.ts`). Lane 4 will add re-exports for `fleetStore` and `fleetRunner` later; do not pre-add those, but leave the barrel structure such that they can be inserted alphabetically.
>
> Add one line to `packages/runtime/src/index.ts` (additive only): `export * from "./fleets";` placed alphabetically among existing barrel exports.
>
> Delete the six original `scripts/deployer/*.ts` files and the two `tests/deployer/*.test.ts` files. Do NOT touch the remaining files in `scripts/deployer/` (orchestrator, laneRunner, laneLogger, worktreeManager) — they stay until a separate cleanup commit.
>
> Verification: `npm run typecheck` clean, `npm test` passes (both old and new test paths must resolve), `npm run -w @andromeda/runtime build` clean.

---

## Lane 2 — FleetStore

### Scope

Create `FleetStore` in `packages/runtime/src/fleets/fleetStore.ts`. Mirrors `MissionStore`'s shape: in-memory implementation only for V1 (ledger-backed implementation is V2). Manages `FleetRun` records, status transitions, lane→mission ID mapping, wave merge state.

### File boundary

Allowed:
- `packages/runtime/src/fleets/fleetStore.ts` (new)
- `tests/fleets/fleetStore.test.ts` (new)

Must not modify: anything else. **Do not edit `packages/runtime/src/fleets/index.ts`** — Lane 1 owns the barrel structure for Wave 1 modules; Lane 4 wires your module into the barrel during Wave 2.

### Dependencies

L0 (consumes `FleetRun`, `FleetRunStatus`, `FleetRunCreateInput`, `FleetWaveState`).

### Agent brief

> Create `packages/runtime/src/fleets/fleetStore.ts`. Mirror the shape of `packages/runtime/src/missions/missionStore.ts` exactly:
>
> - Define a `validFleetRunTransitions` const satisfying `Record<FleetRunStatus, readonly FleetRunStatus[]>`. Allowed transitions: `pending → running, aborted`; `running → succeeded, failed, aborted`; `succeeded`, `failed`, `aborted` are terminal.
> - Export `isValidFleetRunTransition(from, to)`.
> - Define `FleetStore` interface with methods: `create(input: FleetRunCreateInput): Promise<FleetRun>`, `get(id): Promise<FleetRun | null>`, `list(): Promise<readonly FleetRun[]>`, `transition(id, status): Promise<FleetRun>`, `recordMissionForLane(fleetRunId, waveIndex, laneId, missionId): Promise<FleetRun>`, `markWaveMerged(fleetRunId, waveIndex): Promise<FleetRun>`.
> - Implement `InMemoryFleetStore implements FleetStore`. Use `randomUUID()` for ids. `create` initializes status to `"pending"` and `missionIds: []`. `recordMissionForLane` appends to the wave's `missionIds` and to the top-level `missionIds`. `markWaveMerged` flips the wave's `merged` to true.
>
> Write `tests/fleets/fleetStore.test.ts` covering:
> - create → list returns the fleet
> - transition with valid status succeeds, invalid throws
> - recordMissionForLane appends correctly to both wave and top-level arrays
> - markWaveMerged flips the right wave only
>
> Do NOT add an export to `packages/runtime/src/fleets/index.ts` — Lane 4 will wire your module into it.
>
> Verification: `npm run typecheck` clean. `npm test -- fleetStore` passes.

---

## Lane 3 — WorktreeManager fleet extension

### Scope

Add wave-base-SHA + integration-branch + atomic-wave-merge methods to the existing mission `WorktreeManager` at `packages/runtime/src/missions/worktreeManager.ts`. Additive only — no changes to existing methods or signatures.

### File boundary

Allowed (additive edits only):
- `packages/runtime/src/missions/worktreeManager.ts` — add new methods to the existing class/interface, do not modify any existing method
- `packages/runtime/src/missions/worktreeManager.test.ts` — add new tests, do not modify or remove existing tests

Must not modify: anything else, including any other file in `packages/runtime/src/missions/`.

### Dependencies

L0 (uses no L0 types directly, but conceptually scoped to fleet work).

### Agent brief

> Add five new methods to the existing `WorktreeManager` class at `packages/runtime/src/missions/worktreeManager.ts`. Reference the CLI implementation at `scripts/deployer/worktreeManager.ts` (kept at HEAD as behavioral spec) for exact semantics — your code must produce the same git state.
>
> 1. `createIntegrationBranch(name: string, baseSha: string): Promise<void>` — creates a branch at the given SHA; checks out into the repo root.
> 2. `prepareLaneWorktree(laneId: string, integrationBranch: string, fromSha: string): Promise<{ worktreePath: string; branchName: string }>` — adds a git worktree at `.claude/worktrees/lane-<laneId>` on a new branch `agent/lane-<laneId>` forked from `fromSha`.
> 3. `commitLaneOutput(worktreePath: string, message: string): Promise<void>` — runs `git add -A && git commit --allow-empty -m <message>` in the worktree.
> 4. `mergeLaneIntoIntegration(laneBranch: string, integrationBranch: string, waveIndex: number): Promise<void>` — checks out integration branch in repo root, runs `git merge --no-ff <laneBranch> -m "fleet: merge lane ... from wave N"`. Throws on conflict.
> 5. `cleanupLaneWorktree(worktreePath: string, branchName: string): Promise<void>` — removes the worktree (Windows-safe with retry, exact same retry logic as the CLI version: 250ms / 1s / 4s, fall back to `fs.rm` recursive). Then `git branch -D <branchName>`.
>
> All methods use `execFile` (not `spawn`) to match the existing module's style. All new methods take their args explicitly — no internal mutable state for fleet semantics. The class can stay stateless w.r.t. fleets.
>
> Add tests in the existing `worktreeManager.test.ts` file under a new `describe("fleet methods", ...)` block. Use a temp git repo per test (mirror the existing test setup). Cover: integration branch creation, lane worktree fork from a specific SHA, commit-on-empty, merge with no-ff, Windows-safe cleanup.
>
> Do NOT modify any existing method or test. Verify by running `npm test -- worktreeManager` and confirming both pre-existing and new tests pass.
>
> Verification: `npm run typecheck` clean. `npm test -- worktreeManager` passes. `npm run -w @andromeda/runtime build` clean.

---

## Lane 4 — FleetRunner

### Scope

The new orchestrator. Replaces `scripts/deployer/orchestrator.ts`. Lives at `packages/runtime/src/fleets/fleetRunner.ts`. Event-driven on mission lifecycle, not procedural promise-resolution. Each lane is a `Mission`; the runner observes mission status transitions to gate waves and trigger merges.

### File boundary

Allowed:
- `packages/runtime/src/fleets/fleetRunner.ts` (new)
- `packages/runtime/src/fleets/index.ts` — additive only, add re-exports for `fleetRunner` AND `fleetStore` (Lane 2's module). This is the lane that wires both into the barrel.
- `packages/runtime/src/missions/missionStore.ts` — **additive only**, extend `MissionStore` interface with `onTransition(listener): () => void` and implement in `InMemoryMissionStore` (emit after successful transition). Do NOT modify any existing method, signature, or test.
- `packages/runtime/src/missions/missionStore.test.ts` — additive only, add 2 new tests covering `onTransition` (subscribes/fires/unsubscribes correctly).
- `tests/fleets/fleetRunner.test.ts` (new)

Must not modify: anything else. Do not modify L1's pure-logic files, L2's fleetStore, or L3's WorktreeManager additions — consume them only.

### Dependencies

L1 (specParser, dagPlanner, teamContext, validation), L2 (FleetStore), L3 (WorktreeManager fleet methods).

### Agent brief

> **First sub-task: extend `MissionStore` with a transition pub/sub.** Open `packages/runtime/src/missions/missionStore.ts` and add additively:
>
> - To the `MissionStore` interface: `onTransition(listener: (mission: Mission, prev: MissionStatus) => void): () => void;`
> - To `InMemoryMissionStore`: a `private listeners: Set<...>` field, an `onTransition` implementation (adds to set, returns unsubscribe), and a single new line at the end of the existing `transition` method that loops `for (const fn of this.listeners) fn(updated, prev);` *after* the transition succeeds (do not emit on rejected transitions). Catch and log listener errors so one bad listener can't break others.
>
> Add 2 tests to `missionStore.test.ts`: (a) subscribe → trigger transition → assert listener fired with correct args; (b) call returned unsubscribe → trigger transition → assert listener did NOT fire. Do not modify or remove any existing test.
>
> **Now create `packages/runtime/src/fleets/fleetRunner.ts`**. Replaces the CLI orchestrator. Reference `scripts/deployer/orchestrator.ts` (kept at HEAD as behavioral spec) for the wave loop semantics — your code must produce the same git result given the same spec.
>
> Architecture:
>
> ```ts
> export interface FleetRunnerDeps {
>   readonly missionStore: MissionStore;
>   readonly fleetStore: FleetStore;
>   readonly worktreeManager: WorktreeManager;
>   readonly runtimeRegistry: RuntimeRegistry; // existing; provides andromedaAgentAdapter
>   readonly repoRoot: string;
> }
>
> export interface FleetStartOptions {
>   readonly forceReset?: boolean;
>   readonly keepWorktrees?: boolean;
>   readonly maxParallel?: number;        // default 4
>   readonly resumeFromWave?: number;
>   readonly only?: readonly string[];
>   readonly integrationBranch?: string;
>   readonly model?: string;
> }
>
> export class FleetRunner {
>   constructor(deps: FleetRunnerDeps) { ... }
>   async start(specPath: string, target: FleetTarget, opts: FleetStartOptions): Promise<FleetRun> { ... }
>   async abortLane(fleetRunId: string, laneId: string): Promise<void> { ... }
>   async abortRun(fleetRunId: string): Promise<void> { ... }
> }
> ```
>
> FleetRunner subscribes to `missionStore.onTransition` once in its constructor; the listener filters by `mission.fleetRunId` and resolves per-mission terminal-status promises that the wave loop awaits.
>
> `start()` flow:
>
> 1. Parse the spec via L1's `parseSpecFile` → `Lane[]`.
> 2. Plan waves via L1's `planWaves` → `Wave[]`.
> 3. Resolve `targetStarId` from the `target` parameter:
>    - `target.kind === "home"` → use the home planet's star id (look up via the existing catalog/star resolver — find how MissionsTab resolves "home" today and use the same path).
>    - `target.kind === "project"` → use `target.starId` directly. Validate it exists in the catalog; throw if not.
>    - `target.kind === "newProject"` → throw `Error("newProject target not implemented in V1")` immediately. The type variant exists for forward compatibility only.
> 4. Capture base SHA = `git rev-parse HEAD` in `repoRoot`.
> 5. Create integration branch `fleet/run-<ts>` (or `opts.integrationBranch` if set) at the base SHA via L3's `createIntegrationBranch`.
> 6. Persist a `FleetRun` via `fleetStore.create()`. Status starts `"pending"`, transition to `"running"` immediately.
> 7. For each wave (skipping until `resumeFromWave`):
>    - Resolve current integration branch HEAD as the wave's base SHA.
>    - For each lane in the wave (chunked by `opts.maxParallel`):
>      - Call L3's `prepareLaneWorktree(laneId, integrationBranch, waveBaseSha)`.
>      - Write `team-context.md` via L1's `writeTeamContext`.
>      - Create a `Mission` via `missionStore.create({ targetStarId: <resolved>, prompt: lane.agentBrief, runtime: "andromeda-agent", role: "lane", sandboxMode: "worktree", worktreePath: <prepared>, fleetRunId, laneId, waveIndex: wave.index })`.
>      - Persist the mission ID into the FleetRun via `fleetStore.recordMissionForLane(...)`.
>      - Hand off to `runtimeRegistry.get("andromeda-agent").spawn(mission)` — this is the same path one-off missions use today. **Do not call `query()` directly.**
>    - Wait for all wave missions to reach a terminal status (`complete`, `awaiting`, `cancelled`, `blocked`) by awaiting per-mission promises that resolve from the `missionStore.onTransition` listener registered in your constructor. For fleet semantics, treat `awaiting` (SDK turn-end) as success — the model returned without crashing; the lane is done.
>    - If any mission failed (`cancelled`/`blocked` or validation gate fail): transition FleetRun to `"failed"`, abort run.
>    - Otherwise: run validation gates per worktree via L1's `runValidationGates`. Any gate fail → `"failed"`, abort.
>    - Otherwise: sequentially `mergeLaneIntoIntegration` each lane branch. Mark wave merged via `fleetStore.markWaveMerged`. If `!opts.keepWorktrees`, `cleanupLaneWorktree` each.
> 8. After all waves: transition FleetRun to `"succeeded"`, set `finishedAt`.
>
> `abortLane()`: cancel the lane's mission via existing mission cancellation; the wave it's in cannot succeed without it, so the fleet will fail at wave-end check.
>
> `abortRun()`: cancel all running missions in the fleet; transition FleetRun to `"aborted"`.
>
> Update `packages/runtime/src/fleets/index.ts` (created by Lane 1) to add `export * from "./fleetStore";` and `export * from "./fleetRunner";` — additive only, do not remove or modify the existing exports.
>
> Tests in `tests/fleets/fleetRunner.test.ts`: use mock implementations of every dep. Cover: happy path 2-lane single-wave, 2-wave dependency chain (S2 forks from post-wave-1 SHA), abort propagation, validation gate failure aborts wave merge.
>
> Verification: `npm run typecheck` clean. `npm test -- fleetRunner` passes. `npm run -w @andromeda/runtime build` clean.

---

## Lane 5 — fleetIpc main-process handlers

### Scope

Wire the `FleetRunner` to the renderer through IPC. Mirrors `apps/desktop/src/main/app/missionIpc.ts` exactly. One-line registration in the main bootstrap module.

### File boundary

Allowed:
- `apps/desktop/src/main/app/fleetIpc.ts` (new)
- `apps/desktop/src/main/main.ts` (or wherever IPC modules register today — find the file that calls `registerMissionIpc` and add a `registerFleetIpc` call beside it). Additive only — one line.

Must not modify: `missionIpc.ts`, `missionStore.ts`, anything in renderer/.

### Dependencies

L0 (channels), L4 (FleetRunner).

### Agent brief

> Create `apps/desktop/src/main/app/fleetIpc.ts`. Mirror the structure of `apps/desktop/src/main/app/missionIpc.ts` — same handler-registration pattern, same error-shape (`MissionIpcSuccess` / `MissionIpcFailure` analogues — define `FleetIpcSuccess` / `FleetIpcFailure` locally if not already exported).
>
> Export `registerFleetIpc(deps: { fleetRunner: FleetRunner; fleetStore: FleetStore; missionStore: MissionStore; mainWindow: BrowserWindow })`. Inside, register handlers for each channel in `fleetIpcChannels`:
>
> - `fleet:start`: validate request payload, call `fleetRunner.start(specPath, target, options)`, return `{ fleetRunId }`. If `target.kind === "newProject"`, return `FleetIpcFailure` with message `"newProject target not implemented in V1"` rather than throwing. Emit `fleet:event` updates to the renderer as the fleet progresses (mirror missionIpc's pattern of pushing event updates to `mainWindow.webContents`).
> - `fleet:list`: `await fleetStore.list()` → return.
> - `fleet:get`: `await fleetStore.get(id)` + look up `missionStore.list({ fleetRunId: id })` → return both.
> - `fleet:abortLane`: call `fleetRunner.abortLane(...)` → ack.
> - `fleet:abortRun`: call `fleetRunner.abortRun(...)` → ack.
>
> All handlers wrap their bodies in try/catch and return `FleetIpcFailure`-shaped errors on throw.
>
> Find the existing main-process bootstrap module (likely `apps/desktop/src/main/main.ts` — search for `registerMissionIpc(` to locate it). Add ONE additive line: `registerFleetIpc({ fleetRunner, fleetStore, missionStore, mainWindow });` immediately after the existing `registerMissionIpc` call. Construct the `fleetRunner` and `fleetStore` instances at the same dependency-wiring point where `missionStore` is constructed today.
>
> If the dependency-wiring scope makes constructing FleetRunner awkward (e.g. circular deps with mission infra), STOP and surface the issue — do not invent a new file or move existing wiring around.
>
> Verification: `npm run typecheck` clean. `npm run -w @andromeda/desktop build` clean.

---

## Lane 6 — FleetsTab + FleetDetailView

### Scope

New renderer surface. FleetsTab lists all fleet runs. FleetDetailView shows one fleet: wave map, per-lane status (with the existing mission visibility patterns nested inside per lane). Add the tab to the existing nav.

### File boundary

Allowed:
- `apps/desktop/src/renderer/app/FleetsTab.tsx` (new)
- `apps/desktop/src/renderer/app/FleetDetailView.tsx` (new)
- `apps/desktop/src/renderer/app/FleetsTab.test.tsx` (new)
- `apps/desktop/src/renderer/app/App.tsx` — additive only, add ONE entry to the existing nav/tab array. Do not modify any existing tab.

Must not modify: `MissionsTab.tsx`, `MissionDetailView.tsx`, anything in main/, anything in packages/.

### Dependencies

L0 (channel constants + payload types). Soft dep on L5 — UI can be written against channel definitions; full functionality requires L5 handlers landed.

### Agent brief

> Create `apps/desktop/src/renderer/app/FleetsTab.tsx`. Pattern match `MissionsTab.tsx`:
>
> - On mount, call `window.api.invoke(fleetIpcChannels.list)` (or whatever the existing IPC bridge exposes — match how MissionsTab calls mission IPC). Render a list of fleet runs: spec name (from `specPath`), status, wave progress (e.g. "Wave 2 / 4"), integration branch, started-at timestamp.
> - Each row clickable → opens `FleetDetailView` for that fleet.
> - "Launch fleet" affordance at top: file picker for spec, then a target picker with two enabled options for V1 — radio: "Home base" (default) | "Project..." (opens existing project-picker; reuse the catalog selector pattern from MissionsTab's "create mission" flow). A third radio "New project" appears DISABLED with a tooltip "V2 — coming soon." On submit, build the appropriate `FleetTarget` and call `fleet:start` IPC.
>
> Create `FleetDetailView.tsx`:
>
> - Header: spec name, status, integration branch, base SHA (short).
> - Wave map: vertical column of waves, each wave a row of lane cards.
> - Each lane card displays: lane id, status (mapped from the lane's mission status), short most-recent message, and an "Open" button that opens the existing `MissionDetailView` for that lane's mission. **Do not duplicate MissionDetailView's logic — reuse it directly.** A lane card is just a thin wrapper that finds `mission = missions[lane.missionId]` and conditionally renders `<MissionDetailView mission={mission} />` in a modal/sheet.
> - Subscribe to `fleet:event` updates (mirror MissionsTab's mission-event subscription pattern) and re-render on change.
> - Per-lane abort button → `fleet:abortLane`. Per-fleet abort button → `fleet:abortRun`.
>
> Update `App.tsx`: add ONE entry to the existing nav/tab array for "Fleets", routing to `<FleetsTab />`. Do not modify any other tab entry.
>
> Tests in `FleetsTab.test.tsx`: render the list with mocked IPC, click into a detail view, verify the lane cards render and the "Open" button mounts MissionDetailView with the right mission prop. Mock `fleet:event` push and verify re-render.
>
> Verification: `npm run typecheck` clean. `npm test -- FleetsTab` passes. `npm run -w @andromeda/desktop build` clean.

---

## Verification (end-to-end)

After all waves merge to integration branch, before merging integration to `main`:

**Stage A — typecheck + tests:** `npm run verify` clean across the monorepo.

**Stage B — build:** `npm run -w @andromeda/desktop build` clean.

**Stage C — runtime smoke:** Launch the app (`npm run dev`). Open the new Fleets tab. Click "Launch fleet" and pick `docs/dev-spec-deployer-smoke-2026-04-27.md` (the existing 2-lane smoke spec). Verify:

1. FleetRun appears in the list with status `"running"`.
2. FleetDetailView shows Wave 0 with one lane (S1), then Wave 1 with one lane (S2).
3. Each lane's mission appears in the regular MissionsTab too with the correct `fleetRunId`/`laneId`/`waveIndex`.
4. After completion: `apps/desktop/src/renderer/app/_smoke/greeter.ts` and `_smoke/consumer.ts` exist on the integration branch; FleetRun status is `"succeeded"`.
5. Cleanup: `git checkout main && git branch -D fleet/run-<ts> && rm -rf apps/desktop/src/renderer/app/_smoke/`.

**Stage D — galaxy visibility:** Confirm each lane's mission spawns its ship from the home planet in the galaxy view (this should work for free since lanes are missions).

V1 done when Stage C passes.

---

## Out of scope (V2 candidates)

- **Galaxy fleet-mate clustering** — visual indication that ships belong to the same fleet (shared trail color, formation hint). Per-mission ships already visualize each lane individually; clustering is a polish pass.
- **`FleetTarget.kind === "newProject"`** — auto-create repo + git init + planet allocation as part of fleet start. Type variant is declared in V1 for forward compat; runtime + UI reject it with "not implemented" until V2.
- **Ledger-backed FleetStore** — InMemoryFleetStore is V1; persistence is V2.
- **Cleanup of remaining `scripts/deployer/` files** — `orchestrator.ts`, `laneRunner.ts`, `laneLogger.ts`, `worktreeManager.ts`, `deploy-spec.mjs`, `deploy-spec.runner.ts` should be deleted in a follow-up commit once the fleet runtime is verified end-to-end.
- **Fleet compiler** — the upstream agent that auto-generates fleet-specs from rough prose plans (covered by `~/.claude/plans/project-andromeda-swarm-compiler.md` — note: the plan file's own name still says "swarm" since it predates this rename; the concept is the same). Lands after the runtime ships.

## Resolved decisions (operator-reviewed 2026-04-28)

1. **MissionEventBus → extend `MissionStore.transition` with pub/sub.** Investigation: no in-process event bus exists today. Mission events flow through `RuntimeAdapter.streamEvents()` (per-worker `AsyncIterable<AndromedaEvent>`), which `missionIpc.ts` consumes to call `missionStore.transition()`. Rather than have `FleetRunner` re-consume the same stream, extend `MissionStore` with a transition pub/sub (`onTransition(listener: (mission: Mission, prev: MissionStatus) => void): () => void`). `InMemoryMissionStore.transition` emits to all listeners after a successful transition. FleetRunner subscribes once, filters by `fleetRunId`. **This extension is owned by Lane 4** (added to its file boundary; see L4's section). Tiny change (~10 LOC + 2 tests).

2. **`targetStarId` for fleet-spawned missions: three modes, V1 ships two.** The `FleetStartRequestPayload` gains a `target` field shaped as a discriminated union:
   - `{ kind: "home" }` (V1 default, no UI choice required)
   - `{ kind: "project"; starId: string }` (V1, user picks an existing project at fleet-start time)
   - `{ kind: "newProject"; name: string; repoLocation: string }` (V2 — auto-creates repo, initializes git, allocates a planet, then runs the fleet against it. Out of scope for V1 to keep this spec shippable. Add the type variant in L0 so the contract is forward-compatible; L5/L6 reject "newProject" with "not implemented" until V2 lands.)

3. **Validation gates per-lane.** Confirmed. `runValidationGates(worktreePath)` runs after the lane's mission terminates but before that wave's merge step. CLI behavior preserved.

4. **Lane abort semantic locked.** When user clicks "abort lane X" mid-fleet: cancel only X's mission. Sibling lanes in the same wave keep running to completion (their worktrees are preserved for inspection). The wave inevitably fails to merge since not every lane succeeded. Same behavior as CLI failure path. The "abort run" button on the fleet itself cancels every running mission in the fleet and transitions FleetRun → `"aborted"`.
