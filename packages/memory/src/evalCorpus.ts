/**
 * Seeded retrieval evaluation corpus for `RetrievalEvalHarness`.
 *
 * Each entry pairs a natural-language query with the set of node ids that
 * the harness expects to see in the top-K of a vector store seeded with the
 * corresponding memory nodes. Node ids are synthetic (`node-<category>-NNN`);
 * a future ingest pass will create real `MemoryNode`s under these ids and
 * the harness will then score actual retrieval against this fixture.
 *
 * Categories (grouped in this order):
 *   1. Missions (mission-kind nodes)
 *   2. File touches (file-touch-kind nodes; payload.path keyed)
 *   3. Reviews (review-kind nodes)
 *   4. Events (event-kind nodes; spawn / blocker / collision / telemetry)
 *   5. Summaries + compaction snapshots
 *
 * Total: 50+ entries. Add new categories below the existing ones; preserve
 * stable ids so downstream regression scoring stays comparable across runs.
 */

import type { RetrievalEvalEntry } from "./retrievalEval";

// ============================================================================
// 1. Missions (10 entries)
// ============================================================================
const missionEntries: readonly RetrievalEvalEntry[] = [
  {
    query: "rebuild the catalog refresh service to stream events incrementally",
    expectedNodeIds: ["node-mission-001"]
  },
  {
    query: "wire git worktree manager into mission lifecycle",
    expectedNodeIds: ["node-mission-002"]
  },
  {
    query: "implement runtime adapter spawn for codex CLI",
    expectedNodeIds: ["node-mission-003", "node-mission-004"]
  },
  {
    query: "add safety gate approval flow for destructive shell commands",
    expectedNodeIds: ["node-mission-005"]
  },
  {
    query: "refresh anthropic pricing table against live billing portal",
    expectedNodeIds: ["node-mission-006"]
  },
  {
    query: "build observatory cost burn-down view for the current week",
    expectedNodeIds: ["node-mission-007"]
  },
  {
    query: "harden the WebGPU diagnostic screen with adapter feature probe",
    expectedNodeIds: ["node-mission-008"]
  },
  {
    query: "implement bridge collision detection across concurrent missions",
    expectedNodeIds: ["node-mission-009"]
  },
  {
    query: "produce review bundle from completed worktree diff",
    expectedNodeIds: ["node-mission-010"]
  },
  {
    query: "swap local embedding provider for openai text-embedding-3-small",
    expectedNodeIds: ["node-mission-011"]
  }
];

// ============================================================================
// 2. File touches (15 entries)
// ============================================================================
const fileTouchEntries: readonly RetrievalEvalEntry[] = [
  {
    query: "edited the safety gate matcher for windows path normalization",
    expectedNodeIds: ["node-file-touch-001"]
  },
  {
    query: "added bezier route planner with perpendicular bias",
    expectedNodeIds: ["node-file-touch-002"]
  },
  {
    query: "introduced mission status transition validator",
    expectedNodeIds: ["node-file-touch-003"]
  },
  {
    query: "created sql.js bootstrap with migration runner",
    expectedNodeIds: ["node-file-touch-004"]
  },
  {
    query: "implemented event ledger append-only writer",
    expectedNodeIds: ["node-file-touch-005"]
  },
  {
    query: "wrote claude jsonl usage importer",
    expectedNodeIds: ["node-file-touch-006"]
  },
  {
    query: "wrote codex session jsonl importer",
    expectedNodeIds: ["node-file-touch-007"]
  },
  {
    query: "added cosine similarity vector store with dimension guard",
    expectedNodeIds: ["node-file-touch-008"]
  },
  {
    query: "added BFS subgraph walker to memory graph",
    expectedNodeIds: ["node-file-touch-009"]
  },
  {
    query: "added freshness tracker bucket lookup",
    expectedNodeIds: ["node-file-touch-010"]
  },
  {
    query: "wrote galaxy scene mount with stable instanced star indices",
    expectedNodeIds: ["node-file-touch-011"]
  },
  {
    query: "wrote level-of-detail classifier using viewport coverage",
    expectedNodeIds: ["node-file-touch-012"]
  },
  {
    query: "wrote minimap top-down xz projection",
    expectedNodeIds: ["node-file-touch-013"]
  },
  {
    query: "added camera pan zoom focus reset controller",
    expectedNodeIds: ["node-file-touch-014"]
  },
  {
    query: "added settings repository with key-value upsert",
    expectedNodeIds: ["node-file-touch-015"]
  }
];

