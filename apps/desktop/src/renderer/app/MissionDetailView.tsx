import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type { MissionAuditEntry } from "@andromeda/shared/domain/types";

const MONO_FONT_STACK = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const POLL_INTERVAL_MS = 2000;
const DEFAULT_LIMIT = 500;

export interface MissionDetailViewProps {
  readonly missionId: string;
  /**
   * Set false to pause polling — used when the mission row is collapsed
   * or the mission has reached a terminal state and no new entries can
   * arrive. Toggling true resumes from the most recent timestamp seen
   * so we don't re-fetch already-rendered entries.
   */
  readonly active: boolean;
}

/**
 * Renders the audit-log activity feed for a single mission. Polls
 * `mission:queryAudit` at POLL_INTERVAL_MS and appends only new entries
 * (filtered by sinceIso so we don't re-render the backlog every tick).
 *
 * Layout: a scrollable list, oldest at top, newest at bottom. Auto-scrolls
 * to the bottom when new entries arrive *and* the user is already pinned
 * to the bottom; if the user has scrolled up to read history, auto-scroll
 * pauses until they scroll back to the bottom.
 *
 * Each entry renders one line: time + a glyph indicating the kind +
 * a one-liner derived from the payload. Click an entry to expand its
 * full payload as collapsed JSON.
 */
