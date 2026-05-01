# Initial Workflow Schemata

Status: current working-tree schematic, researched from the boot-registered
`ExecutionRun` path.

This document maps the workflow that is currently wired through the desktop app:
operations UI, preload, main-process IPC, execution run state, worktrees,
runtime sessions, Claude SDK streaming, audit/live event projection, and project
observatory views.

Zoomable prototype view: [Workflow Atlas prototype](workflow-atlas.html).
Production atlas path: `apps/workflow-atlas`, generated from
`docs/workflows/<workflow-id>` bundles with `atlas build-index`.

Legacy `Mission` and `FleetRun` code still exists for persistence, recovery,
and backfill. In the current boot wiring, `MissionIpc` and `FleetIpc` are not
registered as production command surfaces; `ExecutionRunIpc` and
`ExecutionActivityIpc` are the active workflow IPC surfaces.

## Source Anchors

- Boot composition: `apps/desktop/src/main/index.ts`
- Renderer entry: `apps/desktop/src/renderer/app/App.tsx`
- Operations shell: `apps/desktop/src/renderer/app/OperationsWorkspace.tsx`
- Execution UI: `apps/desktop/src/renderer/app/ExecutionRunsWorkspace.tsx`
- Fleet planner UI: `apps/desktop/src/renderer/app/FleetOrchestrator.tsx`
- Project observatory: `apps/desktop/src/renderer/app/ProjectViewHost.tsx`
- Preload API: `apps/desktop/src/preload/index.ts`
- Execution IPC: `apps/desktop/src/main/app/executionRunIpc.ts`
- Activity IPC: `apps/desktop/src/main/app/executionActivityIpc.ts`
- Execution domain: `packages/runtime/src/runs/`
- Fleet compiler/parser: `packages/runtime/src/fleets/`
- Runtime adapter: `packages/runtime/src/runtime/adapters/andromedaAgentAdapter.ts`
- Shared IPC/types: `packages/shared/src/ipc/executionRunChannels.ts`,
  `packages/shared/src/domain/types.ts`
- Memory compaction template: `packages/memory/src/compaction.ts`

## Workflow Map

```mermaid
flowchart TD
  subgraph R["Renderer"]
    A["App.tsx"]
    B["OperationsWorkspace"]
    C["ExecutionRunsWorkspace"]
    D["FleetOrchestrator"]
    V["ProjectViewHost"]
    T["Session transcript and Files pane"]
  end

  subgraph P["Preload"]
    P1["window.andromeda.executionRun"]
    P2["window.andromeda.executionActivity"]
    PE["EXECUTION_RUN_EVENT_CHANNEL listener"]
  end

  subgraph M["Main process IPC"]
    I1["ExecutionRunIpc"]
    I2["ExecutionActivityIpc"]
    BC["broadcast execution run events"]
  end

  subgraph Dm["Execution domain"]
    S["ExecutionRunService"]
    ST["SqlJsExecutionRunStore"]
    PL["ExecutionRunPlanner"]
    LM["LegacyExecutionRunMigrator"]
  end

  subgraph W["Worktree and project state"]
    WM["FilesystemWorktreeManager"]
    CR["CatalogRepository / ProjectScanner"]
  end

  subgraph Rt["Runtime session"]
    DR["ExecutionSessionDriver"]
    RP["RuntimeRegistryExecutionNodeSessionPort"]
    RR["InMemoryRuntimeRegistry"]
    AA["AndromedaAgentAdapter"]
    SDK["Claude Agent SDK session"]
  end

  subgraph E["Events and projections"]
    AS["AgentSessionService"]
    AL["LedgerMissionAuditLog"]
    UR["Usage recorder"]
    AP["executionActivity projection"]
  end

  A --> B --> C
  C -->|"single run draft: title + target + prompt"| P1
  C -->|"fleet mode"| D
  D -->|"compileFleetPlan(prose)"| P1
  D -->|"parseFleetPlan(specMarkdown)"| P1
  D -->|"createFleetRunFromPlan(plan)"| P1
  C -->|"start/followUp/complete/abort/merge/discard/inspect"| P1
  C -->|"open project visuals"| V
  V -->|"getProjectActivity(projectId)"| P2
  P1 --> I1
  P2 --> I2
  I1 -->|"create commands"| PL
  PL --> S
  I1 --> S
  S --> ST
  I1 -->|"ensure worktree on start"| WM
  I1 -->|"new project target"| CR
  I1 -->|"live node command"| DR
  DR -->|"adapt node input"| RP -->|"resolve runtime"| RR -->|"create adapter session"| AA -->|"open SDK stream"| SDK
  SDK -->|"SDKMessage stream"| AA
  AA -->|"AndromedaEvent stream"| DR
  DR -->|"record session events"| AS
  DR -->|"onSessionEvent"| BC --> PE --> T
  AS --> AL
  AA -->|"record usage"| UR
  I1 -->|"state events"| BC
  I2 --> S --> AP --> V
  ST -.->|"boot backfill inputs"| LM
```

