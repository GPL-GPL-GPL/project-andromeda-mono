import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  ExecutionRun,
  ExecutionRunNode,
  MissionAuditEntry
} from "@andromeda/shared/domain/types";
import { executionRunIpcChannels } from "@andromeda/shared/ipc/executionRunChannels";

import {
  abortExecutionRun,
  applyExecutionRunEventToDetail,
  applyExecutionRunEventToRuns,
  buildCreateSingleExecutionRunPayload,
  createSingleExecutionRun,
  ExecutionRunDetailPanel,
  ExecutionRunsWorkspace,
  followUpExecutionRunNode,
  isNotGitRepoError,
  loadExecutionRunWorkspaceSnapshot,
  resolveExecutionRunControlState,
  resolveExecutionNodeControlState,
  type ExecutionRunWorkspaceApi
} from "./ExecutionRunsWorkspace";

function makeRun(overrides: Partial<ExecutionRun> = {}): ExecutionRun {
  return {
    id: "run-1",
    kind: "single",
    status: "running",
    title: "Patch renderer audit view",
    target: { kind: "project", starId: "project-1" },
    topology: {
      kind: "single",
      rootNodeIds: ["node-1"],
      waves: [{ index: 0, nodeIds: ["node-1"], dependsOnWaveIndexes: [] }]
    },
    createdAt: "2026-04-28T10:00:00.000Z",
    updatedAt: "2026-04-28T10:05:00.000Z",
    ...overrides
  };
}

function makeNode(overrides: Partial<ExecutionRunNode> = {}): ExecutionRunNode {
  return {
    id: "node-1",
    executionRunId: "run-1",
    kind: "mission",
    status: "running",
    targetStarId: "project-1",
    prompt: "Build the UI",
    runtime: "andromeda-agent",
    role: "implementer",
    modelSelection: DEFAULT_MODEL_SELECTION,
    sandboxMode: "workspace-write",
    worktreePath: "C:/work/project-one/.andromeda/node-1",
    waveIndex: 0,
    laneId: "lane-a",
    dependsOnNodeIds: [],
    createdAt: "2026-04-28T10:01:00.000Z",
    updatedAt: "2026-04-28T10:04:00.000Z",
    ...overrides
  };
}

function makeAuditEntry(overrides: Partial<MissionAuditEntry> = {}): MissionAuditEntry {
  return {
    id: "audit-1",
    kind: "telemetry",
    occurredAt: "2026-04-28T10:04:30.000Z",
    projectId: "project-1",
    missionId: "mission-1",
    workerId: "worker-1",
    correlation: {
      traceId: "trace-1",
      executionRunId: "run-1",
      executionNodeId: "node-1"
    },
    payload: { message: "Rendered the node detail panel" },
    actor: { kind: "worker", id: "worker-1" },
    actionKind: "runtime.telemetry",
    ...overrides
  };
}