export function MissionDetailView(props: MissionDetailViewProps): ReactElement {
  const { missionId, active } = props;

  const [entries, setEntries] = useState<readonly MissionAuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef<boolean>(true);
  // Tracks audit entry ids we've already rendered. Prevents the duplicate-
  // React-key warning if the server's `since` filter ever returns the
  // boundary entry (e.g., from a regression in the audit-log query path)
  // or if two poll ticks race during a sendPrompt-induced burst.
  const seenIdsRef = useRef<Set<string>>(new Set<string>());

  // Poll loop. Resets entries when missionId changes; reuses the latest
  // sinceIso between ticks so each request is incremental.
  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    let lastSeen: string | null = null;
    seenIdsRef.current = new Set<string>();
    setEntries([]);
    setError(null);

    const tick = async (): Promise<void> => {
      if (cancelled) return;
      if (typeof window.andromeda.mission.queryAudit !== "function") {
        setError("Andromeda's preload bundle is missing the queryAudit channel. Restart the dev server.");
        return;
      }
      try {
        const response = await window.andromeda.mission.queryAudit({
          missionId,
          ...(lastSeen !== null ? { sinceIso: lastSeen } : {}),
          limit: DEFAULT_LIMIT
        });
        if (cancelled) return;
        if (!response.ok) {
          setError(`Activity fetch failed: ${response.error}`);
          return;
        }
        if (response.data.entries.length === 0) {
          return;
        }
        const fresh: MissionAuditEntry[] = [];
        for (const entry of response.data.entries) {
          if (seenIdsRef.current.has(entry.id)) continue;
          seenIdsRef.current.add(entry.id);
          fresh.push(entry);
        }
        if (fresh.length === 0) {
          // Server returned only entries we already had. Still advance
          // lastSeen so the next tick doesn't re-pull the same range.
          const lastEntry = response.data.entries[response.data.entries.length - 1];
          if (lastEntry !== undefined) {
            lastSeen = lastEntry.occurredAt;
          }
          return;
        }
        lastSeen = fresh[fresh.length - 1]?.occurredAt ?? lastSeen;
        setEntries((previous) => [...previous, ...fresh]);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setError(`Unexpected activity error: ${message}`);
      }
    };

    void tick();
    const handle = setInterval(() => {
      void tick();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(handle);
    };
  }, [missionId, active]);

  // Auto-scroll to bottom on new entries iff the user was already pinned.
  useEffect(() => {
    const node = scrollRef.current;
    if (node === null) return;
    if (pinnedToBottomRef.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [entries.length]);

  return (
    <div
      data-component="andromeda-mission-detail"
      data-mission-id={missionId}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      style={{
        margin: "6px 0 0 0",
        padding: "0",
        display: "flex",
        flexDirection: "column",
        gap: "0"
      }}
    >
      <span
        style={{
          fontSize: "0.7rem",
          fontFamily: MONO_FONT_STACK,
          color: readDesignTokenValue("appChrome.textSecondary"),
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          marginBottom: "4px"
        }}
      >
        Activity ({entries.length})
      </span>
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const target = event.currentTarget;
          const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight;
          pinnedToBottomRef.current = distanceFromBottom < 12;
        }}
        style={buildScrollerStyle()}
      >
        {entries.length === 0 ? (
          <span style={buildEmptyStyle()}>
            {active
              ? "Waiting for the agent's first event..."
              : "No activity recorded yet."}
          </span>
        ) : (
          entries.map((entry) => (
            <DetailEntry
              key={entry.id}
              entry={entry}
              expanded={expandedIds.has(entry.id)}
              onToggle={() => {
                setExpandedIds((previous) => {
                  const next = new Set(previous);
                  if (next.has(entry.id)) next.delete(entry.id);
                  else next.add(entry.id);
                  return next;
                });
              }}
            />
          ))
        )}
      </div>
      {error !== null ? (
        <div
          role="alert"
          style={{
            marginTop: "4px",
            padding: "4px 8px",
            backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
            color: readDesignTokenValue("appChrome.textPrimary"),
            border: `1px solid ${readDesignTokenValue("safetyStates.denied")}`,
            borderRadius: "4px",
            fontSize: "0.74rem",
            fontFamily: MONO_FONT_STACK
          }}
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}

interface DetailEntryProps {
  readonly entry: MissionAuditEntry;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

function DetailEntry(props: DetailEntryProps): ReactElement {
  const { entry, expanded, onToggle } = props;
  const glyph = glyphForKind(entry.kind);
  const summary = oneLinerFor(entry);
  const time = entry.occurredAt.slice(11, 19); // HH:MM:SS

  return (
    <div
      data-entry-id={entry.id}
      onClick={onToggle}
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "3px 8px",
        cursor: "pointer",
        borderBottom: `1px solid ${readDesignTokenValue("appChrome.hairline")}`
      }}
    >
      <div style={{ display: "flex", gap: "8px", alignItems: "baseline" }}>
        <span style={buildTimestampStyle()}>{time}</span>
        <span style={buildGlyphStyle(entry.kind)}>{glyph}</span>
        <span style={buildSummaryStyle()}>{summary}</span>
      </div>
      {expanded ? (
        <pre style={buildPayloadStyle()}>
          {JSON.stringify({ actionKind: entry.actionKind, payload: entry.payload }, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}

function glyphForKind(kind: string): string {
  switch (kind) {
    case "review":
      return "⟶";
    case "blocker":
      return "⚠";
    case "spawn":
      return "+";
    case "telemetry":
      return "·";
    case "usage":
      return "$";
    default:
      return "•";
  }
}

function oneLinerFor(entry: MissionAuditEntry): string {
  // Andromeda Agent SDK assistant turns carry tool uses + text under
  // payload.kind === "assistant-turn". Pull the first tool use or first
  // text fragment for the summary.
  const payload = entry.payload as Record<string, unknown>;
  if (payload["kind"] === "assistant-turn") {
    const toolUses = payload["toolUses"] as Array<{ name: string; input: unknown }> | undefined;
    if (toolUses !== undefined && toolUses.length > 0) {
      const first = toolUses[0];
      if (first !== undefined) {
        const argHint = describeToolInput(first.input);
        return `${first.name}${argHint.length > 0 ? `(${argHint})` : ""}`;
      }
    }
    const text = typeof payload["text"] === "string" ? payload["text"] : "";
    if (text.length > 0) {
      return truncate(text, 96);
    }
    return "(empty assistant turn)";
  }
  if (payload["subkind"] === "worktree-committed") {
    const fileCount = typeof payload["fileCount"] === "number" ? payload["fileCount"] : 0;
    const shortSha = typeof payload["shortSha"] === "string" ? payload["shortSha"] : "";
    return `committed ${fileCount} file${fileCount === 1 ? "" : "s"} — ${shortSha}`;
  }
  if (payload["subkind"] === "turn-end") {
    const stop = typeof payload["stopReason"] === "string" ? payload["stopReason"] : "?";
    return `turn end (${stop})`;
  }
  if (payload["subkind"] === "session-closed") {
    return "session closed";
  }
  if (entry.actionKind === "mission.followUp.sent") {
    return "user sent follow-up";
  }
  if (entry.actionKind === "mission.complete") {
    return "user marked complete";
  }
  if (entry.actionKind === "worker.spawned") {
    return "worker spawned";
  }
  return entry.actionKind;
}

function describeToolInput(input: unknown): string {
  if (input === null || typeof input !== "object") {
    return "";
  }
  const obj = input as Record<string, unknown>;
  // Common identifying fields across SDK tools.
  const path = pickString(obj, ["file_path", "path", "pattern", "command"]);
  if (path !== null) {
    return truncate(path, 60);
  }
  return "";
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return null;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function buildScrollerStyle(): CSSProperties {
  return {
    backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: "4px",
    maxHeight: "240px",
    overflow: "auto",
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.74rem",
    color: readDesignTokenValue("appChrome.textPrimary")
  };
}

function buildEmptyStyle(): CSSProperties {
  return {
    padding: "12px 8px",
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.74rem"
  };
}

function buildTimestampStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.7rem",
    minWidth: "60px"
  };
}

function buildGlyphStyle(kind: string): CSSProperties {
  const color =
    kind === "blocker"
      ? readDesignTokenValue("safetyStates.denied")
      : kind === "spawn"
        ? readDesignTokenValue("appChrome.statusReadyText")
        : readDesignTokenValue("appChrome.focusRing");
  return {
    color,
    minWidth: "16px",
    fontWeight: 600
  };
}

function buildSummaryStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textPrimary"),
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  };
}

function buildPayloadStyle(): CSSProperties {
  return {
    margin: "4px 0 0 68px",
    padding: "6px 8px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textSecondary"),
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: "3px",
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.7rem",
    lineHeight: 1.4,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    maxHeight: "180px",
    overflow: "auto"
  };
}