// ============================================================================
// 3. Reviews (8 entries)
// ============================================================================
const reviewEntries: readonly RetrievalEvalEntry[] = [
  {
    query: "review flagged stale catalog entries after detached HEAD scan",
    expectedNodeIds: ["node-review-001"]
  },
  {
    query: "review approved sandboxed worktree write for mission three",
    expectedNodeIds: ["node-review-002"]
  },
  {
    query: "review rejected danger-full-access escalation without justification",
    expectedNodeIds: ["node-review-003"]
  },
  {
    query: "review noted missing test coverage for bridge orchestrator",
    expectedNodeIds: ["node-review-004"]
  },
  {
    query: "review suggested hoisting embedding model id to a shared constant",
    expectedNodeIds: ["node-review-005"]
  },
  {
    query: "review confirmed worktree manifest schema migration is backwards compatible",
    expectedNodeIds: ["node-review-006"]
  },
  {
    query: "review closed mission with completed artifact bundle",
    expectedNodeIds: ["node-review-007"]
  },
  {
    query: "review found token estimator placeholder needs runtime swap",
    expectedNodeIds: ["node-review-008"]
  }
];

// ============================================================================
// 4. Events (12 entries; spawn / blocker / collision / telemetry / file-touch)
// ============================================================================
const eventEntries: readonly RetrievalEvalEntry[] = [
  {
    query: "worker spawn succeeded for andromeda-agent runtime on project alpha",
    expectedNodeIds: ["node-event-spawn-001"]
  },
  {
    query: "worker spawn failed andromeda-agent missing executable",
    expectedNodeIds: ["node-event-spawn-002"]
  },
  {
    query: "blocker raised when sandbox denied write to project root",
    expectedNodeIds: ["node-event-blocker-001"]
  },
  {
    query: "blocker raised when network policy blocked outbound request",
    expectedNodeIds: ["node-event-blocker-002"]
  },
  {
    query: "collision detected between two missions touching the same file",
    expectedNodeIds: ["node-event-collision-001"]
  },
  {
    query: "collision detected between mission and external git operation",
    expectedNodeIds: ["node-event-collision-002"]
  },
  {
    query: "telemetry frame rate dropped below sixty in galaxy view",
    expectedNodeIds: ["node-event-telemetry-001"]
  },
  {
    query: "telemetry geometry memory exceeded threshold on inspection LOD",
    expectedNodeIds: ["node-event-telemetry-002"]
  },
  {
    query: "selection event recorded user pinning the project star",
    expectedNodeIds: ["node-event-selection-001"]
  },
  {
    query: "layout event recomputed spiral arm positions",
    expectedNodeIds: ["node-event-layout-001"]
  },
  {
    query: "growth event extended mission timeline by one cycle",
    expectedNodeIds: ["node-event-growth-001"]
  },
  {
    query: "usage event attributed cost to anthropic claude sonnet model",
    expectedNodeIds: ["node-event-usage-001"]
  }
];

// ============================================================================
// 5. Summaries and compaction snapshots (5 entries)
// ============================================================================
const summaryEntries: readonly RetrievalEvalEntry[] = [
  {
    query: "summary of the round two memory graph implementation",
    expectedNodeIds: ["node-summary-001"]
  },
  {
    query: "summary of phase three runtime adapter detection results",
    expectedNodeIds: ["node-summary-002"]
  },
  {
    query: "summary of safety gate approval matrix decisions",
    expectedNodeIds: ["node-summary-003"]
  },
  {
    query: "compaction snapshot for mission alpha after token budget breach",
    expectedNodeIds: ["node-compaction-001"]
  },
  {
    query: "compaction snapshot for archived completed missions",
    expectedNodeIds: ["node-compaction-002"]
  }
];

/**
 * Frozen, ordered concatenation of all category entries. 50 entries total
 * (10 + 15 + 8 + 12 + 5).
 */
export const defaultRetrievalEvalCorpus: readonly RetrievalEvalEntry[] = Object.freeze([
  ...missionEntries,
  ...fileTouchEntries,
  ...reviewEntries,
  ...eventEntries,
  ...summaryEntries
]);
