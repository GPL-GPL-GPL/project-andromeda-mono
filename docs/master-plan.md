# Andromeda Mono One-Year Build Spec

## Summary

Build Andromeda Mono as a local-first desktop workstation at:

`C:\Users\gabeb\projects\andromeda-mono`

Andromeda Mono is a high-end WebGL2 Electron command workstation for a single power user. It scans every top-level project under `C:\Users\gabeb\projects`, lets selected projects become mechanical star systems, and provides a policy-gated agent operations layer for Codex, Claude, provider APIs, missions, worktrees, telemetry, review, collisions, usage, and research-grade memory.

This monorepo is the canonical successor to the original `project andromeda` build, which targeted WebGPU exclusively. The renderer here is WebGL2 across the board — no WebGPU code path is shipped, and the diagnostic screen exists only to surface the rare case where WebGL2 itself is unavailable. The original repo at `c:/Users/gabeb/projects/project andromeda` remains as a reference checkpoint and is not modified by this build.

This file is the canonical master plan. The original Andromeda master plan, the older Downloads plan, and any earlier sketches are historical input only and are not canonical.

## Why a monorepo

The original build placed everything under `src/{main,preload,renderer,shared}`. That kept the boundaries clear at the directory level but mixed every phase's code in `src/main/**` and `src/renderer/**`. Implementation rounds collided in `src/main/persistence/` and `src/main/missions/` because two phases legitimately share the same parent directory.

The monorepo split places each major concern in its own workspace package:

- `apps/desktop` — Electron app (main + preload + renderer entry points). Owns IPC plumbing, window management, app-data directory resolution, electron-builder config.
- `packages/shared` — domain types, design tokens, material recipes, db schema, IPC channel contracts. Every other package depends on this one.
- `packages/catalog` — Phase 1. Project scanner, sql.js persistence, refresh service, project actions.
- `packages/renderer` — Phase 2. WebGL2 galaxy scene, camera, LOD, materials, realms, overlays, minimap, diagnostics.
- `packages/runtime` — Phases 3 and 4. Runtime adapters (Codex/Claude/OpenAI/Anthropic), missions, sandbox, safety policy, audit log, route planner, bridge orchestrators, review bundles.
- `packages/memory` — Phase 5. Memory graph, embedding provider, vector store, freshness tracker, context policy, compactor, retrieval eval harness.
- `packages/usage` — Phase 6. Claude/Codex usage importers, in-memory store, rollups, cost budget, observatory views, cost attributor.

Cross-package writes happen only at well-defined seams: a runtime adapter implementation may add a method on the runtime adapter contract (in `packages/shared`) and consume it from `packages/runtime`, but a phase implementation never reaches into another phase's package. That isolation is what makes parallel-agent dispatch reliable.

Workspace dependency direction: `shared <- everything else <- desktop`. Cycles are forbidden; the shared package never imports from another `@andromeda/*` package.

## Fixed Product Decisions

- App type: Electron + React + TypeScript + React Three Fiber + Three.js.
- Renderer: WebGL2 procedural galaxy/RTS renderer with shaders, LOD, instancing, minimap, overlays, and an asset pipeline.
- Renderer fallback: no WebGL1 fallback. WebGL2 is ubiquitous on every machine that runs Electron — when `getContext("webgl2")` fails, the renderer presents a clear diagnostic screen rather than degrading.
- Visual reference: the three.js webgl_postprocessing_unreal_bloom and procedural galaxy examples are loose references for procedural scale, motion, density, and shader-driven depth. Not clone targets.
- Data: local SQLite primary store, local file/artifact store, vector memory store, event-sourced history ledger.
- User model: single power user, local machine first.
- Runtime model: Codex CLI, Claude Code CLI, OpenAI/Anthropic API adapters, extensible runtime adapter contract.
- Autonomy model: policy-gated autonomy with sandbox/worktree execution, audit logs, and explicit risk gates.
- Team model: parallel-agent one-year roadmap with disjoint-package isolation.
- Memory model: research-grade memory graph, trace replay, embeddings, summaries, retrieval evals, and configurable context compaction prompts.
- Visual token rule: no hardcoded visual values outside `packages/shared/src/design/tokens.ts` and `packages/shared/src/design/material-recipes.ts`. Semantic tokens describe Andromeda domain meaning (realms, projects, missions, agents, runtimes, safety, memory, review, usage, collisions, overlays). Public palette names (`blue500`, `cardBg`) are explicitly excluded.
- Visual rule: 60/30/10 visual balance where practical; mechanical worlds for projects, soft/tron worlds for infrastructure.