### Primary Paths

1. Single run creation:
   `ExecutionRunsWorkspace` builds `ExecutionRunCreateSingleRunRequestPayload`,
   trims the raw prompt, and calls `executionRun.createSingleRun`.

2. Fleet creation:
   `FleetOrchestrator` sends prose to `compileFleetPlan`, receives a generated
   fleet spec and lane preview, optionally reparses edited spec markdown, then
   calls `createFleetRunFromPlan`.

3. Node start:
   `ExecutionRunIpc.handleStartNode` ensures a worktree, delegates to
   `ExecutionSessionDriver.startNode`, and broadcasts run/node changes.

4. Live session:
   `ExecutionSessionDriver` converts durable node state into a runtime session
   through `RuntimeRegistryExecutionNodeSessionPort`. That port adapts the
   `ExecutionRunNode` into a Mission-shaped object consumed by
   `AndromedaAgentAdapter`.

5. Event projection:
   SDK stream messages become `AndromedaEvent` records. They flow into audit via
   `AgentSessionService` and into the renderer through
   `node.sessionEvent`.

6. Project observatory:
   `ProjectViewHost` polls `executionActivity.getProjectActivity`, which builds
   project activity from `ExecutionRunService` state.

## Schemas

The shapes below are compact; they show the workflow contract, not every import
or helper type.

### Execution Records

```ts
type ExecutionRunKind = "single" | "fleet";

type ExecutionRunStatus =
  | "draft"
  | "running"
  | "awaiting"
  | "blocked"
  | "succeeded"
  | "failed"
  | "aborted"
  | "cancelled";

interface ExecutionRunTopology {
  kind: ExecutionRunKind;
  rootNodeIds: string[];
  waves: ExecutionWave[];
}

interface ExecutionWave {
  index: number;
  nodeIds: string[];
  dependsOnWaveIndexes: number[];
}

interface ExecutionRun {
  id: string;
  kind: ExecutionRunKind;
  status: ExecutionRunStatus;
  title: string;
  target: FleetTarget;
  topology: ExecutionRunTopology;
  legacyMissionId?: string;
  legacyFleetRunId?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}
```

```ts
type ExecutionNodeKind = "mission" | "fleet-lane";

type ExecutionNodeStatus =
  | "draft"
  | "planned"
  | "running"
  | "awaiting"
  | "reviewing"
  | "blocked"
  | "succeeded"
  | "failed"
  | "aborted"
  | "cancelled";

interface ExecutionRunNode {
  id: string;
  executionRunId: string;
  kind: ExecutionNodeKind;
  status: ExecutionNodeStatus;
  targetStarId: string;
  prompt: string;
  runtime: "andromeda-agent";
  role: WorkerRole;
  modelSelection: ModelSelection;
  sandboxMode: "read-only" | "workspace-write" | "danger-full-access";
  worktreePath: string | null;
  waveIndex: number | null;
  laneId: string | null;
  dependsOnNodeIds: string[];
  legacyMissionId?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}
```

Persisted storage mirrors this split:

- `execution_runs` stores run-level status, title, target JSON, topology JSON,
  and legacy ids.
- `execution_run_nodes` stores node status, target, prompt, runtime, role,
  sandbox, worktree path, wave/lane metadata, dependencies, and legacy mission id.
- `execution_node_model_assignments` stores model selection JSON for each node.

### Command Payloads

