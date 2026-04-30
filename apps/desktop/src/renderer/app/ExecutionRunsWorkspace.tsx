import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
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
  MissionAuditEntry,
  ProjectCatalogEntry
} from "@andromeda/shared/domain/types";
import type {
  ExecutionRunAbortRunRequestPayload,
  ExecutionRunCreateSingleRunRequestPayload,
  ExecutionRunFollowUpNodeRequestPayload,
  ExecutionRunPreviewGitInitResponsePayload,
  ExecutionRunInspectAuditRequestPayload,
  ExecutionRunEventPayload,
  ExecutionRunNodeCommandRequestPayload,
  ExecutionRunNodeCommandResponsePayload,
  ExecutionRunPreloadApi,
  ExecutionRunWithNodesPayload
} from "@andromeda/shared/ipc/executionRunChannels";

import { FleetOrchestrator, type FleetLaunchResult } from "./FleetOrchestrator";

const DEFAULT_REFRESH_INTERVAL_MS = 4_000;
const DEFAULT_AUDIT_LIMIT = 120;
const MONO_FONT_STACK = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

export type ExecutionRunWorkspaceApi = Pick<
  ExecutionRunPreloadApi,
  | "listRuns"
  | "getRun"
  | "inspectAudit"
  | "createSingleRun"
  | "previewGitInit"
  | "initializeGit"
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

type ExecutionRunGitInitApi = Pick<
  ExecutionRunPreloadApi,
  "previewGitInit" | "initializeGit"
>;

type ExecutionNodeLifecycleCommandKind = "start" | "complete" | "abort";
type ExecutionNodeWorktreeCommandKind = "revealWorktree" | "mergeWorktree" | "discardWorktree";
type ExecutionNodeCommandKind =
  | ExecutionNodeLifecycleCommandKind
  | ExecutionNodeWorktreeCommandKind
  | "followUp";
type ExecutionRunCommandKind = "create" | "abort";
type DeploymentMode = "single" | "fleet";
type SingleRunTargetMode = "existingProject" | "newProject";

export interface CreateSingleExecutionRunDraft {
  readonly title: string;
  readonly targetMode?: SingleRunTargetMode;
  readonly targetStarId: string;
  readonly newProjectName?: string;
  readonly repoLocation?: string;
  readonly prompt: string;
}

type GitInitPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "needsInit"; readonly projectId: string; readonly rawError: string }
  | { readonly kind: "previewing"; readonly projectId: string }
  | {
      readonly kind: "previewLoaded";
      readonly projectId: string;
      readonly preview: ExecutionRunPreviewGitInitResponsePayload;
    }
  | { readonly kind: "initializing"; readonly projectId: string }
  | { readonly kind: "retrying"; readonly projectId: string; readonly commitSha: string };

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
  readonly gitInitApi?: ExecutionRunGitInitApi;
  readonly catalog?: readonly ProjectCatalogEntry[];
  readonly composerStarId?: string | null;
  readonly catalogRoot?: string;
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
  const selectedRunId =
    options.executionRunId === undefined
      ? null
      : resolveSelectedRunId(runs, options.executionRunId);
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
  const gitInitApi = props.gitInitApi ?? resolveWindowGitInitApi();
  const initialRuns = props.initialRuns ?? [];
  const hasInitialSnapshot =
    initialRuns.length > 0 ||
    props.initialDetail !== undefined ||
    (props.initialAuditEntries?.length ?? 0) > 0;

  const [runs, setRuns] = useState<readonly ExecutionRun[]>(() => sortRuns(initialRuns));
  const [selectedRunId, setSelectedRunId] = useState<string | null>(() =>
    props.initialSelectedRunId ??
    props.initialDetail?.run.id ??
    null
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
    targetMode: "existingProject",
    targetStarId: props.composerStarId ?? "",
    newProjectName: "",
    repoLocation: props.catalogRoot ?? "",
    prompt: ""
  });
  const selectedRunIdRef = useRef<string | null>(
    props.initialSelectedRunId ?? props.initialDetail?.run.id ?? null
  );
  const [deploymentMode, setDeploymentMode] = useState<DeploymentMode>("single");
  const [followUpPrompt, setFollowUpPrompt] = useState<string>("");
  const [gitInit, setGitInit] = useState<GitInitPhase>({ kind: "idle" });
  const [gitInitError, setGitInitError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(() => api !== null && !hasInitialSnapshot);
  const [nodeCommandInFlight, setNodeCommandInFlight] =
    useState<ExecutionNodeCommandKind | null>(null);
  const [runCommandInFlight, setRunCommandInFlight] = useState<ExecutionRunCommandKind | null>(
    null
  );
  const [auditRefreshing, setAuditRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    selectedRunIdRef.current = selectedRunId;
  }, [selectedRunId]);

  const refresh = useCallback(
    async (
      requestedRunId: string | null = selectedRunIdRef.current,
      options: { readonly showLoading?: boolean } = {}
    ): Promise<void> => {
      if (api === null) {
        return;
      }
      const showLoading = options.showLoading ?? true;
      if (showLoading) {
        setLoading(true);
      }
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
    [api, props.auditLimit]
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
    async (command: ExecutionNodeLifecycleCommandKind): Promise<boolean> => {
      if (
        api === null ||
        detail === null ||
        selectedNode === null ||
        loading ||
        nodeCommandInFlight !== null ||
        runCommandInFlight !== null ||
        auditRefreshing
      ) {
        return false;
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
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (command === "start" && isNotGitRepoError(message)) {
          setGitInit({
            kind: "needsInit",
            projectId: selectedNode.targetStarId,
            rawError: message
          });
          setGitInitError(null);
          setError(null);
        } else {
          setError(message);
        }
        return false;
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

  const handleLoadGitInitPreview = useCallback(async (): Promise<void> => {
    if (gitInit.kind !== "needsInit") {
      return;
    }
    if (gitInitApi === null) {
      setGitInitError("ExecutionRun preload API is unavailable. Restart the desktop app.");
      return;
    }
    const projectId = gitInit.projectId;
    setGitInit({ kind: "previewing", projectId });
    setGitInitError(null);
    try {
      const response = await gitInitApi.previewGitInit({
        projectId,
        gitignoreContent: ""
      });
      if (!response.ok) {
        setGitInitError(`Preview failed: ${response.error}`);
        setGitInit({ kind: "needsInit", projectId, rawError: gitInit.rawError });
        return;
      }
      setGitInit({ kind: "previewLoaded", projectId, preview: response.data });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setGitInitError(`Unexpected preview error: ${message}`);
      setGitInit({ kind: "needsInit", projectId, rawError: gitInit.rawError });
    }
  }, [gitInit, gitInitApi]);

  const handleConfirmGitInit = useCallback(async (): Promise<void> => {
    if (gitInit.kind !== "needsInit" && gitInit.kind !== "previewLoaded") {
      return;
    }
    if (gitInitApi === null) {
      setGitInitError("ExecutionRun preload API is unavailable. Restart the desktop app.");
      return;
    }
    const projectId = gitInit.projectId;
    setGitInit({ kind: "initializing", projectId });
    setGitInitError(null);
    try {
      let gitignoreContent =
        gitInit.kind === "previewLoaded" ? gitInit.preview.suggestedGitignore : "";
      if (gitignoreContent.length === 0) {
        const previewResponse = await gitInitApi.previewGitInit({
          projectId,
          gitignoreContent: ""
        });
        if (!previewResponse.ok) {
          setGitInitError(`Could not load .gitignore suggestion: ${previewResponse.error}`);
          setGitInit({ kind: "needsInit", projectId, rawError: "" });
          return;
        }
        gitignoreContent = previewResponse.data.suggestedGitignore;
      }

      const initResponse = await gitInitApi.initializeGit({
        projectId,
        gitignoreContent
      });
      if (!initResponse.ok) {
        setGitInitError(`git init failed: ${initResponse.error}`);
        setGitInit({ kind: "needsInit", projectId, rawError: "" });
        return;
      }

      setGitInit({
        kind: "retrying",
        projectId,
        commitSha: initResponse.data.initialCommitSha
      });
      const started = await runSelectedNodeCommand("start");
      if (started) {
        setGitInit({ kind: "idle" });
        setGitInitError(null);
      } else {
        setGitInit((current) => (current.kind === "retrying" ? { kind: "idle" } : current));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setGitInitError(`Unexpected init error: ${message}`);
      setGitInit({ kind: "needsInit", projectId, rawError: "" });
    }
  }, [gitInit, gitInitApi, runSelectedNodeCommand]);

  const handleCancelGitInit = useCallback((): void => {
    setGitInit({ kind: "idle" });
    setGitInitError(null);
  }, []);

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

  const openRunTelemetry = useCallback(
    (executionRunId: string): void => {
      setSelectedRunId(executionRunId);
      setDetail(null);
      setAuditEntries([]);
      setSelectedNodeId(null);
      void refresh(executionRunId);
    },
    [refresh]
  );

  const closeRunTelemetry = useCallback((): void => {
    setSelectedRunId(null);
    setDetail(null);
    setAuditEntries([]);
    setSelectedNodeId(null);
    setFollowUpPrompt("");
  }, []);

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
      let effectiveState = state;
      const firstNode = state.nodes[0] ?? null;
      let startError: string | null = null;
      if (firstNode !== null) {
        const startResponse = await api.startNode({
          executionRunId: state.run.id,
          executionNodeId: firstNode.id
        });
        if (startResponse.ok) {
          effectiveState = applyNodeCommandResponseToState(state, startResponse.data);
        } else {
          startError = `executionRun:startNode failed: ${startResponse.error}`;
          if (isNotGitRepoError(startError)) {
            setGitInit({
              kind: "needsInit",
              projectId: firstNode.targetStarId,
              rawError: startError
            });
            setGitInitError(null);
            startError = null;
          }
        }
      }
      setCreateDraft({
        title: "",
        targetMode: "existingProject",
        targetStarId: props.composerStarId ?? "",
        newProjectName: "",
        repoLocation: createDraft.repoLocation ?? props.catalogRoot ?? "",
        prompt: ""
      });
      setRuns((current) =>
        sortRuns([
          ...current.filter((run) => run.id !== effectiveState.run.id),
          effectiveState.run
        ])
      );
      setSelectedRunId(effectiveState.run.id);
      setDetail(effectiveState);
      setSelectedNodeId(effectiveState.nodes[0]?.id ?? null);
      setAuditEntries([]);
      setError(startError);
      await refresh(effectiveState.run.id, { showLoading: false });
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
    props.catalogRoot,
    props.composerStarId,
    refresh,
    runCommandInFlight
  ]);

  const handleFleetLaunched = useCallback(
    (result: FleetLaunchResult): void => {
      if (result.kind !== "executionRun") {
        return;
      }
      setSelectedRunId(result.id);
      setDetail(null);
      setAuditEntries([]);
      setSelectedNodeId(null);
      setDeploymentMode("single");
      void refresh(result.id);
    },
    [refresh]
  );

  useEffect(() => {
    if (api === null) {
      return;
    }
    let cancelled = false;
    const tick = async (): Promise<void> => {
      if (cancelled) {
        return;
      }
      await refresh(selectedRunIdRef.current, { showLoading: false });
    };
    void refresh(selectedRunIdRef.current, { showLoading: !hasInitialSnapshot });
    const handle = setInterval(() => {
      void tick();
    }, props.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(handle);
    };
  }, [api, hasInitialSnapshot, props.refreshIntervalMs, refresh]);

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
    setGitInit({ kind: "idle" });
    setGitInitError(null);
  }, [selectedNodeId]);

  useEffect(() => {
    if (props.composerStarId === undefined || props.composerStarId === null) {
      return;
    }
    setCreateDraft((current) =>
      current.targetMode === "existingProject" && current.targetStarId.trim().length === 0
        ? { ...current, targetStarId: props.composerStarId ?? "" }
        : current
    );
  }, [props.composerStarId]);

  useEffect(() => {
    if (props.catalogRoot === undefined || props.catalogRoot.trim().length === 0) {
      return;
    }
    setCreateDraft((current) =>
      (current.repoLocation ?? "").trim().length === 0
        ? { ...current, repoLocation: props.catalogRoot ?? "" }
        : current
    );
  }, [props.catalogRoot]);

  useEffect(() => {
    if (api === null) {
      return;
    }
    return api.onEvent((event) => {
      setRuns((current) => applyExecutionRunEventToRuns(current, event));
      setDetail((current) => applyExecutionRunEventToDetail(current, event));
      if (event.type === "node.changed" && event.executionRunId === selectedRunId) {
        setSelectedNodeId((current) => current ?? event.executionNodeId);
      }
    });
  }, [api, selectedRunId]);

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
          <h2 style={WORKSPACE_TITLE_STYLE}>Mission Control</h2>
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

      <div style={MISSION_CONTROL_STACK_STYLE}>
        <section aria-label="Execution run list" style={LIST_PANEL_STYLE}>
          <div style={SECTION_HEADER_STYLE}>
            <h3 style={SECTION_HEADING_STYLE}>Runs</h3>
            <span style={SUMMARY_STYLE}>{loading ? "loading" : `${sortedRuns.length} records`}</span>
          </div>
          <MissionControlDeploymentPanel
            mode={deploymentMode}
            catalog={props.catalog ?? []}
            composerStarId={props.composerStarId ?? null}
            catalogRoot={props.catalogRoot ?? ""}
            singleDraft={createDraft}
            disabled={api === null || anyOperationBusy}
            submittingSingle={runCommandInFlight === "create"}
            onModeChange={setDeploymentMode}
            onSingleDraftChange={setCreateDraft}
            onSingleSubmit={() => {
              void createSingleRun();
            }}
            onFleetLaunched={handleFleetLaunched}
          />
          {gitInit.kind !== "idle" ? (
            <GitInitAffordance
              phase={gitInit}
              error={gitInitError}
              onLoadPreview={() => {
                void handleLoadGitInitPreview();
              }}
              onConfirm={() => {
                void handleConfirmGitInit();
              }}
              onCancel={handleCancelGitInit}
            />
          ) : null}
          {sortedRuns.length === 0 ? (
            <p style={EMPTY_HINT_STYLE}>No execution runs yet.</p>
          ) : (
            <ul style={RUN_LIST_STYLE}>
              {sortedRuns.map((run) => {
                const active = run.id === selectedRunId;
                return (
                  <li
                    key={run.id}
                    data-execution-run-id={run.id}
                    data-active={active}
                    style={buildRunRowStyle(run.status, active)}
                  >
                    <div style={RUN_ROW_MAIN_STYLE}>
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
                    </div>
                    <button
                      type="button"
                      data-action="execution-runs-open-telemetry"
                      data-execution-run-id={run.id}
                      onClick={() => {
                        openRunTelemetry(run.id);
                      }}
                      style={buildActionButtonStyle(false, active ? "primary" : "neutral")}
                    >
                      Telemetry
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {selectedRunId !== null ? (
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
            onCloseTelemetry={closeRunTelemetry}
          />
        ) : null}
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
  readonly onCloseTelemetry: () => void;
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

function applyNodeCommandResponseToState(
  state: ExecutionRunWithNodesPayload,
  response: ExecutionRunNodeCommandResponsePayload
): ExecutionRunWithNodesPayload {
  return {
    run: response.run,
    nodes: [
      ...state.nodes.filter((node) => node.id !== response.node.id),
      response.node
    ].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  };
}

export function buildCreateSingleExecutionRunPayload(
  draft: CreateSingleExecutionRunDraft
): ExecutionRunCreateSingleRunRequestPayload {
  const title = draft.title.trim();
  const targetStarId = draft.targetStarId.trim();
  const newProjectName = (draft.newProjectName ?? "").trim();
  const repoLocation = (draft.repoLocation ?? "").trim();
  const prompt = draft.prompt.trim();
  if (title.length === 0) {
    throw new Error("executionRun:createSingleRun failed: title cannot be empty");
  }
  if (prompt.length === 0) {
    throw new Error("executionRun:createSingleRun failed: prompt cannot be empty");
  }
  if (draft.targetMode === "newProject") {
    if (newProjectName.length === 0) {
      throw new Error("executionRun:createSingleRun failed: new project name cannot be empty");
    }
    if (repoLocation.length === 0) {
      throw new Error("executionRun:createSingleRun failed: new project location cannot be empty");
    }
    return {
      title,
      target: { kind: "newProject", name: newProjectName, repoLocation },
      prompt
    };
  }
  if (targetStarId.length === 0) {
    throw new Error("executionRun:createSingleRun failed: targetStarId cannot be empty");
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

interface MissionControlDeploymentPanelProps {
  readonly mode: DeploymentMode;
  readonly catalog: readonly ProjectCatalogEntry[];
  readonly composerStarId: string | null;
  readonly catalogRoot: string;
  readonly singleDraft: CreateSingleExecutionRunDraft;
  readonly disabled: boolean;
  readonly submittingSingle: boolean;
  readonly onModeChange: (mode: DeploymentMode) => void;
  readonly onSingleDraftChange: (draft: CreateSingleExecutionRunDraft) => void;
  readonly onSingleSubmit: () => void;
  readonly onFleetLaunched: (result: FleetLaunchResult) => void;
}

function MissionControlDeploymentPanel(props: MissionControlDeploymentPanelProps): ReactElement {
  return (
    <section aria-label="Mission deployment" style={DEPLOYMENT_PANEL_STYLE}>
      <div role="tablist" aria-label="Deployment mode" style={DEPLOYMENT_MODE_SWITCHER_STYLE}>
        <button
          type="button"
          role="tab"
          aria-selected={props.mode === "single"}
          data-action="mission-control-mode-single"
          data-active={props.mode === "single"}
          onClick={() => props.onModeChange("single")}
          style={buildDeploymentModeButtonStyle(props.mode === "single")}
        >
          Single agent
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={props.mode === "fleet"}
          data-action="mission-control-mode-fleet"
          data-active={props.mode === "fleet"}
          onClick={() => props.onModeChange("fleet")}
          style={buildDeploymentModeButtonStyle(props.mode === "fleet")}
        >
          Fleet
        </button>
      </div>
      {props.mode === "single" ? (
        <CreateSingleRunForm
          draft={props.singleDraft}
          catalog={props.catalog}
          catalogRoot={props.catalogRoot}
          disabled={props.disabled}
          submitting={props.submittingSingle}
          onChange={props.onSingleDraftChange}
          onSubmit={props.onSingleSubmit}
        />
      ) : (
        <FleetOrchestrator
          catalog={props.catalog}
          catalogRoot={props.catalogRoot}
          composerStarId={props.composerStarId}
          onLaunched={props.onFleetLaunched}
        />
      )}
    </section>
  );
}

interface CreateSingleRunFormProps {
  readonly draft: CreateSingleExecutionRunDraft;
  readonly catalog: readonly ProjectCatalogEntry[];
  readonly catalogRoot: string;
  readonly disabled: boolean;
  readonly submitting: boolean;
  readonly onChange: (draft: CreateSingleExecutionRunDraft) => void;
  readonly onSubmit: () => void;
}

function CreateSingleRunForm(props: CreateSingleRunFormProps): ReactElement {
  const title = props.draft.title.trim();
  const targetMode = props.draft.targetMode ?? "existingProject";
  const targetStarId = props.draft.targetStarId.trim();
  const newProjectName = (props.draft.newProjectName ?? "").trim();
  const repoLocation = (props.draft.repoLocation ?? props.catalogRoot).trim();
  const prompt = props.draft.prompt.trim();
  const projectOptions = props.catalog.filter((project) => project.lifecycle !== "dormant");
  const targetReady =
    targetMode === "existingProject"
      ? targetStarId.length > 0
      : newProjectName.length > 0 && repoLocation.length > 0;
  const submitDisabled =
    props.disabled || title.length === 0 || !targetReady || prompt.length === 0;
  const submitLabel =
    targetMode === "newProject"
      ? props.submitting
        ? "Creating project"
        : "Create project and launch"
      : props.submitting
        ? "Launching"
        : "Launch single agent";

  return (
    <form
      aria-label="Create execution run"
      style={SINGLE_RUN_FORM_STYLE}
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
        <div style={FIELD_LABEL_STYLE}>
          <span>Target</span>
          <div role="tablist" aria-label="Single agent target" style={TARGET_MODE_SWITCHER_STYLE}>
            <button
              type="button"
              role="tab"
              aria-selected={targetMode === "existingProject"}
              data-action="execution-runs-target-existing-project"
              data-active={targetMode === "existingProject"}
              disabled={props.disabled}
              onClick={() =>
                props.onChange({ ...props.draft, targetMode: "existingProject" })
              }
              style={buildTargetModeButtonStyle(
                targetMode === "existingProject",
                props.disabled
              )}
            >
              Existing
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={targetMode === "newProject"}
              data-action="execution-runs-target-new-project"
              data-active={targetMode === "newProject"}
              disabled={props.disabled}
              onClick={() =>
                props.onChange({
                  ...props.draft,
                  targetMode: "newProject",
                  repoLocation:
                    (props.draft.repoLocation ?? "").trim().length > 0
                      ? props.draft.repoLocation ?? props.catalogRoot
                      : props.catalogRoot
                })
              }
              style={buildTargetModeButtonStyle(
                targetMode === "newProject",
                props.disabled
              )}
            >
              New
            </button>
          </div>
        </div>
      </div>
      {targetMode === "existingProject" ? (
        <label style={FIELD_LABEL_STYLE}>
          <span>Project</span>
          {projectOptions.length > 0 ? (
            <select
              aria-label="Project target"
              data-input="execution-runs-create-target"
              value={props.draft.targetStarId}
              disabled={props.disabled}
              onChange={(event) =>
                props.onChange({ ...props.draft, targetStarId: event.currentTarget.value })
              }
              style={buildTextInputStyle(props.disabled)}
            >
              <option value="">Select...</option>
              {projectOptions.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          ) : (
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
          )}
        </label>
      ) : (
        <div style={CREATE_RUN_FIELD_GRID_STYLE}>
          <label style={FIELD_LABEL_STYLE}>
            <span>Project name</span>
            <input
              aria-label="New project name"
              data-input="execution-runs-create-new-project-name"
              value={props.draft.newProjectName ?? ""}
              disabled={props.disabled}
              onChange={(event) =>
                props.onChange({ ...props.draft, newProjectName: event.currentTarget.value })
              }
              style={buildTextInputStyle(props.disabled)}
            />
          </label>
          <label style={FIELD_LABEL_STYLE}>
            <span>Parent folder</span>
            <input
              aria-label="New project parent folder"
              data-input="execution-runs-create-new-project-location"
              value={props.draft.repoLocation ?? props.catalogRoot}
              disabled={props.disabled}
              onChange={(event) =>
                props.onChange({ ...props.draft, repoLocation: event.currentTarget.value })
              }
              style={buildTextInputStyle(props.disabled)}
            />
          </label>
        </div>
      )}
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
        {submitLabel}
      </button>
    </form>
  );
}

function GitInitAffordance(props: {
  readonly phase: Exclude<GitInitPhase, { readonly kind: "idle" }>;
  readonly error: string | null;
  readonly onLoadPreview: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const busy =
    props.phase.kind === "previewing" ||
    props.phase.kind === "initializing" ||
    props.phase.kind === "retrying";
  const headline = gitInitHeadline(props.phase);
  const description = gitInitDescription(props.phase);

  return (
    <section
      aria-label="Initialize git for project"
      data-component="andromeda-execution-run-git-init"
      data-phase={props.phase.kind}
      style={GIT_INIT_PANEL_STYLE}
    >
      <div style={RUN_ROW_MAIN_STYLE}>
        <strong style={NODE_TITLE_STYLE}>{headline}</strong>
        <span style={BODY_COPY_STYLE}>{description}</span>
      </div>

      {props.phase.kind === "previewLoaded" && props.phase.preview.filesToCommit.length > 0 ? (
        <ul style={GIT_INIT_FILE_LIST_STYLE}>
          {props.phase.preview.filesToCommit.map((file) => (
            <li key={file} style={GIT_INIT_FILE_ROW_STYLE}>
              {file}
            </li>
          ))}
        </ul>
      ) : null}

      {props.phase.kind === "previewLoaded" ? (
        <details style={SUMMARY_STYLE}>
          <summary style={DETAILS_SUMMARY_STYLE}>Suggested .gitignore</summary>
          <pre style={GITIGNORE_PREVIEW_STYLE}>{props.phase.preview.suggestedGitignore}</pre>
        </details>
      ) : null}

      <div style={RUN_CONTROL_BUTTONS_STYLE}>
        {props.phase.kind === "needsInit" || props.phase.kind === "previewLoaded" ? (
          <>
            <button
              type="button"
              data-action="execution-runs-git-init-confirm"
              onClick={props.onConfirm}
              disabled={busy}
              style={buildActionButtonStyle(busy, "primary")}
            >
              Initialize git and retry start
            </button>
            {props.phase.kind === "needsInit" ? (
              <button
                type="button"
                data-action="execution-runs-git-init-preview"
                onClick={props.onLoadPreview}
                disabled={busy}
                style={buildActionButtonStyle(busy, "neutral")}
              >
                Preview commit
              </button>
            ) : null}
            <button
              type="button"
              data-action="execution-runs-git-init-cancel"
              onClick={props.onCancel}
              disabled={busy}
              style={buildActionButtonStyle(busy, "neutral")}
            >
              Cancel
            </button>
          </>
        ) : null}
      </div>

      {props.error !== null ? (
        <div role="alert" style={ERROR_STYLE}>
          {props.error}
        </div>
      ) : null}
    </section>
  );
}

export function ExecutionRunDetailPanel(props: ExecutionRunDetailPanelProps): ReactElement {
  if (props.selectedRunId === null) {
    return (
      <section aria-label="Mission telemetry" style={DETAIL_PANEL_STYLE}>
        <h3 style={SECTION_HEADING_STYLE}>Mission telemetry</h3>
        <p style={EMPTY_HINT_STYLE}>Open telemetry from a run to inspect nodes and audit events.</p>
      </section>
    );
  }

  if (props.detail === null) {
    return (
      <section aria-label="Mission telemetry" style={DETAIL_PANEL_STYLE}>
        <div style={DETAIL_HEADER_STYLE}>
          <h3 style={SECTION_HEADING_STYLE}>Mission telemetry</h3>
          <button
            type="button"
            data-action="execution-runs-close-telemetry"
            onClick={props.onCloseTelemetry}
            style={buildActionButtonStyle(false, "neutral")}
          >
            Close
          </button>
        </div>
        <p style={EMPTY_HINT_STYLE}>
          {props.loading
            ? "Loading mission telemetry..."
            : `Run ${shortId(props.selectedRunId)} is no longer available.`}
        </p>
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
          <h3 style={SECTION_HEADING_STYLE}>Mission telemetry</h3>
          <span style={DETAIL_TITLE_STYLE}>{run.title}</span>
          <span style={SUMMARY_STYLE}>
            {formatTarget(run.target)} / {formatCompactDate(run.createdAt)}
          </span>
        </div>
        <div style={TELEMETRY_HEADER_ACTIONS_STYLE}>
          <StatusBadge status={run.status} />
          <button
            type="button"
            data-action="execution-runs-close-telemetry"
            onClick={props.onCloseTelemetry}
            style={buildActionButtonStyle(false, "neutral")}
          >
            Close
          </button>
        </div>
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
    typeof api.previewGitInit !== "function" ||
    typeof api.initializeGit !== "function" ||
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

function resolveWindowGitInitApi(): ExecutionRunGitInitApi | null {
  if (typeof window === "undefined") {
    return null;
  }
  const api = window.andromeda?.executionRun;
  if (
    api === undefined ||
    typeof api.previewGitInit !== "function" ||
    typeof api.initializeGit !== "function"
  ) {
    return null;
  }
  return {
    previewGitInit: api.previewGitInit,
    initializeGit: api.initializeGit
  };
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
  return null;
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

export function isNotGitRepoError(rawError: string): boolean {
  return /is not a git repository/iu.test(rawError);
}

function gitInitHeadline(phase: Exclude<GitInitPhase, { readonly kind: "idle" }>): string {
  switch (phase.kind) {
    case "previewing":
      return "Loading git baseline preview";
    case "previewLoaded":
      return "Review baseline commit";
    case "initializing":
      return "Initializing git";
    case "retrying":
      return "git initialized, retrying start";
    case "needsInit":
      return "This project is not a git repository";
  }
}

function gitInitDescription(phase: Exclude<GitInitPhase, { readonly kind: "idle" }>): string {
  switch (phase.kind) {
    case "needsInit":
      return "Agent runs need git worktrees. Andromeda can write a stack-aware .gitignore, create the initial commit, then retry this node.";
    case "previewing":
      return "Walking the project filesystem with the suggested .gitignore.";
    case "previewLoaded":
      return `${phase.preview.filesToCommit.length} file(s), ${formatBytes(phase.preview.totalBytes)} would be committed.${phase.preview.truncated ? " Preview is truncated." : ""}`;
    case "initializing":
      return "Running git init, writing .gitignore, staging files, and creating the baseline commit.";
    case "retrying":
      return `Initial commit ${phase.commitSha.slice(0, 7)} created. Restarting the selected execution node.`;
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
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

const MISSION_CONTROL_STACK_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: TOKEN_ROW_GAP,
  minWidth: 0,
  alignItems: "stretch"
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

const TELEMETRY_HEADER_ACTIONS_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
  flexWrap: "wrap",
  gap: "6px"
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

const DEPLOYMENT_PANEL_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  padding: "8px",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_SHELL_SURFACE
};

const GIT_INIT_PANEL_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  padding: "10px",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_APPROVAL_REQUIRED}`,
  borderLeftWidth: "3px",
  borderRadius: "4px",
  backgroundColor: TOKEN_PANEL_SURFACE
};

const GIT_INIT_FILE_LIST_STYLE: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: "6px 8px",
  maxHeight: "180px",
  overflow: "auto",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE
};

const GIT_INIT_FILE_ROW_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontFamily: MONO_FONT_STACK,
  fontSize: TOKEN_CAPTION_SIZE,
  paddingTop: "1px",
  paddingBottom: "1px"
};

const DETAILS_SUMMARY_STYLE: CSSProperties = {
  cursor: "pointer",
  color: TOKEN_TEXT_SECONDARY
};

const GITIGNORE_PREVIEW_STYLE: CSSProperties = {
  marginTop: "6px",
  maxHeight: "160px",
  overflow: "auto",
  whiteSpace: "pre",
  padding: "8px",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE,
  color: TOKEN_TEXT_PRIMARY,
  fontFamily: MONO_FONT_STACK,
  fontSize: "0.72rem"
};

const DEPLOYMENT_MODE_SWITCHER_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "4px",
  padding: "3px",
  border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE
};

const TARGET_MODE_SWITCHER_STYLE: CSSProperties = {
  ...DEPLOYMENT_MODE_SWITCHER_STYLE,
  minHeight: "30px"
};

const SINGLE_RUN_FORM_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "7px"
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

const RUN_LIST_STYLE: CSSProperties = {
  ...LIST_RESET_STYLE,
  gap: "8px"
};

const RUN_ROW_MAIN_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "4px",
  minWidth: 0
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
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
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

function buildDeploymentModeButtonStyle(active: boolean): CSSProperties {
  return {
    minHeight: "28px",
    border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${active ? TOKEN_FOCUS_RING : TOKEN_PANEL_BORDER}`,
    borderRadius: "3px",
    backgroundColor: active ? TOKEN_STATUS_READY_SURFACE : TOKEN_CONTROL_SURFACE,
    color: active ? TOKEN_STATUS_READY_TEXT : TOKEN_TEXT_SECONDARY,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: TOKEN_CAPTION_SIZE,
    fontWeight: 700
  };
}

function buildTargetModeButtonStyle(active: boolean, disabled: boolean): CSSProperties {
  return {
    ...buildDeploymentModeButtonStyle(active),
    color: disabled ? TOKEN_TEXT_SECONDARY : active ? TOKEN_STATUS_READY_TEXT : TOKEN_TEXT_SECONDARY,
    cursor: disabled ? "not-allowed" : "pointer"
  };
}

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
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    gap: "10px",
    padding: "8px 10px",
    border: `${TOKEN_PANEL_BORDER_WIDTH} solid ${active ? TOKEN_FOCUS_RING : statusAccent(status)}`,
    borderLeftWidth: "3px",
    borderRadius: "4px",
    backgroundColor: active ? TOKEN_CONTROL_SURFACE_HOVER : TOKEN_CONTROL_SURFACE,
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