## Core Interfaces

Defined in `packages/shared/src/domain/types.ts`:

- `ProjectCatalogEntry`: identity, path, stack, git state, LOC, file count, README summary, dev actions, local URLs, selected/pinned/dormant state.
- `ProjectStar`: catalog entry plus galaxy position, radius, surface density, LOD state, overlays, missions, workers, collisions, memory, usage.
- `FilesystemRealm`: `agent-home`, `project-catalog`, `project-star`, `mission-worktree`, `history-store`, `memory-graph`.
- `WorkerUnit`: runtime, provider, role, status, current mission, current star, route, invoked skills, control group, safety policy.
- `Mission`: target star, prompt, runtime, role, sandbox, worktree, status, event stream, review bundle, memory links.
- `AndromedaEvent`: append-only scan, selection, layout, growth, spawn, telemetry, file touch, blocker, collision, usage, review, memory, compaction event.
- `ContextPolicy`: compaction trigger, prompt template, token budget, memory retrieval rules, excluded paths, mission-specific overrides.
- `RuntimeAdapter`: detect, spawn, stop, stream events, send prompt, collect artifacts, estimate cost, describe capabilities.
- `SafetyPolicy`: allowed paths, denied commands, approval thresholds, network policy, sandbox mode, destructive-action rules.
- `DesignToken`: domain semantic token groups for app chrome, galaxy realms, mechanical worlds, infrastructure worlds, mission routes, runtime/agent identity, safety states, memory freshness, review states, usage/cost heat, overlays, charts, diagnostics.
- `MaterialRecipe`: maps semantic tokens into Three.js materials, lights, fog, glow, particles, route effects, and shader uniforms so renderer code does not consume raw colors directly.

## One-Year Build Roadmap

### Phase 0: Foundation, Weeks 1-2

1. Create `C:\Users\gabeb\projects\andromeda-mono` and initialize the workspace.
2. Scaffold Electron + Vite + React + TypeScript inside `apps/desktop`.
3. Add React Three Fiber, Three.js, Zustand, sql.js, Vitest at the workspace root.
4. Add strict TS with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any`.
5. Define semantic domain tokens in `packages/shared/src/design/tokens.ts` and material recipes in `material-recipes.ts` before any UI or renderer work.
6. Add hardcoded visual value checker (`scripts/check-hardcoded-visuals.mjs`) covering React, CSS, renderer, material, and shader code.
7. Add architecture decision records under `docs/adr/`.
8. Add CI scripts: typecheck, test, color check, build.
9. Add app shell with main process, preload bridge, renderer root inside `apps/desktop/src/{main,preload,renderer}`.
10. Add local app-data directory policy and path resolver.

Acceptance: `npm run verify` exits 0 with empty packages plus the foundation files present.

### Phase 1: Catalog And Persistence, Weeks 3-8

11. Implement top-level project discovery under `C:\Users\gabeb\projects`.
12. Exclude Andromeda's own app-data/cache directories.
13. Detect Git state, branch, dirty files, remotes, latest commit, commit count.
14. Detect stacks from `package.json`, `pyproject.toml`, `Cargo.toml`, `README`, lockfiles, source extensions.
15. Count files using ignore rules for `.git`, `node_modules`, `dist`, `build`, `out`, `.next`, `target`, virtualenvs, caches, vendored deps.
16. Count LOC by language and total LOC using the same ignore policy.
17. Parse package scripts and infer dev commands.
18. Detect likely local URLs from common dev scripts and config.
19. Extract README summary locally.
20. Create SQLite schema for catalog entries, scans, settings, events, selected stars, layouts, actions, growth snapshots.
21. Store scan snapshots append-only.
22. Build catalog refresh service with progress events.
23. Build search/filter/sort model.
24. Implement selected-as-star, pinned, dormant, hidden, and archived states.
25. Add bulk select/deselect and pinned favorites.
26. Build catalog UI with dense operational table (renderer-side, in `apps/desktop`).
27. Add project detail drawer.
28. Add project actions: open folder, terminal, editor, local URL, git origin, run dev command.
29. Add safety gates around executable project actions.

Acceptance: every top-level folder appears in the catalog unless explicitly hidden.

### Phase 2: Galaxy Renderer MVP (WebGL2), Weeks 9-16

30. Build a full-screen Three.js scene as the first screen, not a landing page.
31. Use WebGL2 rendering exclusively — instantiated via `THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" })` and a probed `getContext("webgl2")` check at startup.
32. Do not implement a WebGL1 fallback. WebGL2 is universal on Electron-supported platforms.
33. Show a clear diagnostic screen when WebGL2 is unsupported or context creation fails.
34. Treat the three.js procedural-galaxy and post-bloom examples as loose visual references, not clone targets.
35. Add camera controls, keyboard navigation, focus, pan, zoom, reset, minimap.
36. Render Agent Home Realm as central soft/tron infrastructure world.
37. Render Project Catalog Realm as searchable orbital archive/gate.
38. Render selected projects as mechanical stars/worlds.
39. Keep dormant projects out of primary galaxy space.
40. Map LOC to world radius using clamped logarithmic scaling.
41. Map file count to surface density using procedural panels, lights, craters, scaffolds, stations.
42. Add LOD tiers for distant stars, focused stars, and inspected worlds.
43. Add stable layout persistence so existing stars never reshuffle.
44. Add deterministic placement for newly selected projects.
45. Add hover, selection rings, labels, and detail overlays.
46. Add semantic token bindings for all materials, lights, fog, overlays, minimap states, labels, rings, route effects, shader uniforms, and CSS through `MaterialRecipe` adapters; project worlds and infrastructure worlds use distinct token groups to preserve the mechanical-versus-soft/tron distinction.
47. Add renderer diagnostics panel: FPS, draw calls, memory, selected object.
48. Add canvas pixel checks to prevent blank renderer regressions.

