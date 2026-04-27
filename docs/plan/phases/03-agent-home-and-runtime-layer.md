Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 3: Agent Home And Runtime Layer

## Objective

Stand up the runtime adapter contract, four concrete adapters (Codex CLI, Claude Code CLI, OpenAI API, Anthropic API), the mission lifecycle, sandbox + worktree isolation, safety gates, audit log, and the visual representation of running missions over the galaxy.

## Numbered Steps

49. Define runtime adapter contract.
50. Implement Codex CLI detection and health checks.
51. Implement Claude Code CLI detection and health checks.
52. Implement OpenAI API runtime adapter.
53. Implement Anthropic API runtime adapter.
54. Add runtime capability registry.
55. Add policy-gated spawn flow.
56. Add WorkerUnit model and renderer representation.
57. Add mission creation UI anchored to selected project stars.
58. Add native worktree mission mode.
59. Add sandbox policy model with allowed paths and denied commands.
60. Add stdout/stderr/event streaming.
61. Add stop, rerun, pause, interject, and attach-log controls.
62. Add mission route visualization from Agent Home to project star.
63. Add role presets: scout, builder, reviewer, tester, scribe, architect.
64. Add mission templates.
65. Add audit log for every agent action.
66. Add approval gates for destructive, network, credential, and cross-project actions.

## Acceptance Criteria

Spawn Codex/Claude/API workers onto selected stars and watch mission state update live. Audit log persists across restart.

## Package ownership

`packages/runtime` owns:
- `adapters/runtimeAdapter.ts` — `RuntimeAdapter` interface (already in `packages/shared/src/domain/types.ts`); concrete adapter base class.
- `adapters/codexCliAdapter.ts` — Codex CLI process spawn, JSON event stream parsing, capability report.
- `adapters/claudeCliAdapter.ts` — Claude Code CLI spawn (`claude --print --output-format=stream-json`).
- `adapters/openaiApiAdapter.ts` — OpenAI Responses API streaming via `fetch`.
- `adapters/anthropicApiAdapter.ts` — Anthropic Messages API streaming via `fetch`.
- `adapters/registry.ts` — capability lookup + adapter factory.
- `missions/missionStore.ts` — in-memory store keyed by mission id.
- `missions/missionLifecycle.ts` — start → run → stop → review state machine.
- `missions/worktreeManager.ts` — `git worktree add/remove` orchestration.
- `missions/sandbox.ts` — allowed paths, denied commands, network policy.
- `safety/safetyGate.ts` — approval prompt routing.
- `audit/inMemoryAuditLog.ts` + `audit/ledgerAuditLog.ts` — per-mission audit trail.
- `routePlanner.ts` — agent-home → star route geometry from `Mission` + `ProjectStar`.

## Runtime adapter contract

```ts
interface RuntimeAdapter {
  detect(): Promise<RuntimeDetectionReport>;
  describeCapabilities(): RuntimeCapabilities;
  spawn(input: RuntimeSpawnInput): Promise<RuntimeSession>;
  send(session: RuntimeSession, prompt: string): Promise<void>;
  stop(session: RuntimeSession, reason: RuntimeStopReason): Promise<void>;
  collectArtifacts(session: RuntimeSession): Promise<RuntimeArtifactSet>;
  estimateCost(input: RuntimeSpawnInput): Promise<RuntimeCostEstimate>;
}

interface RuntimeSession {
  readonly sessionId: string;
  readonly events: AsyncIterable<RuntimeEvent>;
}
```

Each adapter normalizes its native events into `RuntimeEvent` (`message`, `tool-use`, `tool-result`, `cost`, `error`, `done`).

## Mission lifecycle

`MissionLifecycle.start(input)`:
1. Resolve `RuntimeAdapter` from registry by `runtimeIdentity`.
2. Run safety policy check via `SafetyGate` — gate on destructive/network/credential triggers.
3. If `mode === "worktree"`, `WorktreeManager.create` (git worktree at `appdata/missions/<missionId>`).
4. Build `RuntimeSpawnInput` with sandbox + initial prompt.
5. `adapter.spawn` → `RuntimeSession`.
6. Pipe `session.events` into the audit log + mission store + IPC stream.
7. Lifecycle transitions: `pending → running → (paused | cancelled | completed | errored) → reviewing`.

`stop`, `pause`, `interject`, `rerun` operate against the active session. Worktree cleanup happens on `before-quit` or explicit `stop(reason="user")`.

## Audit log

Two implementations:
- `InMemoryAuditLog` — for unit tests and the renderer-facing live view.
- `LedgerAuditLog` — sql.js-backed `audit_log` table; persists across restarts. Each entry: `(missionId, timestamp, kind, actor, target, reason, payload)`.

Approval gates emit `approval-requested`, `approval-granted`, `approval-denied` audit kinds.

## Renderer representation

`packages/renderer` exposes the `RouteOverlay` and `WorkerOverlay` interfaces that Phase 2 declared. Phase 3 fills them: route geometry interpolates a curve from agent-home to the project star; worker glyph uses `runtimeIdentity.{codexCli,claudeCli,apiWorker}` tokens.