function makeExecutionRunApi(
  overrides: Partial<ExecutionRunWorkspaceApi> = {}
): ExecutionRunWorkspaceApi {
  const run = makeRun();
  const node = makeNode();
  return {
    listRuns: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.listRuns,
      data: { runs: [run] }
    })),
    getRun: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.getRun,
      data: { run, nodes: [node] }
    })),
    inspectAudit: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.inspectAudit,
      data: { entries: [makeAuditEntry()] }
    })),
    createSingleRun: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.createSingleRun,
      data: { run, nodes: [node] }
    })),
    previewGitInit: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.previewGitInit,
      data: {
        projectId: "project-1",
        absolutePath: "C:/work/project-one",
        suggestedGitignore: "node_modules/\n",
        filesToCommit: [],
        totalBytes: 0,
        truncated: false
      }
    })),
    initializeGit: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.initializeGit,
      data: {
        projectId: "project-1",
        absolutePath: "C:/work/project-one",
        initialCommitSha: "initial-sha"
      }
    })),
    startNode: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.startNode,
      data: { run, node: { ...node, status: "running" as const } }
    })),
    followUpNode: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.followUpNode,
      data: { run, node: { ...node, status: "running" as const } }
    })),
    completeNode: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.completeNode,
      data: { run: { ...run, status: "succeeded" as const }, node: { ...node, status: "succeeded" as const } }
    })),
    abortNode: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.abortNode,
      data: { run, node: { ...node, status: "aborted" as const } }
    })),
    abortRun: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.abortRun,
      data: { run: { ...run, status: "aborted" as const }, abortedNodeIds: [node.id] }
    })),
    revealWorktree: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.revealWorktree,
      data: { executionRunId: run.id, executionNodeId: node.id, revealedPath: node.worktreePath ?? "" }
    })),
    summarizeWorktreeDiff: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.summarizeWorktreeDiff,
      data: {
        executionRunId: run.id,
        executionNodeId: node.id,
        worktreeKey: "execution-run-run-1--node-node-1",
        projectRepoPath: "C:/work/project-one",
        projectBranch: "main",
        missionBranch: "andromeda/mission/execution-run-run-1--node-node-1",
        baseCommitSha: "base-sha",
        headCommitSha: "head-sha",
        insertions: 10,
        deletions: 1,
        changedFiles: [{ path: "src/app.ts", change: "modified" as const }],
        pendingWorktreeFiles: [{ path: "1.txt", change: "added" as const }],
        projectHasUncommittedChanges: false,
        worktreeHasUncommittedChanges: true
      }
    })),
    mergeWorktree: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.mergeWorktree,
      data: {
        executionRunId: run.id,
        executionNodeId: node.id,
        worktreeKey: "execution-run-run-1--node-node-1",
        projectRepoPath: "C:/work/project-one",
        projectBranch: "main",
        missionBranch: "andromeda/mission/execution-run-run-1--node-node-1",
        mergedCommitSha: "merge-sha",
        removedWorktree: true
      }
    })),
    discardWorktree: vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.discardWorktree,
      data: {
        executionRunId: run.id,
        executionNodeId: node.id,
        worktreeKey: "execution-run-run-1--node-node-1",
        projectRepoPath: "C:/work/project-one",
        missionBranch: "andromeda/mission/execution-run-run-1--node-node-1",
        removedWorktree: true,
        removedBranch: true
      }
    })),
    onEvent: vi.fn(() => vi.fn()),
    ...overrides
  };
}

function findButtonTag(markup: string, action: string): string {
  const match = markup.match(new RegExp(`<button[^>]*data-action="${action}"[^>]*>`, "u"));
  if (match === null) {
    throw new Error(`No button tag found for ${action}.`);
  }
  return match[0];
}

function findInputTag(markup: string, input: string): string {
  const match = markup.match(new RegExp(`<input[^>]*data-input="${input}"[^>]*>`, "u"));
  if (match === null) {
    throw new Error(`No input tag found for ${input}.`);
  }
  return match[0];
}

function renderDetailPanel(options: {
  readonly run?: ExecutionRun;
  readonly node?: ExecutionRunNode;
  readonly followUpPrompt?: string;
  readonly apiAvailable?: boolean;
  readonly loading?: boolean;
  readonly sessionTranscriptEntries?: Parameters<
    typeof ExecutionRunDetailPanel
  >[0]["sessionTranscriptEntries"];
  readonly worktreeSummary?: Parameters<typeof ExecutionRunDetailPanel>[0]["worktreeSummary"];
} = {}): string {
  const run = options.run ?? makeRun();
  const node = options.node ?? makeNode();
  return renderToStaticMarkup(
    <ExecutionRunDetailPanel
      selectedRunId={run.id}
      detail={{ run, nodes: [node] }}
      apiAvailable={options.apiAvailable ?? true}
      auditEntries={[makeAuditEntry()]}
      sessionTranscriptEntries={options.sessionTranscriptEntries ?? []}
      worktreeSummary={options.worktreeSummary ?? { kind: "idle" }}
      selectedNode={node}
      selectedNodeId={node.id}
      loading={options.loading ?? false}
      nodeCommandInFlight={null}
      runCommandInFlight={null}
      auditRefreshing={false}
      followUpPrompt={options.followUpPrompt ?? ""}
      onSelectNode={vi.fn()}
      onFollowUpPromptChange={vi.fn()}
      onRefreshRun={vi.fn()}
      onStartSelectedNode={vi.fn()}
      onCompleteSelectedNode={vi.fn()}
      onAbortSelectedNode={vi.fn()}
      onRevealSelectedNodeWorktree={vi.fn()}
      onMergeSelectedNodeWorktree={vi.fn()}
      onDiscardSelectedNodeWorktree={vi.fn()}
      onFollowUpSelectedNode={vi.fn()}
      onAbortSelectedRun={vi.fn()}
      onRefreshAudit={vi.fn()}
      onRefreshSelectedNodeWorktreeSummary={vi.fn()}
      onOpenProjectObservatory={vi.fn()}
      onCloseTelemetry={vi.fn()}
    />
  );
}

