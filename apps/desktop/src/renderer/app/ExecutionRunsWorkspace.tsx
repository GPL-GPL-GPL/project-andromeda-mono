import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactElement
} from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunNode,
  ExecutionRunStatus,
  FleetTarget,
  MissionAuditEntry
} from "@andromeda/shared/domain/types";
import type {
  ExecutionRunAbortRunRequestPayload,
  ExecutionRunCreateSingleRunRequestPayload,
  ExecutionRunFollowUpNodeRequestPayload,
  ExecutionRunInspectAuditRequestPayload,
  ExecutionRunEventPayload,
  ExecutionRunNodeCommandRequestPayload,
  ExecutionRunPreloadApi,
  ExecutionRunWithNodesPayload
} from "@andromeda/shared/ipc/executionRunChannels";

const DEFAULT_REFRESH_INTERVAL_MS = 4_000;
const DEFAULT_AUDIT_LIMIT = 120;
const MONO_FONT_STACK = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

export type ExecutionRunWorkspaceApi = Pick<
  ExecutionRunPreloadApi,
  | "listRuns"
  | "getRun"
  | "inspectAudit"
  | "createSingleRun"
  | "startNode"
  | "followUpNode"
  | "completeNode"
  | "abortNode"
  | "abortRun"
  | "revealWorktree"
  | "mergeWorktree"
  | "discardWorktree"
  | "onEvent"
>;

type ExecutionNodeLifecycleCommandKind = "start" | "complete" | "abort";
type ExecutionNodeWorktreeCommandKind = "revealWorktree" | "mergeWorktree" | "discardWorktree";
type ExecutionNodeCommandKind =
  | ExecutionNodeLifecycleCommandKind
  | ExecutionNodeWorktreeCommandKind
  | "followUp";
type ExecutionRunCommandKind = "create" | "abort";

export interface CreateSingleExecutionRunDraft {
  readonly title: string;
  readonly targetStarId: string;
  readonly prompt: string;
}

export interface ExecutionRunWorkspaceSnapshot {
  readonly runs: readonly ExecutionRun[];
  readonly selectedRunId: string | null;
  readonly detail: ExecutionRunWithNodesPayload | null;
  readonly auditEntries: readonly MissionAuditEntry[];
}

export interface ExecutionRunWorkspaceLoadOptions {
  readonly executionRunId?: string;
  readonly status?: ExecutionRunStatus;
  readonly auditLimit?: number;
}

export interface ExecutionRunsWorkspaceProps {
  readonly executionRunApi?: ExecutionRunWorkspaceApi;
  readonly refreshIntervalMs?: number;
  readonly auditLimit?: number;
  readonly initialRuns?: readonly ExecutionRun[];
  readonly initialSelectedRunId?: string | null;
  readonly initialDetail?: ExecutionRunWithNodesPayload | null;
  readonly initialAuditEntries?: readonly MissionAuditEntry[];
}

export async function loadExecutionRunWorkspaceSnapshot(
  api: ExecutionRunWorkspaceApi,
  options: ExecutionRunWorkspaceLoadOptions = {}
): Promise<ExecutionRunWorkspaceSnapshot> {
  const listResponse = await api.listRuns(
    options.status === undefined ? {} : { status: options.status }
  );
  if (!listResponse.ok) {
    throw new Error(`executionRun:listRuns failed: ${listResponse.error}`);
  }

  const runs = sortRuns(listResponse.data.runs);
  const selectedRunId = resolveSelectedRunId(runs, options.executionRunId ?? null);
  if (selectedRunId === null) {
    return { runs, selectedRunId: null, detail: null, auditEntries: [] };
  }

  const getResponse = await api.getRun({ executionRunId: selectedRunId });
  if (!getResponse.ok) {
    throw new Error(`executionRun:getRun failed: ${getResponse.error}`);
  }
  if (getResponse.data === null) {
    return { runs, selectedRunId, detail: null, auditEntries: [] };
  }

  const inspectPayload: ExecutionRunInspectAuditRequestPayload = {
    executionRunId: selectedRunId,
    limit: options.auditLimit ?? DEFAULT_AUDIT_LIMIT
  };
  const auditResponse = await api.inspectAudit(inspectPayload);
  if (!auditResponse.ok) {
    throw new Error(`executionRun:inspectAudit failed: ${auditResponse.error}`);
  }

  return {
    runs,
    selectedRunId,
    detail: getResponse.data,
    auditEntries: auditResponse.data.entries
  };
}