Acceptance: select/deselect project changes galaxy materialization without losing layout/history; unsupported WebGL2 environments get a useful diagnostic instead of a broken canvas.

### Phase 3: Agent Home And Runtime Layer, Weeks 17-26

49. Define runtime adapter contract.
50. Implement Codex CLI detection and health checks.
51. Implement Claude Code CLI detection and health checks.
52. Implement OpenAI API runtime adapter.
53. Implement Anthropic API runtime adapter.
54. Add runtime capability registry.
55. Add policy-gated spawn flow.
56. Add WorkerUnit model and renderer representation.
57. Add mission creation UI anchored to selected project stars.
58. Add native worktree mission mode.
59. Add sandbox policy model with allowed paths and denied commands.
60. Add stdout/stderr/event streaming.
61. Add stop, rerun, pause, interject, and attach-log controls.
62. Add mission route visualization from Agent Home to project star.
63. Add role presets: scout, builder, reviewer, tester, scribe, architect.
64. Add mission templates.
65. Add audit log for every agent action.
66. Add approval gates for destructive, network, credential, and cross-project actions.

Acceptance: spawn Codex/Claude/API workers onto selected stars and watch mission state update live.

### Phase 4: Bridge, Collaboration, And Review, Weeks 27-34

67. Implement Agent Bridge-inspired pair mode.
68. Implement adversarial review mode.
69. Implement relay mode.
70. Implement swarm mode with explicit file ownership.
71. Add mission planning phase before write phase.
72. Add worktree-per-mission isolation.
73. Add changed-file tracking.
74. Add collision detection for workers touching same files.
75. Visualize conflict zones around stars.
76. Add review bundle model: diff summary, changed files, logs, artifacts, screenshots, test output.
77. Add review readiness state.
78. Add merge-ready / needs-work / blocked states.
79. Add mission comparison view.

Acceptance: multiple workers on one project cluster visually and trigger collision warnings.

### Phase 5: Memory, Context, And Compaction, Weeks 35-44

