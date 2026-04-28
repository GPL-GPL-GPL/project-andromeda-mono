import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  FleetRun,
  Mission,
  MissionStatus,
  ProjectCatalogEntry
} from "@andromeda/shared/domain/types";

import { FleetOrchestrator, type FleetLaunchResult } from "./FleetOrchestrator";
import { MissionDetailView } from "./MissionDetailView";

const REFRESH_INTERVAL_MS = 4_000;

interface FleetsTabProps {
  readonly catalog: readonly ProjectCatalogEntry[];
  readonly composerStarId: string | null;
}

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
  const [nativeLaunchNotice, setNativeLaunchNotice] = useState<string | null>(null);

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

  const handleLaunched = useCallback(
    (result: FleetLaunchResult): void => {
      if (result.kind === "executionRun") {
        setSelectedFleetId(null);
        setNativeLaunchNotice(`ExecutionRun ${shortId(result.id)} created in Runs.`);
        void refresh();
        return;
      }
      setNativeLaunchNotice(null);
      setSelectedFleetId(result.id);
      void refresh();
    },
    [refresh]
  );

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
      <FleetOrchestrator
        catalog={props.catalog}
        composerStarId={props.composerStarId}
        onLaunched={handleLaunched}
      />
      {nativeLaunchNotice !== null ? (
        <p style={EMPTY_HINT_STYLE}>{nativeLaunchNotice}</p>
      ) : null}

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
            disabled={
              fleet.status === "succeeded" ||
              fleet.status === "failed" ||
              fleet.status === "blocked" ||
              fleet.status === "aborted"
            }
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
                      <>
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
                              mission.status === "cancelled"
                            }
                          >
                            Abort lane
                          </button>
                        </div>
                        {/* Live activity feed — same component MissionsTab uses
                            for one-off mission cards. Polls mission:queryAudit
                            every 2s (POLL_INTERVAL_MS) and appends new audit
                            entries (assistant text, tool calls, commits, turn
                            boundaries). active=false once the lane mission
                            reaches a terminal state to stop polling. */}
                        <MissionDetailView
                          missionId={mission.id}
                          active={
                            mission.status !== "complete" &&
                            mission.status !== "cancelled"
                          }
                        />
                      </>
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

function shortId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8);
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
