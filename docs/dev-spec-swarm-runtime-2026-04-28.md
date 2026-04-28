# Swarm Runtime — Parallel Agent Development Spec

**Date:** 2026-04-28
**Status:** Drafted + operator-reviewed (open questions resolved or escalated). Ready to spawn pending naming-collision decision.
**Plan file (mirror):** `~/.claude/plans/andromeda-mono-swarm-runtime-2026-04-28.md`

> **NAMING COLLISION FLAG (decide before spawn):** `packages/runtime/src/bridge/swarmMode.ts` already exists in the codebase as `SwarmModeOrchestrator` — a *different* concept: multi-worker collaboration on a single mission with file-ownership-based write coordination. This spec adds `SwarmRun`, `SwarmStore`, `SwarmRunner`, `SwarmsTab` — multi-mission orchestration from one swarm-spec with wave gating. **Both called "swarm" but they are not the same thing.** Recommend renaming this spec's feature to one of: `Deployment` / `DeploymentRun` (matches "spec deployer" CLI vocabulary), `MissionRun`, `Fleet`. V1 of this spec uses "swarm" naming throughout for now; if a rename is chosen, it's a single find-and-replace pass over the spec before Lane 0 spawns.

---

## Why this spec exists

The CLI deployer at `scripts/deployer/` (committed `d588a00`) validated the engine semantics — wave-base-SHA propagation, atomic-wave merge, per-lane git worktrees, team-context generation. It is **not the production path.** Per 2026-04-28 direction (memory: `feedback_swarm_visibility`), the production swarm runtime must be:

- SDK-driven from inside the Electron main process (no separate Node CLI)
- Per-lane visible at mission-level depth in the renderer (not aggregated into wave-grid cells)
- Native to the existing mission stack: each lane is a `Mission` going through `MissionStore` + `andromedaAgentAdapter`, NOT a direct `query()` call

This spec lifts the engine semantics into the runtime package and rewrites the orchestration + visibility layers from the destination's perspective.

## Treatment of `scripts/deployer/`

The CLI deployer at `scripts/deployer/` is a **behavioral reference**, not a starting point. Two categories:

**Lifts unchanged (already framework-free):**
- `specParser.ts`, `dagPlanner.ts`, `teamContext.ts`, `validation.ts`, `specFormatRules.ts`
- Their tests in `tests/deployer/`
- These move into `packages/runtime/src/swarms/` and `tests/swarms/` respectively. Lane 1 owns the move, including deleting the originals.

**Rewritten from scratch (CLI-coupled):**
- `orchestrator.ts` → becomes `swarmRunner.ts`, event-driven on mission lifecycle
- `laneRunner.ts` → eliminated; lanes spawn through `MissionStore.create()` + adapter
- `worktreeManager.ts` → its swarm-specific ideas (wave-base-SHA, integration branch, atomic merge) are added as new methods on the existing mission `WorktreeManager` at `packages/runtime/src/missions/worktreeManager.ts`
- `laneLogger.ts` → eliminated; the mission lifecycle event stream the renderer already consumes carries lane visibility
- `scripts/deploy-spec.mjs`, `scripts/deploy-spec.runner.ts` → eliminated; `swarm:start` IPC + renderer "Start Swarm" flow replaces them

**The CLI deployer is preserved at HEAD `d588a00` as a reference checkout.** Once the SDK runtime ships, the CLI implementation will be deleted in a follow-up commit.

---

## Wave map

```
Wave 0:  L0 (shared types + IPC channels)
            │
            ▼
Wave 1:  L1 (move pure logic)   L2 (SwarmStore)   L3 (WorktreeManager swarm methods)
            │                       │                   │
            └───────────┬───────────┴───────────────────┘
                        ▼
Wave 2:               L4 (SwarmRunner)
                        │
            ┌───────────┴───────────┐
            ▼                       ▼
Wave 3:  L5 (swarmIpc main)     L6 (SwarmsTab + SwarmDetailView)
```

7 lanes, 4 waves, max parallelism 3 (Wave 1).

## Frozen contracts register

These contracts are declared in Wave 0 and must not change in later waves without re-spec.

**`SwarmRun` (added to `packages/shared/src/domain/types.ts`):**
```ts
export type SwarmRunStatus =
  | "pending" | "running" | "succeeded" | "failed" | "aborted";

export interface SwarmRun {
  readonly id: string;
  readonly specPath: string;
  readonly integrationBranch: string;   // e.g. "deployer/run-20260428-141500"
  readonly baseSha: string;              // SHA the integration branch forked from
  readonly status: SwarmRunStatus;
  readonly waves: readonly SwarmWaveState[];
  readonly missionIds: readonly string[]; // every Mission this swarm spawned
  readonly createdAt: string;
  readonly finishedAt?: string;
}

export interface SwarmWaveState {
  readonly index: number;
  readonly laneIds: readonly string[];   // canonical lane IDs from the spec
  readonly missionIds: readonly string[]; // mapped 1:1 to laneIds
  readonly merged: boolean;
}
```