80. Build append-only memory event ingestion from scans, missions, reviews, file touches, usage, blockers.
81. Add local embeddings and vector store.
82. Add memory graph linking projects, files, missions, agents, prompts, reviews, concepts, failures.
83. Add inquiry threads anchored to stars, workers, missions, collisions, and review bundles.
84. Add trace replay for mission timelines.
85. Add configurable `ContextPolicy` per runtime, project, mission type, and role.
86. Add settable auto-compaction prompts.
87. Add compaction preview before long missions.
88. Store original context, compacted context, retrieval hits, and model-facing prompt as auditable artifacts.
89. Add retrieval evaluation harness.
90. Add memory quality metrics: hit usefulness, stale memory, contradiction detection.
91. Add manual memory pin/unpin.
92. Add memory deletion/redaction tools.

Acceptance: long missions can compact context using configurable prompts and link outputs back to project memory.

### Phase 6: Usage, Cost, And Observatory, Weeks 45-50

93. Import Claude usage from `~/.claude/projects`.
94. Import Codex usage from `~/.codex/sessions`.
95. Add API usage/cost tracking for provider runtimes.
96. Normalize usage by project, runtime, model, day, session, mission.
97. Render token/cost/session overlays on project stars.
98. Add cost heatmap, runway view, expensive session drilldown, prompt efficiency view.
99. Add project health overlays: dirty state, stale state, warnings, failed tests, active missions.
100. Add global command surface for RTS selection, worker groups, rally target, spawn, stop, rerun, interject.
101. Add keyboard shortcuts and command palette.
102. Add observability dashboard for runtime health, worker health, database health, renderer health.

Acceptance: usage and operational status are visible both as charts and as galaxy overlays.

### Phase 7: Hardening, Release, And Polish, Weeks 51-52

103. Run full regression suite on catalog, renderer, runtime, memory, and usage.
104. Add database backup/export/import.
105. Add crash recovery for interrupted missions.
106. Add corrupted DB recovery path.
107. Add app-data cleanup and artifact retention settings.
108. Add onboarding for first scan and first star selection.
109. Add accessibility pass for non-3D catalog/workstation controls.
110. Add performance budgets: scan time, renderer FPS, memory usage, mission event throughput.
111. Add packaged Windows build.
112. Add final acceptance run against all current projects in `C:\Users\gabeb\projects`.
113. Ship year-one release.

Acceptance: packaged Windows release launches, scans, persists, renders, recovers from expected failure modes, and passes the full acceptance suite.

## Test Plan

- Catalog: verifies all current top-level project folders are discovered, including folders without Git or manifests.
- Scanner: verifies ignored directories do not inflate LOC/file counts.
- Persistence: verifies selections, layouts, events, memory records, and settings survive restart.
- Renderer: verifies selected stars render, dormant projects stay catalog-only, LOC changes radius, file count changes surface density.
- WebGL2: verifies unsupported environments show diagnostics and supported environments render a nonblank scene.
- Design tokens: CI fails on raw color literals or hardcoded visual state values in UI, renderer, chart, material, and shader code outside `tokens.ts` and `material-recipes.ts`.
- Runtime: verifies Codex CLI, Claude CLI, OpenAI API, Anthropic API detection and failure states.
- Safety: verifies risky commands require approval and denied paths cannot be touched.
- Missions: verifies worktree creation, streaming logs, stop/rerun/interject, review bundle generation.
- Collisions: verifies concurrent edits to same files create visible conflict zones.
- Memory: verifies event ingestion, retrieval, graph links, compaction prompt selection, and trace replay.
- Usage: verifies Claude/Codex/API usage attribution to projects and stars.
- Packaging: verifies Windows packaged app launches, scans, persists, and renders without dev tooling.

## Assumptions And Defaults

- Folder name is exactly `andromeda-mono`, no spaces.
- This is a fresh monorepo. The original `project andromeda` repo is reference-only and not modified.
- Local-first means no required cloud backend for core workflows.
- WebGL2 is the renderer floor — standard Electron + Chromium meets it.
- API runtimes are optional at runtime and degrade gracefully when credentials are missing.
- SQLite is the source of truth; vector/memory indexes are rebuildable derived stores.
- All colors and visual state values come from semantic domain tokens and renderer material recipes, not from ad hoc component styles or raw shader/material literals.
- The year-one goal is both an immersive command simulation and a serious agent platform, with neither treated as decorative.
