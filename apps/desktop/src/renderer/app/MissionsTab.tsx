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
  Mission,
  ProjectStar,
  WorkerRole,
  WorkerRuntime
} from "@andromeda/shared/domain/types";

const ANDROMEDA_AGENT_RUNTIME: WorkerRuntime = "andromeda-agent";
import type {
  MissionPreviewGitInitResponsePayload,
  MissionSummarizeWorktreeDiffResponsePayload
} from "@andromeda/shared/ipc/missionChannels";

import { MissionDetailView } from "./MissionDetailView";
import { TermTooltip } from "./TermTooltip";
import { getTermByCategoryValue } from "./terminology";

const MISSION_REFRESH_INTERVAL_MS = 2000;

/**
 * Surfaced when the renderer detects that an IPC method we expect is
 * not present on `window.andromeda`. Almost always means the dev
 * server's preload bundle is stale relative to the source. Action is
 * "restart npm run dev" — a renderer reload won't help if disk is stale.
 */
const STALE_PRELOAD_MESSAGE =
  "Andromeda's preload bundle is missing this IPC method. The dev server's " +
  "preload bundle is likely stale. Stop the dev server (Ctrl+C in the npm run dev " +
  "terminal) and restart it to rebuild the preload from current source.";


const ROLES: readonly WorkerRole[] = [
  "architect",
  "implementer",
  "reviewer",
  "researcher",
  "operator"
];

const SANDBOX_MODES: readonly Mission["sandboxMode"][] = [
  "read-only",
  "workspace-write",
  "danger-full-access"
];

const RUNTIME_LABELS: Readonly<Record<WorkerRuntime, string>> = {
  "andromeda-agent": "Andromeda Agent"
};

function buildPanelStyle(): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "12px"
  };
}
function buildLabelStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.78rem",
    letterSpacing: "0.06em",
    textTransform: "uppercase"
  };
}

function buildInputStyle(): CSSProperties {
  return {
    width: "100%",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    padding: "6px 10px",
    fontSize: "0.88rem",
    fontFamily: '"Inter", "Segoe UI", system-ui, sans-serif'
  };
}

function buildTextareaStyle(): CSSProperties {
  return {
    ...buildInputStyle(),
    minHeight: "92px",
    resize: "vertical",
    fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontSize: "0.84rem",
    lineHeight: 1.5
  };
}

function buildPrimaryButtonStyle(disabled: boolean): CSSProperties {
  return {
    height: "36px",
    paddingLeft: "16px",
    paddingRight: "16px",
    backgroundColor: disabled
      ? readDesignTokenValue("appChrome.controlSurface")
      : readDesignTokenValue("appChrome.statusReadySurface"),
    color: disabled
      ? readDesignTokenValue("appChrome.textSecondary")
      : readDesignTokenValue("appChrome.statusReadyText"),
    borderColor: disabled
      ? readDesignTokenValue("appChrome.panelBorder")
      : readDesignTokenValue("appChrome.focusRing"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "6px",
    fontSize: "0.86rem",
    fontWeight: 600,
    letterSpacing: "0.04em",
    cursor: disabled ? "not-allowed" : "pointer"
  };
}

function buildErrorStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textPrimary"),
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    borderColor: readDesignTokenValue("safetyStates.denied"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    padding: "8px 10px",
    fontSize: "0.82rem"
  };
}

function buildMissionListStyle(): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    listStyle: "none",
    margin: 0,
    padding: 0
  };
}

function buildMissionItemStyle(status: Mission["status"]): CSSProperties {
  const statusColor = statusTokenColor(status);
  return {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    padding: "8px 10px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: statusColor,
    borderStyle: "solid",
    borderWidth: "1px",
    borderLeftWidth: "3px",
    borderRadius: "4px"
  };
}

function buildMissionMetaStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.78rem",
    fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace'
  };
}

function buildSectionTitleStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.82rem",
    fontWeight: 600,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    margin: "0 0 4px 0"
  };
}

function buildEmptyHintStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.86rem",
    lineHeight: 1.5,
    padding: "12px 4px"
  };
}

function statusTokenColor(status: Mission["status"]): string {
  switch (status) {
    case "running":
    case "planned":
      return readDesignTokenValue("appChrome.focusRing");
    case "complete":
      return readDesignTokenValue("appChrome.statusReadyText");
    case "blocked":
    case "cancelled":
      return readDesignTokenValue("safetyStates.denied");
    case "reviewing":
      return readDesignTokenValue("safetyStates.approvalRequired");
    case "draft":
    default:
      return readDesignTokenValue("appChrome.textSecondary");
  }
}

export interface MissionsTabProps {
  readonly composerStarId: string | null;
  readonly stars: readonly ProjectStar[];
  readonly onMissionsChanged?: (missions: readonly Mission[]) => void;
}