**`Mission` extension (additive fields only):**
```ts
// added to existing Mission interface
readonly swarmRunId?: string;     // null/undefined for one-off missions
readonly laneId?: string;          // canonical lane id within the spec
readonly waveIndex?: number;
```

**`SwarmTarget` discriminated union (in `packages/shared/src/domain/types.ts`):**
```ts
export type SwarmTarget =
  | { readonly kind: "home" }
  | { readonly kind: "project"; readonly starId: string }
  | { readonly kind: "newProject"; readonly name: string; readonly repoLocation: string };
// V1 implements "home" and "project". "newProject" is declared for forward
// compatibility; SwarmRunner rejects it with "not implemented" until V2.
```

**`MissionStore.onTransition` extension (in `packages/runtime/src/missions/missionStore.ts`):**
```ts
// added to the existing MissionStore interface, additively
onTransition(listener: (mission: Mission, prev: MissionStatus) => void): () => void;
// Returns an unsubscribe function. InMemoryMissionStore emits to all
// listeners after a successful transition. SwarmRunner subscribes once and
// filters by mission.swarmRunId.
```

**`SwarmIpc` channel constants (new file `packages/shared/src/ipc/swarmChannels.ts`):**
```ts
export const swarmIpcChannels = {
  start: "swarm:start",
  list: "swarm:list",
  get: "swarm:get",
  abortLane: "swarm:abortLane",
  abortRun: "swarm:abortRun"
} as const;
```
Plus the corresponding `SwarmStartRequestPayload`, etc. types — same pattern as `missionChannels.ts`. `SwarmStartRequestPayload` includes `target: SwarmTarget`.

## Collision register

Multiple lanes write into `packages/runtime/src/swarms/`. Disjoint by file:

| File | Owner | Sibling rule |
|---|---|---|
| `packages/runtime/src/swarms/specParser.ts` (+ siblings) | L1 | L2, L4 must not edit |
| `packages/runtime/src/swarms/swarmStore.ts` | L2 | L1, L4 must not edit |
| `packages/runtime/src/swarms/swarmRunner.ts` | L4 | (lands in Wave 2; L1, L2 already merged) |
| `packages/runtime/src/swarms/index.ts` (barrel) | L1 creates, L4 adds additive exports for L2 + L4 modules | additive only — never remove an export written by another lane |
| `packages/runtime/src/missions/missionStore.ts` | L4 (additive: adds `onTransition` method to interface + InMemoryMissionStore) | L1, L2, L3 must not edit |
| `packages/runtime/src/missions/missionStore.test.ts` | L4 (additive: 2 new tests for `onTransition`) | additive only |
| `packages/runtime/src/missions/worktreeManager.ts` | L3 (additive: 4 new methods) | L4 must not edit |

**Shared additive files** (multiple lanes touch, additive only):

- `packages/shared/src/domain/types.ts` — owned by **L0 only**. No other lane modifies. If a lane needs a new shared type, it must request a follow-up spec.
- `apps/desktop/src/main/main.ts` (or wherever IPC handlers register) — L5 adds one line to register `swarmIpc`. No other lane touches.
- `apps/desktop/src/renderer/app/App.tsx` — L6 adds one tab entry to the nav array. No other lane touches.

**Forbidden territory across all lanes:**
- `scripts/deployer/` — only L1 may delete files here. No other lane reads from or writes to it.
- `apps/desktop/src/renderer/app/MissionsTab.tsx` and `MissionDetailView.tsx` — these stay mission-scoped. Swarm UI is its own surface.
- `packages/runtime/src/bridge/swarmMode.ts` and the rest of `bridge/` — pre-existing collaboration package, untouched by this spec. (See naming-collision flag at top.)

---

## Lane 0 — Shared contracts (types + IPC channels)

### Scope

Define every cross-lane contract: `SwarmRun`, `SwarmRunStatus`, `SwarmWaveState` types; extend `Mission` with optional `swarmRunId`/`laneId`/`waveIndex`; create `swarmChannels.ts` with channel constants + payload types.

### File boundary

Allowed:
- `packages/shared/src/domain/types.ts` — additive only (new types + new optional fields on Mission)
- `packages/shared/src/ipc/swarmChannels.ts` — new file

Must not modify: anything else.

### Dependencies

None.

### Agent brief