describe("ExecutionRunsWorkspace", () => {
  beforeEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("loads the run list without opening telemetry by default", async () => {
    const run = makeRun();
    const node = makeNode();
    const audit = makeAuditEntry();
    const listRuns = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.listRuns,
      data: { runs: [run] }
    }));
    const getRun = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.getRun,
      data: { run, nodes: [node] }
    }));
    const inspectAudit = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.inspectAudit,
      data: { entries: [audit] }
    }));
    const api = makeExecutionRunApi({ listRuns, getRun, inspectAudit });

    const snapshot = await loadExecutionRunWorkspaceSnapshot(api, { auditLimit: 2 });

    expect(listRuns).toHaveBeenCalledWith({});
    expect(getRun).not.toHaveBeenCalled();
    expect(inspectAudit).not.toHaveBeenCalled();
    expect(snapshot.selectedRunId).toBeNull();
    expect(snapshot.detail).toBeNull();
    expect(snapshot.auditEntries).toEqual([]);
  });

  it("loads detail and audit entries when mission telemetry is requested", async () => {
    const run = makeRun();
    const node = makeNode();
    const audit = makeAuditEntry();
    const listRuns = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.listRuns,
      data: { runs: [run] }
    }));
    const getRun = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.getRun,
      data: { run, nodes: [node] }
    }));
    const inspectAudit = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.inspectAudit,
      data: { entries: [audit] }
    }));
    const api = makeExecutionRunApi({ listRuns, getRun, inspectAudit });

    const snapshot = await loadExecutionRunWorkspaceSnapshot(api, {
      executionRunId: "run-1",
      auditLimit: 2
    });

    expect(getRun).toHaveBeenCalledWith({ executionRunId: "run-1" });
    expect(inspectAudit).toHaveBeenCalledWith({ executionRunId: "run-1", limit: 2 });
    expect(snapshot.detail?.nodes).toEqual([node]);
    expect(snapshot.auditEntries).toEqual([audit]);
  });

  it("renders an unavailable panel when executionRun is missing", () => {
    const html = renderToStaticMarkup(<ExecutionRunsWorkspace />);

    expect(html).toContain("andromeda-execution-runs-workspace");
    expect(html).toContain("Execution run API unavailable");
    expect(html).toContain("window.andromeda.executionRun");
  });

  it("renders a compact run list, node detail, and audit stream from an initial snapshot", () => {
    const selected = makeRun();
    const older = makeRun({
      id: "run-2",
      status: "succeeded",
      title: "Completed fleet migration",
      updatedAt: "2026-04-28T09:00:00.000Z"
    });
    const html = renderToStaticMarkup(
      <ExecutionRunsWorkspace
        initialRuns={[older, selected]}
        initialSelectedRunId="run-1"
        initialDetail={{ run: selected, nodes: [makeNode()] }}
        initialAuditEntries={[makeAuditEntry()]}
      />
    );

    expect(html).toContain("data-execution-run-id=\"run-1\"");
    expect(html).toContain("data-active=\"true\"");
    expect(html).toContain("Patch renderer audit view");
    expect(html).toContain("Completed fleet migration");
    expect(html).toContain("data-input=\"execution-runs-create-title\"");
    expect(html).toContain("data-action=\"execution-runs-target-existing-project\"");
    expect(html).toContain("data-action=\"execution-runs-target-new-project\"");
    expect(findButtonTag(html, "execution-runs-create-single")).toContain("disabled");
    expect(html).toContain("data-execution-run-detail-id=\"run-1\"");
    expect(html).toContain("data-execution-node-id=\"node-1\"");
    expect(html).toContain("lane-a / mission");
    expect(html).toContain("runtime.telemetry");
    expect(html).toContain("Rendered the node detail panel");
  });

  it("renders operation controls for the selected execution node", () => {
    const run = makeRun();
    const html = renderToStaticMarkup(
      <ExecutionRunsWorkspace
        executionRunApi={makeExecutionRunApi()}
        initialRuns={[run]}
        initialSelectedRunId="run-1"
        initialDetail={{ run, nodes: [makeNode({ status: "running" })] }}
        initialAuditEntries={[makeAuditEntry()]}
      />
    );

    expect(html).toContain("data-execution-node-selected=\"true\"");
    expect(findButtonTag(html, "execution-runs-refresh-selected")).not.toContain("disabled");
    expect(findButtonTag(html, "execution-runs-start-node")).toContain("disabled");
    expect(findButtonTag(html, "execution-runs-follow-up-node")).toContain("disabled");
    expect(findButtonTag(html, "execution-runs-complete-node")).not.toContain("disabled");
    expect(findButtonTag(html, "execution-runs-abort-node")).not.toContain("disabled");
    expect(findButtonTag(html, "execution-runs-abort-run")).not.toContain("disabled");
    expect(findButtonTag(html, "execution-runs-inspect-audit")).not.toContain("disabled");
  });

  it("renders a live session transcript and worktree file inventory", () => {
    const html = renderDetailPanel({
      sessionTranscriptEntries: [
        {
          id: "event-1",
          executionRunId: "run-1",
          executionNodeId: "node-1",
          occurredAt: "2026-04-28T10:04:45.000Z",
          label: "assistant",
          body: "I will create the next file.",
          tone: "assistant"
        }
      ],
      worktreeSummary: {
        kind: "loaded",
        summary: {
          executionRunId: "run-1",
          executionNodeId: "node-1",
          worktreeKey: "execution-run-run-1--node-node-1",
          projectRepoPath: "C:/work/project-one",
          projectBranch: "main",
          missionBranch: "andromeda/mission/execution-run-run-1--node-node-1",
          baseCommitSha: "base-sha",
          headCommitSha: "head-sha",
          insertions: 1,
          deletions: 0,
          changedFiles: [],
          pendingWorktreeFiles: [{ path: "1.txt", change: "added" }],
          projectHasUncommittedChanges: false,
          worktreeHasUncommittedChanges: true
        }
      }
    });

    expect(html).toContain("Live execution session");
    expect(html).toContain("I will create the next file.");
    expect(html).toContain("Agent worktree files");
    expect(html).toContain("1.txt");
    expect(html).toContain("added");
  });

  it("enables follow-up controls only for awaiting or blocked nodes on non-terminal runs", () => {
    const awaitingHtml = renderDetailPanel({
      node: makeNode({ status: "awaiting" }),
      followUpPrompt: "Continue after review"
    });
    expect(findInputTag(awaitingHtml, "execution-runs-follow-up-prompt")).not.toContain(
      "disabled"
    );
    expect(findButtonTag(awaitingHtml, "execution-runs-follow-up-node")).not.toContain("disabled");

    const blockedHtml = renderDetailPanel({
      node: makeNode({ status: "blocked" }),
      followUpPrompt: "Use the fallback path"
    });
    expect(findButtonTag(blockedHtml, "execution-runs-follow-up-node")).not.toContain("disabled");

    const runningHtml = renderDetailPanel({
      node: makeNode({ status: "running" }),
      followUpPrompt: "Keep going"
    });
    expect(findInputTag(runningHtml, "execution-runs-follow-up-prompt")).toContain("disabled");
    expect(findButtonTag(runningHtml, "execution-runs-follow-up-node")).toContain("disabled");

    const terminalRunHtml = renderDetailPanel({
      run: makeRun({ status: "succeeded" }),
      node: makeNode({ status: "awaiting" }),
      followUpPrompt: "Continue"
    });
    expect(findButtonTag(terminalRunHtml, "execution-runs-follow-up-node")).toContain("disabled");
  });

  it("disables abort-run controls for terminal runs and busy states", () => {
    const runningHtml = renderDetailPanel();
    expect(findButtonTag(runningHtml, "execution-runs-abort-run")).not.toContain("disabled");

    const terminalHtml = renderDetailPanel({ run: makeRun({ status: "aborted" }) });
    expect(findButtonTag(terminalHtml, "execution-runs-abort-run")).toContain("disabled");

    const busyHtml = renderDetailPanel({ loading: true });
    expect(findButtonTag(busyHtml, "execution-runs-abort-run")).toContain("disabled");
  });

  it("enables worktree controls only for nodes with allocated worktrees", () => {
    const awaitingHtml = renderDetailPanel({ node: makeNode({ status: "awaiting" }) });
    expect(findButtonTag(awaitingHtml, "execution-runs-reveal-worktree")).not.toContain("disabled");
    expect(findButtonTag(awaitingHtml, "execution-runs-merge-worktree")).not.toContain("disabled");
    expect(findButtonTag(awaitingHtml, "execution-runs-discard-worktree")).not.toContain("disabled");

    const noWorktreeHtml = renderDetailPanel({
      node: makeNode({ status: "awaiting", worktreePath: null })
    });
    expect(findButtonTag(noWorktreeHtml, "execution-runs-reveal-worktree")).toContain("disabled");
    expect(findButtonTag(noWorktreeHtml, "execution-runs-merge-worktree")).toContain("disabled");
    expect(findButtonTag(noWorktreeHtml, "execution-runs-discard-worktree")).toContain("disabled");
  });

  it("limits node command availability by selected node state", () => {
    expect(
      resolveExecutionNodeControlState({
        apiAvailable: true,
        busy: false,
        runStatus: "running",
        selectedNode: makeNode({ status: "planned" })
      })
    ).toEqual({
      canStart: true,
      canFollowUp: false,
      canComplete: false,
      canAbort: false,
      canRevealWorktree: true,
      canMergeWorktree: false,
      canDiscardWorktree: true
    });

    expect(
      resolveExecutionNodeControlState({
        apiAvailable: true,
        busy: false,
        runStatus: "running",
        selectedNode: makeNode({ status: "awaiting" })
      })
    ).toEqual({
      canStart: true,
      canFollowUp: true,
      canComplete: true,
      canAbort: true,
      canRevealWorktree: true,
      canMergeWorktree: true,
      canDiscardWorktree: true
    });

    expect(
      resolveExecutionNodeControlState({
        apiAvailable: true,
        busy: false,
        runStatus: "running",
        selectedNode: makeNode({ status: "running" })
      })
    ).toEqual({
      canStart: false,
      canFollowUp: false,
      canComplete: true,
      canAbort: true,
      canRevealWorktree: true,
      canMergeWorktree: false,
      canDiscardWorktree: true
    });

    expect(
      resolveExecutionNodeControlState({
        apiAvailable: true,
        busy: false,
        runStatus: "succeeded",
        selectedNode: makeNode({ status: "awaiting" })
      })
    ).toEqual({
      canStart: false,
      canFollowUp: false,
      canComplete: false,
      canAbort: false,
      canRevealWorktree: false,
      canMergeWorktree: false,
      canDiscardWorktree: false
    });
  });

  it("limits run command availability by run state", () => {
    expect(
      resolveExecutionRunControlState({
        apiAvailable: true,
        busy: false,
        runStatus: "running"
      })
    ).toEqual({ canAbortRun: true });

    expect(
      resolveExecutionRunControlState({
        apiAvailable: true,
        busy: false,
        runStatus: "succeeded"
      })
    ).toEqual({ canAbortRun: false });

    expect(
      resolveExecutionRunControlState({
        apiAvailable: true,
        busy: true,
        runStatus: "running"
      })
    ).toEqual({ canAbortRun: false });
  });

  it("submits node follow-ups through the executionRun API", async () => {
    const run = makeRun();
    const node = makeNode({ status: "awaiting" });
    const followUpNode = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.followUpNode,
      data: { run, node: { ...node, status: "running" as const } }
    }));
    const api = makeExecutionRunApi({ followUpNode });

    await followUpExecutionRunNode(api, {
      executionRunId: "run-1",
      executionNodeId: "node-1",
      prompt: "  next turn  "
    });

    expect(followUpNode).toHaveBeenCalledWith({
      executionRunId: "run-1",
      executionNodeId: "node-1",
      prompt: "next turn"
    });
  });

  it("rejects empty follow-up prompts before calling the executionRun API", async () => {
    const run = makeRun();
    const node = makeNode({ status: "awaiting" });
    const followUpNode = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.followUpNode,
      data: { run, node: { ...node, status: "running" as const } }
    }));
    const api = makeExecutionRunApi({ followUpNode });

    await expect(
      followUpExecutionRunNode(api, {
        executionRunId: "run-1",
        executionNodeId: "node-1",
        prompt: "   "
      })
    ).rejects.toThrow("prompt cannot be empty");
    expect(followUpNode).not.toHaveBeenCalled();
  });

  it("aborts whole runs through the executionRun API", async () => {
    const run = makeRun();
    const abortRun = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.abortRun,
      data: { run: { ...run, status: "aborted" as const }, abortedNodeIds: ["node-1"] }
    }));
    const api = makeExecutionRunApi({ abortRun });

    await abortExecutionRun(api, { executionRunId: "run-1" });

    expect(abortRun).toHaveBeenCalledWith({ executionRunId: "run-1" });
  });

  it("applies pushed execution run events to list and detail snapshots", () => {
    const runningRun = makeRun({ status: "running", updatedAt: "2026-04-28T10:05:00.000Z" });
    const olderRun = makeRun({
      id: "run-2",
      status: "running",
      title: "Older",
      updatedAt: "2026-04-28T09:00:00.000Z"
    });
    const node = makeNode({ status: "running" });
    const event = {
      type: "node.changed" as const,
      executionRunId: runningRun.id,
      executionNodeId: node.id,
      run: { ...runningRun, status: "awaiting" as const, updatedAt: "2026-04-28T10:10:00.000Z" },
      node: { ...node, status: "awaiting" as const, updatedAt: "2026-04-28T10:10:00.000Z" },
      previousStatus: "running" as const
    };

    expect(applyExecutionRunEventToRuns([olderRun, runningRun], event).map((run) => run.id)).toEqual([
      "run-1",
      "run-2"
    ]);
    expect(
      applyExecutionRunEventToDetail({ run: runningRun, nodes: [node] }, event)
    ).toMatchObject({
      run: { status: "awaiting" },
      nodes: [{ id: node.id, status: "awaiting" }]
    });
  });

  it("builds trimmed native single-run creation payloads", () => {
    expect(
      buildCreateSingleExecutionRunPayload({
        title: "  Patch telemetry  ",
        targetStarId: "  project-1  ",
        prompt: "  Trace every event  "
      })
    ).toEqual({
      title: "Patch telemetry",
      target: { kind: "project", starId: "project-1" },
      targetStarId: "project-1",
      prompt: "Trace every event"
    });

    expect(() =>
      buildCreateSingleExecutionRunPayload({
        title: "Patch telemetry",
        targetStarId: "project-1",
        prompt: "   "
      })
    ).toThrow("prompt cannot be empty");
  });

  it("builds new-project single-run payloads without a placeholder star id", () => {
    expect(
      buildCreateSingleExecutionRunPayload({
        title: "  Start a workspace  ",
        targetMode: "newProject",
        targetStarId: "",
        newProjectName: "  fresh-app  ",
        repoLocation: "  C:/Users/gabeb/projects  ",
        prompt: "  Scaffold the project  "
      })
    ).toEqual({
      title: "Start a workspace",
      target: {
        kind: "newProject",
        name: "fresh-app",
        repoLocation: "C:/Users/gabeb/projects"
      },
      prompt: "Scaffold the project"
    });

    expect(() =>
      buildCreateSingleExecutionRunPayload({
        title: "Start a workspace",
        targetMode: "newProject",
        targetStarId: "",
        newProjectName: "fresh-app",
        repoLocation: " ",
        prompt: "Scaffold the project"
      })
    ).toThrow("new project location cannot be empty");
  });

  it("detects not-a-git-repository start failures for the guided init affordance", () => {
    expect(
      isNotGitRepoError(
        'executionRun:startNode failed: WorktreeManager.allocate: project "C:/work/app" is not a git repository.'
      )
    ).toBe(true);
    expect(isNotGitRepoError("executionRun:startNode failed: permission denied")).toBe(false);
  });

  it("creates native single runs through the executionRun API", async () => {
    const run = makeRun({ title: "Native single" });
    const node = makeNode({ prompt: "Do native work" });
    const createSingleRun = vi.fn(async () => ({
      ok: true as const,
      channel: executionRunIpcChannels.createSingleRun,
      data: { run, nodes: [node] }
    }));
    const api = makeExecutionRunApi({ createSingleRun });

    const result = await createSingleExecutionRun(api, {
      title: "  Native single  ",
      targetStarId: "  project-1  ",
      prompt: "  Do native work  "
    });

    expect(createSingleRun).toHaveBeenCalledWith({
      title: "Native single",
      target: { kind: "project", starId: "project-1" },
      targetStarId: "project-1",
      prompt: "Do native work"
    });
    expect(result).toEqual({ run, nodes: [node] });
  });
});