export function ExecutionRunsWorkspace(props: ExecutionRunsWorkspaceProps): ReactElement {
  const api = props.executionRunApi ?? resolveWindowExecutionRunApi();
  const initialRuns = props.initialRuns ?? [];
  const hasInitialSnapshot =
    initialRuns.length > 0 ||
    props.initialDetail !== undefined ||
    (props.initialAuditEntries?.length ?? 0) > 0;

  const [runs, setRuns] = useState<readonly ExecutionRun[]>(() => sortRuns(initialRuns));
  const [selectedRunId, setSelectedRunId] = useState<string | null>(() =>
    props.initialSelectedRunId ??
    props.initialDetail?.run.id ??
    resolveSelectedRunId(initialRuns, null)
  );
  const [detail, setDetail] = useState<ExecutionRunWithNodesPayload | null>(
    props.initialDetail ?? null
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    props.initialDetail?.nodes[0]?.id ?? null
  );
  const [auditEntries, setAuditEntries] = useState<readonly MissionAuditEntry[]>(
    props.initialAuditEntries ?? []
  );
  const [createDraft, setCreateDraft] = useState<CreateSingleExecutionRunDraft>({
    title: "",
    targetStarId: "",
    prompt: ""
  });
  const [followUpPrompt, setFollowUpPrompt] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(() => api !== null && !hasInitialSnapshot);
  const [nodeCommandInFlight, setNodeCommandInFlight] =
    useState<ExecutionNodeCommandKind | null>(null);
  const [runCommandInFlight, setRunCommandInFlight] = useState<ExecutionRunCommandKind | null>(
    null
  );
  const [auditRefreshing, setAuditRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    async (requestedRunId: string | null = selectedRunId): Promise<void> => {
      if (api === null) {
        return;
      }
      setLoading(true);
      try {
        const loadOptions: ExecutionRunWorkspaceLoadOptions =
          requestedRunId === null
            ? { auditLimit: props.auditLimit ?? DEFAULT_AUDIT_LIMIT }
            : {
                executionRunId: requestedRunId,
                auditLimit: props.auditLimit ?? DEFAULT_AUDIT_LIMIT
              };
        const snapshot = await loadExecutionRunWorkspaceSnapshot(api, loadOptions);
        setRuns(snapshot.runs);
        setSelectedRunId(snapshot.selectedRunId);
        setDetail(snapshot.detail);
        setAuditEntries(snapshot.auditEntries);
        setError(null);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
      } finally {
        setLoading(false);
      }
    },
    [api, props.auditLimit, selectedRunId]
  );

  const refreshAudit = useCallback(async (): Promise<void> => {
    if (api === null || selectedRunId === null) {
      return;
    }
    setAuditRefreshing(true);
    try {
      const inspectPayload: ExecutionRunInspectAuditRequestPayload = {
        executionRunId: selectedRunId,
        limit: props.auditLimit ?? DEFAULT_AUDIT_LIMIT
      };
      const auditResponse = await api.inspectAudit(inspectPayload);
      if (!auditResponse.ok) {
        throw new Error(`executionRun:inspectAudit failed: ${auditResponse.error}`);
      }
      setAuditEntries(auditResponse.data.entries);
      setError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setAuditRefreshing(false);
    }
  }, [api, props.auditLimit, selectedRunId]);

  const selectedNode = useMemo(() => {
    if (detail === null || selectedNodeId === null) {
      return null;
    }
    return detail.nodes.find((node) => node.id === selectedNodeId) ?? null;
  }, [detail, selectedNodeId]);

  const runSelectedNodeCommand = useCallback(
    async (command: ExecutionNodeLifecycleCommandKind): Promise<void> => {
      if (
        api === null ||
        detail === null ||
        selectedNode === null ||
        loading ||
        nodeCommandInFlight !== null ||
        runCommandInFlight !== null ||
        auditRefreshing
      ) {
        return;
      }
      const payload: ExecutionRunNodeCommandRequestPayload = {
        executionRunId: detail.run.id,
        executionNodeId: selectedNode.id
      };
      setNodeCommandInFlight(command);
      try {
        const response =
          command === "start"
            ? await api.startNode(payload)
            : command === "complete"
              ? await api.completeNode(payload)
              : await api.abortNode(payload);
        if (!response.ok) {
          throw new Error(`executionRun:${command}Node failed: ${response.error}`);
        }
        setError(null);
        await refresh(detail.run.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
      } finally {
        setNodeCommandInFlight(null);
      }
    },
    [
      api,
      auditRefreshing,
      detail,
      loading,
      nodeCommandInFlight,
      refresh,
      runCommandInFlight,
      selectedNode
    ]
  );

  const runSelectedNodeWorktreeCommand = useCallback(
    async (command: ExecutionNodeWorktreeCommandKind): Promise<void> => {
      if (
        api === null ||
        detail === null ||
        selectedNode === null ||
        selectedNode.worktreePath === null ||
        loading ||
        nodeCommandInFlight !== null ||
        runCommandInFlight !== null ||
        auditRefreshing
      ) {
        return;
      }
      const payload: ExecutionRunNodeCommandRequestPayload = {
        executionRunId: detail.run.id,
        executionNodeId: selectedNode.id
      };
      setNodeCommandInFlight(command);
      try {
        const response =
          command === "revealWorktree"
            ? await api.revealWorktree(payload)
            : command === "mergeWorktree"
              ? await api.mergeWorktree(payload)
              : await api.discardWorktree(payload);
        if (!response.ok) {
          throw new Error(`executionRun:${command} failed: ${response.error}`);
        }
        setError(null);
        if (command !== "revealWorktree") {
          await refresh(detail.run.id);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
      } finally {
        setNodeCommandInFlight(null);
      }
    },
    [
      api,
      auditRefreshing,
      detail,
      loading,
      nodeCommandInFlight,
      refresh,
      runCommandInFlight,
      selectedNode
    ]
  );

  const followUpSelectedNode = useCallback(
    async (prompt: string): Promise<void> => {
      if (
        api === null ||
        detail === null ||
        selectedNode === null ||
        loading ||
        nodeCommandInFlight !== null ||
        runCommandInFlight !== null ||
        auditRefreshing ||
        isTerminalRunStatus(detail.run.status) ||
        !isFollowUpNodeStatus(selectedNode.status)
      ) {
        return;
      }
      const payload: ExecutionRunFollowUpNodeRequestPayload = {
        executionRunId: detail.run.id,
        executionNodeId: selectedNode.id,
        prompt
      };
      setNodeCommandInFlight("followUp");
      try {
        await followUpExecutionRunNode(api, payload);
        setFollowUpPrompt("");
        setError(null);
        await refresh(detail.run.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
      } finally {
        setNodeCommandInFlight(null);
      }
    },
    [
      api,
      auditRefreshing,
      detail,
      loading,
      nodeCommandInFlight,
      refresh,
      runCommandInFlight,
      selectedNode
    ]
  );

  const abortSelectedRun = useCallback(async (): Promise<void> => {
    if (
      api === null ||
      detail === null ||
      loading ||
      nodeCommandInFlight !== null ||
      runCommandInFlight !== null ||
      auditRefreshing ||
      isTerminalRunStatus(detail.run.status)
    ) {
      return;
    }
    const payload: ExecutionRunAbortRunRequestPayload = {
      executionRunId: detail.run.id
    };
    setRunCommandInFlight("abort");
    try {
      await abortExecutionRun(api, payload);
      setError(null);
      await refresh(detail.run.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setRunCommandInFlight(null);
    }
  }, [
    api,
    auditRefreshing,
    detail,
    loading,
    nodeCommandInFlight,
    refresh,
    runCommandInFlight
  ]);

  const createSingleRun = useCallback(async (): Promise<void> => {
    if (
      api === null ||
      loading ||
      nodeCommandInFlight !== null ||
      runCommandInFlight !== null ||
      auditRefreshing
    ) {
      return;
    }
    setRunCommandInFlight("create");
    try {
      const state = await createSingleExecutionRun(api, createDraft);
      setCreateDraft({ title: "", targetStarId: "", prompt: "" });
      setRuns((current) => sortRuns([...current.filter((run) => run.id !== state.run.id), state.run]));
      setSelectedRunId(state.run.id);
      setDetail(state);
      setSelectedNodeId(state.nodes[0]?.id ?? null);
      setAuditEntries([]);
      setError(null);
      await refresh(state.run.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
    } finally {
      setRunCommandInFlight(null);
    }
  }, [
    api,
    auditRefreshing,
    createDraft,
    loading,
    nodeCommandInFlight,
    refresh,
    runCommandInFlight
  ]);

  useEffect(() => {
    if (api === null) {
      return;
    }
    let cancelled = false;
    const tick = async (): Promise<void> => {
      if (cancelled) {
        return;
      }
      await refresh();
    };
    void tick();
    const handle = setInterval(() => {
      void tick();
    }, props.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(handle);
    };
  }, [api, props.refreshIntervalMs, refresh]);

  useEffect(() => {
    setSelectedNodeId((current) => {
      if (detail === null || detail.nodes.length === 0) {
        return null;
      }
      if (current !== null && detail.nodes.some((node) => node.id === current)) {
        return current;
      }
      return detail.nodes[0]?.id ?? null;
    });
  }, [detail]);

  useEffect(() => {
    setFollowUpPrompt("");
  }, [selectedNodeId]);

  useEffect(() => {
    if (api === null) {
      return;
    }
    return api.onEvent((event) => {
      setRuns((current) => applyExecutionRunEventToRuns(current, event));
      setDetail((current) => applyExecutionRunEventToDetail(current, event));
      if (event.type === "node.changed") {
        setSelectedNodeId((current) => current ?? event.executionNodeId);
      }
    });
  }, [api]);

  const sortedRuns = useMemo(() => sortRuns(runs), [runs]);
  const activeRunCount = sortedRuns.filter((run) => !isTerminalRunStatus(run.status)).length;
  const anyOperationBusy =
    loading || nodeCommandInFlight !== null || runCommandInFlight !== null || auditRefreshing;

  if (api === null && !hasInitialSnapshot) {
    return (
      <div data-component="andromeda-execution-runs-workspace" style={ROOT_STYLE}>
        <section aria-label="Execution run API unavailable" style={EMPTY_PANEL_STYLE}>
          <h2 style={SECTION_HEADING_STYLE}>Execution run API unavailable</h2>
          <p style={BODY_COPY_STYLE}>
            window.andromeda.executionRun was not exposed by the preload bundle.
            Restart the desktop dev server so the renderer can read run state.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div data-component="andromeda-execution-runs-workspace" style={ROOT_STYLE}>
      <header style={HEADER_STYLE}>
        <div style={TITLE_GROUP_STYLE}>
          <h2 style={WORKSPACE_TITLE_STYLE}>Execution runs</h2>
          <span style={SUMMARY_STYLE}>
            {activeRunCount} active / {sortedRuns.length} total
          </span>
        </div>
        <button
          type="button"
          data-action="execution-runs-refresh"
          onClick={() => {
            void refresh();
          }}
          disabled={api === null || anyOperationBusy}
          style={buildActionButtonStyle(api === null || anyOperationBusy, "primary")}
        >
          {loading ? "Refreshing" : "Refresh"}
        </button>
      </header>

      {error !== null ? (
        <div role="alert" data-component="andromeda-execution-run-error" style={ERROR_STYLE}>
          {error}
        </div>
      ) : null}

      <div style={WORKSPACE_GRID_STYLE}>
        <section aria-label="Execution run list" style={LIST_PANEL_STYLE}>
          <div style={SECTION_HEADER_STYLE}>
            <h3 style={SECTION_HEADING_STYLE}>Runs</h3>
            <span style={SUMMARY_STYLE}>{loading ? "loading" : `${sortedRuns.length} records`}</span>
          </div>
          <CreateSingleRunForm
            draft={createDraft}
            disabled={api === null || anyOperationBusy}
            submitting={runCommandInFlight === "create"}
            onChange={setCreateDraft}
            onSubmit={() => {
              void createSingleRun();
            }}
          />
          {sortedRuns.length === 0 ? (
            <p style={EMPTY_HINT_STYLE}>No execution runs yet.</p>
          ) : (
            <ul style={LIST_RESET_STYLE}>
              {sortedRuns.map((run) => {
                const active = run.id === selectedRunId;
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      data-execution-run-id={run.id}
                      data-active={active}
                      onClick={() => {
                        setSelectedRunId(run.id);
                        setDetail(null);
                        setAuditEntries([]);
                        setSelectedNodeId(null);
                        void refresh(run.id);
                      }}
                      style={buildRunRowStyle(run.status, active)}
                    >
                      <span style={RUN_TITLE_STYLE}>{run.title}</span>
                      <span style={RUN_META_STYLE}>
                        <StatusBadge status={run.status} />
                        <span>{run.kind}</span>
                        <span>{formatTarget(run.target)}</span>
                      </span>
                      <span style={RUN_META_STYLE}>
                        <span>{formatTopology(run)}</span>
                        <span>updated {formatCompactDate(run.updatedAt)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <ExecutionRunDetailPanel
          selectedRunId={selectedRunId}
          detail={detail}
          apiAvailable={api !== null}
          auditEntries={auditEntries}
          selectedNode={selectedNode}
          selectedNodeId={selectedNodeId}
          loading={loading}
          nodeCommandInFlight={nodeCommandInFlight}
          runCommandInFlight={runCommandInFlight}
          auditRefreshing={auditRefreshing}
          followUpPrompt={followUpPrompt}
          onSelectNode={setSelectedNodeId}
          onFollowUpPromptChange={setFollowUpPrompt}
          onRefreshRun={() => {
            void refresh(selectedRunId);
          }}
          onStartSelectedNode={() => {
            void runSelectedNodeCommand("start");
          }}
          onCompleteSelectedNode={() => {
            void runSelectedNodeCommand("complete");
          }}
          onAbortSelectedNode={() => {
            void runSelectedNodeCommand("abort");
          }}
          onRevealSelectedNodeWorktree={() => {
            void runSelectedNodeWorktreeCommand("revealWorktree");
          }}
          onMergeSelectedNodeWorktree={() => {
            void runSelectedNodeWorktreeCommand("mergeWorktree");
          }}
          onDiscardSelectedNodeWorktree={() => {
            void runSelectedNodeWorktreeCommand("discardWorktree");
          }}
          onFollowUpSelectedNode={() => {
            void followUpSelectedNode(followUpPrompt);
          }}
          onAbortSelectedRun={() => {
            void abortSelectedRun();
          }}
          onRefreshAudit={() => {
            void refreshAudit();
          }}
        />
      </div>
    </div>
  );
}

interface ExecutionRunDetailPanelProps {
  readonly selectedRunId: string | null;
  readonly detail: ExecutionRunWithNodesPayload | null;
  readonly apiAvailable: boolean;
  readonly auditEntries: readonly MissionAuditEntry[];
  readonly selectedNode: ExecutionRunNode | null;
  readonly selectedNodeId: string | null;
  readonly loading: boolean;
  readonly nodeCommandInFlight: ExecutionNodeCommandKind | null;
  readonly runCommandInFlight: ExecutionRunCommandKind | null;
  readonly auditRefreshing: boolean;
  readonly followUpPrompt: string;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onFollowUpPromptChange: (prompt: string) => void;
  readonly onRefreshRun: () => void;
  readonly onStartSelectedNode: () => void;
  readonly onCompleteSelectedNode: () => void;
  readonly onAbortSelectedNode: () => void;
  readonly onRevealSelectedNodeWorktree: () => void;
  readonly onMergeSelectedNodeWorktree: () => void;
  readonly onDiscardSelectedNodeWorktree: () => void;
  readonly onFollowUpSelectedNode: () => void;
  readonly onAbortSelectedRun: () => void;
  readonly onRefreshAudit: () => void;
}

export interface ExecutionNodeControlState {
  readonly canStart: boolean;
  readonly canFollowUp: boolean;
  readonly canComplete: boolean;
  readonly canAbort: boolean;
  readonly canRevealWorktree: boolean;
  readonly canMergeWorktree: boolean;
  readonly canDiscardWorktree: boolean;
}

export interface ExecutionNodeControlStateInput {
  readonly apiAvailable: boolean;
  readonly busy: boolean;
  readonly runStatus: ExecutionRunStatus | null;
  readonly selectedNode: ExecutionRunNode | null;
}

export function resolveExecutionNodeControlState(
  input: ExecutionNodeControlStateInput
): ExecutionNodeControlState {
  if (
    !input.apiAvailable ||
    input.busy ||
    input.runStatus === null ||
    input.selectedNode === null ||
    isTerminalRunStatus(input.runStatus)
  ) {
    return {
      canStart: false,
      canFollowUp: false,
      canComplete: false,
      canAbort: false,
      canRevealWorktree: false,
      canMergeWorktree: false,
      canDiscardWorktree: false
    };
  }

  const hasWorktree = input.selectedNode.worktreePath !== null;
  const nodeTerminal = isTerminalNodeStatus(input.selectedNode.status);
  return {
    canStart: isRunnableNodeStatus(input.selectedNode.status),
    canFollowUp: isFollowUpNodeStatus(input.selectedNode.status),
    canComplete: isCompletableNodeStatus(input.selectedNode.status),
    canAbort: isActiveNodeStatus(input.selectedNode.status),
    canRevealWorktree: hasWorktree,
    canMergeWorktree:
      hasWorktree &&
      (input.selectedNode.status === "awaiting" ||
        input.selectedNode.status === "reviewing" ||
        input.selectedNode.status === "blocked" ||
        input.selectedNode.status === "succeeded"),
    canDiscardWorktree: hasWorktree && !nodeTerminal
  };
}

export interface ExecutionRunControlState {
  readonly canAbortRun: boolean;
}

export interface ExecutionRunControlStateInput {
  readonly apiAvailable: boolean;
  readonly busy: boolean;
  readonly runStatus: ExecutionRunStatus | null;
}

export function resolveExecutionRunControlState(
  input: ExecutionRunControlStateInput
): ExecutionRunControlState {
  return {
    canAbortRun:
      input.apiAvailable &&
      !input.busy &&
      input.runStatus !== null &&
      !isTerminalRunStatus(input.runStatus)
  };
}

export async function followUpExecutionRunNode(
  api: Pick<ExecutionRunWorkspaceApi, "followUpNode">,
  payload: ExecutionRunFollowUpNodeRequestPayload
): Promise<void> {
  const prompt = payload.prompt.trim();
  if (prompt.length === 0) {
    throw new Error("executionRun:followUpNode failed: prompt cannot be empty");
  }
  const response = await api.followUpNode({ ...payload, prompt });
  if (!response.ok) {
    throw new Error(`executionRun:followUpNode failed: ${response.error}`);
  }
}

export async function abortExecutionRun(
  api: Pick<ExecutionRunWorkspaceApi, "abortRun">,
  payload: ExecutionRunAbortRunRequestPayload
): Promise<void> {
  const response = await api.abortRun(payload);
  if (!response.ok) {
    throw new Error(`executionRun:abortRun failed: ${response.error}`);
  }
}

export function applyExecutionRunEventToRuns(
  runs: readonly ExecutionRun[],
  event: ExecutionRunEventPayload
): readonly ExecutionRun[] {
  return sortRuns([...runs.filter((run) => run.id !== event.run.id), event.run]);
}

export function applyExecutionRunEventToDetail(
  detail: ExecutionRunWithNodesPayload | null,
  event: ExecutionRunEventPayload
): ExecutionRunWithNodesPayload | null {
  if (detail === null || detail.run.id !== event.executionRunId) {
    return detail;
  }
  if (event.type === "run.changed") {
    return { ...detail, run: event.run };
  }
  return {
    run: event.run,
    nodes: [
      ...detail.nodes.filter((node) => node.id !== event.node.id),
      event.node
    ].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  };
}

export function buildCreateSingleExecutionRunPayload(
  draft: CreateSingleExecutionRunDraft
): ExecutionRunCreateSingleRunRequestPayload {
  const title = draft.title.trim();
  const targetStarId = draft.targetStarId.trim();
  const prompt = draft.prompt.trim();
  if (title.length === 0) {
    throw new Error("executionRun:createSingleRun failed: title cannot be empty");
  }
  if (targetStarId.length === 0) {
    throw new Error("executionRun:createSingleRun failed: targetStarId cannot be empty");
  }
  if (prompt.length === 0) {
    throw new Error("executionRun:createSingleRun failed: prompt cannot be empty");
  }
  return {
    title,
    target: { kind: "project", starId: targetStarId },
    targetStarId,
    prompt
  };
}

export async function createSingleExecutionRun(
  api: Pick<ExecutionRunWorkspaceApi, "createSingleRun">,
  draft: CreateSingleExecutionRunDraft
): Promise<ExecutionRunWithNodesPayload> {
  const response = await api.createSingleRun(buildCreateSingleExecutionRunPayload(draft));
  if (!response.ok) {
    throw new Error(`executionRun:createSingleRun failed: ${response.error}`);
  }
  return response.data;
}

interface CreateSingleRunFormProps {
  readonly draft: CreateSingleExecutionRunDraft;
  readonly disabled: boolean;
  readonly submitting: boolean;
  readonly onChange: (draft: CreateSingleExecutionRunDraft) => void;
  readonly onSubmit: () => void;
}

function CreateSingleRunForm(props: CreateSingleRunFormProps): ReactElement {
  const title = props.draft.title.trim();
  const targetStarId = props.draft.targetStarId.trim();
  const prompt = props.draft.prompt.trim();
  const submitDisabled =
    props.disabled || title.length === 0 || targetStarId.length === 0 || prompt.length === 0;

  return (
    <form
      aria-label="Create execution run"
      style={CREATE_RUN_FORM_STYLE}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <div style={CREATE_RUN_FIELD_GRID_STYLE}>
        <label style={FIELD_LABEL_STYLE}>
          <span>Title</span>
          <input
            aria-label="Run title"
            data-input="execution-runs-create-title"
            value={props.draft.title}
            disabled={props.disabled}
            onChange={(event) =>
              props.onChange({ ...props.draft, title: event.currentTarget.value })
            }
            style={buildTextInputStyle(props.disabled)}
          />
        </label>
        <label style={FIELD_LABEL_STYLE}>
          <span>Target</span>
          <input
            aria-label="Target star id"
            data-input="execution-runs-create-target"
            value={props.draft.targetStarId}
            disabled={props.disabled}
            onChange={(event) =>
              props.onChange({ ...props.draft, targetStarId: event.currentTarget.value })
            }
            style={buildTextInputStyle(props.disabled)}
          />
        </label>
      </div>
      <label style={FIELD_LABEL_STYLE}>
        <span>Prompt</span>
        <input
          aria-label="Run prompt"
          data-input="execution-runs-create-prompt"
          value={props.draft.prompt}
          disabled={props.disabled}
          onChange={(event) =>
            props.onChange({ ...props.draft, prompt: event.currentTarget.value })
          }
          style={buildTextInputStyle(props.disabled)}
        />
      </label>
      <button
        type="submit"
        data-action="execution-runs-create-single"
        disabled={submitDisabled}
        style={buildActionButtonStyle(submitDisabled, "primary")}
      >
        {props.submitting ? "Creating" : "Create run"}
      </button>
    </form>
  );
}

export function ExecutionRunDetailPanel(props: ExecutionRunDetailPanelProps): ReactElement {
  if (props.selectedRunId === null) {
    return (
      <section aria-label="Execution run detail" style={DETAIL_PANEL_STYLE}>
        <h3 style={SECTION_HEADING_STYLE}>Detail</h3>
        <p style={EMPTY_HINT_STYLE}>Select a run to inspect its nodes and audit stream.</p>
      </section>
    );
  }

  if (props.detail === null) {
    return (
      <section aria-label="Execution run detail" style={DETAIL_PANEL_STYLE}>
        <h3 style={SECTION_HEADING_STYLE}>Detail</h3>
        <p style={EMPTY_HINT_STYLE}>Run {shortId(props.selectedRunId)} is no longer available.</p>
      </section>
    );
  }

  const { run, nodes } = props.detail;
  const nodesByWave = groupNodesByWave(nodes);
  const busy =
    props.loading ||
    props.nodeCommandInFlight !== null ||
    props.runCommandInFlight !== null ||
    props.auditRefreshing;
  const controls = resolveExecutionNodeControlState({
    apiAvailable: props.apiAvailable,
    busy,
    runStatus: run.status,
    selectedNode: props.selectedNode
  });
  const runControls = resolveExecutionRunControlState({
    apiAvailable: props.apiAvailable,
    busy,
    runStatus: run.status
  });
  const selectedNodeLabel =
    props.selectedNode === null
      ? "No node selected"
      : `${props.selectedNode.laneId ?? shortId(props.selectedNode.id)} / ${props.selectedNode.status}`;
  const refreshDisabled =
    !props.apiAvailable ||
    props.loading ||
    props.nodeCommandInFlight !== null ||
    props.runCommandInFlight !== null ||
    props.auditRefreshing;
  const auditDisabled =
    !props.apiAvailable ||
    props.auditRefreshing ||
    props.loading ||
    props.nodeCommandInFlight !== null ||
    props.runCommandInFlight !== null;
  const followUpDisabled = !controls.canFollowUp;
  const submitFollowUpDisabled = followUpDisabled || props.followUpPrompt.trim().length === 0;

  return (
    <section
      aria-label={`Execution run ${run.title}`}
      data-execution-run-detail-id={run.id}
      style={DETAIL_PANEL_STYLE}
    >
      <header style={DETAIL_HEADER_STYLE}>
        <div style={TITLE_GROUP_STYLE}>
          <h3 style={DETAIL_TITLE_STYLE}>{run.title}</h3>
          <span style={SUMMARY_STYLE}>
            {formatTarget(run.target)} / {formatCompactDate(run.createdAt)}
          </span>
        </div>
        <StatusBadge status={run.status} />
      </header>

      <div style={RUN_CONTROL_BAR_STYLE} aria-label="Execution run controls">
        <div style={RUN_CONTROL_CONTEXT_STYLE}>
          <span style={CONTROL_LABEL_STYLE}>Selected node</span>
          <span style={CONTROL_VALUE_STYLE}>{selectedNodeLabel}</span>
        </div>
        <form
          aria-label="Execution node follow-up"
          style={FOLLOW_UP_FORM_STYLE}
          onSubmit={(event) => {
            event.preventDefault();
            props.onFollowUpSelectedNode();
          }}
        >
          <input
            aria-label="Follow-up prompt"
            data-input="execution-runs-follow-up-prompt"
            value={props.followUpPrompt}
            onChange={(event) => props.onFollowUpPromptChange(event.currentTarget.value)}
            disabled={followUpDisabled}
            placeholder="Follow-up prompt"
            style={buildFollowUpInputStyle(followUpDisabled)}
          />
          <button
            type="submit"
            data-action="execution-runs-follow-up-node"
            disabled={submitFollowUpDisabled}
            style={buildActionButtonStyle(submitFollowUpDisabled, "primary")}
          >
            {props.nodeCommandInFlight === "followUp" ? "Following up" : "Follow up"}
          </button>
        </form>
        <div style={RUN_CONTROL_BUTTONS_STYLE}>
          <button
            type="button"
            data-action="execution-runs-refresh-selected"
            onClick={props.onRefreshRun}
            disabled={refreshDisabled}
            style={buildActionButtonStyle(refreshDisabled, "neutral")}
          >
            {props.loading ? "Refreshing" : "Refresh"}
          </button>
          <button
            type="button"
            data-action="execution-runs-start-node"
            onClick={props.onStartSelectedNode}
            disabled={!controls.canStart}
            style={buildActionButtonStyle(!controls.canStart, "primary")}
          >
            {props.nodeCommandInFlight === "start" ? "Starting" : "Start"}
          </button>
          <button
            type="button"
            data-action="execution-runs-complete-node"
            onClick={props.onCompleteSelectedNode}
            disabled={!controls.canComplete}
            style={buildActionButtonStyle(!controls.canComplete, "primary")}
          >
            {props.nodeCommandInFlight === "complete" ? "Completing" : "Complete"}
          </button>
          <button
            type="button"
            data-action="execution-runs-abort-node"
            onClick={props.onAbortSelectedNode}
            disabled={!controls.canAbort}
            style={buildActionButtonStyle(!controls.canAbort, "danger")}
          >
            {props.nodeCommandInFlight === "abort" ? "Aborting" : "Abort"}
          </button>
          <button
            type="button"
            data-action="execution-runs-reveal-worktree"
            onClick={props.onRevealSelectedNodeWorktree}
            disabled={!controls.canRevealWorktree}
            style={buildActionButtonStyle(!controls.canRevealWorktree, "neutral")}
          >
            {props.nodeCommandInFlight === "revealWorktree" ? "Opening" : "Open"}
          </button>
          <button
            type="button"
            data-action="execution-runs-merge-worktree"
            onClick={props.onMergeSelectedNodeWorktree}
            disabled={!controls.canMergeWorktree}
            style={buildActionButtonStyle(!controls.canMergeWorktree, "primary")}
          >
            {props.nodeCommandInFlight === "mergeWorktree" ? "Merging" : "Merge"}
          </button>
          <button
            type="button"
            data-action="execution-runs-discard-worktree"
            onClick={props.onDiscardSelectedNodeWorktree}
            disabled={!controls.canDiscardWorktree}
            style={buildActionButtonStyle(!controls.canDiscardWorktree, "danger")}
          >
            {props.nodeCommandInFlight === "discardWorktree" ? "Discarding" : "Discard"}
          </button>
          <button
            type="button"
            data-action="execution-runs-abort-run"
            onClick={props.onAbortSelectedRun}
            disabled={!runControls.canAbortRun}
            style={buildActionButtonStyle(!runControls.canAbortRun, "danger")}
          >
            {props.runCommandInFlight === "abort" ? "Aborting run" : "Abort run"}
          </button>
          <button
            type="button"
            data-action="execution-runs-inspect-audit"
            onClick={props.onRefreshAudit}
            disabled={auditDisabled}
            style={buildActionButtonStyle(auditDisabled, "neutral")}
          >
            {props.auditRefreshing ? "Inspecting" : "Inspect audit"}
          </button>
        </div>
      </div>

      <dl style={METRIC_GRID_STYLE}>
        <Metric label="kind" value={run.kind} />
        <Metric label="waves" value={String(run.topology.waves.length)} />
        <Metric label="nodes" value={String(nodes.length)} />
        <Metric label="roots" value={String(run.topology.rootNodeIds.length)} />
      </dl>

      <section style={DETAIL_SECTION_STYLE} aria-label="Execution nodes">
        <div style={SECTION_HEADER_STYLE}>
          <h4 style={SECTION_HEADING_STYLE}>Nodes</h4>
          <span style={SUMMARY_STYLE}>{nodes.length} total</span>
        </div>
        {nodes.length === 0 ? (
          <p style={EMPTY_HINT_STYLE}>No nodes have been attached to this run.</p>
        ) : (
          <ol style={LIST_RESET_STYLE}>
            {nodesByWave.map((wave) => (
              <li key={wave.label} style={WAVE_GROUP_STYLE}>
                <div style={WAVE_HEADER_STYLE}>
                  <span style={WAVE_TITLE_STYLE}>{wave.label}</span>
                  <span style={SUMMARY_STYLE}>{wave.nodes.length} node(s)</span>
                </div>
                <ul style={NODE_LIST_STYLE}>
                  {wave.nodes.map((node) => (
                    <NodeRow
                      key={node.id}
                      node={node}
                      selected={node.id === props.selectedNodeId}
                      onSelect={props.onSelectNode}
                    />
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section style={DETAIL_SECTION_STYLE} aria-label="Execution audit stream">
        <div style={SECTION_HEADER_STYLE}>
          <h4 style={SECTION_HEADING_STYLE}>Audit</h4>
          <span style={SUMMARY_STYLE}>{props.auditEntries.length} events</span>
        </div>
        {props.auditEntries.length === 0 ? (
          <p style={EMPTY_HINT_STYLE}>No audit entries returned for this run.</p>
        ) : (
          <ol style={AUDIT_LIST_STYLE}>
            {props.auditEntries.map((entry) => (
              <li key={entry.id} data-audit-entry-id={entry.id} style={AUDIT_ROW_STYLE}>
                <span style={AUDIT_TIME_STYLE}>{formatTime(entry.occurredAt)}</span>
                <span style={AUDIT_KIND_STYLE}>{entry.actionKind}</span>
                <span style={AUDIT_SUMMARY_STYLE}>{summarizeAuditEntry(entry)}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}

interface MetricProps {
  readonly label: string;
  readonly value: string;
}

function Metric(props: MetricProps): ReactElement {
  return (
    <div style={METRIC_STYLE}>
      <dt style={METRIC_LABEL_STYLE}>{props.label}</dt>
      <dd style={METRIC_VALUE_STYLE}>{props.value}</dd>
    </div>
  );
}

interface StatusBadgeProps {
  readonly status: ExecutionRunStatus | ExecutionNodeStatus;
}

function StatusBadge(props: StatusBadgeProps): ReactElement {
  return (
    <span data-status={props.status} style={buildStatusBadgeStyle(props.status)}>
      {props.status}
    </span>
  );
}

interface NodeRowProps {
  readonly node: ExecutionRunNode;
  readonly selected: boolean;
  readonly onSelect: (nodeId: string) => void;
}

function NodeRow(props: NodeRowProps): ReactElement {
  const { node } = props;
  return (
    <li data-execution-node-id={node.id}>
      <button
        type="button"
        data-execution-node-selected={props.selected}
        aria-pressed={props.selected}
        onClick={() => props.onSelect(node.id)}
        style={buildNodeRowStyle(node.status, props.selected)}
      >
        <div style={NODE_HEADER_STYLE}>
          <span style={NODE_TITLE_STYLE}>
            {node.laneId ?? shortId(node.id)} / {node.kind}
          </span>
          <StatusBadge status={node.status} />
        </div>
        <div style={NODE_META_STYLE}>
          <span>{node.role}</span>
          <span>{node.runtime}</span>
          <span>{node.sandboxMode}</span>
          <span>wave {node.waveIndex ?? "n/a"}</span>
        </div>
        <div style={NODE_META_STYLE}>
          <span>target {node.targetStarId}</span>
          {node.worktreePath !== null ? (
            <span title={node.worktreePath}>{shortPath(node.worktreePath)}</span>
          ) : null}
          {node.dependsOnNodeIds.length > 0 ? (
            <span>deps {node.dependsOnNodeIds.map(shortId).join(", ")}</span>
          ) : null}
        </div>
      </button>
    </li>
  );
}

function resolveWindowExecutionRunApi(): ExecutionRunWorkspaceApi | null {
  if (typeof window === "undefined") {
    return null;
  }
  const api = window.andromeda?.executionRun;
  if (
    api === undefined ||
    typeof api.listRuns !== "function" ||
    typeof api.getRun !== "function" ||
    typeof api.inspectAudit !== "function" ||
    typeof api.createSingleRun !== "function" ||
    typeof api.startNode !== "function" ||
    typeof api.followUpNode !== "function" ||
    typeof api.completeNode !== "function" ||
    typeof api.abortNode !== "function" ||
    typeof api.abortRun !== "function" ||
    typeof api.revealWorktree !== "function" ||
    typeof api.mergeWorktree !== "function" ||
    typeof api.discardWorktree !== "function" ||
    typeof api.onEvent !== "function"
  ) {
    return null;
  }
  return api;
}

function sortRuns(runs: readonly ExecutionRun[]): readonly ExecutionRun[] {
  return [...runs].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function resolveSelectedRunId(
  runs: readonly ExecutionRun[],
  requestedRunId: string | null
): string | null {
  if (requestedRunId !== null && runs.some((run) => run.id === requestedRunId)) {
    return requestedRunId;
  }
  return runs[0]?.id ?? null;
}

interface NodeWaveGroup {
  readonly label: string;
  readonly sortIndex: number;
  readonly nodes: readonly ExecutionRunNode[];
}

function groupNodesByWave(nodes: readonly ExecutionRunNode[]): readonly NodeWaveGroup[] {
  const groups = new Map<string, { label: string; sortIndex: number; nodes: ExecutionRunNode[] }>();
  for (const node of nodes) {
    const key = node.waveIndex === null ? "unassigned" : String(node.waveIndex);
    const label = node.waveIndex === null ? "Unassigned" : `Wave ${node.waveIndex}`;
    const existing =
      groups.get(key) ?? {
        label,
        sortIndex: node.waveIndex ?? Number.MAX_SAFE_INTEGER,
        nodes: []
      };
    existing.nodes.push(node);
    groups.set(key, existing);
  }
  return [...groups.values()]
    .sort((left, right) => left.sortIndex - right.sortIndex)
    .map((group) => ({
      label: group.label,
      sortIndex: group.sortIndex,
      nodes: [...group.nodes].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    }));
}

function isTerminalRunStatus(status: ExecutionRunStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

function isTerminalNodeStatus(status: ExecutionNodeStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

function isRunnableNodeStatus(status: ExecutionNodeStatus): boolean {
  return status === "draft" || status === "planned" || status === "awaiting" || status === "blocked";
}

function isCompletableNodeStatus(status: ExecutionNodeStatus): boolean {
  return status === "awaiting" || status === "running";
}

function isFollowUpNodeStatus(status: ExecutionNodeStatus): boolean {
  return status === "awaiting" || status === "blocked";
}

function isActiveNodeStatus(status: ExecutionNodeStatus): boolean {
  return (
    status === "running" ||
    status === "awaiting" ||
    status === "reviewing" ||
    status === "blocked"
  );
}

function statusAccent(status: ExecutionRunStatus | ExecutionNodeStatus): string {
  switch (status) {
    case "running":
    case "reviewing":
      return TOKEN_FOCUS_RING;
    case "awaiting":
    case "blocked":
      return TOKEN_APPROVAL_REQUIRED;
    case "succeeded":
      return TOKEN_STATUS_READY_TEXT;
    case "failed":
    case "aborted":
    case "cancelled":
      return TOKEN_DENIED;
    case "planned":
    case "draft":
    default:
      return TOKEN_TEXT_SECONDARY;
  }
}

function formatTarget(target: FleetTarget): string {
  switch (target.kind) {
    case "home":
      return "Home";
    case "project":
      return `Project ${target.starId}`;
    case "newProject":
      return `New project ${target.name}`;
  }
}

function formatTopology(run: ExecutionRun): string {
  return `${run.topology.waves.length} wave(s), ${run.topology.rootNodeIds.length} root(s)`;
}

function formatCompactDate(iso: string): string {
  if (iso.length < 16) {
    return iso;
  }
  return iso.slice(0, 16).replace("T", " ");
}

function formatTime(iso: string): string {
  if (iso.length < 19) {
    return iso;
  }
  return iso.slice(11, 19);
}

function shortId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8);
}

function shortPath(path: string): string {
  const parts = path.split(/[/\\]/u);
  return parts.length <= 3 ? path : `.../${parts.slice(-2).join("/")}`;
}

function summarizeAuditEntry(entry: MissionAuditEntry): string {
  const payload = entry.payload as Record<string, unknown>;
  const message = pickPayloadString(payload, ["message", "summary", "error", "command", "prompt"]);
  if (message !== null) {
    return truncate(message, 96);
  }
  if (typeof payload["kind"] === "string") {
    return payload["kind"];
  }
  if (typeof payload["subkind"] === "string") {
    return payload["subkind"];
  }
  return entry.actor.id === null ? entry.actor.kind : `${entry.actor.kind}:${entry.actor.id}`;
}

function pickPayloadString(
  payload: Readonly<Record<string, unknown>>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return null;
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 3)}...`;
}

const TOKEN_TEXT_PRIMARY = readDesignTokenValue("appChrome.textPrimary");
const TOKEN_TEXT_SECONDARY = readDesignTokenValue("appChrome.textSecondary");
const TOKEN_SHELL_SURFACE = readDesignTokenValue("appChrome.shellSurface");
const TOKEN_PANEL_SURFACE = readDesignTokenValue("appChrome.panelSurface");
const TOKEN_CONTROL_SURFACE = readDesignTokenValue("appChrome.controlSurface");
const TOKEN_CONTROL_SURFACE_HOVER = readDesignTokenValue("appChrome.controlSurfaceHover");
const TOKEN_PANEL_BORDER = readDesignTokenValue("appChrome.panelBorder");
const TOKEN_HAIRLINE = readDesignTokenValue("appChrome.hairline");
const TOKEN_FOCUS_RING = readDesignTokenValue("appChrome.focusRing");
const TOKEN_STATUS_READY_SURFACE = readDesignTokenValue("appChrome.statusReadySurface");
const TOKEN_STATUS_READY_TEXT = readDesignTokenValue("appChrome.statusReadyText");
const TOKEN_APPROVAL_REQUIRED = readDesignTokenValue("safetyStates.approvalRequired");
const TOKEN_DENIED = readDesignTokenValue("safetyStates.denied");
const TOKEN_PANEL_PADDING = readDesignTokenValue("appLayout.panelPadding");
const TOKEN_PANEL_RADIUS = readDesignTokenValue("appLayout.panelRadius");
const TOKEN_PANEL_BORDER_WIDTH = readDesignTokenValue("appLayout.panelBorderWidth");
const TOKEN_ROW_GAP = readDesignTokenValue("appLayout.rowGap");
const TOKEN_LABEL_SIZE = readDesignTokenValue("appTypography.labelSize");
const TOKEN_BODY_SIZE = readDesignTokenValue("appTypography.bodySize");
const TOKEN_CAPTION_SIZE = readDesignTokenValue("appTypography.captionSize");

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: TOKEN_ROW_GAP,
  minWidth: 0,
  color: TOKEN_TEXT_PRIMARY
};

const HEADER_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: TOKEN_ROW_GAP
};

const TITLE_GROUP_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
  gap: "3px"
};

const WORKSPACE_TITLE_STYLE: CSSProperties = {
  margin: 0,
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "1rem",
  fontWeight: 700,
  letterSpacing: 0
};

const WORKSPACE_GRID_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(240px, 0.38fr) minmax(0, 0.62fr)",
  gap: TOKEN_ROW_GAP,
  minWidth: 0,
  alignItems: "start"
};

const LIST_PANEL_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: TOKEN_ROW_GAP,
  padding: TOKEN_PANEL_PADDING,
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: TOKEN_PANEL_RADIUS,
  backgroundColor: TOKEN_PANEL_SURFACE,
  minWidth: 0
};

const DETAIL_PANEL_STYLE: CSSProperties = {
  ...LIST_PANEL_STYLE,
  overflow: "hidden"
};

const EMPTY_PANEL_STYLE: CSSProperties = {
  ...LIST_PANEL_STYLE,
  backgroundColor: TOKEN_PANEL_SURFACE
};

const SECTION_HEADER_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: "8px"
};

const SECTION_HEADING_STYLE: CSSProperties = {
  margin: 0,
  color: TOKEN_TEXT_PRIMARY,
  fontSize: TOKEN_LABEL_SIZE,
  fontWeight: 700,
  letterSpacing: "0.12em",
  textTransform: "uppercase"
};

const DETAIL_HEADER_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-start",
  gap: TOKEN_ROW_GAP
};

const RUN_CONTROL_BAR_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  flexWrap: "wrap",
  gap: TOKEN_ROW_GAP
};

const RUN_CONTROL_CONTEXT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "3px",
  minWidth: 0
};

const FOLLOW_UP_FORM_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(160px, 1fr) auto",
  flex: "1 1 280px",
  gap: "6px",
  minWidth: 0
};

const RUN_CONTROL_BUTTONS_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  alignItems: "center",
  flexWrap: "wrap",
  gap: "6px"
};

const CREATE_RUN_FORM_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "7px",
  padding: "8px",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_SHELL_SURFACE
};

const CREATE_RUN_FIELD_GRID_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 0.58fr) minmax(0, 0.42fr)",
  gap: "6px",
  minWidth: 0
};

const FIELD_LABEL_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "4px",
  minWidth: 0,
  color: TOKEN_TEXT_SECONDARY,
  fontSize: "0.68rem",
  fontWeight: 700,
  letterSpacing: "0.08em",
  textTransform: "uppercase"
};

const CONTROL_LABEL_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: "0.68rem",
  letterSpacing: "0.08em",
  textTransform: "uppercase"
};

const CONTROL_VALUE_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontSize: TOKEN_CAPTION_SIZE,
  fontWeight: 700
};

const DETAIL_TITLE_STYLE: CSSProperties = {
  margin: 0,
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "0.98rem",
  fontWeight: 700,
  letterSpacing: 0
};

const SUMMARY_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: TOKEN_CAPTION_SIZE,
  lineHeight: 1.35
};

const BODY_COPY_STYLE: CSSProperties = {
  margin: 0,
  color: TOKEN_TEXT_SECONDARY,
  fontSize: TOKEN_BODY_SIZE,
  lineHeight: 1.5
};

const EMPTY_HINT_STYLE: CSSProperties = {
  ...BODY_COPY_STYLE,
  fontSize: TOKEN_CAPTION_SIZE
};

const ERROR_STYLE: CSSProperties = {
  padding: "8px 10px",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_DENIED}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE,
  color: TOKEN_TEXT_PRIMARY,
  fontSize: TOKEN_CAPTION_SIZE
};

const LIST_RESET_STYLE: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "flex",
  flexDirection: "column",
  gap: "6px"
};

const RUN_TITLE_STYLE: CSSProperties = {
  display: "block",
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "0.88rem",
  fontWeight: 700,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  textAlign: "left"
};

const RUN_META_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "8px",
  color: TOKEN_TEXT_SECONDARY,
  fontSize: TOKEN_CAPTION_SIZE,
  lineHeight: 1.35
};

const METRIC_GRID_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
  gap: "6px",
  margin: 0
};

const METRIC_STYLE: CSSProperties = {
  padding: "8px",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE,
  minWidth: 0
};

const METRIC_LABEL_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: "0.68rem",
  letterSpacing: "0.08em",
  textTransform: "uppercase"
};

const METRIC_VALUE_STYLE: CSSProperties = {
  margin: "3px 0 0 0",
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "0.9rem",
  fontWeight: 700
};

const DETAIL_SECTION_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px"
};

const WAVE_GROUP_STYLE: CSSProperties = {
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  padding: "8px",
  backgroundColor: TOKEN_SHELL_SURFACE
};

const WAVE_HEADER_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  marginBottom: "6px",
  gap: "8px"
};

const WAVE_TITLE_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontSize: TOKEN_CAPTION_SIZE,
  fontWeight: 700
};

const NODE_LIST_STYLE: CSSProperties = {
  ...LIST_RESET_STYLE,
  gap: "5px"
};

const NODE_HEADER_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: "8px"
};

const NODE_TITLE_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontSize: TOKEN_CAPTION_SIZE,
  fontWeight: 700
};

const NODE_META_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "8px",
  color: TOKEN_TEXT_SECONDARY,
  fontSize: "0.72rem",
  lineHeight: 1.35
};

const AUDIT_LIST_STYLE: CSSProperties = {
  ...LIST_RESET_STYLE,
  maxHeight: "260px",
  overflow: "auto",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_SHELL_SURFACE,
  gap: 0
};

const AUDIT_ROW_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "64px minmax(96px, 0.34fr) minmax(0, 0.66fr)",
  gap: "8px",
  padding: "5px 8px",
  borderBottom: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  fontFamily: MONO_FONT_STACK,
  fontSize: "0.72rem",
  lineHeight: 1.35
};

const AUDIT_TIME_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY
};

const AUDIT_KIND_STYLE: CSSProperties = {
  color: TOKEN_STATUS_READY_TEXT,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap"
};

const AUDIT_SUMMARY_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap"
};

type ActionButtonTone = "primary" | "neutral" | "danger";

function buildActionButtonStyle(disabled: boolean, tone: ActionButtonTone): CSSProperties {
  const borderColor =
    tone === "danger" ? TOKEN_DENIED : tone === "primary" ? TOKEN_FOCUS_RING : TOKEN_PANEL_BORDER;
  const backgroundColor = tone === "primary" ? TOKEN_STATUS_READY_SURFACE : TOKEN_CONTROL_SURFACE;
  const color =
    tone === "danger"
      ? TOKEN_DENIED
      : tone === "primary"
        ? TOKEN_STATUS_READY_TEXT
        : TOKEN_TEXT_PRIMARY;
  return {
    minHeight: "30px",
    padding: "0 12px",
    border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${disabled ? TOKEN_PANEL_BORDER : borderColor}`,
    borderRadius: "4px",
    backgroundColor,
    color: disabled ? TOKEN_TEXT_SECONDARY : color,
    cursor: disabled ? "not-allowed" : "pointer",
    fontFamily: "inherit",
    fontSize: TOKEN_CAPTION_SIZE,
    fontWeight: 700
  };
}

function buildFollowUpInputStyle(disabled: boolean): CSSProperties {
  return buildTextInputStyle(disabled);
}

function buildTextInputStyle(disabled: boolean): CSSProperties {
  return {
    minWidth: 0,
    minHeight: "30px",
    padding: "0 10px",
    border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${disabled ? TOKEN_PANEL_BORDER : TOKEN_FOCUS_RING}`,
    borderRadius: "4px",
    backgroundColor: disabled ? TOKEN_PANEL_SURFACE : TOKEN_CONTROL_SURFACE,
    color: disabled ? TOKEN_TEXT_SECONDARY : TOKEN_TEXT_PRIMARY,
    fontFamily: "inherit",
    fontSize: TOKEN_CAPTION_SIZE,
    outline: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`
  };
}

function buildRunRowStyle(status: ExecutionRunStatus, active: boolean): CSSProperties {
  return {
    width: "100%",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "8px 10px",
    border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${active ? TOKEN_FOCUS_RING : statusAccent(status)}`,
    borderLeftWidth: "3px",
    borderRadius: "4px",
    backgroundColor: active ? TOKEN_CONTROL_SURFACE_HOVER : TOKEN_CONTROL_SURFACE,
    cursor: "pointer",
    textAlign: "left"
  };
}

function buildStatusBadgeStyle(status: ExecutionRunStatus | ExecutionNodeStatus): CSSProperties {
  const accent = statusAccent(status);
  return {
    display: "inline-flex",
    alignItems: "center",
    minHeight: "18px",
    padding: "0 6px",
    border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${accent}`,
    borderRadius: "3px",
    backgroundColor: TOKEN_PANEL_SURFACE,
    color: accent,
    fontSize: "0.68rem",
    fontWeight: 700,
    lineHeight: 1,
    textTransform: "uppercase"
  };
}

function buildNodeRowStyle(status: ExecutionNodeStatus, active: boolean): CSSProperties {
  return {
    width: "100%",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "7px 8px",
    border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${active ? TOKEN_FOCUS_RING : statusAccent(status)}`,
    borderLeftWidth: "3px",
    borderRadius: "4px",
    backgroundColor: active ? TOKEN_CONTROL_SURFACE_HOVER : TOKEN_CONTROL_SURFACE,
    color: TOKEN_TEXT_PRIMARY,
    cursor: "pointer",
    fontFamily: "inherit",
    textAlign: "left"
  };
}