> Add four things to `packages/shared/src/domain/types.ts`, additively only:
>
> 1. The `SwarmRunStatus`, `SwarmWaveState`, and `SwarmRun` types exactly as specified in the "Frozen contracts register" section of `docs/dev-spec-swarm-runtime-2026-04-28.md`.
> 2. Three optional fields on the existing `Mission` interface: `swarmRunId?: string`, `laneId?: string`, `waveIndex?: number`. Place them grouped at the end of the interface with a one-line comment "// Swarm-run grouping (undefined for one-off missions)."
> 3. A `SwarmRunCreateInput` interface used by the SwarmStore. Fields: `specPath: string`, `integrationBranch: string`, `baseSha: string`, `waves: SwarmWaveState[]`, `target: SwarmTarget`.
> 4. The `SwarmTarget` discriminated union exactly as specified in the frozen contracts register. All three variants (`home`, `project`, `newProject`) must be declared. V1 will only implement `home` and `project`; the `newProject` variant exists for forward compatibility — runtime code rejects it with "not implemented" until V2.
>
> Then create `packages/shared/src/ipc/swarmChannels.ts`. Mirror the structure of the existing `packages/shared/src/ipc/missionChannels.ts` exactly: a `swarmIpcChannels` const object with the channels listed in the frozen contracts register, plus matching request/response payload types for each channel. Channels: `start`, `list`, `get`, `abortLane`, `abortRun`. Payload shapes:
>
> - `SwarmStartRequestPayload`: `{ specPath: string; target: SwarmTarget; options: SwarmStartOptions }` where `SwarmStartOptions` mirrors the CLI's `DeployOptions` minus `repoRoot` and `specPath` (those come from the request envelope), and minus `dryRun` (renderer doesn't need it).
> - `SwarmListResponsePayload`: `{ swarms: readonly SwarmRun[] }`
> - `SwarmGetRequestPayload`: `{ swarmRunId: string }` → `SwarmGetResponsePayload`: `{ swarm: SwarmRun | null; missions: readonly Mission[] }`
> - `SwarmAbortLaneRequestPayload`: `{ swarmRunId: string; laneId: string }` → ack
> - `SwarmAbortRunRequestPayload`: `{ swarmRunId: string }` → ack
>
> Verification: `npm run typecheck` clean. No other files modified.

---

## Lane 1 — Move pure-logic modules into runtime

### Scope

Migrate the framework-free modules from `scripts/deployer/` into `packages/runtime/src/swarms/`. Move the matching tests too. Delete the originals.

### File boundary

Allowed:
- `packages/runtime/src/swarms/specParser.ts` (new — content from `scripts/deployer/specParser.ts`)
- `packages/runtime/src/swarms/dagPlanner.ts` (new — content from `scripts/deployer/dagPlanner.ts`)
- `packages/runtime/src/swarms/teamContext.ts` (new — content from `scripts/deployer/teamContext.ts`)
- `packages/runtime/src/swarms/validation.ts` (new — content from `scripts/deployer/validation.ts`)
- `packages/runtime/src/swarms/specFormatRules.ts` (new — content from `scripts/deployer/specFormatRules.ts`)
- `packages/runtime/src/swarms/types.ts` (new — content from `scripts/deployer/types.ts` MINUS `LaneOutcome`/`LaneResult`/`RunSummary`/`Wave` types that are CLI-orchestration-only; keep `Lane`, `Wave` is fine, drop the rest)
- `packages/runtime/src/swarms/index.ts` (new — barrel re-exporting everything above)
- `tests/swarms/specParser.test.ts` (new — content from `tests/deployer/specParser.test.ts`, import paths updated)
- `tests/swarms/dagPlanner.test.ts` (new — content from `tests/deployer/dagPlanner.test.ts`, import paths updated)
- `packages/runtime/src/index.ts` — additive edit, add `export * from "./swarms";` to the barrel
- DELETE: `scripts/deployer/specParser.ts`, `dagPlanner.ts`, `teamContext.ts`, `validation.ts`, `specFormatRules.ts`, `types.ts`
- DELETE: `tests/deployer/specParser.test.ts`, `tests/deployer/dagPlanner.test.ts`