```ts
interface ExecutionRunCreateSingleRunRequestPayload {
  title: string;
  target: FleetTarget;
  targetStarId?: string;
  prompt: string;
  nodeId?: string;
  runtime?: "andromeda-agent";
  role?: WorkerRole;
  modelSelection?: ModelSelection;
  sandboxMode?: ExecutionRunNode["sandboxMode"];
  worktreePath?: string | null;
}
```

```ts
interface ExecutionRunFleetCompileRequestPayload {
  prose: string;
  model?: string;
}

type ExecutionRunFleetCompileResponsePayload =
  | {
      ok: true;
      specMarkdown: string;
      specPath: string;
      lanesPreview: ExecutionRunFleetCompileLanePreview[];
      promptVersion: string;
    }
  | {
      ok: false;
      error: string;
      specMarkdown: string;
      parseErrorLine?: number;
      promptVersion: string;
    };
```

```ts
interface ExecutionRunCreateFleetRunFromPlanRequestPayload {
  title: string;
  target: FleetTarget;
  targetStarId?: string;
  plan: {
    specPath: string;
    lanes: ExecutionRunFleetLaneRequestPayload[];
    waves: { index: number; laneIds: string[] }[];
  };
}

interface ExecutionRunFleetLaneRequestPayload {
  id: string;
  title: string;
  dependsOn: string[];
  softDeps: string[];
  ownedPaths: string[];
  agentBrief: string;
  rawScope: string;
  sourceLine: number;
  maxTurns?: number;
  modelSelection?: ModelSelection;
}
```

```ts
interface ExecutionRunNodeCommandRequestPayload {
  executionRunId: string;
  executionNodeId: string;
}

interface ExecutionRunFollowUpNodeRequestPayload
  extends ExecutionRunNodeCommandRequestPayload {
  prompt: string;
}
```

### Events And Audit Correlation

```ts
type ExecutionRunEventPayload =
  | {
      type: "run.changed";
      executionRunId: string;
      run: ExecutionRun;
      previousStatus?: ExecutionRunStatus;
    }
  | {
      type: "node.changed";
      executionRunId: string;
      executionNodeId: string;
      run: ExecutionRun;
      node: ExecutionRunNode;
      previousStatus?: ExecutionNodeStatus;
    }
  | {
      type: "node.sessionEvent";
      executionRunId: string;
      executionNodeId: string;
      workerId: string;
      event: AndromedaEvent;
    };
```

```ts
interface TelemetryCorrelation {
  traceId: string;
  executionRunId?: string;
  executionNodeId?: string;
  sourceEventId?: string;
  parentEventId?: string;
  fleetRunId?: string;
  laneId?: string;
  waveIndex?: number;
  actionKind?: string;
}
```

Runtime event payloads currently include:

- `review / assistant-turn`: assistant text and tool call summaries.
- `review / assistant-delta`: live text deltas from SDK stream events.
- `review / tool-input-delta`: partial tool input JSON from SDK stream events.
- `telemetry / turn-end`: result metadata, usage, cost, model metadata, and the
  `__andromedaTurnEnd` marker.
- `telemetry / session-closed`: explicit stop marker with
  `__andromedaSessionClosed`.
- `telemetry / tool-progress`, `telemetry / auth-status`, `telemetry / system`.
- `blocker / turn-end-error` or `blocker / pump-error`.
- `spawn / worktree-committed`: turn auto-commit sha and file paths.

### Worktree Summary

```ts
interface ExecutionRunSummarizeWorktreeDiffResponsePayload {
  executionRunId: string;
  executionNodeId: string;
  worktreeKey: string;
  legacyMissionId?: string;
  projectRepoPath: string;
  projectBranch: string;
  missionBranch: string;
  baseCommitSha: string;
  headCommitSha: string;
  insertions: number;
  deletions: number;
  changedFiles: MissionDiffSummaryFile[];
  pendingWorktreeFiles: MissionDiffSummaryFile[];
  projectHasUncommittedChanges: boolean;
  worktreeHasUncommittedChanges: boolean;
}
```

Known caveat from review: the Files pane polling path should guard async
`summarizeWorktreeDiff` responses by selected `{ executionRunId,
executionNodeId }` so an old scan cannot render under a newly selected node.
This caveat does not change the schema.

