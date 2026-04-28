/**
 * Andromeda terminology — single source of truth for hover panels and
 * inline descriptions across the renderer. When prose drifts, it drifts
 * here; UI surfaces consume entries by key.
 *
 * Adding a new term: pick a category, add the entry, then wire a
 * `<TermTooltip term="cat:value">` (or `getTerm("cat:value").body` for
 * inline description lines) at every surface that lets the user pick or
 * see the value.
 */

export type AndromedaTermCategory =
  | "role"
  | "runtime"
  | "sandbox"
  | "missionStatus"
  | "lifecycle"
  | "tab";

export interface AndromedaTerm {
  readonly title: string;
  readonly body: string;
  readonly category: AndromedaTermCategory;
}

export const ANDROMEDA_TERMS = {
  // ---- Worker roles --------------------------------------------------------
  "role:architect": {
    category: "role",
    title: "Architect",
    body: "Plans the change before any code is written. Outputs a structured plan (file list, intent, risks) that a downstream write-mode mission can consume."
  },
  "role:implementer": {
    category: "role",
    title: "Implementer",
    body: "Builds or edits code. The default for 'do the thing' missions. Honors a predecessor architect plan when one exists."
  },
  "role:reviewer": {
    category: "role",
    title: "Reviewer",
    body: "Audits a diff or plan. Returns a review bundle — merge-ready / needs-work / blocked — without writing code itself."
  },
  "role:researcher": {
    category: "role",
    title: "Researcher",
    body: "Explores the codebase to answer a question. Produces a report; does not modify files."
  },
  "role:operator": {
    category: "role",
    title: "Operator",
    body: "Drives stateful tooling — runs scripts, kicks off processes, gathers logs. Use when the mission is more about orchestration than authorship."
  },

  // ---- Runtimes ------------------------------------------------------------
  "runtime:andromeda-agent": {
    category: "runtime",
    title: "Andromeda Agent",
    body: "In-process Claude Agent SDK harness. Andromeda owns the agent loop end-to-end: tool calls stream live to the activity feed, the session stays parked in `awaiting` between turns, follow-ups reuse the same session. Routes through your Claude Max subscription via `claude /login`."
  },

  // ---- Sandbox modes -------------------------------------------------------
  "sandbox:read-only": {
    category: "sandbox",
    title: "Read-only",
    body: "Agent can read every file in the worktree but cannot write or run shell commands. Safest mode — use for summarization, research, and audits."
  },
  "sandbox:workspace-write": {
    category: "sandbox",
    title: "Workspace write",
    body: "Agent can write files inside the worktree. Cannot reach outside the worktree or run network commands. Default for code-modifying missions."
  },
  "sandbox:danger-full-access": {
    category: "sandbox",
    title: "Danger — full access",
    body: "Agent has unrestricted shell + filesystem access. Reserve for trusted operations like installing dependencies. Every action is audited."
  },

  // ---- Mission statuses ----------------------------------------------------
  "missionStatus:draft": {
    category: "missionStatus",
    title: "Draft",
    body: "Mission has been created but not started. No worker is running yet."
  },
  "missionStatus:planned": {
    category: "missionStatus",
    title: "Planned",
    body: "An architect mission has produced an approved plan; a write mission is queued to consume it."
  },
  "missionStatus:running": {
    category: "missionStatus",
    title: "Running",
    body: "Worker is actively executing inside the worktree. The active-mission ring shows on the target star."
  },
  "missionStatus:awaiting": {
    category: "missionStatus",
    title: "Awaiting",
    body: "Agent finished its turn and is parked at the planet awaiting a follow-up. Use the inline composer to send another instruction, or click Complete to bring the agent home."
  },
  "missionStatus:reviewing": {
    category: "missionStatus",
    title: "Reviewing",
    body: "Mission produced a review bundle awaiting human or reviewer-agent decision."
  },
  "missionStatus:blocked": {
    category: "missionStatus",
    title: "Blocked",
    body: "Worker stopped because of a safety gate, runtime error, or unresolved approval. Check the audit log for the reason."
  },
  "missionStatus:complete": {
    category: "missionStatus",
    title: "Complete",
    body: "Mission finished successfully. Worktree diff (if any) is ready for merge."
  },
  "missionStatus:cancelled": {
    category: "missionStatus",
    title: "Cancelled",
    body: "Mission was stopped by the user or by crash recovery on app restart."
  },

  // ---- Catalog lifecycle ---------------------------------------------------
  "lifecycle:dormant": {
    category: "lifecycle",
    title: "Dormant",
    body: "Project exists in the catalog but is not materialized as a star. Promote it to make it a target for missions."
  },
  "lifecycle:selected": {
    category: "lifecycle",
    title: "Selected",
    body: "Project is materialized as a mechanical star in the galaxy. Eligible for mission spawn."
  },
  "lifecycle:pinned": {
    category: "lifecycle",
    title: "Pinned",
    body: "Selected and bookmarked. Pinned projects are guaranteed to render even at low LOD."
  },
  "lifecycle:hidden": {
    category: "lifecycle",
    title: "Hidden",
    body: "Excluded from catalog views and the galaxy. Reversible."
  },
  "lifecycle:archived": {
    category: "lifecycle",
    title: "Archived",
    body: "Soft-deleted. Persisted in the database for history but never surfaced."
  },

  // ---- Side-panel tabs -----------------------------------------------------
  "tab:catalog": {
    category: "tab",
    title: "Catalog",
    body: "Every project Andromeda found under your scan root. Click a row to make it the current target. Lifecycle determines whether it appears in the galaxy."
  },
  "tab:missions": {
    category: "tab",
    title: "Missions compatibility",
    body: "Legacy compatibility view for spawning an agent against the current target and reviewing mission history. New operational oversight starts in Runs."
  },
  "tab:operations": {
    category: "tab",
    title: "Operations",
    body: "Unified run workspace for one-agent missions and multi-lane fleet runs. Opens on Runs by default; Missions and Fleets remain as compatibility views."
  },
  "tab:observatory": {
    category: "tab",
    title: "Observatory",
    body: "Token usage, cost, and project heat across Andromeda agent sessions."
  },
  "tab:fleets": {
    category: "tab",
    title: "Fleets compatibility",
    body: "Legacy compatibility view for multi-mission parallel runs from a fleet spec. Execution-run oversight is now centered in Runs."
  },
  "tab:runs": {
    category: "tab",
    title: "Runs",
    body: "Default execution-run governance view for inspecting run topology, node state, and the correlated audit stream across single missions and fleet waves."
  }
} as const satisfies Readonly<Record<string, AndromedaTerm>>;

export type AndromedaTermKey = keyof typeof ANDROMEDA_TERMS;

export function getTerm(key: AndromedaTermKey): AndromedaTerm {
  return ANDROMEDA_TERMS[key];
}

/**
 * Helper for surfaces that consume a typed enum value (`WorkerRole`,
 * mission status, etc.) and need its term entry. Returns null when no
 * entry exists, so callers can render the raw value as a fallback.
 */
export function getTermByCategoryValue(
  category: AndromedaTermCategory,
  value: string
): AndromedaTerm | null {
  const key = `${category}:${value}` as AndromedaTermKey;
  if (key in ANDROMEDA_TERMS) {
    return ANDROMEDA_TERMS[key];
  }
  return null;
}