Must not modify: anything else in `scripts/deployer/` (the orchestrator, laneRunner, laneLogger, worktreeManager stay until they're explicitly removed in a later cleanup commit).

### Dependencies

L0 (the moved `types.ts` should re-export `Mission`'s swarm fields awareness if needed — but mostly L1 doesn't depend on L0's types directly).

### Agent brief

> Move six files from `scripts/deployer/` into `packages/runtime/src/swarms/`, then delete the originals.
>
> Files to move (verbatim content, only updating relative import paths):
> - `specParser.ts`, `dagPlanner.ts`, `teamContext.ts`, `validation.ts`, `specFormatRules.ts`, `types.ts`
>
> When you move `types.ts`, **prune CLI-only types**: keep `Lane`, `Wave`, `DeployPlan`. Drop `LaneOutcome`, `LaneResult`, `RunSummary`, `DeployOptions` — those belonged to the CLI orchestrator and are replaced by `SwarmRun` / `SwarmWaveState` / mission status in the runtime version.
>
> Move two test files from `tests/deployer/` into `tests/swarms/`: `specParser.test.ts`, `dagPlanner.test.ts`. Update their imports to point at the new module paths. Run `npm test -- swarms` and confirm both files pass.
>
> Create `packages/runtime/src/swarms/index.ts` as a barrel: re-export everything from each of the moved modules (named exports only — match the existing barrel style in `packages/runtime/src/index.ts`).
>
> Add one line to `packages/runtime/src/index.ts` (additive only): `export * from "./swarms";` placed alphabetically among existing barrel exports.
>
> Delete the six original `scripts/deployer/*.ts` files and the two `tests/deployer/*.test.ts` files. Do NOT touch the remaining files in `scripts/deployer/` (orchestrator, laneRunner, laneLogger, worktreeManager) — they stay until a separate cleanup commit.
>
> Verification: `npm run typecheck` clean, `npm test` passes (both old and new test paths must resolve), `npm run -w @andromeda/runtime build` clean.

---

## Lane 2 — SwarmStore

### Scope

Create `SwarmStore` in `packages/runtime/src/swarms/swarmStore.ts`. Mirrors `MissionStore`'s shape: in-memory implementation + ledger-backed implementation can come later (out of scope for this lane). Manages `SwarmRun` records, status transitions, lane→mission ID mapping, wave merge state.

### File boundary

Allowed:
- `packages/runtime/src/swarms/swarmStore.ts` (new)
- `tests/swarms/swarmStore.test.ts` (new)

Must not modify: anything else. **Do not edit `packages/runtime/src/swarms/index.ts` — Lane 1 owns the barrel structure.** Your file's exports must be re-exportable from the barrel via the `export * from "./swarms"` line that's already there; if the barrel needs updating after Lane 1 merges, that's a follow-up, not your job.

Wait — that's wrong. The barrel needs to know about your file. Resolution: Lane 1's barrel uses `export *` from each file individually, OR the barrel re-exports the directory. Lane 1's spec instructs them to re-export every moved module. Your file is added AFTER Lane 1 merges (you're in the same wave but git's wave-merge is sequential, and the barrel either uses `export * from "./swarms/*"` glob — TS doesn't support that — OR explicit per-module re-exports). To avoid this collision: **Lane 1's barrel uses explicit per-file re-exports listing the six moved modules. Lane 2's swarmStore.ts isn't in the barrel until Wave 2's lane (L4) adds both itself and L2 in one go.** Fine — leave barrel work to L4.

### Dependencies

L0 (consumes `SwarmRun`, `SwarmRunStatus`, `SwarmRunCreateInput`, `SwarmWaveState`).

### Agent brief

> Create `packages/runtime/src/swarms/swarmStore.ts`. Mirror the shape of `packages/runtime/src/missions/missionStore.ts` exactly:
>
> - Define a `validSwarmRunTransitions` const satisfying `Record<SwarmRunStatus, readonly SwarmRunStatus[]>`. Allowed transitions: `pending → running, aborted`; `running → succeeded, failed, aborted`; `succeeded`, `failed`, `aborted` are terminal.
> - Export `isValidSwarmRunTransition(from, to)`.
> - Define `SwarmStore` interface with methods: `create(input: SwarmRunCreateInput): Promise<SwarmRun>`, `get(id): Promise<SwarmRun | null>`, `list(): Promise<readonly SwarmRun[]>`, `transition(id, status): Promise<SwarmRun>`, `recordMissionForLane(swarmRunId, waveIndex, laneId, missionId): Promise<SwarmRun>`, `markWaveMerged(swarmRunId, waveIndex): Promise<SwarmRun>`.
> - Implement `InMemorySwarmStore implements SwarmStore`. Use `randomUUID()` for ids. `create` initializes status to `"pending"` and `missionIds: []`. `recordMissionForLane` appends to the wave's `missionIds` and to the top-level `missionIds`. `markWaveMerged` flips the wave's `merged` to true.
>
> Write `tests/swarms/swarmStore.test.ts` covering:
> - create → list returns the swarm
> - transition with valid status succeeds, invalid throws
> - recordMissionForLane appends correctly to both wave and top-level arrays
> - markWaveMerged flips the right wave only
>
> Do NOT add an export to `packages/runtime/src/swarms/index.ts` — that barrel is owned by Lane 1 in this wave; Lane 4 will wire your module into it.
>
> Verification: `npm run typecheck` clean. `npm test -- swarmStore` passes.

---

## Lane 3 — WorktreeManager swarm extension

### Scope

Add wave-base-SHA + integration-branch + atomic-wave-merge methods to the existing mission `WorktreeManager` at `packages/runtime/src/missions/worktreeManager.ts`. Additive only — no changes to existing methods or signatures.

### File boundary

Allowed (additive edits only):
- `packages/runtime/src/missions/worktreeManager.ts` — add new methods to the existing class/interface, do not modify any existing method
- `packages/runtime/src/missions/worktreeManager.test.ts` — add new tests, do not modify or remove existing tests

Must not modify: anything else, including any other file in `packages/runtime/src/missions/`.

### Dependencies

L0 (uses no L0 types directly, but conceptually scoped to swarm work).

### Agent brief

> Add four new methods to the existing `WorktreeManager` class at `packages/runtime/src/missions/worktreeManager.ts`. Reference the CLI implementation at `scripts/deployer/worktreeManager.ts` (kept at HEAD as behavioral spec) for exact semantics — your code must produce the same git state.
>
> 1. `createIntegrationBranch(name: string, baseSha: string): Promise<void>` — creates a branch at the given SHA; checks out into the repo root.
> 2. `prepareLaneWorktree(laneId: string, integrationBranch: string, fromSha: string): Promise<{ worktreePath: string; branchName: string }>` — adds a git worktree at `.claude/worktrees/lane-<laneId>` on a new branch `agent/lane-<laneId>` forked from `fromSha`.
> 3. `commitLaneOutput(worktreePath: string, message: string): Promise<void>` — runs `git add -A && git commit --allow-empty -m <message>` in the worktree.
> 4. `mergeLaneIntoIntegration(laneBranch: string, integrationBranch: string, waveIndex: number): Promise<void>` — checks out integration branch in repo root, runs `git merge --no-ff <laneBranch> -m "deployer: merge lane ... from wave N"`. Throws on conflict.
> 5. `cleanupLaneWorktree(worktreePath: string, branchName: string): Promise<void>` — removes the worktree (Windows-safe with retry, exact same retry logic as the CLI version: 250ms / 1s / 4s, fall back to `fs.rm` recursive). Then `git branch -D <branchName>`.
>
> All methods use `execFile` (not `spawn`) to match the existing module's style. All new methods take their args explicitly — no internal mutable state for swarm semantics. The class can stay stateless w.r.t. swarms.
>
> Add tests in the existing `worktreeManager.test.ts` file under a new `describe("swarm methods", ...)` block. Use a temp git repo per test (mirror the existing test setup). Cover: integration branch creation, lane worktree fork from a specific SHA, commit-on-empty, merge with no-ff, Windows-safe cleanup.
>
> Do NOT modify any existing method or test. Verify by running `npm test -- worktreeManager` and confirming both pre-existing and new tests pass.
>
> Verification: `npm run typecheck` clean. `npm test -- worktreeManager` passes. `npm run -w @andromeda/runtime build` clean.

---

## Lane 4 — SwarmRunner

### Scope

The new orchestrator. Replaces `scripts/deployer/orchestrator.ts`. Lives at `packages/runtime/src/swarms/swarmRunner.ts`. Event-driven on mission lifecycle, not procedural promise-resolution. Each lane is a `Mission`; the runner observes mission status transitions to gate waves and trigger merges.

### File boundary

Allowed:
- `packages/runtime/src/swarms/swarmRunner.ts` (new)
- `packages/runtime/src/swarms/index.ts` — additive only, add re-exports for `swarmRunner` AND `swarmStore` (Lane 2's module). This is the lane that wires both into the barrel.
- `packages/runtime/src/missions/missionStore.ts` — **additive only**, extend `MissionStore` interface with `onTransition(listener): () => void` and implement in `InMemoryMissionStore` (emit after successful transition). Do NOT modify any existing method, signature, or test.
- `packages/runtime/src/missions/missionStore.test.ts` — additive only, add 2 new tests covering `onTransition` (subscribes/fires/unsubscribes correctly).
- `tests/swarms/swarmRunner.test.ts` (new)

Must not modify: anything else. Do not modify L1's pure-logic files, L2's swarmStore, or L3's WorktreeManager additions — consume them only.

### Dependencies

L1 (specParser, dagPlanner, teamContext, validation), L2 (SwarmStore), L3 (WorktreeManager swarm methods).

### Agent brief

> Create `packages/runtime/src/swarms/swarmRunner.ts`. Replaces the CLI orchestrator. Reference `scripts/deployer/orchestrator.ts` (kept at HEAD as behavioral spec) for the wave loop semantics — your code must produce the same git result given the same spec.
>
> **First sub-task: extend `MissionStore` with a transition pub/sub.** Open `packages/runtime/src/missions/missionStore.ts` and add additively:
>
> - To the `MissionStore` interface: `onTransition(listener: (mission: Mission, prev: MissionStatus) => void): () => void;`
> - To `InMemoryMissionStore`: a `private listeners: Set<...>` field, an `onTransition` implementation (adds to set, returns unsubscribe), and a single new line at the end of the existing `transition` method that loops `for (const fn of this.listeners) fn(updated, prev);` *after* the transition succeeds (do not emit on rejected transitions). Catch and log listener errors so one bad listener can't break others.
>
> Add 2 tests to `missionStore.test.ts`: (a) subscribe → trigger transition → assert listener fired with correct args; (b) call returned unsubscribe → trigger transition → assert listener did NOT fire. Do not modify or remove any existing test.
>
> **Now create `packages/runtime/src/swarms/swarmRunner.ts`**. Replaces the CLI orchestrator. Reference `scripts/deployer/orchestrator.ts` (kept at HEAD as behavioral spec) for the wave loop semantics — your code must produce the same git result given the same spec.
>
> Architecture:
>
> ```ts
> export interface SwarmRunnerDeps {
>   readonly missionStore: MissionStore;
>   readonly swarmStore: SwarmStore;
>   readonly worktreeManager: WorktreeManager;
>   readonly runtimeRegistry: RuntimeRegistry; // existing; provides andromedaAgentAdapter
>   readonly repoRoot: string;
> }
>
> export interface SwarmStartOptions {
>   readonly forceReset?: boolean;
>   readonly keepWorktrees?: boolean;
>   readonly maxParallel?: number;        // default 4
>   readonly resumeFromWave?: number;
>   readonly only?: readonly string[];
>   readonly integrationBranch?: string;
>   readonly model?: string;
> }
>
> export class SwarmRunner {
>   constructor(deps: SwarmRunnerDeps) { ... }
>   async start(specPath: string, target: SwarmTarget, opts: SwarmStartOptions): Promise<SwarmRun> { ... }
>   async abortLane(swarmRunId: string, laneId: string): Promise<void> { ... }
>   async abortRun(swarmRunId: string): Promise<void> { ... }
> }
> ```
>
> SwarmRunner subscribes to `missionStore.onTransition` once in its constructor; the listener filters by `mission.swarmRunId` and resolves per-mission terminal-status promises that the wave loop awaits.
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
> 5. Create integration branch `deployer/run-<ts>` (or `opts.integrationBranch` if set) at the base SHA via L3's `createIntegrationBranch`.
> 6. Persist a `SwarmRun` via `swarmStore.create()`. Status starts `"pending"`, transition to `"running"` immediately.
> 7. For each wave (skipping until `resumeFromWave`):
>    - Resolve current integration branch HEAD as the wave's base SHA.
>    - For each lane in the wave (chunked by `opts.maxParallel`):
>      - Call L3's `prepareLaneWorktree(laneId, integrationBranch, waveBaseSha)`.
>      - Write `team-context.md` via L1's `writeTeamContext`.
>      - Create a `Mission` via `missionStore.create({ targetStarId: <resolved>, prompt: lane.agentBrief, runtime: "andromeda-agent", role: "lane", sandboxMode: "worktree", worktreePath: <prepared>, swarmRunId, laneId, waveIndex: wave.index })`.
>      - Persist the mission ID into the SwarmRun via `swarmStore.recordMissionForLane(...)`.
>      - Hand off to `runtimeRegistry.get("andromeda-agent").spawn(mission)` — this is the same path one-off missions use today. **Do not call `query()` directly.**
>    - Wait for all wave missions to reach a terminal status (`complete`, `awaiting`, `cancelled`, `blocked`) by awaiting per-mission promises that resolve from the `missionStore.onTransition` listener registered in your constructor. For swarm semantics, treat `awaiting` (SDK turn-end) as success — the model returned without crashing; the lane is done.
>    - If any mission failed (`cancelled`/`blocked` or validation gate fail): transition SwarmRun to `"failed"`, abort run.
>    - Otherwise: run validation gates per worktree via L1's `runValidationGates`. Any gate fail → `"failed"`, abort.
>    - Otherwise: sequentially `mergeLaneIntoIntegration` each lane branch. Mark wave merged via `swarmStore.markWaveMerged`. If `!opts.keepWorktrees`, `cleanupLaneWorktree` each.
> 7. After all waves: transition SwarmRun to `"succeeded"`, set `finishedAt`.
>
> `abortLane()`: cancel the lane's mission via existing mission cancellation; the wave it's in cannot succeed without it, so the swarm will fail at wave-end check.
>
> `abortRun()`: cancel all running missions in the swarm; transition SwarmRun to `"aborted"`.
>
> Update `packages/runtime/src/swarms/index.ts` (created by Lane 1) to add `export * from "./swarmStore";` and `export * from "./swarmRunner";` — additive only, do not remove or modify the existing exports.
>
> Tests in `tests/swarms/swarmRunner.test.ts`: use mock implementations of every dep. Cover: happy path 2-lane single-wave, 2-wave dependency chain (S2 forks from post-wave-1 SHA), abort propagation, validation gate failure aborts wave merge.
>
> Verification: `npm run typecheck` clean. `npm test -- swarmRunner` passes. `npm run -w @andromeda/runtime build` clean.

---

## Lane 5 — swarmIpc main-process handlers

### Scope

Wire the `SwarmRunner` to the renderer through IPC. Mirrors `apps/desktop/src/main/app/missionIpc.ts` exactly. One-line registration in the main bootstrap module.

### File boundary

Allowed:
- `apps/desktop/src/main/app/swarmIpc.ts` (new)
- `apps/desktop/src/main/main.ts` (or wherever IPC modules register today — find the file that calls `registerMissionIpc` and add a `registerSwarmIpc` call beside it). Additive only — one line.

Must not modify: `missionIpc.ts`, `missionStore.ts`, anything in renderer/.

### Dependencies

L0 (channels), L4 (SwarmRunner).

### Agent brief

> Create `apps/desktop/src/main/app/swarmIpc.ts`. Mirror the structure of `apps/desktop/src/main/app/missionIpc.ts` — same handler-registration pattern, same error-shape (`MissionIpcSuccess` / `MissionIpcFailure` analogues — define `SwarmIpcSuccess` / `SwarmIpcFailure` locally if not already exported).
>
> Export `registerSwarmIpc(deps: { swarmRunner: SwarmRunner; swarmStore: SwarmStore; missionStore: MissionStore; mainWindow: BrowserWindow })`. Inside, register handlers for each channel in `swarmIpcChannels`:
>
> - `swarm:start`: validate request payload, call `swarmRunner.start(specPath, target, options)`, return `{ swarmRunId }`. If `target.kind === "newProject"`, return `MissionIpcFailure` with message `"newProject target not implemented in V1"` rather than throwing. Emit `swarm:event` updates to the renderer as the swarm progresses (mirror missionIpc's pattern of pushing event updates to `mainWindow.webContents`).
> - `swarm:list`: `await swarmStore.list()` → return.
> - `swarm:get`: `await swarmStore.get(id)` + look up `missionStore.list({ swarmRunId: id })` → return both.
> - `swarm:abortLane`: call `swarmRunner.abortLane(...)` → ack.
> - `swarm:abortRun`: call `swarmRunner.abortRun(...)` → ack.
>
> All handlers wrap their bodies in try/catch and return `MissionIpcFailure`-shaped errors on throw.
>
> Find the existing main-process bootstrap module (likely `apps/desktop/src/main/main.ts` — search for `registerMissionIpc(` to locate it). Add ONE additive line: `registerSwarmIpc({ swarmRunner, swarmStore, missionStore, mainWindow });` immediately after the existing `registerMissionIpc` call. Construct the `swarmRunner` and `swarmStore` instances at the same dependency-wiring point where `missionStore` is constructed today.
>
> If the dependency-wiring scope makes constructing SwarmRunner awkward (e.g. circular deps with mission infra), STOP and surface the issue — do not invent a new file or move existing wiring around.
>
> Verification: `npm run typecheck` clean. `npm run -w @andromeda/desktop build` clean.

---

## Lane 6 — SwarmsTab + SwarmDetailView

### Scope

New renderer surface. SwarmsTab lists all swarm runs. SwarmDetailView shows one swarm: wave map, per-lane status (with the existing mission visibility patterns nested inside per lane). Add the tab to the existing nav.

### File boundary

Allowed:
- `apps/desktop/src/renderer/app/SwarmsTab.tsx` (new)
- `apps/desktop/src/renderer/app/SwarmDetailView.tsx` (new)
- `apps/desktop/src/renderer/app/SwarmsTab.test.tsx` (new)
- `apps/desktop/src/renderer/app/App.tsx` — additive only, add ONE entry to the existing nav/tab array. Do not modify any existing tab.

Must not modify: `MissionsTab.tsx`, `MissionDetailView.tsx`, anything in main/, anything in packages/.

### Dependencies

L0 (channel constants + payload types). Soft dep on L5 — UI can be written against channel definitions; full functionality requires L5 handlers landed.

### Agent brief

> Create `apps/desktop/src/renderer/app/SwarmsTab.tsx`. Pattern match `MissionsTab.tsx`:
>
> - On mount, call `window.api.invoke(swarmIpcChannels.list)` (or whatever the existing IPC bridge exposes — match how MissionsTab calls mission IPC). Render a list of swarm runs: spec name (from `specPath`), status, wave progress (e.g. "Wave 2 / 4"), integration branch, started-at timestamp.
> - Each row clickable → opens `SwarmDetailView` for that swarm.
> - "Start swarm" affordance at top: file picker for spec, then a target picker with two enabled options for V1 — radio: "Home base" (default) | "Project..." (opens existing project-picker; reuse the catalog selector pattern from MissionsTab's "create mission" flow). A third radio "New project" appears DISABLED with a tooltip "V2 — coming soon." On submit, build the appropriate `SwarmTarget` and call `swarm:start` IPC.
>
> Create `SwarmDetailView.tsx`:
>
> - Header: spec name, status, integration branch, base SHA (short).
> - Wave map: vertical column of waves, each wave a row of lane cards.
> - Each lane card displays: lane id, status (mapped from the lane's mission status), short most-recent message, and an "Open" button that opens the existing `MissionDetailView` for that lane's mission. **Do not duplicate MissionDetailView's logic — reuse it directly.** A lane card is just a thin wrapper that finds `mission = missions[lane.missionId]` and conditionally renders `<MissionDetailView mission={mission} />` in a modal/sheet.
> - Subscribe to `swarm:event` updates (mirror MissionsTab's mission-event subscription pattern) and re-render on change.
> - Per-lane abort button → `swarm:abortLane`. Per-swarm abort button → `swarm:abortRun`.
>
> Update `App.tsx`: add ONE entry to the existing nav/tab array for "Swarms", routing to `<SwarmsTab />`. Do not modify any other tab entry.
>
> Tests in `SwarmsTab.test.tsx`: render the list with mocked IPC, click into a detail view, verify the lane cards render and the "Open" button mounts MissionDetailView with the right mission prop. Mock `swarm:event` push and verify re-render.
>
> Verification: `npm run typecheck` clean. `npm test -- SwarmsTab` passes. `npm run -w @andromeda/desktop build` clean.

---

## Verification (end-to-end)

After all waves merge to integration branch, before merging integration to `main`:

**Stage A — typecheck + tests:** `npm run verify` clean across the monorepo.

**Stage B — build:** `npm run -w @andromeda/desktop build` clean.

**Stage C — runtime smoke:** Launch the app (`npm run dev`). Open the new Swarms tab. Click "Start swarm" and pick `docs/dev-spec-deployer-smoke-2026-04-27.md` (the existing 2-lane smoke spec). Verify:

1. SwarmRun appears in the list with status `"running"`.
2. SwarmDetailView shows Wave 0 with one lane (S1), then Wave 1 with one lane (S2).
3. Each lane's mission appears in the regular MissionsTab too with the correct `swarmRunId`/`laneId`/`waveIndex`.
4. After completion: `apps/desktop/src/renderer/app/_smoke/greeter.ts` and `_smoke/consumer.ts` exist on the integration branch; SwarmRun status is `"succeeded"`.
5. Cleanup: `git checkout main && git branch -D deployer/run-<ts> && rm -rf apps/desktop/src/renderer/app/_smoke/`.

**Stage D — galaxy visibility:** Confirm each lane's mission spawns its ship from the home planet in the galaxy view (this should work for free since lanes are missions).

V1 done when Stage C passes.

---

## Out of scope (V2 candidates)

- **Galaxy swarm-mate clustering** — visual indication that ships belong to the same swarm (shared trail color, formation hint). Per-mission ships already visualize each lane individually; clustering is a polish pass.
- **`SwarmTarget.kind === "newProject"`** — auto-create repo + git init + planet allocation as part of swarm start. Type variant is declared in V1 for forward compat; runtime + UI reject it with "not implemented" until V2.
- **Ledger-backed SwarmStore** — InMemorySwarmStore is V1; persistence is V2.
- **Cleanup of remaining `scripts/deployer/` files** — `orchestrator.ts`, `laneRunner.ts`, `laneLogger.ts`, `worktreeManager.ts`, `deploy-spec.mjs`, `deploy-spec.runner.ts` should be deleted in a follow-up commit once the SDK runtime is verified end-to-end.
- **Swarm compiler** — the upstream agent that auto-generates swarm-specs from rough prose plans (covered by `~/.claude/plans/project-andromeda-swarm-compiler.md`). Lands after the runtime ships.

## Resolved decisions (operator-reviewed 2026-04-28)

1. **MissionEventBus → extend `MissionStore.transition` with pub/sub.** Investigation: no in-process event bus exists today. Mission events flow through `RuntimeAdapter.streamEvents()` (per-worker `AsyncIterable<AndromedaEvent>`), which `missionIpc.ts` consumes to call `missionStore.transition()`. Rather than have `SwarmRunner` re-consume the same stream, extend `MissionStore` with a transition pub/sub (`onTransition(listener: (mission: Mission, prev: MissionStatus) => void): () => void`). `InMemoryMissionStore.transition` emits to all listeners after a successful transition. SwarmRunner subscribes once, filters by `swarmRunId`. **This extension is owned by Lane 4** (added to its file boundary; see L4's section). Tiny change (~10 LOC + 2 tests).

2. **`targetStarId` for swarm-spawned missions: three modes, V1 ships two.** The `SwarmStartRequestPayload` gains a `target` field shaped as a discriminated union:
   - `{ kind: "home" }` (V1 default, no UI choice required)
   - `{ kind: "project"; starId: string }` (V1, user picks an existing project at swarm-start time)
   - `{ kind: "newProject"; name: string; repoLocation: string }` (V2 — auto-creates repo, initializes git, allocates a planet, then runs the swarm against it. Out of scope for V1 to keep this spec shippable. Add the type variant in L0 so the contract is forward-compatible; L5/L6 reject "newProject" with "not implemented" until V2 lands.)

3. **Validation gates per-lane.** Confirmed. `runValidationGates(worktreePath)` runs after the lane's mission terminates but before that wave's merge step. CLI behavior preserved.

4. **Lane abort semantic locked.** When user clicks "abort lane X" mid-swarm: cancel only X's mission. Sibling lanes in the same wave keep running to completion (their worktrees are preserved for inspection). The wave inevitably fails to merge since not every lane succeeded. Same behavior as CLI failure path. The "abort run" button on the swarm itself cancels every running mission in the swarm and transitions SwarmRun → `"aborted"`.