## Prompt Structures

### 1. Single Run Prompt

Live-wired. The user types the prompt in `ExecutionRunsWorkspace`; the renderer
trims it before `createSingleRun`.

```text
<user-authored prompt>
```

Flow:

```text
ExecutionRunsWorkspace
  -> buildCreateSingleExecutionRunPayload()
  -> executionRun.createSingleRun({ title, target, targetStarId?, prompt })
  -> buildSingleExecutionRunCommand()
  -> ExecutionRunNode.prompt
  -> executionNodeToMission(...).prompt
  -> AndromedaAgentAdapter.startPump(initialPrompt)
  -> SDKSession.send(initialPrompt)
```

There is no additional system prompt added by Andromeda on the single-run live
path. The Claude Agent SDK session is configured through model, cwd, tools, and
permission options.

### 2. Fleet Compiler Prompt

Live-wired for fleet planning. `FleetCompiler.compile()` calls the Claude SDK
single-shot `query()` with:

```ts
query({
  prompt: input.prose,
  options: {
    cwd: repoRoot,
    systemPrompt: FLEET_COMPILER_SYSTEM_PROMPT,
    permissionMode: "default",
    allowedTools: [],
    settingSources: [],
    maxTurns: 1,
    model?: input.model
  }
})
```

Pinned prompt id:

```text
FLEET_COMPILER_PROMPT_VERSION = "v2-2026-04-28"
```

The compiler system prompt requires output as fenced markdown containing a
fleet-spec. It prohibits narration outside the spec and asks for open questions
only inside an `## Open questions for operator` section.

### 3. Required Fleet-Spec Lane Block

Live-wired as parser input. Each parsed lane becomes a fleet-lane node.

```markdown
## Lane <ID> - <human title>

### Scope

<One paragraph describing what this lane accomplishes.>

### File boundary

Allowed:
- `path/to/file.ts`
- `path/to/dir/`

Must not modify: <terse list, or "anything else.">

### Dependencies

None.

### Agent brief

> <Paste-ready prompt for the agent that will execute this lane.>
> <Every non-empty line is blockquoted.>
```

Parser constraints:

- Lane heading must match `## Lane <alphanumeric ID> - <title>` or an accepted
  dash variant.
- `### File boundary` must include at least one backtick-wrapped Allowed path.
- Hard dependency text must say `Hard dep(s) on Lane <ID>`.
- Soft dependency text must say `Soft dep(s) on Lane <ID>`.
- `### Agent brief` must be a blockquote.
- Lane ids must be unique, hard deps must resolve, owned paths must not overlap,
  and the hard-dep graph must be acyclic.

### 4. Generated Fleet Lane Runtime Prompt

Live-wired. `buildDefaultFleetLanePrompt()` wraps parsed lane data before it is
stored as `ExecutionRunNode.prompt`.

```text
You are executing <lane.title> as lane <lane.id> in a fleet ExecutionRun.

## Lane topology
- Wave: <wave.index>
- Hard dependencies: <`laneId`, ... OR (none)>
- Soft dependencies: <`laneId`, ... OR (none)>

## Owned paths
- `<ownedPath>`

## Scope

<lane.rawScope, if present>

## Agent brief

<lane.agentBrief>
```

This generated prompt is what the live runtime session receives for each fleet
lane node.

### 5. Follow-Up Prompt

Live-wired. The renderer and `ExecutionSessionDriver` both trim and reject empty
follow-ups.

```text
<user-authored follow-up prompt>
```

Flow:

```text
ExecutionRunsWorkspace follow-up form
  -> executionRun.followUpNode({ executionRunId, executionNodeId, prompt })
  -> ExecutionSessionDriver.followUpNode()
  -> RuntimeRegistryExecutionNodeSessionPort.followUp()
  -> RuntimeAdapter.sendPrompt(workerId, prompt)
  -> SDKSession.send(prompt)
```

The follow-up reuses the same SDK session and wakes the adapter pump if it is
parked between turns.

### 6. Compaction Prompt Template

Template exists, not live-wired into the execution-run SDK path. The current
`DefaultCompactor` is deterministic and local; it does not call a provider.

