import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  FleetRun,
  FleetTarget,
  Mission,
  MissionStatus,
  ProjectCatalogEntry
} from "@andromeda/shared/domain/types";

const REFRESH_INTERVAL_MS = 4_000;

interface FleetsTabProps {
  readonly catalog: readonly ProjectCatalogEntry[];
  readonly composerStarId: string | null;
}

type TargetMode = "home" | "project";

interface FleetWithMissions {
  readonly fleet: FleetRun;
  readonly missions: readonly Mission[];
}

export function FleetsTab(props: FleetsTabProps): ReactElement {
  const fleetApi = window.andromeda?.fleet;
  const apiAvailable = fleetApi !== undefined && typeof fleetApi.list === "function";

  const [fleets, setFleets] = useState<readonly FleetRun[]>([]);
  const [selectedFleetId, setSelectedFleetId] = useState<string | null>(null);
  const [detail, setDetail] = useState<FleetWithMissions | null>(null);
  const [loadingList, setLoadingList] = useState<boolean>(apiAvailable);
  const [error, setError] = useState<string | null>(null);

  // Composer state
  const [specPath, setSpecPath] = useState<string>("");
  const [targetMode, setTargetMode] = useState<TargetMode>("home");
  const [targetStarId, setTargetStarId] = useState<string>(props.composerStarId ?? "");
  const [launching, setLaunching] = useState<boolean>(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    if (!apiAvailable) return;
    const res = await window.andromeda.fleet.list();
    if (res.ok) {
      setFleets(res.data.fleets);
      setError(null);
    } else {
      setError(`fleet:list failed: ${res.error}`);
    }
    setLoadingList(false);
  }, []);

  const refreshDetail = useCallback(
    async (fleetRunId: string): Promise<void> => {
      if (!apiAvailable) return;
      const res = await window.andromeda.fleet.get({ fleetRunId });
      if (res.ok) {
        const fleet = res.data.fleet;
        if (fleet === null) {
          setDetail(null);
        } else {
          setDetail({ fleet, missions: res.data.missions });
        }
      }
    },
    [apiAvailable]
  );

  useEffect(() => {
    if (!apiAvailable) return;
    void refresh();
    const handle = window.setInterval(refresh, REFRESH_INTERVAL_MS);
    const unsubscribe = window.andromeda.fleet.onEvent(() => {
      void refresh();
      if (selectedFleetId !== null) {
        void refreshDetail(selectedFleetId);
      }
    });
    return () => {
      window.clearInterval(handle);
      unsubscribe();
    };
  }, [apiAvailable, refresh, refreshDetail, selectedFleetId]);

  useEffect(() => {
    if (selectedFleetId === null) {
      setDetail(null);
      return;
    }
    void refreshDetail(selectedFleetId);
  }, [refreshDetail, selectedFleetId]);

  const handleLaunch = useCallback(async (): Promise<void> => {
    if (!apiAvailable) {
      setLaunchError("Fleet IPC is not exposed by the preload bundle.");
      return;
    }
    if (specPath.trim().length === 0) {
      setLaunchError("Spec path is required.");
      return;
    }
    let target: FleetTarget;
    if (targetMode === "home") {
      target = { kind: "home" };
    } else {
      if (targetStarId.trim().length === 0) {
        setLaunchError("Pick a project from the catalog first.");
        return;
      }
      target = { kind: "project", starId: targetStarId };
    }
    setLaunching(true);
    setLaunchError(null);
    const res = await window.andromeda.fleet.start({
      specPath: specPath.trim(),
      target,
      options: {}
    });
    setLaunching(false);
    if (res.ok) {
      setSelectedFleetId(res.data.fleetRunId);
      setSpecPath("");
      void refresh();
    } else {
      setLaunchError(res.error);
    }
  }, [specPath, targetMode, targetStarId, refresh]);

  const projectOptions = useMemo(() => {
    return props.catalog
      .filter((p) => p.lifecycle !== "dormant")
      .map((p) => ({ id: p.id, label: p.name }));
  }, [props.catalog]);

  if (!apiAvailable) {
    return (
      <div data-component="andromeda-fleets-tab" style={ROOT_STYLE}>
        <section style={COMPOSER_STYLE} aria-label="Fleet API unavailable">
          <h2 style={SECTION_HEADING_STYLE}>Fleet API unavailable</h2>
          <p style={ERROR_STYLE}>
            window.andromeda.fleet was not exposed by the preload bundle. The
            Electron window most likely started before this code shipped, or
            the preload script crashed during contextBridge.exposeInMainWorld.
          </p>
          <p style={EMPTY_HINT_STYLE}>
            Fix: stop npm run dev (Ctrl+C) and restart it. If that doesn&apos;t
            help, open the main-process terminal and the renderer DevTools
            console for the underlying error.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div data-component="andromeda-fleets-tab" style={ROOT_STYLE}>
      <section style={COMPOSER_STYLE} aria-label="Launch fleet">
        <h2 style={SECTION_HEADING_STYLE}>Launch fleet</h2>
        <label style={FIELD_LABEL_STYLE}>
          <span>Fleet-spec markdown path (relative to repo root)</span>
          <input
            type="text"
            value={specPath}
            placeholder="docs/dev-spec-deployer-smoke-2026-04-27.md"
            onChange={(e) => setSpecPath(e.currentTarget.value)}
            style={INPUT_STYLE}
            disabled={launching}
            data-testid="fleet-spec-path"
          />
        </label>
        <div style={RADIO_ROW_STYLE} role="radiogroup" aria-label="Fleet target">
          <label style={RADIO_LABEL_STYLE}>
            <input
              type="radio"
              name="fleet-target"
              value="home"
              checked={targetMode === "home"}
              onChange={() => setTargetMode("home")}
              disabled={launching}
            />
            <span>Home base</span>
          </label>
          <label style={RADIO_LABEL_STYLE}>
            <input
              type="radio"
              name="fleet-target"
              value="project"
              checked={targetMode === "project"}
              onChange={() => setTargetMode("project")}
              disabled={launching}
            />
            <span>Project</span>
          </label>
          <label style={{ ...RADIO_LABEL_STYLE, opacity: 0.5 }}>
            <input
              type="radio"
              name="fleet-target"
              value="newProject"
              disabled
              title="V2 - coming soon"
            />
            <span>New project</span>
          </label>
        </div>
        {targetMode === "project" ? (
          <label style={FIELD_LABEL_STYLE}>
            <span>Pick a project</span>
            <select
              value={targetStarId}
              onChange={(e) => setTargetStarId(e.currentTarget.value)}
              style={INPUT_STYLE}
              disabled={launching}
            >
              <option value="">Select...</option>
              {projectOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          onClick={handleLaunch}
          disabled={launching}
          style={BUTTON_STYLE}
          data-testid="fleet-launch-button"
        >
          {launching ? "Launching..." : "Launch fleet"}
        </button>
        {launchError !== null ? <p style={ERROR_STYLE}>{launchError}</p> : null}
      </section>

      <section style={LIST_STYLE} aria-label="Fleet runs">
        <h2 style={SECTION_HEADING_STYLE}>Fleet runs</h2>
        {loadingList ? <p>Loading...</p> : null}
        {!loadingList && fleets.length === 0 ? (
          <p style={EMPTY_HINT_STYLE}>No fleet runs yet. Launch one above.</p>
        ) : null}
        {error !== null ? <p style={ERROR_STYLE}>{error}</p> : null}
        <ul style={LIST_RESET_STYLE}>
          {fleets.map((f) => {
            const totalWaves = f.waves.length;
            const mergedWaves = f.waves.filter((w) => w.merged).length;
            const isSelected = f.id === selectedFleetId;
            return (
              <li
                key={f.id}
                data-fleet-id={f.id}
                data-active={isSelected}
                style={isSelected ? FLEET_ROW_ACTIVE_STYLE : FLEET_ROW_STYLE}
                onClick={() => setSelectedFleetId(f.id)}
              >
                <div style={FLEET_ROW_TITLE_STYLE}>{shortPath(f.specPath)}</div>
                <div style={FLEET_ROW_META_STYLE}>
                  <span data-fleet-status={f.status}>{f.status}</span>
                  <span>
                    {mergedWaves}/{totalWaves} waves merged
                  </span>
                  <span>{f.integrationBranch}</span>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {detail !== null ? (
        <FleetDetailView
          detail={detail}
          onAbortLane={async (laneId) => {
            await window.andromeda.fleet.abortLane({
              fleetRunId: detail.fleet.id,
              laneId
            });
            void refreshDetail(detail.fleet.id);
          }}
          onAbortRun={async () => {
            await window.andromeda.fleet.abortRun({ fleetRunId: detail.fleet.id });
            void refreshDetail(detail.fleet.id);
          }}
        />
      ) : null}
    </div>
  );
}

interface FleetDetailViewProps {
  readonly detail: FleetWithMissions;
  readonly onAbortLane: (laneId: string) => Promise<void>;
  readonly onAbortRun: () => Promise<void>;
}

export function FleetDetailView(props: FleetDetailViewProps): ReactElement {
  const { fleet, missions } = props.detail;
  const missionsByLane = useMemo(() => {
    const map = new Map<string, Mission>();
    for (const m of missions) {
      if (m.laneId !== undefined) map.set(m.laneId, m);
    }
    return map;
  }, [missions]);

  return (
    <section style={DETAIL_STYLE} aria-label={`Fleet ${fleet.id}`}>
      <header style={DETAIL_HEADER_STYLE}>
        <h2 style={SECTION_HEADING_STYLE}>{shortPath(fleet.specPath)}</h2>
        <div style={DETAIL_META_STYLE}>
          <span data-fleet-status={fleet.status}>{fleet.status}</span>
          <span>integration: {fleet.integrationBranch}</span>
          <span>base: {fleet.baseSha.slice(0, 10)}</span>
          <button
            type="button"
            onClick={props.onAbortRun}
            style={DETAIL_ABORT_BUTTON_STYLE}
            disabled={fleet.status === "succeeded" || fleet.status === "failed" || fleet.status === "aborted"}
          >
            Abort run
          </button>
        </div>
      </header>
      <ol style={LIST_RESET_STYLE}>
        {fleet.waves.map((wave) => (
          <li key={wave.index} style={WAVE_STYLE}>
            <h3 style={WAVE_HEADING_STYLE}>
              Wave {wave.index} {wave.merged ? "[MERGED]" : ""}
            </h3>
            <ul style={WAVE_LANES_STYLE}>
              {wave.laneIds.map((laneId) => {
                const mission = missionsByLane.get(laneId);
                return (
                  <li key={laneId} style={LANE_CARD_STYLE} data-lane-id={laneId}>
                    <div style={LANE_HEADER_STYLE}>
                      <strong>{laneId}</strong>
                      <span data-mission-status={mission?.status ?? "pending"}>
                        {laneStatusLabel(mission?.status)}
                      </span>
                    </div>
                    {mission !== undefined ? (
                      <div style={LANE_META_STYLE}>
                        <span>mission {mission.id.slice(0, 8)}</span>
                        {mission.worktreePath !== null ? (
                          <span title={mission.worktreePath}>
                            wt: {shortPath(mission.worktreePath)}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => props.onAbortLane(laneId)}
                          style={LANE_ABORT_BUTTON_STYLE}
                          disabled={
                            mission.status === "complete" ||
                            mission.status === "cancelled" ||
                            mission.status === "awaiting"
                          }
                        >
                          Abort lane
                        </button>
                      </div>
                    ) : (
                      <div style={LANE_META_STYLE}>
                        <span>not yet spawned</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}

function laneStatusLabel(status: MissionStatus | undefined): string {
  if (status === undefined) return "pending";
  if (status === "awaiting") return "awaiting (lane done)";
  return status;
}

function shortPath(p: string): string {
  const parts = p.split(/[/\\]/u);
  return parts.length <= 3 ? p : `.../${parts.slice(-2).join("/")}`;
}

// ---------------------------------------------------------------------------
// Inline styles - all colors source from packages/shared/src/design/tokens.ts
// to satisfy check-hardcoded-visuals.
// ---------------------------------------------------------------------------

const TOKEN_TEXT_PRIMARY = readDesignTokenValue("appChrome.textPrimary");
const TOKEN_TEXT_SECONDARY = readDesignTokenValue("appChrome.textSecondary");
const TOKEN_PANEL_SURFACE = readDesignTokenValue("appChrome.panelSurface");
const TOKEN_CONTROL_SURFACE = readDesignTokenValue("appChrome.controlSurface");
const TOKEN_CONTROL_SURFACE_HOVER = readDesignTokenValue("appChrome.controlSurfaceHover");
const TOKEN_PANEL_BORDER = readDesignTokenValue("appChrome.panelBorder");
const TOKEN_HAIRLINE = readDesignTokenValue("appChrome.hairline");
const TOKEN_FOCUS_RING = readDesignTokenValue("appChrome.focusRing");
const TOKEN_STATUS_READY_SURFACE = readDesignTokenValue("appChrome.statusReadySurface");
const TOKEN_STATUS_READY_TEXT = readDesignTokenValue("appChrome.statusReadyText");
const TOKEN_DENIED = readDesignTokenValue("safetyStates.denied");

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 16,
  padding: 12,
  minWidth: 0,
  overflow: "hidden",
  color: TOKEN_TEXT_PRIMARY
};

const SECTION_HEADING_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 13,
  textTransform: "uppercase",
  letterSpacing: "0.16em",
  color: TOKEN_TEXT_PRIMARY
};

const COMPOSER_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: 12,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 6,
  background: TOKEN_PANEL_SURFACE
};

const LIST_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8
};

const LIST_RESET_STYLE: CSSProperties = {
  listStyle: "none",
  padding: 0,
  margin: 0,
  display: "flex",
  flexDirection: "column",
  gap: 6
};

const FIELD_LABEL_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  fontSize: 12,
  color: TOKEN_TEXT_SECONDARY
};

const INPUT_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 4,
  color: TOKEN_TEXT_PRIMARY,
  fontFamily: "inherit",
  fontSize: 12,
  padding: "6px 8px"
};

const BUTTON_STYLE: CSSProperties = {
  background: TOKEN_STATUS_READY_SURFACE,
  border: `1px solid ${TOKEN_FOCUS_RING}`,
  borderRadius: 4,
  color: TOKEN_STATUS_READY_TEXT,
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: 12,
  padding: "6px 12px"
};

const RADIO_ROW_STYLE: CSSProperties = {
  display: "flex",
  gap: 12,
  fontSize: 12,
  color: TOKEN_TEXT_PRIMARY
};

const RADIO_LABEL_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4
};

const ERROR_STYLE: CSSProperties = {
  color: TOKEN_DENIED,
  fontSize: 12,
  margin: 0
};

const EMPTY_HINT_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontSize: 12,
  margin: 0
};

const FLEET_ROW_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 4,
  cursor: "pointer",
  padding: "8px 10px",
  color: TOKEN_TEXT_PRIMARY
};

const FLEET_ROW_ACTIVE_STYLE: CSSProperties = {
  ...FLEET_ROW_STYLE,
  background: TOKEN_CONTROL_SURFACE_HOVER,
  border: `1px solid ${TOKEN_FOCUS_RING}`
};

const FLEET_ROW_TITLE_STYLE: CSSProperties = {
  fontSize: 13,
  fontWeight: 600
};

const FLEET_ROW_META_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 12,
  fontSize: 11,
  color: TOKEN_TEXT_SECONDARY,
  marginTop: 4
};

const DETAIL_STYLE: CSSProperties = {
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: 6,
  padding: 12,
  display: "flex",
  flexDirection: "column",
  gap: 12,
  minWidth: 0,
  overflow: "hidden",
  background: TOKEN_PANEL_SURFACE,
  color: TOKEN_TEXT_PRIMARY
};

const DETAIL_HEADER_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6
};

const DETAIL_META_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 12,
  fontSize: 11,
  color: TOKEN_TEXT_SECONDARY,
  alignItems: "center"
};

const DETAIL_ABORT_BUTTON_STYLE: CSSProperties = {
  ...BUTTON_STYLE,
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_DENIED}`,
  color: TOKEN_DENIED
};

const WAVE_STYLE: CSSProperties = {
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 4,
  padding: 10
};

const WAVE_HEADING_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 12,
  textTransform: "uppercase",
  letterSpacing: "0.14em",
  marginBottom: 8,
  color: TOKEN_TEXT_PRIMARY
};

const WAVE_LANES_STYLE: CSSProperties = {
  ...LIST_RESET_STYLE,
  flexDirection: "column",
  gap: 6
};

const LANE_CARD_STYLE: CSSProperties = {
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: 4,
  padding: "6px 8px",
  display: "flex",
  flexDirection: "column",
  gap: 4
};

const LANE_HEADER_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "baseline",
  fontSize: 12,
  color: TOKEN_TEXT_PRIMARY
};

const LANE_META_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 10,
  fontSize: 11,
  color: TOKEN_TEXT_SECONDARY,
  alignItems: "center"
};

const LANE_ABORT_BUTTON_STYLE: CSSProperties = {
  ...BUTTON_STYLE,
  background: TOKEN_CONTROL_SURFACE,
  border: `1px solid ${TOKEN_DENIED}`,
  color: TOKEN_DENIED,
  fontSize: 10,
  padding: "3px 8px"
};
