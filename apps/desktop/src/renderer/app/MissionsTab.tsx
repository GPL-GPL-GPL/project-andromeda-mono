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
  Mission,
  ProjectStar,
  WorkerRole,
  WorkerRuntime
} from "@andromeda/shared/domain/types";

const MISSION_REFRESH_INTERVAL_MS = 2000;

const RUNTIMES: readonly WorkerRuntime[] = [
  "codex-cli",
  "claude-code-cli",
  "openai-api",
  "anthropic-api"
];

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
  "codex-cli": "Codex CLI",
  "claude-code-cli": "Claude Code CLI",
  "openai-api": "OpenAI API",
  "anthropic-api": "Anthropic API"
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

  const [runtime, setRuntime] = useState<WorkerRuntime>("codex-cli");
  const [role, setRole] = useState<WorkerRole>("implementer");
  const [sandboxMode, setSandboxMode] = useState<Mission["sandboxMode"]>("read-only");
  const [prompt, setPrompt] = useState<string>("");
  const [spawning, setSpawning] = useState<boolean>(false);
  const [spawnError, setSpawnError] = useState<string | null>(null);
  const [missions, setMissions] = useState<readonly Mission[]>([]);

  const targetStar = useMemo(() => {
    if (composerStarId === null) {
      return null;
    }
    return stars.find((star) => star.catalogEntry.id === composerStarId) ?? null;
  }, [composerStarId, stars]);

  const targetStarName = targetStar?.catalogEntry.name ?? null;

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
    try {
      const createResponse = await window.andromeda.mission.create({
        targetStarId: composerStarId,
        prompt: prompt.trim(),
        runtime,
        role,
        sandboxMode
      });
      if (!createResponse.ok) {
        setSpawnError(`Create failed: ${createResponse.error}`);
        return;
      }
      const missionId = createResponse.data.mission.id;
      const startResponse = await window.andromeda.mission.start({ missionId });
      if (!startResponse.ok) {
        setSpawnError(`Start failed: ${startResponse.error}`);
        return;
      }
      setPrompt("");
      // Optimistically push the started mission into the visible list; the
      // 2s poll will reconcile shortly after.
      setMissions((prev) => [startResponse.data.mission, ...prev]);
      onMissionsChanged?.([startResponse.data.mission, ...missions]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSpawnError(`Unexpected error: ${message}`);
    } finally {
      setSpawning(false);
    }
  }, [composerStarId, missions, onMissionsChanged, prompt, role, runtime, sandboxMode]);

  return (
    <div style={buildPanelStyle()} data-component="andromeda-missions-tab">
      <section data-component="andromeda-mission-composer" style={buildPanelStyle()}>
        <h3 style={buildSectionTitleStyle()}>Spawn agent</h3>
        {targetStarName === null ? (
          <p style={buildEmptyHintStyle()} data-component="andromeda-mission-composer-hint">
            Click a project star in the galaxy (or a row in the catalog tab) to
            choose a target. Then pick a runtime, role, sandbox, and prompt.
          </p>
        ) : (
          <p style={buildEmptyHintStyle()}>
            Target: <strong style={{ color: readDesignTokenValue("appChrome.textPrimary") }}>{targetStarName}</strong>
          </p>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <span style={buildLabelStyle()}>Runtime</span>
            <select
              data-action="mission-runtime"
              value={runtime}
              onChange={(event) => {
                setRuntime(event.target.value as WorkerRuntime);
              }}
              style={buildInputStyle()}
            >
              {RUNTIMES.map((value) => (
                <option key={value} value={value}>
                  {RUNTIME_LABELS[value]}
                </option>
              ))}
            </select>
          </label>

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
      </section>

      <section data-component="andromeda-mission-list" style={buildPanelStyle()}>
        <h3 style={buildSectionTitleStyle()}>Missions ({missions.length})</h3>
        {missions.length === 0 ? (
          <p style={buildEmptyHintStyle()}>No missions yet. Spawn one above.</p>
        ) : (
          <ul style={buildMissionListStyle()}>
            {missions.map((mission) => {
              const targetName =
                stars.find((star) => star.catalogEntry.id === mission.targetStarId)?.catalogEntry
                  .name ?? mission.targetStarId;
              const promptPreview =
                mission.prompt.length > 80 ? `${mission.prompt.slice(0, 80)}...` : mission.prompt;
              return (
                <li
                  key={mission.id}
                  data-mission-id={mission.id}
                  data-mission-status={mission.status}
                  style={buildMissionItemStyle(mission.status)}
                >
                  <span style={{ fontSize: "0.86rem", fontWeight: 600 }}>{targetName}</span>
                  <span style={buildMissionMetaStyle()}>
                    {mission.runtime} · {mission.role} · {mission.sandboxMode} · {mission.status}
                  </span>
                  <span style={{ ...buildMissionMetaStyle(), opacity: 0.85 }}>{promptPreview}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