export function MissionsTab(props: MissionsTabProps): ReactElement {
  const { composerStarId, stars, onMissionsChanged } = props;

  const runtime: WorkerRuntime = ANDROMEDA_AGENT_RUNTIME;
  const [role, setRole] = useState<WorkerRole>("implementer");
  const [sandboxMode, setSandboxMode] = useState<Mission["sandboxMode"]>("read-only");
  const [prompt, setPrompt] = useState<string>("");
  const [spawning, setSpawning] = useState<boolean>(false);
  const [spawnError, setSpawnError] = useState<string | null>(null);
  const [missions, setMissions] = useState<readonly Mission[]>([]);
  const [expandedMissionIds, setExpandedMissionIds] = useState<ReadonlySet<string>>(
    () => new Set<string>()
  );
  // Per-mission follow-up draft text (textarea content), set of missions
  // currently waiting on followUp/complete IPC, and last error per mission.
  // All keyed by mission id; cleared when the mission terminates.
  const [followUpDrafts, setFollowUpDrafts] = useState<Record<string, string>>({});
  const [followUpInFlight, setFollowUpInFlight] = useState<ReadonlySet<string>>(
    () => new Set<string>()
  );
  const [followUpError, setFollowUpError] = useState<Record<string, string | null>>({});
  // Tracks which mission ids have already been auto-expanded for the
  // current composerStarId, scoped to that selection. Lets the user
  // collapse a planet-filtered row manually without it popping back open
  // on the next 2s missions poll.
  const autoExpandedRef = useRef<{ composerStarId: string | null; ids: Set<string> }>({
    composerStarId: null,
    ids: new Set<string>()
  });

  const toggleMissionExpansion = useCallback((missionId: string): void => {
    setExpandedMissionIds((previous) => {
      const next = new Set(previous);
      if (next.has(missionId)) {
        next.delete(missionId);
      } else {
        next.add(missionId);
      }
      return next;
    });
  }, []);

  const markInFlight = useCallback((missionId: string, busy: boolean): void => {
    setFollowUpInFlight((previous) => {
      const next = new Set(previous);
      if (busy) {
        next.add(missionId);
      } else {
        next.delete(missionId);
      }
      return next;
    });
  }, []);

  const handleFollowUpSend = useCallback(
    async (missionId: string): Promise<void> => {
      const draft = followUpDrafts[missionId]?.trim() ?? "";
      if (draft.length === 0) {
        setFollowUpError((previous) => ({ ...previous, [missionId]: "Prompt is empty." }));
        return;
      }
      if (typeof window.andromeda.mission.followUp !== "function") {
        setFollowUpError((previous) => ({ ...previous, [missionId]: STALE_PRELOAD_MESSAGE }));
        return;
      }
      setFollowUpError((previous) => ({ ...previous, [missionId]: null }));
      markInFlight(missionId, true);
      try {
        const response = await window.andromeda.mission.followUp({ missionId, prompt: draft });
        if (!response.ok) {
          setFollowUpError((previous) => ({
            ...previous,
            [missionId]: `Follow-up failed: ${response.error}`
          }));
          return;
        }
        // Optimistically update the mission row from the response so the
        // status pill flips to running immediately, instead of waiting for
        // the next 2s poll.
        setMissions((previous) =>
          previous.map((m) => (m.id === missionId ? response.data.mission : m))
        );
        setFollowUpDrafts((previous) => ({ ...previous, [missionId]: "" }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setFollowUpError((previous) => ({ ...previous, [missionId]: `Unexpected error: ${message}` }));
      } finally {
        markInFlight(missionId, false);
      }
    },
    [followUpDrafts, markInFlight]
  );

  const handleComplete = useCallback(
    async (missionId: string): Promise<void> => {
      if (typeof window.andromeda.mission.complete !== "function") {
        setFollowUpError((previous) => ({ ...previous, [missionId]: STALE_PRELOAD_MESSAGE }));
        return;
      }
      setFollowUpError((previous) => ({ ...previous, [missionId]: null }));
      markInFlight(missionId, true);
      try {
        const response = await window.andromeda.mission.complete({ missionId });
        if (!response.ok) {
          setFollowUpError((previous) => ({
            ...previous,
            [missionId]: `Complete failed: ${response.error}`
          }));
          return;
        }
        setMissions((previous) =>
          previous.map((m) => (m.id === missionId ? response.data.mission : m))
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setFollowUpError((previous) => ({ ...previous, [missionId]: `Unexpected error: ${message}` }));
      } finally {
        markInFlight(missionId, false);
      }
    },
    [markInFlight]
  );

  // Guided git-init affordance state. When a spawn fails because the
  // target project isn't a git repo, we surface an inline init panel
  // instead of just an error banner.
  type GitInitPhase =
    | { kind: "idle" }
    | { kind: "needsInit"; projectId: string; rawError: string }
    | {
        kind: "previewLoaded";
        projectId: string;
        preview: MissionPreviewGitInitResponsePayload;
      }
    | { kind: "previewing"; projectId: string }
    | { kind: "initializing"; projectId: string }
    | { kind: "retrying"; projectId: string; commitSha: string };
  const [gitInit, setGitInit] = useState<GitInitPhase>({ kind: "idle" });
  const [gitInitError, setGitInitError] = useState<string | null>(null);

  const targetStar = useMemo(() => {
    if (composerStarId === null) {
      return null;
    }
    return stars.find((star) => star.catalogEntry.id === composerStarId) ?? null;
  }, [composerStarId, stars]);

  const targetStarName = targetStar?.catalogEntry.name ?? null;

  // Auto-expand mission rows whose target matches the currently selected
  // planet (composerStarId). Tracked per-selection in autoExpandedRef so a
  // user collapse persists across mission polls without popping back open.
  // Resets when composerStarId changes (selecting a different planet =
  // fresh auto-expand for its missions).
  useEffect(() => {
    if (composerStarId === null) {
      autoExpandedRef.current = { composerStarId: null, ids: new Set<string>() };
      return;
    }
    const tracker = autoExpandedRef.current;
    if (tracker.composerStarId !== composerStarId) {
      tracker.composerStarId = composerStarId;
      tracker.ids = new Set<string>();
    }
    const newlyAdded: string[] = [];
    for (const mission of missions) {
      if (mission.targetStarId === composerStarId && !tracker.ids.has(mission.id)) {
        tracker.ids.add(mission.id);
        newlyAdded.push(mission.id);
      }
    }
    if (newlyAdded.length > 0) {
      setExpandedMissionIds((previous) => {
        const next = new Set(previous);
        for (const id of newlyAdded) {
          next.add(id);
        }
        return next;
      });
    }
  }, [composerStarId, missions]);

  // Poll the mission list so newly-spawned missions and status transitions
  // surface without manual refresh. 2s is responsive for a single user;
  // a future round will push status via mission:event broadcasts instead.
  useEffect(() => {
    let active = true;
    const refresh = async (): Promise<void> => {
      const response = await window.andromeda.mission.list({});
      if (!active) {
        return;
      }
      if (!response.ok) {
        return;
      }
      setMissions(response.data.missions);
      onMissionsChanged?.(response.data.missions);
    };
    void refresh();
    const handle = setInterval(() => {
      void refresh();
    }, MISSION_REFRESH_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(handle);
    };
  }, [onMissionsChanged]);

  const runSpawn = useCallback(
    async (targetStarId: string): Promise<{ ok: true } | { ok: false; error: string }> => {
      const createResponse = await window.andromeda.mission.create({
        targetStarId,
        prompt: prompt.trim(),
        runtime,
        role,
        sandboxMode
      });
      if (!createResponse.ok) {
        return { ok: false, error: `Create failed: ${createResponse.error}` };
      }
      const missionId = createResponse.data.mission.id;
      const startResponse = await window.andromeda.mission.start({ missionId });
      if (!startResponse.ok) {
        return { ok: false, error: `Start failed: ${startResponse.error}` };
      }
      setMissions((prev) => [startResponse.data.mission, ...prev]);
      onMissionsChanged?.([startResponse.data.mission, ...missions]);
      return { ok: true };
    },
    [missions, onMissionsChanged, prompt, role, runtime, sandboxMode]
  );

  const handleSpawn = useCallback(async (): Promise<void> => {
    if (composerStarId === null) {
      setSpawnError("Click a star in the galaxy or pick one from the catalog first.");
      return;
    }
    if (prompt.trim().length === 0) {
      setSpawnError("Prompt is required.");
      return;
    }
    setSpawning(true);
    setSpawnError(null);
    setGitInit({ kind: "idle" });
    setGitInitError(null);
    try {
      const result = await runSpawn(composerStarId);
      if (result.ok) {
        setPrompt("");
        return;
      }
      // Detect "not a git repository" → surface guided init affordance
      // instead of a dead-end error banner.
      if (isNotGitRepoError(result.error)) {
        setGitInit({ kind: "needsInit", projectId: composerStarId, rawError: result.error });
        return;
      }
      setSpawnError(result.error);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSpawnError(`Unexpected error: ${message}`);
    } finally {
      setSpawning(false);
    }
  }, [composerStarId, prompt, runSpawn]);

  const handleLoadPreview = useCallback(async (): Promise<void> => {
    if (gitInit.kind !== "needsInit") {
      return;
    }
    const projectId = gitInit.projectId;
    setGitInitError(null);
    if (typeof window.andromeda.mission.previewGitInit !== "function") {
      setGitInitError(STALE_PRELOAD_MESSAGE);
      setGitInit({ kind: "needsInit", projectId, rawError: gitInit.rawError });
      return;
    }
    setGitInit({ kind: "previewing", projectId });
    try {
      const response = await window.andromeda.mission.previewGitInit({
        projectId,
        gitignoreContent: ""
      });
      if (!response.ok) {
        setGitInitError(`Preview failed: ${response.error}`);
        setGitInit({
          kind: "needsInit",
          projectId,
          rawError: gitInit.kind === "needsInit" ? gitInit.rawError : ""
        });
        return;
      }
      setGitInit({ kind: "previewLoaded", projectId, preview: response.data });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setGitInitError(`Unexpected preview error: ${message}`);
    }
  }, [gitInit]);

  const handleConfirmInit = useCallback(async (): Promise<void> => {
    if (gitInit.kind !== "needsInit" && gitInit.kind !== "previewLoaded") {
      return;
    }
    const projectId = gitInit.projectId;
    setGitInitError(null);
    if (
      typeof window.andromeda.mission.previewGitInit !== "function" ||
      typeof window.andromeda.mission.initializeGit !== "function"
    ) {
      setGitInitError(STALE_PRELOAD_MESSAGE);
      setGitInit({ kind: "needsInit", projectId, rawError: "" });
      return;
    }
    setGitInit({ kind: "initializing", projectId });

    try {
      // If the user confirmed without previewing, fetch the suggested
      // gitignore from the preview endpoint first (cheap; main process
      // already produces it from the catalog stack).
      let suggestedGitignore =
        gitInit.kind === "previewLoaded" ? gitInit.preview.suggestedGitignore : "";
      if (suggestedGitignore.length === 0) {
        const previewResponse = await window.andromeda.mission.previewGitInit({
          projectId,
          gitignoreContent: ""
        });
        if (!previewResponse.ok) {
          setGitInitError(`Could not load .gitignore suggestion: ${previewResponse.error}`);
          setGitInit({ kind: "needsInit", projectId, rawError: "" });
          return;
        }
        suggestedGitignore = previewResponse.data.suggestedGitignore;
      }

      const initResponse = await window.andromeda.mission.initializeGit({
        projectId,
        gitignoreContent: suggestedGitignore
      });
      if (!initResponse.ok) {
        setGitInitError(`git init failed: ${initResponse.error}`);
        setGitInit({ kind: "needsInit", projectId, rawError: "" });
        return;
      }

      // Init succeeded — auto-retry the original spawn.
      setGitInit({ kind: "retrying", projectId, commitSha: initResponse.data.initialCommitSha });
      const retryResult = await runSpawn(projectId);
      if (retryResult.ok) {
        setPrompt("");
        setGitInit({ kind: "idle" });
        return;
      }
      setGitInitError(`git init succeeded but mission start still failed: ${retryResult.error}`);
      setGitInit({ kind: "idle" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setGitInitError(`Unexpected init error: ${message}`);
    }
  }, [gitInit, runSpawn]);

  const handleCancelInit = useCallback((): void => {
    setGitInit({ kind: "idle" });
    setGitInitError(null);
  }, []);

  const handleRevealWorktree = useCallback(async (missionId: string): Promise<void> => {
    if (typeof window.andromeda.mission.revealWorktree !== "function") {
      // Stale preload bundle. Fail loudly but don't crash.
      console.error("MissionsTab.handleRevealWorktree: preload missing revealWorktree");
      return;
    }
    const response = await window.andromeda.mission.revealWorktree({ missionId });
    if (!response.ok) {
      console.error("MissionsTab.handleRevealWorktree:", response.error);
    }
  }, []);

  // Merge / discard panel state, keyed by missionId. Only one row's panel
  // is open at a time (we close any existing panel when another opens).
  type MergePanelState =
    | { kind: "summarizing" }
    | { kind: "summary"; summary: MissionSummarizeWorktreeDiffResponsePayload }
    | { kind: "merging" }
    | { kind: "merged"; mergedCommitSha: string }
    | { kind: "error"; error: string }
    | { kind: "discardConfirm" }
    | { kind: "discarding" }
    | { kind: "discarded" };
  const [openPanelMissionId, setOpenPanelMissionId] = useState<string | null>(null);
  const [panelState, setPanelState] = useState<MergePanelState | null>(null);

  const closePanel = useCallback((): void => {
    setOpenPanelMissionId(null);
    setPanelState(null);
  }, []);

  const handleOpenMergePanel = useCallback(async (missionId: string): Promise<void> => {
    if (typeof window.andromeda.mission.summarizeWorktreeDiff !== "function") {
      setOpenPanelMissionId(missionId);
      setPanelState({ kind: "error", error: STALE_PRELOAD_MESSAGE });
      return;
    }
    setOpenPanelMissionId(missionId);
    setPanelState({ kind: "summarizing" });
    const response = await window.andromeda.mission.summarizeWorktreeDiff({ missionId });
    if (!response.ok) {
      setPanelState({ kind: "error", error: response.error });
      return;
    }
    setPanelState({ kind: "summary", summary: response.data });
  }, []);

  const handleConfirmMerge = useCallback(async (missionId: string): Promise<void> => {
    if (typeof window.andromeda.mission.mergeWorktree !== "function") {
      setPanelState({ kind: "error", error: STALE_PRELOAD_MESSAGE });
      return;
    }
    setPanelState({ kind: "merging" });
    const response = await window.andromeda.mission.mergeWorktree({ missionId });
    if (!response.ok) {
      setPanelState({ kind: "error", error: response.error });
      return;
    }
    setPanelState({ kind: "merged", mergedCommitSha: response.data.mergedCommitSha });
  }, []);

  const handleOpenDiscardPanel = useCallback((missionId: string): void => {
    setOpenPanelMissionId(missionId);
    setPanelState({ kind: "discardConfirm" });
  }, []);

  const handleConfirmDiscard = useCallback(async (missionId: string): Promise<void> => {
    if (typeof window.andromeda.mission.discardWorktree !== "function") {
      setPanelState({ kind: "error", error: STALE_PRELOAD_MESSAGE });
      return;
    }
    setPanelState({ kind: "discarding" });
    const response = await window.andromeda.mission.discardWorktree({ missionId });
    if (!response.ok) {
      setPanelState({ kind: "error", error: response.error });
      return;
    }
    setPanelState({ kind: "discarded" });
  }, []);

  /**
   * Renders one mission row. Extracted so the same row can appear in both
   * the planet-filtered and the global missions sections without
   * duplicating ~250 lines of JSX. Captures all the row-level handlers
   * and state via closure.
   */
  const renderMissionRow = (mission: Mission): ReactElement => {
    const targetName =
      stars.find((star) => star.catalogEntry.id === mission.targetStarId)?.catalogEntry.name ??
      mission.targetStarId;
    const isExpanded = expandedMissionIds.has(mission.id);
    const isLongPrompt = mission.prompt.length > 80;
    const promptPreview = isLongPrompt ? `${mission.prompt.slice(0, 80)}...` : mission.prompt;
    const caret = isExpanded ? "▾" : "▸";
    return (
      <li
        key={mission.id}
        data-mission-id={mission.id}
        data-mission-status={mission.status}
        data-expanded={isExpanded ? "true" : "false"}
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        onClick={() => {
          toggleMissionExpansion(mission.id);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggleMissionExpansion(mission.id);
          }
        }}
        style={{ ...buildMissionItemStyle(mission.status), cursor: "pointer" }}
      >
        <span style={{ fontSize: "0.86rem", fontWeight: 600 }}>
          <span aria-hidden="true" style={{ marginRight: "6px", opacity: 0.7 }}>
            {caret}
          </span>
          {targetName}
        </span>
        <span style={buildMissionMetaStyle()}>
          {mission.runtime} · {mission.role} · {mission.sandboxMode} ·{" "}
          <TermTooltip term={`missionStatus:${mission.status}` as const} placement="top">
            <span
              tabIndex={0}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              style={{ textDecoration: "underline dotted", cursor: "help" }}
            >
              {mission.status}
            </span>
          </TermTooltip>
          {mission.worktreePath !== null ? (
            <>
              {" · "}
              <span
                style={{ display: "inline-flex", gap: "6px" }}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  data-action="mission-reveal-worktree"
                  data-mission-id={mission.id}
                  onClick={() => {
                    void handleRevealWorktree(mission.id);
                  }}
                  style={buildRowButtonStyle("neutral")}
                  title="Open the mission's worktree directory in your file explorer"
                >
                  Open
                </button>
                <button
                  type="button"
                  data-action="mission-open-merge-panel"
                  data-mission-id={mission.id}
                  onClick={() => {
                    void handleOpenMergePanel(mission.id);
                  }}
                  style={buildRowButtonStyle("primary")}
                  title="Merge the agent's commits into the project's current branch"
                >
                  Merge
                </button>
                <button
                  type="button"
                  data-action="mission-open-discard-panel"
                  data-mission-id={mission.id}
                  onClick={() => {
                    handleOpenDiscardPanel(mission.id);
                  }}
                  style={buildRowButtonStyle("danger")}
                  title="Drop the worktree and mission branch without merging"
                >
                  Discard
                </button>
                {mission.status === "awaiting" ? (
                  <button
                    type="button"
                    data-action="mission-complete"
                    data-mission-id={mission.id}
                    disabled={followUpInFlight.has(mission.id)}
                    onClick={() => {
                      void handleComplete(mission.id);
                    }}
                    style={buildRowButtonStyle("primary")}
                    title="Mark the mission complete: agent stops and the orbiting ship returns home"
                  >
                    Complete
                  </button>
                ) : null}
              </span>
            </>
          ) : (
            <>
              {" · "}
              <span
                style={{
                  ...buildMissionMetaStyle(),
                  color: readDesignTokenValue("appChrome.statusReadyText"),
                  fontWeight: 600
                }}
              >
                Resolved
              </span>
            </>
          )}
        </span>
        {openPanelMissionId === mission.id && panelState !== null ? (
          <MergeDiscardPanel
            missionId={mission.id}
            mission={mission}
            state={panelState}
            onConfirmMerge={() => {
              void handleConfirmMerge(mission.id);
            }}
            onConfirmDiscard={() => {
              void handleConfirmDiscard(mission.id);
            }}
            onClose={closePanel}
          />
        ) : null}
        {isExpanded ? (
          <pre
            data-component="andromeda-mission-prompt-full"
            onClick={(event) => event.stopPropagation()}
            style={{
              margin: "4px 0 0 0",
              padding: "8px 10px",
              backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
              borderColor: readDesignTokenValue("appChrome.panelBorder"),
              borderStyle: "solid",
              borderWidth: "1px",
              borderRadius: "4px",
              fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
              fontSize: "0.78rem",
              lineHeight: 1.5,
              color: readDesignTokenValue("appChrome.textPrimary"),
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              maxHeight: "260px",
              overflow: "auto"
            }}
          >
            {mission.prompt}
          </pre>
        ) : (
          <span style={{ ...buildMissionMetaStyle(), opacity: 0.85 }}>{promptPreview}</span>
        )}
        {isExpanded ? (
          <MissionDetailView
            missionId={mission.id}
            active={mission.status !== "complete" && mission.status !== "cancelled"}
          />
        ) : null}
        {mission.status === "running" || mission.status === "awaiting" ? (
          <div
            data-component="andromeda-followup-composer"
            data-mission-id={mission.id}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            style={{ marginTop: "6px", display: "flex", flexDirection: "column", gap: "4px" }}
          >
            <textarea
              data-control="followup-prompt"
              rows={2}
              placeholder={
                mission.status === "awaiting"
                  ? "Send a follow-up to this orbiting agent..."
                  : "Agent is working — queue a follow-up to send when it's done"
              }
              value={followUpDrafts[mission.id] ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                setFollowUpDrafts((previous) => ({ ...previous, [mission.id]: value }));
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  void handleFollowUpSend(mission.id);
                }
              }}
              style={{ ...buildTextareaStyle(), minHeight: "44px", fontSize: "0.78rem" }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ ...buildMissionMetaStyle(), fontSize: "0.7rem" }}>
                ⌘/Ctrl+Enter to send
              </span>
              <button
                type="button"
                data-action="followup-send"
                data-mission-id={mission.id}
                disabled={
                  followUpInFlight.has(mission.id) ||
                  (followUpDrafts[mission.id] ?? "").trim().length === 0 ||
                  mission.status === "running"
                }
                onClick={() => {
                  void handleFollowUpSend(mission.id);
                }}
                style={buildRowButtonStyle("primary")}
              >
                {mission.status === "running" ? "Working..." : "Send"}
              </button>
            </div>
            {followUpError[mission.id] !== undefined && followUpError[mission.id] !== null ? (
              <div role="alert" style={buildErrorStyle()}>
                {followUpError[mission.id]}
              </div>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  const planetMissions =
    composerStarId === null ? [] : missions.filter((m) => m.targetStarId === composerStarId);
  const otherMissions =
    composerStarId === null
      ? missions
      : missions.filter((m) => m.targetStarId !== composerStarId);

  return (
    <div style={buildPanelStyle()} data-component="andromeda-missions-tab">
      <section data-component="andromeda-mission-composer" style={buildPanelStyle()}>
        <h3 style={buildSectionTitleStyle()}>Spawn agent</h3>
        {targetStarName === null ? (
          <p style={buildEmptyHintStyle()} data-component="andromeda-mission-composer-hint">
            Click a project star in the galaxy (or a row in the catalog tab) to
            choose a target. Then pick a role, sandbox, and prompt.
          </p>
        ) : (
          <p style={buildEmptyHintStyle()}>
            Target: <strong style={{ color: readDesignTokenValue("appChrome.textPrimary") }}>{targetStarName}</strong>
          </p>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <span style={buildLabelStyle()}>Role</span>
            <select
              data-action="mission-role"
              value={role}
              onChange={(event) => {
                setRole(event.target.value as WorkerRole);
              }}
              style={buildInputStyle()}
            >
              {ROLES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <SelectionDescriptionLine category="role" value={role} />
          </label>
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
          <span style={buildLabelStyle()}>Sandbox</span>
          <select
            data-action="mission-sandbox"
            value={sandboxMode}
            onChange={(event) => {
              setSandboxMode(event.target.value as Mission["sandboxMode"]);
            }}
            style={buildInputStyle()}
          >
            {SANDBOX_MODES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <SelectionDescriptionLine category="sandbox" value={sandboxMode} />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
          <span style={buildLabelStyle()}>Prompt</span>
          <textarea
            data-action="mission-prompt"
            value={prompt}
            onChange={(event) => {
              setPrompt(event.target.value);
            }}
            placeholder="What should the agent do? e.g. 'Summarize the README and surface any TODOs.'"
            style={buildTextareaStyle()}
          />
        </label>

        <button
          type="button"
          data-action="mission-spawn"
          onClick={() => {
            void handleSpawn();
          }}
          disabled={spawning || composerStarId === null || prompt.trim().length === 0}
          style={buildPrimaryButtonStyle(
            spawning || composerStarId === null || prompt.trim().length === 0
          )}
        >
          {spawning ? "Spawning..." : "Spawn mission"}
        </button>

        {spawnError !== null ? (
          <div role="alert" style={buildErrorStyle()} data-component="andromeda-mission-composer-error">
            {spawnError}
          </div>
        ) : null}

        {gitInit.kind !== "idle" ? (
          <GitInitAffordance
            phase={gitInit}
            error={gitInitError}
            onLoadPreview={() => {
              void handleLoadPreview();
            }}
            onConfirm={() => {
              void handleConfirmInit();
            }}
            onCancel={handleCancelInit}
          />
        ) : null}
      </section>

      {composerStarId !== null && planetMissions.length > 0 ? (
        <section
          data-component="andromeda-mission-list-planet"
          style={buildPanelStyle()}
        >
          <h3 style={buildSectionTitleStyle()}>
            Missions on {targetStarName ?? "this planet"} ({planetMissions.length})
          </h3>
          <ul style={buildMissionListStyle()}>
            {planetMissions.map(renderMissionRow)}
          </ul>
        </section>
      ) : null}

      <section data-component="andromeda-mission-list" style={buildPanelStyle()}>
        <h3 style={buildSectionTitleStyle()}>
          {composerStarId !== null && planetMissions.length > 0
            ? `Other missions (${otherMissions.length})`
            : `Missions (${otherMissions.length})`}
        </h3>
        {otherMissions.length === 0 ? (
          <p style={buildEmptyHintStyle()}>
            {composerStarId !== null && planetMissions.length > 0
              ? "No other missions."
              : "No missions yet. Spawn one above."}
          </p>
        ) : (
          <ul style={buildMissionListStyle()}>
            {otherMissions.map(renderMissionRow)}
          </ul>
        )}
      </section>
    </div>
  );
}
/**
 * Detects the worktreeManager's "is not a git repository" failure so the
 * renderer can route to the guided-init affordance instead of a dead-end
 * banner. We match on substring rather than parsing the structured error
 * code because the IPC layer flattens errors to strings.
 */
function isNotGitRepoError(rawError: string): boolean {
  return /is not a git repository/iu.test(rawError);
}

/**
 * Live description shown directly below a select. Reads from the
 * terminology dictionary so meaning is one source-of-truth across
 * tooltips + inline text. Renders nothing when no entry matches the
 * value (e.g. an unknown role from a future enum extension).
 */
function SelectionDescriptionLine(props: {
  readonly category: "role" | "runtime" | "sandbox";
  readonly value: string;
}): ReactElement | null {
  const term = getTermByCategoryValue(props.category, props.value);
  if (term === null) {
    return null;
  }
  return (
    <span
      data-component="andromeda-selection-description"
      data-category={props.category}
      data-value={props.value}
      style={{
        fontSize: "0.74rem",
        color: readDesignTokenValue("appChrome.textSecondary"),
        lineHeight: 1.45,
        marginTop: "2px"
      }}
    >
      {term.body}
    </span>
  );
}

function buildRowButtonStyle(intent: "neutral" | "primary" | "danger"): CSSProperties {
  const accent =
    intent === "primary"
      ? readDesignTokenValue("appChrome.focusRing")
      : intent === "danger"
        ? readDesignTokenValue("safetyStates.denied")
        : readDesignTokenValue("appChrome.panelBorder");
  return {
    display: "inline-flex",
    alignItems: "center",
    height: "20px",
    padding: "0 8px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: accent,
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "3px",
    fontFamily: '"Inter", "Segoe UI", system-ui, sans-serif',
    fontSize: "0.74rem",
    cursor: "pointer"
  };
}

interface MergeDiscardPanelProps {
  readonly missionId: string;
  readonly mission: Mission;
  readonly state:
    | { kind: "summarizing" }
    | { kind: "summary"; summary: MissionSummarizeWorktreeDiffResponsePayload }
    | { kind: "merging" }
    | { kind: "merged"; mergedCommitSha: string }
    | { kind: "error"; error: string }
    | { kind: "discardConfirm" }
    | { kind: "discarding" }
    | { kind: "discarded" };
  readonly onConfirmMerge: () => void;
  readonly onConfirmDiscard: () => void;
  readonly onClose: () => void;
}

function MergeDiscardPanel(props: MergeDiscardPanelProps): ReactElement {
  const { state, onConfirmMerge, onConfirmDiscard, onClose } = props;
  const previewFiles =
    state.kind === "summary"
      ? [
          ...state.summary.changedFiles.map((file) => ({ ...file, source: "branch" as const })),
          ...state.summary.pendingWorktreeFiles.map((file) => ({ ...file, source: "pending" as const }))
        ]
      : [];
  const panelStyle: CSSProperties = {
    margin: "6px 0 0 0",
    padding: "10px 12px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderLeftColor: readDesignTokenValue("appChrome.focusRing"),
    borderLeftWidth: "3px",
    borderRadius: "4px",
    display: "flex",
    flexDirection: "column",
    gap: "8px"
  };

  return (
    <div
      data-component="andromeda-merge-discard-panel"
      data-phase={state.kind}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      style={panelStyle}
    >
      {state.kind === "summarizing" ? (
        <span style={{ fontSize: "0.84rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
          Loading diff summary...
        </span>
      ) : null}

      {state.kind === "summary" ? (
        <>
          <span style={{ fontSize: "0.86rem", fontWeight: 600 }}>
            Merge into <code style={{ fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>{state.summary.projectBranch}</code>
          </span>
          <span style={{ fontSize: "0.78rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
            From <code style={{ fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>{state.summary.missionBranch}</code> at <code>{state.summary.headCommitSha.slice(0, 7)}</code>{" "}
            · {previewFiles.length} file(s) ·{" "}
            <span style={{ color: readDesignTokenValue("appChrome.statusReadyText") }}>+{state.summary.insertions}</span>{" / "}
            <span style={{ color: readDesignTokenValue("safetyStates.denied") }}>-{state.summary.deletions}</span>
          </span>
          {state.summary.projectHasUncommittedChanges ? (
            <div role="alert" style={buildErrorStyle()}>
              Project has uncommitted changes — commit or stash them before merging. Merge will refuse otherwise.
            </div>
          ) : null}
          {state.summary.worktreeHasUncommittedChanges ? (
            <div role="alert" style={buildErrorStyle()}>
              Agent's worktree has uncommitted changes that the per-turn auto-commit didn't capture.
              Merge will sweep them into a "(sweep)" commit on the mission branch first so they don't
              get lost. Click <strong>Open</strong> to inspect what's pending if you want to review.
            </div>
          ) : null}
          {previewFiles.length > 0 ? (
            <ul
              style={{
                listStyle: "none",
                margin: 0,
                padding: "6px 8px",
                backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
                borderColor: readDesignTokenValue("appChrome.panelBorder"),
                borderStyle: "solid",
                borderWidth: "1px",
                borderRadius: "4px",
                maxHeight: "180px",
                overflow: "auto",
                fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                fontSize: "0.76rem"
              }}
            >
              {previewFiles.slice(0, 30).map((file) => (
                <li
                  key={`${file.source}:${file.path}`}
                  style={{
                    color: readDesignTokenValue("appChrome.textPrimary"),
                    paddingTop: "1px",
                    paddingBottom: "1px"
                  }}
                >
                  {file.source === "pending" ? (
                    <span
                      style={{
                        color: readDesignTokenValue("safetyStates.approvalRequired"),
                        marginRight: "0.45em"
                      }}
                    >
                      pending
                    </span>
                  ) : null}
                  <span
                    style={{
                      display: "inline-block",
                      width: "1.2em",
                      color:
                        file.change === "added"
                          ? readDesignTokenValue("appChrome.statusReadyText")
                          : file.change === "deleted"
                            ? readDesignTokenValue("safetyStates.denied")
                            : file.change === "renamed"
                              ? readDesignTokenValue("safetyStates.approvalRequired")
                              : readDesignTokenValue("appChrome.textSecondary")
                    }}
                  >
                    {file.change === "added" ? "+" : file.change === "deleted" ? "-" : file.change === "renamed" ? "→" : "~"}
                  </span>
                  {file.path}
                </li>
              ))}
              {previewFiles.length > 30 ? (
                <li style={{ color: readDesignTokenValue("appChrome.textSecondary"), fontStyle: "italic" }}>
                  ... and {previewFiles.length - 30} more
                </li>
              ) : null}
            </ul>
          ) : (
            <span style={{ fontSize: "0.78rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
              No file changes between project HEAD, the mission branch, or the pending worktree state.
            </span>
          )}
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              data-action="merge-confirm"
              onClick={onConfirmMerge}
              disabled={state.summary.projectHasUncommittedChanges}
              style={buildRowButtonStyle(
                state.summary.projectHasUncommittedChanges ? "neutral" : "primary"
              )}
            >
              Merge into {state.summary.projectBranch}
            </button>
            <button
              type="button"
              data-action="merge-cancel"
              onClick={onClose}
              style={buildRowButtonStyle("neutral")}
            >
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {state.kind === "merging" ? (
        <span style={{ fontSize: "0.84rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
          Merging...
        </span>
      ) : null}

      {state.kind === "merged" ? (
        <>
          <span style={{ fontSize: "0.86rem", fontWeight: 600, color: readDesignTokenValue("appChrome.statusReadyText") }}>
            Merged · commit {state.mergedCommitSha.slice(0, 7)}
          </span>
          <span style={{ fontSize: "0.78rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
            The worktree has been removed. Your project folder now has the agent's commits.
          </span>
          <button
            type="button"
            data-action="merge-close"
            onClick={onClose}
            style={buildRowButtonStyle("neutral")}
          >
            Close
          </button>
        </>
      ) : null}

      {state.kind === "discardConfirm" ? (
        <>
          <span style={{ fontSize: "0.86rem", fontWeight: 600 }}>Drop the mission branch and worktree?</span>
          <span style={{ fontSize: "0.78rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
            This deletes the worktree and the <code>{`andromeda/mission/${props.missionId}`}</code> branch. The
            project folder is unchanged. This cannot be undone.
          </span>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              data-action="discard-confirm"
              onClick={onConfirmDiscard}
              style={buildRowButtonStyle("danger")}
            >
              Discard
            </button>
            <button
              type="button"
              data-action="discard-cancel"
              onClick={onClose}
              style={buildRowButtonStyle("neutral")}
            >
              Cancel
            </button>
          </div>
        </>
      ) : null}

      {state.kind === "discarding" ? (
        <span style={{ fontSize: "0.84rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
          Discarding...
        </span>
      ) : null}

      {state.kind === "discarded" ? (
        <>
          <span style={{ fontSize: "0.86rem", fontWeight: 600 }}>Mission discarded.</span>
          <button
            type="button"
            data-action="discard-close"
            onClick={onClose}
            style={buildRowButtonStyle("neutral")}
          >
            Close
          </button>
        </>
      ) : null}

      {state.kind === "error" ? (
        <>
          <div role="alert" style={buildErrorStyle()}>
            {state.error}
          </div>
          <button
            type="button"
            data-action="error-close"
            onClick={onClose}
            style={buildRowButtonStyle("neutral")}
          >
            Close
          </button>
        </>
      ) : null}
    </div>
  );
}

interface GitInitAffordanceProps {
  readonly phase: GitInitAffordancePhase;
  readonly error: string | null;
  readonly onLoadPreview: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

type GitInitAffordancePhase =
  | { kind: "needsInit"; projectId: string; rawError: string }
  | { kind: "previewing"; projectId: string }
  | {
      kind: "previewLoaded";
      projectId: string;
      preview: MissionPreviewGitInitResponsePayload;
    }
  | { kind: "initializing"; projectId: string }
  | { kind: "retrying"; projectId: string; commitSha: string };

function buildAffordancePanelStyle(): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    borderColor: readDesignTokenValue("safetyStates.approvalRequired"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderLeftWidth: "3px",
    borderRadius: "4px"
  };
}

function buildAffordanceFileListStyle(): CSSProperties {
  return {
    listStyle: "none",
    margin: 0,
    maxHeight: "180px",
    overflow: "auto",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    padding: "6px 8px"
  };
}

function buildSecondaryButtonStyle(disabled: boolean): CSSProperties {
  return {
    height: "32px",
    paddingLeft: "12px",
    paddingRight: "12px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: disabled
      ? readDesignTokenValue("appChrome.textSecondary")
      : readDesignTokenValue("appChrome.textPrimary"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    fontSize: "0.82rem",
    cursor: disabled ? "not-allowed" : "pointer"
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function GitInitAffordance(props: GitInitAffordanceProps): ReactElement {
  const { phase, error, onLoadPreview, onConfirm, onCancel } = props;
  const busy = phase.kind === "previewing" || phase.kind === "initializing" || phase.kind === "retrying";

  const headline = (() => {
    switch (phase.kind) {
      case "previewing":
        return "Loading file preview...";
      case "previewLoaded":
        return "Review what would be committed";
      case "initializing":
        return "Initializing git...";
      case "retrying":
        return "git init succeeded — retrying spawn...";
      default:
        return "This project isn't a git repository";
    }
  })();

  const description = (() => {
    switch (phase.kind) {
      case "needsInit":
        return "Andromeda needs git so the agent can run in an isolated worktree. We can initialize git here with a stack-aware .gitignore and a baseline commit. Nothing in your working tree changes.";
      case "previewing":
        return "Walking the project filesystem under the suggested .gitignore...";
      case "previewLoaded":
        return `${phase.preview.filesToCommit.length} file(s), ${formatBytes(phase.preview.totalBytes)} would be committed.${phase.preview.truncated ? " (List truncated to first 200; total is larger.)" : ""}`;
      case "initializing":
        return "Running git init, writing .gitignore, git add -A, and the baseline commit.";
      case "retrying":
        return `Initial commit ${phase.commitSha.slice(0, 7)}. Re-running mission spawn now.`;
    }
  })();

  return (
    <div
      data-component="andromeda-git-init-affordance"
      data-phase={phase.kind}
      style={buildAffordancePanelStyle()}
    >
      <span style={{ fontSize: "0.92rem", fontWeight: 600 }}>{headline}</span>
      <span style={{ fontSize: "0.84rem", color: readDesignTokenValue("appChrome.textSecondary"), lineHeight: 1.45 }}>
        {description}
      </span>

      {phase.kind === "previewLoaded" && phase.preview.filesToCommit.length > 0 ? (
        <ul style={buildAffordanceFileListStyle()} data-component="andromeda-git-init-file-list">
          {phase.preview.filesToCommit.map((file) => (
            <li
              key={file}
              style={{
                fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                fontSize: "0.78rem",
                color: readDesignTokenValue("appChrome.textPrimary"),
                paddingTop: "1px",
                paddingBottom: "1px"
              }}
            >
              {file}
            </li>
          ))}
        </ul>
      ) : null}

      {phase.kind === "previewLoaded" ? (
        <details style={{ fontSize: "0.78rem", color: readDesignTokenValue("appChrome.textSecondary") }}>
          <summary style={{ cursor: "pointer" }}>Suggested .gitignore</summary>
          <pre
            style={{
              marginTop: "6px",
              backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
              borderColor: readDesignTokenValue("appChrome.panelBorder"),
              borderStyle: "solid",
              borderWidth: "1px",
              borderRadius: "4px",
              padding: "8px",
              fontFamily: '"JetBrains Mono", ui-monospace, monospace',
              fontSize: "0.74rem",
              maxHeight: "160px",
              overflow: "auto",
              whiteSpace: "pre"
            }}
          >
            {phase.preview.suggestedGitignore}
          </pre>
        </details>
      ) : null}

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        {phase.kind === "needsInit" || phase.kind === "previewLoaded" ? (
          <>
            <button
              type="button"
              data-action="git-init-confirm"
              onClick={onConfirm}
              disabled={busy}
              style={buildPrimaryButtonStyle(busy)}
            >
              Initialize git and retry spawn
            </button>
            {phase.kind === "needsInit" ? (
              <button
                type="button"
                data-action="git-init-preview"
                onClick={onLoadPreview}
                disabled={busy}
                style={buildSecondaryButtonStyle(busy)}
              >
                Show me what would be committed
              </button>
            ) : null}
            <button
              type="button"
              data-action="git-init-cancel"
              onClick={onCancel}
              disabled={busy}
              style={buildSecondaryButtonStyle(busy)}
            >
              Cancel
            </button>
          </>
        ) : null}
      </div>

      {error !== null ? (
        <div role="alert" style={buildErrorStyle()} data-component="andromeda-git-init-error">
          {error}
        </div>
      ) : null}
    </div>
  );
}