```text
system:
You are Andromeda's compaction summarizer. Preserve mission intent, open
questions, and unresolved blockers. Drop resolved scaffolding chatter.

user:
Mission: {{missionId}}
Policy: {{policyId}}
Source nodes:
{{nodes}}

Produce a compact, faithful summary under {{tokenBudget}} tokens.
```

## Status And Side Effects

### Run And Node Transitions

Run transitions:

```text
draft -> running | cancelled
running -> awaiting | blocked | succeeded | failed | aborted | cancelled
awaiting -> running | succeeded | failed | aborted | cancelled
blocked -> running | failed | aborted | cancelled
terminal -> no outgoing transitions
```

Node transitions:

```text
draft -> planned | cancelled
planned -> running | blocked | cancelled
running -> awaiting | reviewing | blocked | succeeded | failed | aborted | cancelled
awaiting -> running | succeeded | failed | aborted | cancelled
reviewing -> running | succeeded | failed | blocked | aborted | cancelled
blocked -> running | failed | aborted | cancelled
terminal -> no outgoing transitions
```

Session status mapping:

- SDK turn end without blocker moves a running node to `awaiting`.
- Explicit complete maps node status to `succeeded`.
- Stream failure or blocker moves node status to `blocked`.
- Abort maps active nodes to `aborted`; draft/planned nodes become `cancelled`.
- Run status is reconciled from node statuses.

### Worktree Lifecycle

- `startNode` calls `ensureNodeWorktree()` when the node lacks a worktree path.
- Worktree identity is `legacyMissionId` when present, otherwise
  `executionRunNodeWorktreeKey(executionRunId, nodeId)`.
- Allocation writes `node.worktreePath` through `ExecutionRunService`.
- `summarizeWorktreeDiff` reads branch diff and pending worktree files.
- `mergeWorktree` merges the worktree branch into the project, completes the
  node, broadcasts state, and writes audit.
- `discardWorktree` removes the worktree/branch and aborts or cancels the node.

### Turn Auto-Commit

At successful SDK turn end, `AndromedaAgentAdapter` calls `commitTurn()` against
the node worktree. If files changed, it emits a `spawn` event with:

```ts
{
  subkind: "worktree-committed",
  sha: string,
  shortSha: string,
  fileCount: number,
  filePaths: string[]
}
```

Commit failures emit a blocker event but do not crash the session.

### Usage Recording

The runtime adapter records:

- SDK result usage on successful result messages.
- Assistant tool-call usage when assistant messages contain tool calls.

Usage is stored through `createSdkUsageRecorder(usageStore)` and later queried
through usage IPC/rollups.

### Audit And Live Session Projection

- `ExecutionSessionDriver` wraps the runtime event stream and invokes
  `onSessionEvent` before audit consumption.
- Main broadcasts `node.sessionEvent` on `EXECUTION_RUN_EVENT_CHANNEL`.
- The renderer appends bounded live events and builds transcript rows.
- `AgentSessionService` writes audit entries with execution run/node
  correlation into `LedgerMissionAuditLog`.
- `inspectAudit` reads the ledger and filters by execution run, node, and legacy
  migration ids.

### Project Observatory Projection

- `ProjectViewHost` polls `executionActivity.getProjectActivity(projectId)`.
- `ExecutionActivityIpc` loads all execution runs and nodes through
  `ExecutionRunService`.
- `buildProjectExecutionActivity()` groups runs by project and computes signal,
  active/blocked/awaiting/reviewing/terminal counts, and model breakdown.
- The galaxy-scoped project viewport builds active mission descriptors from
  active execution nodes.

## Compatibility Context

The legacy domain remains present but is not the production command path in the
current boot wiring:

- `MissionStore` and `FleetStore` are instantiated for crash recovery, retention,
  and legacy backfill.
- `LegacyExecutionRunMigrator` mirrors legacy mission/fleet records into
  execution runs.
- `MissionIpc` contains delegation seams to `ExecutionSessionDriver`, but it is
  not registered by `main/index.ts` in the current working tree.
- `FleetIpc` contains compile/parse/start handlers, but it is not registered by
  `main/index.ts` in the current working tree.

Treat `ExecutionRun` as the durable execution aggregate for new schemata and
operator workflows.
